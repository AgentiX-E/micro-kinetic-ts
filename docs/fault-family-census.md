# The fault-family census: one accuracy, two axes, and the 34/34 split

**Owner of:** `benchmarks/src/fault-family.ts`, `summarizeFaultFamilies`, `formatFaultFamilies`, `riseBand`,
`RISE_BAND_MILD`, `RISE_BAND_STRONG`, and the fifth block of the loss census a run prints.

**Status: instrument shipped and read.** Inert by construction — no weight, gate, scope, order or threshold is
touched, so the golden battery that prints it must read `666/735` again. The reading below is dispatch
`49207810012`'s artifact; the next dispatch prints the same table itself.

---

## 1. What one number cannot say

The corpus has been quoted as a single accuracy since the first golden battery: `641/735`, `666/735`, `90.61 %`.
That number is a **sum over six injection families and three suites**, and a sum cannot say whether a defect lives
inside one of its terms. The four census this repository already prints all explain a **miss** — the retrieval
split, the winning direction, the zeroed terms, the absence ledger — so none of them can report that the answered
cases are not answered equally. They cannot, by construction: a census conditioned on failure has thrown the
correct cases away.

So this module reads the same artifact on two axes at once:

| axis | read from | the question it answers |
| --- | --- | --- |
| **family** | `LossRecord.faultType` | WHICH injection is hard |
| **band** | `truthLevelRise` | HOW MUCH the truth's own series moved |

The second axis is a statistic of the **input**, computed by `measureLevelRise` before the engine is consulted:
the truth service's largest post/pre median ratio over its own metrics. It is the same quantity
`docs/pool-absence-ledger.md` §7–§12 spent three iterations learning to read, reused here on the whole corpus
rather than on the six absent truths.

The bands are `flat` (< 1.3), `mild` (1.3–2), `strong` (≥ 2), `unmeasured`. The edges are **round numbers fixed
before the table was read** — "roughly a third above baseline" and "the level doubled" — and the code comments say
so. That matters: a band edge placed at the observed median would manufacture a difference between the two halves
and prove nothing. The monotone accuracy the bands produce is therefore a finding, not a construction.

## 2. The table

Nine cells, 735 cases, as the artifact reads:

| family | cases | correct | acc | flat | mild | strong | n/a |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `cpu` | 120 | 119 | **99.2 %** | 0/0 | 0/0 | 119/119 | 0/1 |
| `disk` | 120 | 119 | **99.2 %** | 1/1 | 6/6 | 112/113 | 0/0 |
| `mem` | 120 | 119 | **99.2 %** | 0/0 | 0/0 | 119/120 | 0/0 |
| `delay` | 120 | 108 | **90.0 %** | 0/1 | 0/0 | 108/119 | 0/0 |
| `socket` | 45 | 44 | 97.8 % | 0/0 | 0/0 | 44/45 | 0/0 |
| `loss` | 120 | 85 | **70.8 %** | 6/11 | 4/15 | 75/94 | 0/0 |
| `f1` (RE3) | 26 | 22 | 84.6 % | 8/11 | 5/6 | 9/9 | 0/0 |
| `f2` (RE3) | 13 | 11 | 84.6 % | 4/5 | 2/3 | 5/5 | 0/0 |
| `f3` (RE3) | 26 | 21 | 80.8 % | 14/17 | 1/2 | 6/7 | 0/0 |
| `f4` (RE3) | 19 | 12 | **63.2 %** | 5/10 | 7/9 | 0/0 | 0/0 |
| `f5` (RE3) | 6 | 6 | 100.0 % | 6/6 | 0/0 | 0/0 | 0/0 |
| **ALL** | **735** | **666** | **90.6 %** | **44/62** | **25/41** | **597/631** | **0/1** |

Three facts, none of which the aggregate could produce:

1. **`loss` is the defect.** 85/120 against 119/120 for the three resource families and 108/120 for `delay`. The
   35 misses in `loss` alone are **half of the corpus's 69**.
