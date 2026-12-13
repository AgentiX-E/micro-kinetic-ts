# The pass ledger — what the relational passes are worth on each corpus

**Status: measured, shipped behaviour unchanged.** Nothing in this document moves a default. It prices a pass that
already ships, on the repository's own artifacts, and it records the one number that had never been computed: what
the pass costs on the corpus the published nine-cell table is taken from.

## 1. The question the joint number cannot answer

Every published cell is a **joint** reading. The engine's answer is not the arg-max of its scores: two relational
passes permute a finished list of adjacent candidates, reading instruments no term scores
(`benchmarks/src/terms-dump.ts` states the rule, and the reason a weight screen must re-sort). So when a cell moves,
the movement belongs to the terms **or** to the passes, and the published number cannot say which.

It can be split, and cheaply: a dump carries every candidate's `score`, so re-sorting it by that field reproduces
the engine **without** the passes. Subtracting the two answers prices the passes on the artifact the run already
uploaded — no new run, ¥0.

The method is not new. `terms-dump.ts` already warns that a weight screen's own control reports the pre-pass engine,
and it quotes the FSE'26 half's number (+68 at the time of writing). What had never been done is applying it to the
**second** corpus. It is a property of the dump format, so it applies to any dump of that shape.

## 2. The measurement

`benchmarks/src/run-pass-ledger.ts` reads one or more dumps and prints the ledger. On the four artifacts the
2026-11-29 and 2026-12-13 runs left behind:

```
cell                       n   pub score  both  gave  cost   net  tied  abs  unj
FSE26                   1422  1157  1086  1066    91    20   +71     0    0    0

RE1:OnlineBoutique       125   113   118   113     0     5    -5     0    0    0
RE1:SockShop             125   119   121   119     0     2    -2     0    2    0
RE1:TrainTicket          125   113   117   107     6    10    -4     0    0    0
RE2:OnlineBoutique        90    84    84    84     0     0    +0     0    3    0
RE2:SockShop              90    89    88    88     1     0    +1     0    1    0
RE2:TrainTicket           90    76    82    76     0     6    -6     0    0    0
RE3:OnlineBoutique        30    26    26    26     0     0    +0     0    3    0
RE3:SockShop              30    24    28    24     0     4    -4     0    0    0
RE3:TrainTicket           30    22    25    22     0     3    -3     0    0    0
— RCAEval total          735   666   689   659     7    30   -23     0    9    0
```

Read the first row and the last row together. The pass that is worth **+71** on FSE'26 is worth **−23** on RCAEval,
and the RCAEval half is negative on **six of nine cells**, positive on one, and zero on two — so it is not one cell's
accident, and it is not a property of a corpus's difficulty either: the same six lines that lose cases in RE3 also
answer 659 of 735 correctly under both readings.

Three facts are worth pulling out of the table:

1. **Our published number is 3.1 pp below our own term vector on this corpus.** 666 published, 689 re-sorted. The
   pass does not merely fail to help here; it costs 23 cases that the terms had already decided.
2. **`gave` and `cost` are not mirror images.** FSE'26 gives 91 and takes 20; RCAEval gives 7 and takes 30. A change
   in the corpus reduced the pass's successes by an order of magnitude and raised its failures by half again.
3. **No head is tied.** `tied` is 0 on all 1 422 + 735 cases, so the re-sort is unambiguous everywhere and this is a
   measurement rather than a convention.
4. **Nine of the 735 cases cannot be answered by any reading of any method.** The `abs` column is the corpus's own
   floor, and it was never on the record before because nothing counted it: `rcaeval-re1_re1ss_orders_loss_4/_5`,
   `re2ob_checkoutservice_delay_1..3`, `re2ss_orders_delay_1`, `re3ob_cartservice_f1_3`,
   `re3ob_currencyservice_f1_1/_2` name a truth the case's `metrics.json` does not contain, so the engine — which
   ranks the nodes its own telemetry names — cannot reach it however it ranks. The ceiling on this corpus is
   therefore **726/735 = 98.78 %**, and the published 666 is **91.74 % of the answerable 726**. Both numbers are now
   read off the same artifact that prices the pass, so neither can drift from the other.

## 3. What the ledger refuses to say

- **Which pass — and this bullet was WRONG when it was written.** It said the failure flow is off
  (`DEFAULT_FAILURE_CONTAINMENT = false`) and therefore the whole of both numbers is `containmentOrder`'s. The
  constant is `true`: the flow pass ships ON, every artifact says so on its configuration line
  (`containmentOrder=true failureContainment=true containmentExcursions=absent`), and the containment pass on
  **RCAEval has no band to measure against at all**, so on that corpus it has never contributed a single case. The
  attribution is therefore backwards: what this ledger prices on RCAEval is the FLOW pass plus an unexplained
  residual (§3.5), and what it prices on FSE'26 is both.
- **That the residual is a pass's.** §3.5 measures a third reordering that neither pass can produce.
- **That −23 is a defect.** A pass that gains 91 and loses 20 is doing its job on the corpus it was fitted to. The
  same pass losing 23 net on another corpus is a statement about the **graph** it reads, and deciding which half is
  wrong is the next experiment's job.
- **That 93.74 % is a result.** It is what the term vector alone answers on this corpus. It is not what the product
  answers, it is not what the published table reports, and it must not be quoted as either. It is a ceiling that
  the shipped configuration is 23 cases below.

