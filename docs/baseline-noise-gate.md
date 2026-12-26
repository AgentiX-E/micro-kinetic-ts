# The baseline-noise significance gate — refused

**Status: REFUSED on the pre-registered FSE'26 panel (1 400 → 1 397 Top@1, 3 losses / 0 gains; RE1 +3).**
Pre-registered in `micro-kinetic-ts-docs:PREREGISTRATION_528.md`; readback recorded in
`closed-axes-register.md` §467. No engine change ships: the exploratory probe was reverted
(`git checkout -- src/tree/causal/topology-fault-graph.ts`), no option or default was added.

## 1. The gap the axis addressed

`computeAnomalyFeatures` computes a metric's deviation from `baselineMean` and **the extreme over the
whole window**:

```
  riseRatio = |max − baseline| / baseline        deviation = log₁₀(1 + max(riseRatio, dropRatio))
```

A metric that merely *fluctuates* around its baseline can therefore read as a large rise: the max is a
pre-injection sample as often as a post-injection one. On `re1ss_payment_loss_1`, the winner
`rabbitmq-exporter` carries a decisive `cpu` metric (`dev = 0.497`, `rise = 2.14`, baseline `3.49e-5`)
whose pre-injection mean `4.33e-5` and post-injection mean `3.90e-5` are **lower after the injection**;
the "rise" is the pre-injection sample `1.09e-4` at t = −40 s. The graph's `max` over metrics promotes
that value to the node's whole anomaly. The same shape appears in `re1ss_payment_loss_2` and `_5`
(`queue-master.latency-50`, pre mean `3.22e-4`, post `2.87e-4`) and in `re1ob_currencyservice_loss_2`'s
winner (`productcatalogservice.latency-50`, pre mean `0.0419`, post `0.0649`, MAD-scale `0.0141`,
mean shift 1.63σ).

The engine's existing guards do not test this: the floating-point noise floor is `deviation < 1e-6`, the
transient guard tests a *return shape*, `suppressNearZeroBaselineRise` tests an absolute baseline level
(measured a no-op on 735), and the `pre-injection` baseline anchor re-anchors baseline + extremes but
still does not ask whether the post window's level changed.

## 2. The pre-registered mechanism

For each metric series with `injectTimeMs > 0` and at least 3 samples on each side of the injection
boundary `b` (first index with `timestamp ≥ injectTimeMs`):

```
  pre = values[0..b)        post = values[b..n)
  μ_pre = mean(pre)         μ_post = mean(post)
  m = median(pre),  MAD = median(|v − m| : v ∈ pre)
  σ̂ = 1.4826 · MAD          (fallback mean(|v − μ_pre|) when MAD = 0)
  z = |μ_post − μ_pre| / σ̂   (σ̂ = 0 → significant iff the two means differ)
  keep iff z ≥ Z            else drop the metric with diagnostic label `baseline-noise`
```

`Z = 2.5` was fixed before the FSE readback. The test is a two-sample level shift, not an extreme test:
a post extreme of white noise is naturally ≈ 2.4 MAD-scaled units above the median (measured on
`rabbitmq-exporter.cpu`), so an "either mean or extreme" variant was built, measured (≤ +1 case on RE1)
and discarded before the panel. The robust pre-window scale resists a single pre-injection spike that
would inflate a standard deviation.

## 3. RE1 pre-screen (in-sample, disclosed)

RE1 local 375, TF-IDF semantic, shipped baseline 346 = 92.27 % (OB 114 / SS 119 / TT 113):

| Z | RE1 total | cells OB / SS / TT | movement |
| ---: | ---: | --- | --- |
| 0 (shipped) | 346 | 114 / 119 / 113 | — |
| 1.5 | 348 (+2) | 114 / 121 / 113 | fixes `payment_loss_1`, `payment_loss_5`; `payment_loss_2` moves to rank 2 |
| 2.0 | 348 (+2) | 114 / 121 / 113 | same |
| **2.5** | **349 (+3)** | **114 / 122 / 113** | fixes `payment_loss_1`, `payment_loss_2`, `payment_loss_5` |
| 3.5 | 349 (+3) | 114 / 122 / 113 | also fixes `checkoutservice_loss_3`, **breaks `adservice_loss_3`** |

`2.5` was chosen as the first point reaching the three fixes with zero losses and no cell down. The
pre-registered accept rule required: FSE'26 Top@1 ≥ 1 400, Top@3 ≥ 1 409, Top@5 ≥ 1 416 with no net
loss; RE1 = 349 (OB ≥ 114, SS ≥ 122, TT ≥ 113) with zero baseline-correct cases lost; and the CI
nine-cell anchor to hold after commit.

## 4. FSE'26 readback (the deciding half)

Full panel 1 422 cases, real engine, 34 m 30 s (exploratory env probe, same commit, same configuration
as the shipped 1 400 / 1 409 / 1 416):

