# The log callee-transfer term — verdict

**Status: shipped on the FSE'26 runner at `logTransferWeight = 0.75` (engine default 0): Top@1 1 369 → 1 373
(+4 / −0), Top@3 1 391 → 1 393, Top@5 1 401 → 1 403; 500-case subset 475 / 486 / 491 → 478 / 487 / 492.**

## Mechanism

The `log` term credits the service that EMITTED the error lines. On a network fault between a caller and its
callee, the caller is the emitter (connection refused, timeout, broken response) while the callee's inbound
edge carries the case's strongest latency evidence. The term moves the caller's log-share credit to the callee
the latency channel names:

```
  for each v with logScore(v) > 0 and latencyShare(v) >= 0.1:
    w = argmax over outbound neighbours w of v (in nodeIds, ties to the smaller id) of latencyShare(w)
    if latencyShare(w) >= 0.9:
      logTransfer(v) -= logScore(v)
      logTransfer(w) += logScore(v)
```

`logTransfer` is a signed term (`finalScore(v) += logTransferWeight × logTransfer(v)`), so the weight sweeps
the fraction of the credit that moves: 0 is the engine default (off), 1 moves all of it. The floors live in
`LOG_TRANSFER_CALLER_LATENCY_FLOOR = 0.1` and `LOG_TRANSFER_CALLEE_LATENCY_FLOOR = 0.9`
(`src/tree/pruning/ranking-signals.ts`). The map is built only when the weight is non-zero, so the engine
default path is byte-identical by construction. FSE'26 CLI: `--log-transfer-weight`
(`DEFAULT_FSE26_LOG_TRANSFER_WEIGHT = 0.75`); `DECLARED_TERMS` now 24.

## Gate-subject freeze (`failedEdge` gate)

The first armed-subset A/B (252 eligible cases) gave **243 / 249 / 252 → 246 / 246 / 251** (+3 / −1): four
Top@1 gains and one loss, `ts3-ts-order-other-service-loss-5ldf2c` (rank 1 → 4). The transfer had moved the
baseline head from the caller `ts-seat-service` (dominant metric `cpu_usage`, direction gate refused) to the
truth `ts-order-other-service` (duration metric + inbound rise above the 300 floor, gate admitted), which
unlocked `failedEdgeWeight = 3` for `ts-seat-service` (callee of a failed interface).

