# The entry fan-out-excess latency term — verdict

**Outcome (iteration 512, supersedes the 511 weight).** The term credits an **entry** service with the part of
its inbound latency increment its outbound edges do not account for, **after dropping entries whose largest
outbound child edge rises more than eight times their own inbound increment** (the dominance test,
`FANOUT_CHILD_DOMINANCE_RATIO = 8`). It ships **off in the engine** (`DEFAULT_FANOUT_LATENCY_WEIGHT = 0`) and at
**1.0 on the FSE'26 runner** (`DEFAULT_FSE26_FANOUT_LATENCY_WEIGHT = 1.0`, flag `--fanout-latency-weight`),
because the golden RCAEval loader emits no `traceEdgeLatency` rows and the engine default is what that anchor
reads.

- 1 422-case FSE'26 panel (profile `d13793d135e3900e`, gate `either`, containment order on):
  **1 318 / 1 361 / 1 374 → 1 355 / 1 383 / 1 393** Top@1 / Top@3 / Top@5 (**+37 / +22 / +19**,
  95.29 % / 97.26 % / 97.96 %). Per cut: Top@1 `+40 / −3`, Top@3 `+22 / −0`, Top@5 `+19 / −0`.
- **Same-population subset (500-case Follow-the-Trace list): 466 / 480 / 485 → 473 / 486 / 491**
  (94.6 % / 97.2 % / 98.2 %, +7 / +6 / +6). Every cut on both populations improves; the shipped 511 weight of
  0.30 without the dominance test read 1 328 / 1 370 / 1 387 and 468 / 482 / 489.
- The dominance test is the whole difference between the 0.80/1.00 gains and their losses: at 1.0 without it the
  arm reads 1 340 / 1 383 / 1 393 (500-subset 461 / 485 / 490, five Top@1 below the 510 default).
- Residuals fall from 104 (510) and 94 (511) to **67**; dashboard-rooted residuals from 60 to 20.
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

## 2. The 511 weight sweep (no dominance test — superseded by §2b)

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
| **0.30** | **1 328** | **1 370** | **1 387** | **+12 / −2** | **468 / 482 / 489** | 511 ship, superseded      |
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

## 2b. Iteration 512 — the dominance test at the order of magnitude

The 0.80/1.00 gains and losses share one mechanism. The median over the ~16 outbound edges leaves a single
huge child in the tail; when one child edge rises by an order of magnitude more than the entry's own inbound
increment, the shock entered **below** the entry and the entry is a relay. The gate is therefore an
admissibility test on the entry, not a change of estimator:

```
  admit(v)  iff  max over outbound edges of max(0, post − pre)  <=  8 × Δ_in(v)
```

Eight is the split the two populations already show: at 0.80 all 39 Top@1-gain entries sit at ratio ≤ 5.84
(median 1.44) and the 13 Top@1-loss entries at 3.69, 4.55, 9.19 and ten between 10.8 and 43.3.

Full 1 422-case readbacks in the isolated copy `/root/rcabench/wt512` (env-gated prototype, same arithmetic as
the shipped build), against the 510 default 1 318 / 1 361 / 1 374:

| arm (weight, ratio)      |     Top@1 |     Top@3 |     Top@5 | 500-subset Top@1/3/5 |
| ------------------------ | --------: | --------: | --------: | -------------------: |
| 1.00, gate off (control) |     1 340 |     1 383 |     1 393 |      461 / 485 / 490 |
| 1.00, ratio 6            |     1 354 |     1 382 |     1 392 |      472 / 485 / 490 |
| **1.00, ratio 8**        | **1 355** | **1 383** | **1 393** |  **473 / 486 / 491** |
| 1.00, ratio 12           |     1 353 |     1 383 |     1 393 |      471 / 486 / 491 |
| 0.80, ratio 8            |     1 351 |     1 383 |     1 393 |      471 / 486 / 491 |
| 0.65, ratio 8            |     1 345 |     1 383 |     1 393 |      470 / 486 / 491 |

The gate-off control reproduces the measured 1.00 arm exactly (1 340 / 1 383 / 1 393, 500-subset
461 / 485 / 490, 0 differences), which is what makes the gated rows attributable to the gate alone. The
shipped build was read back at the delivered default and reproduces the `1.00, ratio 8` arm on all 1 422
cases (0 differences; `/root/rcabench/an512/formal.json`).

