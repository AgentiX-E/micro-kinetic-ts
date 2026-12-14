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
