#!/usr/bin/env python3
"""Sweep routing rules over a recorded agentic-headroom artifact.

The question this answers, in one sentence: **of the cases a language model could have fixed,
how many does each rule actually send to it, and what does that cost in calls?**

Why a sweep and not a proposal. The consultation gate shipped in `decideConsultation` reads two
features — the leader's score margin and how many of its channels sit outside their fault-free
bands — and skips a case when the margin is wide or the channels are out of band. On the
2026-11-29 artifact it consults **1 case in 1422** and leaves **30 of the 31** claim-fixable
cases unconsulted, which is the opposite of what a router is for: both of its features are
*higher* when the engine is confidently wrong.

The three dumps in that artifact are enough to test alternatives without a single API call:

  per-case.ndjson      the engine's ranking, its accepted set and the top two scores
  fingerprints.ndjson  every candidate's channels, with the fault-free band each is judged against
  containment.ndjson   the call graph, per-service excursion, per-edge failed interfaces
  claims.ndjson        the model's own recorded claims (from the same run)

A claim set *fixes* a case when applying every claim it contains leaves an accepted service at
the front of the ranking and the engine did not already rank one there. That is a property of a
recording, not a projection: nothing in this script assumes what a model would say on a case it
was never asked about.

Usage:
  python3 scripts/router_sweep.py --per-case <per-case.ndjson> --fingerprints <fingerprints.ndjson> \\
      --containment <containment.ndjson> --claims <claims.ndjson>

Every rule is a named function of the features, so a new proposal is one entry in ROUTERS and a
test, rather than a second script.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Callable, Iterable

# A consultation rule: True means "send this case to the model".
Rule = Callable[[dict], bool]

#: The shipped gate's own thresholds, quoted from `decideConsultation`.
SHIPPED_MARGIN = 0.05
SHIPPED_OUT_OF_BAND = 3


def read_ndjson(path: str | Path) -> dict[str, dict]:
    """Read an ndjson file into a mapping from `datapack` to its record."""
    out: dict[str, dict] = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            record = json.loads(line)
            out[record["datapack"]] = record
    return out


def read_claims(path: str | Path) -> dict[str, list[dict]]:
    """Read a claims file into `datapack` -> the list of claims that run made for it."""
    out: dict[str, list[dict]] = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            record = json.loads(line)
            out[record["datapack"]] = record["claims"]
    return out


def leader_of(fingerprint: dict) -> dict:
    """The candidate the engine ranked first, as its fingerprint record."""
    for candidate in fingerprint["candidates"]:
        if candidate["rank"] == 0:
            return candidate
    raise ValueError("fingerprint has no rank-0 candidate")


def out_of_band(channels: Iterable[dict]) -> int:
    """How many of a candidate's channels sit outside the band they are judged against."""
    count = 0
    for channel in channels:
        low, high = channel["band"]
        if not low <= channel["post"] <= high:
            count += 1
    return count


def features(case: dict, fingerprint: dict, containment: dict) -> dict:
    """Everything a rule is allowed to read, computed once per case."""
    leader = case["ranked"][0]
    lead = leader_of(fingerprint)
    top1, top2 = case["top1Score"], case["top2Score"]
    margin = (top1 - top2) / top1 if top1 else 0.0

    chain = containment["chain"]
    excursions = chain["excursions"]
    failed = chain["failedInterfaces"]
    callers = [caller for (caller, callee) in chain["edges"] if callee == leader]
    failed_callers = [c for c in callers if failed.get(f"{c}\x00{leader}", 0) > 0]
    bigger_callers = [
        c for c in failed_callers if excursions.get(c, 0.0) > excursions.get(leader, 0.0)
    ]

    return {
        "leader": leader,
        "margin": margin,
        "out_of_band": out_of_band(lead["channels"]),
        "channels": len(lead["channels"]),
        "upstream_failed": bool(failed_callers),
        "caller_more_excursion": bool(bigger_callers),
    }


def claims_fix(ranked: list[str], accepted: list[str], claims: list[dict]) -> bool:
    """Would applying every recorded claim put an accepted service first?"""
    if not accepted or ranked[0] in accepted:
        return False
    removed = {claim["remove"] for claim in claims if claim.get("remove")}
    kept = [service for service in ranked if service not in removed]
    return bool(kept) and kept[0] in accepted


def shipped(rule_features: dict) -> bool:
    """The shipped gate, inverted: consult only when it would NOT skip."""
    return not (
        rule_features["margin"] >= SHIPPED_MARGIN
        or rule_features["out_of_band"] >= SHIPPED_OUT_OF_BAND
    )


def upstream_failed(rule_features: dict) -> bool:
    """Consult when the leader has a caller whose interface to it failed."""
    return rule_features["upstream_failed"]


