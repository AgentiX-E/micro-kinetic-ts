"""The OpenRCA (ICLR'25) answer protocol, with the network removed.

## The corpus this module scores — and the one it does not

OpenRCA (`microsoft/OpenRCA`) asks an agent for a tuple of
`(root cause occurrence datetime, root cause component, root cause reason)` per
failure and scores each query against the criteria its `scoring_points` declares.
The public corpus holds **335 queries** across four query files — `Bank` (136),
`Market/cloudbed-1` (70), `Market/cloudbed-2` (78) and `Telecom` (51) — with seven
task types (`task_1` asks for the time alone, `task_7` for all three fields).

This is NOT OpenRCA 2.0. OpenRCA 2.0 is PAVE / OPS-Lite (500 cases, the second
population of the RCABench board), already scored by the deterministic engine at
73.0 % Top@1 and on its three causal-process rungs (`micro-kinetic-ts-docs/ops-lite-measurement.md`).
The two corpora share an author group and a name, not a unit: OpenRCA scores a
partially-credited tuple, OPS-Lite scores a service ranking and a verified graph.
An earlier progress record conflated them and called OpenRCA 2.0 unmeasured; that
claim is corrected in `micro-kinetic-ts-docs/openrca-protocol.md` §1.

## Why this module exists

The repository's `scripts/evaluate-openrca.py` was scaffolding that had never run
(`openrca-evaluate.yml` has zero runs since it was written). Its evaluator failed
in four independent ways, each reproduced in `micro-kinetic-ts-docs/openrca-protocol.md` §3:

1. upstream `evaluate.py` takes a LIST of prediction files matched 1:1 to a list
   of query files; the wrapper passed one merged CSV against six `-q` flags;
2. repeating `-q` overwrites the previous value under argparse `nargs='+'`;
3. upstream raises `ValueError` on a prediction/query length mismatch and its
   `__main__` loop swallows the error with `continue`, leaving an empty report;
4. the wrapper read the report's last row as "the metrics" and dropped the
   strict/partial table entirely.

This module implements the protocol against the official semantics, pinned
digit-for-digit to `microsoft/OpenRCA` `main/evaluate.py` on the four archive
prediction files the upstream repository ships (335 rows, 0 score mismatches;
`benchmarks/baselines/openrca-archive.json`). It reads plain CSV with the standard
library only — no pandas, no Google Drive, no `git clone`.

## Deliberate differences from the upstream script

* **Failing loudly, not quietly.** A missing column, a duplicate or missing
  `row_id`, a length mismatch or a malformed `task_index` raises
  :class:`OpenRCAError`; upstream's `continue` would leave a short report looking
  like a lower score.
* **Exact partial sums.** Scores are rounded to two decimals exactly as upstream
  computes them, then summed as `Decimal(str(score))`; upstream's float sum prints
  `63.73000000000000419.02%` for the archive baseline.
* **A complete prediction directory.** Every shard on disk belongs to one of the
  four query files and the union of their `row_id` rows must cover the query file
  exactly once, so a partially downloaded prediction set cannot produce a
  confident-looking number over fewer cases.
"""

from __future__ import annotations

import argparse
import csv
import itertools
import json
import re
import sys
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Iterable, Sequence

TIME_FORMAT = "%Y-%m-%d %H:%M:%S"
TIME_TOLERANCE_SECONDS = 60

# The exact grammar upstream `main/evaluate.py` uses to pull root-cause objects out of
# a prediction string. Each field is optional, so the task types that ask for one or
# two fields are scored by the same parser.
PREDICTION_PATTERN = re.compile(
    r'\{\s*'
    r'(?:"root cause occurrence datetime":\s*"(.*?)")?,?\s*'
    r'(?:"root cause component":\s*"(.*?)")?,?\s*'
    r'(?:"root cause reason":\s*"(.*?)")?\s*'
    r'\}'
)

# The three scoring-point sentences, in the order upstream counts their criteria.
COMPONENT_PATTERN = re.compile(r"The (?:\d+-th|only) predicted root cause component is ([^\n]+)")
REASON_PATTERN = re.compile(r"The (?:\d+-th|only) predicted root cause reason is ([^\n]+)")
TIME_PATTERN = re.compile(
    r"The (?:\d+-th|only) root cause occurrence time is within 1 minutes \(i\.e\., <=1min\) of ([^\n]+)"
)

TASK_INDEX_PATTERN = re.compile(r"^task_(\d+)$")

