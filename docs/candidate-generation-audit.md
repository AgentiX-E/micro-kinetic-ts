# The candidate-generation audit — coverage-out six, pool of 49, selector defect census

Iteration 568. Pre-registered in `docs-repository:PREREGISTRATION_568.md` before the module was
written. Audit only: no engine change, no `src/` change, no arm, no threshold fitted. Engine digest
`95dee7f767b7`; cost **¥0.00** (offline over the recorded artifacts and six logs-free raw
prefixes; no model, no embedding, no network).

## 1. The question

Four decision layers over the recorded five candidates are closed on the 22 FSE'26 misses (§521
uncertainty gates 0/16; §522 claim gate and 20 content families 0/20; §523 1 596 conjunctions
0 clearing; §524 528 raw causal-ordering conjunctions 0 clearing). The 22 split by whether the
accepted service is among the recorded five: **16 are** (`truthRank` 2–5), **6 are not**
(`truthRank` 6, 8, 9, 11, 16, 23 in the 49-service pool). This iteration reads the
candidate-generation layer itself — the selector, the pool, the width ladder, and the measurement
status of the accepted services outside the five — and answers whether a **defect** of that layer
explains the six or they are a continuation of the closed ranking axes.

## 2. Data and join

- `per-case.ndjson` (1 422 rows): `accepted`, `ranked` (published top 5), `truthRank`.
- `terms.ndjson` (1 422 rows × 49 candidates × 27 term triples): contribution `weight × value`,
  `0` when either is `null`. The terms vocabulary is read with **no whitelist** (`restart` and
  `latencyMagnitude` entered after the 563 dump's 25 names; `parseTermsAudit` accepts any name).
- `depth.ndjson` (1 422 rows): `top` = full pool order with scores.
- Raw prefixes for the 6 coverage-out cases read by the 567 reader
  (`readRawCasePrefix`/`parseRawCase`, logs-free prefix) and featurised by the 567
  `rawServiceFeatures`, so this audit and §524 share one definition of a measured service.

## 3. Definitions

- **decisive term** of a miss: head = `ranked[0]`, truth = highest-scoring accepted candidate;
  `Δ(t) = c_head(t) − c_truth(t)`; decisive = `argmax_t Δ(t)` (ties by term name ascending).
- **coverage**: `recorded` when `accepted ∩ ranked ≠ ∅`; `outside` otherwise.
- **width ladder**: hits at `k` = cases whose first accepted candidate has pool index `< k`
  (`depth < k`), i.e. the recall of a `k`-wide window over the pool order.
- **selector integrity**: absent truths (`truthRank < 1`), whether `ranked` equals the first five
  ids of `depth.top`, pool-size histogram.
- **measurement state** of an accepted service: `unmeasured` (`nseries = 0` or `rawMaxDep = null`),
  `unprofiled` (`rawMaxDep < 1`), `measured` otherwise.

## 4. Readings

Panel: **1 422 cases, 22 misses, coverage recorded 16 / outside 6**.

**Selector integrity.** `truthAbsent = 0` (every case has an accepted service in the pool — pool
recall 1 422/1 422); `ranked` equals the pool-order prefix five on **1 422/1 422** rows; pool width
**49 on 1 412** cases and **50 on 10**. The call graph is the metrics-keyed node set (50 keys on
the inspected cases); the one node missing from a 49-wide pool is excluded by the shipped
`log-evidence` admission (post-deduction self-anomaly zero and no log/restart evidence) — the
missing node is `kubernetes-endpoints` on 348 of the 1 412, `rabbitmq` on 15, another node
elsewhere — and it is never an accepted service (absent 0).

**Width ladder** (pool order, 1 422 cases): 1 400 / 1 404 / 1 409 / 1 412 / 1 416 / 1 417 / 1 418 /
1 419 / 1 420 / 1 421 / **1 422** at k = 1 / 2 / 3 / 4 / 5 / 6 / 8 / 9 / 11 / 16 / 23. The six
coverage-out misses enter the window at ranks 6, 8, 9, 11, 16, 23; a 23-wide window is the first
that covers the panel completely. This is a **presentation** reading: `Top@1` is decided at rank 1
and does not move with the window width.

**Decisive terms over all 22 misses** (18/22 attribution-led): `fanout` 5, `lat` 5, `logTransfer`
3, `selfAnomalyLog1p` 3, `dualFamily` 2, `log` 2, `failedEdge` 1, `labelPrior` 1.

**The coverage-out six** (head vs truth, gap, decisive term):

| datapack | fault | rank | head → truth | gap | decisive |
|---|---|---:|---|---:|---|
| `ts0-ts-station-service-bandwidth-bp5k94` | NetworkBandwidth | 9 | `ts-consign-service` → `ts-station-service` | 0.075 | `selfAnomalyLog1p` 0.0421 |
| `ts1-ts-consign-service-time-hslmgs` | TimeSkew | 6 | `ts-travel-service` → `ts-consign-service` | 0.708 | `lat` 0.5615 |
| `ts1-ts-ui-dashboard-partition-99sdlj` | NetworkPartition | 23 | `ts-train-service` → `ts-ui-dashboard` | 0.484 | `selfAnomalyLog1p` 0.4613 |
| `ts2-ts-food-service-bandwidth-b5qvk5` | NetworkBandwidth | 8 | `ts-order-service` → `ts-food-service` | 0.136 | `selfAnomalyLog1p` 0.1542 |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | NetworkBandwidth | 16 | `ts-ui-dashboard` → `ts-travel-plan-service` | 1.615 | `fanout` 1.0000 |
| `ts4-ts-seat-service-bandwidth-k2bwt2` | NetworkBandwidth | 11 | `ts-travel2-service` → `ts-seat-service` | 2.183 | `logTransfer` 1.5000 |

Three of six are lost to an attribution credit (`lat`, `fanout`, `logTransfer`) — the same terms
that decide the covered misses — and three to the anomaly gap itself (0.042, 0.154, 0.461).

**Measurement state** (all 11 accepted services of the six coverage-out cases): **measured 11,
unprofiled 0, unmeasured 0**. Valid series per service 31–76; `rawMaxDep` 3.17–171.39 (every
service carries a series that leaves its pre-injection scale by at least three scales). The six
accepted services have neither a missing measurement nor a quiet one; there is no
"unmeasured/unprofiled" defect to fix.

**Hypotheses.** H1 pool recall (absent 0) — hold. H2 no unmeasured — hold. H3 no unprofiled — hold.
H4 attribution credit dominates ≥ 3/6 coverage-out — hold (exactly 3/6). H5 ladder
1 400 / 1 416 / 1 422 at k = 1 / 5 / 23 — hold. H6 selector integrity — hold.

## 5. What the audit says about a 569 fix

- **No selector defect**: the pool admits every truth (absent 0), the published five is exactly the
  prefix of the pool order (1 422/1 422), and the pool width follows the admitted node set
  (49/50), not a cap; the single excluded node per 49-wide case is never an accepted service.
- **No measurement defect**: every coverage-out accepted service is measured with a large raw
  deviation. The `unmeasured` / `unprofiled` explanation of the coverage-out six is refuted.
- **What remains**: the six are lost to the same closed terms (`lat`, `fanout`, `logTransfer`,
  `selfAnomalyLog1p`) that decide the covered misses (§508 per-term screen: all 40 arms refused;
  §520: a 2-miss Farkas certificate rules out any non-negative reweighting of the 25 recorded
  values; §521–§524: four independent gates refused). The only layer the audit finds movable is
  **presentation width** for a downstream hosted arm (a 23-wide window recovers all 1 422, a 5-wide
  window 1 416), and no gate authorises a hosted arm (0.902439 bar unmet at ¥0.00).
- Therefore **no 569 change is opened on this audit**: the coverage-out six join the 16 covered
  misses on the closed ranking-signal axes, and the next admissible step is a pre-registered change
  with a different evidence surface (not another threshold over these terms).

## 6. Reproduction and verification

```
pnpm exec tsx benchmarks/src/run-candidate-generation-audit.ts \
  --per-case  rcabench/an546/agentic/measure/per-case.ndjson \
  --terms     rcabench/an546/agentic/measure/terms.ndjson \
  --depth     rcabench/an546/agentic/measure/depth.ndjson \
  --data-dir  rcabench/json --out audit.json
```

- `benchmarks/src/candidate-generation-audit.ts` (30 unit tests, **100 % statements / 100 %
  branches / 100 % functions / 100 % lines**, v8, no mocks), runner
  `benchmarks/src/run-candidate-generation-audit.ts` (1.6 s wall, exit 0), allow-list entry.
- The histogram's name tie-break (`a.term < b.term`) is recorded in the comparator population
  guard (`src/kinetic/__tests__/unit/comparator-population.test.ts`), with the unique
  `Map`-keyed term list as its population.
- `pnpm verify` green (Prettier, oxlint 0 errors, typecheck, vitest, scoring-contract digest
  byte-identical); engine digest `95dee7f767b7`.
- `labelPrior` intra-case range 9.195–9.220 over the 49 candidates (a service-level prior, not a
  constant) — recorded so the decisive-term histogram is read beside it: `labelPrior` is decisive
  for 1 of 22 misses.
