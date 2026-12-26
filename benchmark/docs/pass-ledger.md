# The pass ledger — what the relational passes are worth on each corpus

**Status: measured, shipped behaviour unchanged.** Nothing in this document moves a default. It prices a pass that
already ships, on the repository's own artifacts.

> **Revision, iteration 456.** The first version of this document reported `−23` on RCAEval and called it the flow
> pass's cost. That number was an artefact of the CONTROL, not a measurement of a pass: the control was
> `sort(score)`, and the engine publishes `pin(stratify(score))`. On RCAEval the passes moved **zero** cases on
> either arm, and the corrected ledger says so. §3.5 records the localisation, §2 the corrected table, and the
> paragraph of §4 that pre-registered an edge-provenance experiment is withdrawn with its premise.

## 1. The question the joint number cannot answer

Every published cell is a **joint** reading. The engine's answer is not the arg-max of its scores: two relational
passes permute a finished list of adjacent candidates, reading instruments no term scores
(`benchmarks/src/terms-dump.ts` states the rule, and the reason a weight screen must re-sort). So when a cell moves,
the movement belongs to the terms **or** to the passes, and the published number cannot say which.

It can be split on the artifact, at ¥0: a dump carries every candidate's terms as well as its score, so the order
the TERMS produce can be rebuilt without a second run, and subtracting the two answers prices the passes on the
artifact the run already uploaded.

**The control is not `sort(score)`.** That was this document's first claim and it is false; the engine applies two
order transforms that touch no score (`benchmarks/src/order-reconstruction.ts` rebuilds both from the dump):

1. **the emission term's jurisdiction** — the candidates the case could measure keep the slots the base order gave
   to measured candidates and permute only among themselves;
2. **the label prior's `tail` pin** — the head of the order the prior would have produced had it been silent is
   clamped to position 1, which is how `Top@1` invariance under the prior is a construction rather than a hope.

Rebuilding those two transforms reproduces the published order on **1 470 of 1 470** recorded RCAEval cases across
both arms. A control that ignores them is not the engine minus its passes; it is the engine minus its passes
**and** minus both jurisdictions, and every case the two disagree on is then filed as a pass effect.

## 2. The measurement

`benchmarks/src/run-pass-ledger.ts` reads one or more dumps and prints the ledger. `ctrl` is the control the row was
read against (the reconstruction whenever the dump carries terms), `jur` the cases whose score order differs from it
at the head, and `px` the cases read against the score-order proxy because the dump carried no terms — zero on every
row below, because every dump here carries them.

```
cell                       n   pub  ctrl  both  gave  cost   net  jur   px  tied  abs  unj
RE1:OnlineBoutique       125   113   113   113     0     0    +0    6    0     0    0    0
RE1:SockShop             125   119   119   119     0     0    +0    3    0     0    2    0
RE1:TrainTicket          125   113   113   113     0     0    +0   17    0     0    0    0
RE2:OnlineBoutique        90    84    84    84     0     0    +0    0    0     0    3    0
RE2:SockShop              90    89    89    89     0     0    +0    1    0     0    1    0
RE2:TrainTicket           90    76    76    76     0     0    +0   13    0     0    0    0
RE3:OnlineBoutique        30    26    26    26     0     0    +0    0    0     0    3    0
RE3:SockShop              30    24    24    24     0     0    +0    6    0     0    0    0
RE3:TrainTicket           30    22    22    22     0     0    +0    8    0     0    0    0
— RCAEval total          735   666   666   666     0     0    +0   54    0     0    9    0
```

The same instrument on the boundary-free arm (`noinject`) answers **617 of 735**, also with `gave 0 / cost 0`, and
with a larger jurisdiction footprint (94 cases) — that arm changes which candidates exist, so it changes which slots
the two transforms have to preserve, and it changes nothing about the passes' contribution, which is zero on both.

On the two FSE'26 arms the same correction moves the number the other way:

```
cell                       n   pub  ctrl  both  gave  cost   net  jur   px  tied
FSE26 (arm B)          1422  1184  1073  1055   129    18  +111  133    0     0
FSE26 (arm C)          1422  1176  1073  1056   120    17  +103   76    0     1
```

Two facts make that pair a check on the instrument rather than a pair of numbers. **The control is identical
(1 073) on both arms** although the arms differ in their pass configuration — the terms are the same, so the order
the terms produce is the same, which is exactly what a control must be. And **the published count differs by 8**
while the control does not move, which is the passes' effect stated in the only way the artifact can state it.

**Reproduced on artifacts this commit produced.** The push that carried this instrument started the repository's
own `Benchmark — RCAEval Full Dataset` workflow (`benchmarks/src/**` is one of its trigger paths), so the six
recorded dumps above were re-measured by an unchanged engine *after* the change. The fresh artifacts answer the
same two readings to the case: `terms-explain` on **1 470 of 1 470** with the identical jurisdiction counts
(26 / 43, 14 / 25, 14 / 29), and the ledger's `345 / 249 / 72 = 666` with `gave 0 / cost 0` on every cell.
Reproducibility here is a re-run, not a re-read.

Four facts are worth pulling out:

1. **On RCAEval the passes are worth 0, not −23.** The published order equals the terms' order on all 735 cases of
   both arms: neither pass moved a single case there. The old `−23` was 54 cases where `sort(score)` disagreed with
   two jurisdictions the run had ON, counted as a cost.
2. **On FSE'26 the passes are worth +111 / +103, not +71.** With a control that already contains the jurisdictions,
   the same published orders price higher, because the proxy had been giving the passes credit for cases the
   jurisdictions had decided.
3. **No head is tied** on the RCAEval population, and arm C's single tied head makes its row unreadable — which the
   row says rather than hides.
4. **Nine of the 735 cases cannot be answered by any reading of any method.** The `abs` column is the corpus's own
   floor: `rcaeval-re1_re1ss_orders_loss_4/_5`, `re2ob_checkoutservice_delay_1..3`, `re2ss_orders_delay_1`,
   `re3ob_cartservice_f1_3`, `re3ob_currencyservice_f1_1/_2` name a truth the case's `metrics.json` does not
   contain, so the engine — which ranks the nodes its own telemetry names — cannot reach it however it ranks. The
   ceiling on this corpus is **726/735 = 98.78 %**, and the published 666 is **91.74 % of the answerable 726**.

## 3. What the ledger refuses to say

- **Which pass.** It does not name the pass that moved a case: the dump records the finished order, not the moves.
  This is not a hypothetical caution on RCAEval, where the answer is "neither": a corpus on which both passes are
  inert cannot attribute anything, and a ledger that guessed would be inventing the attribution §2 refutes.
- **That the absence of an effect is a defect.** The containment pass requires a fault-free band and `RE1` has none
  (`containmentExcursions=absent` on every artifact); `RE1` also carries no traces at all (`[trace] No trace data
  available for 125 cases`), so the flow has no failed interface to read. Zero is what the inputs permit, and the
  next step is to BUILD the band (`docs/arm-diff.md` §6), not to reinterpret the zero.
- **That `ctrl` is a ceiling on what the passes could do.** It is the order the terms produce, which is a different
  quantity from the best order the terms could be RE-WEIGHTED into. The two must not be quoted as one.

## 3.5 The residual, localised

Iteration 455 recorded **31 of `RE1`'s 375 cases** whose published order their printed scores do not explain, with
margins up to 0.53, and pre-registered two localisations. Both ran; the second is the one that answered.

| case | position | published | its score | its score WITHOUT the prior | score-first candidate | its score |
| --- | --- | --- | --- | --- | --- | --- |
| `re1ob_checkoutservice_loss_3` | 1 | `paymentservice` | **−0.322** | **+0.407** | `checkoutservice` | +0.208 |
| `re1ob_checkoutservice_loss_5` | 1 | `paymentservice` | −0.297 | +0.411 | `checkoutservice` | +0.235 |
| `re1ob_currencyservice_loss_5` | 1 | `recommendationservice` | +0.093 | +0.152 | `currencyservice` | +0.125 |

