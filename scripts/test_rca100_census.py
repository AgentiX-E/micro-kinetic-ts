"""Unit tests for ``scripts/rca100_census.py``.

Run with::

    python3 -m unittest discover -s scripts -p 'test_rca100_census.py'

Every fixture is a real release directory built from polars-written Parquet
files, so the census is exercised against the same reader and the same file
names as the public RCA-100 v1.0 release.
"""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import polars as pl

import rca100_census as census


def _write_case(
    root: Path,
    case_id: str,
    *,
    in_window: bool = True,
    metrics_in_window: bool | None = None,
    logs_content: str = "hello",
) -> Path:
    """Write one minimal task directory with all seven release files."""
    case = root / case_id
    case.mkdir(parents=True, exist_ok=True)
    (case / "task.json").write_text(
        json.dumps(
            {
                "task_id": case_id,
                "alert_window": {
                    "start": "2026-04-25T05:18:12.000+00:00",
                    "end": "2026-04-25T05:28:12.000+00:00",
                },
            }
        ),
        "utf-8",
    )
    (case / "topology.json").write_text(
        json.dumps(
            {
                "entities": [
                    {"id": "1", "type": "apm.service", "name": "frontend"},
                    {"id": "2", "type": "apm.service", "name": "cart"},
                ],
                "edges": [
                    {
                        "src": "1",
                        "src_type": "apm.service",
                        "dst": "2",
                        "dst_type": "apm.service",
                        "relation": "calls",
                    }
                ],
            }
        ),
        "utf-8",
    )
    metric_in_window = in_window if metrics_in_window is None else metrics_in_window
    if in_window:
        log_time = "2026-04-25T05:18:13.000+00:00"
        trace_times = ["1777094293000000000"]
        trace_ids = ["t1"]
        alert_time = 1_777_094_426
        metric_time = 1_777_094_292_000_000
        event_time = "2026-04-25T05:18:13Z"
    else:
        log_time = "2026-04-25T06:18:13.000+00:00"
        trace_times = ["1777094293000000000", "1777094293001000000"]
        trace_ids = ["t1", "t2"]
        alert_time = 1_777_100_000
        metric_time = 1_777_094_292_000_000
        event_time = "2026-04-25T06:18:13Z"
    if not metric_in_window:
        metric_time += 3_600_000_000
    pl.DataFrame(
        {
            "time": [metric_time],
            "entity_name": ["frontend"],
            "entity_id": ["1"],
            "metric": ["cpu"],
            "value": [1.0],
        }
    ).write_parquet(case / "metrics.parquet")
    pl.DataFrame(
        {
            "_time_": [log_time],
            "_container_name_": ["frontend"],
            "_pod_name_": [None],
            "content": [logs_content],
        }
    ).write_parquet(case / "logs.parquet")
    count = len(trace_times)
    pl.DataFrame(
        {
            "traceId": trace_ids,
            "spanId": [f"s{i}" for i in range(count)],
            "parentSpanId": ["" for _ in range(count)],
            "serviceName": ["frontend" for _ in range(count)],
            "spanName": ["GET /" for _ in range(count)],
            "startTime": trace_times,
            "duration": ["1000000" for _ in range(count)],
            "statusCode": ["0" for _ in range(count)],
        }
    ).write_parquet(case / "traces.parquet")
    pl.DataFrame(
        {
            "eventId": [
                json.dumps(
                    {
                        "metadata": {"name": "e"},
                        "type": "Normal",
                        "lastTimestamp": event_time,
                    }
                )
            ]
        }
    ).write_parquet(case / "events.parquet")
    pl.DataFrame(
        {
            "id": ["a1"],
            "subject": ["alert"],
            "severity": ["CRITICAL"],
            "resource": [json.dumps({"entity": {"entity_id": "1"}})],
            "data": [json.dumps({"detailValue": [{"value": 3.0, "thresholdValue": 1.0}]})],
            "time_s": [alert_time],
        }
    ).write_parquet(case / "alerts.parquet")
    return case


