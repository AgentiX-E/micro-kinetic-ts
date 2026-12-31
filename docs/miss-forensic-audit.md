# The FSE'26 miss-level forensic audit — arithmetic exact, replay bit-identical, no engine defect; a pre-registration replay defect found and corrected

Iteration 573. Pre-registered in `docs-repository:PREREGISTRATION_573.md` before the module was
written; the erratum for its replay command is `docs-repository:PREREGISTRATION_573_ERRATUM.md`.
No engine change, no `src/` change, engine digest `95dee7f767b7`; cost **¥0.00** (offline; no model,
no embedding, no network call).

## 1. The question

After eight closed evidence axes (§508–§529) the recorded corpus has no unscreened surface left,
and 22 of 1 422 FSE'26 cases remain misses (published order 1 400 / 1 409 / 1 416 = 98.45 / 99.09 /
99.58 %). Every one of the 22 has `pool = 49`, `2 <= truthRank <= 23`, and an accepted candidate
present in the pool. This iteration asks a different question from every screen before it: is
there an **implementation or design defect** in the engine's own computation on those 22 cases —
arithmetic, tie-break, float accumulation, truncation, stale cache, ordering — that explains any
miss? It is an audit, not a refit; no weight, gate, predicate or engine option changes.

## 2. Instruments (fixed in the pre-registration)

- **A — fresh full-corpus replay.** The shipped runner on the full 1 422-case corpus writing fresh
  per-case verdicts and a fresh terms dump, compared field-by-field on the nine published row
  fields (`datapack`, `faultType`, `accepted`, `ranked`, `truthRank`, `pool`,
  `truthAnomalyBefore`, `top1Score`, `top2Score`) with the recorded reference
  (`an546/fse2/fse26-per-case.ndjson`).
- **B — independent recomposition on the 22 misses.** A new pure module with no engine or
  benchmark scoring import (`benchmarks/src/miss-forensic-audit.ts`) re-sums every candidate's
  score `Σ_t (w_t ?? 0)·(s_t ?? 0)` in three orders (dump, term-name-sorted, Kahan), compares with
  the dumped `score`, recomputes `ranked` / `truthRank` / `pool` / `top1Score` / `top2Score` from
  the dump alone, re-derives the score-sorted order `(score desc, id asc)`, and probes for ties
  (`|Δ| <= 1e-12`) and sub-`1e-6` margins.
- **C — FSE-072 propagation taxonomy.** Per the pre-registered operationalisation
  (`benchmarks/src/miss-taxonomy.ts`): pre `[t0−240 s, t0)`, post `[t0, t0+240 s)`; per-service
  maximum ratio of post mean over pre mean across every metric series and the `ERROR`-log count
  rate; pronounced when ratio `> 2`; Type II no pronounced service; Type III an outside pronounced
  service with outside max exceeding inside max; else Type I.
- **Defect criteria** D1 arithmetic (`|Σw·s − score| > 1e-9·max(1, |score|)`), D2 recomputed field
  differs from fresh or recorded, D3 any of the 1 422 replay rows differs, D4 accepted candidate
  tied with the head under the documented id-ascending tie-break, D5 accepted missing from the
  pool or `truthRank`/`pool` inconsistent. Finding F1 (not a defect) is a score-sorted head that
  would be accepted where the published head is not.

## 3. Instrument B — arithmetic, recomposition and order on the 22 misses

- **Score recomposition.** Across all candidates of the 22 misses and all three summation orders
  `max |Σw·s − score| = 4.441e-16`, `max relative = 3.756e-16`; **0** candidate mismatches, **0**
  null scores. Every score is the double-precision dot product of its dumped terms.
- **Recomputation.** `ranked`, `truthRank`, `pool` (49 everywhere), `top1Score`, `top2Score`
  recomputed from the dump match the recorded row on all 22 cases.
- **Ties and margins.** No accepted candidate lies within `1e-12` of the head (`tiedAccepted`
  empty on all 22); the head-over-best-accepted margin ranges from **0.022787**
  (`ts3-mysql-delay-lqx2zv`, rank 2) to **2.671571** (`ts3-ts-config-service-corrupt-7r594z`,
  rank 5); no margin falls inside the `1e-6` rounding bin (`roundingRisk` false on all 22).
