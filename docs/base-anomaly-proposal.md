# The relaxed-rank base anomaly — a pre-registered non-monotone proposal (iteration 569)

Iteration 569. Pre-registered in `docs-repository:PREREGISTRATION_569.md` before this module was
written. No engine change, no `src/` change, no weight, gate or default changed; engine digest
`95dee7f767b7`; cost **¥0.00** (offline; no model, embedding or network call). Iteration 570 is
the screen, gated by an identity baseline; iteration 571 enrols only if the pre-registered bar
clears.

## 1. The question

Five deterministic axes over the recorded candidate posterior are closed on the 22 FSE'26 misses:
term reweighting (§508 and §520 — 40 arms plus a 2-miss Farkas certificate), candidate pool and
selector (§525 — truth absent 0, `ranked` equals the pool prefix five on 1 422/1 422),
measurement (§525 — 11/11 coverage-out accepted services measured), and four admission gates
(§521–§524 — 0 clearing at the 0.902439 bar). A monotone transform of the **final** score cannot
reorder a vector, and a non-negative linear reweighting of the recorded terms cannot clear the
Farkas conflict. What remains is a change to the **base anomaly function itself** — the function
of the candidate's rank-normalised own anomaly that the base term pays.

## 2. The proposal

The engine's base term is `selfAnomalyWeight × log1p(s(v))` with `selfAnomalyWeight = 1` and
`s(v)` the rank-normalised own anomaly (`rankNormalizeScores`: the average 0-index rank divided
by `n − 1`, in `[0, 1]`; the top candidate is `1`). The proposal replaces only that function:

```
g(s) = log1p(s) − λ · max(0, s − θ)^2,    θ = 1/2,  λ = 1
```

In a recorded artifact, where the base term's value is `v = log1p(s)`, the same function reads
`g(expm1(v)) = v − max(0, expm1(v) − 1/2)^2`.

| property | value |
|---|---|
| `g(0)` | `0` |
| `g(1/2)` | `log(3/2) ≈ 0.4054651081081644` |
| seam continuity | `C¹`: value `log(3/2)`, derivative `2/3` from both sides |
| derivative above the seam | `g'(s) = 1/(1 + s) − 2(s − 1/2)`, `g'(1) = −1/2` |
| stationary share | `s* = (√17 − 1)/4 ≈ 0.7807764064044151` |
| peak value | `g(s*) ≈ 0.498214062183569` |
| `g(1)` | `log 2 − 1/4 ≈ 0.4431471805599453` |
| shape | strictly increasing on `[0, s*]`, strictly decreasing on `[s*, 1]` (non-monotone) |

**Why this shape.** The rank-normalised share is a uniform rank order, not a measured magnitude;
the segment above the midpoint is the part whose ordering is fixed by rank position alone. The
quadratic excess is the smallest `C¹` departure from `log1p` at the seam (zero value and zero slope
there), and unit slope states that each unit of share past the midpoint cancels one unit of its
linear credit. The resulting hump is the shape the engine already gives a transient collision
source (`collisionShape`: a level that returns), here applied to the base anomaly itself. θ and λ
are domain constants fixed in the pre-registration, **not fitted** on the 1 422-case panel.

## 3. Constants and calibration

- θ = 1/2: the midpoint of the rank-share domain.
- λ = 1: unit relaxation slope.
- No parameter is calibrated on the panel; no grid is swept in 569.
- If the proposal ever enrols (iteration 571), the golden nine RCAEval cells on 735 cases are the
  second population, with the pre-registered golden guard `≥ 719` and no cell below baseline.

## 4. Hypotheses and decision rule

- **H1** (implementation identity) — the module agrees with `log1p` on `[0, 1/2]`, with
  `log1p(s) − (s − 1/2)^2` on `(1/2, 1]`, is `C¹` at the seam, has one interior stationary point
  `s*` with `g(s*) > g(1) > g(1/2)`, and agrees with the recorded-value form `v − max(0, expm1(v) −
  1/2)^2` over `v ∈ [0, log 2]`.
- **H2** (identity replay baseline, iteration 570) — an identity arm through the same replay
  pipeline reproduces the published order **1 400 / 1 409 / 1 416** exactly before any proposal
  reading is admissible. If it does not, the replay is an instrument failure and the screen is
  refused.
