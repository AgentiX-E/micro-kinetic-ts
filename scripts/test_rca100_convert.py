"""Unit tests for ``scripts/rca100_convert.py``.

Run with::

    python3 -m unittest discover -s scripts -p 'test_rca100_convert.py'

Every fixture is a real Parquet file built by polars -- the same reader the
converter uses -- so the tests exercise the actual column names and dtypes of
the public RCA-100 v1.0 release rather than a JSON mock of it.
"""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import polars as pl

import rca100_convert as convert


def _write_parquet(path: Path, columns: dict[str, list]) -> None:
    pl.DataFrame(columns).write_parquet(path)


def _metrics_frame(rows: list[dict]) -> dict[str, list]:
    return {
        "time": [r["time"] for r in rows],
        "entity_name": [r.get("entity_name") for r in rows],
        "entity_id": [r.get("entity_id") for r in rows],
        "metric": [r.get("metric", "cpu") for r in rows],
        "value": [r.get("value", 1.0) for r in rows],
    }


def _logs_frame(rows: list[dict]) -> dict[str, list]:
    return {
        "_time_": [r.get("_time_", "") for r in rows],
        "_container_name_": [r.get("_container_name_") for r in rows],
        "_pod_name_": [r.get("_pod_name_") for r in rows],
        "content": [r.get("content", "") for r in rows],
    }


def _traces_frame(rows: list[dict]) -> dict[str, list]:
    return {
        "traceId": [r.get("traceId", "t1") for r in rows],
        "spanId": [r.get("spanId", "s1") for r in rows],
        "parentSpanId": [r.get("parentSpanId", "") for r in rows],
        "serviceName": [r.get("serviceName", "svc") for r in rows],
        "spanName": [r.get("spanName", "op") for r in rows],
        "startTime": [str(r.get("startTime", 0)) for r in rows],
        "duration": [str(r.get("duration", 0)) for r in rows],
        "statusCode": [str(r.get("statusCode", "0")) for r in rows],
    }


def _events_frame(payloads: list[str]) -> dict[str, list]:
    return {"eventId": payloads}


def _alerts_frame(rows: list[dict]) -> dict[str, list]:
    return {
        "id": [r.get("id", "a1") for r in rows],
        "subject": [r.get("subject", "alert") for r in rows],
        "severity": [r.get("severity", "CRITICAL") for r in rows],
        "resource": [r.get("resource", "{}") for r in rows],
        "data": [r.get("data", "{}") for r in rows],
        "time_s": [r.get("time_s", 0) for r in rows],
    }


class TestParseIsoMs(unittest.TestCase):
    def test_zulu_timestamp(self) -> None:
        self.assertEqual(convert.parse_iso_ms("2026-04-25T04:15:32Z"), 1777090532000)

    def test_nanosecond_fraction_is_truncated_to_millis(self) -> None:
        self.assertEqual(convert.parse_iso_ms("2026-04-25T05:18:12.716735+00:00"), 1777094292716)
        self.assertEqual(convert.parse_iso_ms("2026-04-25T13:03:11.009372412+08:00"), 1777093391009)

    def test_short_fraction_is_padded(self) -> None:
        self.assertEqual(convert.parse_iso_ms("2026-04-25T05:18:12.7+00:00"), 1777094292700)

    def test_negative_offset(self) -> None:
        # 05:18:12-02:00 is 07:18:12 UTC.
        self.assertEqual(
            convert.parse_iso_ms("2026-04-25T05:18:12-02:00"),
            convert.parse_iso_ms("2026-04-25T07:18:12Z"),
        )

    def test_empty_and_unparseable_return_zero(self) -> None:
        self.assertEqual(convert.parse_iso_ms(None), 0)
        self.assertEqual(convert.parse_iso_ms(""), 0)
        self.assertEqual(convert.parse_iso_ms("not a timestamp"), 0)


