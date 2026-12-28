# Cloud-OpsBench: read, released, and connectable — with one qualification that decides how

**Iteration 310.** Every progress note since 2026-11-18 has carried the same line under benchmark-set
completeness: *Cloud-OpsBench not connected*. This file replaces that line with a reading of what it actually is,
what of it this engine can be scored on, and what a connection costs. The short version: it is released, it is
public, it is MIT, its Train-Ticket half is 204 cases, and **only the performance category carries the time-series
the engine reads** — so the comparable population is smaller than the case count and larger than zero.

## 1. What it is

| | |
| --- | --- |
| artefact | `github.com/LLM4Ops/Cloud-OpsBench`, MIT, with a Hugging Face dataset link in the README |
| paper | `arXiv:2603.00468` (v3), *Cloud-OpsBench: A Reproducible Benchmark for Agentic Root Cause Analysis in Cloud Systems* — Wang, Yu, Huang, Huang, Wang, Chen, Lyu |
| cases | **754**, across **57 fault types**, on **two** systems: Online Boutique **550**, Train Ticket **204** |
| paradigm | state snapshot + deterministic replay: no live cluster, no runtime noise |
| interface | a ReAct agent (`agents/cloudops_agent`, `agents/cloudops_skill_agent`) and an **MCP server** (`cloudopsbench_mcp`, 12 tools for Boutique / 10 for Train Ticket) |

## 2. The case layout, which is what a loader has to read

```
benchmark/<system>/<fault_category>/<case_id>/
├── metadata.json        fault label, namespace, query, difficulty, ground-truth diagnosis
├── tool_cache.json      pre-rendered tool outputs (the agent's view)
├── code/                trimmed business source (Boutique only — Train Ticket has no `code/`)
└── raw_data/
    ├── alert.json       anomaly signals derived from metrics and requests
    ├── k8s_states.json  Kubernetes object snapshots
    ├── logs.json        service and container logs
    └── metrics.csv      time-series metrics
```

Two facts in that tree decide the connection:

1. **`raw_data/metrics.csv` is not in every case.** The README states it plainly: faults that occur before the
   pod reaches its running stage produce no runtime performance metrics at all. So a metric-reading engine has no
   input on the admission / scheduling / startup families. **Counted in §7: 170 of 754 cases carry the file.**
2. **`metadata.json` carries the ground truth and a difficulty tier**, so a cell can be reported per category the
   way this repository reports RCAEval's nine.

## 3. The taxonomy, and how much of it is metric-shaped

| category | cases | difficulty | metric-readable by this engine? |
| --- | ---: | --- | --- |
| Scheduling | 164 | Easy | **no** — pod never runs |
| Runtime | 141 | Easy | partly: 12 fault types, of which the crash/credential/probe ones are log-and-state |
| Application Code Defect | 98 | Hard | **no** for this engine — `code/` is the evidence, Boutique only |
| Service Routing | 91 | Medium | **no** — a misroute is a configuration fact, not a deviation |
| Startup | 86 | Easy | **no** — no runtime window |
| Performance | **76** | **Hard** | **yes** — saturation and network drops are deviations in `metrics.csv` |
| Admission Control | 58 | Medium | **no** — API-server rejection |
| Infrastructure | 40 | Medium | partly: `ContainerdUnavailable` / `KubeletUnavailable` surface as node-level signals |

The table above is the PAPER's taxonomy and its guess about readability, and §7 replaced the guess with a count:
`metrics.csv` is present in **170** cases — including all 98 `codedefect` cases, which this table had marked
unreadable — and 166 of those name a service their own series carry. It is not 754 and it is not 0 — and stating the
number is the whole point of this file: a "connection" that reported 754 cases would be reporting a denominator the
engine cannot see.

## 4. The published numbers, so the cell has an anchor

The paper's own tables report eleven models on both systems. Component accuracy (`CA`) is the column comparable to
this repository's `Top@1`; `JRA` requires the component *and* the fault type, which no version of this engine
predicts.

| Online Boutique (550) | `CA` | `JRA` | `ECR` | steps |
| --- | ---: | ---: | ---: | ---: |
| DeepSeek-V4-Flash | **0.88** | 0.76 | 0.38 | 6.45 |
| GPT-5 | 0.86 | 0.68 | 0.21 | 5.56 |
| Qwen3.5-27B | 0.85 | 0.70 | 0.43 | 6.87 |
| Gemini-2.5-Pro | 0.81 | 0.67 | 0.46 | 6.21 |
| Claude-Sonnet-4 | 0.71 | 0.52 | 0.44 | 6.04 |
| Qwen3-8B | 0.35 | 0.19 | 0.16 | 16.01 |

| Train Ticket (204) | `CA` | `JRA` | `ECR` | steps |
| --- | ---: | ---: | ---: | ---: |
| GPT-5 | **0.70** | 0.68 | 0.15 | 7.03 |
| DeepSeek-V4-Flash | 0.69 | 0.63 | 0.24 | 7.68 |
| Qwen3.5-Plus | 0.67 | 0.64 | 0.25 | 5.90 |
| Gemini-2.5-Pro | 0.62 | 0.58 | 0.14 | 7.13 |
| Claude-Sonnet-4 | 0.60 | 0.59 | 0.15 | 7.42 |
| Qwen3-8B | 0.38 | 0.22 | 0.06 | 11.55 |

A vendor claim rides beside the paper's numbers and is recorded as a claim rather than as a baseline: CloudWise /
Castrel reports **82.8 %** root-cause accuracy on all 204 Train Ticket cases (linked from the README). It is not
a per-category table and it does not name its metric, so it cannot be placed in the column above.

