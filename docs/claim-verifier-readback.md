# The claim-verifier readback on FSE'26 recorded fingerprints

Iteration 565. Pre-registered in `docs-repository:PREREGISTRATION_565.md` before the module was
written. No engine change, no `src/` change, digest `95dee7f767b7`; cost **¥0.00** (offline over the
recorded fingerprints dump and per-case artifact; no model call, no embedding call, no network).

## 1. The question

Iteration 564 priced the LLM/agent switch arm by gate: the tightest break-even on the 1 422-case
FSE'26 panel is **0.902439** (`margin-band:0.1`: 41 opened = 4 misses + 37 hits) and no gate is
reachable at the 0.90 reference line (register §521). The proposed next lever was an **abstain-first
content verifier**: a proposer names a candidate and a claim quoting recorded evidence, and the
mechanical verifier admits the claim only when every field of it is true against the recorded
fingerprint. This iteration prices that verifier offline, before a token is spent: what the
product's `verifyClaim` actually admits on the recorded evidence (Part A), and whether any
pre-registered content claim family over the recorded fingerprints can clear the 564 bar (Part B).

## 2. Data and join

- **Fingerprints dump** (`an546/agentic/measure/fingerprints.ndjson`, 1 422 cases): per case
  `datapack`, `faultType`, `injectTimeMs`, `candidates[5]` (rank `0..4`, `service`, `score`,
  `channels[8]` with `label`, `pre`, `post`, `band [lo, hi]`, `rate`, `onset`) and `census`. A
  `null` `onset` is read as absent (the converter writes `null` for "the channel never left its
  band").
- **Per-case artifact**: the same answer records 554–564 read (`datapack`, `faultType`,
  `accepted[]`, `ranked[]`, `truthRank`).
- **Join**: every fingerprint needs a per-case and every per-case a fingerprint; no duplicate; at
  least two candidates; ranks exactly `0..n−1`; `candidates[0].service === ranked[0]`. The parser
  refuses non-finite numbers, malformed bands (`low > high`), rates outside `[0, 1]`, malformed
  onsets and malformed census counters. On the panel: **1 422 cases, 7 110 candidates, 56 880
  channels, 22 misses**, of which **16 have an accepted candidate among the five recorded
  candidates** (the coverage bound of any switch restricted to the recorded posterior).

## 3. Part A — what `verifyClaim` admits on the truthful claim lattice

`verifyClaim` from `src/ai/agent/hypothesis-space.ts` is imported from the product index (never
re-implemented). The **truthful claim lattice** pairs every ordered `(r, k)` of distinct recorded
candidates with every channel label in the union of the two candidates' labels and every statistic
in `{post, delta, onset}`, quoting `r`'s own recorded value, band and rate (when `r` lacks the
label, the claim carries `observed = NaN`, `band = [0, 0]` and no rate).

| verdict family | claims | share |
|---|---:|---:|
| admitted (`ok`) | 272 170 | 25.37 % |
| `channel-not-observed-on-both` | 390 084 | 36.37 % |
| `unknown-channel` | 390 084 | 36.37 % |
| `removed-candidate-is-inside-its-band` | 13 404 | 1.25 % |
| `unsupported-statistic` | 6 902 | 0.64 % |
| `unknown-candidate` / `same-candidate` / band, value or rate disagreement | 0 | 0 % |
| **total** | **1 072 644** | 100 % |

Switch pairs `(remove = head, keep = slot i)` admit at least one truthful claim on **1 310 / 1 265 /
1 235 / 1 220** of 1 422 cases for slots 1–4; the union is **1 411 of 1 422 cases**.

**Reading.** The product verifier is a fabrication filter, not a decision rule: on truthful claims it
admits a quarter of the lattice and almost every case (1 411 / 1 422) admits a claim on at least one
non-head candidate, because the head nearly always carries a channel whose recorded `post` is outside
its band. Admission alone therefore selects almost nothing — any selectivity has to come from the
**content** of the claim, which Part B prices.

## 4. Part B — the 20 pre-registered content claim families

Per candidate, over the recorded fingerprint: `outOfBand` (post strictly outside `[lo, hi]`);
`informative` (out of band and `rate ≤ 0.9`); `nout` / `ninf` = the two counts; `excursion` = Σ
`max(0, post − hi, lo − post) / (hi − lo)` (raw departure for a degenerate band); `onsetMin` =
earliest finite onset (`null` → `+∞` for comparisons). For a switch `head → x`, the family
predicate decides whether `x` is in the case's admission set `A(c)`. `breakEven` = the engine's own
accuracy on the admitted cases (`admittedHits / admitted`) — the 564 break-even formula;
`ceil-prec` = `ceiling / admitted`, where `ceiling` counts admitted cases whose admission set
contains an accepted candidate.

