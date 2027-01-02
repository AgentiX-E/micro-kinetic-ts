# Architecture

How a Fields Medal result in kinetic theory becomes a root-cause engine — and how the package is
organized so the mapping stays checkable.

---

## 1. Design principles

### 1.1 Mathematical strictness first

Every algorithm implements a named construct from the kinetic-theory literature and carries its
error bound in the type system and in the result. When a heuristic would be simpler, the heuristic
is not silently used: either a bound exists and is reported, or the behaviour is labelled
statistical.

### 1.2 Zero-dependency contract layer

`src/core` imports **no external npm packages**. It defines only types, interfaces, DI tokens,
exceptions and invariants. Every concrete implementation lives in a domain directory and depends
inward on `core`. This is what makes the backends swappable and the package testable without
network or disk.

### 1.3 Dependency injection

A small symbol-based container (`Container`) built on `Symbol.for('micro-kinetic:*')` tokens:

- Engines resolve their collaborators through tokens, never through module-level singletons.
- Math and stats backends are replaceable at runtime.
- Tests inject doubles by re-registering a token; production never mocks.

### 1.4 Progressive precision

The same interfaces support three numerical backends:

- `numpy-ts` — default; TypeScript + WASM kernels.
- `ubique` — Rust/WASM linear algebra for spectral and determinant-heavy work.
- `decimal.js` — arbitrary precision for decomposition error accounting.

Selection is part of container wiring, not part of engine code.

### 1.5 One package, one entry

The publishable surface is a single package `@agentix-e/micro-kinetic` with a single export `.`.
Domain directories are internal module boundaries, not import paths for users. A user cannot be
broken by an internal reorganization, and cannot be asked to choose between fourteen entry points
before knowing what any of them does.

---

## 2. The six mappings

### 2.1 Collision tree → fault propagation tree pruning

```
Kinetic:  particle collision histories form a tree; closed collision loops contribute → 0 in the dilute limit
Mapped:   service call graph → fault propagation graph; cycle weight w(C) = ∏ p(e) → 0 at low load
Algorithm Johnson cycle detection → prune cycles with w(C) < ε → polynomial tree RCA
Bound:    ε_k = 1 − α^k at propagation depth k
```

| Component | Role |
| --- | --- |
| `JohnsonCycleDetector` | Enumerate cycles, `O((V+E)·C)` |
| `CollisionContributionAnalyzer` | Cycle weight `w(C) = ∏ propagationWeight(e)` |
| `TreePruner` | Break cycles below `pruneEpsilon`, always at the weakest edge |
| `TreeRCAEngine` | Bottom-up anomaly accumulation, Top-K ranking |

### 2.2 Cutting algorithm → chronic degradation segments

```
Kinetic:  [0, T] → N segments → local energy estimate per segment → induction over H-theorem convergence
Mapped:   72 h time series → N short windows → ε_j bound → convergence time upper bound T_conv
Uses:     memory leaks, connection-pool exhaustion, skewed partitions
```

| Component | Role |
| --- | --- |
| `AdaptiveWindowCutter` | `ε_j = r_j · δ_j² / 2`, refine windows whose bound moves sharply |
| `InductionProver` | Base step → inductive step → `Σ ε_j < ε_global ⇒ T_conv` |
| Chronic detectors | Linear growth (`r = Δmem/Δt`, `T_OOM`), saturation curves, power-law concentration |

### 2.3 Stosszahlansatz → alert denoising

```
Kinetic:  in large, sparsely coupled systems the joint distribution factorizes up to O(1/N)
Mapped:   N ≥ 20 and S = 1 − ‖C‖₀/N² > τ ⇒ sup|P(a,b) − P(a)P(b)| ≤ K/N
Result:   most simultaneous alerts are coincidental → safe to rank down
```

| Component | Role |
| --- | --- |
| `CouplingSparsityAnalyzer` | Build the `N×N` coupling matrix and its sparsity `S` |
| `IndependenceChecker` | Test factorization per alert group |
| `StossDenoiser` | Split into `trueAlarms`, `coincidentalAlarms`, `groupedAlarms` |