DIFFICULTIES = ("easy", "middle", "hard")


class OpenRCAError(ValueError):
    """An input that does not satisfy the OpenRCA answer protocol."""


@dataclass(frozen=True)
class QuerySpec:
    """One query file and the sibling-repository shards that answer it."""

    system: str
    upstream_path: tuple[str, ...]
    fixture_name: str
    shards: tuple[str, ...]


#: The four query files of OpenRCA ICLR'25 and the six shard keys of the sibling
#: predictor repositories (`openrca-<system>-dates-<slice>`).
QUERY_SPECS = (
    QuerySpec(
        "bank",
        ("Bank", "query.csv"),
        "Bank.query.csv",
        ("bank-early", "bank-late"),
    ),
    QuerySpec(
        "market-cb1",
        ("Market", "cloudbed-1", "query.csv"),
        "Market-cloudbed-1.query.csv",
        ("market-cb1",),
    ),
    QuerySpec(
        "market-cb2",
        ("Market", "cloudbed-2", "query.csv"),
        "Market-cloudbed-2.query.csv",
        ("market-cb2",),
    ),
    QuerySpec(
        "telecom",
        ("Telecom", "query.csv"),
        "Telecom.query.csv",
        ("telecom-early", "telecom-late"),
    ),
)

SHARD_SYSTEMS = {shard: spec.system for spec in QUERY_SPECS for shard in spec.shards}

#: The packaged ground-truth query fixtures (MIT-licensed, pinned by sha256 in
#: `benchmarks/baselines/openrca-archive.json`). Evaluation therefore needs no network.
DEFAULT_GROUNDTRUTH_DIR = Path(__file__).resolve().parent / "fixtures" / "openrca"


@dataclass(frozen=True)
class Prediction:
    """One predicted root cause tuple."""

    occurrence_datetime: str
    component: str
    reason: str


@dataclass(frozen=True)
class ScoringPoints:
    """The criteria a query's `scoring_points` declares."""

    components: tuple[str, ...]
    reasons: tuple[str, ...]
    times: tuple[str, ...]

    @property
    def prediction_count(self) -> int:
        """How many root-cause objects the prediction must contain to be scored."""
        return max(len(self.components), len(self.reasons), len(self.times))

    @property
    def criteria_count(self) -> int:
        """The denominator of the per-query score."""
        return len(self.components) + len(self.reasons) + len(self.times)

    def all_criteria(self) -> tuple[str, ...]:
        """Every criterion in upstream's order: components, reasons, then times."""
        return self.components + self.reasons + self.times


@dataclass(frozen=True)
class CaseScore:
    """One query's outcome."""

    passed: tuple[str, ...]
    failed: tuple[str, ...]
    score: float


@dataclass(frozen=True)
class ReportRow:
    """One scored query, carrying everything a report or a summary needs."""

    system: str
    row_id: int
    task_index: str
    difficulty: str
    query: str
    answer: str
    groundtruth: str
    passed: tuple[str, ...]
    failed: tuple[str, ...]
    score: float


@dataclass(frozen=True)
class Bucket:
    """Aggregate over a population of rows."""

    total: int
    strict: int
    partial: float


@dataclass(frozen=True)
class Summary:
    """The two accuracy tables upstream prints, plus per-task and per-file splits."""

    total: Bucket
    by_difficulty: dict[str, Bucket]
    by_task: dict[str, Bucket]
    by_system: dict[str, Bucket]


def parse_prediction(text: str) -> tuple[Prediction, ...]:
    """Extract every root-cause tuple from a prediction string.

    @param text - The prediction cell, e.g. a numbered JSON-like object or any
        string carrying `{...}` objects in the upstream field order.
    @returns The tuples in the order they appear.
    """
    return tuple(
        Prediction(
            occurrence_datetime=occurrence_datetime,
            component=component,
            reason=reason,
        )
        for occurrence_datetime, component, reason in PREDICTION_PATTERN.findall(text)
    )


def parse_scoring_points(text: str) -> ScoringPoints:
    """Extract the criteria a query's `scoring_points` declares.

    @param text - Newline-separated scoring-point sentences.
    @returns The criteria by field.
    """
    return ScoringPoints(
        components=tuple(COMPONENT_PATTERN.findall(text)),
        reasons=tuple(REASON_PATTERN.findall(text)),
        times=tuple(TIME_PATTERN.findall(text)),
    )


