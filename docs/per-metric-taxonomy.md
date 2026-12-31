# The per-metric bounded symptom taxonomy (575)

Iteration 575. Pre-registered in `docs-repository:PREREGISTRATION_575.md` before the classifier, its
tests and either measurement existed. No engine change, no `src/` change, engine digest
`95dee7f767b7`; cost **¥0.00** (offline; no model, no embedding, no network call). Builds on
`result-config-guard.md` (§531) and `miss-forensic-audit.md` (§530).

## 1. Why a third classifier

- **573 (unbounded).** `channelRatio` returns `+∞` for a zero pre-window mean with a positive
  post-window mean; 21 of 22 misses had a non-finite service score, split 9 / 0 / 13.
- **574 (case-wide floor).** One additive floor `f·S` with `S` the largest post-window mean over
  *every* metric series in the case made every score finite, but the largest-unit metric set the
  floor for all channels: split 0 / 19 / 3, largest score 4.16, 4 pronounced services in total.
  574's pre-registered diagnosis: a per-metric reference scale is the 575 candidate.
- **575 (per-metric floor).** Each metric name gets its own scale across services, so a channel in
  a small unit is judged against the largest channel in its own unit, not against the largest
  metric in the case. The case has 85–87 distinct metric names over ~3 100 series among 50 services
  and no service repeats a name, so the name is a well-defined unit.

## 2. Instrument I — per-metric bounded taxonomy

`benchmarks/src/miss-taxonomy.ts`:

- `PER_METRIC_FLOOR_FRACTION = 0.01` (fixed in the pre-registration; same `f` as 574).
- `MetricSeriesRow` gains optional `metric?: string`; `symptomInputOf` in the runner fills it from
  the case's series. Unnamed series share the empty-name group.
- `perMetricScales(input)` → `Map<metricName, S_m>`: for each metric name, `S_m` is the largest
  `max(0, post-window mean)` over every measured series of that name in any service (a series with
  only one window contributes nothing; a negative post mean clamps to 0).
- `classifyTaxonomyPerMetric(input, floorFraction = PER_METRIC_FLOOR_FRACTION)`:
  a metric channel `(service, metric name m)` scores
  `(max(0, post) + f·S_m) / (max(0, pre) + f·S_m)` (1 when `S_m = 0`); the error-log channel keeps
  574's scale (largest window count `C` over all services, floor `f·C`). Windows `[t0 − 240 s, t0)`
  and `[t0, t0 + 240 s)`, the injected set (accepted labels), the channel set, the score (maximum
  over channels, 1 with none), the `> 2` pronounced threshold and the I / II / III rule are
  unchanged.
- The runner `benchmarks/src/run-miss-forensic-audit.ts` computes the third classifier next to the
  two existing ones and adds `taxonomyPerMetric` to the artifact; the `taxonomy` (573) and
  `taxonomyBounded` (574) blocks and every audit block are unchanged.

**Two consequences asserted in the unit suite (not observations).**

1. *Finiteness.* `post ≤ S_m` gives `score ≤ (1 + f)/f = 101` for every channel; no service score
   can be non-finite.
2. *Monotonicity.* `S_m ≤ S` gives `floor_m ≤ floor`; a channel with `pre > post` scores below 1
   under either floor and never sets the maximum, so every per-service score is at least the 574
   case-wide bounded score and the 574 pronounced set is a subset of the per-metric one.

## 3. Readings on the 22 misses

Run: the 574 matched artifact pair (82 config fields identical), `audit575.json`. Audit blocks
`configProvenance`, `misses`, `verdict`, `defects`, `defectCases`, `findingsF1`, `replay`, `rows`,
`taxonomy`, `taxonomyBounded` are deep-equal to the 574 artifact; runtime 4.4 s.

