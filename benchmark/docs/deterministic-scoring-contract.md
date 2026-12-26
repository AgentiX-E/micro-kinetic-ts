# Deterministic scoring contract — issue #2

**Iteration 498.** Issue #2 asked for a scoring evaluation that is reproducible as an **engineering
contract**, not as a convention: fixed logical inputs, explicit numeric thresholds, fail-closed guards on
degenerate input, replayable evidence, and byte-identical output across two independent runs. This document
records the defects the contract exposed, the modules that implement it, and the measured evidence the gate
now enforces.

## 1. What the probe found before the contract existed

A probe fed the public `analyzeDetailed` surface and `TreePruner` constructors deliberately degenerate
inputs. Six behaviours were silent or contradictory:

| degenerate input | measured before | required behaviour |
| --- | --- | --- |
| a `NaN` sample in `metrics.db[0].values` | `postgres` returned `finalScore = NaN`, `degraded` undefined | reject at the boundary with a path-named error |
| an empty metric series | returned `[]` | reject as malformed input |
| timestamps/values of mismatched length | returned a ranking | reject as malformed input |
| `NaN` in edge `callRate` / `p99Latency` / `errorRate` | returned a ranking | reject as malformed input |
| `TreePruner` options `topoDiscount`, `tauWeight`, `decayAlpha`, `maxCycles` set to `NaN` (and `decayBeta = Infinity`) | constructed without error (`tauMs` alone threw) | every numeric option must be finite, preserving the existing `tauMs` message |
| `process.env['BENCHMARK_ANOMALY_DIAG']` read inside the scoring path | behaviour depended on ambient environment | explicit `anomalyDiagnostics` configuration field |

The common shape is the same one `docs/engine-input-contracts.md` names: a number that answers `false` to
every comparison passes a guard written as a range check, and the poisoned value travels into a score.

## 2. Repairs on the scoring path (TDD, main repo)

1. **Metric and graph validation** (`src/kinetic/contract.ts`): `validateMetricMap` /
   `metricMapStructureIssues` reject `NaN`, `±Infinity`, empty series, length mismatches, non-array series
   lists, empty labels, non-numeric samples and empty service lists with path-addressed messages (for
   example `metrics.db[0].values[1] must be a finite number, received NaN`);
   `callGraphStructureIssues` checks edge `callRate`, `p99Latency` and `errorRate` for finiteness;
   `seriesStructureIssues` is exported for reuse.
2. **Typed input error** (`src/kinetic/scenarios.ts`): `AnalysisInputError` now carries
   `errorCode = 'ANALYSIS_INPUT_ERROR'`.
3. **Pruner option invariant** (`src/tree/pruning/pruner.ts`): after the existing `tauMs` and
   `isTopoClosure` checks (which keep their message order), every numeric option is checked with
   `invariantFinite`.
4. **No ambient diagnostics** (`src/tree/causal/topology-fault-graph.ts`): `TopologyFaultGraphConfig`
   gains `anomalyDiagnostics` (default `false`); the `process.env['BENCHMARK_ANOMALY_DIAG']` read is gone
   from the scoring path. The two tests that stubbed the env var now pass the option.

## 3. The contract module (`src/kinetic/scoring-contract/`)

| file | responsibility |
| --- | --- |
| `schema.ts` | versioned `scoring-contract/v1` document, `parseScoringContract` with path-level rejections, `ScoringContractError` (`errorCode = 'SCORING_CONTRACT_ERROR'`) |
| `digest.ts` | canonical JSON (sorted keys, arrays in order, undefined omitted) and SHA-256 |
| `evaluate.ts` | runs each probe through the public `analyzeDetailed` entry, collects deterministic observations (no timestamps, durations or paths), serializes non-finite numbers by name |
| `boundary.ts` | 14-row degenerate-input boundary matrix (metric, graph, pruner, empty map, edge-less graph, zero-variance, valid baseline) with captured throw / non-throw outcomes |
| `host-boundary.ts` | static fence over the scoring core: imports in `src/tree`, `src/core`, `src/causal`, `src/kinetic/pipeline`, `scenarios.ts`, `input.ts`; ambient calls in `src/tree`, `src/core`, `src/causal`; lexically strips comments/strings; deterministic sorted report |
| `thresholds.ts` | explicit 10-row threshold table in code, each row with comparator, bound and `accepted` |
| `metrics.ts` | the 10 observed dimensions and their aggregation |
| `verify.ts` | two independent collection passes, canonical byte comparison, digest, threshold evaluation, evidence document |
| `cli.ts` | `pnpm check:contract` entry: exit 0 / 1 / 2, `--contract`, `--root`, `--evidence`, `--help` |

