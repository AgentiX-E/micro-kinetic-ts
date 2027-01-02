"""Census over an RCA-100 v1.0 release: convert every task and check invariants.

This script is the release-wide companion of ``rca100_convert.py``: it converts
each task directory with the shipped converter and then checks the converted
report and the on-disk files against a small set of hard invariants, so that a
defect living in the long tail of the distribution cannot stay silent.

    python3 scripts/rca100_census.py \
        --cases cases --out out --window-only \
        --summary summary.json --listing listing.xml --jobs 4

Exit status is 0 when no invariant was violated and 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import multiprocessing
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Any

from rca100_availability import FILE_NAMES, parse_listing
from rca100_convert import convert_case

#: Counters carried from each conversion report into the census totals.
COUNTERS = (
    "metricEntities",
    "metricRows",
    "metricNullValues",
    "logs",
    "traces",
    "events",
    "alerts",
    "services",
    "edges",
)

#: Counters a converted task must carry at least one of; a zero is a violation.
REQUIRED_POSITIVE = {
    "metricEntities": "EMPTY_METRIC_ENTITIES",
    "traces": "EMPTY_TRACES",
    "services": "EMPTY_SERVICES",
}

#: Counters that may legitimately be zero; a zero is recorded as a data fact.
OPTIONAL_ZERO = {
    "logs": "ZERO_LOGS",
    "events": "ZERO_EVENTS",
    "alerts": "ZERO_ALERTS",
}

#: The seven files every task directory of the release carries.
CASE_FILES = tuple(
    FILE_NAMES[key]
    for key in ("metrics", "logs", "traces", "events", "alerts", "task", "topology")
)


def case_dirs(cases_root: Path) -> list[Path]:
    """Return the task directories of a release root, sorted by name."""
    return sorted(path for path in cases_root.iterdir() if path.is_dir())


def check_entry(entry: dict[str, Any]) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """Return ``(violations, notes)`` for one converted task's counters.

    A counter that is not an integer or is negative is a violation; so is a zero
    on a counter listed in :data:`REQUIRED_POSITIVE`. A zero on a counter in
    :data:`OPTIONAL_ZERO` is a note: an empty modality is a fact about the
    capture, not a conversion failure, and must be visible rather than fixed.
    """
    violations: list[dict[str, str]] = []
    notes: list[dict[str, str]] = []
    for key in COUNTERS:
        value = entry.get(key)
        if not isinstance(value, int):
            violations.append(
                {"code": "MISSING_COUNTER", "message": f"{key} is not an integer ({value!r})"}
            )
            continue
        if value < 0:
            violations.append({"code": "NEGATIVE_COUNTER", "message": f"{key} is negative ({value})"})
            continue
        required_code = REQUIRED_POSITIVE.get(key)
        if required_code is not None and value == 0:
            violations.append({"code": required_code, "message": f"{key} is 0 in the alert window"})
    for key, note_code in OPTIONAL_ZERO.items():
        if entry.get(key) == 0:
            notes.append({"code": note_code, "message": f"{key} is 0 in the alert window"})
    return violations, notes


def census_case(
    case_dir: Path,
    out_dir: Path,
    *,
    window_only: bool = True,
    max_rows: int | None = None,
) -> dict[str, Any]:
    """Convert one task directory and return its census entry."""
    report = convert_case(case_dir, out_dir, window_only=window_only, max_rows=max_rows)
    entry: dict[str, Any] = {"caseId": report["caseId"]}
    for key in COUNTERS:
        entry[key] = report[key]
    violations, notes = check_entry(entry)
    entry["violations"] = violations
    entry["notes"] = notes
    return entry


def _worker(job: tuple[str, str, bool, int | None]) -> dict[str, Any]:
    """Pool entry point: unpack a serialisable job and run one task."""
    case_dir, out_dir, window_only, max_rows = job
    return census_case(Path(case_dir), Path(out_dir), window_only=window_only, max_rows=max_rows)


def check_disk(
    case_dir: Path, case_id: str, served: dict[str, int] | None
) -> list[dict[str, str]]:
    """Check the seven release files of one task directory on disk.

    When ``served`` (the bucket listing) is given, the on-disk byte size is
    compared with the size the bucket serves, so a truncated download is a
    violation rather than something a later parse would have to discover.
    """
    violations: list[dict[str, str]] = []
    for name in CASE_FILES:
        path = case_dir / name
        if not path.exists():
            violations.append(
                {
                    "caseId": case_id,
                    "code": "CASE_FILE_MISSING",
                    "message": f"{name} absent from {case_dir}",
                }
            )
            continue
        if served is None:
            continue
        expected = served.get(f"{case_id}/{name}")
        if expected is None:
            violations.append(
                {
                    "caseId": case_id,
                    "code": "CASE_FILE_UNLISTED",
                    "message": f"{case_id}/{name} is not in the listing",
                }
            )
        elif path.stat().st_size != expected:
            violations.append(
                {
                    "caseId": case_id,
                    "code": "CASE_FILE_SIZE",
                    "message": (
                        f"{case_id}/{name}: {path.stat().st_size} bytes on disk, "
                        f"the listing serves {expected}"
                    ),
                }
            )
    return violations


def census(
    cases_root: Path,
    out_root: Path,
    *,
    window_only: bool = True,
    max_rows: int | None = None,
    summary: dict[str, Any] | None = None,
    served: dict[str, int] | None = None,
    jobs: int = 1,
) -> dict[str, Any]:
    """Convert every task of a release and aggregate the invariant report.

    ``summary`` (the release's ``summary.json``) checks task coverage: a task
    declared there with no directory on disk and a directory absent from it are
    both violations. ``served`` (from :func:`rca100_availability.parse_listing`)
    checks the bytes on disk against the bytes the bucket serves.
    """
    dirs = case_dirs(cases_root)
    if jobs > 1 and dirs:
        jobs_list = [
            (str(directory), str(out_root / directory.name), window_only, max_rows)
            for directory in dirs
        ]
        # Spawn, not fork: the parent has already handed data to polars' Rust thread
        # pool, and a forked child inherits its locks in a state it cannot release.
        context = multiprocessing.get_context("spawn")
        with ProcessPoolExecutor(max_workers=jobs, mp_context=context) as pool:
            entries = list(pool.map(_worker, jobs_list))
    else:
        entries = [
            census_case(directory, out_root / directory.name, window_only=window_only, max_rows=max_rows)
            for directory in dirs
        ]

    totals = {key: sum(entry[key] for entry in entries) for key in COUNTERS}
    zero_facts = {
        key: sorted(entry["caseId"] for entry in entries if entry[key] == 0)
        for key in OPTIONAL_ZERO
    }

    violations: list[dict[str, Any]] = []
    notes: list[dict[str, Any]] = []
    for directory, entry in zip(dirs, entries):
        violations.extend(check_disk(directory, directory.name, served))
        violations.extend({"caseId": entry["caseId"], **item} for item in entry["violations"])
        notes.extend({"caseId": entry["caseId"], **item} for item in entry["notes"])

    if summary is not None:
        declared = summary.get("per_case")
        declared = declared if isinstance(declared, dict) else {}
        present = {directory.name for directory in dirs}
        for case_id in sorted(set(declared) - present):
            violations.append(
                {
                    "caseId": case_id,
                    "code": "RELEASE_CASE_MISSING",
                    "message": "declared in summary.json, no directory on disk",
                }
            )
        for case_id in sorted(present - set(declared)):
            violations.append(
                {
                    "caseId": case_id,
                    "code": "RELEASE_CASE_EXTRA",
                    "message": "directory on disk, absent from summary.json",
                }
            )

    return {
        "cases": len(entries),
        "windowOnly": window_only,
        "maxRows": max_rows,
        "totals": totals,
        "zeroFactCases": zero_facts,
        "violations": violations,
        "notes": notes,
        "entries": entries,
        "ok": not violations,
    }


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: decode the optional release metadata and print the report."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cases", required=True, help="release cases directory (t001 …)")
    parser.add_argument("--out", required=True, help="output root for the converted tasks")
    parser.add_argument(
        "--window-only",
        action="store_true",
        help="restrict every modality to task.json's alert window (a size control)",
    )
    parser.add_argument("--max-rows", type=int, default=None, help="cap rows per modality")
    parser.add_argument(
        "--summary", default=None, help="optional summary.json to check task coverage against"
    )
    parser.add_argument(
        "--listing",
        default=None,
        help="optional OSS ListBucketResult XML; checks downloaded bytes against served bytes",
    )
    parser.add_argument("--jobs", type=int, default=1, help="concurrent task conversions")
    args = parser.parse_args(argv)

    summary = json.loads(Path(args.summary).read_text("utf-8")) if args.summary else None
    served = parse_listing(Path(args.listing).read_text("utf-8")) if args.listing else None
    report = census(
        Path(args.cases),
        Path(args.out),
        window_only=args.window_only,
        max_rows=args.max_rows,
        summary=summary,
        served=served,
        jobs=args.jobs,
    )
    json.dump(report, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0 if report["ok"] else 1


if __name__ == "__main__":  # pragma: no cover - exercised through main()
    raise SystemExit(main())
