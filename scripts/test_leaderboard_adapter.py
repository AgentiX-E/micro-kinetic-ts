"""Tests for the RCABench leaderboard adapter (`leaderboard_adapter.py`).

The controller contract is a sub-process one: `containers/run_algorithm.py`
imports the class, calls it with `AlgorithmArgs(dataset, datapack,
input_folder, output_folder)`, and serialises the returned `AlgorithmAnswer`s.
These tests exercise that contract with real files on disk and a real child
process for the runner (a tiny Python script standing in for the bundled
Node runner), never a mock of the module's own logic.

Run with::

    python3 -m unittest discover -s scripts -p 'test_leaderboard_adapter.py'
"""

from __future__ import annotations

import importlib.util
import json
import math
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from rcabench_platform.v2.algorithms.spec import AlgorithmAnswer, AlgorithmArgs

import leaderboard_adapter as adapter


def _valid_result(datapack: str) -> dict:
    return {
        "schema_version": 1,
        "algorithm": "aioi-kinetic",
        "datapack": datapack,
        "duration_seconds": 0.5,
        "checkpoint_path": None,
        "status": "ok",
        "error": None,
        "answers": [
            {"level": "service", "name": "ts-order-service", "rank": 1},
            {"level": "service", "name": "ts-travel-service", "rank": 2},
        ],
    }


def _write_fse_case(root: Path, name: str = "input") -> Path:
    """Write a minimal FSE'26-shaped datapack (integer fault index)."""
    import datetime as dt

    import polars as pl

    case = root / name
    case.mkdir(parents=True)
    t0 = dt.datetime(2026, 6, 1, tzinfo=dt.timezone.utc)
    pl.DataFrame(
        {
            "time": [t0, t0 + dt.timedelta(seconds=1)],
            "metric": ["container.cpu.usage", "container.cpu.usage"],
            "value": [0.1, 0.2],
            "service_name": ["ts-order-service", "ts-order-service"],
        }
    ).write_parquet(case / "normal_metrics.parquet")
    pl.DataFrame(
        {
            "time": [t0 + dt.timedelta(seconds=2)],
            "metric": ["container.memory.usage"],
            "value": [512.0],
            "service_name": ["ts-order-service"],
        }
    ).write_parquet(case / "abnormal_metrics.parquet")
    (case / "injection.json").write_text(
        json.dumps({"fault_type": 4, "display_config": "{}", "engine_config": "{}"})
    )
    (case / "env.json").write_text(
        json.dumps(
            {
                "NORMAL_START": "1780272000",
                "NORMAL_END": "1780272300",
                "ABNORMAL_START": "1780272300",
                "ABNORMAL_END": "1780272600",
            }
        )
    )
    return case


