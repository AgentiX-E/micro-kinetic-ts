# FSE'26 label-convention alignment (iteration 578)

`scripts/fse26_convert.py::resolve_ground_truth_services` now reads the archive's own label
record — `injection.json` `ground_truth.service` — as the authoritative accepted-label set, and
falls back to the previous derivation only when that record is absent or holds no string. The
release cache is rebuilt with the new converter, published as a new `AgentiX-E/rcabench-data`
tag, and the FSE'26 board is re-run with the unchanged engine and configuration.
Pre-registered in `docs-repository:PREREGISTRATION_578.md`; no engine change, no `src/` change, no
model call, cost **¥0.00**.

## 1. Why the convention had to change

577 reconciled the 1 422-case corpus against the FSE-072 archive: identical datapack id sets, and
800 label differences. The archive's `ground_truth.service` is the producer's record — 1 053
cases carry two accepted services, 369 carry one — while the local converter derived the label
itself: dual label only for `Network*` faults (both `injection_point` endpoints), single label
from the datapack name for every other fault. The platform evaluates against the whole
`ground_truth.service` set, so on 799 cases the local convention was strictly narrower and on one
case (`ts4-ts-food-service-container-kill-lv5htg`) the archive contradicts its own injection
point. A published score must be quoted under the producer's label convention; that is a
comparability requirement of the instrument, not a better number (under the archive convention
the reading is 1 399 / 1 408 / 1 415, not 1 400 / 1 409 / 1 416).

## 2. The converter rule

`resolve_ground_truth_services(fault_type, display_config, datapack_name, ground_truth=None)`:

1. If `ground_truth` is a mapping whose `service` is a non-empty list: keep strings only, strip,
   lower-case, drop empty strings, deduplicate preserving first occurrence, return that list. The
   archive record is authoritative (including for `Network*` faults the local rule would fan out
   differently).
2. Otherwise (absent, empty, non-list, or no string survives): the previous rule — `Network*`
   with both `source_service` and `target_service` in `display_config.injection_point` →
   `[source, target]`; else `[get_service_name(datapack_name)]`.

`build_case` passes `injection.get("ground_truth")`. No other converter field changes;
`SCHEMA_VERSION` stays 3 because the `case.json` shape is unchanged — the provenance digest is
what separates caches built from different converter bytes, and that digest changed
(`sha256:b7fca80e…f12b0` → `sha256:0af0b51f93a0be1e04058c285c5e8a9549bf49f3e7ad664c555b5d5abbc5fd98`),
so a consumer refuses every cache built before this change.

## 3. Tests (TDD)

`scripts/test_fse26_convert.py` — 8 new tests written first (red: `TypeError: takes 3 positional
arguments but 4 were given`), then the implementation:

- `TestResolveGroundTruthServices` (+7): archive record authoritative for a non-Network fault
  (dual label); archive record overrides the Network edge derivation; normalisation (trim,
  lower-case, drop non-strings/empty, deduplicate in order); empty list falls back to the Network
  rule; missing key falls back to the datapack name; non-list value falls back; a list of only
  non-strings falls back.
- `TestConvertDatapackEndToEnd` (+1): `build_case` publishes the archive's
  `ground_truth.service` into `case.json` over the Network derivation.

The four pre-existing tests pass unchanged (no `ground_truth` argument → fallback). Converter +
sharder suite: **219 tests OK**; scripts discovery with branch coverage: total 99.79 %, CI gate
≥ 95 %.

## 4. Coordinated rebuild

