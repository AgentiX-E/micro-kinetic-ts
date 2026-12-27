# The label prior's axis, closed on three corpora at once

Owner document for the label prior's **jurisdiction**, and for the sentence that closed it wrongly. The term itself
is owned by `label-prior.md`; the FSE'26 half by `label-prior-fse26.md`; the Cloud-OpsBench half by
`cloud-opsbench-connection.md`. What none of them owns is the comparison across the three, and that is what this
file is.

## 1. A correction, because the refusal was right and its reason was not

Iteration 468 published this sentence about the pin (`tail`):

> refused as a default because the same word costs `Top@1` two cases on FSE'26 and eleven `CA@1` on Cloud-OpsBench.

Both halves are wrong as stated, and the second is wrong in **sign**. The artifacts:

| claim                     | artifact                               | reading                                                                                                                                                                                                           |
| ------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FSE'26 `Top@1` −2         | `label-prior-fse26.md` §2, arms E vs B | `1 186` vs `1 184` — **−2 of 1 422**, exact `p = 0.878`, and E also gains **+3 at `Top@5`** (`1 282` vs `1 279`)                                                                                                  |
| Cloud-OpsBench `CA@1` −11 | `baselines/cloudopsbench-arms.json`    | `enrolled` **84** vs `gate-0.02-everywhere-0.1` **90** — the flip **gains 6** (was 80 vs 90, gains 10, under the pre-531 `channel` default; re-read in 532 under `channel-rise`, `cloud-opsbench-connection.md` §13); the `−11` in §12 is the `channel`-era `enrolled vs max-CA@1 = +1 / −11`, i.e. **the pin** loses eleven, not the flip |

So the two numbers that were quoted as the flip's cost are (a) two cases out of 1 422 at `p = 0.878` against a
depth gain of three, and (b) a delta with its subject and object exchanged. **Neither is a cost that could carry a
refusal.** What carries it is `closed-axes-register.md` §410's argument, which is about _what the term measures_:

> on a benchmark the past incidents are the other 734 cases of the same corpus, and a 3.1 pp move in `Top@1` is a
> label distribution being reported as telemetry.

That argument is stronger than the one published, it was already on file, and §3 below is the measurement that
turns it from an argument into a mechanism.

## 2. The three corpora in one table

`benchmarks/baselines/label-prior-arms.json` is the single owner of the thirteen arms the prior has been measured at,
and `benchmarks/src/label-prior-ledger.ts` renders it. Each corpus declares the metric its head count is, because
two of them are `Top@1` over a **service** and one is `CA@1` over a **candidate set**:

```
rcaeval — head = Top@1, 735 cases
  arm                         weight   gate  jurisdiction    head     at3     at5  vs shipped
  shipped                     0.10  0.00  tail            666      —      —          +0
  everywhere-ungated          0.10  0.00  everywhere      686      —      —         +20
  everywhere-gated            0.10  0.01  everywhere      682      —      —         +16
fse26 — head = Top@1, 1422 cases
  arm                         weight   gate  jurisdiction    head     at3     at5  vs shipped
  prior-off                   0.00  0.02  everywhere     1186   1236   1255          +0
  everywhere-ungated          0.10  0.00  everywhere     1184   1260   1279          −2
  everywhere-gated            0.10  0.02  everywhere     1176   1253   1273         −10
  everywhere-gated-price      0.05  0.02  everywhere     1182   1242   1267          −4
  shipped                     0.10  0.00  tail           1186   1260   1282          +0
  tail-gated                  0.10  0.02  tail           1186   1252   1274          +0
cloud-opsbench — head = CA@1, 156 cases
  arm                         weight   gate  jurisdiction    head     at3     at5  vs shipped
  shipped-before-enrolment    0.00  0.00  tail             80    110    129          +0
  enrolled                    0.10  0.00  tail             80    124    141          +0
  gate-0.02-everywhere-0.1    0.10  0.02  everywhere       90    124    138         +10
  gate-0.02-everywhere-0.05   0.05  0.02  everywhere       87    119    132          +7
```

The deltas are read against each corpus's own `shipped` row — `0.1 / 0 / tail` on all three, which is itself a
reading: the engine ships ONE configuration and the three corpora were measured at it.

## 3. The law: a margin threshold does not transport, and its sign flips between corpora

The gate's own input is the base `top1 − top2` the term may act on. Measured off each run's term dump:

