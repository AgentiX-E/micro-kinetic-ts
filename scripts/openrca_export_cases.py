#!/usr/bin/env python3
"""Diagnostic helper (temporary): download one system's dates and export converted cases."""
from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import openrca_convert as oc  # noqa: E402

HF_REV = "7a29a7c3600cc07b7760a6c5097d36ac8573f039"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--system", required=True)
    parser.add_argument("--base", required=True)
    parser.add_argument("--query", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    windows = oc.parse_query_rows(args.query)
    dates = sorted({w.date for w in windows})
    print(f"{args.system}: {len(windows)} queries over {len(dates)} dates")

    from huggingface_hub import snapshot_download

    patterns = [f"{args.base}/{d}/**" for d in dates]
    snapshot_download(
        repo_id="cdreetz/OpenRCA",
        repo_type="dataset",
        revision=HF_REV,
        local_dir="dataset_hf",
        allow_patterns=patterns,
        token=os.environ.get("HF_TOKEN") or None,
    )
    root = Path("dataset") / args.base
    for d in dates:
        src = Path("dataset_hf") / args.base / d
        dst = root / d
        if not src.is_dir():
            sys.exit(f"FATAL missing {src}")
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists():
            shutil.rmtree(dst)
        shutil.move(str(src), str(dst))
    shutil.rmtree("dataset_hf", ignore_errors=True)
    os.system("du -sh dataset")

    summary = oc.convert_windows(windows, root, args.system, args.out)
    print("converted", summary["queries"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
