# The membership's POPULATION — a fleet-relative gate, and the census that measures it

**Status:** a MECHANISM plus the instrument that measures its premise, both landed. The gate ships at
`dualFamilyWeight = 0.25`, `dualFamilyGate = 0.25`, `dualFamilyGateMode = 'channel-rise'` (iteration 531; `min`
before iteration 146, `channel` from 146 to 530, and all three modes stay dispatchable). §10 is the enrolment of
the internal family's DIRECTION; §8–§9 are the population and denominator that preceded it. A gate of 0 is still
the identity of the membership iteration 144 enrolled (`Sⁱ > 0 && Sᵉ > 0`).

**Owner of:** `dualFamilyGate`, and of the `[dual-family]` census line every RCAEval cell now prints.

---

## 1. The premise that was wrong, and the fence that now holds it

`docs/re3-quiet-truth.md` §7 ended with a named next measurement:

> PRISM's `Sⁱ`/`Sᵉ` are z-scores of a mean shift, this engine's are `log₁₀(1 + ratio)` over a max — and the
> difference between those two statistics on the same channels is what separates 18 gains from 0.

**That sentence was false about the code.** `computeChannelExtremes` calls `deviationZScore`, which is PRISM's
own `S(P) = |mean_fault − mean_baseline| / scale` — the paper's statistic, not the anomaly composition's. The
two never differed, so no experiment could have separated "18 gains" from "0" on that axis. The claim was the
five-hundredth-odd instance of this project's oldest defect family: prose asserting a property of code that the
code does not have.

It is now a VALUE fence rather than a correction in prose. `prism-signal.test.ts` asserts that a component whose
baseline is a constant 100 and whose fault window is a constant 200 reads **exactly 1** on both channels —
where `log₁₀(1 + ratio)` would read 0.3010. A future change of statistic fails that test.

## 2. What the difference actually is: density, not statistic

If the statistic is shared, the reason one cell moved (RE3-SockShop 15 → 18) and two did not (RE3-TrainTicket
unchanged on 68 candidates, FSE'26 Top@1 byte-identical at 0.10/0.25/0.50) has to be a property of the
POPULATION. A membership pays a CONSTANT, so it can only re-order a cell in which the family is a strict subset
of the fleet; where nearly every candidate is a member, the bonus is near-uniform and moves nobody.

No artifact printed that density, so the mechanism could be asserted and not measured. It is now printed, once
per cell, from the ranking the correctness checks are already counted from:

```
  [dual-family] family=7.6/9.2 (81.7%) truth=122/124 (98.4%) absent=1
```

That is OnlineBoutique RE1 (125 cases, the one cell this sandbox can run locally). **81.7% of the fleet is in
the family and the truth is in it 98.4% of the time** — the bonus is a near-constant on that cell, which is
exactly why `dualFamilyWeight` left it at 105 of 125 at every weight from 0 to 0.50. The census reads the term
`dualFamily` out of each candidate's breakdown, so it cannot disagree with the score about who was paid; a
second walk over the metrics would be a second implementation of the membership.

The line distinguishes four facts that render as the same absence: a **member** (the term was paid), a
**non-member** (`VALUE_ZERO`), an **unmeasured** case (`WEIGHT_ZERO` — the family was never built, which is the
ablation's shape and must not be read as "nothing passed the test"), and **absent** (the truth is not a
candidate at all — a retrieval failure, counted apart since iteration 143 established that six of a hundred
sampled misses are of that kind and that no reweighting addresses them).

## 3. The gate

```
  m(v)    = hasInternal(v) ? min(Sⁱ(v), Sᵉ(v)) : 0
  m*      = max over the fleet of m(v)
  dual(v) = m(v) > 0 && m(v) ≥ dualFamilyGate · m*
```

Three properties, each of which is a test:

1. **Identity at 0.** `min > 0` holds exactly when both channels moved, so gate 0 is the membership of
   iteration 144 to the case.
2. **It can only narrow, never widen.** A zero can never clear a positive share of a positive maximum, so no
   gate admits an external-only victim: the conjunction is still PRISM's.
3. **It is fleet-relative, not an absolute floor.** The threshold is a share of the fleet's own strongest dual
   signal, the construction `anomalyBreadthGate` already uses — the same statement about a 14-service graph and
   a 69-service one, and no constant invented per corpus.

The form is the mechanism rather than a tuning knob: a constant bonus paid to every member leaves a pair's gap
untouched (both sides move by the same weight), while a gated bonus moves one side only and widens the gap by
exactly the weight. That identity is asserted in `pruner.test.ts`.

## 4. The local pre-screen, and what it says about the price

OnlineBoutique RE1, 125 cases, shipped configuration, one run per arm — the one cell the sandbox has data for:

| gate | family / fleet | truth in family | OB RE1 | Δ |
| ---: | ---: | ---: | ---: | ---: |
| **0** | 7.6 / 9.2 (81.7%) | 122/124 (98.4%) | **105** | — |
| 0.25 | 2.4 / 9.2 (25.9%) | 100/124 (80.6%) | 103 | −2 |
| 0.50 | 1.5 / 9.2 (16.3%) | 83/124 (66.9%) | 98 | −7 |
| 0.75 | 1.1 / 9.2 (12.2%) | 70/124 (56.5%) | 96 | −9 |

The gate does what it was built to do — the family falls from 82% to 26% of the fleet at 0.25 — and on THIS
cell that is a small loss. The reading is not a verdict on the cell the lever is aimed at: OB RE1 is a cell
where the term was already inert, so all it can do there is cost. The decision needs RE3-TrainTicket, where the
term has never moved anything, and that is the sweep in §6.

## 5. Where it plugs in

`dualFamilyGate` travels the same road every other ranking axis does — one constant (`DEFAULT_DUAL_FAMILY_GATE`,
read from the engine by both runners), one pruner option, one flag on each CLI (`--dual-family-gate`, parsed with
the unit-interval parser because a share above 1 is not a gate), one field on each engine-option record, one
field on each artifact's configuration line (printed unconditionally, since the shipped value is 0 and an
omitted-when-default rule would render a gated arm and the shipped run identically), one packed dispatch key on
each half (`dualfamgate=` on the golden side, `dual_family_gate` on the FSE'26 side), one row in the dispatch
census, and one line in the optimizer's inventory of fields it holds at the engine's default.

## 6. The golden sweep

Four arms, one commit (`bca8a37`), one input each, everything else shipped. Case-level counts, from each
run's own loss census (which prints `cases / correct` per system and is the same number the published cells
are built from):

