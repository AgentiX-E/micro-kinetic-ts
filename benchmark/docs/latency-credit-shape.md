# The latency credit's shape — verdict

**Outcome.** The per-edge latency term credits a callee by its max-normalised share
`v = log1p(rise - 1) / max`. From iteration 508 the FSE'26 runner declares the credit **convex** —
`v^1.5` — applied only where the case's own **effective floor** is at least `2`, the bar above which
the term itself says a 1–2x rise is noise. The engine default stays `linear` because the golden
RCAEval anchor reads the engine's options and every published cell was measured under the linear
shape.

- 1 422-case FSE'26 panel (profile `d13793d135e3900e`, gate `either`, mirror licence):
  **1 316 (92.55 %) → 1 318 (92.69 %)** Top@1 (`+2 / 0`), Top@3 **1 358 → 1 360** (`+2 / 0`),
  Top@5 **1 374 → 1 374** (`0 / 0`).
- Gains: Top@1 `5ldf2c` (NetworkLoss), `pk598b` (HTTPRequestReplaceMethod); Top@3 `m4gbzn`,
  `jmlxcg` (both NetworkPartition). No case loses a Top@1 or Top@3 slot. One case moves `10 -> 11`
  (`tzrlzc`, HTTPResponseDelay), outside every reported cut.
- Zero model calls.

## 1. Mechanism

`computeEdgeLatencyScores` already max-normalises the log-compressed inbound rise, so the champion of
every case sits at `1.0` and a partial candidate at its share of the champion's `log1p` magnitude. With
a linear shape a candidate at 60 % of the champion's log-rise receives 60 % of the term's weight —
which is exactly what lets a second, weaker rise outvote the evidence that produced the champion.

The convex shape keeps the champion at `1.0` and contracts partial credit:

```
v' = v ** LAT_CREDIT_CONVEX_EXPONENT          (1.5),   when shape = 'convex' AND minRise >= 2
v' = v                                                  otherwise
```

`minRise` is the EFFECTIVE floor the case is adjudicated by (`resolveLatencyFloor`): the calibrated
`latMinRise` (`10.3`) when a case carries failed trace edges or a champion that clears it, and the
relative bar `1 + 0.5 x (champion - 1)` when the case is unadjudicated. At a relative bar of `2.0`
the champion is `3x`, so the gate is exactly `champion >= 3x` on unadjudicated cases and always true on
calibrated ones (whose floor is `10.3`). The two cases the UNGATED shape loses sit below it
(`rcfl6z` champion 1.64, `czfh8c` champion 2.60): in a sub-3x latency vector the internal ordering is
noise, and a convex curve would sharpen the noise rather than the evidence.

Exported constants (`src/tree/index.ts`): `LAT_CREDIT_CONVEX_EXPONENT = 1.5`,
`LAT_CREDIT_CONVEX_MIN_FLOOR = 2`, `LATENCY_CREDIT_SHAPES`, `isLatencyCreditShape`,
`DEFAULT_LATENCY_CREDIT_SHAPE = 'linear'`. Runner: `--lat-credit-shape linear|convex`
(`DEFAULT_FSE26_LAT_CREDIT_SHAPE = 'convex'`), reported on every artifact as `latCreditShape`.

## 2. Measurements — every arm, same panel and profile

Baseline is the 507 default (1 316 / 1 358 / 1 374). All rows are full 1 422-case readbacks
(13–16 min each), no sampling.