- **H3** (panel screen, iteration 570) — the proposal clears iff all of: Top@1 ≥ 1 401; no
  fault-type cell loses Top@1 against the baseline; Top@3 ≥ 1 409; Top@5 ≥ 1 416.
- **H4** (golden guard, applies only if H3 clears) — the RCAEval golden 735 must read ≥ 719 with no
  cell below baseline; any regression reverts the proposal.

**Decision rule.** 569 changes no engine behavior and screens nothing. 570 replays the proposal
with its identity gate; if H2–H3 fail, the relaxed-rank base-anomaly axis is **closed** on the
FSE'26 panel, recorded as refused, with no parameter refit and no follow-up shape screened on the
same misses. If H3 clears, 571 enrols it under H4 with `pnpm verify`, the golden benchmark and the
FSE'26 workflow.

## 5. Implementation and verification

- `benchmarks/src/base-anomaly-proposal.ts` — constants `RELAXATION_ONSET = 1/2`,
  `RELAXATION_SLOPE = 1`, `RELAXED_RANK_VERSION = 'relaxed-rank-v1'`; pure functions
  `relaxedRankAnomaly(share)`, `relaxedSelfTerm(recordedValue)`, `relaxedRankPeak()`; explicit
  `RangeError` validation of the share (`[0, 1]`, finite) and the recorded self term
  (`[0, log 2]`, finite).
- `benchmarks/__tests__/base-anomaly-proposal.test.ts` — 8 unit tests, **100 % statements / 100 %
  branches / 100 % functions / 100 % lines** (v8, no mocks): value below/above the seam, `C¹` seam
  check by finite difference, unimodality at the analytic peak, strict
  `g(s*) > g(1) > g(1/2)`, the recorded-value mapping including `v = log 2`, and every rejection.
- `benchmarks/vitest.config.ts` — allow-list entry.
- `docs/base-anomaly-proposal.md` (this file) and register entry `§526`.
- `pnpm verify` green (Prettier, oxlint, typecheck, vitest, scoring-contract digest
  byte-identical); no `src/` change; engine digest stays `95dee7f767b7`; cost **¥0.00**.

```
pnpm exec vitest run --config benchmarks/vitest.config.ts \
  --coverage --coverage.include='src/base-anomaly-proposal.ts' \
  __tests__/base-anomaly-proposal.test.ts
```

## 6. Pilot disclosure

Before this pre-registration was written, two facts from exploration were recorded in it:

1. **The terms-only order is not the published order.** Ordering the recorded candidates by the
   recorded term sum alone reproduces **1 357 / 1 422** Top@1 (the sum ordering) and the
   label-prior-removed silent head predicts 1 362; the published 1 400 reflects the engine's
   post-processing after the term sum (emission jurisdiction, the label-prior tail head pin, the
   failed-edge partition, callee promotion). 570 therefore requires H2's identity baseline through
   the engine's own ordering path; the terms-only proxy is not the screen.
2. **Shape families seen in the pilot (terms-only ordering; context, not a reading).** Linear
   reweighting of the recorded base value, power transforms, plateau clips, reflected tent, hinge
   linear/quadratic penalties and step-downs all moved the terms-only Top@1 by at most ±3 from
   1 357. No family was adopted from the pilot; the pre-registered formula is fixed by the geometry
   in §2 and the terms-only proxy is explicitly not the 570 screen.

## 7. Follow-up — the screen ran in iteration 570 and the axis is closed

**Refused.** On the 1 422-case FSE'26 panel through the engine's own ranking path, the identity arm
reproduced the published order case for case (1 400 / 1 409 / 1 416, 0 mismatches), and the proposal
arm read **1 397 / 1 411 / 1 415** — Top@1 −3 (1 gain, 4 losses), Top@3 +2, Top@5 −1, four
fault-type cells −1 Top@1 each (`HTTPRequestAbort`, `HTTPRequestReplaceMethod`,
`HTTPResponseDelay`, `HTTPResponseReplaceBody`) and one cell +1 (`DNSRandom`). Three of the four H3
clauses fail; the pre-registered decision rule closes the relaxed-rank base-anomaly axis with no
refit and no follow-up shape screened on the same misses. The default stays `log1p`; the engine
digest stays `95dee7f767b7`. Full evidence: `docs/base-anomaly-screen.md` and register §527.
