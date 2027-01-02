#!/usr/bin/env python3
"""Convert OPS-Lite (OpenRCA 2.0) datapacks into the FSE'26 normalised JSON.

OPS-Lite is the RCABench board's second population (`ops-lite-fault-service-seed42`,
500 cases). Its observability Parquet is byte-for-byte the same schema the FSE'26
bridge reads, so this adapter imports that bridge's readers and owns ONLY the
three fields where OPS-Lite differs:

  * `fault_type` is a string, not an integer index into `FAULT_TYPES`;
  * ground truth is the SET of `injection.json:ground_truth[].service` names
    (every case is a hybrid with two root services), not the datapack name;
  * the case name is an opaque `batch-*` id.

Emitting the FSE'26 `case.json` schema means the existing `FSE26Loader` + engine
runner score OPS-Lite with NO change to the product path — the same reason the
bridge emits one normalised view for FSE'26 rather than a second format. The
dual-label ground truth is handled by the loader's existing multi-label
acceptance, so a hybrid with two roots is scored correctly by Top@1.

Usage:
    python scripts/ops_lite_convert.py --data-dir <hf snapshot>/cases \
        --out-dir <json root> [--manifest <manifest.jsonl>] [--limit N] [--force]

@module scripts/ops_lite_convert
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

# Reuse the bridge's Parquet readers verbatim — one definition of the
# normalised view, so a change to unit handling cannot diverge between the two
# board populations.
import fse26_convert as bridge

# OPS-Lite fault kinds and their benchmark categories. The keyword set mirrors
# the platform's `FAULT_TYPE_MAPPING` used by the FSE'26 bridge; "hybrid" is the
# OPS-Lite-specific multi-fault kind and folds to its own category.
OPS_LITE_FAULT_CATEGORY: dict[str, str] = {
    "hybrid": "Hybrid",
    "hybrid_kill": "Hybrid",
    "hybrid_clean": "Hybrid",
    "PodKill": "Pod",
    "PodFailure": "Pod",
    "ContainerKill": "Pod",
    "MemoryStress": "Resource",
    "CPUStress": "Resource",
    "JVMCPUStress": "Resource",
    "JVMMemoryStress": "Resource",
    "HTTPRequestAbort": "HTTP",
    "HTTPResponseAbort": "HTTP",
    "HTTPRequestDelay": "HTTP",
    "HTTPResponseDelay": "HTTP",
    "DNSError": "DNS",
    "DNSRandom": "DNS",
    "TimeSkew": "Time",
    "NetworkDelay": "Network",
    "NetworkLoss": "Network",
    "NetworkDuplicate": "Network",
    "NetworkCorrupt": "Network",
    "NetworkBandwidth": "Network",
    "NetworkPartition": "Network",
    "JVMLatency": "JVM",
    "JVMReturn": "JVM",
    "JVMException": "JVM",
    "JVMGarbageCollector": "JVM",
}

# Prefix fallback for chaos types not named verbatim above (e.g. "HTTP*",
# "*Stress"). Longest-prefix wins so a specific kind is not shadowed by a
# generic family.
_CATEGORY_PREFIXES: tuple[tuple[str, str], ...] = (
    ("Network", "Network"),
    ("HTTP", "HTTP"),
    ("JVM", "JVM"),
    ("DNS", "DNS"),
    ("Memory", "Resource"),
    ("CPU", "Resource"),
    ("Pod", "Pod"),
    ("Container", "Pod"),
    ("Time", "Time"),
    ("hybrid", "Hybrid"),
    ("Stress", "Resource"),
)


def _service_names(value: Any) -> list[str]:
    """Collect string service names from a `service` LIST, in first-appearance order.

    A bare string is refused: both corpus shapes carry a list, so accepting a
    string would be guessing a shape the benchmark never emits.
    """
    if not isinstance(value, list):
        return []
    return [v for v in value if isinstance(v, str) and v]


def resolve_ops_lite_ground_truth(injection: dict[str, Any]) -> list[str]:
    """Return the accepted service set from an injection document.

    The OPS-Lite population mixes two datapack shapes and this resolver owns
    both, so no case is silently dropped:

      * `batch-*` cases carry a LIST of `{service: [...]}` roots (hybrid faults);
      * `ts0-*` cases carry a single DICT with a `service: [...]` field (the
        FSE'26 TrainTicket shape, dual-label for network faults).

    Only string service names count; order is first appearance, de-duplicated.
    A ground truth with no string service is refused rather than guessed from
    the case name — guessing would invent a label the corpus never gave.
    """
    raw = injection.get("ground_truth")
    out: list[str] = []
    seen: set[str] = set()
    entries = raw if isinstance(raw, list) else [raw]
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        for name in _service_names(entry.get("service")):
            if name not in seen:
                seen.add(name)
                out.append(name)
    if not out:
        raise ValueError("injection carries no string ground_truth service")
    return out


def ops_lite_fault_type(injection: dict[str, Any]) -> str:
    """Return the fault kind from an injection document.

    `batch-*` cases carry a fault_type STRING (e.g. "hybrid"); `ts0-*` cases
    carry an integer index into the FSE'26 `FAULT_TYPES` table. Both are mapped
    to the same string namespace the loader's `faultType` field expects.
    """
    value = injection.get("fault_type")
    if isinstance(value, str) and value:
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        try:
            return bridge.FAULT_TYPES[value]
        except IndexError as exc:
            raise ValueError(f"fault_type index out of range: {value}") from exc
    raise ValueError("injection carries no usable fault_type")


def ops_lite_category(fault_type: str) -> str:
    """Map an OPS-Lite fault kind to a benchmark category.

    An exact name wins. Otherwise the longest matching prefix (e.g. "HTTP*",
    "*Stress") decides. An unknown kind is its own category rather than a
    guessed one — the category is a shard label, not a scoring input.
    """
    # An FSE'26 fault name (produced from a ts0-* integer index) uses the
    # bridge's authoritative category table; OPS-Lite's own kinds use ours.
    exact = bridge.FAULT_CATEGORY.get(fault_type) or OPS_LITE_FAULT_CATEGORY.get(fault_type)
    if exact is not None:
        return exact
    for prefix, category in _CATEGORY_PREFIXES:
        if fault_type.startswith(prefix):
            return category
    if fault_type.endswith("Stress"):
        return "Resource"
    return fault_type or "Unknown"


def build_case(src_dir: Path, datapack_name: str | None = None) -> dict[str, Any]:
    """Build the FSE'26-schema case document for one OPS-Lite datapack.

    ``datapack_name`` overrides the case's identity (default: the directory
    name). The leaderboard mounts each datapack's ``converted/`` directory at
    ``/input``, whose basename is the literal ``input``; the controller supplies
    the real datapack id beside it.
    """
    name = src_dir.name if datapack_name is None else datapack_name
    if not name:
        raise ValueError("datapack_name must be a non-empty string")

    injection = json.loads((src_dir / "injection.json").read_text("utf-8"))
    env = json.loads((src_dir / "env.json").read_text("utf-8"))

    fault_type = ops_lite_fault_type(injection)
    ground_truth = resolve_ops_lite_ground_truth(injection)
    inject_time_ms = bridge.compute_inject_time_ms(env)

    metrics = bridge.merge_metric_maps(
        bridge.read_metrics(
            src_dir / "normal_metrics.parquet", src_dir / "abnormal_metrics.parquet"
        ),
        bridge.read_metrics(
            src_dir / "normal_metrics_sum.parquet", src_dir / "abnormal_metrics_sum.parquet"
        ),
        bridge.read_metrics_histogram(
            src_dir / "normal_metrics_histogram.parquet",
            src_dir / "abnormal_metrics_histogram.parquet",
        ),
        bridge.read_trace_derived_metrics(
            src_dir / "normal_traces.parquet", src_dir / "abnormal_traces.parquet"
        ),
    )

    case: dict[str, Any] = {
        "datapack": name,
        "faultType": fault_type,
        "faultCategory": ops_lite_category(fault_type),
        "groundTruthServices": ground_truth,
        "injectTimeMs": inject_time_ms,
        "metrics": metrics,
    }

    trace_edges = bridge.read_trace_edges(
        src_dir / "normal_traces.parquet", src_dir / "abnormal_traces.parquet"
    )
    if trace_edges:
        case["traceEdges"] = trace_edges
    logs = bridge.read_logs(
        src_dir / "normal_logs.parquet", src_dir / "abnormal_logs.parquet"
    )
    if logs:
        case["logs"] = logs
    return case


def convert_all(data_dir: Path, out_dir: Path, limit: int = 0, force: bool = False) -> tuple[int, int]:
    """Convert every case directory; return (converted, skipped)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    dirs = sorted(
        p for p in data_dir.iterdir()
        if p.is_dir() and (p / "injection.json").exists()
    )
    if limit > 0:
        dirs = dirs[:limit]
    converted = 0
    skipped = 0
    for src in dirs:
        target = out_dir / src.name / "case.json"
        if target.exists() and not force:
            skipped += 1
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        case = build_case(src)
        target.write_text(json.dumps(case, separators=(",", ":")))
        converted += 1
    return converted, skipped


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", required=True, help="HF snapshot cases root.")
    parser.add_argument("--out-dir", required=True, help="Output JSON root.")
    parser.add_argument("--limit", type=int, default=0, help="Only convert the first N cases.")
    parser.add_argument("--force", action="store_true", help="Re-convert existing case.json files.")
    args = parser.parse_args(argv)
    converted, skipped = convert_all(
        Path(args.data_dir), Path(args.out_dir), args.limit, args.force
    )
    print(f"converted {converted} cases, skipped {skipped}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
