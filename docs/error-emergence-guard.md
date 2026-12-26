# The error-emergence guard on the topological deduction — enrolled (735: Top@3/Top@5 +3, Top@1 flat, no loss; FSE'26 inert)

**Status:** pre-registered in `AgentiX-E/micro-kinetic-ts-docs:PREREGISTRATION_530.md`; **accepted** by the
pre-registered criterion on the RCAEval golden 735 (RE1 375 · RE2 270 · RE3 90). The guard ships as the
operator's default: `TopologyFaultGraphResult.errorEmergence` → `FaultPropagationGraph.errorEmergence?` →
`TopoDeductionInput.errorEmergence?` → `canCarry` in `src/tree/causal/topo-deduction.ts`. The exploratory
`MK_TOPO_ERROR_EMERGENCE` probe is removed; the product and benchmark paths read the same default.
Register entry: `docs/closed-axes-register.md` §470; composition: `docs/anomaly-composition.md` §15.
Zero LLM / embedding tokens (deterministic engine).

---

## 1. The hypothesis: the operator charges a boundary without reading the evidence

The shipped topological deduction (`deductExplainedAnomalies`) subtracts a callee's anomaly from a caller
whenever the callee lies on a response channel (`latency*`, `error`, `delay`, `loss`, `socket`) and the
share gate admits it. On RE1 the residual `re1ss_orders_loss_4/5` are not score misses: the truth
`orders` is **absent from the candidate pool**. The deductor explains *all* of `orders`'s anomaly through
`payment`/`shipping` and removes the node. In `loss_5` the evidence says otherwise: `orders`'s own
`error` channel runs from **all-zero before injection to a 32.0 peak after**, while `payment` has no
`error` series and `shipping`'s metric set (`cpu, latency-50, latency-90, mem, workload`) has no event
channel.

The missing condition is not a weight. An error the callee never produced cannot be the callee's error: a
caller whose own event-family channel **emerged** across the injection boundary carries direct evidence
that it failed after the fault, and that evidence is explained across a call boundary only by a callee
that emitted errors too.

## 2. The measurement (taken before any shape guard drops the channel)

For a case with injection boundary `injectTimeMs > 0`, a node `v` **emerges** when one of its event-family
series (`isEventMetric(label, eventFamily)`, shipped family `{error, http.response.error_rate}`, extensible
via `eventExtraLabels`) has at least one sample on each side of the boundary and

```
max{ s(t) : t < injectTimeMs }  ≤  0        and        max{ s(t) : t ≥ injectTimeMs }  >  0
```

The measurement is taken **before any shape guard drops the channel**, because bursty error channels are
mostly dropped as `duty-cycled-idle` — the emergence signature is exactly what that drop destroys. A node
with no event series, no boundary (`injectTimeMs` missing or 0), or a missing side is not emergent. The
reading is exposed sparsely as `TopologyFaultGraphResult.errorEmergence: ReadonlySet<ServiceId>`, carried
as an optional field on `FaultPropagationGraph`, and handed to the deductor as
`TopoDeductionInput.errorEmergence?`; absent means the case cannot place the boundary or the graph carries
no event channel, and the operator then runs exactly as it shipped — the guard acts on a measured
ordering, never on a missing measurement.

## 3. The guard

The edge admission `canCarry(v → c)` gains one condition, checked before the precedence rule (emergence
is its own measured boundary crossing and does not depend on onsets being present):

```
canCarry(v → c)  :=  ¬( errorEmergence given ∧ v ∈ errorEmergence ∧ c ∉ errorEmergence )
                  ∧  (precedence rule, as shipped)
```

The guard is monotone in the same direction as `topoPrecedence`: it can only **withhold** a charge, so it
can only raise a caller's anomaly and can never lower any node's. It applies in the `external`, `all`
and `caller` scopes, under both `max` and `sum` closures, and the share gate reads the admitted
explanation (an all-withheld explanation has share 0 and fails any gate > 0).

## 4. The paired readback on the RCAEval golden 735

Both arms ran locally with the published runner (`run-rcaeval.ts`, TF-IDF fallback, same config as the
published 666/735 anchor; the label-prior history is per corpus 245 / 245 / 245 in both arms). Control arm
= pre-guard wiring (`MK_TOPO_ERROR_EMERGENCE=0`), guard arm = the shipped default. The local control arm
reads **667 / 735** (RE1 346 + RE2 249 + RE3 72); the CI semantic anchor reads 666 because semantic
embeddings lose one RE1 case.

| suite | n | Top@1 base → guard | Top@3 base → guard | Top@5 base → guard |
| --- | ---: | ---: | ---: | ---: |
| RE1 | 375 | 346 → 346 (92.27 %) | 367 → 369 (+2) | 372 → 374 (+2) |
| RE2 | 270 | 249 → 249 (92.22 %) | 259 → 260 (+1) | 264 → 265 (+1) |
| RE3 | 90 | 72 → 72 (80.00 %) | 82 → 82 | 87 → 87 |
| **735** | **735** | **667 → 667 (90.75 %)** | **708 → 711 (96.33 → 96.73 %)** | **723 → 726 (98.37 → 98.78 %)** |