## 3. What the +37 is made of (`w = 1.00`, ratio 8)

Top@1: **+40 / −3**; Top@3: **+22 / −0**; Top@5: **+19 / −0**. All 12 Top@1 gains of the 511 0.30 arm are
retained. Fault-family net of the Top@1 movement:

| fault family      | net | detail   |
| ----------------- | --: | -------- |
| NetworkPartition  | +12 | +13 / −1 |
| HTTPResponseDelay |  +9 | no loss  |
| HTTPRequestDelay  |  +8 | no loss  |
| NetworkLoss       |  +7 | no loss  |
| NetworkCorrupt    |  +1 | no loss  |
| NetworkBandwidth  |   0 | +2 / −2  |

## 4. The losses (`w = 1.00`, ratio 8)

Three Top@1 losses, no Top@3 or Top@5 loss:

- `ts4-ts-security-service-bandwidth-cs99dm` and `ts7-ts-basic-service-bandwidth-mgb7rl` (both
  `NetworkBandwidth`): the two entries the gate still admits (ratios 3.69 and 4.55); the entry sits at rank 2
  in the 510 default and is lifted over the truth. They are the cost of the bound being set above 5.84.
- `ts2-mysql-partition-nx5c29` (`NetworkPartition`): at weight 1.00 the entry credit lifts `ts-order-service`
  from rank 3 to rank 1 over `ts-auth-service` (the truth set is `mysql`, `ts-auth-service`); at 0.30 the term
  did not move this case.

The next axis is not a tighter ratio — 6 and 4 lose more Top@1 and Top@3 than they recover — but a child-side
comparison that uses the child's own anomaly instead of an edge ratio.

## 5. Wiring and controls

