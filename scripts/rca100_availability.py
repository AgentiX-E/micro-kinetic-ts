#!/usr/bin/env python3
"""Verify the RCA-100 v1.0 public release's own manifest before converting it.

RCA-100 v1.0 is published on a credential-free OSS path
(``https://aiops-benchmark.oss-cn-hongkong.aliyuncs.com/rca/rca100/v1.0/``) as
103 task directories plus three per-release documents: ``README.md``,
``manifest.txt`` (one ``tNNN`` id per line) and ``summary.json`` (per-task file
sizes and row counts, modality totals, and the declared overall byte size).

The dataset's own documents are the only description of the release that ships
with the bytes, so a conversion is sound only when those documents agree with
each other. This module checks exactly that, and nothing else: it does not
validate the telemetry (the converter's own tests do), does not fetch anything
(the caller passes the two documents it already downloaded), and never trusts a
missing field to mean zero -- absence is a violation code of its own.

Usage::

    python3 scripts/rca100_availability.py \
        --summary rca100/summary.json --manifest rca100/manifest.txt

Exit status is 0 when the report holds no violation, 1 otherwise; the JSON
report is printed to stdout either way.
"""

from __future__ import annotations

import argparse
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

#: Telemetry modalities every task directory must declare, each with a row count.
MODALITIES: tuple[str, ...] = ("metrics", "logs", "traces", "events", "alerts")

#: Per-task files that carry no row count (``task.json`` and ``topology.json``).
SIDE_FILES: tuple[str, ...] = ("task", "topology")

#: The seven files one task directory must declare in ``summary.json``.
REQUIRED_FILES: tuple[str, ...] = MODALITIES + SIDE_FILES

#: The release this verifier was written against.
EXPECTED_TASKS = 103

#: ``summary.json`` names a file by its modality/side key; OSS serves it by file name.
FILE_NAMES: dict[str, str] = {
    "metrics": "metrics.parquet",
    "logs": "logs.parquet",
    "traces": "traces.parquet",
    "events": "events.parquet",
    "alerts": "alerts.parquet",
    "task": "task.json",
    "topology": "topology.json",
}


def parse_manifest(text: str) -> list[str]:
    """Return the non-empty lines of ``manifest.txt`` in file order."""
    return [line.strip() for line in text.splitlines() if line.strip()]


def _is_task_id(value: str) -> bool:
    """True when ``value`` is a ``tNNN`` task id."""
    return len(value) == 4 and value[0] == "t" and value[1:].isdigit()


def parse_listing(text: str) -> dict[str, int]:
    """Read an OSS ``ListBucketResult`` document into ``{"tNNN/file": bytes}``.

    Only entries under ``.../cases/tNNN/`` are kept; directory markers (keys
    ending in ``/``) and sibling prefixes such as ``answer_key/`` are ignored.
    A document that is not well-formed XML yields an empty map rather than
    raising, so a truncated listing can never clear a byte check by accident:
    every expected file then reads as ``SERVED_MISSING``.
    """
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return {}
    served: dict[str, int] = {}
    for item in root.iter():
        if not item.tag.endswith("Contents"):
            continue
        key = None
        size = None
        for child in item:
            if child.tag.endswith("Key"):
                key = child.text
            elif child.tag.endswith("Size"):
                size = child.text
        if key is None or size is None or key.endswith("/"):
            continue
        parts = key.split("/")
        if len(parts) < 3 or parts[-3] != "cases":
            continue
        try:
            served[f"{parts[-2]}/{parts[-1]}"] = int(size)
        except ValueError:
            continue
    return served


