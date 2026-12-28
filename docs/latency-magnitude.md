# The latency-magnitude term — `latencyMagnitudeWeight` (measured 719/735, enrolment declined)

Author: Lambertyan · Status: implemented and measured, ships OFF at weight 0 pending a blind readback · Owner of
the `--latency-magnitude-weight` / `latencyMagnitudeWeight` knob

## 1. What the term measures

A candidate's own `latency-90` post-injection level rise, read as a **magnitude** rather than a share:

```
finalScore(v) += latencyMagnitudeWeight × ln(min(max(rise90(v), 1), 100))
```

where `rise90(v)` is the `latency-90` channel's post-injection median over its pre-injection median across the
injection boundary — the same statistic (`channelLevelRise`) the topological deduction's channel precedence reads,
with the same sample floor (`DEFAULT_CHANNEL_RISE_MIN_SAMPLES = 3`) and the same refusals. A service whose
`latency-90` cannot be measured is ABSENT from the map (contributes zero on the sparse-map rule); a measured fall
(`rise90 <= 1`) contributes exactly zero.

## 2. Why the term exists

Every other ratio term answers "how far did this node move against its own baseline" or "how much of the case does
it own". `selfAnomalyLog1p` is compressed through a case-wide normalisation, so a 60× tail-latency rise and a 1.5×
rise can land on nearly the same value once the case's largest anomaly is factored out; the `rise` term is a
direction gate, not an amplitude. On the golden 735 the missing amplitude is visible in the 22 misses remaining
after the corroborated-callee arm: the truth's `latency-90` level rise exceeds the reported head's in 15 of 22.

## 3. Implementation

| Item | Value |
|---|---|
| Source | `src/tree/causal/latency-magnitude.ts` |
| Engine option | `TreePrunerOptions.latencyMagnitudeWeight` (default `DEFAULT_LATENCY_MAGNITUDE_WEIGHT = 0`) |
| Ranking term | `latencyMagnitude` (appended last in the term breakdown, before the label prior, so every published breakdown's order is unchanged) |
| Channel | `latency-90` |
| Cap | `LATENCY_MAGNITUDE_CAP = 100` |
| Map build | only when the weight is non-zero (zero-cost when OFF) |
| CLI | `--latency-magnitude-weight` (both runners); conditional on the configuration line: omitted at 0, printed when armed |
| Dispatch | accepted by both parsers, reachable from neither workflow (25-input ceiling); travels as `latencyMagnitudeWeight=<value>` on the line when armed |
| Tests | 18 unit tests, `latency-magnitude.ts` 100 / 100 / 100 / 100 (statements / branches / functions / lines) |

The term is a **golden-corpus-channel** operator: the `latency-90` label is RCAEval's. The FSE'26 panel's metrics
are containers/HTTP labels (`container.*`, `http.*`) and Cloud-OpsBench's CSV columns are `<service>-<metric>`
(`…-p50latency`), so on both other panels the map is empty by construction and the term is inert.

## 4. Offline screen and its disclosure

The screen was computed from the an543 per-case terms dump (`/root/rcabench/an544/rises.py` →
`rises.json`), re-scoring candidate `score + w·magnitude` on the 726 cases whose reported head was the argmax.
`w = 0.2`, cap `= 100` was the largest net point on the grid (relative to the an543 baseline of 713):

| w (cap 100) | gains | losses | net |
| ---: | ---: | ---: | ---: |
| 0.10 | 2 | 1 | +1 |
| 0.15 | 5 | 1 | +4 |
| **0.20** | **7** | **1** | **+6** |
| 0.25 | 7 | 2 | +5 |
| 0.30 | 8 | 4 | +4 |
| 0.40 | 8 | 6 | +2 |

**The weight and the cap are fitted on the evaluated corpus.** This is disclosed here and in the 544
pre-registration: by the admission rule iteration 543 established ("enrolled iff the numeric gate clears **and**
the parameter is not fitted on the evaluated corpus"), the arm is **declined** whatever the engine readback says.
No other local panel carries a `latency-90` channel, so a blind confirmation needs a held-out split or a new
panel.

## 5. Engine readback (735 cases, `--latency-magnitude-weight 0.2`, shipped default otherwise)

| cell | shipped 711 anchor | armed at 0.2 |
|---|---:|---:|
| RE1 OnlineBoutique | 116 | **117** |
| RE1 SockShop | 121 | 121 |
| RE1 TrainTicket | 123 | **124** |
| RE2 OnlineBoutique | 89 | 89 |
| RE2 SockShop | 88 | **89** |
| RE2 TrainTicket | 84 | **89** |
| RE3 (30 / 30 / 30) | 90 | 90 |
| **total** | **711 / 735 = 96.73 %** | **719 / 735 = 97.82 %** |

Against the shipped anchor this is **+9 gains, −1 loss, net +8**; no cell is down and RE3 is untouched. Against
the declined Arm A baseline (713) it is +8 gains, −2 losses, net +6, because the two arms both repair
`re1ob_productcatalogservice_loss_1` differently.

The one loss `re1ob_currencyservice_loss_1` (truth `currencyservice` rank 1 → 2) is the same case the 0.2 screen
predicted: `checkoutservice` carries magnitude 1.751 while the truth's is 0.597, and the 0.2 weight moves checkout
above it (final scores 1.002 vs 0.804). The nine gains are all cases where the truth's own tail-latency rise
exceeds the winner's; the largest are `re1ob_productcatalogservice_disk_5` (+0.465), `re1ob_currencyservice_loss_5`
(+0.193), `re1tt_ts-route-service_loss_3` (+0.722), `re2ss_user_loss_2` (+0.889) and the three
`re2tt_ts-order-service_loss_1/2/3` (+0.369 / +0.423 / +0.437).

| flips (truth magnitude) | case | base pred → armed pred |
|---|---|---|
| gain 0.193 | `re1ob_currencyservice_loss_5` | recommendationservice → currencyservice |
| gain 0.465 | `re1ob_productcatalogservice_disk_5` | recommendationservice → productcatalogservice |
| gain 0.722 | `re1tt_ts-route-service_loss_3` | ts-travel-service → ts-route-service |
| gain 0.889 | `re2ss_user_loss_2` | front-end → user |
| gain 0.103 | `re2tt_ts-auth-service_delay_3` | ts-route-service → ts-auth-service |
| gain 0.057 | `re2tt_ts-auth-service_loss_3` | ts-order-service → ts-auth-service |
| gain 0.369 | `re2tt_ts-order-service_loss_1` | ts-route-service → ts-order-service |
| gain 0.423 | `re2tt_ts-order-service_loss_2` | ts-route-service → ts-order-service |
| gain 0.437 | `re2tt_ts-order-service_loss_3` | ts-train-service → ts-order-service |
| loss 0.119 | `re1ob_currencyservice_loss_1` | currencyservice → checkoutservice |

## 6. Enrolment status

The numeric gate clears (total > 711, no cell down, RE3 90/90, no unexplained regression), but the weight was
selected in-sample on these 735 cases. `DEFAULT_LATENCY_MAGNITUDE_WEIGHT` therefore stays **0**; the digest
`b5c27da508cf`, the anchored nine cells and the 711/735 published number are unchanged, and the knob stays
dispatchable on the local runner (`--latency-magnitude-weight 0.2`) for a later blind measurement.
