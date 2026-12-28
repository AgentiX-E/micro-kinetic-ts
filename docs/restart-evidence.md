# Restart evidence — the lifecycle channel of the log stream

Author: Lambertyan · Status: enrolled, iterations 539–540 · Owner of the `--restart-weight` / `restartWeight` knob

## 0. Summary

A service whose **nearest** restart to the fault injection is a **post** one is a change-point of the incident:
its own log stream carries a startup signature closer to the injection than any signature before it. The log
signal (`computeLogScores`) reads only ERROR/FATAL rows, and the RCAEval corpus assembly discards every other
level, so lifecycle rows never reach a ranking term. Iteration 539 added `computeRestartScores`
(`src/tree/pruning/restart-evidence.ts`), one ranking term `restart` with `DEFAULT_RESTART_WEIGHT = 1.0`, the
matching `log-evidence` pool-admission clause, and the corpus filter that keeps restart-marker rows alongside
ERROR/FATAL rows; iteration 540 replaced the binary pre-window veto with the **distance** comparison below.

**Measured result (local TF-IDF snapshot, golden 735).** `TOTAL 709/735 = 96.46 %`, `Top@3 722`, `Top@5 731`,
nine cells `RE1 116/122/123 · RE2 86/89/83 · RE3 30/30/30` — **no cell down** against the 539 anchor
(`707/735`, `Top@3 722`, `Top@5 731`, cells `116/122/123 · 86/89/83 · 30/28/30`). RE3 reads **90/90 = 100 %**;
RE1 and RE2 are the identity (0 of 645 cases changed); RE3 `SockShop 28 → 30` (+2). FSE'26 1 422 and the six
Cloud-OpsBench arms are measured below.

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
                       ∧ ( ∄ row of v with isRestartMarkerMessage(row.message) ∧ row.timestamp < injectTimeMs
                           ∨ min_post(t − injectTimeMs) < min_pre(injectTimeMs − t) )
                = 0  otherwise
