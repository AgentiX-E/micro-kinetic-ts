# The ingress-abort evidence term — verdict

**Outcome (iteration 514, FSE'26 runner weight 1.0; engine default off).** A call-graph source whose
`http.response.error_rate` rises by at least **0.5 percentage points**, with **every other service's
post-injection error rate at or below 1.0 %** and its **unique entry's `http.server.request.duration`
mean ratio at or below 1.1**, credits that entry with a **unit (1.0) claim** in a new additive term
`ingressAbort`. It ships **off in the engine** (`DEFAULT_INGRESS_ABORT_WEIGHT = 0`) and at **1.0 on the
FSE'26 runner** (`DEFAULT_FSE26_INGRESS_ABORT_WEIGHT = 1.0`, flag `--ingress-abort-weight`), because the
golden RCAEval loader does not emit the caller-side spelling this test reads (`RCAEVAL_NOT_FORWARDED`).

- 1 422-case FSE'26 panel (profile `d13793d135e3900e`, gate `either`, containment order on):
  **1 355 / 1 383 / 1 393 → 1 363 / 1 391 / 1 401** Top@1 / Top@3 / Top@5 (**+8 / +8 / +8**,
  95.85 % / 97.82 % / 98.52 %), **0 losses at every cut**.
- **Same-population subset (500-case Follow-the-Trace list): 473 / 486 / 491 → 473 / 486 / 491**
  (94.60 % / 97.20 % / 98.20 %): the gate fires on no case outside the full panel's 42 hits that the
  subset contains, so the subset is unchanged at every cut.
- Residuals fall from 67 to **59**; dashboard-rooted residuals from 20 to **12**.
- Zero model calls, zero embedding calls.

## 1. The residual this term addresses

Iteration 512 left 67 Top@1 residuals. The 513 census found `lat` as the largest primary decider
(26 cases), 13 of them the abort family (`HTTPRequestAbort` 10, `HTTPResponseAbort` 3), 12 with
`ts-ui-dashboard` as the labelled root. An abort injected at the entry produces almost no server-side
rise: the entry's own duration falls or stays flat, its error rate stays 0, downstream edges get noisy,
and the normalised latency-ratio term credits whichever leaf happened to rise.

The 513 audit's sentence "12/13 show no `http.response.error_rate` rise" read the **service** error
channel. Re-reading the raw metrics, it is the **external caller** (`loadgenerator`) whose
`http.response.error_rate` moves: 8 of the 13 abort residuals carry a source-side mean rise of 0.63 to
47.8 percentage points, while every non-source service's error rate stays at 0 and the entry's
`http.server.request.duration` mean ratio stays at or below 1.09. That is the abort signature: the
caller sees failures, no server reports an error, and the entry did not get slower.

## 2. Mechanism

```
for every call-graph SOURCE s (a rankable service with no admitted inbound edge)
    whose outbound callee set is exactly { c }:

  1.  mean(s.http.response.error_rate | post) − mean(s.http.response.error_rate | pre)  >=  0.5 pp
  2.  for every other service v:  mean(v.http.response.error_rate | post)  <=  1.0 %
      (at least one peer error series must be measured; absence is not a zero)
  3.  mean(c.http.server.request.duration | post) / mean(c.http.server.request.duration | pre)  <=  1.1
      (pre mean must be positive)

  then  ingressAbortScore(c) = 1.0        every other service absent from the map
        finalScore(c) += ingressAbortWeight × ingressAbortScore(c)
```

- **Source, not any caller**: the caller must have no admitted inbound edge, which is what makes it the
  external boundary rather than a relay; and its unique callee is the entry a request enters first.
- **Peer ceiling is load-bearing**: a downstream failure also raises the caller's error rate (the 500
  propagates back). The server-side error rate separates the two: in an abort every server is quiet; in
  a propagated failure at least the failing server reports it. Because the ceiling is over every other
  service, two simultaneously rising sources veto both claims rather than guess.