| gate | weight | RE1 OB / SS / TT | **RE1** | RE2 OB / SS / TT | **RE2** | RE3 OB / SS / TT | **RE3** | **735** | run |
| ---: | ---: | --- | ---: | --- | ---: | --- | ---: | ---: | --- |
| **0** (shipped) | 0.25 | 105 / 117 / 101 | **323** | 77 / 85 / 69 | **231** | 22 / 18 / 15 | **55** | **609** | `40520127345` |
| 0.25 | 0.25 | 103 / 117 / 98 | 318 | 80 / 86 / 71 | **237** | 23 / 20 / 15 | **58** | **613** | `40520163213` |
| 0.25 | 0.10 | 103 / 117 / 98 | 318 | 78 / 86 / 70 | 234 | 22 / 18 / 15 | 55 | 607 | `40530891885` |
| 0.50 | 0.25 | 98 / 115 / 92 | 305 | 79 / 85 / 74 | 238 | 24 / 17 / **17** | 58 | 601 | `40520169613` |

**The fourth arm was run to separate the two knobs, and it did**: at the same population (gate 0.25) the RE1 cost
is **−5 at both weights** while RE2 goes +3 (weight 0.10) versus +6 (0.25), RE3 0 versus +3, and FSE'26 Top@1
+1.7 versus **+3.1**. The price is set by the POPULATION and the benefit by the WEIGHT — which is the opposite of
what the weight-only axis of iteration 144 did (it moved RE3 by 3 and RE1 not at all). A lever that improves its
own exchange rate as it gets stronger is the shape worth keeping.**

On the FSE'26 half — 1,422 cases, and the population whose inertness iteration 144 recorded — the same gate reads
**Top@1 59.5% / Top@3 77.7% / Top@5 81.3%** against the shipped **56.4 / 69.7 / 72.1** (run `40527629997`): the
term that was byte-identical at every *weight* moves **+3.1 / +8.0 / +9.2 pp** when its *population* is made
selective. That is the largest single movement this project has recorded on that benchmark since its anchor was
set — and it is the corpus where the membership had nothing to say before.