Fix: the direction gate's subject is read from the **pre-transfer** baseline (`failedEdgeWeight: 0,
logTransferWeight: 0`), computed only when a transfer map is present and the direction term is on. The
transfer is an attribution correction between a caller and its callee; it must not act as evidence that
unlocks a differently-calibrated direction term. Re-run on the same 252 cases: **243 / 249 / 252 → 247 / 251 /
252** (+4 / −0, Top@5 +2); `5ldf2c` is back at rank 1 and the 4 gains are kept.

## Offline screen (514 term dump, faithful subset 1 304 / 1 422)

| factor | changed heads | Top@1 gain | Top@1 loss |
| ---: | ---: | ---: | ---: |
| 0.25 | 2 | 1 | 0 |
| 0.50 | 4 | 3 | 0 |
| 0.75 | 5 | 4 | 0 |
| 1.00 | 6 | 4 | 1 |

Gains at 0.75: `ts2-mysql-corrupt-lt5n6d`, `ts3-ts-contacts-service-loss-cdzjg5`,
`ts5-ts-price-service-corrupt-pdk7dj`, `ts5-ts-travel-service-bandwidth-z684lr`. The single loss at 1.00 is
`ts0-ts-travel-plan-service-response-delay-pfwcqk`, and the threshold sweep is flat across
`callerFloor ∈ [0.1, 0.4]` and `calleeFloor ∈ [0.8, 0.95]`. The 252 eligible cases are exactly the
full-panel population where the rule can fire.

## Full-panel readback (`/root/rcabench/an517/full-{off,on}.ndjson`, shipped CLI)

| arm | Top@1 | Top@3 | Top@5 | 500-case subset |
| --- | ---: | ---: | ---: | ---: |
| 515 ship, arm OFF (`--log-transfer-weight 0`) | 1 369 (96.27 %) | 1 391 (97.82 %) | 1 401 (98.52 %) | 475 / 486 / 491 (95.00 / 97.20 / 98.20 %) |
| 515 ship, arm ON (`0.75`) | **1 373 (96.55 %)** | **1 393 (97.96 %)** | **1 403 (98.66 %)** | **478 / 487 / 492 (95.60 / 97.40 / 98.40 %)** |
| delta | **+4 / −0** | **+2 / −0** | **+2 / −0** | **+3 / +1 / +1** |

Arm OFF is **identical on all 1 422 cases** to the 515 ship (0 changes in ranked top 5 and `truthRank`):
the gate-subject freeze and the term-off path are byte-identical by construction. Arm ON differs on 51 cases:
4 Top@1 gains (`ts2-mysql-corrupt-lt5n6d` 2→1, `ts3-ts-contacts-service-loss-cdzjg5` 2→1,
`ts5-ts-price-service-corrupt-pdk7dj` 7→1, `ts5-ts-travel-service-bandwidth-z684lr` 2→1), 2 internal rank
gains (`ts1-ts-route-service-corrupt-5z9zfl` 5→3, `ts3-ts-config-service-corrupt-7r594z` 6→5), and **0
cases whose `truthRank` got worse at any cut**. Residuals drop 53 → 49 (rank-2 18 → 15).

Pre-registered in `docs-repository:PREREGISTRATION_517.md`; all three decision rules hold → the term ships.
Zero tokens.

## Miss-side census (iteration 558)

Register §515. The replay of `log`, `lat` and `logTransfer` from raw logs and raw edges was verified
against the recorded terms on all 1 422 cases (log 1 422 / 1 422, lat 1 422 / 1 422 with 860 credited
cases and 11 746 credits, logTransfer 1 422 / 1 422 with 253 credited cases and 688 credits); the
carrier counts over the 22 published misses reproduce register §510. The term is the largest
head-minus-truth contribution on three misses:

| case                                                | fault                    | head                 | truth              | margin | transferGap | marginWithoutTransfer |
| --------------------------------------------------- | ------------------------ | -------------------- | ------------------ | -----: | ----------: | --------------------: |
| `ts4-ts-seat-service-bandwidth-k2bwt2`              | NetworkBandwidth         | `ts-travel2-service` | `ts-seat-service`  | 2.1829 |      1.5000 |                0.6829 |
| `ts4-ts-seat-service-request-replace-method-9wfmmb` | HTTPRequestReplaceMethod | `ts-travel2-service` | `ts-seat-service`  | 2.3198 |      1.5000 |                0.8198 |
| `ts4-ts-station-service-bandwidth-nfljv5`           | NetworkBandwidth         | `ts-travel-service`  | `ts-basic-service` | 1.6874 |      1.5000 |                0.1874 |

In all three the head is an ancestor of the truth and receives two full log shares (from
`ts-route-plan-service` and `ts-travel-plan-service`, each amount 1.0000) because both reporters pass
the caller latency floor and see the head as their outbound latency argmax at callee share 1.0000.
The truth carries no log share and no admitted latency share (except `ts-basic-service` at 0.5674 in
`nfljv5`). Deleting the term alone hands the lead to a reporter rather than the truth, so the term is
load-bearing and the miss-side question is reallocation, not removal.

## Reallocation screen (iteration 559)

Register §516. Eight pre-registered reallocation arms over the transfer origins, scored on the
1 422-case panel after a full replay check on the 253 credited cases (`logTransfer replay verified on
253 credited cases (1422 total)`; replayed slope equals recorded slope to 1e-6 and the origin set
reproduces it). Published baseline 1 400 / 1 409 / 1 416; weight-0 re-sort 1 357 / 1 408 / 1 415.

| arm | reach | top1 | top3 | top5 | + / − | net | halves net (0 / 1) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `capMax` | 121 | 1 395 | 1 409 | 1 416 | +0 / −5 | −5 | −1 / −4 |
| `split` | 121 | 1 396 | 1 409 | 1 416 | +0 / −4 | −4 | −1 / −3 |
| `descent:base` | 91 | 1 365 | 1 396 | 1 410 | +1 / −36 | −35 | −14 / −21 |
| `descent:self` | 91 | 1 364 | 1 395 | 1 410 | +1 / −37 | −36 | −15 / −21 |
| `descent:lat` | 91 | 1 376 | 1 401 | 1 410 | +0 / −24 | −24 | −8 / −16 |
| `measuredEdge:measured` | 73 | 1 386 | 1 407 | 1 416 | +0 / −14 | −14 | −7 / −7 |
| `measuredEdge:risen` | 80 | 1 386 | 1 407 | 1 416 | +0 / −14 | −14 | −7 / −7 |
| `measuredArgmax` | 86 | 1 384 | 1 408 | 1 416 | +0 / −16 | −16 | −7 / −9 |

The account is closed: no reallocation rule wins on the published order, and the global term-off
counterfactual (re-sort by the recorded score without `logTransfer`) reads 1 300 / 1 396 / 1 407.
The term is load-bearing where its receiver is not the anomaly leader; the axis is refused and closed
(register §516). Engine digest `95dee7f767b7` unchanged.