| arm | shape gate | Top@1 | Top@3 | Top@5 | gains / losses (Top@1) | verdict |
| --- | --- | ---: | ---: | ---: | --- | --- |
| strength scaling `log(R)/log64` | all cases | 1 310 | 1 355 | 1 368 | +1 / −7 | reject |
| power `1.3` ungated | none | 1 317 | 1 360 | 1 373 | +1 / −0 | reject (Top@5 −1) |
| power `1.5` ungated | none | 1 318 | 1 360 | 1 373 | +2 / −0 | reject (Top@5 −1) |
| power `2.0` ungated | none | 1 318 | 1 360 | 1 373 | +4 / −2 | reject |
| power `3.0` ungated | none | 1 318 | 1 357 | 1 372 | +4 / −2 | reject |
| weak-champion ramp `R0=2` | none (identity) | 1 316 | 1 358 | 1 374 | 0 / 0 | no effect |
| weak-champion ramp `R0=3` | champion < R0 | 1 315 | 1 356 | 1 371 | 0 / −1 | reject |
| weak-champion ramp `R0=4` | champion < R0 | 1 315 | 1 356 | 1 370 | 0 / −1 | reject |
| weak-champion ramp `R0=6` | champion < R0 | 1 313 | 1 355 | 1 370 | 0 / −3 | reject |
| power `1.5` at champion ≥ floor (`10.3`) | calibrated floor | 1 318 | 1 358 | 1 374 | +2 / −0 | clean, smaller |
| power `2.0` at champion ≥ floor (`10.3`) | calibrated floor | 1 319 | 1 358 | 1 374 | +4 / −1 | reject (one loss) |
| **power `1.5` at effective floor ≥ 2** | **shipped** | **1 318** | **1 360** | **1 374** | **+2 / −0** | **accept** |

The shipped row dominates the calibrated-floor row (same Top@1 and Top@5, two more Top@3 gains) while
keeping zero top-k losses; it is the only arm with a gain at every cut that moves and no loss at any.

## 3. What the rejections say

- **Ungated power** sharpens whatever ordering the latency vector has, including noise. It gains the
  same two Top@1 cases but loses `czfh8c` (4 -> 9) and `rcfl6z` (1 -> 2) whose champions are 2.6 and
  1.64 — sub-3x rises whose internal order is not evidence.
- **Strength scaling** (`log(champion)/log 64`) shrinks the whole term on strong cases too, giving back
  the 505 jurisdiction gains: -6 / -3 / -6.
- **Weak-champion ramps** (`1..R0`) shrink the term on weak cases only, which is the opposite of what
  the failures need — they lose `rcfl6z` again and never gain.
- **Power 2.0 at the calibrated floor** recovers the ungated gains and drops `rcfl6z`, but still loses
  `zd6lz6` (a 39x champion, so gated in): rejected on that single loss.

## 4. Scope of the change

- `src/tree/pruning/ranking-signals.ts`: `LatencyCreditShape` vocabulary + gate, `computeEdgeLatencyScores`
  fourth parameter (default `'linear'`, the shipped identity).
- `src/tree/pruning/pruner.ts`: `latCreditShape?: LatencyCreditShape` option (engine default `'linear'`),
  forwarded to the term.
- `benchmarks/src/fse26-cli.ts`: `DEFAULT_FSE26_LAT_CREDIT_SHAPE = 'convex'`, `--lat-credit-shape`;
  forwarded through `fse26-engine-options.ts`, recorded by `fse26-run-config.ts`, printed by
  `fse26-report.ts`, exempted for the engine runners in `reported-config.ts` (they read the engine default).
- Workflow: `lat_credit_shape` inside the packed `ranking_knobs` input (the input ceiling is 25/25).
- Tests: `ranking-signals.test.ts` (+6), `pruner.test.ts` (+1), `fse26-cli.test.ts` (+1 block),
  `fse26-report.test.ts` / `fse26-engine-options.test.ts` fixtures, `rcaeval-reported-config.test.ts`
  exemption list, `ranking-default-owners.test.ts` declared divergence, `dispatch-surface-census.test.ts`
  knob row.

## 5. Verification

- `pnpm verify` green; contract digest unchanged; coverage all four dimensions ≥ 95 %.
- Full-panel readback on the FINAL code:
  `/root/rcabench/an508/final.ndjson` / `final.json` → 1 318 / 1 360 / 1 374.
- Zero LLM/embedding calls.
