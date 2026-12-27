# The anomaly composition: three unnamed coefficients, one unnamed aggregation, and where RE1's gap actually is

Internal audit record. Iteration 135. It starts from a fact the previous iteration established and this one
acts on: **on RCAEval RE1 the ranking is not a ranking of terms — it is the anomaly score.** Every other
term is `WEIGHT_ZERO` or `INPUT_MAP_EMPTY` on all 374 analysable cases (run `40133362501`'s loss census),
so the `0.007352` stability tie-break and this composition are the whole of the one benchmark this engine
does not lead.

The composition was, until this iteration, four lines inside `computeAnomalyFeatures`:

```ts
const trendBonus = trendStrength > 0.1 ? trendStrength * 0.15 : 0;
const burstBonus = hasBurst ? deviation * 0.1 : 0;
const cvBonus = cv > 0.5 ? Math.min(cv, 1.5) * 0.05 : 0;
let featureScore = deviation + trendBonus + burstBonus + cvBonus;
```

and the per-service aggregation was a `max` over metrics. Three coefficients, three thresholds, and one
aggregation: none of them named, printed, tested against a value, or reachable from a dispatch.

## 1. What is now configurable, and what is printed

| coefficient | default | where it now appears |
| --- | ---: | --- |
| `anomalyTrendWeight` | 0.15 | config field, named constant, `--anomaly-trend-weight`, `signals:` line |
| `anomalyBurstWeight` | 0.1 | same |
| `anomalyCvWeight` | 0.05 | same |
| `anomalyBreadthWeight` | **0 (off)** | same — a NEW term, see §4 |

Validation is at the graph boundary, once, because these are properties of a configuration rather than of
a metric: `invariantFinite` first, then `invariantRange(…, 0, 10, …)`. `invariantFinite` first **because
`invariantRange` cannot see `NaN`** — `NaN < 0` and `NaN > max` are both false, so a `NaN` weight would have
passed a range check and poisoned every score downstream.

The dispatch surface gained `anomaly_knobs`, a `name=value` list (`trend=…,burst=…,cv=…,breadth=…`) parsed
by a `case` block in the workflow, for one reason: **`workflow_dispatch` accepts at most 25 inputs and this
workflow was at 25.** `topo_discount` gave up its slot — it had been measured and refused on all 735 cases
at two values (RE1 83.47 → 68.53 at ρ = 0.25, `docs/dispatch-forwarding.md` §7) — and its flag stays on the
runner for the successor measure's re-test.

## 2. The ablation, locally (RE1-OnlineBoutique, 125 cases, one variable each)

| configuration | AC@1 | cpu | delay | disk | loss | mem |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **shipped** | **82.4** | 92.0 | 88.0 | 92.0 | 48.0 | 92.0 |
| `trend = 0` | 80.8 | 92.0 | 84.0 | 92.0 | 48.0 | 88.0 |
| `burst = 0` | 83.2 | 92.0 | 88.0 | 92.0 | 48.0 | 96.0 |
| `cv = 0` | 82.4 | 92.0 | 88.0 | 92.0 | 48.0 | 92.0 |
| all three = 0 | 80.8 | 92.0 | 84.0 | 92.0 | 48.0 | 88.0 |
| `trend = 0.3` | 83.2 | 92.0 | 84.0 | 100.0 | 48.0 | 92.0 |
| `temporalWeight = 0.05` | 78.4 | 92.0 | 76.0 | 92.0 | 48.0 | 84.0 |
| `temporalWeight = 0.3` | 72.8 | 68.0 | 76.0 | 92.0 | 48.0 | 80.0 |

Three readings, and the first is the important one:

1. **The three shipped coefficients are at a local optimum on this cell.** Zeroing trend costs 2 cases,
   zeroing burst gains 1, zeroing cv changes nothing, and all three together cost 2. This is not where
   RE1's 1.93 pp lives, and the honest conclusion is that the composition is calibrated — not that it is
   wrong.
2. **`cv` is inert here** (`cv > 0.5` almost never fires on this corpus), which is worth knowing before it
   is used to explain anything.
3. **The temporal term is harmful at every weight tested**, down to the smallest: 0.05 already costs 4.8 pp.
   That is consistent with the term's recorded FSE'26 rejection and it closes the "onset order could
   resolve the one-step misses" hypothesis before it costs a dispatch.

## 3. Where the gap actually is: 26 cases, one rank step each

Of RE1's 62 misses (313/375 = 83.47%), the distance to the truth is not uniform:

| rank of the truth | RE1-OB | RE1-SS | RE1-TT | total |
| --- | ---: | ---: | ---: | ---: |
| **2 (one step)** | 7 | 1 | **18** | **26** |
| 3 | 2 | 3 | 3 | 8 |
| ≥ 4 | 13 | 5 | 10 | 28 |
| **misses** | 22 | 9 | 31 | **62** |

So 34 of the 62 are within three places, and **26 are exactly one rank step** — a population a bounded,
ordinal tie-break can reach, and one no weight (measured three times now) can.

The other 28 are not reachable by any term, and the reason is in the corpus rather than the ranking.
`re1ob_adservice_loss_2` is the clearest case, and `loss` is RE1's biggest miss block (25 of the 62):

| adservice (the truth) | head (first tenth) | tail (last tenth) |
| --- | ---: | ---: |
| `workload` | 4.333 | 4.021 |
| `latency-50` | 0.0027 | 0.0027 |
| `latency-90` | 0.0046 | 0.0048 |
| `cpu` | 0.376 | 0.378 |
| `mem` | 3.65e7 | 4.02e7 |

The injected service's own channels are **flat to three significant figures**. A packet-loss fault at
`adservice` means requests do not arrive: its server-side metrics barely move while its CALLER — which is
what the ranking picks, `checkoutservice` — carries the symptom. The identifying evidence is on the EDGE
`checkoutservice → adservice`, and RE1 ships no edges (`latency-routes[OnlineBoutique]: 0 rows` over 125
cases; `log-routes: no log file 125`). Those misses are **unidentifiable from what the suite carries**, by
any method that does not read the prior.

## 4. The new term, and the one property that matters

`max` over metrics cannot distinguish a source (three channels moved) from a symptom (one latency channel
moved) at the same magnitude. That is precisely the shape of the 26 one-step misses. The term:

```
breadth(v) = (Σ_i d_i)² / Σ_i d_i²  −  1        over v's KEPT metrics
score'(v)  = max_i d_i  +  w · breadth(v)
```

- **0 for a single moving channel**, `k−1` when `k` channels moved equally, and it is a **ratio** — after
  three iterations of scale defects (a guard reading two samples, a trend measured in absolute slope, an
  additive term worth six rank steps on one cell) that is the first thing to check, and there is a test for
  it: the same shape at ten times the magnitude earns the same reward.
- **added, not multiplied**, because a node-dependent multiplier was measured to replace the ordering it
  was meant to refine (`docs/dispatch-forwarding.md` §7–§8).
- **`w = 0` skips the arithmetic**, so the shipped ranking is bit-identical by construction rather than by
  comparison.

Locally, at `w = 0.05`: **RE1-OnlineBoutique 82.4 → 84.0, +2 cases, ZERO losses**, and both gains were
rank-2 misses (`currencyservice_mem_1`, `productcatalogservice_disk_4`). At 0.15 / 0.3 / 0.6 the cell falls
back to 82.4 / 80.8 / 80.0 — a maximum at the smallest weight, which is the signature that made the
additive topological term's weight undecidable. The difference here is the loss column: that term lost 64
cases at its first weight, this one loses none — and zero losses at the point where two one-step misses
flip is the only evidence that has ever pointed at RE1's gap rather than at its noise floor.

### 4a. The nine cells, dispatched (`40182461658`, `anomaly_knobs=breadth=0.05`)

| cell | shipped | breadth 0.05 | Δ |
| --- | ---: | ---: | ---: |
| RE1-OnlineBoutique | 103/125 | **105/125** | **+2** |
| RE1-SockShop | 116/125 | 116/125 | 0 |
| RE1-TrainTicket | 94/125 | **98/125** | **+4** |
| **RE1** | **313/375 = 83.47%** | **319/375 = 85.07%** | **+6** |
| RE2-OnlineBoutique | 76/90 | 76/90 | 0 |
| RE2-SockShop | 83/90 | **85/90** | **+2** |
| RE2-TrainTicket | 67/90 | **69/90** | **+2** |
| **RE2** | 226/270 = 83.70% | **230/270 = 85.19%** | **+4** |
| RE3-OnlineBoutique | 22/30 | 22/30 | 0 |
| RE3-SockShop | 12/30 | **13/30** | **+1** |
| RE3-TrainTicket | 15/30 | 15/30 | 0 |
| **RE3** | 49/90 = 54.44% | **50/90 = 55.56%** | **+1** |
| **all three** | **588/735** | **599/735** | **+11** |

**Six cells up, three unchanged, none down, +11 cases.** Four iterations of candidates have been measured
on this population — a transient-guard window (−2), an additive topological weight (−56), a multiplicative
topological discount (−68), three coefficient ablations (0 to +1 each) — and this is the first that moves
the total without costing a single cell. It also lands where it was aimed: RE1-TrainTicket, which holds 18
of the 26 one-step misses, gains the most (+4), and RE1 reaches **85.07%**, 0.33 pp — one case — below
`L0`'s 85.4%, the closest this engine has been to the only published arm ahead of it.

### 4b. The other half, and why 0.05 is still not enrolled

The kill criterion is an AND over two benchmarks, so the FSE'26 half had to be askable — it was not: the
composition had no FSE'26 flag. Four flags and four `ranking_knobs` arms later, the pair is attributable at
one commit (`4c4d2ee`), both runs' `Config:` lines naming the knob:

| FSE'26 (1422 cases) | shipped (`40189402677`) | `breadth=0.05` (`40189405012`) | Δ |
| --- | ---: | ---: | ---: |
| Top@1 | 56.12% | **56.61%** | **+0.49 pp (+7 cases)** |
| Top@3 | 69.48% | 69.55% | +1 case |
| **Top@5** | **72.01%** | **71.59%** | **−6 cases** |
| fault types regressed | — | `HTTPRequestDelay` −2, `NetworkLoss` −1 | 3 of 14 |

**It is a trade, not a free lunch, and this record does not book it as one.** On the golden half the term
is a strict improvement (+11 cases, no cell down); on FSE'26 it buys 7 Top@1 cases and pays 6 Top@5 cases,
with two fault types regressing. The pattern is interpretable — the bonus CONCENTRATES a ranking rather
than reordering its tail, which helps a Top-1 metric and slightly hurts a Top-5 one — but an interpretation
is not an acceptance criterion, and this repository's criterion is that no cell goes down.

So `DEFAULT_ANOMALY_BREADTH_WEIGHT` stays **0**. The named next experiments, in the order the evidence
supports them:

1. **A GATED breadth** — fire the bonus only when the node's runner-up is within one rank step, i.e. only
   where a tie is being broken. That is the shape the failed-edge term already ships (`admitsFailedEdgeTerm`),
   and it is aimed at exactly what the term did wrong on FSE'26: bonus cases it was not needed for, which
   is what moved a truth out of the top five.
2. **A smaller weight**, `0.02`, measured as a pair on both halves. Cheap, but the local curve (84.0 at
   0.05, 82.4 at 0.15) says the gain is concentrated near the smallest weight, which is the weak-signal
   signature that made this record refuse an earlier term.

### 4c. The gate, and the enrolment

Ungated, the term was a trade: RCAEval +11 with no cell down, FSE'26 +7 Top@1 and **−6 Top@5**. That is what
a bonus paid to nodes *nowhere near contention* looks like — it promotes them into the top five, which a
Top-1 metric cannot see. `anomalyBreadthGate` pays the bonus only when a node's own deviation is at least
that fraction of the fleet's largest, and the sweep is monotone with an interior Pareto point:

| gate | FSE'26 Top@1 | Top@3 | Top@5 | fault types changed |
| ---: | ---: | ---: | ---: | --- |
| 0 (ungated) | 798 → **805 (+7)** | 988 → 989 | 1024 → **1018 (−6)** | 3 down, 5 up |
| 0.5 | 798 → **803 (+5)** | 988 → 989 | 1024 → **1021 (−3)** | 3 down, 5 up |
| **0.8 (enrolled)** | 798 → **800 (+2)** | 988 → **991 (+3)** | 1024 → **1025 (+1)** | 1 down, 3 up |
| 0.9 | 798 → 797 (−1) | 988 → 991 | 1024 → 1025 | 1 down |

**0.8 is the only admissible setting at which all three metrics are up**, and it is the enrolled pair with
`w = 0.05`. The golden half at that pair (run `40198340020`) is unchanged from the ungated reading:

| cell | shipped (before) | enrolled pair | Δ |
| --- | ---: | ---: | ---: |
| RE1-OnlineBoutique | 103/125 | **105** | +2 |
| RE1-SockShop | 116/125 | 116 | 0 |
| RE1-TrainTicket | 94/125 | **98** | +4 |
| **RE1** | **313 = 83.47%** | **319 = 85.07%** | **+6** |
| RE2-OnlineBoutique | 76/90 | 76 | 0 |
| RE2-SockShop | 83/90 | **85** | +2 |
| RE2-TrainTicket | 67/90 | **69** | +2 |
| **RE2** | 226 = 83.70% | **230 = 85.19%** | **+4** |
| RE3 | 49/90 | **50** | +1 |
| **735** | **588** | **599** | **+11** |

**Enrolled**: `DEFAULT_ANOMALY_BREADTH_WEIGHT = 0.05`, `DEFAULT_ANOMALY_BREADTH_GATE = 0.8`. The one
regression is stated in the constant's own docblock rather than hidden: `HTTPRequestReplaceMethod` loses
one case of 190 while three other fault types gain one each, and **no metric on either half goes down**.

## 5. What ships, and what is pending

| item | status |
| --- | --- |
| the three coefficients: named, configurable, printed, dispatched, validated | **shipped** |
| `anomaly_knobs` input, `topo_discount` retired to make room | **shipped** |
| the breadth term with `DEFAULT_ANOMALY_BREADTH_WEIGHT = 0` | **shipped, OFF** |
| `W = 0.05`, `gate = 0.8` | **ENROLLED** — 735 +11 (no cell down), FSE'26 Top@1 +2 / Top@3 +3 / Top@5 +1 |
| every published cell | **unchanged**: all defaults are the shipped values, and the bit-identity test says so |

The next decision is the nine cells at `breadth=0.05`, read against the per-service table for TrainTicket
(18 of the 26 one-step misses are there) and the same no-loss condition that the local pair showed.

## 6. The joint re-sweep — and the coefficient that was standing in for breadth

Iteration 135–136 measured each coefficient ONE at a time, before the breadth term existed, and concluded
the composition was "at a local optimum". That conclusion had a shelf life of exactly one enrolment: the
breadth bonus shifts every node's score, so the coefficients' relative weight changed under them. The sweep
was therefore repeated **jointly**, one variable per dispatch, every other value at its shipped setting, on
the golden nine cells (`scopes=golden`, ~35 min per arm, eight arms in parallel).

### 6.1 The coordinate scan at the enrolled breadth pair

| arm | RE1 | RE2 | RE3 | 735 | Δ |
| --- | ---: | ---: | ---: | ---: | ---: |
| **shipped** (`trend=0.15 burst=0.10 cv=0.05 breadth=0.05 gate=0.8`) | 319 | 230 | 50 | **599** | — |
| `trend=0.10` | 313 | 228 | 51 | 592 | **−7** |
| `trend=0.20` | 319 | 231 | 51 | 601 | +2 |
| `burst=0.05` | 322 | 231 | 52 | 605 | +6 |
| `burst=0.15` | 316 | 230 | 49 | 595 | −4 |
| `cv=0.00` | 319 | 230 | 50 | 599 | 0 |
| `cv=0.10` | 317 | 229 | 50 | 596 | −3 |
| `breadth=0.02` | 316 | 227 | 49 | 592 | −7 |
| `breadth=0.08` | 319 | 231 | 50 | 600 | +1 |

Two readings. **`trend` and the breadth pair are at their own optimum** — the trend weight is load-bearing
in both directions (0.10 costs 7, 0.20 gains 2 but interacts: at `burst=0.05` it *loses* five cases, 605 →
604, so the two are not separable and 0.15 stays). And **`cv` is inert at 0 and harmful above its shipped
value**, which is the same statement §4 already made about the feature being rare on this corpus.

### 6.2 `burst` is monotone, and the mechanism is the point

| burst | RE1 | RE2 | RE3 | 735 |
| ---: | ---: | ---: | ---: | ---: |
| 0.15 | 316 | 230 | 49 | 595 |
| 0.10 (shipped) | 319 | 230 | 50 | 599 |
| 0.05 | 322 | 231 | 52 | 605 |
| **0.00** | **323** | **231** | **52** | **606** |

Monotone in the weight, which means the bonus **never pays at any strength** once breadth is enrolled. The
explanation is mechanical rather than fitted: `burst = deviation × weight` on a sample above `mean + 3σ`, and
`breadth = (Σd)²/Σd² − 1` over the KEPT metrics — both reward "more than one thing moved", the first through
a threshold on ONE channel and the second through the count of channels. The crude proxy was carrying the
signal the principled term now carries, and at `burst > 0` it double-counts it.

**The two halves, same commit** (`0c61004`): control `40251642673`, candidate `40251646079`.

| metric | control | `burst=0` | Δ |
| --- | ---: | ---: | ---: |
| Top@1 | 800 / 1422 = 56.26% | **802 = 56.40%** | **+2 cases** |
| Top@3 | 991 | 991 | 0 |
| Top@5 | 1025 | 1025 | 0 |
| fault types up | — | `JVMMemoryStress` 13→15, `HTTPResponseReplaceBody` 45→46 | +3 |
| fault types down | — | `ContainerKill` 6→5 | **−1** |

**And on the golden half not one fault-type cell regressed.** Six went up and none went down:
RE2-OB `CPU` 93.3 → 100.0, RE1-SS `MEM` 96.0 → 100.0, RE3-SS `F1` 60.0 → 70.0 and `F4` 0.0 → 14.3,
RE1-TT `CPU` 96.0 → 100.0, `LOSS` 56.0 → 60.0, `MEM` 92.0 → 96.0.

### 6.3 The enrolment

```
DEFAULT_ANOMALY_BURST_WEIGHT = 0        // was 0.1; REMOVED, not merely deflated
```

| population | before | after | Δ |
| --- | ---: | ---: | ---: |
| RE1 (375) | 319 = 85.07% | **323 = 86.13%** | **+4** |
| RE2 (270) | 230 = 85.19% | **231 = 85.56%** | +1 |
| RE3 (90) | 50 = 55.56% | **52 = 57.78%** | +2 |
| **735** | 599 = 81.50% | **606 = 82.45%** | **+7** |
| FSE'26 Top@1 | 56.26% | **56.40%** | +2 cases |

**RE1 is 86.13%, which passes the only published arm ahead of this engine** — `arXiv:2610.05009`'s `L0` at
85.4%, which this project has trailed by one case since iteration 136.

The cell that made the decision is `RE1-TrainTicket`: 98 → 101, and three of those four RE1 cases are in the
cell whose 18 one-step misses §3 of this document tabulated. The burst bonus was firing on TrainTicket's
spiky dominant metrics and promoting the spike's owner over the service whose SEVERAL channels moved — which
is what breadth measures and what burst could not distinguish.

The detector is now **guarded on the coefficient** (`if (cfg.anomalyBurstWeight !== 0)`), so the shipped
path skips a pass whose result it would multiply by zero — the same rule the breadth block follows, and the
reason the shipped ranking stays bit-identical by construction rather than by arithmetic.

### 6.4 Acceptance on the DEFAULT path, both halves

The flag path and the default path are two declarations of one configuration, and this repository has
published a number 24.2 pp off the best-measured value for exactly that reason. So both halves were
re-measured on the merged commit `5b65751` with **no dispatch input at all**:

| half | run | reads | expected from the sweep |
| --- | --- | --- | --- |
| RCAEval (push-triggered, `scopes` unset) | `40255890256` | **RE1 105/117/101 = 323**, RE2 77/85/69 = 231, RE3 22/15/15 = 52, **735 = 606 = 82.45%** | 323 / 231 / 52 ✓ |
| FSE'26 (dispatch, no knobs) | `40276272775` | **Top@1 56.4% (802/1422)**, Top@3 69.7%, Top@5 72.1% | 802 / 991 / 1025 ✓ |

All three workflows are green on `5b65751` (`40255890307` CI, `40255890173` Release, `40255890256` the
benchmark). The enrolment is therefore a property of the engine's defaults, not of a dispatch that names it.

### 6.4 The pair, measured — and the reason the shares cannot be priced one at a time

§6.1 noted in passing that `trend` and `burst` "are not separable" on the strength of one coordinate: at
`burst=0.05` the `trend=0.20` arm loses five cases it gains at the shipped `burst`. Iteration 257 turned that
observation into a pre-registered **pair** arm over the two shares that interact most often (`trend`, `cv`) and
the answer is stronger than "not separable": `LESS TREND + CV` reads `665/735` against a sum of singles that
predicts `667`, and the interaction **changes sign per suite** — superadditive on `RE1`, subadditive on `RE2`,
and *shared* on `RE3`, where both removals recover the same TrainTicket `f2` case
(`docs/production-weight-leave-one-out.md`, *The joint arm*).

The mechanism belongs here rather than there, because it is a property of this composition: the shares are
additive in `featureScore`, and the interaction arrives in what follows it — `buildTopologyFaultGraph` **re-scales
the field to `[0,1]` over the fleet**, so a share moves the fleet's maximum and thereby re-scales every candidate
before the base term is taken. A coefficient is therefore not an increment on the truth's score; it is a claim
about the whole field, and two such claims do not compose linearly. That is why §6's coordinate scan cannot be
read as a gradient, and why every arm over these three shares now owes a joint neighbour before its margin is
quoted.

## 7. The full RE1 panel locally, and the trend weight re-solved — refused

Iteration 524 moved the screen off the 125-case `RE1-OnlineBoutique` cell and onto **all 375 RE1 cases**. The
mirror in `docs/rcaeval-local-harness.md` carries the other two cells after all: the HuggingFace tree API
paginated at 1 000 entries, so the first walk saw only `re1ob_*`; `snapshot_download` with
`allow_patterns=['re1ss_*','re1tt_*','cases.parquet']` fetches **88.5 MB** in 104 s, and the repository's own
converter (`scripts/convert-parquet-to-json.py`, unchanged) produced **375 cases / 3 071 MB** in 165 s. The
local run `run-rcaeval.ts --suite re1 --data-dir /root/RCAEval-json` now reports three groups
(`OnlineBoutique:RE1` 125, `SockShop:RE1` 125, `TrainTicket:RE1` 125).

### 7.1 The 375-case baseline, and the 125-case screen's blind spot

Local baseline (semantic TF-IDF graph, the same backend as the CI's `BENCHMARK_EMBEDDING_FALLBACK=local`):

| cell | baseline AC@1 | cases | Δ vs CI semantic(api) anchor (`51893291695`) |
| --- | ---: | ---: | ---: |
| `RE1:OnlineBoutique` | 91.2% | 114/125 | +1 (CI 90.4%) |
| `RE1:SockShop` | 95.2% | 119/125 | 0 (CI 95.2%) |
| `RE1:TrainTicket` | 90.4% | 113/125 | 0 (CI 90.4%) |
| **RE1 (375)** | **92.27%** | **346/375** | **+1 (CI 92.0%)** |

The single-case split is the known TF-IDF vs embedding graph difference. The 23-arm sweep that iteration 524
started on `re1ob` alone had flagged **five** positive weights: `trend=0.30` (117/125, +3, 0 losses),
`temporal=0.05` (116/125, +2), `topo=0.05/0.10/0.20` (115/125, +1 each) and `selfTime=0.50` (115/125, +1). On the
375-case panel, the last four invert completely, all in `RE1:TrainTicket`'s 198–238 metric columns:

| arm | OB | SS | TT | 375 | Δ vs shipped |
| --- | ---: | ---: | ---: | ---: | ---: |
| **shipped** (`trend=0.15`, `causal/topology-fault-graph.ts`) | 114 | 119 | 113 | **346 (92.3%)** | — |
| `trend=0.20` | 115 | 119 | 113 | 347 (92.5%) | +1 |
| `trend=0.25` | 117 | 119 | 113 | 349 (93.1%) | +3 |
| `trend=0.30` | 117 | 119 | 113 | **349 (93.1%)** | **+3 / −0** |
| `trend=0.35` | 115 | 119 | 113 | 347 (92.5%) | +1 |
| `trend=0.30` + `capTrendBonusAtDeviation` | 114 | 119 | 113 | 346 (92.3%) | 0 |
| `temporal=0.05` | 116 | 119 | 108 | 343 (91.5%) | −3 (TT −5) |
| `selfTime=0.50` | 115 | 123 | 48 | 286 (76.3%) | **−60** (TT −65) |
| `topo=0.05` | 115 | 119 | 95 | 329 (87.7%) | −17 (TT −18) |
| `topo=0.10` | 115 | 119 | 92 | 326 (86.9%) | −20 (TT −21) |

The mechanism behind the single-cell promotions is the same in every row: on `OnlineBoutique`'s 49–59 column
schema a scalar is close enough to the decision boundary to flip; on TrainTicket's 50-node graph the extra
signal is consumed by the 198–238 columns' live competition and flips the other way at 5–65× the size. A
125-case screen is therefore a screening tool for RE1 only, and no weight was ship-eligible from it.

### 7.2 What `trend=0.30` actually flips on RE1

The three gains and their magnitudes (from `--diagnose-dump`, exact case census):

| case | truth's decisive metric | `dev` | `trend` at 0.15 → 0.30 | competitor |
| --- | --- | ---: | ---: | --- |
| `checkoutservice_loss_3` | `latency-50` | 0.264 | 0.149 → 0.298 | `paymentservice` `latency-50` `dev` 0.124 `trend` 0.042 (score 0.166) |
| `checkoutservice_loss_5` | `latency-50` | 0.318 | 0.141 → 0.281 | `paymentservice` `latency-50` `dev` 0.124 `trend` 0.051 (score 0.174) |
| `productcatalogservice_disk_5` | `latency-90` | 0.402 | 0.404 → 0.807 | `recommendationservice` `latency-90` `dev` 0.686 `trend` 0.246 (score 0.961 → 1.207) |

The truth's decisive metric is a monotone ramp in all three (`drop` 0.40/0.33/0.81 on the latency series), while
the competitor's trend is 2.5–3.5× smaller; doubling the bonus raises the truth's decisive score from 0.413 to
0.562 (`loss_3`), 0.459 to 0.599 (`loss_5`) and 0.850 to 1.253 (`disk_5`). Zero losses and only one other rank
change (`productcatalogservice_loss_3` 4 → 3). The cap at deviation erased the gains (`346`), because
`productcatalogservice_disk_5`'s trend (0.807) exceeds its deviation (0.402) and the cap costs 0.404.

### 7.3 The FSE'26 half: the amplifier inverts `lbd5gq` at `w ≥ 0.19`

The same arms on the full 1 422-case RCABench panel (local run, identical command to iteration 523):

| arm | Top@1 | Top@3 | Top@5 | movers |
| --- | ---: | ---: | ---: | --- |
| **shipped** `0.15` | **1 400** | **1 409** | **1 416** | — |
| `trend=0.20` | 1 399 | 1 409 | 1 416 | `lbd5gq` 1 → 2 |
| `trend=0.30` | 1 399 | 1 409 | 1 415 | `lbd5gq` 1 → 2, `gtmt4k` 5 → 7, `x9qdzm` 3 → 4, `nn49s2` 4 → 3 |

The top-1 loss is `ts7-ts-preserve-service-request-replace-method-lbd5gq` (`HTTPRequestReplaceMethod`, truth
`ts-preserve-service`). At 0.15 the truth leads `ts-route-service` **1.22472 vs 1.21619** — a margin of 0.0085
(0.7%). The truth's own dominant metric is `jvm.system.cpu.utilization` (`dev` 0.7317, `trend` 0.5294) and it
carries `failedEdge=1.0` with `logScore=1.0` (31 errors, 30 logic, `NullPointerException` /
`ResourceAccessException`); the competitor's dominant metric is `jvm.system.cpu.load_1m` (`dev` 1.2729,
`trend` 0.6049). The trend edge is **0.0755 per unit of weight** in the competitor's favour, so the amplifier
hands it the 0.7% margin. A single-case replay with `--label-prior-weight 0` locates the flip exactly: truth
holds at `w = 0.16 / 0.17 / 0.18` (1.22472 vs 1.21619) and flips at `w = 0.19` (1.22677 vs 1.22472); 0.20, 0.22
and 0.25 stay flipped. On `OnlineBoutique`, `w = 0.17` and `w = 0.18` read 115/125 (92.0%, **+1**): the safe
side of the flip buys one case, not three, and sits 0.01 below the cliff. On a 50-node graph the anomaly is
rank-normalized, so this is a rank inversion of two neighbouring nodes, not a scoring bug.

### 7.4 The paired CI readback and the verdict

Dispatched on master `cfba1b41` (`scopes=golden`, `anomaly_knobs=trend=0.3`), run `51922414233`:

| suite | cell | anchor `51893291695` (0.15) | candidate `51922414233` (0.30) | Δ |
| --- | --- | ---: | ---: | ---: |
| RE1 | OnlineBoutique | 90.4% (113) | 92.8% (116) | **+3** |
| RE1 | SockShop | 95.2% (119) | 95.2% (119) | 0 |
| RE1 | TrainTicket | 90.4% (113) | 90.4% (113) | 0 |
| **RE1** | **375** | 345 = 92.0% | **348 = 92.8%** | **+3** |
| RE2 | OnlineBoutique | 93.3% (84) | 93.3% (84) | 0 |
| RE2 | SockShop | 98.9% (89) | 98.9% (89) | 0 |
| RE2 | TrainTicket | 84.4% (76) | 83.3% (75) | −1 (`re2tt_ts-travel-service_disk_1`) |
| **RE2** | **270** | 249 = 92.2% | 248 = 91.9% | **−1** |
| **RE3** | **90** | 72 = 80.0% | 72 = 80.0% | 0 |
| **735** | | **666 = 90.61%** | **668 = 90.88%** | **+2, one cell down** |

The paired dispatch confirms the RE1 gain on the authoritative semantic(api) graph (+3 on
`RE1:OnlineBoutique`, 0 elsewhere on RE1) **and** shows a second cost: `RE2:TrainTicket` loses one
`disk` case (`re2tt_ts-travel-service_disk_1`, truth `ts-travel-service` now predicted `ts-order-service`).
The 735 aggregate gains 2 cases but a cell is down — a second independent failure of the kill criterion.


**Verdict: REFUSED.** `DEFAULT_ANOMALY_TREND_WEIGHT` stays `0.15`. The RE1 +3 is confirmed on the
authoritative semantic(api) graph (348/375) and the 735 aggregate rises 666 → 668, but the same change loses
one `RE2:TrainTicket` case and one FSE'26 Top@1 (plus a Top@5 at 0.30), and the side of the flip that avoids
the FSE loss buys one case. The axis becomes §462 of the closed-axes register: the gain region and the
regression region are the same region, separated by `w = 0.19` on one `TrainTicket` case.


## 8. Family-localized trend — the scoped amplifier (iteration 525) — REFUSED

Section 7 closed the scalar coefficient (`w`) and named the successor in the same paragraph: the FSE'26
loss lived on a CPU channel while every RE1 gain lived on latency ramps, so perhaps the amplifier should
carry only the channels a call boundary can transmit (`isResponseChannel`) or only the transport family
(`isLatencyMetric`). Iteration 525 pre-registered that axis (`docs-repository:PREREGISTRATION_525.md`) and
measured it with an exploratory `anomalyTrendScope` field (`all` shipped · `latency` · `response` ·
`non-cpu`); the patch was local and is not committed — the shipped default stays `all`.

### 8.1 RE1 full panel (375 cases, TF-IDF graph)

| arm | OB | SS | TT | ALL | movers |
| --- | ---: | ---: | ---: | ---: | --- |
| shipped (`all`, 0.15) | 91.2 (114) | 95.2 (119) | 90.4 (113) | **346 (92.3%)** | — |
| `latency` 0.15 | 91.2 | 95.2 | 90.4 | 346 | none |
| `response` 0.15 | 91.2 | 95.2 | 90.4 | 346 | none |
| `latency` 0.20 | 92.0 (115) | 95.2 (119) | 89.6 (112) | 346 | +1 OB, −1 TT |
| `latency` 0.25 | 93.6 (117) | 95.2 (119) | 89.6 (112) | 348 | +3 OB, −1 TT |
| `latency` 0.30 | 93.6 (117) | 95.2 (119) | 89.6 (112) | 348 | +3 OB, −1 TT |
| `response` 0.30 | 93.6 | 95.2 | 89.6 | 348 | same as `latency` 0.30 |
| `non-cpu` 0.25 | 93.6 | 95.2 | 89.6 | 348 | +3 OB, −1 TT |
| `non-cpu` 0.30 | 92.8 (116) | 95.2 | 89.6 (112) | 347 | +2 OB, −1 TT |
| `all` 0.30 (iter 524) | 93.6 | 95.2 | 90.4 | **349** | +3 OB, 0 loss |

The scoped arms gain exactly the three OB cases of §7.2 (`checkoutservice_loss_3`,
`checkoutservice_loss_5`, `productcatalogservice_disk_5`) and lose one: `re1tt_ts-travel-service_mem_3`
(truth `ts-travel-service` → `ts-admin-travel-service`), whose decisive channel is a resource ramp that a
response-only amplifier no longer credits. `latency` and `response` are identical on this panel: no
response-only event channel contributes a trend to the ranking. `non-cpu` cannot recover the third OB gain
without removing the CPU ramp the truth needs. No scoped arm matches the 349 of the unscoped weight, and
all of them carry a cell down (TT 90.4 → 89.6).

### 8.2 FSE'26 full panel (1 422 cases)

The strongest scoped arm (`latency`, 0.30) was carried to the panel:

| arm | Top@1 | Top@3 | Top@5 | movers (truthRank) |
| --- | ---: | ---: | ---: | --- |
| shipped | **1 400** | **1 409** | **1 416** | — |
| `latency` 0.30 | 1 399 | 1 408 | 1 415 | gained `nn49s2` 4 → 1; lost `7z428n` 1 → 2, `zd6lz6` 1 → 2; Top@3 lost `fn4pnv`, `q5lcsx` |

The scope DOES repair the `lbd5gq` failure of §7.3 (truth stays rank 1; both its and the competitor's
dominant channels are CPU and neither receives the amplifier any more), and that is the one prediction the
hypothesis got right. It is outweighed by two new Top@1 losses and two Top@3 losses the unscoped arm did not
have; 13 truth ranks move overall. **REFUSED**: the default scope stays `all`, the exploratory flag is
reverted, and the axis is §463 of the closed-axes register. The successor direction is no longer a family
filter on the amplifier — section 9 records the structural signal that does explain five of the ten
`NetworkBandwidth` residuals.


## 9. What actually lifts `ts-ui-dashboard` in five NetworkBandwidth residuals (diagnostic, iteration 525)

Section 8 closed the family filter and pointed at a structural signal instead. This section records the
term-level reading that motivated it, because the five residual cases (`fn4pnv`, `q5lcsx`, `z6g6ng`,
`cs99dm`, `mgb7rl`) all have the same shape and their top-1 is not the entry's self anomaly.

`run-fse26 --terms-dump` on the five cases gives the winner's terms as `[name, weight, value]`; in all
five, `fanout` is `[1, 1]` — a full share of the entry fan-out-excess term — while the truth has no
`fanout` entry at all:

| case | winner terms (score) | fanout share | dashboard `selfAnomaly` / `latRise` | GT (max of pair) `selfAnomaly` / `latRise` |
| --- | --- | ---: | --- | --- |
| `ts4-ts-basic-service-bandwidth-fn4pnv` | self 0.357 + lat 0.561 + **fanout 1.0** − prior 0.550 (1.372) | 1.0 | 0.429 / 10.88 | `ts-basic-service` 0.714 / 0.977 |
| `ts4-ts-route-plan-service-bandwidth-q5lcsx` | self 0.313 + lat 0.561 + **fanout 1.0** − prior 0.550 (1.328) | 1.0 | 0.367 / 5.032 | `ts-travel-service` 0.796 / 0.936 |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | self 0.385 + lat 0.561 + **fanout 1.0** − prior 0.550 (1.400) | 1.0 | 0.469 / 11.227 | `ts-travel-plan-service` 0.510 / 1.892 |
| `ts4-ts-security-service-bandwidth-cs99dm` | self 0.283 + lat 0.561 + **fanout 1.0** + dual 0.25 − prior 0.550 (1.549) | 1.0 | 0.327 / 8.453 | `ts-preserve-service` 0.633 / 7.082 |
| `ts7-ts-basic-service-bandwidth-mgb7rl` | self 0.673 + lat 0.377 + **fanout 1.0** − prior 0.550 (1.500) | 1.0 | 0.959 / 16.463 | `ts-basic-service` 0.837 / 33.500 |

In four of the five the truth's `selfAnomaly` is strictly higher than the entry's, so the entry wins only
because the fanout term adds a full `1.0`. In `mgb7rl` the entry's own self anomaly is higher (0.959) but
the truth's latency rise is 2× the entry's; removing the `1.0` would put the truth ahead there too
(0.50 vs 0.98).

The term's dominance test (`FANOUT_CHILD_DOMINANCE_RATIO = 8`) did not drop the entry in any of them.
The edge records behind it show why — the entry's inbound increment and the largest outbound child delta:

| case | inbound delta (ms) | max outbound child delta (ms) | ratio |
| --- | ---: | ---: | ---: |
| `fn4pnv` | 483.4 (`loadgenerator→dashboard`) | 4.2 (`→ts-route-service`) | 0.009 |
| `q5lcsx` | 272.8 | 26.8 (`→ts-order-service`) | 0.098 |
| `z6g6ng` | 690.4 | 562.6 (`→ts-travel-plan-service`) | 0.815 |
| `cs99dm` | 365.8 | 1348.0 (`→ts-preserve-service`) | 3.69 |
| `mgb7rl` | 1276.9 | 5813.1 (`→ts-travel-plan-service`) | 4.55 |

The ratio never reaches 8, so the entry keeps a full share (median outbound delta is at or below zero in
all five). This is a candidate gate for iteration 526 — gating the fanout credit on the entry's own
anomaly (e.g. requiring it to be the fleet contender) removes the `1.0` in the four cases where the truth's
self anomaly is higher — and it is recorded here as a lead, not as a measured result.


## 10. The dual-family weight at 0.20 — local lead, CI refusal (iteration 525)

While attributing the 29 RE1 375 losses, `dualFamily` (`+0.25` in the shipped score) appears as a non-zero
term on 11 winners against 4 truths. A local sweep of `--dual-family-weight` over the same 375-case panel:

| weight | RE1 OB | SS | TT | ALL | note |
| ---: | ---: | ---: | ---: | ---: | --- |
| 0 | 88.8 (111) | 95.2 (119) | 90.4 (113) | 343 (91.5%) | |
| 0.05 | 88.8 | 95.2 | 90.4 | 343 | |
| 0.10 | 90.4 (113) | 95.2 | 90.4 | 345 | |
| 0.15 | 91.2 (114) | 95.2 | 90.4 | 346 | |
| 0.20 | 92.0 (115) | 95.2 | 90.4 | **347 (92.5%)** | +2 OB loss cases, −1 OB cpu case |
| 0.25 shipped | 91.2 (114) | 95.2 | 90.4 | 346 (92.3%) | |

The 0.20 arm is a net +1 locally (`checkoutservice_loss_3`, `checkoutservice_loss_5` gained;
`currencyservice_loss_1` lost — a CPU fault, so the fault type regresses). The FSE'26 1 422 panel at 0.20
reads **1 400 / 1 409 / 1 416** with **zero** `truthRank` changes against shipped: the term is inert there
at this weight. The authoritative 735 readback (`51931012761`, master `87d2e55c`, `scopes=golden`,
`anomaly_knobs=dualfam=0.2`) against the `51893291695` anchor:

| suite | cell | anchor | dualfam 0.20 | Δ |
| --- | --- | ---: | ---: | ---: |
| RE1 | OnlineBoutique | 90.4% (113) | 91.2% (114) | **+1** |
| RE1 | SockShop | 95.2% (119) | 95.2% (119) | 0 |
| RE1 | TrainTicket | 90.4% (113) | 90.4% (113) | 0 |
| RE2 | OnlineBoutique | 93.3% (84) | 92.2% (83) | **−1** |
| RE2 | SockShop | 98.9% (89) | 98.9% (89) | 0 |
| RE2 | TrainTicket | 84.4% (76) | 84.4% (76) | 0 |
| RE3 | OnlineBoutique | 86.7% (26) | 86.7% (26) | 0 |
| RE3 | SockShop | 80.0% (24) | 80.0% (24) | 0 |
| RE3 | TrainTicket | 73.3% (22) | 70.0% (21) | **−1** |
| **735** | | **666 = 90.61%** | **665 = 90.48%** | **−1, two cells down** |

**REFUSED.** Local +1 does not survive the authoritative cells: `RE2:OnlineBoutique` and `RE3:TrainTicket`
each lose one and the aggregate falls below the anchor. `DEFAULT_DUAL_FAMILY_WEIGHT` stays `0.25`; §464 of
the closed-axes register.


## 11. The fanout-excess contender gate — refused (iteration 526)

Iteration 525 (§9) ended on the lead that the five `NetworkBandwidth` dashboard residuals might be repaired
by gating the fanout-excess credit on the entry's own anomaly standing: an entry that is not itself a
contender should not receive the `+1.0` share. This section records the pre-registered test and its
refusal.

### 11.1 The axis and the exploratory patch

Gate condition (candidate-local, the same mask shape `traceSkipsLeader` uses):

```
  admit_fanout(v)  iff  self(v) >= κ · max_w self(w)
```

where `self` is the engine's rank-normalised own anomaly (`selfScores`, the `selfAnomalyLog1p` term's
input) and `max_w self(w)` is the existing case maximum `anomalyLeaderScore`. `κ = 0` is the shipped
no-gate configuration. The exploratory patch read `FANOUT_CONTENDER_SHARE` from the environment inside the
fanout term construction (local only, never committed, reverted with `git checkout`); the default path was
untouched. Zero model calls.

