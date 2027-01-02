"""Tests for the OPS-Lite (OpenRCA 2.0) datapack adapter.

OPS-Lite is the RCABench board's SECOND population (500 cases, benchmark id
`ops-lite-fault-service-seed42`). Its datapacks share the FSE'26 observability
schema (the same normal/abnormal Parquet columns) but differ in three places the
FSE'26 bridge hard-codes:

  * `fault_type` is a STRING (e.g. "hybrid"), not an integer index into
    `FAULT_TYPES`;
  * ground truth lives in `injection.json:ground_truth[].service` as a SET
    (every case is a hybrid with two root services), not in the datapack name;
  * the case name is an opaque `batch-*` id, so `get_service_name` would raise.

The adapter reuses the bridge's Parquet readers unchanged and owns ONLY these
three differences. These tests pin them so a future edit cannot silently score
OPS-Lite under the FSE'26 single-label rule.

Run with::

    python3 -m unittest discover -s scripts -p 'test_ops_lite_convert.py'
"""

from __future__ import annotations

import unittest

from ops_lite_convert import (
    OPS_LITE_FAULT_CATEGORY,
    ops_lite_category,
    ops_lite_fault_type,
    resolve_ops_lite_ground_truth,
)


def injection(overrides=None):
    base = {
        "name": "batch-01KQHDBB5Y8K69Z13G7VSWG9FS",
        "fault_type": "hybrid",
        "category": "hs",
        "ground_truth": [
            {"service": ["profile"], "container": ["hotel-reserv-profile"]},
            {"service": ["geo"], "container": ["hotel-reserv-geo"]},
        ],
        "engine_config_summary": [
            {"app": "profile", "chaos_type": "PodFailure"},
            {"app": "geo", "chaos_type": "PodFailure"},
        ],
    }
    if overrides:
        base.update(overrides)
    return base


class GroundTruthTests(unittest.TestCase):
    def test_ground_truth_is_the_service_set_not_the_datapack_name(self):
        self.assertEqual(resolve_ops_lite_ground_truth(injection()), ["profile", "geo"])

    def test_ground_truth_deduplicates_repeated_services(self):
        inj = injection({"ground_truth": [{"service": ["geo"]}, {"service": ["geo", "profile"]}]})
        self.assertEqual(resolve_ops_lite_ground_truth(inj), ["geo", "profile"])

    def test_ground_truth_preserves_first_appearance_order(self):
        inj = injection({"ground_truth": [{"service": ["geo"]}, {"service": ["profile"]}]})
        self.assertEqual(resolve_ops_lite_ground_truth(inj), ["geo", "profile"])

    def test_ground_truth_reads_the_ts0_dict_shape(self):
        # ts0-* cases (TrainTicket shape) carry ground_truth as ONE dict with a
        # service list — dual-label for network faults — not a list of roots.
        inj = {
            "fault_type": 18,
            "ground_truth": {
                "container": ["mysql", "ts-train-service"],
                "service": ["mysql", "ts-train-service"],
                "span": ["mysql", "ts-train-service"],
                "function": None,
                "metric": None,
            },
        }
        self.assertEqual(resolve_ops_lite_ground_truth(inj), ["mysql", "ts-train-service"])

    def test_ground_truth_ignores_non_string_service_entries(self):
        inj = injection({
            "ground_truth": [
                {"service": ["profile", None, 7]},
                {"service": "geo"},  # a bare string, not a list -> refused
            ],
        })
        self.assertEqual(resolve_ops_lite_ground_truth(inj), ["profile"])

    def test_ground_truth_refuses_a_missing_field_rather_than_guessing_from_name(self):
        with self.assertRaises(ValueError):
            resolve_ops_lite_ground_truth(injection({"ground_truth": None}))


