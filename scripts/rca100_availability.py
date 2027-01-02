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


def parse_manifest(text: str) -> list[str]:
    """Return the non-empty lines of ``manifest.txt`` in file order."""
    return [line.strip() for line in text.splitlines() if line.strip()]


def _is_task_id(value: str) -> bool:
    """True when ``value`` is a ``tNNN`` task id."""
    return len(value) == 4 and value[0] == "t" and value[1:].isdigit()


def verify_release(summary: dict[str, Any], manifest_ids: list[str]) -> dict[str, Any]:
    """Check ``summary.json`` against ``manifest.txt``.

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

    return {
        "ok": not violations,
        "violations": violations,
        "taskCount": len(manifest_ids),
        "perCaseCount": len(per_case),
        "totalBytes": computed_bytes,
        "modalityRows": declared_row_sums,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--summary", required=True, help="path to summary.json")
    parser.add_argument("--manifest", required=True, help="path to manifest.txt")
    args = parser.parse_args(argv)

    summary = json.loads(Path(args.summary).read_text("utf-8"))
    manifest_ids = parse_manifest(Path(args.manifest).read_text("utf-8"))
    report = verify_release(summary, manifest_ids)
    json.dump(report, sys.stdout, indent=2, sort_keys=True)
    sys.stdout.write("\n")
    return 0 if report["ok"] else 1


if __name__ == "__main__":  # pragma: no cover - exercised through main()
    raise SystemExit(main())
