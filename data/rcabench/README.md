# `data/rcabench/` — the 500-case Follow-the-Trace subset

`cases_500.txt` is the case list of the *Follow the Trace: An Empirical Study of LLM Agent Reasoning
Trajectories for Root Cause Analysis in Microservices* replication package (Zenodo record
[23114933](https://doi.org/10.5281/zenodo.23114933), `part1-code.zip`, member
`follow-the-trace/data/rcabench/cases_500.txt`). It is the same-population list the 500-case
readings in `micro-kinetic-ts-docs/fanout-latency-excess.md` and `micro-kinetic-ts-docs/pool-weight-resolve-523.md` name as
`data/rcabench/cases_500.txt`; until iteration 554 the file was absent from this repository and its
history (`micro-kinetic-ts-docs/closed-axes-register.md` §500).

| file | bytes | lines | SHA-256 |
| --- | ---: | ---: | --- |
| `cases_500.txt` | 21 168 | 500 | `6ea41f4242b276aa4e63ce25cf02921877e12d1de80ea975307db57f4e8ff547` |

- The bytes are the member's **uncompressed** content, verbatim: one case id per line, 500 distinct
  ids, in the study's registry order (`dataset_index`). Every id is a directory of the 1 422-case
  FSE'26 corpus this repository reads (`/root/rcabench/json` on the benchmark host).
- The replication package's own `SHA256SUMS` gives
  `a3333d0d74453129d9a686b0d3b7329a3f0f6272bb459e81f3c18476ac7397be` for `part1-code.zip`; the
  companion `cases_500.csv` (per-case `dataset_index`, `namespace`, `fault_category`, `fault_type`,
  `depth_spl`, `n_svc`, `n_edge`, `gt_root_services`) hashes
  `e00959646fdd8f9e574c10b96cd6520cf6bf0d4f714c860ee3d54e5666e6671d` and is **not** vendored here.
- `cases_500.csv`'s `gt_root_services` is a **superset** of the corpus's own `groundTruthServices`
  on 170 of the 500 cases (its `gt.json` is a propagation chain, not just the injected service).
  Both judgements were evaluated on the same recorded rankings and read the same three cells, so the
  subset reading does not depend on which one is used.
- The list is data, not a fixture: the benchmark module
  `benchmarks/src/follow-trace-subset.ts` reads it, checks the pin, and computes

  ```bash
  pnpm exec tsx benchmarks/src/run-follow-trace-subset.ts \
    --list data/rcabench/cases_500.txt --per-case <fse26-per-case.ndjson>
  ```
