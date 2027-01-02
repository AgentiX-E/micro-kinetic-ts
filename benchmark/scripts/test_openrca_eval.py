"""Tests for the OpenRCA (ICLR'25) tuple protocol and its archive conformance.

The suite pins three things a previous implementation got wrong:

* the scoring grammar and permutation rule of upstream `main/evaluate.py`;
* the 335-query archive baseline, digit-for-digit, with the fixture bytes pinned
  by sha256 so a re-download cannot silently move the expected table;
* the fail-loud input contract — missing columns, duplicate or missing `row_id`,
  a length mismatch or an unknown shard directory are errors, never a quietly
  smaller population.

Run with::

    python3 -m unittest discover -s scripts -p 'test_openrca_eval.py'
"""

from __future__ import annotations

import contextlib
import csv
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from openrca_eval import (
    DEFAULT_GROUNDTRUTH_DIR,
    QUERY_SPECS,
    Bucket,
    OpenRCAError,
    Prediction,
    ReportRow,
    ScoringPoints,
    build_submission,
    difficulty_of,
    evaluate_directory,
    evaluate_file_pair,
    format_summary,
    load_shard_predictions,
    main,
    parse_prediction,
    parse_row_id,
    parse_scoring_points,
    resolve_query_path,
    score_case,
    summarize,
    time_matches,
    write_report_csv,
    write_submission,
)

SCRIPTS = Path(__file__).resolve().parent
FIXTURES = SCRIPTS / "fixtures" / "openrca"
BASELINE = SCRIPTS.parent / "benchmarks" / "baselines" / "openrca-archive.json"

ARCHIVE_PAIRS = (
    ("bank", "agent-Bank.csv", "Bank.query.csv"),
    ("market-cb1", "agent-Market-cloudbed-1.csv", "Market-cloudbed-1.query.csv"),
    ("market-cb2", "agent-Market-cloudbed-2.csv", "Market-cloudbed-2.query.csv"),
    ("telecom", "agent-Telecom.csv", "Telecom.query.csv"),
)


