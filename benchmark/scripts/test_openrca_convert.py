"""Tests for the OpenRCA ICLR'25 telemetry-window converter.

The converter turns raw corpus telemetry into per-query case JSON for the
TypeScript engine runner. These tests pin the query-instruction parser against
all four shipped query files, the three systems' telemetry schemas, the shard
row-id contract and the error paths that must fail loudly rather than emit a
smaller population.

Run with::

    python3 -m unittest discover -s scripts -p 'test_openrca_convert.py'
"""

from __future__ import annotations

import csv
import json
import tempfile
import unittest
from pathlib import Path

import openrca_convert as conv
import openrca_eval as ev

FIXTURES = Path(__file__).parent / "fixtures" / "openrca"
SYSTEM_FILES = {
    "Bank": "Bank.query.csv",
    "Market-cb1": "Market-cloudbed-1.query.csv",
    "Market-cb2": "Market-cloudbed-2.query.csv",
    "Telecom": "Telecom.query.csv",
}


def write_csv(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.strip() + "\n", encoding="utf-8")


class InstructionParsingTests(unittest.TestCase):
    def test_parses_from_to_phrase(self):
        window = conv.parse_instruction(
            "On March 4, 2021, within the time range of 14:30 to 15:00, a single failure "
            "was detected. Please identify the occurrence time.",
            row_id=7,
        )
        self.assertEqual(window.date, "2021_03_04")
        self.assertEqual(window.failure_count, 1)
        self.assertEqual(window.start_ms, 1614839400000)
        self.assertEqual(window.end_ms, 1614841200000)
        self.assertEqual(window.window_start_ms, window.start_ms - conv.DEFAULT_PRE_ROLL_MS)
        self.assertEqual(window.window_end_ms, window.end_ms + conv.DEFAULT_POST_ROLL_MS)

    def test_parses_between_and_phrase(self):
        window = conv.parse_instruction(
            "On April 11, 2020, between 02:00 and 02:30, a failure occurred in the system. "
            "The number of failures recorded within this time range is 1."
        )
        self.assertEqual(window.date, "2020_04_11")
        self.assertEqual(window.failure_count, 1)

    def test_counts_two_failures(self):
        window = conv.parse_instruction(
            "The cloud service system, cloudbed-1, encountered two failures within the "
            "time range of March 20, 2022, from 12:00 to 12:30."
        )
        self.assertEqual(window.failure_count, 2)

    def test_counts_failures_with_modifier_between_number_and_noun(self):
        cases = [
            "Two system failures were reported within the time range of March 7, 2021, "
            "from 16:00 to 16:30. The specific component that caused these failures is unknown.",
            "During the time range of March 4, 2021, from 19:30 to 20:00, there were two "
            "recorded failures in the system. However, the exact component remains unknown.",
            "On March 10, 2021, between 15:00 and 15:30, two system failures were encountered. "
            "The components responsible remain unknown.",
            "The system cloudbed-1 experienced two failures within the time range of "
            "March 20, 2022, from 13:30 to 14:00. The exact time is unknown.",
        ]
        for instruction in cases:
            with self.subTest(instruction=instruction[:40]):
                self.assertEqual(conv.parse_instruction(instruction).failure_count, 2)

    def test_counts_declared_word_number(self):
        window = conv.parse_instruction(
            "On May 22, 2020, from 01:00 to 01:30, the number of failures recorded "
            "within this time range is two."
        )
        self.assertEqual(window.failure_count, 2)

    def test_rejects_missing_date(self):
        with self.assertRaisesRegex(ValueError, "no calendar date"):
            conv.parse_instruction("During 00:00 to 00:30 there was a failure.")

    def test_rejects_missing_time_range(self):
        with self.assertRaisesRegex(ValueError, "no time range"):
            conv.parse_instruction("On May 22, 2020 there was a failure.")

    def test_rejects_non_increasing_time_range(self):
        with self.assertRaisesRegex(ValueError, "not increasing"):
            conv.parse_instruction("On May 22, 2020, from 10:00 to 10:00 there was a failure.")

    def test_cross_midnight_same_day_rolls_forward(self):
        window = conv.parse_instruction(
            "On March 12, 2021, from 23:30 to 00:00, there was a failure."
        )
        self.assertEqual(window.end_ms - window.start_ms, 30 * 60 * 1000)

    def test_cross_midnight_explicit_end_date(self):
        window = conv.parse_instruction(
            "On March 6, 2021, from 23:30 to March 7, 2021, at 00:00, there was a failure."
        )
        self.assertEqual(window.date, "2021_03_06")
        self.assertEqual(window.end_ms - window.start_ms, 30 * 60 * 1000)

    def test_rejects_zero_failure_count(self):
        with self.assertRaisesRegex(ValueError, "must be positive"):
            conv.parse_instruction("On May 22, 2020, from 10:00 to 10:30, 0 failures happened.")

    def test_parse_duration_word_and_number(self):
        self.assertEqual(conv.parse_duration_word("two"), 2)
        self.assertEqual(conv.parse_duration_word("Three"), 3)
        self.assertEqual(conv.parse_duration_word("4"), 4)