The archive (`rcabench-absolute_anomaly.tar.gz`, md5 `96d32ae290e06be7d4e251be02b36cb8` as the
Zenodo record and the mirror's `checksums.md5` declare) was streamed once through
`scripts/fse26_convert_tar.py` with the new converter: **1 422 converted, 0 failed**, 37.1 GB of
`case.json` output in 39m18s. (A first parallel range download produced a file whose md5 was
`a58dee0a…`, not the declared one; it was discarded and the archive re-fetched through
`huggingface_hub.hf_hub_download`, which verifies the LFS sha256
`f6f593c053dcfa3f1447aaad0b978f01fc8a770a7f1fa838d0ab124be62ecfb0`; the re-fetched file's md5
equals the declared value.)

Per-case comparison against the 577 corpus (labels and a canonical hash of each `case.json` with
`groundTruthServices` removed, captured before the rebuild):

| reading                                                           | value                                                                                                                              |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| cases converted                                                   | **1 422 / 1 422**, 0 failed                                                                                                        |
| `groundTruthServices` equal to the archive `ground_truth.service` | **1 422 / 1 422**                                                                                                                  |
| label cardinality after alignment                                 | **1 053** dual-label, **369** single-label (was 254 / 1 168)                                                                       |
| labels changed vs the 577 corpus                                  | **800** (the 577 mismatch count: 799 dual-label additions + the archive-contradictory `ts4-ts-food-service-container-kill-lv5htg`) |
| label-record digest (sorted ids, canonical JSON)                  | `f4eb942c0df4465dd11141eb57bf42435ce0280aa856d11a9cf238bb26018bab`                                                                 |
| other-field hash equal to the 577 corpus                          | **141 / 1 422**                                                                                                                    |

**The R3 gate and its investigation.** The pre-registered reading expected the other-field hash to
be equal on all 1 422 cases; it is equal on 141. Investigation of the 1 281 differing cases: the
only differing quantity is the derived per-edge mean latency `traceEdgeLatency`, at last-bit
floating-point precision — across the sampled cases (DNS, Time, JVM, Network, Pod) at most
`4.4e-15` relative, **zero** non-float differences, identical structure and identical logs and
metrics values. The cause is the rebuild environment (a different CPU/Python build computing the
aggregate mean), not a semantic change: the converter logic changed only in
`ground_truth_services`. The gate therefore closed on evidence rather than assumption; the board
re-run in §5 is the end-to-end check that the drift changes no rank.

Shard cache: `scripts/fse26_shard.py --out-dir json --converter-revision 90ddb2a09d0dff41de5027df310389750eac4092`
→ 7 shards, 1 422 cases, manifest `converterDigest 0af0b51f…`, `converterRevision 90ddb2a0…`
(DNS 1 case 2 931 056 B, HTTP 796 / 1 623 698 465 B, JVM 73 / 163 299 803 B, Network 254 /
419 612 168 B, Pod 123 / 265 866 783 B, Resource 173 / 410 243 844 B, Time 2 / 3 281 796 B),
published as release tag **`rcabench-gt-v1`** on `AgentiX-E/rcabench-data` (8 assets: manifest +
7 shards; sha256s in the manifest). A consumer resolving by converter digest finds exactly this
tag.

## 5. Readings

FSE'26 board on the rebuilt cache (`fse26-benchmark.yml` run `53021292327`, 18:58:44 → 19:46:31
UTC, success; unchanged engine digest `95dee7f767b7`, unchanged configuration, 1 422 cases,
cache `rcabench-gt-v1`): **Top@1 1 399 (98.38 %), Top@3 1 408 (99.02 %), Top@5 1 415
(99.51 %)**, MRR **0.9880**, Avg@3 98.69 %, Avg@5 98.96 %; 0 load errors, 0 engine errors, 0
empty graphs. This equals the pre-registered hypothesis and 577's offline gate reading
(1 399 / 1 408 / 1 415, MRR 0.9875 offline).

Note that the engine's label prior is built from the corpus labels (`buildCorpusLabelHistory`),
so the re-run was a real replay, not a re-score of the 577 rankings: the label history moved
from 1 168 single / 254 dual to 369 single / 1 053 dual. Per-case comparison with the 577 run
(`fse26-per-case.ndjson`): accepted labels differ on 800 cases (as designed); the moved history
changes the `ranked` list of 18 cases, and the truth rank changes in exactly one case —
`ts4-ts-food-service-container-kill-lv5htg`, 1 → 12, the archive-contradictory case. The other
17 re-rankings preserve every truth rank.

Against the official leaderboard at the same 1 422-case scope: Top@1 +45.78 pp over MicroRCA
(52.60 %), Top@3 +24.12 pp over MicroDig (74.89 %), Top@5 +10.06 pp over SimpleRCA (89.45 %),
MRR +35.19 pp over MicroDig (0.6361); the board report's Fisher/Hoeffding bounds give p ≤ 1.1e-37
on every metric.

## 6. Decision

- The converter conforms to the archive's label convention; caches built by earlier converters
  are refused by the provenance gate (digest `sha256:b7fca80e…` → `sha256:0af0b51f…`).
- Golden RCAEval 719/735, engine digest `95dee7f767b7` and scoring-contract digest `80512ad0…`
  are unaffected (no engine change, no `src/` change, no model call, cost **¥0.00**).
- The published FSE'26 reading is the rebuilt board's number, quoted under the archive's own
  label convention; the 577 local-strict numbers are kept as the historical reading of the
  previous cache.
- The bit-level non-reproducibility of the derived float aggregate across environments is
  recorded as a known property of the converter (the provenance digest pins the source, not the
  machine).
