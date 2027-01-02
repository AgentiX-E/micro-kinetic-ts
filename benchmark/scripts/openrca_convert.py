#!/usr/bin/env python3
"""Convert OpenRCA ICLR'25 telemetry windows into per-query normalised JSON cases.

OpenRCA (ICLR'25, ``microsoft/OpenRCA``) ships four query files over three
systems (Bank, Market/cloudbed-1, Market/cloudbed-2, Telecom) and raw telemetry
tree-per-date CSV files. This adapter owns ONLY the corpus-specific translation:

* parse each query instruction into a date, a 30-minute query window, and the
  declared failure count (1 or 2);
* stream the relevant telemetry CSV files once per date, keeping rows that fall
  inside any query window plus a pre-roll baseline;
* aggregate metric samples into one-minute buckets per entity and metric label;
* derive directed call edges from trace span parent links;
* retain error-like log entries (when the system has logs);
* emit one deterministic ``case.json`` per query row for the TypeScript engine
  runner (``benchmarks/src/run-openrca-agent.ts``).

The row id written to each case is the 0-based index in the FULL system query
file, even when ``--dates`` selects a shard's slice. The evaluator's six shard
contract requires the union of shard row ids to cover ``0..N-1`` exactly once;
a re-numbered per-shard id would make that contract impossible to satisfy.

Usage:
    python3 scripts/openrca_convert.py \\
        --system Telecom \\
        --telemetry dataset/Telecom/telemetry \\
        --query scripts/fixtures/openrca/Telecom.query.csv \\
        --out cases/telecom-early \\
        [--dates 2020_04_11,2020_05_22]

@module scripts/openrca_convert
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import re
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

TZ_SHANGHAI = timezone(timedelta(hours=8))

BUCKET_MS = 60_000
DEFAULT_PRE_ROLL_MS = 15 * 60_000
DEFAULT_POST_ROLL_MS = 5 * 60_000
MAX_LOGS_PER_QUERY = 500

MONTH_PATTERN = (
    "January|February|March|April|May|June|July|August|September|"
    "October|November|December"
)
DATE_PATTERN = re.compile(rf"\b({MONTH_PATTERN})\s+(\d{{1,2}}),\s+(\d{{4}})\b")
TIME_RANGE_PATTERN = re.compile(
    r"\b(\d{1,2}):(\d{2})\b(.*?)\b(\d{1,2}):(\d{2})\b"
)
# Count phrases sometimes place one modifier between the number and "failures"
# ("two system failures", "two recorded failures"). The negative lookahead keeps the
# modifier from swallowing a following count word, so "cloudbed-1 experienced two
# failures" still resolves to two rather than latching onto the trailing digit.
MULTI_FAILURE_PATTERN = re.compile(
    r"\b(two|three|four|\d+)\s+"
    r"(?:(?!one\b|two\b|three\b|four\b|single\b|\d)[A-Za-z-]+\s+)?"
    r"failures?\b",
    re.IGNORECASE,
)
DECLARED_FAILURE_PATTERN = re.compile(
    r"number of failures[^.]*?\bis\s+(one|two|three|four|\d+)\b", re.IGNORECASE
)
WORD_COUNTS = {"one": 1, "two": 2, "three": 3, "four": 4}

SYSTEMS = ("Bank", "Market", "Telecom")


@dataclass(frozen=True)
class QueryWindow:
    """One query row's parsed time window and failure count."""

    row_id: int
    task_index: int
    failure_count: int
    date: str
    start_ms: int
    end_ms: int
    instruction: str

    @property
    def window_start_ms(self) -> int:
        return self.start_ms - DEFAULT_PRE_ROLL_MS

    @property
    def window_end_ms(self) -> int:
        return self.end_ms + DEFAULT_POST_ROLL_MS