| family | admitted | hits | misses | ceiling | repairs | breaks | break-even | ceil-prec | net |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `verify-only` | 1 411 | 1 389 | 22 | 29 | 15 | 1 375 | 0.984408 | 0.020553 | −1 360 |
| `contrast` | 92 | 92 | 0 | 0 | 0 | 92 | 1.000000 | 0.000000 | −92 |
| `reverse-contrast` | 1 | 1 | 0 | 0 | 0 | 1 | 1.000000 | 0.000000 | −1 |
| `out-dominance:1` | 183 | 177 | 6 | 7 | 5 | 175 | 0.967213 | **0.038251** | −170 |
| `out-dominance:2` | 116 | 111 | 5 | 3 | 3 | 111 | 0.956897 | 0.025862 | −108 |
| `out-dominance:3` | 77 | 75 | 2 | 1 | 1 | 75 | 0.974026 | 0.012987 | −74 |
| `out-dominance:4` | 49 | 47 | 2 | 1 | 1 | 47 | 0.959184 | 0.020408 | −46 |
| `info-dominance:1` | 387 | 378 | 9 | 9 | 6 | 375 | 0.976744 | 0.023256 | −369 |
| `info-dominance:2` | 294 | 287 | 7 | 6 | 4 | 285 | 0.976190 | 0.020408 | −281 |
| `info-dominance:3` | 220 | 214 | 6 | 6 | 4 | 212 | 0.972727 | 0.027273 | −208 |
| `info-dominance:4` | 146 | 141 | 5 | 4 | 3 | 140 | 0.965753 | 0.027397 | −137 |
| `excursion-ratio:2` | 747 | 733 | 14 | 9 | 5 | 729 | 0.981258 | 0.012048 | −724 |
| `excursion-ratio:4` | 502 | 490 | 12 | 8 | 5 | 487 | 0.976096 | 0.015936 | −482 |
| `earlier-onset` | 967 | 956 | 11 | 14 | 6 | 948 | 0.988625 | 0.014478 | −942 |
| `info-floor:6` | 379 | 370 | 9 | 8 | 5 | 367 | 0.976253 | 0.021108 | −362 |
| `info-floor:7` | 374 | 365 | 9 | 8 | 5 | 362 | 0.975936 | 0.021390 | −357 |
| `info-floor:8` | 369 | 360 | 9 | 7 | 4 | 357 | 0.975610 | 0.018970 | −353 |
| `out-floor:6` | 182 | 176 | 6 | 6 | 4 | 174 | 0.967033 | 0.032967 | −170 |
| `out-floor:7` | 179 | 173 | 6 | 6 | 4 | 171 | 0.966480 | 0.033520 | −167 |
| `out-floor:8` | 179 | 173 | 6 | 6 | 4 | 171 | 0.966480 | 0.033520 | −167 |

**Reading.** **No family is reachable at the 0.90 reference line and none clears the 0.902439 bar.**
The best ceiling precision over all 20 families is **0.038251** (`out-dominance:1`: 7 of 183
admitted cases reachable), two orders of magnitude below the bar; the largest repair count is
**15** (`verify-only`), and it costs 1 375 breaks. Every family's `ceil-prec` is at most 0.038 and
its ceiling net is negative. The structural reason is visible in two numbers: the recorded posterior
truncates the accepted candidate out of the five candidates on 6 of 22 misses (coverage bound 16),
and among the candidates that are recorded an accepted one is rare — the engine's head is right on
98.45 % of the panel, and the content features (out-of-band counts, informative rates, excursion,
earliest onset) do not separate the remaining 16 accessible misses from the hits.

## 5. Verdict

The claim-verifier gate family over the recorded fingerprints is **REFUSED by its own pre-registered
kill rule** (register §522):

- Part A: the mechanical verifier admits 272 170 of 1 072 644 truthful claims and a switch claim on
  1 411 of 1 422 cases — it refuses fabrication, not judgement, and cannot gate by itself.
- Part B: all 20 pre-registered content families fail both criteria — 0 reachable at 0.90, 0
  clearing the 0.902439 bar; best ceiling precision 0.038251, max repairs 15.
- Consequence: no hosted arm of this design on this panel is authorised, so the 566 hosted budget
  is **not** spent on it. Any later hosted arm must clear the 564 kill criterion on its own gate
  or bring an admission mechanism outside this fingerprint claim grammar.

## 6. What this does and does not claim

- It is a census and a screen over recorded evidence. It does not test a model, does not estimate a
  model's accuracy, and changes no engine number.
- `ceilingPrecision` is the optimistic admitted precision of a family when every admitted case is
  proposed on and the pick inside `A(c)` is the best one; it is an upper bound for any proposer
  restricted to the recorded five-candidate posterior, and the coverage bound (16 of 22 misses)
  caps repairs independently of the verifier.
- The 0.90 line is the 564 reference, not a bound; the primary results are the 20 admission
  readings and the kill rule.

## 7. Reproduction and pilot disclosure

- `pnpm exec tsx benchmarks/src/run-claim-verifier-readback.ts --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> [--out <json>]`
  (0.8 s wall on this machine; exit 0).
- Module coverage 100 % statements / 100 % branches / 100 % functions / 100 % lines (56 tests, v8,
  no mocks); `pnpm verify` green; scoring-contract digest byte-identical.
- Pilot reads before the pre-registration are listed in `docs-repository:PREREGISTRATION_565.md`
  §6; the module reproduces every one of them exactly (1 072 644 claims; 272 170 admitted; 800 474
  refused; per-slot 1 310 / 1 265 / 1 235 / 1 220; verify-only 1 411; best ceiling precision
  0.038251; max repairs 15; zero reachable; zero clearing).
