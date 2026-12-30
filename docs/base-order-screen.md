# The base-order screen on FSE'26 — the Pareto ledger, the pairwise conflict and the quiet reorder

**Status:** a pre-registered screen (`docs-repository:PREREGISTRATION_563.md`, pushed 2026-12-30 before
the module was written) that changes no engine code, no weight and no option: engine digest stays
`95dee7f767b7`, scoring-contract digest stays
`1b60208451760e314f27cd7a8484623ef41b88e17d9bc428c296c119f4be0084`.

**Owner of:** the order-level quiet-truth question left open by `docs/re3-quiet-truth.md` and register
§517 reading 3, and the last un-censused component of the 22 FSE'26 misses.

---

## 1. What was asked

All 22 misses have had their carrier term censused and closed (register §512, §514, §516, §517, §518,
§519). The surviving hypothesis was order-level: on the quiet-truth rows the truth is the quiet node and
the published head is the louder neighbour, so "the ordering of the base evidence, not the individual
carrier term, is the next lever". This screen reads the recorded candidate evidence (all 25 term
triples of every candidate on the 1 422-case panel) and answers three questions without any engine call:

1. Does the recorded candidate score equal the sum of its 25 recorded contributions? (the additive
   identity the linear reading rests on)
2. Is any miss's witness Pareto-dominated by its head — i.e. unreachable by **any** non-negative
   reweighting?
3. Does a pair of misses force contradictory demands on **any** non-negative weight vector, and do the
   24 pre-registered quiet reorder arms beat the published order?

## 2. Data and the additive identity

Inputs: the 562 terms dump (1 422 cases, 69 688 candidates, candidates array in published order — its
first five entries equal the per-case `ranked`) and the per-case published artifact (1 422 cases).

`score = Σ_term weight × value` (null weight or null value contributes 0) holds on **all 69 688
candidates** within 1e-9 — `additivity mismatches 0`. Published baseline reproduced exactly: **1 400 /
1 409 / 1 416** (Top@1 / Top@3 / Top@5), 22 misses, halves `n = 713 / 709` with baseline `699 / 701`.
No abort.

## 3. The Pareto ledger of the 22 misses

For each miss, head = `ranked[0]`, witness = the highest-scoring accepted candidate in the recorded
candidate set (ties by service id code-unit). Comparing the 25 recorded **contributions**:

- **0 of 22 misses have a Pareto-dominated witness** (`truthLeads` empty in 0 rows), **22 of 22** are
  reachable by some non-negative reweighting (each witness leads the head on at least one term);
- the channels are not shared: the witness leads on 8 distinct terms and the head on 10; no single term
  points at the witness on more than half the misses, and `selfAnomalyLog1p` points at the **head** on
  15 of 22 against the witness on 7 (`stability` is the mirror: 12 vs 5).

| term | misses where head leads | misses where witness leads |
|---|---:|---:|
| `selfAnomalyLog1p` | 15 | 7 |
| `lat` | 13 | 4 |
| `labelPrior` | 11 | 11 |
| `fanout` | 5 | 0 |
| `stability` | 5 | 12 |
| `dualFamily` | 4 | 1 |
| `log` | 4 | 0 |
| `logTransfer` | 3 | 2 |
| `failedEdge` | 1 | 0 |
| `pool` | 1 | 0 |
| `filesystemRise` | 0 | 1 |

The other 14 terms (`collision`, `emission`, `faultFree`, `ingressAbort`, `podState`, `prism`, `rise`,
`selfTime`, `source`, `tau`, `temporal`, `topo`, `trace`, `victim`) lead neither side on any miss.