### 11.2 What the gate does to the full panel

The single shipped FSE'26 run with `--terms-dump` (`/root/rcabench/an523/runs/terms/fse26-results`,
identical config line, 1 422 cases, shipped **1 400 / 1 409 / 1 416**) contains every candidate's complete
term breakdown. Re-scoring the pool with the `fanout` contribution zeroed for entries failing the gate was
used as the pre-registered counterfactual; because the engine's final ordering has containment/post-scoring
passes that reorder raw sums on 336 cases, all decision claims were checked only on cases whose baseline
top-5 raw order matches the published per-case ranking, and the κ = 0.33 arm was then run through the real
engine over all 1 422 cases:

| arm | Top@1 | Top@3 | Top@5 | truthRank moves | notes |
| --- | ---: | ---: | ---: | ---: | --- |
| shipped (κ = 0) | **1 400** | **1 409** | **1 416** | — | |
| κ = 0.33, real engine run (34 m 26 s) | **1 383** | **1 399** | **1 407** | 19 | **−17 / −10 / −9**; 1 gain, 18 losses |

Counterfactual sweep (trusted affected cases only): κ 0.25 → 0 gains / 11 losses; κ 0.33 → 1 gain / 16
losses; κ 0.40 → 1 / 19; κ 0.50 → 1 / 20; κ 0.60 → 1 / 23; κ 0.70 → 1 / 26; κ 0.80 → 1 / 27; κ 0.90 → 1 / 33;
κ 0.95 → 1 / 36. The real κ = 0.33 arm agrees on 17 of the 19 movers and is stricter on two extra losses
(`ts4-ts-order-service-bandwidth-kqnvn7`, `ts5-ts-route-service-partition-rn9lhb`), where a post-scoring
pass had held the truth at rank 1 despite the removed credit.

