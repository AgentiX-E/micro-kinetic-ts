# The two-literal conjunction discriminator screen on FSE'26 recorded fingerprints

Iteration 566. Pre-registered in `docs-repository:PREREGISTRATION_566.md` before the module was
written. No engine change, no `src/` change, digest `95dee7f767b7`; cost **¥0.00** (offline over
the recorded fingerprints dump and per-case artifact; no model call, no embedding call, no network).

## 1. The question

Iteration 565 closed the twenty univariate content families over the recorded fingerprint
(register §522): 0/20 reachable at the 0.90 reference, 0/20 clearing the 0.902439 bar, best
ceiling precision 0.038251, max repairs 15. The deterministic axis it left open is the **conjunction
of two literals**: a per-switch discriminator that fires only when two recorded-fingerprint
literals hold together. This iteration prices that axis before any token is spent.

## 2. Data, join and features

- Same dump and join as 565, re-used by import: `parseFingerprintRecords` and `joinReadbackCases`
  from `benchmarks/src/claim-verifier-readback.ts`; the same refusal rules. Panel: **1 422 cases,
  7 110 candidates, 56 880 channels, 22 misses**, **16 of 22** with an accepted candidate among the
  five recorded candidates (coverage bound).
- Features (from 565's `candidateFeatures`): `nout` (out-of-band channels), `ninf` (out-of-band
  with `rate ≤ 0.9`), `excursion` (Σ normalised departure), `onsetMin` (earliest finite `onset`,
  `null` when none, ordered as `+∞`), plus the recorded `score` and the case margin
  `score(head) − score(candidates[1])`.

## 3. The fixed grid

A **57-literal grid** in pre-registered order (candidate count and excursion thresholds; candidate
onsets; candidate-vs-head count differences, excursion ratios and onset comparisons; score against
the head; head-level count/excursion/onset thresholds; the margin; the head score), and every
unordered pair of distinct literals as one conjunction: **1 596 rows**. A case is admitted by a
conjunction when some non-head candidate satisfies both literals. Metrics are the 565 formulas:
`admitted`, `ceiling`, `repairs`, `breaks`, `breakEvenPrecision = admittedHits / admitted`,
`ceilingPrecision = ceiling / admitted`, `ceilingNet = repairs − breaks`.

## 4. Readings

- 1 554 of 1 596 conjunctions admit at least one case; 1 311 have at least one repair; 888 are
  **supported** (`admitted ≥ 10`, `repairs ≥ 3`).
- **Best ceiling precision overall: 0.500000** (`ninf-diff>=3 && exc>8x`, also `ninf-diff>=4 &&
  exc>4x` and `ninf-diff>=4 && exc>8x`: admitted 2, ceiling 1, repairs 1, breaks 1, net 0) — a
  two-case coincidence.
- **Best supported ceiling precision: 0.333333** (`nout-diff>=1 && head-score<=1`: admitted 12,
  ceiling 4, repairs 4, breaks 8, break-even 0.666667, net −4). Next: `nout-diff>=1 &&
  margin<=0.1` 0.285714 (14 admitted, 4 repairs, 10 breaks, net −6); `nout-diff>=1 && margin<=0.05`
  0.272727 (11 / 3 / 8, net −5).
- **Largest repair count: 16** (`nout>=2 && head-nout>=2`: admitted 1 422 — every case, ceiling
  32, repairs 16, breaks 1 384, break-even 0.984529, ceiling precision 0.022504, net −1 368).
- **Clearing the 0.902439 bar: none. Supported clearing: none. Authorising a hosted arm: none.**
  **Verdict: REFUSED by the pre-registered kill rule.**
- Single-literal diagnostics (not part of the decision) repeat 565's shape: best `head-score<=1`
  0.155172 (58 admitted, 6 repairs, 45 breaks, net −39), `margin<=0.25` 0.060606, `nout-diff>=1`
  0.038251.

## 5. Verdict

The two-literal concrete-feature discriminator axis over the recorded fingerprints is **refused and
closed** (register §523): no conjunction reaches the 0.902439 bar, and the best supported one
admits 12 cases with 4 repairs against 8 breaks. Together with §521 (uncertainty gates) and §522
(truthful-claim and content families) this closes every deterministic or verifier gate expressible
over the current fingerprints. The 566 hosted budget is **not** spent on it; any later arm needs an
admission mechanism over evidence the engine has not already folded into these features (raw
telemetry re-computation, 566b) or a different candidate-generation signal.

## 6. What this does and does not claim

- It is a screen over recorded evidence; it does not test a model, does not estimate a model's
  accuracy and changes no engine number.
- The grid is in-sample: the maximum of 1 596 conjunctions on one panel is an optimistic bound, not
  a deployed estimate; the decision thresholds (bar 0.902439, support 10 / repairs 3, reachability
  0.90) are pre-registered and not tuned to the pilot.
- The coverage bound (16 of 22 misses) caps repairs independently of any predicate.

## 7. Reproduction

- `pnpm exec tsx benchmarks/src/run-conjunction-discriminator.ts --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> [--out <json>]`
  (1.05 s wall on this machine; exit 0).
- Module coverage 100 % statements / 100 % branches / 100 % functions / 100 % lines (26 tests, v8,
  no mocks); `pnpm verify` green; scoring-contract digest byte-identical.
- Pilot readings are disclosed in `docs-repository:PREREGISTRATION_566.md` §6; the module reproduces
  their shape exactly (best 0.5 at two admitted cases, best supported 0.333333, max repairs 16,
  zero clearing, zero authorising).