| corpus                            | cases | median base margin | withheld at `τ = 0.02` |
| --------------------------------- | ----: | -----------------: | ---------------------: |
| FSE'26                            | 1 422 |         **0.6277** |                  6.3 % |
| RCAEval RE1                       |   373 |         **0.4715** |                 11.8 % |
| RCAEval RE2                       |   270 |         **0.7952** |                  8.1 % |
| RCAEval RE3                       |    90 |         **0.3563** |                  8.9 % |
| Cloud-OpsBench `trainticket` cell |     — |         **0.0102** |                  100 % |

FSE'26 and RCAEval are the same regime to within a factor of two; the Cloud-OpsBench Train Ticket cell is **fifty
times tighter**. So `τ = 0.02` is a gate on one corpus and a no-op on the others — `label-prior-fse26.md` §2 already
states this — and that alone would only make the threshold _hard to site_, not wrong.

What makes it wrong is the **sign**, and the sign is a property of the corpus:

| corpus                 | cases the prior fixes (median base margin) | cases it breaks (median)        | what a gate at the corpus's own scale does                                         |
| ---------------------- | ------------------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------- |
| FSE'26, engine         | 0.0142 (`p90` 0.0960)                      | 0.0531 (`p90` 0.1432)           | **withholds the wins**: −8 against ungated (`1 176` vs `1 184`)                    |
| RCAEval RE1, replay    | **0.2241**                                 | **0.0078**                      | withholds the breaks: +2 (`358` vs `356`) — inside the replay's own one-case error |
| RCAEval RE2, replay    | **0.0072**                                 | — (no break in 270)             | **withholds the only wins**: −5 (`249` vs `254`)                                   |
| RCAEval RE3, replay    | **0.0815**                                 | — (no break in 90)              | −1 (`78` vs `79`)                                                                  |
| Cloud-OpsBench, engine | —                                          | concentrated in the 0.0102 cell | withholds the breaks: `0.5769` against §11's ungated `0.4872`, i.e. **+14**        |

On FSE'26 the prior's **wins sit at smaller margins than its losses**, so a gate withholds exactly the wins. On
RCAEval RE1 the relation is inverted (0.2241 against 0.0078) and the same operator stops withholding them. On
RCAEval RE2 there are no breaks at all, so any gate is a pure loss. **The direction of `top1 − top2` is not a
property of the term, of the error, or of the head: it is a property of the population the term is reading**, and
the populations disagree — which is why the one corpus where the gate reads clearly positive is the one whose head
margins are fifty times tighter than everyone else's.

Two of the four RCAEval lines are replay readings rather than engine readings, and the difference is stated because
it bounds what can be claimed: the replay reproduces RE1 and RE2 to within a case and RE3 to four, so RE1's `+2`
is not a measurement of a gain — it is the absence of a loss. The claim the table carries is about **signs**, and
only the sign of the two outer corpora is outside that error.

That is why the arm dispatched today (`everywhere` with `gate = 0.01`) cannot become a default even if it reads
well: it is a threshold sited on one corpus's sign, and §2's table is the three signs side by side.

## 4. The separation that does exist, and why it may not be used

