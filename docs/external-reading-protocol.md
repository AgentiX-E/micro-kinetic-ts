# The external held-out reading protocol (576)

Iteration 576. Pre-registered in `docs-repository:PREREGISTRATION_576.md` before the module, its
tests and any external reading existed. No engine change, no `src/` change, engine digest
`95dee7f767b7`; cost **¥0.00** (offline; no model, no embedding, no paid call).

## 1. Why this module exists

Every reading in this programme so far was taken on the recorded RCAEval corpus or on its FSE'26
re-scoring. The register's remaining gap is an **external held-out reading**: a corpus this
repository did not produce, scored by a convention fixed before the data is seen. Two candidates
are on the register since 575:

- **FSE-072**, "Rethinking the Evaluation of Microservice RCA with a Fault Propagation-Aware
  Benchmark" (FSE 2026, DOI `10.1145/3797100`; artifact DOI `10.5281/zenodo.17105974`): 1 430
  validated cases from 9 152 injections, 25 fault types in 6 categories, dynamic workloads,
  hierarchical ground truth, SLI-validated; 11 SOTA models re-evaluated, mean Top@1 0.21, best
  0.37.
- **RCAtlas**, arXiv:2610.35767v1: 90 cases over 8 datasets; a simple harness (PR@1 65–77 %)
  outscores agent arms (16–53 %) and non-LLM arms (6–39 %).

Neither corpus is local, and the Zenodo record's **file endpoints refused every request** in this
session (see §4). So 576 builds the protocol and does not pretend to have a reading.

## 2. The four gates (`benchmarks/src/external-reading.ts`)

`EXTERNAL_PROTOCOL_VERSION = 1`. An `ExternalReading` is
`{ protocolVersion, corpusId, corpusDigest, engineDigest, config, expectedCases, cases[], costYuan }`,
where each case is `{ caseId, dataset, accepted[], ranked[] }`. No file is read and no network is
called.

| gate | function | rule |
|---|---|---|
| **G1** completeness | `validateExternalReading(reading)` | `protocolVersion === 1`; `corpusDigest` 64 hex characters; `engineDigest` non-empty; `expectedCases` a positive integer; `cases.length === expectedCases`; unique case ids; every `accepted` non-empty; every `ranked` non-empty; `costYuan` finite and ≥ 0. Returns `{ ok, problems }`, every violation named by field or case id. |
| **G2** scoring | `scoreExternalReading(reading)` | Refuses an invalid reading. Per case the rank is `hitRank(ranked, accepted)`; reads **AC@1**, **AC@5** and **Avg@5** (mean of AC@1..AC@5 by definition) through `readCutoffs` from `cutoff-accuracy.ts` (one cutoff definition in the repository), overall and per dataset (sorted by name), with the `absent` count. |
| **G3** comparability | `compareExternalReadings(recorded, fresh)`, `assertExternalReadingsComparable(...)` | Admissible only when protocol version, corpus id + digest, config (574 `compareResultConfigs`, every union key) and the case-id multiset all agree. When they do, every case is classified by its `hitRank` move (`improved` / `regressed` / `unchanged`; `null` when the case sets differ). The assertion throws naming every failed gate and every differing config field. |
| **G4** identity | `readingDigest(reading)` | sha256 over the reading's canonical JSON: object keys sorted recursively, arrays in order, cases ordered by case id, corpus digest lowercased. |

Download, md5/sha256 verification against the corpus manifest and case extraction stay a future
runner's job: this module owns the protocol, not the transport.

## 3. What the tests pin (26 tests, written before the module)

- Every G1 rule is asserted by name (protocol version, digest shape including uppercase, empty
  engine digest, non-positive / fractional `expectedCases`, case-count mismatch, duplicate id,
  empty accepted set, empty ranking, non-finite / negative cost), including that all problems are
  collected at once.
- G2 is asserted on a fixture whose ranks are 1, 2, absent and 5: overall
  `{ cases: 4, absent: 1, acAt1: 0.25, acAt5: 0.75, avgAt5: 0.5 }`, by-dataset rows sorted by name
  (`OB` 0.5 / 1 / 0.9, `TT` 0 / 0.5 / 0.1), the sandwich `AC@5 ≥ Avg@5 ≥ AC@1`, a two-label case
  read at its best accepted rank, and the refusal of an invalid reading.
- G3 is asserted on a six-case fixture whose ranks move in every direction: identical readings
  give zero moves, the moved fixture splits `improved 2 / regressed 2 / unchanged 2`, a one-field
  config change names `weight recorded=1 fresh=2`, protocol / corpus (id or digest) / case-set
  mismatches each fail their gate, a changed case set withholds the move counts, and one refusal
  names every failed gate.
- G4 is asserted deterministic, 64 lowercase hex, invariant to config key order and case order,
  changed by accepted set, cost, numeric config value and ranking order.

Coverage of `external-reading.ts` (v8, no mocks): **100 / 100 / 100 / 100**
(lines / functions / statements / branches).

## 4. Readings — the corpus probe

Zenodo record `17105974` is readable through its API (metadata **HTTP 200**; title, DOI
`10.5281/zenodo.17105974`, licence CC-BY-4.0, record created 2025-09-12) and declares exactly
three artifacts, each with an md5 checksum:

| artifact | bytes | md5 |
|---|---:|---|
| `rcabench-platform-feat-fse26.zip` | 557 891 | `b363d3a0fff3a1047c907648afbe8575` |
| `rcabench-fse-26.zip` | 1 436 695 | `51b80c5d7b79c67e531c2639ec43412f` |
| `rcabench-absolute_anomaly.tar.gz` | 13 444 974 981 | `96d32ae290e06be7d4e251be02b36cb8` |

**The file endpoints refused every request**: the record page returned **HTTP 429** (and the
browser-facing fetch a JavaScript proof-of-work challenge), and both
`/records/17105974/files/<key>?download=1` and
`/api/records/17105974/files/<key>/content` returned **HTTP 403** ("Access to this resource has
been restricted due to unusual traffic from your network"); the 13.4 GB telemetry archive was
never requested. Therefore **no file was downloaded, no case label was read, and no external
number is reported**. This is a transport fact about the session, not a finding about the corpus.

## 5. Decision and what comes next

- The protocol is **ready** and is the only external instrument; the iteration reports no external
  accuracy.
- When the origin serves the files again, the pre-registered sequence is: download the two small
  tag archives (≈2 MB), verify their md5 against the manifest table above, parse the case index,
  then decide on the 13.4 GB telemetry archive as a separately recorded cost (storage/time), and
  score any replay only through G1–G4.
- The next engine iteration (577, bounded propagation term) stays **closed** until a pre-registered
  external reading is actually obtained, passes G1–G4 and survives comparison with the recorded
  run without regressing golden 719/735 or FSE'26 1 400 / 1 409 / 1 416.