| datapack | faultType | head | witness | truthRank | headLeads | truthLeads |
|---|---|---|---|---:|---|---|
| `ts0-ts-station-service-bandwidth-bp5k94` | NetworkBandwidth | `ts-consign-service` | `ts-station-service` | 9 | 2 `labelPrior,selfAnomalyLog1p` | 1 `stability` |
| `ts0-ts-travel-plan-service-time-rjdx4x` | TimeSkew | `ts-route-service` | `ts-travel-plan-service` | 2 | 1 `lat` | 2 `labelPrior,selfAnomalyLog1p` |
| `ts1-ts-consign-service-time-hslmgs` | TimeSkew | `ts-travel-service` | `ts-consign-service` | 6 | 3 `labelPrior,lat,selfAnomalyLog1p` | 1 `stability` |
| `ts1-ts-route-service-corrupt-5z9zfl` | NetworkCorrupt | `ts-basic-service` | `ts-route-service` | 3 | 3 `labelPrior,lat,log` | 2 `logTransfer,selfAnomalyLog1p` |
| `ts1-ts-seat-service-partition-gtmt4k` | NetworkPartition | `ts-order-service` | `ts-seat-service` | 5 | 2 `lat,selfAnomalyLog1p` | 2 `labelPrior,stability` |
| `ts1-ts-travel2-service-request-replace-method-s99vbn` | HTTPRequestReplaceMethod | `ts-route-plan-service` | `ts-travel2-service` | 4 | 3 `labelPrior,log,selfAnomalyLog1p` | 1 `stability` |
| `ts1-ts-ui-dashboard-partition-99sdlj` | NetworkPartition | `ts-train-service` | `ts-ui-dashboard` | 23 | 2 `dualFamily,selfAnomalyLog1p` | 2 `labelPrior,stability` |
| `ts2-ts-consign-service-bandwidth-x9qdzm` | NetworkBandwidth | `ts-food-service` | `ts-consign-service` | 3 | 3 `labelPrior,lat,selfAnomalyLog1p` | 1 `stability` |
| `ts2-ts-food-service-bandwidth-b5qvk5` | NetworkBandwidth | `ts-order-service` | `ts-food-service` | 8 | 1 `selfAnomalyLog1p` | 1 `labelPrior` |
| `ts2-ts-station-service-dns-nn49s2` | DNSRandom | `ts-order-service` | `ts-station-service` | 4 | 2 `labelPrior,selfAnomalyLog1p` | 2 `filesystemRise,stability` |
| `ts3-mysql-delay-lqx2zv` | NetworkDelay | `ts-inside-payment-service` | `ts-order-service` | 2 | 2 `dualFamily,pool` | 4 `labelPrior,lat,selfAnomalyLog1p,stability` |
| `ts3-ts-basic-service-partition-w5hbjw` | NetworkPartition | `ts-consign-price-service` | `ts-travel-service` | 5 | 3 `dualFamily,lat,selfAnomalyLog1p` | 1 `labelPrior` |
| `ts3-ts-config-service-corrupt-7r594z` | NetworkCorrupt | `ts-seat-service` | `ts-config-service` | 5 | 4 `failedEdge,labelPrior,log,selfAnomalyLog1p` | 3 `lat,logTransfer,stability` |
| `ts4-ts-basic-service-bandwidth-fn4pnv` | NetworkBandwidth | `ts-ui-dashboard` | `ts-preserve-service` | 3 | 4 `fanout,labelPrior,lat,stability` | 1 `selfAnomalyLog1p` |
| `ts4-ts-route-plan-service-bandwidth-q5lcsx` | NetworkBandwidth | `ts-ui-dashboard` | `ts-travel-service` | 3 | 4 `fanout,labelPrior,lat,stability` | 2 `dualFamily,selfAnomalyLog1p` |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | NetworkBandwidth | `ts-ui-dashboard` | `ts-travel-plan-service` | 16 | 4 `fanout,labelPrior,lat,stability` | 1 `selfAnomalyLog1p` |
| `ts4-ts-seat-service-bandwidth-k2bwt2` | NetworkBandwidth | `ts-travel2-service` | `ts-seat-service` | 11 | 4 `lat,logTransfer,selfAnomalyLog1p,stability` | 1 `labelPrior` |
| `ts4-ts-seat-service-request-replace-method-9wfmmb` | HTTPRequestReplaceMethod | `ts-travel2-service` | `ts-seat-service` | 5 | 4 `lat,log,logTransfer,selfAnomalyLog1p` | 2 `labelPrior,stability` |
| `ts4-ts-security-service-bandwidth-cs99dm` | NetworkBandwidth | `ts-ui-dashboard` | `ts-preserve-service` | 2 | 4 `fanout,labelPrior,lat,stability` | 1 `selfAnomalyLog1p` |
| `ts4-ts-station-service-bandwidth-nfljv5` | NetworkBandwidth | `ts-travel-service` | `ts-basic-service` | 4 | 3 `lat,logTransfer,selfAnomalyLog1p` | 2 `labelPrior,stability` |
| `ts6-ts-basic-service-corrupt-zg68ql` | NetworkCorrupt | `ts-travel-plan-service` | `ts-basic-service` | 3 | 2 `dualFamily,selfAnomalyLog1p` | 2 `labelPrior,lat` |
| `ts7-ts-basic-service-bandwidth-mgb7rl` | NetworkBandwidth | `ts-ui-dashboard` | `ts-basic-service` | 2 | 2 `fanout,selfAnomalyLog1p` | 3 `labelPrior,lat,stability` |

