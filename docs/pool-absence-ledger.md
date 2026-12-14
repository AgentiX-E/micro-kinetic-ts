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

## 7. The reading: P1, P2 and P4 hold, P3 does not

Run `49201502375` (`scopes=golden`, the shipped configuration, three runners) is the first dispatch whose artifacts
carry the after-column and the explainer's name. The nine cells read **666 / 735** — `345/375`, `249/270`, `72/90` —
which is P4 exactly, and the same number the instrument-free anchor publishes: no cell moved, so the four fields
are additive and nothing about the ranking changed.

| prediction | verdict | what the artifact says |
| --- | --- | --- |
| **P1** — the class is `zeroed` on all six, `floored` empty | **holds** | `zeroed` 2 in RE1 and 4 in RE2; `partial` 0, `floored` 0, `explained` 0 on all nine cells. Not one absent truth in this population is the transform's floor, so §1's normalisation argument is intact where it was raised — and it is now a measurement rather than an argument. |
| **P2** — the three `delay` cases are `zeroed`, share 1, explainer named | **holds** | `share 1.000` and `via emailservice` on all three. The operator's `min(a, e)` is capped at `a`, so `e ≥ a` is a full charge and the shipped `gate = 1` made it. |
| **P3** — the explainer's rise is BELOW the truth's on the three `delay` cases | **refuted** | `47.83` against `21.04`, `22.50`, `22.97`. The explainer rose **2.2×** the truth, not less. (§9 narrows this to the two MAXIMA: they sit on different channels — `latency-50` against `latency-90` — so the comparison is not like-for-like, and the refutation is of "the truth rose more on its strongest channel", not of the charge.) |
| **P4** — no cell moves | **holds** | `666/735`; every cell at its anchor value to the case. |

The six, by name, exactly as the ledger printed them:

| case | before | after | share | via | truth rise | explainer rise | weaker |
| --- | ---: | ---: | ---: | --- | ---: | ---: | --- |
| `re2ob_checkoutservice_delay_1` | 1.852 | 0.000 | 1.000 | `emailservice` | 21.04 | 47.83 | no |
| `re2ob_checkoutservice_delay_2` | 1.866 | 0.000 | 1.000 | `emailservice` | 22.50 | 47.83 | no |
| `re2ob_checkoutservice_delay_3` | 1.842 | 0.000 | 1.000 | `emailservice` | 22.97 | 47.83 | no |
| `re2ss_orders_delay_1` | 0.734 | 0.000 | 1.000 | `shippingservice` | 4.61 | 47.42 | no |
| `re1ss_orders_loss_4` | 1.144 | 0.000 | 1.000 | `paymentservice` | 56.24 | 26.01 | **yes** |
| `re1ss_orders_loss_5` | 1.640 | 0.000 | 1.000 | `shippingservice` | 92.56 | 17.57 | **yes** |

**The refusal rule fires.** It was written in §3 before the artifact existed: "if the explainer rose by MORE than
the truth in most of the `zeroed` cases, then the operator read the data correctly, §4 is refused, and the class
closes with 'the charge is right about the wrong node' rather than with an arm." Four of six is most, and the four
are the four `delay` injections — the population §4's mechanism was about. So:

1. **No arm is dispatched.** The `TopoPrecedence: 'rise'` value §4 sketched has no population to buy on the
   `delay` side, and its own bar — "the three `delay` cases back, no cell down, no fault type down" — can never be
   met by a change that would *keep* a charge the rise test agrees with.
2. **§4's mechanism is refused on its own terms.** The story was: the caller's egress delay inflates the latency its
   callees are measured at, the callees' z-scores rise above the injected node's, and the operator mistakes the
   symptom for the source. The first half is confirmed with a larger effect than the z-scores show (2.2× on the
   rises against 1.2× on the anomalies); the second half is false, because at a ratio the caller is *still* the
   smaller mover.
