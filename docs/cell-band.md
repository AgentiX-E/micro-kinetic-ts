# The fault-free band, estimated from the corpus it ranks

**Status:** built, measured on RE1, and **rejected as a scoring input**: with a band its own channels can be read from,
the pass's entire effect on that suite is a rank-1↔rank-2 interchange that costs **7 cases** (§9). Sections 1-7 are the
pre-registration, written before the artifacts existed and kept as written; §8 and §9 are the two readings, and the
second one is the answer.

## 1. The gap this closes

`containmentOrder` is the engine default (`DEFAULT_CONTAINMENT_ORDER = true`). It compares ADJACENT positions of the
fused ranking against the **direct** call edges between the two services, and it reads one instrument no scoring term
produces: `containmentExcursions`, a per-service flag that says the service's latency left the band it holds when
nothing is wrong. `latencyExcursions` answers an **empty map** when the engine has no `faultFreeProfile`, and the pass
then returns the fused order unchanged — silently, from inside a pass that was asked for.

Every RCAEval artifact this repository has published therefore carries:

```
containmentOrder=true failureContainment=true containmentExcursions=absent
```

and the published **666 / 735** is a pure term-vector reading. On FSE'26 the same pass with a profile is worth
**+2.95 pp** (1 073 → 1 115, 47 cases gained, 5 lost), which was the only measurement the pass had when this section
was written. The pass has never run on the corpus that decides the goal, because that corpus has no profile:
`--fault-free-profile` is on
the dispatch census's refused-by-design list, and it is refused for a good reason — a dispatch that could name a FILE
could name a stale one, and a band fitted on another corpus reads as a measurement of this one.

## 2. What the corpus already contains

RCAEval injects each fault midway through the case's own telemetry window: of 701 cases with a readable
`inject_time.txt`, the anchor sits at the span's midpoint in **all 701**. So every case carries a **fault-free
pre-segment** — the window before its own injection — and a cell of 125 cases is 125 fault-free windows of one
deployment. That is the same estimator `build-fault-free-profile` applies to FSE'26 (one window per case, median of
medians, robust band), one corpus over.

`--fault-free-band corpus` estimates the band from the corpus the run is about to rank, which is why it is a **mode**
rather than a path: the word can only mean "the corpus this run reads", so it cannot name a stale artifact and the
census's refusal is not weakened — it is avoided.

## 3. Why per CELL, and not per system

The suite decides the window's length: 720 s on RE1's OnlineBoutique and SockShop, 960 s on RE1's TrainTicket,
1 440 s on RE2/RE3, 1 800 s on RE3's TrainTicket. A band's scale is a WITHIN-window dispersion, so pooling windows of
two resolutions would average two statistics and call it one. Per cell also makes the band a function of the cell and
of nothing the dispatch can vary: the same case scored under `--suite re1` and under `--suite all` is scored against
the same band.

## 4. What the band is NOT

- **Not a label leak.** The estimator reads only `timestamps < anchor` — never the post segment, never the ground
  truth. A test asserts that a case whose post segment is multiplied by 100 leaves the centre bit-identical.
- **Not a per-case leave-one-out.** A case's own pre-segment does contribute to the band it is scored against, which
  pulls the band's centre toward that case's resting level and therefore makes the case LESS likely to fire. The
  error runs against the gain the experiment is looking for, which is why it is acceptable rather than repaired.
- **Not silent when empty.** A cell whose band publishes no channel is REFUSED by name, with its case and anchor
  counts: an empty profile is not a small one — the pass would run against it and publish the control's order under a
  line saying the band was measured.

## 5. The instrument

| file                                                        | role                                                                                                                                          |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/kinetic/src/benchmarks/loaders/rcaeval-loader.ts` | `loadMetricSnapshot` — the two fields a band is estimated from (series + resolved anchor), built by the same converter `toBenchmarkCase` uses |
| `benchmarks/src/cell-band.ts`                               | `buildCellBands` — one band per cell, streamed one case at a time, with the three refusals; `formatBandCoverage`                              |
| `benchmarks/src/band-ab.ts`                                 | the paired A/B: builds both arms, **refuses to pair them unless their configuration lines differ in exactly one token** — the band's          |
| `benchmarks/src/run-band-ab.ts`                             | the entry point: two processes, then the table                                                                                                |
| `.github/workflows/benchmark-rcaeval.yml`                   | job `rcaeval-re1-band`, dispatch-only: one invocation, both arms, one artifact                                                                |

The single-token refusal is the part worth reading twice. The `signals:` line is 1 200 characters and the difference
between the arms is one word in it; an A/B read by eye across two artifacts cannot tell "the band moved this cell"
from "the embedding backend degraded between the arms". So the comparison is token-wise, and a second difference — a
weight, a floor, a backend — fails the run rather than producing a table.

## 6. The pre-registration

**Prediction.** On RE1 the pass will move at least one cell, and the expected direction is **up on TrainTicket**. The
reason is the same one that made the pass worth +2.95 pp on FSE'26: a fault whose latency rise CONTAINS its callee's
should be ranked below that callee, and the excursion flag is what lets the pass tell an abnormal caller from one that
was always slow. TrainTicket is the cell where the topology is largest (63-69 nodes) and where the term vector's own
head is most often a caller; OnlineBoutique and SockShop are 11-15 nodes, where a containment reversal has fewer
positions to move through.

**Falsifier.** The band is built, its coverage is printed on the run's transcript, `containmentExcursions=measured
(corpus)` reaches the artifact's line, and the paired table answers **0 / 0 on every cell**. That outcome would say
the pass has no purchase on this corpus even with its input, which is a stronger and more useful statement than the
current "no band" — and it would retire the pass's golden claim rather than leaving it untested.

**Kill rule.** If the falsifier holds, the pass stays ON (it is the FSE'26 default and that corpus measures it) but
`docs/sota-comparison.md` stops describing the golden reading as "one instrument short" and states instead that the
instrument was supplied and moved nothing. The band is then read only by the fault-free WEIGHT term, which ships at 0
and is a separate axis with its own ladder.

**Cost.** One dispatch, two RE1 runs (375 cases each), no LLM calls, no new corpus download. The band's own pass reads
`metrics.json` only, which is why the estimator has a dedicated loader method rather than a flag on `loadCase`: on
this corpus `loadCase` also parses 17 000 log rows and 10 000 spans per case that a latency band reads nothing from.

## 7. What this does not decide

Whether `pin(stratify(score))` is the right published function (`docs/pass-ledger.md`); whether the flow pass's 18/17
losses on FSE'26 have a single mechanism; and whether the label prior's `tail` jurisdiction should be armed on RE1 at
all — the prior is a separate axis with its own history, and this experiment moves the band only.

## 8. The first reading, and the second silence it exposed

Run `49125888155` job `rcaeval-re1-band` measured both arms on commit `8e0f678`. The band was built and read:

```
Fault-free band (per cell): OnlineBoutique:RE1 125c/125a 14svc/84ch/124w,
                            SockShop:RE1 125c/125a 15svc/62ch/125w,
                            TrainTicket:RE1 125c/125a 64svc/241ch/125w
