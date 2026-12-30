# The relaxed-rank base-anomaly screen — identity-gated replay, refused (iteration 570)

Iteration 570. The screen pre-registered in `docs-repository:PREREGISTRATION_569.md` §4, run through
the engine's own per-case ranking path with the H2 identity gate and the H3 bar. **Verdict:
REFUSED** — the proposal reads **1 397 / 1 411 / 1 415** against the identity arm's
**1 400 / 1 409 / 1 416**, loses Top@1 in four fault-type cells, and fails three of the four H3
clauses. The relaxed-rank base-anomaly axis is **closed**: no refit, no follow-up shape screened on
the same misses (the pre-registered decision rule). The engine's default is unchanged —
`selfAnomalyShape = 'log1p'` — engine digest `95dee7f767b7`, cost **¥0.00** (offline; no model,
embedding or network call).

## 1. The question

The proposal replaced only the base term's function of the rank-normalised own anomaly `s ∈ [0, 1]`:

```
shipped:  log1p(s)
proposal: g(s) = log1p(s) − max(0, s − 1/2)^2        (θ = 1/2, λ = 1 fixed, not fitted)
```

The terms-only pilot (§526) could not answer the question: the published order applies
post-processing after the term sum (emission jurisdiction, label-prior tail head pin, failed-edge
partition, callee promotion), so the recorded-terms sum reproduces only 1 357/1 422, not the
published 1 400. The screen therefore had to replay the engine's own path, and the pre-registration
made that replay's fidelity the H2 admissibility gate: a proposal reading is admissible only after
an identity arm through the same pipeline reproduces the published order case for case.

## 2. The engine instrument

`src/tree/pruning/base-anomaly-shape.ts` — the shape vocabulary `'log1p' | 'relaxed-rank'`, the
shipped default `'log1p'`, and the pure functions `relaxedBaseAnomaly(share)` /
`selfAnomalyTermValue(shape, share)`. `relaxedBaseAnomaly` clamps its share to `[0, 1]` so the
`rankNormalization: false` total-score path stays finite; on `[0, 1]` it is locked to the 569
module's `relaxedRankAnomaly` by a 201-point parity test. `selfAnomalyTermValue('log1p', s)` is
`Math.log1p(s)` — the shipped arm is bit-identical to the pre-570 term.

`src/tree/pruning/pruner.ts` — `TreePrunerOptions.selfAnomalyShape` (default `'log1p'`, validated
in the constructor: an unknown value throws `selfAnomalyShape must be one of log1p, relaxed-rank`)
read once in `performTreeRCA` when the base term is built. No weight, gate, threshold or other
default changed. The optimizer holds the field at the engine default (`HELD_AT_ENGINE_DEFAULT`,
reason: a discrete shape, not a magnitude; its arm is decided by a paired screen, never a continuous
search). The rendered `signals:` line is unchanged, so the engine digest remains `95dee7f767b7`
(`anchor-config-fingerprint` green).