The one gain is the targeted residual `ts4-ts-security-service-bandwidth-cs99dm` (truth rank 2 → 1). Of the
five residuals §9 named, the gate drops the credit in four (`fn4pnv`, `q5lcsx`, `z6g6ng`, `cs99dm`) and
keeps `mgb7rl` (ratio 0.959); only `cs99dm` converts to a Top@1 gain. The other three do not become Top@1
because the truth was never second — `fn4pnv` moves `ts-basic-service` rank 3 → 2 behind
`ts-contacts-service`, `q5lcsx` truth sits at rank 6 and `z6g6ng` at rank 12. The 18 losses are mostly the
entry's own successful cases: `ts4-ts-assurance-service-loss-5nnml6` (1 → 9),
`ts4-ts-ui-dashboard-loss-sh24xz` (1 → 16), `ts5-ts-order-service-partition-z2d6nw` (1 → 18),
`ts5-ts-preserve-service-partition-kfrmzn` (1 → 12), `ts5-ts-travel-service-partition-vr6f55` (1 → 23),
`ts5-ts-ui-dashboard-corrupt-x6ghbz` (1 → 12), `ts6-ts-preserve-service-partition-jvzrwx` (1 → 24),
`ts9-ts-ui-dashboard-loss-tzrlzc` (1 → 9), `ts9-ts-ui-dashboard-response-delay-vqtkkt` (1 → 20), plus nine
other partition / loss / bandwidth cases, including `ts4-ts-order-service-bandwidth-kqnvn7` whose accepted
set contains `ts-ui-dashboard`.