- **Score-sorted order.** Sorting by `(score desc, id asc)` changes the head on 4 of 22 cases
  (`bp5k94`, `5z9zfl`, `99sdlj`, `b5qvk5`), and in none of the four is either head accepted
  (`scoreSortedIsHit` false throughout) — **F1 does not hold on any case**.
- **D1, D4, D5: false. F1: none.**

## 4. Instrument A — the as-run replay and the defect it exposed

Run verbatim as pre-registered (no `--fault-free-profile`):

- 1 422/1 422 cases, exit 0, 40 m 50 s wall; Top@1 **1 395 / 1 422 = 98.10 %**, Top@3 1 409,
  Top@5 1 416.
- Against the recorded reference: **1 327 rows match, 95 rows differ** — `ranked` on 95 (56
  tail-only reorderings, 34 with `top2Score` also changed, 5 with `truthRank` 1↔2 and `top1Score`
  changed), `top2Score` 39, `truthRank` 5, `top1Score` 5. D3 holds; D2 holds on one case
  (`ts0-ts-travel-plan-service-time-rjdx4x`, tail swap) through the recorded row.
- **Mechanical reading of the pre-registered rule: D2 and D3 hold → DEFECT FOUND.**

**Root cause — the replay command, not the engine.** The recorded reference was produced by the
published benchmark surface (`fse26-benchmark.yml`), which always supplies a fault-free profile;
the recorded config line carries `faultFreeProfileDigest=d13793d135e3900e
containmentExcursions=measured`. The 573 pre-registration's Instrument A command omitted
`--fault-free-profile`, and exactly **two** config fields differ between the two runs
(`faultFreeProfileDigest` `d13793d135e3900e` vs `none`; `containmentExcursions` `measured` vs
`absent`). The runner itself warns on the omission: *"containmentOrder is on and no
--fault-free-profile was supplied, so the pass has no excursions and cannot reorder anything.
Measured cost of this state on the FSE 26 corpus: 1 141 against 1 156 Top@1 (15 cases, 1.06 pp)."*
The observed 5-case Top@1 difference is a subset of that documented 15-case cost, and all 95 diffs
are tail-orderings of near-tied candidates and their top-2 score, which is exactly what the
containment pass moves when it has excursions. **The defect is in the 573 pre-registration's
replay command (an instrument defect), not in the engine.**

## 5. Matched replay — disclosed deviation and result

After the as-run outcome, a supplementary replay was run with the one missing flag
(`--fault-free-profile`, file sha256 prefix `d13793d135e3900e`, identical to the recorded config
digest), declared as a deviation in `docs-repository:PREREGISTRATION_573_ERRATUM.md` and reported
beside the as-run reading rather than in place of it:

- 1 422/1 422 cases, exit 0, 40 m 38 s wall; config now identical to the recorded configuration on
  every field; Top@1 **1 400 / 1 422 = 98.45 %**, Top@3 1 409, Top@5 1 416 — the published
  numbers.
- **The fresh per-case verdict file is byte-identical to the recorded reference** (`cmp` clean over
  1 422 rows); the audit reads **1 422 / 1 422 matched, 0 mismatches, order identical**.
- **D1–D5 all false, F1 empty → NO DEFECT.** Instrument B's numbers are unchanged (the terms dump
  is the same configuration); the arithmetic, recomposition, tie and margin findings of §3 stand.
- The audit runner took 16.4 s on the as-run files and 8.5 s on the matched files (22 cases ×
  ~30 MB `case.json` read once each for Instrument C).

## 6. Instrument C — FSE-072 propagation classes, and the limit of the classifying rule