## 3.5 A residual neither pass can produce

The ledger's baseline is "the engine without the passes", obtained by re-sorting the dump on its own `score` field.
That baseline assumes the published order IS the score order before the passes run. It is not, and the counterexample
is `RE1`: **no traces at all** (`[trace] No trace data available for 125 cases`, all three systems) and **no band**
(`containmentExcursions=absent`), so neither pass can move anything — and yet **31 of its 375 cases** publish an order
that is not the `score` field's order, by margins up to **0.53**:

| case | position | published | its score | score-first candidate | its score |
| --- | --- | --- | --- | --- | --- |
| `re1ob_checkoutservice_loss_3` | 1 | `paymentservice` | **−0.322** | `checkoutservice` | **+0.208** |
| `re1ob_checkoutservice_loss_5` | 1 | `paymentservice` | −0.297 | `checkoutservice` | +0.235 |
| `re1ob_currencyservice_loss_5` | 1 | `recommendationservice` | +0.093 | `currencyservice` | +0.125 |

The printed `score` is exactly `Σ weight × slope` over the candidate's own printed terms (checked on the first row:
`0.153 + 0.0037 + 0.25 − 0.729 = −0.322`), so the disagreement is not a rendering slip: **the engine published a list
whose order its own published scores do not explain, with every mechanism that could reorder a list unable to act.**

What that means for this ledger, stated plainly: `−23` is an **upper bound** on what the flow pass did, not its
measured contribution, and `+71` on FSE'26 is an upper bound in the same way. The pass prices are still the right
instrument — they cost nothing and they bound the effect — but the numbers must not be quoted as attributable until
the residual is localised.

**Pre-registered next, ¥0 and no dispatch.** Two steps, in this order. (1) An engine-level test: a fixture graph with
`containmentOrder: false`, `failureContainment: false`, no profile and no flows, asserting `analyze` returns its
results in non-increasing `finalScore`. If it FAILS, the reordering is inside the engine and the passes' contract is
misdescribed. (2) If it passes, the reordering is outside `analyze` — the runner's assembly, the label prior's `tail`
jurisdiction, or the `topK` truncation — and the next read is the call path between `analyze` and the dump.
**Falsifier for the whole section:** a case where the residual survives both steps unchanged, which would mean the
printed `score` and the sorted key are two different numbers after all — and that is a defect in the dump, not in the
ledger.

## 4. Why the two corpora disagree — the hypothesis, and its test

The pass reads **containment relations from the call graph**. On FSE'26 that graph is built from each case's own
spans. On RCAEval it is built from a coarse YAML topology plus `ringConnect`, which fabricates an edge for every
service the topology does not name — and that is 44 % of TrainTicket's nodes — 263 of the 735 cases (all 245 TrainTicket
cases, 17 OnlineBoutique and 1 SockShop) carry at least 40 % unmatched nodes. A pass reading containment on a graph whose edges are partly invented is reading an instrument
that does not measure what it claims.

**Pre-registered next step.** Restrict the pass to pairs whose connecting edge is topology-backed (an edge whose
`source` is not `ring-connect`), as a default-off switch with its own ablation arm. Predicted direction on the
recorded population: the `cost` column falls faster than the `gave` column falls, so net rises from −23 toward 0 and
`RE2:TrainTicket` (−6) moves first. **Falsifier:** a cell whose `cost` does not fall, or a fall in `gave` that is at
least as large — either refutes the mechanism, and the pass keeps reading ring edges.

The mechanism is stated as an **edge-provenance restriction rather than a corpus flag** on purpose. A flag keyed on
the corpus name would be a parameter fitted to the benchmark it is measured on; the provenance of an edge is a fact
about the graph the pass is reading, and it is the same fact on both corpora.

There is a second, narrower piece of evidence pointing the same way, and it is worth recording because it is visible
in the `cost` column's cases rather than in this table: of the 30 RCAEval cases the pass costs, four are won by a
**datastore or infrastructure node** above the true service (`orders-db` twice, `carts-db`, `user`), and five by
`ts-admin-travel-service` — a hub the topology connects to almost everything. A datastore has no metric of its own in
these cases, so it can only be promoted by a relation the pass inferred from the graph, which is the same argument
one layer down.

## 5. What was added

| file                                       | change                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `benchmarks/src/pass-ledger.ts`            | **new** — `scoreOrder`, `buildPassLedger`, `formatPassLedger`, `corpusCellOf`; the four-way split, the tie and unjudged counts, and the refusals above                                                                                                                                    |
| `benchmarks/src/run-pass-ledger.ts`        | **new** — the instrument, runnable on any dump of the format, refusing a truncated one                                                                                                                                                                                                    |
| `benchmarks/__tests__/pass-ledger.test.ts` | **new** — 21 tests: the sort and its stable tie-break, each of the four cells on a fixture that isolates it, multi-answer cases, unjudged and tied heads, an unreachable truth counted apart from a miss, row ordering, the renderer's fixed columns, and the cell parser on both corpora |
| `benchmarks/vitest.config.ts`              | `pass-ledger.ts` registered in the coverage population                                                                                                                                                                                                                                    |

No engine file changed, no weight moved, and no cell of the published table is touched by this document.