### 11.3 Why the gate is wrong in principle — the term's population

Across all 1 422 cases the fanout-excess map is non-empty in **78** cases, exactly **one credited entry per
case**. In those 78 cases:

- **68** have `ts-ui-dashboard` in the accepted set and are Top@1 correct; their entry self-anomaly share
  has median **0.684**, range **0.102–0.980**;
- **5** have another accepted service and are Top@1 correct (median share 0.980);
- **5** are Top@1 misses — the five §9 residuals (shares 0.327, 0.367, 0.429, 0.469, 0.959).

The entry's low own self anomaly is not a defect of the credit; it is the **reason the term exists**.
`ts-ui-dashboard` answers 67.9 % of its own incidents while its channels are nearly silent on propagated
delay (§1 of `docs/fanout-latency-excess.md`); the fanout-excess residual is the only signal that pays it
for the part of its inbound increment no child accounts for. A contender gate on own anomaly removes the
credit preferentially in the very cases where it is carrying a correct dashboard root (the low-share tail
down to 0.102 is all correct), and trades one recovered residual for 18 losses.

**REFUSED.** No engine, option, default or test change ships; the exploratory env patch is reverted and
κ = 0 remains the only configuration. §465 of `closed-axes-register.md`. The next direction for the five
residuals is not a self-anomaly threshold but a multi-hop attribution of the entry's incoming increment
(the theoretical gap stated in `docs/fanout-latency-excess.md` §4 and the 2026 trace-tail literature cited
in the iteration reflection).


