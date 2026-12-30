# The causal-ordering screen over FSE'26 raw trace topology, edge latency and raw telemetry onset

Iteration 567. Pre-registered in `docs-repository:PREREGISTRATION_567.md` before the module was
written. No engine change, no `src/` change, digest `95dee7f767b7`; cost **¥0.00** (offline over the
recorded raw corpus; no model call, no embedding call, no network).

## 1. The question

Iterations 565 and 566 closed every decision axis expressible over the recorded fingerprints: the
20 content families (0/20 reachable at 0.90, best ceiling precision 0.038251, max repairs 15) and
the 57-literal two-literal conjunction grid (1 596 conjunctions, none clearing 0.902439, none
authorising a hosted arm). The 566 kill clause left exactly one evidence surface unread: **the raw
corpus itself** — the directed call graph (`traceEdges`), per-edge pre/post latency
(`traceEdgeLatency`) and the raw metric series (`metrics`) from which a service-level onset and
departure can be recomputed without the engine's folded fingerprint. This iteration prices that
axis offline before any token is spent.

## 2. Data, join and the raw-corpus schema

- Fingerprints and per-case records: the same dumps and join as 565/566, re-used by import
  (`parseFingerprintRecords`, `joinReadbackCases`, `candidateFeatures` from
  `benchmarks/src/claim-verifier-readback.ts`). Panel: **1 422 cases, 7 110 candidates, 56 880
  channels, 22 misses**; **16 of 22** misses have an accepted candidate among the recorded five
  (coverage bound).