class FaultTypeTests(unittest.TestCase):
    def test_fault_type_is_the_injection_string_not_an_integer_index(self):
        self.assertEqual(ops_lite_fault_type(injection()), "hybrid")
        self.assertEqual(ops_lite_fault_type(injection({"fault_type": "PodFailure"})), "PodFailure")

    def test_fault_type_maps_ts0_integer_index(self):
        self.assertEqual(ops_lite_fault_type({"fault_type": 18}), "NetworkLoss")
        self.assertEqual(ops_lite_fault_type({"fault_type": 5}), "HTTPRequestAbort")

    def test_fault_type_refuses_a_missing_field(self):
        with self.assertRaises(ValueError):
            ops_lite_fault_type(injection({"fault_type": None}))

    def test_fault_type_refuses_an_out_of_range_index(self):
        with self.assertRaises(ValueError):
            ops_lite_fault_type({"fault_type": 999})


class CategoryTests(unittest.TestCase):
    def test_category_uses_chaos_type_and_folds_hybrid_to_hybrid(self):
        self.assertEqual(ops_lite_category("hybrid"), "Hybrid")
        self.assertEqual(ops_lite_category("MemoryStress"), "Resource")
        self.assertEqual(ops_lite_category("NetworkDelay"), "Network")

    def test_category_map_is_total_over_the_declared_fault_kinds(self):
        for kind in OPS_LITE_FAULT_CATEGORY:
            self.assertEqual(ops_lite_category(kind), OPS_LITE_FAULT_CATEGORY[kind])

    def test_category_falls_back_to_prefix_and_suffix_rules(self):
        self.assertEqual(ops_lite_category("PodSomethingNew"), "Pod")
        self.assertEqual(ops_lite_category("SomethingStress"), "Resource")
        self.assertEqual(ops_lite_category("MysteryFault"), "MysteryFault")
        self.assertEqual(ops_lite_category(""), "Unknown")

    def test_fault_type_refuses_a_bool(self):
        with self.assertRaises(ValueError):
            ops_lite_fault_type({"fault_type": True})


