# RCA-100 v1.0 converter robustness — iteration 584

Two defects surfaced by running the public **RCA-100 v1.0** release (103 tasks, 3.41 GB, CC
BY-NC-SA 4.0) through the iteration-583 converter on a stratified eight-case sample drawn from
`summary.json` *before* any task was fetched.

## 1. Sample

| case | why it is in the sample | metrics / logs / traces / events / alerts rows |
|---|---|---|
| `t026` | minimum alert rows (2) | 89 183 / 529 000 / 440 041 / 447 / 2 |
| `t032` | minimum metric rows (78 675) | 78 675 / 500 000 / 498 000 / 145 / 14 |
| `t045` | maximum metric rows (96 123) | 96 123 / 580 000 / 559 500 / 449 / 12 |
| `t062` | maximum trace rows (800 000), largest single file (40.8 MB) | 95 799 / 610 000 / 800 000 / 337 / 13 |
| `t074` | maximum event rows (475) | 90 037 / 632 020 / 460 000 / 475 / 25 |
| `t080` | minimum log rows (229 000) | 89 533 / 229 000 / 570 037 / 87 / 10 |
| `t090` | maximum log rows (700 000) with 2 alert rows | 91 119 / 700 000 / 510 000 / 110 / 2 |
| `t094` | maximum alert rows (393) | 83 442 / 341 500 / 320 500 / 200 / 393 |

Total 288.5 MB; all 8 convert with exit code 0 in 4.1–10.2 s per case (peak RSS 0.47–1.45 GB), and
`RCA100Loader.loadCase` accepts every converted output (`metrics`, `traces`, `alerts`, call graph
and `injectTime` populated; `events` 0 on four cases because those events fall before each task's
own alert window).

## 2. Defect 1 — null metric values were written as `0.0`

Every sampled case — and `t001` from 583 — carries nulls in exactly one series,
`deployment_availability_rate`:

| case | null rows (full file) | null rows inside the alert window |
|---|---:|---:|
| `t026` | 142 | 17 |
| `t032` | 201 | 7 |
| `t045` | 146 | 21 |
| `t062` | 153 | 28 |
| `t074` | 143 | 18 |
| `t080` | 141 | 17 |
| `t090` | 145 | 21 |
| `t094` | 132 | 7 |
| `t001` | 145 | — |

`_to_float(None)` returned `0.0`, so a missing availability sample became an availability of
**zero** — a fabricated collapse that an anomaly detector would read as a signal.

Fix: `convert_metrics` skips null-valued rows and returns a `MetricConversion`
(`by_entity`, `kept`, `skipped_null_values`); the conversion report gains `metricNullValues`.
After the fix the `deployment_availability_rate` window slice for `t026` has **17 zeros before
and 0 after** (647 kept points), and for `t094` **7 before and 0 after** (270 kept points).

## 3. Defect 2 — the availability verifier could not see served-byte drift

`summary.json` declares 3 662 460 697 bytes. The bucket's own listing serves 3 662 456 456
bytes: **103 of 103 `topology.json` objects are 34–51 bytes smaller than declared** (all other
721 files match exactly). The summary was generated 2026-05-22 and the topology snapshots were
rewritten after it (`Last-Modified: 2026-05-22T05:25:5xZ`).

The verifier only compared `summary.json` with `manifest.txt` internally, so it reported
`violations 0`. It now accepts an OSS `ListBucketResult` (`--listing`) and checks every declared
file against the served size:

```
$ python3 scripts/rca100_availability.py --summary summary.json --manifest manifest.txt \
      --listing listing.xml
ok False · violations 103 · servedFiles 721 · servedBytes 3662456456 · totalBytes 3662460697
t001/topology.json: summary.json declares 167833 bytes, the bucket serves 167793 (delta 40)
```

New violation codes: `SERVED_MISSING`, `SERVED_BYTES`, `SERVED_EXTRA`. Without `--listing` the
verifier still reports `ok True, 0 violations` — the internal check is unchanged.

## 4. Notes (data facts, not defects)

- `t094` yields `logs 0` under `--window-only`: its logs end at 2026-04-04T14:32:14Z (22:32:14
  +08:00) while the task's alert window starts at 14:37:09Z (22:37:09 +08:00). Traces reach
  14:37:26Z and alerts 14:47:48Z. The window filter is correct; the corpus simply has no logs in
  that task's window.
- `t026` has one of its two alerts with no `detailValue`, and several cases carry `INFO`
  severity alerts; both keep the alert and fall back to documented defaults.

## 5. Tests and gates

- `scripts/test_rca100_convert.py`: 36 tests (was 34). New: null value skipped and counted, null
  rows reported by `convert_case`.
- `scripts/test_rca100_availability.py`: 29 tests (was 20). New: listing parsing (directory
  markers, answer-key prefix ignored, malformed XML, non-numeric size), served comparison (clean,
  drift with both sizes, missing/extra), `--listing` CLI clean and dirty exits.
- Coverage (`coverage run --branch`): `rca100_availability.py` 138 stmts / 70 branch and
  `rca100_convert.py` 263 stmts / 114 branch, both **100 %**. Full Python gate 4 670 stmts /
  1 708 branch → 99.23 % locally (11 pre-existing `tarfile.extract(filter=…)` errors need Python
  ≥ 3.12; CI runs 3.13).
- `pnpm verify`: 521 files / 12 377 tests green, lint 0 errors (9 pre-existing warnings),
  deterministic contract pass. No engine change (digest `95dee7f767b7`), **¥0.00**, 0 tokens.
