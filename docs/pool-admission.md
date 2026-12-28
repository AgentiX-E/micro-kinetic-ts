# The pool: the set a ranking is a ranking OF

`docs/topo-discount-scope.md` §7.4 ends with a sentence about the ranking's **candidate pool**, and the sentence
was forced by the data rather than chosen: twelve of the 94 misses in the published 641/735 arm are a truth that
is `truthInGraph: true` with `truthRank: undefined`. A retrieval census reads those twelve as "unreachable", and
they are nothing of the kind. This document owns the object they were hiding: the set the ranker admits.

## 1. Two sets, one name

| set       | definition                   | size on a 14-node OnlineBoutique graph |
| --------- | ---------------------------- | -------------------------------------- |
| the graph | `faultGraph.callGraph.nodes` | 14                                     |
| the pool  | `{v : selfScore(v) > 0}`     | 8 or 9                                 |

`performTreeRCA` builds `scoredNodes` from the graph's nodes and then admits a node only when its
**post-deduction** self-anomaly is positive:

```ts
// packages/tree/src/pruning/pruner.ts, until iteration 167
for (const [nodeId] of allNodes) {
  const selfScore = selfScores.get(nodeId)!;
  // Only include nodes with significant self anomaly
  if (selfScore > 0) scoredNodes.push({ serviceId: nodeId, score: selfScore, depth });
}
```

Two comments in this repository called that set the graph — `run-rcaeval.ts`'s record docblock (corrected in
iteration 166) and `loss-census.ts`'s module header (**corrected in iteration 167**). Neither was a typo: both
were written before the deduction existed, when `selfScore` was the graph's own anomaly and only a genuinely
silent node could read zero. The deduction made the filter observable by producing zeros on purpose.

## 2. Why a zero is not a small number

The charge is `ρ · min(a_v, e_v)`. At the shipped boundary — `ρ = 1`, `gate = 1`, charging only a node its
callees account for **in full** — a caller whose explaining callee is at least as large as itself is charged its
entire anomaly and reads exactly `0`. It then fails `selfScore > 0` and leaves `scoredNodes`.

So the operator's output is not "the victim placed low". It is **the victim absent**, and the difference is not
rhetorical:

- an absent truth has no `truthRank`, so `classifyLoss` files it as `RETRIEVAL` — a class whose own definition is
  _no ranking of that set could have returned it_, which is true and useless, because the set was built by
  deleting it;
- a low-ranked truth is `RERANK_DEEP` and is a statement about the priors;
- the two require different work, and until `truthAnomalyBefore` existed the census could not tell them apart.

The three largest single-case movements in the refused `caller` scope arm are exactly this shape:
`checkoutservice_loss_3` 1.976 → 0.099, `orders_delay_2` 2.260 → 0.041, `orders_delay_3` 2.237 → 0.004.

**But "absent" does not mean "deleted", and this document's predecessor said it did.** §7.4 of
`docs/topo-discount-scope.md` read the twelve `truthRank: null` cases as nodes the operator had explained away.
That was an inference from a census that carried no way to check it, and the first measurement of it — §8 below —
finds **none of them deleted** on the two cells a local corpus can run: the one absent truth there reads
`truthAnomalyBefore = 0`, i.e. it was **silent**, and no callee could have explained an anomaly that did not
exist. The class is real and the pool is genuinely narrower than the graph; the CAUSE of the narrowness is what
was unmeasured, and it splits into the six answers below.

## 3. The knob, and why it is not a coefficient

`PoolAdmission = 'positive' | 'graph'`, shipped as `positive`
(`packages/tree/src/causal/topology-fault-graph.ts`, `TreePrunerOptions.poolAdmission`). `graph` admits every node
the engine was handed, each still ranked by its own `finalScore`.