**The gate works, and it is refused.** Every arm moves a population up — 0.25 takes RE2 **+6** and RE3 **+3**,
0.50 takes RE2 **+7** and **RE3-TrainTicket from 15 to 17 of 30, the first movement that cell has ever shown in
this campaign** — and every arm takes RE1 down (5 and 18). The standing rule is that no cell may move down, and
RE1 is the cell this engine leads by 0.73 pp over the best published number; 318 of 375 is 84.8%, which is below
`L0`'s 85.4%, i.e. the enrolment would trade a first place for a third place. Ships at **0**, which is the
identity, so the nine cells are the ones iteration 144 published.

The sweep is worth more than the enrolment would have been, because it prices the exchange rate that three
refusals this month could only describe. A term that re-orders RE2 and RE3 at 1.7 : 1 against RE1 is not a bug
to fix — it is the same quantity the register's `dropDeviationMode` and `victimWeight` rows measured, now with a
second axis (the population) that moves the ratio in the *favourable* direction: the weight axis of iteration 144
bought +3 RE3 for **0** RE1, and the population axis buys +9 (RE2+RE3) for −5. A lever that keeps the population
axis and shrinks its price is the next question, and the sweep says it must come from the FORM (which members
are paid) rather than from either magnitude.

## 7. What the census measured about the mechanism, at the shipped gate

The census reads the family's density per cell, which is what no artifact could say before:

| cell | gate 0 | gate 0.25 | gate 0.50 | truth in family (gate 0) |
| --- | ---: | ---: | ---: | ---: |
| RE1 OB / SS / TT | 81.7% / 56.8% / 39.3% | 25.9% / 15.1% / 6.1% | 16.3% / 10.1% / 2.8% | 98.4% / 100% / 100% |
| RE2 OB / SS / TT | 95.9% / 51.8% / 39.8% | 20.0% / 15.1% / 7.3% | 13.6% / 11.0% / 3.3% | 100% / 100% / 100% |
| RE3 OB / SS / TT | 81.9% / 56.5% / 38.6% | 28.2% / 30.3% / 19.8% | 18.1% / 19.3% / 7.9% | 100% / 100% / 100% |

**At the shipped gate the truth is in the family in 727 of the 729 cases whose truth is a candidate at all** —
100% on eight of the nine cells and 122 of 124 on OnlineBoutique RE1, with the six `ABSENT` cases counted where
they belong and not here — and the family still covers between 38.6% and 95.9% of the candidates. That is the whole mechanism in one
line: the membership never fails to *include* the answer — it fails to *exclude* anything else, and a constant
bonus paid to four candidates in ten, or nine in ten, cannot re-order a cell. The gate is what converts the
membership from a description of the fleet into a statement about it, and the price table in §6 is what that
conversion costs.

## 8. The denominator: per-family normalisation — ENROLLED, no population down

§6 priced the `min` gate and refused it: it buys RE2 and RE3 by paying RE1. The reason it *had* to pay is
structural, and it is the reason two earlier refusals named a per-family normalisation as the precondition for
trying PRISM's axiom again (`docs/prism-symmetry-mask.md`, `docs/self-time-share.md`):

```
  max min(Sⁱ,Sᵉ)  ≤  min( max Sⁱ , max Sᵉ )
```

with equality only when ONE component is the champion of both families. On a real fleet the extremes live in
different services — one with a huge `cpu` shift, another with a huge `latency` shift — so `max min` collapses
toward the balanced middle and the `min` bar goes LOOSE exactly where the fleet is heterogeneous. `channel` gives
each family its own champion:

```
  dual(v) = hasInternal(v) ∧ Sⁱ(v) ≥ gate · max_w Sⁱ(w) ∧ Sᵉ(v) ≥ gate · max_w Sᵉ(w)
```

Three arms, one commit (`d83fb86`), one input each, everything else shipped. Case-level counts from each run's own
loss census:

