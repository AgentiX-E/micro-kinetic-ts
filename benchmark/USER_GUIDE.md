# User Guide

A complete walkthrough of `@agentix-e/micro-kinetic` — from a single import to every engine in the
package.

## Contents

1. [Install and requirements](#1-install-and-requirements)
2. [Core concepts](#2-core-concepts)
3. [The API at a glance](#3-the-api-at-a-glance)
4. [Scenario 1 — Acute RCA](#4-scenario-1--acute-rca)
5. [Scenario 2 — Chronic degradation](#5-scenario-2--chronic-degradation)
6. [Scenario 3 — Alert storm denoising](#6-scenario-3--alert-storm-denoising)
7. [Scenario 4 — Fleet scaling analysis](#7-scenario-4--fleet-scaling-analysis)
8. [Scenario 5 — Cascade propagation forecast](#8-scenario-5--cascade-propagation-forecast)
9. [CLI reference](#9-cli-reference)
10. [Tuning and performance](#10-tuning-and-performance)
11. [LLM and agent integration](#11-llm-and-agent-integration)
12. [FAQ and error messages](#12-faq-and-error-messages)

---

## 1. Install and requirements

```bash
pnpm add @agentix-e/micro-kinetic
```

- **Node.js ≥ 22.19**
- Works with pnpm, npm or yarn — the package is a standard single-entry ESM/CJS package.
- Runtime dependencies (`numpy-ts`, `ubique`, `decimal.js`, `simple-statistics`, `commander`) are
  installed with it. `onnxruntime-node` is optional and only loaded if an offline embedding backend
  is asked for.

There is exactly one import specifier:

```typescript
import * as mk from '@agentix-e/micro-kinetic';
```

No subpath exports exist. Every type, engine, token and function shown below is a named export of
that one path, and the CLI binary is `micro-kinetic`.

---

## 2. Core concepts

### 2.1 Service call graph

The topology your monitoring system already knows:

```typescript
interface ServiceCallGraph {
  nodes: Map<string, ServiceNode>; // serviceId → node
  edges: CallEdge[];
  systemLoad: number; // 0..1
}

interface ServiceNode {
  id: string;
  name: string;
  namespace: string;
  labels: Record<string, string>;
}

interface CallEdge {
  from: string;
  to: string;
  type: 'REST' | 'gRPC' | 'MQ' | 'CALLBACK' | 'ASYNC';
  callRate: number;   // calls per minute
  p99Latency: number; // milliseconds
  errorRate: number;  // 0..1
}
```

### 2.2 Metrics

A metric map keyed by service ID:

```typescript
type MetricMap = Map<string, TimeSeries[]>;

interface TimeSeries {
  label: string;   // 'cpu', 'mem_rss', 'gc_pause', ...
  timestamps: readonly number[]; // Unix ms
  values: Float64Array;
  unit: string;    // '%', 'MB', 'ms', ...
}
```

If you hold plain JSON rather than Maps, convert it with the exported adapters:

```typescript
import { buildCallGraph, buildMetricMap, buildAlerts } from '@agentix-e/micro-kinetic';

const graph = buildCallGraph(graphJson);
const metrics = buildMetricMap(metricsJson);
const alerts = buildAlerts(alertsJson);
```

`buildCallGraph` / `buildMetricMap` throw `KineticInputError` naming the offending field. The CLI
uses these same adapters.

### 2.3 Root cause results

```typescript
interface RootCauseResult {
  serviceId: string;
  faultType: FaultType;        // { category, subType, severity }
  confidence: number;          // 0..1, includes depth and error-bound penalties
  rank: number;                // 1-based
  finalScore?: number;         // raw ranking score the sort used
  terms?: readonly ScoreTerm[];// named contributions summing to finalScore
  evidenceMetrics: ReadonlyArray<{ metric: string; value: number; threshold: number }>;
  propagationDepth: number;
  propagationErrorBound: number;
  viaTreeSearch: boolean;
  timestamp?: number;
}
```

Use `confidence` when showing a result to a human; use `finalScore` and its `terms` breakdown
when comparing two candidates or explaining why one outranked the other. `finalScore` is the score
the formula produces and `terms` sums exactly to it; `rank` is the printed position, which the
ordering passes below can adjust. Every term is either weighted evidence or zero with a recorded
cause (`term.cause`, e.g. `WEIGHT_ZERO`, `INPUT_MAP_ABSENT`).

### 2.4 Alerts

```typescript
interface AlertRecord {
  id: string;
  serviceId: string;
  severity: 'critical' | 'warning' | 'info';
  timestamp: number; // Unix ms
  metric: string;
  value: number;
  threshold: number;
  message: string;
}
```

If you do not have observed alerts, the pipeline can derive them from metrics; see
[Scenario 3](#6-scenario-3--alert-storm-denoising).

---

## 3. The API at a glance

### Quickstart: a complete run

Two small files are enough to see the engine work. `graph.json` describes the topology;
`metrics.json` maps each service to metric series:

```json
{
  "nodes": [{ "id": "gw" }, { "id": "db" }],
  "edges": [{ "from": "gw", "to": "db", "type": "REST", "callRate": 100, "p99Latency": 10 }],
  "systemLoad": 0.6
}
```

```json
{
  "db": [
    { "label": "cpu", "timestamps": [0, 60000, 120000, 180000], "values": [20, 45, 70, 95], "unit": "%" }
  ]
}
```

From the command line:

```bash
micro-kinetic analyze graph.json metrics.json --top-k 5 --scenario acute
```

It prints `db` at rank 1 with a CPU anomaly. From code, the same run is:

```typescript
import { analyze, buildCallGraph, buildMetricMap } from '@agentix-e/micro-kinetic';

const graph = buildCallGraph(graphJson); // the parsed graph.json document
const metrics = buildMetricMap(metricsJson); // the parsed metrics.json document
const rootCauses = await analyze(graph, metrics, 5);

for (const r of rootCauses) {
  console.log(r.rank, r.serviceId, r.faultType.category, r.confidence.toFixed(3));
}
```

`buildCallGraph` accepts either a `nodes` array (as above) or an object keyed by service id; both
adapters default optional fields and reject malformed documents with a named error.

### Which function to call

Three functions cover the common cases, and `createKinetic()` exposes the engines when you need
them:

| Function | Returns | Use when |
| --- | --- | --- |
| `analyze(graph, metrics, topK \| options)` | `Promise<RootCauseResult[]>` | You want ranked root causes |
| `analyzeDetailed(graph, metrics, options)` | `Promise<RCAPipelineResult>` | You want every stage's output (denoise, scaling, cascade, timeline) |
| `denoise(alerts)` | `DenoiseResult` | You have an alert storm and want the coincidental ones separated |
| `createKinetic()` | `{ container, rcaEngine, cuttingEngine, denoiseEngine }` | You want direct engine access without wiring DI yourself |

`AnalyzeOptions`:

```typescript
interface AnalyzeOptions {
  topK?: number;                                          // default 5
  scenario?: 'acute' | 'chronic' | 'alert-storm' | 'full'; // default 'full'
  alerts?: readonly AlertRecord[];                        // observed alerts for denoising
}
```

Scenario presets select which stages run:

| Scenario | Stages enabled | Notes |
| --- | --- | --- |
| `acute` | Tree RCA only | Fastest; for live triage |
| `chronic` | Tree RCA + cutting | Preset config sets `topK: 3` and `maxPropagationDepth: 20`; `analyze()` always passes its own `topK` (default `5`) |
| `alert-storm` | Tree RCA + denoising | |
| `full` | All five stages | Default; postmortems and evaluation |

Only stage 1 (the `TreePruner` ranking stage) produces `rootCauses`. Stages 2–5 return their own
fields and never change the order, `finalScore` or `terms` of the ranked root causes. `analyze()`
returns `rootCauses` only, but its default `scenario: 'full'` still executes all five stages;
pass `scenario: 'acute'` to run the ranking stage alone.

### Pre-flight validation and self-description

Check inputs without running the engine, and query the machine-readable contract:

```typescript
import { buildCallGraph, buildMetricMap, validateCallGraph, validateMetricMap, describe } from '@agentix-e/micro-kinetic';

const graph = buildCallGraph(graphJson);
const metrics = buildMetricMap(metricsJson);

console.log(validateCallGraph(graph)); // { ok: true, issues: [] }
console.log(validateMetricMap(metrics)); // { ok: true, issues: [] }

const info = describe();
console.log(info.version, info.inputs, info.outputs, info.confidence, info.ordering);
```

`validateCallGraph` / `validateMetricMap` take the converted values (not the JSON documents) and
return every structural problem in `issues` instead of throwing. `describe()` reports the package
name and version, input/output field shapes, confidence and ordering semantics, scenario presets,
fault categories and score terms; it reads the installed manifest version at call time.

### Dependency injection

All engines are resolved from a `Container` with symbol tokens:

```typescript
import {
  Container,
  DI_TOKENS,
  registerTreeModule,
  registerCuttingFactories,
  registerNoiseFactories,
  registerScalingFactories,
  registerWaveFactories,
} from '@agentix-e/micro-kinetic';

const container = new Container();
registerTreeModule(container);       // RCA_ENGINE, ROOT_CAUSE_RANKER
registerCuttingFactories(container); // CUTTING_ENGINE, CONVERGENCE_PROVER
registerNoiseFactories(container);   // DENOISE_ENGINE, INDEPENDENCE_CHECKER
registerScalingFactories(container); // SCALING_ANALYZER, HIERARCHY_TRUNCATOR
registerWaveFactories(container);    // WAVE_PROPAGATION_MODEL

const engine = container.resolve(DI_TOKENS.RCA_ENGINE);
```

`createDefaultContainer()` registers every module at once; `createKinetic()` resolves the three most
used engines on top of it. Tokens are `Symbol.for('micro-kinetic:*')` values, never strings.

---

## 4. Scenario 1 — Acute RCA

Use when a fault has a clear onset: a gateway latency spike, a step change in error rate, an alert
with a timestamp.

```typescript
import { analyze, buildCallGraph, buildMetricMap } from '@agentix-e/micro-kinetic';

const graph = buildCallGraph(graphJson);
const metrics = buildMetricMap(metricsJson);

const results = await analyze(graph, metrics, { topK: 5, scenario: 'acute' });

for (const r of results) {
  console.log(`${r.rank}. ${r.serviceId}  ${r.faultType.category}  conf=${r.confidence.toFixed(3)}  depth=${r.propagationDepth}`);
}
```

### How the ranking works

1. `buildFaultGraph()` scores each service's own metrics with statistical anomaly features:
   relative deviation plus trend, coefficient-of-variation and channel-breadth adjustments
   (shipped coefficients `0.15`, `0.05`, `0.05` at breadth gate `0.8`; burst coefficient `0`).
2. All simple cycles are enumerated with Johnson's algorithm (up to `maxCycles = 10 000`) and
   **every** cycle is broken at its weakest edge, leaving a DAG. `pruneEpsilon` (default `0.001`)
   marks a cycle's contribution as `significant` in the graph for reporting; it does not gate
   pruning.
3. Candidates are scored by the additive formula `finalScore = log1p(selfAnomaly) + Σ weight(term)
   × term`, using the shipped default weights. The default profile enables `log`, `restart`,
   `trace`, `failedEdge`, `lat`, `emission`, `latencyMagnitude`, `dualFamily`, `podState`,
   `stability`, `pool` (negative) and `labelPrior`; the `collision`, `topo`, `tau`, `source`,
   `temporal`, `rise`, `prism`, `fanout`, `ingressAbort`, `logTransfer`, `filesystemRise`,
   `selfTime`, `victim` and `faultFree` terms ship at weight 0 (disabled). The full table with
   weights is in [README.md](./README.md).
4. The printed order starts from `finalScore` descending (ties by service id) and is then refined:
   the default-on passes `containmentOrder` and `failureContainment` may swap adjacent candidates
   when the evidence on their edge supports the callee-first order; `failedEdgeFirst` defaults to
   `false`; a supplied `labelPrior` uses `labelPriorJurisdiction: 'tail'` and
   `labelPriorHeadPin: 'corroborated'`, which pins the printed head to the prior-silent head
   unless a release rule holds and keeps the fused order below it; `calleeResourcePromotion`
   defaults to `off`. `rank` is the printed position and can therefore sit ahead of a higher
   `finalScore`; compare `finalScore` and `terms` when you need the scoring margin. `confidence`
   folds in propagation depth and the display error bound `ε_k = 1 − α^k` (`α = 0.8`); it is not
   the sort key. The returned `terms` array sums exactly to `finalScore`.

### Direct engine access

```typescript
import { createKinetic } from '@agentix-e/micro-kinetic';

const { rcaEngine } = createKinetic();
const faultGraph = rcaEngine.buildFaultGraph(graph, metrics);
const results = await rcaEngine.analyze(faultGraph, 5);
```

`buildFaultGraph(graph, metrics, options?)` accepts optional context — logs, trace activity, failed
edges, edge latency, a label prior — when your data has it. With no options it works from topology
and metrics alone.

---

## 5. Scenario 2 — Chronic degradation

Use for memory leaks, connection-pool exhaustion, skewed partitions and other slow drifts with no
obvious onset time.

```typescript
import { createKinetic } from '@agentix-e/micro-kinetic';

const { cuttingEngine } = createKinetic();

// 72 h of memory samples at one-minute resolution
const windows = cuttingEngine.segment(memorySeries, {
  maxWindows: 24,
  minWindowDurationMs: 3_600_000,
  adaptive: true,
});

const bounds = cuttingEngine.estimateLocalBounds(windows, 'mem_rss');
const proof = cuttingEngine.proveConvergence(bounds, 0.01);

if (proof.converged) {
  console.log({
    convergenceTime: proof.convergenceTime,
    totalError: proof.totalError,
    withinObservationWindow: proof.withinObservationWindow,
    steps: proof.proofSteps.length,
  });
}
```

### What each call does

- `segment(ts, options)` splits `[0, T]` into `maxWindows` uniform windows, then (when `adaptive`)
  halves a window if its error bound differs from the previous window's by a relative amount above
  the internal threshold and the window is longer than twice `minWindowDurationMs`. `CuttingOptions`
  defaults to `{ maxWindows: 100, minWindowDurationMs: 60000, adaptive: true }`; every field is
  required in the type, so pass all three or start from `DEFAULT_CUTTING_OPTIONS`.
- `estimateLocalBounds(windows, metric)` reads each window's `localErrorBound`, computed as
  `ε_j = C · r_j · δ_j² / 2` with `C = 1.0`, `r_j` the fitted degradation rate and `δ_j` the window
  duration in hours. It also collects per-window fault indicators from the window's metric slice.
- `proveConvergence(bounds, globalTolerance)` delegates to `InductionProver.prove` on the window
  bounds: base `ε_0 ≤ ε_local`, step `|ε_j − ε_{j−1}|` compared with `K × r_max × δ`, conclusion
  cumulative error `< ε_global` at some step `k`. The result includes each proof step's cumulative
  error and whether it stayed within tolerance.

### Reading the proof

| Field | Meaning |
| --- | --- |
| `converged` | `true` if at least one prefix of the cumulative error stayed below `globalTolerance` (it is not cleared if a later step exceeds it) |
| `convergenceTime` | Zero-based window index of the last step whose cumulative error was below `globalTolerance`; `undefined` when not converged |
| `totalError` | Sum of all local error bounds |
| `withinObservationWindow` | Mirrors `converged` in the current implementation |
| `proofSteps` | Per-window `stepIndex`, `claim`, `cumulativeError`, `withinTolerance` |

Base step (`j = 0`) records `ε₀ ≤ ε_local`. Each later step computes the propagation bound
`K × max(ε) / N` (`K = 1.0`, `N` = number of windows) and states in its `claim` whether
`|ε_j − ε_{j−1}|` stayed within `1.1 ×` that bound; the flag is informational and does not stop the
loop. `prove()` throws `ConvergenceTimeoutError` after `maxProofSteps = 1000` windows.

A `converged: false` is informative, not an error: it means the observed drift has not yet produced
an error bound small enough to predict a failure time from this window schedule. Refine with more
windows or a longer series.

This stage runs only in the `chronic` and `full` scenarios. It sets `chronicDetected` and never
changes `rootCauses`.

---

## 6. Scenario 3 — Alert storm denoising

Use when one fault fires hundreds of alerts and you need to know which ones carry information.

```typescript
import { denoise, buildAlerts } from '@agentix-e/micro-kinetic';

const alerts = buildAlerts(alertsJson);
const result = denoise(alerts);

console.log({
  trueAlarms: result.trueAlarms.length,
  coincidental: result.coincidentalAlarms.length,
  groups: result.groupedAlarms.length,
  sparsity: result.sparsityScore,
  falsePositiveReduction: result.falsePositiveReduction,
});
```

### The criterion

`computeCouplingSparsity(alertHistory, serviceGraph)` builds an N×N coupling matrix over the services
in `serviceGraph` (N = number of nodes):

| Step | What the code computes |
| --- | --- |
| `C[i][i]` | `1` (self-coupling) |
| `C[i][j]` (`i ≠ j`) | Mutual information of the two services' alert `value` sequences, aligned to the shorter length. `0` when either sequence has fewer than 5 alerts. Symmetric. |
| `‖C‖₀` | `N` diagonal entries plus `2` for every off-diagonal entry with `|C[i][j]| > 0.001` |
| `S` (`sparsityScore`) | `1 − ‖C‖₀ / N²` |
| `satisfiesStosszahlansatz` | `N ≥ 20 && S ≥ 0.7` |
| `independentGroups` | Union-find clusters over pairs with `|C[i][j]| ≥ 0.007` (each returned group is a list of service IDs; singletons are included) |

`satisfiesStosszahlansatz` is a descriptive flag on the matrix; `denoise()` classifies from the
per-pair test below, not from this flag.

The per-pair decision that `denoise()` actually uses comes from `IndependenceChecker.testIndependence`:
two services are independent when all three hold —

1. `decompositionError < 0.05`, where `decompositionError = sup |P(a,b) − P(a)P(b)|` is taken over
   histograms of the normalized alert intensity `clamp(value / threshold, 0, 1)` with
   `max(4, floor(sqrt(n)))` bins per axis (`0` when fewer than 2 paired samples);
2. `|C[i][j]| < 0.3`;
3. the Hoeffding-D independence test in `StatisticsProvider.independenceTest` reports
   `significant === false`.

`confidenceLevel` is `min(1, max(0.95, 1 − decompositionError / 0.05))`.

Defaults live in `DEFAULT_STOSS_PARAMS`:

| Parameter | Default | Meaning |
| --- | --- | --- |
| `minSystemSize` | 20 | Minimum N for `satisfiesStosszahlansatz` to be `true` |
| `sparsityThreshold` | 0.7 | Minimum coupling sparsity `S`; also fixes the `|C[i][j]| < 1 − 0.7` coupling gate |
| `minConfidenceLevel` | 0.95 | Floor applied to `confidenceLevel` |
| `maxDecompositionError` | 0.05 | Largest decomposition error still called independent |

`denoise()` splits alerts into 60-second windows anchored at the earliest timestamp (a gap of more
than 60 000 ms from a window's start opens a new window), then per window:

- a window with one alert, or with alerts from a single service, keeps all of them as `trueAlarms`;
- if every service pair in the window is independent, every alert in the window goes to
  `coincidentalAlarms`;
- if all services form one dependent cluster, every alert goes to `trueAlarms`;
- otherwise each dependent cluster with ≥ 2 services becomes a `groupedAlarms` entry
  (`id: group_<k>`, `timeWindow`, `alerts`, `maxCouplingStrength`), and each singleton service's
  alerts go to `coincidentalAlarms`.

`falsePositiveReduction` is `coincidentalAlarms.length / alerts.length` — the share of input alerts
classified as coincidental.

`denoise()` takes observed alerts only. It builds the topology from the services the alerts name and
computes the coupling matrix internally. For finer control use the engine:

```typescript
import { createKinetic } from '@agentix-e/micro-kinetic';

const { denoiseEngine } = createKinetic();

const coupling = denoiseEngine.computeCouplingSparsity(alerts, graph);
console.log(coupling.sparsityScore, coupling.satisfiesStosszahlansatz, coupling.independentGroups);

const result = denoiseEngine.denoise(alerts, coupling);

// Per-group independence check
for (const group of result.groupedAlarms) {
  const verdict = denoiseEngine.checkIndependence(group, coupling);
  console.log(group.id, verdict.isIndependent, verdict.decompositionError);
}
```

`checkIndependence` tests every pair of distinct services named in the group: `isIndependent` is the
conjunction of the pairwise verdicts, `decompositionError` is the largest pairwise error,
`confidenceLevel` is the smallest pairwise confidence, and a single-service group is reported as
independent with `decompositionError: 0` and `confidenceLevel: 1`.

If you have no observed alerts, `analyzeDetailed()` with the default `full` scenario derives them
from metric anomalies (IDs prefixed `derived:`) and reports both the alerts it denoised
(`denoiseInputAlerts`) and the result (`denoiseResult`):

```typescript
const detailed = await analyzeDetailed(graph, metrics, { scenario: 'full' });
console.log(detailed.denoiseInputAlerts?.length, detailed.denoiseResult?.falsePositiveReduction);
```

Pass `{ alerts }` explicitly whenever you have real alert data.

### What the thresholds imply

| System size N | `satisfiesStosszahlansatz` | What that changes |
| --- | --- | --- |
| N < 20 | always `false` | Nothing in the classification: the flag is informational only |
| N ≥ 20 with S ≥ 0.7 | `true` | Nothing extra: classification still uses the per-pair criteria above |
| N ≥ 20 with S < 0.7 | `false` | Nothing extra |

The reduction depends on the input batch; `falsePositiveReduction` reports the observed share.
Because the classification depends on the alert intensity histograms, a pair whose coupling entry
is missing or ≥ `0.3` will not be called independent even when the global sparsity looks high.

---

## 7. Scenario 4 — Fleet scaling analysis

Use when planning capacity or evaluating whether circuit breakers and rate limits scale as the
service count grows.

```typescript
import { createKinetic, DI_TOKENS } from '@agentix-e/micro-kinetic';

const { container } = createKinetic();
const analyzer = container.resolve(DI_TOKENS.SCALING_ANALYZER);

for (const N of [10, 50, 100, 500, 1000]) {
  const r = analyzer.estimateFaultProbability(N, 0.1 / Math.sqrt(N));
  console.log(
    `N=${N}  Nd²=${r.impactDensity.toFixed(3)}  P_fault=${(r.faultProbabilityAsymptotic * 100).toFixed(1)}%  regime=${r.regime}`,
  );
}
```

`estimateFaultProbability(N, impactRadius)` returns:

| Field | Meaning |
| --- | --- |
| `serviceCount` | `N` |
| `impactRadius` | `d` |
| `impactDensity` | `N·d²` — the Boltzmann-Grad invariant |
| `faultProbabilityFirstOrder` / `SecondOrder` | `P₁(N)`, `P₂(N)` |
| `faultProbabilityAsymptotic` | `P_∞` estimate |
| `inBoltzmannGradRegime` | Whether `N·d²` stayed bounded |
| `regime` | `'dilute' \| 'transition' \| 'dense'` |

| `Nd²` | `regime` | `inBoltzmannGradRegime` |
| --- | --- | --- |
| `< 0.1` | `dilute` | `true` only for `0.05 ≤ Nd² ≤ 2.0` |
| `0.1 ≤ Nd² ≤ 0.5` | `transition` | |
| `> 0.5` | `dense` | |

The regime cut-offs are `classifyRegime`: `< 0.1` is `dilute`, `> 0.5` is `dense`, everything in
between is `transition`. `inBoltzmannGradRegime` is a separate flag set to `true` when
`0.05 ≤ Nd² ≤ 2.0`; it does not change the returned probabilities.

### BBGKY truncation

The k-service correlation tower is computed with `computeBBGKYHierarchy(options)` where
`BBGKYOptions` is `{ maxOrder, truncationEta }`, and truncated with
`truncateHierarchy(hierarchy, eta)` — return the order at which `E_k / E_{k-1} < η` (default
`DEFAULTS.BBGKY_TRUNCATION_ETA = 0.01`).

---

## 8. Scenario 5 — Cascade propagation forecast

Use to estimate how far and how quickly an incident will spread from a source service.

```typescript
import { Container, DI_TOKENS, registerWaveFactories } from '@agentix-e/micro-kinetic';

const container = new Container();
registerWaveFactories(container);
const model = container.resolve(DI_TOKENS.WAVE_PROPAGATION_MODEL);

const result = model.simulateCascade('db', graph, {
  couplingStrength: 0.5,
  propagationSpeed: 1.0,
  decayTimeConstant: 60_000,
  cascadeThreshold: 0.3,
  timeHorizon: 120_000,
});

console.log({
  distance: result.propagationDistance,
  peak: result.peakIntensity,
  timeToPeak: result.timeToPeak,
  dissipated: result.dissipated,
  dissipationTime: result.dissipationTime,
});
```

`WaveParams` requires all five fields:

| Field | Meaning |
| --- | --- |
| `couplingStrength` | How strongly an edge transfers alert intensity |
| `propagationSpeed` | Hops per unit time |
| `decayTimeConstant` | `τ` in ms; `DEFAULTS.WAVE_DECAY_TIME_CONSTANT = 60000` |
| `cascadeThreshold` | Intensity above which a hop continues; `DEFAULTS.WAVE_CASCADE_THRESHOLD = 0.3` |
| `timeHorizon` | Simulation length in ms |

The discrete wave kinetic equation steps intensity over `CascadeResult.intensityTrajectories`
(per-service `AlertIntensity[]` of `{ serviceId, time, intensity }`).

Correlation decay is available separately through
`ICorrelationDecayEstimator.estimateDecay(graph, timeHorizon)`, returning a `DecayCurve` with
`timePoints`, `correlationValues`, `fitQuality` and the fitted `decayConstant`:
`correlationValues[i] = exp(−t_i/τ)` with `τ = min(2 × timeHorizon, 1 / spectralGap)`, where
`spectralGap` comes from the graph adjacency matrix.

---

## 9. CLI reference

The `micro-kinetic` binary ships with the package (`npx micro-kinetic …` or via a local install).

### `analyze`

```bash
micro-kinetic analyze <graphFile> <metricsFile> [options]
```

| Option | Default | Values |
| --- | --- | --- |
| `-o, --output <format>` | `table` | `table` \| `json` |
| `-v, --verbose` | `false` | prints stage detail |
| `--top-k <number>` | `5` | |
| `--scenario <scenario>` | `full` | `acute`, `chronic`, `alert-storm`, `full` |
| `--alerts <file>` | derived from metrics | path to an alerts JSON file |

```bash
micro-kinetic analyze graph.json metrics.json --top-k 5 --scenario full
micro-kinetic analyze graph.json metrics.json --alerts alerts.json --output json
```

### `denoise`

```bash
micro-kinetic denoise <alertsFile> [-o table|json] [-v]
```

### `benchmark`

```bash
micro-kinetic benchmark --dataset <id> --data-dir <path> [-o table|json] [-v]
```

- `--dataset` is one of `rcaeval-re1`, `rcaeval-re2`, `rcaeval-re3`.
- `--data-dir` points at the dataset directory containing case subdirectories.
- An unsupported `--dataset`, an unreadable `--data-dir`, or a directory with no case
  subdirectories fails with an error naming the input and exit code `1`.
- On any command failure the message is printed as `Error: <message>` on stderr; `--verbose` also
  prints the stack. The process sets `process.exitCode = 1` so buffered output is flushed.

### Input formats

`graph.json`:

```json
{
  "nodes": {
    "svc-a": { "id": "svc-a", "name": "orders", "namespace": "prod", "labels": {} },
    "svc-b": { "id": "svc-b", "name": "payments", "namespace": "prod", "labels": {} }
  },
  "edges": [
    { "from": "svc-a", "to": "svc-b", "type": "gRPC", "callRate": 100, "p99Latency": 5, "errorRate": 0.01 }
  ],
  "systemLoad": 0.6
}
```

`metrics.json`: an object keyed by service ID, each value an array of series:

```json
{
  "svc-a": [
    { "label": "cpu", "timestamps": [0, 60000, 120000], "values": [30, 45, 80], "unit": "%" }
  ]
}
```

Alerts accepted by `--alerts` are an array of `AlertRecord` (section [2.4](#24-alerts)) or documents
accepted by `buildAlerts`.

---

## 10. Tuning and performance

### Defaults

`DEFAULTS` is exported so you can read the exact values the pipeline carries:

| Key | Default | Where the code reads it |
| --- | --- | --- |
| `PRUNE_EPSILON` | `0.001` | `TreePruner` option `pruneEpsilon`; also the tolerance passed to `InductionProver.prove` (via `IConvergenceProver`) by the chronic stage |
| `CRITICAL_LOAD_THRESHOLD` | `0.7` | `TreePruner.getCycleContributionBound`; carried in the pipeline config |
| `DEFAULT_TOP_K` | `5` | Pipeline config default (`analyze()` defaults `topK` to `5` as well) |
| `MAX_PROPAGATION_DEPTH` | `10` | Range-checked engine option; the current ranking does not truncate traversal by depth |
| `COUPLING_SPARSITY_THRESHOLD` | `0.7` | Mirrors `DEFAULT_STOSS_PARAMS.sparsityThreshold`, which the denoiser reads |
| `BBGKY_TRUNCATION_ETA` | `0.01` | Same value as the default `eta` of `findTruncationOrder` |
| `WAVE_DECAY_TIME_CONSTANT` | `60000` | Wave stage `decayTimeConstant` (in ms) |
| `WAVE_CASCADE_THRESHOLD` | `0.3` | Wave stage `cascadeThreshold` |

### What `pruneEpsilon` does

`pruneEpsilon` does not gate cycle removal. `TreePruner` detects cycles and breaks the weakest edge
of **every** detected cycle, regardless of `pruneEpsilon` (the fault graph is built with
`maxCycles: 10_000`).

Changing `pruneEpsilon` changes only two things:

- the `significant` flag recorded on each `DetectedCycle` (`contribution ≥ pruneEpsilon`), which is
  exposed on the fault graph rather than in `RootCauseResult`;
- the value returned by `getCycleContributionBound(graph)`.

Pruning cost depends on the number of cycles in the graph, not on `pruneEpsilon`. If you want to
skip the non-ranking stages entirely, pass `scenario: 'acute'`
[to `analyze()`](#3-the-api-at-a-glance) — `full` (the default) still runs cutting, denoising,
scaling and wave after the ranking stage and discards their effect on the order.

### Reproducibility

All engines are deterministic — the same graph, metrics and options produce the same ranking. For
synthetic data, `SyntheticBenchmarkGenerator(seed)` produces reproducible suites (the test suite uses
seed `42`).

---

## 11. LLM and agent integration

The library is **deterministic by default**. `analyze()`, `analyzeDetailed()`, `denoise()` and the
CLI make no network calls: the ranking path in `TreePruner` does not construct an LLM classifier,
and the heuristic classifier it uses (`IntelligentFaultClassifier`) only reaches its LLM tier when a
provider is injected, which the default pipeline never does.

Opt-in paths:

- `LLMFaultClassifier` — three-layer pyramid's Layer 3. Constructed explicitly; without a `client`
  in the config it reads `DEEPSEEK_API_KEY` and throws if the variable is missing.
- `PyramidFaultClassifier(ruleEngine, statAnalyzer, llmClassifier, config?)` — composes Layer 1
  (rules), Layer 2 (statistics) and Layer 3 (LLM). Its synchronous `classify(metricSeries, context)`
  runs only Layers 1–2; `classifyAsync(metricSeries, context)` runs all three and falls back to the
  prior hypotheses if the LLM call throws.
- Provider-agnostic transport interfaces in the AI layer (`src/ai/`) accept any chat or embedding
  provider; the engine code depends only on the interface. Pass `client` in the
  `LLMFaultClassifier` config to use a provider other than DeepSeek without setting
  `DEEPSEEK_API_KEY`.

```typescript
import { LLMFaultClassifier } from '@agentix-e/micro-kinetic';
import type { TimeSeries, FaultClassifierContext, FaultTypeHypothesis } from '@agentix-e/micro-kinetic';

// Only runs if you instantiate it and call it.
const classifier = new LLMFaultClassifier(); // needs DEEPSEEK_API_KEY unless `client` is injected

const series: TimeSeries[] = [];              // the service's metric series
const context: FaultClassifierContext = { serviceId: 'db', metricNames: ['cpu'] };
const prior: FaultTypeHypothesis[] = [];      // hypotheses from the earlier layers

// The synchronous IFaultClassifier method returns an UNKNOWN placeholder.
// The real call is asynchronous and takes the multi-modal context:
const hypotheses = await classifier.classifyWithContext(series, context, prior);

// Optional trailing arguments: logs, traces, topology (all optional)
const enriched = await classifier.classifyWithContext(series, context, prior, logs, traces, topology);
```

`classifyWithContext` has the signature
`(metricSeries, context, priorHypotheses, logs?, traces?, topology?)` and returns
`Promise<FaultTypeHypothesis[]>`. `classify(metricSeries, context)` is the synchronous
`IFaultClassifier` method and always returns a single `UNKNOWN` hypothesis (it exists to satisfy the
interface); prefer `classifyWithContext`, or drive the three layers through
`PyramidFaultClassifier.classifyAsync`.

Configuration defaults live in `DEFAULT_LLM_CONFIG` (endpoint `https://api.deepseek.com/v1/chat/completions`,
model `deepseek-chat`, `maxTokens: 512`, `temperature: 0`, `timeoutMs: 10000`). Override via the
constructor. Never place keys in source files or repositories — inject them through the environment
only, or pass your own `client`.

Embedding has a local fallback (optional `onnxruntime-node`) so pipelines can run without any
external embedding service.

---

## 12. FAQ and error messages

**`AnalysisInputError: graph.nodes must be a Map…`**
You passed a plain JSON object to `analyze()`. Convert it with `buildCallGraph(json)` first.

**`AnalysisInputError: graph.edges[0].to names 'x', which is not in graph.nodes`**
An edge points at a missing node. Fix the topology or add the node.

**`KineticInputError`** (from `buildCallGraph` / `buildMetricMap` / `buildAlerts`)
The document does not match the expected JSON shape; the message names the path and the expected
type.

**`denoise requires at least one alert: an empty history has no coupling`**
The coupling matrix is defined over observed alerts. If your monitoring stack returned nothing, use
`analyzeDetailed()` to derive alerts from metrics.

**`DEEPSEEK_API_KEY environment variable is not set`**
Only thrown when an `LLMFaultClassifier` is constructed without a `client` in its config. The
deterministic path does not need it, and injecting a `client` bypasses the check.

**`degraded` on an `analyzeDetailed()` result**
The input was structurally valid but degenerate (empty node set, no edges, or an empty metric map).
The pipeline returns a structured `PipelineDegradation` instead of throwing, with `rootCauses: []`
and the reason code. Normal analyses have no `degraded` field.

**Why is `confidence` low on a correct answer?**
`confidence` folds in propagation-depth and error-bound penalties for display. Check `finalScore`
and its `terms` breakdown to see the score each candidate received; `rank` can differ from the
`finalScore` order when an ordering pass or a supplied label prior acts.

**Alert denoising removed something important.**
Treat the denoiser's output as a ranking hint, not a delete list, and inspect `groupedAlarms`. The
per-pair verdict is `IndependenceChecker.testIndependence` (decomposition error < 0.05, coupling
< 0.3, Hoeffding-D test not significant); `satisfiesStosszahlansatz` is only a descriptive flag
that requires `N ≥ 20 && S ≥ 0.7`.

**Why did a change in `pruneEpsilon` change only a few cases?**
Because `TreePruner` prunes **every** detected cycle regardless of `pruneEpsilon` (breaking each
cycle's weakest edge). The threshold only decides which cycles are flagged `significant` on the
fault graph and scales `getCycleContributionBound`. Ranking output changes only if `pruneEpsilon` is
also used elsewhere in your setup (for example as the convergence tolerance in the chronic stage).

**How do I contribute?** See [CONTRIBUTING.md](./CONTRIBUTING.md).
