# The unmeasured-outbound completeness guard on the fan-out dominance test — refused (2 gains / 34 losses on the 204 affected cases)

**Status:** pre-registered in `AgentiX-E/micro-kinetic-ts-docs:PREREGISTRATION_529.md`; **refused** by the
pre-registered screen (the paired 204 affected cases read **167 / 204** against the shipped **199 / 204**).
No code, option, default or test changed; the exploratory probe was reverted and its diff archived at
`/root/rcabench/an529/exploratory_patch.diff`. Register entry: `docs/closed-axes-register.md` §468;
composition: `docs/anomaly-composition.md` §14.

---

## 1. The hypothesis: a test whose input set is not the call graph

`computeFanoutExcessScores` (`src/tree/pruning/ranking-signals.ts`) credits an entry service with the part
of its inbound latency increment that its outbound children do not carry:

```
Δ_in(v)  = max over admitted inbound latency edges (post − pre)
Δ_out(v) = median over admitted outbound latency edges of max(0, post − pre)
e(v)     = max(0, Δ_in(v) − Δ_out(v));   share(v) = e(v) / max_w e(w)
admit(v) iff max_out(v) ≤ 8 · Δ_in(v)          # the dominance test
```

The outbound set is read from the **latency roster** (`edgeLatency`, i.e. `traceEdgeLatency`). An outbound
edge that exists in the call graph (`traceEdges`) but has no latency row contributes nothing to
`outDeltas`: it is silently counted as an increment of zero. The dominance test then compares `maxOut` to
`8 · Δ_in` over a *partial* maximum — it certifies "the shock did not enter below this entry" on evidence
that never covered the branch.

The defect is real, and it is where the five `NetworkBandwidth` residuals sit:

| residual | truth | Δ_in | Δ_out (median) | max_out | max_out / Δ_in | unmeasured outbound (of call edges) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `ts4-ts-basic-service-bandwidth-fn4pnv` | basic, preserve | 483.4 | 0.0 | 4.2 | 0.009 | 2 of 16 |
| `ts4-ts-route-plan-service-bandwidth-q5lcsx` | route-plan, travel | 272.8 | 0.0 | 26.8 | 0.098 | 1 of 16 |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | route-plan, travel-plan | 690.4 | 0.6 | 562.6 | 0.815 | 1 of 17 |
| `ts4-ts-security-service-bandwidth-cs99dm` | security, preserve | 365.8 | 0.0 | 1348.0 | 3.69 | 2 of 17 |
| `ts7-ts-basic-service-bandwidth-mgb7rl` | basic, route | 1276.9 | 0.0 | 5813.1 | 4.55 | 4 of 17 |

In `fn4pnv` the two edges that carry the shock — `ts-ui-dashboard → ts-preserve-service` and
`ts-preserve-service → ts-basic-service` — are both absent from the roster, so `max_out` reads `4.2 ms`
against a `483 ms` inbound increment and the entry keeps the whole share.

## 2. The guard, pre-registered before the readback

A candidate credit is declined when the credited node has at least one outbound call-graph edge whose
`(from, to)` pair has no admitted latency row:

```
measured(u) = { (u → w) : admitted latency row }
outCall(u)  = { (u → w) : callEdges, u, w ∈ nodeIds, u ≠ w }
decline(u)  iff outCall(u) \ measured(u) ≠ ∅
```

## 3. The population (offline census, no engine run, all 1 422 cases)

`/root/rcabench/an529/fanout_census.py` replays the function from the case files
(`/root/rcabench/json`, 1 422 case directories) and records, per case, the share map and the missing
outbound edges of every credited node:

| reading | count |
| --- | ---: |
| cases with at least one non-zero fan-out share | 277 |
| … where the credited node is the current Top@1 answer | 89 |
| … … and that answer is correct | **84** (the credited node is the truth in 84 / 84) |
| … … and that answer is wrong | **5** (the five residuals; credited node is the truth in 0 / 5) |
| cases the completeness guard changes | **204** |
| … of which currently correct | **199** |
| … of which currently wrong | 5 |

The guard's affected population is not "a few cases where an edge went missing": dashboards carry
unmeasured outbound edges almost everywhere (`ts-ui-dashboard → ts-cancel-service`,
`→ ts-inside-payment-service`), so the guard removes the sole credited node in 204 cases, and the
population that is *right today* is 199 against 5 that are wrong.