def _write_csv(path: Path, header: list[str], rows: list[list[object]]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows(rows)
    return path


def _query_rows(count: int, task: str = "task_7") -> list[list[str]]:
    return [
        [f"instruction {index}", "The only predicted root cause component is db", task]
        for index in range(count)
    ]


def _synthetic_predictions(root: Path) -> None:
    """Write a complete six-shard extraction over the packaged 335-query fixtures."""
    counts = {"bank": 136, "market-cb1": 70, "market-cb2": 78, "telecom": 51}
    splits = {
        "bank-early": ("bank", range(0, 100)),
        "bank-late": ("bank", range(100, 136)),
        "market-cb1": ("market-cb1", range(0, 70)),
        "market-cb2": ("market-cb2", range(0, 78)),
        "telecom-early": ("telecom", range(0, 30)),
        "telecom-late": ("telecom", range(30, 51)),
    }
    for shard, (system, indices) in splits.items():
        assert len(list(indices)) <= counts[system]
        rows = [[float(index), ""] for index in indices]
        _write_csv(root / shard / "predictions.csv", ["row_id", "prediction"], rows)


class ParserTests(unittest.TestCase):
    def test_parse_prediction_reads_numbered_json_like_objects(self) -> None:
        text = (
            '{"1": {"root cause occurrence datetime": "2021-03-04 14:57:00", '
            '"root cause component": "Mysql02", "root cause reason": "high memory usage"}}'
        )
        self.assertEqual(
            parse_prediction(text),
            (
                Prediction(
                    occurrence_datetime="2021-03-04 14:57:00",
                    component="Mysql02",
                    reason="high memory usage",
                ),
            ),
        )

    def test_parse_prediction_allows_absent_fields(self) -> None:
        text = '{"root cause reason": "CPU fault"}'
        self.assertEqual(
            parse_prediction(text), (Prediction("", "", "CPU fault"),)
        )

    def test_parse_prediction_reads_multiple_faults_in_order(self) -> None:
        text = (
            '{"1": {"root cause component": "a", "root cause reason": "r1"}, '
            '"2": {"root cause component": "b", "root cause reason": "r2"}}'
        )
        parsed = parse_prediction(text)
        self.assertEqual(len(parsed), 2)
        self.assertEqual((parsed[0].component, parsed[1].component), ("a", "b"))

    def test_parse_prediction_returns_empty_when_no_object_matches(self) -> None:
        self.assertEqual(parse_prediction("no answer"), ())

    def test_parse_scoring_points_reads_only_and_nth_sentences(self) -> None:
        points = parse_scoring_points(
            "The only root cause occurrence time is within 1 minutes (i.e., <=1min) of 2021-03-04 14:57:00\n"
            "The 1-th predicted root cause component is Mysql02\n"
            "The 2-th predicted root cause component is Redis02\n"
            "The only predicted root cause reason is high memory usage\n"
        )
        self.assertEqual(
            points,
            ScoringPoints(
                components=("Mysql02", "Redis02"),
                reasons=("high memory usage",),
                times=("2021-03-04 14:57:00",),
            ),
        )
        self.assertEqual(points.prediction_count, 2)
        self.assertEqual(points.criteria_count, 4)

    def test_parse_scoring_points_empty_text_has_no_criteria(self) -> None:
        points = parse_scoring_points("")
        self.assertEqual(points.criteria_count, 0)
        self.assertEqual(points.prediction_count, 0)


class TimeTests(unittest.TestCase):
    def test_time_matches_exact(self) -> None:
        self.assertTrue(time_matches("2021-03-04 14:57:00", "2021-03-04 14:57:00"))

    def test_time_matches_boundary_is_inclusive(self) -> None:
        self.assertTrue(time_matches("2021-03-04 14:57:00", "2021-03-04 14:56:00"))
        self.assertTrue(time_matches("2021-03-04 14:57:00", "2021-03-04 14:58:00"))

    def test_time_matches_beyond_boundary_is_false(self) -> None:
        self.assertFalse(time_matches("2021-03-04 14:57:00", "2021-03-04 14:58:01"))

    def test_time_matches_unparseable_is_false_not_an_exception(self) -> None:
        self.assertFalse(time_matches("2021-03-04 14:57:00", "not a time"))
        self.assertFalse(time_matches("bad", "2021-03-04 14:57:00"))


class ScoreCaseTests(unittest.TestCase):
    def test_all_three_criteria_match(self) -> None:
        outcome = score_case(
            '{"root cause occurrence datetime": "2021-03-04 14:57:00", '
            '"root cause component": "Mysql02", "root cause reason": "high memory usage"}',
            "The only root cause occurrence time is within 1 minutes (i.e., <=1min) of 2021-03-04 14:57:00\n"
            "The only predicted root cause component is Mysql02\n"
            "The only predicted root cause reason is high memory usage",
        )
        self.assertEqual(outcome.score, 1.0)
        self.assertEqual(outcome.failed, ())

    def test_partial_credit_rounds_to_two_decimals(self) -> None:
        outcome = score_case(
            '{"root cause component": "Mysql02", "root cause reason": "wrong"}',
            "The only predicted root cause component is Mysql02\n"
            "The only predicted root cause reason is high memory usage",
        )
        self.assertEqual(outcome.score, 0.5)
        self.assertEqual(outcome.passed, ("Mysql02",))

    def test_one_third_rounds_to_0_33(self) -> None:
        outcome = score_case(
            '{"root cause component": "Mysql02"}',
            "The only predicted root cause component is Mysql02\n"
            "The only predicted root cause reason is a\n"
            "The only root cause occurrence time is within 1 minutes (i.e., <=1min) of 2021-03-04 14:57:00",
        )
        self.assertEqual(outcome.score, 0.33)

    def test_two_faults_match_under_permutation(self) -> None:
        outcome = score_case(
            '{"1": {"root cause component": "b", "root cause reason": "r2"}, '
            '"2": {"root cause component": "a", "root cause reason": "r1"}}',
            "The 1-th predicted root cause component is a\n"
            "The 2-th predicted root cause component is b\n"
            "The 1-th predicted root cause reason is r1\n"
            "The 2-th predicted root cause reason is r2",
        )
        self.assertEqual(outcome.score, 1.0)

    def test_prediction_count_mismatch_scores_zero(self) -> None:
        outcome = score_case(
            '{"root cause component": "a"}',
            "The 1-th predicted root cause component is a\n"
            "The 2-th predicted root cause component is b",
        )
        self.assertEqual(outcome.score, 0.0)
        self.assertEqual(outcome.passed, ())
        self.assertEqual(len(outcome.failed), 2)

    def test_scoring_points_without_criteria_are_refused(self) -> None:
        with self.assertRaises(OpenRCAError):
            score_case("{}", "")


class DifficultyTests(unittest.TestCase):
    def test_difficulty_buckets_match_upstream(self) -> None:
        self.assertEqual(difficulty_of("task_1"), "easy")
        self.assertEqual(difficulty_of("task_3"), "easy")
        self.assertEqual(difficulty_of("task_4"), "middle")
        self.assertEqual(difficulty_of("task_6"), "middle")
        self.assertEqual(difficulty_of("task_7"), "hard")
        self.assertEqual(difficulty_of("task_9"), "hard")

    def test_malformed_task_index_is_refused(self) -> None:
        with self.assertRaises(OpenRCAError):
            difficulty_of("question_1")


class RowIdTests(unittest.TestCase):
    def test_float_formatted_integer_is_accepted(self) -> None:
        self.assertEqual(parse_row_id("3.0", "src"), 3)

    def test_non_numeric_row_id_is_refused(self) -> None:
        with self.assertRaises(OpenRCAError):
            parse_row_id("seven", "src")

    def test_fractional_row_id_is_refused(self) -> None:
        with self.assertRaises(OpenRCAError):
            parse_row_id("3.5", "src")

    def test_negative_row_id_is_refused(self) -> None:
        with self.assertRaises(OpenRCAError):
            parse_row_id("-1", "src")


class FilePairTests(unittest.TestCase):
    def test_row_id_orders_predictions_and_task_index_is_recorded(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv",
                ["instruction", "scoring_points", "task_index"],
                [
                    ["first", "The only predicted root cause component is a", "task_1"],
                    ["second", "The only predicted root cause component is b", "task_7"],
                ],
            )
            prediction = _write_csv(
                root / "prediction.csv",
                ["row_id", "prediction"],
                [
                    [1.0, '{"root cause component": "b"}'],
                    [0.0, '{"root cause component": "a"}'],
                ],
            )
            rows = evaluate_file_pair(prediction, query, "demo")
        self.assertEqual([row.score for row in rows], [1.0, 1.0])
        self.assertEqual([row.task_index for row in rows], ["task_1", "task_7"])
        self.assertEqual([row.difficulty for row in rows], ["easy", "hard"])
        self.assertEqual([row.row_id for row in rows], [0, 1])
        self.assertEqual(rows[0].system, "demo")

    def test_missing_row_id_falls_back_to_positional_alignment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv",
                ["instruction", "scoring_points", "task_index"],
                [["q", "The only predicted root cause component is a", "task_1"]],
            )
            prediction = _write_csv(
                root / "prediction.csv",
                ["prediction"],
                [['{"root cause component": "a"}']],
            )
            rows = evaluate_file_pair(prediction, query, "demo")
        self.assertEqual(rows[0].score, 1.0)

    def test_positional_length_mismatch_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv",
                ["instruction", "scoring_points", "task_index"],
                [["q", "The only predicted root cause component is a", "task_1"]],
            )
            prediction = _write_csv(
                root / "prediction.csv",
                ["prediction"],
                [["{}"], ["{}"]],
            )
            with self.assertRaises(OpenRCAError):
                evaluate_file_pair(prediction, query, "demo")

    def test_duplicate_row_id_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv",
                ["instruction", "scoring_points", "task_index"],
                [["q", "The only predicted root cause component is a", "task_1"]],
            )
            prediction = _write_csv(
                root / "prediction.csv",
                ["row_id", "prediction"],
                [[0, "{}"], [0, "{}"]],
            )
            with self.assertRaises(OpenRCAError):
                evaluate_file_pair(prediction, query, "demo")

    def test_row_id_set_mismatch_names_missing_and_extra(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv",
                ["instruction", "scoring_points", "task_index"],
                [
                    ["q0", "The only predicted root cause component is a", "task_1"],
                    ["q1", "The only predicted root cause component is a", "task_1"],
                ],
            )
            prediction = _write_csv(
                root / "prediction.csv",
                ["row_id", "prediction"],
                [[0, "{}"], [2, "{}"]],
            )
            with self.assertRaises(OpenRCAError) as caught:
                evaluate_file_pair(prediction, query, "demo")
        self.assertIn("missing [1]", str(caught.exception))
        self.assertIn("unexpected [2]", str(caught.exception))

    def test_missing_prediction_column_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv",
                ["instruction", "scoring_points", "task_index"],
                [["q", "The only predicted root cause component is a", "task_1"]],
            )
            prediction = _write_csv(root / "prediction.csv", ["other"], [["x"]])
            with self.assertRaises(OpenRCAError):
                evaluate_file_pair(prediction, query, "demo")

    def test_missing_query_columns_are_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(root / "query.csv", ["instruction"], [["q"]])
            prediction = _write_csv(root / "prediction.csv", ["prediction"], [["{}"]])
            with self.assertRaises(OpenRCAError):
                evaluate_file_pair(prediction, query, "demo")

    def test_empty_csv_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv", ["instruction", "scoring_points", "task_index"], []
            )
            prediction = _write_csv(root / "prediction.csv", ["prediction"], [])
            with self.assertRaises(OpenRCAError):
                evaluate_file_pair(prediction, query, "demo")

    def test_missing_file_is_refused(self) -> None:
        with self.assertRaises(OpenRCAError):
            evaluate_file_pair(Path("/nonexistent/pred.csv"), Path("/nonexistent/query.csv"))

    def test_malformed_task_index_in_query_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            query = _write_csv(
                root / "query.csv",
                ["instruction", "scoring_points", "task_index"],
                [["q", "The only predicted root cause component is a", "bad"]],
            )
            prediction = _write_csv(root / "prediction.csv", ["prediction"], [["{}"]])
            with self.assertRaises(OpenRCAError):
                evaluate_file_pair(prediction, query, "demo")


