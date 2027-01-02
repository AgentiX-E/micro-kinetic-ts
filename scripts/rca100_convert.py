#!/usr/bin/env python3
"""Convert one RCA-100 v1.0 task (Parquet + UModel v3) into the JSON layout ``RCA100Loader`` reads.

The public RCA-100 v1.0 release
(``https://aiops-benchmark.oss-cn-hongkong.aliyuncs.com/rca/rca100/v1.0/``) stores
each of its 103 tasks as six telemetry files plus a task contract:

    task.json  metrics.parquet  logs.parquet  traces.parquet
    events.parquet  alerts.parquet  topology.json

The TypeScript loader (``src/kinetic/benchmarks/loaders/rca100-loader.ts``) reads
a different shape: JSON arrays per modality and a ``topology.json`` that is an
adjacency map (``service -> [downstream]``). The public ``topology.json`` is a
UModel v3 snapshot (``{entities, edges, stats}``), which that loader's
``loadTopology`` silently reads as ``{}`` -- so a raw copy of the release loses
the call graph without an error. This module closes that gap and nothing else:

  - metrics (long-format rows, ``time`` in microseconds)  -> ``metrics.json``
    grouped by ``entity_name`` into RCAEval-style ``{timestamp, metric_name, value}``
    triples (timestamp in seconds; the loader multiplies by 1000);
  - logs (``_time_`` ISO-8601 with a nanosecond fraction and an offset) ->
    ``logs.json`` ``{timestamp_ms, service, message, level}``;
  - traces (OTel spans; ``startTime`` / ``duration`` are nanosecond strings) ->
    ``traces.json`` ``{traceId, spanId, parentSpanId, service, operationName,
    startTime_ms, duration_ms, status}`` (``statusCode == "2"`` is ``ERROR``);
  - events (the Kubernetes Event JSON is encoded inside ``eventId``) ->
    ``events.json``;
  - alerts (CloudEvents rows; values live in ``data.detailValue[0]``) ->
    ``alerts.json``;
  - topology (UModel v3 entities/edges) -> an adjacency map over ``apm.service``
    entities and ``calls`` edges, i.e. the shape ``RCA100Loader`` expects;
  - ``inject_time.txt`` (integer seconds, from ``task.json``'s window start).

``--window-only`` restricts every modality to the task's own alert window (the
ten minutes the benchmark's task contract names). It is a size control, not a
different corpus: the flag is recorded in the conversion report so a reader can
tell which of the two artefacts it holds. ``--max-rows`` caps each modality's
emitted row count for smoke runs.

Usage::

    python3 scripts/rca100_convert.py --case rca100/cases/t001 --out build/rca100/t001 \
        --window-only

The converter never calls the network, never invents a ground-truth file (the
answer key is access-restricted and not part of the public release), and reads
every column it uses by its documented name -- a missing column raises rather
than silently writing an empty modality.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import polars as pl

#: Modalities converted in this module, in the order the report lists them.
MODALITIES: tuple[str, ...] = ("metrics", "logs", "traces", "events", "alerts")

_ISO_RE = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$")

_LEVEL_RE = re.compile(
    r"\b(FATAL|CRITICAL|ERROR|EXCEPTION|SEVERE|WARN(?:ING)?|DEBUG)\b", re.IGNORECASE
)


def parse_iso_ms(value: str | None) -> int:
    """Parse an ISO-8601 timestamp with an optional fractional part and offset to Unix ms.

    Python's ``datetime.fromisoformat`` rejects the nine-digit nanosecond
    fraction the release's log timestamps carry (``...11.009372412+08:00``), so
    the fraction is truncated to milliseconds here rather than left to fail.
    An empty or unparseable value returns 0, the loader's own "unknown time".
    """
    if not value:
        return 0
    match = _ISO_RE.match(value.strip())
    if match is None:
        return 0
    base, fraction, offset = match.groups()
    epoch = int(datetime.strptime(base, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp())
    millis = int((fraction or "0").ljust(3, "0")[:3])
    offset_seconds = 0
    if offset and offset != "Z":
        sign = -1 if offset[0] == "-" else 1
        digits = offset[1:].replace(":", "")
        offset_seconds = sign * (int(digits[:2]) * 3600 + int(digits[2:]) * 60)
    return (epoch - offset_seconds) * 1000 + millis


def normalise_severity(value: str | None) -> str:
    """Map an RCA-100 severity token onto the loader's five-level union."""
    token = (value or "").strip().lower()
    if token in ("critical", "crit", "fatal", "emergency"):
        return "critical"
    if token in ("major", "error", "high"):
        return "major"
    if token in ("minor",):
        return "minor"
    if token in ("warning", "warn"):
        return "warning"
    return "info"


