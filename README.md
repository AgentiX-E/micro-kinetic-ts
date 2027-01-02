# @agentix-e/micro-kinetic

**Deterministic root cause analysis for microservices.** One package, one entry point, one import.
No LLM, no API key, no tokens, no per-case cost.

The engine ranks fault candidates with a deterministic multi-signal scoring model over topology,
metrics, logs, traces and per-edge evidence. It also ships a kinetic-theory-inspired analysis
toolkit — cycle pruning, chronic-degradation segmentation, alert denoising, fleet scaling and
cascade simulation — which is available as separate pipeline stages and library surfaces.

[![npm](https://img.shields.io/npm/v/@agentix-e/micro-kinetic?label=%40agentix-e%2Fmicro-kinetic)](https://www.npmjs.com/package/@agentix-e/micro-kinetic)
[![node](https://img.shields.io/badge/node-%E2%89%A522.19-3c873a)](https://nodejs.org)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

---

## Install

```bash
pnpm add @agentix-e/micro-kinetic
```

Requires **Node.js ≥ 22.19**. Everything ships in this one package: the RCA engine, the analysis
stages, the CLI, and the TypeScript types.

---

## 30 seconds: one call, one answer

```typescript
import { analyze } from '@agentix-e/micro-kinetic';

const rootCauses = await analyze(callGraph, metrics, 3);

for (const r of rootCauses) {
  console.log(`#${r.rank} ${r.serviceId} — ${r.faultType.category} — ${(r.confidence * 100).toFixed(1)}%`);
}
```

`callGraph` is a `ServiceCallGraph` (`nodes: Map<string, ServiceNode>`, `edges: CallEdge[]`,
`systemLoad: number`) and `metrics` is a `MetricMap` (`Map<serviceId, TimeSeries[]>`). If you hold a
JSON document instead of Maps, pass it through `buildCallGraph(doc)` and `buildMetricMap(doc)` — the
CLI reads files through the same two functions.

Malformed input is refused at the call site with the field named (`graph.nodes must be a Map…`,
`graph.edges[0].to names 'x', which is not in graph.nodes`), not with a stack trace from deep inside
the engine.

From the command line:

```bash
micro-kinetic analyze graph.json metrics.json --top-k 5 --scenario full
micro-kinetic denoise alerts.json --output json
```

Note that `analyze()` defaults to `scenario: 'full'`, which runs the extra analysis stages as well
as the ranking stage; pass `{ scenario: 'acute' }` to run only the ranking stage.

---

## What is enabled by default — and what is not

The shipped ranking path is `TreePruner` (resolved from `DI_TOKENS.RCA_ENGINE`). Its behaviour is
not a single theory formula; it is an additive score over bounded signals:

```
finalScore(v) = log1p(selfAnomaly(v))
              + Σ weight(term) × term(v)
```

The default weights are the values below (`DEFAULT_TREE_PRUNER_OPTIONS`). They were selected by
measured ablation on public benchmarks, not derived from a physical equation.

| Signal | Default weight | Notes |
| --- | ---: | --- |
| `selfAnomalyLog1p` | 1 | Per-service statistical anomaly from its own metrics |
| `log` | 1 | Post-injection error/log volume |
| `restart` | 1 | Restart across the injection boundary |
| `trace` | 1 | Trace-activity rise (silent-source signature) |
| `failedEdge` | 3 | Callee of post-injection failed calls |
| `lat` | 0.561495 | Per-edge latency-rise credit |
| `emission` | 0.5 | Change in errors per request |
| `latencyMagnitude` | 0.2 | Own latency-rise magnitude |
| `dualFamily` | 0.25 | Both internal and external channels moved |
| `podState` | 8 | Corroborating pod-lifecycle evidence |
| `stability` | 0.007352 | Stability tie-break |
| `pool` | −0.0679 | Penalty for a pool-dominant metric |
| `labelPrior` | 0.1 | Prior from labelled incident history, when supplied |

The following terms exist in the code and ship at **weight 0** (disabled) by default:

| Disabled term | Default weight |
| --- | ---: |
| `collision` (collision-energy shape) | 0 |
| `topo` (topological-source prior) | 0 |
| `tau` (τ propagation-support prior) | 0 |
| `source`, `temporal` | 0 |
| `rise`, `prism` | 0 |
| `fanout`, `ingressAbort`, `logTransfer`, `filesystemRise` | 0 |
| `selfTime`, `victim`, `faultFree` | 0 |

Graph preprocessing still runs by default: cycles are enumerated with Johnson's algorithm and
the weakest edge of **every** detected cycle is removed before scoring; a topological deduction
and two relational passes (`containmentOrder`, `failureContainment`) are applied according to
their options. Those steps shape the graph and candidate order, but the collision-energy score
term itself is disabled and contributes zero. The internal ablation ledger records the collision
term as `WEIGHT_ZERO` across all 19 084 weighted-term instances of the RCAEval run.

The four other theory-named modules — cutting (`src/cutting`), alert denoising (`src/noise`),
BBGKY / Boltzmann-Grad scaling (`src/scaling`) and wave cascade simulation (`src/wave`) — are
**additional pipeline stages**. `analyzeDetailed()` with the default `full` scenario runs them and
returns their results (`chronicDetected`, `denoiseResult`, `scalingResult`, `cascadeResult`), but
none of them changes `rootCauses`. The benchmark numbers below exercise the ranking stage only.
The causal direction-fusion library (`src/causal`) is exported for explicit use and is not called
by the default engine.

In short: the package contains a kinetic-theory-inspired toolkit, but the default root-cause
ranking is a deterministic multi-signal scorer whose constants are calibrated on data. Where this
document names a theoretical construct, it describes the inspiration or the module's design
motivation, not a claim that the ranking is derived from a theorem.

---

## Measured, not asserted

Numbers below are produced by the shipped default ranking configuration on public datasets, with
no LLM and no network calls. Only the ranking stage is measured; the extra `full` scenario stages
are not part of these runs.

| Benchmark | Cases | Top@1 | Top@3 | Top@5 | Cost per case |
| --- | ---: | ---: | ---: | ---: | ---: |
| **RCAEval** (9 subsets, golden) | 735 | **97.82 %** (719) | — | — | $0.00 · 0 tokens |
| **FSE'26 / RCABench panel** | 1 422 | **98.38 %** (1 399) | 99.02 % (1 408) | 99.51 % (1 415) | $0.00 · 0 tokens |
| **RCABench agent panel** | 500 | **97.00 %** (485) | 98.00 % (490) | 98.80 % (494) | $0.00 · 0 tokens |

![Accuracy across three benchmark suites](./assets/benchmark-accuracy.png)

On the same 500-case panel, the strongest published LLM agent reaches 90.0 % while spending
1 465 k tokens and $4.64 per case; this package reaches 97.0 % with zero model calls.

![Accuracy versus cost on the RCABench agent panel](./assets/rcabench-accuracy-vs-cost.png)

Full rankings, cohorts, provenance and reproduction notes are in [BENCHMARKS.md](./BENCHMARKS.md).
Numbers are never compared across cohorts: a 500-case panel and a 1 422-case panel are different
questions.

---

## Where the kinetic-theory names come from

Several modules are named after constructs from kinetic theory; the mapping is a design device,
not a derivation of the ranking weights.

![What ships by default in each theory-named module](./assets/theory-to-engineering.png)

| Construct | Module | What the code does | Role in `analyze()` ranking | Benchmark runs |
| --- | --- | --- | --- | --- |
| Collision tree | `src/tree` | Johnson cycle enumeration; remove the weakest edge of each cycle to form a DAG; tree walk supplies depth and confidence | Graph preprocessing on; collision-energy score weight 0 | Graph build yes; score term disabled |
| Cutting | `src/cutting` | Window segmentation with local `ε_j = C·r_j·δ_j²/2` bounds and an induction-style convergence check | Not used; separate stage | No |
| Stosszahlansatz | `src/noise` | Alert grouping; coupling-sparsity matrix; empirical decomposition error plus statistical independence test | Not used; separate stage | No |
| BBGKY hierarchy | `src/scaling` | Hierarchy construction and ratio-based truncation | Not used; separate stage | No |
| Boltzmann-Grad limit | `src/scaling` | Closed-form fleet fault-probability estimate from `N·d²` | Not used; separate stage | No |
| Wave kinetic equation | `src/wave` | Discrete cascade simulation from the top-ranked service | Not used; separate stage | No |

The derivations and error bounds behind the formulas are documented in
[ARCHITECTURE.md](./ARCHITECTURE.md), together with the defaults and limitations of each mapping.

---

## 5 minutes: full control

Every symbol below is exported from the same package name.

```typescript
import { createKinetic, DI_TOKENS, DEFAULTS } from '@agentix-e/micro-kinetic';

const { container, rcaEngine, cuttingEngine, denoiseEngine } = createKinetic();

const faultGraph = rcaEngine.buildFaultGraph(callGraph, metrics);
const results = await rcaEngine.analyze(faultGraph, 3);
```

Or build the container yourself and register only what you need:

```typescript
import { Container, DI_TOKENS, registerTreeModule } from '@agentix-e/micro-kinetic';

const container = new Container();
registerTreeModule(container);
const engine = container.resolve(DI_TOKENS.RCA_ENGINE);

const faultGraph = engine.buildFaultGraph(callGraph, metrics);
const results = await engine.analyze(faultGraph, 3);
```

Swap any engine through its DI token; tokens live under the `Symbol.for('micro-kinetic:*')`
namespace. Full walkthroughs — including every scenario and its parameters — are in
[USER_GUIDE.md](./USER_GUIDE.md).

---

## Controlling the LLM

**The default path makes no network calls.** `analyze()`, `denoise()`, the CLI and every engine in
`createKinetic()` are deterministic and run offline.

LLM usage is a separate, explicit choice:

```typescript
import { LLMFaultClassifier, DEFAULT_LLM_CONFIG } from '@agentix-e/micro-kinetic';

// Reads DEEPSEEK_API_KEY from the environment at construction time unless a `client` is injected.
// Never pass a key in code or commit one to a repo.
const classifier = new LLMFaultClassifier({ /* optional overrides of DEFAULT_LLM_CONFIG */ });
```

- The classifier is constructed only if you construct it. Nothing in the pipeline instantiates it.
- Without an injected provider `client`, `LLMFaultClassifier` requires `DEEPSEEK_API_KEY` in the
  environment and throws a named error when it is absent. Passing your own `client` in the config
  bypasses the key lookup.
- The real call is `await classifier.classifyWithContext(metricSeries, context, priorHypotheses, logs?, traces?, topology?)`;
  the synchronous `classify()` returns an `UNKNOWN` placeholder (see [USER_GUIDE.md](./USER_GUIDE.md#11-llm-and-agent-integration)).
- Model-backed capability sits behind provider-agnostic interfaces (`IFaultClassifier`,
  chat/embedding transports in the AI layer), so swapping provider does not touch engine code.
- Every benchmark number in this README was produced with the LLM arm **off**.

---

## Package layout

One publishable package, one entry point, no subpath exports to memorize.

```
@agentix-e/micro-kinetic
├── .                → the only entry: everything below, re-exported
├── bin/cli.js       → `micro-kinetic` CLI (analyze · denoise · benchmark)
└── dist/            → ESM + CJS + declarations

Inside the source tree (import paths, not package entry points):
  src/kinetic/   scenario API (analyze, denoise, createKinetic) · DI assembly · CLI · pipeline
  src/core/      zero-dependency contracts: types, interfaces, DI tokens, exceptions
  src/tree/      TreePruner: cycle pruning, signal scoring and ranking
  src/cutting/   window segmentation, convergence check, chronic detectors
  src/noise/     coupling-sparsity alert denoising
  src/scaling/   BBGKY truncation and Boltzmann-Grad estimate
  src/wave/      cascade simulation
  src/causal/    causal direction providers and fusion orchestrators (opt-in library)
  src/ai/        provider-agnostic chat / embedding transports
  src/optimize/  weight search and ablation tools
  src/storage-*/ filesystem, browser and remote persistence
```

The split into domains is an internal boundary for maintenance. Users hold exactly one import path.
See [ARCHITECTURE.md](./ARCHITECTURE.md) for the dependency layers and invariants.

---

## Documentation

| Document | Contents |
| --- | --- |
| [USER_GUIDE.md](./USER_GUIDE.md) | Install, concepts, five scenarios, CLI, tuning, FAQ |
| [BENCHMARKS.md](./BENCHMARKS.md) | Full rankings, cohorts, provenance and how each number was measured |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Module map, default configuration, theory mapping, build toolchain |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Development setup, test and coverage rules, commit conventions |

Internal working documents (audits, iteration logs, pre-registrations) live in the companion
repository [AgentiX-E/micro-kinetic-ts-docs](https://github.com/AgentiX-E/micro-kinetic-ts-docs) and
are deliberately not shipped here.

---

## Dependencies

| Dependency | Role | Why it is here |
| --- | --- | --- |
| `numpy-ts` | Default math backend | Pure TypeScript + WASM numerical kernels |
| `ubique` | Linear algebra backend | Rust/WASM routines for spectral work |
| `decimal.js` | Arbitrary precision | Keeps decomposition error bounds exact |
| `simple-statistics` | Statistics | Small, audited statistical primitives |
| `commander` | CLI parsing | The `micro-kinetic` command surface |
| `onnxruntime-node` *(optional)* | Offline embedding fallback | Loaded only when an embedding backend requests it |

---

## License

MIT © AgentiX-E