def _listing(cases: dict[str, Path]) -> str:
    """Render an OSS ``ListBucketResult`` whose sizes match the files on disk."""
    parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<ListBucketResult><Name>aiops-benchmark</Name><IsTruncated>false</IsTruncated>",
    ]
    for case_id, case in cases.items():
        for path in sorted(case.iterdir()):
            parts.append(
                "<Contents>"
                f"<Key>rca/rca100/v1.0/cases/{case_id}/{path.name}</Key>"
                f"<Size>{path.stat().st_size}</Size>"
                "</Contents>"
            )
    parts.append("</ListBucketResult>")
    return "".join(parts)


def _served(cases: dict[str, Path]) -> dict[str, int]:
    return {
        f"{case_id}/{path.name}": path.stat().st_size
        for case_id, case in cases.items()
        for path in sorted(case.iterdir())
    }


def _summary(cases: dict[str, Path]) -> dict:
    """A summary.json whose per_case block mirrors the fixture directory."""
    per_case = {}
    for case_id, case in cases.items():
        files = {}
        for path in sorted(case.iterdir()):
            files[path.stem] = {"bytes": path.stat().st_size}
        per_case[case_id] = {"files": files}
    return {"per_case": per_case}


def _codes(entries: list[dict]) -> set[str]:
    return {v["code"] for v in entries}


class TestCheckEntry(unittest.TestCase):
    def _entry(self, **overrides: object) -> dict:
        base: dict[str, object] = {
            "metricEntities": 2,
            "metricRows": 10,
            "metricNullValues": 0,
            "logs": 5,
            "traces": 5,
            "events": 1,
            "alerts": 1,
            "services": 1,
            "edges": 1,
        }
        base.update(overrides)
        return base

    def test_healthy_entry_has_no_violations_or_notes(self) -> None:
        violations, notes = census.check_entry(self._entry())
        self.assertEqual(violations, [])
        self.assertEqual(notes, [])

    def test_required_counters_must_be_positive(self) -> None:
        for key, code in (
            ("metricEntities", "EMPTY_METRIC_ENTITIES"),
            ("traces", "EMPTY_TRACES"),
            ("services", "EMPTY_SERVICES"),
        ):
            with self.subTest(key=key):
                violations, _ = census.check_entry(self._entry(**{key: 0}))
                self.assertEqual(_codes(violations), {code})
                self.assertIn(key, violations[0]["message"])

    def test_zero_optional_counters_are_recorded_as_notes(self) -> None:
        violations, notes = census.check_entry(self._entry(logs=0, events=0, alerts=0))
        self.assertEqual(violations, [])
        self.assertEqual(_codes(notes), {"ZERO_LOGS", "ZERO_EVENTS", "ZERO_ALERTS"})

    def test_negative_counter_is_a_violation(self) -> None:
        violations, _ = census.check_entry(self._entry(edges=-1))
        self.assertEqual(_codes(violations), {"NEGATIVE_COUNTER"})

    def test_missing_or_non_integer_counter_is_a_violation(self) -> None:
        broken = self._entry()
        broken.pop("logs")
        violations, _ = census.check_entry(broken)
        self.assertEqual(_codes(violations), {"MISSING_COUNTER"})
        violations, _ = census.check_entry(self._entry(alerts="many"))
        self.assertEqual(_codes(violations), {"MISSING_COUNTER"})


class TestCaseDirs(unittest.TestCase):
    def test_lists_only_directories_in_name_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "t002").mkdir()
            (root / "t001").mkdir()
            (root / "notes.txt").write_text("x", "utf-8")
            self.assertEqual([p.name for p in census.case_dirs(root)], ["t001", "t002"])