class TestHelpers(unittest.TestCase):
    def test_to_int_and_to_float_degrade_on_bad_input(self) -> None:
        self.assertEqual(convert._to_int("not-an-int"), 0)
        self.assertEqual(convert._to_int(None), 0)
        self.assertEqual(convert._to_float("not-a-float"), 0.0)
        self.assertEqual(convert._to_float(None), 0.0)
        self.assertEqual(convert._to_int("7"), 7)
        self.assertEqual(convert._to_float("2.5"), 2.5)

    def test_window_requires_a_well_formed_pair(self) -> None:
        self.assertIsNone(convert._window_us({}))
        self.assertIsNone(convert._window_us({"alert_window": "nope"}))
        self.assertIsNone(
            convert._window_us(
                {"alert_window": {"start": "2026-04-25T05:18:12Z", "end": "2026-04-25T05:18:00Z"}}
            )
        )
        self.assertEqual(
            convert._window_us(
                {"alert_window": {"start": "2026-04-25T05:18:12Z", "end": "2026-04-25T05:19:12Z"}}
            ),
            (1777094292000 * 1000, 1777094352000 * 1000),
        )

    def test_task_services_tolerates_malformed_topology(self) -> None:
        self.assertEqual(convert._task_services({}), ({}, {}))
        self.assertEqual(convert._task_services({"entities": "nope", "edges": "nope"}), ({}, {}))
        degenerate = {
            "entities": ["not-a-dict", {"id": "1", "name": ""}, {"id": "a", "name": "frontend"}],
            "edges": [
                "not-a-dict",
                {"relation": "calls", "src_type": "apm.service", "src": "unknown", "dst": "b"},
                {"relation": "calls", "src_type": "apm.service", "src": "a", "dst": "unknown"},
            ],
        }
        self.assertEqual(convert._task_services(degenerate), ({"a": "frontend"}, {}))


class TestSeverityAndLevels(unittest.TestCase):
    def test_severity_mapping(self) -> None:
        self.assertEqual(convert.normalise_severity("CRITICAL"), "critical")
        self.assertEqual(convert.normalise_severity("Fatal"), "critical")
        self.assertEqual(convert.normalise_severity("error"), "major")
        self.assertEqual(convert.normalise_severity("minor"), "minor")
        self.assertEqual(convert.normalise_severity("WARNING"), "warning")
        self.assertEqual(convert.normalise_severity("something-else"), "info")
        self.assertEqual(convert.normalise_severity(None), "info")

    def test_log_level_inference(self) -> None:
        self.assertEqual(convert.infer_log_level("plain message"), "INFO")
        self.assertEqual(convert.infer_log_level(None), "INFO")
        self.assertEqual(convert.infer_log_level("Caused by: FATAL error"), "FATAL")
        self.assertEqual(convert.infer_log_level("java.lang.Exception: boom"), "ERROR")
        self.assertEqual(convert.infer_log_level("WARN retrying"), "WARN")
        self.assertEqual(convert.infer_log_level("DEBUG details"), "DEBUG")