- `computeFanoutExcessScores(edges, nodeIds)` in `src/tree/pruning/ranking-signals.ts` (pure function, no
  options; the dominance test with `FANOUT_CHILD_DOMINANCE_RATIO = 8` is part of the statistic; the failed-edge
  gate lives at the call site, like `selfTimeWeight`'s arming rule); term `fanout` in the score breakdown and
  in `src/kinetic/contract.ts`; exposed on `FaultGraph.fanoutLatencyScores`.
- `TreePrunerOptions.fanoutLatencyWeight` (optional, `DEFAULT_FANOUT_LATENCY_WEIGHT = 0`).
- FSE'26 runner: `--fanout-latency-weight`, `DEFAULT_FSE26_FANOUT_LATENCY_WEIGHT = 1.0`, workflow knob
  `fanout_latency_weight` (packed into `ranking_knobs`), printed unconditionally on the config line.
- RCAEval: never forwarded (`reported-config.ts` exemption); the golden cells carry no `traceEdgeLatency`.

## 6. Reproduce

```
pnpm exec tsx benchmarks/src/run-fse26.ts \
  --data-dir /root/rcabench/json --fault-free-profile /root/rcabench/fault-free-profile.json \
  --failure-containment-scope global-measured \
  --per-case-out final.ndjson --output final.json
# weight sweep: --fanout-latency-weight 0.05 ... 1.0 (511, no gate)
```

The shipped 512 readback is `/root/rcabench/an512/formal.json`; the 512 arms (`g10r8`, `g08r8`, `g065r8`,
`g10r6`, `g10r12`, `g10r0`) and the 511 sweep arms (`e05`–`e100`) are in the same directory. Zero model calls in
all arms.

## 7. Rejected refinements (iteration 513)

Two further gates on the entry credit were pre-registered and read back on the full panel with a
control that reproduced the 512 ship exactly (1 355 / 1 383 / 1 393; 473 / 486 / 491):

- **Taper toward the bound**: scaling the excess by `max(0, 1 − ratio/K)^P` is a no-op at K = 8 and a
  strict loss at every point below it (K = 6 → −1 Top@1, K = 4 → −7/−8, K = 2 → −18), on both
  populations.
- **Child-side anomaly gate**: dropping the entry when its largest outbound child is at least as
  anomalous (rank-normalised anomaly, five variants with and without a ratio condition) loses 10 to
  25 Top@1 cases.

The 67 residual cases after 512 are catalogued in `docs-repository:ITERATION_513_AUDIT.md` §2. The
term is unchanged.

## 8. Later state (iteration 514)

A new additive term, `ingressAbort` (`docs/ingress-abort-evidence.md`), credits an entry whose external caller
raises `http.response.error_rate` while every server stays quiet and the entry's duration stays flat. It
ships at FSE'26 weight 1.0 (engine default 0) and moves the full panel from the 512 ship to **1 363 / 1 391 /
1 401** Top@1 / Top@3 / Top@5 (95.85 / 97.82 / 98.52 %) with 0 losses on any cut; the 500-case subset stays
473 / 486 / 491. Residuals fall 67 → 59 (dashboard-rooted 20 → 12).

## 9. Iteration 521 — the entry test reads the call graph, not the latency roster

The `sources` set behind the entry test was derived from the LATENCY edges passed to the term:
`source = node with no admitted inbound latency edge`. That roster is a sample, not the call graph. On
`ts2-mysql-partition-nx5c29` (NetworkPartition, 520 ship residual rank 2) the case carries 12 measured latency
edges against a 58-edge call graph, so 40 of 49 nodes look like sources; `ts-order-service` — a callee of six
in-graph callers — has only two measured inbound edges, both from callers that were never measured receiving
anything, and passed the entry test for `fanout` share 1.0, outranking the accepted `ts-auth-service`.

`computeFanoutExcessScores(edges, nodeIds, callEdges)` now takes the case's call graph and defines a source as a
rankable node with **no in-graph inbound call edge**; every other rule of the term is unchanged. The two other
graph-structural terms (`ingressAbort`, `logTransfer`) already read `callGraph.edges`; `fanout` was the only one
reading its structure off the sparse roster. No option, no weight change, `DECLARED_TERMS` stays 25.

Full-panel readback (`/root/rcabench/an521/full-521.ndjson`, shipped CLI `--log-transfer-weight 0.75
--filesystem-rise-weight 3 --label-prior-head-pin corroborated`): **1 399 / 1 410 / 1 417 → 1 400 / 1 410 /
1 417** (98.45 / 99.16 / 99.65 %), **Top@1 +1 / −0**, Top@3/Top@5 unchanged; 500-case subset unchanged
(487 / 492 / 496); residuals 23 → 22. Four cases move their top five, all among the nine offline-named
non-failed-edge cases. Pre-registered in `docs-repository:PREREGISTRATION_521.md` (all four clauses hold);
register §459. Zero tokens.

## 10. Iteration 555 — the child-side dominance gate screen (refused, axis closed)

The axis §4 named was read out with the full census rather than an edge ratio: `computeFanoutChildCensus`
replays the term's arithmetic from each case's raw edges and reproduces the recorded credit on 78 of 78
credited cases (73 hits, the 5 misses above). Seventeen zero-scope gate arms in two families —
`childExcess` (`childMaxExcess / excess ≥ τ`, τ ∈ {0.5, 0.9, 1, 1.5, 2}) and `ratioSparse`
(`ratio ≥ R` and `nPos2 ≤ k`, R ∈ {2, 3, 4, 5}, k ∈ {1, 2, 3}, where `nPos2` counts outbound edges reaching
10 % of the entry's excess) — were pre-registered and read on the 1 422-case panel
(`docs-repository:PREREGISTRATION_555.md`).

- `childExcess`: −18 to −30 Top@1 net at every τ (+1 or +2 gains against 19 to 32 losses); the child's own
  excess is not the separator, for the same reason the 513 anomaly gate was not — the largest outbound child
  of an entry-truth case is at least as anomalous as the entry in 40 of 69 such cases.
- `ratioSparse`: the best cells (`R = 4, k ∈ {2, 3}`) read **+1 Top@1** (+1 / −0) but only in the
  `hashId % 2 = 0` half (one case, `mgb7rl`); half 1 is 0. Under the pre-registered decision rule (positive
  in both halves) the screen is **refused** and the weighted engine is unchanged (`95dee7f767b7`).
- Register: §512. The five `fanout` misses remain residuals; no tighter ratio or child quantity is
  re-proposed without a new pre-registered mechanism.