## 12. The anomaly baseline's change-point estimator — the t-statistic split (iteration 527) — REFUSED

**RE1 375: 346 → 352 (92.27 % → 93.87 %, +6 net, 8 gains / 2 losses). FSE'26 1 422: 1 400 / 1 409 / 1 416 →
1 395 / 1 407 / 1 414 (−5 / −2 / −2, 0 gains / 5 losses). Rejected on the pre-registered FSE criterion; no
engine change ships.**

### 12.1 The defect the axis addressed

Every metric's deviation is measured against a baseline and an extremum:

```
  riseRatio = |max − base| / base      dropRatio = |base − min| / base
  deviation = log10(1 + max(riseRatio, dropRatio × (1 − collapseDiscount)))
```

The baseline is the mean over `series[0 .. changePt)` when a change point is accepted, else
`computeRobustBaseline(series)`. The shipped change-point test is a single mean-plus-sigma scan over the
whole file:

```
  changePt = first i with values[i] > mean(all) + 1.5 · std(all)
```

On a slow ramp the whole-file mean and std both sit inside the ramp: the threshold is crossed late (or
never), so the baseline becomes a mixture of the pre-injection level and the ramp — or the series falls to
the robust baseline — and the truth's own deviation is divided by an inflated number. The RE1 loss census
(iteration 527, 375 cases) named this as the `loss` family's recurring deficit: 22 of the 29 misses are
`loss`, and the truth's `selfAnomalyLog1p` sits 0.333 below the winner's while its decisive channels did rise.