class TestConvertMetrics(unittest.TestCase):
    def test_groups_by_entity_and_uses_microseconds(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "metrics.parquet"
            _write_parquet(
                path,
                _metrics_frame(
                    [
                        {"time": 1_500_000, "entity_name": "frontend", "metric": "cpu", "value": 2.5},
                        {"time": 2_500_000, "entity_name": "frontend", "metric": "mem", "value": 3.0},
                        {"time": 1_000_000, "entity_name": "cart", "metric": "cpu", "value": 1.0},
                    ]
                ),
            )
            result = convert.convert_metrics(path)
            self.assertEqual(result.kept, 3)
            self.assertEqual(result.skipped_null_values, 0)
            self.assertEqual(set(result.by_entity), {"frontend", "cart"})
            self.assertEqual(len(result.by_entity["frontend"]), 2)
            self.assertEqual(
                result.by_entity["frontend"][0],
                {"timestamp": 1.5, "metric_name": "cpu", "value": 2.5},
            )

    def test_null_entity_name_falls_back_to_entity_id(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "metrics.parquet"
            _write_parquet(
                path,
                _metrics_frame([{"time": 1_000_000, "entity_name": None, "entity_id": "id-x", "value": 1.0}]),
            )
            result = convert.convert_metrics(path)
            self.assertEqual(list(result.by_entity), ["id-x"])

    def test_null_value_is_skipped_and_counted_not_zeroed(self) -> None:
        # The public release carries null values in `deployment_availability_rate`;
        # converting them to 0.0 would fabricate an availability collapse.
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "metrics.parquet"
            _write_parquet(
                path,
                {
                    "time": [1_000_000, 2_000_000, 3_000_000],
                    "entity_name": ["frontend", "frontend", "frontend"],
                    "metric": ["deployment_availability_rate"] * 3,
                    "value": [1.0, None, 3.0],
                },
            )
            result = convert.convert_metrics(path)
            self.assertEqual(result.kept, 2)
            self.assertEqual(result.skipped_null_values, 1)
            self.assertEqual([p["value"] for p in result.by_entity["frontend"]], [1.0, 3.0])

    def test_non_numeric_timestamp_becomes_zero(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "traces.parquet"
            _write_parquet(
                path,
                {
                    "traceId": ["t"],
                    "spanId": ["s"],
                    "parentSpanId": [""],
                    "serviceName": ["svc"],
                    "spanName": ["op"],
                    "startTime": ["not-a-number"],
                    "duration": ["0"],
                    "statusCode": ["0"],
                },
            )
            rows, _ = convert.convert_traces(path)
            self.assertEqual(rows[0]["startTime"], 0)

    def test_window_and_row_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "metrics.parquet"
            _write_parquet(
                path,
                _metrics_frame(
                    [
                        {"time": 1_000_000, "entity_name": "a"},
                        {"time": 2_000_000, "entity_name": "b"},
                        {"time": 3_000_000, "entity_name": "c"},
                    ]
                ),
            )
            result = convert.convert_metrics(path, window_us=(1_500_000, 3_500_000))
            self.assertEqual(result.kept, 2)
            self.assertEqual(set(result.by_entity), {"b", "c"})
            result = convert.convert_metrics(path, max_rows=1)
            self.assertEqual(result.kept, 1)
            self.assertEqual(set(result.by_entity), {"a"})

    def test_missing_column_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "metrics.parquet"
            _write_parquet(path, {"time": [1_000_000], "entity_name": ["a"], "metric": ["cpu"]})
            with self.assertRaises(ValueError):
                convert.convert_metrics(path)


class TestConvertLogs(unittest.TestCase):
    def test_shapes_rows_and_falls_back_to_pod(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "logs.parquet"
            _write_parquet(
                path,
                _logs_frame(
                    [
                        {"_time_": "2026-04-25T05:18:12.000+00:00", "_container_name_": "frontend", "content": "hi"},
                        {"_time_": "2026-04-25T05:18:12.500+00:00", "_container_name_": None, "_pod_name_": "pod-1", "content": "ERROR x"},
                    ]
                ),
            )
            rows, count = convert.convert_logs(path)
            self.assertEqual(count, 2)
            self.assertEqual(rows[0]["service"], "frontend")
            self.assertEqual(rows[0]["level"], "INFO")
            self.assertEqual(rows[1]["service"], "pod-1")
            self.assertEqual(rows[1]["level"], "ERROR")

    def test_window_and_row_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "logs.parquet"
            _write_parquet(
                path,
                _logs_frame(
                    [
                        {"_time_": "2026-04-25T05:18:12.000+00:00", "_container_name_": "a"},
                        {"_time_": "2026-04-25T05:19:12.000+00:00", "_container_name_": "b"},
                    ]
                ),
            )
            start = convert.parse_iso_ms("2026-04-25T05:18:30+00:00")
            end = convert.parse_iso_ms("2026-04-25T05:20:00+00:00")
            rows, count = convert.convert_logs(path, window_ms=(start, end))
            self.assertEqual(count, 1)
            self.assertEqual(rows[0]["service"], "b")
            rows, count = convert.convert_logs(path, max_rows=1)
            self.assertEqual(count, 1)

    def test_missing_column_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "logs.parquet"
            _write_parquet(path, {"_time_": ["x"], "content": ["c"]})
            with self.assertRaises(ValueError):
                convert.convert_logs(path)


class TestConvertTraces(unittest.TestCase):
    def test_nanoseconds_to_milliseconds_and_status(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "traces.parquet"
            _write_parquet(
                path,
                _traces_frame(
                    [
                        {"startTime": 1_777_000_000_123_456_789, "duration": 4_500_000, "statusCode": "2", "parentSpanId": "p1"},
                        {"startTime": 1_777_000_000_123_456_789, "duration": 1_000_000, "statusCode": "0", "parentSpanId": ""},
                    ]
                ),
            )
            rows, count = convert.convert_traces(path)
            self.assertEqual(count, 2)
            self.assertEqual(rows[0]["startTime"], 1777000000123)
            self.assertEqual(rows[0]["duration"], 4.5)
            self.assertEqual(rows[0]["status"], "ERROR")
            self.assertEqual(rows[0]["parentSpanId"], "p1")
            self.assertEqual(rows[1]["status"], "OK")
            self.assertIsNone(rows[1]["parentSpanId"])

    def test_window_and_row_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "traces.parquet"
            _write_parquet(
                path,
                _traces_frame(
                    [
                        {"startTime": 1_000_000_000, "duration": 1, "statusCode": "0"},
                        {"startTime": 2_000_000_000, "duration": 1, "statusCode": "0"},
                    ]
                ),
            )
            rows, count = convert.convert_traces(path, window_ms=(1_500, 2_500))
            self.assertEqual(count, 1)
            self.assertEqual(rows[0]["startTime"], 2000)
            _, count = convert.convert_traces(path, max_rows=1)
            self.assertEqual(count, 1)

    def test_missing_column_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "traces.parquet"
            _write_parquet(path, {"traceId": ["t"], "spanId": ["s"]})
            with self.assertRaises(ValueError):
                convert.convert_traces(path)


class TestConvertEvents(unittest.TestCase):
    def _payload(self, **overrides: object) -> str:
        payload = {
            "metadata": {"name": "evt-1", "creationTimestamp": "2026-04-25T05:18:12Z"},
            "involvedObject": {"name": "frontend-0", "namespace": "cms-demo", "kind": "Pod"},
            "reason": "BackOff",
            "message": "restarting",
            "type": "Warning",
            "source": {"component": "kubelet", "host": "node-1"},
            "lastTimestamp": "2026-04-25T05:19:00Z",
        }
        payload.update(overrides)
        return json.dumps(payload)

    def test_parses_k8s_payload(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "events.parquet"
            _write_parquet(path, _events_frame([self._payload()]))
            rows, count = convert.convert_events(path)
            self.assertEqual(count, 1)
            row = rows[0]
            self.assertEqual(row["eventId"], "evt-1")
            self.assertEqual(row["service"], "frontend-0")
            self.assertEqual(row["eventType"], "BackOff")
            self.assertEqual(row["severity"], "warning")
            self.assertEqual(row["description"], "restarting")
            self.assertEqual(row["timestamp"], convert.parse_iso_ms("2026-04-25T05:19:00Z"))
            self.assertEqual(row["tags"]["namespace"], "cms-demo")

    def test_falls_back_through_timestamps_and_handles_bad_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "events.parquet"
            bad = self._payload(lastTimestamp=None, firstTimestamp="2026-04-25T05:17:00Z")
            fallback = self._payload(lastTimestamp=None, firstTimestamp=None, eventTime=None)
            _write_parquet(path, _events_frame([bad, fallback, "not json", "[]"]))
            rows, count = convert.convert_events(path)
            self.assertEqual(count, 4)
            self.assertEqual(rows[0]["timestamp"], convert.parse_iso_ms("2026-04-25T05:17:00Z"))
            self.assertEqual(rows[1]["timestamp"], convert.parse_iso_ms("2026-04-25T05:18:12Z"))
            self.assertEqual(rows[2]["service"], "unknown")
            self.assertEqual(rows[3]["severity"], "info")

    def test_window_and_row_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "events.parquet"
            _write_parquet(path, _events_frame([self._payload(), self._payload()]))
            start = convert.parse_iso_ms("2026-04-25T05:18:30Z")
            end = convert.parse_iso_ms("2026-04-25T05:20:00Z")
            _, count = convert.convert_events(path, window_ms=(start, end))
            self.assertEqual(count, 2)
            _, count = convert.convert_events(
                path, window_ms=(convert.parse_iso_ms("2026-04-25T06:00:00Z"), convert.parse_iso_ms("2026-04-25T06:01:00Z"))
            )
            self.assertEqual(count, 0)
            _, count = convert.convert_events(path, max_rows=1)
            self.assertEqual(count, 1)

    def test_missing_column_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "events.parquet"
            _write_parquet(path, {"pod_name": ["p"]})
            with self.assertRaises(ValueError):
                convert.convert_events(path)


class TestConvertAlerts(unittest.TestCase):
    def test_reads_details_and_resolves_entity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "alerts.parquet"
            _write_parquet(
                path,
                _alerts_frame(
                    [
                        {
                            "id": "a1",
                            "subject": "checkout errors",
                            "severity": "CRITICAL",
                            "resource": json.dumps({"entity": {"entity_id": "e-1"}}),
                            "data": json.dumps({"detailValue": [{"value": 6180.0, "thresholdValue": 10.0}]}),
                            "time_s": 1_777_094_426,
                        }
                    ]
                ),
            )
            rows, count = convert.convert_alerts(path, entity_names={"e-1": "checkout"})
            self.assertEqual(count, 1)
            row = rows[0]
            self.assertEqual(row["service"], "checkout")
            self.assertEqual(row["value"], 6180.0)
            self.assertEqual(row["threshold"], 10.0)
            self.assertEqual(row["severity"], "critical")
            self.assertEqual(row["timestamp"], 1_777_094_426_000)

    def test_bad_payloads_degrade_to_defaults(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "alerts.parquet"
            _write_parquet(
                path,
                _alerts_frame(
                    [
                        {"resource": "not json", "data": "not json", "subject": "s"},
                        {"resource": "{}", "data": json.dumps({"detailValue": []}), "subject": "s"},
                        {"resource": json.dumps({"entity": {"entity_id": "missing"}}), "data": "{}", "subject": "s"},
                    ]
                ),
            )
            rows, count = convert.convert_alerts(path, entity_names={})
            self.assertEqual(count, 3)
            self.assertEqual(rows[0]["value"], 0.0)
            self.assertEqual(rows[1]["threshold"], 0.0)
            self.assertEqual(rows[2]["service"], "s")

    def test_window_and_row_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "alerts.parquet"
            _write_parquet(path, _alerts_frame([{"time_s": 100}, {"time_s": 200}]))
            _, count = convert.convert_alerts(path, window_ms=(150_000, 250_000))
            self.assertEqual(count, 1)
            _, count = convert.convert_alerts(path, max_rows=1)
            self.assertEqual(count, 1)

    def test_missing_column_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "alerts.parquet"
            _write_parquet(path, {"id": ["a"], "subject": ["s"]})
            with self.assertRaises(ValueError):
                convert.convert_alerts(path)


class TestConvertCase(unittest.TestCase):
    def _build_case(self, root: Path) -> Path:
        case = root / "t001"
        case.mkdir(parents=True)
        (case / "task.json").write_text(
            json.dumps(
                {
                    "task_id": "t001",
                    "alert_window": {
                        "start": "2026-04-25T05:18:12.716735+00:00",
                        "end": "2026-04-25T05:28:12.716735+00:00",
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
                        {"id": "3", "type": "apm.external.database", "name": "redis:6379"},
                    ],
                    "edges": [
                        {"src": "1", "src_type": "apm.service", "dst": "2", "dst_type": "apm.service", "relation": "calls"},
                        {"src": "1", "src_type": "apm.service", "dst": "3", "dst_type": "apm.external.database", "relation": "calls"},
                        {"src": "1", "src_type": "apm.service", "dst": "2", "dst_type": "apm.service", "relation": "calls"},
                        {"src": "1", "src_type": "k8s.ingress", "dst": "2", "dst_type": "apm.service", "relation": "calls"},
                        {"src": "1", "src_type": "apm.service", "dst": "2", "dst_type": "apm.service", "relation": "hosts"},
                    ],
                }
            ),
            "utf-8",
        )
        _write_parquet(
            case / "metrics.parquet",
            _metrics_frame([{"time": 1_777_094_292_000_000, "entity_name": "frontend", "metric": "cpu", "value": 1.0}]),
        )
        _write_parquet(
            case / "logs.parquet",
            _logs_frame([{"_time_": "2026-04-25T05:18:13.000+00:00", "_container_name_": "frontend", "content": "hi"}]),
        )
        _write_parquet(
            case / "traces.parquet",
            _traces_frame([{"startTime": 1_777_094_292_000_000_000, "duration": 1_000_000, "statusCode": "0"}]),
        )
        _write_parquet(case / "events.parquet", _events_frame([json.dumps({"metadata": {"name": "e"}, "type": "Normal"})]))
        _write_parquet(
            case / "alerts.parquet",
            _alerts_frame(
                [
                    {
                        "resource": json.dumps({"entity": {"entity_id": "1"}}),
                        "data": json.dumps({"detailValue": [{"value": 3.0, "thresholdValue": 1.0}]}),
                        "time_s": 1_777_094_426,
                    }
                ]
            ),
        )
        return case

    def test_end_to_end_writes_every_document(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = self._build_case(root)
            out = root / "out"
            report = convert.convert_case(case, out)

            self.assertEqual(report["caseId"], "t001")
            self.assertFalse(report["windowOnly"])
            self.assertEqual(report["metricEntities"], 1)
            self.assertEqual(report["logs"], 1)
            self.assertEqual(report["traces"], 1)
            self.assertEqual(report["events"], 1)
            self.assertEqual(report["alerts"], 1)
            self.assertEqual(report["services"], 1)
            self.assertEqual(report["edges"], 2)
            self.assertEqual(report["metricNullValues"], 0)

            self.assertEqual(json.loads((out / "metrics.json").read_text("utf-8"))["frontend"][0]["metric_name"], "cpu")
            self.assertEqual(json.loads((out / "topology.json").read_text("utf-8")), {"frontend": ["cart", "redis:6379"]})
            self.assertEqual((out / "inject_time.txt").read_text("utf-8"), "1777094292")
            self.assertEqual(json.loads((out / "conversion_report.json").read_text("utf-8")), report)

    def test_window_only_restricts_rows(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = self._build_case(root)
            # Move the log outside the task window; the window is the task's own.
            _write_parquet(
                case / "logs.parquet",
                _logs_frame([{"_time_": "2026-04-25T06:00:00.000+00:00", "_container_name_": "frontend", "content": "hi"}]),
            )
            report = convert.convert_case(case, root / "out", window_only=True, max_rows=1)
            self.assertTrue(report["windowOnly"])
            self.assertEqual(report["maxRows"], 1)
            self.assertEqual(report["logs"], 0)
            self.assertEqual(report["logs"], 0)

    def test_missing_task_and_topology_tolerated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = self._build_case(root)
            (case / "task.json").unlink()
            (case / "topology.json").unlink()
            report = convert.convert_case(case, root / "out")
            self.assertEqual(report["caseId"], "t001")
            self.assertFalse(report["windowOnly"])
            self.assertEqual(json.loads((root / "out" / "topology.json").read_text("utf-8")), {})
            self.assertEqual((root / "out" / "inject_time.txt").read_text("utf-8"), "0")

    def test_null_metric_values_are_reported(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = self._build_case(root)
            _write_parquet(
                case / "metrics.parquet",
                _metrics_frame(
                    [
                        {"time": 1_777_094_292_000_000, "entity_name": "frontend", "metric": "up", "value": 1.0},
                        {"time": 1_777_094_292_000_000, "entity_name": "frontend", "metric": "up", "value": None},
                    ]
                ),
            )
            report = convert.convert_case(case, root / "out")
            self.assertEqual(report["metricRows"], 1)
            self.assertEqual(report["metricNullValues"], 1)

    def test_non_object_topology_is_ignored(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = self._build_case(root)
            (case / "topology.json").write_text("[]", "utf-8")
            report = convert.convert_case(case, root / "out")
            self.assertEqual(report["services"], 0)
            self.assertEqual(json.loads((root / "out" / "topology.json").read_text("utf-8")), {})


class TestMain(unittest.TestCase):
    def test_main_prints_the_report(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = TestConvertCase()._build_case(root)
            out = root / "out"
            buffer = io.StringIO()
            with contextlib.redirect_stdout(buffer):
                status = convert.main(["--case", str(case), "--out", str(out), "--window-only", "--max-rows", "1"])
            self.assertEqual(status, 0)
            report = json.loads(buffer.getvalue())
            self.assertTrue(report["windowOnly"])
            self.assertEqual(report["maxRows"], 1)


if __name__ == "__main__":
    unittest.main()