This is the first knob on the dispatch surface that is **not a term of the score**. The four deduction knobs
(weight, gate, scope, closure) all scale or gate one term and all failed one after another in
`docs/topo-discount-scope.md` §7.3, for the reason that document states: none of them can change the form
`min(a_v, e_v)`. `poolAdmission` does not touch that form at all — it changes the **denominator**, which is why it
survives the closure of that axis rather than extending it.

Two consequences a reader must hold onto:

1. **Admission is not promotion.** A node admitted with `selfScore = 0` enters with `log1p(0) = 0` on the base
   term and can only be carried upward by a prior — `failedEdgeWeight` (shipped at 3, the largest weight in the
   formula), the trace vote, the log term. Whether a prior is enough is the measurement, not an assumption:
   `packages/tree/__tests__/unit/pool-admission.test.ts` pins that an admitted silent node lands **last**.
2. **The reading is a rate over a different population.** `pool` rises, so an accuracy fraction's denominator
   changes and the two arms' percentages are not the same quantity. That is why the value is printed on the
   configuration line of both runners — `poolAdmission=positive` — and why `fse26-report.test.ts` asserts it is
   printed unconditionally rather than omitted at its default.

## 4. What the local instrument already says

Admitting the zero-anomaly nodes instead of filtering them, on RE1:OnlineBoutique, moves **107 → 108**, and the
single recovered case is `re1ob_adservice_loss_4` — the one case in that cell whose truth was absent from its
pool. The other eleven of the twelve are in cells without a local corpus, which is why this is a dispatch and not
a reading.

## 5. The instrument that makes the arm readable

`LossRecord.truthAnomalyBefore` — the truth's anomaly **before** the deduction, read off `faultGraph.anomalyScores`
(which `deductExplainedAnomalies` never mutates; it returns a new map). One number, one threshold, six answers:

| `classifyTruthAbsence` | condition                          | owner of the failure                       |
| ---------------------- | ---------------------------------- | ------------------------------------------ |
| `ranked`               | `truthRank` present                | none — the truth is in the ranking         |
| `explained`            | absent, `truthAnomalyBefore > 0`   | the operator deleted a node that had moved |
| `silent`               | absent, `truthAnomalyBefore === 0` | the corpus or the detector                 |
| `not-in-graph`         | `truthInGraph: false`              | graph construction                         |
| `errored`              | the analysis threw                 | the engine                                 |
| `unmeasured`           | absent, no `truthAnomalyBefore`    | the artifact predates the column           |

The last row is the rule this repository applies to every absence: a missing measurement is never reported as a
measured zero. The split is what turns §7.4's sentence into a count, and the count is what the next arm is read
against.

## 6. Predictions for the dispatch, recorded before it

Written before any arm of `poolAdmission=graph` exists, so that the reading can refuse them rather than explain
them. The control is the shipped configuration on the same commit, re-taken bare (641/735 expected, zero flips).

- **P1 — the mechanism.** At least **eight of the twelve** `truthInGraph: true, truthRank: null` cases change
  classification: they gain a `truthRank` (any value) instead of `undefined`. If fewer than eight do, the twelve
  are not the class this knob addresses and the arm's total, whatever it is, is not that mechanism.
- **P2 — the total.** ≥ **645 of 735**. Admission can only add candidates, so a caller that outranked the truth
  cannot be displaced by it; what admission adds is the truth's own `finalScore` back into the comparison. The
  local reading is +1 on 125 cases, so proportional transfer predicts ~+6, and anything below 645 is a refusal.
- **P3 — no cell down.** No cell below its published value by **≥ 3 cases**. Admission cannot remove a candidate,
  so a fall of three in one cell is not a cost of the knob; it is a different engine.
- **P4 — the mechanism is the prior, not the anomaly.** Every case P1 recovers has the truth entering with
  `rca_score = 0`, so it is ranked by the signals alone. If the recovered cases' truths enter with a positive
  `rca_score`, the zeros were not zeros and `selfScore > 0` was never the filter this document describes.