signals: … containmentExcursions=absent          (control)
signals: … containmentExcursions=measured(corpus) (band arm)
```

and the two term dumps are **byte-identical** (`8cc645a7b6…`, the same hash as the published anchored RE1 dump). So the
falsifier in §6 fired: 0 moved, on 387 published channels, with the band demonstrably reaching the engine.

**But the falsifier's interpretation was wrong, and the reason is a second defect.** `latencyExcursions` reads a channel
only if `isLatencyChannel(label)` is true, and that predicate knew FSE'26's two names for a request's elapsed time
(`http.server.request.duration`, `hubble_http_request_duration_*`). RCAEval spells the same quantity `latency`,
`latency-50`, `latency-90`. On this corpus the predicate therefore answered **false for every channel**, the
excursion map came back empty, and the pass returned the fused order unchanged — for the second time, for a different
reason, and the two silences look identical from outside: an empty map.

What made them distinguishable is the coverage line. An empty excursion map has two possible producers — no profile, or
no channel the pass can read — and the band arm eliminated the first by printing 387 channels over 93 services. The
second was then a claim about the predicate, checkable in one line.

**The fix, and why it cannot move an FSE'26 number.** `isLatencyChannel` now ORs in `isLatencyMetric`, the predicate the
latency term has used on RCAEval all along (`label.startsWith('latency')`), imported rather than re-spelled. The union
is inert on FSE'26 by measurement, not by argument: the FSE'26 profile this repository has on disk carries **54 channel
labels and not one begins with `latency`** — and the excursion can only read a channel the profile carries, so the
union changes no FSE'26 excursion. Both halves are asserted in `containment-order.test.ts`.

**A harness defect found by the same run.** The wrapper demanded each arm's transcript from a FILE
(`rcaeval-re1-bandcontrol-results.txt`) that the runner has never written: the runner prints to stdout and the
workflow's own steps wrap it in `tee`, which the wrapper did not do. The step failed on `ENOENT` _after both arms had
completed_ — the dumps reached the artifact and the transcripts stayed in the job log, which is how this section could
still be written from the artifact. The contract is now `run(arm): transcript`, written beside the dumps, and the test
fixture asserts the write.

## 9. The second reading: the band is worth −7 cases, and its whole effect is one interchange

Run `49128946037`, job `rcaeval-re1-band`, commit `eea64da`, artifact `rcaeval-re1-band-ab`. The arms are one token
apart — the wrapper refuses anything else, and it did not refuse — the band is built per cell exactly as §8 prints it,
and the two dumps now **differ**: control `8cc645a7b6…` (the published anchored RE1 hash) against band `39e539ef5f…`.
So the pass fired, on channels it can read.

| cell                 |   n | control | band |  Δ | both | gave | cost | neither |
| -------------------- | --: | ------: | ---: | -: | ---: | ---: | ---: | ------: |
| `RE1:OnlineBoutique` | 125 |     113 |  110 | −3 |  109 |    1 |    4 |      11 |
| `RE1:SockShop`       | 125 |     119 |  118 | −1 |  118 |    0 |    1 |       4 |
| `RE1:TrainTicket`    | 125 |     113 |  110 | −3 |  107 |    3 |    6 |       9 |
| **total**            | 375 | **345** | **338** | **−7** |  334 |    4 |   11 |      24 |

control 92.00%, band **90.13%**, net **−7 cases** (gained 4, lost 11), reachability unchanged (`reachChg 0`, two cases
unreachable in both arms). `gave − cost = 4 − 11 = −7` and `both + cost = 334 + 11 = 345` close the table.

**It is not a scoring change; it is a transposition.** The score vector is identical in **all 375** cases — the pass only
permutes. **72 cases (19.2%)** come out in a different order, and of those the truth moved down one position in 11, up
one in 5, and not at all in 56 (the reordering happened below it). The deepest displacement of any top-5 member is 2,
in three cases. What that produces is one line of cutoffs:

| cutoff  | control |    band |       Δ |
| ------- | ------: | ------: | ------: |
| `AC@1`  |  92.00% |  90.13% | −1.87pp |
| `AC@2`  |  97.07% |  97.33% | +0.27pp |
| `AC@3`  |  97.87% |  97.87% |      0  |
| `AC@5`  |  99.20% |  99.20% |      0  |
| `Avg@5` |  97.01% |  96.69% | −0.32pp |

`AC@5` identical to the digit: **every case the pass moved is still inside the top two**, before and after. The pass's
entire purchase on RE1 is a rank-1↔rank-2 interchange, and it takes the wrong side of it 11 times out of 15.

**The 15 are not scattered: the pass obeys its own law and the law is what fails.** In all 11 demotions the truth is a
**caller** of the service it lost the head to (`checkoutservice → emailservice`, `orders → payment`,
`ts-order-service → ts-travel-service`, `ts-train-service → ts-route-service`, `ts-travel-service → ts-route-service`);
in all 4 promotions the truth is a **callee** of the service it passed. So the rule the pass applies at the head is
exactly its specification — **the upstream node of the pair yields to the downstream one** — and it applies it 15 times
out of 15 without exception.

What fails is the premise, and the premise can be stated without appeal to the engine's internals: a caller's latency
quantile **aggregates** its callee's, so under injection on either node the upstream member rises at least as much as
the downstream one. "The caller's excursion contains the callee's" is therefore a fact about the arithmetic of a call
chain, not a fact about causality, and reading it as "the container is the symptom" is correct only in the
downstream-fault direction. That is the direction FSE'26's faults are dominated by, which is why the same rule is worth
+2.95pp there and −1.87pp here; the two readings do not contradict each other, they are the two signs of one prior.

The losses are concentrated: **8 of the 11 demotions are `disk`** (which on RE1 is scored against latency, the corpus
carrying no disk metric), 2 `cpu`, 1 `mem`; and the fault type that gains is `loss`, all three of its promotions on
TrainTicket, two of them `ts-route-service`.

| cell            | fault | control | band |   Δ |
| --------------- | ----- | ------: | ---: | --: |
| `OnlineBoutique`| disk  |      24 |   22 |  −2 |
| `OnlineBoutique`| mem   |      25 |   24 |  −1 |
| `SockShop`      | disk  |      25 |   24 |  −1 |
| `TrainTicket`   | cpu   |      25 |   23 |  −2 |
| `TrainTicket`   | disk  |      25 |   21 |  −4 |
| `TrainTicket`   | loss  |      18 |   21 |  +3 |
| the other nine  |       |         |      |   0 |

**What the −7 is, statistically.** The delta is a paired count over a fixed corpus, so "−7" carries no sampling error
at all: on these 375 cases the band costs 7. Whether the *direction* generalises is a different question, and the only
exchangeable statistic on offer is a sign test over the 15 head-crossing cases — `P(X ≤ 4 | n = 15, p = ½) = 1 941/32 768
= 0.0592`. That is suggestive and it is not significant at 0.05, which is the honest description: the aggregate is
measured, the sign is not yet established as a property of the corpus family.

**Verdict, against the pre-registration.** §6's falsifier was "0/0 on every cell"; it did not fire. §6's prediction was
"at least one cell moves, expected up on TrainTicket"; the first half held and the second half failed on all three
cells, including the one it named. The kill rule is therefore superseded by the stronger one these numbers earn:

> **The band is not adopted in any scored path.** `--fault-free-band corpus` stays reachable only from the
> `rcaeval-re1-band` A/B job, so no published cell can acquire it by accident, and the pass keeps its default and its
> FSE'26 role, where it is measured and positive.

**What would reopen it.** A discriminator on the **pair**, not on one node: the current reading compares a callee's
excursion against its caller's, and that comparison is satisfied by aggregation alone. Anything that subtracts the
callee's contribution from the caller's before comparing would be measuring containment rather than depth — and it
would have to clear these 15 cases before it may be screened anywhere else.

## 10. What changed in the published claims

`666/735` stands and is now the **measured-best** configuration on this corpus rather than an instrument-short reading:
the sentence "the pass has never run on the corpus that decides the goal" is retired, and what replaces it is stronger
— the instrument was supplied, and it costs 7 cases, so the best configuration withholds it. The pass is reclassified
from an instrument to a **topology prior** worth +1.05pp on FSE'26 (15 cases, `docs/sota-comparison.md` §0p-ix), and
any corpus that supplies a band must now measure it before adopting it. None of this touches the H2 residual
(`docs/containment-order.md`), which consumes excursions as **measurements** and never as an ordering.

## 11. Pre-registration: the unit was the defect, or the premise was — one arm decides

§9 left a reopening condition and it was not a metaphor: *"a discriminator on the **pair** — the callee's
contribution subtracted from the caller's before comparing"*. This section states the arm that does it, and what
would count as its refutation, **before any artifact exists**.

### The mechanism, stated as arithmetic

The pass compares two **excursions**, and an excursion is a departure divided by a band width:

```
excursion(v) = departure(v) / (2·σ·scale(v))        σ = 3 on both corpora
```

The division is not neutral. On RE1 a 5 ms service (emailservice) has a band width of a few tenths of a
millisecond, and a 500 ms service (checkoutservice) has one of tens. So 3 ms added to the first reads **2.8 band
widths** and 30 ms added to the second reads **0.25** — and the pass, which inverts when the callee's number is the
larger, hands the head to the small service. That is the shape of all eleven demotions in §9 and it needs no
hypothesis about co-located faults to explain: **two services' excursions are two ratios with different
denominators, and the rule reads them as two measurements of one quantity.**

The quantity a call chain actually propagates is the **departure** — a caller waiting on its callee adds nothing of
its own, so `departure(callee) > departure(caller)` is the containment signature read in the unit the containment
happens in. That is the arm.

### What was built

- `latencyMeasurements` walks each service's latency channels once and returns **both** columns — the excursion in
  band widths and the departure in the channel's own units — taken from the **same channel**, the one whose
  excursion is the largest. `latencyExcursions` is now a projection of that map, so the two cannot drift.
- `FaultPropagationGraph.containmentDepartures` carries the second column, attached by the same walk that attaches
  the excursions (one measurement, not two).
- `ContainmentOrderInput.comparisonScale` is `'band' | 'absolute'`. **`'band'` ships**, so every published cell
  replays bit-identically; `'absolute'` compares the two departures and refuses a side that was not measured as
  `unmeasured` rather than falling back to band widths.
- The floor (`minCalleeExcursion = 0.1`) stays in band widths under both arms, because it asks a significance
  question about **one** service and significance is denominated by that service's own band.
- `--containment-scale` is a MODE on the golden runner, printed unconditionally on the configuration line
  (`containmentScale=band|absolute`), and `benchmarks/src/run-containment-scale-ab.ts` runs **three arms** in one
  process — no band, band in band widths, band in channel units — refusing to compare a pair whose lines differ in
  anything but the axis being moved.

### The prediction

The eleven demotions are callers, so their departures are the larger ones by construction of the hypothesis: the
caller did not move much in its own units and the callee did not move much in absolute terms either. Therefore:

1. the absolute arm recovers **at least six of the eleven** demotions;
2. it loses **at most one of the four** promotions, because those are callees that genuinely added the delay;
3. net **≥ +5 cases** on the cell total, i.e. **338 → ≥ 343** of 375, and `AC@2` does not fall below the control's
   97.07 %.

### The falsifiers

- **F1 — the unit is not the mechanism.** The absolute arm's dump is byte-identical to the band arm's (no case
  moves at all). Then the division was not what produced the eleven, and since §401 already established that the
  rule is applied exactly as specified and that the demoted truth is always the caller, the *premise* is what fails:
  the pass is retired on this corpus, not deferred again, and the reopening condition is withdrawn rather than
  re-stated.
- **F2 — the unit is not enough.** The arm moves cases but nets ≤ 0. Then neither comparator separates containment
  from depth here, and no further containment work is done on RCAEval; the pass keeps its FSE'26 role, where it is
  measured and positive (+2.95 pp).
- **F3 — the harness is not the instrument.** Any pair of arms whose configuration lines differ in a second field
  fails the run rather than producing a table; that is a refused experiment, not evidence either way.

### What this does NOT decide

Nothing about FSE'26: `--containment-scale` is unreachable from that workflow, so no cell there can acquire the arm
by accident, and its +2.95 pp is a reading of the shipped comparator on a corpus whose faults point the other way.
Nothing about the estimator: the band was never under test here. And nothing about competitors, whose retrieval and
rerank splits are theirs to state.

### Cost

Three arms of RE1 in one job: 3 × 375 cases, 0 LLM calls, 0 embedding calls beyond the topology resolution every
RCAEval run already does, **¥0**, one hour of runner time. Job `rcaeval-re1-scale`, artifact
`rcaeval-re1-scale-ab`.

### Adjacent literature, checked before the arm was dispatched

**StableRCA** (arXiv:2606.05636, June 2026) solves the same discrimination graph-free, and its formulation is the
non-parametric form of what this arm approximates linearly: it selects a **local Markov boundary** for each
candidate and ranks by an importance-weighted **relative risk variation** of the candidate's conditional
distribution between the normal and the anomalous regime — i.e. it asks how much a variable's own mechanism moved
*after conditioning out its neighbours*, which is exactly the question `departure(callee) − departure(caller)` asks
with a subtraction. Two consequences for this repository, neither of them a claim:

1. The arm is the **cheapest** available test of the discrimination, not the best one. A zero or negative reading
   (F1/F2) refutes the linear proxy and the call graph's adjacency as sufficient statistics — it does **not**
   refute the conditional-shift formulation, which is what StableRCA's own theorem is about.
2. If the arm reads positive but small, the conditioning set is the next lever, and the call graph already supplies
   one (the direct callees' departures, not only the adjacent one). That is a different iteration and it would have
   to be screened on the same 15 head-crossing cases before anywhere else.

## 12. The reading: +1 case, and the unit is a coin flip where it disagrees

Run `49136538613`, job `rcaeval-re1-scale`, commit `5c7b6d6`, artifact `rcaeval-re1-scale-ab`. The three config
lines are one and two tokens apart and the guards did not refuse them. The band arm reproduces §9 to the digit
(110 / 118 / 110 = **338**), so the configuration-line change that added `containmentScale=` moved nothing — the
drift check held.

| cell                 |   n | no band | band | absolute | absolute − band |
| -------------------- | --: | ------: | ---: | -------: | --------------: |
| `RE1:OnlineBoutique` | 125 |     113 |  110 |  **113** |              +3 |
| `RE1:SockShop`       | 125 |     119 |  118 |  **119** |              +1 |
| `RE1:TrainTicket`    | 125 |     113 |  110 |  **107** |              −3 |
| **total**            | 375 | **345** |  338 |  **339** |          **+1** |

| comparison          | both | gave | cost | neither |  Δ | arithmetic check |
| ------------------- | ---: | ---: | ---: | ------: | -: | ---------------- |
| band → absolute     |  335 |    4 |    3 |      33 | +1 | 338 = 335+3, 339 = 335+4 |
| no band → absolute  |  338 |    1 |    7 |      29 | −6 | 345 = 338+7, 339 = 338+1 |

| cutoff  | no band |    band | absolute |
| ------- | ------: | ------: | -------: |
| `AC@1`  |  92.00% |  90.13% |   90.40% |
| `AC@2`  |  97.07% |  97.33% |   97.33% |
| `AC@3`  |  97.87% |  97.87% |   97.87% |
| `AC@5`  |  99.20% |  99.20% |   99.20% |
| `Avg@5` |  97.01% |  96.69% |   96.75% |

`AC@3` and `AC@5` identical to the digit across all three arms: **the unit, like the band, only ever moves a case
across the head.** 29 cases come out in a different order under the absolute arm than under the band arm, and 53
differ from no band at all — but every one of them is still inside the top two.

**The pre-registration failed on all three clauses.** §11 predicted ≥ 6 of the 11 demotions recovered, at most 1 of
the 4 promotions lost, and a net of ≥ +5. The arm recovered **4**, lost **3**, and netted **+1**. Neither falsifier
fired as written — F1 (`no case moves`) did not, because 29 did, and F2 (`net ≤ 0`) did not, because +1 > 0 — and
that is the more interesting outcome: **the unit is a real part of the mechanism and still not a discriminator.**

**Where it is right, and it is exactly where the scale gap is.** On OnlineBoutique and SockShop the absolute arm
returns to the no-band count **exactly** (113 and 119) and loses nothing: all four demotions in those two cells are
a caller whose callee is a service an order of magnitude smaller (emailservice at 5 ms behind checkoutservice at
500 ms), and comparing milliseconds instead of band widths refuses the inversion every time. That is the arithmetic
of §11 confirmed on the four pairs where it is unambiguous.

**Where it is wrong, and it is where the two units disagree.** In TrainTicket the arm gives up **6** cases against
no band, and the three it gives up that the band arm had right are all *promotions*: `ts-route-service` under
`loss` (twice) and `ts-travel-service` under `loss`. Those are callees that genuinely added the delay, and the
absolute unit refuses them because their callers added nearly as many milliseconds. So the seven head-crossing
pairs on which the two units disagree split **4 to the absolute arm and 3 to the band arm** — and that split is the
whole finding:

> **On the pairs where the two comparators disagree, the outcome is 4–3. A 4–3 split over seven pairs is not a
> discriminator; it is a coin flip.** The scale gap between a pair's two baselines carries no information about
> which end of the pair is the source, and any rule that reads the gap — in either unit — is reading noise.

**The seven demotions that survive both units are the real problem, and they are not a magnitude problem.** In
`checkoutservice_mem_4`, `ts-order-service_cpu_3/5`, `ts-train-service_disk_2` and `ts-travel-service_disk_2/4/5`
the callee's departure exceeds the caller's *in milliseconds as well as in band widths*, and the truth is still the
caller. No comparison of these two numbers, in any unit, can invert those pairs correctly — which closes the
"magnitude" line of attack that §9 opened and §11 armed. What is left is a test that is not about magnitude at all:
whether the **callee's own internal channels** (its cpu, its mem, its disk I/O) left their bands, which is a
statement about the callee being a *source* rather than a *carrier*. That is the next mechanism and it is not
pre-registered here.

**Verdict.** The arm is **not adopted**: it fails its own pre-registered bar and it does not clear the band arm it
was built to replace, so `--containment-scale` stays reachable only from `rcaeval-re1-scale` and the shipped
comparator is unchanged. `666/735` does not move. The unit axis is now **closed with a measurement** rather than
deferred: the disagreement zone is a coin flip, and the surviving failures are not magnitude failures at all.

**What would reopen it.** A **domain** screen rather than a magnitude one: `disk` accounts for eight of the eleven
demotions, and a `disk` fault on a pod stresses the node's I/O, so two pods on one node move together with no call
between them. A per-case **co-movement** test — both ends' latency rise with a bounded ratio while neither one's
internal channels are independently out — is the shape that could separate a shared domain from a propagated
delay, and it needs no new corpus artifact: the excursion map already carries every channel.

## 13. The source screen: pre-registration, written before the artifact exists

§12 closed the unit axis with a measurement and named what is left: **the seven demotions that survive both units
are not magnitude failures**, so what remains is a statement about the callee being a **source** rather than a
**carrier**. This section pre-registers the arm that makes that statement, before any artifact of it exists.

### 13.1 What the arm is, and what it is not

A pair that has already qualified on latency — callee further out than caller, callee past the noise floor, the
pair's own interface recorded — is **additionally** required to have left a reading on one of the **callee's own
channels**:

```
own(v, c) = [ max over the post-injection window of |x − centre_c|  >  σ · scale_c ]      c ∉ latency ∪ demand
sources(v) = max over c of  own(v, c) ? log(1 / q_c) : 0                                   (the surprise, NARROWED)
```

The map is the fault-free **surprise** this repository already publishes across every channel
(`pruning/fault-free-surprise.ts`), read at a scope that excludes the two channel families that are not the
service's own account: `latency*` is what it was seen to deliver and `workload` is what it was handed. The three
states are the design:

| `sources(callee)` | what it means                                     | what the pass does                |
| ----------------- | ------------------------------------------------- | --------------------------------- |
| **absent**        | none of the callee's own channels could be priced  | the screen is **silent**          |
| **`0`**           | measured, and nothing it spent left its band       | the pair is refused, `carrier-callee` |
| **`> 0`**         | at least one own channel fired, by the band's rule | the pair keeps its decision       |

**There is no threshold to tune.** `0` is the profile's own boundary — a channel fires when its extreme passes
`σ · scale` — so the screen asks a yes/no question the band has already answered. A positive floor in nats would be
a number with no derivation, which is exactly what the comparison-unit axis was refused for in §12. The screen is a
**conjunction**, never a substitution: it can only turn an inversion into a refusal, so its cost is bounded by the
inversions the shipped rule already makes.

**What was NOT implemented, and why.** §12's closing paragraph also described a *co-movement* half — both ends'
latency rising with a bounded ratio. That half is not built: a ratio bound is a tuned number with no derivation,
and the ratio of the two departures was measured in §12 as a **4–3 coin flip** over the seven pairs where the two
units disagree. A screen that reads a quantity already measured to carry no information would be fitting the seven
cases, not testing a mechanism. The half that is built is the one §12 named second — "does the callee's own
internal channel leave its band" — and it is the half that decides.

### 13.2 The predictions, written before the run

The population is the fifteen head-crossing pairs of §12: eleven demotions (truth = the caller) and four
promotions (truth = the callee). Their fault types, from the census:

| group                | n   | fault types                  | callee in the pair                    |
| -------------------- | --: | ---------------------------- | ------------------------------------- |
| demotions            |  11 | `disk` 8, `cpu` 2, `mem` 1   | emailservice 4, payment 1, ts-travel 2, ts-route 4 |
| promotions (band)    |   4 | `loss` 3, `disk` 1           | the truth: ts-route 2, ts-travel 1, productcatalog 1 |

1. **The screen refuses at least 8 of the 11 demotions.** A `disk` or `cpu` fault on the caller stresses the
   caller's own container; the callee's `cpu`/`mem` are its own account and should be quiet. The `mem` case joins
   them for the same reason. If the callee's channels move on these pairs too, the two pods share a domain at the
   metric level — which is a finding, and it is F1 below.
2. **The screen loses at most 1 of the 4 promotions.** Three of the four are `loss` faults on the callee, whose own
   **`error`** channel is part of the callee's account (a lost packet is a failed call on its interface), and the
   fourth is a `disk` fault on the callee, whose `cpu` should move. If `loss` sources are indistinguishable from
   carriers at this granularity, this clause fails and F2 fires.
3. **`screen` (band + screen) reads at least 343/375**, and **`absolute` (band + screen + common unit) at least
   345/375** — the second because the four `emailservice`/`payment` demotions are refused by the unit and the seven
   survivors by the screen, so the two corrections are complementary rather than redundant. `AC@3` and `AC@5` must
   not fall below 97.87 % / 99.20 %: the screen is a filter on adjacent pairs, and neither may move a case out of
   the top five.

**F1** — if the screen refuses **3 or fewer** of the eleven, the callee's own channels move with its caller's on
this corpus, the source/carrier distinction does not exist at this granularity, and the containment axis is
**closed on RCAEval permanently**: the pass keeps its measured FSE'26 role (+2.95 pp) and no further containment
arm is run here.
**F2** — if it loses **3 or more** of the four promotions, the screen reads resource faults and cannot read a
network one, so it is refused even if the net is positive: a rule that promotes only the faults it can see is a
rule that will invert on the ones it cannot.
**F3** — if `absolute` reads **two or more below** `screen`, the unit and the screen interact and their composition
is not additive; the composition is then not shipped even if both single-axis arms are positive.
**F4** — a pair of arms whose lines differ in a field outside that pair's axis is a refused experiment, not
evidence either way. The instruments assert this before any table is printed.

### 13.3 What is not claimed, and what is owed

- **No number.** The arm is dispatched (job `rcaeval-re1-source`, artifact `rcaeval-re1-source-ab`, four arms:
  no band / band / band+screen / band+screen+unit), not read.
- **Nothing about FSE'26.** `--containment-source-screen` is unreachable from that half, the shipped comparator's
  +2.95 pp stands, and a screen that helps here could cost there: the FSE'26 pass gains 47 against 5, so a filter
  can only remove gains. That is why the screen ships `off` and is reachable from one dispatch-only job.
- **Nothing about `disk` as a fault DOMAIN.** The eight `disk` cases are eight cases: the screen tests the
  source/carrier reading, not a node-topology hypothesis. If F1 fires, the domain hypothesis is not thereby
  confirmed — it is left untested, because this corpus carries no node attribute to test it with.
- **Owed next**, if the arm holds: the screen becomes the third member of the rerank stage, `containmentSourceScreen`
  gets a real dispatch input rather than a literal, and the FSE'26 half is re-read under it — a filter that earns
  +9 here and −2 there is a corpus-specific rule and has to be said to be one.

## 13.4 The readout, and the two mistakes it found before the artifact existed

The arm was dispatched and its screen column read **exactly** the band column: 338 against 338, nought gained,
nought lost. That is not a result, it is two results wearing one number — the screen refused nothing because every
callee had left a reading of its own, or it refused nothing because the corpus could not price **any** callee's own
channels at all — and no artifact this repository published could tell them apart, because
`applyContainmentOrder` discards the verdicts and the ranking dump records an answer rather than an examination.

### The instrument, and why it is a replay

`--containment-pairs` writes one row per case: the configuration the sweep ran under, and one entry per adjacent
pair that carried a call edge — the decision, the two excursions and the two own-channel surprises. It re-walks
`inspectContainmentOrder` over the graph the engine already built, which is the same construction
`containment-replay.ts` uses on the FSE'26 half: one implementation of the rule, and the artifact carries its
arguments. It is carried by all four arms, including the two whose screen is `off`, because the arm's switch decides
whether the pass **consults** the map and the census records what the map said either way — a reading taken
afterwards must not need a third dispatch.

The reader is `benchmarks/src/containment-pair-study.ts`, and it keeps three things apart that one denominator would
fuse:

| field | meaning |
| --- | --- |
| `ownStates.quiet` | the callee's own channels were **measured** and nothing moved |
| `ownStates.moved` | measured, and at least one channel left its band |
| `ownStates.absent` | the profile could not price any of them — **not** evidence of quiet |
| `quietInversions` | an inversion **and** a quiet callee: the only pair a source screen can refuse |

### Two mistakes, both in this repository's own instruments

1. **The census walked a different rule from the pass it is a census of.** It supplied the failed-interface record
   only when the graph carried one, so a graph with no record fell into the *rule-out* arm — and reported
   `inverted` where the engine had published `excursion-licensed`. The pruner passes
   `graph.failedInterfaces ?? EMPTY`, and the census now passes the same fallback. The two walks are
   distinguishable on this corpus, so the test asserts **both** on one graph rather than naming a label: the
   fallback is held by something that fails if it is removed, not by a comment saying it matters.
2. **A docblock called an absent record a veto.** Under the shipped `licenseByExcursion` it is not: the record
   declines to license, the pair falls through to the excursion licence, and it is published as
   `excursion-licensed`. The word "veto" describes the licence-`false` arm, which is why `no-failed-interface`
   cannot appear in a census of a shipped run at all.

Both were found by writing the reader, not by running the arm — which is the reason the reader exists before the
artifact does.

### What the readout decides

Unchanged from §13.2, and stated again here so the number cannot choose its own rule afterwards:

- **F1** — the four arms record **≤ 3** `carrier-callee` pairs in total: the callee's own channels move with its
  caller's on this corpus, the source/carrier distinction does not exist at this granularity, and the containment
  axis closes on RCAEval permanently. The pass keeps its FSE'26 role.
- **Otherwise** — the screen is adopted **behind a real dispatch input** (2 days, ¥0), and the FSE'26 half is
  re-read under it, because a filter that earns here can only remove gains there.

One number is printed that is **not** a defect count: `cases diverged`, the cases where the control's quiet-callee
inversions and the screened arm's refusals differ. A refusal leaves the pair in place, so the screened arm's next
comparison is a different pair from the control's; equal totals would be a coincidence, and the divergence is the
measure of how far the walk left the control's path.

### 13.5 The first reading was zero, and zero was impossible

The four-arm dispatch carrying `--containment-pairs` completed on 2026-12-14 (`49183431286`) and the census read:

| arm | cases | no band | no edge pair | pairs | inversions | refusals |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `noband` | 375 | 375 | 0 | 0 | 0 | — |
| `band` | 375 | 0 | 159 | 347 | **0** | 99 in-band, 92 not-larger, 156 unmeasured |
| `screen` | 375 | 0 | 158 | 348 | **0** | the same, plus 1 `carrier-callee` |
| `absolute` | 375 | 0 | 150 | 369 | **0** | 99 in-band, 115 not-larger, 155 unmeasured |

Zero inversions on all four arms, on a corpus where the band arm reads 338 against the no-band arm's **345**. Zero is
not a small number here — it is impossible. The pass moved **sixteen heads**, so it inverted at least sixteen pairs.

The census was examining the wrong list. It replayed `inspectContainmentOrder` over
`DiagnosedCaseRecord.ranking`, which is the pass's **output**: the pass permutes the list it receives, so an inverted
pair sits in the correct order afterwards, and — when the inversion reversed the direction of the call edge — `b → a`
is not a call edge at all, so the pair is not examined and not recorded. The 159 `no-edge-pair` cases are where that
happened. **The instrument could not see the event it was built to count**, and it reported the blindness as a zero.

The remedy is one this repository had already written down twice — *report the list, do not recompute it*.
`analyzeWithFusion` has returned `passInput`, the order the relational passes were handed, since the flow pass made
the published head unreconstructible; the FSE'26 runner has read it since. The golden half goes through the generic
`IRCAEngine`, whose `analyze` returns the answer alone, so the list was never carried.
`IRCAEngine.analyzeWithPassInput` is that reporting: optional, because an engine with no relational pass has nothing
to report, and absent is a **state** (`no-order`) rather than a fallback — a fallback to `ranking` would reintroduce
this defect on exactly the runs where nobody looks.

## 13.6 What the zero changes about the arm

Nothing about the hypothesis, and everything about the instrument. The four arm-level readings stand — 345 / 338 /
338 / 339, and `absolute` is still +1 over `band` — because those are the runner's own numbers. What was missing was
the examination underneath them, and the census that was supposed to supply it measured its own answer instead.

The F1 rule is unchanged and still unread: the counts that decide it (`carrier-callee` pairs; quiet-callee inversions
on the control) were zero for a reason that had nothing to do with the corpus. The re-dispatch carries the fix, and
its prediction is falsifiable before it lands: the `band` arm must report **≥ 16** inversions, because sixteen heads
moved and a sweep moves a head only by inverting the pair that holds it.

## 14. The reading: F1 fires, and the screen refused one pair in 375 cases

Dispatched 2026-12-14 on `3be755f0` (run `49185226808`, job `rcaeval-re1-source`, artifact
`rcaeval-re1-source-ab`), the four arms carrying both the ARM reading and the pair census. The first census of the
same arms read zero inversions for the reason §13.5 records; this one is taken over the list the pass was handed.

### 14.1 The arms

| arm | examined pairs | inversions | quiet-callee inversions | RE1 AC@1 |
| --- | ---: | ---: | ---: | ---: |
| `noband` | 0 (no band in 375 cases) | — | — | **92.0 %** (345/375) |
| `band` | 432 | **85** | **1** | 90.1 % (338/375) |
| `screen` | 432 | 84 | 0 | 90.1 % (338/375) |
| `absolute` | 427 | 58 | 0 | 90.4 % (339/375) |

The census's falsifiable prediction is met: the `band` arm reports **85** inversions where §13.6 required at least
sixteen, and sixteen is exactly the number of heads it moved against `noband`.

### 14.2 The decisions, and the one that matters

| decision | `band` | `screen` | `absolute` |
| --- | ---: | ---: | ---: |
| `excursion-licensed` | 85 | 84 | 58 |
| `carrier-callee` | — | **1** | — |
| `not-larger` | 90 | 90 | 113 |
| `callee-in-band` | 101 | 101 | 101 |
| `unmeasured` | 156 | 156 | 155 |
| `no-failed-interface` / `inverted` | 0 | 0 | 0 |

Two facts are visible here that no arm-level number could give:

- **The interface record never spoke.** Not one pair was licenced by a failed interface, and not one was refused by
  its silence: on this corpus `failedInterfaces` is empty for every case, so the pass's `+15 / −0` interface
  requirement has never been active on this half, and every inversion published here is `excursion-licensed`. The
  FSE'26 result does not transfer to RCAEval, and this is what that looks like in an artifact.
- **The carrier signature exists, and is almost never where the pair is.** Across 432 examined pairs the callee's own
  channels were measured and quiet **6** times (1.4 %), measured and moving **426**, and unmeasured **0**. Of those
  six, five were pairs the measurements had already refused (`unmeasured` or `not-larger`), where the screen is never
  consulted; exactly **one** was a qualified inversion.

### 14.3 F1 fires

The pre-registration (§13.2) is explicit: **≤ 3 refusals** in the four arms closes the containment axis on RCAEval
permanently. The arms recorded **one** — `re1ob_productcatalogservice_disk_1`, pair `checkoutservice → emailservice`,
upper excursion 3.42 and callee 10.68, callee's own-channel surprise exactly `0` while the caller's was 0.211. That
is the carrier signature in its textbook form, it is the only one in 375 cases, and refusing it changed no cell
(338 → 338).

The seven demotions that motivated the arm are the decisive part, and each one is recorded with its numbers:

| case | pair the pass inverted | callee's own-channel surprise |
| --- | --- | ---: |
| `re1ob_checkoutservice_mem_4` | `checkoutservice → emailservice` | **0.241** |
| `re1tt_ts-order-service_cpu_3` | `ts-order-service → ts-travel-service` | **0.144** |
| `re1tt_ts-order-service_cpu_5` | `ts-order-service → ts-travel-service` | **0.144** |
| `re1tt_ts-train-service_disk_2` | `ts-train-service → ts-route-service` | **0.016** |
| `re1tt_ts-travel-service_disk_2` | `ts-travel-service → ts-route-service` | **0.048** |
| `re1tt_ts-travel-service_disk_4` | `ts-travel-service → ts-route-service` | **0.048** |
| `re1tt_ts-travel-service_disk_5` | `ts-travel-service → ts-route-service` | **0.048** |

**Not one of them has a quiet callee.** Every callee in that table left its own fault-free band, so the reading the
screen tests for — "the delay arrived here, it did not start here" — is not what is happening in these cases. The
callee really did move, in both units and on its own channels, and the inversion is a wrong conclusion about the
MAGNITUDE of a propagation, not a wrong conclusion about its source.

### 14.4 The decision

**The containment axis closes on RCAEval, permanently.** `sourceScreen` ships `off`, keeps no dispatch input, and
`docs/closed-axes-register.md` §408 records the closure. What stays is the instrument: the census is a general
measurement of the pass, it is what turned "338 against 338" into "one refusal, and the seven demotions have callees
that moved", and it costs one `--containment-pairs` flag on any future arm.

What the negative result also settles, and this is why it was worth a dispatch: the eleven demotions are **not** a
source/carrier confusion, so no rule that asks "did the callee move on its own account" can remove them. The remaining
readings on that population are about magnitude and about the topology the pair sits in — the directions §12 left
open — and the corpus's own answer to both is a null so far.

## 15. What the residual error actually is, and the price of the prior's honesty

Iteration 463 read the three suites' own loss censuses — 375 + 270 + 90 cases, every miss carrying the ranking's
full order, the truth's rank and the winner's relation to it — and then replayed each suite's term dump under
weight vectors nobody dispatched. Both readings cost nothing; both change what the next experiment should be.

### 15.1 The band's error is not separable by any pair-local predicate

The four-arm A/B of §14 read `band` at 338 against `noband`'s 345. The census names the exchange rate exactly:
**4 gains against 11 losses**, and the losses are not a different kind of case from the gains.

| case | pair the pass inverted | caller excursion | callee excursion |
| --- | --- | ---: | ---: |
| `re1tt_ts-route-service_loss_3` | `ts-travel → ts-route` | 46.00 | **91.29** |
| `re1tt_ts-route-service_loss_5` | `ts-travel2 → ts-route` | 59.50 | **84.78** |
| `re1ob_productcatalogservice_disk_5` | `recommendation → productcatalog` | 14.41 | **31.91** |
| `re1tt_ts-travel-service_loss_5` | `ts-admin-travel → ts-travel` | 41.13 | **137.51** |
| `re1tt_ts-travel-service_disk_2` | `ts-travel → ts-route` | 0.00 | **1.00** |
| `re1tt_ts-travel-service_disk_4` | `ts-travel → ts-route` | 0.00 | **1.07** |
| `re1tt_ts-travel-service_disk_5` | `ts-travel → ts-route` | 0.00 | **0.66** |
| `re1ob_checkoutservice_disk_1` | `checkout → email` | 2.84 | **14.93** |

The third and fifth rows are **the same pair in the same direction**: `ts-travel → ts-route` is a GAIN in
`loss_3`/`loss_5` and a LOSS in `disk_2`/`disk_4`/`disk_5`. No predicate over the pair can separate them, because
the pair is the same object; only the magnitude differs (91.29 against 0.66–1.07 band widths), and a floor at that
magnitude would be a threshold fitted on the 15 cases it separates. This is the mechanism §14 closes the axis on,
stated in the artifact rather than inferred from a total: on this corpus the pass's error is a wrong conclusion
about a propagation's **size**, and the size is what the excursion column already publishes.

### 15.2 The residual is near-misses on nodes with no relation to the truth

The three censuses partition 39 misses as follows.

| bucket | RE2 | RE3 | reading |
| --- | ---: | ---: | --- |
| the truth is **absent from the pool** | 4 | 3 | a candidate the engine never ranked: no reweighting can reach it |
| ranked, truth at rank 2 | 7 | 6 | a head decided by a margin, not by a missing signal |
| ranked, rank 3 | 3 | 4 | |
| ranked, rank 4–6 | 7 | 5 | |
| **winner unrelated to the truth (0 hops)** | 11 | 11 | **22 of the 32 ranked misses** |

Two facts follow, and neither was visible from any published number. First, **23 of the 32 ranked misses sit at
rank 2 or 3** — the corpus's residual error is mostly a near-tie, which is why every weight ablation since §4 has
read ±1–2 cases: the terms are not missing the evidence, they are splitting it. Second, **22 of 32 have a winner
with no call edge to the truth at all** — not a caller (8), not a callee (2), but a node in another region of the
graph. The propagation-geometry family of mechanisms — the containment order, its unit, its source screen — can
address at most 10 of them, which is the strongest statement yet that closing that axis was right.

The 7 absent-from-pool cases are the only ones with a named cause rather than a magnitude: 4 are `delay` injections
whose truth has a **positive pre-deduction anomaly** (`truthAnomalyBefore` 1.85–2.02) and is nonetheless not in the
pool, so the deduction erased it. That is the class `docs/absent-census.md` and `docs/pool-admission.md` opened, and
it is a candidate-side defect for a later iteration, not a ranking one. **That iteration is 464 and its instrument
is `docs/pool-absence-ledger.md`:** `explained` was an inference that holds only where the pool filter reads the
space the operator wrote, the operator now reports which callee it charged and with what contribution, and the
ledger pre-registers the unit test that decides whether the charge is the defect. **Iterations 465–466 read it, and
the answer is three defects rather than one:** all six are `zeroed` with `floored` empty (the operator, not the
transform's floor); the explainer rose by MORE than the truth in four of the six when both sides are read as a
maximum; and the channel read shows why that comparison is not a comparison at all — the truth's median latency rose
4.6×–26× while its explainer's median rose 1.03×–1.67×, so `min(a_v, e_v)` puts one service's **tail** against
another's **body**. The label, the operator and the anomaly composition are separable, and the composition is
upstream of this band (`pool-absence-ledger.md` §7–§12).

### 15.3 The prior is worth 25 cases, and the invariance is what forbids it

`benchmarks/src/weight-replay.ts` re-scores a dump under a weight vector it was not dispatched with. It is exact
where it can be: `finalScore` is the sum of its own breakdown on **735 of 735 cases**, so the arithmetic is not an
approximation. What it cannot predict is the ORDER, because two relational passes permute a finished list reading
instruments no term scores — so the module reports that denominator instead of absorbing it (`N case(s) decided by
a relational pass`), and its control is the configuration the artifact recorded.

| arm | RE1 | RE2 | RE3 | total |
| --- | ---: | ---: | ---: | ---: |
| published (dispatch) | 345 | 249 | 72 | **666 (90.61 %)** |
| replay control (`tail`, gate 0) | 345 | 248 | 71 | 664 (90.34 %) |
| `everywhere`, gate 0.5 | 345 | 248 | 71 | 664 (90.34 %) |
| `everywhere`, gate 0.1 | 354 | 249 | 74 | 677 (92.11 %) |
| `everywhere`, gate 0.05 | 355 | 249 | 77 | 681 (92.65 %) |
| `everywhere`, gate 0 | 356 | 254 | 79 | **689 (93.74 %)** |

The control reproduces the published order to within the cases the passes decided (5 on RE1, 2 on RE2, 28 on RE3),
which is the check that the replay is measuring the engine's arithmetic rather than its own.

The 23-case difference is **the price of the `tail` jurisdiction**, and the price is not a defect: `tail` publishes
the head the prior-SILENT order would have reported, which makes "Top@1 is invariant under the label prior" a
construction rather than a hope. The prior is a statement about the deployment — `p(v)` is how often `v` was the
labelled root cause of the deployment's past incidents — and it is built leave-one-out (`priorExcludingTruth`), so
it never sees the case's own truth. It still does not follow that it may decide the case: on a benchmark the
"past incidents" are the other 734 cases of the same corpus, and a Top@1 a service-frequency table can move by
3.1 pp is a Top@1 that reports the corpus's label distribution as much as its telemetry.

**The gate's direction is the counter-intuitive half and it is the engine's**: `priorSpeaks = gap >= gate`, where
`gap` is the engine's own top-two separation BEFORE the term is added. A head the evidence already separated is a
head an external statement cannot hurt, so that is where the term is allowed to speak; at gate 0 it speaks
everywhere, and the curve above is monotone in how much of the corpus it is allowed to decide.

So the shipped default stands, and this section exists so that no later iteration discovers `689` and calls it a
gain. What is new is that the number is now **measured, reproducible from an artifact, and priced**: 23 cases,
CNY 0, one `pnpm exec tsx benchmarks/src/run-weight-replay.ts` away.

### 15.4 What the replay changes about the cost of an experiment

Every weight, gate and jurisdiction question in this project used to cost a dispatch: a corpus walk per cell, in a
workflow queue that is the scarcest resource here. A replay answers the arithmetic half in seconds on a dump that
is already uploaded, and states the half it cannot answer. The rule for using it is therefore narrow and exact:
**a replay prices a term vector; a dispatch publishes an engine.**
