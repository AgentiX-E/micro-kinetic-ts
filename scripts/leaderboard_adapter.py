#!/usr/bin/env python3
"""RCABench leaderboard adapter for the Micro-Kinetic deterministic engine.

The official RCABench leaderboard (`OperationsPAI/rcabench-leaderboard`) runs a
registered algorithm through `containers/run_algorithm.py`, which mounts one
datapack's ``converted/`` directory at ``/input`` and calls a class implementing
``rcabench_platform.v2.algorithms.spec.Algorithm``. This module is that class
for this repository.

One case takes three steps:

  1. build the normalised `case.json` with the corpus's own builder — the FSE'26
     bridge when `injection.json:fault_type` is an integer index, the OPS-Lite
     bridge when it is a non-empty string (both populations share the
     observability schema and differ in that one field and their label shape);
  2. run the bundled deterministic engine (`dist-leaderboard/run-fse26.mjs`) with
     only `--data-dir` and `--leaderboard-out`, so every ranking default stays
     the published configuration, and read back the full-order
     `<datapack>/result.json` it wrote;
  3. validate that document against the official evaluator's contract and return
     the ranked service answers.

The adapter never turns a bad result into an answer: a failed runner or an
invalid document raises, which the controller records as the evaluator's
auditable `algorithm_error` status.

@module scripts.leaderboard_adapter
"""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

_SCRIPTS_DIR = Path(__file__).resolve().parent

# The controller mounts this file under `/app` and imports it as
# `scripts.leaderboard_adapter` with `PYTHONPATH=/app`, while the converter
# modules are its siblings in `/app/scripts`. Put that directory on the path so
# `import fse26_convert` resolves in the image as well as under the converter
# test runner (where the directory is already on `sys.path`).
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

import fse26_convert  # noqa: E402
import ops_lite_convert  # noqa: E402
from rcabench_platform.v2.algorithms.spec import (  # noqa: E402
    Algorithm,
    AlgorithmAnswer,
    AlgorithmArgs,
)

#: The schema version the official evaluator expects (`schema_version: 1`).
LEADERBOARD_SCHEMA_VERSION = 1

#: The bundled runner built by `scripts/build-leaderboard-bundle.mjs`.
DEFAULT_RUNNER = _SCRIPTS_DIR.parent / "dist-leaderboard" / "run-fse26.mjs"

#: How many trailing characters of runner output a failure message carries.
_STDERR_TAIL = 2000


def validate_datapack_name(datapack: Any) -> str:
    """Return `datapack` when it is a safe single path segment, else raise.

    @param datapack - The controller's datapack id.
    @returns The same string.
    """
    if not isinstance(datapack, str) or not datapack:
        raise ValueError("datapack must be a non-empty string")
    if datapack in {".", ".."} or "/" in datapack or "\\" in datapack:
        raise ValueError(f"datapack must be one path segment: {datapack!r}")
    return datapack


def build_case_document(src_dir: Path, datapack: str) -> dict[str, Any]:
    """Build the normalised case document with the builder that owns its shape.

    Dispatch is `injection.json:fault_type`'s JSON type, never the datapack
    name: OPS-Lite also carries FSE'26-shaped `ts0-*` cases (integer index,
    single-dict ground truth), and the FSE'26 bridge owns that shape while the
    OPS-Lite bridge owns the string kind.

    Both builders derive the case identity from the directory basename, and the
    leaderboard mounts every datapack's ``converted/`` directory at ``/input``.
    The source is therefore reached through a temporary symlink named after the
    real datapack, so the builder sees the identity without its source changing:
    the FSE'26 converter's bytes are part of the cache provenance digest, and a
    convenience parameter there would invalidate every cached shard.

    @param src_dir - The mounted `converted/` directory (or any datapack dir).
    @param datapack - The case's real id; the mount's basename is `input`.
    @returns The case document.
    """
    validate_datapack_name(datapack)
    injection = json.loads((src_dir / "injection.json").read_text("utf-8"))
    fault_type = injection.get("fault_type")
    is_fse = isinstance(fault_type, int) and not isinstance(fault_type, bool)
    is_ops_lite = isinstance(fault_type, str) and bool(fault_type)
    if not is_fse and not is_ops_lite:
        raise ValueError(
            "injection.json fault_type is neither an FSE'26 integer index nor an "
            f"OPS-Lite name: {fault_type!r}"
        )
    with tempfile.TemporaryDirectory(prefix="micro-kinetic-src-") as scratch:
        staged = Path(scratch) / datapack
        os.symlink(src_dir.resolve(), staged, target_is_directory=True)
        if is_fse:
            return fse26_convert.build_case(staged)
        return ops_lite_convert.build_case(staged)