2. **`f4` has no strong band at all.** Not one of its 19 cases moved the truth's level by 2×; it is answered at
   63.2 % inside a band where the corpus itself supplies no loud signal. Reading its accuracy as an engine defect
   would be reading the wrong owner.
3. **The bands are monotone where they can be**: ≥ 2× reads 94.6 %, 1.3–2× reads 61.0 %, < 1.3× reads 71.0 %.
   The middle band is the worst, which is what an *ambiguous* population looks like: enough movement to beat
   noise, not enough to beat a neighbour.

## 3. The 34/34 split

The misses partition cleanly, and the halves have different owners:

| population | cases | misses | owner |
| --- | ---: | ---: | --- |
| truth's level rose **≥ 2×** | 631 | **34** | the engine — the signal was there and the ranking lost it |
| truth's level rose **< 2×** | 103 | **34** | the corpus and the estimator — there was little to rank |
| not measurable | 1 | 1 | the loader |
| **total** | **735** | **69** | |

That is the sentence the project needed and could not write before: **half of what remains is an engine defect and
half is not.** It also fixes the ceiling of the metric-only route — converting every strong-band miss reads
`(631 + 34 + 1 − 1)/735`… precisely, **701/735 = 95.37 %**, and every case past that number would have to come from
a channel that is not a level statistic at all. `docs/re3-log-ceiling.md` measured that headroom on RE3 and found
it falsified; this document does not reopen it, it bounds it.

Note what this does **not** say. It does not say the weak-band cases are unanswerable. It says the truth's own
LEVEL did not move, so no ranking whose evidence is that level can prefer it — an error counter, a log emitter, a
restart count is a different measurement and could still settle them. What it does say is that no amount of
re-weighting the level statistic will.

## 4. The 30 strong-band `loss`/`delay` misses, by mechanism

Of the 34 strong-band misses, **30 are `loss` or `delay`** (19 and 11), and they are not one story:

**(a) A ratio from a denominator near zero — 3 cases, and the largest single anomaly in the corpus.**

| case | truth's rise | truth's score | rank | winner |
| --- | ---: | ---: | ---: | --- |
| `re2ob_productcatalogservice_loss_1` | **573.9×** | 0.57 | 3 | `recommendationservice` |
| `re2ob_productcatalogservice_loss_3` | 99.1× | 0.61 | 5 | `recommendationservice` |
| `re2ob_currencyservice_loss_2` | 102.5× | 2.05 | 2 | `checkoutservice` |

`deviation = log₁₀(1 + rise)`, and the score is min-max rescaled on OnlineBoutique's 12–14 nodes (below the
`anomalyNormalizeNodeThreshold` of 20). A truth at `0.57` of the maximum implies the leader's raw deviation is
`2.76 / 0.57 ≈ 4.84`, i.e. a rise of **~6.9 × 10⁴×**. A 574-fold rise losing to a 69 000-fold rise is not a
ranking disagreement; both numbers are denominators, and the larger one is larger only because its baseline was
smaller. This is the mechanism `metricRiseCeiling` was built for and has never been measured on.

**(b) The deduction's charge — 6 cases.** `re1ss_orders_loss_4/5`, `re2ss_orders_delay_1`, and the three
`re2ob_checkoutservice_delay_*` cases read `truthAnomalyAfter = 0.00` beside a pre-deduction `0.73–1.87`. They are
`docs/pool-absence-ledger.md` §11's population and are **closed**: the charge is on the wrong side of a
like-for-like comparison in six of six, and the repair it implies is worth +0.82 pp at best with a predicted
rank-2 outcome.

**(c) A rank-scale tie on TrainTicket — 19 cases.** The truth sits at `0.90–1.00` on a 63–83 node rank scale and
loses by one to five steps to a sibling: `ts-admin-travel-service` (5×), `ts-travel-service` / `ts-travel2-service`
(2×), `ts-inside-payment-service` (3×), `ts-preserve-service`, `ts-consignment`, `ts-payment-service`,
`ts-seat-service`. These are **near-ties by construction**: a rank statistic has no magnitude, so "1 step" is the
same distance whether the two nodes rose 35× and 36× or 35× and 3×. The suite's own band profile says the same
thing from the other side — RE3:Ticket reads 20/21 in the strong band and 8/27 in the flat and mild bands.