**Refusal rule, written in advance:** refuse the arm if P1 or P3 fails, whatever the total. A total that rises
without the mechanism is the class of result `docs/topo-closure.md` §9 refused for the label defect: not an
explanation, and not publishable as one.

## 7. How to re-measure locally

```bash
# the control — the shipped configuration, and the same command without the flag
pnpm exec tsx benchmarks/src/run-rcaeval.ts \
  --data-dir /root/rcaeval-local --suite re1 --system ob \
  --pool-admission positive --loss-census /tmp/pool-positive.jsonl

# the arm
pnpm exec tsx benchmarks/src/run-rcaeval.ts \
  --data-dir /root/rcaeval-local --suite re1 --system ob \
  --pool-admission graph --loss-census /tmp/pool-graph.jsonl

# read the two classifications, not the two totals
python3 - <<'PY'
import json
for arm in ('positive', 'graph'):
    rows = [json.loads(l) for l in open(f'/tmp/pool-{arm}.jsonl')]
    absent = [r for r in rows if r.get('truthRank') is None and r.get('truthInGraph')]
    print(arm, 'absent:', len(absent),
          'explained:', sum(1 for r in absent if (r.get('truthAnomalyBefore') or 0) > 0),
          'silent:', sum(1 for r in absent if r.get('truthAnomalyBefore') == 0))
PY
```

