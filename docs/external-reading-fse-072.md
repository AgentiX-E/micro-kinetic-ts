# The FSE-072 full-order reading through the 576 gates, and the G3 width gate

**Iteration 580 (2027-01-01).** Pre-registered in `docs-repository:PREREGISTRATION_580.md` before
any code. No engine change, no parameter change, no label or corpus change, no model call; engine
digest `95dee7f767b7`; cost **¥0.00**, 0 tokens.

## 1. Why this exists

577 scored the FSE-072 archive labels through the 576 external-reading protocol over a **five-wide**
verdict file (`fse26-per-case.ndjson`): G1 valid, G2 `AC@1 1 399 / AC@5 1 415 / Avg@5 0.98959`,
G4 digest `b75b9717…`, absent 7. 579 then wrote the same 1 422 cases at **full order** — one
official-schema `result.json` per datapack, 49–50 services each — and the producer's evaluator read
`MRR 0.9879744481` where the five-wide file could only read `0.9874941397`.

That full order had never been put through the 576 gates. Doing so is two things at once: the
full-order reading of the corpus, and a live test of the protocol against the one difference the
two artifacts have — the width of `ranked`.

## 2. RCAtlas: the release package has expired (2027-01-01)

`SOTA_ROADMAP_579.md` scheduled RCAtlas-Core (arXiv:2610.35767v1, 90 cases over 8 public datasets)
for this iteration. The availability check, retaken before any code:

| channel | observation (2027-01-01) |
| --- | --- |
| authors' link `ufile.io/5ww9iyfb` | `File created: 10/26/2026, 7:18:53 PM`, **`File expired on: 11/25/2026, 7:18:52 PM`**, `File Size: 51.3 KB` — `rcatlas_release.tar.gz` is expired, not downloadable |
| GitHub repository search (`RCAtlas`, `rcatlas-core`, `core90_cases`, `rcatlas_release`) | `total_count 0` for every query |
| Hugging Face dataset search (`rcatlas`) | 0 datasets |
| arXiv API `id_list=2610.35767` | one version only: `published`/`updated` 2026-10-26T17:12:02Z; no v2; the availability paragraph still points at the expired link |
| the paper's §4 Availability | the case list and labels exist only inside that package; the converted ~11 GB core set is "planned" |

The case list (`cases/core90_cases.csv`) is the only place a case's source id, window and answer
template are written down, so without the package the 90 cases cannot be identified and the 27
RCAEval-sourced cases cannot be selected either. The corpus is recorded as **expired /
not-resolvable** and no RCAtlas number is reported. This is the second independent check; §10.1 of
`benchmark-corpus-completeness.md` recorded the first (2026-11-05/26, paywalled nine days before
expiry). A future release that ships the case list with pinned upstream revisions reopens it.

## 3. The full-order reading

New module `benchmarks/src/external-reading-fse.ts` assembles the 576 `ExternalReading` from the
run artifacts:

- `perCasePath` (`fse26-per-case.ndjson`) contributes `caseId = datapack`, `dataset = faultType`
  and the full `accepted` label set;
- `leaderboardDir` (`fse26-leaderboard/<case>/result.json`) contributes the full `ranked` order:
  the service names sorted by their integer `rank`, with every answer required to be
  `level == "service"`, every name non-empty and unique, and the ranks exactly `1..n`;
- `resultsPath` (`fse26-results.json`) contributes `expectedCases = cases` and the 82-field
  `config`.

`parseFseReadingArgs` and `formatFseReadingReport` carry the CLI surface, and
`benchmarks/src/run-external-reading-fse.ts` reads the artifacts, prints the gate report and writes
`--out` (`{reading, score, digest}`) and optional `--compare` through G3. It never ranks, labels or
calls a model.

Run over the 579 artifacts (`/root/rcabench/an579/fse26-results`, `corpusId fse-072`, `corpusDigest
7e0d7b8068f66dde5689088401f611b5c7b6e63c3cdd473bf7740bd7a49b3799`, `engineDigest 95dee7f767b7`,
`expectedCases 1422`, `costYuan 0`):

| gate | outcome |
| --- | --- |
| **G1** | valid, 1 422 cases, 25 dataset cells (fault types), unique ids, non-empty accepted and ranked sets |
| **G2** | `AC@1 0.9838255977496484` (1 399 / 1 422) · `AC@5 0.9950773558368495` (1 415 / 1 422) · `Avg@5 0.989592123769339` · `absent 0` |
| **G4** | `557cef102d90464e09ee149b791efd3ebbcfb21652fda5328af805f341b310f3` |

