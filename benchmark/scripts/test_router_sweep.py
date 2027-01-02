#!/usr/bin/env python3
"""Tests for `router_sweep.py`, on fixtures small enough to compute by hand.

The sweep's job is to compare routing rules on one corpus, so a wrong join or a wrong feature
definition would produce a table that looks like a finding. Each case below pins one of the ways
that could happen:

1. a candidate outside its band counts once, and a candidate with no channels counts zero;
2. `claims_fix` answers "would applying the claims put an accepted service first", including the
   two ways it must answer no — a truth the claims themselves delete, and a ranking whose every
   candidate is deleted;
3. the shipped rule is reproduced from its own thresholds, so the sweep's baseline is the shipped
   gate rather than a paraphrase of it;
4. the join refuses a case that is missing one of its four inputs instead of scoring it with a
   default, because a default here is a claim about a run that recorded nothing.
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import router_sweep as rs


def fingerprint(*candidates: dict) -> dict:
    """A fingerprint record with the candidates given, rank assigned by position."""
    return {
        "datapack": "d",
        "candidates": [
            {"service": c.get("service", f"s{i}"), "rank": i, "channels": c.get("channels", [])}
            for i, c in enumerate(candidates)
        ],
    }


def channel(post: float, low: float = 0.0, high: float = 1.0) -> dict:
    """One channel record."""
    return {"label": "c", "pre": 0.0, "post": post, "band": [low, high], "rate": 0.0, "onset": 0}


def containment(edges=(), excursions=None, failed=None) -> dict:
    """A containment record with just the chain fields the sweep reads."""
    return {
        "datapack": "d",
        "chain": {
            "edges": [list(edge) for edge in edges],
            "excursions": excursions or {},
            "failedInterfaces": failed or {},
        },
    }


def case(ranked=("a", "b"), accepted=("a",), top1=10.0, top2=1.0) -> dict:
    """A per-case record."""
    return {"datapack": "d", "ranked": list(ranked), "accepted": list(accepted),
            "top1Score": top1, "top2Score": top2}


class ReadingInputs(unittest.TestCase):
    """The four readers, and the two files that are not quite the same shape."""

    def write(self, directory: Path, name: str, records: list[dict]) -> Path:
        path = directory / name
        path.write_text("\n".join(json.dumps(r) for r in records) + "\n\n", encoding="utf-8")
        return path

    def test_read_ndjson_keys_by_datapack_and_skips_blank_lines(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = self.write(Path(tmp), "x.ndjson", [{"datapack": "a", "v": 1}, {"datapack": "b"}])
            self.assertEqual(set(rs.read_ndjson(path)), {"a", "b"})

    def test_read_claims_returns_the_list_under_each_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = self.write(Path(tmp), "claims.ndjson", [{"datapack": "a", "claims": [{"remove": "x"}]}])
            self.assertEqual(rs.read_claims(path), {"a": [{"remove": "x"}]})


class Features(unittest.TestCase):
    """One feature per test, each computed from a record a run could actually write."""

    def test_counts_only_channels_outside_their_band(self) -> None:
        fp = fingerprint({"channels": [channel(0.5), channel(1.5), channel(2.0, 3.0, 4.0)]})
        self.assertEqual(rs.out_of_band(rs.leader_of(fp)["channels"]), 2)
        self.assertEqual(rs.out_of_band([]), 0)

    def test_refuses_a_fingerprint_with_no_rank_zero_candidate(self) -> None:
        with self.assertRaises(ValueError):
            rs.leader_of({"candidates": []})

    def test_margin_is_relative_and_zero_when_the_leader_scored_zero(self) -> None:
        row = rs.features(case(top1=0.0, top2=0.0), fingerprint({}), containment())
        self.assertEqual(row["margin"], 0.0)
        row = rs.features(case(top1=10.0, top2=5.0), fingerprint({}), containment())
        self.assertAlmostEqual(row["margin"], 0.5)

    def test_upstream_failed_reads_the_edge_record_not_the_service(self) -> None:
        failed = {"caller\x00a": 3}
        row = rs.features(case(), fingerprint({}), containment(edges=[("caller", "a")], failed=failed))
        self.assertTrue(row["upstream_failed"])
        # The same failed interface, but on the leader's OUTGOING edge: not an upstream failure.
        row = rs.features(case(), fingerprint({}), containment(edges=[("a", "caller")], failed=failed))
        self.assertFalse(row["upstream_failed"])

    def test_a_caller_must_be_more_anomalous_to_count(self) -> None:
        failed = {"caller\x00a": 1}
        bigger = rs.features(
            case(), fingerprint({}),
            containment(edges=[("caller", "a")], excursions={"caller": 2.0, "a": 1.0}, failed=failed),
        )
        smaller = rs.features(
            case(), fingerprint({}),
            containment(edges=[("caller", "a")], excursions={"caller": 0.5, "a": 1.0}, failed=failed),
        )
        self.assertTrue(bigger["caller_more_excursion"])
        self.assertFalse(smaller["caller_more_excursion"])

    def test_an_unlisted_service_has_no_excursion(self) -> None:
        # `excursions` lists only the services the pass measured; a missing entry is zero, not a
        # crash and not a default of one.
        row = rs.features(case(), fingerprint({}), containment(edges=[("caller", "a")],
                                                              excursions={}, failed={"caller\x00a": 1}))
        self.assertFalse(row["caller_more_excursion"])


class ClaimsFix(unittest.TestCase):
    """The definition of headroom, which everything else in the table is measured against."""

    def test_a_claim_set_that_removes_everything_above_the_truth_fixes_the_case(self) -> None:
        claims = [{"remove": "c", "keep": "a"}, {"remove": "b", "keep": "a"}]
        self.assertTrue(rs.claims_fix(["c", "b", "a"], ["a"], claims))

    def test_removing_only_some_of_them_does_not(self) -> None:
        # The claim reads the case and stops one candidate short: the arm moves the truth up and
        # still answers `c`. Half a repair is not headroom, and counting it would inflate the
        # ceiling every rule is then measured against.
        self.assertFalse(rs.claims_fix(["c", "b", "a"], ["a"], [{"remove": "b", "keep": "a"}]))

    def test_a_case_the_engine_already_answers_is_not_headroom(self) -> None:
        self.assertFalse(rs.claims_fix(["a", "b"], ["a"], [{"remove": "b", "keep": "a"}]))

    def test_a_case_with_no_accepted_service_is_not_headroom(self) -> None:
        self.assertFalse(rs.claims_fix(["a"], [], []))

    def test_a_claim_that_deletes_the_truth_does_not_fix_the_case(self) -> None:
        claims = [{"remove": "b"}, {"remove": "a"}]
        self.assertFalse(rs.claims_fix(["b", "a"], ["a"], claims))

    def test_a_claim_set_that_deletes_every_candidate_does_not_fix_the_case(self) -> None:
        self.assertFalse(rs.claims_fix(["a"], ["a"], []))


class Rules(unittest.TestCase):
    """The six rule functions, each at the boundary of the number it reads."""

    def row(self, **overrides) -> dict:
        base = {"margin": 0.0, "out_of_band": 0, "channels": 1,
                "upstream_failed": False, "caller_more_excursion": False}
        base.update(overrides)
        return base

    def test_shipped_consults_a_case_it_would_skip_for_neither_reason(self) -> None:
        self.assertTrue(rs.shipped(self.row()))
        self.assertFalse(rs.shipped(self.row(margin=rs.SHIPPED_MARGIN)))
        self.assertFalse(rs.shipped(self.row(out_of_band=rs.SHIPPED_OUT_OF_BAND)))

    def test_upstream_failed_is_exactly_its_feature(self) -> None:
        self.assertTrue(rs.upstream_failed(self.row(upstream_failed=True)))
        self.assertFalse(rs.upstream_failed(self.row()))

    def test_caller_more_excursion_is_exactly_its_feature(self) -> None:
        self.assertTrue(rs.caller_more_excursion(self.row(caller_more_excursion=True)))
        self.assertFalse(rs.caller_more_excursion(self.row()))

    def test_no_evidence_requires_zero_channels_outside_band(self) -> None:
        self.assertTrue(rs.no_evidence(self.row(out_of_band=0)))
        self.assertFalse(rs.no_evidence(self.row(out_of_band=1)))

    def test_the_union_and_the_pareto_rule(self) -> None:
        self.assertTrue(rs.upstream_failed_or_blind(self.row(upstream_failed=True)))
        self.assertTrue(rs.upstream_failed_or_blind(self.row(out_of_band=0)))
        self.assertFalse(rs.upstream_failed_or_blind(self.row(out_of_band=1)))
        self.assertTrue(rs.upstream_failed_narrow(self.row(upstream_failed=True, margin=0.29)))
        self.assertFalse(rs.upstream_failed_narrow(self.row(upstream_failed=True, margin=0.3)))
        self.assertFalse(rs.upstream_failed_narrow(self.row(margin=0.0)))

    def test_consult_all_consults_every_case(self) -> None:
        self.assertTrue(rs.consult_all(self.row()))


class SweepAndTable(unittest.TestCase):
    """The join, the counts and the printed form."""

    def rows(self) -> list[dict]:
        return [
            {"miss": True, "fixable": True, "upstream_failed": True, "margin": 0.1,
             "out_of_band": 1, "caller_more_excursion": True},
            {"miss": False, "fixable": False, "upstream_failed": False, "margin": 0.9,
             "out_of_band": 1, "caller_more_excursion": False},
        ]

    def test_build_rows_joins_the_four_dumps(self) -> None:
        per_case = {"d": case(ranked=("b", "a"), accepted=("a",), top1=10.0, top2=9.9)}
        rows = rs.build_rows(per_case, {"d": fingerprint({})}, {"d": containment()},
                             {"d": [{"remove": "b", "keep": "a"}]})
        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0]["miss"])
        self.assertTrue(rows[0]["fixable"])

    def test_build_rows_drops_a_case_missing_an_input(self) -> None:
        per_case = {"d": case()}
        self.assertEqual(rs.build_rows(per_case, {}, {"d": containment()}, {}), [])
        self.assertEqual(rs.build_rows(per_case, {"d": fingerprint({})}, {}, {}), [])

    def test_the_sweep_counts_consults_hits_and_fixable_cases(self) -> None:
        results = rs.sweep(self.rows())
        by_rule = {row["rule"]: row for row in results if "rule" in row}
        self.assertEqual(by_rule["consult all"]["consulted"], 2)
        self.assertEqual(by_rule["consult all"]["fixable"], 1)
        self.assertEqual(by_rule["upstream-failed"]["consulted"], 1)
        self.assertEqual(by_rule["upstream-failed"]["missed_fixable"], 0)
        self.assertEqual(by_rule["shipped (margin/oob)"]["consulted"], 0)
        self.assertEqual(by_rule["shipped (margin/oob)"]["recall"], 0.0)
        self.assertEqual(results[-1], {"cases": 2, "misses": 1, "fixable": 1})

    def test_the_table_prints_one_line_per_rule_and_a_summary(self) -> None:
        table = rs.format_table(rs.sweep(self.rows()))
        self.assertEqual(len([line for line in table.splitlines() if "%" in line]), len(rs.ROUTERS))
        self.assertIn("claim-fixable=1", table)

    def test_the_table_survives_a_corpus_with_no_headroom(self) -> None:
        # `recall` divides by the fixable count; a corpus where nothing is fixable must print 0 %
        # rather than raise, because the empty population is a real answer for a small fixture.
        results = rs.sweep([{"miss": False, "fixable": False, "upstream_failed": False,
                             "margin": 0.9, "out_of_band": 2, "caller_more_excursion": False}])
        table = rs.format_table(results)
        self.assertIn("claim-fixable=0", table)
        self.assertTrue(all(line.endswith("0%") for line in table.splitlines() if "%" in line))


class Arguments(unittest.TestCase):
    """The CLI: four required paths, and two ways to fail without pretending to have measured."""

    def test_every_input_is_required(self) -> None:
        with self.assertRaises(SystemExit):
            rs.parse_args(["--per-case", "x"])

    def test_main_refuses_a_run_with_no_joinable_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp) / "empty.ndjson"
            empty.write_text("", encoding="utf-8")
            code = rs.main(["--per-case", str(empty), "--fingerprints", str(empty),
                            "--containment", str(empty), "--claims", str(empty)])
            self.assertEqual(code, 2)

    def test_main_prints_the_table(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            def dump(name: str, record: dict) -> str:
                path = Path(tmp) / name
                path.write_text(json.dumps(record) + "\n", encoding="utf-8")
                return str(path)

            per_case = dump("pc.ndjson", case(ranked=("b", "a"), accepted=("a",)))
            fingerprints = dump("fp.ndjson", fingerprint({}))
            contain = dump("ct.ndjson", containment())
            claims = dump("cl.ndjson", {"datapack": "d", "claims": [{"remove": "b"}]})
            code = rs.main(["--per-case", per_case, "--fingerprints", fingerprints,
                            "--containment", contain, "--claims", claims])
            self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
