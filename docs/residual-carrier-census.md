# The residual carrier census — `log`, `failedEdge`, `labelPrior` on FSE'26

Pre-registration: `PREREGISTRATION_562` (docs repository). Register entry: §519. This document
reports the census only; it adopts nothing and changes no engine option.

## 1. What is censused

Three score terms remain among the 22 published misses, each the largest head-minus-witness
contribution on its rows:

| term         | production weight | definition                                                                                                                                                                                                                                                                       |
| ------------ | ----------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `log`        |                 1 | `logWeight × logScores.get(v)`; post-injection ERROR/FATAL evidence, `logSignalMode = count`, `logNormalisation = max`, produced by `computeLogScores`                                                                                                                           |
| `failedEdge` |                 3 | `failedEdgeWeight × failedEdgeScores.get(v)` when the failed-edge direction gate admits the case (`weight = 3`), otherwise `weight = 0`; credits the CALLEE of failed trace edges (`computeFailedEdgeLedger`)                                                                    |
| `labelPrior` |               0.1 | `labelPriorWeight × log p(v)`, `p(v) = (count(v) + 1/V) / (labelled + 1)` from the RCABench TrainTicket leave-one-out incident history (`buildCorpusLabelHistory`, `priorForCase`, `computeLabelPriorValues`), `jurisdiction = tail`, `headPin = corroborated`, `marginGate = 0` |

## 2. Replay verification (before any reading)

Every case was replayed from its raw `case.json` through the production pipeline
(`FSE26Loader.toBenchmarkCase` → `createFse26Pruner()` → `TreePruner.buildFaultGraph` →
`analyzeWithFusion` full width), with the corpus label history built once over all case
directories (`1 422 labelled incidents over 30 services; unreadable=0`). For every candidate and
each of the three terms the replayed contribution was checked against the recorded contribution
(`weight × value`, 1e-6, absence on either side a mismatch); every candidate's `labelPrior` engine
`slope` was checked against an independent `computeLabelPriorValues(profile, scoredIds)` call (1e-6).

> `residual replay verified on 1422 cases (1422 total); 209064 candidate contributions match to 1e-6; 69688 labelPrior slopes match the independent reading`

No mismatch, no abort. The scan finds **22** misses and reproduces the carrier distribution of
§510/§518: `fanout` 5, `lat` 5, `logTransfer` 3, `selfAnomalyLog1p` 3, `dualFamily` 2, `log` 2,
`failedEdge` 1, `labelPrior` 1.

## 3. The four carrier rows

Head = published `ranked[0]`; witness = highest-scoring accepted candidate in the candidate set.
Both sides' contributions are the replayed term contributions (which equal the recorded ones).

| case (head → witness)                                                                                                | carrier      |     score h / w | margin |        term h / w | carrierGap | margin − gap |
| -------------------------------------------------------------------------------------------------------------------- | ------------ | --------------: | -----: | ----------------: | ---------: | -----------: |
| `ts1-ts-route-service-corrupt-5z9zfl` (`ts-basic-service` → `ts-route-service`, truthRank 3)                         | `log`        | 1.5186 / 1.1824 | 0.3362 |           0.5 / 0 |        0.5 |  **−0.1638** |
| `ts1-ts-travel2-service-request-replace-method-s99vbn` (`ts-route-plan-service` → `ts-travel2-service`, truthRank 4) | `log`        | 1.4504 / 0.3415 | 1.1089 |      1.0 / 0.0032 |     0.9968 |       0.1122 |
| `ts3-ts-config-service-corrupt-7r594z` (`ts-seat-service` → `ts-config-service`, truthRank 5)                        | `failedEdge` | 4.0898 / 1.4182 | 2.6716 |           3.0 / 0 |        3.0 |  **−0.3284** |
| `ts2-ts-station-service-dns-nn49s2` (`ts-order-service` → `ts-station-service`, truthRank 4)                         | `labelPrior` | 0.4999 / 0.3748 | 0.1252 | −0.3453 / −0.4214 |     0.0762 |       0.0490 |

Term detail (from the replay):

| case     | detail                                                                                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `5z9zfl` | `log` map size 50; head log 0.5, witness log 0; recorded weight 1 on both sides                                                                                                         |
| `s99vbn` | `log` map size 50; head log 1.0, witness log 0.0032; recorded weight 1 on both sides                                                                                                    |
| `7r594z` | `failedEdge` map size 5; head failedEdge 1.0 (weight 3), witness absent from the map (`weight = null`, `value = null`, contribution 0 — the direction gate paid nothing to the witness) |
| `nn49s2` | `labelPrior`: `labelled = 1421`, `vocabulary = 30`, head count 45, witness count 21; head log p = −3.4527, witness log p = −4.2143, weight 0.1 on both                                  |

