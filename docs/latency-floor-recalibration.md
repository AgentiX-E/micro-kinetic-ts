# Re-calibrating the latency floor, the relative share and the failed-edge record floor after iteration 509 — verdict

**Outcome.** None of the three re-opened knobs has an admissible weight after the 508 shape and the 509 shrink
changed the arithmetic they were solved under. Every arm is a full 1 422-case FSE'26 readback against the 509
default (1 318 / 1 361 / 1 374) and every arm loses at a reported cut:

- `latMinRise` (`10.3`) swept at `5, 6, 7, 8, 12, 15`: Top@1 `1 315-1 318`, each with at least one Top@1 loss.
- `failedEdgeMinRecords` (`1`) at `2` and `3`: Top@1 `1 235` (`0 / -83`) — the record floor deletes the single
  contributing edge that credits the very candidates the dashboard family depends on.
- `LAT_RELATIVE_FLOOR_SHARE` (`0.5`) at `0.2 / 0.3 / 0.4`: Top@1 `1 318` (`0 / 0`) at every point, Top@3
  `1 362` (`+2 / -1`) and Top@5 `1 375-1 376` with losses — the relaxation only reshuffles the tail.

**No engine change ships.** The delivered values remain `latMinRise = 10.3`, `failedEdgeMinRecords = 1`,
`LAT_RELATIVE_FLOOR_SHARE = 0.5`, with the invocation closed here. The measurement also characterises the
residual: **60 of the 104 misses (57.7 %) have `ts-ui-dashboard` as the labelled root**, against 13.2 % of the
corpus, and the entry service answers 127 / 187 (67.9 %) against 1 191 / 1 235 (96.4 %) for every other service.

## 1. Why the three knobs were re-opened

Iteration 508 raised the credit shape to `v^1.5` above an effective floor of 2 and iteration 509 shrank the
credited rise to `(post + 3) / (pre + 3)` while the floor mask kept reading the raw rise. All three knobs were
solved BEFORE those changes (`latMinRise = 10.3` with `latWeight` as a pair; the record floor from the
five single-record regressions; the relative share by the jurisdiction argument of iteration 505). A mask and a
share that were calibrated against a linear credit are not automatically optimal against a convex one, so each
was re-measured on the full panel rather than inherited by assumption.

## 2. Arms

Baseline: 509 default — `latWeight 0.561495`, `latMinRise 10.3`, `latFloorJurisdiction unadjudicated`,
`latCreditShape convex`, `latBaselineShrinkMs 3`, `failedEdgeMinRecords 1`, `failedEdgeWeight 3`,
`containmentOrder true`, `failureContainment global-measured`. Panel `d13793d135e3900e`, 1 422 cases.

### 2.1 Calibrated floor `latMinRise`

|                arm |     Top@1 |     Top@3 |     Top@5 | Top@1 +/− | first loss                                         | verdict  |
| -----------------: | --------: | --------: | --------: | --------: | -------------------------------------------------- | -------- |
| **10.3 (shipped)** | **1 318** | **1 361** | **1 374** |         — | —                                                  | **keep** |
|                  5 |     1 315 |     1 361 |     1 375 |   +1 / −4 | `ts2-ts-ui-dashboard-response-replace-code-475jm4` | reject   |
|                  6 |     1 316 |     1 359 |     1 376 |   +1 / −3 | same                                               | reject   |
|                  7 |     1 317 |     1 361 |     1 375 |   +1 / −2 | `ts2-ts-ui-dashboard-response-replace-code-7nldtm` | reject   |
|                  8 |     1 317 |     1 362 |     1 375 |    0 / −1 | `ts4-ts-security-service-bandwidth-cs99dm`         | reject   |
|                 12 |     1 318 |     1 361 |     1 374 |   +1 / −1 | `ts0-ts-ui-dashboard-response-delay-zd6lz6`        | reject   |
|                 15 |     1 318 |     1 359 |     1 374 |   +1 / −1 | same                                               | reject   |

Every floor except 8 gains the same `ts0-ts-ui-dashboard-response-delay-rlz7sk` (8 gains nothing at Top@1) and
every floor pays at least one Top@1 case; the ones that break even at Top@1 (12, 15) still demote `zd6lz6` — a
swap, not a gain. The floor's
jurisdiction (`unadjudicated`) is what makes the 12/15 row small: for a case with no failed edges the relative
bar already replaces the calibrated value, so the sweep mostly moves cases the failed-edge ledger arbitrates.

### 2.2 Failed-edge record floor `failedEdgeMinRecords`

