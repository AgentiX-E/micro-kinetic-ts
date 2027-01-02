# Benchmarks

Every number on this page was produced by running the shipped engine on a public dataset, or is
cited from a primary source with its identifier.

## What was measured

All measured rows come from the default ranking stage only: `TreePruner` with its shipped
`DEFAULT_TREE_PRUNER_OPTIONS` and the default anomaly-feature coefficients. The `full` scenario's
extra stages (chronic cutting, alert denoising, fleet scaling, wave simulation) are not run by the
benchmark harnesses, the causal direction-fusion library in `src/causal` is not called, and no LLM
or network path is touched. The scores are the `finalScore` ranking described in
[ARCHITECTURE.md](./ARCHITECTURE.md).

---

## Headline

| Suite | Cases | Top@1 | Top@3 | Top@5 | Cost per case | Model calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **RCAEval** — all 9 subsets (golden) | 735 | **97.82 %** (719) | — | — | **$0.00** | 0 |
| **FSE'26 / RCABench panel** | 1 422 | **98.38 %** (1 399) | 99.02 % (1 408) | 99.51 % (1 415) | **$0.00** | 0 |
| **RCABench agent panel** | 500 | **97.00 %** (485) | 98.00 % (490) | 98.80 % (494) | **$0.00** | 0 |

All three runs use the default configuration: deterministic pipeline, LLM and agent arms disabled.

### Leaderboard status

