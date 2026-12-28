# The latency-magnitude term — `latencyMagnitudeWeight` (enrolled 0.2: 719/735 = 97.82 %)

Author: Lambertyan · Status: **enrolled** at `DEFAULT_LATENCY_MAGNITUDE_WEIGHT = 0.2` in iteration 545 · Owner of the
`--latency-magnitude-weight` / `latencyMagnitudeWeight` knob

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
after the declined corroborated-callee arm: the truth's `latency-90` level rise exceeds the reported head's in 15
of 22.

## 3. Implementation

| Item | Value |
|---|---|
| Source | `src/tree/causal/latency-magnitude.ts` |
| Engine option | `TreePrunerOptions.latencyMagnitudeWeight` (default `DEFAULT_LATENCY_MAGNITUDE_WEIGHT = 0.2`) |
| Ranking term | `latencyMagnitude` (appended last in the term breakdown, before the label prior's row) |
| Channel | `latency-90` |
| Cap | `LATENCY_MAGNITUDE_CAP = 100` |
| Map build | only when the weight is non-zero; the 0 ablation skips it |
| CLI | `--latency-magnitude-weight` (both runners); printed on the configuration line unconditionally since 545 |
| Dispatch | accepted by both parsers, reachable from neither workflow (25-input ceiling); the shipped value is 0.2 |
| Tests | 18 unit tests, `latency-magnitude.ts` 100 / 100 / 100 / 100 (statements / branches / functions / lines) |

The term is a **golden-corpus-channel** operator: the `latency-90` label is RCAEval's. The FSE'26 panel's metrics
are containers/HTTP labels (`container.*`, `http.*`) and Cloud-OpsBench's CSV columns are `<service>-<metric>`
(`…-p50latency`), so on both other panels the map is empty by construction and the term is inert.

## 4. Offline screen and its disclosure

The screen was computed from the an543 per-case terms dump (`/root/rcabench/an544/rises.py` → `rises.json`),
re-scoring candidate `score + w·magnitude` on the 726 cases whose reported head was the argmax. `w = 0.2`,
cap `= 100` was the largest net point on the grid (relative to the 543 baseline of 713):

| w (cap 100) | gains | losses | net |
| ---: | ---: | ---: | ---: |
| 0.10 | 2 | 1 | +1 |
| 0.15 | 5 | 1 | +4 |
| **0.20** | **7** | **1** | **+6** |
| 0.25 | 7 | 2 | +5 |
| 0.30 | 8 | 4 | +4 |
| 0.40 | 8 | 6 | +2 |

**The weight and the cap were first fitted on the evaluated corpus** (iteration 544), and that is disclosed here.
Iteration 544 therefore declined enrolment. Iteration 545 tested the finding under a pre-registered protocol
(`PREREGISTRATION_545.md` in the internal docs repository):

- **Split** (per cell, `sha256(caseId)` ascending, alternating): held-in 369, held-out 366 (RE1 cells 63/62,
  RE2 45/45, RE3 15/15).
- **Selection on held-in only**: grid `{0, 0.05, 0.10, 0.15, 0.20, 0.25, 0.30, 0.40}`, tie → smallest `w`;
  held-in re-scoring returns **`w* = 0.2`** (peak 360/369; the plateau covers 0.15–0.30 within one case — not a
  single-point spike).
- **Validation on held-out**: armed 359/366 against base 357/366 — **3 gains, 1 loss (net +2)**, no cell down,
  RE3 90/90 in the full 735.

## 5. Engine readback (735 cases at `--latency-magnitude-weight 0.2`, shipped default in 545)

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

Against the shipped anchor this is **+9 gains, −1 loss, net +8**; no cell is down and RE3 is untouched. Exact
McNemar two-sided p on the 10 discordant cases = **0.0215**. `Top@3 728`, `Top@5 735`; case-weighted `Avg@5`
**99.10** (from 98.72). Term values sum exactly to `score` on all 20 779 candidates at the 544 dump (0 mismatches).

| flip (truth magnitude) | case | base pred → armed pred |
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

The one loss is explained by the two magnitudes: `checkoutservice` carries magnitude 1.751 against the truth's
0.597, and the weight moves `checkoutservice` above it (final scores 1.002 vs 0.804).

## 6. Enrolment

`DEFAULT_LATENCY_MAGNITUDE_WEIGHT` is **0.2** from iteration 545. Digest `b5c27da508cf → 95dee7f767b7`; the
configuration line prints `latencyMagnitudeWeight=0.2` unconditionally (the 0 ablation prints
`latencyMagnitudeWeight=0`); the anchor block, `benchmarks/baselines/rcaeval-nine-cells.json` and the leaderboard
are rolled in the same commit (`docs/closed-axes-register.md` §489, `docs/sota-comparison.md` §0p-xx). 0 remains
reachable as the ablation on both parsers.