def write_case_document(document: dict[str, Any], data_root: Path, datapack: str) -> Path:
    """Write `<data_root>/<datapack>/case.json` in strict JSON.

    `allow_nan=False` guarantees the runner reads a document `JSON.parse`
    accepts: a surviving NaN/Infinity raises here instead of producing an
    unparseable file.
    """
    validate_datapack_name(datapack)
    target = data_root / datapack / "case.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(document, separators=(",", ":"), allow_nan=False), "utf-8")
    return target


def run_runner(node: str, runner: Path, data_root: Path, out_root: Path) -> None:
    """Run the bundled deterministic runner over one case.

    Only the two path flags are passed; every ranking flag keeps the runner's
    published default, so the submission is the measured engine by construction.
    """
    command = [
        node,
        str(runner),
        "--data-dir",
        str(data_root),
        "--leaderboard-out",
        str(out_root),
    ]
    completed = subprocess.run(command, capture_output=True, text=True, check=False)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()[-_STDERR_TAIL:]
        raise RuntimeError(f"engine runner exited {completed.returncode}: {detail}")


def read_result(out_root: Path, datapack: str) -> Any:
    """Read the per-datapack `result.json` the runner wrote."""
    path = out_root / datapack / "result.json"
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read runner result {path}: {exc}") from exc


def _is_finite_number(value: Any) -> bool:
    """Whether `value` is a JSON number (not a bool) that is finite."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_result(payload: Any, datapack: str) -> list[AlgorithmAnswer]:
    """Validate one `result.json` document and return its ranked answers.

    Mirrors the official evaluator's contract: status must be `ok`, the
    datapack must be the one requested, and answers must be non-empty,
    service-level, unique, with integer ranks `1..n` in order. Every rule is
    checked together so one refusal names the whole defect.

    @param payload - The parsed result document.
    @param datapack - The datapack id the controller asked for.
    @returns The service answers in rank order.
    """
    if not isinstance(payload, dict):
        raise ValueError(f"result is not a JSON object: {type(payload).__name__}")

    problems: list[str] = []
    if payload.get("schema_version") != LEADERBOARD_SCHEMA_VERSION:
        problems.append("schema_version must be 1")
    if not isinstance(payload.get("algorithm"), str) or not payload["algorithm"]:
        problems.append("algorithm must be a non-empty string")
    if payload.get("datapack") != datapack:
        problems.append(f"datapack must be {datapack!r}")
    duration = payload.get("duration_seconds")
    if not _is_finite_number(duration) or duration < 0:
        problems.append("duration_seconds must be a finite non-negative number")
    if payload.get("status") != "ok":
        problems.append(f"status must be 'ok' (got {payload.get('status')!r})")
    if payload.get("error") is not None:
        problems.append("an ok result must carry a null error")

    answers = payload.get("answers")
    if not isinstance(answers, list):
        problems.append("answers must be an array")
        answers = []
    elif not answers:
        problems.append("answers must not be empty")

    validated: list[AlgorithmAnswer] = []
    seen: set[str] = set()
    for index, answer in enumerate(answers, start=1):
        if not isinstance(answer, dict):
            problems.append(f"answer {index} must be an object")
            continue
        valid = True
        if answer.get("level") != "service":
            problems.append(f"answer {index} level must be 'service'")
            valid = False
        name = answer.get("name")
        if not isinstance(name, str) or not name:
            problems.append(f"answer {index} name must be a non-empty string")
            valid = False
        elif name in seen:
            problems.append(f"answer {index} repeats service {name!r}")
            valid = False
        else:
            seen.add(name)
        rank = answer.get("rank")
        if not isinstance(rank, int) or isinstance(rank, bool) or rank != index:
            problems.append(f"answer {index} rank must be the integer {index}")
            valid = False
        if valid:
            validated.append(AlgorithmAnswer(level="service", name=name, rank=rank))

    if problems:
        raise ValueError("invalid engine result: " + "; ".join(problems))
    return validated


class MicroKinetic(Algorithm):
    """The deterministic Micro-Kinetic engine as an RCABench contestant.

    `needs_cpu_count` is 1: one case is one single-threaded Node process.
    """

    def __init__(self, runner: Path | str | None = None, node: str = "node") -> None:
        self._runner = DEFAULT_RUNNER if runner is None else Path(runner)
        self._node = node

    def needs_cpu_count(self) -> int | None:
        """One core per case: the runner is a single Node process."""
        return 1

    def __call__(self, args: AlgorithmArgs) -> list[AlgorithmAnswer]:
        """Answer one datapack: build, run the bundled engine, validate."""
        datapack = validate_datapack_name(args.datapack)
        document = build_case_document(Path(args.input_folder), datapack)
        with tempfile.TemporaryDirectory(prefix="micro-kinetic-") as scratch:
            work = Path(scratch)
            data_root = work / "data"
            out_root = work / "out"
            write_case_document(document, data_root, datapack)
            run_runner(self._node, self._runner, data_root, out_root)
            payload = read_result(out_root, datapack)
        return validate_result(payload, datapack)