class QueryFileTests(unittest.TestCase):
    def test_all_shipped_queries_parse_and_cover_expected_counts(self):
        expected = {
            "Bank.query.csv": 136,
            "Market-cloudbed-1.query.csv": 70,
            "Market-cloudbed-2.query.csv": 78,
            "Telecom.query.csv": 51,
        }
        for filename, count in expected.items():
            windows = conv.parse_query_rows(FIXTURES / filename)
            self.assertEqual(len(windows), count, filename)
            self.assertTrue(all(1 <= w.failure_count <= 2 for w in windows))
            self.assertTrue(all(1 <= w.task_index <= 7 for w in windows))

    def test_shipped_failure_counts_match_scoring_points(self):
        for filename in SYSTEM_FILES.values():
            windows = conv.parse_query_rows(FIXTURES / filename)
            with (FIXTURES / filename).open(newline="", encoding="utf-8") as handle:
                rows = list(csv.DictReader(handle))
            self.assertEqual(len(windows), len(rows), filename)
            for window, row in zip(windows, rows):
                points = ev.parse_scoring_points(row["scoring_points"])
                expected = max(
                    len(points.components),
                    len(points.reasons),
                    len(points.times),
                    1,
                )
                self.assertEqual(
                    window.failure_count,
                    expected,
                    f"{filename} row {window.row_id}",
                )

    def test_date_filter_keeps_global_row_ids(self):
        windows = conv.parse_query_rows(
            FIXTURES / "Telecom.query.csv", dates={"2020_04_11"}
        )
        self.assertEqual([w.row_id for w in windows], [0, 1, 2, 3, 4, 5])
        self.assertTrue(all(w.date == "2020_04_11" for w in windows))

    def test_invalid_task_index_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "query.csv"
            write_csv(
                path,
                "task_index,instruction,scoring_points\n"
                "task_x,\"On May 22, 2020, from 00:00 to 00:30 one failure\",x",
            )
            with self.assertRaisesRegex(ValueError, "invalid task_index"):
                conv.parse_query_rows(path)


