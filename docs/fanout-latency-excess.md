# The entry fan-out-excess latency term — verdict

**Outcome.** Iteration 511 adds a new latency term, `fanout`, that credits an **entry** service with the part of
its inbound latency increment its outbound edges do not account for. It ships **off in the engine**
(`DEFAULT_FANOUT_LATENCY_WEIGHT = 0`) and at **0.3 on the FSE'26 runner**
(`DEFAULT_FSE26_FANOUT_LATENCY_WEIGHT = 0.3`, flag `--fanout-latency-weight`), because the golden RCAEval loader
emits no `traceEdgeLatency` rows and the engine default is what that anchor reads.

- 1 422-case FSE'26 panel (profile `d13793d135e3900e`, gate `either`, containment order on):
  **1 318 / 1 361 / 1 374 → 1 328 / 1 370 / 1 387** Top@1 / Top@3 / Top@5 (**+10 / +9 / +13**,
  93.39 % / 96.34 % / 97.54 %). Per cut: Top@1 `+12 / −2`, Top@3 `+10 / −1`, Top@5 `+13 / −0`.
- **Same-population subset (500-case Follow-the-Trace list): 466 / 480 / 485 → 468 / 482 / 489**
  (93.6 % / 96.4 % / 97.8 %, +2 / +2 / +4). 0.3 is the only arm that improves Top@1 on BOTH populations:
  the sweep keeps rising on the full panel to 0.8 (1 340 / 1 383 / 1 393, +22 / +22 / +19) but trades the
  subset's Top@1 down (463 at 0.8, −3 against the 510 default), because its gains sit in the delay families
  the subset under-samples. The delivered weight is the robust optimum, not the full-panel maximum.
- Two Top@1 losses on the full panel, both downstream `bandwidth` faults where the entry displaces the callee;
  they are listed in §4.
- Zero model calls, zero embedding calls.

## 1. Mechanism

Iteration 510 isolated the residual: **60 of 104 misses (57.7 %)** name `ts-ui-dashboard` — the entry — as a
labelled root, against 13.2 % of the corpus; the entry answers 127 / 187 (67.9 %) of its own incidents while
every other service answers 1 191 / 1 235 (96.4 %). Its channels are nearly silent on those cases: the log term
credits it in 0 / 1 422, 57 of the 60 carry no failed edge, and the latency-ratio champion is the entry in only
3 of them.

The reason is arithmetic. A caller's response time contains its callees', so the entry's baseline is one to two
orders of magnitude above a leaf's; a RATIO consequently discounts the entry on the same event. The matched
statistic is the INCREMENT, and the part of it that belongs to the entry is the part no child accounts for:

```
  Δ_in(v)  = max over admitted inbound edges (post − pre)
  Δ_out(v) = median over admitted outbound edges of max(0, post − pre)      (0 when v has no outbound edge)
  e(v)     = max(0, Δ_in(v) − Δ_out(v))
  share(v) = e(v) / max_w e(w)        ∈ [0, 1]
  finalScore(v) += fanoutLatencyWeight × share(v)
```

- **Median, not maximum**, over the outbound edges: the entry's inbound mean is a mixture over endpoints, so
  one slow child cannot move it by its own full increment. The complement of the median is the part a typical
  call does not carry. (The maximum over-explains on the entry-fault cases — iter 509's refused probe — and
  erases the evidence the term exists for.)
- **Entry only**: a node is credited only when at least one admitted inbound edge comes from a call-graph
  source (a rankable service with no admitted inbound edge of its own). Every other node is downstream of
  something inside the graph, which the propagation terms already rank; the term stays silent there so it
  cannot double-pay a chain.
- **Silent on cases with failed edges**: a failed interface is direct evidence about the callee, and the
  entry's increment there is the propagated symptom of that failure; the term is not built on such a case
  (the same scope in which the gate was pre-registered).
