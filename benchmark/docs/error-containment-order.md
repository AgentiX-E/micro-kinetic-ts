# The error containment order — verdict

**Outcome (iteration 515, FSE'26 runner default on; engine default off).** A caller may not outrank its
callee when their own interface failed with **no novel request shape** and **both ends' error rates rose by
at least 0.5 percentage points**: the callee is the origin of a failure propagating upward, so the adjacent
pair is inverted. The pass (`src/tree/pruning/error-containment.ts`) ships **off in the engine**
(`DEFAULT_ERROR_CONTAINMENT = false`, pending an RCAEval readback) and **on in the FSE'26 runner**
(`DEFAULT_FSE26_ERROR_CONTAINMENT = true`, flag `--error-containment` / `--no-error-containment`, workflow
knob `error_containment`).

- 1 422-case FSE'26 panel (profile `d13793d135e3900e`, gate `either`, containment order on):
  **1 363 / 1 391 / 1 401 → 1 369 / 1 391 / 1 401** Top@1 / Top@3 / Top@5 (**+6 / 0 / 0**;
  96.27 % / 97.82 % / 98.52 %), **0 losses at every cut**.
- **Same-population subset (500-case Follow-the-Trace list): 473 / 486 / 491 → 475 / 486 / 491**
  (95.00 % / 97.20 % / 98.20 %; **+2 Top@1**, no loss at any cut).
- Residuals fall from 59 to **53** (rank-2 residuals 24 → 18); dashboard-rooted residuals stay at 12.
- Zero model calls, zero embedding calls.

## 1. The residual this pass addresses

The 514 ship leaves 59 Top@1 residuals. Three are JVMException rank-2 pairs whose published head is the
**caller** of the truth (`ts4-ts-route-plan-service-exception-ztg25x`,
`ts5-ts-order-service-exception-wtdxfx`, `ts5-ts-security-service-exception-kprxw5`). Three more rank-2
residuals share the same shape on other fault types (`ts5-ts-order-service-partition-x8xglz`,
`ts5-ts-travel2-service-request-abort-24j7nn`, `ts6-ts-route-plan-service-response-replace-code-9pfgvr`).

Each pair sits on an interface that recorded a net failed-call rise (`failedTraceEdges`) with **zero novel
request shapes**, while both services' `http.response.error_rate` rose after injection. A downstream fault
propagates UP: the callee answers with errors, and its caller answers with errors while calling it. The
existing latency containment order does not fire here because the fault moves the error channel rather than a
latency excursion; the additive terms leave the pair within one position.

## 2. Mechanism

```
pass order:  latency containment order
          -> failure-flow order
          -> error containment order          (this pass)
          -> failed-edge-first order

for each adjacent pair (upper, lower) in the published order, one forward sweep, no backtracking:

  1.  failingEdges[upper -> lower] exists with rise > 0 and novel == 0
  2.  errorRates[upper] >= 0.5 pp  AND  errorRates[lower] >= 0.5 pp
      where rise(service) = max over its error-rate series of
            mean(post | t >= injectTimeMs) - mean(pre | t < injectTimeMs)

  then  swap(upper, lower)               (the callee moves above the caller)
```

- **Known shape is load-bearing**: when the caller emitted request shapes its interface had never carried,
  the caller corrupted the request and is the origin (`HTTPRequestReplaceMethod`); the novel-shape channel
  already names it. The `novel == 0` gate is what keeps that population out.
- **Both ends must rise**: an error propagating upward raises both ends; an unmeasured end is an absence
  (`undefined`), never a zero, and refuses the swap.
- **One forward sweep, adjacent pairs only**: the pass does not re-rank and does not iterate to a fixed
  point. A pair that is not adjacent in the published order is left to the fusion scores, exactly like the
  latency containment order.
- **Error channel spellings**: any label containing `error_rate` (case-insensitive) or equal to `error`
  (RaCEval spelling); the maximum rise across a service's matching series is used.
- **Window split**: `t < injectTimeMs` is pre and `t >= injectTimeMs` is post, the same boundary the
  emission and ingress-abort gates use; non-finite samples are skipped and both windows must have at least
  one finite sample.

## 3. Pre-registration and screening

Pre-registered in `docs-repository:PREREGISTRATION_515.md` before the full readback. Screening over all
1 422 cases against the 513 ship order and terms dump:

| variant | gains | losses |
| --- | ---: | ---: |
| no novel gate, floor 0.5 | +6 | −15 |
| **novel gate, floor 0.5** | **+6** | **0** |
| novel gate, floor 0.2 | +6 | −1 |
| novel gate, floor 1.0 | +6 | 0 |
| novel gate, floor 2.0 | +6 | 0 |

The losses without the novel gate are all `HTTPRequestReplaceMethod` / `HTTPRequestReplacePath` cases whose
truth is the caller. With the gate, the six gains are the six residuals named in §1; one pass and a
fixed-point sweep produce the same result (+6 / 0).

Decision rule:

1. require a Top@1 gain of **≥ +5** with **0 losses at Top@1, Top@3, Top@5**;
2. require the 500-case Follow-the-Trace subset to lose nothing at any cut;
3. otherwise refuse and close the axis.

## 4. Full-panel readback (shipped CLI, `/root/rcabench/an515`)

| arm | Top@1 | Top@3 | Top@5 | 500-subset Top@1/3/5 |
| --- | ---: | ---: | ---: | ---: |
| off (`--no-error-containment`) | 1 363 | 1 391 | 1 401 | 473 / 486 / 491 |
| **on (default)** | **1 369** | **1 391** | **1 401** | **475 / 486 / 491** |
| delta | **+6 / −0** | **0 / −0** | **0 / −0** | **+2 / 0** |

- The off arm reproduces the 514 ship (`/root/rcabench/an514/arm1.ndjson`) per case exactly: 0 differences
  over 1 422 cases, all three cuts.
- The six truth-rank movements are all gains, each from rank 2 to rank 1:

  | case | fault type | from | to |
  | --- | --- | --- | --- |
  | `ts4-ts-route-plan-service-exception-ztg25x` | JVMException | 2 | 1 |
  | `ts5-ts-order-service-exception-wtdxfx` | JVMException | 2 | 1 |
  | `ts5-ts-security-service-exception-kprxw5` | JVMException | 2 | 1 |
  | `ts5-ts-order-service-partition-x8xglz` | NetworkPartition | 2 | 1 |
  | `ts5-ts-travel2-service-request-abort-24j7nn` | HTTPRequestAbort | 2 | 1 |
  | `ts6-ts-route-plan-service-response-replace-code-9pfgvr` | HTTPResponseReplaceCode | 2 | 1 |

- One further case changes its head candidate without changing the truth rank:
  `ts4-ts-seat-service-bandwidth-k2bwt2` (NetworkBandwidth, truth `ts-seat-service` / `ts-config-service`)
  moves its top-1 from `ts-travel-plan-service` to `ts-route-plan-service`; truth rank stays 11. No case
  loses a rank at any cut.
- Top@1 fault-family net: **JVMException +3**, **NetworkPartition +1**, **HTTPRequestAbort +1**,
  **HTTPResponseReplaceCode +1**; every other family unchanged.
- Residuals: **59 → 53**; rank-2 residuals **24 → 18**; dashboard-rooted residuals **12 → 12**. Residual
  families after the pass: NetworkBandwidth 10, JVMReturn 9, NetworkCorrupt 6, NetworkPartition 6,
  JVMException 4, HTTPRequestAbort 3, and 15 cases spread across smaller families.

Both rules of the pre-registered decision hold, so the pass ships at the FSE'26 runner default and is
recorded here.

## 5. Wiring and controls

- `ERROR_CONTAINMENT_RISE = 0.5`, `isErrorRateSeriesLabel`, `computeErrorRateRises`, `applyErrorContainment`
  and the input types live in `src/tree/pruning/error-containment.ts` and are exported from `src/tree/index.ts`.
- `FaultPropagationGraph.errorRateRises` carries the per-service rises; it is built only when the pass is
  armed (`TreePrunerOptions.errorContainment`), so the default engine path scans no error channel.
- `TreePrunerOptions.errorContainment` defaults to `false` in the engine (`DEFAULT_ERROR_CONTAINMENT`);
  `contained()` applies the pass last, after the latency containment order and the failure-flow order, and
  renumbers `rank` after a swap.
- FSE'26 runner: `DEFAULT_FSE26_ERROR_CONTAINMENT = true`, `--error-containment` /
  `--no-error-containment`, forwarded by `fse26-engine-options.ts`, recorded on the config line, and packed
  into the `ranking_knobs` workflow input as `error_containment` (1 or 0).
- RCAEval: not forwarded yet — the golden cells have not been re-read under this pass, and the engine default
  remains `false`. The parser divergence between the engine default (`false`) and the FSE'26 runner default
  (`true`) is declared in `ranking-default-owners.test.ts` and the dispatch census.
- No new score term: `DECLARED_TERMS` stays at 23, Bonferroni α = 0.002174.
- Tests: `error-containment.test.ts` (+14: label matching, rise computation across shapes, adjacency swap,
  novel-gate refusal, rise/floor boundaries, reverse edge and non-adjacent refusal, single-sweep behaviour);
  `pruner.test.ts` (+3: pair swaps and renumbers, novel shape refuses, switch off leaves graph map absent and
  order unchanged); CLI parse/fallback, engine-options forwarding, report field, both default-owner lists,
  optimizer held-field partition and the dispatch knob row.
- `pnpm verify`: 482 files / 11 382 tests green; deterministic contract 3/3 probes and 14/14 boundary rows,
  digest moves `0332ad33… → 43b3b671…` because the new module joins the host-boundary scan (81 → 82 files).
- Coverage: micro-kinetic 99.55 / 98.49 / 99.50 / 99.70, benchmarks 100.00 across statements, branches,
  functions and lines.

## 6. Reproduce

```
pnpm exec tsx benchmarks/src/run-fse26.ts \
  --data-dir /root/rcabench/json --fault-free-profile /root/rcabench/fault-free-profile.json \
  --failure-containment-scope global-measured \
  --per-case-out on.ndjson --output on.json
# control: add --no-error-containment
```

Shipped readback `/root/rcabench/an515/on.json`, control `/root/rcabench/an515/off.json`, baseline
`/root/rcabench/an514/arm1.ndjson`. Zero model calls in every arm.

## 7. Remaining and next

- The largest remaining blocks are **NetworkBandwidth 10**, **JVMReturn 9**, **NetworkCorrupt 6**,
  **NetworkPartition 6** and **JVMException 4**; the residual rank-2 count is 18, so most remaining misses
  are no longer adjacent caller/callee pairs.
- The engine default stays `false` until the RCAEval golden cells are read back under the pass; promotion
  needs the same golden-unchanged evidence the earlier order passes required.
- The next evidence candidate should target the NetworkBandwidth block, whose error channel was flat in the
  514 census and whose `lat`/`dualFamily` deciders have not yet been separated by a context feature.