```

- **The pre-window is a distance, not a veto.** Iteration 539 read "a marker before the injection" as the
  service having restarted in the clean baseline, whatever the distance; iteration 540 compares the **nearest**
  marker on each side: the post side scores `1` when its nearest marker is nearer to the injection than the
  nearest pre marker. A pre marker at −653 s and a post marker at +71 s is a post change-point (the restart is
  fresh and the eleven-minute-earlier restart is not "restarting repeatedly"); a pre marker at −5 s against a
  post marker at +20 s still abstains (the service was restarting around the fault). A tie (`d_post == d_pre`)
  abstains. With no pre marker at all the pre distance is unbounded and the 539 operator is the special case.
- **The rule is τ-free.** It is the comparison `exp(−Δ_post/τ) > exp(−Δ_pre/τ)` for every `τ > 0`, i.e. the
  restart that carries more evidence about the fault is the one *closer* to it; no relaxation scale has to be
  chosen. The two residual RE3 misses of 539 (`re3ss_carts_f4_1`, `re3ss_carts_f4_3`) are exactly the cases the
  old binary veto abstained on: the truth `carts` logged `Tomcat started on port` / `Started CartApplication in
  … seconds` at −653 s / −657 s and again at +71 s / +57 s.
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
`SCORE_TERMS` (`src/kinetic/contract.ts`), held at the engine default by `src/optimize/integration.ts`,
and listed in `benchmarks/src/term-decomposition.ts`. It is reachable from the CLI parsers (`run-rcaeval.ts`,
`run-fse26.ts`, ablation, and the Cloud-OpsBench runner) and from neither benchmark workflow input (the golden
workflow is at GitHub's 25-input ceiling), so it travels as `restartWeight=<value>` on the configuration
artifact line. **Iteration 540 adds no knob**: the distance operator is the shipped rule at the same weight, and
the configuration digest is unchanged (`016f2f1c75c4`).

Admission: the shipped pool test was `selfScore(v) > 0 || logScores[v] > 0` (`poolAdmission = log-evidence`).
The two `currencyservice_f1` truths have zero self-score and zero log slope, so `log-evidence` is extended to
the **log stream's** evidence as a whole:

```
admit(v) := selfScore(v) > 0 || logScores[v] > 0 || restartScore(v) > 0
```

`positive` and `graph` keep their meaning. `docs/pool-admission.md` §12 records the extension.

Corpus assembly: the RCAEval retained-row filter keeps a row iff its level is ERROR/FATAL **or** it is a
restart marker, keeping pre- and post-injection rows alike so the distance comparison can run. The rows added
are a handful per case; every existing log consumer still filters on level and is unaffected.

## 4. The nine cells

| | 538 anchor (`493e19080e44`) | 539 (`016f2f1c75c4`) | 540 (`016f2f1c75c4`) | Δ 539→540 |
| --- | --- | --- | --- | --- |
| RE1:OnlineBoutique | 116/125 | 116/125 | 116/125 | 0 |
| RE1:SockShop | 122/125 | 122/125 | 122/125 | 0 |
| RE1:TrainTicket | 123/125 | 123/125 | 123/125 | 0 |
| RE2:OnlineBoutique | 84/90 | 86/90 | 86/90 | 0 |
| RE2:SockShop | 89/90 | 89/90 | 89/90 | 0 |
| RE2:TrainTicket | 83/90 | 83/90 | 83/90 | 0 |
| RE3:OnlineBoutique | 27/30 | 30/30 | 30/30 | 0 |
| RE3:SockShop | 28/30 | 28/30 | **30/30** | +2 |
| RE3:TrainTicket | 26/30 | 30/30 | 30/30 | 0 |
| **RE1** | 361/375 | 361/375 | 361/375 | 0 |
| **RE2** | 256/270 | 258/270 | 258/270 | 0 |
| **RE3** | 81/90 | 88/90 | **90/90** | +2 |
| **TOTAL** | 698/735 = 94.97 % | 707/735 = 96.19 % | **709/735 = 96.46 %** | **+2** |
| Top@3 | 716 | 722 | **722** | 0 |
| Top@5 | 729 | 731 | **731** | 0 |

The two cases the distance rule moves — both `RE3:SockShop`, truth `carts`, both scored `1.0` by `restart`:

| case | truth | 539 rank / score | 540 score | winner in 539 |
| --- | --- | --- | --- | --- |
| `re3ss_carts_f4_1` | carts | 3 / 0.2406 | **1.2406** (rank 1) | payment 0.436 |
| `re3ss_carts_f4_3` | carts | 2 / 0.5311 | **1.5311** (rank 1) | orders 0.877 |

The operator fires on **17 services** in RE3 SockShop — `carts` in 10 cases (`f1_1`, `f1_4`, `f3_1–3_4`,
`f4_1–4_4`) and `orders` in 7 (`f1_2`, `f3_1–f3_3`, `f4_1–f4_3`) — every one having a post marker nearer than
its pre marker (post 37–73 s, pre 651–711 s). **15 of the 17 were already correct at rank 1** (the term lifts
the truth's score but not its rank); the other two are the `carts` cases above. RE2 changes in **0 of 270
cases** (no service there carries a pre marker with a post marker); RE1 carries no log channel.

Per-type on the moved cell: `RE3:SockShop AC@1 92.9 → 100.0 / Avg@5 97.9 → 100.0`; the nine-cell unweighted
means `AC@1 96.5 → 97.3`, `Avg@5 98.3 → 98.5`; case-weighted `AC@1 96.19 → 96.46 % (709/735)`, `Avg@5
98.10 → 98.18`.

## 5. Identity on the dating arm

**FSE'26 1 422 (540).** The published heads are unchanged — `Top@1 1 395`, `Top@3 1 409`, `Top@5 1 416`
(`98.1 / 99.1 / 99.6 %`) — and the per-fault-type table is line-for-line the 539 table. The distance operator
fires on 7 services in one case, `ts0-ts-travel-plan-service-pod-failure-sxz5ll` (PodFailure): `ts-auth-service`,
`ts-route-service`, `ts-security-service`, `ts-train-food-service`, `ts-inside-payment-service`,
`ts-food-delivery-service`, `ts-delivery-service` each flip `0 → 1`, reordering from rank 2
(`ts-ticket-office-service` → `ts-auth-service`); the truth sits at rank 1 in both runs, so no head reading
moves. 1 421 of the 1 422 case orders are element-wise identical to `an539/fse-terms.ndjson`.

**FSE'26 1 422 (539 record).** Under the binary veto the term fired on 271 cases and produced a single order
difference, `ts3-ts-basic-service-partition-w5hbjw` (NetworkPartition), from rank 22
(`ts-payment-service` / `ts-ui-dashboard` swap), truth at rank 5 in both.

**Cloud-OpsBench six committed arms (540).** All six arms are unchanged by the 540 operator: re-run at the same
shipped configuration against `benchmarks/baselines/cloudopsbench-arms.json` they exit 0 and reproduce the 539
readings exactly — four metric-only `84/111/129`, `85/125/142`, `90/126/139`, `91/119/133`;
`logs-side-channel 100/129/145`; `logs-count 99/129/145` (no loss on any arm). The 539 record stands: the four
metric-only arms were byte-identical to the 538 baseline, and the two log arms moved on the `restart` term alone
(`85/124/144 → 100/129/145`, `84/124/144 → 99/129/145`; `--restart-weight 0` reproduces both 538 readings byte
for byte; all 15 head gains are one fault block, boutique/codedefect 69–84, truth `productcatalogservice`).
`docs/cloud-opsbench-connection.md` §14 carries the readings.

## 6. Limits

1. **A restart is a symptom as much as a deployment change.** In the fault corpora it often accompanies how the
   fault was deployed or killed (JVM memory stress, container kill), so the channel is corpus-dependent rather
   than universally present in production. It is a weighted ranking term, never a hard override.
2. **The distance comparison is a heuristic separation, not a test.** A service restarting close to the fault on
   both sides of it (a crash loop around the injection) still abstains, because its nearest pre marker is at
   least as near as its nearest post one; the rule cannot tell a crash loop from a deployment that happened to
   straddle the injection.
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

The configuration digest stays `016f2f1c75c4` (`signals:` unchanged; iteration 540 adds no knob).
`docs/sota-comparison.md` §0p-xvii (§0p-xviii for 540), `docs/closed-axes-register.md` §482 (§484 for 540), and
`docs/pool-admission.md` §12 carry the enrolment.
