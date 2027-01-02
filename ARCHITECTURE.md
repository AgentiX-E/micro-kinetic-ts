# Architecture

How the package is organized, what the default ranking actually computes, and what each analysis
module does — including which parts are enabled by default.

---

## 1. Design principles

### 1.1 Documentation states what the code does

The default root-cause ranking is a deterministic, multi-signal additive score whose coefficients
were selected by measured ablation on public benchmarks. Several modules are named after
constructs from kinetic theory; their mappings are design inspiration, and this document states
where each one is actually used, whether it is enabled by default, and what it contributes to
`finalScore`. No module claims a theorem-derived guarantee that the implementation does not compute.

### 1.2 Zero-dependency contract layer

Runtime code in `src/core` imports **no external npm packages**. It defines types, interfaces, DI
tokens, exceptions and invariants. Every concrete implementation lives in a domain directory and
depends inward on `core`.

### 1.3 Dependency injection

A small symbol-based container (`Container`) built on `Symbol.for('micro-kinetic:*')` tokens:

- Engines resolve collaborators through tokens, never through module-level singletons.
- Backends can be replaced at registration time.
- Tests use the real container and re-register a token only where a boundary requires it.

### 1.4 Numerical libraries

Math and statistics helpers are exposed through interfaces and registered in the container
(`MATRIX_OPS` → `NumpyTsMatrixOps`, `LINEAR_ALGEBRA` → `UbiqueLinearAlgebra`, `ARBITRARY_PRECISION`
→ `DecimalProvider`, `STATISTICS` → `StatisticsProvider`). Most engines use those providers; some
cutting modules import `numpy-ts` directly for numeric helpers.

### 1.5 One package, one entry

The publishable surface is a single package `@agentix-e/micro-kinetic` with a single export `.`.
Domain directories are internal module boundaries, not import paths for users.

---

## 2. The default ranking path — `TreePruner`

`analyze()`, `analyzeDetailed()` and the CLI resolve `DI_TOKENS.RCA_ENGINE`, which is registered as
`TreePruner`. `TreeRCAEngine` also exists and is registered under `ROOT_CAUSE_RANKER`, but it is
not the engine `analyze()` uses.

### 2.1 Graph construction (`buildFaultGraph`)

1. **Per-service anomaly scores** come from statistical features of each service's metrics:
   relative deviation from baseline plus trend, coefficient-of-variation and channel-breadth
   adjustments (shipped coefficients: trend `0.15`, CV `0.05`, breadth `0.05` with gate `0.8`,
   burst `0`). Guards filter idle, demand and non-informative series.
2. **Cycle enumeration**: all simple cycles up to `maxCycles = 10 000` are detected with Johnson's
   algorithm (`src/tree/graph/cycle-detector.ts`). Each cycle gets a contribution
   `w(C) = ∏ propagationWeight(e)`; `pruneEpsilon` (default `0.001`) classifies a cycle as
   `significant` for reporting, but **every** cycle is broken at its weakest edge when the fault
   tree is built.
3. **Collision aggregation** (`enableCollisionAggregation: true`): computes upstream energy per
   node and produces `collisionEnergy` / `collisionType`, which attach `collision_gain` evidence
   and a sub-type label. Its scoring term (`collisionWeight`) ships at `0`, so this computation
   does not change `finalScore`.
4. **Evidence maps** are built when the corresponding inputs exist: logs, restarts, trace
   activity, failed edges, per-edge latency, latency magnitude, error emission, pod state,
   dual-family membership, pool-dominant penalty, stability, and an optional corpus label prior.

### 2.2 Scoring (`performTreeRCA`)

```
finalScore(v) = log1p(selfAnomaly(v)) + Σ weight(term) × term(v)
```

Default weights (`DEFAULT_TREE_PRUNER_OPTIONS`) enabled today:

| Term | Weight | What it reads |
| --- | ---: | --- |
| `selfAnomalyLog1p` | 1 | Own metric anomaly |
| `log` | 1 | Post-injection error/log volume |
| `restart` | 1 | Restart across the injection boundary |
| `trace` | 1 | Trace-activity rise |
| `failedEdge` | 3 | Callee of failed calls |
| `lat` | 0.561495 | Per-edge latency rise |
| `emission` | 0.5 | Change in errors per request |
| `latencyMagnitude` | 0.2 | Own latency-rise magnitude |
| `dualFamily` | 0.25 | Internal and external channels both moved |
| `podState` | 8 | Pod-lifecycle corroboration |
| `stability` | 0.007352 | Stability tie-break |
| `pool` | −0.0679 | Pool-dominant metric penalty |
| `labelPrior` | 0.1 | Label prior from supplied incident history |

Enabled at weight 0 (disabled): `collision`, `topo`, `tau`, `source`, `temporal`, `rise`, `prism`,
`fanout`, `ingressAbort`, `logTransfer`, `filesystemRise`, `selfTime`, `victim`, `faultFree`.

Two relational passes (`containmentOrder`, `failureContainment`) can reorder the scored list when
their conditions are met; `topoDiscount` (default `1`, gate `1`, scope `external`) subtracts
anomaly a callee fully explains before scoring. Tie-breaking is deterministic by service id.

The bottom-up tree walk also computes `propagationDepth` and the display `confidence`. The
`finalScore` ordering itself is the flat additive formula above; check `result.terms` to see every
contribution and `sumScoreTerms(terms) === finalScore`.

### 2.3 Why the weights look like this