class QueryPathTests(unittest.TestCase):
    def test_flattened_fixture_layout_resolves(self) -> None:
        spec = QUERY_SPECS[0]
        path = resolve_query_path(DEFAULT_GROUNDTRUTH_DIR, spec)
        self.assertEqual(path.name, spec.fixture_name)

    def test_nested_upstream_layout_resolves(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            nested = root.joinpath(*QUERY_SPECS[0].upstream_path)
            nested.parent.mkdir(parents=True)
            nested.write_text("instruction,scoring_points,task_index\n", encoding="utf-8")
            self.assertEqual(resolve_query_path(root, QUERY_SPECS[0]), nested)

    def test_missing_query_file_names_both_candidates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(OpenRCAError) as caught:
                resolve_query_path(Path(tmp), QUERY_SPECS[0])
        self.assertIn("Bank.query.csv", str(caught.exception))
        self.assertIn("Bank", str(caught.exception))


class ShardTests(unittest.TestCase):
    def test_load_shard_reads_nested_csv_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            shard = Path(tmp) / "bank-early"
            _write_csv(shard / "a" / "nested.csv", ["row_id", "prediction"], [[0, "x"]])
            _write_csv(shard / "b.csv", ["row_id", "prediction"], [[1.0, "y"]])
            self.assertEqual(load_shard_predictions(shard), {0: "x", 1: "y"})

    def test_load_shard_missing_directory_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(OpenRCAError):
                load_shard_predictions(Path(tmp) / "absent")

    def test_load_shard_empty_directory_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            shard = Path(tmp) / "bank-early"
            shard.mkdir()
            with self.assertRaises(OpenRCAError):
                load_shard_predictions(shard)

    def test_load_shard_duplicate_row_id_across_files_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            shard = Path(tmp) / "bank-early"
            _write_csv(shard / "a.csv", ["row_id", "prediction"], [[0, "x"]])
            _write_csv(shard / "b.csv", ["row_id", "prediction"], [[0, "y"]])
            with self.assertRaises(OpenRCAError):
                load_shard_predictions(shard)

    def test_load_shard_missing_column_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            shard = Path(tmp) / "bank-early"
            _write_csv(shard / "a.csv", ["prediction"], [["x"]])
            with self.assertRaises(OpenRCAError):
                load_shard_predictions(shard)


class DirectoryTests(unittest.TestCase):
    def test_complete_extraction_scores_all_335_rows(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "predictions"
            _synthetic_predictions(root)
            rows = evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)
        self.assertEqual(len(rows), 335)
        self.assertEqual(sum(1 for row in rows if row.system == "bank"), 136)
        self.assertEqual(sum(1 for row in rows if row.system == "market-cb1"), 70)
        self.assertEqual(sum(1 for row in rows if row.system == "market-cb2"), 78)
        self.assertEqual(sum(1 for row in rows if row.system == "telecom"), 51)

    def test_missing_predictions_directory_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(OpenRCAError):
                evaluate_directory(Path(tmp) / "absent", DEFAULT_GROUNDTRUTH_DIR)

    def test_unknown_shard_directory_with_csv_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _synthetic_predictions(root)
            _write_csv(root / "typo-shard" / "p.csv", ["row_id", "prediction"], [[0, "x"]])
            with self.assertRaises(OpenRCAError) as caught:
                evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)
        self.assertIn("typo-shard", str(caught.exception))

    def test_unknown_empty_directory_is_ignored(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _synthetic_predictions(root)
            (root / "notes").mkdir()
            rows = evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)
        self.assertEqual(len(rows), 335)

    def test_missing_shard_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _synthetic_predictions(root)
            for path in sorted((root / "telecom-late").rglob("*.csv")):
                path.unlink()
            with self.assertRaises(OpenRCAError):
                evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)

    def test_duplicate_row_id_across_shards_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _synthetic_predictions(root)
            _write_csv(root / "bank-late" / "p.csv", ["row_id", "prediction"], [[0, "x"]])
            with self.assertRaises(OpenRCAError) as caught:
                evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)
        self.assertIn("duplicate row_id 0", str(caught.exception))

    def test_missing_row_across_shards_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _synthetic_predictions(root)
            _write_csv(root / "telecom-late" / "predictions.csv", ["row_id", "prediction"], [])
            with self.assertRaises(OpenRCAError) as caught:
                evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)
        # An empty CSV has no header row; the empty-rows guard fires first.
        self.assertIn("no rows", str(caught.exception))

    def test_partial_row_cover_names_missing_rows(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _synthetic_predictions(root)
            # Drop the last telecom-late row so the union misses row 50.
            rows = [[float(index), ""] for index in range(30, 50)]
            _write_csv(root / "telecom-late" / "predictions.csv", ["row_id", "prediction"], rows)
            with self.assertRaises(OpenRCAError) as caught:
                evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)
        self.assertIn("missing [50]", str(caught.exception))

    def test_extra_row_id_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _synthetic_predictions(root)
            _write_csv(
                root / "market-cb1" / "extra.csv",
                ["row_id", "prediction"],
                [[70, "x"]],
            )
            with self.assertRaises(OpenRCAError) as caught:
                evaluate_directory(root, DEFAULT_GROUNDTRUTH_DIR)
        self.assertIn("unexpected [70]", str(caught.exception))