## 4. The paired readback (204 affected cases, both arms through the engine)

The 204 affected cases (hard-linked under `/tmp/fan204`) were run twice with the FSE'26 runner under the
shipped configuration — control arm, and the guard arm through the exploratory `MK_FANOUT_COMPLETE=1`
probe. Both arms share the same 204-case label-prior history, so the comparison is paired.

| arm | Top@1 | cells over the 204 |
| --- | ---: | --- |
| control (shipped) | **199 / 204** | 199 correct / 5 miss |
| guard (`MK_FANOUT_COMPLETE=1`) | **167 / 204** | 2 gains / 34 losses |

* **Gains (2):** `ts4-ts-security-service-bandwidth-cs99dm` (rank 2 → 1, answer `ts-preserve-service`) and
  `ts7-ts-basic-service-bandwidth-mgb7rl` (rank 3 → 1, answer `ts-basic-service`).
* **Losses (34):** every one is a case whose accepted answer is `ts-ui-dashboard`: 34 / 34 have
  `ts-ui-dashboard` in `accepted`, 34 / 34 were answered `ts-ui-dashboard` at Top@1, 21 / 34 as the sole
  accepted service. By fault type: `NetworkPartition` 15, `HTTPResponseDelay` 6, `NetworkLoss` 6,
  `HTTPRequestDelay` 5, `NetworkBandwidth` 1, `NetworkCorrupt` 1. Truth rank after the guard: 18 fall to
  rank 2, 4 to rank 3, the rest scatter to 4–18.
* **Moves:** 36 `truthRank` changes, 38 Top@1 answer changes (2 of the changes are wrong → wrong).
* **The other three residuals are not repaired:** `fn4pnv` stays rank 3, `q5lcsx` stays rank 6, `z6g6ng`
  stays rank 9 (and its answer stays `ts-ui-dashboard`).

The pre-registered kill rule ("any loss refuses") fires on the first comparison; the full-panel
confirmation arm was not run and CI was not dispatched.

## 5. Why it loses: the same missing edge is present when the entry is the source

The 34 lost cases are the entry's *own* faults (a dashboard partition, a dashboard delay, a dashboard
loss). There too the outbound roster is incomplete, because unmeasured edges are a property of the
telemetry pipeline, not of the fault. The child edges that *are* measured rise under a real dashboard
fault as well — those are the increments the dominance test reads as "the shock is below" — so the guard
cannot separate:

* *entry is the source* (truth = `ts-ui-dashboard`, 34 cases): its children rise because the entry is
  broken, and its missing outbound edges are incidental;
* *entry is a relay* (the 5 residuals): its children's measured rises are explained by a branch that is
  partly unmeasured.

A completeness condition on the test's input is therefore *not* a separator: it fires in both classes,
and the class it fires on more often (34 vs 2) is the one where the credit is right.

## 6. The statistic tightenings are refuted offline too

For completeness, the offline census prices every *measured-value* tightening of the same test on the
89 credited-at-Top@1 cases (84 correct / 5 wrong):

| rule | correct credits stripped | wrong credits stripped |
| --- | ---: | ---: |
| `max_out ≥ 1.0 · Δ_in` | 41 / 84 | 2 / 5 |
| `max_out ≥ 0.8 · Δ_in` | 42 / 84 | 3 / 5 |
| `max_out ≥ 0.6 · Δ_in` | 48 / 84 | 3 / 5 |
| `max_out ≥ 0.5 · Δ_in` | 50 / 84 | 3 / 5 |
| `max_out ≥ 0.4 · Δ_in` | 54 / 84 | 3 / 5 |

and a paired probe with `fanoutLatencyWeight = 0` on the 22 residuals moves exactly the two cases above
to Top@1 and leaves the rest wrong. So the fan-out term's remaining headroom on this corpus is **2 cases
out of 22**, and both the ratio and the completeness families charge at least 17 times more correct credit than
they recover wrong credit (34 losses for 2 gains; 41 correct credits stripped for 2 wrong).

## 7. What remains

The five residuals reduce to two cases fixable by withdrawing the entry's credit, and no gate over the
latency roster separates them from the 84 correct credits (which share the same signature). The next
candidate must bring a signal from the **child side** — the unmeasured child's own anomaly, its failed
calls, or its metric series — rather than re-reading the entry's roster; that is recorded as the open
axis in `SOTA_ROADMAP_529.md`, not attempted here.