## 4. Reading

1. **Removing the carrier gap flips two rows and only two.** `margin − carrierGap` is negative on
   `5z9zfl` (−0.1638) and `7r594z` (−0.3284): with the term's head-minus-witness difference removed,
   the witness overtakes the head. On `s99vbn` (0.1122) and `nn49s2` (0.0490) the margin survives the
   removal — the carrier term is the largest single contributor but not the whole margin, so a
   term-local change cannot flip those two rows.
2. **`log` is factual evidence, not a bonus.** On both `log` rows the head is the service with an
   actual post-injection ERROR/FATAL log signal (0.5 of the map maximum, and 1.0 — the maximum) and
   the witness carries none (0) or a trace amount (0.0032). The term is one-sided because the
   incident's log evidence is one-sided; the truth is quiet in log space on both cases.
3. **`failedEdge` is a gated 3.0 one-sided indicator.** On `7r594z` the gate admitted the case (the
   head's failed-edge ledger is non-empty, 1.0) and paid the head its full weight 3; the witness is
   not in the failed-edge map at all, so the gap is the full 3.0. This is the same arithmetic shape
   as the `dualFamily` census (§518): a one-sided indicator larger than the raw margin.
4. **`labelPrior` acts here as a tie-break against the truth.** The head occurred in 45 of the 1 421
   historical incidents and the witness in 21, so the prior contributes +0.0762 to the head's margin
   — it is working as designed (tail jurisdiction, corroborated head pin) and it is the smallest of
   the three carrier gaps. Removing the prior keeps the head ahead on this row (0.0490), and
   globally it costs 16 Top@1 (see §5).
5. **Ordering note on `5z9zfl`.** The published per-case record carries `top1Score = 1.5186` and
   `top2Score = 2.5517` (the second-ranked `ts-travel-service` scores higher than `ranked[0]`), i.e.
   the published ranking for that case is not the dump-score order; the census reads `ranked[0]` as
   head, as pre-registered. Recorded for follow-up, not acted on here.

## 5. Term-off counterfactual (post hoc, not an arm)

Re-ranking the recorded dump by `score − recorded contribution of the term` (ties by service id
code-unit ascending) over the 1 422 cases:

| re-sort                   | Top@1 | Top@3 | Top@5 | Δ Top@1 vs baseline |
| ------------------------- | ----: | ----: | ----: | ------------------: |
| baseline (no subtraction) | 1 357 | 1 408 | 1 415 |                   — |
| `log` off                 | 1 100 | 1 233 | 1 333 |                −257 |
| `failedEdge` off          | 1 287 | 1 373 | 1 390 |                 −70 |
| `labelPrior` off          | 1 341 | 1 408 | 1 411 |                 −16 |

All three terms are load-bearing: removing any of them loses Top@1 (and, for `log` and
`failedEdge`, Top@3/Top@5 as well; `labelPrior` is Top@3-neutral). The baseline equals the 561
counterfactual's 1 357 / 1 408 / 1 415 exactly. The numbers also equal the pre-registration's
estimates, which were written before the run.

## 6. Verdict

**Diagnosed as carrier descriptions, not re-weightable axes on FSE'26.** `log` and `failedEdge`
each carry one miss by a one-sided margin smaller than the term gap; `labelPrior` is the smallest
gap and does not hold its row on its own. The weight/mode axes (`log` weight 1 and mode/max
normalisation), the `failedEdge` direction gate (`docs/failed-edge-gate.md`) and the `labelPrior`
weight/jurisdiction/pin (`docs/label-prior.md`, `docs/label-prior-axis-closure.md`) were already
closed before this census. No weight, gate, mode or option was changed; the engine digest stays
`95dee7f767b7`.

Remaining route: the quiet-truth / base-order screen of iteration 563 — on the `log` rows and
elsewhere, the truth is the quiet service and the head is the loud neighbour; the ordering of the
base evidence, not the individual carrier term, is the next lever.

## 7. Reproduction

- Module: `benchmarks/src/residual-carrier-census.ts`; runner:
  `benchmarks/src/run-residual-carrier-census.ts`; tests:
  `benchmarks/__tests__/residual-carrier-census.test.ts` (36 tests, 100 % on all four v8
  dimensions, no mocks).
- Run: `pnpm exec tsx benchmarks/src/run-residual-carrier-census.ts --terms <terms.ndjson> --data-dir <raw cache> --per-case <per-case.ndjson> [--out <json>]`.
- Cost: ¥0.00 — offline replay over the recorded dump and raw `case.json`; no model call, no
  embedding call, no network access.
