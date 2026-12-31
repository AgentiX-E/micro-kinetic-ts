# The result-config provenance guard and the bounded-ratio symptom taxonomy (574)

Iteration 574. Pre-registered in `docs-repository:PREREGISTRATION_574.md` before the module was
written. No engine change, no `src/` change, engine digest `95dee7f767b7`; cost **¥0.00** (offline;
no model, no embedding, no network call). Builds on `miss-forensic-audit.md` (§530).

## 1. The two holes 573 left

- **Instrument mismatch reported as a verdict.** The 573 as-run replay omitted
  `--fault-free-profile`; its result config differed from the recorded reference in exactly two of
  82 fields (`containmentExcursions` `measured` vs absent, `faultFreeProfileDigest`
  `d13793d135e3900e` vs `null`). The audit did not compare the two configs and went on to report
  D3/D2 — a verdict on an instrument that was never the recorded instrument. The matched replay
  later reproduced the recorded file byte-for-byte, so the engine was never at fault; the *tool*
  should have refused.
- **The zero-baseline ratio is unbounded.** `channelRatio(pre, post)` returns `+∞` whenever
  `pre <= 0 < post`. On the 22 misses 21 have an outside `+∞` maximum and 9 an inside `+∞`, so the
  I/II/III split of Instrument C measured the ratio convention rather than the propagation class.

## 2. Instrument G — result-config provenance guard

`benchmarks/src/result-config-guard.ts` (pure module, no engine or benchmark-scoring import):

- `compareResultConfigs(recorded, fresh)` → `{ comparedFields, match, differing }`: the union of
  keys counted, every key compared by deep equality (arrays element-wise, plain objects
  recursively, everything else `Object.is`), differing keys sorted by name with both values.
  A key present on one side only is a difference; an array and an object, or an object and a
  scalar, at the same key are differences.
- `assertResultConfigsMatch(recorded, fresh)` returns the provenance on a match and throws
  `Result-config provenance mismatch: <field> recorded=<v> fresh=<v>; ...` otherwise
  (`undefined` rendered as `undefined`, structured values as JSON).
- `readResultConfig(path)` reads a results JSON file and returns its `config` object; a missing,
  `null`, scalar or array `config` throws `results file <path> lacks a config object`.

The audit runner `benchmarks/src/run-miss-forensic-audit.ts` now requires two further flags,
`--recorded-results` and `--fresh-results`. It reads both configs and runs the guard **before** any
verdict arithmetic; a mismatch aborts with a non-zero exit and **no artifact is written**. A match
records `configProvenance: { comparedFields, match: true }` in the artifact and prints
`config: <n> fields identical (recorded vs fresh)`.

## 3. Instrument G — pre-registered acceptance readings on the real artifacts

| reading | command / inputs | observed |
|---|---|---|
| **G1** as-run pair | recorded `an546/fse2/fse26-results.json` vs 573 as-run `fresh573.json` | **refused, exit 1**: `Result-config provenance mismatch: containmentExcursions recorded="measured" fresh="absent"; faultFreeProfileDigest recorded="d13793d135e3900e" fresh=null` |
| **G2** matched pair | recorded vs matched `fresh573p.json` | **accepted**: `config: 82 fields identical (recorded vs fresh)`; audit proceeds to `replay: matched=1422 mismatches=0`, `arithmetic max|Σw·s−score|=4.441e-16`, `D1–D5 false`, `findingsF1=0`, `verdict: NO DEFECT` — identical to 573 |
| **G3** no artifact on refusal | after G1 | `audit574-g1.json` not created |
| **G4** config-less results file | `{"top1": 1}` | **refused, exit 1**: `results file <path> lacks a config object`, no artifact |

Every audit field other than the new `configProvenance` / `taxonomyBounded` blocks is identical to
the 573 matched artifact (`misses`, `verdict`, `defects`, `defectCases`, `findingsF1`, `replay`,
`rows`, `taxonomy` all deep-equal).

## 4. Instrument H — bounded-ratio taxonomy (pre-registered `f = 0.01`)

`classifyTaxonomyBounded(input, floorFraction = BOUNDED_FLOOR_FRACTION)` in
`benchmarks/src/miss-taxonomy.ts`; windows, injected set, channel set and the `> 2` threshold are
the 573 ones. Two case-wide scales are fixed before any score: metric scale `S` = the largest
non-negative post-window mean over all measured series, log scale `C` = the largest pre/post window
count over all services. Every metric channel scores
`(max(0, post) + f·S) / (max(0, pre) + f·S)` and every error-log channel
`(post + f·C) / (pre + f·C)` with `f = 0.01`; a non-positive floor yields 1. Bounded by
construction: no ratio exceeds `1 + 1/f = 101`.

**Readings on the 22 misses.**