The fixture `fixtures/scoring-contract.v1.json` pins three probes: `public-regression-acute` (the shipped
five-node public-regression graph), `diamond-fan-in` (gateway → auth/cart → db), and
`flat-series-no-anomaly` (20 constant points, empty ranking). Each pins expected order, expected scores
within `tolerance.scoreAbs = 1e-9`, and four ranking invariants (finite, unique, non-increasing,
within-top-k).

Host-boundary exemptions are explicit and singular rather than wildcarded:
`src/core/utils/llm-validator.ts` (transport retry jitter, never on the scoring path) and
`src/causal/providers/static-topology.ts` (YAML-reading adapter). Both are named with their reason in the
code. Files and violations are ordered with the repository-wide `compareCasePaths` rule.

## 4. Measured result (Node 22.20.0)

`pnpm verify` = format:check, lint, typecheck, test (481 files / **11 306 tests**) and `check:contract`,
all green. Coverage: **statements 99.57 % / branches 98.55 % / functions 99.49 % / lines 99.70 %**,
every dimension ≥ 95 %.

`pnpm check:contract` on the shipped fixture:

```
scoring-contract: ok
digest: 0332ad33260f763053856e7cb4d74c1f6b429b8ec7a8f1877725fbf699e60d5d (byte-identical=true)
probes: 3/3
boundary: 14/14
  probe.acceptanceRate: actual=1 >= 1 -> pass
  probe.orderMatchRate: actual=1 >= 1 -> pass
  probe.scoresWithinRate: actual=1 >= 1 -> pass
  probe.scoreMaxAbsError: actual=4.496385347385612e-10 <= 1e-9 -> pass
  probe.invariantPassRate: actual=1 >= 1 -> pass
  boundary.acceptanceRate: actual=1 >= 1 -> pass
  guard.nonFiniteRows: actual=0 <= 0 -> pass
  hostBoundary.violations: actual=0 <= 0 -> pass
  hostBoundary.scannedFiles: actual=81 >= 1 -> pass
  determinism.byteIdentity: actual=1 == 1 -> pass
```

Two independent CLI processes writing `--evidence` produced **byte-identical** 8 025-byte files
(SHA-256 `6664fd5e1dc99fbe7733516f042071bff0cf49f62ddb75de3a0d4ee15bb31063`). The evidence document
(`scoring-evidence/v1`) carries the observations, boundary matrix, host-boundary report, determinism
digest and the 10 threshold rows; a failure writes the evidence too, so a red gate leaves a replayable
record. The report contains no absolute paths.

`scripts/deterministic-contract.ts` is the thin CLI shim; `package.json` exposes `check:contract` and
includes it in `verify`. The public barrel `src/kinetic/index.ts` re-exports `parseScoringContract`,
`ScoringContractError`, the two schema-version constants and `verifyScoringContract`, so hosts can gate
their own builds on the same contract.

## 5. Fence and scope

The contract adds **no** engine scoring behaviour and changes **no** benchmark ranking: it tightens
fail-closed input boundaries, replaces one env read with configuration, and pins what the deterministic
path already returns. The contract gate itself changes no ranking: the current FSE'26 panel reads Top@1 92.05 % (1 309/1 422); no LLM or
embedding call is made by any part of the gate (0 tokens).