def time_matches(expected: str, predicted: str) -> bool:
    """Whether two `%Y-%m-%d %H:%M:%S` timestamps are within 1 minute.

    Matches upstream: an unparseable timestamp on either side is a miss, not an
    exception. The boundary is inclusive (`<= 60` seconds).

    @param expected - The ground-truth timestamp.
    @param predicted - The predicted timestamp.
    @returns Whether the tolerance is met.
    """
    try:
        expected_time = datetime.strptime(expected, TIME_FORMAT)
        predicted_time = datetime.strptime(predicted, TIME_FORMAT)
    except ValueError:
        return False
    return abs((expected_time - predicted_time).total_seconds()) <= TIME_TOLERANCE_SECONDS


def score_case(prediction: str, scoring_points: str) -> CaseScore:
    """Score one prediction against one query's scoring points.

    The semantics are upstream's: a prediction is scored only when its object count
    equals the query's criterion count; permutations of the predicted objects are
    tried until one maximizes the number of matched criteria; the score is
    `round(matched / criteria_count, 2)`.

    @param prediction - The prediction cell.
    @param scoring_points - The query's `scoring_points` cell.
    @returns The passing/failing criteria and the rounded score.
    """
    points = parse_scoring_points(scoring_points)
    if points.criteria_count == 0:
        raise OpenRCAError("scoring_points declare no criteria, so the score has no denominator")
    criteria = points.all_criteria()
    predictions = parse_prediction(prediction)
    if len(predictions) != points.prediction_count:
        return CaseScore(passed=(), failed=criteria, score=0.0)

    best_matched = -1
    best_passed: list[str] = []
    for permutation in itertools.permutations(predictions):
        matched = 0
        passed: list[str] = []
        for index in range(points.prediction_count):
            candidate = permutation[index]
            if len(points.components) == points.prediction_count and candidate.component == points.components[index]:
                matched += 1
                passed.append(points.components[index])
            if len(points.reasons) == points.prediction_count and candidate.reason == points.reasons[index]:
                matched += 1
                passed.append(points.reasons[index])
            if len(points.times) == points.prediction_count and time_matches(
                points.times[index], candidate.occurrence_datetime
            ):
                matched += 1
                passed.append(points.times[index])
        if matched > best_matched:
            best_matched = matched
            best_passed = passed
    passed_set = set(best_passed)
    failed = tuple(criterion for criterion in criteria if criterion not in passed_set)
    return CaseScore(
        passed=tuple(best_passed),
        failed=failed,
        score=round(best_matched / points.criteria_count, 2),
    )


def difficulty_of(task_index: str) -> str:
    """The difficulty bucket upstream derives from `task_index`.

    `task_1` to `task_3` are `easy`, `task_4` to `task_6` are `middle`, and every
    later task is `hard`. A task index outside the `task_<n>` grammar is refused
    rather than silently bucketed.

    @param task_index - e.g. `task_3`.
    @returns One of `easy`, `middle`, `hard`.
    """
    match = TASK_INDEX_PATTERN.match(task_index)
    if match is None:
        raise OpenRCAError(f"task_index '{task_index}' does not match 'task_<n>'")
    number = int(match.group(1))
    if number <= 3:
        return "easy"
    if number <= 6:
        return "middle"
    return "hard"