Both arms share one `FaultPropagationGraph` per case and differ in exactly one field of the options
passed to `TreePruner`; `run-base-anomaly-screen.ts` builds the two pruners from one derived
options object (the construction-site census's `derived` shape, registered there).

## 3. The screen instrument

- `benchmarks/src/base-anomaly-screen.ts` — pure arithmetic screen (19 tests, **100 % statements /
  100 % branches / 100 % functions / 100 % lines**, v8, no mocks). Implements the two
  pre-registered gates as named clauses: H2 (identity totals equal 1 400 / 1 409 / 1 416, case
  count 1 422, and per-case `faultType` / `accepted` / `ranked` equal to the published artifact) and
  H3 (proposal Top@1 ≥ 1 401, no fault-type cell loses Top@1, Top@3 ≥ 1 409, Top@5 ≥ 1 416);
  computes fault-type cells, gain/loss flips and the full mismatch list.
- `benchmarks/src/run-base-anomaly-screen.ts` — the replay runner. It reads the published
  configuration (`run-fse26 --data-dir … --fault-free-profile … --failure-containment-scope
  global-measured`), builds the graph once per case and calls `analyzeWithFusion` twice, then hands
  the two arms' per-case rows and the closing `per-case.ndjson` to the screen module. It writes both
  arms' rows and a JSON reading, and prints the verdict.

## 4. Readings

### 4.1 H2 — the identity gate passes exactly

| arm | Top@1 | Top@3 | Top@5 |
|---|---:|---:|---:|
| published closing artifact (1 422 cases) | 1 400 (98.45 %) | 1 409 (99.09 %) | 1 416 (99.58 %) |
| identity replay (`selfAnomalyShape = 'log1p'`) | **1 400** | **1 409** | **1 416** |
| independent `run-fse26.ts` replay, same configuration | **1 400** | **1 409** | **1 416** |

- 1 422 cases evaluated, 0 load errors, 0 engine errors, 0 empty graphs.
- `identityMismatches = 0`: for all 1 422 cases the identity arm's `faultType`, `accepted` and
  five-wide `ranked` equal the published per-case artifact field for field; the independent
  `run-fse26.ts` replay also agrees with it on all 1 422 cases.
- The screen's run configuration (82 keys) equals the published `results.json` configuration
  exactly.
- H2 is satisfied: the instrument is admissible.

### 4.2 H3 — the proposal fails

| arm | Top@1 | Top@3 | Top@5 |
|---|---:|---:|---:|
| identity (`log1p`) | 1 400 (98.45 %) | 1 409 (99.09 %) | 1 416 (99.58 %) |
| proposal (`relaxed-rank`) | **1 397 (98.24 %)** | **1 411 (99.23 %)** | **1 415 (99.51 %)** |
| delta | **−3** | +2 | −1 |

**What moved.** Thirteen cases changed the truth's rank. At Top@1 there was **1 gain and 4
losses**; at Top@3 **2 gains and 0 losses**; at Top@5 **1 gain and 2 losses**.

| flip | case | fault type | truth rank (identity → proposal) |
|---|---|---|---|
| gain @1 | `ts2-ts-station-service-dns-nn49s2` | DNSRandom | 4 → 1 |
| loss @1 | `ts0-ts-ui-dashboard-response-delay-zd6lz6` | HTTPResponseDelay | 1 → 2 |
| loss @1 | `ts1-ts-basic-service-request-replace-method-nhgsjg` | HTTPRequestReplaceMethod | 1 → 2 |
| loss @1 | `ts5-ts-travel2-service-request-abort-24j7nn` | HTTPRequestAbort | 1 → 3 |
| loss @1 | `ts5-ts-travel2-service-response-replace-body-ljvb7g` | HTTPResponseReplaceBody | 1 → 2 |
| gain @3 (not @1) | `ts1-ts-travel2-service-request-replace-method-s99vbn` | HTTPRequestReplaceMethod | 4 → 3 |
| gain @5 (not @3) | `ts1-ts-consign-service-time-hslmgs` | TimeSkew | absent → 4 |
| loss @5 (not @3) | `ts3-ts-config-service-corrupt-7r594z` | NetworkCorrupt | 5 → absent |
| loss @5 (not @3) | `ts4-ts-seat-service-request-replace-method-9wfmmb` | HTTPRequestReplaceMethod | 5 → absent |

**Fault-type cells.** Four cells lose one Top@1 each and one cell gains one:

| fault type | total | identity Top@1 | proposal Top@1 | delta |
|---|---:|---:|---:|---:|
| HTTPRequestAbort | 60 | 60 | 59 | −1 |
| HTTPRequestReplaceMethod | 190 | 188 | 187 | −1 |
| HTTPResponseDelay | 89 | 89 | 88 | −1 |
| HTTPResponseReplaceBody | 51 | 51 | 50 | −1 |
| DNSRandom | 1 | 0 | 1 | +1 |

All other 20 cells are unchanged. **Clause verdicts:** `H3Top1 = false` (1 397 < 1 401),
`H3NoCellLoss = false` (four cells at −1), `H3Top3 = true` (1 411 ≥ 1 409), `H3Top5 = false`
(1 415 < 1 416); `clears = false`; **verdict REFUSED**.

**Mechanism.** For every `s > 1/2`, `g(s) < log1p(s)`: the base term pays less than the shipped
shape, with the cut rising monotonically from `0` at the seam to `−0.25` at `s = 1`. The top-share
candidate therefore loses the most base credit relative to mid-rank candidates, so near-ties that
the shipped base term resolved toward the truth are reversed (three of the four Top@1 losses slip
the truth from rank 1 to rank 2, one to rank 3), while one rank-4 truth rises to rank 1. The net is
−3 Top@1 and a net −1 Top@5: the non-monotone hump compresses exactly the term that separates a
top candidate from its runner-up.

## 5. Decision

Per `docs-repository:PREREGISTRATION_569.md` §4 and §526: a refusal **closes the relaxed-rank base-anomaly axis**
on the FSE'26 panel. No parameter refit; no follow-up shape is screened on the same misses. The
engine default stays `selfAnomalyShape = 'log1p'`; the opt-in option and its tests remain as the
closed axis's replay instrument (the same posture as other held-at-default dispatch fields). H4
(the golden 735 guard) does not apply because H3 did not clear.

## 6. Verification

- `pnpm verify` green: Prettier clean, oxlint 0 errors (6 pre-existing warnings), typecheck clean,
  **512 test files / 12 141 tests** passed, scoring-contract digest
  `80512ad00abc35a93282770bcb05acb7e55a98bc44dd22780cb6378ca02f9550` `byte-identical=true`
  (probes 3/3, boundary 14/14, host-boundary violations 0; the digest moves from 569 because the
  host-boundary census scans the new `src/tree` source file).
- `pnpm coverage` green: overall **99.59 % statements / 98.54 % branches / 99.54 % functions /
  99.73 % lines** (v8; all four above the 95 % gate). New modules measured alone:
  `base-anomaly-shape.ts` **100 / 100 / 100 / 100** (13 tests), `base-anomaly-screen.ts`
  **100 / 100 / 100 / 100** (19 tests), `base-anomaly-proposal.ts` **100 / 100 / 100 / 100**
  (10 tests, including the shape-parity block).
- Engine digest `95dee7f767b7` unchanged (`anchor-config-fingerprint` and `cell-baseline` green);
  no weight, gate or default changed.
- Cost **¥0.00**; zero model, embedding or network calls.

## 7. Housekeeping — Dependabot alert #107

Dependabot reported alert #107 (GHSA-9v8h-qqgm-4m35, **CVE-2026-111497**, critical: the Brotli
decoder out-of-bounds write affects pyarrow < 26.0.1) against `scripts/requirements-rcaeval.txt`,
where `pyarrow==25.0.1` was pinned. The pin is bumped to **`pyarrow==26.0.1`** (`pandas==3.0.6`
unchanged). The file is in `rcaeval_provenance.PRODUCER_FILES`, so this bump moves the cache key
by design and the next `cache-datasets.yml` run converts with the patched reader rather than
reusing the old artifact. Local check in a clean virtual environment with the new pins:
`test_convert_rcabench_to_rcaeval` + `test_rcaeval_provenance` — 107 tests OK.

## 8. Reproduction

```
pnpm exec tsx benchmarks/src/run-base-anomaly-screen.ts \
  --data-dir /root/rcabench/json \
  --fault-free-profile /root/rcabench/an523/fault-free-profile.json \
  --published /root/rcabench/an546/agentic/measure/per-case.ndjson \
  --out screen.json \
  --identity-rows identity.ndjson --proposal-rows proposal.ndjson
```

Printed verdict at 570: `Cases: 1422 evaluated=1422 loadErrors=0 engineErrors=0 emptyGraphs=0`;
`Identity (log1p): Top@1 1400 (98.45 %) Top@3 1409 Top@5 1416`; `Proposal (relaxed-rank): Top@1
1397 (98.24 %) Top@3 1411 Top@5 1415`; `Identity mismatches against the published artifact: 0`;
`Hypotheses: H2IdentityTotals=true H2IdentityCaseExact=true H3Top1=false H3NoCellLoss=false
H3Top3=true H3Top5=false clears=false`; `Verdict: REFUSED`.