| case | unbounded class | bounded class | bounded inside / outside max | bounded pronounced in / out |
|---|:--:|:--:|---|---|
| `ts0-ts-station-service-bandwidth-bp5k94` | III | II | 1.07 / 1.10 | 0 / 0 |
| `ts0-ts-travel-plan-service-time-rjdx4x` | III | II | 1.01 / 1.05 | 0 / 0 |
| `ts1-ts-consign-service-time-hslmgs` | III | II | 1.03 / 1.40 | 0 / 0 |
| `ts1-ts-route-service-corrupt-5z9zfl` | I | II | 1.02 / 1.06 | 0 / 0 |
| `ts1-ts-seat-service-partition-gtmt4k` | III | II | 1.10 / 1.07 | 0 / 0 |
| `ts1-ts-travel2-service-request-replace-method-s99vbn` | III | II | 1.03 / 1.06 | 0 / 0 |
| `ts1-ts-ui-dashboard-partition-99sdlj` | I | II | 1.06 / 1.38 | 0 / 0 |
| `ts2-ts-consign-service-bandwidth-x9qdzm` | I | II | 1.09 / 1.32 | 0 / 0 |
| `ts2-ts-food-service-bandwidth-b5qvk5` | I | II | 1.05 / 1.12 | 0 / 0 |
| `ts2-ts-station-service-dns-nn49s2` | III | II | 1.01 / 1.23 | 0 / 0 |
| `ts3-mysql-delay-lqx2zv` | I | II | 1.03 / 1.49 | 0 / 0 |
| `ts3-ts-basic-service-partition-w5hbjw` | I | III | 1.45 / 2.08 | 0 / 1 |
| `ts3-ts-config-service-corrupt-7r594z` | I | II | 1.06 / 1.09 | 0 / 0 |
| `ts4-ts-basic-service-bandwidth-fn4pnv` | III | II | 1.05 / 1.07 | 0 / 0 |
| `ts4-ts-route-plan-service-bandwidth-q5lcsx` | I | II | 1.02 / 1.08 | 0 / 0 |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | III | II | 1.02 / 1.05 | 0 / 0 |
| `ts4-ts-seat-service-bandwidth-k2bwt2` | III | II | 1.05 / 1.78 | 0 / 0 |
| `ts4-ts-seat-service-request-replace-method-9wfmmb` | III | III | 1.06 / 4.16 | 0 / 2 |
| `ts4-ts-security-service-bandwidth-cs99dm` | I | II | 1.02 / 1.06 | 0 / 0 |
| `ts4-ts-station-service-bandwidth-nfljv5` | III | III | 1.04 / 3.12 | 0 / 1 |
| `ts6-ts-basic-service-corrupt-zg68ql` | III | II | 1.05 / 1.09 | 0 / 0 |
| `ts7-ts-basic-service-bandwidth-mgb7rl` | III | II | 1.02 / 1.05 | 0 / 0 |

- **Counts.** Unbounded I 9 / II 0 / III 13 (unchanged from 573); **bounded I 0 / II 19 / III 3**.
  Transitions: III→II 11, I→II 8, III→III 2, I→III 1.
- **Finiteness.** Unbounded: non-finite maxima on 21 cases (`unboundedFinite=false`). Bounded:
  every service score, inside max and outside max is finite on all 22 (`boundedFinite=true`).
- **Pronounced services.** Unbounded: 24 inside / 625 outside. Bounded: **0 inside / 4 outside**.
- **What this says.** Bounding removes `+∞` exactly as pre-registered, but with one additive floor
  taken from the case-wide maximum post mean over *all* metric series, the floor is set by the
  largest-scale metric in the case and swamps every channel measured in a smaller unit: the largest
  bounded score of a case is below 1.10 on 10 of 22 cases, below 1.20 on 13, and below the `> 2`
  threshold on 19 of 22; the threshold fires on 4 channels in the remaining 3 cases. The bounded
  reading is therefore a second degenerate split (almost everything Type II, nothing Type I), not a
  paper-comparable reproduction. The diagnosis is concrete: a single global additive floor cannot
  serve heterogeneous metric scales; a per-metric (or rank-normalised) reference scale is the 575
  candidate, pre-registered before use. The 573 unbounded reading and the 68/18/14 comparison remain
  as stated in `miss-forensic-audit.md` §6 — descriptive only.

## 5. Decision

- The guard is implemented and G1–G4 hold on the real artifacts: the 573 as-run mismatch is now
  refused before any verdict with exactly the two differing fields named; the matched pair passes
  on 82 fields and reproduces the 573 audit artifact field-for-field.
- Instrument H closes the pre-registered question (bounded ratios are finite on all 22) and
  records a second degenerate split (0 / 19 / 3) with its cause; no conclusion about the paper's
  taxonomy is drawn from either split.
- No engine parameter, score, gate or admission changes; the 573 verdict (**NO DEFECT**, golden
  719/735, FSE'26 1 400 / 1 409 / 1 416) stands.

## 6. Reproduction and verification

```
# G1 — must refuse, exit 1, no artifact
pnpm exec tsx benchmarks/src/run-miss-forensic-audit.ts \
  --recorded <fse26-per-case.ndjson> --fresh <fresh573-per-case.ndjson> \
  --fresh-dump <fresh573-terms.ndjson> \
  --recorded-results <fse26-results.json> --fresh-results <fresh573.json> \
  --data-dir /root/rcabench/json --out <refused.json>

# G2 — 82 fields identical, audit NO DEFECT, bounded taxonomy I 0 / II 19 / III 3
pnpm exec tsx benchmarks/src/run-miss-forensic-audit.ts \
  --recorded <fse26-per-case.ndjson> --fresh <fresh573p-per-case.ndjson> \
  --fresh-dump <fresh573p-terms.ndjson> \
  --recorded-results <fse26-results.json> --fresh-results <fresh573p.json> \
  --data-dir /root/rcabench/json --out <audit574.json>
```

- New module `benchmarks/src/result-config-guard.ts` (unit test
  `benchmarks/__tests__/result-config-guard.test.ts`, 14 tests), bounded classifier and
  `boundedChannelRatio` added to `benchmarks/src/miss-taxonomy.ts` (suite 22 → 38 tests),
  `benchmarks/src/run-miss-forensic-audit.ts` (flags and wiring, exercised by G1–G4),
  allow-list entry; all three covered modules **100 / 100 / 100 / 100** (v8, no mocks); the
  coverage-scope census (`coverage-scope.test.ts`) passes. No `src/` change.
- `pnpm verify` and `pnpm coverage` numbers are recorded in `docs-repository:ITERATION_574_AUDIT.md`.
- Cost **¥0.00**, 0 tokens, 0 model / embedding / network calls.