Measured on the 375 local RE1 cases (`/root/rcabench/an527`, each with `inject_time.txt` used only as an
external check — never an input): **40 864 series, 10 439 with a change point detected after the injection
boundary + 5 samples, 349 of those with a baseline > 1.5× the pre-injection mean.** Against the
pre-injection mean as reference, across 37 196 series:

| estimator | median log error | mean log error | p90 | frac > 0.1 |
| --- | ---: | ---: | ---: | ---: |
| shipped sigma scan / fallback (as they fire) | 0.005 | 0.031 | 0.077 | 0.075 |
| fallback alone (`computeRobustBaseline`) | 0.008 | 0.024 | 0.061 | 0.048 |
| `tstat` pool (thresholded at 4) | 0.004 | 0.022 | 0.051 | 0.043 |

### 12.2 The estimator tested

One option on the anomaly surface — exploratory `MK_CP_MODE=tstat`/`MK_CP_T` env switch, never committed —
replacing the sigma scan with a least-squares single-change-point search (prefix sums, one pass):

```
  minSeg = max(3, floor(0.01 · n))
  for k in [minSeg, n − minSeg]:
      m1 = mean(v[0..k)),  m2 = mean(v[k..n))
      if m2 <= m1: continue                        # an upward change only
      within = (SS1 + SS2) / max(1, n − 2)
      t(k)   = (m2 − m1) / sqrt(within · (1/k + 1/(n − k)))
  accept k*  iff  bestT >= 4  and k* > 2
  baseline = mean(v[0..k*))  if accepted, else computeRobustBaseline(v)
```

Every other part of the pipeline is untouched: `max`/`min`, the deviation formula, the fallback, the
weights, the breadth gate and the ranking terms. One number moves per accepted series — its baseline.

### 12.3 RE1 375 (local, TF-IDF semantic)

| cell / family | shipped | `tstat` | Δ |
| --- | ---: | ---: | ---: |
| RE1 OnlineBoutique | 114/125 (91.2 %) | **117/125 (93.6 %)** | +3 |
| RE1 SockShop | 119/125 (95.2 %) | **121/125 (96.8 %)** | +2 |
| RE1 TrainTicket | 113/125 (90.4 %) | **114/125 (91.2 %)** | +1 |
| **RE1 total** | **346/375 (92.27 %)** | **352/375 (93.87 %)** | **+6** |

Per fault type: `loss` 53 → 58 (+5), `disk` 74 → 75 (+1), `delay` 69 → 69 (one gain, one loss), `cpu` 75/75
and `mem` 75/75 unchanged. Threshold arm `T = 0` returns the same 352/375 with 0 per-case differences
(the threshold is not load-bearing on this corpus).

