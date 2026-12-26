# OPS-Lite measurement — reproducing the 73.0 % Top@1 (iteration 393)

OPS-Lite (`ops-lite-fault-service-seed42`, 500 cases) is the second population of the FSE'26 RCABench board. This
page is the executable record: every number in `sota-comparison.md` §36 comes from the commands below. No paid
dispatch, no LLM or embedding call; the engine is the shipped deterministic `TreePruner`.

## 1. Where the data actually is

The old "bandwidth-blocked" label named the wrong artifact. Zenodo record 17105974 has three files; its 13.4 GB
`rcabench-absolute_anomaly.tar.gz` holds the 1 422 TrainTicket datapacks, **not** OPS-Lite. OPS-Lite is OpenRCA
2.0, externalised to HuggingFace:

| fact | value |
| --- | --- |
| dataset | `anon-ops/ops-lite` (public, not gated) |
| git snapshot | `9ac09981c08ab02a0b923eab7830d778934851a8` (2026-05-13) |
| manifest | 500 lines; its sha256 `5d4d3960446408a6e43ea87c51a255aa7a39d43a1db6aeb731cf20b18f4fb7cd` is the `datasetRevision` in `board-metrics.ts` — a manifest hash, NOT a git revision |
| access | `huggingface.co` times out from this sandbox; use `HF_ENDPOINT=https://hf-mirror.com` |
| fetched size | 3.2 GB (12 required files per case; `result.json`/`causal_graph.json` etc. skipped) |

Current link sustains ~0.83 MB/s (the historical 25–95 KB/s reading is obsolete). 5 594 files downloaded, 0 failed.

## 2. Fetch

```bash
export HF_ENDPOINT=https://hf-mirror.com
huggingface-cli download anon-ops/ops-lite \
  --revision 9ac09981c08ab02a0b923eab7830d778934851a8 \
  --include "manifest.jsonl" "cases/*/injection.json" "cases/*/env.json" \
           "cases/*/normal_*.parquet" "cases/*/abnormal_*.parquet" \
  --local-dir /workspace/.opslite-392/data
# On connection drops, per-file curl with --retry is more robust than one snapshot_download.
```

Expected: 500 case directories, each with `injection.json`, `env.json` and 10 Parquet files.

## 3. Convert (the OPS-Lite adapter)

OPS-Lite Parquet has the same normalised columns as FSE'26 (`time/metric/value/service_name`;
`time/trace_id/span_id/parent_span_id/service_name`). Three fields differ and are owned by
`scripts/ops_lite_convert.py`, which imports the FSE'26 bridge's readers verbatim:

* `fault_type` is a string (`hybrid`, `PodFailure`) for `batch-*`/`hs*` cases, or an integer index into
  `FAULT_TYPES` for `ts0-*` cases — both map to the loader's `faultType`;
* ground truth is a SET — a list of `{service:[...]}` roots for hybrid cases, or one dict with `service:[...]`
  for TrainTicket cases — always the accepted service set, never guessed from the opaque case name;
* category folds both namespaces into the FSE'26 category table.

```bash
python3 -m pytest scripts/test_ops_lite_convert.py -q          # 12 passed
python3 scripts/ops_lite_convert.py \
  --data-dir /workspace/.opslite-392/data/cases \
  --out-dir  /workspace/.opslite-392/json
# converted 500 cases, skipped 0
```

The output `case.json` is the SAME schema `FSE26Loader` consumes; no loader or engine change.

## 4. Score

```bash
# Board-comparable config (no fault-free profile) — same config as the published 83.83 % FSE'26 run.
pnpm exec tsx benchmarks/src/run-fse26.ts --data-dir /workspace/.opslite-392/json \
  --output results/report.json --per-case-out results/per-case.ndjson
#   Top@1 70.2 %  Top@3 85.4 %  Top@5 89.8 %

# Best config: build a per-corpus fault-free profile, then re-run (containmentOrder can now reorder).
pnpm exec tsx benchmarks/src/build-fault-free-profile.ts \
  --data-dir /workspace/.opslite-392/json --out results/fault-free-profile.json --sigma 3
pnpm exec tsx benchmarks/src/run-fse26.ts --data-dir /workspace/.opslite-392/json \
  --fault-free-profile results/fault-free-profile.json \
  --output results/report-with-profile.json --per-case-out results/per-case-with-profile.ndjson
#   Top@1 73.0 %  Top@3 85.6 %  Top@5 90.0 %
```

## 5. Re-score the artifact (independent second reader)

```bash
pnpm exec tsx benchmarks/src/run-ops-lite-score.ts \
  --rows results/per-case-with-profile.ndjson --out results/rescore.json
#   OPS-Lite re-score: 500 cases
#     Top@1 73.0%  Top@3 85.6%  Top@5 90.0%
#     empty accepted 0  empty ranking 0
#     batch  216  Top@1 72.2%   hs  66  Top@1 84.8%
#     ts     201  Top@1 73.1%   otel 17  Top@1 35.3%
#   vs published best (ShapleyIQ 35.00%): +38.0 pp
#   sha256 036d29290012fa0fbb3592cf17a4ca1848f4c63c29c34c78ca2e64e2797fd992
```

`ops-lite-score.ts` reuses `computeAvgAtKMultiLabel` over each row's accepted set — the same multi-label rule the
runner scored with — and COUNTS defective rows (empty accepted / empty ranking) instead of dropping them. The
headline was independently recomputed from the raw artifact: 365/500 = 73.0 %.

## 6. Integrity

* 500/500 cases downloaded complete; 500/500 converted; 500/500 loaded (0 empty metrics, truth or call graph).
* Per-case verdict file has 500 rows; Top@1 365, Top@3 428, Top@5 450 — all match the runner's report.
* No paid dispatch, no LLM/embedding API call, no key in the repository.
