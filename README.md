# @agentix-e/micro-kinetic

**Root cause analysis for microservices, derived from kinetic theory instead of heuristics.**

One package. One entry point. One import. No LLM, no API key, no tokens, no per-case cost — and it
ranks the root cause of a fault in under a second.

[![npm](https://img.shields.io/npm/v/@agentix-e/micro-kinetic?label=%40agentix-e%2Fmicro-kinetic)](https://www.npmjs.com/package/@agentix-e/micro-kinetic)
[![node](https://img.shields.io/badge/node-%E2%89%A522.19-3c873a)](https://nodejs.org)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

---

## Install

```bash
pnpm add @agentix-e/micro-kinetic
```

Everything ships in this one package: the RCA engine, the chronic-fault detector, alert denoising,
scaling analysis, propagation modeling, the CLI, and the TypeScript types. You never have to decide
which sub-package to import or which peer dependency to install.

Requires **Node.js ≥ 22.19**.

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

---

## What you get

| Capability | What it does | Entry point |
| --- | --- | --- |
| **Acute RCA** | Collision-tree pruning turns an NP-hard cyclic fault graph into a polynomial tree ranking | `analyze()` / `TreeRCAEngine` |
| **Chronic detection** | Adaptive segmentation + induction proof converges on memory leaks and pool exhaustion hours before OOM | `cuttingEngine` |
| **Alert denoising** | Stosszahlansatz decides when simultaneous alerts are coincidence, with an error bound instead of a magic threshold | `denoise()` |
| **Fleet scaling** | BBGKY truncation + Boltzmann-Grad limit estimate failure probability as the fleet grows | `scalingAnalyzer` |
| **Propagation forecast** | Wave kinetic equation predicts how far and how fast an alert cascade travels | `waveModel` |
| **Causal direction** | Direction fusion combines timing, topology and evidence to orient each edge | `causal` providers |

All of it is deterministic. The LLM path is **opt-in** (see [Controlling the LLM](#controlling-the-llm)).

---

## Measured, not asserted

| Benchmark | Cases | Top@1 | Top@3 | Top@5 | Cost per case |
| --- | ---: | ---: | ---: | ---: | ---: |
| **RCAEval** (9 subsets, golden) | 735 | **97.82 %** (719) | — | — | $0.00 · 0 tokens |
| **FSE'26 / RCABench panel** | 1 422 | **98.38 %** (1 399) | 99.02 % (1 408) | 99.51 % (1 415) | $0.00 · 0 tokens |
| **RCABench agent panel** | 500 | **97.00 %** (485) | 98.00 % (490) | 98.80 % (494) | $0.00 · 0 tokens |

![Accuracy across three benchmark suites](./assets/benchmark-accuracy.png)

The comparison that matters is not only accuracy but what it costs to get it. On the same 500-case
panel, the strongest published LLM agent reaches 90.0 % while spending 1 465 k tokens and $4.64 per
case; Micro-Kinetic reaches 97.0 % with zero model calls.

![Accuracy versus cost on the RCABench agent panel](./assets/rcabench-accuracy-vs-cost.png)

A masonry of rankings, datasets, cohorts and provenance lives in [BENCHMARKS.md](./BENCHMARKS.md).
Numbers are never compared across cohorts: a 500-case panel and a 1 422-case panel are different
questions.

---

## Why kinetic theory

In 2026, Yu Deng was awarded the Fields Medal for proving that the Boltzmann equation follows
rigorously from Newton's equations for interacting particles — Hilbert's sixth problem. The work is a
bridge from micro to macro. Microservice root cause analysis is the same bridge: from one slow
dependency to a cluster-wide incident.

![From theory to engineering](./assets/theory-to-engineering.png)

| Kinetic tool | Engineering use |
| --- | --- |
| **Collision tree** | Cyclic fault graphs collapse to a tree with bounded cycle contribution; RCA becomes polynomial |
| **Cutting algorithm** | Long degradation windows split into segments, each with a local error bound and an induction proof of convergence time |
| **Stosszahlansatz** | Factorization bound `≤ K/N` gives a principled criterion for when alerts are coincidental |
| **BBGKY hierarchy** | Truncate the k-service correlation tower where `E_k / E_{k-1} < η` |
| **Boltzmann-Grad limit** | Predict failure probability as service count grows with bounded blast radius |
| **Wave kinetic equation** | Discrete kinetic transport for cascade speed, peak intensity and dissipation time |

The derivations, error bounds and constants behind each mapping are documented in
[ARCHITECTURE.md](./ARCHITECTURE.md).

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
import { LLMFaultClassifier } from '@agentix-e/micro-kinetic';

// Reads DEEPSEEK_API_KEY from the environment. Never pass a key in code or commit one to a repo.
const classifier = new LLMFaultClassifier({ /* optional: endpoint, model, timeout */ });
```

- The classifier is constructed only if you construct it. Nothing in the pipeline instantiates it.
- `LLMFaultClassifier` requires `DEEPSEEK_API_KEY` in the environment and fails with a clear message
  when it is absent.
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
  src/tree/      collision-tree RCA and cycle pruning
  src/cutting/   adaptive segmentation, convergence proof, chronic detectors
  src/noise/     Stosszahlansatz denoising
  src/scaling/   BBGKY hierarchy and Boltzmann-Grad analysis
  src/wave/      wave kinetic cascade simulation
  src/causal/    causal direction providers and orchestrators
  src/ai/        provider-agnostic chat / embedding transports
  src/optimize/  weight search and ablation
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
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Theory mapping, DI architecture, backend layers, build toolchain |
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