class TestCensusCase(unittest.TestCase):
    def test_measures_one_case_and_writes_outputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = _write_case(root, "t001")
            entry = census.census_case(case, root / "out" / "t001", window_only=True)
            self.assertEqual(entry["caseId"], "t001")
            self.assertEqual(entry["metricEntities"], 1)
            self.assertEqual(entry["metricRows"], 1)
            self.assertEqual(entry["logs"], 1)
            self.assertEqual(entry["traces"], 1)
            self.assertEqual(entry["events"], 1)
            self.assertEqual(entry["alerts"], 1)
            self.assertEqual(entry["services"], 1)
            self.assertEqual(entry["edges"], 1)
            self.assertEqual(entry["violations"], [])
            self.assertEqual(entry["notes"], [])
            self.assertTrue((root / "out" / "t001" / "conversion_report.json").exists())

    def test_window_only_drops_rows_and_records_notes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = _write_case(root, "t001", in_window=False, metrics_in_window=False)
            entry = census.census_case(case, root / "out", window_only=True)
            self.assertEqual(entry["logs"], 0)
            self.assertEqual(entry["alerts"], 0)
            self.assertEqual(entry["metricRows"], 0)
            self.assertEqual(_codes(entry["notes"]), {"ZERO_LOGS", "ZERO_EVENTS", "ZERO_ALERTS"})
            # every metric sample fell outside the alert window, so the metric channel is empty:
            # an empty required channel is a violation, not a note, because a case with no
            # in-window metric has no evidence in the channel the engine relies on most.
            self.assertEqual(_codes(entry["violations"]), {"EMPTY_METRIC_ENTITIES"})