The public RCABench leaderboard
([`operationspai.github.io/rcabench-leaderboard`](https://operationspai.github.io/rcabench-leaderboard/),
data of 2026-08-06) carries 12 algorithms and no entry for this package. Its leading published
Top@1 on the same 1,422-case panel is MicroRCA at 52.60 % (Top@5 70.96 %, MRR 0.6088), followed by
MicroDig 51.48 %, MicroHECL 51.48 %, Nezha 50.14 %, BARO 41.21 %, SimpleRCA 33.19 %, ShapleyIQ
31.29 %, CausalRCA 17.37 %, MicroRank 13.50 %, Eadro 9.80 %, ART 2.36 % and DiagFusion 2.03 %
(Eadro, ART and DiagFusion are scored on 296 cases). This package's 1,422-case row is measured locally; running the
board's own evaluator over the emitted per-case result files reproduces the same metrics. The
submission package (adapter, root `Dockerfile`, controller patch) is prepared and waits on a
maintainer-promoted branch, because the board executes only branches it promotes to its own
repository.

![Top-1 accuracy across the three benchmark suites](./assets/benchmark-accuracy.png)

---

## Accuracy versus cost

The strongest published LLM agent on the 500-case RCABench agent panel reaches 90.0 % at
1 465 thousand tokens and $4.64 per case. Micro-Kinetic reaches 97.0 % on the same 500 case IDs for
$0 and zero tokens.

![Accuracy versus cost per case on the RCABench agent panel (log cost axis)](./assets/rcabench-accuracy-vs-cost.png)

---

## RCABench agent panel — 500 cases, Acc@1

Same 500 case IDs as the artifact of arXiv:2608.21310v2 (a subset of the 1 422-case panel). Published
arms are Table 2 of that paper, read verbatim from the arXiv HTML on 2027-01-02; tokens are the
paper's input + output column, USD at 2026-02-15 list prices, rounds are its `avg` column where
reported.

| # | Method | Acc@1 | Tokens (k/case) | Rounds/case | $/case | Open |
| ---: | --- | ---: | ---: | ---: | ---: | --- |
| 1 | **Micro-Kinetic** (deterministic) | **97.0 %** | **0** | **0** | **$0.00** | yes |
| 2 | ThinkDepth.ai · Claude Sonnet 4.6 | 90.0 % | 1 465 | 31.2 | $4.64 | paper |
| 3 | ClaudeCode · Qwen3.5-Plus | 79.6 % | 1 512 | 53.6 | $0.18 | paper |
| 4 | ThinkDepth.ai · Qwen3.5-Plus | 79.2 % | 1 744 | 44.7 | $0.21 | paper |
| 5 | AIQ · Qwen3.5-Plus | 77.6 % | 1 516 | 51.1 | $0.19 | paper |
| 6 | TaskWeaver · Qwen3.5-Plus | 65.2 % | 672 | 13.7 | $0.09 | paper |
| 7 | RCLAgent V2 · Qwen3.5-Plus | 53.4 % | 773 | 140 | $0.13 | paper |
| 8 | GoS · Qwen3.5-Plus | 48.2 % | 92 | — | $0.01 | paper |
| 9 | OpenRCA · Qwen3.5-Plus | 46.6 % | 364 | 6.4 | $0.05 | paper |
| 10 | OpsAgent · Qwen3.5-Plus | 45.8 % | 83 | — | $0.01 | paper |
| 11 | mABC · Qwen3.5-Plus | 42.6 % | 163 | — | $0.04 | paper |

Source for rows 2–11: Lu et al., *Beyond Fault Localization*, [arXiv:2608.21310v2](https://arxiv.org/abs/2608.21310)
Table 2 (nine frameworks, two backbones tested; the rows above are all ten reported arms plus this
engine). Micro-Kinetic row: same case IDs, default configuration, commit `970006ad`.

---

## RCAEval — full cohort (735 cases, Top@1)

| Method | Paradigm | Top@1 | Source |
| --- | --- | ---: | --- |
| **Micro-Kinetic** | deterministic scorer + cycle pruning | **97.82 %** (719 / 735) | measured, commit `35859548` |
| PRISM | graph-free deterministic | 68.0 % | [arXiv:2601.21359](https://arxiv.org/abs/2601.21359) |
| BARO | causal discovery (pre-LLM) | 19.0 % | RCAEval, [arXiv:2412.17015](https://arxiv.org/abs/2412.17015) |

Notes:

- PRISM reports Top-3 91 % and Avg@5 87 % at 8 ms per diagnosis; the Top-1 value is the comparable
  cell.
- BARO's frequently quoted 0.69 is `TrainTicket RE2 Avg@5`, not an overall Top-1.
- 719/735 is the enrolled configuration with `latencyMagnitudeWeight = 0.2`. It covers all nine
  RCAEval subsets.

---

## FSE'26 / RCABench panel (1 422 cases)

| Metric | Result | Share |
| --- | ---: | ---: |
| Top@1 | 1 399 / 1 422 | 98.38 % |
| Top@3 | 1 408 / 1 422 | 99.02 % |
| Top@5 | 1 415 / 1 422 | 99.51 % |
| MRR | 0.9880 | — |

---

## Other cohorts

Different slices answer different questions. These tables list published numbers on other cohorts,
each with its source.

### RCAEval RE2 · OnlineBoutique (90 cases, AC@1)

| Method | AC@1 | Source |
| --- | ---: | --- |
| **Micro-Kinetic** | **98.9 %** (89 / 90) | measured, commit `35859548` |
| Codex (Direct) with no RCA harness | 66.7 % | OpsHarness, [arXiv:2608.25661](https://arxiv.org/abs/2608.25661) |
| RCLAgent (Qwen-3.6-Plus) | 56.67 % | [arXiv:2605.14866](https://arxiv.org/abs/2605.14866) |
| RCLAgent (Claude-3.5-Sonnet) | 52.31 % | [arXiv:2605.14866](https://arxiv.org/abs/2605.14866) |
| GALA | 42.22 % | [arXiv:2508.12472](https://arxiv.org/abs/2508.12472) |
| mABC | 39.98 % | [arXiv:2404.12135](https://arxiv.org/abs/2404.12135) |
| RCAgent | 25.32 % | [arXiv:2310.16340](https://arxiv.org/abs/2310.16340) |
| OpenRCA | 15.0 % | ICLR'25 (venue provenance only) |

### RCAEval · three systems (270 cases)

| Method | A@1 | Source |
| --- | ---: | --- |
| OpsHarness (avg of 4 backbones) | 59.0 % | [arXiv:2608.25661](https://arxiv.org/abs/2608.25661) |

### Single-system cohorts

| Method | System | Metric | Result | Source |
| --- | --- | --- | ---: | --- |
| StableRCA | SockShop | Top-1 | 77.0 % | [arXiv:2606.05636](https://arxiv.org/abs/2606.05636) |
| DynaCausal | mixed public benchmarks | AC@1 | 63.0 % | [arXiv:2510.22613](https://arxiv.org/abs/2510.22613) |
| MARLIN | OnlineBoutique | PR@1 | 61.1 % | sota2.com (Mar 2026) |

### Cross-benchmark reference points

| Method | Dataset | Metric | Result | Source |
| --- | --- | --- | ---: | --- |
| TD-RCA | TrainTicket | HR@1 | 93.9 % | He et al., IWQoS 2026 |
| RCLAgent | Augmented TrainTicket | Recall@1 | 82.35 % | [arXiv:2605.14866](https://arxiv.org/abs/2605.14866) |
| eIRWR | Alibaba trace (12k–25k) | MRR | 75.0 % | [arXiv:2608.08073](https://arxiv.org/abs/2608.08073) |
| RCLAgent | AIOPS-2022 | Recall@1 | 65.15 % | [arXiv:2605.14866](https://arxiv.org/abs/2605.14866) |
| ORCA frontier agents | Astronomy-Shop (medium) | accuracy | 25.3 % | [arXiv:2607.28545](https://arxiv.org/abs/2607.28545) |

---

## How to read these numbers

1. **Cohort first, method second.** A 500-case panel, a 735-case suite and a 1 422-case panel are
   different questions. Each table names its cohort; rows from different tables are not comparable.
2. **Metric names are kept as published.** `Top-1`, `AC@1`, `A@1`, `Acc@1`, `PR@1`, `HR@1`, `MRR`
   and `Recall@1` are not the same metric. Where a paper's best cell was not Top-1, it is noted.
3. **Cost is real.** Micro-Kinetic rows have zero model calls, zero tokens and $0 per case; the
   deterministic pipeline runs offline on the same CPU that hosts the analysis.
4. **Provenance is recorded per row.** Measured rows carry the commit hash of the run that produced
   them; published rows carry an arXiv ID or a named source.
5. **Single configuration.** Every headline row uses the same engine, constants and thresholds;
   the LLM arm is off.

## Reproducing

For a dataset you already have locally:

```bash
micro-kinetic benchmark --dataset rcaeval-re1 --data-dir ./data/RE1
```

The CLI reports what it measured and fails with an actionable message on a dataset layout it does
not understand. Dataset-specific harnesses and the leaderboard data structure live under
`benchmarks/` and `src/kinetic/benchmarks/leaderboard/` in the source repository.