**Reading.** Every miss is reachable by *some* reweighting, and no two misses need the same channel: the
Pareto ledger on its own does not block a global weight. It does show the quiet-truth claim is true for
15/22 (`selfAnomalyLog1p` on the head's side) and reversed for 7/22.

## 4. The pairwise conflict certificate

For each miss let `d = value(truth) − value(head)` over the recorded slopes (the value, not the weighted
contribution; under any non-negative weight vector `w` the two readings agree). If a convex combination
`λ d_i + (1 − λ) d_j ≤ 0` componentwise for some `λ ∈ [0, 1]`, then for every `w ≥ 0` the combination of
the two score differences is `≤ 0`, so `w` cannot put the truth ahead of the head on both cases at once
(a Farkas certificate).

Enumerating **all `C(22, 2) = 231` pairs** finds **exactly one** certificate:

| pair (miss order indices) | λ interval | midpoint λ | residual at midpoint |
|---|---|---|---:|
| `[8, 15]` `ts2-ts-food-service-bandwidth-b5qvk5` × `ts4-ts-route-plan-service-bandwidth-z6g6ng` | `[0.647790, 0.814786]` | `0.731288` | `0.000000000000` |

The two rows (only the terms where either difference is non-zero; `λ d_1 + (1 − λ) d_2` at the
midpoint):

| term | `d(b5qvk5)` | `d(z6g6ng)` | convex combination |
|---|---:|---:|---:|
| `labelPrior` | +0.1822 | −0.8017 | −0.0822 |
| `selfAnomalyLog1p` | −0.1542 | +0.0274 | −0.1054 |
| `lat` | 0 | −1.0000 | −0.2687 |
| `fanout` | 0 | −1.0000 | −0.2687 |
| `temporal` | −1.2047 | −0.1341 | −0.9170 |
| `topo` | −0.7238 | +0.0611 | −0.5129 |
| `collision` | −0.5000 | 0 | −0.3656 |
| `rise` | −0.1057 | +0.1944 | −0.0251 |
| `source` | 0 | −0.5217 | −0.1402 |
| `prism` | −0.0025 | −0.2707 | −0.0745 |
| `stability` | 0 | −0.0408 | −0.0110 |

**Reading.** The pair is an arithmetic proof that **no non-negative reweighting of the 25 recorded
values can fix all 22 misses at once**: the two extremes pull `labelPrior` in opposite directions and
no λ keeps the combination strictly positive anywhere. A single-miss certificate would require a
Pareto-dominated witness, and Part A proves there is none; the minimum support is therefore exactly 2.
All other 230 pairs are feasible. This is a statement about the *recorded evidence vector* only — an
oracle uninformed about the 1 400 hits would still face the conflict.

## 5. The 24 quiet reorder arms

Pre-registered decision rule: accepted iff net Top@1 against the published order is strictly positive
**and** positive in each `hashId(datapack) % 2` half (half 0 `n = 713`, baseline 699; half 1 `n = 709`,
baseline 701). Reach = cases whose order moved; the published baseline is 1 400 / 1 409 / 1 416.

| arm | reach | Top@1 | Top@3 | Top@5 | gains | losses | moved | net | net h0 / h1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| published | 0 | 1 400 | 1 409 | 1 416 | +0 | 0 | 0 | 0 | — |
| `quiet-band:0.02` | 25 | 1 378 | 1 409 | 1 416 | +0 | 22 | 25 | −22 | −7 / −15 |
| `quiet-band:0.05` | 32 | 1 371 | 1 409 | 1 416 | +0 | 29 | 32 | −29 | −10 / −19 |
| `quiet-band:0.1` | 50 | 1 356 | 1 409 | 1 416 | +1 | 45 | 50 | −44 | −20 / −24 |
| `quiet-band:0.2` | 66 | 1 343 | 1 411 | 1 417 | +3 | 60 | 66 | −57 | −26 / −31 |
| `quiet-band:0.3` | 76 | 1 331 | 1 408 | 1 416 | +0 | 69 | 76 | −69 | −35 / −34 |
| `quiet-band:0.5` | 127 | 1 287 | 1 410 | 1 419 | +3 | 116 | 127 | −113 | −51 / −62 |
| `quiet-band:1` | 314 | 1 115 | 1 409 | 1 415 | +4 | 289 | 314 | −285 | −142 / −143 |
| `quiet-gate:0.05:0.05` | 10 | 1 392 | 1 409 | 1 416 | +0 | 8 | 10 | −8 | −3 / −5 |
| `quiet-gate:0.05:0.1` | 5 | 1 397 | 1 409 | 1 416 | +0 | 3 | 5 | −3 | −2 / −1 |
| `quiet-gate:0.05:0.25` | 0 | 1 400 | 1 409 | 1 416 | +0 | 0 | 0 | 0 | 0 / 0 |
| `quiet-gate:0.05:0.5` | 0 | 1 400 | 1 409 | 1 416 | +0 | 0 | 0 | 0 | 0 / 0 |
| `quiet-gate:0.1:0.05` | 17 | 1 387 | 1 409 | 1 416 | +1 | 14 | 17 | −13 | −5 / −8 |
| `quiet-gate:0.1:0.1` | 6 | 1 396 | 1 409 | 1 416 | +0 | 4 | 6 | −4 | −2 / −2 |
| `quiet-gate:0.1:0.25` | 0 | 1 400 | 1 409 | 1 416 | +0 | 0 | 0 | 0 | 0 / 0 |
| `quiet-gate:0.1:0.5` | 0 | 1 400 | 1 409 | 1 416 | +0 | 0 | 0 | 0 | 0 / 0 |
| `quiet-gate:0.2:0.05` | 25 | 1 384 | 1 411 | 1 417 | +3 | 19 | 25 | −16 | −4 / −12 |
| `quiet-gate:0.2:0.1` | 10 | 1 394 | 1 410 | 1 417 | +1 | 7 | 10 | −6 | −1 / −5 |
| `quiet-gate:0.2:0.25` | 1 | 1 400 | 1 409 | 1 416 | +0 | 0 | 1 | 0 | 0 / 0 |
| `quiet-gate:0.2:0.5` | 0 | 1 400 | 1 409 | 1 416 | +0 | 0 | 0 | 0 | 0 / 0 |
| `quiet-gate:0.35:0.05` | 38 | 1 370 | 1 408 | 1 416 | +0 | 30 | 38 | −30 | −11 / −19 |
| `quiet-gate:0.35:0.1` | 17 | 1 388 | 1 408 | 1 416 | +0 | 12 | 17 | −12 | −4 / −8 |
| `quiet-gate:0.35:0.25` | 6 | 1 398 | 1 409 | 1 416 | +0 | 2 | 6 | −2 | 0 / −2 |
| `quiet-gate:0.35:0.5` | 1 | 1 400 | 1 409 | 1 416 | +0 | 0 | 1 | 0 | 0 / 0 |
| `quiet-top` | 1 108 | 315 | 1 411 | 1 416 | +4 | 1 089 | 1 108 | −1 085 | −533 / −552 |

**Verdict.** Every one of the 24 arms is non-positive in net Top@1 (maximum 0, held only by arms whose
1-case reach changes no hit); **no arm is positive in either half**; the axis is **refused and closed on
FSE'26** by the pre-registered rule. The quiet-truth hypothesis fails as an order-level lever for the
same structural reason §508 gave for the per-term tie-breaks: `selfAnomalyLog1p` is the head's own
advantage on 15/22 misses, and a quiet preference breaks far more hits than it fixes (`quiet-top`:
1 089 losses against 4 gains).

## 6. What this does not claim

- It does not claim a quiet rule is useless on another corpus (the quiet-truth audit was about the
  RCAEval RE3-TrainTicket cell); on FSE'26 the arm evidence is decisive.
- It does not reopen any term weight, jurisdiction, pin or gate axis closed in §398–§519.
- It prices nothing about a per-case *learned* discriminator — the certificate is an impossibility
  statement for non-negative **linear** reweighting of the recorded 25 values, not for a nonlinear or
  label-conditioned rule.

## 7. Reproduction

- Module: `benchmarks/src/base-order-screen.ts`; runner: `benchmarks/src/run-base-order-screen.ts`;
  tests: `benchmarks/__tests__/base-order-screen.test.ts` (33 tests, **100 % statements / 100 %
  branches / 100 % functions / 100 % lines**, v8, no mocks).
- Run: `pnpm exec tsx benchmarks/src/run-base-order-screen.ts --terms <terms.ndjson> --per-case <per-case.ndjson> [--out <json>]`.
- Cost: ¥0.00 — offline over the recorded dumps; no model call, no embedding call, no network access.
- Pilot note: the registration's pilot line printed `gains/net` for `quiet-band` 0.1 and 0.2 and
  `gains/losses` for 0.5 and 1.0; the shipped module reads the exact rows above (e.g. `quiet-band:0.1`
  is `+1 / −45`, net −44; `quiet-band:0.5` is `+3 / −116`, net −113), and every pilot number matches
  the module.
