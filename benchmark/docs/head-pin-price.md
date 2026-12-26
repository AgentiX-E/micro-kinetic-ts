# The head pin's price — read band by band, and the one number this document does not bank

**Status:** instrument landed (`benchmarks/src/weight-replay.ts`: `replayBands`, `silentGapOf`, `gapBandOf`, printed
by `run-weight-replay`), measured on the 666/735 baseline's own term dump. Confirmation arm `49235546561`
(`anomaly_knobs=labelpriorjurisdiction=everywhere`, nine cells).
**Written because** `docs/fault-family-census.md` §4 left one population with no owner — the **19** TrainTicket
near-ties where the truth sits at rank 2–6 "losing by one to five steps to a sibling" — and §8 then closed the
metric's *scale* as a repair, since a monotone transform cannot reorder two candidates.
**What is NOT new here:** the total. `closed-axes-register.md` §410 already replayed this arm and registered
**689/735** with the decision "the shipped configuration stands". This document re-measures nothing and banks
nothing; it answers the two questions §410 could not — **where** the arm acts, and **what the pin does to the
numbers a reader is given** — and it records a candidate rule that its own out-of-sample half refuses.

---

## 1. The instrument, and why a total could not answer this

A replay re-prices a recorded run: the dump carries every candidate's `[name, weight, slope]` triples and
`finalScore` is exactly their sum, so a different weight vector is arithmetic on data already on disk. What a replay
could not do is say **where** an arm acts: a net is a sum over a population that may want opposite treatment, and two
halves that cancel leave the same total as two halves that agree.

`replayBands` adds the missing axis. It partitions the population by the **separation the control configuration
left** — the gap between the two best scores with the label prior's contribution removed, which is the quantity the
engine's own gate reads — and reports per band how many cases the arm fixes and how many it breaks. The band is read
from the **control**, never from the arm: a band computed from the arm's own arithmetic would be the term choosing
its own jurisdiction.

Edges `0.01 / 0.05 / 0.15 / 0.35`, fixed before the table was read, on the rule `fault-family.ts` states for its
own bands — an edge placed at the observed median manufactures the difference it then reports.

## 2. What the 19 cases are, including one thing that is not about accuracy at all

| quantity, per case | reading |
| --- | --- |
| rank | 2–6 of 63–83 candidates |
| **base separation** (winner − truth, prior removed) | **0.007 – 0.302** in 16 of 19; 0.267 – 0.892 in the other 3 |
| printed winner's `finalScore` − truth's | **negative in 16 of 19** (−0.096 to −0.315) |
| the prior's contribution, winner vs truth | winner **−0.966 to −0.972**, truth −0.146 to −0.176 |

The third row is the finding, and the fourth produces it. In 16 of 19 cases the **score the engine printed for its
own answer is lower than the score it printed for the truth it ranked below it.** That is possible because the
shipped jurisdiction is `tail`: the published head is **pinned** to the head the prior-silent arithmetic produced,
the prior reorders everything below it, and its contribution is still summed into every `finalScore`. So the
printed order is not the order of the printed numbers — by construction, and on exactly the population where the
prior would have decided.

**The cost of that is not the 16 cases; it is every attribution made from the two breakdowns.** "Which term did the
truth lose on" is a question about `Σ(winnerᵢ − truthᵢ)`, and on 16 of 19 the sum has the wrong sign: the truth's
own terms would have placed it first. A census that differences the two sides without checking the pin reports the
sign of the gap backwards. Both declarations now say so — `packages/core/src/types/faults.ts` on `finalScore`'s
"exact value the sort uses", `benchmarks/src/loss-census.ts` on `top1Terms` — and `replayCase` is the check that
names the divergence per case.

## 3. Where the arm acts: the band table