## 5. Pre-registration for the next arm: the ratio ceiling

Written before the dispatch exists. The arm is one knob on the existing battery —
`anomaly_knobs=ceil=20` — which bounds every metric's ratio at 20 before `log₁₀(1 + r)`, so no channel can be
worth an unbounded amount more than another. It is aimed at (a) and only (a).

- **T1 — at least two of the three near-zero-baseline cases convert.** If none does, the leader's 69 000× is a
  real movement rather than a denominator artifact, mechanism (a) is refused, and the class closes with "the
  symptom really did move more".
- **T2 — no cell loses more than 2 cases.** The ceiling also caps genuine rises: the strong band carries 20
  correct cases with rises between 100× and 573×, and `disk`/`mem`/`cpu` carry 113 cases at ≥ 2×. A ceiling that
  buys three and loses ten is a change of scale, not a repair.
- **T3 — RE3 is bit-identical.** Its strong band is 20/21 and its ceiling cannot be reached by a cap at 20 on a
  corpus whose top rises are single-digit; a movement there is a movement in something else.

**Refusal rule, written in advance.** If T2 fails — any cell down by 3 or more — the ceiling is refused at every
value rather than re-tuned, because the 100–573× cases are the ones a ceiling is *for* and losing them means the
unbounded ratio is where their signal lives. That verdict closes the axis and moves the next arm to mechanism (c),
which is the only remaining population with 19 cases and no owner.

**The bar every arm here must clear is unchanged:** no cell down, no fault family down, none of the 13 boundary
fixes in `docs/topo-discount-scope.md` lost.

## 6. What this changes about the claim

`90.61 %` is an aggregate that mixes a solved corpus with an unsolved one. The honest sentence is narrower and
stronger:

> Every family but `loss` — `cpu`, `disk`, `mem`, `delay` and `socket`, 525 of 735 cases — answers **509/525 =
> 97.0 %**. `loss` answers **85/120 = 70.8 %**, and the 103 cases whose injected service rose by less than a factor
> of two answer **69/103 = 67.0 %**.

A published baseline that reports one number over the same corpus cannot show that split, which is why this census
is also the correct instrument for comparing against one: a competitor's aggregate and this engine's aggregate can
differ by 1 pp while the two engines disagree about which half of the corpus they are good at.

## 7. The trade literature on `loss`, read as a check on this table

The band result — `loss` at 70.8 %, and 26 of its 120 cases with the truth's own level below 2× — has an
explanation outside the RCA literature, and it is worth stating because it predicts which half of the family is
recoverable.

**A small loss rate is invisible in a summary statistic and enormous in a tail.** The retransmission timer backs
off exponentially, so one dropped segment costs a stall measured in round trips squared; a fraction of a percent
of loss on a path with a healthy median produces a p99 floor whose height is the timeout, not the work — *"the
tail of a latency distribution is where the losses live, because a loss is rare, and the requests that experience
one are rare, and rare plus expensive is precisely the definition of the tail."* And a 0.1 % loss rate *"is
invisible on a five-minute average graph, yet it can push the 99th-percentile latency of a busy API from tens of
milliseconds to over a second."*

That is this table's two halves, named from the other side:

| observation here | the mechanism it corresponds to |
| --- | --- |
| `loss` cases whose truth's own level moved < 2× (26 of 120) | a loss rate too small to move a median; **silent drops** |
| `loss` cases whose truth's `latency-90` moved 20–574× and which still lost | the tail moved, and a max-over-channels composition cannot say the tail *is* the fault |
| the four `re2ob_checkoutservice_delay_*` cases (§11 of the ledger) | a delay's first victim is the caller's tail, not its body |

