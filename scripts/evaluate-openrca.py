#!/usr/bin/env python3
"""CLI launcher for the OpenRCA (ICLR'25) protocol evaluator.

The protocol, the shard-assembly contract and the report/submission writers live
in `openrca_eval.py`, which the Python coverage gate measures at 100% line and
branch coverage. This file exists only because the historical workflow invocation
named a hyphenated script; `--source=.` cannot import a hyphenated name, so the
launcher stays in the gate's recorded omission list while owning no logic of its
own.
"""

from openrca_eval import main

if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