def _read_csv(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        raise OpenRCAError(f"file not found: {path}")
    with path.open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def _require_columns(rows: Sequence[dict[str, str]], columns: Iterable[str], source: object) -> None:
    if not rows:
        raise OpenRCAError(f"{source} contains no rows")
    present = set(rows[0].keys())
    missing = [column for column in columns if column not in present]
    if missing:
        raise OpenRCAError(f"{source} is missing column(s): {', '.join(missing)}")


def _read_query_rows(path: Path) -> list[dict[str, str]]:
    rows = _read_csv(path)
    _require_columns(rows, ("instruction", "scoring_points", "task_index"), path)
    for row in rows:
        difficulty_of(row["task_index"])
    return rows


def parse_row_id(value: str, source: object) -> int:
    """Parse a `row_id` cell, which pandas/pyarrow may have written as `3.0`.

    @param value - The raw cell.
    @param source - Where it came from, for the error message.
    @returns The non-negative integer row id.
    """
    try:
        numeric = float(value)
    except (TypeError, ValueError) as exc:
        raise OpenRCAError(f"{source}: row_id '{value}' is not a number") from exc
    if not numeric.is_integer():
        raise OpenRCAError(f"{source}: row_id '{value}' is not an integer")
    row_id = int(numeric)
    if row_id < 0:
        raise OpenRCAError(f"{source}: row_id '{value}' is negative")
    return row_id


def _align_predictions(
    prediction_rows: list[dict[str, str]], query_count: int, source: object
) -> list[str]:
    """Order a prediction CSV's answers to match the query rows 0..n-1."""
    _require_columns(prediction_rows, ("prediction",), source)
    if "row_id" in prediction_rows[0]:
        ordered: dict[int, str] = {}
        for row in prediction_rows:
            row_id = parse_row_id(row["row_id"], source)
            if row_id in ordered:
                raise OpenRCAError(f"{source}: duplicate row_id {row_id}")
            ordered[row_id] = row["prediction"]
        expected = set(range(query_count))
        if set(ordered) != expected:
            missing = sorted(expected - set(ordered))
            extra = sorted(set(ordered) - expected)
            raise OpenRCAError(
                f"{source}: row_id set does not cover the {query_count} query rows "
                f"(missing {missing}, unexpected {extra})"
            )
        return [ordered[index] for index in range(query_count)]
    if len(prediction_rows) != query_count:
        raise OpenRCAError(
            f"{source}: {len(prediction_rows)} prediction rows against {query_count} query rows"
        )
    return [row["prediction"] for row in prediction_rows]


def _score_rows(
    query_rows: Sequence[dict[str, str]], predictions: Sequence[str], system: str
) -> list[ReportRow]:
    """Score already-aligned predictions; callers guarantee equal lengths."""
    scored: list[ReportRow] = []
    for index, (query, prediction) in enumerate(zip(query_rows, predictions)):
        outcome = score_case(prediction, query["scoring_points"])
        task_index = query["task_index"]
        scored.append(
            ReportRow(
                system=system,
                row_id=index,
                task_index=task_index,
                difficulty=difficulty_of(task_index),
                query=query["instruction"],
                answer=prediction,
                groundtruth=query["scoring_points"],
                passed=outcome.passed,
                failed=outcome.failed,
                score=outcome.score,
            )
        )
    return scored


def evaluate_file_pair(prediction_csv: Path, query_csv: Path, system: str = "") -> list[ReportRow]:
    """Score one prediction CSV against one query CSV.

    @param prediction_csv - CSV with a `prediction` column and optionally `row_id`.
    @param query_csv - CSV with `instruction`, `scoring_points` and `task_index`.
    @param system - Label recorded on each row.
    @returns One report row per query.
    """
    query_rows = _read_query_rows(query_csv)
    prediction_rows = _read_csv(prediction_csv)
    predictions = _align_predictions(prediction_rows, len(query_rows), prediction_csv)
    return _score_rows(query_rows, predictions, system)


def resolve_query_path(groundtruth_dir: Path, spec: QuerySpec) -> Path:
    """Locate one query file under either the fixture layout or the upstream tree.

    @param groundtruth_dir - Directory holding the query files.
    @param spec - Which query file.
    @returns The path that exists.
    """
    flattened = groundtruth_dir / spec.fixture_name
    if flattened.is_file():
        return flattened
    nested = groundtruth_dir.joinpath(*spec.upstream_path)
    if nested.is_file():
        return nested
    raise OpenRCAError(
        f"no query file for '{spec.system}': looked for {flattened} and {nested}"
    )


def _read_shard_predictions(path: Path) -> list[tuple[int, str]]:
    rows = _read_csv(path)
    _require_columns(rows, ("row_id", "prediction"), path)
    return [(parse_row_id(row["row_id"], path), row["prediction"]) for row in rows]


def load_shard_predictions(shard_dir: Path) -> dict[int, str]:
    """Read every prediction CSV under one shard directory.

    @param shard_dir - Directory of an extracted shard artifact.
    @returns Map of row id to prediction string.
    """
    if not shard_dir.is_dir():
        raise OpenRCAError(f"prediction shard directory not found: {shard_dir}")
    csv_files = sorted(shard_dir.rglob("*.csv"))
    if not csv_files:
        raise OpenRCAError(f"prediction shard directory contains no CSV: {shard_dir}")
    rows: dict[int, str] = {}
    for path in csv_files:
        for row_id, prediction in _read_shard_predictions(path):
            if row_id in rows:
                raise OpenRCAError(f"{path}: duplicate row_id {row_id} across shard files")
            rows[row_id] = prediction
    return rows


def evaluate_directory(predictions_dir: Path, groundtruth_dir: Path) -> list[ReportRow]:
    """Score a complete extraction of the six shard prediction artifacts.

    @param predictions_dir - Directory with one subdirectory per shard key.
    @param groundtruth_dir - Directory holding the four query files.
    @returns All 335 report rows across the four query files.
    """
    if not predictions_dir.is_dir():
        raise OpenRCAError(f"predictions directory not found: {predictions_dir}")
    unknown = sorted(
        child.name
        for child in predictions_dir.iterdir()
        if child.is_dir()
        and child.name not in SHARD_SYSTEMS
        and any(child.rglob("*.csv"))
    )
    if unknown:
        raise OpenRCAError(f"unknown shard directories with CSV files: {', '.join(unknown)}")
    rows: list[ReportRow] = []
    for spec in QUERY_SPECS:
        query_rows = _read_query_rows(resolve_query_path(groundtruth_dir, spec))
        predictions: dict[int, str] = {}
        for shard in spec.shards:
            for row_id, prediction in load_shard_predictions(predictions_dir / shard).items():
                if row_id in predictions:
                    raise OpenRCAError(
                        f"{spec.system}: duplicate row_id {row_id} across shards "
                        f"({shard})"
                    )
                predictions[row_id] = prediction
        expected = set(range(len(query_rows)))
        if set(predictions) != expected:
            missing = sorted(expected - set(predictions))
            extra = sorted(set(predictions) - expected)
            raise OpenRCAError(
                f"{spec.system}: prediction rows do not cover the {len(query_rows)} queries "
                f"(missing {missing}, unexpected {extra})"
            )
        ordered = [predictions[index] for index in range(len(query_rows))]
        rows.extend(_score_rows(query_rows, ordered, spec.system))
    return rows


def _bucket(rows: Sequence[ReportRow]) -> Bucket:
    return Bucket(
        total=len(rows),
        strict=sum(1 for row in rows if row.score == 1.0),
        partial=float(sum((Decimal(str(row.score)) for row in rows), Decimal("0"))),
    )


def _group_by(rows: Sequence[ReportRow], key: str) -> dict[str, Bucket]:
    keys = sorted({row.task_index if key == "task" else row.system if key == "system" else row.difficulty for row in rows})
    if key == "difficulty":
        # Keep the upstream table order instead of alphabetical (`easy, middle, hard`).
        keys = [name for name in DIFFICULTIES if any(row.difficulty == name for row in rows)]
    return {
        name: _bucket(
            [
                row
                for row in rows
                if (row.task_index if key == "task" else row.system if key == "system" else row.difficulty) == name
            ]
        )
        for name in keys
    }


def summarize(rows: Sequence[ReportRow]) -> Summary:
    """Aggregate report rows into the strict/partial tables and their splits.

    @param rows - Scored rows.
    @returns The summary; an empty population is refused.
    """
    if not rows:
        raise OpenRCAError("cannot summarize zero rows: the accuracy has no denominator")
    return Summary(
        total=_bucket(rows),
        by_difficulty=_group_by(rows, "difficulty"),
        by_task=_group_by(rows, "task"),
        by_system=_group_by(rows, "system"),
    )


def _accuracy_line(name: str, bucket: Bucket, partial: bool) -> str:
    if partial:
        credit = f"{bucket.partial:.2f}"
        accuracy = f"{100 * bucket.partial / bucket.total:.2f}%"
    else:
        credit = str(bucket.strict)
        accuracy = f"{100 * bucket.strict / bucket.total:.2f}%"
    return f"{name:<12}{bucket.total:<12}{credit:<12}{accuracy}"


def format_summary(summary: Summary) -> str:
    """Render the two tables upstream prints, with rounded partial totals.

    @param summary - The summary to print.
    @returns A deterministic multiline table.
    """
    lines = ["Strict Accuracy (Score == 1.0):"]
    lines.append("-" * 48)
    lines.append(f"{'Class':<12}{'Total(#)':<12}{'Correct(#)':<12}{'Accuracy(%)':<12}")
    lines.append("-" * 48)
    for difficulty in DIFFICULTIES:
        bucket = summary.by_difficulty.get(difficulty)
        if bucket is not None:
            lines.append(_accuracy_line(difficulty, bucket, partial=False))
    lines.append("-" * 48)
    lines.append(_accuracy_line("Total", summary.total, partial=False))
    lines.append("-" * 48)
    lines.append("")
    lines.append("Partial Accuracy (Score > 0.0 included):")
    lines.append("-" * 48)
    lines.append(f"{'Class':<12}{'Total(#)':<12}{'Correct(#)':<12}{'Accuracy(%)':<12}")
    lines.append("-" * 48)
    for difficulty in DIFFICULTIES:
        bucket = summary.by_difficulty.get(difficulty)
        if bucket is not None:
            lines.append(_accuracy_line(difficulty, bucket, partial=True))
    lines.append("-" * 48)
    lines.append(_accuracy_line("Total", summary.total, partial=True))
    lines.append("-" * 48)
    return "\n".join(lines)


def write_report_csv(rows: Sequence[ReportRow], output_path: Path) -> None:
    """Write the per-query report CSV, creating its parent directory.

    @param rows - Scored rows.
    @param output_path - Destination path.
    """
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            [
                "system",
                "row_id",
                "task_index",
                "difficulty",
                "query",
                "answer",
                "groundtruth",
                "passed",
                "failed",
                "score",
            ]
        )
        for row in rows:
            writer.writerow(
                [
                    row.system,
                    row.row_id,
                    row.task_index,
                    row.difficulty,
                    row.query,
                    row.answer,
                    row.groundtruth,
                    " | ".join(row.passed),
                    " | ".join(row.failed),
                    row.score,
                ]
            )