| arm | RE1 OB / SS / TT | **RE1** | RE2 OB / SS / TT | **RE2** | RE3 OB / SS / TT | **RE3** | **735** | FSE'26 Top@1 |
| --- | --- | ---: | --- | ---: | --- | ---: | ---: | ---: |
| `min`, gate 0 (145's shipped) | 105 / 117 / 101 | 323 | 77 / 85 / 69 | 231 | 22 / 18 / 15 | 55 | 609 | 56.4% |
| `min`, gate 0.25 (`40520163213`) | 103 / 117 / 98 | 318 | 80 / 86 / 71 | 237 | 23 / 20 / 15 | 58 | 613 | 59.5% |
| **`channel`, gate 0.25** (`40605425605`) | **107** / 116 / **104** | **327** | **80 / 85 / 75** | **240** | **24** / 18 / **19** | **61** | **628** | **60.5%** |
| `channel`, gate 0.50 (`40605428520`) | 108 / 115 / 102 | 325 | — | — | 23 / 17 / 17 | 57 | — | — |

**ENROLLED.** `DEFAULT_DUAL_FAMILY_GATE = 0.25`, `DEFAULT_DUAL_FAMILY_GATE_MODE = 'channel'`: RE1 **327**
(+4, 87.2%), RE2 **240** (+9, 88.9%), RE3 **61** (+6, 67.8%), 735 **628** (+19, 85.4%), FSE'26 Top@1 **60.5%**
(+4.1 pp). **No population moves down**, which no other arm this month has managed; inside the populations the
movement is `+2 / −1 / +3` on RE1, `+3 / 0 / +6` on RE2 and `+2 / 0 / +4` on RE3 — **six cells rise, two hold and
one loses a single case** (Sock Shop RE1, 117 → 116).

**The blocking cell moved by four.** RE3-TrainTicket reads **19 of 30 = 63.3%**, against PRISM's published 76.7%:
the deficit is **13.4 pp** where it was 26.7 pp, and it is the first movement that cell has shown in twelve arms
(`docs/re3-quiet-truth.md` §9).

The censuses are why, and they invert the premise the term was built on:

| cell (gate 0.25, `channel`) | family / fleet | truth in family |
| --- | ---: | ---: |
| RE1 OB / SS / TT | 8.7% / 6.7% / 1.5% | 63.7% / 82.4% / 65.6% |
| RE3 OB / SS / TT | 11.4% / 9.3% / 4.7% | 88.9% / 46.7% / 73.3% |

The membership keeps the truth **less** often than the `min` gate did (63.7% against 80.6% on RE1-OB) and the
cells go **up**. A shape term earns its weight by excluding the competitors it was never about, not by certifying
the answer — the opposite of every "reward evidence" reading this campaign has tried, and only visible because the
census prints both numbers.

**Why 0.25 and not 0.50.** At 0.50 the family covers 5.6% of OnlineBoutique's RE1 fleet and keeps only **49.2%**
of its truths (against 8.7% and 63.7% at 0.25), and the arms agree: RE3 falls 61 → 57 and RE1 327 → 325. The
stronger gate has started to exclude the answer. 0.25 is the smaller of the two values measured on the winning
side, taken on the rule the breadth gate established: the smallest value that reaches the measured value leaves
the most room before the next mechanism starts to matter.

## 9. The gate's own scale, priced from the other side

One arm, commit `5a661b8`, one input (`dualfamgate=0.15`), everything else shipped:

| gate | RE1 OB / SS / TT | **RE1** | RE3 OB / SS / TT | **RE3** | RE3-TrainTicket |
| ---: | --- | ---: | --- | ---: | ---: |
| 0.15 | 107 / 116 / 104 | 327 | 24 / 18 / **15** | 57 | 15 of 30 |
| **0.25** (shipped) | 107 / 116 / 104 | **327** | 24 / 18 / **19** | **61** | **19 of 30** |
| 0.50 | 108 / 115 / 102 | 325 | 23 / 17 / 17 | 57 | 17 of 30 |

RE1 is byte-identical at 0.15 and 0.25, and the blocking cell loses four cases when the family widens. **0.25 is a
local optimum on both sides** — 0.15 / 0.25 / 0.50 read RE3 57 / 61 / 57 — which is the shape a working
selectivity parameter has: too wide and the bonus dilutes, too narrow and it excludes the answer. The three points
also explain the first two: at 0.15 the family covers 11–30% of a fleet and pays everyone, at 0.50 it keeps 49.2%
of OnlineBoutique's truths and starts paying no one.

## 10. The internal family's DIRECTION — `channel-rise` ENROLLED

§8 gave each family its own champion and paid the membership on a lossless sweep; §9 priced the gate from the
other side. Both read the same two magnitudes, and `Sⁱ` is a **magnitude**:

```
  Sⁱ(v) = max over v's internal series of |z|      z = (mean_fault − mean_baseline) / scale
```

PRISM's axiom is about resource pressure **RISING** inside a root cause (`cpu`, `mem`, `disk`, `socket`), while
a downstream victim or an unrelated release shows the opposite sign: a container whose memory is RELEASED or
whose cpu goes IDLE after traffic stops has `|z| > 0` exactly like one whose memory is exhausted. Both cleared
`channel`'s gate and both were paid the 0.25 bonus. Iteration 531 adds ONE reading to that statistic and one
condition to the membership:

```
  Sⁱ_rise(v)      = max over v's internal series of max(0, z)          the positive part of the SAME z
  channel-rise(v) := channel(v) ∧ Sⁱ_rise(v) ≥ g · Sⁱ(v)             g = dualFamilyGate (shipped 0.25)
```

The floor is a **member-side subset**, not a redefined champion: the fleet bars stay `max_w Sⁱ(w)` and
`max_w Sᵉ(w)`, and `channel-rise` at a positive `g` is a strict subset of `channel` at the same `g` — it can only
retract a bonus, never admit a component `channel` excluded. At `g = 0` the floor is zero, so the mode IS the
predicate of iteration 144 (`Sⁱ > 0 && Sᵉ > 0`). No new constant: the floor's share is the gate itself. The
external family stays two-sided, because a boundary metric (throughput, error rate) may legitimately FALL at a
root cause.

**Why the floor and not a rise-only bar.** A first formulation redefined the internal reading to `Sⁱ_rise`
everywhere — members and the fleet's internal champion both. On the 735 replay it gave the same +3/−0, but the
FSE'26 screen refused it before pre-registration: on the first 1 007 cases it **admitted 141 members** (the
`Sⁱ` champion was often a large collapse, so a rise-only bar drops the bar), and an engine spot-check on two FSE
cases (`ts2-mysql-partition-nx5c29`, `ts3-ts-order-service-delay-9trpt4`, `/root/rcabench/an531/spot_loss`) read
control Top@1 2/2 → rise-only **1/2**. Both truths are mixed internal movements whose rise is **0.43 / 0.47** of
their magnitude (`i = 6.274 / 4.061`, rise `2.679 / 1.913`): the channel bar kept them, the rise-only bar dropped
them. The floor keeps them (`0.43, 0.47 ≥ 0.25`) and the same spot-check reads Top@1 2/2, Top@3 2/2, Top@5 2/2.

