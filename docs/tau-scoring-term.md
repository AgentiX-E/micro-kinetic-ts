# τ propagation-support term on the scoring engine

> Iteration 495. Owner of `tauWeight` / `tauMs` on `TreePruner`.

## 1. Why this exists

Iterations 491–493 established two facts about the Deng-Yu `exp(-latency/τ)` shape:

1. it was implemented on `TreeRCAEngine` (`useTauDecay`), and
2. `TreeRCAEngine` is bound to `DI_TOKENS.ROOT_CAUSE_RANKER`, which no scoring path resolves —
   every published number comes from `TreePruner`.

Iteration 493 fenced that gap with `benchmarks/src/tau-wiring-audit.ts` and refused to credit the
scoring engine with a mechanism it never ran. Iteration 495 moves the shape onto the scoring engine
itself, behind an opt-in weight that ships off (`tauWeight = 0`), and measures the first paired A/B.

## 2. The term

For a candidate service `v` with scored anomaly `a(v)`, propagation weights `w(u→v)` from the
topology builder, and edge delay `d(u→v)`:

```
tauRaw(v) = a(v) × Σ_{u→v} a(u) × w(u→v) × exp(-d(u→v) / τ)

tauScore(v) = tauRaw(v) / max_x tauRaw(x)          (0 when the maximum is 0)
```

`finalScore(v) += tauWeight × tauScore(v)`

- `d(u→v)` is the **measured post-injection mean span duration** from the case's `edgeLatency`
  records when the pair has one, otherwise the call edge's static `p99Latency`.
- Repeated records for one pair keep the **largest** post-injection delay (the slowest observed
  propagation), matching the latency-rise term's maximum aggregation.
- `τ` is `tauMs` (default `1000`, the same constant `TreeRCAEngine` uses). An invalid `τ` is
  refused at construction and inside the pure function rather than emitting `NaN` into every score.
- A non-finite or negative measured record falls back to the static `p99Latency`; a non-finite or
  negative static latency is read as zero delay (no attenuation); a non-positive or non-finite edge
  weight contributes nothing.

The term is one candidate at a time: a node needs its **own** deviation (`a(v)`) and anomalous
callers **attenuated by propagation time**. A victim without its own deviation stays at zero, and a
source whose callers are healthy stays at zero. This mirrors the source-at-`t₀` plus propagation-`τ`
picture and matches the multi-lag propagation findings of LagRCA (FSE 2026 Industry Track
Distinguished Paper), which reports that over 80% of real faults propagate with multi-minute lags
and that upstream adjustment separates sources from amplified downstream victims.

## 3. Wiring and surface

- `TreePrunerOptions`: `tauWeight` (default `0`), `tauMs` (default `1000`).
- `RankingWeights`: optional `tauWeight`.
- `FaultPropagationGraph.tauScores`: absent at weight 0 (map is not built, so the shipped path is
  byte-identical by construction); populated when weight ≠ 0.
- Score breakdown: a `tau` row is appended to every candidate's terms at weight 0 with
  `cause: 'WEIGHT_ZERO'`; at weight > 0 its contribution is included once and `terms` still sum to
  `finalScore`.
- `describe().scoreTerms` lists the 21 terms including `tau`; drift guards read `pruner.ts` and
  fail if the built list disagrees.
- The optimizer mapping holds `tauWeight` and `tauMs` in `HELD_AT_ENGINE_DEFAULT` with reasons; the
  L2 weight search does not tune them this round.
- **FSE'26 dispatch surface, wired in iteration 496:** `parseFSE26Args(['--tau-weight', x])` sets the
  option (invalid/blank values fall back to the shipped 0), `buildFse26EngineOptions` forwards it into
  `TreePruner`, `buildFse26RunConfig` records it and the `Config:` line prints `tauWeight=` always
  (shipped 0 and the arm must be distinguishable). The workflow packs `tau_weight` inside the
  existing `ranking_knobs` input because the FSE'26 workflow declares 25/25 inputs; the
  `dispatch-surface-census` owns the row (`--tau-weight` / `tau_weight` / `tauWeight`). The RCAEval
  runner does not forward the weight: those cells carry no `traceEdgeLatency`, so it stays at the
  engine default of 0 there (recorded as an explicit exemption in `reported-config.ts`).
- No new package subpath or user concept is added.

## 4. Paired A/B — local FSE'26 RCABench 500-case subset

Same commit, same cache, same config (reproduces the reported `70.20% / 85.40% / 89.80%` baseline
exactly); only `tauWeight` differs. `τ = 1000 ms`; on this corpus the loader's edges carry no
per-edge latency rows, so `d` falls back to the static `p99Latency = 50` for every edge and the
decay factor is common across edges — this measures the anomaly-coupling part of the term, not a
varying per-edge latency attenuation.

| tauWeight | Top@1 | Top@3 | Top@5 | Δ Top@1 vs baseline | regressed fault types |
| --- | --- | --- | --- | --- | --- |
| 0 (shipped) | 70.20% (351/500) | 85.40% | 89.80% | — | 0 |
| 0.02 | 70.60% (353/500) | 85.40% | 89.60% | **+0.40 pp (+2 cases)** | **0** |
| 0.03 | 71.00% (355/500) | 85.00% | 89.40% | +0.80 pp (+4) | 1 (`hybrid` −4) |
| 0.05 | 72.20% (361/500) | 84.80% | 89.80% | +2.00 pp (+10) | 1 (`NetworkBandwidth` −1) |
| 0.10 | 72.20% (361/500) | 83.80% | 89.40% | +2.00 pp (+10) | 1 (`NetworkBandwidth` −1) |
| 0.15 | 71.20% (356/500) | 83.80% | 89.80% | +1.00 pp (+5) | several |
| 0.25 | 70.80% (354/500) | 84.00% | 90.00% | +0.60 pp (+3) | 5 types |
| 0.50 | 70.20% (351/500) | 83.80% | 90.40% | 0 | multiple |
| 1.00 | 69.40% (347/500) | 83.20% | 89.80% | −0.80 pp (−4) | several |

At `0.02`, the two gains are `NetworkCorrupt` +1 and `NetworkPartition` +1, with no fault-type
regression; Top@3 is unchanged and Top@5 loses one case. The dose-response is non-monotonic and
turns over past `0.05`. This is a **candidate**, not a default flip:

- the panel is a 500-case local subset of FSE'26 RCABench, not the published 1 422-case panel or
  the nine RCAEval cells;
- on this corpus there are no measured per-edge latencies, so the `exp(-d/τ)` variation itself is
  not yet exercised (it is live on `rcabench-latency-full`, which carries `edgeLatency`);
- the project's pre-registered rule requires zero-regression evidence on the full published panel
  before a default changes.

Therefore `tauWeight` stays **0**, and the next step is a full-panel paired dispatch (RCAEval nine
cells + RCABench 1 422 cases) at the candidate weights, with `edgedelay` variation present.

## 5. Verification

- New module `src/tree/pruning/tau-propagation.ts`: 100% statements / branches / functions / lines.
- Engine-level tests cover the weight-0 byte-identical path (`WEIGHT_ZERO`, omitted map), the
  non-zero contribution and terms-sum identity, `τ` monotonicity, and construction validation.
- `pnpm verify` green (counts in the commit message); coverage gates unchanged.