def _write_ops_lite_case(root: Path, name: str = "input") -> Path:
    """Write a minimal OPS-Lite-shaped datapack (string fault kind)."""
    import datetime as dt

    import polars as pl

    case = root / name
    case.mkdir(parents=True)
    t0 = dt.datetime(2026, 6, 1, tzinfo=dt.timezone.utc)
    metric_cols = {
        "time": [t0, t0 + dt.timedelta(seconds=1)],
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
    for suffix in ("normal_metrics", "abnormal_metrics"):
        pl.DataFrame(metric_cols).write_parquet(case / f"{suffix}.parquet")
    for suffix in ("normal_traces", "abnormal_traces"):
        pl.DataFrame(trace_cols).write_parquet(case / f"{suffix}.parquet")
    for suffix in ("normal_logs", "abnormal_logs"):
        pl.DataFrame(log_cols).write_parquet(case / f"{suffix}.parquet")
    (case / "injection.json").write_text(
        json.dumps(
            {
                "name": "batch-TEST",
                "fault_type": "hybrid",
                "ground_truth": [{"service": ["profile"], "container": ["c"]}],
            }
        )
    )
    (case / "env.json").write_text(
        json.dumps(
            {
                "NORMAL_START": "1777626000",
                "NORMAL_END": "1777626300",
                "ABNORMAL_START": "1777626300",
                "ABNORMAL_END": "1777626600",
            }
        )
    )
    return case


def _args(datapack: str, input_folder: Path, output_folder: Path) -> AlgorithmArgs:
    return AlgorithmArgs(
        dataset="rcabench",
        datapack=datapack,
        input_folder=input_folder,
        output_folder=output_folder,
    )


class DatapackNameTests(unittest.TestCase):
    def test_accepts_a_plain_single_segment(self):
        self.assertEqual(adapter.validate_datapack_name("ts5-ts-order-service"), "ts5-ts-order-service")

    def test_refuses_empty_and_non_string(self):
        for bad in ("", None, 7):
            with self.subTest(bad=bad):
                with self.assertRaisesRegex(ValueError, "non-empty string"):
                    adapter.validate_datapack_name(bad)

    def test_refuses_path_traversal_and_separators(self):
        for bad in (".", "..", "a/b", "a\\b"):
            with self.subTest(bad=bad):
                with self.assertRaisesRegex(ValueError, "one path segment"):
                    adapter.validate_datapack_name(bad)


class BuildCaseDocumentTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_integer_fault_type_dispatches_to_the_fse26_bridge(self):
        src = _write_fse_case(self.root)
        document = adapter.build_case_document(src, "ts5-ts-order-service-stress-x")
        # The mount basename is `input`, which `get_service_name` would refuse;
        # the staged symlink gives the builder the real datapack identity.
        self.assertEqual(document["datapack"], "ts5-ts-order-service-stress-x")
        self.assertEqual(document["faultType"], "CPUStress")
        self.assertEqual(document["groundTruthServices"], ["ts-order-service"])

    def test_string_fault_type_dispatches_to_the_ops_lite_bridge(self):
        src = _write_ops_lite_case(self.root)
        document = adapter.build_case_document(src, "batch-REAL")
        self.assertEqual(document["datapack"], "batch-REAL")
        self.assertEqual(document["faultType"], "hybrid")
        self.assertEqual(document["groundTruthServices"], ["profile"])

    def test_boolean_fault_type_is_refused_not_read_as_an_index(self):
        # Python's bool is an int subclass; JSON `true` must not select the
        # FSE'26 bridge and index FAULT_TYPES[True].
        src = _write_fse_case(self.root)
        (src / "injection.json").write_text(json.dumps({"fault_type": True}))
        with self.assertRaisesRegex(ValueError, "neither an FSE'26 integer index nor an OPS-Lite name"):
            adapter.build_case_document(src, "case-a")

    def test_missing_or_unusable_fault_type_is_refused(self):
        src = _write_fse_case(self.root)
        for bad in ({}, {"fault_type": None}, {"fault_type": ""}, {"fault_type": 1.5}):
            with self.subTest(bad=bad):
                (src / "injection.json").write_text(json.dumps(bad))
                with self.assertRaisesRegex(ValueError, "neither an FSE'26"):
                    adapter.build_case_document(src, "case-a")

    def test_unsafe_datapack_name_is_refused_before_reading(self):
        with self.assertRaisesRegex(ValueError, "one path segment"):
            adapter.build_case_document(self.root / "missing", "../escape")


class WriteCaseDocumentTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_writes_strict_json_under_the_datapack_directory(self):
        target = adapter.write_case_document(
            {"datapack": "case-a", "nested": {"value": 1}}, self.root / "data", "case-a"
        )
        self.assertEqual(target, self.root / "data" / "case-a" / "case.json")
        self.assertEqual(
            json.loads(target.read_text("utf-8")), {"datapack": "case-a", "nested": {"value": 1}}
        )

    def test_non_finite_number_is_refused(self):
        with self.assertRaises(ValueError):
            adapter.write_case_document(
                {"datapack": "case-a", "value": math.nan}, self.root / "data", "case-a"
            )

    def test_unsafe_datapack_name_is_refused(self):
        with self.assertRaisesRegex(ValueError, "one path segment"):
            adapter.write_case_document({}, self.root / "data", "a/b")


class RunRunnerTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def _stub(self, body: str) -> Path:
        script = self.root / "stub_runner.py"
        script.write_text(body)
        return script

    def test_passes_both_path_flags_to_the_child_process(self):
        record = self.root / "argv.json"
        script = self._stub(
            "import json, sys\n"
            f"open({str(record)!r}, 'w').write(json.dumps(sys.argv[1:]))\n"
        )
        adapter.run_runner(sys.executable, script, self.root / "data", self.root / "out")
        self.assertEqual(
            json.loads(record.read_text("utf-8")),
            ["--data-dir", str(self.root / "data"), "--leaderboard-out", str(self.root / "out")],
        )

    def test_non_zero_exit_reports_the_stderr_tail(self):
        script = self._stub("import sys\nsys.stderr.write('boom: engine failed')\nsys.exit(3)\n")
        with self.assertRaisesRegex(RuntimeError, "engine runner exited 3: boom: engine failed"):
            adapter.run_runner(sys.executable, script, self.root / "data", self.root / "out")

    def test_non_zero_exit_without_stderr_reports_stdout(self):
        script = self._stub("import sys\nprint('stdout explanation')\nsys.exit(2)\n")
        with self.assertRaisesRegex(RuntimeError, "exited 2: stdout explanation"):
            adapter.run_runner(sys.executable, script, self.root / "data", self.root / "out")

    def test_non_zero_exit_with_empty_output_still_raises(self):
        script = self._stub("import sys\nsys.exit(1)\n")
        with self.assertRaisesRegex(RuntimeError, "engine runner exited 1: $"):
            adapter.run_runner(sys.executable, script, self.root / "data", self.root / "out")


class ReadResultTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_reads_the_datapack_result_file(self):
        case_dir = self.root / "out" / "case-a"
        case_dir.mkdir(parents=True)
        (case_dir / "result.json").write_text(json.dumps({"status": "ok"}))
        self.assertEqual(adapter.read_result(self.root / "out", "case-a"), {"status": "ok"})

    def test_missing_file_is_refused_by_name(self):
        with self.assertRaisesRegex(ValueError, "cannot read runner result"):
            adapter.read_result(self.root / "out", "case-a")

    def test_unparseable_file_is_refused_by_name(self):
        case_dir = self.root / "out" / "case-a"
        case_dir.mkdir(parents=True)
        (case_dir / "result.json").write_text("{not json")
        with self.assertRaisesRegex(ValueError, "cannot read runner result"):
            adapter.read_result(self.root / "out", "case-a")


class ValidateResultTests(unittest.TestCase):
    def test_valid_document_returns_ranked_service_answers(self):
        answers = adapter.validate_result(_valid_result("case-a"), "case-a")
        self.assertEqual(
            answers,
            [
                AlgorithmAnswer(level="service", name="ts-order-service", rank=1),
                AlgorithmAnswer(level="service", name="ts-travel-service", rank=2),
            ],
        )

    def test_non_object_payload_is_refused(self):
        with self.assertRaisesRegex(ValueError, "not a JSON object: list"):
            adapter.validate_result([], "case-a")

    def test_header_problems_are_collected_together(self):
        payload = _valid_result("case-a")
        payload.update(
            {
                "schema_version": 2,
                "algorithm": "",
                "datapack": "other",
                "duration_seconds": -1.0,
                "status": "algorithm_error",
                "error": {"type": "E", "message": "m"},
            }
        )
        with self.assertRaises(ValueError) as ctx:
            adapter.validate_result(payload, "case-a")
        message = str(ctx.exception)
        for expected in (
            "schema_version must be 1",
            "algorithm must be a non-empty string",
            "datapack must be 'case-a'",
            "duration_seconds must be a finite non-negative number",
            "status must be 'ok'",
            "an ok result must carry a null error",
        ):
            self.assertIn(expected, message)

    def test_bool_and_non_finite_durations_are_refused(self):
        for bad in (True, math.nan, math.inf, "1"):
            with self.subTest(bad=bad):
                payload = _valid_result("case-a")
                payload["duration_seconds"] = bad
                with self.assertRaisesRegex(ValueError, "duration_seconds must be"):
                    adapter.validate_result(payload, "case-a")

    def test_answers_must_be_a_non_empty_array(self):
        for bad, expected in (({}, "answers must be an array"), ([], "answers must not be empty")):
            with self.subTest(bad=bad):
                payload = _valid_result("case-a")
                payload["answers"] = bad
                with self.assertRaisesRegex(ValueError, expected):
                    adapter.validate_result(payload, "case-a")

    def test_answer_rows_are_validated_one_rule_at_a_time(self):
        cases = [
            ("not-a-dict", "must be an object"),
            ({"level": "pod", "name": "a", "rank": 1}, "level must be 'service'"),
            ({"level": "service", "name": "", "rank": 1}, "name must be a non-empty string"),
            ({"level": "service", "name": 5, "rank": 1}, "name must be a non-empty string"),
            ({"level": "service", "name": "a", "rank": 2}, "rank must be the integer 1"),
            ({"level": "service", "name": "a", "rank": 1.0}, "rank must be the integer 1"),
            ({"level": "service", "name": "a", "rank": True}, "rank must be the integer 1"),
        ]
        for answer, expected in cases:
            with self.subTest(answer=answer):
                payload = _valid_result("case-a")
                payload["answers"] = [answer]
                with self.assertRaisesRegex(ValueError, expected):
                    adapter.validate_result(payload, "case-a")

    def test_duplicate_service_names_are_refused(self):
        payload = _valid_result("case-a")
        payload["answers"] = [
            {"level": "service", "name": "same", "rank": 1},
            {"level": "service", "name": "same", "rank": 2},
        ]
        with self.assertRaisesRegex(ValueError, "repeats service 'same'"):
            adapter.validate_result(payload, "case-a")

    def test_a_rank_gap_is_refused(self):
        payload = _valid_result("case-a")
        payload["answers"] = [
            {"level": "service", "name": "a", "rank": 1},
            {"level": "service", "name": "b", "rank": 3},
        ]
        with self.assertRaisesRegex(ValueError, "rank must be the integer 2"):
            adapter.validate_result(payload, "case-a")


class MicroKineticTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def _stub(self, body: str) -> Path:
        script = self.root / "stub_runner.py"
        script.write_text(body)
        return script

    def test_defaults_are_the_bundled_runner_and_node(self):
        algorithm = adapter.MicroKinetic()
        self.assertEqual(algorithm._runner, adapter.DEFAULT_RUNNER)
        self.assertEqual(algorithm._node, "node")
        self.assertEqual(algorithm.needs_cpu_count(), 1)

    def test_explicit_runner_and_node_are_kept(self):
        algorithm = adapter.MicroKinetic(runner=self.root / "r.mjs", node="/usr/bin/node")
        self.assertEqual(algorithm._runner, self.root / "r.mjs")
        self.assertEqual(algorithm._node, "/usr/bin/node")

    def test_call_builds_runs_validates_and_returns_answers(self):
        src = _write_fse_case(self.root / "input")
        observed = self.root / "observed.json"
        stub = self._stub(
            "import json, sys\n"
            "args = sys.argv[1:]\n"
            "data_dir = args[args.index('--data-dir') + 1]\n"
            "out_dir = args[args.index('--leaderboard-out') + 1]\n"
            "import pathlib\n"
            "cases = list(pathlib.Path(data_dir).glob('*/case.json'))\n"
            "document = json.loads(cases[0].read_text())\n"
            f"open({str(observed)!r}, 'w').write(json.dumps({{'case': str(cases[0]), 'document': document}}))\n"
            "datapack = document['datapack']\n"
            "target = pathlib.Path(out_dir) / datapack\n"
            "target.mkdir(parents=True, exist_ok=True)\n"
            "(target / 'result.json').write_text(json.dumps({\n"
            "  'schema_version': 1, 'algorithm': 'aioi-kinetic', 'datapack': datapack,\n"
            "  'duration_seconds': 0.25, 'checkpoint_path': None, 'status': 'ok', 'error': None,\n"
            "  'answers': [{'level': 'service', 'name': 'ts-order-service', 'rank': 1}]\n"
            "}))\n"
        )
        algorithm = adapter.MicroKinetic(runner=stub, node=sys.executable)
        answers = algorithm(_args("ts5-ts-order-service-stress-svfvxk", src, self.root / "out"))

        self.assertEqual(
            answers, [AlgorithmAnswer(level="service", name="ts-order-service", rank=1)]
        )
        seen = json.loads(observed.read_text("utf-8"))
        self.assertTrue(seen["case"].endswith(os.path.join("data", "ts5-ts-order-service-stress-svfvxk", "case.json")))
        self.assertEqual(seen["document"]["datapack"], "ts5-ts-order-service-stress-svfvxk")
        self.assertEqual(seen["document"]["faultType"], "CPUStress")

    def test_call_with_ops_lite_input_uses_the_ops_lite_builder(self):
        src = _write_ops_lite_case(self.root / "input")
        stub = self._stub(
            "import json, sys, pathlib\n"
            "args = sys.argv[1:]\n"
            "data_dir = args[args.index('--data-dir') + 1]\n"
            "out_dir = args[args.index('--leaderboard-out') + 1]\n"
            "case = next(pathlib.Path(data_dir).glob('*/case.json'))\n"
            "document = json.loads(case.read_text())\n"
            "target = pathlib.Path(out_dir) / document['datapack']\n"
            "target.mkdir(parents=True, exist_ok=True)\n"
            "(target / 'result.json').write_text(json.dumps({\n"
            "  'schema_version': 1, 'algorithm': 'aioi-kinetic', 'datapack': document['datapack'],\n"
            "  'duration_seconds': 0.1, 'checkpoint_path': None, 'status': 'ok', 'error': None,\n"
            "  'answers': [{'level': 'service', 'name': document['groundTruthServices'][0], 'rank': 1}]\n"
            "}))\n"
        )
        algorithm = adapter.MicroKinetic(runner=stub, node=sys.executable)
        answers = algorithm(_args("batch-REAL", src, self.root / "out"))
        self.assertEqual(answers[0].name, "profile")
        self.assertEqual(answers[0].rank, 1)

    def test_call_refuses_an_unsafe_datapack_before_any_work(self):
        algorithm = adapter.MicroKinetic(runner=self.root / "never-runs.py", node=sys.executable)
        with self.assertRaisesRegex(ValueError, "one path segment"):
            algorithm(_args("../escape", self.root, self.root / "out"))

    def test_call_propagates_a_runner_failure(self):
        src = _write_fse_case(self.root / "input")
        stub = self._stub("import sys\nsys.stderr.write('runner exploded')\nsys.exit(9)\n")
        algorithm = adapter.MicroKinetic(runner=stub, node=sys.executable)
        with self.assertRaisesRegex(RuntimeError, "engine runner exited 9: runner exploded"):
            algorithm(_args("ts5-ts-order-service-stress-svfvxk", src, self.root / "out"))

    def test_call_refuses_a_result_the_validator_rejects(self):
        src = _write_fse_case(self.root / "input")
        stub = self._stub(
            "import json, sys, pathlib\n"
            "args = sys.argv[1:]\n"
            "out_dir = args[args.index('--leaderboard-out') + 1]\n"
            "target = pathlib.Path(out_dir) / 'ts5-ts-order-service-stress-svfvxk'\n"
            "target.mkdir(parents=True, exist_ok=True)\n"
            "(target / 'result.json').write_text(json.dumps({\n"
            "  'schema_version': 1, 'algorithm': 'aioi-kinetic', 'datapack': 'ts5-ts-order-service-stress-svfvxk',\n"
            "  'duration_seconds': 0.1, 'status': 'algorithm_error', 'error': {'type': 'E', 'message': 'm'},\n"
            "  'answers': []\n"
            "}))\n"
        )
        algorithm = adapter.MicroKinetic(runner=stub, node=sys.executable)
        with self.assertRaisesRegex(ValueError, "status must be 'ok'"):
            algorithm(_args("ts5-ts-order-service-stress-svfvxk", src, self.root / "out"))


class NamespacePackageImportTests(unittest.TestCase):
    """The container imports `scripts.leaderboard_adapter` with PYTHONPATH=/app.

    That import runs the `sys.path` insertion branch (the sibling directory is
    not otherwise on the path) and resolves both converters by name. Exercised
    in a real interpreter so the path state matches the image rather than the
    test runner.
    """

    def test_import_as_a_namespace_package_from_the_repository_root(self):
        root = Path(__file__).resolve().parent.parent
        env = dict(os.environ)
        env["PYTHONPATH"] = str(root)
        code = (
            "import scripts.leaderboard_adapter as m;"
            "print(m.DEFAULT_RUNNER.name, m.MicroKinetic().needs_cpu_count())"
        )
        completed = subprocess.run(
            [sys.executable, "-c", code],
            cwd=root,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout.strip(), "run-fse26.mjs 1")

    def test_sibling_directory_is_added_when_the_runner_path_lacks_it(self):
        # The image's `PYTHONPATH=/app` does not carry `/app/scripts`, so the
        # module adds its own directory; under the converter test runner that
        # directory is already present. Execute the module fresh with the
        # directory removed from `sys.path` (loading it by file, so the
        # interpreter does not need the path to find it) and assert the
        # insertion happened.
        module_path = Path(adapter.__file__).resolve()
        scripts_dir = str(module_path.parent)
        saved = list(sys.path)
        try:
            sys.path[:] = [
                entry
                for entry in sys.path
                if os.path.abspath(entry or os.getcwd()) != scripts_dir
            ]
            self.assertNotIn(scripts_dir, sys.path)
            spec = importlib.util.spec_from_file_location("leaderboard_adapter_fresh", module_path)
            fresh = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(fresh)
            self.assertIn(scripts_dir, sys.path)
            self.assertEqual(fresh.MicroKinetic().needs_cpu_count(), 1)
        finally:
            sys.path[:] = saved


if __name__ == "__main__":
    unittest.main()
