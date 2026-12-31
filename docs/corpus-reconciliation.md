# The FSE-072 corpus reconciliation (iteration 577)

`benchmarks/src/corpus-reconciliation.ts` — the id-level reconciliation of the 1 422-case FSE'26
corpus this programme scores against the FSE-072 archive's own datapack list and label record.
Pre-registered in `docs-repository:PREREGISTRATION_577.md`; no engine change, no `src/` change,
no model call, cost **¥0.00**.

## 1. What the archive is

The HuggingFace mirror `PolarBear2026/RCABench` served all three artifacts of Zenodo record
`10.5281/zenodo.17105974`; every md5 equals the value the Zenodo metadata declares:

| artifact                           |          bytes | md5                                | served by mirror              |
| ---------------------------------- | -------------: | ---------------------------------- | ----------------------------- |
| `rcabench-absolute_anomaly.tar.gz` | 13 444 974 981 | `96d32ae290e06be7d4e251be02b36cb8` | yes (verified after download) |
| `rcabench-fse-26.zip`              |      1 436 695 | `51b80c5d7b79c67e531c2639ec43412f` | yes                           |
| `rcabench-platform-feat-fse26.zip` |        557 891 | `b363d3a0fff3a1047c907648afbe8575` | yes                           |

The archive was streamed once (`scripts`-independent extractor, read-only): **19 991 members**,
**1 422 datapack directories**, each with `injection.json`, `env.json`, `conclusion.parquet`,
`normal_*.parquet` and `abnormal_*.parquet`. The FSE-072 record declares 1 430 validated cases;
the artifact itself contains **1 422**. The residual of 8 is the declaration, not the archive.

Datapack list digest (sha256 of the sorted datapack ids joined by newline):
`7e0d7b8068f66dde5689088401f611b5c7b6e63c3cdd473bf7740bd7a49b3799`.

## 2. The instrument

`reconcileCorpus(local, archive)` — pure, no I/O:

- by `datapack` id; both difference lists sorted; duplicate ids throw by name per side;
- a label mismatch is a shared case whose accepted sets differ after normalising (trim, lower-case,
  deduplicate, set), reported as `{ datapack, local, archive }` with the raw arrays as given,
  sorted by datapack;
- counts are derived from the inputs, never from a declared total.

`reconciliationDigest(result)` — sha256 over the canonical JSON in a fixed field order so equal
reconciliations from different insertion orders share one digest and any change to a count, an id
or a mismatch's raw arrays changes it.

Tests 16 (`benchmarks/__tests__/corpus-reconciliation.test.ts`, written before the module): every
rule by name — identical corpora, sorted differences, one-sided cases not label-compared, set-wise
label normalisation, mismatch reporting with raw arrays sorted, empty accepted lists, duplicate
ids on either side, zero counts, derived counts, digest determinism and sensitivity.

## 3. The reconciliation of the two 1 422-case corpora

| reading                                       | value                                                              |
| --------------------------------------------- | ------------------------------------------------------------------ |
| `archiveCount` / `localCount` / `commonCount` | 1 422 / 1 422 / 1 422                                              |
| `onlyArchive`                                 | **0** (no residual case — the archive has exactly the local 1 422) |
| `onlyLocal`                                   | **0**                                                              |
| `labelMismatches`                             | **800**                                                            |
| reconciliation digest                         | `f519880233354bcdb5541854933898178123eed7cd5560f34a98fbad0e1d9021` |

**What the 800 are.** The archive's `injection.json` `ground_truth.service` is a set: 1 053 cases
carry two labels, 369 carry one. Of the 800 differences, **799** are the local label as a strict
subset of the archive label (the HTTP/DNS/JVM fault families: archive adds the injection point's
callee, e.g. `["ts-basic-service", "ts-station-service"]` against local `["ts-basic-service"]`),
and **1** is a different service altogether:

- `ts4-ts-food-service-container-kill-lv5htg` — `faultType ContainerKill`, `display_config`
  injects on `ts-food-service` (`pod_name ts-food-service-5fd45cf66d-nljst`), while the archive's
  `ground_truth.service` (and `.pod` / `.container`) names `ts-config-service`. The archive's
  own label record contradicts its own injection point on this case.

Mismatches by fault type: HTTPResponseReplaceCode 231, HTTPRequestReplaceMethod 190,
HTTPResponseDelay 89, HTTPRequestDelay 88, HTTPRequestAbort 60, HTTPResponseReplaceBody 51,
HTTPResponseAbort 44, HTTPRequestReplacePath 39, HTTPResponsePatchBody 4, JVMMySQLLatency 2,
DNSRandom 1, ContainerKill 1.

The local bridge (`scripts/fse26_convert.py:resolve_ground_truth_services`) labels a fault with
both endpoints only when `fault_type` starts with `Network`; the platform's evaluation
(`rcabench_platform/v2/experiments/single.py`) matches answers against the whole
`ground_truth.service` set. On 799 cases the local convention is therefore **stricter** than the
platform's; on 1 case the archive is inconsistent with itself.

## 4. The two readings through the 576 gates

Both conventions were scored through `external-reading.ts` (G1 valid, G2 scored, G3 compared):
`corpusId fse-072`, `corpusDigest 7e0d7b80…`, `engineDigest 95dee7f767b7`, config = the recorded
1 422-case config, `expectedCases 1422`, `costYuan 0`.

| accepted-label convention                    | cases | absent |                        AC@1 |                    AC@5 |   Avg@5 | reading digest |
| -------------------------------------------- | ----: | -----: | --------------------------: | ----------------------: | ------: | -------------- |
| local (strict: single label for HTTP)        | 1 422 |      6 | 1 400 / 1 422 = **98.45 %** | 1 416 / 1 422 = 99.58 % | 0.99030 | `69ab7c0b…`    |
| archive (`ground_truth.service`, dual label) | 1 422 |      7 | 1 399 / 1 422 = **98.38 %** | 1 415 / 1 422 = 99.51 % | 0.98959 | `b75b9717…`    |

G3: admissible (protocol, corpus, config 82 fields, case set all match); moves **improved 0 /
regressed 1 / unchanged 1 421**. The one regressed case is the self-contradictory ContainerKill
above: under the local convention the engine's top answer `ts-food-service` is correct; under the
archive's label it is absent from the top five. The 799 dual-label cases change no rank.

## 5. Decision

- The archive has **no residual case**; the previous "1 422 of 1 430" framing was wrong: the
  artefact contains 1 422, and this programme has scored all of them.
- The programme's published FSE'26 reading stays **1 400 / 1 409 / 1 416** (local strict
  convention). Under the archive's own labels it is **1 399 / 1 408 / 1 415**; both are reported,
  the one-case difference and its archive-internal contradiction are named, and neither is a
  model change.
- No converter change lands in this iteration: changing `resolve_ground_truth_services` changes
  the converter digest that `scripts/fse26_provenance.py` checks against the cached manifest, so
  adopting the archive label convention needs a coordinated rebuild of the release cache; it is
  the 578 entry candidate, not a silent local edit.
- No engine change, no parameter change, no refit, no LLM call. `src/` unchanged; engine digest
  `95dee7f767b7`; cost **¥0.00** (the 13.4 GB download is scratch storage, since discarded).