The `CouplingSparsityMatrix` records `serviceIds` as the single source of truth for row/column
indexing — consumers never derive indices by sorting or hashing.

### 2.4 BBGKY hierarchy → k-service correlation truncation

```
Kinetic:  distribution tower f₁, f₂, …, f_k; truncate when E_k / E_{k-1} < η
Mapped:   f₁ = single-service failure, f₂ = pairwise propagation, …; default η = 0.01
```

`computeBBGKYHierarchy({ maxOrder, truncationEta })`, then `truncateHierarchy(hierarchy, eta)`.

### 2.5 Boltzmann-Grad limit → fleet scaling

```
Kinetic:  N → ∞, d → 0, N·d² constant
Mapped:   N services, d blast radius (shrunk by breakers/limits), N·d² fault density
Result:   P_fault(N) = P₀ + A/N + B/N² + O(1/N³); regime ∈ {dilute, transition, dense}
```

### 2.6 Wave kinetic equation → cascade propagation

```
Kinetic:  ∂_t n(k) = ∫ T(k, k₁, k₂) [n₁n₂ − n_k(n₁ + n₂)] dk₁dk₂
Mapped:   I(s, t+Δt) = I(s, t) + Δt Σ T(s, s', s'') [I(s')I(s'') − I(s)(I(s')+I(s''))] − γ I(s, t)
Decay:    C(t) = C₀ · exp(−t/τ), τ = 1 / spectralGap
```

---

## 3. DI architecture

```
                         createDefaultContainer()
                                   │
        ┌──────────┬──────────┬────┴─────┬──────────┐
        ▼          ▼          ▼          ▼          ▼
      tree      cutting     noise     scaling     wave
   RCA_ENGINE  CUTTING_  DENOISE_  SCALING_  WAVE_PROP-
              ENGINE     ENGINE    ANALYZER  AGATION_MODEL
        │          │          │          │          │
        └──────────┴────┬─────┴──────────┴──────────┘
                        ▼
                   src/core
        types · interfaces · tokens · exceptions
                  (zero dependencies)
```

- `registerTreeModule(container)` registers the RCA engine and ranker.
- `registerCuttingFactories`, `registerNoiseFactories`, `registerScalingFactories`,
  `registerWaveFactories` register their respective engines and helpers.
- `createKinetic()` registers everything, then resolves `rcaEngine`, `cuttingEngine` and
  `denoiseEngine` and returns them with the container.
- `analyze()` and `denoise()` are thin wrappers over the same container wiring, so the one-call
  path and the DI path cannot disagree; tests assert identical rankings for identical input.

---

## 4. Numerical backends

```
application     IRCAEngine · IDenoiseEngine · ICuttingEngine · IScalingAnalyzer · IWavePropagationModel
                      │
interfaces      IMatrixOps · IStatistics · ILinearAlgebra
                      │
                 ┌────┴──────────────┬────────────────┐
                 ▼                   ▼                ▼
          numpy-ts backend     ubique backend    decimal.js provider
          default kernels      Rust/WASM LAPACK   arbitrary precision
```

No engine imports a numerical library directly. Replacing a backend is a container registration.

---

## 5. Pipeline data flow

```
ServiceCallGraph + MetricMap (+ optional AlertRecord[])
        │
        ▼
  validate + adapt (contract.ts / input.ts)  → named errors or structured degradation
        │
        ▼
  1. Tree RCA        cycle detection → weight pruning → tree ranking           → rootCauses
        │
        ▼
  2. Chronic         adaptive segmentation → local bounds → induction proof   → chronicDetected
        │
        ▼
  3. Denoising       coupling matrix → Stosszahlansatz split                   → denoiseResult
        │            (observed alerts, or alerts derived from metric anomalies)
        ▼
  4. Scaling         BBGKY truncation → Boltzmann-Grad estimate               → scalingResult
        │
        ▼
  5. Wave            cascade simulation from the top-ranked service            → cascadeResult
        │
        ▼
  RCAPipelineResult { rootCauses, stages, totalDurationMs, … }
```

