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
  timestamps: number[]; // Unix ms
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
  faultType: FaultType;        // { category, subType, ... }
  confidence: number;          // 0..1, includes depth and error-bound penalties
  rank: number;                // 1-based
  propagationDepth: number;
  propagationErrorBound: number;
  viaTreeSearch: boolean;
  finalScore?: number;         // raw ranking score the sort used
  scoreContributions?: ...;    // named terms summing to finalScore
}
```

Use `confidence` when showing a result to a human; use `finalScore` when comparing two candidates or
explaining why one outranked the other.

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
| `chronic` | Tree RCA + cutting | `topK` 3, propagation depth 20 |
| `alert-storm` | Tree RCA + denoising | |
| `full` | All five stages | Default; postmortems and evaluation |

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

1. The graph is scanned for cycles.
2. Each cycle's propagation weight `w(C) = ∏ propagationWeight(e)` is compared against
   `pruneEpsilon` (default `0.001`). Cycles below the threshold are broken at their weakest edge.
3. The remaining tree is walked bottom-up, accumulating anomaly evidence per service.
4. Candidates are ranked by `finalScore = log1p(selfAnomaly) + Σ signalWeight × signal`.

The pruning error bound after `k` hops is `ε_k = 1 − α^k`, reported as `propagationErrorBound`.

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

- `segment(ts, options)` splits `[0, T]` into windows, refining windows whose local error bound
  changes sharply. `CuttingOptions` defaults to `{ maxWindows: 100, minWindowDurationMs: 60000,
  adaptive: true }`; every field is required in the type, so pass all three or start from
  `DEFAULT_CUTTING_OPTIONS`.
- `estimateLocalBounds(windows, metric)` computes `ε_j = C · r_j · δ_j² / 2` per window, where `r_j`
  is the estimated degradation rate and `δ_j` is the window duration.
- `proveConvergence(bounds, globalTolerance)` runs the induction: base `ε_0 ≤ ε_local`, step
  `ε_{j-1} bounded ⇒ ε_j bounded`, conclusion `Σ ε_j < ε_global ⇒ T_conv`. The result includes each
  proof step's cumulative error and whether it stayed within tolerance.

### Reading the proof

| Field | Meaning |
| --- | --- |
| `converged` | Total error stayed below `globalTolerance` |
| `convergenceTime` | Timestamp at which the accumulated bound crossed the tolerance |
| `totalError` | Sum of window bounds |
| `withinObservationWindow` | Whether `convergenceTime` falls inside the supplied data |
| `proofSteps` | Per-window `claim`, `cumulativeError`, `withinTolerance` |

A `converged: false` is informative, not an error: it means the observed drift has not yet produced
an error bound small enough to predict a failure time from this window schedule. Refine with more
windows or a longer series.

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

The Stosszahlansatz factorizes joint alert probabilities when the system is large enough and the
coupling sparse enough:

```
Condition 1: N ≥ 20                    (enough services for the bound to apply)
Condition 2: S > 0.7                   (S = 1 − ‖C‖₀ / N²)
Conclusion:  P(a, b) ≈ P(a) · P(b), error ≤ K / N
```

Defaults live in `DEFAULT_STOSS_PARAMS`:

| Parameter | Default | Meaning |
| --- | --- | --- |
| `minSystemSize` | 20 | Minimum N for the factorization to hold |
| `sparsityThreshold` | 0.7 | Minimum coupling sparsity `S` |
| `minConfidenceLevel` | 0.95 | Confidence required before declaring independence |
| `maxDecompositionError` | 0.05 | Largest tolerable factorization error |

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
  console.log(group.id, verdict.isIndependent);
}
```

If you have no observed alerts, `analyzeDetailed()` with the default `full` scenario derives them
from metric anomalies (IDs prefixed `derived:`) and reports both the alerts it denoised
(`denoiseInputAlerts`) and the result (`denoiseResult`):

```typescript
const detailed = await analyzeDetailed(graph, metrics, { scenario: 'full' });
console.log(detailed.denoiseInputAlerts?.length, detailed.denoiseResult?.falsePositiveReduction);
```

Pass `{ alerts }` explicitly whenever you have real alert data — a derived alert set is a fallback,
not a substitute.

### Expected behaviour by scale

| System size N | Typical reduction | Risk |
| --- | --- | --- |
| N < 10 | none recommended | High — do not enable the criterion |
| 10 ≤ N < 50 | 30–50 % | Medium |
| N ≥ 50 | 50–80 % | Low (`K/N → 0`) |

`sparsityScore` is the measured `S`, and `satisfiesStosszahlansatz` records whether the threshold was
met. If it is `false`, the denoiser still returns a grouping but does not claim independence.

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

| `Nd²` | Regime | Interpretation |
| --- | --- | --- |
| < 0.5 | `dilute` | Individual faults stay local |
| 0.5 – 1.5 | `transition` | Cascade risk rises; monitor |
| > 1.5 | `dense` | Cascades become likely |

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
`correlationValues` and the fitted `decayConstant` (`C(t) = C₀ · exp(−t/τ)`, `τ = 1 / spectralGap`).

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
- Repeating `--dataset` with the same dataset and an undeclared layout fails with an actionable
  message rather than printing a number.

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

