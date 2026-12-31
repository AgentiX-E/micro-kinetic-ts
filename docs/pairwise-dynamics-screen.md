# The FSE'26 pairwise cross-series dynamics screen — refused, and the axis is closed

Iteration 572. Pre-registered in `docs-repository:PREREGISTRATION_572.md` before the module was
written. No engine change, no `src/` change, digest `95dee7f767b7`; cost **¥0.00** (offline over
the raw corpus; no model, no embedding, no network call).

## 1. The question

Iterations 565–571 measured every per-service scalar the recorded corpus holds: folded
fingerprints, the logs-free raw prefix (trace topology, edge latency, raw metric onset), the
recorded artifacts, the base-anomaly shape, and the raw log stream (571, refused 0.087). Each of
those reduced a service's metrics to **its own** numbers.

**Never screened is a relation between two services' time series.** Every `case.json` carries, per
service, a set of ~5-second sampled series spanning ~4 minutes before and ~4 minutes after
`injectTimeMs`. Whether the candidate is the statistical leader of the head — earlier onset, earlier
peak, a positive-lag correlation with the head, a positive lead excess — is a pairwise dynamic no
recorded scalar encodes. This screen tests it as a fixed two-literal switch (`head → x`) over the
recorded five candidates, with the 566/567/571 row arithmetic and decision rule.

## 2. Data, join and signals

- **Panel.** `fingerprints.ndjson` joined to `per-case.ndjson` by `joinReadbackCases`: **1 422
  cases**, 7 110 candidates (five per case), 22 misses of which **16 have an accepted candidate
  among the five** (the 565 coverage bound). Every head has at least one defined bin
  (`headWithSignal=1 422`); **1 099** heads cross the onset threshold and **1 268** cases have at
  least one alternative that does.
- **Reader.** `readRawCasePrefix` streams each `case.json` up to the `"logs"` marker; `parseRawCase`
  validates the logs-free prefix (timestamps resolved from explicit arrays or `start + step`, the
  567 reader). One file at a time; all 1 422 parsed, exit 0.
- **Signal.** For one service: 48 post-injection bins of 5 s (`POST_BINS = 48`, `GRID_STEP_MS =
  5 000`), `bin(t) = floor((t − inj) / 5 000)`. A series contributes when `pre.length >= 4` and
  `post.length >= 2`; its baseline is `median`/MAD with 567's scale fallbacks (`1.4826·MAD`,
  population standard deviation, `max(0.02·|mu|, 1e-9)`); each post sample contributes
  `z = |v − mu| / scale` to its bin. The bin value is the mean `z` over all contributing samples, or
  `null` where none fell.
- **Pair features** (`head → x`, `LAG_BINS = 6`, `MIN_LAG_PAIRS = 10`): onsets (first bin of two
  consecutive bins `>= 4`), earliest peaks, Pearson correlation `corr(ℓ)` of `(x[k], h[k + ℓ])` over
  defined overlapping bins for `ℓ ∈ [−6, +6]`, `bestLag`/`bestCorr` (ties keep the earliest lag),
  `leadCorrMax` over `ℓ = 1…6`, `trailCorrMax` over `ℓ = −6…−1`, and `leadExcess = leadCorrMax −
  trailCorrMax`.

## 3. The fixed screen

The 18 pre-registered literals (see `docs-repository:PREREGISTRATION_572.md` §5 for the exact
predicates): `x-anomalous`, `x-quiet`, `x-leads-onset`, `x-leads-onset-2`, `x-lags-onset`,
`co-onset`, `x-peak-earlier`, `x-peak-earlier-2`, `x-peak-later`, `x-peak-higher`, `x-lead-corr`,
`x-lead-corr-hi`, `x-trail-corr`, `x-lag-pos`, `x-lag-pos-2`, `lead-excess-pos`, `lead-excess-hi`,
`corr-hi`; and all 153 unordered two-literal conjunctions. Singles are diagnostics only. Decision
rule (identical to §523/§566/§567/§571): **clears** = `repairs >= 1` and `ceilingPrecision >=
0.902439`; **supported** = `admitted >= 10` and `repairs >= 3`; **authorises** = clears and
supported and `breakEvenPrecision <= 0.90`; no clearing conjunction ⇒ **REFUSED**, the axis closes
with no threshold refit.

## 4. Readings

### Single literals (diagnostics only) — all 18 by ceiling precision

