# RCA-100 v1.0 full census — iteration 585

A census of the public **RCA-100 v1.0** release (103 tasks, 721 files, 3 662 456 456 bytes served,
CC BY-NC-SA 4.0; answer key HTTP 403, scoring contract HTTP 404). Every task was downloaded in
full and converted with the shipped converter; the converted outputs were loaded with the shipped
`RCA100Loader`.

## 1. What was run

```
python3 scripts/rca100_census.py --cases cases --out out --window-only \
    --summary summary.json --listing listing.xml --jobs 4
```

The census imports `rca100_convert.convert_case` (one implementation of the format) and
`rca100_availability.parse_listing`; it adds per-task invariant checks, aggregate totals, a
zero-fact register and the release-coverage checks. 193 s wall clock, peak RSS 2.0 GB for the 103
tasks, 103/103 converted with exit 0.

## 2. Release coverage

| check | result |
|---|---|
| files on disk vs the bucket listing | 721/721 exact (census `CASE_FILE_SIZE` / `CASE_FILE_MISSING` / `CASE_FILE_UNLISTED` empty) |
| tasks declared in `summary.json` vs on disk | 103/103, none missing, none extra |
| task metadata | 103/103 `task_version` 1.0, `region_id` cn-hongkong, all six modalities listed, `alert_window` and `alert_entity` present |
| `scoring_note` | 103/103 identical: the scoring contract and taxonomy are announced for a follow-up release, not this one |

## 3. Converted totals (alert-window slice)

| modality | rows kept | release rows | kept share | per task min–max (median) |
|---|---:|---:|---:|---|
| metrics (samples) | 775 679 | 8 862 111 | 8.75 % | 3 191–17 866 (6 558) |
| logs | 13 047 687 | 53 563 314 | 24.36 % | 0–297 158 (99 993) |
| traces (spans) | 12 727 475 | 51 054 269 | 24.93 % | 0–299 726 (99 891) |
| events | 3 109 | 22 762 | 13.66 % | 0–150 (15) |
| alerts | 1 687 | 3 134 | 53.83 % | 2–117 (9) |

Metric entities **7 769** (62–93 per task, median 72), series after loading **28 835**, call-graph
nodes **9 613**, call-graph edges **3 496** (30–39 per task, median 34), services per task 6–7.
Null metric values skipped and counted: **1 274** (5–34 per task; every one of the 103 tasks
carries the `deployment_availability_rate` nulls found in 584).

## 4. Loader acceptance

All 103 converted directories load through `RCA100Loader.loadCase`:

- 0 exceptions, 103/103 accepted;
- `metricEntities` ≥ 62, series ≥ 235, call-graph nodes ≥ 80, edges ≥ 30 per task;
- **0 non-finite values** in 28 835 series;
- `injectTime` equals the task's alert-window start (ms) on 103/103.

## 5. Invariant outcome — one violation, one data fact

`--window-only` produced **1 hard violation**, `EMPTY_TRACES` on **`t103`**, and 20 notes
(2 `ZERO_LOGS`, 18 `ZERO_EVENTS`). Each is a property of the release, not of the converter:

| case | channel | release evidence |
|---|---|---|
| `t103` | traces 0 in window | `traces.parquet` holds 380 000 spans spanning 2026-04-24 07:03:58 → 07:19:03 UTC (declared 380 000 rows, served bytes match); the task window is 07:23:59 → 07:27:59 UTC, its 5 alerts run 07:25:54 → 07:28:39, logs carry 91 144 and metrics 5 835 samples inside the window — the span capture stops 4 m 56 s before the window opens |
| `t085` | logs 0 in window | logs (373 500 rows) span 04-15 04:56:22 → 05:11:40, window 05:16:23 → 05:20:05 |
| `t094` | logs 0 in window | logs (341 500 rows) span 04-04 14:17:08 → 14:32:14, window 14:37:09 → 14:40:48 |
| 18 tasks | events 0 in window | every event of the file is emitted before the alert window opens (Kubernetes event capture ends 5 s to 6 min before the window start; parses clean: 0 unreadable timestamps, 0 unreadable payloads) |

The census deliberately keeps `EMPTY_TRACES` hard: a task with no in-window trace has no trace
evidence in the channel the engine relies on for propagation, so a reader must see it rather than
inherit a silent zero. Full-file conversion (without `--window-only`) keeps those rows; the zero
is a property of the window slice, not of the download.

## 6. What is not claimed

No RCA-100 score, no E/F/P and no BRiSE `O`: the answer key is HTTP 403 and `prediction_schema.json`
/ `taxonomy.json` are HTTP 404 (re-checked 2027-01-02, all 103 `task.json` announce the contract in
a follow-up release). Cost ¥0.00, 0 tokens; engine digest `95dee7f767b7` unchanged.