def verify_release(
    summary: dict[str, Any],
    manifest_ids: list[str],
    *,
    served: dict[str, int] | None = None,
) -> dict[str, Any]:
    """Check ``summary.json`` against ``manifest.txt`` and, optionally, served bytes.

    ``served`` is the map from :func:`parse_listing` for the same release. When
    it is given, ``summary.json``'s per-file sizes are compared with the sizes
    the bucket actually serves: the two can drift when a file is rewritten after
    the summary was generated, and a declared byte total is not evidence about
    the bytes on offer.

    Returns a report ``{"ok": bool, "violations": [...], ...counts}``. Every
    check emits a stable violation code so a caller (and a test) can assert on
    the code rather than on the wording.
    """
    violations: list[dict[str, str]] = []

    def add(code: str, message: str) -> None:
        violations.append({"code": code, "message": message})

    # ── manifest.txt ──────────────────────────────────────
    if not manifest_ids:
        add("EMPTY_MANIFEST", "manifest.txt lists no task id")
    if len(manifest_ids) != len(set(manifest_ids)):
        add("DUPLICATE_ID", "manifest.txt lists a task id more than once")
    malformed = sorted(i for i in manifest_ids if not _is_task_id(i))
    if malformed:
        add("MALFORMED_ID", f"manifest.txt has non-tNNN ids: {malformed[:5]}")
    if manifest_ids != sorted(manifest_ids):
        add("MANIFEST_ORDER", "manifest.txt is not in ascending id order")
    if len(manifest_ids) != EXPECTED_TASKS:
        add("TASK_COUNT", f"manifest.txt lists {len(manifest_ids)} ids, expected {EXPECTED_TASKS}")

    declared_tasks = summary.get("n_tasks")
    if declared_tasks != len(manifest_ids):
        add("N_TASKS", f"summary.n_tasks={declared_tasks!r} != manifest ids {len(manifest_ids)}")

    # ── per_case ──────────────────────────────────────────
    per_case = summary.get("per_case")
    if not isinstance(per_case, dict):
        add("PER_CASE_MISSING", "summary.per_case is not an object")
        per_case = {}

    missing = [i for i in manifest_ids if i not in per_case]
    if missing:
        add("CASE_MISSING", f"summary.per_case lacks {len(missing)} manifest ids: {missing[:5]}")
    extra = sorted(k for k in per_case if k not in set(manifest_ids))
    if extra:
        add("CASE_EXTRA", f"summary.per_case has ids absent from manifest: {extra[:5]}")

    computed_bytes = 0
    declared_row_sums: dict[str, int] = {m: 0 for m in MODALITIES}
    expected_short: set[str] = set()
    for case_id in sorted(per_case):
        entry = per_case[case_id]
        files = entry.get("files") if isinstance(entry, dict) else None
        if not isinstance(files, dict):
            add("FILES_MISSING", f"{case_id}: entry has no files object")
            continue
        absent = [f for f in REQUIRED_FILES if f not in files]
        if absent:
            add("FILE_MISSING", f"{case_id}: missing files {absent}")
        for name in sorted(files):
            meta = files[name]
            if not isinstance(meta, dict) or not isinstance(meta.get("bytes"), int):
                add("BYTES_MISSING", f"{case_id}/{name}: no integer byte size")
                continue
            computed_bytes += meta["bytes"]
            if served is not None and name in FILE_NAMES:
                short = f"{case_id}/{FILE_NAMES[name]}"
                expected_short.add(short)
                actual = served.get(short)
                if actual is None:
                    add("SERVED_MISSING", f"{short}: declared in summary.json, absent from listing")
                elif actual != meta["bytes"]:
                    add(
                        "SERVED_BYTES",
                        f"{short}: summary.json declares {meta['bytes']} bytes, the bucket serves "
                        f"{actual} (delta {meta['bytes'] - actual})",
                    )
            if meta["bytes"] <= 0:
                add("BYTES_ZERO", f"{case_id}/{name}: byte size is {meta['bytes']}")
            if name in MODALITIES:
                rows = meta.get("rows")
                if not isinstance(rows, int):
                    add("ROWS_MISSING", f"{case_id}/{name}: no integer row count")
                elif rows <= 0:
                    add("ROWS_ZERO", f"{case_id}/{name}: row count is {rows}")
                else:
                    declared_row_sums[name] += rows

    # ── totals ────────────────────────────────────────────
    total_bytes = summary.get("total_bytes")
    if total_bytes != computed_bytes:
        add("TOTAL_BYTES", f"summary.total_bytes={total_bytes!r} != per-case sum {computed_bytes}")

    if served is not None:
        extra_served = sorted(key for key in served if key not in expected_short)
        if extra_served:
            add("SERVED_EXTRA", f"bucket serves files absent from summary.json: {extra_served[:5]}")

    type_counts = summary.get("type_record_counts")
    if not isinstance(type_counts, dict):
        add("TYPE_COUNTS_MISSING", "summary.type_record_counts is not an object")
        type_counts = {}
    for modality in MODALITIES:
        declared = type_counts.get(modality)
        if declared != declared_row_sums[modality]:
            add(
                "ROW_TOTAL",
                f"{modality}: summary declares {declared!r} rows, per-case sum is "
                f"{declared_row_sums[modality]}",
            )

    report: dict[str, Any] = {
        "ok": not violations,
        "violations": violations,
        "taskCount": len(manifest_ids),
        "perCaseCount": len(per_case),
        "totalBytes": computed_bytes,
        "modalityRows": declared_row_sums,
    }
    if served is not None:
        report["servedFiles"] = len(served)
        report["servedBytes"] = sum(served.values())
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--summary", required=True, help="path to summary.json")
    parser.add_argument("--manifest", required=True, help="path to manifest.txt")
    parser.add_argument(
        "--listing",
        default=None,
        help="optional OSS ListBucketResult XML; compares summary sizes with served bytes",
    )
    args = parser.parse_args(argv)

    summary = json.loads(Path(args.summary).read_text("utf-8"))
    manifest_ids = parse_manifest(Path(args.manifest).read_text("utf-8"))
    served = parse_listing(Path(args.listing).read_text("utf-8")) if args.listing else None
    report = verify_release(summary, manifest_ids, served=served)
    json.dump(report, sys.stdout, indent=2, sort_keys=True)
    sys.stdout.write("\n")
    return 0 if report["ok"] else 1


if __name__ == "__main__":  # pragma: no cover - exercised through main()
    raise SystemExit(main())