- **Duration ceiling is load-bearing**: an aborted request terminates early (duration ratio ≤ 1), while a
  hung or waiting entry raises its server duration and is not this fault class.
- **Unit claim, not a share**: the evidence is categorical (abort / not abort); the magnitude is the term
  weight, so no per-case max-normalisation is needed and a case with no gate firing contributes exactly 0.
- **Window split**: `t < injectTimeMs` is pre and `t >= injectTimeMs` is post, the same boundary the
  emission and corpus gates use; non-finite samples are skipped, and a side with no finite sample is an
  absence (`undefined`) that refuses the gate.
- **Label spellings**: the error channel matches any label containing `error_rate` (case-insensitive);
  the duration channel is exactly `http.server.request.duration` (trimmed, case-insensitive) so a tail
  quantile sibling such as `http.server.request.duration.p99` is not read as the mean.

## 3. Pre-registration and screening

Pre-registered in `docs-repository:PREREGISTRATION_514.md` before the full readback, with the
screening over all 1 422 cases using the extracted per-service metric summaries
(`/root/rcabench/an514/metric_features.json`, `/root/rcabench/an514/sources.json`):

- the gate fires on **42 cases** at the 0.5-point rise threshold;
- **10** are currently wrong and have `ts-ui-dashboard` in the accepted set (8 abort residuals, 1
  NetworkPartition `ts4-ts-ui-dashboard-partition-hssb5r`, 1 abort at the 0.5 threshold
  `ts9-ts-ui-dashboard-request-abort-vl9sqj`);
- **32** are currently correct resource-fault cases (PodKill/ContainerKill/PodFailure/JVMMemoryStress),
  all at rank 1, with top-1 score exceeding `ts-ui-dashboard`'s by at least **2.41**, so a unit credit of
  1.0 cannot overturn any of them.

Decision rule: ship at FSE'26 weight 1.0 only if the full 1 422-case readback gains at least **8 Top@1**
with **0 Top@1 losses** and no Top@3/Top@5 loss, and the 500-case same-population subset loses no case.

## 4. Full-panel readback (shipped CLI, `/root/rcabench/an514`)

| arm | Top@1 | Top@3 | Top@5 | 500-subset Top@1/3/5 |
| --- | ---: | ---: | ---: | ---: |
| weight 0 (control) | 1 355 | 1 383 | 1 393 | 473 / 486 / 491 |
| **weight 1 (shipped)** | **1 363** | **1 391** | **1 401** | **473 / 486 / 491** |
| delta | **+8 / −0** | **+8 / −0** | **+8 / −0** | +0 / −0 |

- The weight-0 control reproduces the 512 ship per case exactly (0 differences, all three cuts), so the
  movement is attributable to the term alone.
- The 10 cases whose truth rank moves are exactly the 10 wrong screened cases: **8 reach rank 1**, and
  two (`ts2-ts-ui-dashboard-response-abort-kv4mqz`, `ts3-ts-ui-dashboard-response-abort-zd59tz`) reach
  **rank 2** — the unit credit still leaves them 0.11–0.32 behind the leader. No correct case changes rank
  (the 32 correct gate hits are untouched).
- Fault-family net at Top@1: **HTTPRequestAbort +6 / −0**, **HTTPResponseAbort +1 / −0**,
  **NetworkPartition +1 / −0**.
- Residuals: **67 → 59** (rank 2 ×24, rank 3 ×4, rank 4 ×5, rank 5 ×5, others spread to rank 23);
  dashboard-rooted **20 → 12**. The abort family falls from 13 residuals to **6**: the two ResponseAbort
  cases now at rank 2, `ts5-ts-travel2-service-request-abort-24j7nn` (truth not the entry — a source
  without a rising caller error) at rank 2, and three dashboard RequestAbort cases (ranks 16, 17, 21)
  whose caller rise is below 0.5 pp or whose entry duration exceeds the ratio ceiling.

## 5. Wiring and controls