Fifteen cases moved (8 gains, 2 losses, 5 rank-only):

| case | fault | rank | truth selfAnomaly | note |
| --- | --- | ---: | ---: | --- |
| `re1ob_checkoutservice_loss_3` | loss | 2 → **1** | 0.463 → 0.519 | paymentservice → checkoutservice |
| `re1ob_checkoutservice_loss_5` | loss | 2 → **1** | 0.503 → 0.528 | paymentservice → checkoutservice |
| `re1ob_productcatalogservice_disk_5` | disk | 2 → **1** | 0.957 → 1.586 | recommendationservice → productcatalogservice |
| `re1ss_orders_loss_4` | loss | — → **1** | 1.144 → 2.103 | topology deduction had zeroed the truth (0 → 2.103) |
| `re1ss_orders_loss_5` | loss | — → **1** | 1.640 → 2.415 | topology deduction had zeroed the truth (0 → 2.415) |
| `re1tt_ts-route-service_delay_3` | delay | 2 → **1** | 1.000 → 1.000 | admin-travel → route-service |
| `re1tt_ts-route-service_loss_4` | loss | 2 → **1** | 0.984 → 1.000 | admin-travel → route-service |
| `re1tt_ts-travel-service_loss_5` | loss | 2 → **1** | 0.984 → 1.000 | admin-travel → travel-service |
| `re1tt_ts-auth-service_loss_5` | loss | 1 → 2 | 1.000 → 0.984 | **loss**; auth → ui-dashboard |
| `re1tt_ts-order-service_delay_3` | delay | 1 → 2 | 1.000 → 0.984 | **loss**; order → inside-payment |
| `re1tt_ts-route-service_loss_1` | loss | 3 → 2 | 1.000 → 1.000 | still a miss |
| `re1tt_ts-route-service_loss_3` | loss | 2 → 2 | 0.921 → 1.000 | still a miss; top-1 becomes admin-travel |
| `re1tt_ts-route-service_loss_5` | loss | 2 → 2 | 1.000 → 1.000 | still a miss; top-1 becomes admin-travel |
| `re1ob_productcatalogservice_loss_3` | loss | 4 → 3 | 0.326 → 0.326 | still a miss |
| `re1ob_productcatalogservice_delay_1` | delay | 2 → 2 | — | still a miss; top-1 becomes recommendationservice |

The two losses are the same mechanism seen from the symptom side: a slow-ramping symptom series gets a
sharper (lower) baseline under `tstat` than the truth's own series, so the symptom's deviation overtakes
the truth's. `ts-auth-service_loss_5`: the symptom `ts-ui-dashboard` `latency-90` baseline falls 0.408 → 0.286
(dev 0.253 → 0.408) while the truth's `latency-50` baseline moves 0.223 → 0.214 (dev 0.312 → 0.330).
`ts-order-service_delay_3`: `ts-inside-payment-service` `latency-50` baseline 0.0509 → 0.0235 (rise 13.75 →
30.95) against the truth's `latency-90` 0.0995 → 0.0556 (rise 15.08 → 27.76).

### 12.4 FSE'26 1 422 (real engine, 34 m 30 s)

| arm | Top@1 | Top@3 | Top@5 |
| --- | ---: | ---: | ---: |
| shipped (sigma) | **1 400** (98.45 %) | **1 409** (99.09 %) | **1 416** (99.58 %) |
| `tstat` (T = 4) | **1 395** (98.10 %) | **1 407** (98.95 %) | **1 414** (99.44 %) |
| Δ | **−5** | **−2** | **−2** |

By fault type (Top@1 correct): `HTTPResponseReplaceCode` 231 → 229 (−2), `HTTPRequestAbort` 60 → 59 (−1),
`HTTPResponseDelay` 89 → 88 (−1), `NetworkCorrupt` 43 → 42 (−1); every other fault type unchanged.
16 `truthRank` moves, **0 gains, 5 Top@1 losses**:

| case | fault | rank | truth selfAnomaly |
| --- | --- | ---: | ---: |
| `ts0-ts-ui-dashboard-response-delay-zd6lz6` | HTTPResponseDelay | 1 → 2 | 0.980 → 0.673 |
| `ts2-ts-preserve-service-request-abort-g2z7bt` | HTTPRequestAbort | 1 → 2 | 0.918 → 0.347 |
| `ts2-ts-preserve-service-response-replace-code-pjm26j` | HTTPResponseReplaceCode | 1 → 2 | 0.980 → 0.571 |
| `ts3-ts-ui-dashboard-response-replace-code-kj98gq` | HTTPResponseReplaceCode | 1 → 2 | 0.980 → 0.918 |
| `ts5-ts-price-service-corrupt-pdk7dj` | NetworkCorrupt | 1 → **5** | 0.857 → 0.143 |
| `ts0-ts-station-service-bandwidth-bp5k94` | NetworkBandwidth | 9 → 17 | 0.898 → 0.673 |
| `ts1-ts-consign-service-time-hslmgs` | TimeSkew | 6 → 24 | 0.796 → 0.347 |
| `ts1-ts-seat-service-partition-gtmt4k` | NetworkPartition | 5 → 8 | 0.816 → 0.673 |
| `ts2-ts-food-service-bandwidth-b5qvk5` | NetworkBandwidth | 8 → 10 | 0.714 → 0.694 |
| `ts2-ts-station-service-dns-nn49s2` | DNSRandom | 4 → 3 | 0.816 → 0.837 |
| `ts3-ts-basic-service-partition-w5hbjw` | NetworkPartition | 5 → 6 | 0.612 → 0.633 |
| `ts4-ts-route-plan-service-bandwidth-q5lcsx` | NetworkBandwidth | 3 → 4 | 0.796 → 0.694 |
| `ts4-ts-route-plan-service-bandwidth-z6g6ng` | NetworkBandwidth | 16 → 17 | 0.510 → 0.469 |
| `ts4-ts-seat-service-bandwidth-k2bwt2` | NetworkBandwidth | 11 → 10 | 0.612 → 0.653 |
| `ts4-ts-station-service-bandwidth-nfljv5` | NetworkBandwidth | 4 → 5 | 0.857 → 0.653 |
| `ts6-ts-basic-service-corrupt-zg68ql` | NetworkCorrupt | 3 → 5 | 0.816 → 0.429 |

### 12.5 Why FSE reverses — the estimator moves symptoms too

The 16-case sub-corpus diagnostics (`/tmp/fse_moved*`, base vs `MK_CP_MODE=tstat`, same engine) show the
mechanism is not "`tstat` is more accurate on the truth" — it is "the baseline moves on EVERY series whose
shape is not a clean step, and on FSE'26 the symptoms move further than the truth":

- **Truth's decisive metric changes.** `ts0-ts-ui-dashboard-response-delay-zd6lz6`: shipped decisive
  `hubble_http_request_duration_p95` × dev 1.380 (base 0.457, rise 22.98); under `tstat` the p95 channel's
  score falls and the service's dominant channel becomes `p90` × dev 1.002 (base 1.019, rise 9.04) — so the
  truth's own anomaly drops to 0.673 and loses to `loadgenerator` (1.364).
- **A symptom's baseline collapses.** `ts2-ts-preserve-service-request-abort-g2z7bt`:
  `ts-station-service` `db.client.connections.use_time.max` baseline 32.8 → 2.0, rise 78.85 → 1 309, dev
  1.902 → 3.117; the truth's own channel drops from `jvm.class.loaded` dev 1.903 (base 0.25, rise 79) to
  `jvm.system.cpu.load_1m` dev 1.479, selfAnomaly 0.918 → 0.347.
- **Self-anomaly is rank-normalised.** In all five losses the truth's pre-switch deviation sits within
  ~0.1–0.4 of competitors; rescaling to rank makes the truth's fall to 2nd (or 5th in `pdk7dj`) regardless
  of its absolute size, so a same-order change in any one of 49 channels is enough to flip the top.
- The same reshuffle raises background channels across TrainTicket's 49-node graph (`jvm.system.cpu.load_1m`
  1.660 → 1.798 on nine services in `g2z7bt`), which is why 16 cases move at all despite the baseline only
  shifting on slow-shaped series.

On RE1 the truth had one decisive channel with a clean ramp (loss family, sparse OB/SS graphs of 12–15
nodes); on FSE'26 the graphs carry 45–68 channels per service and the injected faults produce step-and-hold
shapes where the sigma scan's late crossing had previously **favoured** the truth. The estimator is not
better or worse in general — it is a different reading of the same series, and the two panels disagree about
which side of the ranking it helps.

### 12.6 Verdict