The published head is the head of the order the prior would have produced **had it been silent** — 0.407 against
0.384 on the first row — and the `tail` jurisdiction clamps it to position 1 by construction. That is the whole
mechanism: not a rendering slip, not a capture defect, not a third pass. `benchmarks/src/order-reconstruction.ts`
rebuilds it from the dump's own triples with the engine's own two functions and reproduces the published order on

- **375 of 375** `RE1` cases (anchored), with **26** jurisdiction moves,
- **270 of 270** `RE2` (14 moves), **90 of 90** `RE3` (14 moves),
- and the same on the boundary-free arm: 375 (43), 270 (25), 90 (29),

for **1 470 of 1 470** overall, with the residual exactly zero and no case refused. The falsifier §3.5 pre-registered
— a case whose residual survives both steps unchanged — did not occur.

The step the previous iteration excluded, and why: `ranking-monotonicity.test.ts` asserts monotone `finalScore` with
both passes off, which is TRUE and irrelevant. Monotonicity of the SCORE says nothing about the ORDER: the two
jurisdictions are order transforms, defined so that a score can be non-increasing and the order still differ. The
previous note read "the engine's own sort is monotone, so the reordering is outside `analyze`" as if the two
statements were the same one.

## 4. Why the two corpora still disagree — and what is left to explain

The RCAEval half needs no explanation now: the flow has no failed interface to read and the containment pass has no
band, so zero is what the inputs permit. **The edge-provenance experiment this section used to pre-register is
withdrawn with its premise**: it was aimed at a `cost` column that no longer exists in the measurement.

The FSE'26 half is where a mechanism is still owed, and it is worth stating in the same terms as before: the pass
reads containment relations from the call graph, that graph is built from each case's own spans on FSE'26, so
`+111 / +103` is a real effect of reading real edges. Whether the flow's `18 / 17` losses share one mechanism is a
separate question and stays open.

One piece of graph evidence is worth keeping on the record even though its experiment is withdrawn: on RCAEval, 263
of the 735 cases (all 245 TrainTicket cases, 17 OnlineBoutique and 1 SockShop) carry at least 40 % nodes the topology
does not name, and `ringConnect` fabricates an edge for each of them. That is a fact about the graph the pass WOULD
read if it had a band on this corpus — and the band is the next step, not a re-weighting.

## 5. What was added

| file | change |
| --- | --- |
| `benchmarks/src/order-reconstruction.ts` | **new (456)** — `reconstructOrder`, `readCase`: `pin(stratify(score))` rebuilt from a dump's triples with the engine's own functions, and the three refusals (`no-terms`, `no-score`, `sum-disagrees`) |
| `benchmarks/src/run-order-reconciliation.ts` | **new (456)** — per-arm counts of cases the terms explain, cases a pass moved, and cases refused |
| `benchmarks/src/pass-ledger.ts` | **changed (456)** — `controlOrder` (reconstruction, proxy only as a fallback), `controlled`, `proxied` and `jurisdictionMoves`; `scoreSorted` removed rather than kept as a second, wrong control |
| `benchmarks/__tests__/order-reconstruction.test.ts` | **new (456)** — 16 tests: the pin, the emission stratum, membership read from the triple (a measured zero and the writer's absent triple), duplicate term names, the three refusals, and `readCase`'s verdicts |
| `benchmarks/__tests__/pass-ledger.test.ts` | **changed (456)** — the control on both paths, the pin case filed as `neither` rather than as a cost, the proxy count, null scores, and the widened report |
| `benchmarks/src/pass-ledger.ts` (455) | the four-way split, the tie and unjudged counts, and `corpusCellOf` |
| `benchmarks/src/run-pass-ledger.ts` (455) | the instrument, runnable on any dump of the format, refusing a truncated one |

No engine file changed, no weight moved, and no cell of the published table is touched by this document.