**The paper's own finding is this repository's thesis, measured independently.** `ECR` — evidence closure — sits
at 0.15–0.46 while `CA` sits at 0.35–0.88: a correct answer does not imply a closed investigation, and the gap is
largest exactly where the fault is hardest (`Performance`, `Hard`). That is the same asymmetry register §306
records between a ranked answer and a causal path — 48 of 94 misses are winners the call graph does not connect to
the truth — measured from the other side of the problem.

## 5. What a connection costs, and what it would buy

**Cost.** A loader for `metadata.json` + `raw_data/metrics.csv` (the metric cases are a small fraction of a 3.9 GB
checkout), a label map from the case's `ground-truth diagnosis` to the service ids, and a cell table by category and
difficulty. No live cluster, no model calls, so the measurement is `$0` per arm like the other two corpora.

**What it buys.** Three things the current route does not have:

1. **A third corpus with a published leaderboard whose best `CA` is 0.70 on Train Ticket** — and this engine's cell
   on Train Ticket is already its strongest (`RE1:TrainTicket` 84.8 %, RCABench's 49-candidate surface). A cell at
   or above 0.70 on the 204 would be the first *external* leaderboard on which a zero-model-call configuration is
   competitive.
2. **A fault taxonomy the engine has never been scored on**: four `Performance` types, all of them deviations, and
   `PodCPUOverload` is precisely the `cpu`-saturation family the `external` scope refuses to explain by a callee.
3. **A process metric with a published scale** (`ECR`, `MC`, `EOC`) that a non-agentic engine can only report as
   `0` — which is the honest way to state what a ranking engine is not.

**Priority.** Behind RCAtlas, which needs a runner for a corpus already published as 90 cases, and ahead of nothing
else on the benchmark list: the two remaining unconnected suites are this one and RCAtlas, and both are now
readings rather than unknowns.

## 6. What this file does NOT claim

It does not claim a measurement. Nothing here was run; there is no cell on this corpus in any table of this
repository, and the four performance types are named in the taxonomy table above because the README names them,
not because this engine has been scored on them. The one number this file adds to the record is a **denominator**:
**170 metric-bearing cases, 166 service-scoped**, not 754 — corrected in §7, which replaced this file's own
iteration-310 estimate of 76 with a count.

## 7. Measured, iteration 361: 170 readable, 166 comparable, and the closure axis priced by reach

§3's readability column was the paper's own account and this file's estimate; §5 called the loader "a small
fraction of a 3.9 GB checkout" without ever listing it. Both are now counts, produced by
`benchmarks/src/run-cloudopsbench-census.ts` against a full checkout, at ¥0 and with no model call:

```
cases (directories)            754      read 754 · refused 0 · labels 754 · tool_cache 754
metrics.csv                    170  (22.5 %)   alert window 164 · truth in own series 166 (97.6 %)
rows / services per case       46–53 / 15–51
category                     cases  metrics      admission 58/0 · codedefect 98/98 · infrastructure 40/0
                                                 performance 76/72 · runtime 141/0 · scheduling 164/0
                                                 service 91/0 · startup 86/0
```

**Two corrections follow.** `boutique/codedefect` carries time series in all 98 of its cases — the table in §3 marked
it unreadable — so the readable population is **170**, not 76, and the error was in the direction that understates
what is comparable. Four of the 170 are `node/worker-02` truths (`boutique/performance/{22,25,27,29}`), outside this
engine's answer alphabet by construction, so the **comparable** population is **166** — the same fence this record
applies to RCAEval's node- and namespace-scoped labels.

**And the closure axis is not one field away.** §5's third bullet priced `ECR` as a metric "a non-agentic engine can
only report as 0", and register §360 priced the axis at one recorded field for 678 cases. The reach census says
otherwise: of 2 478 milestones, **472 (19.0 %) have an admissible use this arm's metric/log/edge surface can emit,
and 0 of 754 cases have every milestone inside it** — 363 have some, 391 have none. The corpus's twelve tools read
Kubernetes objects; four are producible here, and the arm's own strongest channels (`metric`, `fleet`) are evidence
for none of them, because no tool of the twelve returns a series. The price of that axis is a **tool family**.

**The corpus is 96.0 % checkable against its own replay surface.** `tool_cache.json` doubles as an oracle, and
auditing the labels against it gives 6 437 of 6 654 admissible uses (96.7 %) and **2 379 of 2 478 milestones
(96.0 %)**, with 655 of 754 cases fully checkable. The 4.0 % residual is named: `GetSourceCode` (98 uses) and
`GetRecentLogs` (72) appear in **no** case's cache, and 47 `GetResources` calls are absent where a label demands
them. Two of twelve tools never cached, 170 admissible uses no replay can serve.

**What the 166 buy.** Their published best component accuracy is `CA` 0.88 on Online Boutique and 0.70 on Train
Ticket, with `ECR` 0.15–0.46 — a leaderboard this engine has never been scored on. Building a `BenchmarkCase` from
`metrics.csv` with `alert.json`'s window as the injection time is the next iteration's work; no cell is claimed
here, and the numbers above are a denominator and an audit, not a score.

## 8. Scored, iteration 362: 156 cases, `CA@1` 0.5128, and the denominator is the Hard bucket

§7 fenced 166 cases and said the next iteration's work was a `BenchmarkCase` built from `metrics.csv` with
`alert.json`'s window as the injection time. That is now done, and the number exists:

```
case directories  754   scorable 156   refused: no-series 584 · no-alert-window 10
                                         truth-outside-alphabet 4 · truth-absent-from-series 0

cell                      cases    CA@1   Top@3   Top@5  ranked
boutique/performance         21  0.8095  0.9048  0.9524  1.0000
trainticket/performance      47  0.6596  0.7447  0.8085  1.0000
boutique/codedefect          88  0.3636  0.6364  0.8068  1.0000
all                         156  0.5128  0.7051  0.8269  1.0000
```

**`ranked` 1.0000 everywhere.** The truth is in every ranking, so the entire 34.9 pp of headroom is ORDER, not
recall. Any claim that this engine "cannot see" a cause on this corpus is now falsifiable against a pool of 15–51
services per case.

**The ablation.** `--no-inject-time` over the same 156 cases: 0.2885 overall (−22.4 pp), with
`boutique/performance` at 0.2857 (−52.4 pp) and `trainticket/performance` at 0.1915 (−46.8 pp) but
`boutique/codedefect` at 0.3409 (−2.3 pp). The alert window is the largest single contributor measured on this
corpus, and its contribution is concentrated exactly where the corpus's capture contains a healthy baseline.

**Why `codedefect` is a different quantity.** In **87 of its 88 cases** the fleet's mean `success_rate` bottoms out
BEFORE the alert window opens (median −105 s on a 230–265 s series): the capture starts inside the incident. A
`CA` computed against a baseline that is itself degraded is not the same measurement as one computed against a
clean baseline, and this file will not put them in one column without saying which is which.

**Two numbers this file must not let a reader conflate.** The corpus's `CA` is over all 550 Online Boutique and 204
Train Ticket cases — Table 5 best 0.88 / 0.70, Table 7 best 0.95 / 0.80 — and this engine's 156 cases are exactly
the Hard bucket (174, of which 18 carry no series, no window, or a `node/` truth). **0.5128 over 89.7 % of Hard**
is the honest statement; "0.5128 versus 0.88" is a denominator difference dressed as a capability one.

**And one hypothesis was tested and refused.** Replacing the window with a parameter-free data-defined t₀ (first
sample of the fleet mean `success_rate` below `median − 3 × 1.4826 × MAD`) moved 24 cases and produced +3.4 pp on
`codedefect`, −4.8 pp on `boutique/performance`, −2.1 pp on `trainticket/performance`, +0.6 pp overall. A transfer
that helps its own cell and costs three times as much elsewhere is a coincidence; the window stays.

## 9. Iteration 363: the graph arm, the neighbour arm, and the name

### 9.1 The graph this corpus was scored on was a ring, and the fix is a guard

`selectScorable` builds every case's `BenchmarkCase`, and that includes its call graph through `callGraphOf` →
`buildSystemCallGraph`, which falls back to a RING when the topology registry is not initialised. The runner
initialised the registry after the selection, so all 156 cases of §8 were scored on a ring while this file's §6 and the
module's docblock both claimed the graph builder was shared with the RCAEval cells.

Two things changed. The order is fixed (`initRCAEvalTopology()` runs before `loadSelection`), and `callGraphOf` now
**throws** when a registered system's graph would be the ring fallback — a precondition that can be checked rather
than a comment that can be missed. `benchmarks/__tests__/cloudopsbench-topology-guard.test.ts` asserts the refusal,
in a file with no initialisation, because module state is per file.

### 9.2 What it cost: nothing, and that is the finding

`--topology ring` is now an arm of the runner, so the two graphs can be compared on the population rather than
argued about:

| arm | cases | top-1 moved | truth rank moved | `CA@1` |
| --- | ---: | ---: | ---: | ---: |
| `registry` (the deployment) | 156 | — | — | 0.5128 |
| `ring` (the ablation) | 156 | **0** | **0** | 0.5128 |

**Not one of 156 cases moves.** Every cell is identical to four decimal places. The defect was real, the docblock was
false, and the number it produced was correct — because the ordering on this corpus does not depend on the graph at
all. With `topoWeight = 0` by default and `topoDiscount` deducting only what a callee explains, a metric-only corpus
whose candidates all deviate is decided by the per-service anomaly term alone.

### 9.3 The neighbour arm: refused at both ends of the sign

§8's characterisation — half the misses lead with a neighbour — was priced as a reranker over the engine's own
published scores, `xᵢ′ = (1 − α)·xᵢ + α·mean_{N(i)} xⱼ`, with the within-case min–max scale making `α = 0` the engine
bit for bit and `α = 1` the neighbour-only baseline. The full tables, the Poisson-binomial null (38 observed against
22.21 expected, p = 0.0001), the symmetric 19 downstream / 19 upstream split, and both refusals are in
`closed-axes-register.md` §363. The two numbers worth carrying here:

- **neighbour-only scores 0.0577**, against 0.5 if the ordering were propagation and a 5.5 % floor for a random order
  of the same pools;
- **anti-propagation is the mirror and it crosses**: +6.8 pp on `boutique/codedefect`, −21.3 pp on
  `trainticket/performance`, +0.6 pp overall at p = 1.0000.

### 9.4 The name collides with a different benchmark, and this file must say so

"CloudOpsBench" is also the name of a 45-task **AWS DevOps agent** benchmark (University of Michigan, v1.0, Apache
2.0) whose published leaderboard is `claude-fable-5-1` 60.6 %, `gpt-6-astra` 58.9 %, and so on, and whose metric is
the fraction of infrastructure tasks an agent completes. That benchmark shares a name with this corpus and nothing
else: it publishes no component accuracy, no joint score and no case directory with a `metrics.csv`. A reader who
puts this engine's **0.5128** beside that **60.6 %** would be comparing a location rate with a task-completion rate
on two different populations. This file's §4 anchor — `CA` 0.88 / 0.70 and `JRA` — belongs to the corpus this
repository reads, not to that one.

### 9.5 What is left on this corpus, and where it is

Not the topology (§9.2), not the propagation (§9.3), not the alert window (§8), and not the closure axis (§361's
reach: 0 of 754 cases). What is left is the anomaly measurement itself — which metric, over which window, against
which baseline — and the tool that answers it term by term already exists (`benchmarks/src/miss-anatomy.ts`), has
never been run on this corpus, and costs CNY 0.00.

## 10. Iteration 365: which candidate the flag paid, and the one arm that moves the score

§9.5 named the remaining headroom as the anomaly measurement, and §364 then counted it: 61 of 76 misses decided by
`selfAnomalyLog1p` and 15 by `dualFamily`. This section closes the second of those fifteen.

### 10.1 The flag never found the truth alone

Reading the membership of both candidates a miss is about, off the ranking's own term row:

| cell | cases | misses | both paid | winner only | **truth only** | neither |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `boutique/codedefect` | 88 | 56 | 0 | 9 | **0** | 47 |
| `boutique/performance` | 21 | 4 | 0 | 2 | **0** | 2 |
| `trainticket/performance` | 47 | 16 | 1 | 4 | **0** | 11 |
| **all** | **156** | **76** | **1** | **15** | **0** | **60** |

The zero column is the result. `truthOnly` — the flag paying the answer and not the symptom — **never occurs in this
corpus**, while 15 of the 16 misses the term participates in have it paying the symptom and excluding the answer. And
on 103 of 156 cases (66.0 %) the family is empty, so the term cannot participate at all.

### 10.2 The weight is refused in both signs; the gate is not a weight

| weight | all | gained | lost | exact p |
| ---: | ---: | ---: | ---: | ---: |
| 0.5 / 1.0 | 0.5000 | 0 | 2 | 0.5000 |
| **0.25 (shipped)** | **0.5128** | — | — | — |
| 0 | 0.5192 | 5 | 4 | 1.0000 |
| −0.25 | 0.4744 | 7 | 13 | 0.2632 |
| −0.50 | 0.4231 | 7 | 21 | **0.0125** |

Upwards the term only breaks cases; downwards it is a coin, and discounting a member is significantly worse than
shipping it — because 64.3 % of paid winners **are** the truth, so a penalty charges the answer for every symptom it
discounts. What the weight cannot do, the membership threshold can:

| gate (`channel`) | `CA@1` | `Top@3` | `Top@5` | gained | lost |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0.02 | 0.4872 | 0.7179 | **0.8846** | 6 | 10 |
| **0.08** | **0.5513** | **0.7564** | 0.8590 | 8 | 2 |
| 0.10 | 0.5449 | 0.7500 | 0.8462 | 7 | 2 |
| 0.15 | 0.5321 | 0.7244 | 0.8205 | **3** | **0** |
| **0.25 (shipped)** | **0.5128** | **0.7051** | **0.8269** | — | — |
| 0.40 | 0.5128 | 0.7051 | 0.8141 | 3 | 3 |
| 0.75 | 0.5256 | 0.7051 | 0.8141 | 5 | 3 |

`0.08` is the maximum of `CA@1` and of `Top@3` and the only arm whose `CA@1` is at or above the shipped value in every
cell; `0.15` and `0.20` never lose a case. Both halves of a disjoint split improve at `0.08` (0.5128 / 0.5897 against
0.4872 / 0.5385) and at `0.15`. `Top@5` peaks elsewhere (gate 0.02, 0.8846, where `CA@1` collapses to 0.4872) — a wider
family flattens the head of the ranking, so the gate moves a fixed budget of order between ranks rather than buying
accuracy in general.

### 10.3 Why the default did not move

Shipping 0.08 would move `benchmark-rcaeval.yml`'s nine cells and the FSE'26 panel, and this iteration measured
neither; the shipped 0.25 is the enrolment that bought RE1 +4 / RE2 +9 / RE3 +6 / FSE'26 +4.1 pp there. A corpus-local
preference is not evidence against a cross-corpus enrolment, so 0.08 and 0.15 are **documented arms**
(`--dual-family-gate`, `--dual-family-gate-mode`) and the nine-cell A/B is the next iteration's first task.

### 10.4 One methodological result worth carrying to every axis

The harmful cell's pairwise gap — the weight that would put the truth first — says 9 of 15 cases sit inside the shipped
0.25. Turning the term off flips **5**. The four missing repairs are cases where removing the winner's bonus does not
hand the case to the truth but to whichever candidate was **third**: a pairwise gap is necessary and not sufficient, and
a probe that reported "9 repairable" from the budget alone would have promised repairs the axis cannot deliver.

## 11. Iteration 366: the engine's own margin is the gate, and the first significant gain

§10 left one axis open — the anomaly measurement — and one number unexplained: every arm this file has priced
(neighbour propagation, the alert window, the gate's high end, the raw label prior) lifted one cell and charged
another. This section shows the four reversals share a cause, and prices it.

### 11.1 The cause is the ranking's own margin

| cell | median `top1 − top2` | cases with a gap below 0.05 |
| --- | ---: | ---: |
| `boutique/performance` | 0.5294 | 4.8 % |
| `boutique/codedefect` | 0.1376 | 29.5 % |
| `trainticket/performance` | **0.0102** | **74.5 %** |

`trainticket`'s score is held by a head separated by one hundredth of a point; three quarters of its cases are
separated by less than 0.05. Every external term is larger than that, which is why that cell is the payer in every
table this file has printed. A deployment does not know its cell and always knows this margin.

### 11.2 The prior, and the honest floor it needs beside it

Ranking a case's candidates by how often each was the labelled root cause elsewhere in the same system — leave-one-out,
no telemetry — scores `CA@1` **0.1731** overall against a uniform floor of 0.0525 (pools average 25.8 candidates), and
**zero** on both `performance` cells, whose labels are spread over 11 and 18 services. So this engine's 0.5128 is
**33.9 pp above a telemetry-free ranker**: the score is telemetry, not a prior.

One weakness that baseline exposes: on `codedefect`, where only **four** services are ever labelled, the prior reaches
`Top@5` **1.0000** while the engine reaches **0.8068**. Four candidates fit into five slots, and the engine misses that
ceiling. `Top@5` has never been priced on this corpus; it should be.

### 11.3 Ungated it swaps cells; gated by the margin it does not

`score′ = score + β · log p` moves `codedefect` from 0.3636 to **0.5795** at β = 0.2 and `trainticket` from 0.6596 to
**0.1915** at the same weight. Adding the margin gate (the prior speaks only when `top1 − top2 ≥ τ`):

| `β` | `τ` | scope | all | half A | half B | gained | lost | exact p |
| ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **no prior** | — | — | 0.5128 | 0.4872 | 0.5385 | — | — | — |
| 0.1 | 0.02 | system | **0.5769** | **0.5256** | **0.6282** | **11** | **1** | **0.0063** |
| 0.05 | 0.02 | system | 0.5577 | 0.5128 | 0.6026 | 7 | **0** | 0.0156 |
| 0.1 | 0.02 | cell | **0.5833** | 0.5256 | 0.6410 | 11 | **0** | **0.0010** |
| 0.2 | 0.05 | cell | 0.5769 | 0.5128 | 0.6410 | 10 | **0** | 0.0020 |

**`β = 0.1, τ = 0.02` on the system scope is deployable and significant**: +6.4 pp, 11 gained against 1 lost,
p = 0.0063, both disjoint halves up, `trainticket` **exactly unchanged**, `codedefect` +12.5 pp. The `cell` scope is the
ceiling (0.5833, zero losses) and not a configuration, because the category is the label being predicted.

### 11.4 What this does not establish

The prior is estimated from the same corpus's labels, leave-one-out — the deployable analogue of "this system's past
incidents", and **not** evidence that it transfers to a corpus with a different label distribution. No default moved:
the arm lives in `benchmarks/src/run-margin-prior.ts` and shipping it needs a new engine term, a CLI flag, the 25-input
dispatch budget, and a green nine-cell A/B. That A/B is the next iteration's first task, as the gate's was.

## 12. Iteration 371: the enrolled triple runs here, and the corpus finally has a gate

> **Reading era.** Every number in §12 was measured under `dual-familyGateMode = channel`, the default before
> iteration 531. §13 is the re-read under the enrolled `channel-rise` default; the committed baseline
> (`benchmarks/baselines/cloudopsbench-arms.json`) now carries §13's values, and §12's values reproduce exactly
> when `--dual-family-gate-mode channel` is passed.

§11.4 ended with a sentence that had to wait five iterations: *"shipping it needs a new engine term, a CLI flag, the
25-input dispatch budget, and a green nine-cell A/B."* All of that happened, and the verdict was the opposite of the
one §11 hoped for: the summed arms lost `Top@1` on the FSE'26 panel at every price, so iteration 369-370 enrolled the
term at `0.1 / 0 / tail` — a **pinned** jurisdiction, where the head of the engine's own order is clamped and only
positions 2..n are the prior's to move. This section is that arm measured **here**, against the same 156 cases, with
the two §11 arms re-run for comparison, and it is the first time the four arms have been read on one instrument.

### 12.1 Four arms, one population, four runs

`156` scorable of `754` directories, unchanged (`no-series 584`, `no-alert-window 10`, `truth-outside-service-alphabet 4`).
Every arm below ran the shipped engine with one triple moved, and each pair is compared **case by case** with an exact
McNemar test, because a rate difference on 156 cases is not a result until the discordant pairs are counted.

| arm | `β` | `τ` | jurisdiction | `CA@1` | `Top@3` | `Top@5` |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| shipped before the enrolment | 0 | 0 | `tail` (inert) | 0.5128 | 0.7051 | 0.8269 |
| **enrolled** | **0.1** | **0** | **`tail`** | **0.5128** | **0.7949** | **0.9038** |
| §11 maximum-`CA@1` arm | 0.1 | 0.02 | `everywhere` | **0.5769** | 0.7949 | 0.8846 |
| §11 zero-loss arm | 0.05 | 0.02 | `everywhere` | 0.5577 | 0.7628 | 0.8462 |

| pair | metric | gained / lost | exact `p` |
| --- | --- | ---: | ---: |
| enrolled vs shipped | `CA@1` | **+0 / −0** | **1.0000** |
| enrolled vs shipped | `Top@3` | **+18 / −4** | **0.0043** |
| enrolled vs shipped | `Top@5` | **+14 / −2** | **0.0042** |
| enrolled vs §11 max-`CA@1` | `CA@1` | +1 / −11 | 0.0063 |
| enrolled vs §11 max-`CA@1` | `Top@3` | +3 / −3 | 1.0000 |
| enrolled vs §11 max-`CA@1` | `Top@5` | +4 / −1 | 0.3750 |
| enrolled vs §11 zero-loss | `CA@1` | +0 / −7 | 0.0156 |
| enrolled vs §11 zero-loss | `Top@5` | +10 / −1 | 0.0117 |

### 12.2 Three things this table settles

**1. The pin's contract holds here exactly, and that is a property rather than a coincidence.** `CA@1` is
`+0 / −0` — not "roughly equal", but *zero cases changed hands*. `tail` clamps position 1 to the engine's own first
candidate, so no weight can move it; what the row establishes is that the clamping is implemented as stated, on a third
corpus with 15–51 candidates per case, after the containment pass that §371 recorded as still able to move position 1
on the FSE'26 panel (43 of 1 422). Here it moves none.

**2. The depth gain is significant and it costs nothing at the head.** `+18 / −4` at `Top@3` and `+14 / −2` at `Top@5`,
both `p ≈ 0.004`, against an identical `CA@1`. **The enrolled arm strictly dominates the arm it replaced on this
corpus** — equal on the head, better on both depths. That is a stronger statement than the nine RCAEval cells could
make (they read inv*ariance*, 666 → 666), because there the instrument has no `Top@3`/`Top@5` row at all.

**3. The corpus conflict is real, significant, and not resolved by tuning.** The arm §11 called deployable reads
`0.5769` here — **`+11 / −1`, `p = 0.0063`** — and it is the best `CA@1` this corpus has seen. It is the same arm that
lost `Top@1` on the FSE'26 panel at every price (`1 186 → 1 184 / 1 176 / 1 182`) and was refused for it. So the
programme's published configuration is **not** the best on this board, and this file says so in one line: *the head
movement that buys 6.4 pp here costs the head on two other corpora, and a single global configuration cannot have
both.* What it can have is the pinned arm, which is never worse than the ablation and significantly better at depth on
all three.

### 12.3 The gate this corpus did not have

`docs/closed-axes-register.md` §371 found that an arm of this corpus had **rotted silently** — the runner printed a
configuration it was not running — and identified the durable fix as a recorded reading rather than prose. Until this
iteration this corpus had none: the nine RCAEval cells had `benchmarks/baselines/rcaeval-nine-cells.json` and a job
that fails on any cell that moved, and Cloud-OpsBench had a table in a document.

It now has both halves:

- `benchmarks/baselines/cloudopsbench-arms.json` — the four arms above (six since iteration 372's log arms), on
  one population, at corpus revision `ec1d4f38`.
- `benchmarks/src/cloudopsbench-arm-baseline.ts` — `ranksToReading`, `parseArmBaseline`, `compareArms`,
  `strictDominance`, `renderArmComparison`; no I/O, no engine, so the decision is testable and the entry point stays a
  rendering.
- `run-cloudopsbench.ts --arm-baseline <file> --arm-name <arm>` — the run compares its own three counts against the
  recorded reading and leaves **exit code 1** on a movement. A population change is not a movement: it **throws**,
  because `80 → 74` over two denominators is the conflation §8 exists to prevent.

The two refusals in `parseArmBaseline` are the ones that matter, and both were written as failing tests first: a
reading whose thresholds are not nested (`at1 ≤ at3 ≤ at5` — no ranking can produce otherwise, so every dominance
claim above would be arithmetic on a fiction) and an arm named twice (the comparison is keyed on the name). Four
deliberate mutations of the module — the nesting rule, the population rule, the `null`-rank rule and the
"somewhere better" half of dominance — each turned the suite red, and each was reverted.

### 12.4 What this does NOT claim

No default moved, and no number outside this section moved: the nine RCAEval cells are still `666 / 735` at digest
`2a8f8b335d45`, and this iteration's contribution to them is zero by construction. **The 156 cases are still 89.7 % of
the Hard bucket and 20.7 % of the corpus.** The 584 unreachable directories are unchanged, and the lever they represent
is quantified elsewhere: 403 of the corpus's 472 reachable evidence uses are log evidence (`GetErrorLogs` 331,
`GetRecentLogs` 72), while this engine reads `metrics.csv` and nothing else. Building the log path is the largest single
accuracy opportunity in this programme, and it is not in this iteration.

The §11 `cell` scope (`0.5833`, zero losses) is still the ceiling and still not a configuration: the category is the
label being predicted, so a prior scoped to it is the answer wearing a prior's clothes.

## 13. Iteration 532: the third corpus re-read after `channel-rise`, and the arm becomes the configuration it claimed to be

**What failed.** Iteration 531 moved `DEFAULT_DUAL_FAMILY_GATE_MODE` from `channel` to `channel-rise` and was accepted
on the 735 RCAEval cases and the 1 422 FSE'26 cases; the six Cloud-OpsBench arms were not re-read with it. The push
triggered `Benchmark — Cloud-OpsBench arms` (run `52048412838`), which failed at the first arm:
`shipped-before-enrolment` read `CA@1 84 / Top@3 111 / Top@5 129` against the recorded `80 / 110 / 129`
(`at1: 80 -> 84 (+4)`, `at3: 110 -> 111 (+1)`), exit code 1. That is the gate doing its job — an engine default moved
underneath a recorded reading — and it is the first time this gate has caught a real movement rather than an arm
re-rotating its own configuration.

### 13.1 Control: forcing `channel` reproduces the old baseline exactly

Before rolling anything, the cause was isolated on the same corpus revision `ec1d4f38`, the same runner, the same 156
scorable cases: every one of the six arms was replayed with `--dual-family-gate-mode channel`. All six reproduced the
committed numbers to the digit and exited 0 (`every recorded arm reads the same`) — the corpus did not move, the runner
did not change, and the 531 default is the single cause of the movement. Each arm was then run under the shipped
`channel-rise` default (the workflow's own flags, nothing added), and the old→new pair is compared case by case with an
exact McNemar test.

| arm | `channel` (old baseline) `CA@1/Top@3/Top@5` | `channel-rise` (531) `CA@1/Top@3/Top@5` | Δ | paired `channel` → `channel-rise` (gained / lost, exact `p`) |
| --- | --- | --- | --- | --- |
| `shipped-before-enrolment` | 80 / 110 / 129 | **84 / 111 / 129** | +4 / +1 / 0 | `CA@1` +4/−0 (`p = 0.125`), `Top@3` +1/−0 (`1.000`), `Top@5` +0/−0 (`1.000`) |
| `enrolled` | 80 / 124 / 141 | **84 / 125 / 142** | +4 / +1 / +1 | `CA@1` +4/−0 (`0.125`), `Top@3` +1/−0 (`1.000`), `Top@5` +1/−0 (`1.000`) |
| `gate-0.02-everywhere-0.1` | 90 / 124 / 138 | **90 / 126 / 139** | 0 / +2 / +1 | `CA@1` +1/−1 (`1.000`), `Top@3` +2/−0 (`0.500`), `Top@5` +1/−0 (`1.000`) |
| `gate-0.02-everywhere-0.05` | 87 / 119 / 132 | **91 / 119 / 133** | +4 / 0 / +1 | `CA@1` +4/−0 (`0.125`), `Top@3` +0/−0 (`1.000`), `Top@5` +1/−0 (`1.000`) |
| `logs-side-channel` | 81 / 124 / 144 | **84 / 124 / 144** | +3 / 0 / 0 | `CA@1` +3/−0 (`0.250`), `Top@3` +0/−0 (`1.000`), `Top@5` +0/−0 (`1.000`) |
| `logs-count` | 80 / 124 / 144 | **83 / 124 / 144** | +3 / 0 / 0 | `CA@1` +3/−0 (`0.250`), `Top@3` +0/−0 (`1.000`), `Top@5` +0/−0 (`1.000`) |

Every threshold of every arm moves up or stays level; across all eighteen arm × threshold readings there is not one
lost case. The `+4` at the head of the ablation/enrolled pair is four discordant cases, `p = 0.125` on 156 — a
direction, not a significance claim. The control table is the evidence: `channel` and `channel-rise` are the only
difference between the two columns.

### 13.2 The six readings at the enrolled default

| arm | `CA@1` | `Top@3` | `Top@5` | against `enrolled` (gained / lost, exact `p`) |
| --- | ---: | ---: | ---: | --- |
| `shipped-before-enrolment` (0 / 0 / `tail`) | 0.5385 | 0.7115 | 0.8269 | `CA@1` +0/−0 (`1.000`), `Top@3` +4/−18 (`0.0043`), `Top@5` +2/−15 (`0.0023`) |
| **`enrolled` (0.1 / 0 / `tail`, shipped)** | **0.5385** | **0.8013** | **0.9103** | — |
| `gate-0.02-everywhere-0.1` | 0.5769 | 0.8077 | 0.8910 | `CA@1` +7/−1 (`0.0703`), `Top@3` +4/−3 (`1.000`), `Top@5` +1/−4 (`0.3750`) |
| `gate-0.02-everywhere-0.05` | **0.5833** | 0.7628 | 0.8526 | `CA@1` **+7/−0 (`0.0156`)**, `Top@3` +2/−8 (`0.1094`), `Top@5` +1/−10 (`0.0117`) |
| `logs-side-channel` (log weight 0) | 0.5385 | 0.7949 | 0.9231 | `CA@1` +2/−2 (`1.000`), `Top@3` +4/−5 (`1.000`), `Top@5` +2/−0 (`0.500`) |
| `logs-count` (log weight 1) | 0.5321 | 0.7949 | 0.9231 | `CA@1` +2/−3 (`1.000`), `Top@3` +4/−5 (`1.000`), `Top@5` +2/−0 (`0.500`) |

**1. The pin still holds exactly, and now case for case.** `enrolled` and `shipped-before-enrolment` have **156 of 156
identical top-1 picks**; the head movement `+0 / −0` is a property of the construction, not a coincidence. `enrolled`
still strictly dominates the ablation at depth: `Top@3` **+18/−4** (`p = 0.0043`), `Top@5` **+15/−2** (`p = 0.0023`)
(two cases better at `Top@5` than under `channel`, where it read `+14/−2`, `p = 0.0042`).

**2. The board's maximum `CA@1` is now the 0.05-price arm, and it is not a free win.** `gate-0.02-everywhere-0.05`
reads **91 / 156 = 0.5833**, one case above `gate-0.02-everywhere-0.1`'s 90 / 156 = 0.5769; against `enrolled` its
head gain is **+7/−0 (`p = 0.0156`)**, but it pays at both depths (`+2/−8` at `Top@3`, `p = 0.109`; `+1/−10` at
`Top@5`, `p = 0.0117`). `gate-0.02-everywhere-0.1` holds `0.5769` with a head gain of `+7/−1` (`p = 0.0703`, no longer
below 0.05 at this n) and `0.8077` at `Top@3` — the highest `Top@3` of the six — against `0.8910` at `Top@5`. The
corpus's head-versus-depth conflict recorded in §12.2 is unchanged in kind and slightly larger in degree; the shipped
arm remains the only pin, not the board's `CA@1` leader.

**3. The log channel still does not ship, and the refusal is now a trade rather than a dominance.** Under
`channel-rise`, `logs-side-channel` **holds** the head (84 = enrolled) and trades one depth step for another:
`+4/−5` at `Top@3` (`p = 1.000`), `+2/−0` at `Top@5` (`p = 0.500`); `logs-count` reads **one head case lower**
(83, `+2/−3`, `p = 1.000`) with the same depth trade. Neither dominates `enrolled` on any threshold, so the refusal
stands, and the earlier readings in §12 (81 at the head, 80 for `logs-count`) are the `channel`-era measurements.

### 13.3 The arm is now the configuration it claimed to be

Iteration 372 wrote *"a recorded arm is a CONFIGURATION with a reading, not a row of three numbers"* and made
`compareArms` refuse a moved weight, gate, jurisdiction or log channel. It did not name the dual-family term's three
values, which is the engine default iteration 531 moved — so the counts changed under a configuration the recorded
schema could not state, and only the count gate noticed. That hole is closed:

- `benchmarks/baselines/cloudopsbench-arms.json` carries, on every arm, `dualFamilyWeight` (0.25), `dualFamilyGate`
  (0.25) and `dualFamilyGateMode` (`channel-rise`), beside the six re-read counts.
- `parseArmBaseline` treats the three as required and refuses a missing/non-finite/negative weight, a gate outside
  `[0, 1]` and an empty mode (four new tests, one per refusal class).
- `compareArms` compares the triple as part of the arm's identity **before** it compares a count: a run under a
  different family configuration now throws *"that is a different arm under the same name"* even if all three counts
  happen to land on the recorded values (three new tests, one per field).
- `run-cloudopsbench.ts` builds the reading from the RESOLVED engine options (`dualFamilyWeight`, `dualFamilyGate`,
  `dualFamilyGateMode`), so the recorded triple is the configuration that actually ran.
- `benchmarks/baselines/label-prior-arms.json` mirrors the four Cloud-OpsBench rows at the new counts; the arm
  baseline test pins the six-arm table (`84/111/129`, `84/125/142`, `90/126/139`, `91/119/133`, `84/124/144`,
  `83/124/144`) and the shared `channel-rise` triple.

The workflow itself is unchanged: it still compares each arm's counts against the file and exits 1 on a movement.
After this roll it is green again on the `channel-rise` reading, and any future engine default that moves these arms
will fail it until that movement is inspected and re-recorded the same way.

### 13.4 What this does NOT claim

- Not a significance claim: the head movement (`+4/−0` ablation and enrolled, `p = 0.125` on 156) is a re-read of the
  shipped default on a small corpus, not a new arm result; the paired tests are reported exactly for that reason.
- Not a re-read of the wider sweeps in §11 or `label-prior.md` §6 (`0.05/0.015`, `0.2/0.05/cell`, half-splits, etc.):
  those rows were measured under `channel`; only the six arms held by the committed baseline were re-run here.
- No default moved in 532, no corpus or runner changed, no engine option was added; the fix is the roll plus the
  configuration fence on the baseline.
- No cross-corpus claim: the RCAEval/FSE'26 selection of iteration 531 is untouched; this is the third corpus
  confirming that `channel-rise` costs it nothing on any of its six recorded arms.

## 14. Iteration 539: the restart-evidence term moves the two log arms, and the baseline is re-recorded

The 539 change (`docs/restart-evidence.md`) adds one ranking term `restart` — a service that logged a startup /
restart signature at or after the injection and none before it scores 1 — and extends the `log-evidence` pool
admission to that score. The four metric-only arms read no log artefact, so they are byte-identical to §13:
`shipped-before-enrolment` 84 / 111 / 129, `enrolled` 85 / 125 / 142, `gate-0.02-everywhere-0.1` 90 / 126 / 139,
`gate-0.02-everywhere-0.05` 91 / 119 / 133.

The two log arms do read the attached lifecycle rows, and they move — **every movement a gain, none a loss**:

| arm | 538 | 539 | Δ |
| --- | --- | --- | --- |
| `logs-side-channel` | 85 / 124 / 144 | **100 / 129 / 145** | +15 / +5 / +1 |
| `logs-count` | 84 / 124 / 144 | **99 / 129 / 145** | +15 / +5 / +1 |

**Attribution.** Running the same two arms with `--restart-weight 0` (a flag added to this runner in 539)
reproduces the 538 readings byte for byte — 85 / 124 / 144 and 84 / 124 / 144 — so the restart term is the whole
of the movement. **Where.** All 15 head gains are one contiguous fault block,
`boutique/codedefect_69..84` (14 of 15 numbered cases, truth `productcatalogservice`): the service's log prints
`starting grpc server at :3550` 13-153 s after its `alert.json` window opens, and no restart marker appears
before the window in its stream (the `.previous` slot, where the collector repeats the line, carries the same
post-onset instant), so the pre-window test is clean and the score is 1. The cell `boutique/codedefect` rises `CA@1 0.4318 → 0.6023` and
`Top@3 0.8182 → 0.8750` on `logs-side-channel` (and `0.4205 → 0.5909` / `0.8182 → 0.8750` on `logs-count`);
`boutique/performance` and `trainticket/performance` are unchanged. **What it means.** On this corpus the two
log arms now strictly dominate `enrolled`; the shipped arm stays metric-only because this corpus's log artefact
is not part of the product's default input. `benchmarks/baselines/cloudopsbench-arms.json` is re-recorded to the
new readings in the same commit, and the pre-registration's expectation that this corpus would be the identity
is corrected here: the expectation held for the four metric-only arms and failed for the two log arms, in the
gain direction.

**Not claimed.** Any significance above a small-corpus count; any generalisation of the restart channel beyond
the panels measured (it is corpus-dependent, `docs/restart-evidence.md` §6); any shipped default on Cloud-OpsBench
moving — the shipped default on this corpus is still the metric-only `enrolled` arm.