- Raw records: `/root/rcabench/json/<datapack>/case.json` (the FSE'26 corpus). Every file ends with
  `"logs":[...]`; the reader (`readRawCasePrefix`) reads a megabyte at a time until the `logs`
  marker appears, cuts there and closes the object. The prefix is validated: `injectTimeMs` finite,
  `traceEdges` pairs of non-empty strings, `traceEdgeLatency` quadruples, `metrics` service →
  series arrays.
- **Schema discovery (not in the pre-registration text and missed by the pilot).** The corpus
  stores metric series in **two** encodings: `{metric, timestamps, values}` (3 149 516 series) and
  `{metric, start, step, values}`, where `timestamps[i] = start + i · step` (1 186 746 series,
  **27.37 %** of the 4 336 262 series; present in all 1 422 cases). The pilot read only
  `ser.get('timestamps')` and silently dropped the 1 186 746 grid series from the raw features. The
  module normalises both encodings to explicit timestamps (`seriesTimestamps`: the grid requires
  both keys, finite `start`, finite `step > 0`) so that every series enters the features. §5
  reconciles every formal reading with the pilot's disclosure: the difference is reported as a
  pilot defect, not averaged.

## 3. The fixed screen

- **33-literal grid** over the switch `head → x` (x a non-head candidate; q = head): topology
  (`ancestor`, `descendant`, `direct`, `depth-less`, `depth-greater`, `outdeg-greater`,
  `indeg-greater`), edge-latency ratios (`outlat-1.5/2/3`, `inlat-1.5/2/3`; edge ratio `post/pre`
  with `pre > 0`; `> 1.2` guard plus `≥ r × head`), recorded fingerprint onset (`fp-onset-present`,
  `fp-earlier`, `fp-earlier-250`, `fp-earlier-1000`, `fp-onset-le-1000`,
  `head-fp-onset-ge-1000`), raw telemetry onset and departure (`raw-onset-present`, `raw-earlier`,
  `raw-earlier-250`, `raw-earlier-1000`, `raw-onset-le-30000`, `head-raw-onset-ge-30000`,
  `raw-rel-ge-1`, `raw-rel-ge-2`, `raw-rel-1.5x-head`, `raw-onset-frac-ge-0.5`), and score/channel
  references (`score-ratio-ge-0.5`, `score-ratio-ge-0.8`, `nout-greater`, `head-score-le-1`).
- **Raw telemetry per service** (from all kept series, both encodings): `pre` values `t < inject`,
  `post` `t ≥ inject`; keep a series when `pre ≥ 4` and `post ≥ 2`; `mu = median(pre)`,
  `mad = median(|v − mu|)`, `scale = 1.4826·mad` → population std → `max(0.02·|mu|, 1e-9)`;
  `dep = |mp − mu| / scale`, `rel = |mp − mu| / (|mu| + 1e-9)`; `onsetSeries` = first post `t`
  with two consecutive samples satisfying `|v − mu| > 4·scale` and `rel > 0.2`, expressed as
  `t − inject`; aggregates `rawOnset = min` finite onset, `rawNOnset`, `rawMaxDep`, `rawMaxRel`.
- **528 conjunctions** = every unordered pair of distinct literals, label `A && B`; metrics are the
  565/566 formulas (`admitted`, `ceiling`, `repairs`, `breaks`, `breakEvenPrecision`,
  `ceilingPrecision`, `ceilingNet = repairs − breaks`). Decision rule (§3.6 of the
  pre-registration): **clears** = `repairs ≥ 1` and `ceilingPrecision ≥ 0.902439`; **supported** =
  `admitted ≥ 10` and `repairs ≥ 3`; **authorises** = clears and supported and
  `breakEvenPrecision ≤ 0.90`; otherwise the axis is **refused and closed** and the 567 hosted
  budget is not spent.

## 4. Readings (formal, all series)

Panel: 1 422 cases, 7 110 candidates, 56 880 channels, 22 misses, 16 of 22 in candidates. An
alternative has a finite recorded onset in all 1 422 cases and a finite raw onset in 1 421.

- **Single literals (diagnostics only), best by ceiling precision:** `head-score-le-1` 0.155172
  (58 admitted, 9 ceiling, 6 repairs, 45 breaks, net −39); `head-raw-onset-ge-30000` 0.075342
  (146, 11, 9, 131, net −122); `nout-greater` 0.038251 (183, 7, 5, 175); `descendant` 0.037815
  (714, 27, 11, 683); `depth-greater` 0.023229 (861, 20, 10, 833); `fp-onset-present` 0.022504
  (1 422, 32, 16, 1 384); `raw-onset-present` 0.021816 (1 421, 31, 16, 1 384); `score-ratio-ge-0.8`
  0.019868 (151, 3, 3, 141); `direct` 0.019048 (1 365, 26, 10, 1 330);
  `head-fp-onset-ge-1000` 0.018450 (1 084, 20, 9, 1 060); `score-ratio-ge-0.5` 0.018000 (500, 9,
  8, 484); `indeg-greater` 0.017841 (1 121, 20, 9, 1 095).
- **Best conjunction by ceiling precision: 0.333333**, a tie between
  `head-raw-onset-ge-30000 && head-score-le-1` (18 admitted, 6 ceiling, 4 repairs, 8 breaks,
  break-even 0.555556, net −4) and `nout-greater && head-score-le-1` (12, 4, 4, 8, break-even
  0.666667, net −4). Next: `raw-rel-1.5x-head && head-score-le-1` 0.227273 (22, 5, 3, 13, net
  −10); `inlat-2 && head-score-le-1` 0.166667 (12, 2, 2, 9); `descendant && head-score-le-1`
  0.156250 (32, 5, 2, 25).
- **Best supported conjunction: 0.333333** (the same tie; 248 conjunctions are supported —
  `admitted ≥ 10`, `repairs ≥ 3`). 512 of 528 conjunctions admit at least one case; 437 have
  `repairs ≥ 1`.
- **Largest repairs: 16** (`fp-onset-present && raw-onset-present`: 1 421 admitted, 31 ceiling, 16
  repairs, 1 384 breaks, break-even 0.984518, ceiling precision 0.021816, net −1 368).
- **Clearing the 0.902439 bar: none. Supported clearing: none. Authorising a hosted arm at 0.90:
  none. Verdict: REFUSED by the pre-registered kill rule.**

## 5. Pilot defect and formal-versus-disclosed reconciliation

`PREREGISTRATION_567.md` §6 disclosed a pilot that dropped the `start`/`step` series (27.37 % of
the corpus's series) from the raw features. Per §6 of the pre-registration, every difference is
reported here as a defect, not averaged:

| row | pilot (§6) | formal (all series) |
|---|---|---|
| `head-score-le-1` | 58 / 6 rep / 45 brk, 0.155172 | same |
| `nout-greater` | 183 / 5 / 175, 0.038251 | same |
| `descendant` | 714 / 11 / 683, 0.0378 | same (0.037815) |
| `fp-earlier-250` | 947 / 6 / 929, 0.0137 | same (0.013728) |
| `head-raw-onset-ge-30000` | 345 / 8 / 330, 0.0319 | 146 / 9 / 131, 0.075342 (ceiling 11) |
| `raw-earlier-1000` | 753 / 8 / 732, 0.0146 | 652 / 9 / 631, 0.016871 (ceiling 11) |
| `head-score-le-1 && nout-greater` | 12 / 4 / 8, 0.333333 | same |
| `descendant && head-score-le-1` | 32 / 2 / 25, 0.15625 | same |
| `head-raw-onset-ge-30000 && head-score-le-1` | 27 / 3 / 17, 0.222222 | 18 / 4 / 8, 0.333333 (ceiling 6) |
| `fp-onset-present && raw-onset-present` | 1 418 / 15 rep / 1 383 brk | 1 421 / 16 / 1 384 (ceiling 31) |
| conjunctions with `repairs ≥ 1` | 415 | 437 |
| supported conjunctions | not disclosed | 248 |

The topology and recorded-fingerprint rows reproduce the pilot exactly (they do not read raw
telemetry). Every row that reads raw onset/departure moves when the 1 186 746 grid series are
included: earlier raw onsets in the extra series pull both the head and the alternatives earlier,
so `head-raw-onset-ge-30000` admits fewer cases (345 → 146) with one more repair, and the best
conjunction pairs it with `head-score-le-1` at 18 admitted / 4 repairs / 8 breaks. The pilot's
`rawMaxRel` was capped at 10.0 in the pilot script; the module applies the pre-registered
formula without a cap. The verdict is unchanged under both readings: no conjunction clears
0.902439, none is supported clearing, none authorises an arm.

## 6. What this does and does not claim

- It is a screen over recorded evidence; it tests no model, estimates no model accuracy and changes
  no engine number.
- The grid is in-sample: the maximum of 528 conjunctions on one panel is an optimistic bound, not
  a deployed estimate; the thresholds (0.902439 bar, support 10 / repairs 3, break-even 0.90) were
  fixed before the run.
- The coverage bound (16 of 22 misses) caps repairs independently of any predicate.
- The schema defect is reported, not hidden: the pre-registration's field list omitted the second
  series encoding; the corpus contains both, and the module reads both.

## 7. Reproduction and verification

- Run: `pnpm exec tsx benchmarks/src/run-causal-order-screen.ts --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> --data-dir <rcabench/json> [--out <json>]`
  — exit 0; 1 m 56 s wall on this machine (streams one raw case at a time; holding all 1 422
  parsed prefixes live exceeds the default Node heap, which the first run hit as an OOM at 2 GB).
- Module coverage **100 % statements / 100 % branches / 100 % functions / 100 % lines** (v8, 45
  tests, no mocks); `benchmarks/vitest.config.ts` allow-list entry for
  `src/causal-order-screen.ts`.
- `pnpm verify` green: **508 files / 12 069 tests passed** (previous 507 / 12 024; +1 file / +45
  tests), Prettier clean, oxlint 0 errors, typecheck clean, scoring-contract digest
  `1b602084…` **byte-identical**, probes 3/3, boundary 14/14, exit 0. Engine digest
  `95dee7f767b7` (unchanged).
- No `src/` product change; no engine, weight or scoring change; cost ¥0.00 (no network, no model,
  no embedding).