class EntityAndNumberTests(unittest.TestCase):
    def test_normalize_entity_keeps_non_market_ids(self):
        self.assertEqual(conv.normalize_entity("Bank", " Tomcat01 "), "Tomcat01")
        self.assertEqual(conv.normalize_entity("Telecom", "docker_001"), "docker_001")
        self.assertEqual(conv.normalize_entity("Bank", None), "")

    def test_normalize_entity_market_shapes(self):
        self.assertEqual(conv.normalize_entity("Market", "node-1.adservice-0"), "adservice-0")
        self.assertEqual(conv.normalize_entity("Market", "node-1"), "node-1")
        self.assertEqual(conv.normalize_entity("Market", "adservice-grpc"), "adservice")
        self.assertEqual(conv.normalize_entity("Market", "adservice.ts:8088"), "adservice")
        self.assertEqual(
            conv.normalize_entity("Market", "cartservice-1.source.cartservice.redis-cart"),
            "cartservice-1",
        )
        self.assertEqual(
            conv.normalize_entity(
                "Market", "cartservice2-0.destination.checkoutservice2.cartservice2"
            ),
            "cartservice2-0",
        )
        self.assertEqual(
            conv.normalize_entity("Market", "node-1.adservice-0.destination.frontend.adservice"),
            "node-1.adservice-0",
        )

    def test_parse_number(self):
        self.assertEqual(conv.parse_number("1.5"), 1.5)
        self.assertIsNone(conv.parse_number(""))
        self.assertIsNone(conv.parse_number(None))
        self.assertIsNone(conv.parse_number("nope"))
        self.assertIsNone(conv.parse_number("nan"))

    def test_timestamp_units(self):
        self.assertEqual(conv.timestamp_ms("Bank", "1614787200", kind="metric"), 1614787200000)
        self.assertEqual(conv.timestamp_ms("Market", "1647705600", kind="metric"), 1647705600000)
        self.assertEqual(conv.timestamp_ms("Telecom", "1586534423000", kind="metric"), 1586534423000)
        self.assertEqual(conv.timestamp_ms("Bank", "1614787199628", kind="trace"), 1614787199628)
        self.assertIsNone(conv.timestamp_ms("Bank", "0", kind="metric"))
        self.assertIsNone(conv.timestamp_ms("Bank", None, kind="metric"))

    def test_error_log_level(self):
        self.assertEqual(conv.error_log_level("Connection refused"), "ERROR")
        self.assertEqual(conv.error_log_level("slow warning"), "WARN")
        self.assertIsNone(conv.error_log_level("all good"))