| case | unbounded | bounded | per-metric | per-metric inside / outside max | pp in / out | 574 in / out |
|---|:--:|:--:|:--:|---|---|---|---|
| `ts0-ts-station-service-bandwidth-bp5k94` | III | II | III | 15.536 / 101.000 | 1 / 36 | 0 / 0 |
| `ts0-ts-travel-plan-service-time-rjdx4x` | III | II | III | 19.190 / 49.685 | 1 / 43 | 0 / 0 |
| `ts1-ts-consign-service-time-hslmgs` | III | II | III | 5.001 / 34.049 | 1 / 42 | 0 / 0 |
| `ts1-ts-route-service-corrupt-5z9zfl` | I | II | I | 101.000 / 101.000 | 1 / 9 | 0 / 0 |
| `ts1-ts-seat-service-partition-gtmt4k` | III | II | III | 14.629 / 67.667 | 1 / 18 | 0 / 0 |
| `ts1-ts-travel2-service-request-replace-method-s99vbn` | III | II | III | 6.329 / 71.000 | 1 / 36 | 0 / 0 |
| `ts1-ts-ui-dashboard-partition-99sdlj` | I | II | III | 38.908 / 101.000 | 1 / 34 | 0 / 0 |
| `ts2-ts-consign-service-bandwidth-x9qdzm` | I | II | I | 101.000 / 38.657 | 1 / 30 | 0 / 0 |
| `ts2-ts-food-service-bandwidth-b5qvk5` | I | II | III | 42.372 / 101.000 | 2 / 41 | 0 / 0 |
| `ts2-ts-station-service-dns-nn49s2` | III | II | III | 7.602 / 24.400 | 1 / 35 | 0 / 0 |
| `ts3-mysql-delay-lqx2zv` | I | II | I | 101.000 / 85.701 | 1 / 21 | 0 / 0 |
| `ts3-ts-basic-service-partition-w5hbjw` | I | III | III | 99.640 / 101.000 | 2 / 43 | 0 / 1 |
| `ts3-ts-config-service-corrupt-7r594z` | I | II | I | 101.000 / 101.000 | 1 / 41 | 0 / 0 |
| `ts4-ts-basic-service-bandwidth-fn4pnv` | III | II | III | 1.517 / 36.965 | 0 / 18 | 0 / 0 |
| `ts4-ts-route-plan-service-bandwidth-q5lcsx` | I | II | III | 43.857 / 58.143 | 1 / 33 | 0 / 0 |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | III | II | III | 5.088 / 34.333 | 1 / 21 | 0 / 0 |
| `ts4-ts-seat-service-bandwidth-k2bwt2` | III | II | III | 1.371 / 101.000 | 0 / 6 | 0 / 0 |
| `ts4-ts-seat-service-request-replace-method-9wfmmb` | III | III | III | 65.312 / 101.000 | 1 / 13 | 0 / 2 |
| `ts4-ts-security-service-bandwidth-cs99dm` | I | II | I | 21.000 / 21.000 | 2 / 4 | 0 / 0 |
| `ts4-ts-station-service-bandwidth-nfljv5` | III | III | III | 1.984 / 101.000 | 0 / 21 | 0 / 1 |
| `ts6-ts-basic-service-corrupt-zg68ql` | III | II | III | 7.284 / 101.000 | 1 / 34 | 0 / 0 |
| `ts7-ts-basic-service-bandwidth-mgb7rl` | III | II | III | 3.354 / 19.321 | 1 / 13 | 0 / 0 |

- **Counts.** Unbounded I 9 / II 0 / III 13; bounded I 0 / II 19 / III 3; **per-metric I 5 / II 0 /
  III 17** (transitions from 573: III→III 13, I→I 5, I→III 4; from 574: II→III 14, II→I 5, III→III
  3).
- **Finiteness.** Every service score, inside max and outside max is finite on all 22; largest
  score 101.000, smallest case maximum 19.321; all 22 case maxima exceed the `> 2` threshold
  (574: 3 of 22).
- **Threshold breadth.** 22 pronounced inside / 592 outside services (614 of ~1 100 service-case
  pairs), 6–45 pronounced services per case; 47 distinct service names are pronounced at least
  once, headed by `loadgenerator` (21 cases), `ts-ui-dashboard` (21), `ts-route-plan-service` (20),
  `ts-travel-plan-service` (20), `ts-security-service` (19).