`labelPriorJurisdiction = everywhere` — one word, no weight changed, the prior's own `0.1` and gate `0` untouched.
Replay over the baseline dumps of RE1 and RE2 (645 cases; the control reproduces the run's own 345 and 248 exactly):

```
  band    cases  control  arm  fixed  broken
  <0.01      61       44   47      9       6
  <0.05      13        6    9      3       0
  <0.15      15        9   10      1       0
  <0.35     160      143  153     10       0
  >=0.35    396      391  391      0       0
  ALL       645      593  610     23       6
```

Three readings, and the first is the one that settles an argument:

1. **The separated head is untouched.** The `>=0.35` band carries 396 of 645 cases and the arm moves **not one
   answer** there. When the evidence separated the head by more than a third of a unit, the prior's swing — at its
   largest −0.97 — cannot reach it. **This is the band `tail` was installed for, and `tail` is not doing the work:
   the arithmetic is.**
2. **The leverage is in the middle.** `<0.05`, `<0.15` and `<0.35` — 188 cases — carry **14 fixes and 0 breaks**. A
   ranking separated by a hundredth to a third of a unit is one where the anomaly term has nothing left to say, and
   an external statement about which service is a likely origin is worth more than the last decimal of a within-case
   rank.
3. **The tightest band trades.** `<0.01` — 61 cases — is 9 fixed against **6 broken**. Inside a hundredth the prior
   is right about 60 % of the time, and the pin is what suppresses the other 40 %. That is the honest shape of the
   decision, and it is the reason the next arm is not "flip the default".

## 4. The number §410 registered, and what remains genuinely open

| arm | total | rate |
| --- | ---: | ---: |
| published | 666/735 | 90.61 % |
| replay control (`tail`) | 664/735 | 90.34 % |
| `everywhere` (§410) | **689/735** | **93.74 %** |

§410's decision stands and this document does not reopen it: the prior is a **deployment** statement — how often a
service was the labelled root cause of *past* incidents — and on a benchmark those incidents are the other 734 cases
of the same corpus, so a 3.1 pp move in `Top@1` is a label distribution being reported as telemetry. Enrolling it
would make the published number partly a statement about the corpus's label frequencies.

Two things §410 did not have, and they are this iteration's work:

1. **The per-cell and per-family refusal test.** §410 registered a corpus total. The standing bar is per cell and
   per family (`fault-family-census.md` §5), and it had never been applied to this arm — which is what arm
   `49235546561` measures, at the engine rather than at the arithmetic, with the three predictions of §6 written
   first.
2. **The location of the trade**, which §3 supplies: the arm is not "the prior deciding heads", it is "the prior
   deciding heads the evidence left within a third of a unit, and the six cases inside a hundredth where it is
   wrong". A future per-case rule has to key on that second population; a corpus-wide flip cannot.

## 5. A candidate rule, tested and refused by its own out-of-sample half

The natural per-case form of the jurisdiction — "the prior may decide only between the two candidates the evidence
already placed first and second, so it breaks a tie and never overrides an incumbent" — reads on RE1+RE2:

| rule | RE1+RE2 | fixed | broken | RE3 (out of sample) |
| --- | ---: | ---: | ---: | ---: |
| `tail` (shipped) | 593/645 | — | — | 71 |
| top-2 (§5's rule) | **608/645** | 16 | **1** | **74** (+3) |
| `everywhere` | 610/645 | 23 | 6 | **79** (+8) |

Top-2 is the same gain as the flip with a sixth of the damage **on the population it was chosen on**, and it then
loses five of the eight fixes on RE3. Five values of `k` were read on the same 645 cases before the rule was written
down, which is what makes this a fitted boundary rather than a rule; the out-of-sample half is the half that
decides, and it refuses. The rule stays recorded and unshipped.

## 5a. The two direction terms, priced before either was dispatched

Mechanism (c)'s other candidate was the engine's own direction evidence: the collision source at `t₀` and the
propagation that follows it. Both terms exist, both carry a per-candidate slope in the dump, and both ship at
weight 0 — so both can be priced at CNY 0 on the artifact in hand. Neither survives.

| arm (over RE1+RE2's 645 cases, shipped `tail`) | total | delta | fixed | broken |
| --- | ---: | ---: | ---: | ---: |
| control | 593 | — | — | — |
| `topo = 0.05 / 0.1 / 0.3` | 587 / 586 / 574 | −6 / −7 / −19 | 0 / 1 / 2 | 6 / 8 / 21 |
| `temporal = 0.02` | 594 | **+1** | 6 | 5 |
| `temporal = 0.05` | 590 | **−3** | 5 | 8 |

**Why the topological source cannot break a tie, in one number:** on TrainTicket the term reads **1.0 on most of a
63-node graph** — the truth and the winner share the same slope in all six of the `<0.01` band's broken cases
(0.231 / 0.171 / 0.161 / 0.016 / 0.048 / 0.048). A saturated indicator is a membership, not a measurement, and
membership cannot order a set in which most members are true. This is the boundary of applying the collision
model as a **flag**: Deng Yu's source is a *time*, and the quantity that carries it is the lead `t₀`, which is the
`temporal` term — whose per-candidate slopes *do* differ (truth 1.0 against winner −1.0 in three of the nine cases
the prior fixes).

**And the lead is worth +1.** At `temporal = 0.02` the swing that flips those three cases is cancelled by five it
breaks in the same band, and at `0.05` the middle band starts breaking too. So the honest reading is not "the
direction term was mis-weighted" — it is that **on this corpus the lead is present, separable and too small to
outweigh the anomaly gap**, which is a statement about the corpus's injection protocol (all three faults of a
service are injected at one instant, so a lead exists only between a service and its callers, and the anomaly
already encodes it).

## 6. Pre-registration: the confirmation arm

Dispatched before the readback existed as a number from the engine. Its job is P3, not P1 — the total is known.

- **P1 — RE1 ≈ 356/375 and RE2 ≈ 254/270**, i.e. the replay's arithmetic at the engine's own tie-break. A miss by
  more than two cases means the engine applies the term somewhere the replay does not model, which is worth knowing
  on its own.
- **P2 — RE3 ≈ 79/90**, the out-of-sample gain, none broken.
- **P3 — no cell loses a case and no family loses one.** The standing bar, never applied to this arm. The replay
  predicts **zero** losses in the `>=0.35` band; a loss there would mean the prior can reach a head the evidence
  separated, which the arithmetic says it cannot.

**Refusal rule.** If P3 fails, `everywhere` is refused as a default *and* the pin's defence is refuted in the same
breath — the pin would then be protecting a head the prior can hurt, which is the opposite of the invariance
argument that installed it. If P3 holds, the arm remains what §410 registered it as: a **measured capability**, not a
default, and the next arm is a per-case jurisdiction keyed on an observable the `<0.01` band already separates (the
sign and size of the prior's swing against the candidate's distance from the head), which is a question this
corpus can answer for the six cases and cannot answer for the other 729.

## 6a. The readback: P3 holds, P1 and P2 each miss by a case or three, and the misses are the finding

Arm `49235546561`, nine cells, `labelpriorjurisdiction=everywhere`, nothing else changed.

| suite | baseline | arm | delta |
| --- | ---: | ---: | ---: |
| RE1 | 345/375 | **355/375** | +10 |
| RE2 | 249/270 | **255/270** | +6 |
| RE3 | 72/90 | **76/90** | +4 |
| corpus | 666/735 | **686/735 = 93.33 %** | **+20 (+2.72 pp)** |

**P3 holds, and it is the prediction that mattered.** No cell down, no family down:

| cell | baseline → arm | | family | baseline → arm |
| --- | --- | --- | --- | --- |
| RE1:OnlineBoutique | 113 → **118** | | `loss` | 85 → **96** (+11) |
| RE1:SockShop | 119 → **121** | | `delay` | 108 → **110** |
| RE1:TrainTicket | 113 → **116** | | `f3` | 21 → **23** |
| RE2:OnlineBoutique | 84 → 84 | | `f4` | 12 → **13** |
| RE2:SockShop | 89 → 89 | | `cpu` / `disk` / `mem` | each +1 |
| RE2:TrainTicket | 76 → **82** | | `f2` | +1 |
| RE3:OnlineBoutique | 26 → 26 | | `f1` / `f5` / `socket` | 0 |
| RE3:SockShop | 24 → **25** | | | |
| RE3:TrainTicket | 22 → **25** | | | |

That the eleven `loss` cases come back here is the point of the whole document: mechanism (c) was diagnosed on
`loss`/`delay` and the repair returns **+13 of its +20** inside those two families, which are the two the census
called defective.

**P1 missed by one case and P2 by three, and the misses locate the replay's boundary.** The replay predicted
RE1 356 / RE2 254 / RE3 79; the engine reads 355 / 255 / 76. The first two are within a case — the replay's own
control already differs from the engine by one on each suite. **RE3 is the informative one: the replay said +8 and
the engine says +4.** A replay reproduces the *arithmetic's* order; after the sort, relational passes permute a
finished list using instruments no term scores, so a conversion the arithmetic predicts can be taken back by a pass.
On RE3 that happened three times. The consequence is a rule this programme should now hold: **a band table is an
upper bound on an arm's gain wherever the passes are active, and a lower bound nowhere** — which is exactly why the
per-cell bar has to be measured at the engine and could not have been read off §410's total.

## 7. What this changes about the claim

`finalScore`'s declaration said the gap between two candidates' `finalScore`s is "the engine's true ranking margin".
Under `tail` that is false at the head, and the project's own instruments relied on it. The sentence to quote is now:

> On 16 of the 19 nearest misses the engine's printed scores rank the truth first and the engine's printed answer
> second, because the shipped label-prior jurisdiction pins the head to the prior-silent order. The pin is worth
> **+17** cases on RE1+RE2 to the other jurisdiction, and its defence — that the prior cannot hurt a separated head
> — is **true and vacuous**: the arm moves **0 of 396** cases in the widest band, so the pin protects a head the
> evidence already protected, and the cases it costs are the ones where the evidence said nothing.

That is a defect of the *composition* rather than of a weight, and it is the first term in this programme whose
inertness at the head has been measured to be self-inflicted rather than earned.