| datapack | faultType | head | accepted-best | rank | margin | class | pronounced in/out |
|---|---|---|---|---:|---:|:--:|---|
| `ts0-ts-station-service-bandwidth-bp5k94` | NetworkBandwidth | `ts-consign-service` | `ts-station-service` | 9 | 0.075049 | III | 1/37 |
| `ts0-ts-travel-plan-service-time-rjdx4x` | TimeSkew | `ts-route-service` | `ts-travel-plan-service` | 2 | 0.056465 | III | 1/43 |
| `ts1-ts-consign-service-time-hslmgs` | TimeSkew | `ts-travel-service` | `ts-consign-service` | 6 | 0.708368 | III | 1/43 |
| `ts1-ts-route-service-corrupt-5z9zfl` | NetworkCorrupt | `ts-basic-service` | `ts-route-service` | 3 | 0.336186 | I | 1/10 |
| `ts1-ts-seat-service-partition-gtmt4k` | NetworkPartition | `ts-order-service` | `ts-seat-service` | 5 | 0.556217 | III | 1/21 |
| `ts1-ts-travel2-service-request-replace-method-s99vbn` | HTTPRequestReplaceMethod | `ts-route-plan-service` | `ts-travel2-service` | 4 | 1.108931 | III | 1/38 |
| `ts1-ts-ui-dashboard-partition-99sdlj` | NetworkPartition | `ts-train-service` | `ts-ui-dashboard` | 23 | 0.483820 | I | 2/35 |
| `ts2-ts-consign-service-bandwidth-x9qdzm` | NetworkBandwidth | `ts-food-service` | `ts-consign-service` | 3 | 0.633910 | I | 1/32 |
| `ts2-ts-food-service-bandwidth-b5qvk5` | NetworkBandwidth | `ts-order-service` | `ts-food-service` | 8 | 0.135926 | I | 2/41 |
| `ts2-ts-station-service-dns-nn49s2` | DNSRandom | `ts-order-service` | `ts-station-service` | 4 | 0.125161 | III | 1/42 |
| `ts3-mysql-delay-lqx2zv` | NetworkDelay | `ts-inside-payment-service` | `ts-order-service` | 2 | 0.022787 | I | 1/25 |
| `ts3-ts-basic-service-partition-w5hbjw` | NetworkPartition | `ts-consign-price-service` | `ts-travel-service` | 5 | 0.523729 | I | 2/46 |
| `ts3-ts-config-service-corrupt-7r594z` | NetworkCorrupt | `ts-seat-service` | `ts-config-service` | 5 | 2.671571 | I | 1/42 |
| `ts4-ts-basic-service-bandwidth-fn4pnv` | NetworkBandwidth | `ts-ui-dashboard` | `ts-preserve-service` | 3 | 1.342803 | III | 0/18 |
| `ts4-ts-route-plan-service-bandwidth-q5lcsx` | NetworkBandwidth | `ts-ui-dashboard` | `ts-travel-service` | 3 | 1.097557 | I | 1/33 |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | NetworkBandwidth | `ts-ui-dashboard` | `ts-travel-plan-service` | 16 | 1.614569 | III | 1/21 |
| `ts4-ts-seat-service-bandwidth-k2bwt2` | NetworkBandwidth | `ts-travel2-service` | `ts-seat-service` | 11 | 2.182901 | III | 0/7 |
| `ts4-ts-seat-service-request-replace-method-9wfmmb` | HTTPRequestReplaceMethod | `ts-travel2-service` | `ts-seat-service` | 5 | 2.319783 | III | 1/16 |
| `ts4-ts-security-service-bandwidth-cs99dm` | NetworkBandwidth | `ts-ui-dashboard` | `ts-preserve-service` | 2 | 0.902129 | I | 2/4 |
| `ts4-ts-station-service-bandwidth-nfljv5` | NetworkBandwidth | `ts-travel-service` | `ts-basic-service` | 4 | 1.687353 | III | 1/21 |
| `ts6-ts-basic-service-corrupt-zg68ql` | NetworkCorrupt | `ts-travel-plan-service` | `ts-basic-service` | 3 | 0.056844 | III | 1/34 |
| `ts7-ts-basic-service-bandwidth-mgb7rl` | NetworkBandwidth | `ts-ui-dashboard` | `ts-basic-service` | 2 | 0.887685 | III | 1/16 |

- Counts over the 22 misses: **Type I 9, Type II 0, Type III 13**. Fault-type composition:
  NetworkBandwidth 10, NetworkCorrupt 3, NetworkPartition 3, TimeSkew 2, HTTPRequestReplaceMethod
  2, DNSRandom 1, NetworkDelay 1.
