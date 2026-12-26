# The pool-dominance penalty weight re-solved on the current pipeline — refused, and the published baseline corrected

> Iteration 523, pre-registered in `docs-repository:PREREGISTRATION_523.md` before the readback.
> Author: Lambertyan · Commit under test: `a74049cd` (522 ship) · Zero tokens.

## 1. What was asked

The shipped `poolMetricPenaltyWeight = 0.0679` is the midpoint of a zero-loss window
`(0.048823, 0.087011)` measured in iteration 348 on the 756-case-era ranking. The 522 reflection queued a
re-solve on the 1 422-case pipeline after an offline screen at `w ≈ 0.034` read **+3 / −0** at the containment
stage, all `NetworkDelay`, including the standing residual `ts3-mysql-delay-lqx2zv`.

The pre-registration fixed eight arms on the published workflow: `pool_penalty` ∈
{0.02, 0.03, 0.034, 0.04, 0.05, 0.0679, 0.08, 0.10}, and an accept rule requiring Top@1 ≥ +1 with zero losses,
no Top@3/Top@5 loss, no regressed fault type, an attributable mover set, 500-subset preservation, zero tokens,
and no change to `DECLARED_TERMS` or the RCAEval nine cells.

## 2. Screen (eight workflow dispatches, full 1 422-case panel)

| weight | workflow run | Top@1 | Top@3 | Top@5 | MRR | Avg@5 | changed cases vs 0.0679 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 0.02 | `51901556640` | 1 400 | 1 409 | 1 416 | 0.9886 | 0.9903 | 1 (`hslmgs` 6 → 7) |
| 0.03 | `51901559705` | 1 400 | 1 409 | 1 416 | 0.9886 | 0.9903 | 0 |
| **0.034** | `51901562654` | **1 400** | **1 409** | **1 416** | **0.9886** | **0.9903** | **0** |
| 0.04 | `51901566733` | 1 400 | 1 409 | 1 416 | 0.9886 | 0.9903 | 0 |
| 0.05 | `51901569999` | 1 400 | 1 409 | 1 416 | 0.9886 | 0.9903 | 0 |
| **0.0679 (ship)** | `51901573007` | **1 400** | **1 409** | **1 416** | **0.9886** | **0.9903** | — |
| 0.08 | `51901576001` | 1 400 | 1 409 | 1 416 | 0.9886 | 0.9903 | 0 |
| 0.10 | `51901579210` | 1 400 | 1 409 | **1 417** | 0.9887 | 0.9906 | 1 (`hslmgs` 6 → 4) |

All eight arms are `1 400 / 1 409 / 1 416` except the top of the grid, which recovers one Top@5 on a single
`TimeSkew` case without moving Top@1. **No weight in the grid moves a Top@1 case; the predicted +3 does not
exist in the full pipeline.** The axis is refused and the shipped `0.0679` stands.

## 3. Why the offline screen promised +3 and the engine delivered 0

The term oracle on the same commit's `--terms-dump` (`51902197495`) reproduces the standing screen exactly on
the PRE-RELATIONAL score (its control reads `1 357`, the pre-pass engine):

| pool weight (oracle, pre-pass) | −0.000 | −0.02 | −0.034 | −0.04 | −0.05 | −0.0679 | −0.10 | −0.12 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Top@1 | 1 360 | 1 360 | 1 360 | 1 359 | 1 358 | **1 357** | 1 356 | 1 354 |

The oracle's three gained cases at −0.02 are `ts2-mysql-delay-d427wn`, `ts3-mysql-delay-lqx2zv` and
`ts4-ts-route-service-delay-h9prcp`. Two of them (`d427wn`, `h9prcp`) are already Top@1 at BOTH weights in the
full engine — the relational passes recover them regardless — and `lqx2zv` remains rank 2 in both. The +3 was
a pre-pass artefact: a score-sort screen cannot see the candidates the containment and failure-flow passes
promote after the sort.

The oracle also shows the loss side: raising the penalty above 0.10 sheds Top@1 (1 354 at −0.12).
Measured on the current panel the zero-loss interval is `[0.03, 0.08]`; `0.10` is Top@1-neutral and +1 Top@5;
anything above loses. The shipped `0.0679` remains inside the interval and the axis is closed by measurement.

## 4. Baseline correction (found by the probe arm)

The pre-registration's motivation carried the 522 ship as `1 401 / 1 410 / 1 417`. The dispatch of the
0.0679 arm on the same commit returned `1 400 / 1 409 / 1 416`; a fresh local full-corpus rerun with the
shipped CLI reproduced the workflow **case for case** (`/root/rcabench/an523/local_full_522.ndjson`, 0
differing rows), and a probe dispatch of the 521 parent commit (`a291fa75`, run `51907414292`) returned
`1 399 / 1 409 / 1 416`.

| state | reported earlier | workflow + local rerun (canonical) | delta |
| --- | ---: | ---: | ---: |
| 521 ship `a291fa75` | 1 400 / 1 410 / 1 417 | **1 399 / 1 409 / 1 416** | −1 / −1 / −1 |
| 522 ship `a74049cd` | 1 401 / 1 410 / 1 417 | **1 400 / 1 409 / 1 416** | −1 / −1 / −1 |
| 522 − 521 | +1 / 0 / 0 | **+1 / 0 / 0** | unchanged |

The relative readback of iteration 522 is therefore intact — `5cjdfh` is the only Top@1 mover between the two
commits (2 → 1) — but the local readback ledger carried a constant off-by-one on all three cuts. The residual
count changes from the recorded 21 to **22** (`NetworkBandwidth` 10, not 9). The canonical 522 numbers are
**1 400 / 1 409 / 1 416 = 98.45 / 99.09 / 99.58 %**, MRR 0.9886, Avg@3 0.9876, Avg@5 0.9903. The 500-case
subset figures recorded in earlier iterations were not re-measured here (the list file was not present in this
sandbox); they are marked stale until the next run that carries `cases_500.txt`.

Cause of the ledger error is not yet isolated; both the CI workflow (Node 22.24.0, cached 442 628-byte
profile) and the fresh local run (Node 22.22.3, freshly built 442 628-byte profile, digest
`d13793d135e3900e`) agree to the row, and a Node-version swap on the 42-case bandwidth subset moves no row.
The earlier numbers cannot be reproduced from the commit they claim to measure and are withdrawn.

## 5. Decision and state

- **No engine, test or default change.** `DEFAULT_POOL_METRIC_PENALTY_WEIGHT = 0.0679` stays; `DECLARED_TERMS`
  stays 25; the RCAEval nine-cell anchor is unchanged (the term is silent on that corpus).
- **Axis closed.** A future re-proposal needs a new mechanism (a second dominant family, a better classifier)
  or a new pipeline — moving this scalar up or down is measured as a no-op or a loss.
- **Canonical FSE'26 state after 523:** 1 400 / 1 409 / 1 416 (98.45 / 99.09 / 99.58 %), 22 residuals.
- **Next:** the largest family is `NetworkBandwidth` (10 residuals, of which five — `fn4pnv`, `q5lcsx`,
  `z6g6ng`, `cs99dm`, `mgb7rl` — keep the call-graph entry head with `fanout` share 1 and `lat` credit; three
  others carry `logTransfer` 1.5 at a relay; `bp5k94`, `b5qvk5`, `x9qdzm`, `k2bwt2`, `nfljv5` have neither).
  `TimeSkew` (2/2) and `DNSRandom` (1/1) have no working statistic yet.
