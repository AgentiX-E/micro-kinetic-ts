# The absence ledger — who deleted the truth, in units that can be compared

Iteration 463 read the three suites' loss censuses and found the residual error is mostly near-misses: 23 of the 32
ranked misses sit at rank 2 or 3, and 22 of them lose to a node with no call edge to the truth at all. The other 7
(9 on the full nine cells) have no rank, and that document handed the class here with one sentence:

> The 7 absent-from-pool cases are the only ones with a named cause rather than a magnitude: 4 are `delay`
> injections whose truth has a **positive pre-deduction anomaly** (`truthAnomalyBefore` 1.85–2.02) and is
> nonetheless not in the pool, so the deduction erased it.

"Erased" is an inference, and this document is the instrument that replaces it with a reading. It is worth being
precise about why the inference is not already a measurement, because the answer decides whether there is any arm
to run at all.

## 1. The inference, and the one place it is valid

`classifyTruthAbsence` has said `explained` for a truth with `truthAnomalyBefore > 0` and no rank since iteration
166, and the reasoning is: the truth deviated, the pool admits only positive scores, therefore the operator charged
it to zero. That is a *valid* argument exactly when the filter reads the space the operator wrote.

It does not always. `performTreeRCA` admits a node on `selfScore > 0` where `selfScore` is the **post-normalisation**
map, and `buildTopologyFaultGraph` step 1b calls `rankNormalizeScores` on every graph with at least
`anomalyNormalizeNodeThreshold = 20` nodes. That transform sends the least anomalous node to exactly `0`:

```
normalized(rank 0) = 0 / (n − 1) = 0
```

so on any TrainTicket cell (63–83 nodes) **one node per case reads zero whatever the operator wrote there**. If that
node is the truth, the inference above blames the operator for a deletion performed by the transform.

| cell family | nodes | `anomalyNormalization` | who can produce a zero |
| ----------- | ----: | ---------------------- | ---------------------- |
| OnlineBoutique | 12–14 | `none` | the operator, or a genuinely silent origin |
| SockShop | 12–15 | `none` | the same |
| TrainTicket | 63–83 | `rank` | the operator, a silent origin, **or the transform's floor** |

That table is the whole reason for the instrument: on two of the three families the old label is sound, and on the
third it is an assumption.

## 2. What was added, and why each field is not redundant with another

| field | question it answers | why nothing else answers it |
| ----- | ------------------- | --------------------------- |
| `truthAnomalyAfter` | did the anomaly the filter read reach zero? | `before` states the input; the input is not the charge |
| `truthShare` | how much did a callee account for? | a share below 1 with an unchanged `after` is the gate refusing a MEASURED charge, which is a different fact from a node nothing explained |
| `truthExplainer` | **which** callee, and how large was its contribution? | a share of 1 is identical for a symptom being demoted and a source being deleted, and only the identity separates them |
| `truthExplainer.levelRise` | did the explainer's own LEVEL move as much as the truth's? | the operator compares two deviations, each in its own series' dispersion; a rise is a ratio and needs no common unit |

The first three are produced by the operator and cross two package boundaries: `deductExplainedAnomalies` now
returns an `explainer` map beside `discounted` and `share` (the fold already computes the maximum, so naming its
argmax costs nothing and is not a second computation), `TreePruner.analyzeWithFusion` publishes a
`PassInputDeduction` on the analysis, and `BenchmarkRunner` copies it onto the case record for **every** truth —
including the ones with no `RootCauseResult`, which is the population this exists for. The fourth is measured in
`run-rcaeval.ts`, the only layer that holds both the case's series and `measureTruthLevelRise`, using the same
function, the same cut and the same `minSamples` as the truth's own rise. The pair is one statistic twice.

The ledger reads them back: `classifyTruthAbsence` returns `zeroed` / `partial` / `floored` where the column exists
and keeps `explained` where it does not, `summarizeAbsenceLedger` counts per cell, and `formatAbsenceLedger` prints
the split and then every absent truth by name with both rises.

## 3. Pre-registration, written before the artifact exists

The dispatch that will read this is a bare run of the shipped configuration — the instrument is inert by
construction (it adds fields and prints lines; no weight, gate, scope or order is touched), so the control IS the
arm and the nine cells must read `666/735` again. Predictions:

- **P1 — the class is `zeroed` on all six, and `floored` is empty.** Every absent truth with `before > 0` on this
  snapshot is an OnlineBoutique or SockShop case (`re2ob_checkoutservice_delay_1/2/3`, `re2ss_orders_delay_1`,
  `re1ss_orders_loss_4/5`), and both families read `anomalyNormalization = none`, where the filter and the
  operator share one space. **A single `floored` refutes the normalisation argument in §1**, and the class would
  then be a filter defect rather than a charge.