3. **What the class is, instead:** the injections are point-labelled and the movement is relational. A delay at
   `checkoutservice` is measured at every service that measures `checkoutservice`, and `emailservice`'s own series
   rises 47.83× for a reason the label does not deny — the label names where the fault was injected, not which
   series moved most. Recovering these three would need a *provenance* argument ("this rise is transit, not
   service"), not a unit, and §2 of `docs/level-blind-census.md` is where that argument would have to live.

The two `loss` cases are the interesting residue and §8 is about them: they are the only pair in the class where
the rise test and the operator disagree in the direction §4 predicted, and they are `loss`, not `delay` — which is
the opposite of the population §4 claimed.

## 8. The hole this reading leaves, and the one field that closes it

Both sides of the comparison in §7 are **maxima**: `max` over the truth's metrics, `max` over the explainer's. A
maximum is not an aggregate — it names one channel and says nothing about the others — so a pair of maxima is a
comparison of two ratios only if the argmax is the same on both sides. §7's table does not say which channel each
column was read from, and three facts make that gap visible rather than theoretical:

- **`47.83` appears three times, to the cent, on one service.** Three separate injections on the same caller
  produce truth rises of `21.04`, `22.50` and `22.97` — the truth's windows differ, as they must — while the
  explainer's reading is identical. A statistic that is constant across three windows and one that is not are
  either reading different channels or reading one degenerate one.
- **The comparison §4 needs is per-channel.** "The callee's latency rose less than the caller's" is a sentence
  about `latency-90`; "the callee's `error` count rose more than the caller's `latency-90`" is not a refutation of
  it, it is a category error that produces a number.
- **The instrument already knows how to avoid this class of mistake.** Naming the operator's argmax is what turned
  "the charge explains the truth" into "`emailservice` explains the truth"; the rise is the same kind of fold over
  the same kind of set, and it went unnamed.

So the correction is one field, on the same principle, and it is **inert by construction** like the four fields
before it: `measureLevelRise` returns `{ rise, metric }`, `measureTruthLevelRise` becomes its `.rise`,
`TruthExplainer` carries `levelRiseMetric`, `LossRecord` carries `truthLevelRiseMetric`, and the ledger prints each
rise beside the channel that produced it and adds a `same` column — the zeroed cases whose two rises came from the
**same** metric, which is the only subset that compares one quantity with itself. A tie resolves to the loader's
order, so the name is reproducible.

**Pre-registration, written before that artifact exists.** The dispatch is again a bare `scopes=golden`, and P4
must read `666/735` again because nothing but a report field changed:

- **Q1 — at least one of the four `delay` cases reads two DIFFERENT channels.** If none does, `same` = 4 and §7's
  refutation stands exactly as written, with the like-for-like property now measured instead of assumed.
- **Q2 — the two `loss` cases read the SAME channel on both sides.** They are the pair where the rise test and the
  operator disagree, and if their two rises are one quantity compared with itself then a `loss`-only precedence
  value is a real hypothesis with a population of two — worth **+0.27 pp**, below the corpus's standard error, and
  therefore recorded as a hypothesis and *not* dispatched (the same bar §5 applies).
- **Q3 — the `same` column is at most 2 on the whole corpus.** This follows from Q1 and Q2 together and is the one
  prediction that can embarrass the instrument: a `same` above 2 means the channel argument is not what separates
  the two populations, and §4 has to be re-read rather than closed.

If Q1 holds and Q2 does not — different channels on the delay cases, different channels on the loss ones — then the
class closes with §7's verdict and a stronger sentence than §7 can write today: the comparison was never
like-for-like anywhere on this corpus, and the unit question was never measurable here at all. That is a negative
result about a corpus, not about the operator, and it is worth stating in the one place that can state it.

## 9. The channels: Q1, Q2 and Q3 answered, and P3's refutation narrowed to the two maxima

The same push (`f1231f6`) started a second golden battery by the repository's own trigger, so the read §8
pre-registered cost no dispatch. The nine cells read **666/735** again — `345/375`, `249/270`, `72/90`, to the case —
which is Q3's control as well as P4's, and confirms the naming is inert.

| prediction | verdict | the artifact |
| --- | --- | --- |
| **Q1** — at least one `delay` case reads two DIFFERENT channels | **holds** | all four do: the truth's argmax is **`latency-50`**, the explainer's is **`latency-90`** |
| **Q2** — the two `loss` cases read the SAME channel on both sides | **holds** | both `latency-90` against `latency-90` |
| **Q3** — `same ≤ 2` on the whole corpus | **holds** | `same` = 2 (RE1:SockShop), 0 on every other cell |

The six, with the channel read:

| case | truth | explainer | channels | verdict |
| --- | ---: | ---: | --- | --- |
| `re2ob_checkoutservice_delay_1` | 21.04 | 47.83 | `latency-50` vs `latency-90` | DIFF |
| `re2ob_checkoutservice_delay_2` | 22.50 | 47.83 | `latency-50` vs `latency-90` | DIFF |
| `re2ob_checkoutservice_delay_3` | 22.97 | 47.83 | `latency-50` vs `latency-90` | DIFF |
| `re2ss_orders_delay_1` | 4.61 | 47.42 | `latency-50` vs `latency-90` | DIFF |
| `re1ss_orders_loss_4` | 56.24 | 26.01 | `latency-90` vs `latency-90` | SAME, weaker |
| `re1ss_orders_loss_5` | 92.56 | 17.57 | `latency-90` vs `latency-90` | SAME, weaker |

**This changes what §7 is entitled to say, in one direction and not the other.**

- **The `loss` pair is a real refutation of the charge, in a unit that is comparable.** On `latency-90` — the same
  statistic on both sides — the truth rose 56.24× and 92.56× while its named explainer rose 26.01× and 17.57×. The
  operator deleted a node that moved **2.2× and 5.3× more than the callee it charged**, measured the same way. That
  is exactly §4's hypothesis, on the one population where it could be tested, and it is two cases.
- **The four `delay` cases are not a refutation at all, and §7's sentence has to be narrowed to the maxima.** The
  comparison those four produce is **median against p90** — `latency-50` on the caller, `latency-90` on the callee.
  A network delay is precisely the fault that inflates a tail more than it inflates a median, so "the callee rose
  47.83 against the caller's 21.04" is a statement about two different statistics of two different distributions,
  and it is the closure (a maximum over channels) that chose them, not the data.

So the class does **not** close as §8's second branch predicted ("never measurable here at all"). It splits: **two
cases where the charge is wrong in a comparable unit, and four where the two maxima were never a comparison.** And
the instrument's next question is forced by that split, not by taste.

## 10. The pairwise reading, and what it decides

The maxima cannot answer "did the caller move more than its callee", because each maximum sits on one channel and
nothing makes those two channels the same. The answer has to be conditioned on the channel, so the census now reads
**every** channel each service reports and pairs them on the label:

| layer | addition |
| --- | --- |
| `loss-census.ts` | `measureChannelRises` returns a `Record<metric, ratio>` (every channel that qualified, never the maximum), and `compareChannels` intersects two maps on the label and marks each pair `truth-higher` / `explainer-higher` / `tied` |
| `TruthExplainer` | `channelRises` — the explainer's whole map |
| `LossRecord` | `truthChannelRises` — the truth's |
| `AbsenceLedgerCase` | `pairs` — the shared channels with both ratios and the winner |
| `AbsenceLedgerRow` | `channelsCompared`, `truthHigher`, `explainerHigher`, `splitAcross` — the last counting zeroed cases whose sign differs **between channels** |
| `formatAbsenceLedger` | a `channels` line under each named case (`latency-50 21.04/5.20(E) · latency-90 60.10/47.83(T)`) and four columns |

A channel only one side reports is dropped rather than compared; two maps with no shared label return no pairs,
which the ledger prints as "no common channel" rather than as a tie. **A case whose letters are not all the same is
the finding this exists for**: it is a charge whose verdict is a property of which channel the closure picked.

**Pre-registration, written before that artifact exists.** Same inertness, same free dispatch, and P4 must read
`666/735` a third time:

- **R1 — on a channel both sides report, the truth's ratio exceeds the explainer's in at least one of the four
  `delay` cases.** If it does, the maxima's verdict was closure-dependent and §4's hypothesis is alive on `delay`
  after all — the four cases would move from "undecided" to "the charge is right about the wrong node, in a
  direction no single channel supports".
- **R2 — `split > 0` on the corpus.** At least one zeroed case whose sign differs across the shared channels is what
  makes "closure-dependent" a measured property rather than a suspicion. If `split` = 0 everywhere, every case has
  one sign across all its shared channels and the closure is *not* choosing the verdict — then the two `loss` cases
  are the whole story and the class closes on them.
- **R3 — no cell moves, every zeroed case has at least one shared channel, and the `delay` cases have at least two.**
  A case with no shared channel is not comparable at all, and a single shared channel would make the pairwise reading
  a maximum in disguise; two on the `delay` family is what a service reporting both `latency-50` and `latency-90`
  should supply, and a corpus that supplies one has a metric inventory worth checking.

If R1 and R2 both hold, the next arm is a **channel-conditioned precedence**: withhold a charge unless the callee's
rise exceeds the caller's on the channels both services report, which is §4's repair stated in the only form the
data can evaluate. Its population would be the four `delay` cases plus whatever R2 finds, and its bar is the one
every arm here clears — no cell down, no fault type down, none of the 13 boundary fixes lost. That arm is *still*
not dispatched by this document: this document's job is to make its population measurable, and R1–R3 are the test of
whether there is a population at all.

## 11. R1, R2 and R3: the charge compares one service's TAIL with another's BODY

The third golden battery (push `6adff10`) carries the pairwise reading. The nine cells read **666/735** again —
`345/375`, `249/270`, `72/90`, to the case — so R3's inertness clause holds, and every zeroed case carries at least
five shared channels (the `delay` family carries six), which is R3's second clause.

| prediction | verdict | the artifact |
| --- | --- | --- |
| **R1** — the truth wins a shared channel in at least one `delay` case | **holds, on all four** | `latency-50` `21.04 / 22.50 / 22.97 / 4.61` against `1.67 / 1.67 / 1.67 / 1.65` |
| **R2** — `split > 0` | **holds, 6 of 6** | `split` 2 (RE1:SockShop) + 4 (RE2) across 34 compared channels: 19 truth, 9 explainer, 6 tied |
| **R3** — no cell moves, ≥1 shared channel per case, ≥2 on the delay family | **holds** | `666/735`; 5–6 pairs per zeroed case |

The six, with the two channels that decide it:

| case | truth `latency-50` | explainer `latency-50` | truth `latency-90` | explainer `latency-90` |
| --- | ---: | ---: | ---: | ---: |
| `re2ob_checkoutservice_delay_1` | **21.04** | 1.67 | 19.41 | **47.83** |
| `re2ob_checkoutservice_delay_2` | **22.50** | 1.67 | 20.10 | **47.83** |
| `re2ob_checkoutservice_delay_3` | **22.97** | 1.67 | 19.64 | **47.83** |
| `re2ss_orders_delay_1` | **4.61** | 1.65 | 1.43 | **47.42** |
| `re1ss_orders_loss_4` | **26.07** | 1.03 | **56.24** | 26.01 |
| `re1ss_orders_loss_5` | **23.90** | 1.07 | **92.56** | 17.57 |

**Read the two middle columns against the two right ones.** On every one of the six cases the truth's **median**
latency rose 4.6× to 26× while its explainer's median rose **1.03× to 1.67×** — that is, the callee's body did not
move. What moved was the callee's **p90**, and on the four `delay` cases it moved further than the truth's own p90
ever did. So the charge is not a comparison of two deviations in the wrong unit (§4), and it is not a comparison of
one quantity at all: **it compares one service's tail against another's body**, because each side's anomaly is a
maximum over its channels and the two maxima land on different order statistics.

That is why both of this document's earlier verdicts were half right and half wrong:

- §7's "the operator read the data correctly" is true of the tail it read and false of the body it ignored.
- §9's "the four `delay` cases are undecided" is true, and now decided: on the channel where the caller moved
  21×, the callee moved 1.67×. The charge is on the wrong side of a like-for-like comparison in **six of six**.

**Three separate defects are now named, and only one of them was known when this document was opened:**

| defect | where it lives | measured |
| --- | --- | --- |
| the label names the injection point, not the biggest mover | the corpus | the four `delay` cases |
| `min(a_v, e_v)` compares two dispersions | the operator | 6 of 6, but never decisive because — |
| each side's anomaly is a **max over heterogeneous channels**, so the two maxima are a tail and a body | the anomaly composition, upstream of the operator | **6 of 6, decisive** |

The third is the one that matters and it is upstream of every axis this project has spent five iterations closing.
`docs/closed-axes-register.md` §`anomaly-composition` measured the composition's weights; nobody measured whether
the two sides of a cross-node comparison are the same *kind* of channel.

## 12. What the next arm would have to be, and why it is pre-registered rather than built

The repair the data supports is a **channel-consistency rule**, not a new weight and not a change of unit: a charge
may stand only if the callee rose on the channel where the caller rose. Stated at the operator's boundary that is a
`TopoPrecedence`-shaped question ("which way did the movement travel"), asked of a channel instead of a time — and
the evidence it needs is the one thing the engine already has and the census now reads twice: each node's metric
map.

Its population is the six cases, and its price is at most **+0.82 pp** (6 of 735), which is below the corpus's
standard error — the same bar that refused the `rise` arm in §7. What makes it worth pre-registering anyway is not
its size but its *direction*: unlike every arm in the register, it cannot break a cell by making a true charge
stricter, because it withholds charges whose two sides are different quantities, and a true charge (boundary fixes,
the 13 in `docs/topo-discount-scope.md`) reads both sides on the same channel by construction.

**Pre-registration S1–S3, before any code:**

- **S1 — none of the 13 boundary fixes is withheld.** A rule that removes the 13 has not measured the channel; those
  are charges on a *caller of the truth* where the callee is the injected service and rose on every channel.
- **S2 — all six absent truths return to the pool, and no cell loses a case.** This is a prediction that the rule is
  a **class** mover and not necessarily an accuracy mover, and it is stated that way because the arithmetic says so:
  a withheld charge restores the truth at its own `before` (1.85, 1.87, 1.84, 0.73, 1.14, 1.64) while the callee it
  was charged to keeps an anomaly of `2.23` / `2.15` / `2.04` — so the truth comes back **at rank 2**, and a case
  that returns to the pool without becoming top-1 is a different fact from a case that is fixed. Reading S2 as
  "+6 cases" would be the error this document exists to prevent.
- **S3 — the rule is inert on every case outside the six**, i.e. it changes no ranking anywhere else. If it does,
  the channel predicate is reaching charges whose two sides already agree, and it is a weight in disguise.

If S1 fails, the rule is refused and the class closes on the statement §11 can already make, which is that the
corpus's absent truths are a consequence of a max-over-channels composition that this engine shares with every
published baseline. If S2's first clause fails, the operator is not the deleter after all and §11's third defect is
misattributed — which would send the question back to the pool filter with a measurement this time.