def infer_log_level(content: str | None) -> str:
    """Infer a log level from the message text; default ``INFO`` when nothing matches."""
    found = _LEVEL_RE.search(content or "")
    if found is None:
        return "INFO"
    token = found.group(1).upper()
    if token in ("FATAL", "CRITICAL", "SEVERE"):
        return "FATAL"
    if token in ("ERROR", "EXCEPTION"):
        return "ERROR"
    if token.startswith("WARN"):
        return "WARN"
    return "DEBUG"


def _to_int(value: Any, default: int = 0) -> int:
    """Best-effort integer conversion for values parquet may hand back as strings."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _to_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _window_us(task: dict[str, Any]) -> tuple[int, int] | None:
    """Return the task's alert window as ``(start_us, end_us)``, or ``None`` if absent."""
    window = task.get("alert_window")
    if not isinstance(window, dict):
        return None
    start_ms = parse_iso_ms(window.get("start"))
    end_ms = parse_iso_ms(window.get("end"))
    if start_ms <= 0 or end_ms <= start_ms:
        return None
    return start_ms * 1000, end_ms * 1000


def _task_services(topology: dict[str, Any]) -> tuple[dict[str, str], dict[str, list[str]]]:
    """Return ``(id -> display name, adjacency map)`` from the UModel v3 topology."""
    entities = topology.get("entities")
    edges = topology.get("edges")
    names: dict[str, str] = {}
    if isinstance(entities, list):
        for entity in entities:
            if isinstance(entity, dict) and isinstance(entity.get("id"), str):
                name = entity.get("name")
                if isinstance(name, str) and name:
                    names[entity["id"]] = name
    adjacency: dict[str, list[str]] = {}
    if isinstance(edges, list):
        for edge in edges:
            if not isinstance(edge, dict) or edge.get("relation") != "calls":
                continue
            if edge.get("src_type") != "apm.service":
                continue
            src = names.get(str(edge.get("src")))
            dst = names.get(str(edge.get("dst")))
            if not src or not dst:
                continue
            targets = adjacency.setdefault(src, [])
            if dst not in targets:
                targets.append(dst)
    return names, adjacency


@dataclass(frozen=True)
class MetricConversion:
    """Result of converting ``metrics.parquet``.

    ``skipped_null_values`` is reported rather than silently applied: the
    release's ``deployment_availability_rate`` series carries nulls, and writing
    them as ``0.0`` would fabricate an availability collapse that the telemetry
    never recorded.
    """

    by_entity: dict[str, list[dict[str, Any]]]
    kept: int
    skipped_null_values: int


def convert_metrics(
    path: Path, *, window_us: tuple[int, int] | None = None, max_rows: int | None = None
) -> MetricConversion:
    """Convert ``metrics.parquet`` into ``{entity: [{timestamp, metric_name, value}]}``.

    Rows whose ``value`` is null are skipped and counted, never coerced to
    ``0.0``: a missing sample is not a measurement of zero.
    """
    frame = pl.read_parquet(path)
    required = {"time", "entity_name", "metric", "value"}
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"{path}: missing columns {sorted(missing)}")

    grouped: dict[str, list[dict[str, Any]]] = {}
    kept = 0
    skipped = 0
    for row in frame.iter_rows(named=True):
        if window_us is not None:
            stamp = _to_int(row["time"])
            if stamp < window_us[0] or stamp > window_us[1]:
                continue
        if row["value"] is None:
            skipped += 1
            continue
        if max_rows is not None and kept >= max_rows:
            break
        entity = row["entity_name"]
        if not isinstance(entity, str) or not entity:
            entity = str(row.get("entity_id") or "unknown")
        grouped.setdefault(entity, []).append(
            {
                "timestamp": _to_int(row["time"]) / 1_000_000,
                "metric_name": str(row["metric"]),
                "value": _to_float(row["value"]),
            }
        )
        kept += 1
    return MetricConversion(by_entity=grouped, kept=kept, skipped_null_values=skipped)


def convert_logs(
    path: Path, *, window_ms: tuple[int, int] | None = None, max_rows: int | None = None
) -> tuple[list[dict[str, Any]], int]:
    """Convert ``logs.parquet`` into the loader's ``BenchmarkLogEntry`` array."""
    frame = pl.read_parquet(path)
    required = {"_time_", "_container_name_", "content"}
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"{path}: missing columns {sorted(missing)}")

    rows: list[dict[str, Any]] = []
    for row in frame.iter_rows(named=True):
        stamp = parse_iso_ms(row.get("_time_"))
        if window_ms is not None and (stamp < window_ms[0] or stamp > window_ms[1]):
            continue
        if max_rows is not None and len(rows) >= max_rows:
            break
        service = row.get("_container_name_") or row.get("_pod_name_") or "unknown"
        content = row.get("content") or ""
        rows.append(
            {
                "timestamp": stamp,
                "service": str(service),
                "message": str(content),
                "level": infer_log_level(content),
            }
        )
    return rows, len(rows)