- **Monotonicity observed.** The 574 pronounced set is a subset of the per-metric set on every
  case; per-metric inside and outside maxima are at least the 574 ones on every case (the unit
  suite proves the property for arbitrary inputs).
- **Saturation caveat.** With a zero-baseline channel capped at `(1 + f)/f = 101`, the cap is
  reached as `inside` max on 4 cases and `outside` max on 7 (10 cases have a capped maximum).
  **Three of the five Type I cases are cap ties**: `ts1-ts-route-service-corrupt-5z9zfl`
  (101 / 101 exact), `ts3-ts-config-service-corrupt-7r594z` (101 / 100.99999999999999 — one ULP
  under the cap on the outside, which the strict `outsideMax > insideMax` rule reads as Type I),
  and `ts4-ts-security-service-bandwidth-cs99dm` (21 / 21 exact). Only two Type I cases are
  genuinely stronger inside (`x9qdzm` 101 vs 38.657; `lqx2zv` 101 vs 85.701). The split is
  therefore 17 III, 2 inside-dominant I, 3 cap ties read as I by rule.
- **Reading.** Under every classifier tried, Type III dominates the 22 misses (13/22 unbounded,
  17/22 per-metric); this is the one result that is stable across conventions. Against the paper's
  68 / 18 / 14 the comparison remains descriptive only: different population (22 hard misses of a
   1 422-case corpus vs the paper's full public set), different telemetry, and a classifier whose
   `> 2` threshold now fires on nearly every service in every case because a zero-baseline blip of
   any size relative to its own metric reaches the 101 cap. A calibrated reading of this taxonomy
   would need a floor that neither drowns small units (574) nor lets any zero-baseline blip cap out
   (575) — e.g. a per-metric quantile floor or a smooth strength without a hard cap. That is a
   **descriptive-only** refinement with no path to a Top@1 change, so the classifier line is closed
   here; the next iteration moves to the external-ledger track planned in `SOTA_ROADMAP_574.md`.

## 4. Decision

- The pre-registered usability predicate holds: (i) all scores finite, (ii) 22 of 22 cases have at
  least one pronounced service (needed ≥ 10), (iii) classes I 5 and III 17 are both non-empty and
  no class holds more than 20 of 22. The per-metric split (I 5 / II 0 / III 17) is recorded as the
  first calibrated descriptive reading of the 22 misses, with the saturation caveat above and no
  statistical comparison with the paper.
- No engine parameter, score, weight, gate or admission changes. The 573 verdict (**NO DEFECT**,
  golden 719/735, FSE'26 1 400 / 1 409 / 1 416) stands; all audit blocks of the 575 artifact are
  deep-equal to 574.
- The classifier line is closed: further taxonomy refinements are descriptive only and cannot move
  Top@1; 576 turns to the external-ledger track.

## 5. Reproduction and verification

```
# 575 audit: 82 config fields identical, per-metric taxonomy I 5 / II 0 / III 17, NO DEFECT
pnpm exec tsx benchmarks/src/run-miss-forensic-audit.ts \
  --recorded <fse26-per-case.ndjson> --fresh <fresh573p-per-case.ndjson> \
  --fresh-dump <fresh573p-terms.ndjson> \
  --recorded-results <fse26-results.json> --fresh-results <fresh573p.json> \
  --data-dir /root/rcabench/json --out <audit575.json>
```

- `benchmarks/src/miss-taxonomy.ts` gains the per-metric classifier, `perMetricScales` and the
  optional metric name on `MetricSeriesRow`; `miss-taxonomy.test.ts` grows 38 → 49 tests;
  `run-miss-forensic-audit.ts` wires the third classifier; no new module and no allow-list change.
  The three covered benchmark modules stay **100 / 100 / 100 / 100** (v8, no mocks); the
  coverage-scope census passes. No `src/` change.
- `pnpm verify` and `pnpm coverage` numbers are recorded in `docs-repository:ITERATION_575_AUDIT.md`.
- Cost **¥0.00**, 0 tokens, 0 model / embedding / network calls.