- **Limit of the rule, stated plainly.** With a zero pre-window mean and any positive post mean the
  ratio is `+∞`, and on this corpus 21 of the 22 misses have at least one outside service whose
  ratio is `+∞` (`outsideMax = +∞`); 9 of the 22 also have an inside `+∞`. The class split is
  therefore decided on `+∞` ties and on the finite-ratio cases; it is **not** a robust
  reproduction of Fang et al.'s published 68 / 18 / 14 split, whose symptom definition needs an
  absolute floor or a dispersion term for zero baselines. The reading measures the ratio convention
  at least as much as the fault-propagation class, and no conclusion is drawn from the split
  beyond recording it; a revised classifier is a 574 candidate, not a 573 refit.

## 7. Decision, what it claims and what 574 does

- **As-run pre-registered reading:** D2 (1 case) and D3 (95 rows) hold → mechanically DEFECT FOUND.
- **Root cause of that reading:** the pre-registration's Instrument A command omitted the
  `--fault-free-profile` flag that the published benchmark surface always supplies; the recorded
  reference carries its digest (`d13793d135e3900e`) and `containmentExcursions=measured`. Two
  config fields differed; a 5-case Top@1 shift is inside the runner's own documented 15-case cost.
- **After correcting the instrument (deviation disclosed in the erratum):** the same runner with
  the published profile reproduces the recorded verdict file **byte-for-byte** over 1 422 rows;
  D1–D5 are all false, F1 is empty, the arithmetic closes to 4.4e-16, and the recomposition is
  exact. **No engine defect exists on the 22 misses; they are a residual of the corpus, not of
  the implementation.**
- **574** opens as a TDD instrument fix, not an engine change: give the audit runner an optional
  recorded/fresh **results-config provenance** check that fails loudly on a config mismatch
  instead of surfacing as D3, add a top-level erratum reference to the pre-registration template,
  and re-pre-register Instrument C with a floored symptom ratio before it is used as a
  paper-comparable taxonomy.
- This document is descriptive of the recorded engine only; it authorises no weight, gate or
  threshold change, and no hosted spend.

## 8. Reproduction and verification

```
# matched replay (published configuration)
pnpm exec tsx benchmarks/src/run-fse26.ts --data-dir /root/rcabench/json \
  --fault-free-profile <fault-free-profile.json> \
  --output <fresh.json> --per-case-out <fresh-per-case.ndjson> \
  --terms-dump <fresh-terms.ndjson>

# audit (Instruments B and C; Instrument A comparison)
pnpm exec tsx benchmarks/src/run-miss-forensic-audit.ts \
  --recorded <fse26-per-case.ndjson> --fresh <fresh-per-case.ndjson> \
  --fresh-dump <fresh-terms.ndjson> --data-dir /root/rcabench/json --out <audit.json>
```

- New modules: `benchmarks/src/miss-forensic-audit.ts`, `benchmarks/src/miss-taxonomy.ts`
  (unit tests `benchmarks/__tests__/miss-forensic-audit.test.ts` 23 tests and
  `benchmarks/__tests__/miss-taxonomy.test.ts` 22 tests; **100 / 100 / 100 / 100** statements /
  branches / functions / lines, v8, no mocks), runner
  `benchmarks/src/run-miss-forensic-audit.ts`, allow-list entries. No `src/` change; engine
  digest `95dee7f767b7`.
- `pnpm verify` green: **516 files / 12 232 tests**, Prettier clean, oxlint 0 errors, typecheck
  clean, scoring-contract digest
  `80512ad00abc35a93282770bcb05acb7e55a98bc44dd22780cb6378ca02f9550` (`byte-identical=true`,
  probes 3/3, boundary 14/14, host-boundary 0 violations, 87 scanned files). `pnpm coverage` green:
  overall **99.60 / 98.57 / 99.55 / 99.74 %** (statements / branches / functions / lines); both new
  modules **100 / 100 / 100 / 100**. Register test 15/15 after adding §530; the corpus-assembly
  census names the new runner in `benchmarks/__tests__/corpus-assembly.test.ts`.
- Cost **¥0.00**, 0 tokens, 0 model / embedding / network calls.