**Offline pre-screen on the 735 (all 735 cases re-scored from the shipped term dumps).** Control reproduces
`667 / 711 / 726`; with the floor at `g = 0.25`: **Top@1 670 (+3 / −0)**, Top@3 711, Top@5 726. The three cases
that change any rank all move the truth TO RANK 1:

| case | control head (false) | its `Sⁱ` / rise share | truth | its `Sⁱ` / rise share |
| --- | --- | --- | --- | --- |
| `re1tt_ts-travel-service_delay_2` | `ts-ticketinfo-service` (memory z = −3.55) | 3.545 / 0.000 | `ts-travel-service` | 10.857 / 1.000 |
| `re3tt_ts-route-service_f3_3` | `ts-price-service` (cpu z = −1.11) | 0.791 / 0.009 | `ts-route-service` | 3.008 / 1.000 |
| `re3tt_ts-route-service_f3_5` | `ts-price-service` (cpu z = −0.79) | 1.105 / 0.084 | `ts-route-service` | 2.649 / 1.000 |

A sweep of the floor share γ on the same replay (`/root/rcabench/an531`, disclosed in
`micro-kinetic-ts-docs:PREREGISTRATION_531.md` §4.1) reads Top@1 667 (None) / 668 (0.01) / 669 (0.05) / **670**
(0.1, 0.2, 0.25, 0.33, 0.5) / 669 (1.0 — pure rise-only, which loses `re1ob_adservice_loss_3`): all three gains
are already present at 0.1 and the full rise-only bar starts excluding answers — which is why the floor is tied
to the gate (`0.25`) rather than to a newly tuned constant.