class MetricAndTraceTests(unittest.TestCase):
    def test_metric_row_events_skips_app_and_malformed(self):
        self.assertEqual(
            conv.metric_row_events(
                "Bank", "metric_app.csv", {"timestamp": "1", "tc": "x", "rr": "1"}
            ),
            [],
        )
        self.assertEqual(
            conv.metric_row_events("Bank", "metric_container.csv", {"kpi_name": "x"}),
            [],
        )
        self.assertEqual(
            conv.metric_row_events(
                "Bank", "other.csv", {"timestamp": "1", "cmdb_id": "a", "value": "1"}
            ),
            [],
        )
        self.assertEqual(
            conv.metric_row_events(
                "Bank",
                "metric_container.csv",
                {"timestamp": "bad", "cmdb_id": "a", "kpi_name": "cpu", "value": "1"},
            ),
            [],
        )
        self.assertEqual(
            conv.metric_row_events(
                "Bank",
                "metric_container.csv",
                {"timestamp": "1", "cmdb_id": "", "kpi_name": "cpu", "value": "1"},
            ),
            [],
        )
        self.assertEqual(
            conv.metric_row_events(
                "Bank",
                "metric_container.csv",
                {"timestamp": "1", "cmdb_id": "a", "kpi_name": "", "value": "1"},
            ),
            [],
        )

    def test_metric_row_events_bank_container(self):
        events = conv.metric_row_events(
            "Bank",
            "metric_container.csv",
            {
                "timestamp": "1614787200",
                "cmdb_id": "Tomcat01",
                "kpi_name": "OSLinux-CPU",
                "value": "26.5",
            },
        )
        self.assertEqual(events, [("Tomcat01", "OSLinux-CPU", 1614787200000, 26.5)])

    def test_metric_row_events_telecom_name_field(self):
        events = conv.metric_row_events(
            "Telecom",
            "metric_node.csv",
            {
                "timestamp": "1586534683000",
                "cmdb_id": "os_017",
                "name": "CPU_iowait_time",
                "value": "0.02",
            },
        )
        self.assertEqual(events, [("os_017", "CPU_iowait_time", 1586534683000, 0.02)])

    def test_metric_row_events_market_service_partial_numbers(self):
        row = {
            "service": "adservice-grpc",
            "timestamp": "1647716400",
            "rr": "100.0",
            "sr": "",
            "mrt": "2.4",
        }
        events = conv.metric_row_events("Market", "metric_service.csv", row)
        self.assertEqual(
            events,
            [
                ("adservice", "service:rr", 1647716400000, 100.0),
                ("adservice", "service:mrt", 1647716400000, 2.4),
            ],
        )

    def test_metric_row_events_market_service(self):
        row = {
            "service": "adservice-grpc",
            "timestamp": "1647716400",
            "rr": "100.0",
            "sr": "100.0",
            "mrt": "2.4",
            "count": "61",
        }
        events = conv.metric_row_events("Market", "metric_service.csv", row)
        self.assertEqual(
            events,
            [
                ("adservice", "service:rr", 1647716400000, 100.0),
                ("adservice", "service:sr", 1647716400000, 100.0),
                ("adservice", "service:mrt", 1647716400000, 2.4),
                ("adservice", "service:count", 1647716400000, 61.0),
            ],
        )
        self.assertEqual(
            conv.metric_row_events("Market", "metric_service.csv", {"service": "", "timestamp": "1"}),
            [],
        )

    def test_trace_row_event_all_systems(self):
        self.assertEqual(
            conv.trace_row_event(
                "Bank",
                {
                    "timestamp": "1614787199628",
                    "cmdb_id": "Tomcat01",
                    "span_id": "s2",
                    "parent_id": "s1",
                },
            ),
            ("s2", "s1", "Tomcat01", 1614787199628),
        )
        self.assertEqual(
            conv.trace_row_event(
                "Market",
                {
                    "timestamp": "1647705600361",
                    "cmdb_id": "frontend-0",
                    "span_id": "s2",
                    "parent_span": "s1",
                },
            ),
            ("s2", "s1", "frontend-0", 1647705600361),
        )
        self.assertEqual(
            conv.trace_row_event(
                "Telecom",
                {
                    "startTime": "1586534400335",
                    "cmdb_id": "docker_006",
                    "id": "s2",
                    "pid": "s1",
                },
            ),
            ("s2", "s1", "docker_006", 1586534400335),
        )
        self.assertIsNone(conv.trace_row_event("Bank", {"timestamp": "x", "cmdb_id": "a"}))
        self.assertIsNone(conv.trace_row_event("Bank", {"timestamp": "1", "cmdb_id": ""}))

    def test_accumulator_deduplicates_edges_and_sorts(self):
        window = conv.parse_instruction(
            "On May 22, 2020, from 00:00 to 00:30, a failure occurred."
        )
        acc = conv.Accumulator(window)
        acc.add_span("p", "", "A")
        acc.add_span("c", "p", "B")
        acc.add_span("d", "c", "B")
        acc.add_span("", "", "C")
        acc.add_span("x", "y", "")
        self.assertEqual(acc.finalize_edges(), [["A", "B"]])
        self.assertEqual(acc.finalize_edges(), [["A", "B"]])

    def test_accumulator_log_cap(self):
        window = conv.parse_instruction(
            "On May 22, 2020, from 00:00 to 00:30, a failure occurred."
        )
        acc = conv.Accumulator(window)
        for i in range(conv.MAX_LOGS_PER_QUERY + 5):
            acc.add_log({"message": str(i)})
        self.assertEqual(len(acc.logs), conv.MAX_LOGS_PER_QUERY)

    def test_accumulator_series_need_two_points(self):
        window = conv.parse_instruction(
            "On May 22, 2020, from 00:00 to 00:30, a failure occurred."
        )
        acc = conv.Accumulator(window)
        acc.add_metric("A", "cpu", 1_000_000, 1.0)
        acc.add_metric("A", "cpu", 1_010_000, 3.0)
        acc.add_metric("A", "cpu", 1_020_000, 4.0)
        acc.add_metric("A", "cpu", 1_030_000, 6.0)
        acc.add_metric("A", "single", 1_000_000, 1.0)
        acc.add_metric("B", "only", 1_000_000, 1.0)
        acc.add_metric("A", "nan", 1_000_000, float("nan"))
        acc.add_metric("", "cpu", 1_000_000, 1.0)
        case = acc.to_case_json()
        self.assertEqual(case["entities"]["A"][0]["label"], "cpu")
        self.assertEqual(case["entities"]["A"][0]["values"], [2.0, 5.0])
        self.assertNotIn("B", case["entities"])