def _row(score: float, *, system: str = "bank", task: str = "task_1", index: int = 0) -> ReportRow:
    return ReportRow(
        system=system,
        row_id=index,
        task_index=task,
        difficulty=difficulty_of(task),
        query="q",
        answer="a",
        groundtruth="g",
        passed=(),
        failed=(),
        score=score,
    )


class SummaryTests(unittest.TestCase):
    def test_empty_population_is_refused(self) -> None:
        with self.assertRaises(OpenRCAError):
            summarize([])

    def test_buckets_split_by_difficulty_task_and_system(self) -> None:
        rows = [
            _row(1.0, system="bank", task="task_1"),
            _row(0.5, system="bank", task="task_4"),
            _row(0.33, system="telecom", task="task_7"),
            _row(0.0, system="telecom", task="task_7"),
        ]
        summary = summarize(rows)
        self.assertEqual(summary.total, Bucket(total=4, strict=1, partial=1.83))
        self.assertEqual(list(summary.by_difficulty), ["easy", "middle", "hard"])
        self.assertEqual(summary.by_difficulty["easy"].strict, 1)
        self.assertEqual(summary.by_difficulty["middle"].partial, 0.5)
        self.assertEqual(summary.by_difficulty["hard"].total, 2)
        self.assertEqual(list(summary.by_task), ["task_1", "task_4", "task_7"])
        self.assertEqual(list(summary.by_system), ["bank", "telecom"])

    def test_partial_sum_is_exact_decimal_not_float_noise(self) -> None:
        rows = [_row(0.33)] * 3
        summary = summarize(rows)
        self.assertEqual(summary.total.partial, 0.99)

    def test_format_summary_prints_both_tables_and_omits_absent_difficulty(self) -> None:
        summary = summarize([_row(1.0, task="task_1")])
        text = format_summary(summary)
        self.assertIn("Strict Accuracy (Score == 1.0):", text)
        self.assertIn("Partial Accuracy (Score > 0.0 included):", text)
        self.assertIn("easy        1           1           100.00%", text)
        self.assertIn("Total       1           1           100.00%", text)
        self.assertNotIn("middle", text)
        self.assertNotIn("hard", text)

    def test_format_summary_partial_credit_uses_two_decimals(self) -> None:
        summary = summarize([_row(0.33, task="task_1"), _row(0.67, task="task_1")])
        text = format_summary(summary)
        self.assertIn("Total       2           1.00        50.00%", text)
        self.assertIn("Total       2           0           0.00%", text)


