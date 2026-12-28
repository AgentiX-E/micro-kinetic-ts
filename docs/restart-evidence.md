# Restart evidence — the lifecycle channel of the log stream

Author: Lambertyan · Status: enrolled, iteration 539 · Owner of the `--restart-weight` / `restartWeight` knob

## 0. Summary

A service that logs a startup / restart signature **after** the fault injection and **not before** it is a
change-point of the incident. The log signal (`computeLogScores`) reads only ERROR/FATAL rows, and the RCAEval
corpus assembly discards every other level, so lifecycle rows never reach a ranking term. Iteration 539 adds
`computeRestartScores` (`src/tree/pruning/restart-evidence.ts`), one ranking term `restart` with
`DEFAULT_RESTART_WEIGHT = 1.0`, the matching `log-evidence` pool-admission clause, and the corpus filter that
keeps restart-marker rows alongside ERROR/FATAL rows.

**Measured result (local TF-IDF snapshot, golden 735).** `TOTAL 707/735 = 96.19 %`, `Top@3 722`, `Top@5 731`,
nine cells `RE1 116/122/123 · RE2 86/89/83 · RE3 30/28/30` — **no cell down** against the 538 anchor
(`698/735`, `Top@3 716`, `Top@5 729`, cells `116/122/123 · 84/89/83 · 27/28/26`). RE1 is the identity
(361/375, 0 cases changed: its cases carry no log channel). RE2 `+2` (`OnlineBoutique 84 → 86`), RE3 `+7`
(`OnlineBoutique 27 → 30`, `TrainTicket 26 → 30`). FSE'26 1 422 and the six Cloud-OpsBench arms are measured
below.

## 1. The observable

The corpora and production platforms both log a service's **lifecycle**:

| stack | line that boots |
| --- | --- |
| Node / gRPC | `Starting gRPC server on port 7000` · `<Name> gRPC server started` · `Ad Service started, listening on 9555` |
| Java / Spring Boot / Tomcat | `Starting <App> v1.0` · `Started <App> in 49.3 seconds` · `Tomcat started on port(s): 80 (http)` |
| Python / gunicorn | `Listening at: http://…` · `Booting worker` |
| .NET / Kestrel | `Now listening on:` · `Application started` |
| generic | `<Name> service started` · `Starting the <name> service` |

None of these is an error, so the log signal — which reads only ERROR/FATAL rows — never sees them; and in the
RCAEval corpus assembly (`benchmarks/src/rcaeval-corpus.ts`) they are dropped before the engine is called
because the corpus keeps only ERROR/FATAL rows. The single owner of the phrase list is
`isRestartMarkerMessage`: the corpus-assembly filter and `computeRestartScores` call the same function, so the
row the runner keeps and the row the engine reads cannot be two different populations.

## 2. The operator

```
restartScore(v) = 1  iff  v ∈ faultGraph.callGraph.nodes
                       ∧ ∃ row of v with isRestartMarkerMessage(row.message) ∧ row.timestamp ≥ injectTimeMs
                       ∧ ∄ row of v with isRestartMarkerMessage(row.message) ∧ row.timestamp <  injectTimeMs
                = 0  otherwise
```

- **The pre-window test is the operator.** A service that restarted during the clean baseline is not evidence
  of the incident, and a service that restarts repeatedly is dropped rather than amplified. Both residual RE3
  misses (`re3ss_carts_f4_1`, `re3ss_carts_f4_3`) are exactly this: the truth `carts` logs `Tomcat started on
  port` and `Started CartApplication in … seconds` **both before and after** the injection (pre markers at
  −653 s in `f4_1` and −657 s in `f4_3`), so the change-point operator abstains. That is its declared
  behaviour, not a failure.
- **The score is binary on purpose.** The number of startup lines depends on the logging framework (Spring
  emits four to six, gRPC two) and is not a magnitude.
- **No anchor, no signal.** `injectTimeMs <= 0` returns an empty map: without a before/after there is no
  change-point and the operator is the identity. Empty logs or no lifecycle rows are likewise inert.

## 3. Ranking and admission

One new ranking term, after `log` (whose spine it shares):

```
finalScore(v) += restartWeight × restartShare(v),   restartWeight = 1.0 (pre-registered, fixed)
```