def convert_traces(
    path: Path, *, window_ms: tuple[int, int] | None = None, max_rows: int | None = None
) -> tuple[list[dict[str, Any]], int]:
    """Convert ``traces.parquet`` (OTel spans) into the loader's span array."""
    frame = pl.read_parquet(path)
    required = {"traceId", "spanId", "serviceName", "spanName", "startTime", "duration", "statusCode"}
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"{path}: missing columns {sorted(missing)}")

    rows: list[dict[str, Any]] = []
    for row in frame.iter_rows(named=True):
        start_ms = _to_int(row["startTime"]) // 1_000_000
        if window_ms is not None and (start_ms < window_ms[0] or start_ms > window_ms[1]):
            continue
        if max_rows is not None and len(rows) >= max_rows:
            break
        parent = row.get("parentSpanId")
        rows.append(
            {
                "traceId": str(row["traceId"]),
                "spanId": str(row["spanId"]),
                "parentSpanId": str(parent) if parent not in (None, "") else None,
                "service": str(row["serviceName"] or "unknown"),
                "operationName": str(row["spanName"] or "unknown"),
                "startTime": start_ms,
                "duration": _to_int(row["duration"]) / 1_000_000,
                "status": "ERROR" if str(row["statusCode"]) == "2" else "OK",
            }
        )
    return rows, len(rows)


def convert_events(
    path: Path, *, window_ms: tuple[int, int] | None = None, max_rows: int | None = None
) -> tuple[list[dict[str, Any]], int]:
    """Convert ``events.parquet`` (Kubernetes Event JSON inside ``eventId``) to the loader's events."""
    frame = pl.read_parquet(path)
    if "eventId" not in frame.columns:
        raise ValueError(f"{path}: missing columns ['eventId']")

    rows: list[dict[str, Any]] = []
    for row in frame.iter_rows(named=True):
        payload = row.get("eventId")
        try:
            parsed = json.loads(payload) if isinstance(payload, str) else {}
        except ValueError:
            parsed = {}
        if not isinstance(parsed, dict):
            parsed = {}
        metadata = parsed.get("metadata") if isinstance(parsed.get("metadata"), dict) else {}
        involved = parsed.get("involvedObject") if isinstance(parsed.get("involvedObject"), dict) else {}
        source = parsed.get("source") if isinstance(parsed.get("source"), dict) else {}

        stamp = 0
        for key in ("lastTimestamp", "firstTimestamp", "eventTime"):
            stamp = parse_iso_ms(parsed.get(key))
            if stamp:
                break
        if not stamp:
            stamp = parse_iso_ms(metadata.get("creationTimestamp"))
        if window_ms is not None and (stamp < window_ms[0] or stamp > window_ms[1]):
            continue
        if max_rows is not None and len(rows) >= max_rows:
            break

        tags: dict[str, str] = {}
        for tag_key, tag_value in (
            ("namespace", involved.get("namespace")),
            ("kind", involved.get("kind")),
            ("component", source.get("component")),
            ("host", source.get("host")),
        ):
            if isinstance(tag_value, str) and tag_value:
                tags[tag_key] = tag_value

        kind = str(parsed.get("type") or "").strip().lower()
        rows.append(
            {
                "eventId": str(metadata.get("name") or parsed.get("reason") or "unknown"),
                "timestamp": stamp,
                "service": str(involved.get("name") or "unknown"),
                "eventType": str(parsed.get("reason") or "unknown"),
                "severity": "warning" if kind == "warning" else "info",
                "description": str(parsed.get("message") or ""),
                "tags": tags,
            }
        )
    return rows, len(rows)