class OutputTests(unittest.TestCase):
    def test_write_report_csv_creates_parent_and_round_trips(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "report.csv"
            write_report_csv([_row(1.0)], path)
            with path.open(newline="", encoding="utf-8") as handle:
                rows = list(csv.DictReader(handle))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["score"], "1.0")
        self.assertEqual(rows[0]["difficulty"], "easy")

    def test_build_submission_has_metrics_and_splits(self) -> None:
        submission = build_submission(
            "project", "agent", "repo", [_row(1.0), _row(0.5, task="task_4")]
        )
        self.assertEqual(submission["cases"], 2)
        metrics = submission["metrics"]
        self.assertEqual(metrics["strict_accuracy"], 0.5)
        self.assertEqual(metrics["partial_accuracy"], 0.75)
        self.assertIn("easy", submission["per_difficulty"])
        self.assertIn("task_4", submission["per_task"])
        self.assertIn("bank", submission["per_file"])

    def test_write_submission_creates_parent_and_is_sorted_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "submission.json"
            write_submission({"b": 1, "a": 2}, path)
            text = path.read_text(encoding="utf-8")
        self.assertLess(text.index('"a"'), text.index('"b"'))


class MainTests(unittest.TestCase):
    def test_main_scores_a_complete_extraction_and_writes_outputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "predictions"
            _synthetic_predictions(root)
            output = Path(tmp) / "out" / "evaluation-report.csv"
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                code = main(
                    [
                        "--project",
                        "demo",
                        "--agent",
                        "agent",
                        "--repo",
                        "https://example.invalid/repo",
                        "--predictions-dir",
                        str(root),
                        "--output",
                        str(output),
                    ]
                )
            self.assertEqual(code, 0)
            self.assertTrue(output.is_file())
            submission = json.loads((output.parent / "leaderboard-submission.json").read_text())
            self.assertEqual(submission["cases"], 335)
            self.assertIn("Total       335", stdout.getvalue())

    def test_main_honours_explicit_submission_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "predictions"
            _synthetic_predictions(root)
            output = Path(tmp) / "report.csv"
            submission = Path(tmp) / "custom" / "submission.json"
            with contextlib.redirect_stdout(io.StringIO()):
                code = main(
                    [
                        "--project",
                        "demo",
                        "--agent",
                        "agent",
                        "--repo",
                        "repo",
                        "--predictions-dir",
                        str(root),
                        "--output",
                        str(output),
                        "--submission",
                        str(submission),
                    ]
                )
            self.assertEqual(code, 0)
            self.assertTrue(submission.is_file())

    def test_main_reports_invalid_input_with_exit_code_two(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = main(
                    [
                        "--project",
                        "demo",
                        "--agent",
                        "agent",
                        "--repo",
                        "repo",
                        "--predictions-dir",
                        str(Path(tmp) / "absent"),
                        "--output",
                        str(Path(tmp) / "report.csv"),
                    ]
                )
        self.assertEqual(code, 2)
        self.assertIn("error:", stderr.getvalue())


class ArchiveConformanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
        cls.rows = []
        for system, prediction_name, query_name in ARCHIVE_PAIRS:
            cls.rows.extend(
                evaluate_file_pair(FIXTURES / prediction_name, FIXTURES / query_name, system)
            )

    def test_fixture_bytes_match_the_pinned_digests(self) -> None:
        for name, expected in self.baseline["fixtures"].items():
            digest = hashlib.sha256((FIXTURES / name).read_bytes()).hexdigest()
            self.assertEqual(digest, expected["sha256"], name)

    def test_scores_match_the_official_scorer_digit_for_digit(self) -> None:
        digest_source = "\n".join(f"{index}:{row.score:.2f}" for index, row in enumerate(self.rows))
        digest = hashlib.sha256(digest_source.encode("utf-8")).hexdigest()
        self.assertEqual(digest, self.baseline["score_digest"])

    def test_archive_baseline_table_is_reproduced(self) -> None:
        summary = summarize(self.rows)
        self.assertEqual(summary.total.total, 335)
        self.assertEqual(summary.total.strict, self.baseline["strict_correct"])
        self.assertEqual(summary.total.partial, self.baseline["partial_score"])
        for difficulty in ("easy", "middle", "hard"):
            bucket = summary.by_difficulty[difficulty]
            expected = self.baseline["per_difficulty"][difficulty]
            self.assertEqual(bucket.total, expected["total"])
            self.assertEqual(bucket.strict, expected["strict_correct"])
            self.assertEqual(bucket.partial, expected["partial_score"])

    def test_stored_archive_score_column_drift_is_counted_not_hidden(self) -> None:
        mismatches = 0
        cursor = 0
        for system, prediction_name, query_name in ARCHIVE_PAIRS:
            with (FIXTURES / prediction_name).open(newline="", encoding="utf-8") as handle:
                stored = [float(row["score"]) for row in csv.DictReader(handle)]
            for expected in stored:
                if abs(expected - self.rows[cursor].score) > 1e-9:
                    mismatches += 1
                cursor += 1
        self.assertEqual(mismatches, self.baseline["archive_score_drift_rows"])


if __name__ == "__main__":
    unittest.main()