| literal              | admitted | ceiling | repairs | breaks | break-even | ceil-prec |    net |
| -------------------- | -------: | ------: | ------: | -----: | ---------: | --------: | -----: |
| `x-peak-later`       |    1 067 |      25 |      13 |  1 034 |   0.980319 |  0.023430 | −1 021 |
| `x-quiet`            |    1 239 |      20 |       5 |  1 206 |   0.985472 |  0.016142 | −1 201 |
| `x-lead-corr-hi`     |      193 |       2 |       1 |    190 |   0.989637 |  0.010363 |   −189 |
| `x-trail-corr`       |      783 |       8 |       2 |    767 |   0.987229 |  0.010217 |   −765 |
| `x-leads-onset-2`    |      307 |       3 |       3 |    299 |   0.973941 |  0.009772 |   −296 |
| `x-anomalous`        |    1 268 |      12 |      11 |  1 249 |   0.985804 |  0.009464 | −1 238 |
| `x-peak-higher`      |      856 |       8 |       4 |    840 |   0.985981 |  0.009346 |   −836 |
| `x-lag-pos-2`        |    1 131 |      10 |       4 |  1 110 |   0.986737 |  0.008842 | −1 106 |
| `x-lag-pos`          |    1 203 |      10 |       4 |  1 181 |   0.986700 |  0.008313 | −1 177 |
| `x-leads-onset`      |      363 |       3 |       3 |    355 |   0.977961 |  0.008264 |   −352 |
| `x-peak-earlier-2`   |      888 |       6 |       3 |    874 |   0.987613 |  0.006757 |   −871 |
| `x-peak-earlier`     |      936 |       6 |       3 |    922 |   0.988248 |  0.006410 |   −919 |
| `corr-hi`            |      787 |       5 |       2 |    770 |   0.982211 |  0.006353 |   −768 |
| `x-lead-corr`        |      833 |       4 |       1 |    820 |   0.987995 |  0.004802 |   −819 |
| `lead-excess-pos`    |      448 |       2 |       2 |    436 |   0.973214 |  0.004464 |   −434 |
| `x-lags-onset`       |      849 |       2 |       2 |    843 |   0.992933 |  0.002356 |   −841 |
| `co-onset`           |      269 |       0 |       0 |    265 |   0.985130 |  0.000000 |   −265 |
| `lead-excess-hi`     |       74 |       0 |       0 |     73 |   0.986486 |  0.000000 |    −73 |

### Conjunctions — top 15 by ceiling precision

| conjunction                        | admitted | ceiling | repairs | breaks | break-even | ceil-prec |  net |
| ---------------------------------- | -------: | ------: | ------: | -----: | ---------: | --------: | ---: |
| `x-trail-corr && lead-excess-pos`  |       24 |       1 |       1 |     23 |   0.958333 |  0.041667 |  −22 |
| `x-lead-corr-hi && lead-excess-pos`|       34 |       1 |       1 |     32 |   0.941176 |  0.029412 |  −31 |
| `x-quiet && x-peak-later`          |      802 |      16 |       5 |    776 |   0.981297 |  0.019950 | −771 |
| `x-lead-corr-hi && x-lag-pos-2`    |      114 |       2 |       1 |    111 |   0.982456 |  0.017544 | −110 |
| `x-lead-corr-hi && x-lag-pos`      |      117 |       2 |       1 |    114 |   0.982906 |  0.017094 | −113 |
| `x-leads-onset-2 && x-peak-later`  |      133 |       2 |       2 |    127 |   0.954887 |  0.015038 | −125 |
| `x-peak-higher && x-lead-corr-hi`  |       70 |       1 |       0 |     69 |   1.000000 |  0.014286 |  −69 |
| `x-peak-later && x-lead-corr-hi`   |       75 |       1 |       1 |     73 |   0.973333 |  0.013333 |  −72 |
| `x-leads-onset && x-peak-later`    |      159 |       2 |       2 |    153 |   0.962264 |  0.012579 | −151 |
| `x-lead-corr-hi && x-trail-corr`   |      171 |       2 |       1 |    169 |   0.994152 |  0.011696 | −168 |
| `x-quiet && x-trail-corr`          |      527 |       6 |       0 |    513 |   0.984820 |  0.011385 | −513 |
| `x-peak-earlier-2 && x-lead-corr-hi`|     89 |       1 |       0 |     88 |   1.000000 |  0.011236 |  −88 |
| `x-peak-later && x-lag-pos-2`      |      627 |       7 |       3 |    613 |   0.984051 |  0.011164 | −610 |
| `x-anomalous && x-peak-later`      |      812 |       9 |       8 |    795 |   0.980296 |  0.011084 | −787 |
| `x-peak-earlier && x-lead-corr-hi` |       92 |       1 |       0 |     91 |   1.000000 |  0.010870 |  −91 |