The last observable the register left open was _the size of the prior's own swing_ — `prior(promoted) −
prior(head)` — against the distance it had to cover. It separates the question sharply. On the three RCAEval suites,
over the flip set of the `everywhere` replay on the control artifact:

| statistic                 | fixes (n = 31) | breaks (n = 6) | AUC (fix > break) |
| ------------------------- | -------------: | -------------: | ----------------: |
| base `top1 − top2`        |         0.0645 |         0.0078 |             0.766 |
| distance to the head      |         0.0921 |         0.0135 |             0.728 |
| **the prior's own swing** |     **0.7958** |     **0.0323** |         **0.968** |

An `AUC` of 0.968 is the strongest statistic any observable has produced on this population, and it must not be
believed, for two reasons that are both visible in the six breaks:

1. **The six breaks are one value.** Their swings are `0.032, 0.032, 0.032, 0.032, 0.032, 0.032` — to three decimals,
   because the prior is quantised: TrainTicket's history gives `log p` values from a handful of counts, so the
   statistic takes few distinct values. The boundary a rule would draw at `0.05` separates **two observations**, one
   of which is printed six times, and the nearest fix below it is `0.028`.
2. **The five of six are one label.** Five of the six breaks promote onto **`ts-route-service`** (`ts-order-service`,
   `ts-train-service` ×2, `ts-travel-service` ×2 → `ts-route-service`), i.e. the prior's error is not "the head was
   close" but "the history's frequent service is a bystander here". A rule keyed on the swing would be keyed on _how
   confident the label histogram is_, which is the exact quantity `§410` forbids a benchmark to read.

**So the axis closes as a class** — `weight`, `gate`, `jurisdiction` and `swing` all in one stroke — on the argument
that its best separator is the leak it is supposed to be measuring around. That is a stronger close than "the gate
does not transport", and it is the first one that names why every arm on this axis has been a wash.

## 5. What this changes about the route

- **The 19 TrainTicket near-ties change owner, and the new owner is the label.** `fault-family-census.md` §4 filed
  them as the only strong-band population with no owner. They now have one: a leave-one-out label prior fixes them,
  and no legitimate instrument has been shown to. They are not closed — they are **not addressable by this family of
  terms**, which is a different and more useful fact.
- **The `everywhere` arm's +20 is not a capability, and the 468 readback should not have called it one.** It is the
  same leak, measured at a different weight. The number stands as a fact about the artifact; the word does not.
- **The 95.37 % ceiling is unchanged as a ceiling.** It says what a perfect instrument would read on this corpus. It
  does not say that a _telemetry_ instrument can reach it, and today's reading is that the 34 strong-band misses
  split into 19 the label can take and 15 nobody has taken.

## 6. The fence, so the class of error cannot recur

| assertion                                                                                       | where                                             | what it rejects                                                                               |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| every Cloud-OpsBench row the ledger carries is **digit-identical** to `cloudopsbench-arms.json` | `benchmarks/__tests__/label-prior-ledger.test.ts` | the second copy drifting — the exact defect that put a `−11` beside an artifact reading `+10` |
| a delta is refused when its two arms sit in different corpora                                   | same                                              | subtracting a `CA@1` from a `Top@1`                                                           |
| a corpus declares its metric, and the table prints it in the heading                            | same                                              | reading a 156-case candidate count beside a 1 422-case service count as one axis              |
| an unmeasured depth is `absent`, and prints as a dash                                           | same                                              | an absent depth printed as `0`, which reads as "no case was answered"                         |
| exactly one `shipped` row per corpus                                                            | same                                              | a zero that has two candidates, where the sign of every delta depends on row order            |
| a field the reader does not know is refused                                                     | same                                              | `gat` for `gate`, silently taking the shipped configuration                                   |
| no sum across corpora is printed                                                                | same                                              | the apple-plus-orange that this file exists because of                                        |

## 7. What is not concluded

- **Not that the prior is worthless.** It is worth `+1.69 pp` at `Top@3` and `Top@5` on FSE'26 in every armed arm and
  `+11` at `Top@3` on Cloud-OpsBench, and the pin keeps both. What is closed is its **head**.
- **Not that RCAEval's 90.61 % is inflated.** Every published golden number is taken under `tail`, so the head is the
  evidence's head. A submission that ran `everywhere` would be the inflated one.
- **Not that the margin is useless.** It is a correct statement of _how decided_ a head is, and the containment order
  and the promotion gate both read it usefully. It is not a statement of _how correct_ a head is.

## 8. The arm that measured §3's third sign, and its readback

Dispatched before any of the above was read: `labelpriorjurisdiction=everywhere,labelpriorgate=0.01`, nine cells,
run `49262606538`. Pre-registered from the band table at 358 / 249 / 78 = 685 replay, against the ungated arm's
replayed 689.

| suite | shipped | ungated `everywhere` | **gated `everywhere`** |
| --- | ---: | ---: | ---: |
| RE1 | 345 | 355 | **357** |
| RE2 | 249 | 255 | **250** |
| RE3 | 72 | 76 | **75** |
| corpus | 666 (90.61 %) | 686 (93.33 %) | **682 (92.79 %)** |

Every cell is up or level against the shipped configuration, and the arm is **four cases short of the ungated flip**
— the same four the replay predicted (685 against 689), so the replay's arithmetic and the engine agree about the
gate to the case, and disagree only about RE3's absolute level as §§ of `head-pin-price.md` already record.

The split is the law of §3 read off the engine rather than off a replay: **RE1 +2** (the gate withholds its six
breaks at a 0.0078 margin and four of its seventeen wins), **RE2 −5** (all six of its wins sit at 0.0072, so the
gate can only withhold wins there), **RE3 −1**. One operator, one threshold, two suites of one corpus, opposite
signs.

**The verdict is unchanged and is now measured at the engine on all three corpora.** The gate does not transport
(the sign flips), it does not rescue the flip (682 < 686), and it does not touch the reason §410 refuses the flip in
the first place. The arm is recorded in the ledger as `everywhere-gated` — a reading, not a capability.