**Paired engine arms on the 735** (`benchmarks/src/run-rcaeval.ts`, local TF-IDF, control `channel` vs treated
`channel-rise`, both fresh on the patched tree, dumps under `/root/rcabench/an531/g735`):

| suite | n | Top@1 | Top@2 | Top@3 | Top@5 | Top@10 |
| --- | ---: | --- | --- | --- | --- | --- |
| RE1 | 375 | 346 → **347 (+1)** | 366 → 366 | 369 → 369 | 374 → 374 | 375 → 375 |
| RE2 | 270 | 249 → 249 | 257 → 257 | 260 → 260 | 265 → 265 | 266 → 266 |
| RE3 | 90 | 72 → **74 (+2)** | 78 → **79 (+1)** | 82 → 82 | 87 → 87 | 87 → 87 |
| **735** | **735** | **667 → 670 (+3) = 91.16 %** | **701 → 702 (+1)** | **711 → 711** | **726 → 726** | **728 → 728** |

No loss at any depth; the only cells that move are RE1-TrainTicket `113 → 114` and RE3-TrainTicket `22 → 24`
(all other seven cells identical). The three moved cases are the three the replay named, each to rank 1.
**Membership census of the same arms:** 43 cases change membership, **96 candidate slots lose the bonus and 0
gain it**; 18 cases see the TRUTH lose its own membership (its internal move is fall-dominated) and still lose no
rank at Top@1/3/5. The floor removes members, not answers.

**FSE'26 arms — the acceptance gate** (`benchmarks/src/run-fse26.ts`, `--data-dir /root/rcabench/json`; control
`/root/rcabench/an531/fse_guard.json`, `channel`; treated `/root/rcabench/an531/fse_rise.json`, `channel-rise`):

**1 395 / 1 409 / 1 416** in both arms — identical to the digit, with **0 per-fault-type moves** across
the 25 fault types (loadErrors 0, engineErrors 0 on both sides). The floor removes **29 candidate slots in 26
cases and adds 0**; 3 cases see the truth lose its own membership, and **no truth rank moves in any case** (0 of
1 422; 0 heads change). The FSE'26 arm is therefore the non-regression gate it was pre-registered to be: no loss
at Top@1/3/5, and no gain; the 735 is where the operator pays.

**Implementation.** `core/anomaly/prism.ts` gains `signedDeviationZScore` (the signed mean shift, the exact body
`deviationZScore` used to compute) and `deviationZScore` becomes its absolute value, so every existing consumer
keeps its exact number. `computeChannelExtremes` reads each series ONCE through the signed primitive and keeps
both the magnitude (`internal`, `external`) and the positive internal extreme (`internalRise`) — the sign is
never re-derived beside the magnitude. `DualFamilyGateMode` widens to `'min' | 'channel' | 'channel-rise'`;
`DUAL_FAMILY_GATE_MODES` is exhaustive and `DEFAULT_DUAL_FAMILY_GATE_MODE = 'channel-rise'`; the benchmark CLI
parsers read the engine's `isDualFamilyGateMode` rather than keeping a second copy of the vocabulary (the copy
was what made `cloudopsbench-cli.ts` refuse `channel-rise` at compile time when the union widened). Tests: 45 in
`prism.test.ts`, 37 in `prism-signal.test.ts`, 229 in `pruner.test.ts` (plus the CLI/reported-config suites),
no mocks; changed files covered at 100/100/100/100 (`prism.ts`, `prism-signal.ts`, `cloudopsbench-cli.ts`), the
full suite and coverage gate green.

**Third corpus, re-read after the enrolment (iteration 532).** The six committed Cloud-OpsBench arms were not
re-run when 531 moved the default, and the `Benchmark — Cloud-OpsBench arms` workflow failed on the first arm
(`80/110/129 → 84/111/129`). Forcing `--dual-family-gate-mode channel` reproduces every committed reading exactly
(three digits per arm, exit 0 on all six), which isolates the mode as the only cause. Under the shipped default the
six arms read: `shipped-before-enrolment` **84 / 111 / 129**, `enrolled` **84 / 125 / 142** (`Top@5` +1 vs the
`channel` reading, `Top@3` +1, head +4, all `+gains/−0` case by case), `gate-0.02-everywhere-0.1` **90 / 126 / 139**,
`gate-0.02-everywhere-0.05` **91 / 119 / 133**, `logs-side-channel` **84 / 124 / 144**, `logs-count`
**83 / 124 / 144** — no threshold of any arm loses a case; the head gains are `+4/−0` (`p = 0.125`) and the largest
pair is `91` (`+7/−0` vs enrolled, `p = 0.0156`) at the 0.05 gate price, which still pays `−8 / −10` at `Top@3/Top@5`.
The pin is exact case for case (156/156 identical top-1 picks). `cloudopsbench-arms.json` was rolled and now records
the dual-family triple (`dualFamilyWeight`, `dualFamilyGate`, `dualFamilyGateMode`) on every arm; `parseArmBaseline`
and `compareArms` refuse a missing or mismatched triple before comparing a count. Full account:
`docs/cloud-opsbench-connection.md` §13.