class EndToEndTests(unittest.TestCase):
    """A synthetic but schema-complete OPS-Lite datapack, so the converter's
    build/convert/main control flow is exercised without the 3.2 GB download."""

    def _write_minimal_case(self, root, name="batch-SYNTHETIC", fault_type="hybrid"):
        import datetime as _dt
        import json as _json
        from pathlib import Path as _Path

        import polars as pl

        case = _Path(root) / name
        case.mkdir(parents=True)
        t0 = _dt.datetime(2026, 5, 1, tzinfo=_dt.timezone.utc)
        metric_cols = {
            "time": [t0, t0 + _dt.timedelta(seconds=1)],
            "metric": ["container.cpu.usage", "container.cpu.usage"],
            "value": [0.1, 0.2],
            "service_name": ["profile", "profile"],
        }
        trace_cols = {
            "time": [t0],
            "trace_id": ["tr"],
            "span_id": ["s1"],
            "parent_span_id": [""],
            "span_name": ["profile.Op"],
            "service_name": ["profile"],
            "duration": [1000],
        }
        log_cols = {
            "time": [t0],
            "service_name": ["profile"],
            "level": ["INFO"],
            "message": ["ok"],
        }
        for n in ("normal_metrics", "abnormal_metrics", "normal_metrics_sum", "abnormal_metrics_sum",
                  "normal_metrics_histogram", "abnormal_metrics_histogram"):
            pl.DataFrame(metric_cols).write_parquet(case / f"{n}.parquet")
        for n in ("normal_traces", "abnormal_traces"):
            pl.DataFrame(trace_cols).write_parquet(case / f"{n}.parquet")
        for n in ("normal_logs", "abnormal_logs"):
            pl.DataFrame(log_cols).write_parquet(case / f"{n}.parquet")
        (case / "injection.json").write_text(_json.dumps({
            "name": name, "fault_type": fault_type,
            "ground_truth": [{"service": ["profile"], "container": ["c"]}],
        }))
        (case / "env.json").write_text(_json.dumps({
            "NORMAL_START": "1777626000", "NORMAL_END": "1777626300",
            "ABNORMAL_START": "1777626300", "ABNORMAL_END": "1777626600",
        }))
        return case

    def test_build_case_emits_fse26_schema(self):
        import json as _json
        import tempfile
        from pathlib import Path as _Path

        from ops_lite_convert import build_case

        with tempfile.TemporaryDirectory() as tmp:
            case = self._write_minimal_case(tmp)
            built = build_case(_Path(case))
        self.assertEqual(built["datapack"], "batch-SYNTHETIC")
        self.assertEqual(built["faultType"], "hybrid")
        self.assertEqual(built["faultCategory"], "Hybrid")
        self.assertEqual(built["groundTruthServices"], ["profile"])
        self.assertIn("metrics", built)
        self.assertIn("logs", built)
        # `traceEdges` is written only when non-empty (absent = not measured,
        # per the loader contract); the synthetic spans are all self-calls.
        self.assertNotIn("traceEdges", built)
        # The emitted JSON must be parseable (no NaN/Infinity tokens).
        _json.loads(_json.dumps(built, allow_nan=False))

    def test_datapack_name_override_reaches_the_case_identity(self):
        import tempfile
        from pathlib import Path as _Path

        from ops_lite_convert import build_case

        with tempfile.TemporaryDirectory() as tmp:
            case = self._write_minimal_case(tmp)
            # The leaderboard mounts this directory at `/input`; the controller
            # passes the real datapack id and the document must carry it.
            built = build_case(_Path(case), datapack_name="batch-OVERRIDE")
        self.assertEqual(built["datapack"], "batch-OVERRIDE")
        self.assertEqual(built["groundTruthServices"], ["profile"])

    def test_empty_datapack_name_override_is_refused(self):
        import tempfile
        from pathlib import Path as _Path

        from ops_lite_convert import build_case

        with tempfile.TemporaryDirectory() as tmp:
            case = self._write_minimal_case(tmp)
            with self.assertRaisesRegex(ValueError, "datapack_name must be a non-empty string"):
                build_case(_Path(case), datapack_name="")

    def test_convert_all_skips_existing_and_reports_counts(self):
        import tempfile
        from pathlib import Path as _Path

        from ops_lite_convert import convert_all

        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp) / "data"
            self._write_minimal_case(root)
            out = _Path(tmp) / "json"
            converted, skipped = convert_all(root, out)
            self.assertEqual((converted, skipped), (1, 0))
            self.assertTrue((out / "batch-SYNTHETIC" / "case.json").exists())
            converted, skipped = convert_all(root, out)
            self.assertEqual((converted, skipped), (0, 1))
            converted, skipped = convert_all(root, out, force=True)
            self.assertEqual((converted, skipped), (1, 0))

    def test_main_converts_and_returns_zero(self):
        import tempfile
        from pathlib import Path as _Path

        from ops_lite_convert import main

        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp) / "data"
            self._write_minimal_case(root)
            out = _Path(tmp) / "json"
            self.assertEqual(main(["--data-dir", str(root), "--out-dir", str(out)]), 0)
            self.assertTrue((out / "batch-SYNTHETIC" / "case.json").exists())

    def test_main_requires_data_dir_and_out_dir(self):
        from ops_lite_convert import main

        with self.assertRaises(SystemExit):
            main([])

    def test_convert_all_limit_takes_only_the_prefix(self):
        import tempfile
        from pathlib import Path as _Path

        from ops_lite_convert import convert_all

        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp) / "data"
            self._write_minimal_case(root, "batch-A")
            self._write_minimal_case(root, "batch-B")
            out = _Path(tmp) / "json"
            converted, skipped = convert_all(root, out, limit=1)
            self.assertEqual((converted, skipped), (1, 0))
            self.assertEqual(len(list(out.glob("*/case.json"))), 1)


if __name__ == "__main__":
    unittest.main()