| arm | Top@1 | Top@3 | Top@5 | movement |
| --- | ---: | ---: | ---: | --- |
| shipped | 1 400 (98.45 %) | 1 409 (99.09 %) | 1 416 (99.58 %) | — |
| gate, Z = 2.5 | **1 397 (98.24 %)** | **1 408 (99.02 %)** | **1 415 (99.51 %)** | **−3 / −1 / −1**; 10 `truthRank` moves, 0 gains / 3 losses |

Fault types down: `HTTPRequestAbort` 60 → 59 (100.0 → 98.3 %), `HTTPRequestReplaceMethod` 188 → 187
(98.9 → 98.4 %), `HTTPResponseDelay` 89 → 88 (100.0 → 98.9 %).

### 4.1 The three losses, and what the gate actually removed

Sub-corpus run on the three lost cases (`/tmp/fse3`, baseline vs gate, `--diagnose` on the three fault
types) reports **148 `baseline-noise` drops across the three cases** — 49, 50 and 49 per case over 50
services. Rank normalisation makes those removals nonlocal.

| case | fault | truth (rank) | predicted after gate | mechanism |
| --- | --- | --- | --- | --- |
| `ts0-ts-ui-dashboard-response-delay-zd6lz6` | `HTTPResponseDelay` | `ts-ui-dashboard` 1 → 2 | `ts-verification-code-service` | truth's decisive `hubble_http_request_duration_p95` stays (1.744) but its kept channel set falls 17 → 10; its rank-normalised score drops 0.980 → 0.959 while 49 drops across the 50-node graph reshuffle the pool |
| `ts5-ts-travel2-service-request-abort-24j7nn` | `HTTPRequestAbort` | `ts-travel2-service` 1 → 3 | `ts-route-plan-service` | truth's decisive `http.response.error_rate` is **dropped**: pre 25 samples `[0×24, 16.327]`, post 5 `[5.263, 3.333, 2.985, 1.163, 2.778]`; pre median 0, MAD 0 → fallback mean-abs-dev `1.254`, pre mean `0.653`, post mean `3.104`, z = **1.96 < 2.5**; truth anomaly 0.939 → 0.429 |
| `ts7-ts-preserve-service-request-replace-method-lbd5gq` | `HTTPRequestReplaceMethod` | `ts-preserve-service` 1 → 2 | `ts-route-service` | truth's decisive `jvm.system.cpu.utilization` stays (1.319), its score is unchanged at 0.245; after 49 drops the rival is promoted by rank normalisation |

The middle row is the axis's own refutation, not noise: the statistic assumes a **sustained level
shift** in a dense window (the RE1 shape, 361 pre / 361 post). FSE'26's series are sparse (here 25 pre
and **5 post** samples), and the fault signature is an **event burst** — five non-zero samples that then
return to zero. A zero-MAD pre-window with one spike makes the fallback scale `1.254` (the mean absolute deviation: the
single 16.327 excursion contributes once directly and once through the `0.653` mean), so a post mean
`3.104` — 4.8× the pre mean, peak 8× — scores z = 1.96 and is deleted. The same gate
also deletes ~49 series per 50-service case, so even cases that keep the truth's decisive metric lose
through rank normalisation.

## 5. Verdict and what remains

The pre-registered kill rule failed at the first clause: FSE'26 Top@1 fell 1 400 → 1 397. The axis is
**closed**, shipped configuration untouched, and the exploratory patch is archived at
`/root/rcabench/an528/exploratory_patch.diff` (local only, never committed).

What a successor would have to change (recorded so it is not re-proposed as the same test):

1. **Separate sustained shifts from event bursts before testing significance.** A 5-sample burst has a
   large post/p95 ratio and a small mean shift; the statistic must read the *shape* the engine already
   classifies (`hump`, `transient-return`) rather than reuse a level-shift null.
2. **The fallback scale is wrong when MAD = 0.** Mean absolute deviation is dominated by the single
   pre-window spike (`1.254` on a series whose non-zero mass is one sample); a quantile or the max of the
   baseline's non-zero mass would not certify a spike as a distribution.
3. **The pre-window spike is a baseline-estimator defect in its own right.** In `re1ss_payment_loss_1` the
   engine's `max` is a *pre-injection* sample (`1.09e-4` at t = −40 s) that becomes the rise; this belongs
   to the baseline-anchor family (a `whole-file` window reading a pre-fault extreme as the numerator),
   not to a significance gate.
4. **Rank normalisation makes metric removal global.** A gate evaluated per series must be judged on the
   rank-normalised graph (or scoped to the anomaly inside a node's own `max`), not on raw deviations.

Residuals are unchanged: 29 RE1 misses (22 `loss`) and 22 FSE'26 misses. The `loss` family remains open on
the ranking-term surface (dual-family credit, propagation direction, topological deduction scope).