def _bucket_dict(bucket: Bucket) -> dict[str, object]:
    return {
        "total": bucket.total,
        "strict_correct": bucket.strict,
        "strict_accuracy": round(bucket.strict / bucket.total, 6),
        "partial_score": bucket.partial,
        "partial_accuracy": round(bucket.partial / bucket.total, 6),
    }


def build_submission(project: str, agent: str, repo: str, rows: Sequence[ReportRow]) -> dict[str, object]:
    """Build the leaderboard-submission JSON for a scored population.

    @param project - Project display name.
    @param agent - Agent description.
    @param repo - Source repository URL.
    @param rows - Scored rows.
    @returns The submission document.
    """
    summary = summarize(rows)
    return {
        "project": project,
        "agent": agent,
        "open_source": True,
        "repo": repo,
        "benchmark": "OpenRCA",
        "cases": summary.total.total,
        "metrics": {
            "strict_accuracy": round(summary.total.strict / summary.total.total, 6),
            "strict_correct": summary.total.strict,
            "partial_accuracy": round(summary.total.partial / summary.total.total, 6),
            "partial_score": summary.total.partial,
        },
        "per_difficulty": {
            name: _bucket_dict(bucket) for name, bucket in summary.by_difficulty.items()
        },
        "per_task": {name: _bucket_dict(bucket) for name, bucket in summary.by_task.items()},
        "per_file": {name: _bucket_dict(bucket) for name, bucket in summary.by_system.items()},
    }


