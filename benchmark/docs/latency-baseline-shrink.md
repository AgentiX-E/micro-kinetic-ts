# The latency credit's BASELINE SHRINK — verdict

**Outcome.** From iteration 509 the FSE'26 runner declares a baseline-shrink pseudocount of **3 ms** for the
per-edge latency term. When the shrink is positive an admitted edge's CREDITED rise is
`(post + s) / (pre + s)` instead of `post / pre`, while the floor mask (`minRise`) still reads the **raw**
rise. The engine default stays `0` (off) because the golden RCAEval anchor reads the engine's options and
every published cell was measured without the shrink.

- 1 422-case FSE'26 panel (profile `d13793d135e3900e`, gate `either`, mirror licence):
  **1 318 (92.69 %) → 1 318 (92.69 %)** Top@1 (`0 / 0`), Top@3 **1 360 → 1 361** (`+1 / 0`),
  Top@5 **1 374 → 1 374** (`0 / 0`). Zero losses at every reported cut.
- Gain: the Top@3 departure of `czfh8c` (NetworkPartition, `4 -> 3`); no case leaves a reported cut.
- Larger pseudocounts gain Top@1 but each loses a Top@3 truth (`d56qn8`) or a Top@1 (`5ldf2c`), so they are
  rejected below.
- Zero model calls.

## 1. Mechanism

A latency champion is decided by the largest inbound rise. When `preMeanMs` is a handful of milliseconds a
small absolute delay is turned into a tens-of-times ratio: the residual failures in the 508 readback have a
champion baseline with median **6.7 ms** (q25 5.1 ms), against **25.7 ms** (q25 7.8 ms) for the 1 318 correct
cases. `ts-ui-dashboard` alone supplies 60 of the 104 residual champions, 15 of them at rank 2, and cases such
as `ts-ts-ui-dashboard-request-delay-wcm5qd` (loadgenerator -> ui `79 -> 839.5 ms`, a second external edge
`5.6 -> 120.7 ms`) win on the second edge's 21x ratio over a 5.6 ms baseline.

The shrink is an additive smoothing toward 1, not a floor:

```
rise'(s) = (post + s) / (pre + s)               when s > 0
rise'(s) = post / pre                           when s = 0   (the engine default)
```

- The **credit** (log-compressed magnitude, max-normalised share and the 508 convex shape) is computed from
  `rise'(s)`. A 21x ratio over a 5.6 ms baseline becomes `(120.7 + 3) / (5.6 + 3) = 14.4x`; a 1 000 ms
  baseline barely moves.
- The **floor mask** (`admitsLatencyEdge` and the `value > 1 && value < minRise` drop) reads the raw rise.
  The shrink discounts a small-baseline edge's credit but can never remove an edge the calibrated floor
  admitted, and never adds one: the candidate pool is unchanged, its ordering is not.
- The shrink is scoped to the **credit term** only. The raw per-callee map the failed-edge gate reads
  (`computeEdgeLatencyByCallee`) stays raw: that gate decides whether a failed interface may act, and it
  must read the measurement rather than a smoothed estimate. A prototype that placed the shrink inside the
  shared aggregation changed that gate too and gained one extra Top@5 case (`7r594z`) at the cost of
  altering failed-edge decisions; the shipped change does not.
- At `s = 0` the term is byte-for-byte the 508 arithmetic (`rawRise` is not even aggregated).

Exported constants (`src/tree/index.ts`): `DEFAULT_LAT_BASELINE_SHRINK_MS = 0`. Option:
`TreePrunerOptions.latBaselineShrinkMs` (engine default `0`), forwarded to
`computeEdgeLatencyScores(edges, nodeIds, minRise, shape, baselineShrinkMs)`. Runner:
`--lat-baseline-shrink <ms>` (`DEFAULT_FSE26_LAT_BASELINE_SHRINK_MS = 3`), reported on every artifact as
`latBaselineShrinkMs`.

## 2. Measurements — every arm, same panel and profile

Baseline is the 508 default (1 318 / 1 360 / 1 374). All rows are full 1 422-case readbacks, no sampling.

### Formal arms (the shipped CLI, shrink scoped to the credit)

| arm         | s (ms) |     Top@1 |     Top@3 |     Top@5 | Top@1     | Top@3      | Top@5     | verdict                     |
| ----------- | -----: | --------: | --------: | --------: | --------- | ---------- | --------- | --------------------------- |
| **shipped** |  **3** | **1 318** | **1 361** | **1 374** | **0 / 0** | **+1 / 0** | **0 / 0** | **accept**                  |
| raw gate    |      4 |     1 318 |     1 360 |     1 374 | 0 / 0     | +1 / −1    | 0 / 0     | reject (`d56qn8` Top@3)     |
| raw gate    |      5 |     1 320 |     1 360 |     1 375 | +2 / 0    | +1 / −1    | +1 / 0    | reject (`d56qn8` Top@3)     |
| raw gate    |      6 |     1 321 |     1 360 |     1 375 | +3 / 0    | +1 / −1    | +1 / 0    | reject (`d56qn8` Top@3)     |
| raw gate    |      7 |     1 320 |     1 360 |     1 375 | +3 / −1   | +1 / −1    | +1 / 0    | reject (`5ldf2c` Top@1)     |
| raw gate    |     10 |     1 322 |     1 361 |     1 375 | +5 / −1   | +2 / −1    | +1 / 0    | reject (`5ldf2c`, `d56qn8`) |