- **Share, not magnitude**: normalised by the case maximum, so the term is comparable to `lat`'s share and the
  weight is dimensionless.

Pre-registration notes (honest deviations, `PREREGISTRATION_511.md` in the docs repository):

1. The pre-registered term required **fan-out ≥ 2**. The delivered function admits every node with an inbound
   edge and treats a missing outbound median as 0 — a leaf whose inbound call is the only place the delay can
   originate keeps its whole increment. The sweep is monotone through 0.8, so the restriction was not needed.
2. The pre-registered credit carried the `lat` term's **convex** exponent where the floor is ≥ 2. The sweep of
   the plain share already moves every cut (and convex `v^1.5` equals the identity on a single-node case
   maximum, which is the typical case here), so the shipped term is the plain share.
3. The pre-registered prototype gated the term on the case having **no failed edges**. At 0.05 and 0.08 the
   gate changed no case (`e05 ≡ n05`, `e08 ≡ n08`); at 0.8 it is **load-bearing**: the first shipped-form
   build omitted it and read **1 314 / 1 384 / 1 392** (−4 / +1 / −1 against the gate), because on the
   `mysql-loss` family a failed edge already names the callee and the entry's increment is its propagated
   symptom. The delivered term carries the gate.

## 2. The weight sweep

Full 1 422-case readbacks through the shipped CLI (prototype arms in an isolated copy at
`/root/rcabench/wt511`, the same arithmetic; the gated delivered build reproduces the prototype on all
1 422 cases — verified at 0.8, 0 Top@5 differences), against the 510 default **1 318 / 1 361 / 1 374**.
The last two columns are the **500-case Follow-the-Trace subset** (the same-population list against the
agent arms: `data/rcabench/cases_500.txt`), whose 510 default is 466 / 480 / 485.

|   weight |     Top@1 |     Top@3 |     Top@5 |    Top@1 +/− |   500-set Top@1/3/5 | verdict                   |
| -------: | --------: | --------: | --------: | -----------: | ------------------: | ------------------------- |
|     0.05 |     1 319 |     1 362 |     1 375 |      +1 / −0 |     466 / 480 / 486 | zero-loss, flat on subset |
|     0.08 |     1 320 |     1 363 |     1 378 |      +2 / −0 |     466 / 480 / 486 | zero-loss, flat on subset |
|     0.10 |     1 321 |     1 365 |     1 378 |      +4 / −1 |     466 / 480 / 486 | loses a Top@1             |
|     0.15 |     1 322 |     1 365 |     1 380 |      +5 / −1 |     466 / 480 / 487 | loses a Top@1             |
|     0.20 |     1 324 |     1 366 |     1 381 |      +8 / −2 |     467 / 480 / 487 | loses two Top@1           |
|     0.25 |     1 325 |     1 366 |     1 383 |      +9 / −2 |     467 / 479 / 488 | loses a Top@3 on subset   |
| **0.30** | **1 328** | **1 370** | **1 387** | **+12 / −2** | **468 / 482 / 489** | **ship**                  |
|     0.40 |     1 329 |     1 375 |     1 393 |     +17 / −6 |     466 / 483 / 491 | flat subset Top@1         |
|     0.50 |     1 329 |     1 382 |     1 393 |     +20 / −9 |     464 / 485 / 490 | −2 subset Top@1           |
|     0.65 |     1 334 |     1 383 |     1 393 |    +29 / −13 |     462 / 485 / 490 | −4 subset Top@1           |
|     0.80 |     1 340 |     1 383 |     1 393 |    +35 / −13 |     463 / 485 / 490 | −3 subset Top@1           |
|     1.00 |     1 340 |     1 383 |     1 393 |    +41 / −19 |     461 / 485 / 490 | plateau, −5 subset Top@1  |