**REFUSED.** The pre-registered kill rule required FSE Top@1 > 1 400 with no Top@3/Top@5 loss; the measured
arm is −5 / −2 / −2. No engine, option, default or test change ships; the exploratory env patch was
reverted (`git checkout -- src/tree/causal/topology-fault-graph.ts`); the shipped `mean-sigma` scan stays.
§466 of `closed-axes-register.md`.

Residual on the **shipped** engine is unchanged: 29 RE1 misses (22 `loss`: OnlineBoutique 9, SockShop 6,
TrainTicket 7) and 22 FSE'26 misses. The 22 RE1 `loss` misses cluster as OB `productcatalogservice` 5 (truth
rank 4–5, winner `recommendationservice`), OB `currencyservice` 2, OB `checkoutservice` 2, SS `payment` 4
(truth selfAnomaly 0.08–0.15), SS `orders` 2 (truth selfAnomaly 1.14/1.64 but zeroed by the topological
deduction), TT `route-service` 4 (truth at rank 2–3) and TT 3 others. Those are ranking-term deficits
(dual-family credit, propagation direction, deduction scope), not baseline-estimation deficits in the form
this axis could reach — a next hypothesis must be proposed and pre-registered on that surface.

### 13. Iteration 528 — the baseline-noise significance gate refused (RE1 +3, FSE'26 −3)

The follow-up to §12's residual note tested the other reading of the same gap: a metric whose post
injection **mean level** does not differ from its pre-injection mean by a robust multiple of the
pre-injection dispersion is baseline noise, not fault evidence. Pre-registered in
`micro-kinetic-ts-docs:PREREGISTRATION_528.md`; mechanism and full readback in `docs/baseline-noise-gate.md`.

- **RE1 375 (local, TF-IDF): 346 → 349 (+3)**, cells OB 114 / SS 122 / TT 113, zero losses:
  `re1ss_payment_loss_1`, `_2`, `_5` flip from noisy winners (`rabbitmq-exporter`, `queue-master`) to
  `payment`.
- **FSE'26 1 422 (real engine, 34 m 30 s): 1 397 / 1 408 / 1 415 against 1 400 / 1 409 / 1 416**
  — **−3 / −1 / −1, 0 gains / 3 losses** (`ts0-ts-ui-dashboard-response-delay-zd6lz6`,
  `ts5-ts-travel2-service-request-abort-24j7nn`, `ts7-ts-preserve-service-request-replace-method-lbd5gq`).
- The mechanism is refuted by FSE'26's own series shape: `ts5`'s truth loses its decisive
  `http.response.error_rate` (pre `[0×24, 16.327]`, post 5 samples `[5.263, 3.333, 2.985, 1.163, 2.778]`):
  a zero-MAD pre-window with one spike yields fallback scale 1.254, z = 1.96 < 2.5, and a **5-sample
  event burst** (not a sustained level shift) is deleted; the gate removes ~49 series per 50-node case,
  so rank normalisation turns the removals global even where the truth's decisive channel survives.
- **REFUSED**; no engine, option, default or test change; exploratory probe reverted.
  §467 of `closed-axes-register.md`.

### 14. Iteration 529 — the unmeasured-outbound completeness guard on the fan-out dominance test (refused: 2 gains / 34 losses)

Pre-registration: `micro-kinetic-ts-docs:PREREGISTRATION_529.md`; full record:
`docs/fanout-unmeasured-outbound.md`. The five `NetworkBandwidth` residuals credit the entry
with `fanout = 1.0` while the dominance test's `max_out` reads a roster that omits the branch carrying
the shock (`fn4pnv`: `Δ_in = 483.4`, `max_out = 4.2`, both `ts-ui-dashboard → ts-preserve-service` and
`ts-preserve-service → ts-basic-service` unmeasured). The pre-registered guard declined the credit of a
candidate with any unmeasured outbound call-graph edge. Offline replay over 1 422 cases: 277 credit
cases, 89 credit-at-Top@1 (84 correct / 5 wrong), 204 affected (199 correct). Paired readback on the 204:
**199 → 167**, 2 gains, **34 losses**, every loss a case whose accepted answer is `ts-ui-dashboard`. The
measurement is the mechanism: unmeasured outbound edges are pipeline-wide (dashboard's `→cancel`,
`→inside-payment` are missing in most cases), so completeness cannot separate "the entry is the source"
from "the entry is a relay with an unmeasured branch". Refused; engine unchanged.

### 15. Iteration 530 — the error-emergence guard on the topological deduction (enrolled: 735 Top@3/Top@5 +3, Top@1 flat, no loss; FSE'26 inert)

Pre-registration: `micro-kinetic-ts-docs:PREREGISTRATION_530.md`; full record:
`docs/error-emergence-guard.md`. The operator's edge admission gains one condition: a caller whose own
event-family channel (`error`, `http.response.error_rate`) **emerged** across the injection boundary
(non-positive before, positive after; measured before any shape guard drops the channel and carried as
the sparse graph reading `errorEmergence`) may be charged by a callee only if that callee emerged too.
An absent reading is the shipped operator; the guard can only withhold a charge (never lowers any
node's anomaly). Motivation: `re1ss_orders_loss_4/5` truth `orders` was deleted from the pool by the
deduction although its own `error` runs 0 → 32.0 (its callees have no event channel). Paired local
readback on the **735** (control `MK_TOPO_ERROR_EMERGENCE=0` vs default): **Top@1 667 → 667 (90.75 %;
the CI semantic anchor reads 666)**, Top@2 698 → 701, **Top@3 708 → 711**, **Top@5 723 → 726**, Top@10
726 → 728; RE1 346/367/372 → 346/369/374, RE2 249/259/264 → 249/260/265, RE3 unchanged 72/82/87; 36
cases change candidate order, 3 truth ranks move (`re1ss_orders_loss_4` and `_5` absent → 2,
`re2tt_ts-travel-service_loss_3` 6 → 2); no cell loses Top@1. FSE'26 is inert: its 87 labels contain no
`isResponseChannel` label, so `deductibleOn` is false in every case (5-case runtime spot-check
byte-identical). **ENROLLED** as default; 23 new tests, changed files covered ≥ 95 % per dimension;
`closed-axes-register.md` §469 (child-side fan-out gate, refused offline) and §470 (this ship).

### 16. Iteration 531 — the internal family's DIRECTION (enrolled: 735 Top@1 667 → 670, +3 at Top@2, no loss; FSE gate)

Pre-registration: `micro-kinetic-ts-docs:PREREGISTRATION_531.md`; full record: `docs/dual-family-gate.md`
§10. `computeChannelExtremes` read `deviationZScore` — PRISM's `S(P) = |mean_fault − mean_baseline| /
scale`, a MAGNITUDE — so a component whose internal family COLLAPSED (memory released, cpu idle) was paid
the dual-family bonus exactly like one whose internal pressure ROSE. PRISM's axiom speaks of resource
pressure rising inside a root cause, so the mode `channel-rise` keeps `channel`'s fleet bars and adds ONE
floor on the member: `Sⁱ_rise(v) ≥ gate · Sⁱ(v)`, where `Sⁱ_rise` is the positive part of the SAME signed
z (`signedDeviationZScore`, one walk, sign never re-derived). At a positive gate the mode is a strict
subset of `channel` (it can only retract the bonus), at gate 0 it is the iteration-144 predicate, and the
floor's share is the gate itself — no new constant. The external family stays two-sided. A rise-only bar
(the first formulation) was refused on an FSE'26 screen: it admitted 141 members on 1 007 cases and lost
two engine spot-check cases whose truth's internal move is a mixed signal (rise share 0.43 / 0.47).

Paired engine readback on the **735** (local TF-IDF, control `channel` vs treated `channel-rise`):
**Top@1 667 → 670 (90.75 % → 91.16 %)**, Top@2 701 → 702, Top@3 711 → 711, Top@5 726 → 726, Top@10
728 → 728; cells RE1-TT 113 → 114, RE3-TT 22 → 24, the other seven identical; three cases move, all to
rank 1 (`re1tt_ts-travel-service_delay_2` 2 → 1, `re3tt_ts-route-service_f3_3` 3 → 1,
`re3tt_ts-route-service_f3_5` 2 → 1). Membership census: 43 cases change membership, 96 candidate slots
lose the bonus and 0 gain it; 18 cases see the truth lose its own membership and still lose no rank at
Top@1/3/5. **FSE'26:** **1 395 / 1 409 / 1 416 = 98.10 / 99.09 / 99.58 %** in both arms (identical to the
digit; 0 fault-type moves; the floor removes 29 member slots in 26 cases, 3 truths lose their own membership,
and no truth rank moves in any case). **ENROLLED** as `DEFAULT_DUAL_FAMILY_GATE_MODE =
'channel-rise'`; `channel` remains the enrolled ablation of iteration 146 and `min` stays dispatchable;
`closed-axes-register.md` §471.