class TestWorker(unittest.TestCase):
    def test_pool_entry_point_runs_one_case(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = _write_case(root, "t001")
            entry = census._worker((str(case), str(root / "out"), True, 3))
            self.assertEqual(entry["caseId"], "t001")
            self.assertEqual(entry["logs"], 1)


class TestCensus(unittest.TestCase):
    def test_two_case_release_totals_and_zero_facts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            cases = {
                "t001": _write_case(cases_root, "t001"),
                "t002": _write_case(cases_root, "t002", in_window=False, metrics_in_window=True),
            }
            report = census.census(
                cases_root,
                root / "out",
                window_only=True,
                summary=_summary(cases),
                served=_served(cases),
            )
            self.assertTrue(report["ok"], report["violations"])
            self.assertEqual(report["cases"], 2)
            self.assertEqual(report["totals"]["metricEntities"], 2)
            self.assertEqual(report["totals"]["logs"], 1)
            self.assertEqual(report["totals"]["alerts"], 1)
            self.assertEqual(report["zeroFactCases"]["logs"], ["t002"])
            self.assertEqual(report["zeroFactCases"]["alerts"], ["t002"])
            self.assertEqual(report["zeroFactCases"]["events"], ["t002"])
            self.assertEqual(report["violations"], [])
            self.assertEqual(
                [(n["caseId"], n["code"]) for n in report["notes"]],
                [
                    ("t002", "ZERO_LOGS"),
                    ("t002", "ZERO_EVENTS"),
                    ("t002", "ZERO_ALERTS"),
                ],
            )

    def test_non_object_per_case_block_flags_every_directory_as_extra(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            _write_case(cases_root, "t001")
            report = census.census(cases_root, root / "out", window_only=True, summary={"per_case": []})
            self.assertEqual(_codes(report["violations"]), {"RELEASE_CASE_EXTRA"})

    def test_missing_and_extra_case_directories_are_violations(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            cases = {"t001": _write_case(cases_root, "t001")}
            _write_case(cases_root, "t900")
            summary = _summary(cases)
            summary["per_case"]["t002"] = {"files": {}}
            report = census.census(cases_root, root / "out", window_only=True, summary=summary)
            codes = _codes(report["violations"])
            self.assertIn("RELEASE_CASE_MISSING", codes)
            self.assertIn("RELEASE_CASE_EXTRA", codes)
            self.assertFalse(report["ok"])

    def test_served_listing_checks_file_size(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            cases = {"t001": _write_case(cases_root, "t001")}
            served = _served(cases)
            served["t001/metrics.parquet"] += 7
            report = census.census(cases_root, root / "out", window_only=True, served=served)
            codes = _codes(report["violations"])
            self.assertEqual(codes, {"CASE_FILE_SIZE"})
            message = report["violations"][0]["message"]
            self.assertIn("metrics.parquet", message)
            self.assertIn("the listing serves", message)
            self.assertFalse(report["ok"])

    def test_disk_check_reports_a_missing_release_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = _write_case(root, "t001")
            served = _served({"t001": case})
            (case / "events.parquet").unlink()
            violations = census.check_disk(case, "t001", served)
            self.assertEqual(_codes(violations), {"CASE_FILE_MISSING"})
            self.assertIn("events.parquet", violations[0]["message"])

    def test_disk_check_without_a_listing_only_checks_presence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = _write_case(root, "t001")
            self.assertEqual(census.check_disk(case, "t001", None), [])

    def test_served_entry_absent_from_listing_is_a_violation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            cases = {"t001": _write_case(cases_root, "t001")}
            served = _served(cases)
            del served["t001/task.json"]
            report = census.census(cases_root, root / "out", window_only=True, served=served)
            self.assertIn("CASE_FILE_UNLISTED", _codes(report["violations"]))

    def test_parallel_jobs_match_the_serial_result(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            _write_case(cases_root, "t001")
            _write_case(cases_root, "t002")
            serial = census.census(cases_root, root / "out1", window_only=True)
            parallel = census.census(cases_root, root / "out2", window_only=True, jobs=2)
            self.assertEqual(parallel["totals"], serial["totals"])
            self.assertEqual([e["caseId"] for e in parallel["entries"]], ["t001", "t002"])

    def test_max_rows_is_forwarded_to_the_converter(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            cases = {
                "t001": _write_case(cases_root, "t001"),
                "t002": _write_case(cases_root, "t002"),
            }
            for path in cases.values():
                frame = pl.read_parquet(path / "metrics.parquet")
                pl.concat([frame, frame]).write_parquet(path / "metrics.parquet")
            report = census.census(
                cases_root, root / "out", window_only=True, max_rows=1
            )
            self.assertEqual(report["totals"]["metricRows"], 2)
            self.assertEqual(report["maxRows"], 1)


class TestMain(unittest.TestCase):
    def test_clean_release_exits_zero_with_summary_and_listing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            cases = {"t001": _write_case(cases_root, "t001")}
            summary_path = root / "summary.json"
            summary_path.write_text(json.dumps(_summary(cases)), "utf-8")
            listing_path = root / "listing.xml"
            listing_path.write_text(_listing(cases), "utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                status = census.main(
                    [
                        "--cases",
                        str(cases_root),
                        "--out",
                        str(root / "out"),
                        "--window-only",
                        "--summary",
                        str(summary_path),
                        "--listing",
                        str(listing_path),
                        "--jobs",
                        "1",
                    ]
                )
            self.assertEqual(status, 0)
            report = json.loads(out.getvalue())
            self.assertTrue(report["ok"])
            self.assertEqual(report["cases"], 1)

    def test_violations_exit_nonzero_and_print_the_report(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_root = root / "cases"
            cases = {"t001": _write_case(cases_root, "t001")}
            served = _served(cases)
            served["t001/topology.json"] = 1
            listing_path = root / "listing.xml"
            topology_size = (cases["t001"] / "topology.json").stat().st_size
            listing_path.write_text(
                _listing(cases).replace(f"<Size>{topology_size}</Size>", "<Size>1</Size>", 1),
                "utf-8",
            )
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                status = census.main(
                    [
                        "--cases",
                        str(cases_root),
                        "--out",
                        str(root / "out"),
                        "--window-only",
                        "--listing",
                        str(listing_path),
                    ]
                )
            self.assertEqual(status, 1)
            self.assertIn("CASE_FILE_SIZE", _codes(json.loads(out.getvalue())["violations"]))


if __name__ == "__main__":
    unittest.main()