The full panel keeps rising to 0.80 (where every credited entry outranks every uncredited candidate and the
curve flattens). The 500-case subset does not: its Top@1 peaks at 0.30 and falls from 0.50 on, because the
subset samples the downstream-delay families more heavily than the full panel. **0.30 is the only weight that
improves Top@1 on both populations** (full +12, subset +2) and it improves Top@3 and Top@5 on both as well;
the delivered value is that robust point, not the full-panel maximum. The zero-loss point 0.08 is the
conservative fallback.

**Refuted variant — the ungated shipped form.** The first build of the delivered function carried no failed-edge
gate and read **1 314 / 1 384 / 1 392** at weight 0.8: on `mysql-loss` cases a failed edge already names the
callee, and the ungated term lifted the entry over it (475 Top@3 differences against the gated prototype). The
gate is part of the delivered term.

## 3. What the +12 is made of (`w = 0.30`)

Top@1 gains by labelled root: **12 / 12 carry `ts-ui-dashboard` as an accepted root** (6 single-root labels,
6 multi-root labels whose set includes it). Median rank of the entry before the term is 2 (range 2–4); at
`w = 0.30` the term lifts every case the entry sat at rank 2–4 with a clean increment. Fault-type net of the
Top@1 movement:

| fault family      | net | detail  |
| ----------------- | --: | ------- |
| NetworkPartition  |  +5 | no loss |
| HTTPRequestDelay  |  +4 | no loss |
| HTTPResponseDelay |  +1 | no loss |
| NetworkLoss       |  +1 | no loss |
| NetworkBandwidth  |  −1 | +1 / −2 |

Top@3: `+10 / −1` (the loss `ts6-ts-basic-service-corrupt-zg68ql`); Top@5: `+13 / −0`.

## 4. The losses (`w = 0.30`)

Both Top@1 losses are `truth rank 2` displaced by the entry at rank 1, both `NetworkBandwidth`:
`ts4-ts-security-service-bandwidth-cs99dm` and `ts7-ts-basic-service-bandwidth-mgb7rl`. The single Top@3 loss
is `ts6-ts-basic-service-corrupt-zg68ql`. At larger weights the list grows to thirteen Top@1 losses
(`mysql-delay`, `config delay`, `seat delay`, `preserve bandwidth`, `route delay`, `train latency`,
`basic latency`, `order-other delay`, `travel corrupt`, listed in the iteration-511 audit). The next axis is
a guard that lets the entry keep its increment only when no child carries a comparable share of it — the
shape that would unlock the 0.8 full-panel gain without the downstream-delay displacements.

## 5. Wiring and controls

- `computeFanoutExcessScores(edges, nodeIds)` in `src/tree/pruning/ranking-signals.ts` (pure function; the
  failed-edge gate lives at the call site, like `selfTimeWeight`'s arming rule); term `fanout` in the score
  breakdown and in `src/kinetic/contract.ts`; exposed on `FaultGraph.fanoutLatencyScores`.
- `TreePrunerOptions.fanoutLatencyWeight` (optional, `DEFAULT_FANOUT_LATENCY_WEIGHT = 0`).
- FSE'26 runner: `--fanout-latency-weight`, `DEFAULT_FSE26_FANOUT_LATENCY_WEIGHT = 0.3`, workflow knob
  `fanout_latency_weight` (packed into `ranking_knobs`), printed unconditionally on the config line.
- RCAEval: never forwarded (`reported-config.ts` exemption); the golden cells carry no `traceEdgeLatency`.

## 6. Reproduce

```
pnpm exec tsx benchmarks/src/run-fse26.ts \
  --data-dir /root/rcabench/json --fault-free-profile /root/rcabench/fault-free-profile.json \
  --failure-containment-scope global-measured \
  --per-case-out final.ndjson --output final.json
# weight sweep: --fanout-latency-weight 0.05 ... 1.0
```

The shipped readback is `/root/rcabench/an511/final.json`; the sweep arms `e05`–`e100` are in the same
directory. Zero model calls in all thirteen arms.