**Not claimed.** `channel-rise` does not change `Sⁱ`, `Sᵉ`, `computePrismScores` or `computeChannelSymmetry`;
does not re-open `dualFamilyWeight`, `dualFamilyGate`, the `min`/`channel` bars, the label prior or any topo /
emission knob; does not claim kill-class FSE faults whose root cause's internal telemetry falls; adds no
option (`DECLARED_TERMS` stays 25). The published CI semantic anchor stays at its pre-enrolment strict-embedding
battery reading until a strict battery re-anchors it (`docs/sota-comparison.md` §0p-xii).

## 11. The carrier census (iteration 561)

The 22-miss residual attributes two misses to `dualFamily` as their carrier term (the largest
head-minus-witness contribution, register §510, §517): `ts3-mysql-delay-lqx2zv` (head
`ts-inside-payment-service`, witness `ts-order-service`) and `ts6-ts-basic-service-corrupt-zg68ql`
(head `ts-travel-plan-service`, witness `ts-basic-service`). The read-only census
(`docs-repository:PREREGISTRATION_561.md`, register §518) replays the term from raw cases through the
published pipeline, verifies **1 422 of 1 422 cases, 69 688 candidate contributions to 1e-6 and the
membership set against an independent `computeDualFamilyServices` call on every case (1 914 members)**,
and profiles the two carrier rows:

| case (head → witness) | margin | dual h / w | margin − dualGap | gateShare h / w | internal h / w | external h / w |
|---|---:|---:|---:|---:|---:|---:|
| lqx2zv (ts-inside-payment-service → ts-order-service) | 0.0228 | 0.25 / 0 | −0.2272 | 0.7846 / 0.0686 | 14.130 / 3.003 | 6803.404 / 467.004 |
| zg68ql (ts-travel-plan-service → ts-basic-service) | 0.0568 | 0.25 / 0 | −0.1932 | 0.4889 / 0.1707 | 8.767 / 3.060 | 25.810 / 25.036 |

1. **The 0.25 indicator is the whole margin on both rows.** Removing the bonus gives the witness a
   positive lead on both (−0.2272 / −0.1932); the head is a member and the witness is not. The family
   is a near-singleton on both (1 and 2 members of 49).
2. **No gate separates them.** The witness gate share (the largest gate at which the witness is a
   member) is below the head's on both rows, so no gate admits the witness while excluding the head:
   gate ≤ witness share admits both (gap 0, the raw margin still favours the head); between the
   shares admits only the head (gap 0.25); above the head share admits neither (gap 0). The gap can
   only be removed by a weight of 0 or a gate above the head's own share.
3. **The truth fails one bar on each case.** `ts-order-service` fails both internal (3.003 < 4.502)
   and external (467.004 < 1 700.851); `ts-basic-service` fails internal (3.060 < 4.483) while
   clearing external (25.036 ≥ 12.568). Both heads clear all three conditions (`rise = internal`).
4. **Term-off re-sort (post hoc diagnostic, not an arm)**: 1 354 / 1 408 / 1 414 against the
   recorded-score re-sort 1 357 / 1 408 / 1 415 (+2 / −5, net −3); one carrier flips to the truth,
   the other lifts the truth to rank 2 behind an unchanged non-member leader. The term stays
   load-bearing and the weight/gate/mode axes remain closed (§6–§10; register §464).

**Verdict.** The two `dualFamily` carriers are the price of the one-sided 0.25 indicator, not a
re-weightable or re-gatable axis on FSE'26; any further move has to be a structural rule on WHEN the
bonus is paid, not a coefficient change.
