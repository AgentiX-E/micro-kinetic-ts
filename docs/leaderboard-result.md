# Leaderboard result files

The per-datapack `result.json` that the official RCABench evaluator reads, and the flag that writes
it.

## Why

Every number this repository quotes against the official board (`Top@1 1 399 / 1 408 / 1 415`,
`MRR 0.9880` on the 1 422-case FSE-072 artefact) is computed by `benchmarks/src/fse26-board-report.ts`
over `fse26-per-case.ndjson`. The producer's leaderboard —
`OperationsPAI/rcabench-leaderboard`, pinned at `a045386370157f66c27de4d2c45895d088929c3b`
(2026-09-10) — scores a different artifact with its own code
(`src/rcabench_leaderboard/evaluation.py::evaluate`): one `result.json` per datapack, `answers` at
`level == "service"` with integer ranks, ground truth from `injection.json` →
`ground_truth.service`, `status: "algorithm_error"` as the auditable miss. Until the run emits that
artifact, "98.38 %" is a same-definition claim rather than a reading through the producer's scoring
path.

## The flag

`benchmarks/src/run-fse26.ts --leaderboard-out <dir>` writes `<dir>/<datapack>/result.json` for every
selected case, from the engine's **full** order (not the published five-wide prefix). It is
default-off; when off, no file is written and no score moves. `fse26-benchmark.yml` passes
`--leaderboard-out fse26-leaderboard` and uploads the directory inside the `fse26-results` artifact.

Each file carries `schema_version: 1`, `algorithm: "aioi-kinetic"`, `datapack`, `duration_seconds`,
`checkpoint_path: null`, `status`, `error`, and `answers: [{level: "service", name, rank}]` with
`rank = i + 1` over the whole order. A case whose load or score threw writes
`status: "algorithm_error"` with `error: {type, message}` and no answers — the evaluator's auditable
miss, which its quality gate counts.

## Why the full order, and what the truncation costs

The evaluator's `MRR` is the reciprocal of the accepted service's position over the whole ranking.
Scoring the published five-wide file instead undershoots MRR by exactly the reciprocal ranks of the
cases whose answer sits at rank six or deeper. On the 578 run those are seven cases
(`9, 6, 23, 8, 12, 16, 11`), `Σ 1/r = 0.6829984629`, `÷ 1422 = 0.0004803083`: the top-5 read is
`0.9874941397` against the full-order `0.9879744481`, while `Top@1/3/5`, `Avg@3` and `Avg@5` are
identical either way. Those seven cases are the whole of the difference.

## Contract and gate

`benchmarks/src/leaderboard-result.ts` owns the shape:

- `toLeaderboardResult(input)` — pure builder from `{datapack, ranking, durationSeconds, error?}`;
- `leaderboardError(err)` — `Error` keeps `name`/`message`, anything else becomes `Error` + string
  form;
- `validateLeaderboardResult(result)` — collects every problem: schema version, non-empty datapack
  without path separators or relative segments, non-empty algorithm, finite non-negative duration,
  status/error consistency, `answers` an array, per-answer level/name/rank, ranks exactly `1..n` with
  no gaps or reordering, names unique;
- `writeLeaderboardResults(outDir, results)` — validates the whole batch first, then writes
  `<outDir>/<datapack>/result.json`; a single malformed row writes nothing and throws.

The 579 reading runs the upstream evaluator over the 1 422 emitted files with the archive
`injection.json` labels; the audit lives in the docs repository (`ITERATION_579_AUDIT.md`).