def write_submission(submission: dict[str, object], output_path: Path) -> None:
    """Write the leaderboard submission JSON, creating its parent directory.

    @param submission - The document to serialize.
    @param output_path - Destination path.
    """
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(submission, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entry point used by `openrca-evaluate.yml`.

    @param argv - Arguments (defaults to `sys.argv[1:]`).
    @returns 0 on success, 2 when the prediction or query input is invalid.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Project display name.")
    parser.add_argument("--agent", required=True, help="Agent description for the leaderboard.")
    parser.add_argument("--repo", required=True, help="Source repository URL.")
    parser.add_argument(
        "--predictions-dir",
        required=True,
        help="Directory holding one subdirectory per shard key.",
    )
    parser.add_argument("--output", required=True, help="Evaluation report CSV path.")
    parser.add_argument(
        "--groundtruth-dir",
        default=str(DEFAULT_GROUNDTRUTH_DIR),
        help="Directory holding the four OpenRCA query files (default: packaged fixtures).",
    )
    parser.add_argument(
        "--submission",
        default=None,
        help="Leaderboard submission path (default: leaderboard-submission.json beside --output).",
    )
    args = parser.parse_args(argv)
    try:
        rows = evaluate_directory(Path(args.predictions_dir), Path(args.groundtruth_dir))
        summary = summarize(rows)
    except OpenRCAError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(format_summary(summary))
    output_path = Path(args.output)
    write_report_csv(rows, output_path)
    submission_path = (
        Path(args.submission)
        if args.submission is not None
        else output_path.parent / "leaderboard-submission.json"
    )
    write_submission(
        build_submission(args.project, args.agent, args.repo, rows),
        submission_path,
    )
    print(f"Wrote {output_path} ({len(rows)} rows) and {submission_path}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
