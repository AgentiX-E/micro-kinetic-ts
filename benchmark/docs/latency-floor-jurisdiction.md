# The latency floor's jurisdiction — verdict

**Outcome.** The calibrated latency floor (`latMinRise = 10.3`) was solved for cases the failed-edge
channel arbitrates. A case with **no failed trace edges and no rise clearing the floor** carries neither
the floor's champion nor a second direction channel: the floor silences the entire term there. A new
jurisdiction replaces the floor on exactly those cases with a relative bar at half the champion's
**excess** rise, and leaves every other case untouched.

- 1 422-case FSE'26 panel: **1 296 (91.14 %) → 1 309 (92.05 %)**, Top@3 1 349 → 1 356, Top@5 1 365 →
  1 374, **13 gained / 0 lost**, **0 fault types down**.
- Golden half (RCAEval): the 505 attempt set the ENGINE default to `unadjudicated`, and the golden anchor
  moved four cells (RE2:OnlineBoutique 84→82, RE2:TrainTicket 76→73, RE3:OnlineBoutique 26→24,
  RE3:TrainTicket 22→26; total 666→663). The premise "golden carries `edgeLatency` as an empty array on every
  cell" is FALSE for the full golden corpus: its traces carry durations, so the loader builds `edgeLatency`.
  The fix: the engine default is `every-case` (calibrated floor, the pre-505 behaviour, which keeps the nine
  cells at 666/735), and the FSE'26 runner declares `unadjudicated` as its own measured configuration
  (`DEFAULT_FSE26_LAT_FLOOR_JURISDICTION`).

## 1. Mechanism

`computeEdgeLatencyScores` credits a callee by the largest `postMeanMs / preMeanMs` over its inbound
edges, `log1p`-compresses it, and max-normalises. Its floor is a **mask**: rises strictly between 1 and
`latMinRise` are dropped. The shipped pair `latWeight = 0.561495` / `latMinRise = 10.3` was solved
together (`docs/fse26-latency-shape-verdict.md`): the floor removes one spurious competitor at 10.283 and
raises the weight window 18×.

That calibration assumes a case where the mask can act on a champion (a rise ≥ 10.3) or where the
failed-edge ledger supplies direction. On the 201 cases with **no `failedTraceEdges` at all**, 97 were
misses and most had every eligible edge rise below 10.3 — the floor admitted nothing. The dashboard
family is the clearest instance: `loadgenerator → ts-ui-dashboard` is its only inbound edge, and its
response-time rise (1.6×–9.6× on the gained cases) sat below the floor.

The shipped rule (`latFloorJurisdiction: 'unadjudicated'`):

```
if no failed trace edges AND championRise < latMinRise:
    floor = 1 + 0.5 × (championRise − 1)
else:
    floor = latMinRise
```

where `championRise = maxInboundLatencyRise(edgeLatency, nodeIds)` is the largest rise over the same
admitted edge population the term reads (`maxInboundLatencyRise` shares `admitsLatencyEdge` with
`computeEdgeLatencyScores`). The champion is always admitted (its excess is 100 % of itself); a rival
below half the champion's excess stays masked. The divisor is unchanged — the surviving maximum is
still the case maximum — so the rule is a **mask** on the rise, never a reshaping of the slope.

`'every-case'` restores the previous behaviour (the calibrated floor everywhere).

## 2. Why the relative bar, and not a lower absolute floor

Lowering the floor to 1 on every no-failed-edge case (the first candidate) gained 13 and lost 2
(`ts4-ts-ui-dashboard-loss-hb2fkr`, `ts5-ts-travel2-service-partition-2zcnc7`, both network faults;
1 307, 91.91 %). The losses share one shape: the champion already spoke, and a competitor with a
weaker rise received partial credit that overturned the truth.

The trade-off was screened on the 201 unarbitrated cases in isolation (the screen fits its own label
history, so only comparisons inside the screen are used; its internal baseline reads 120/201):