- **Supported conjunctions** (`admitted >= 10`, `repairs >= 3`): **15**. The best is
  `x-quiet && x-peak-later` at 802 admitted / 5 repairs / 776 breaks, ceiling precision
  **0.019950**; the largest repair count is **8** (`x-anomalous && x-peak-later`, 812 admitted,
  795 breaks, net −787).
- **142 of 153** conjunctions admit at least one case (11 admit none); **74** have `repairs >= 1`.
- **Clearing 0.902439: none. Supported clearing: none. Authorising at 0.90: none.**
  Best ceiling precision **0.041667** (`x-trail-corr && lead-excess-pos`), best supported
  **0.019950** (`x-quiet && x-peak-later`), max repairs **8**.
- **Verdict: REFUSED by the pre-registered kill rule.**

## 5. Mechanism — why pairwise dynamics do not separate the truth

The direction of the lead is the wrong way round on this corpus. The two literals that credit the
affected side — the candidate that peaks later than the head (`x-peak-later`, 1 067 admitted, 13
repairs, 1 034 breaks) and the candidate that never crosses the onset threshold (`x-quiet`, 1 239
admitted, 5 repairs, 1 206 breaks) — break nearly every case they admit. Literals that credit the
candidate as the leader are both rarer and weaker: `x-leads-onset` admits 363 and breaks 355;
`x-lead-corr-hi` admits 193 and breaks 190; the conjunction that demands lead correlation **and** a
positive lead excess admits 24 cases, repairs 1 and breaks 23.

The corpus's metric series are a broadcast of the fault: the caller (the head the engine ranks
first) carries the largest and earliest visible anomaly, and the affected service moves later or
not at all. A lead-lag correlation exists — `corr-hi` admits 787 — but its sign does not name the
cause; conditioning on the sign selects against the truth. The best pair reaches 0.042 ceiling
precision, a factor of twenty-one below the 0.902439 bar.

## 6. What this does and does not claim

- It is a screen over recorded raw evidence; it tests no model, estimates no model accuracy,
  changes no engine number, weight or default.
- The 16-of-22 coverage bound caps repairs independently of any predicate.
- The grid is in-sample: the maximum over 153 conjunctions is an optimistic bound. Even that
  bound is 0.042, so the refusal is not a threshold artefact.
- With 571 and 572 the recorded corpus has **no unscreened surface left**: metrics, trace edges,
  failed edges, latency, logs-free prefix, folded fingerprints and raw logs have all been measured
  under pre-registration.

## 7. Decision, reproduction and verification

Per `docs-repository:PREREGISTRATION_572.md` §6 the refusal **closes the FSE'26 pairwise
cross-series dynamics axis**: no threshold refit, no follow-up lag or correlation literal fitted on
the same 22 misses. No engine change, no `src/` change; engine digest `95dee7f767b7`.

```
pnpm exec tsx benchmarks/src/run-pairwise-dynamics-screen.ts \
  --fingerprints <fingerprints.ndjson> --per-case <per-case.ndjson> \
  --data-dir <rcabench/json> [--out <json>]
```

- `benchmarks/src/pairwise-dynamics-screen.ts` (25 unit tests, **100 / 100 / 100 / 100**
  statements / branches / functions / lines, v8, no mocks), runner
  `benchmarks/src/run-pairwise-dynamics-screen.ts` (1 m 55.9 s wall, exit 0, 1 422 cases, logs-free
  prefix streamed one file at a time, 80.4 s user / 11.4 s system, 79 % CPU, ~701 MB max RSS),
  allow-list entry.
- `pnpm verify` green: **514 files / 12 187 tests**, Prettier clean, oxlint 0 errors, typecheck
  clean, scoring-contract digest `80512ad00abc35a93282770bcb05acb7e55a98bc44dd22780cb6378ca02f9550`
  (`byte-identical=true`, probes 3/3, boundary 14/14, host-boundary 0 violations).
- `pnpm coverage` green: overall **99.60 / 98.56 / 99.54 / 99.73 %** (statements / branches /
  functions / lines); `pairwise-dynamics-screen.ts` **100 / 100 / 100 / 100** (25 tests).
- Cost **¥0.00**, 0 tokens, no model/embedding/network call.