Scenario presets enable subsets of stages:

| Scenario | Stages |
| --- | --- |
| `acute` | 1 |
| `chronic` | 1–2 |
| `alert-storm` | 1, 3 |
| `full` | 1–5 |

Degenerate input (no nodes, no edges, empty metrics) does not throw: the pipeline returns a result
with `rootCauses: []` and a `degraded` record holding the reason code.

---

## 6. Source organization

```
src/
├── kinetic/        scenario API (analyze, analyzeDetailed, denoise, createKinetic)
│                   DI assembly · CLI · pipeline · input adapters · contract ·
│                   scoring contract · classifiers · benchmarks
├── core/           zero-dependency contracts
│   ├── types/      graph, metrics, faults, alerts, coupling, time-series, storage
│   ├── interfaces/ engine and backend interfaces
│   ├── di/         tokens, Container, registry, defaults
│   ├── exceptions/ error families
│   ├── anomaly/    shared anomaly primitives
│   ├── storage/    persistence ports
│   └── utils/      invariants, statistics helpers
├── tree/           graph · pruning · rca · math · di · audit
├── cutting/        segmentation · convergence · chronic · di
├── noise/          stoss · math · di
├── scaling/        bbgky · boltzmann-grad · di
├── wave/           cascade · correlation-decay · di
├── causal/         providers · orchestrators · types
├── ai/             interfaces · providers · chat transport · agent helpers
├── optimize/       coordinate descent · Gaussian process · evolutionary search · LLM advisor
├── storage-fs/     filesystem persistence
├── storage-browser/browser persistence
└── storage-remote/ remote persistence
```

Other top-level directories:

| Path | Purpose |
| --- | --- |
| `bin/` | CLI entry (`micro-kinetic`) |
| `benchmarks/` | Measured benchmark harnesses, loaders and leaderboard data |
| `integration-tests/` | Tests that require live endpoints or external datasets |
| `scripts/` | Build-time and release checks (`package-shape.ts`, contract check) |
| `assets/` | Figures used by documentation |
| `build.mjs` | Single-entry build with export-map self-check |

---

## 7. Build and toolchain

| Tool | Choice | Reason |
| --- | --- | --- |
| Package manager | pnpm 9.15 (from `packageManager`) | One package, no workspace protocol |
| Language | TypeScript 5.7 strict, NodeNext | Exact ESM/CJS parity |
| Bundler | tsup | One pass emits ESM, CJS and both declaration flavours |
| Tests | Vitest 4 with v8 coverage | Inline projects per domain, one gate |
| Lint / format | oxlint + Prettier | Fast lint, enforced format |
| Release shape | `publint` + `@arethetypeswrong/cli` | Static and packed-artifact checks |
| CI | GitHub Actions | verify → coverage → build → integration → benchmark |
| Publishing | npm Trusted Publishing (OIDC) | No long-lived token in repository secrets |

`build.mjs` asserts after bundling that every condition in `exports` resolves to a file that
exists, and fails the build otherwise. A green build therefore implies a resolvable export map.

---

## 8. Versioning

```
MAJOR.MINOR.PATCH

MAJOR  contract change in src/core types or public entry surface
MINOR  new engine, new capability, additive export
PATCH  bug fix, performance, documentation
```

One package, one version, one changelog — no linked version groups.

---

## 9. Verification posture

- Coverage gate: statements, branches, functions and lines each ≥ 95 % in a single run over
  `src/**`; no skipped tests, no `continue-on-error`.
- Deterministic scoring contract: the ranking arithmetic is versioned and verified, so a benchmark
  number can be traced to the terms that produced it.
- Benchmarks are measured through the same loaders and engine entry points a user would call; a
  result the harness cannot produce is reported as a failure, never synthesised.
- Internal working notes (audits, iteration logs, pre-registrations) live in
  [AgentiX-E/micro-kinetic-ts-docs](https://github.com/AgentiX-E/micro-kinetic-ts-docs), not in this
  repository.