The three G2 numbers equal the 579 board and the producer's evaluator to the last digit
(`Top@1`, `Top@5`, `Avg@5`); `absent` is **0** at full order where the five-wide reading printed 7.

Per-cell rows (25 fault types; the 17 not listed read 1.000000 on all three):

| cell | cases | absent | AC@1 | AC@5 | Avg@5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ContainerKill | 89 | 0 | 0.988764 | 0.988764 | 0.988764 |
| DNSRandom | 1 | 0 | 0.000000 | 1.000000 | 0.400000 |
| HTTPRequestReplaceMethod | 190 | 0 | 0.989474 | 1.000000 | 0.992632 |
| NetworkBandwidth | 42 | 0 | 0.761905 | 0.904762 | 0.852381 |
| NetworkCorrupt | 46 | 0 | 0.934783 | 1.000000 | 0.965217 |
| NetworkDelay | 21 | 0 | 0.952381 | 1.000000 | 0.990476 |
| NetworkPartition | 97 | 0 | 0.969072 | 0.989691 | 0.973196 |
| TimeSkew | 2 | 0 | 0.000000 | 0.500000 | 0.400000 |

## 4. The G3 width blind spot

**The defect.** `compareExternalReadings` built its `moves` from `hitRank` alone, and
`validateExternalReading` required only that `ranked` be non-empty. Two readings of the same
corpus, same engine, same 1 422 cases and same labels that differ only in how much of the order
they carry were therefore compared as if the shorter list said "not ranked" and the longer said
"ranked". Run on the 579 artifacts:

- the truncated reading (each `ranked` cut to its first five; G1 valid, G2 `AC@1 0.9838255977`,
  `AC@5 0.9950773558`, `Avg@5 0.9895921238` — the same three numbers — `absent 7`, G4
  `d425ada0…`);
- against the full-order reading, the pre-fix G3 returned `admissible = true` and
  **`improved 7 / regressed 0 / unchanged 1 415`** — seven "improvements" that are nothing but the
  window:
  `ts0-ts-station-service-bandwidth-bp5k94` (null→9),
  `ts1-ts-consign-service-time-hslmgs` (null→6),
  `ts1-ts-ui-dashboard-partition-99sdlj` (null→23),
  `ts2-ts-food-service-bandwidth-b5qvk5` (null→8),
  `ts4-ts-food-service-container-kill-lv5htg` (null→12),
  `ts4-ts-route-plan-service-bandwidth-z6g6ng` (null→16),
  `ts4-ts-seat-service-bandwidth-k2bwt2` (null→11).

Those seven ranks are exactly the `{9, 6, 23, 8, 12, 16, 11}` whose reciprocals make the 579 MRR
delta `0.0004803083`; the width blind spot and the MRR truncation delta are the same seven cases.
`absent = 7` on a five-wide reading meant "outside the window", not "unreachable", and `hitRank`
cannot tell the two apart on its own.

**The fix.** `ExternalComparison` gains `widthMatch` (every case's `ranked.length` equal on both
sides, per case) and `widthDifferences` (`{caseId, recorded, fresh}`). `admissible` now requires
`widthMatch`; `moves` is withheld (`null`) whenever the widths differ, exactly as it already was
when the case sets differ; and the assert names up to three differing cases with both widths. After
the fix the truncated-versus-full comparison reads `widthMatch = false`, `moves = null`,
`admissible = false`, and the refusal is
`width ts0-mysql-container-kill-9t6n24 recorded=5 fresh=49; …`. Two readings must now carry the
same width per case before a move counts as a move.

## 5. Verification

- TDD: the width tests and the new module's tests were written first and observed red
  (`comparison.widthMatch` undefined on three assertions; the module absent).
- Tests: `external-reading.test.ts` **27** (width test added, the `moved` fixture made
  width-consistent, changed-case-set test now also asserts `widthMatch === false`),
  `external-reading-fse.test.ts` **24** (parse rules by name, assembly, G1 refusal, determinism,
  report, CLI args).
- Coverage: `external-reading.ts` **100 / 100 / 100 / 100**; `external-reading-fse.ts`
  **100 / 100 / 100 / 100** (v8, no mocks).
- CLI exercised on the 579 artifacts: report written, `--out` written, `--compare` self →
  `admissible=true improved=0 regressed=0 unchanged=1422`, `--compare` truncated → not admissible
  naming width; `--help` prints usage.
- No `src/` change; golden 719/735 and the FSE'26 board unchanged.