On the workflow side the knob travels through the packed `anomaly_knobs` block (golden half) and
`ranking_knobs` (FSE'26 half) as `pooladmission=graph` / `pool_admission=graph`; both refuse a third name rather
than resolving it to the default.

## 8. The local readback: two cells, four arms, and one correction

Two assembled cells (RE1:OnlineBoutique 125, RE3:SockShop 30), shipped configuration otherwise untouched
(`ρ = 1`, `gate = 1`, `external`, `max`), one variable per pair of rows.

| arm                  | RE1:OB AC@1 | RE3:SS AC@1 | total /155 | mean `pool` OB | mean `pool` SS |
| -------------------- | ----------: | ----------: | ---------: | -------------: | -------------: |
| `positive` (shipped) |     107/125 |       18/30 |    **125** |            9.0 |           12.0 |
| `graph`              |     108/125 |       18/30 |    **126** |           13.0 |           15.0 |

Three findings, and the second is why the instrument shipped with the knob rather than after it.

1. **The knob is worth exactly one case on these cells, and the arm is therefore not decidable locally.** +1 on
   155 is far inside one standard error; the dispatch is the measurement, as it was for the scope arm.
2. **The one recovered case is `re1ob_adservice_loss_4`, and it is `silent`, not `explained`.** Its
   `truthAnomalyBefore` is `0`: the truth carried no deviation of its own before the deduction, so the deduction
   had nothing to delete, and the shipped filter dropped it for the only reason that filter ever had. §7.4's
   reading of the class — "the truth was explained away" — is refuted on the one case it can be checked against.
   In the `graph` arm the case reads `truthRank = undefined → 1` and `rca_score = absent → 0`: a candidate whose
   BASE TERM is zero is ranked first by the priors alone. Exactly one other case moves at all
   (`re1ob_productcatalogservice_loss_3`, truth rank 5 → 6, still a miss), and no case in either cell breaks.
3. **Across both cells, the count of truths that are `absent` with `truthAnomalyBefore > 0` is ZERO.** Not one
   published-style miss in 155 local cases is a deleted truth. So the twelve are, on this evidence, mostly the
   other thing: a truth with no deviation at its own origin, which is a signal problem dressed as a pool problem.
   The `pool` column says the widening is real and large — mean 9.0 → 13.0 on OnlineBoutique and 12 → 15 on
   SockShop — while the accuracy it buys is one case, and the two facts are consistent rather than disappointing:
   a ranking's extra candidates are drawn from nodes with no base term, so only a case whose truth is carried by
   a prior can move at all.

What that changes is the arm's expected mechanism, not its expected sign. Admission restores a candidate whose
base term is `log1p(0) = 0`, so it can only be carried by a prior — which is exactly what
`re1ob_adservice_loss_4` needed, and which is why P4 below is the prediction that matters rather than P2. A
`graph` arm that moves nothing would say the priors cannot lift a silent origin on these corpora, and that is a
stronger and more useful result than the +1 is.

## 9. The readback: the mechanism is complete, the magnitude is not, and my refusal rule had a hole

Two remote arms on `ff965bc4`, both bare of other knobs: `41113102918` (a bare dispatch, the control) and
`41113107920` (`anomaly_knobs=pooladmission=graph`). All totals come from the per-case census, never from the
suite line.

| cell               | control `positive` |     `graph` |      Δ |
| ------------------ | -----------------: | ----------: | -----: |
| RE1:OnlineBoutique |            107/125 |     108/125 | **+1** |
| RE1:SockShop       |            117/125 |     117/125 |      0 |
| RE1:TrainTicket    |            106/125 |     106/125 |      0 |
| RE2:OnlineBoutique |              83/90 |       83/90 |      0 |
| RE2:SockShop       |              88/90 |       88/90 |      0 |
| RE2:TrainTicket    |              75/90 |       75/90 |      0 |
| RE3:OnlineBoutique |              25/30 |       25/30 |      0 |
| RE3:SockShop       |              18/30 |       18/30 |      0 |
| RE3:TrainTicket    |              22/30 |       22/30 |      0 |
| **total**          |        **641/735** | **642/735** | **+1** |

And the class the arm was built for, read from the same two censuses rather than from the accuracy column:

| reading                                          | control | `graph` |
| ------------------------------------------------ | ------: | ------: |
| `RETRIEVAL` misses (the suite's own count)       |  **12** |   **0** |
| of those: `silent` (`truthAnomalyBefore = 0`)    |       6 |       — |
| of those: `explained` (`truthAnomalyBefore > 0`) |       6 |       — |
| of those: recovered to a rank                    |       0 |  **12** |
| of those: recovered to rank 1                    |       0 |   **1** |
| of those: `rca_score = 0` on entry               |       — |  **12** |

Four findings, and the first is why the instrument shipped with the knob.

1. **The class is two classes, in equal halves.** Six of the twelve are `silent` — the truth never deviated, so
   the deduction had nothing to explain — and six are `explained`, charged in full by a callee. §7.4 counted the
   twelve and named one cause; the census now names two, and the split is exactly 6/6. Neither half is a pool
   problem: one is a signal problem at the origin, the other is the operator doing what `gate = 1` says.
2. **Admission recovers every CANDIDATE and almost no ANSWER.** Twelve of twelve gain a rank (P1, TRUE — the bar
   was eight), and one of twelve becomes correct: `re1ob_adservice_loss_4` at rank 1, the case the local cell had
   already found. The other eleven land at 2, 2, 4, 4, 4, 6, 9, 11, 11, 13, 15.
3. **Every recovered candidate enters with a zero base term.** `rca_score = 0` on all twelve (P4, TRUE), so each
   is ordered by priors alone. Their `finalScore` splits cleanly into two groups: 0.25 / 0.25 / 0.25 / 0.25 and
   0.5646 / 0.5646 / 0.5639 for the eight a prior carries, and 0.0028 / 0.0012 / 0.0011 / 0 / 0 for the four it
   does not. A candidate whose `finalScore` is 0 is in the ranking and cannot win it.
4. **No cell and no fault type goes down** (P3, TRUE). Admission only adds candidates; the +1 is the only
   movement in the nine cells.

**P2 is FALSE: 642, not ≥ 645.** And here the record has to state a defect of its own method rather than a result:
the refusal rule written in §6 refuses the arm "if P1 or P3 fails, whatever the total", and both passed. So by
the letter of the rule the arm is **not refused** — while its total missed the only number that speaks to
whether it is worth shipping. The rule treated the total as a reading and the mechanism as a veto, when the
honest ordering is the reverse: a mechanism can be confirmed and still not be worth a change, and a total cannot
be confirmed at all without a mechanism. That asymmetry is recorded here rather than repaired silently.

**Decision: the arm is not enrolled.** `DEFAULT_POOL_ADMISSION` stays `positive`. Three reasons, in order of
weight: the gain is +1 of 735 (+0.14 pp) against a binomial standard error near 1.2 pp, so it is
indistinguishable from noise; every published artifact's `pool` column would move by two to five nodes, which
makes every downstream rate a different quantity for no measured return; and the mechanism's own reading — twelve
candidates recovered, one answer — says the binding constraint is not the set but the SIGNAL, since eight of the
twelve recovered candidates carry a prior worth ≤ 0.56 and four carry none at all.

What that points at is the next axis and it is not a knob: a source that is silent on every channel it reports is
invisible to a formula whose base term is `log1p(selfAnomaly)` and whose priors are all functions of movement.
`docs/pool-admission.md` was built to prove the class existed; it now says the class exists, is half silence, and
cannot be reached by admitting more nodes.

## 10. The FSE'26 reading (it.310): the class is EMPTY there, and the reason is the space

The axis above was measured on the nine cells, where a deviation-space map lets a zeroed node leave the pool. On
RCABench it has never been measured, because the operator never fired there at all: `external` scope finds no
response channel among the corpus's 87 `container.*`/`k8s.*` names, so no node is deductible and no candidate can
be deleted. Iteration 310 removed that obstacle — `topoDiscountScope = all` charges on this corpus — and crossed the
charge with the pool decision on the same commit, one profile, 1 422 cases, `$0`, no model call.

| arm | `scope` | `gate` | `poolAdmission` | Top@1 | Top@3 | Top@5 | ΔTop@1 | deleted truths |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| **A0** | `external` | 1 | `positive` | **1 156** | 1 228 | 1 249 | — | 0 |
| **A1** | `all` | 1 | `positive` | 1 103 | 1 209 | 1 235 | **−53** | 0 |
| **A2** | `all` | 1 | `graph` | 1 103 | 1 209 | 1 235 | **−53** | 0 |
| **A3** | `external` | 1 | `graph` | 1 156 | 1 228 | 1 249 | **0** | 0 |
| **A4** | `all` | 0 | `positive` | 1 120 | 1 211 | 1 226 | **−36** | 0 |

Three of the five readings are exact rather than approximate, and the exactness is the finding:

1. **A2 and A1 are byte-identical.** `md5(A1.ndjson) == md5(A2.ndjson)`: 1 422 rows, every `truthRank`, every
   `pool`, every `ranked` array. The clamp does not help by a small amount; it has **nothing to clamp**. Across
   1 422 cases there is not one truth with `truthRank: 0`, so the class this axis exists for is **empty on this
   corpus** — and admitting the graph's remaining nodes (A3) moves nothing either, at any `K`.
2. **A3 is the control.** `pool = graph` alone leaves Top@1/3/5 at 1 156 / 1 228 / 1 249 to the case. The pool
   median moves 49 → 50, one node per case, and that node enters at the bottom and stays there: a candidate whose
   base term is 0 is ordered by priors alone, and on this corpus the priors do not carry it. That is §9's finding
   reproduced on 1 422 cases instead of 735, and with a wider pool it is *more* inert, not less.
3. **The charge itself is what costs, at both gates.** `scope = all` at `gate = 1` costs **53** cases and at
   `gate = 0` costs **36**; the losses concentrate in the two largest cells (`HTTPResponseReplaceCode` 171 → 153,
   `HTTPRequestReplaceMethod` 139 → 123) and touch twelve fault types. So the shipped `external` predicate is worth
   **+53 cases (3.73 pp) on this corpus** — the first measurement of that predicate's contribution here, and it is
   an order of magnitude larger than the two cases it is worth on RE3/SockShop.

### Why the class is empty: a tie the operator creates is not a tie the data has

A deletion requires a **unique** minimum. `rankNormalizeScores` (the transform `applyAnomalyNormalization` maps the
operator's output back through, because the builder rank-normalises this corpus) assigns a tie group the group's
**average** 0-indexed rank:

```
normalized(group starting at i, ending at j, n entries) = ((i + j) / 2) / (n − 1)
```

Measured on one lost case (`ts0-ts-basic-service-request-replace-method-gqn7nd`, 50 nodes), on the deviation map
the operator actually reads:

| map | entries at the minimum | value of the minimum | after `rankNormalizeScores` |
| --- | ---: | ---: | --- |
| raw | **1** | 1.71e-4 | 1 entry at **0** → the pool loses it (49) |
| `external` (shipped, inert) | 1 | 1.71e-4 | 1 entry at **0** (49) |
| `all` | **19** | **0** | 19 entries at **0.1837** → pool 50 |

`scope = all` zeroes **19 of 50** nodes on that case. Nineteen nodes tied at exactly zero receive
`(0 + 18) / 2 / 49 = 0.1837` — the score of the **ninth**-ranked node — so every charged node is re-admitted *above
the eight least-anomalous nodes it was meant to fall below*. The operator's zero is not a zero after the transform:
**the tie-average is the right rule for a tie the data has and the wrong rule for a tie the operator creates.**

That is why the pool axis cannot reach this failure and why the clamp is vacuous here: the charged candidates are
not missing, they are **promoted**, and no pool decision can demote them. It is also why the loss is larger at
`gate = 1` (−53) than at `gate = 0` (−36): the gate decides *how many* nodes are charged to exactly zero, and every
one of them joins the promoted tie group.

### What this closes, and what it opens

**Closes** the pool question on both halves: `+1` of 735 where a zeroed node can leave (`§9`), `+0` of 1 422 where it
cannot (`§10`), with the mechanism named rather than inferred. `DEFAULT_POOL_ADMISSION` stays `positive`, and the
argument is now structural instead of statistical.

**Opens** one thing, and it is not a knob: the operator's output is expressed in a space that re-quantises it. On a
rank surface, "this node is fully explained" can be written as *0* (deleted, or admitted at the floor) or as *the
band's average rank* (promoted), and the corpus's own transform chooses the second. A future arm would have to
return the charged set through a transform that keeps it at the bottom — which changes what the ranking reads, so
it is a change of space rather than of the operator, and it belongs to whoever measures `rank` against `minmax`
first. It is recorded here rather than attempted, because the two arms above are the measurement that says the
question is real.

**And a third question was left open here that `docs/pool-absence-ledger.md` now owns:** whether an absent truth
with a positive pre-deduction anomaly was charged by the OPERATOR or floored by the TRANSFORM. On the nine cells
§9 read six such truths and called all six `explained`; that label is an inference, and the ledger replaces it with
three measured classes (`zeroed` / `partial` / `floored`) plus the callee the charge was attributed to.

**Answered (iteration 465):** the operator, on all six. Dispatch `49201502375` reads `zeroed` 2 in RE1 and 4 in
RE2 with `partial`, `floored` and `explained` empty on all nine cells, so the transform's floor is not implicated in
this population and the pool filter shares the operator's space on both families where the question was raised.

**And the charge itself was then read channel by channel (iteration 466), which changes the answer above from "a
defect of the operator" to "a defect one level up":** the 34 channels the six cases share split 19 to the truth, 9 to
the explainer and 6 ties, and the decisive column is the median — the truth's `latency-50` rose 4.6×–26× while its
explainer's rose 1.03×–1.67×. Each node's anomaly is a MAXIMUM over its channels, so the two sides of
`min(a_v, e_v)` land on different order statistics and the charge compares a tail with a body. That is a
composition defect, not an admission one, and `pool-absence-ledger.md` §11–§12 is where it is now measured.

## 11. The enrolment (iteration 538): admit positive LOG EVIDENCE — `DEFAULT_POOL_ADMISSION = 'log-evidence'`

§9 closed the pool question on the SET, not on the pool as a whole: it showed that admitting the whole graph
moves nothing (+1 of 735, the single case already carried by `graph`'s first arm) while widening every pool by
two to five nodes. It left a narrower hypothesis unmeasured — **a node the operator deleted because a callee
explained its metric anomaly in full can still carry EVIDENCE of its own on another channel, and the strongest
channel in the ranking is the `log` prior (`weight 1`, one line higher than every other prior).** The pool test
reads only the metric self-anomaly, so that node reads `selfScore = 0`, is absent from the ranking, and the
`log` term is never allowed to rank the one candidate it has already named.

### The operator

`PoolAdmission = 'positive' | 'graph' | 'log-evidence'`; `log-evidence` admits

```ts
admit(v) := selfScore(v) > 0 || logScores[v] > 0
```

where `logScores` is the map `computeLogScores` already returns to `performTreeRCA` and is the same number the
`log` term is paid from (`ln(1 + logWeight·slope)`'s slope side). Admission is not promotion: the node enters at
its own score, `logWeight · slope` plus whatever priors carry it, and no weight or coefficient changes. The
operator is a strict superset of `positive` and a strict subset of `graph`; on a case with no logs (`logScores`
absent or all zero) it is **the identity**, bit for bit.

### Why it is `log-evidence` and not `graph`

`graph` was measured too, on the same snapshot: RE1 `360` (`re1ss_payment_loss_1` lost — its truth is replaced
by `orders`, admitted with `dualFamily 0.25` for `0.099`, and `orders`'s own `log` slope is **0**, so it is a
node with NO positive evidence a whole-graph pool lets in), RE3 `81` (+1), RE2 `256` (flat): net 697, with a
loss. The loss is exactly what `log-evidence` excludes — a zero-self-score node with no log evidence — and the
gain is exactly what it keeps. That contrast is the mechanism's own control, and it is why the shipped word
names the evidence rather than the graph.

### The reading (local TF-IDF snapshot; the strict cells' snapshot)

| panel | baseline (`positive`) | `log-evidence` | delta |
| --- | --- | --- | --- |
| RE1 Top@1 / 3 / 5 (375) | 361 / 369 / 375 | 361 / 369 / 375 | 0 / 0 / 0 |
| RE2 Top@1 / 3 / 5 (270) | 256 / 262 / 266 | 256 / 262 / 266 | 0 / 0 / 0 |
| RE3 Top@1 / 3 / 5 (90) | 80 / 84 / 87 | **81 / 85 / 88** | **+1 / +1 / +1** |
| **total (735)** | 697 | **698** | **+1** |
| FSE'26 Top@1 / 3 / 5 (1422) | 1 395 / 1 409 / 1 416 | 1 395 / 1 409 / 1 416 | 0 / 0 / 0 |
| Cloud-OpsBench six arms (156) | enrolled 85 / 125 / 142 | 85 / 125 / 142 | 0 / 0 / 0 |

The nine cells: RE1 `116 / 122 / 123` (`361/375`), RE2 `84 / 89 / 83` (`256/270`), RE3 `26 / 28 / 27`
(`81/90`), `TOTAL 698/735 = 94.97 %`; `Top@3 716`, `Top@5 729`; **no cell down**. The one moved case is
`re3ob_cartservice_f1_3`: truth `cartservice` enters on `log` `1×1.0` + `dualFamily 0.25` + `labelPrior
−0.220` = `1.030`, ahead of the shipped leader `frontend` at `0.931` (`selfAnomaly 1.229`, `emission 0.5`,
`labelPrior −0.799`). Two further RE3 cases change their candidate list without moving the leader
(`re3ss_orders_f1_2` and `f1_3` gain `front-end` at `0.216` / `0.215` from `log 0.5`; truth `orders` stays
`2.287` / `2.578`), and one RE2 case changes its list without moving `user`. RE1 changes in **0 of 375**
cases: its cases carry no log channel (`docs/log-channel-mechanism.md`), so the operator is the identity there
by construction.

FSE'26 is the identity by measurement (same artifact bytes on all 1 422 cases; zero candidates have zero self
score with positive log evidence). Cloud-OpsBench's six arms are byte-identical to the committed baseline
(`benchmarks/baselines/cloudopsbench-arms.json`): shipped-before-enrolment `84 / 111 / 129`, enrolled
`85 / 125 / 142` (CA@1 `0.5449`), gate-0.02-everywhere-0.1 `90 / 126 / 139`, gate-0.02-everywhere-0.05
`91 / 119 / 133`, logs-side-channel `85 / 124 / 144`, logs-count `84 / 124 / 144`.

### What moves with it

`DEFAULT_POOL_ADMISSION` becomes `log-evidence`; the `signals:` line carries it, so the configuration digest moves
`4bcbb9b5d30a → 493e19080e44`; `benchmarks/baselines/rcaeval-nine-cells.json` and the anchor marker roll with
it. `positive` and `graph` remain dispatchable arms and must name themselves on the artifact. The gate is stated
rather than hidden: `log-evidence` is a strict superset of the operated pool, and the claim is the 735-panel
enrolment (accounting for the `log` term's own ranking power), not a claim that every zero-self-score node with
a log line should be ranked — in Cloud-OpsBench's internal `logs` arms the word was measured and moved nothing.

**Not claimed.** Any RE1 or RE2 movement; any FSE'26 or Cloud-OpsBench gain (both identity); statistical
significance above a binomial standard error of ~1.2 pp for a single case (the claim is the pre-registered strict
domination across the three gates, with the mechanism named); any reopening of `graph` or of the `positive`
arm's history. Full numbers: `docs/closed-axes-register.md` §480, `docs/sota-comparison.md` §0p-xvi.

## 12. The restart-evidence extension (iteration 539): `log-evidence` reads the log STREAM, not only its error slope

`log-evidence` admitted a node whose metric self-anomaly the operator had explained away only when the `log`
term's slope was positive — `admit(v) := selfScore(v) > 0 || logScores[v] > 0`. Iteration 539 adds the log
stream's **lifecycle** channel (`docs/restart-evidence.md`): `computeRestartScores` gives a service `1` when it
logged a startup / restart signature at or after the injection time and none before it, and the same word now
admits on that evidence too:

```ts
admit(v) := selfScore(v) > 0 || logScores[v] > 0 || restartScore(v) > 0
```

The clause is load-bearing for exactly two cases on the golden 735: `re3ob_currencyservice_f1_1` and
`re3ob_currencyservice_f1_2` were `GT rank=ABSENT` under 538 (`GT anomaly=0.0000`, no `log` slope) and enter at
`restart 1×1.0` to read rank 1. A third (`re3ob_currencyservice_f1_3`, rank 5 in the pool) was already admitted
and is promoted by the term itself; six further moved cases (four RE3 `ts-route-service`, two RE2) were already
in the pool. `positive` and `graph` keep their meaning; a case with no logs, or with no lifecycle rows, is the
identity.

The golden nine cells move `698/735 → 707/735 = 96.19 %` (`RE2:OnlineBoutique 84 → 86`,
`RE3:OnlineBoutique 27 → 30`, `RE3:TrainTicket 26 → 30`, no cell down; `Top@3 716 → 722`, `Top@5 729 → 731`),
FSE'26 is the identity, and the two Cloud-OpsBench log arms move with the restart term while the four
metric-only arms stay byte-identical. Full numbers: `docs/restart-evidence.md`, `docs/closed-axes-register.md`
§482, `docs/sota-comparison.md` §0p-xvii.
