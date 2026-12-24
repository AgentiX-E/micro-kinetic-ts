# The endpoint direction of a client I/O error — a direction term the emitter log never had

**Outcome.** A client-side line of the form `I/O error on POST request for "http://<host>:<port>/..."` names the
endpoint the caller could not reach. The `log` signal has always credited the **emitter** (the service whose log
file holds the line). On a `HTTPRequestAbort` / `NetworkPartition` fault that direction is inverted whenever
the emitter is the source and the line names the victim endpoint. The new `logicHttpEndpoint` log mode keeps
`logicHttp` and adds the endpoint-attribution stream at half share:
`score(v) = logicHttp(v) + 0.5 × endpointShare(v)`, where `endpointShare` is max-normalised over the hosts the
case's I/O-error lines name. On the 1 422-case FSE'26 panel the mode reads **1 314 / 1 422 (92.41 %) Top@1**,
**+7 / −2** against the 505 baseline (1 309), with Top@3 1 356 → 1 359 and Top@5 1 374 → 1 373. It is an
**opt-in arm**: the shipped FSE'26 default stays `logicHttp` because the two displaced cases are a regression,
and the repository refuses a default change with one.

## 1. Mechanism

- Pattern (`httpEndpointHost`): `I/O error on (GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS) request for "?http(s)://HOST/`.
- Stream: post-injection ERROR/FATAL lines whose host is a node in the call graph, counted for the host, then
  max-normalised on its own (`computeLogEndpointScores`).
- Merge: `logicHttpEndpoint` is `logicHttp` plus `LOG_ENDPOINT_SHARE (0.5) × endpointShare`.
- Everything else is `logicHttp`: self-caused logic exceptions, framework HTTP exceptions, and the joint /
  dominant gates are unchanged. Unlike a weight term, the switch is the mode value itself — `--log-mode
  logicHttpEndpoint` (FSE'26) or `--log-signal-mode logicHttpEndpoint` (RCAEval).

## 2. Measurement (1 422-case FSE'26 panel, profile `d13793d135e3900e`)

| arm | Top@1 | Top@3 | Top@5 | gained / lost |
| --- | ---: | ---: | ---: | ---: |
| 505 baseline (`logicHttp`) | 1 309 (92.05 %) | 1 356 | 1 374 | — |
| `logicHttpEndpoint` (0.5 share) | **1 314 (92.41 %)** | **1 359** | 1 373 | **+7 / −2** |

Gains: `HTTPResponseDelay` 4 (3 net), `HTTPRequestDelay` 2, `HTTPResponsePatchBody` 1, plus one
`HTTPRequestReplaceMethod` rank recovery not at rank 1. Losses: `ts0-ts-travel-plan-service-response-delay-pfwcqk`
(truth `ts-travel-plan-service`, displaced by `ts-seat-service`, margin 0.038 before the credit) and
`ts3-ts-route-plan-service-response-replace-code-9pbggd` (truth `ts-route-plan-service`, displaced by
`ts-travel-service`, margin 0.247). Both are cases where the injected service is the emitter — its own call to
the named host failed — and the host had already been credited `0.5` by the framework-HTTP half of `logicHttp`.
`HTTPResponseReplaceCode` drops 229 → 228 from the second.

Offline screen (raw score order, 1 200 baseline) at shares 0.25 / 0.5 / 1.0: `+49/−2`, `+51/−2`, `+50/−28`,
which is the reason the share is fixed at half rather than doubled: at 1.0 the endpoint stream outvotes the
emitter's own signature on 19 `HTTPResponseReplaceCode` cases.

## 3. Why the default does not change

The project's rule is that a default change with a regression is rejected. The mode is therefore shipped as an
explicit, dispatched arm on both runners, with the regression named rather than absorbed; a future iteration
that gates the credit (e.g. on the emitter's own anomaly or the endpoint's latency rise) can re-measure.

## 4. Tests

`ranking-signals.test.ts` (8 new tests) pins: host credit over emitter credit; coexistence with `logicHttp`
evidence; independent max-normalisation of the endpoint stream; time / membership / level filters; rejection of
non-URL messages; the `logicHttp` vs `logicHttpEndpoint` difference on the same input; the exported share; and
the mode's membership in `LOG_SIGNAL_MODES` (the vocabulary guard extended to seven). CLI tests cover parsing on
both runners' mode unions.