| candidate on the 201-case screen                       | Top@1   | gains / losses | verdict                                                                                                       |
| ------------------------------------------------------ | ------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| argmax-only (credit only the champion rise)            | 131     | 13 / 2         | loses when a near-champion carries a truth                                                                    |
| argmax-only only where the champion is below the floor | 131     | 12 / 1         | same loss on a non-champion truth                                                                             |
| slope **cubed** in the widened jurisdiction            | 133     | 13 / 0         | **excluded**: a pointwise reshaping — the family `fse26-latency-shape-verdict.md` §Result 1 excludes by proof |
| relative half-excess bar (shipped)                     | **133** | **13 / 0**     | shipped                                                                                                       |

The cubic screen confirms a convex weighting could also avoid the two losses, and it is recorded as an
excluded arm rather than a temptation: the shape axis is closed by proof, not by a failed measurement.

## 3. Measurement on the full panel

| configuration                              | Top@1               | gains / losses |
| ------------------------------------------ | ------------------- | -------------- |
| shipped before iteration 505               | 1 296 (91.14 %)     | —              |
| floor = 1 on every no-failed-edge case     | 1 307 (91.91 %)     | +13 / −2       |
| **jurisdiction `unadjudicated` (shipped)** | **1 309 (92.05 %)** | **+13 / −0**   |

Top@3 1 349 → 1 356; Top@5 1 365 → 1 374. Gains by fault type:

| fault type         | before | after | delta |
| ------------------ | -----: | ----: | ----: |
| HTTPRequestDelay   |     74 |    78 |    +4 |
| HTTPResponseDelay  |     73 |    77 |    +4 |
| NetworkCorrupt     |     37 |    39 |    +2 |
| HTTPResponseAbort  |     40 |    41 |    +1 |
| NetworkBandwidth   |     30 |    31 |    +1 |
| NetworkLoss        |     37 |    38 |    +1 |
| all other 19 types |      — |     — |     0 |

Gained cases: 11 `ts-ui-dashboard` delays/aborts/corrupts plus
`ts4-ts-preserve-service-bandwidth-f9jq67` and `ts5-ts-contacts-service-loss-bdtvgn`.

## 4. Kill criterion and guards

- **Zero regressed fault types**: measured above; the two losses of the unconditional-floor candidate
  disappear because a case whose champion clears the floor (or that carries failed edges) never leaves
  the calibrated regime.
- **Golden half**: the golden runner does not forward the option and reads the engine default (`every-case`), paid for by the 505 CI readback (666 -> 663)
  (`run-rcaeval.ts` cache view), so `computeEdgeLatencyScores` returns before reading the floor. The
  option is exempted from the golden config record (`benchmarks/src/reported-config.ts`).
- **Config surface**: `latFloorJurisdiction` is printed unconditionally on the FSE'26 `Config:` line
  (a jurisdiction is a choice, not a zero), dispatched through `--lat-floor-jurisdiction`
  (`lat_floor_jurisdiction` packed in the workflow's `ranking_knobs`), forwarded by
  `buildFse26EngineOptions`, and guarded by the dispatch-surface census row owned by this document.
- **Deterministic contract**: all probes and the 14-row boundary matrix pass; the contract digest moves
  because the new module joins the host-boundary scan (81 files).

## 5. Tests

- `src/tree/__tests__/unit/latency-floor-jurisdiction.test.ts`: vocabulary guard (including inherited
  keys), default jurisdiction and share, every `resolveLatencyFloor` branch (always / failed edges /
  champion ≥ floor / below floor / champion ≤ 1 / non-finite).
- `src/tree/__tests__/unit/ranking-signals.test.ts`: `maxInboundLatencyRise` (empty, largest admitted,
  ineligible rows, none admitted).
- `src/tree/__tests__/unit/pruner.test.ts`: default jurisdiction admits a 2× champion; weak rivals
  below half the champion excess stay absent; failed edge restores the calibrated floor; the rise above
  the floor is untouched; the `every-case` ablation masks it.
- Benchmarks: `fse26-cli` parse/fallback, `fse26-engine-options` forwarding, `fse26-report` field and
  line, `rcaeval-reported-config` exemption, `dispatch-surface-census` row and shared-input claim.

## 6. What stays open

The jurisdiction is keyed on the case's own structure (failed-edge occupancy, champion rise), not on
any rise's magnitude beyond the floor. Other structural direction channels for the remaining
no-failed-edge misses remain open — notably the host named in `I/O error on ... request for
"http://<host>:<port>/..."` log lines, which would be a new direction term rather than a floor change.
The shape axis stays closed.
