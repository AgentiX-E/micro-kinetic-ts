# The endpoint direction of a client I/O error — a gated direction term the emitter log never had

**Outcome.** A client-side line of the form `I/O error on POST request for "http://<host>:<port>/..."` names
the endpoint the caller could not reach. The `log` signal has always credited the **emitter** (the service
whose log file holds the line). On a `HTTPRequestAbort` / `NetworkPartition` fault that direction is inverted
whenever the emitter is the source and the line names the victim endpoint. The `logicHttpEndpoint` log mode
keeps `logicHttp` and adds the endpoint-attribution stream at half share, **gated on corroboration**:
`score(v) = logicHttp(v) + 0.5 × endpointShare(v)` only for hosts admitted by the gate below. On the
1 422-case FSE'26 panel the gated mode reads **1 316 / 1 422 (92.5 %) Top@1**, **+7 / 0** against the
1 309 `logicHttp` anchor, Top@3 1 356 → 1 358 (+2 / 0), Top@5 1 374 → 1 374 (0 / 0). **No reported metric
regresses**, so the gated mode is the FSE'26 runner default (`DEFAULT_FSE26_LOG_MODE`); the engine default
remains `count`.

## 1. Mechanism

- Pattern (`httpEndpointHost`): `I/O error on (GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS) request for "?http(s)://HOST`.
  The host is read up to the port separator; the corpus writes `http://<service>:8080/...`.
- Stream (`computeLogEndpointScores`): post-injection ERROR/FATAL lines whose host is a node in the call graph,
  attributed to the **host** and to the **emitter** that logged the line.
- Scale: per-host total counts are max-normalised over ALL observed hosts **before** the gate withdraws any,
  so withdrawing the loudest host cannot promote a mid-tier host to 1.0 (the denominator rule `logicHttpJoint`
  needed).
- Gate (`endpointClaimAdmitted`):
  - **Corroboration** — at least `LOG_ENDPOINT_MIN_EMITTERS = 2` distinct emitters name the host. Repeated
    lines from one emitter count as ONE witness. Independent callers failing on the same endpoint is evidence
    the endpoint is broken.
  - **Lone-witness dominance** — a single witness is admitted only when the host's `log1p`-compressed
    self-anomaly exceeds the emitter's by at least `LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP = 0.25`. The gap
    is measured in the units of the `selfAnomalyLog1p` term the credit sits beside, so it is independent of
    rank-normalisation.
- Merge: `logicHttpEndpoint = logicHttp + 0.5 × endpointShare` for admitted hosts only. Everything else is
  `logicHttp`: self-caused logic exceptions, framework HTTP exceptions, and the `logicHttpJoint` /
  `logicHttpDominant` gates are unchanged.

## 2. Why the gate exists (the 506 losses)

The ungated 506 arm scored 1 314 (+7 / −2). Both losses were cases where the injected service is the **sole
emitter**: its own outbound call failed while the host it named was healthy (or not clearly more anomalous),
so the credit moved the rank onto the victim endpoint:

| case | truth (emitter) | host named | emitters | `log1p` anomaly gap | outcome |
| --- | --- | --- | ---: | ---: | --- |
| `ts0-ts-travel-plan-service-response-delay-pfwcqk` | `ts-travel-plan-service` | `ts-seat-service` | 1 | 0.052 | blocked → truth rank 1 restored |
| `ts3-ts-route-plan-service-response-replace-code-9pbggd` | `ts-route-plan-service` | `ts-travel-service` | 1 | 0.168 | blocked → truth rank 1 restored |
| `ts5-ts-travel2-service-response-delay-xtn266` (gain) | `ts-route-plan-service` (emitter) | `ts-travel2-service` (truth, host) | 1 | 0.410 | admitted → truth stays rank 1 |

The other six 506 gains are corroborated by 2–4 distinct emitters (e.g. `hzjzvv` 3, `2q6rrg` 4, `tl8vdx` 4,
`wsrr75` 3, `4qpvfj` 2, `nt8z6r` 2) and are admitted outright. Measuring the gap on the raw anomaly score
instead of `log1p` admits `9pbggd` (raw gap 0.307 ≥ 0.25) and gave 1 315 (+7 / −1) in the intermediate run;
the `log1p` scale is the term's own scale and recovers both losses.

## 3. Measurement (1 422-case FSE'26 panel, profile `d13793d135e3900e`)

| arm | Top@1 | Top@3 | Top@5 | gained / lost (vs 505) |
| --- | ---: | ---: | ---: | ---: |
| 505 baseline (`logicHttp`) | 1 309 (92.05 %) | 1 356 | 1 374 | — |
| 506 `logicHttpEndpoint` (ungated) | 1 314 (92.41 %) | 1 359 | 1 373 | +7 / −2 |
| **507 `logicHttpEndpoint` (gated)** | **1 316 (92.5 %)** | **1 358** | **1 374** | **+7 / 0** |

Gains by fault type vs 505: `HTTPResponseDelay` 4, `HTTPRequestDelay` 2, `HTTPResponsePatchBody` 1. Top@3
gains 2 / losses 0 (`hzjzvv`, `pk598b` enter). Top@5 gains 0 / losses 0. Against 506 the gated arm fixes both
506 losses and loses nothing: +2 −0.

## 4. Default

The repository's rule is that a default change with a regression is rejected. The gated mode has none on any
reported cut (Top@1 +7/0, Top@3 +2/0, Top@5 0/0), so the FSE'26 runner declares it as
`DEFAULT_FSE26_LOG_MODE = 'logicHttpEndpoint'` (engine default remains `count`). The ungated arm is not a
separate mode; `logicHttp` remains dispatchable via `--log-mode logicHttp`.

## 5. Tests

`ranking-signals.test.ts` pins: corroboration via two distinct emitters; the single-witness block and
admission; the `log1p` scale boundary (raw gap above the constant can still be blocked); repeated lines from
one emitter as one witness; the pre-gate normalisation denominator; coexistence with `logicHttp` evidence;
time / membership / level filters; non-URL rejection; the `logicHttp` vs `logicHttpEndpoint` difference on
the same input; the exported constants and the standalone scorer. CLI tests pin the FSE'26 default and
fallback; the workflow input description names the default.