`DEFAULTS` is exported so you can read or copy the exact values used by the pipeline:

| Key | Default | Used by |
| --- | --- | --- |
| `PRUNE_EPSILON` | `0.001` | Cycle-weight pruning threshold |
| `CRITICAL_LOAD_THRESHOLD` | `0.7` | Load above which cycle contribution is treated as non-negligible |
| `DEFAULT_TOP_K` | `5` | `analyze` default |
| `MAX_PROPAGATION_DEPTH` | `10` | Tree traversal depth |
| `COUPLING_SPARSITY_THRESHOLD` | `0.7` | Stosszahlansatz criterion |
| `BBGKY_TRUNCATION_ETA` | `0.01` | Hierarchy truncation ratio |
| `WAVE_DECAY_TIME_CONSTANT` | `60000` | Decay `τ` in ms |
| `WAVE_CASCADE_THRESHOLD` | `0.3` | Cascade continuation threshold |

### Graph size guidance

| Nodes | Recommendation | Expected |
| --- | --- | --- |
| < 100 | Defaults | sub-100 ms |
| 100–500 | Raise `pruneEpsilon` to ~`0.01` | ~1 s |
| 500–1000 | `pruneEpsilon` ~`0.05`, depth 5 | seconds |
| > 1000 | Depth-limited traversal; prefer `acute` | tens of seconds |

The pruning threshold trades cycle removal for accuracy. Raise it only when cycle enumeration
dominates runtime; the tree remainder is still exact for the kept edges, and the reported
`propagationErrorBound` reflects the reduced depth.

### Reproducibility

All engines are deterministic — the same graph, metrics and options produce the same ranking. For
synthetic data, `SyntheticBenchmarkGenerator(seed)` produces reproducible suites (the test suite uses
seed `42`).

---

## 11. LLM and agent integration

The library is **deterministic by default**. No function documented above touches the network.

Opt-in paths:

- `LLMFaultClassifier` — classifies a fault from service context and metric names. Constructed
  explicitly; reads `DEEPSEEK_API_KEY` from the environment and throws a named error if missing.
- `PyramidFaultClassifier` — rule/statistical classifier stack; its LLM tier is only exercised when
  an LLM classifier is supplied.
- Provider-agnostic transport interfaces in the AI layer (`src/ai/`) accept any chat or embedding
  provider; the engine code depends only on the interface.

```typescript
import { LLMFaultClassifier } from '@agentix-e/micro-kinetic';

// Only runs if you instantiate it and call it.
const classifier = new LLMFaultClassifier();
const hypothesis = await classifier.classify({ serviceId: 'db', metricNames: ['cpu'] });
```

Configuration defaults live in `DEFAULT_LLM_CONFIG` (endpoint `https://api.deepseek.com/v1/chat/completions`,
model `deepseek-chat`, `maxTokens: 512`, `temperature: 0`, `timeoutMs: 10000`). Override via the
constructor. Never place keys in source files or repositories — inject them through the environment
only.

Embedding has a local fallback (optional `onnxruntime-node`) so pipelines can run without any
external embedding service.

---

## 12. FAQ and error messages

**`AnalysisInputError: graph.nodes must be a Map…`**
You passed a plain JSON object to `analyze()`. Convert it with `buildCallGraph(json)` first.

**`AnalysisInputError: graph.edges[0].to names 'x', which is not in graph.nodes`**
An edge points at a missing node. Fix the topology or add the node — the engine does not invent
nodes.

**`KineticInputError`** (from `buildCallGraph` / `buildMetricMap` / `buildAlerts`)
The document does not match the expected JSON shape; the message names the path and the expected
type.

**`denoise requires at least one alert: an empty history has no coupling`**
The coupling matrix is defined over observed alerts. If your monitoring stack returned nothing, use
`analyzeDetailed()` to derive alerts from metrics.

**`DEEPSEEK_API_KEY environment variable is not set`**
Only thrown when an `LLMFaultClassifier` is instantiated without a key. The deterministic path does
not need it.

**`degraded` on an `analyzeDetailed()` result**
The input was structurally valid but degenerate (empty node set, no edges, or an empty metric map).
The pipeline returns a structured `PipelineDegradation` instead of throwing, with `rootCauses: []`
and the reason code. Normal analyses have no `degraded` field.

**Why is `confidence` low on a correct answer?**
`confidence` folds in propagation-depth and error-bound penalties for display. Check `finalScore`
and `scoreContributions` to see what the sort actually used.

**Alert denoising removed something important.**
Check `coupling.satisfiesStosszahlansatz` and `sparsityScore`. Below `N = 20` the bound is not
intended to hold. Raise evidence requirements (treat the denoiser's output as a ranking hint, not a
delete list) and inspect `groupedAlarms`.

**Why did a change in `pruneEpsilon` change only a few cases?**
By design: the threshold only removes cycles whose product of edge weights is already below it at
the current load. Most graphs in production have cycle weight well under `0.001`.

**How do I contribute?** See [CONTRIBUTING.md](./CONTRIBUTING.md).