def caller_more_excursion(rule_features: dict) -> bool:
    """Consult when a caller with a failed interface is MORE anomalous than the leader."""
    return rule_features["caller_more_excursion"]


def no_evidence(rule_features: dict) -> bool:
    """Consult when the leader has no channel outside its band at all."""
    return rule_features["out_of_band"] == 0


def upstream_failed_or_blind(rule_features: dict) -> bool:
    """The union: a failed upstream interface, or no evidence of its own."""
    return rule_features["upstream_failed"] or rule_features["out_of_band"] == 0


def upstream_failed_narrow(rule_features: dict) -> bool:
    """The Pareto point of the sweep: a failed upstream interface AND a narrow margin.

    The margin is the shipped gate's own feature, reused in the direction it was meant for —
    a *small* margin is "the leader is not obviously right" — and bounded at 0.3 because that is
    where the sweep stops buying recall: 25 % of the corpus consulted for 15 of 31 fixable cases,
    against 61 % for 19 at the unbounded end.
    """
    return rule_features["upstream_failed"] and rule_features["margin"] < 0.3


def consult_all(rule_features: dict) -> bool:  # noqa: ARG001 - the ceiling of recall
    """Consult every case: the upper bound on recall and the upper bound on cost."""
    return True


ROUTERS: dict[str, Rule] = {
    "shipped (margin/oob)": shipped,
    "upstream-failed": upstream_failed,
    "caller-more-excursion": caller_more_excursion,
    "no-evidence (oob=0)": no_evidence,
    "upstream-failed or blind": upstream_failed_or_blind,
    "upstream-failed & narrow": upstream_failed_narrow,
    "consult all": consult_all,
}


def sweep(rows: list[dict]) -> list[dict]:
    """One result row per rule: what it consults, what it catches, what it misses."""
    results = []
    fixable = sum(1 for row in rows if row["fixable"])
    misses = sum(1 for row in rows if row["miss"])
    for name, rule in ROUTERS.items():
        consulted = [row for row in rows if rule(row)]
        hits = sum(1 for row in consulted if row["miss"])
        fixed = sum(1 for row in consulted if row["fixable"])
        missed = sum(1 for row in rows if not rule(row) and row["fixable"])
        results.append(
            {
                "rule": name,
                "consulted": len(consulted),
                "hits": hits,
                "fixable": fixed,
                "false": len(consulted) - hits,
                "missed_fixable": missed,
                "recall": fixed / fixable if fixable else 0.0,
            }
        )
    return results + [{"cases": len(rows), "misses": misses, "fixable": fixable}]


def format_table(results: list[dict]) -> str:
    """A fixed-width table, because the numbers are read side by side."""
    header = (
        f"{'rule':<26}{'consult':>8}{'hit':>6}{'fix':>6}{'false':>7}"
        f"{'missed_fix':>12}{'recall':>8}"
    )
    lines = [header, "-" * len(header)]
    for row in results:
        if "rule" not in row:
            continue
        lines.append(
            f"{row['rule']:<26}{row['consulted']:>8}{row['hits']:>6}{row['fixable']:>6}"
            f"{row['false']:>7}{row['missed_fixable']:>12}{row['recall']:>7.0%}"
        )
    summary = results[-1]
    lines.append("")
    lines.append(
        f"cases={summary['cases']}  engine misses={summary['misses']}  "
        f"claim-fixable={summary['fixable']}"
    )
    return "\n".join(lines)


def build_rows(
    per_case: dict[str, dict],
    fingerprints: dict[str, dict],
    containment: dict[str, dict],
    claims: dict[str, list[dict]],
) -> list[dict]:
    """Join the four dumps into one row per case, refusing a case missing an input."""
    rows = []
    for datapack, case in per_case.items():
        if datapack not in fingerprints or datapack not in containment:
            continue
        row = features(case, fingerprints[datapack], containment[datapack])
        accepted = case["accepted"]
        row["miss"] = bool(accepted) and case["ranked"][0] not in accepted
        row["fixable"] = claims_fix(case["ranked"], accepted, claims.get(datapack, []))
        rows.append(row)
    return rows


def parse_args(argv: list[str]) -> argparse.Namespace:
    """Four input paths, each required: a sweep over three of the four answers nothing."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    for name in ("per-case", "fingerprints", "containment", "claims"):
        parser.add_argument(f"--{name}", required=True, help=f"path to {name}.ndjson")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    """Read the artifact, sweep every rule, print the table."""
    args = parse_args(argv)
    rows = build_rows(
        read_ndjson(args.per_case),
        read_ndjson(args.fingerprints),
        read_ndjson(args.containment),
        read_claims(args.claims),
    )
    if not rows:
        print("no case carried all four inputs", file=sys.stderr)
        return 2
    print(format_table(sweep(rows)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