@dataclass
class Accumulator:
    """Per-query metric buckets, trace links and retained log entries."""

    query: QueryWindow
    metrics: dict[str, dict[str, dict[int, list[float]]]] = field(default_factory=dict)
    logs: list[dict[str, Any]] = field(default_factory=list)
    spans: dict[str, str] = field(default_factory=dict)
    pending_edges: list[tuple[str, str]] = field(default_factory=list)
    edges: set[tuple[str, str]] = field(default_factory=set)

    def add_metric(self, entity: str, label: str, ts_ms: int, value: float) -> None:
        """Accumulate one sample into the entity/label/bucket mean."""
        if not entity or not math.isfinite(value):
            return
        bucket = (ts_ms // BUCKET_MS) * BUCKET_MS
        by_label = self.metrics.setdefault(entity, {})
        by_bucket = by_label.setdefault(label, {})
        cell = by_bucket.get(bucket)
        if cell is None:
            by_bucket[bucket] = [value, 1.0]
        else:
            cell[0] += value
            cell[1] += 1.0

    def add_span(self, span_id: str, parent_id: str, entity: str) -> None:
        """Record one span and its parent relation for later edge resolution."""
        if not entity:
            return
        if span_id:
            self.spans[span_id] = entity
        if parent_id:
            self.pending_edges.append((parent_id, entity))

    def add_log(self, entry: dict[str, Any]) -> None:
        """Retain an error-like log entry up to the per-query cap."""
        if len(self.logs) < MAX_LOGS_PER_QUERY:
            self.logs.append(entry)

    def finalize_edges(self) -> list[list[str]]:
        """Resolve parent span links into distinct directed call edges."""
        for parent_id, child in self.pending_edges:
            parent = self.spans.get(parent_id)
            if parent and parent != child:
                self.edges.add((parent, child))
        ordered = sorted(self.edges)
        return [[parent, child] for parent, child in ordered]

    def to_case_json(self) -> dict[str, Any]:
        """Render the query's accumulated telemetry in the runner's case schema."""
        entities: dict[str, list[dict[str, Any]]] = {}
        for entity in sorted(self.metrics):
            series_list: list[dict[str, Any]] = []
            labels = self.metrics[entity]
            for label in sorted(labels):
                buckets = labels[label]
                timestamps = sorted(buckets)
                values = [round(buckets[t][0] / buckets[t][1], 6) for t in timestamps]
                if len(timestamps) >= 2:
                    series_list.append(
                        {"label": label, "timestamps": timestamps, "values": values}
                    )
            if series_list:
                entities[entity] = series_list
        return {
            "rowId": self.query.row_id,
            "taskIndex": self.query.task_index,
            "failureCount": self.query.failure_count,
            "windowStartMs": self.query.window_start_ms,
            "windowEndMs": self.query.window_end_ms,
            "queryStartMs": self.query.start_ms,
            "queryEndMs": self.query.end_ms,
            "injectTimeMs": self.query.start_ms,
            "traceEdges": self.finalize_edges(),
            "logs": self.logs,
            "entities": entities,
        }


def parse_duration_word(token: str) -> int:
    """Map a count word or decimal string to an integer."""
    lowered = token.strip().lower()
    if lowered in WORD_COUNTS:
        return WORD_COUNTS[lowered]
    return int(lowered)


def parse_instruction(instruction: str, row_id: int = 0) -> QueryWindow:
    """Parse one OpenRCA instruction into its date, window and failure count."""
    date_match = DATE_PATTERN.search(instruction)
    if date_match is None:
        raise ValueError(f"query row {row_id}: no calendar date in instruction")
    time_match = TIME_RANGE_PATTERN.search(instruction)
    if time_match is None:
        raise ValueError(f"query row {row_id}: no time range in instruction")

    day = datetime.strptime(date_match.group(0), "%B %d, %Y").date()
    sh, sm = int(time_match.group(1)), int(time_match.group(2))
    eh, em = int(time_match.group(4)), int(time_match.group(5))
    start = datetime(day.year, day.month, day.day, sh, sm, tzinfo=TZ_SHANGHAI)
    between = time_match.group(3)
    end_date_match = DATE_PATTERN.search(between)
    if end_date_match is not None:
        end_day = datetime.strptime(end_date_match.group(0), "%B %d, %Y").date()
    else:
        end_day = day
    end = datetime(end_day.year, end_day.month, end_day.day, eh, em, tzinfo=TZ_SHANGHAI)
    if end == start:
        raise ValueError(f"query row {row_id}: time range is not increasing")
    if end < start and end_date_match is None:
        end = end + timedelta(days=1)

    failure_count = 1
    multi = MULTI_FAILURE_PATTERN.search(instruction)
    declared = DECLARED_FAILURE_PATTERN.search(instruction)
    if multi is not None:
        failure_count = parse_duration_word(multi.group(1))
    elif declared is not None:
        failure_count = parse_duration_word(declared.group(1))
    if failure_count < 1:
        raise ValueError(f"query row {row_id}: failure count must be positive")

    return QueryWindow(
        row_id=row_id,
        task_index=0,
        failure_count=failure_count,
        date=day.strftime("%Y_%m_%d"),
        start_ms=int(start.timestamp() * 1000),
        end_ms=int(end.timestamp() * 1000),
        instruction=instruction,
    )


def parse_query_rows(
    query_path: Path, dates: set[str] | None = None
) -> list[QueryWindow]:
    """Read a query CSV and return the selected windows, preserving row ids."""
    windows: list[QueryWindow] = []
    with query_path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        for row_id, row in enumerate(reader):
            task_text = (row.get("task_index") or "").strip()
            task_match = re.fullmatch(r"task_(\d+)", task_text)
            if task_match is None:
                raise ValueError(f"query row {row_id}: invalid task_index {task_text!r}")
            parsed = parse_instruction(row.get("instruction") or "", row_id)
            if dates is not None and parsed.date not in dates:
                continue
            windows.append(
                QueryWindow(
                    row_id=parsed.row_id,
                    task_index=int(task_match.group(1)),
                    failure_count=parsed.failure_count,
                    date=parsed.date,
                    start_ms=parsed.start_ms,
                    end_ms=parsed.end_ms,
                    instruction=parsed.instruction,
                )
            )
    return windows


def normalize_entity(system: str, raw: str | None) -> str:
    """Map a corpus component identifier onto one engine entity id."""
    value = (raw or "").strip()
    if not value:
        return ""
    if system != "Market":
        return value
    if ".source." in value:
        return value.split(".source.", 1)[0]
    if ".destination." in value:
        return value.split(".destination.", 1)[0]
    if ".ts:" in value:
        return value.split(".ts:", 1)[0]
    if "." in value and value.startswith("node-"):
        return value.split(".", 1)[1]
    if value.endswith("-grpc"):
        return value[: -len("-grpc")]
    return value


def parse_number(value: str | None) -> float | None:
    """Parse a finite float, returning None for blanks and malformed cells."""
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    try:
        parsed = float(text)
    except ValueError:
        return None
    return parsed if math.isfinite(parsed) else None


def timestamp_ms(system: str, value: str | None, *, kind: str) -> int | None:
    """Convert a corpus timestamp cell to Unix milliseconds.

    Bank and Market metric/log timestamps are seconds; Telecom metric
    timestamps and every system's trace timestamps are already milliseconds.
    """
    parsed = parse_number(value)
    if parsed is None or parsed <= 0:
        return None
    if kind == "trace" or system == "Telecom":
        return int(parsed)
    return int(parsed * 1000)


def error_log_level(message: str) -> str | None:
    """Return ERROR/WARN when the message looks like an error, else None."""
    lowered = message.lower()
    if any(
        token in lowered
        for token in ("error", "exception", "failed", "failure", "timeout", "refused", "oom")
    ):
        return "ERROR"
    if "warn" in lowered:
        return "WARN"
    return None


def active_queries_by_bucket(
    windows: Iterable[QueryWindow],
) -> dict[int, list[Accumulator]]:
    """Index accumulators by one-minute bucket for O(1) row dispatch."""
    mapping: dict[int, list[Accumulator]] = {}
    for window in windows:
        acc = Accumulator(window)
        first = (window.window_start_ms // BUCKET_MS) * BUCKET_MS
        last = (window.window_end_ms // BUCKET_MS) * BUCKET_MS
        bucket = first
        while bucket <= last:
            mapping.setdefault(bucket, []).append(acc)
            bucket += BUCKET_MS
    return mapping


def matching_accumulators(
    mapping: dict[int, list[Accumulator]], ts_ms: int
) -> list[Accumulator]:
    """Return the accumulators whose exact window contains this timestamp."""
    bucket = (ts_ms // BUCKET_MS) * BUCKET_MS
    candidates = mapping.get(bucket)
    if not candidates:
        return []
    return [
        acc
        for acc in candidates
        if acc.query.window_start_ms <= ts_ms <= acc.query.window_end_ms
    ]


MetricEmit = Callable[[str, str, int, float], None]


def metric_row_events(
    system: str, file_name: str, row: dict[str, str]
) -> list[tuple[str, str, int, float]]:
    """Translate one metric CSV row into (entity, label, timestamp_ms, value)."""
    events: list[tuple[str, str, int, float]] = []
    if file_name.startswith("metric_app"):
        # The app-level file keys business services that are not components in
        # the labelled candidate sets (Bank tc values, Telecom osb_*); including
        # them would inject a non-labellable candidate into every ranking.
        return events

    if "timestamp" not in row or not file_name.startswith("metric_"):
        return events
    ts = timestamp_ms(system, row.get("timestamp"), kind="metric")
    if ts is None:
        return events

    if system == "Market" and file_name.startswith("metric_service"):
        entity = normalize_entity(system, row.get("service"))
        if not entity:
            return events
        for metric in ("rr", "sr", "mrt", "count"):
            value = parse_number(row.get(metric))
            if value is not None:
                events.append((entity, f"service:{metric}", ts, value))
        return events

    entity = normalize_entity(system, row.get("cmdb_id"))
    label = (row.get("kpi_name") or row.get("name") or "").strip()
    value = parse_number(row.get("value"))
    if entity and label and value is not None:
        events.append((entity, label, ts, value))
    return events


def process_metric_file(
    path: Path,
    system: str,
    mapping: dict[int, list[Accumulator]],
) -> int:
    """Stream one metric CSV into the active query accumulators."""
    rows_used = 0
    with path.open(newline="", encoding="utf-8", errors="replace") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            for entity, label, ts, value in metric_row_events(system, path.name, row):
                matched = matching_accumulators(mapping, ts)
                if not matched:
                    continue
                for acc in matched:
                    acc.add_metric(entity, label, ts, value)
                rows_used += 1
    return rows_used


def trace_row_event(
    system: str, row: dict[str, str]
) -> tuple[str, str, str, int] | None:
    """Extract (span_id, parent_id, entity, timestamp_ms) from one trace row."""
    if system == "Telecom":
        span_id = (row.get("id") or "").strip()
        parent_id = (row.get("pid") or "").strip()
        ts = timestamp_ms(system, row.get("startTime"), kind="trace")
    elif system == "Market":
        span_id = (row.get("span_id") or "").strip()
        parent_id = (row.get("parent_span") or "").strip()
        ts = timestamp_ms(system, row.get("timestamp"), kind="trace")
    else:
        span_id = (row.get("span_id") or "").strip()
        parent_id = (row.get("parent_id") or "").strip()
        ts = timestamp_ms(system, row.get("timestamp"), kind="trace")
    entity = normalize_entity(system, row.get("cmdb_id"))
    if ts is None or not entity:
        return None
    return span_id, parent_id, entity, ts


def process_trace_file(
    path: Path,
    system: str,
    mapping: dict[int, list[Accumulator]],
) -> int:
    """Stream one trace CSV, recording span links in active query windows."""
    rows_used = 0
    with path.open(newline="", encoding="utf-8", errors="replace") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            event = trace_row_event(system, row)
            if event is None:
                continue
            span_id, parent_id, entity, ts = event
            matched = matching_accumulators(mapping, ts)
            if not matched:
                continue
            for acc in matched:
                acc.add_span(span_id, parent_id, entity)
            rows_used += 1
    return rows_used


def process_log_file(
    path: Path,
    system: str,
    mapping: dict[int, list[Accumulator]],
) -> int:
    """Stream one log CSV, retaining error-like entries in active windows."""
    rows_used = 0
    with path.open(newline="", encoding="utf-8", errors="replace") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            ts = timestamp_ms(system, row.get("timestamp"), kind="log")
            if ts is None:
                continue
            message = (row.get("value") or "").strip()
            level = error_log_level(message)
            if level is None:
                continue
            entity = normalize_entity(system, row.get("cmdb_id"))
            if not entity:
                continue
            matched = matching_accumulators(mapping, ts)
            if not matched:
                continue
            for acc in matched:
                acc.add_log(
                    {"timestamp": ts, "service": entity, "level": level, "message": message}
                )
            rows_used += 1
    return rows_used


def telemetry_files(date_dir: Path) -> list[Path]:
    """List metric/trace/log CSV files under one date directory in stable order."""
    files: list[Path] = []
    for kind in ("metric", "trace", "log"):
        sub = date_dir / kind
        if sub.is_dir():
            files.extend(sorted(sub.glob("*.csv")))
    return files


def convert_windows(
    windows: list[QueryWindow],
    telemetry_root: Path,
    system: str,
    out_dir: Path,
) -> dict[str, Any]:
    """Convert the selected query windows into ``case.json`` files."""
    if not windows:
        raise ValueError("no query rows selected")
    out_dir.mkdir(parents=True, exist_ok=True)
    by_date: dict[str, list[QueryWindow]] = {}
    for window in windows:
        by_date.setdefault(window.date, []).append(window)

    missing_dates = [
        date for date in sorted(by_date) if not (telemetry_root / date).is_dir()
    ]
    if missing_dates:
        raise FileNotFoundError(
            f"telemetry date directories missing under {telemetry_root}: "
            + ", ".join(missing_dates)
        )

    written: list[dict[str, Any]] = []
    for date in sorted(by_date):
        mapping = active_queries_by_bucket(by_date[date])
        date_dir = telemetry_root / date
        for path in telemetry_files(date_dir):
            if path.name.startswith("metric_"):
                process_metric_file(path, system, mapping)
            elif path.name.startswith("trace"):
                process_trace_file(path, system, mapping)
            elif path.name.startswith("log"):
                process_log_file(path, system, mapping)
        accumulators: dict[int, Accumulator] = {}
        for accs in mapping.values():
            for acc in accs:
                accumulators[acc.query.row_id] = acc
        for row_id in sorted(accumulators):
            case = accumulators[row_id].to_case_json()
            path = out_dir / f"{case['rowId']:04d}.json"
            path.write_text(json.dumps(case, separators=(",", ":")) + "\n", encoding="utf-8")
            written.append(
                {
                    "rowId": case["rowId"],
                    "taskIndex": case["taskIndex"],
                    "entities": len(case["entities"]),
                    "edges": len(case["traceEdges"]),
                    "logs": len(case["logs"]),
                }
            )
    written.sort(key=lambda item: item["rowId"])
    summary = {
        "system": system,
        "queries": len(written),
        "rows": written,
    }
    (out_dir / "convert-summary.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8"
    )
    return summary


def parse_args(argv: list[str]) -> argparse.Namespace:
    """Parse the converter CLI arguments."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--system", required=True, choices=SYSTEMS)
    parser.add_argument("--telemetry", required=True, type=Path)
    parser.add_argument("--query", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument(
        "--dates",
        default="",
        help="comma-separated YYYY_MM_DD slice; default keeps every query row",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """CLI entry point."""
    args = parse_args(list(sys.argv[1:] if argv is None else argv))
    dates = {item.strip() for item in args.dates.split(",") if item.strip()}
    try:
        windows = parse_query_rows(args.query, dates if dates else None)
        summary = convert_windows(windows, args.telemetry, args.system, args.out)
    except (ValueError, FileNotFoundError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(
        f"converted {summary['queries']} {args.system} queries "
        f"into {args.out}"
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
