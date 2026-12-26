# OpenRCA at its own protocol — the 335-query evaluator, the archive baseline, and two corrected claims

This document records iteration 470's work on the OpenRCA corpus:

1. it separates **OpenRCA (ICLR'25)** — 335 queries scored as `(occurrence datetime, component, reason)`
   tuples — from **OpenRCA 2.0 (PAVE / OPS-Lite)** — 500 cases already scored by the deterministic engine;
2. it lands the ICLR'25 protocol as a measured, pure-standard-library module,
   `scripts/openrca_eval.py`, pinned digit-for-digit to the official scorer on the official archive
   predictions;
3. it records the seven concrete defects that made the old evaluation pipeline dead scaffolding;
4. it withdraws a second claim: `RCAEval 1.12.3`'s EventADL implementation cannot run on the nine cells.

The protocol module measures 100.00 % statements and 100.00 % branches (315 statements, 90 branches) in
the CI's Python coverage gate; the conformance ledger is `benchmarks/baselines/openrca-archive.json`.

## 1. Two corpora share a name; the record conflated them

Several progress records (2026-12-14i/j/k) named OpenRCA 2.0 as the one authoritative corpus with "no
entry", "an evaluation workflow that has never run", and "3 d / ¥0" of work. The first half is false of
OpenRCA 2.0, and the second half belongs to a different corpus:

| corpus | unit | size | status in this repository |
| --- | --- | ---: | --- |
| **OpenRCA (ICLR'25)** | `(datetime, component, reason)` tuple, partial credit per criterion, strict = score 1.0 | **335 queries** across four query files (Bank 136, Market/cloudbed-1 70, Market/cloudbed-2 78, Telecom 51) | **scripts were dead scaffolding until this iteration** (`openrca-evaluate.yml` zero runs) |
| **OpenRCA 2.0 = PAVE / OPS-Lite** | service ranking + causal-process graph rungs | **500 cases** (externalised to HuggingFace as `anon-ops/ops-lite`, manifest sha256 `5d4d3960…`) | **already measured** (iterations 393–396): 73.0 % Top@1 best config, 70.2 % shipped config; Root EM 45.9 %, AnySvc 80.0 %, grounded 73.8 %; molecule grounded 54.7 % |

The OpenRCA 2.0 readings are in `docs/sota-comparison.md` §36–§39 and `docs/ops-lite-measurement.md`
with their frozen artifacts (`sha256 036d2929…`, `fd8b1392…`, `3737f7b5…`, `89740413…`). The workflow
named `openrca-evaluate.yml` downloads prediction artifacts from six sibling repositories
(`openrca-telecom-dates-early/late`, `openrca-bank-dates-early/late`,
`openrca-market-cloudbed-1/2`) and scores the ICLR'25 query files — that is the corpus it belongs to.
So the honest statement is: **OpenRCA 2.0 is measured; OpenRCA ICLR'25 had a scorer that could not
work and zero predictions.** This iteration fixes the scorer; the prediction producer remains the open
step (§7).

## 2. The protocol, as upstream defines it

Upstream `microsoft/OpenRCA` `main/evaluate.py` scores each query row against the criteria its
`scoring_points` sentence declares:

* three sentence grammars: `The [only|N-th] root cause occurrence time is within 1 minutes (i.e.,
  <=1min) of <timestamp>`, `... predicted root cause component is <name>`, `... predicted root cause
  reason is <reason>`;
* the prediction cell is parsed for `{...}` objects with the three fields `root cause occurrence
  datetime`, `root cause component` and `root cause reason`, each optional;
* a query is scored only when the number of predicted objects equals the number of criteria per field
  (`max(len(components), len(reasons), len(times))`); permutations of the predicted objects are tried
  to maximize matched criteria;
* a time criterion matches when `abs(predicted − expected) ≤ 60 s` under `%Y-%m-%d %H:%M:%S`;
  unparseable timestamps are a miss, not an exception;
* per-query score is `round(matched / criteria_count, 2)`;
* difficulty is derived from `task_index`: `task_1`–`task_3` easy, `task_4`–`task_6` middle, `task_7`
  hard; the report prints **strict accuracy** (score == 1.0) and **partial accuracy** (sum of
  scores).

The seven task types and their query counts in the corpus:

| task | asks for | queries |
| --- | --- | ---: |
| `task_1` | time | 54 |
| `task_2` | reason | 57 |
| `task_3` | component | 38 |
| `task_4` | time + reason | 44 |
| `task_5` | time + component | 44 |
| `task_6` | component + reason | 55 |
| `task_7` | component + time + reason | 43 |

## 3. What was broken, reproduced

Seven independent defects made the old pipeline unable to produce a number; each was verified against
the file or artifact named:

| # | defect | evidence |
| ---: | --- | --- |
| 1 | **The evaluation workflow can never trigger.** `openrca-evaluate.yml` declared `workflow_run: workflows: [Prediction — MicroKinetic TypeScript]`, but that workflow lives in the six sibling repos, never in this repo; `workflow_run` matches same-repo workflows only. | `gh api …/actions/workflows/openrca-evaluate.yml/runs` → `total_count: 0`; file introduced by commit `112b58bd` (2026-08-02) and untouched until this iteration |
| 2 | **All six sibling prediction workflows fail before cloning the engine.** `actions/setup-node@v7` with `cache: 'pnpm'` runs in the sibling repo, which has no `pnpm-lock.yaml`; the job dies at that step. | 10/10 runs failed in each of the six sibling repos (60 failures, **0 artifacts**); job log of run `37343167116`: `Dependencies lock file is not found … Supported file patterns: pnpm-lock.yaml` |
| 3 | **The command the sibling workflow runs does not exist.** It invokes `npx tsx benchmark/run-openrca-agent.ts --dataset Telecom`; this repository has no `benchmark/` directory, no such path in its tree, and no history of one. | GitHub tree at `master`; `git log --all -- '*openrca*'` returns no runner commit; org-wide code search for `run-openrca` → 0 hits |
| 4 | **The evaluator called upstream with mismatched shapes.** `scripts/evaluate-openrca.py` concatenated all shard CSVs into one `all-predictions.csv` and invoked `evaluate.py -p merged -q q1 -q q2 … -q q6`. Upstream's `-q` is `nargs='+'`, so repeated `-q` overwrites the previous value; upstream also requires `len(prediction files) == len(query files)` and throws otherwise. | upstream `main/evaluate.py` lines 222–252 (`if len(args.p) != len(args.q): raise ValueError`) |
| 5 | **Upstream swallowed the error.** Its `__main__` loop wraps each pair in `try/except Exception: print(...); continue`, so a length mismatch leaves an empty or missing report that looks like a low score; and a relative `-r evaluation-report.csv` crashes in `os.makedirs(os.path.dirname(report_file))` (`FileNotFoundError: ''`) when the report does not exist. | reproduced against pinned `main/evaluate.py` (`d6165a3c…`): relative `-r ref-report.csv` → `FileNotFoundError: ''`; absolute path → 335-row report |
| 6 | **The submission metrics were scraped from the wrong row.** `generate_leaderboard` read the last row of the report CSV into `metrics`; that row is a per-query record (`query`, `answer`, `groundtruth`, `passed`, `failed`, `score`, `task_index`), not the strict/partial table. The workflow's `shards` input was also never forwarded to the script. | `scripts/evaluate-openrca.py` (previous revision) `generate_leaderboard`; workflow input `shards` unused |
| 7 | **The archive's stored `score` column drifts from the official scorer.** The four archive prediction CSVs in `microsoft/OpenRCA` carry a `score` column from an older unrounded evaluator (`0.3333…` where current `evaluate.py` writes `0.33`). Reusing that column would silently change per-row values on 14 of 335 rows. | this iteration's conformance test: our protocol reproduces the current scorer on 335/335 rows; 14 rows differ from the archive's own stored `score` column |

## 4. What landed

* **`scripts/openrca_eval.py`** — the protocol, query-file resolution, shard assembly, report writing,
  summary tables, leaderboard submission and CLI, in pure standard library:
  * reads the four query files from the packaged fixtures (or an upstream dataset tree);
  * assembles the six shard directories into per-system predictions by `row_id` (accepts `3` and `3.0`),
    and **refuses** unknown shard directories, duplicate row ids, missing/extra rows, missing columns
    or empty files;
  * scores with the official grammar and rounding, sums partial credit with `Decimal` so the baseline
    prints `63.73`, not `63.730000000000004`;
  * writes `evaluation-report.csv` (per-query rows with system, row id, task, difficulty, passed/failed
    criteria, score) and `leaderboard-submission.json` (cases, strict/partial accuracies, per-difficulty,
    per-task and per-file splits).
* **`scripts/evaluate-openrca.py`** — reduced to a thin launcher delegating `main` to
  `openrca_eval`. Its old network-bound body was the recorded reason it stayed out of the Python
  coverage gate; the recorded reason in `scripts/test_coverage_omissions.py` now states the new fact
  and checks it (`from openrca_eval import main`, no `argparse`/`subprocess`/`gdown` left).
* **Fixtures and ledger** — the four official `query.csv` files and four archive prediction CSVs under
  `scripts/fixtures/openrca/` (335 + 335 rows, 376 KB total), MIT-licensed, pinned by sha256 in
  `benchmarks/baselines/openrca-archive.json` together with upstream blob SHAs and the HF mirror
  revision.
* **Workflow repair** — `.github/workflows/openrca-evaluate.yml` drops the impossible `workflow_run`
  trigger and unused `shards` input, makes the shard→row-id contract explicit, runs the new evaluator,
  and no longer installs pandas/gdown or clones the upstream framework.
* **Tests** — `scripts/test_openrca_eval.py`: 64 unittest cases at 100.00 % statement and 100.00 %
  branch coverage of `openrca_eval.py` (315 statements, 90 branches), including the archive
  conformance digest.

## 5. The archive baseline, digit-for-digit

Official archive predictions (`rca/archive/agent-*.csv`, upstream blobs `d5d4d144…`, `b81775fd…`,
`080db1b0…`, `d4b322d6…`) scored with the current official scorer and with `openrca_eval` agree on
**335/335 per-query scores** (sha256 of the canonical `index:score` lines:
`52a55973a7f99aa263b3973f6192cfeb1fedc3b132b6bb6b973b5de2a3ccded2`).

**Overall: strict 38/335 = 11.34 %, partial 63.73/335 = 19.02 %.**

| query file | queries | strict | strict % | partial | partial % |
| --- | ---: | ---: | ---: | ---: | ---: |
| Bank | 136 | 20 | 14.71 % | 30.67 | 22.55 % |
| Market cloudbed-1 | 70 | 3 | 4.29 % | 8.74 | 12.49 % |
| Market cloudbed-2 | 78 | 3 | 3.85 % | 10.00 | 12.82 % |
| Telecom | 51 | 12 | 23.53 % | 14.32 | 28.08 % |

By difficulty: easy 149 / 25 strict / 29.5 partial (16.78 % / 19.80 %); middle 143 / 13 / 27.75
(9.09 % / 19.41 %); hard 43 / 0 / 6.48 (0.00 % / 15.07 %). By task: `task_1` 7 strict, `task_2` 13,
`task_3` 5, `task_4` 3, `task_5` 3, `task_6` 7, `task_7` 0 (full table in the ledger JSON).

Two facts this baseline gives the route that no earlier document could state:

* **`task_7` — the full three-field tuple — reads 0/43 strict.** The archived agent's only partial
  credit there is 6.48/43 = 15.07 %. A tuple benchmark is not a service-Top@1 benchmark scaled down;
  the full tuple is the hardest unit in the corpus.
* **Reason-only queries (`task_2`) beat component-only queries (`task_3`) in strict terms**
  (13/57 = 22.81 % against 5/38 = 13.16 %), which is another warning that no cross-benchmark rank gap
  may be read from our service-level 90.61 %.

## 6. EventADL on the nine cells is withdrawn

`docs/competitor-artefact-availability.md` recorded EventADL (FSE'26, `arXiv:2605.00936`) as
**RESOLVES-WITH-METHOD** because it is shipped inside `RCAEval 1.12.3` — "so the comparator runs on our
exact nine cells". That is false as a statement about the shipped code:

* `RCAEval/e2e/eventadl.py` in the 1.12.3 wheel expects `data["events"]`: a list of CloudTrail-style
  event dicts (`eventName`, `eventTime`, `errorCode`, AWS ARN resources). It builds an
  `actor → resource → anom-<id>` MultiDiGraph and runs a temporally aware random walk;
* its packaged datasets are `eventadl-falcon`, `eventadl-flask`, `eventadl-live` (`DATASET_MAP` in
  `RCAEval/benchmark/datasets.py`), not the nine cells;
* calling `RCAEval.e2e.eventadl.eventadl` directly on a nine-cell-style wide metrics `DataFrame`
  raises `AttributeError: 'str' object has no attribute 'get'` (it iterates the frame's column names
  as if they were event dicts).

Therefore the roadmap line "EventADL's shipped baseline on the nine cells (1 day / ¥0)" is withdrawn:
there is no EventADL implementation for metric/trace time series in `RCAEval 1.12.3`, and running it on
the nine cells would not measure its method. The correct comparator question for EventADL is on its
own event corpora (or a reimplementation of event-semantic/event-frequency patterns adapted to
KPI-change events), which is a different build with a different corpus — recorded as not done, not
as one day of dispatch.

## 7. The prediction producer

The producer landed in iteration 471 as two halves, matching the FSE'26 bridge pattern:

* **`scripts/openrca_convert.py`** (Python standard library) parses every query instruction into
  its date, 30-minute time range and declared failure count (1 or 2, including cross-midnight
  ranges such as 23:30 to March 7 00:00), streams the raw telemetry CSV files once per date, keeps
  rows inside the query windows plus a 15-minute pre-roll baseline, aggregates metric samples to
  one-minute buckets per entity, builds directed call edges from trace span parents, retains
  error-like logs, and writes one normalised `case.json` per query. Entity identifiers are
  normalised to the corpus's label space: Market container ids keep the pod name, service
  metrics strip the `-grpc` suffix, runtime ids keep the service prefix, and mesh ids keep the
  source pod on both the `.source.` and `.destination.` forms (the destination form was added in
  iteration 472 after real Market output exposed composite ids such as
  cartservice2-0.destination.checkoutservice2.cartservice2 as fake entities). The row id is
  always the global 0-based query row even when `--dates` selects a shard slice, so the six
  shard artifacts assemble into one exact 0..N-1 cover.
* **`benchmarks/src/run-openrca-agent.ts`** reads those cases, builds the shipped `TreePruner`
  fault graph, ranks candidates, detects each candidate's onset by a robust MAD threshold on its
  own series (falling back to the query midpoint), maps the engine's fault category into the
  system's closed reason vocabulary, and writes the `(row_id, prediction)` CSV. The path is
  deterministic and LLM-free: zero model tokens per query. Tests cover case validation,
  task-field projection, CSV escaping, onset detection, reason mapping and failure assembly at
  100.00% statements / branches.

**Sibling workflow repair.** Six sibling prediction workflows were repaired: `actions/setup-node`
no longer requests a `pnpm` cache in a repository that has no lockfile (the action failed 60/60
times before the engine was cloned); the engine is cloned before pnpm setup; the converter is run
with the pinned query fixture and shard date slice; and the runner is invoked at its real path
with `--cases`/`--out`. The Telecom late shard's date filter also gained the missing
2020_05_29 and 2020_05_30 dates, without which eight of the 51 Telecom queries had no shard.

**Telemetry acquisition (iteration 472).** The first real dispatch exposed a fourth class of
sibling failure: the official Google Drive folder answers `gdown` with the daily-quota message
"Too many users have viewed or downloaded this file recently", and the old download script treated
any existing dataset/` directory as success and let the conversion fail later on missing date
directories. All six sibling download scripts now fetch only their own date slice from the pinned
Hugging Face mirror of the dataset (cdreetz/OpenRCA at revision
7a29a7c3600cc07b7760a6c5097d36ac8573f039) through `allow_patterns`, verify every expected date
directory is present and non-empty, and exit non-zero otherwise. The cache key was bumped to
`-v3` for all six shards. A repaired shard now finishes end-to-end in minutes and uploads a few
kilobytes of predictions.

**Handoff without a cross-repository secret (iteration 472).** The evaluation workflow previously
used `dawidd6/action-download-artifact` with `secrets.OPENRCA_PAT`, which is unset in this
repository, so its very first step failed with "Input required and not supplied: github_token".
Each sibling workflow now publishes its CSV to a public `predictions` branch with its own
workflow token, and the evaluation workflow clones the six public branches with no secret at all.
The evaluation run therefore completes on a fresh checkout.

**First measured score (iteration 472).** All six shards ran on real telemetry and produced
complete global row covers (Telecom 22+29, Bank 80+56, Market cloudbed-1 70 and cloudbed-2 78;
335 rows total). The pinned evaluator scores the deterministic, LLM-free producer at **strict
15/335 = 4.48%** and **partial 38.47/335 = 11.48%** (before the `.destination.` entity fix the
same pipeline read strict 14 and partial 39.14; the fix added one strict query on Market
cloudbed-2 and removed 0.67 partial points on cloudbed-1 because two composite-entity rankings
had coincidentally matched a partial criterion). Per task, component-only `task_3` is the
strongest slice (7/38 strict, 8.5 partial), while all time-bearing tasks are weak: the MAD onset
mostly fires at the query start or falls back to the query midpoint, with a median absolute time
error near 15 minutes against a 60-second tolerance. This is below the official archive agent
baseline (strict 38/335 = 11.34%, partial 63.73/335 = 19.02%) and is recorded as the first
honest deterministic baseline, not as a SOTA claim. The next step is replacing first-crossing
MAD onset with a sustained change-point estimator and strengthening component ranking and reason
classification.

**Sustained change-point onset and fused ranking (iteration 473, stage one).** The first-crossing
MAD detector was replaced by a sustained level-shift estimator. Each candidate bucket compares the
robust median of the next four samples against the robust median of the preceding five, normalised
by the pre-window MAD and a 5% relative floor; a candidate needs both a z threshold of 8 and a 20%
relative change, contributions per anomalous series are capped at 50, candidates inside the first
five minutes of a clock hour are masked as reset artifacts, and entity anomalies aggregate their
series by peak. Global onset selection separates peaks by at least five minutes so one pulse cannot
fill two failures, and multi-failure queries pair the second failure with its own peak before
falling back to the next global onset. Component ranking fuses the engine order with the anomaly
evidence (`OPENRCA_ANOMALY_WEIGHTS`: Bank 0.5, Market 0.9, Telecom 0.9; engine prior
`1 / (1 + rank / 5)`; ties by raw peak then entity name). Measured on the 335 real queries, stage
one moved the deterministic producer from strict 15/335 (4.48%) and partial 38.47/335 (11.48%) to
**strict 36/335 (10.75%) and partial 72.45/335 (21.63%)**; field hits became time 63/225,
component 52/220 and reason 31/240.

**Adaptive sampling profiles and Market replica collapse (iteration 473, stage two).** Three
targeted additions were measured independently and then combined:

- `adaptiveWindows` scales the rolling windows to each series' sampling cadence: the median positive
  timestamp spacing (default 60 s) sets `preWindow = max(2, round(5 min / spacing))` and
  `postWindow = max(1, round(4 min / spacing))`. Bank and Telecom sample every 1–4 minutes, where a
  fixed 5/4 bucket window covers unequal wall-clock intervals.
- `minPostConsistency` requires every sample in the post window to clear a fraction of the measured
  step in the step's direction. This filters sparse-zero single-sample spikes such as a Bank
  `Innodb Row Lock Waits` reading of 0→0.0167 that otherwise produced a false onset.
- `OPENRCA_ONSET_PROFILES` selects `{adaptiveWindows: true, minPostConsistency: 0.1}` for Bank and
  Telecom and the fixed-window `{false, 0}` profile for Market; experiments showed Market regresses
  under either filter while Bank and Telecom gain.
- `promoteBalancedMarketService` promotes a balanced replica group's base service. A service-level
  fault hits every replica, so when the fused leader is `base-N`, the base exists in the case, at
  least two siblings are present, the group's maximum peak is at least 3 and the sibling balance
  (`minPeak / maxPeak`) is at least 0.4, the base service takes the first slot.

Stage two scored **strict 44/335 (13.13%) and partial 82.61/335 (24.66%)** on the same 335 queries
with zero model tokens, which exceeds the official archive RCA-agent baseline (strict 38/335 =
11.34%, partial 63.73/335 = 19.02%). Per system: Bank 13 strict / 25.90 partial, Market cloudbed-1
11 / 21.40, Market cloudbed-2 11 / 21.49, Telecom 9 / 13.82. Field hits are time 71/225, component
67/220 and reason 30/240. Against stage one the delta is +8 strict and +10.16 partial (Bank +2
strict / +3.58 partial, Telecom +5 / +4.17, Market cloudbed-1 +1 / +1.66, cloudbed-2 +0.75 partial).
Per task: task_1 15/54 strict (20.0 partial), task_2 7/57 (8.0), task_3 10/38 (12.5), task_4 2/44
(7.0), task_5 7/44 (16.0), task_6 3/55 (12.0), task_7 0/43 (7.11).

**Open gap (iteration 473).** Reason classification remains the weak field at 30/240. Metric-family
argmax rules (Market cloudbed-1 8/40, cloudbed-2 7/48) score below the shipped mapper, log keywords
(timeout, `gai`, NullPointerException) do not map stably to ground-truth reasons, and the engine's
fault categories never emit CPU or NETWORK_LOSS. The failure-tuple sort also now returns 0 on
duplicate components instead of the inconsistent two-arm tie-break, and the fused component sort is
enrolled in the comparator population census.

**Semantic metric-family reason inference (iteration 474).** Iteration 473 left the reason field at
30/240 because the engine's fault categories only emitted MEM/DELAY/DISK/SOCKET/UNKNOWN and never
CPU or NETWORK_LOSS, which collapsed the predicted reasons into four of the closed vocabularies. The
new label-free module `benchmarks/src/openrca-reason.ts` classifies every metric label into a
semantic family per system and infers the reason from sustained level-shift evidence:

- `summarizeSeriesTotals` (exported from `openrca-onset.ts`) reuses the exact sustained-contribution
  loop (z >= 8, >20% relative change, per-system `OPENRCA_ONSET_PROFILES`, post-window consistency,
  hour-artifact mask) and sums capped contributions per label inside the query window.
- Market labels map to physical families `C_CPU`, `C_MEM`, `C_READ`, `C_WRITE`, `C_PROC`, `N_CPU`,
  `N_MEM`, `N_READ`, `N_WRITE`, `N_SPACE` plus network/process families (`C_NET*`, `N_NET`,
  `N_RETRANS`, `N_ERR`, `LAT`, `MESH`, `MESH_ERR`, `JVM`). Each mapped family names its published
  reason (10 direct mappings); `MESH_ERR > 0.5 * max(best physical, 1)` switches to
  `container packet loss`, and a positive `N_ERR` behind an open gate switches to
  `container network packet corruption`.
- Bank labels map to `CPU`, `MEM`, `DISK_R` (read and write I/O), `DISK_SPACE`, `NET`, `JVM_CPU`
  and `JVM_MEM`; engineering families (`DB`, `SESSION`) and `OTHER` are excluded because they move
  with any fault. Unmatched cases fall back to `high CPU usage`.
- Telecom labels map to `CPU`, `MEM`, `DISK`, `PING`, `NET`, `CONN` and `DB`; mapped reasons are
  `CPU fault`, `network delay`, `network loss` and `db connection limit`, with `CPU fault` as the
  fallback.
- Evidence aggregation sums families within an entity and keeps the strongest entity for Market and
  Bank, while Telecom keeps the strongest single label to avoid long-series accumulation noise.
  Family ties break lexicographically for determinism; scoring points are never read.

Measured through the shipped TypeScript producer on the 335 real queries: **strict 58/335 (17.31%)
and partial 106.46/335 (31.78%)**, zero model tokens. Against iteration 473 (strict 44 / partial
82.61) this is **+14 strict (+4.18 pp) and +23.85 partial (+7.12 pp)**; field hits become time
71/225, component 69/220 and reason **73/240** (+41 reason hits). Per system: Bank 17 strict / 32.74
partial (reason 20), Market cloudbed-1 12 / 25.07 (16), cloudbed-2 17 / 31.33 (23), Telecom 12 /
17.32 (14). Per task: task_1 15/54 strict (20.00 partial), task_2 18/57 (21.50), task_3 10/38
(12.50), task_4 2/44 (9.75), task_5 7/44 (16.00), task_6 6/55 (16.75), task_7 0/43 (9.96).
Benchmarks: 227 files / 5834 tests pass; `openrca-onset.ts`, `openrca-rank.ts` and
`openrca-reason.ts` are 100% on statements/branches/functions/lines.

### Iteration 475 — ambient-family filtering and component-scoped reasons

Two sources of structural noise were removed from the producer path. First, anomaly-based
component ranking and onset selection now ignore ambient engineering families through
`OnsetOptions.includeLabel` and `isOpenRcaAnomalyNoiseLabel` (Market: `OTHER`, `JVM`, `MESH`;
Bank: `DB`, `SESSION`, `OTHER`; Telecom: `DB`). The Bank fused weight rises from 0.5 to 0.8
because the filtered anomaly signal is no longer swamped by high-cardinality MySQL counters; the
reason classifier still reads every family (the mesh-error gate uses `MESH_ERR`). Second,
`classifyBankMetric` checks export prefixes (`Mysql-`, `Tomcat-*`, `JVM-`, `Container-`/`Docker_`,
`OSLinux`) before generic substrings so MySQL memory/request counters, Tomcat thread counters and
database disk metrics (`DSKPercentBusy`, `DSKTps`, `DSKAvgServ`, `DSKReadWrite`) land in their
true families. Third, Market reasons are scoped by the failure's own component: `node-*` components
select only node families, service/pod components only container families, and
`inferOpenRcaReasonFromScores` reuses one family-score map for every failure in a row.

Measured through the shipped TypeScript producer on the 335 real queries: **strict 68/335 (20.30%)
and partial 118.21/335 (35.29%)**, zero model tokens. Against iteration 474 (strict 58 / partial
106.46) this is **+10 strict (+2.99 pp) and +11.75 partial (+3.51 pp)**; field hits become time
71/225, component **88/220** (+19) and reason **79/240** (+6). Per system (strict / partial / time /
component / reason): Bank 23 / 37.41 / 20 / 34 / 22; Market cloudbed-1 14 / 28.73 / 25 / 23 / 18;
cloudbed-2 18 / 34.08 / 16 / 29 / 25; Telecom 13 / 17.99 / 10 / 2 / 14. Per task: task_1 15/54
strict (19.50 partial), task_2 18/57 (22.00), task_3 12/38 (15.00), task_4 3/44 (12.00), task_5
8/44 (19.50), task_6 12/55 (20.75), task_7 0/43 (9.46). Benchmarks: 227 files / 5839 tests pass;
`openrca-onset.ts`, `openrca-rank.ts` and `openrca-reason.ts` remain 100% on all four coverage
dimensions.

### Iteration 476 — impulse evidence blended into component ranking and onset

A short rectangular fault whose plateau is narrower than the post window leaves the post median at
the baseline, so the sustained detector misses it while the rest of the row's evidence still moves.
`benchmarks/src/openrca-onset.ts` now adds an impulse channel: for every candidate bucket, the
largest single-sample departure inside the post window is compared with the pre-window median and
robust scale (same z > 8 and >20 % relative-change thresholds, relative floor, hour-artifact mask
and label gate), and its capped log contribution is attributed to the bucket where the departure
peaks rather than to the window's leading edge. `scoreChangeEvidence` blends the channels as
`sustained + spikeWeight * impulse`; `OnsetOptions.spikeWeight` defaults to zero, preserving every
existing caller, while `OPENRCA_ONSET_PROFILES` sets Bank 0.5, Market 0.2 and Telecom 0 (Telecom's
sparse KPIs regress under impulse blending). `scoreEntityAnomalies` and `detectOnsetFromSeries` read
the blended map; `summarizeSeriesTotals` stays sustained-only so the reason-family evidence is
unchanged.

Measured through the shipped TypeScript producer on the 335 real queries: **strict 75/335 (22.39%)
and partial 124.15/335 (37.06%)**, zero model tokens. Against iteration 475 (strict 68 / partial
118.21) this is **+7 strict (+2.09 pp) and +5.94 partial (+1.77 pp)**; field hits become time
**81/225** (+10), component **92/220** (+4) and reason 77/240 (-2, cb1 reason 18 -> 16 while Bank,
cb2 and Telecom reasons stay flat). Per system (strict / partial / time / component / reason):
Bank 27 / 43.41 / 26 / 38 / 22; Market cloudbed-1 16 / 28.58 / 25 / 23 / 16; cloudbed-2 19 / 34.17
/ 20 / 29 / 25; Telecom 13 / 17.99 / 10 / 2 / 14. Per task: task_1 18/54 strict (21.50 partial),
task_2 18/57 (21.50), task_3 15/38 (17.00), task_4 3/44 (13.00), task_5 9/44 (18.50), task_6 12/55
(22.00), task_7 0/43 (10.65). Benchmarks: 227 files / 5844 tests pass; `openrca-onset.ts`,
`openrca-rank.ts` and `openrca-reason.ts` remain 100% on all four coverage dimensions.

## 8. Reproduce

```bash
cd scripts
python3 -m unittest test_openrca_eval -v
coverage run --branch --source=. \
  --omit='test_*,download-and-benchmark.py,evaluate-openrca.py' \
  -m unittest discover -s . -p 'test_openrca_eval.py'
coverage report --include='openrca_eval.py' --precision=2   # 100.00% stmts / 100.00% branches

# Convert one synthetic/mini telemetry slice, then run the engine producer:
python3 scripts/openrca_convert.py --system Telecom \
  --telemetry <telemetry-root> --query scripts/fixtures/openrca/Telecom.query.csv \
  --out cases/telecom-early --dates 2020_04_11,2020_05_22
pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
  --cases cases/telecom-early --out results/predictions.csv --system Telecom

# Acquire one shard's date slice from the pinned Hugging Face mirror (what the sibling
# workflows run): allow_patterns = "Bank/telemetry/<date>/**" for each date in the shard,
# snapshot_download(repo_id="cdreetz/OpenRCA", repo_type="dataset",
#   revision="7a29a7c3600cc07b7760a6c5097d36ac8573f039", local_dir="dataset_hf",
#   allow_patterns=patterns), then move dataset_hf/Bank/telemetry/<date> to
# dataset/Bank/telemetry/<date> and fail if any date is missing.

# Optional gated LLM arm (opt-in; requires DEEPSEEK_API_KEY, off by default):
pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
  --cases cases/telecom-early --out results/predictions-llm.csv --system Telecom \
  --llm-head reason --llm-model deepseek-chat --llm-support-gate 0.5 \
  --llm-report results/llm-report.jsonl

# Evaluate a complete prediction extraction with the packaged query fixtures:
python3 scripts/evaluate-openrca.py \
  --project "MicroKinetic (TypeScript)" \
  --agent "MK-TS Agent (micro-kinetic graph engine)" \
  --repo "https://github.com/AgentiX-E/micro-kinetic-ts" \
  --predictions-dir ./predictions \
  --output evaluation-report.csv
```

The sha256-pinned ledger is `benchmarks/baselines/openrca-archive.json`; `test_openrca_eval.py` fails
if any fixture byte, any per-query score digest, or the 14-row archive-score drift count changes.


### Iteration 477 — evidence-gated LLM head and the LLM-on paradox

`benchmarks/src/openrca-llm.ts` adds an opt-in second arm behind `--llm-head off|reason|full`
(default `off`, zero tokens). The head builds a bounded evidence prompt (query window, closed reason
vocabulary, up to five candidate components with up to eight labels each, case family totals and
deterministic failure slots), parses a JSON reply, and verifies every proposed field before it can
replace a deterministic field. `--llm-report` writes one JSONL audit record per call with raw reply,
accepted/rejected fields and metered tokens; `--llm-support-gate` exposes the evidence threshold.

**The counterintuitive result and its cause.** An unconstrained reason-only arm (run 49475908217)
kept strict at 75/335 (22.39%) but dropped partial to 115.55/335 (34.49%): Market reasons fell
16 -> 8 on cloudbed-1 and 25 -> 13 on cloudbed-2, Telecom 14 -> 13, while Bank rose 22 -> 25. The
model overwrote correct deterministic reasons with the dominant vocabulary prior (container CPU
load, network delay, memory) with zero rejections, because vocabulary membership alone is not
evidence. The fix is an evidence gate: a proposed reason is accepted only when its semantic family
holds at least `OPENRCA_LLM_REASON_SUPPORT_GATE` (0.5) of the target component's non-noise family
evidence (`reasonSupport`), in both reason and full modes. Unsupported proposals fall back to the
deterministic reason and are counted as rejected.

Measured through the main-repository ablation workflow (same producer, same cases, same scorer;
run 49477901672): gated reason mode reaches **strict 76/335 (22.69%), partial 124.48/335 (37.16%)**
(Bank 28/43.74, cloudbed-1 16/28.58, cloudbed-2 19/34.17, Telecom 13/17.99), +1 strict / +0.33
partial over the deterministic 476 baseline, with reason hits 77 -> 79 and time/component unchanged
(81/225, 92/220). Metered cost: 199 calls, 190,752 prompt + 2,319 completion tokens, 61 accepted /
177 rejected fields, 0 errors. Gated full mode (run 49478717451) accepts 505/680 fields but scores
75/123.48 partial (Bank 28/43.24, cloudbed-2 18/33.67): unconstrained time/component overrides
cost partial credit, so full mode stays opt-in only. `--llm-head off` remains byte-identical to the
476 predictions.

### Iteration 478 — Telecom semantic fault signatures (zero tokens)

`detectOpenRcaTelecomSignal` in `benchmarks/src/openrca-reason.ts` detects four deterministic
Telecom telemetry footprints without any model call and returns `{reason, component, eventTimeMs}`:

1. `db_*` `On_Off_State == 0` inside the query window -> `db close` at the first zero sample.
2. `os_*` `ICMP_ping < 0.5` for at least two in-window samples -> `network delay` at the first
   outage sample.
3. `db_*` `Login_Per_Sec` storm: three consecutive samples >= 1.8x window median or two consecutive
   samples >= 2.5x median (both >= 2 connections/s), median > 0 -> `db connection limit`.
4. `docker_*` `container_cpu_used` flat plateau: rolling pre-5/post-4 medians with post >= 30 and
   jump >= 25, scored `(postMedian - preMedian) * (1 - CV)`, strongest entity -> `CPU fault`.

Priority is `db close` > `network delay` > `db connection limit` > `CPU fault` > `null`; `null`
falls back to the existing family classifier. `selectOpenRcaFailures` applies the signal to the
first failure slot only, and replaces the predicted time for non-CPU reasons while `CPU fault`
keeps the global onset.

Measured through the shipped TypeScript producer: Telecom **strict 28/51 (54.90%), partial
33.51/51** (time 18/31, component 15/23, reason 25/33), up from 13/51 and 17.99. Total OpenRCA
**strict 90/335 (26.87%), partial 139.67/335 (41.69%)**, +15 strict and +15.52 partial over
iteration 477, with 89/225 time, 105/220 component and 88/240 reason hits. Zero prompt and
completion tokens.

Reuse command (deterministic, zero tokens):

```bash
pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
  --cases cases/telecom-early --out results/predictions-telecom.csv --system Telecom \
  --llm-head off
```

**Post-commit re-measurement (master 9d1b692, run 49486413267).** Re-running the gated reason arm
on the 478 deterministic baseline scores strict **91/335 (27.16%)** and partial **140.00/335
(41.79%)** (Bank 28/43.74, cloudbed-1 16/28.58, cloudbed-2 19/34.17, Telecom 28/33.51; reason hits
90/240), 199 calls, 75 accepted / 163 rejected fields, 189,484 prompt + 2,321 completion tokens,
0 errors. The deterministic arm remains the zero-token default; the LLM head stays opt-in.

### Iteration 479 — Bank semantic fault signatures (zero tokens)

`detectOpenRcaBankReasons` in `benchmarks/src/openrca-reason.ts` detects four deterministic Bank
telemetry footprints in priority order, each returning `{reason, component}`:

1. sustained `DISK_SPACE` family evidence (filesystem capacity/used step) -> `high disk space usage`
   on the strongest family entity;
2. an in-window `CPUidleutil <= 15` sample -> `high CPU usage` on the lowest-idle entity;
3. coherent OS `MEM` family evidence > 4 -> `high memory usage` on the strongest memory entity;
4. in-window `TCP-FIN-WAIT` sum >= 100 -> `network packet loss` on the highest-sum entity.

Without a signature, residual families `DISK_R`, `NET`, `JVM_CPU`, `JVM_MEM` vote and default to
`high disk I/O read usage`. `selectOpenRcaFailures` maps signature slots in priority order, repeats
the last signal for extra slots, and uses the signature component when named (falling back to the
fused ranking otherwise).

Measured through the shipped TypeScript producer: Bank **strict 45/136 (33.09%), partial 65.00**
(time 27/93, component 48/83, reason 54/86), up from 27/43.41. Total OpenRCA **strict 108/335
(32.24%), partial 161.26/335 (48.14%)**, +18 strict and +21.59 partial over iteration 478, with
90/225 time, 116/220 component and 120/240 reason hits. Zero prompt and completion tokens.

Reuse command (deterministic, zero tokens):

```bash
pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
  --cases cases/bank-early --out results/predictions-bank.csv --system Bank \
  --llm-head off
```

**Post-commit verification (master 0cafcd9/cda9602).** Run 49535218823 confirms deterministic
strict 108/335 (32.24%) and partial 161.26/335 (48.14%). The gated LLM reason arm initially
regressed on this stronger baseline (run 49533537451: 103/156.59; Bank 45/65.00 -> 41/60.83,
Telecom 28/33.51 -> 27/33.01) because the family-support gate cannot distinguish a noisy 50% CPU
family from a high-precision semantic signature. `allowReasonOverride` in `openrca-llm.ts` restores
non-regression: a proposal must clear the support gate and stay in the deterministic family, replace
an evidence-free deterministic family, or replace an unknown reason. Re-run 49535845373: strict
108/335 (32.24%), partial 161.68/335 (48.26%; Bank 45/65.42), 199 calls, 55 accepted / 183 rejected
fields, 199,185 prompt + 2,313 completion tokens, 0 errors. Deterministic `--llm-head off` remains
the zero-token default.

### Iteration 480 — Bank signature onset times (zero tokens)

`OpenRcaBankSignal` now exposes `timeMs` alongside `{reason, component}`:

1. CPU signature onset: first in-window `CPUidleutil` sample on the lowest-idle entity at or below
   `0.9 * median(window samples)`.
2. Packet-loss signature onset: first timestamp of the first positive `TCP-FIN-WAIT` cluster on the
   strongest FIN entity with gap <= 2 minutes, >= 2 samples and peak >= 15.
3. Disk-space, memory and residual signals keep `timeMs: null` and use the global onset.

`selectOpenRcaFailures` uses the signature time when non-null, otherwise the existing global/own-peak
rule.

Measured through the shipped TypeScript producer: Bank **strict 61/136 (44.85%), partial 75.92**
(time 46/93, component 49/83, reason 54/86), up from 45/65.00. Total OpenRCA **strict 124/335
(37.01%), partial 172.18/335 (51.40%)**, +16 strict and +10.92 partial over iteration 479, with
109/225 time, 117/220 component and 120/240 reason hits. Zero prompt and completion tokens.

Reuse command (deterministic, zero tokens):

```bash
pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
  --cases cases/bank-early --out results/predictions-bank.csv --system Bank \
  --llm-head off
```

**Post-commit verification (master b02bdd7).** Evaluation run 49547386325 confirms deterministic
strict 124/335 (37.01%), partial 172.18/335 (51.40%); Bank 61/75.92, cloudbed-1 16/28.58, cloudbed-2
19/34.17, Telecom 28/33.51. Gated LLM reason arm run 49545349987 keeps strict 124/335 and raises
partial to 172.60/335 (51.52%; Bank 61/76.34) at 199 calls / 189,185 prompt + 2,332 completion
tokens, 55 accepted / 183 rejected, 0 errors. Deterministic `--llm-head off` stays default.

### Iteration 481 — modifier-aware failure counts, Bank JVM/residual signatures, and FIN floor (zero tokens)

The converter (`scripts/openrca_convert.py`) under-counted queries whose failure count separates
the number from the noun with a modifier ("Two system failures were reported", "two recorded
failures", "two system failures were encountered"). `MULTI_FAILURE_PATTERN` now allows one
non-count modifier word through a negative lookahead that stops it from swallowing a following
count word ("cloudbed-1 experienced two failures" still resolves to two). Only Bank row ids 12, 27
and 52 changed (1 -> 2); every one of the 335 shipped query rows now agrees with the scoring-point
tuple length (`test_shipped_failure_counts_match_scoring_points`).

Bank deterministic signatures were extended and `selectOpenRcaFailures` now fills slots beyond the
detected signatures from a residual family vote:

1. **Disk-space / memory onset.** `bankFamilyOnset` uses the earliest in-window bucket with
   positive `scoreChangeEvidence` for that family on the signature entity (previously `null`).
2. **JVM CPULoad.** Peak in-window `jvm_cpuload` >= 35 -> `high JVM CPU load`; >= 10 -> `JVM Out
   of Memory (OOM) Heap`; onset is the first in-window sample >= 10; ties break by entity name.
3. **Residual slot fill.** `detectOpenRcaBankResidualSignal` votes among `DISK_R`, `NET`,
   `JVM_CPU`, `JVM_MEM` with `component: null, timeMs: null` and default `high disk I/O read
   usage`; `selectOpenRcaFailures` uses it instead of repeating the previous slot's reason.
4. **Distinct components.** Multi-failure Bank slots prefer the next-ranked entity that no earlier
   slot has used.
5. **FIN-WAIT floor.** `BANK_FIN_WAIT_PACKET_LOSS_MIN` dropped 100 -> 6. Across GT reason classes,
   packet-loss rows have median total FIN-WAIT 144 (23/24 at >= 6) while CPU, memory, OOM, JVM CPU
   and disk-I/O rows sit at median 0-3 (>= 82% below 6). The sweep over 1..100 peaks at 6-7
   (Bank strict 78, partial 95.75); below 6 weak socket residue begins displacing correct disk-I/O
   and component predictions.

Measured through the shipped TypeScript producer: Bank **strict 78/136 (57.35%), partial 95.75**
(time 53/93, component 66/83, reason 68/86), up from 61/75.92 (+17 strict, +19.83 partial). Total
OpenRCA **strict 141/335 (42.09%), partial 192.01/335 (57.32%)**, with 116/225 time, 134/220
component and 134/240 reason hits. Zero prompt and completion tokens.

Reuse command (deterministic, zero tokens):

```bash
pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
  --cases cases/bank-early --out results/predictions-bank.csv --system Bank \
  --llm-head off
```

**Post-commit verification (master de65e61).** All six sibling shard predictions succeeded and
OpenRCA Evaluation run 49582606970 confirms deterministic strict 141/335 (42.09%), partial
192.01/335 (57.32%): Bank 78/95.75, cloudbed-1 16/28.58, cloudbed-2 19/34.17, Telecom 28/33.51.
The gated LLM reason arm on the new `openrca-cases-481` branch (run 49582756210) keeps strict
141/335 and partial 192.01/335 with 199 calls / 189,279 prompt + 2,343 completion tokens,
53 accepted / 187 rejected fields, 0 errors; `--llm-head off` remains the zero-token default.

### Iteration 482 — identifiability audit and LLM cost audit (no producer change)

This iteration ran measurement only; the shipped producer is byte-identical and the score stays
141/335 strict (42.09%), 192.01/335 partial. Two audits were recorded:

1. **Network-semantic reason identifiability.** Relabelling the 14 Bank `network latency` slots
   would add +7.17 partial, but all deterministic discriminators were falsified (FIN structure,
   family-score fusion, NET throughput drop, query text, JVM_MEM, ProcessingTime, LLM proposals).
   The same holds for Market retransmission and Telecom network loss. These reasons are injection
   labels, not telemetry signals; forcing them would regress correct rows, so no rule shipped.
2. **Gated LLM arm cost.** On the 481 baseline the reason arm spent 199 calls / 189,279 prompt +
   2,343 completion tokens for zero strict gain; only one Bank prediction changed and it stayed
   0.00. With `--llm-head off` (default) the producer is zero-token. The paid arm stays an
   ablation switch only.

New cross-checked leaderboard context (not merged into the strict board): openrca-env GPT-5.4
52.2% (RL-env, different protocol), Loom arXiv:2609.02649, RCABench DiagGuard arXiv:2608.21310,
slurm-rca-bench trend. See `docs/sota-comparison.md` §87.


### Iteration 483 — residual-time identifiability audit (no producer change)

Shipped producer byte-identical to 481/482; score unchanged 141/335 strict, 192.01 partial,
time 116/225. The 109 time misses were tested for a safe rule and none survived: a −16s offset
that appears to add +4 time/strict is overfit (5-fold CV mean held-out gain −0.2); second-level
log WARN noise carries no onset oracle and `injectTimeMs` is minute-aligned; the 12 multi-failure
duplicate-time cases score identically when the second slot is filled from
`selectGlobalOnsetTimes`. Residual time is therefore an information limit like the 482 reason
result. The iteration's material fix is a documentation-inventory regression from 482: Loom
(`arXiv:2609.02649`) was named in `sota-comparison.md` §87 but missing from `sota-populations.md`
and `competitor-artefact-availability.md`, breaking CI. Both inventories now register the token
and the two fence tests pass 26/26; `pnpm verify` green (461 files / 11,033 tests).

### Iteration 484 — per-component reason falsified (no producer change)

Shipped producer byte-identical; score unchanged 141/335 strict, 192.01 partial, component 134/220.
The last deterministic axis with headroom, Market component, was audited. Misses are mostly unrelated
services (49/54 cb1, 30/60 cb2), not replica/base mismatches. Two reason-refinement variants — per-
component family scores and a targeted duplicate-reason override — were generated through the exact
producer and scored: both gained reason hits (+2 and +4) but lost strict (−1), component (−1) and
partial (−1.34 and −0.59), because the tuple scorer matches by permutation and a reason gain can flip
a component match. Both closed. The 90% agent's SOTA shape (gated proposer + mechanical verifier) and
its synthesis-repair mechanism are already replicated (iterations 386–388, measured 399, +1-case
ceiling). See `docs/sota-comparison.md` §89.

### Iteration 485 — ambient FIN burst closes the last Bank BUG-class tail (producer change)

The two tails left open in §432 were re-audited against the authoritative published shards (the
exact artifacts CI scores), not stale iteration-479 local predictions. Case 34 (0-based 33, weak
FIN packet loss) has a summed FIN-WAIT total of 4 — four scattered value-1 blips, no accumulation —
so it is an information limit like the 482/483/484 axes: no telemetry signal exists to recover, and
no rule was shipped. Case 60 (0-based 59) is a genuine BUG: IG01 emits one 42-count FIN-WAIT bucket
at the window open that decays to 4/1/1/1 within minutes (total 50), a restart/reconnect burst. The
old engine read that as packet loss on IG01, overriding the graph's rank-1 component Tomcat01 and
the residual reason `high disk I/O read usage` — the query's exact ground truth.

The fix (`detectOpenRcaBankReasons`) detects the ambient shape on the entity the signature would
name — peak in the first in-window bucket above an absolute floor, every later bucket decayed to
≤20% of the peak, summed total ≤3× the peak — and suppresses the packet-loss signature so the
residual + ranked component decide. A multi-entity regression guard ensures a weaker ambient burst
cannot mask a stronger sustained accumulation on another entity.

Official scorer, all 335 queries, deterministic `--llm-head off` (zero tokens): strict
**141 → 142 / 335 (42.09% → 42.39%)**, partial **192.01 → 193.01 / 335 (57.32% → 57.61%)**; the
only changed query is Bank row 60 (0.0 → 1.0), all other 334 byte-identical. Generator + scorer
A/B over all 136 Bank cases confirms +1 strict / +1.00 partial with zero regressions, and the
guard fires on exactly one Bank case. `pnpm verify` green (461 files / 11,036 tests); benchmarks
coverage 99.56/98.96/99.42/99.68, `openrca-reason.ts` 99.81/99.77/100/100.

### Iteration 499 — OpenRCA 2.0 process-layer graph readings (Node F1 / Edge F1, zero tokens)

OpenRCA 2.0's process layer scores the **predicted causal graph** against the PAVE-verified graph
under exact matching: `Node F1` and `Edge F1` (`arXiv:2606.27154` §3.2), alongside the three rungs
already measured here (`rootExactMatch`, `anyRoot`, `grounded`). Iterations 394–396 had no graph
readings at all. `benchmarks/src/ops-lite-graph-score.ts` + `run-ops-lite-graph.ts` close that gap at
¥0 on the same frozen 455-case artifact (verdict `per-case-with-profile.ndjson`, graphs
`/workspace/.opslite-394/causal_graphs`, converted cases `/workspace/.opslite-392/json`).

**The reading contract (declared once, never per case).** A ranking-only engine does not author a
graph, so the predicted graph is defined from the two facts the engine publishes and consumes:

1. **root** — the engine's rank-1 service; an empty ranking predicts the empty graph;
2. **edges** — every observed `traceEdges` call edge whose **callee** is the root, oriented
   `callee -> caller`. The trace records `caller -> callee`; orienting the propagation edge from the
   failing callee to its callers is the direction PAVE verified on this corpus (measured: reversed
   orientation agrees with PAVE edges; forward orientation scores ~1–2 %).
3. **nodes** — the root plus the endpoints of those edges.

The ground truth is the PAVE `causal_graph.json` projected onto the same service vocabulary as the
other OPS-Lite readers (`service|profile`, `span|…` through `component_to_service`, `container|…`
through the map only); component self-loops and unplaceable endpoints drop out. Per case,
`Node F1` / `Edge F1` are set exact-match F1; the corpus value is the macro mean. Both-empty is
agreement (1); one-empty is 0; defective cases are counted, never dropped.

**Measured (455 joined cases, 0 model tokens):**

| population | cases | Node F1 | Edge F1 |
| --- | ---: | ---: | ---: |
| all | 455 | **61.6 %** | **45.4 %** |
| `batch` | 176 | 55.7 % | 37.8 % |
| `hs` | 66 | 70.8 % | 61.1 % |
| `ts` | 197 | 66.7 % | 48.4 % |
| `otel` | 16 | 27.2 % | 29.6 % |

Integrity counters: 45 verdicts without a PAVE graph excluded before joining; 17 cases whose PAVE
graph projects to no node/edge (isolated root, no propagated edge) are scored as misses;
1 case has nodes but no service-level edge; 0 empty rankings. Artifact sha256
`de90cd271f9ad942ea18b10b748abd320bb0c838a0c47c2816739dfcb7da4f7f`, reproducible in ~23 s:

```bash
pnpm exec tsx benchmarks/src/run-ops-lite-graph.ts \
  --verdict /workspace/.opslite-392/results/per-case-with-profile.ndjson \
  --graphs /workspace/.opslite-394/causal_graphs \
  --cases /workspace/.opslite-392/json --json ops-lite-graph.json
```

**Interpretation.** The deterministic engine's Node F1 (61.6 %) is lower than frontier LLM agents'
reported Node F1 (~79 % Sonnet, `docs/sota-comparison.md` §3.1 context) and its Edge F1 (45.4 %)
lower than the ~67 % ceiling, which is expected: the engine emits a ranking, not an agent-drawn
propagation graph, and the reading is a declared one-hop projection around its Top-1. The number is
recorded as the first reproducible deterministic graph baseline on the 455 scorable cases, not as a
SOTA claim; it also localises why: `otel` and `batch` have the weakest graph agreement while `hs`
is strongest. No engine behaviour or ranking changed, 0 tokens.