Depth table (paired, 735): Top@2 **698 → 701** (+3), Top@10 **726 → 728** (+2). No loss at any depth; no
cell loses a Top@1 case (OB 114 / 84 / 26, SS 119 / 89 / 24, TT 113 / 76 / 22). **36 cases** change
candidate order (RE1 13, RE2 14, RE3 9); exactly **3** truth ranks move:

| case | base rank | guard rank | mechanism |
| --- | ---: | ---: | --- |
| `re1ss_orders_loss_4` | absent | 2 | `orders` kept in the pool, score 0.600; `payment` leads 0.970 |
| `re1ss_orders_loss_5` | absent | 2 | `orders` 1.307, `shipping` 0.347; emission jurisdiction keeps `shipping` head |
| `re2tt_ts-travel-service_loss_3` | 6 | 2 | `ts-travel-service` self-anomaly 0.044 → 0.678, score −0.132 → +0.502; `ts-seat-service` stays head |

## 5. Why the guard stops at the pool, not at the head

`re1ss_orders_loss_4` / `_5` recover from **absent** to **rank 2**. In `loss_4` `payment` still leads on
score (`0.970` vs `orders` `0.600`). In `loss_5` `orders` scores `1.307` against `shipping` `0.347`, but
the emission term's jurisdiction builds its base order without the emission contribution (`orders` base
`0.807` vs `shipping` `0.347`), so the unmeasured `shipping` keeps position 1 and the label-prior head pin
retains it as the reported head. In `re2tt_ts-travel-service_loss_3` the unguarded pool still answers
`ts-seat-service` at Top@1 (its prior is −9.721 and its self-anomaly holds); the guard recovers the truth
to rank 2. Recovering the truth into the pool is the guard's whole claim; lifting these heads needs a
separate measured change.

## 6. FSE'26 inertness

All 1 422 FSE'26 case files were scanned offline (`/root/rcabench/an530/fse_error_emergence.json`): 528
cases / 1 081 nodes carry an emerged event channel, every one on `http.response.error_rate`. The 87
distinct metric labels of the corpus contain **no** `isResponseChannel` label (`latency*`, `error`, `delay`,
`loss`, `socket`; `/root/rcabench/an530/fse_labels.txt` lists the hit set as empty), so `deductibleOn` is
false for every node of every FSE case and the guard cannot change any FSE score. Runtime spot-check on
five emerged cases of different fault types (`NetworkCorrupt`, `NetworkLoss`, `NetworkPartition`,
`HTTPRequestReplaceMethod`, `HTTPResponseReplaceBody`; hard-linked under `/tmp/fse5spot`): control and
guard ranked outputs are **byte-identical JSON** (`/tmp/fse5_base.json` vs `/tmp/fse5_guard.json`).

## 7. Tests and coverage

`src/tree/__tests__/causal/topo-error-emergence.test.ts` — **23 tests**, no mocks: the reading
(all-zero → positive records; a `duty-cycled-idle`-dropped channel still records; pre-existing value,
all-zero post, missing/zero boundary, one side missing are not emergent; non-event labels not emergent;
`eventExtraLabels` membership; `http.response.error_rate` default membership; sparse set) and the guard
(map absent / empty = shipped-exact; caller-only withdraws the charge and zeroes the share; both emerged
retains via; callee-only retains; mixed callees under `max` and `sum`; interaction with `onset` precedence;
precedence `off`; gate reads the admitted explanation; non-emerged caller unchanged; `all`/`caller`/
`external` scopes; `TreePruner.buildFaultGraph` carries the reading and `analyze` keeps an emerged
caller). Coverage over the causal suite: `topo-deduction.ts` **100 / 100 / 100 / 100**
(stmts / branch / funcs / lines), `topology-fault-graph.ts` **99.24 / 97.77 / 95.91 / 99.69** (uncovered
lines 1267, 2211 pre-date this iteration). `pnpm verify` green: format:check, lint, typecheck, 483 test
files / 11 459 tests, contract (determinism byte-identity).

## 8. What this does not claim

* Not fixing `orders_loss_4/5` or `ts-travel-service_loss_3` at Top@1, nor any other RE1/RE2 miss (the
  other RE1 `loss` misses have their truth in the pool and are untouched by construction).
* Not claiming generality across corpora without event telemetry (empty set → shipped-exact).
* Not re-opening `topoPrecedence`, the error-spelling fence (`RESPONSE_CHANNEL_EVENT_LABELS` keeps
  `http.response.error_rate` fenced out of the charge predicate), or the FSE topo knobs.
* No new option: the guard is unconditional on a measured graph reading; an absent map is the shipped
  operator. `DECLARED_TERMS` remains 25 and the dispatch-surface census is unchanged.