class ConversionTests(unittest.TestCase):
    def make_bank_dataset(self, root: Path) -> None:
        day = root / "telemetry" / "2021_03_04"
        write_csv(
            day / "metric" / "metric_container.csv",
            "timestamp,cmdb_id,kpi_name,value\n"
            "1614839400,Tomcat01,cpu,10\n"
            "1614839460,Tomcat01,cpu,20\n"
            "1614839520,Tomcat01,cpu,30\n"
            "1614839400,Mysql01,cpu,5\n"
            "1614839460,Mysql01,cpu,6\n"
            "1000,Old,cpu,1\n",
        )
        write_csv(
            day / "metric" / "metric_app.csv",
            "timestamp,rr,sr,cnt,mrt,tc\n1614787440,100,100,22,53.2,ServiceTest1\n",
        )
        write_csv(
            day / "trace" / "trace_span.csv",
            "timestamp,cmdb_id,parent_id,span_id,trace_id,duration\n"
            "1614839410000,Apache01,,s1,t1,10\n"
            "1614839411000,Tomcat01,s1,s2,t1,20\n"
            "1614839412000,Mysql01,s2,s3,t1,30\n",
        )
        write_csv(
            day / "log" / "log_service.csv",
            "log_id,timestamp,cmdb_id,log_name,value\n"
            "1,1614839420,Tomcat01,gc,\"java.lang.OutOfMemoryError\"\n"
            "2,1614839421,Tomcat01,gc,\"all fine\"\n"
            "3,1614839422,Tomcat01,gc,\"warning only\"\n",
        )

    def test_convert_bank_windows_writes_case_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_bank_dataset(root)
            query = root / "query.csv"
            write_csv(
                query,
                "task_index,instruction,scoring_points\n"
                'task_7,"On March 4, 2021, from 14:30 to 15:00, a single failure occurred",x\n',
            )
            windows = conv.parse_query_rows(query)
            out = root / "out"
            summary = conv.convert_windows(windows, root / "telemetry", "Bank", out)
            self.assertEqual(summary["queries"], 1)
            case = json.loads((out / "0000.json").read_text(encoding="utf-8"))
            self.assertEqual(case["rowId"], 0)
            self.assertEqual(case["taskIndex"], 7)
            self.assertEqual(case["failureCount"], 1)
            self.assertEqual(case["traceEdges"], [["Apache01", "Tomcat01"], ["Tomcat01", "Mysql01"]])
            self.assertEqual(len(case["logs"]), 2)
            self.assertEqual([entry["level"] for entry in case["logs"]], ["ERROR", "WARN"])
            self.assertIn("Tomcat01", case["entities"])
            self.assertIn("Mysql01", case["entities"])
            self.assertNotIn("Apache01", case["entities"])
            self.assertNotIn("Old", case["entities"])
            cpu = [s for s in case["entities"]["Tomcat01"] if s["label"] == "cpu"][0]
            self.assertEqual(len(cpu["timestamps"]), 3)
            self.assertEqual(cpu["values"], [10.0, 20.0, 30.0])
            summary_file = json.loads((out / "convert-summary.json").read_text(encoding="utf-8"))
            self.assertEqual(summary_file["queries"], 1)

    def test_convert_market_all_metric_shapes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            day = root / "telemetry" / "2022_03_20"
            start = 1647705600  # 2022-03-20 00:00 +08? still inside its own query window below
            # Build query around 09:00-09:30 +08; use matching epoch seconds.
            query = root / "query.csv"
            write_csv(
                query,
                "task_index,instruction,scoring_points\n"
                'task_3,"On March 20, 2022, from 09:00 to 09:30, one failure occurred",x\n',
            )
            windows = conv.parse_query_rows(query)
            base_s = windows[0].start_ms // 1000
            write_csv(
                day / "metric" / "metric_container.csv",
                "timestamp,cmdb_id,kpi_name,value\n"
                f"{base_s},node-1.adservice-0,container_cpu,0.5\n"
                f"{base_s + 60},node-1.adservice-0,container_cpu,1.5\n",
            )
            write_csv(
                day / "metric" / "metric_node.csv",
                "timestamp,cmdb_id,kpi_name,value\n"
                f"{base_s},node-1,system.cpu,0.2\n"
                f"{base_s + 60},node-1,system.cpu,0.4\n",
            )
            write_csv(
                day / "metric" / "metric_runtime.csv",
                "timestamp,cmdb_id,kpi_name,value\n"
                f"{base_s},adservice.ts:8088,jvm_heap,10\n"
                f"{base_s + 60},adservice.ts:8088,jvm_heap,12\n",
            )
            write_csv(
                day / "metric" / "metric_mesh.csv",
                "timestamp,cmdb_id,kpi_name,value\n"
                f"{base_s},cartservice-1.source.cartservice.redis-cart,istio,5\n"
                f"{base_s + 60},cartservice-1.source.cartservice.redis-cart,istio,6\n",
            )
            write_csv(
                day / "metric" / "metric_service.csv",
                "service,timestamp,rr,sr,mrt,count\n"
                f"adservice-grpc,{base_s},100,99,2.5,10\n"
                f"adservice-grpc,{base_s + 60},100,98,3.5,11\n",
            )
            write_csv(
                day / "trace" / "trace_span.csv",
                "timestamp,cmdb_id,span_id,trace_id,duration,type,status_code,operation_name,parent_span\n"
                f"{base_s * 1000},frontend-0,s1,t1,10,rpc,0,op,\n"
                f"{base_s * 1000 + 10},adservice-0,s2,t1,20,rpc,0,op,s1\n",
            )
            write_csv(
                day / "log" / "log_proxy.csv",
                "log_id,timestamp,cmdb_id,log_name,value\n"
                f"1,{base_s},adservice-0,app,\"severity: error, message: boom\"\n",
            )
            out = root / "out"
            conv.convert_windows(windows, root / "telemetry", "Market", out)
            case = json.loads((out / "0000.json").read_text(encoding="utf-8"))
            self.assertIn("adservice-0", case["entities"])
            self.assertIn("node-1", case["entities"])
            self.assertIn("adservice", case["entities"])
            self.assertIn("cartservice-1", case["entities"])
            self.assertEqual(case["traceEdges"], [["frontend-0", "adservice-0"]])
            self.assertEqual(len(case["logs"]), 1)
            self.assertNotIn("frontend-0", case["entities"])

    def test_convert_telecom_and_date_filter(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            day = root / "telemetry" / "2020_04_11"
            write_csv(
                day / "metric" / "metric_container.csv",
                "itemid,name,bomc_id,timestamp,value,cmdb_id\n"
                "1,container_cpu,X,1586534400000,0.1,docker_001\n"
                "1,container_cpu,X,1586534460000,0.2,docker_001\n",
            )
            write_csv(
                day / "trace" / "trace_span.csv",
                "callType,startTime,elapsedTime,success,traceId,id,pid,cmdb_id,dsName,serviceName\n"
                "LOCAL,1586534400331,6,True,t1,p1,,docker_001,,\n"
                "LOCAL,1586534400340,6,True,t1,c1,p1,docker_002,,\n",
            )
            query = root / "query.csv"
            write_csv(
                query,
                "task_index,instruction,scoring_points\n"
                'task_2,"On April 11, 2020, from 00:00 to 00:30, one failure occurred",x\n'
                'task_2,"On May 22, 2020, from 00:00 to 00:30, one failure occurred",x\n',
            )
            windows = conv.parse_query_rows(query, dates={"2020_04_11"})
            out = root / "out"
            summary = conv.convert_windows(windows, root / "telemetry", "Telecom", out)
            self.assertEqual(summary["queries"], 1)
            self.assertTrue((out / "0000.json").exists())
            self.assertFalse((out / "0001.json").exists())

    def test_missing_date_directory_fails_loudly(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = root / "query.csv"
            write_csv(
                query,
                "task_index,instruction,scoring_points\n"
                'task_2,"On April 11, 2020, from 00:00 to 00:30, one failure occurred",x\n',
            )
            windows = conv.parse_query_rows(query)
            with self.assertRaisesRegex(FileNotFoundError, "missing"):
                conv.convert_windows(windows, root / "telemetry", "Telecom", root / "out")

    def test_empty_window_list_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError, "no query rows"):
                conv.convert_windows([], Path(tmp), "Bank", Path(tmp) / "out")

    def test_log_file_without_logs_and_unknown_files_skip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            day = root / "telemetry" / "2020_04_11"
            write_csv(
                day / "metric" / "metric_container.csv",
                "itemid,name,bomc_id,timestamp,value,cmdb_id\n"
                "1,cpu,X,1586534400000,0.1,docker_001\n"
                "1,cpu,X,1586534460000,0.2,docker_001\n",
            )
            write_csv(
                day / "log" / "log_service.csv",
                "log_id,timestamp,cmdb_id,log_name,value\n"
                "1,bad,docker_001,x,error\n"
                "2,1586534400,,x,error\n"
                "3,1586534400,docker_001,x,error\n"
                "4,1586534400,docker_001,x,all good\n",
            )
            write_csv(
                day / "trace" / "trace_span.csv",
                "callType,startTime,elapsedTime,success,traceId,id,pid,cmdb_id,dsName,serviceName\n"
                "LOCAL,bad,1,True,t,i,,docker_001,,\n"
                "LOCAL,1586534400000,1,True,t,i2,,docker_001,,\n"
                "LOCAL,1,1,True,t,i3,,docker_001,,\n",
            )
            write_csv(day / "metric" / "ignored.csv", "a,b\n1,2\n")
            (day / "other.csv").write_text("ignored\n", encoding="utf-8")
            query = root / "query.csv"
            write_csv(
                query,
                "task_index,instruction,scoring_points\n"
                'task_2,"On April 11, 2020, from 00:00 to 00:30, one failure occurred",x\n',
            )
            windows = conv.parse_query_rows(query)
            conv.convert_windows(windows, root / "telemetry", "Telecom", root / "out")
            case = json.loads((root / "out" / "0000.json").read_text(encoding="utf-8"))
            self.assertEqual(case["logs"], [])
            self.assertEqual(case["traceEdges"], [])


class CliTests(unittest.TestCase):
    def test_main_success_and_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            day = root / "telemetry" / "2020_04_11"
            write_csv(
                day / "metric" / "metric_container.csv",
                "itemid,name,bomc_id,timestamp,value,cmdb_id\n"
                "1,cpu,X,1586534400000,0.1,docker_001\n"
                "1,cpu,X,1586534460000,0.2,docker_001\n",
            )
            query = root / "query.csv"
            write_csv(
                query,
                "task_index,instruction,scoring_points\n"
                'task_2,"On April 11, 2020, from 00:00 to 00:30, one failure occurred",x\n',
            )
            code = conv.main(
                [
                    "--system",
                    "Telecom",
                    "--telemetry",
                    str(root / "telemetry"),
                    "--query",
                    str(query),
                    "--out",
                    str(root / "out"),
                    "--dates",
                    "2020_04_11",
                ]
            )
            self.assertEqual(code, 0)
            bad = conv.main(
                [
                    "--system",
                    "Telecom",
                    "--telemetry",
                    str(root / "missing"),
                    "--query",
                    str(query),
                    "--out",
                    str(root / "out2"),
                ]
            )
            self.assertEqual(bad, 2)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