- `computeIngressAbortScores(metrics, edges, nodeIds, injectTimeMs)` in
  `src/tree/pruning/ranking-signals.ts` (pure; exports `INGRESS_ABORT_ERROR_RISE = 0.5`,
  `INGRESS_ABORT_PEER_ERROR_CEILING = 1.0`, `INGRESS_ABORT_DURATION_RATIO_CEILING = 1.1`); term
  `ingressAbort` in the score breakdown and in `src/kinetic/contract.ts`; exposed on
  `FaultPropagationGraph.ingressAbortScores`.
- `TreePrunerOptions.ingressAbortWeight` (optional, `DEFAULT_INGRESS_ABORT_WEIGHT = 0`); the score map is
  built only when the weight is non-zero, so the default engine path pays nothing.
- FSE'26 runner: `--ingress-abort-weight`, `DEFAULT_FSE26_INGRESS_ABORT_WEIGHT = 1.0`, workflow knob
  `ingress_abort_weight` (packed into `ranking_knobs`), printed unconditionally on the config line.
- RCAEval: never forwarded (`reported-config.ts` exemption) — the golden loader has no caller-side error
  series or server-duration spelling calibrated here, and the engine default is 0.
- Optimizer integration: held at the engine default (`HELD_AT_ENGINE_DEFAULT`) with its reason.
- Term decomposition: `DECLARED_TERMS` grows to **23**; Bonferroni α becomes **0.002174** (`0.05 / 23`).
- Tests: `ranking-signals.test.ts` +13 (threshold inclusiveness and each boundary failure, multi-callee
  refusal, duplicate edge types to one callee, inbound caller not a source, peer measuredness and
  non-finite post sample, zero pre-duration, exact duration label, self/out-of-graph edges, silent
  source, second rising source veto, empty inputs), `pruner.test.ts` +2 (term at weight, engine default
  off), CLI parse/fallback, engine-options forwarding, report field, exemption and held lists,
  default-owner divergence, census knob row.

## 6. Reproduce

```
pnpm exec tsx benchmarks/src/run-fse26.ts \
  --data-dir /root/rcabench/json --fault-free-profile /root/rcabench/fault-free-profile.json \
  --failure-containment-scope global-measured \
  --ingress-abort-weight 1 \
  --per-case-out arm1.ndjson --output arm1.json
# control: --ingress-abort-weight 0
```

Shipped readback `/root/rcabench/an514/arm1.json`, control `/root/rcabench/an514/arm0.json`, baseline
`/root/rcabench/an512/formal.json`; comparison script `/root/rcabench/an514/compare.py`. Zero model calls
in every arm.

## 7. Remaining and next

- The two ResponseAbort cases at rank 2 need only a sub-unit lift (`0.11`–`0.32`); a continuous
  caller-rise share instead of a unit claim is the obvious next candidate but would break the categorical
  reading and is not pre-registered.
- The three RequestAbort dashboard cases not claimed show caller error rise below 0.5 pp or entry duration
  ratio above 1.1; their raw series need a separate per-case audit before any threshold change — the
  screening shows raising the rise threshold only shrinks the hits (0.75 → 34 hits / 9 wrong; 1.0 → 31 /
  9), and lowering it would add false flips.
- Next scope: the 10 NetworkBandwidth residuals and the `JVMReturn` / `JVMException` blocks.

## 8. Amendment (iteration 518)

The error clause now also admits a post-window PEAK at the same half-point bar
(`INGRESS_ABORT_PEAK_ERROR_RISE = 0.5`): the caller's abort burst can land on the injection boundary and be
diluted by the window mean. The three RequestAbort dashboard cases §7 named as the audit target all clear
the peak bar (1.53 / 0.74 / 6.02 points against post means of 0.10 / 0.03 / 0.25), with peer max 0 and entry
duration ratios 1.06 / 0.77 / 1.08. Full readback: 1 373 / 1 393 / 1 403 → 1 375 / 1 396 / 1 406
(+2 / +3 / +3, 0 losses; the third case stops at rank 2 behind the closed label-prior tail pin). Verdict and
pre-registration miss: `docs/ingress-abort-peak.md`.