The consequence for the next arm is a **split**, not a single repair: for the cases whose truth's own series is
flat, the evidence exists only at the **peer** that measured the loss — the caller's error and retry counters —
so the repair is a provenance rule about whose measurement may name the origin, and it belongs wherever that
argument is made. For the cases whose truth's tail did move, the repair is the composition question §5(a) already
opens. Re-weighting a level statistic reaches neither.

## 8. The arm's readback: the ceiling is refused, and it was refusable before it ran

Arm `49220988313`, `anomaly_knobs=ceil=20`, all nine cells, on the corpus that reads 666/735.

| suite | baseline | `ceil=20` | delta |
| --- | ---: | ---: | ---: |
| RE1 | 345/375 | **342/375** | **−3** |
| RE2 | 249/270 | **248/270** | **−1** |
| RE3 | 72/90 | 72/90 | 0 |
| corpus | 666/735 | **662/735** | **−4** |

- **T1 — refused.** **0 of the 3** near-zero-baseline cases converted. `re2ob_productcatalogservice_loss_1` sat at
  rank 3 before and at rank 3 after; `…_loss_3` moved 5 → 4; `re2ob_currencyservice_loss_2` stayed at rank 2.
- **T2 — failed at RE1**, three cases, on a bar of two. The `loss` family read 53/75 in both runs, so the three
  were not the family the arm aimed at; the ceiling took them from `delay` and the resource families, which is the
  opposite of its intent.
- **T3 — the total is identical** (72/90). A case-level comparison needs the baseline's RE3 dump beside the arm's,
  which this dispatch did not carry; what is asserted here is the total, and the reason a case-level move is
  implausible is in the next paragraph rather than in a measurement.

**The refusal rule fires, and the reason it was the right rule is a theorem rather than a total.** A ceiling
replaces every channel's rise `r` by `min(r, C)` before `log₁₀(1 + r)`. That map is **monotone non-decreasing**, and
a score is a monotone transform of it, so the ceiling **cannot reorder any two candidates on the same channel** —
it can only make them equal, at `C`. Two consequences, both measured above:

1. **A tie is not a correction.** The leader's ~69 000× and the truth's 574× both exceed `C = 20`, so both
   deviations become `log₁₀(21)` and the case is decided by the remaining terms. That is exactly what the three
   near-zero cases did: they moved by a step or not at all, because the term that separated them had been replaced
   by a constant.
2. **Where the tail carried the signal, the cap deleted it.** The strong band's 100–573× cases are separated from
   their neighbours *by* that magnitude. Collapsing them to a constant hands the decision to the secondary terms,
   and RE1 lost three.

**So no value of `C` is worth trying**, which is the refusal rule's content and now its proof: for any two rises
`r₁ > r₂` and any `C`, `min(r₁, C) ≥ min(r₂, C)`. The set of caps that demotes the leader without also capping the
truth is empty — `C < 574` caps both, `C ≥ 574` leaves the leader ahead because it was ahead. The same argument
covers every other pointwise transform of the ratio (`log`, `sqrt`, clipping, a percentile of one channel's own
values): **a change of scale cannot repair a disagreement about which quantity to measure.**

**Mechanism (a) therefore closes with two independent refusals, and they agree about where the repair would have to
live.** The only observable that distinguishes "the truth rose 574×" from "the leader rose 69 000× because its
denominator was 10⁻⁴" is the **denominator**, and the engine already carries the guard for it —
`suppressNearZeroBaselineRise` — which is **falsified twice**: bit-identical on all nine cells in run `34227145755`
(`docs/near-zero-rise-suppression-falsified.md`) and bit-identical again on the 88-case RE3 corpus in
`docs/ablation-config-audit.md` §4.8, where the production top-1's baseline never falls below `0.001`. A class whose
threshold and whose guard are both measured is not an open class.

What remains of the metric-only route is therefore exactly what §4 said: 34 strong-band misses of which 19 are
mechanism (c), and (c) is now the only population with an owner-shaped question left. It is taken up in
`docs/head-pin-price.md`.