- **P2 — the three `delay` cases read `zeroed` with a share of 1 and a positive explainer contribution.** The
  census already carries the callee side of this: on `re2ob_checkoutservice_delay_1` the ranking's candidates are
  `emailservice` (self-anomaly 2.23), `paymentservice` (2.15) and `shippingservice` (2.04) against the truth's 1.85,
  all three of them callees of `checkoutservice`. The operator's `min(a, e)` is capped at `a`, so `e ≥ a` is a full
  charge and the shipped `gate = 1` charges it.
- **P3 — the explainer's rise is BELOW the truth's in at least the three `delay` cases.** The truth's own rises are
  21.04, 22.50 and 22.97. This is the prediction that decides whether §4's story is the true one; it is stated in
  advance because it is the only prediction here that can be wrong in an interesting way.
- **P4 — no cell moves.** Stated as a prediction rather than as a hope: the instrument is additive, and a cell that
  moves is a defect in the instrument.

**Refusal rule, written in advance.** If P3 fails — the explainer rose by MORE than the truth in most of the
`zeroed` cases — then the operator read the data correctly and these cases are a label or a geometry problem, this
document's §4 is refused, and the class closes with "the charge is right about the wrong node" rather than with an
arm. If P1 fails, the arm is a pool-filter correction and not a charge correction, and it belongs to
`docs/pool-admission.md`'s territory rather than here.

## 4. The hypothesis P3 tests: the charge compares two units

The operator's sentence is `explained(v) = max over callees of weight(v→c) × anomaly(c)`, and the charge fires when
that maximum reaches `anomaly(v)`. Both numbers are deviations from their own baselines, normalised by their own
series' dispersion — so `a = 2.23` means "2.23 of emailservice's own sigmas" and `a = 1.85` means "1.85 of
checkoutservice's". Comparing them is comparing two measurements whose units are each a different series' noise
scale, which is exactly the objection this repository already recorded against another term:

> `victimWeight` is already CLOSED in `docs/prism-symmetry-mask.md` §4 — REFUSED at its first weight, because the
> mask reads a z-score mean shift whose scale is each channel's own units.

A **level rise** has no such problem: `21.04` is "twenty-one times its own baseline", a pure ratio, and two ratios
of the same family are comparable across services in a way two z-scores are not — the same argument
`docs/level-blind-census.md` makes for reading a channel's level instead of its score.

So the hypothesis is concrete: in a `delay` injected at a caller, the caller's *own* egress delay inflates the
latency its callees are measured at, the callees' z-scores rise above the injected node's, and the operator
concludes the callees explain the caller. If the callees' rises are *below* the caller's, the z-comparison is the
defect and the rise-comparison is the repair.

**What that repair would be, if P3 holds.** Not a fifth coefficient: the axis that already owns "which way did the
movement travel" is `TopoPrecedence`, whose shipped value is `off` and whose measured value is `onset` (withhold an
edge from a caller's explanation when the callee's onset is strictly later). A second value — withhold when the
callee's **level rise** is below the caller's — is the same question asked in a unit that is comparable, and it is
the only form in this repository's register that could separate the two populations the share cannot:

- the 13 cases the boundary charge buys are charges on a **caller of the truth**, where the explaining callee IS
  the injected service and its rise is the largest in its region by construction;
- the breaks are charges on **the truth itself**, where the explaining callee is a downstream node whose rise is
  the ambient one the injection multiplied.

The bar that arm must clear is the one every arm here clears: the three `delay` cases back, **no cell down, no
fault type down**, and none of the 13 fixes lost. `docs/closed-axes-register.md` §301 is emphatic that the plane of
`rho`/`gate`/`scope`/`closure` cannot express this difference — this is not a point on that plane, it is a change
of unit.

## 5. What this can and cannot be worth

Nine absent truths of 735 cases is 1.2 %, and recovering the three `delay` ones is **+0.41 pp** — below the
binomial standard error of the corpus (≈1.1 pp at this population). So this document is not a SOTA argument and
does not claim to be one. What it buys is:

1. a class that is **named and measured** rather than inferred, on a population where the inference had a hole;
2. the answer to "is the operator deleting truths or is it being blamed for a transform" — a question that has been
   open since iteration 166 and that the published artifacts cannot answer;
3. if P3 holds, a **unit correction** for the only term in the formula whose two sides are measured in different
   series' dispersions, which is a defect class this project has already paid for once (`victimWeight`).

The residual's weight is elsewhere, and iteration 463 already said where: 23 of 32 ranked misses are a two-node
swap near the head, and 22 of 32 lose to a node in another region of the graph. This document exists so that the
remaining 9 stop being an open question, not because they are the remaining 1.2 pp.

## 6. The reading is one dispatch away, and the dispatch is free

```bash
# the instrument is inert: the same nine cells, the same configuration line, plus four fields and one report block
gh workflow run benchmark-rcaeval.yml -f scopes=golden
gh run download <run-id> -n rcaeval-re2-results
grep -A40 'absence ledger' rcaeval-re2-results.txt
```

The report block is printed beside the loss census, the winner-direction census and the term-zero census, in the
same `--loss-census` block, so a single artifact carries all four and no run is needed to join them.