`s = 3` is the only formal arm with a gain at a reported cut and no loss at any. The `s = 5/6` Top@1 gains
are `m4gbzn`, `cm5wdn` and `kqnvn7`; `s = 10` adds `wcm5qd` and `rtqqjj`. Every one of them is smaller than
the clean `s = 3` point under the panel rule that rejects a regression at any reported cut.

### Screen arms (a prototype that also shrank the failed-edge gate)

These were measured before the mechanism was scoped, with the shrink inside the shared aggregation (so the
failed-edge gate read the smoothed rise too). They are recorded for the rejected axes, not as the shipped
arithmetic. `shrunken` reads the shrunken rise in the floor mask; `raw denominator` / `min denominator`
replace the max-normalisation denominator by the raw-rise maximum or the minimum admitted rise.

| arm             |    s (ms) | mask gate | Top@1 | Top@3 |                 Top@5 | Top@1 +/− | verdict |
| --------------- | --------: | --------- | ----: | ----: | --------------------: | --------- | ------- |
| shrink only     |         5 | shrunken  | 1 319 | 1 364 |                 1 378 | +4 / −3   | reject  |
| shrink only     |        15 | shrunken  | 1 315 | 1 363 |                 1 374 | +5 / −8   | reject  |
| shrink only     |        30 | shrunken  | 1 310 | 1 362 |                 1 372 | +3 / −11  | reject  |
| shrink only     |        60 | shrunken  | 1 299 | 1 356 |                 1 365 | +2 / −21  | reject  |
| raw gate        |         8 | raw       | 1 321 | 1 360 |                 1 376 | +4 / −1   | reject  |
| raw gate        |        12 | raw       | 1 321 | 1 361 |                 1 375 | +5 / −2   | reject  |
| raw denominator | 5 / 6 / 8 | raw       | 1 318 | 1 361 | 1 374 / 1 374 / 1 373 | +1 / −1   | reject  |
| raw denominator |        10 | raw       | 1 316 | 1 361 |                 1 374 | +1 / −3   | reject  |
| min denominator | 5 / 6 / 8 | raw       | 1 318 | 1 360 |                 1 375 | 0 / 0     | no gain |
| min denominator |        10 | raw       | 1 317 | 1 360 |                 1 375 | 0 / −1    | reject  |

## 3. What the rejections say

- **Shrinking inside the floor mask** (`shrunken`): it can drop admitted edges whose raw rise clears the
  calibrated floor once the pseudocount compresses it. That accounts for `sh5`'s three Top@1 losses
  (`vgbncm`, `zd6lz6`, `w85jx2`) and grows without bound: `sh60` loses 21 Top@1 cases. The mask is an
  admission decision on the raw instrument; only the credit is a smoothed estimate.
- **`s >= 4`**: the extra Top@1 gains arrive (`m4gbzn` and `cm5wdn` at 5, plus `kqnvn7` at 6) but exactly
  when the compressed denominator makes `ts-order-service`'s share exceed `d56qn8`'s (a Top@3 truth), that
  case is demoted `3 -> 4`. From `s = 7` `5ldf2c` (a Top@1 truth) is demoted too. No larger `s` is clean.
- **Raw denominator (`rn`)**: replacing the max-normalisation denominator by the raw-rise maximum loses
  `5ldf2c` and buys no Top@1 beyond `cm5wdn`: reject.
- **Minimum denominator (`rm`)**: no Top@1 gain at any `s`, one loss at 10: reject.

## 4. Scope of the change

- `src/tree/pruning/ranking-signals.ts`: `aggregateInboundLatency` gains the `baselineShrinkMs` argument;
  `computeEdgeLatencyScores` gains the fifth parameter (default `0`), aggregates the raw rise only when the
  shrink is positive and gates the floor mask on it; `DEFAULT_LAT_BASELINE_SHRINK_MS = 0` exported.
- `src/tree/pruning/pruner.ts`: `latBaselineShrinkMs?: number` option (engine default `0`), forwarded.
- `src/tree/index.ts`: export `DEFAULT_LAT_BASELINE_SHRINK_MS`.
- `benchmarks/src/fse26-cli.ts`: `DEFAULT_FSE26_LAT_BASELINE_SHRINK_MS = 3`, `--lat-baseline-shrink`
  (finite, non-negative; anything else falls back to 3); forwarded through `fse26-engine-options.ts`,
  recorded by `fse26-run-config.ts`, printed by `fse26-report.ts`, exempted for the engine runners in
  `reported-config.ts` (they read the engine default).
- `src/optimize/integration.ts`: held-field rationale for the new option.
- Workflow: `lat_baseline_shrink` inside the packed `ranking_knobs` input.
- Tests: `ranking-signals.test.ts` (+4), `pruner.test.ts` (+1 forwarding + gate), `fse26-cli.test.ts`
  parse/fallback, `fse26-report.test.ts` / `fse26-engine-options.test.ts` fixtures,
  `rcaeval-reported-config.test.ts` exemption list, `ranking-default-owners.test.ts` declared divergence
  (numeric as well as string literals), `dispatch-surface-census.test.ts` knob row and non-derivable option,
  `integration.test.ts` held list.

## 5. Verification

- `pnpm verify` green; contract digest unchanged; coverage all four dimensions ≥ 95 %.
- Full-panel readbacks: `/root/rcabench/an509/final509.ndjson` / `final509.json` (shipped `s = 3`) →
  **1 318 / 1 361 / 1 374**; formal arms `fs4`–`fs10`; screen arms `sh*`, `rg*`, `rn*`, `rm*`.
- Zero LLM/embedding calls.