Weights were fitted and admitted per term through benchmark ablation. Internal audit notes in
[AgentiX-E/micro-kinetic-ts-docs](https://github.com/AgentiX-E/micro-kinetic-ts-docs) record, for
example, that the `collision` term is `WEIGHT_ZERO` on all 19 084 term instances of the RCAEval
run, and that on that corpus the live ranking is dominated by the self-anomaly term. This is why
the default ranking is described as a calibrated multi-signal scorer rather than as a derivation.

---

## 3. Analysis modules: what each computes

Module names are labels borrowed from kinetic theory; no module implements a theorem from physics.
This section states what each one computes, whether it is enabled by default, and what it
contributes to `finalScore`.

![What ships by default in each module](./assets/theory-to-engineering.png)

### 3.1 Collision tree → cycle pruning (`src/tree`)

```
w(C) = ∏ propagationWeight(e)          cycle contribution
Build: Johnson cycle enumeration → remove the weakest edge of each cycle → DAG
Report: ε_k = 1 − α^k at propagation depth k (used by confidence, not order)
```

- `JohnsonCycleDetector` enumerates simple cycles; `TreePruner` removes the weakest edge from
  every detected cycle.
- `CollisionContributionAnalyzer` computes cycle contributions and significance metadata.
- `collision-aggregator.ts` computes the Q(f,f)-style energy that labels nodes and evidence rows;
  its score term ships disabled (`collisionWeight = 0`).
- `TreeRCAEngine` (`src/tree/rca`) is a separate bottom-up ranker behind `ROOT_CAUSE_RANKER`; the
  default path does not use it.

**Default role:** graph preprocessing on; collision-energy scoring off.

### 3.2 Cutting → chronic degradation segments (`src/cutting`)

```
ε_j = C·r_j·δ_j²/2  (linear)   ε_j = C·r_j·(e^{λδ} − λδ − 1)/λ²  (exponential)
ε_j = C·r_j·δ^α/(α(α−1))  (power law)
```

- `AdaptiveWindowCutter.segment` partitions a series into windows (default
  `maxWindows: 100`, `minWindowDurationMs: 60 000`, `adaptive: true`) and refines windows whose
  local bound changes sharply.
- `InductionProver.prove` checks base and step conditions over the bounds and returns proof steps
  plus a convergence verdict.

**Default role:** stage 2 of `chronic` and `full` scenarios only; sets `chronicDetected`; does
not change `rootCauses`.

### 3.3 Stosszahlansatz → alert denoising (`src/noise`)

- `CouplingSparsityAnalyzer` builds an `N×N` coupling matrix from alert-series mutual
  information and reports sparsity `S = 1 − ‖C‖₀/N²`. Defaults: `minSystemSize: 20`,
  `sparsityThreshold: 0.7`. `satisfiesStosszahlansatz` is true when `N ≥ 20` and `S ≥ 0.7`.
- `IndependenceChecker.testIndependence` computes the empirical decomposition error
  `sup|P(a,b) − P(a)P(b)|` and runs a statistical independence test; independent when the error is
  below `maxDecompositionError` (0.05), coupling is low, and the test does not reject independence.
  `K/N` is the motivating bound; the implementation reports the empirical error, not a computed
  `K/N` guarantee.
- `StossDenoiser.denoise` groups alerts into time windows, tests service pairs, and classifies
  alerts as true, coincidental or grouped. `checkIndependence(group, coupling)` returns the
  pairwise-aggregated verdict for an `AlertGroup` (independent only if every pair is).

**Default role:** stage 3 of `alert-storm` and `full` scenarios, and the `denoise()` API; does not
change `rootCauses`.

### 3.4 BBGKY hierarchy → correlation truncation (`src/scaling`)

- `computeBBGKYHierarchy` builds a hierarchy up to `maxOrder` (default `5`).
- `truncateHierarchy` truncates at the first order where `E_k / E_{k-1} < η`
  (`DEFAULT_BBGKY_TRUNCATION_ETA = 0.01`).

**Default role:** used by `SCALING_ANALYZER` in the `full` scenario; does not change `rootCauses`.

### 3.5 Boltzmann-Grad limit → fleet scaling (`src/scaling`)

- `BoltzmannGradAnalyzer.estimateFaultProbability(N, d)` returns `impactDensity = N·d²`,
  first- and second-order corrections, an asymptotic probability, and a regime:
  `dilute` (`Nd² < 0.1`), `transition` (`0.1 ≤ Nd² ≤ 0.5`), `dense` (`Nd² > 0.5`);
  `inBoltzmannGradRegime` is true for `0.05 ≤ Nd² ≤ 2.0`.
- The `full` pipeline calls it with `d = 0.1`.

**Default role:** stage 4 of `full`; output only.

### 3.6 Wave kinetic equation → cascade simulation (`src/wave`)

```
I(s, t+Δt) = I(s, t) + Δt·Σ T(s,s',s'')[I(s')I(s'') − I(s)(I(s')+I(s''))] − γI(s, t)
```

- `WaveCascadeModel.simulateCascade(source, graph, params)` takes
  `{ couplingStrength, propagationSpeed, decayTimeConstant, cascadeThreshold, timeHorizon }` and
  returns intensity trajectories, peak intensity, propagation distance, time to peak and
  dissipation time.
- `PropagationSimulator` and `CorrelationDecay` are registered separately (`CASCADE_SIMULATOR`,
  `CORRELATION_DECAY_ESTIMATOR`).

**Default role:** stage 5 of `full` (from the top-ranked service); output only.

### 3.7 Causal direction fusion (`src/causal`)

Providers (`GrangerCausalityProvider`, `LogTimingProvider`, `StaticDirectionProvider`,
`StaticTopologyProvider`, `TraceTimingProvider`) and orchestrators (`CausalDirectionFusion`,
`TopologyFusion`) form an opt-in library. They are exported from the root entry and are **not**
invoked by `analyze()` or the pipeline.

### 3.8 Status summary

| Module | Used in default ranking? | Runs in `full` pipeline? | Exercised by benchmark runs? |
| --- | --- | --- | --- |
| Cycle pruning (`src/tree`) | Yes — graph preprocessing | Yes (stage 1) | Yes |
| Collision-energy term | No — weight 0 | n/a | No (term disabled) |
| Cutting (`src/cutting`) | No | Yes (stage 2) | No |
| Denoising (`src/noise`) | No | Yes (stage 3) | No |
| Scaling (`src/scaling`) | No | Yes (stage 4) | No |
| Wave (`src/wave`) | No | Yes (stage 5) | No |
| Causal fusion (`src/causal`) | No | No | No |

---

## 4. DI architecture

`createDefaultContainer()` registers:

| Token | Implementation |
| --- | --- |
| `MATRIX_OPS` | `NumpyTsMatrixOps` |
| `LINEAR_ALGEBRA` | `UbiqueLinearAlgebra` |
| `STATISTICS` | `StatisticsProvider` |
| `ARBITRARY_PRECISION` | `DecimalProvider` |
| `RCA_ENGINE` | `TreePruner` |
| `ROOT_CAUSE_RANKER` | `TreeRCAEngine` |
| `CUTTING_ENGINE` | `AdaptiveWindowCutter` |
| `CONVERGENCE_PROVER` | `InductionProver` |
| `INDEPENDENCE_CHECKER` | `IndependenceChecker` |
| `DENOISE_ENGINE` | `StossDenoiser` |
| `HIERARCHY_TRUNCATOR` | `HierarchyTruncator` |
| `SCALING_ANALYZER` | `BoltzmannGradAnalyzer` |
| `WAVE_PROPAGATION_MODEL` | `WaveCascadeModel` |
| `CASCADE_SIMULATOR` | `PropagationSimulator` |
| `CORRELATION_DECAY_ESTIMATOR` | `CorrelationDecay` |

`registerTreeModule`, `registerCuttingFactories`, `registerNoiseFactories`,
`registerScalingFactories` and `registerWaveFactories` register a domain's tokens into an empty
container. `createKinetic()` builds the default container and resolves `RCA_ENGINE`,
`CUTTING_ENGINE` and `DENOISE_ENGINE` together with it.

---

## 5. Pipeline data flow

```
ServiceCallGraph + MetricMap (+ optional AlertRecord[])
        │
        ▼
  validate + adapt (contract.ts / input.ts)  → named errors or structured degradation
        │
        ▼
  1. Tree RCA        buildFaultGraph → cycle pruning → multi-signal scoring  → rootCauses
        │
        ▼
  2. Chronic         segmentation → local bounds → convergence check        → chronicDetected
        │
        ▼
  3. Denoising       coupling matrix → independence test → classification   → denoiseResult
        │            (observed alerts, or alerts derived from metric anomalies)
        ▼
  4. Scaling         BBGKY truncation → Boltzmann-Grad estimate             → scalingResult
        │
        ▼
  5. Wave            cascade simulation from the top-ranked service         → cascadeResult
        │
        ▼
  RCAPipelineResult { rootCauses, stages, totalDurationMs, … }
```

Only stage 1 produces `rootCauses`. Stages 2–5 read the input (and, for stage 5, the stage-1 head)
and write their own fields; they never feed back into the ranking. `analyze()` returns
`rootCauses` only, while its default `scenario: 'full'` still executes all five stages; use
`scenario: 'acute'` to run stage 1 alone.

Scenario presets:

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
│                   scoring contract · classifiers · benchmark runners
├── core/           contracts: types, interfaces, DI, exceptions, anomaly primitives, storage ports
├── tree/           graph · pruning · rca · causal helpers · math · di · audit
├── cutting/        segmentation · convergence · chronic · di
├── noise/          stoss · math · di
├── scaling/        bbgky · boltzmann-grad · di
├── wave/           cascade · correlation-decay · di
├── causal/         direction providers · orchestrators · types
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
| `benchmarks/` | Benchmark harnesses, loaders, published-config checks |
| `integration-tests/` | Tests that need live endpoints or external datasets |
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
| Publishing | npm Trusted Publishing (OIDC) in `release.yml` | No long-lived token in repository secrets |

`build.mjs` asserts after bundling that every condition in `exports` resolves to a file that
exists, and fails the build otherwise.

---

## 8. Versioning

```
MAJOR.MINOR.PATCH

MAJOR  contract change in src/core types or public entry surface
MINOR  new engine, new capability, additive export
PATCH  bug fix, performance, documentation
```

Current line: **1.x** (manifest version `1.0.0`). One package, one version.

---

## 9. Verification posture and scope of claims

- Coverage gate: statements, branches, functions and lines each ≥ 95 % in one run over
  `src/**`; no skipped tests, no `continue-on-error`.
- Deterministic scoring contract: `finalScore` and its `terms` are verified so a ranking can be
  traced to the terms that produced it.
- Benchmark numbers on [BENCHMARKS.md](./BENCHMARKS.md) measure the default `TreePruner` ranking
  configuration. They do not run stages 2–5, the causal fusion library or any LLM path.
- Internal audit notes live in
  [AgentiX-E/micro-kinetic-ts-docs](https://github.com/AgentiX-E/micro-kinetic-ts-docs), not in
  this repository.