|             arm |     Top@1 |     Top@3 |     Top@5 | Top@1 +/− | verdict  |
| --------------: | --------: | --------: | --------: | --------: | -------- |
| **1 (shipped)** | **1 318** | **1 361** | **1 374** |         — | **keep** |
|               2 |     1 235 |     1 323 |     1 353 |   0 / −83 | reject   |
|               3 |     1 235 |     1 323 |     1 354 |   0 / −83 | reject   |

The losses are the dashboard replace-method/replace-code families, where `ts-ui-dashboard` is credited through
one contributing edge into the service that replaced the method. Requiring two records removes that credit
entirely on 83 cases and adds none.

### 2.3 Relative floor share `LAT_RELATIVE_FLOOR_SHARE` (unadjudicated cases)

|             share |     Top@1 |     Top@3 |     Top@5 | Top@1 +/− | Top@3 +/− | verdict                 |
| ----------------: | --------: | --------: | --------: | --------: | --------: | ----------------------- |
| **0.5 (shipped)** | **1 318** | **1 361** | **1 374** |         — |         — | **keep**                |
|               0.2 |     1 318 |     1 362 |     1 375 |     0 / 0 |   +2 / −1 | reject (`czfh8c` 3 → 7) |
|               0.3 |     1 318 |     1 362 |     1 375 |     0 / 0 |   +2 / −1 | reject (same)           |
|               0.4 |     1 318 |     1 362 |     1 376 |     0 / 0 |   +2 / −1 | reject (`czfh8c` 3 → 5) |

The share admits weaker rivals on unadjudicated cases; admits them into partial credit under the convex shape,
which is why Top@1 does not move at any of the three points. The Top@3/Top@5 moves are `v4hlx6` (5 → 2) and
`ttgbmd` (6 → 2) gained against `czfh8c` (3 → 7) lost — a tail reshuffle with one regression at a reported cut.
The share is a plain constant rather than a CLI knob precisely because this sweep says it has one value.

## 3. The residual class the sweeps kept touching

The cases that move in these arms — `rlz7sk`, `zd6lz6`, `czfh8c`, `v4hlx6`, `ttgbmd`, `zz7qpg` — are almost all
labelled `ts-ui-dashboard`. That is not incidental: on the 509 panel the entry service is the single largest
residual class.

| population                      | cases | Top@1 |    rate |
| ------------------------------- | ----: | ----: | ------: |
| `ts-ui-dashboard` labelled root |   187 |   127 |  67.9 % |
| every other service             | 1 235 | 1 191 |  96.4 % |
| all                             | 1 422 | 1 318 | 92.69 % |

Of the 104 misses, 60 (57.7 %) carry `ts-ui-dashboard`; on the four measured observables the class has almost no
evidence to offer the fusion:

- `log`: the log channel credits `ts-ui-dashboard` on **0 of 1 422** cases (slope exactly 0 everywhere), while
  `ts-travel-service` is credited on 365 and `ts-order-service` on 10. The dashboard is a front end whose logs
  are not in the bridge's stream at all.
- `failedEdge`: 57 of the 60 residual dashboard cases carry **no** failed trace edges (`failedEdges` 0), so the
  one direction channel is absent and the latency jurisdiction falls to `unadjudicated`.
- `lat`: the dashboard's only inbound edge is `loadgenerator → ts-ui-dashboard`, measured against a large
  baseline (tens to hundreds of ms), while the champions are downstream edges with baselines of 5-10 ms whose
  ratio rises 5-75× on the same event. The dashboard is the ratio champion on **3 of the 60** and second on 11.
- `selfAnomaly`: the dashboard sits at a **median rank 33 of 50** candidates on the 60 residual cases.
- Outbound breadth does not replace them: the dashboard has more risen outbound edges in these cases
  (median 6 risen edges vs 3 on its correct cases) but its absolute outbound-latency statistics predict the
  label at 1.5-5.1 % Top@1 standalone (mean 1.5 %, median 1.4 %, fraction >2× 1.8 %, count 5.1 %), so a term
  built on them would add a structural bias toward high-fan-out nodes rather than a signal.

The class is therefore the next axis: its one available lever is the inbound latency share under a
fan-out-aware prior, not another global mask. It is left open and is not touched by this iteration's refusal.

## 4. Reproducing the arms

Input: `/root/rcabench/json` (1 422 cases), `/root/rcabench/fault-free-profile.json` (profile
`d13793d135e3900e`). Flags for the floor and the record floor:

```
--lat-min-rise <v>            # 5, 6, 7, 8, 12, 15
--failed-edge-min-records <n> # 2, 3
```

The relative share was screened by patching `LAT_RELATIVE_FLOOR_SHARE` in an isolated copy (no tree change);
the shipped constant stayed `0.5` and `src/tree/__tests__/unit/latency-floor-jurisdiction.test.ts` pins that
value.

Zero model calls, zero embedding calls in all eleven arms.