def convert_alerts(
    path: Path,
    *,
    entity_names: dict[str, str] | None = None,
    window_ms: tuple[int, int] | None = None,
    max_rows: int | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """Convert ``alerts.parquet`` (CloudEvents rows) into the loader's alert array."""
    frame = pl.read_parquet(path)
    required = {"id", "subject", "severity", "resource", "data", "time_s"}
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"{path}: missing columns {sorted(missing)}")

    rows: list[dict[str, Any]] = []
    for row in frame.iter_rows(named=True):
        stamp = _to_int(row.get("time_s")) * 1000
        if window_ms is not None and (stamp < window_ms[0] or stamp > window_ms[1]):
            continue
        if max_rows is not None and len(rows) >= max_rows:
            break

        entity_id = ""
        try:
            resource = json.loads(row.get("resource") or "{}")
            if isinstance(resource, dict) and isinstance(resource.get("entity"), dict):
                entity_id = str(resource["entity"].get("entity_id") or "")
        except ValueError:
            entity_id = ""
        service = (entity_names or {}).get(entity_id)

        value = 0.0
        threshold = 0.0
        try:
            data = json.loads(row.get("data") or "{}")
            details = data.get("detailValue") if isinstance(data, dict) else None
            if isinstance(details, list) and details and isinstance(details[0], dict):
                value = _to_float(details[0].get("value"))
                threshold = _to_float(details[0].get("thresholdValue"))
        except ValueError:
            pass

        rows.append(
            {
                "alertId": str(row.get("id") or ""),
                "timestamp": stamp,
                "service": service or str(row.get("subject") or "unknown"),
                "alertName": str(row.get("subject") or "unknown"),
                "severity": normalise_severity(row.get("severity")),
                "value": value,
                "threshold": threshold,
            }
        )
    return rows, len(rows)


def convert_case(
    case_dir: Path,
    out_dir: Path,
    *,
    window_only: bool = False,
    max_rows: int | None = None,
) -> dict[str, Any]:
    """Convert one task directory and return its conversion report.

    The report is also written to ``out_dir/conversion_report.json`` so a reader
    of the converted artefact can tell whether a window filter or row cap was
    applied without consulting a shell history.
    """
    task_path = case_dir / "task.json"
    task = json.loads(task_path.read_text("utf-8")) if task_path.exists() else {}

    topology_path = case_dir / "topology.json"
    topology: dict[str, Any] = {}
    if topology_path.exists():
        raw = json.loads(topology_path.read_text("utf-8"))
        if isinstance(raw, dict):
            topology = raw

    entity_names, adjacency = _task_services(topology)

    window_us = _window_us(task) if window_only else None
    window_ms = ((window_us[0] // 1000, window_us[1] // 1000) if window_us else None)

    metric_result = convert_metrics(
        case_dir / "metrics.parquet", window_us=window_us, max_rows=max_rows
    )
    metrics = metric_result.by_entity
    logs, log_rows = convert_logs(case_dir / "logs.parquet", window_ms=window_ms, max_rows=max_rows)
    traces, trace_rows = convert_traces(
        case_dir / "traces.parquet", window_ms=window_ms, max_rows=max_rows
    )
    events, event_rows = convert_events(
        case_dir / "events.parquet", window_ms=window_ms, max_rows=max_rows
    )
    alerts, alert_rows = convert_alerts(
        case_dir / "alerts.parquet", entity_names=entity_names, window_ms=window_ms, max_rows=max_rows
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    outputs = {
        "metrics.json": metrics,
        "logs.json": logs,
        "traces.json": traces,
        "events.json": events,
        "alerts.json": alerts,
        "topology.json": adjacency,
    }
    for name, payload in outputs.items():
        (out_dir / name).write_text(json.dumps(payload, ensure_ascii=False), "utf-8")

    window_start = task.get("alert_window", {}).get("start") if isinstance(task.get("alert_window"), dict) else None
    (out_dir / "inject_time.txt").write_text(str(parse_iso_ms(window_start) // 1000), "utf-8")

    report = {
        "caseId": str(task.get("task_id") or case_dir.name),
        "windowOnly": window_only,
        "maxRows": max_rows,
        "metricEntities": len(metrics),
        "metricRows": metric_result.kept,
        "metricNullValues": metric_result.skipped_null_values,
        "logs": log_rows,
        "traces": trace_rows,
        "events": event_rows,
        "alerts": alert_rows,
        "services": len(adjacency),
        "edges": sum(len(v) for v in adjacency.values()),
    }
    (out_dir / "conversion_report.json").write_text(json.dumps(report, indent=2), "utf-8")
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--case", required=True, help="input task directory (t001 …)")
    parser.add_argument("--out", required=True, help="output directory for the converted case")
    parser.add_argument(
        "--window-only",
        action="store_true",
        help="restrict every modality to task.json's alert window (a size control)",
    )
    parser.add_argument("--max-rows", type=int, default=None, help="cap rows per modality")
    args = parser.parse_args(argv)

    report = convert_case(
        Path(args.case), Path(args.out), window_only=args.window_only, max_rows=args.max_rows
    )
    json.dump(report, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":  # pragma: no cover - exercised through main()
    raise SystemExit(main())