`restartShare ∈ {0, 1}` so the contribution is `0` or `1.0`. The term is switchable (`--restart-weight`,
default `DEFAULT_RESTART_WEIGHT = 1.0`, `0` = off), reported on the `signals:` line, registered in
`SCORE_TERMS` (`src/kinetic/contract.ts`), held at the engine default by `src/optimize/integration.ts`, and
listed in `benchmarks/src/term-decomposition.ts`. It is reachable from the CLI parsers (`run-rcaeval.ts`,
`run-fse26.ts`, ablation, and the Cloud-OpsBench runner added in this iteration) and from neither benchmark
workflow input (the golden workflow is at GitHub's 25-input ceiling), so it travels as `restartWeight=<value>`
on the configuration artifact line.

Admission: the shipped pool test was `selfScore(v) > 0 || logScores[v] > 0` (`poolAdmission = log-evidence`).
The two `currencyservice_f1` truths have zero self-score and zero log slope, so `log-evidence` is extended to
the **log stream's** evidence as a whole:

```
admit(v) := selfScore(v) > 0 || logScores[v] > 0 || restartScore(v) > 0
```

`positive` and `graph` keep their meaning. `docs/pool-admission.md` §12 records the extension.

Corpus assembly: the RCAEval retained-row filter keeps a row iff its level is ERROR/FATAL **or** it is a
restart marker, keeping pre- and post-injection rows alike so the pre-window test can run. The rows added are a
handful per case; every existing log consumer still filters on level and is unaffected.

## 4. The nine cells

| | 538 anchor (`493e19080e44`) | 539 (`016f2f1c75c4`) | Δ |
| --- | --- | --- | --- |
| RE1:OnlineBoutique | 116/125 | 116/125 | 0 |
| RE1:SockShop | 122/125 | 122/125 | 0 |
| RE1:TrainTicket | 123/125 | 123/125 | 0 |
| RE2:OnlineBoutique | 84/90 | **86/90** | +2 |
| RE2:SockShop | 89/90 | 89/90 | 0 |
| RE2:TrainTicket | 83/90 | 83/90 | 0 |
| RE3:OnlineBoutique | 27/30 | **30/30** | +3 |
| RE3:SockShop | 28/30 | 28/30 | 0 |
| RE3:TrainTicket | 26/30 | **30/30** | +4 |
| **RE1** | 361/375 | 361/375 | 0 |
| **RE2** | 256/270 | **258/270** | +2 |
| **RE3** | 81/90 | **88/90** | +7 |
| **TOTAL** | 698/735 = 94.97 % | **707/735 = 96.19 %** | **+9** |
| Top@3 | 716 | **722** | +6 |
| Top@5 | 729 | **731** | +2 |

The nine moved cases, every one with `restart` as the term that promotes the truth (contribution `1.0`):

| case | truth | 538 answer | 539 score |
| --- | --- | --- | --- |
| `re3ob_currencyservice_f1_1` | currencyservice | frontend | 0.831 |
| `re3ob_currencyservice_f1_2` | currencyservice | frontend | 0.831 |
| `re3ob_currencyservice_f1_3` | currencyservice | frontend | 1.083 |
| `re3tt_ts-route-service_f2_2` | ts-route-service | ts-order-service | 1.459 |
| `re3tt_ts-route-service_f3_2` | ts-route-service | ts-order-service | 1.230 |
| `re3tt_ts-route-service_f4_1` | ts-route-service | ts-order-service | 1.215 |
| `re3tt_ts-route-service_f4_3` | ts-route-service | ts-travel-service | 1.427 |
| `re2ob_currencyservice_loss_2` | currencyservice | checkoutservice | 2.196 |
| `re2ob_productcatalogservice_loss_3` | productcatalogservice | recommendationservice | 1.304 |

The sole remaining RE3 misses are the two `carts` cases whose truth restarted in the baseline as well (§2).
`re2ob_productcatalogservice_loss_1` is the third flagged truth of that cell and stays a miss: it rises from
rank 3 to rank 2 (`1.275` against the winner `recommendationservice`'s `1.345`) — the pre-screen expected its
winner to carry the same marker, and the artifact shows it does not; the term still leaves the truth `0.070`
short.

Per-type `AC@1` / `Avg@5` on the moved cells: `RE2:OnlineBoutique 93.3 → 95.6 / 95.1 → 96.4`,
`RE3:OnlineBoutique 93.3 → 100.0 / 93.8 → 100.0`, `RE3:TrainTicket 85.6 → 100.0 / 94.5 → 100.0`; the nine-cell
unweighted means `AC@1 93.9 → 96.5`, `Avg@5 96.9 → 98.3`; the case-weighted `Avg@5 97.33 → 98.10`.

## 5. Identity on the dating arm

**FSE'26 1 422.** The published heads are unchanged — `Top@1 1 395`, `Top@3 1 409`, `Top@5 1 416` (`98.1 / 99.1 / 99.6 %`) — the
per-fault-type table is line-for-line the 538 table, and 1 421 of the 1 422 case orders are element-wise identical
to `an538/fse_logevd_terms.ndjson`. The single order difference is `ts3-ts-basic-service-partition-w5hbjw`
(NetworkPartition): from rank 22 onward `ts-payment-service` and `ts-ui-dashboard` swap after a `restart` boost,
and its truth (`ts-basic-service`, `ts-travel-service`) sits at rank 5 in both runs. The term does fire on this
corpus — 271 of the 1 422 cases carry restart evidence on at least one candidate — and still moves no head reading.

**Cloud-OpsBench six committed arms.** The four metric-only arms are byte-identical to the 538 baseline (`shipped-before-enrolment 84 / 111 / 129`,
`enrolled 85 / 125 / 142`, `gate-0.02-everywhere-0.1 90 / 126 / 139`, `gate-0.02-everywhere-0.05 91 / 119 / 133`).
The two log arms read the attached lifecycle rows and move **on this term alone**: `logs-side-channel
85 / 124 / 144 → 100 / 129 / 145` and `logs-count 84 / 124 / 144 → 99 / 129 / 145` (`+15 / +5 / +1`, 0 losses).
Both arms at `--restart-weight 0` reproduce the 538 readings byte for byte. All 15 head gains are one fault
block, boutique/codedefect 69–84 (truth `productcatalogservice`, `starting grpc server at :3550` 13–153 s after
the alert window opens and no marker before it); the cell reads `CA@1 0.4318 → 0.6023` / `Top@3 0.8182 → 0.8750`
on `logs-side-channel`. `benchmarks/baselines/cloudopsbench-arms.json` is re-recorded; the shipped COB arm
stays metric-only (`docs/cloud-opsbench-connection.md` §14).

## 6. Limits

1. **A restart is a symptom as much as a deployment change.** In the fault corpora it often accompanies how the
   fault was deployed or killed (JVM memory stress, container kill), so the channel is corpus-dependent rather
   than universally present in production. It is a weighted ranking term, never a hard override.
2. **The pre-window test drops crash loops.** A service that already restarted before the injection scores
   zero, which is why two RE3 `carts` cases remain misses.
3. **The boundary is a lexical phrase list.** A stack whose boot banner is outside the list is invisible; the
   operator is stated with the list rather than around it.
4. **No claim about generalisation** beyond the panels measured: the enrolment is the pre-registered strict
   domination on the golden nine cells with FSE'26 and Cloud-OpsBench preserved, not a guarantee for unseen
   systems.

## 7. Reproduce

```
pnpm exec tsx benchmarks/src/run-rcaeval.ts --data-dir /root/RCAEval-json-735 --suite re3 \
  --loss-census /tmp/re3-loss.jsonl --terms-dump /tmp/re3-terms.ndjson
pnpm exec tsx benchmarks/src/run-fse26.ts --data-dir /root/rcabench/json --terms-dump /tmp/fse-terms.ndjson
NODE_OPTIONS=--max-old-space-size=4096 pnpm exec tsx benchmarks/src/run-cloudopsbench.ts \
  --data-dir /root/rcabench/cob531/corpus --logs --arm-baseline benchmarks/baselines/cloudopsbench-arms.json \
  --arm-name logs-count --output /tmp/cob-logs-count.json
```

The configuration digest moves `493e19080e44 → 016f2f1c75c4` (`signals:` gains `restartWeight=1`).
`docs/sota-comparison.md` §0p-xvii, `docs/closed-axes-register.md` §482, and `docs/pool-admission.md` §12 carry
the enrolment.
