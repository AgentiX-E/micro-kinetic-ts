/**
 * Topology-Preserving Fault Graph Builder — builds fault propagation graphs
 * that preserve the original service topology edges from YAML/trace configs,
 * using real Pearson cross-service anomaly correlation for edge weights.
 *
 * ## Motivation
 *
 * The existing `buildChronologicalPropagationTree()` in TreePruner discards
 * all YAML topology edges and replaces them with a generic star-tree based
 * on anomaly onset times. This loses the actual service dependency structure
 * that is essential for accurate root cause localization.
 *
 * ## Architecture
 *
 * 1. **Preserve topology edges** — Use the call graph's edges as-is (from
 *    YAML configs + semantic enhancement). No synthetic edge replacement.
 *
 * 2. **Pearson cross-service correlation** — For each topology edge (A→B),
 *    compute the Pearson correlation coefficient between A's metric time-series
 *    and B's metric time-series. High correlation → high propagation weight.
 *
 * 3. **Multi-metric aggregation** — Each service has multiple metrics (cpu, mem,
 *    disk, latency, etc.). The edge weight is the maximum Pearson coefficient
 *    across all metric pairs from source to target.
 *
 * 4. **Temporal causality bonus** — If the source's anomaly appears BEFORE
 *    the target's anomaly (onset time ordering), the edge weight gets a temporal
 *    causality bonus of +0.15 (clamped to [0, 1]).
 *
 * 5. **Degraded signal handling** — When metrics have <2 data points or all-zero
 *    values, use anomaly score similarity as fallback instead of crashing.
 *
 * ## Deng Yu Kinetic Theory Mapping
 *
 * The topology-preserving approach maps directly to Deng Yu's physical framework:
 * - Edge (A→B) → kinetic collision channel between A and B
 * - Pearson correlation → collision cross-section magnitude
 * - Temporal onset ordering → causality direction (which particle emitted first)
 * - Multi-metric aggregation → multi-channel coupling in BBGKY hierarchy
 *
 * @module causal/topology-fault-graph
 */

import type {
  AnomalyNormalization,
  CallEdge,
  MetricDiagnostic,
  MetricDiagnosticOutcome,
  MetricScoreBreakdown,
  ServiceCallGraph,
  ServiceId,
  TimeSeries,
} from '../../core/index.js';
import { invariantFinite, invariantRange, StatisticalAnalyzer } from '../../core/index.js';

import type { BOCPDConfig } from '../../kinetic/signals/bocpd-detector.js';

import { computePropagationVelocity } from './propagation-velocity.js';

/**
 * Configuration for the topology-preserving fault graph builder.
 */
export interface TopologyFaultGraphConfig {
  /** Minimum number of data points required for correlation. Default: 3. */
  readonly minDataPoints: number;
  /**
   * Whether to log the raw anomaly-score distribution once for large graphs.
   *
   * This diagnostic used to read `process.env.BENCHMARK_ANOMALY_DIAG` from inside the scoring path — an
   * ambient host read inside the function whose determinism the scoring contract promises. It is now an
   * explicit input: {@link DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG} sets it `false`, the caller that wants the
   * diagnostic sets it `true`, and the score never reads it.
   */
  readonly anomalyDiagnostics: boolean;
  /** Temporal causality bonus: added when source anomaly precedes target. Default: 0.15. */
  readonly temporalBonus: number;
  /** Default edge weight when correlation cannot be computed. Default: 0.05. */
  readonly defaultWeight: number;
  /** Whether to apply temporal causality analysis. Default: true. */
  readonly useTemporalCausality: boolean;
  /**
   * Baseline estimation strategy when change-point detection fails.
   *
   * - `auto`: detect metric distribution shape and select best strategy (default)
   * - `q25`: lower-quartile mean — best for bimodal data (clear pre-spike
   *   baseline + sharp 3-10× spike).  +12% on OnlineBoutique RE1.
   * - `sliding-window`: sliding-window minimum — best for continuous data
   *   (gradual ramps, smooth trends).  +21.6% on SockShop RE1.
   *
   * Auto-detection: counts values > 0.8×max.  If 30–70% of points are
   * in the spike (spike-dominated, typical of stress-ng benchmarks like
   * OnlineBoutique), selects q25.  Otherwise selects sliding-window.
   */
  readonly baselineStrategy: 'auto' | 'q25' | 'sliding-window';
  /**
   * Which WINDOW the deviation is measured between. `whole-file` (default) uses one baseline and one
   * excursion from every sample; `pre-injection` splits the series at `injectTimeMs` and measures the
   * post-injection excursion against the pre-injection level.
   *
   * **The defect `pre-injection` addresses, and why it is a WINDOW rather than a lever.** `whole-file`
   * answers one question — "what is the largest excursion anywhere in this file, relative to a level
   * somewhere in it?" — and on a series that opens with a container WARM-UP plateau both halves of that
   * question are answered by the warm-up. SockShop's `carts` runs at 30% cpu for its first minute and then
   * at 3.5%; the crash-victim branch of {@link computeRobustBaseline} reads the first five samples as the
   * pre-crash level, so the baseline becomes 30 and the genuine post-injection excursion (3.5 → 15) is
   * divided by 30 and disappears. `whole-file` also takes `max` over the whole file, so the warm-up's 30
   * is that maximum and `riseRatio` is `|30 − 30| / 30 ≈ 0`. Both halves of the measurement are the
   * warm-up, and the service they belong to is the one that was faulted.
   *
   * With `injectTimeMs` known, the two windows are the definition rather than an inference: the level the
   * service held BEFORE the fault, and the excursion it made AFTER it. The pre-injection level is the
   * segment's MEDIAN — a level, not an extreme — which is also why the low-quantile bias of
   * {@link baselineStrategy} is not carried over: that bias compensates for not knowing which samples are
   * pre-fault, and `pre-injection` knows.
   *
   * Falls back to `whole-file` wherever the boundary cannot be placed: `injectTimeMs <= 0` (unknown), no
   * sample at or after it, or either side shorter than `max(3, ⌈n/10⌉)` — the same tenth-of-the-series
   * floor the zero-baseline and transient guards use. The fallback is stated rather than tolerated, because
   * an estimator that silently halves the series is a different estimator wearing this one's name.
   */
  readonly baselineAnchor: BaselineAnchor;
  /**
   * Correlation method for cross-service propagation weight.
   *
   * - `spearman`: rank-based, robust to non-linear relationships (default)
   * - `pearson`: linear, original method (fallback when Spearman unavailable)
   *
   * Spearman rank correlation is preferred because microservice metrics
   * often exhibit monotonic but non-linear co-variation — a CPU fault
   * may cause a logarithmic latency increase, which Spearman detects
   * while Pearson may miss.
   */
  readonly correlationMethod: 'pearson' | 'spearman';
  /**
   * Whether to use adaptive decay parameters based on topology size.
   *
   * When enabled, decayAlpha is chosen automatically:
   *   | Services | decayAlpha | Rationale                         |
   *   | < 20     | 0.90       | Shallow tree — need deep signal   |
   *   | 20–49    | 0.85       | Balanced                          |
   *   | 50+      | 0.75       | Deep tree — prevent dilution      |
   *
   * Default: true.
   */
  readonly adaptiveDecay: boolean;
  /**
   * Whether to use BOCPD/MAD-based propagation velocity as a secondary
   * weight computation method when correlation is unavailable.
   * Default: true.
   */
  readonly usePropagationVelocity: boolean;
  /**
   * Propagation velocity model configuration.
   * Used when usePropagationVelocity=true and Pearson correlation
   * cannot be computed (e.g., insufficient or constant data).
   */
  readonly propagationVelocity?: {
    /** Whether to use BOCPD for onset detection (default: false, MAD-based). */
    readonly useBOCPD?: boolean;
    /** Expected direct-call latency in time-index units. Default: 1.0. */
    readonly expectedDirectLatency?: number;
    /**
     * BOCPD onset-detection tuning. Only consulted when `useBOCPD` is true.
     *
     * The default BOCPD config (`hazardRate: 1/250`) is deliberately
     * conservative — tuned for ~250-observation segments — so it never fires
     * on the short (≤100-point) series a fault graph sees. Callers enabling
     * `useBOCPD` must therefore raise `hazardRate` (e.g. 0.3) to detect a
     * changepoint; without it the BOCPD path yields `propagationProbability 0`
     * and the edge falls through to the anomaly-similarity tier.
     */
    readonly bocpd?: Partial<BOCPDConfig>;
  };
  /**
   * Fault injection time in Unix milliseconds (case-level temporal anchor).
   *
   * When `> 0`, the builder computes each service's onset DELAY relative to
   * this instant (using the pre-injection window as a clean baseline) instead
   * of relying solely on the index-based, self-derived-baseline onset. This
   * yields a far more reliable source/symptom ordering — the fault source's
   * metric deviates at (or immediately after) injection, while symptoms lag
   * as the disturbance propagates. `0`/`undefined` means "unknown" and
   * disables the anchored onset (the index-based fallback still applies).
   */
  readonly injectTimeMs?: number;
  /**
   * Additional metric labels to admit to the EVENT family, as the converter spells them.
   *
   * The family is `['error']` by default, and that list was written against the RCAEval converter. The FSE'26
   * converter derives the same quantity from the same spans and calls it `http.response.error_rate`, so at the
   * default the idle guard never measures it over the post-injection window and refuses it on 99.8 % of the
   * judgeable datapacks in that archive — the truth's own channel, dropped as `duty-cycled-idle`. This field is
   * how a run states the second spelling, so the completion can be MEASURED without editing the default.
   *
   * It ships ABSENT and the absence is bit-identical to the old behaviour by construction
   * ({@link resolveEventFamily} returns the shipped set when nothing is named), which is the property that lets
   * a refused admission stay refused without a dead code path.
   *
   * Admitting a label here is NOT the same decision as shipping it. The full-corpus arm at the second spelling
   * reads `Top@1 1073 → 1082` with four fault types down, which this project refuses; the mechanism that would
   * make it admissible is pre-registered in `micro-kinetic-ts-docs/duty-cycle-window.md` §5 and its acceptance test is
   * `Top@1 >= 1082` with no fault type down.
   */
  readonly eventExtraLabels?: readonly string[];
  /**
   * Direction-aware deviation: the factor by which the DROP component of a
   * metric's deviation is discounted, in [0, 1].
   *
   * The anomaly deviation is currently `log10(1 + max(riseRatio, dropRatio))`,
   * treating a monotonic RISE (resource consumption, work) and a monotonic
   * COLLAPSE (traffic loss, shutdown) as equally anomalous. But they are NOT
   * symmetric signals: a fault SOURCE's metric RISES (leak, saturation, wrong
   * value doing more work), while a downstream SYMPTOM's traffic metric
   * COLLAPSES to near-zero once the source stops feeding it (TrainTicket RE3:
   * source workload 0.4→1.4 vs symptom cpu 3.55→0.046). Rewarding the rise and
   * discounting the collapse makes the score direction-aware:
   *
   *   effectiveRatio = max(riseRatio, dropRatio × (1 − collapseDiscount))
   *
   * `0` (default) is bit-identical to the current symmetric behaviour. `1`
   * ignores drops entirely (only rises count). The drop is DISCOUNTED, never
   * amplified — the opposite of the #193 "drop vs post-drop minimum" failure,
   * which re-exploded drop-noise by making a collapse symmetric with a rise.
   *
   * Opt-in: a genuine crash fault (RE1/RE2 resource exhaustion) manifests as a
   * RISE first (usage climbs to the limit), so its rise component still scores
   * even when the post-crash drop is discounted; the ablation must confirm
   * this against real RE1/RE2 data before the default is changed.
   */
  readonly collapseDiscount: number;
  /**
   * Rank-based anomaly-score normalization for large topologies (at or above
   * {@link ANOMALY_NORMALIZE_NODE_THRESHOLD} nodes — the flag cannot act below it).
   *
   * When `true`, the min-max rescale of `anomalyScores` is replaced by a
   * uniform-rank mapping (average rank / (n − 1), ties averaged). Min-max is
   * not robust to a single outlier: a near-zero-baseline spike (a symptom
   * metric like latency-90 rising 41–764×) sets the range's max, crushing the
   * genuine source's modest deviation toward zero and letting the symptom win
   * the log-domain anomaly term by a ~1.7 margin. Rank normalization is
   * metric-semantics-agnostic — it maps the outlier and the second-ranked
   * source to ≈1.0 vs ≈0.98, so the deterministic causal signals (trace/topo)
   * that already point at the silent source can tip the ranking.
   *
   * It is inert below {@link ANOMALY_NORMALIZE_NODE_THRESHOLD} nodes, so small calibrated topologies
   * (OnlineBoutique 12–14, SockShop 12–14) keep their existing scoring either way.
   *
   * Default: {@link DEFAULT_RANK_NORMALIZATION}, which is **`true`** — the SHIPPED value. This doc used to
   * say `false` was "shipped behaviour", and the default agreed with it, while every published number was
   * measured with the flag ON, carried as an independent literal default in two runner parsers. A caller who
   * built the engine with no topology argument therefore got a configuration the README's numbers were not
   * measured under — see `micro-kinetic-ts-docs/rank-normalization-default-audit.md`.
   */
  readonly rankNormalization: boolean;
  /**
   * The node count at or above which a case's anomalies are rescaled at all.
   *
   * **The axis's population, and until this field existed it was not an option.** `rankNormalization` picks
   * WHICH rescale; this picks WHETHER any runs, and it is the second decision that decides how much of a
   * benchmark the first one can act on. Measured over the 735 RCAEval cases, the two sides are exactly the
   * small systems and the large one — 487 cases (OnlineBoutique ≤ 12 nodes, SockShop ≤ 15) below, 248
   * (TrainTicket 63–69) at or above — so the register's `rankNormalization ON — never revert` verdict has
   * never been testable on two thirds of the corpus, because the flag is not read there at all.
   *
   * It is a field rather than a constant for the reason `rankNormalization` is: a value that decides which
   * cases a mechanism acts on cannot be varied, no run can measure the mechanism's population, and the
   * register ends up holding a verdict about a population nobody chose. Default:
   * {@link ANOMALY_NORMALIZE_NODE_THRESHOLD}, which is the shipped behaviour.
   */
  readonly anomalyNormalizeNodeThreshold: number;
  /**
   * Whether to extend the transient-spike guard to an IDLE-start transient:
   * a metric that starts at ~0 (head ≤ max × 0.001), has a transient excursion
   * (permanence < 0.3) and settles at a NON-zero tail (tail > max × 0.001).
   *
   * Such a metric is a duty-cycled event/resource that was IDLE before the
   * fault and only became active during it (e.g. a latency percentile that is
   * 0 with no traffic, then pulses when the fault propagates). Its relative
   * RISE over the near-zero baseline is a measurement artifact — latency-90
   * rising 0 → 0.091 s over a 0.201 s baseline reads as a 19× "rise" that
   * outranks the genuine permanent drop (the ts-route-service RE3 signature).
   *
   * The guard is deliberately conservative: it only fires when the head is
   * near-zero AND the tail is NON-zero, so a zero→burst→zero EVENT fault (the
   * #199 RE3 OnlineBoutique error-burst regression, whose tail returns to
   * zero) is still kept — its spike is the fault itself, not a symptom.
   * Default: `false` (bit-identical to the shipped transient-spike guard).
   */
  readonly suppressIdleTransients: boolean;
  /**
   * Which statistic answers the transient guard's question — "did this channel SETTLE at a new level, or did it
   * return to the one it started at".
   *
   * `endpoint` is the shipped statistic and it reads two samples out of 721: `|values[0] − values[n−1]| / range`.
   * `micro-kinetic-ts-docs/transient-guard-window.md` measured what that costs — `re1ob_adservice_delay_3` injects an INTERMITTENT
   * delay (`latency-50` alternates between its 5 ms baseline and a 106 ms plateau over 361 of 721 samples) and
   * loses the channel that carries it, because the last sample happens to be an off-beat.
   *
   * `level-window` asks the question with two-sample level medians instead: `|median(post) − median(pre)| / range`,
   * where the split is the injection boundary `injectTimeMs`. The medians are computed over every sample of their
   * side, so an off-beat at either end cannot decide the channel, and an intermittent square wave whose plateau
   * occupies the majority of the post window reads as the permanent shift it is. This is the SUPPRESSION the
   * window-estimator arm was looking for, applied to the question rather than to the estimator: that arm replaced
   * the two samples with window MEANS of the same endpoints, which restored the CALLER's propagated channel as
   * well as the source's, and was reverted on the nine cells (RE1 83.47 → 82.93, 15 gained / 17 lost).
   *
   * The test needs a boundary to split on. Where `injectTimeMs` is unset or the series carries no timestamps, the
   * guard falls back to `endpoint` for that series — stated rather than silently widening the population, because
   * a corpus without an injection anchor is not a corpus this test can read.
   *
   * Default: {@link DEFAULT_TRANSIENT_GUARD_TEST} — the POLICY that reads this case's observation and asks the
   * per-case statistic, not one statistic for the corpus. It is the first shipped value on this axis that is not
   * `'endpoint'`, and the two corpora are why: a corpus-wide statistic is a statement about the population, and
   * the same statistic wins and loses on cells of ONE corpus (`micro-kinetic-ts-docs/transient-guard-evidence.md` §10.3).
   */
  readonly transientGuardTest: TransientGuardTest;
  /**
   * Whether this case carried an observation across a call boundary — see
   * {@link DEFAULT_SIDE_CHANNEL_OBSERVED}, which is the value and the argument.
   *
   * Read by the two evidence policies of {@link transientGuardTest} — `'evidence-aware'` and
   * `'evidence-trimmed'`, which is the DEFAULT — and by nothing else. It therefore DOES move a shipped number,
   * and that is the point: the arm it selects is chosen per case rather than per corpus. The field is on the
   * CONFIG rather than computed here because
   * the answer belongs to the case's loader: a builder handed `metrics` alone cannot see whether a `logs.csv` was
   * empty or absent, and inferring it from an empty score map would report a corpus gap as a measured absence —
   * the same defect `presenceOf`'s three tiers exist to prevent one level down.
   */
  readonly sideChannelObserved: boolean;
  /**
   * Suppress a metric whose baseline is essentially ZERO (≤ `0.001`) from
   * scoring its RISE.
   *
   * A relative rise is `|max − baseline| / baseline`; when the baseline is
   * near-zero the ratio explodes for a meaningless absolute excursion — a
   * `rabbitmq-exporter::cpu` baseline of 0.0001 rising to 0.003 reads as a
   * 32× "rise" (dev ≈ 1.5) and outranks a genuine crash drop, whose dev is
   * hard-capped at `log10(2) ≈ 0.301` (the drop/rise asymmetry in
   * `micro-kinetic-ts-docs/re3-fault-ceiling.md`). The offending baseline is near-zero but NOT
   * exactly zero, so it escapes both the change-point path's exact-zero reset
   * and the idle guard's `> 40% near-zero` fraction (the leak sits at 30–39%).
   *
   * The `0.001` epsilon is the SAME absolute floor used by
   * `computeRobustBaseline` (`> 0.001` meaningful baseline) and `isCrash`
   * (`headMedian > 0.001`), so a genuinely idle metric is treated uniformly.
   * A zero→burst→zero EVENT fault keeps its exact-zero baseline (reset to the
   * full mean, which the burst raises well above 0.001) and is untouched.
   *
   * Default: `false` (bit-identical to shipped behaviour). Opt-in — the
   * ablation must confirm a net RE3 gain with zero RE1/RE2 regression before
   * the default is changed.
   */
  readonly suppressNearZeroBaselineRise: boolean;
  /**
   * Whether a TRANSPORT channel whose head window has no level is discarded as evidence.
   *
   * The RE3-TrainTicket miss, verbatim from run `40255890256`: the winner's decisive channel is `latency-90`
   * with `head=[0,0,0,0,0,0]` and `tail=[0.0235, …]`, read as a **764× rise** (`dev=2.884`) against a truth
   * whose own evidence is a `socket` DROP (17 → 9, `dev=0.34`). A percentile that reports `0` means the
   * service answered NOTHING in that window, so the "rise" measures the arrival of traffic rather than
   * slowness.
   *
   * Deliberately NARROWER than {@link suppressNearZeroBaselineRise}, which was measured a no-op: that guard
   * tests every family's baseline MEAN against `0.001`, and the failing winners sit at `base = 0.002` — just
   * above it. The question here is not "is the baseline small" but "did the channel have a LEVEL", and it is
   * asked of the transport family only: a resource channel at zero is the idle/crash question the
   * `duty-cycled-idle` guard already owns, and it is the signature of genuine TrainTicket faults.
   */
  readonly suppressZeroBaselineLatency: boolean;
  /**
   * Whether the TREND bonus may exceed the deviation it augments.
   *
   * `true` caps `trendBonus` at `deviation`; `false` is the shipped, unbounded shape.
   *
   * The defect, read off run `40285881991` on RE3-TrainTicket `re3tt_ts-route-service_f1_3`: the winner
   * scored `latency-90` 2.35 → 0.021 — a COLLAPSE — at `deviation = 0.301` with a **trend bonus of 0.661**.
   * A relative drift is unbounded in the denominator, while a collapse's deviation is capped at `log₁₀(2)`
   * by construction (`micro-kinetic-ts-docs/re3-fault-ceiling.md`), so the bonus can exceed the evidence **only** on the
   * collapse side — which is exactly the side a service that stopped serving occupies.
   *
   * This is the minimal form of the asymmetry rule: it treats both directions alike (a rise whose bonus
   * exceeds its deviation is capped too, and never occurs on this corpus) and refuses to re-introduce the
   * direction the term deliberately does not read.
   */
  readonly capTrendBonusAtDeviation: boolean;
  /**
   * Whether a DEMAND metric may be a node's decisive evidence at all.
   *
   * A demand metric counts how much work a service was HANDED (`workload` and its family), not how it
   * behaved while doing it. A fault is a change in the second; a change in the first is a ROUTING outcome,
   * produced by whatever upstream failed — which is why the family is over-represented as the decisive
   * metric of bystanders and barely present as the decisive metric of truths.
   *
   * **Measured, on the one cell this repository can rank offline** (`micro-kinetic-ts-docs/rcaeval-local-harness.md`, run
   * through `benchmarks/src/ablate-rcaeval-dump.ts`, whose fidelity on that dump is 125/125): the family is
   * decisive for **5 of 124 ground-truth services (4.0%) against 132 of 1057 bystanders (12.5%)**, and
   * removing it takes RE1-OnlineBoutique from **100/125 to 103/125 with zero regressed fault types**
   * (`disk` 84% → 92%, `loss` 44% → 48%).
   *
   * **Provably inert on the other half**: the FSE'26 dump carries the string `workload` in **0 of its 7781
   * service lines** (`grep -c 'workload=' artifacts/r34928980425/fse26-results.txt` → 0), so no case there
   * can have a demand metric, decisive or otherwise.
   *
   * Default `true`, which is the ENROLMENT and not a preference: the gain above is measured with zero
   * regressed types, the other half cannot be affected, and the eight RCAEval cells this loop cannot rank
   * are read by the dispatch that follows the commit. A cell that moves DOWN there reverts this line.
   *
   * It is a boolean and not a weight on purpose. A discounted form was measured too — flat at +5 across
   * `α ∈ [0.20, 0.50]` — and a plateau is still a range to choose a number out of, which is the defect
   * `micro-kinetic-ts-docs/fse26-discriminator-verdict.md` §20–§22 spent three iterations correcting.
   */
  readonly suppressDemandMetrics: boolean;
  /**
   * Largest relative deviation ONE metric may contribute, as a bound on the
   * ratio itself rather than on the resulting score.
   *
   * `deviation = log10(1 + max(riseRatio, dropRatio × (1 − collapseDiscount)))`
   * is unbounded in the RISE direction and bounded at `log10(2) ≈ 0.301` in the
   * DROP direction (a relative drop cannot exceed 100%), so `max over metrics`
   * hands a service's whole anomaly score to whichever of its metrics happened
   * to move furthest in relative terms. Measured on the FSE'26 silent block
   * (run 34694846718, 369 cases): the metric that dethroned the fault source
   * rises a median of 29.2× against the source's own 8.5×, so the *symptom*
   * wins on dynamic range alone — `micro-kinetic-ts-docs/fse26-metric-competition-verdict.md`.
   *
   * A ceiling states that past some point "moved a lot" is all a metric is
   * allowed to say, so no single metric can be worth an unbounded amount more
   * than another. It preserves the ordering among a service's own metrics below
   * the ceiling, which is where a source's genuine signature lives.
   *
   * Because a drop's ratio is already ≤ 1, any ceiling at or above 1 can only
   * affect rises; a ceiling below 1 is a bound on both directions.
   *
   * `0` (or any non-positive value) means OFF. Default: `0` — bit-identical to
   * the shipped scoring, which is what the golden RCAEval baseline depends on.
   */
  readonly metricRiseCeiling: number;
  /**
   * How a metric's DROP is turned into a deviation.
   *
   * - `bounded` (shipped): `deviation = log₁₀(1 + max(riseRatio, dropRatio))`, so a drop is bounded at
   *   `log₁₀2 ≈ 0.301` — a metric can fall by at most 100% — while a rise is unbounded.
   * - `log`: `max(log₁₀(1 + riseRatio), −log₁₀(1 − dropRatio))`, i.e. a drop measured against the POST-drop
   *   level, so a 10× drop scores what a 10× rise scores.
   *
   * The two are IDENTICAL for a rise (`post/base = 1 + riseRatio`), which is what makes this an axis about
   * drops rather than a re-scoring of the whole engine.
   *
   * `log` is the form #193 tried and reverted — "a counter collapsing ~153× to a near-zero floor outranked
   * the genuine fault" — and it was reverted because the ratio was unbounded. Two guards have been added
   * SINCE: the event/idle guard drops a channel whose minimum is below `max × 0.001`, and
   * {@link metricRiseCeiling} bounds the ratio itself. The axis is therefore reopened as a PAIR, and neither
   * half is a measurement on its own.
   *
   * Opt-in until a dispatch measures it: the shipped ranking must be unchanged while the mechanism is read.
   */
  readonly dropDeviationMode: DropDeviationMode;
  /**
   * Subtract each metric's CROSS-SERVICE median from the metric's score before
   * taking the service maximum.
   *
   * A metric that moved for every service in the case — an agent queue draining
   * harder because the whole fleet logged more, a node-level load average, a
   * database pool under fleet-wide traffic — carries no information about WHICH
   * service is the root cause, yet `max over metrics` cannot distinguish "this
   * service is unusual on this metric" from "everyone moved and this service
   * moved a little more". Removing the shared component makes the score answer
   * "is this service unusual on this metric", which is the question a root-cause
   * rank is actually asking.
   *
   * This is one of only two operations that can REORDER two services. A bound on
   * the ratio cannot: `min` is monotone, so clamping can only shrink a margin or
   * tie both parties (see `metricRiseCeiling`). Changing which metric is the
   * maximum is the other.
   *
   * Default: `false` (bit-identical to shipped behaviour).
   */
  readonly metricFleetBaseline: boolean;
  /**
   * Weight of the TREND bonus: `trendStrength × this`, added to a metric's score when the fitted drift of
   * the window exceeds `0.1` of its mean.
   *
   * One of three coefficients that together ARE the RCAEval RE1 ranking. On that population every other
   * term is `WEIGHT_ZERO` or `INPUT_MAP_EMPTY` on all 374 analysable cases (run `40133362501`'s loss
   * census), so the ranking there is `deviation + trend + burst + cv` plus a `0.007352` tie-break — and the
   * three numbers had never been named, let alone ablated, which is why they are configuration now.
   *
   * Default: 0.15 (shipped behaviour).
   */
  readonly anomalyTrendWeight: number;
  /**
   * Weight of the BURST bonus: `deviation × this`, added when any sample exceeds `mean + 3σ`.
   *
   * Default: 0.1 (shipped behaviour).
   */
  readonly anomalyBurstWeight: number;
  /**
   * Weight of the coefficient-of-variation bonus: `min(cv, 1.5) × this`, added when `cv > 0.5`.
   *
   * Default: 0.05 (shipped behaviour).
   */
  readonly anomalyCvWeight: number;
  /**
   * Weight of the BREADTH term: how many of a service's channels moved, added to its anomaly score.
   *
   *   breadth(v) = (Σ_i d_i)² / Σ_i d_i²  −  1        over the KEPT metrics of v
   *
   * The score is a `max` over metrics, so a node whose cpu, mem and latency ALL moved scores exactly the
   * same as a node where a single latency channel moved by the same amount — and on RCAEval the second is
   * usually the propagated SYMPTOM while the first is the source. `breadth` is the effective number of
   * moving channels minus one: 0 for a single channel, `k−1` when `k` channels moved equally, and — the
   * property that matters after three iterations of scale defects — a pure RATIO, so it means the same
   * thing on OnlineBoutique's raw scores (order 1–3) and on TrainTicket's rank-normalised ones (steps of
   * 1/63). It is added rather than multiplied because a node-dependent multiplier was measured to destroy
   * the ranking it was meant to refine (`micro-kinetic-ts-docs/dispatch-forwarding.md` §7–§8).
   *
   * Default: 0 — OFF, i.e. bit-identical to the shipped ranking. A non-zero value is a candidate, not a
   * decision: the 26 one-step misses on RE1 are what it is aimed at, and the nine cells decide.
   */
  readonly anomalyBreadthWeight: number;
  /**
   * CONTENDER gate for the breadth term: the bonus applies only to nodes whose own deviation is at least
   * this FRACTION of the fleet's largest.
   *
   * `0` — the shipped value — means no gate, i.e. every node with a breadth earns the bonus. A gate exists
   * because the ungated term was measured on both halves (`micro-kinetic-ts-docs/anomaly-composition.md` §4a–§4b): RCAEval
   * gained **11 cases with no cell down**, while FSE'26 gained **7 Top@1 but lost 6 Top@5**. The reading is
   * that the bonus promotes nodes that are nowhere near contention into the top five, which a Top-1 metric
   * cannot see and a Top-5 metric pays for. The gate is a RATIO of the node's own score to the fleet's
   * best — the same dimensionless form the bonus itself uses — so it transfers between a raw and a
   * rank-normalised score.
   *
   * The prediction it is built on is falsifiable: on FSE'26 the Top@5 loss must shrink while Top@1 holds
   * its gain; if it does not, the promotion explanation is wrong and the term stays refused.
   *
   * Default: 0 (no gate).
   */
  readonly anomalyBreadthGate: number;
}

/**
 * Above this many nodes, and only above it, the anomaly scores a case is RANKED on are rescaled (step 1b of
 * {@link buildTopologyFaultGraph}). The engine's default for
 * {@link TopologyFaultGraphConfig.anomalyNormalizeNodeThreshold}.
 *
 * Exported because it is the one number that lets a reader INTERPRET a score the engine reported — the
 * difference between "self-anomaly 1.000 is the case maximum by construction" and "1.000 is a raw deviation
 * that happened to be the largest". A consumer holding a per-service anomaly vector and its node count cannot
 * tell those apart without it, and the failure is silent: a below-threshold vector's values are a different
 * quantity, not a differently-scaled one, so a reader that assumes the rescale has the engine's ORDER (any
 * rescale here is strictly monotone) and NOT its gaps.
 *
 * The two clauses of the condition are separate axes and both are load-bearing: the flag
 * {@link TopologyFaultGraphConfig.rankNormalization} picks WHICH rescale, this threshold decides WHETHER one
 * happens at all. Neither can be inferred from the other — **and the second one is the axis's POPULATION.**
 * Measured over the 735 RCAEval cases, the two sides are exactly the small systems and the large one: 487
 * cases below it (OnlineBoutique ≤ 12 nodes, SockShop ≤ 15) and 248 at or above (TrainTicket 63–69). So the
 * register's `rankNormalization ON — never revert` verdict has never been testable on two thirds of the
 * corpus, because below this line **the flag is not read at all**. That is why this value became
 * {@link TopologyFaultGraphConfig.anomalyNormalizeNodeThreshold} rather than staying a constant no run could
 * leave, and why the default here remains the shipped 20.
 */
export const ANOMALY_NORMALIZE_NODE_THRESHOLD = 20;

/**
 * Whether the engine rank-normalizes anomaly scores above the node threshold, when the caller says nothing.
 *
 * **This is the SHIPPED value, and it is the value every published number was measured with.** It was a
 * literal `false` in the defaults table (then `DEFAULT_CONFIG`) until this constant existed, described in
 * the field's own doc as
 * "shipped behaviour" — while the golden and FSE'26 runners each declared `true` as an independent literal
 * default of their own, and the register keeps the axis ON ("rankNormalizeScores ON — never revert"). Two
 * consequences followed, and both are recorded in `micro-kinetic-ts-docs/rank-normalization-default-audit.md`:
 *
 * - a caller who built the engine with no topology argument — the DI container, the tree factory, two
 *   runners, and the L2 weight SEARCH — ran a configuration the published numbers were not measured under;
 * - the three owners could drift, which is the failure mode that once published a headline 24.2pp below the
 *   best-measured one: a value with more than one owner is a value with more than one answer.
 *
 * The flag is inert below {@link ANOMALY_NORMALIZE_NODE_THRESHOLD} nodes, so the change moves nothing for
 * small calibrated topologies (OnlineBoutique 12–14, SockShop 12–14) and acts only where it was measured to
 * (Train Ticket's larger graph).
 */
export const DEFAULT_RANK_NORMALIZATION = true;

/**
 * The shipped defaults of the three topology knobs that had **no name** — the other half of the census
 * `micro-kinetic-ts-docs/ranking-default-owners.md` records, and the same class as `DEFAULT_LOG_WEIGHT`.
 *
 * Each of the three declared its shipped value as a bare literal in {@link DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG}
 * AND in both parsers' option objects, while the workflows' input descriptions quoted the number — so
 * nothing could compare the sites. All three are `0`/`false`, i.e. an OFF value, which is why the class
 * survived: an off value that is never measured is never corrected, and a drift between two OFF values is
 * invisible until somebody enables one of them.
 *
 * @see DEFAULT_COLLAPSE_DISCOUNT for what the first of them decides.
 */
export const DEFAULT_COLLAPSE_DISCOUNT = 0;

export type TransientGuardTest =
  | 'endpoint'
  | 'level-window'
  | 'trimmed-ends'
  | 'either'
  | 'evidence-aware'
  | 'evidence-trimmed'
  | 'hump';

/**
 * The shipped value of {@link TopologyFaultGraphConfig.transientGuardTest} — `'hump'`, the policy
 * `sideChannelObserved ? (trimmed settled && level moved ? level : trimmed) : 'level-window'`.
 *
 * `'hump'` was ENROLLED in iteration 240, on three populations measured under one revision and a criterion
 * written before the last of them was read (`micro-kinetic-ts-docs/transient-guard-evidence.md` §13):
 *
 * | population | `'evidence-trimmed'` | this value | movement |
 * | --- | ---: | ---: | --- |
 * | RCAEval, nine cells, 735 cases | 657 = 89.39 % | **659 = 89.66 %** | **+2**, no cell down |
 * | FSE'26, 1 422 cases, `Top@1` | 869 = 61.1 % | **874 = 61.5 %** | **+5**, five types up, one down by 1 |
 * | RCABench TT archive, 1 303 paired cases | 750 = 57.56 % | **759 = 58.25 %** | **+9** (12 fixes / 3 breaks) |
 *
 * The shape it names is a ramp that holds and returns, which is what a container kill looks like on a resource
 * channel: `re3tt_ts-assurance-service_ck_1344` runs `cpu` 0.0215 → 2.718 → 0.025, both end windows sit at the
 * baseline, and the statistic this value replaces scored it 0.000. The transfer is on the named fault type —
 * FSE'26's `ContainerKill` is the largest single move in the arm (+2 of 89) — and the one regressed type loses a
 * single case.
 *
 * The three statistics below answer the guard's question three ways, and the axis was closed twice on
 * the assumption that one of them is the right one for a corpus. It is not: **the same statistic wins and loses on
 * cells of ONE corpus**, which is the reading that retired the question rather than the arms
 * (`micro-kinetic-ts-docs/transient-guard-evidence.md` §10.3):
 *
 * - `'level-window'` is worth **+37 cases** on FSE'26 (63.1 % against 60.5 %) and **−22** on the golden half,
 *   because the RE3 cells are won by a channel whose FIRST sample sits on a warm-up and the two-sided median
 *   reads that channel as settled.
 * - `'trimmed-ends'` is worth **+9** on FSE'26 and **+3** on the golden half with no cell down — the only member
 *   that is a strict refinement of the shipped statistic rather than a different question — and it recovers 9 of
 *   the level test's 37, which is how the "single-sample artifact" hypothesis was eliminated rather than assumed.
 * - **The two arms' gains are DISJOINT**: `evidence-aware` buys its 13 cases on the three cells that resolve to
 *   the level test, `trimmed-ends` buys its 3 on cells that resolve to the endpoint statistic, and FSE'26
 *   resolves to the observed side on 1422 of 1422 cases. So the policy that reads the case's own observation and
 *   asks the matching instrument is the composition, not a third guess.
 *
 * Measured one commit at a time, whole cells, with each arm's control on the same tree:
 *
 * | corpus | `'endpoint'` | `'evidence-trimmed'` | Δ |
 * | --- | ---: | ---: | ---: |
 * | RCAEval, nine cells, 735 cases | 641 = 87.21 % | **657 = 89.39 %** | **+16, no cell down** |
 * | FSE'26, 1422 cases, `Top@1` | 60.5 % (860) | **61.1 % (869)** | **+9** |
 *
 * Both readings are reused dispatches of ONE revision (`micro-kinetic-ts-docs/sota-comparison.md` §0p carries the battery and the
 * fifteen per-cell counts), and the second run of the golden half reproduced every cell to the case. The
 * `'evidence-trimmed'` column is the value this constant held until iteration 240 and is what the enrolled arm
 * above was measured against.
 *
 * `'either'` — the max of the two statistics per channel — is measured and NOT shipped: it reads 60.6 % on FSE'26
 * against `'evidence-trimmed'`'s 61.1 % and 547/633 locally against 556, because admitting every channel either
 * statistic keeps also admits the channels the level test was right to drop. That is the reading
 * `micro-kinetic-ts-docs/transient-guard-evidence.md` §11 records as the arm that fails on both halves for the reason it looked
 * like the safe union.
 *
 * Because the guard's only use of `permanence` is a comparison against {@link TRANSIENT_RETURN_THRESHOLD}, the
 * conjunction is decision-identical to `max(trimmed-ends, level-window)` per channel — it is the UNION of the two
 * readings' admissions, one operand away from the `'either'` above. What separates the two empirically is WHICH
 * channels the level test DROPS: `'either'` admits the union of two admissions, `'hump'` admits one and keeps the
 * other's drops, and on the three populations above that difference is the whole of the arm's advantage — the
 * refused sibling moved 222 cases on the TT archive at 14.4 % precision, this one moves 31 at 41.9 %.
 */
export const DEFAULT_TRANSIENT_GUARD_TEST: TransientGuardTest = 'hump';

/**
 * Every word {@link TopologyFaultGraphConfig.transientGuardTest} accepts.
 *
 * Exported as a `Record` rather than left as a union in the field's type for the reason the other
 * word-vocabularies are: a parser that validates against a hand-written pair of literals, and a test that
 * probes the values it can think of, are two lists that drift. The CLI reads this record's keys to reject a
 * value, and `cli-argument-rejection` reads them to prove each member MOVES the option.
 */
export const TRANSIENT_GUARD_TESTS: Readonly<Record<TransientGuardTest, true>> = {
  endpoint: true,
  'level-window': true,
  'trimmed-ends': true,
  either: true,
  'evidence-aware': true,
  'evidence-trimmed': true,
  hump: true,
};

/**
 * How many samples each end of a channel contributes to {@link trimmedEndPermanence} — the width of the two
 * level estimates the trimmed statistic compares.
 *
 * Three is the floor this file already uses for a median that means something: {@link injectionSplitIndex}
 * refuses a side with fewer than three samples for the same reason (`a median of two is an average, and an
 * average is what the two-sample statistic already is`). At three the estimate tolerates exactly one off-beat
 * in three, which is the artifact the shipped statistic is decided by: `re1ob_adservice_delay_3` is a
 * 361-of-721 plateau whose LAST sample returns, and one sample out of 721 is what drops it.
 *
 * The width is deliberately FIXED rather than proportional. The arm that replaced the two ends with the means
 * of the first and last TENTH — 72 samples on a 721-sample window — was measured and reverted (15 gained, 17
 * lost, `micro-kinetic-ts-docs/transient-guard-window.md`): a window that reaches into the interior restores the CALLER's
 * propagated `latency-90` along with the source's resource metric, and the caller's rise is larger. A
 * three-sample window cannot reach the interior, so the guard's second job — damping the magnitude advantage
 * of a propagated symptom — is untouched by this arm.
 */
export const END_WINDOW_SAMPLES = 3;

/**
 * The bar {@link TransientGuardTest}'s verdicts are compared against, in units of a channel's own range.
 *
 * A channel whose measured permanence falls below this is a RETURN — it went somewhere and came back — and the
 * guard drops it; at or above it the channel is a SHIFT and is kept. The number has been `0.3` since the guard
 * existed ("the metric must return to within 30 % of its spike height from where it started"), and it is exported
 * for one reason: an arm that composes two of the statistics must compare both against the SAME bar, and a
 * conjunction of two comparisons against different bars is a two-parameter fit wearing the word "conjunction".
 * `'hump'` is that arm, and its docblock states the composition.
 */
export const TRANSIENT_RETURN_THRESHOLD = 0.3;

/**
 * Whether the case carried an observation ACROSS services — a log line or a span — as opposed to metrics alone.
 *
 * The value is the answer to "could anything in this case have measured a call boundary", and it exists because
 * the four statistics above are not the same instrument under the two answers. On a corpus of metrics only,
 * every channel is the service's own reading: a caller's latency rise and a callee's cannot be told apart, and
 * the guard's second job — damping the magnitude advantage of a propagated symptom — is the ONLY mechanism that
 * does it, because the direction terms (`failedEdge`, `lat`, `trace`) have no input at all. Where logs or spans
 * exist, that job is already done by a term that reads the boundary directly, and the guard's 721-sample
 * endpoint statistic stops being the last line of defence and starts being a coin flip over two samples.
 *
 * **This is a property of the CASE, not of the benchmark.** The answer is derived from the arrays the loader
 * actually filled (`logs`, `traceActivity`, `failedTraceEdges`, `edgeLatency`) — `toFaultGraphOptions` forwards
 * all four and `TreePruner.buildFaultGraph` reads them to decide — so a case that ships an empty `logs.csv` is
 * metrics-only whatever suite it belongs to, and the two arms of the union below are chosen by what was
 * OBSERVED rather than by which corpus the case came from.
 */
export const DEFAULT_SIDE_CHANNEL_OBSERVED = true;

/**
 * Decide whether a string is one of {@link TRANSIENT_GUARD_TESTS}'s keys.
 *
 * @param value - The candidate word.
 * @returns True when it is a member of the union.
 */
export function isTransientGuardTest(value: string): value is TransientGuardTest {
  return Object.prototype.hasOwnProperty.call(TRANSIENT_GUARD_TESTS, value);
}

/**
 * The shipped value of {@link TopologyFaultGraphConfig.suppressIdleTransients}, which is `false`.
 *
 * Opt-in and measured: `suppressIdleTransients` was measured on the golden corpus (`38329682118` against
 * the same revision at `38329642349`) and REJECTED — OnlineBoutique RE1 80.0 → 80.8 and TrainTicket RE2
 * 71.1 → 73.3, but the three cases it lost are ALL TrainTicket `disk`, and enabling it takes that cell
 * from 73.3 to 53.3. The failure is systematic and the missing discriminator is a metric's OWNER rather
 * than its shape; `micro-kinetic-ts-docs/near-zero-rise-suppression-falsified.md` owns the record.
 */
export const DEFAULT_SUPPRESS_IDLE_TRANSIENTS = false;

/**
 * The metric labels that count a service's INBOUND work rather than its behaviour.
 *
 * One entry, and the narrowness is deliberate rather than provisional. `workload` is the only series in
 * either corpus that exists to report how many requests a pod was handed; the FSE'26 throughput family
 * (`processedSpans`, `processedLogs`, `otlp.exporter.exported`) counts a COLLECTOR's own output, which is a
 * response of the service that emits it, and sweeping it in would make this a claim about a family this
 * iteration never measured. An exact list also cannot be widened by a substring accident: a future series
 * named `workload_bytes` is not in the family until somebody says it is, which is the boundary
 * `POOL_METRIC_PREFIX` records for its own family.
 */
export const DEMAND_METRIC_LABELS: readonly string[] = ['workload'];

/**
 * Whether a label names a DEMAND metric — the single owner of that question.
 *
 * Used once, by the guard that decides whether the metric may be a node's decisive evidence, so the answer
 * cannot drift between a ranking rule and a diagnostic.
 *
 * @param label - The metric label as the converter wrote it.
 * @returns Whether it belongs to the demand family.
 */
export function isDemandMetric(label: string): boolean {
  return DEMAND_METRIC_LABELS.includes(label);
}

/**
 * The channels whose zero is a MEASURED zero rather than an idle instrument.
 *
 * An `error` series counts failures per sample; a sample that reads zero says the service answered — it is a
 * reading, not an absence. Every other channel this engine reads is a LEVEL, and a level of zero is the
 * instrument reporting that it had nothing to measure (no traffic in that interval) or that the component was
 * not running.
 *
 * The distinction is load-bearing for exactly one guard, and it was found the hard way: the idle guard's
 * denominator is the whole recording, and the whole recording's first half is the PRE-INJECTION period — a
 * period in which a fault's error channel is quiet BY CONSTRUCTION. So the guard's 40% threshold sits below the
 * structural floor of any channel a fault moves, and on RE3:SockShop it refused the TRUTH's own `error` channel
 * on 18 of 30 cases while never refusing the winner's (`micro-kinetic-ts-docs/duty-cycle-window.md` §1). The family is named
 * here, on the same rule as {@link DEMAND_METRIC_LABELS}: a channel is not in it until somebody says it is.
 *
 * ## Two producers, one quantity, and both spellings are now in the family
 *
 * An exact list is only as complete as the producers somebody remembered. This one was written against the
 * RCAEval converter, which names the family `error`; the FSE'26 converter derives the SAME quantity from the
 * same spans and names it `http.response.error_rate`. Membership did not follow, so the window repair above was
 * correct, tested, documented — and unreachable on the corpus where the published score is measured (the
 * truth's own channel was refused as `duty-cycled-idle` on 99.8 % of judgeable datapacks).
 *
 * **Admission was refused once and is admitted now on its own pre-registered test.** Against the older engine
 * (`59cd1ad3`, cache `rcabench-pod-v1`) adding the spelling read `1073 → 1082` with eight fault types moving,
 * four down, and was refused by the "no fault type down" rule. Re-measured on the current engine over all 1422
 * FSE'26 cases: admitting the spelling while `isResponseChannel` inherits it reads Top@1 `1192 → 1202` (14
 * gained, 4 lost, three fault types down); with the spelling kept OUT of the topological deduction's calibrated
 * response-channel family (`isResponseChannel`) it reads **`1192 → 1207`, 15 gained, 0 lost, no fault type
 * down** — which meets
 * the acceptance test that version pre-registered (`Top@1 >= 1082` with no fault type down). The remaining
 * side effect of admission was not the window guard at all: the four lost cases are truths whose dominant
 * channel is the admitted spelling that the deduction charged in full because its error rate saturates at
 * `1.0` on both sides of an injected call, so the tie clears the gate. `micro-kinetic-ts-docs/duty-cycle-window.md` §5 and
 * `micro-kinetic-ts-docs/topo-discount-scope.md` §9.6 carry both arms.
 *
 * The two consumers read two different questions and therefore two different sets:
 * {@link RESPONSE_CHANNEL_EVENT_LABELS}.
 */
export const EVENT_METRIC_LABELS: readonly string[] = ['error', 'http.response.error_rate'];

/**
 * The event-family labels that are ALSO boundary-transmitted response channels for the topological deduction.
 *
 * Not a copy of {@link EVENT_METRIC_LABELS}: the event family answers "does a zero in this series mean the
 * service answered?", while this set answers "which channels was the topological deduction calibrated on?".
 * The deduction's gate charges a caller in full when its callee explains it (`topoDiscountGate = 1`), and an
 * event spelling whose values saturate at `1.0` on both sides of an injected call makes that gate read a tie
 * as a full explanation — deleting the truth. Admitting `http.response.error_rate` to the window family
 * therefore does NOT enrol it here; the arm that did is measured in `micro-kinetic-ts-docs/topo-discount-scope.md` §9.6
 * (Top@1 1207 → 1202, four truths lost, three fault types down).
 */
export const RESPONSE_CHANNEL_EVENT_LABELS: readonly string[] = ['error'];

/**
 * The calibrated response-channel event family as a SET, because membership is asked once per candidate.
 */
export const RESPONSE_CHANNEL_EVENT_LABEL_SET: ReadonlySet<string> = new Set(
  RESPONSE_CHANNEL_EVENT_LABELS,
);

/**
 * The shipped family as a SET, because membership is asked once per series and once per candidate.
 *
 * Built once at module load rather than per call: `EVENT_METRIC_LABELS` is `readonly` and frozen by
 * convention, so the set cannot drift from the array it was built from.
 */
export const EVENT_METRIC_LABEL_SET: ReadonlySet<string> = new Set(EVENT_METRIC_LABELS);

/**
 * Resolve the event family a run measures against, from the labels the run was told to admit.
 *
 * The DEFAULT is the shipped family, and passing no extras has to be bit-identical to not having this
 * parameter at all — the whole point of the configuration is that a bare run is unchanged.
 *
 * @param extra - Additional labels to admit, as the converter spells them. Case-insensitive; blanks ignored.
 * @returns The family as a set, always containing the shipped labels.
 */
export function resolveEventFamily(extra?: readonly string[]): ReadonlySet<string> {
  if (extra === undefined || extra.length === 0) return EVENT_METRIC_LABEL_SET;
  const family = new Set(EVENT_METRIC_LABELS);
  for (const label of extra) {
    const lower = label.trim().toLowerCase();
    if (lower.length > 0) family.add(lower);
  }
  return family;
}

/**
 * Whether a label names an EVENT channel — a count of things that happened, whose zero is a measurement.
 *
 * @param label - The metric label as the converter wrote it.
 * @param eventLabels - The family to test against. Absent means the shipped family, which is what every
 *   caller written before the family became a configuration means and what every published number was read
 *   under.
 * @returns Whether it belongs to the event family.
 */
export function isEventMetric(label: string, eventLabels?: ReadonlySet<string>): boolean {
  return (eventLabels ?? EVENT_METRIC_LABEL_SET).has(label.toLowerCase());
}

/**
 * The three channels that report a POD's lifecycle state rather than its level.
 *
 * They are the direct evidence for the archive's `ContainerKill`, `PodFailure` and `PodKill` faults, and they
 * share a shape no level statistic can price: `k8s.container.restarts` is a monotone counter that sits at zero
 * until the kill, `k8s.container.ready` is 1 until the container goes not-ready and 1 again after it returns,
 * and `k8s.pod.phase` is a Categorical (2 = Running) rather than a magnitude.
 *
 * Every one of them is therefore dropped by the level guards on a genuine kill, and correctly so — the idle
 * guard refuses a series that is ~0 for most of its history, the zero-baseline guard refuses a relative rise
 * divided by nothing, and the transient guard refuses a channel whose two ends agree. What those guards cannot
 * see is the STATE TRANSITION across the injection boundary, which is the reading this family needs.
 *
 * An exact list, on the same rule as {@link DEMAND_METRIC_LABELS}: a channel is not in the family until
 * somebody says it is.
 */
export const POD_STATE_CHANNEL_LABELS: readonly string[] = [
  'k8s.container.restarts',
  'k8s.container.ready',
  'k8s.pod.phase',
];

/**
 * The pod-scoped CUMULATIVE counters whose value can only fall when the pod object behind them was replaced.
 *
 * A fourth indicator rather than a fourth channel, and a separate list rather than three more entries in
 * {@link POD_STATE_CHANNEL_LABELS}, because the three counters are one event seen three times: a replaced pod
 * resets every counter it owns at the same scrape, so summing them would let one replacement pay three times.
 *
 * They exist because the state channels cannot see a `PodKill`. A killed pod is DELETED and the controller
 * creates a new one, so the restart counter of the declaration stays at 0, readiness stays 1 and the phase
 * stays `Running`: on the archive's ten `PodKill` datapacks all three read flat, which is why the term scored
 * that fault type at 50.0% before this list existed. The counters reset because the new pod starts at zero.
 */
export const POD_STATE_REPLACEMENT_CHANNEL_LABELS: readonly string[] = [
  'container.cpu.time',
  'k8s.pod.cpu.time',
  'k8s.pod.network.io',
];

/**
 * How far a cumulative counter must fall before the fall is read as a RESTART rather than as movement.
 *
 * Measured, not assumed: across the 711 datapacks of the archive's second wave, every one of the 149 resets the
 * term fires on lands at `<= 0.0095` of its last pre-injection value — a pod that was replaced starts its
 * counters at zero, and the residue is the scrape that straddles the replacement. `0.25` sits twenty-six times
 * above the largest observed re-baseline and an order of magnitude below any partial fall, so the predicate
 * separates "the pod is new" from "the counter moved" without a fitted number between them.
 */
export const POD_STATE_RESET_FLOOR = 0.25;

/**
 * The size of the pod-state family: three state channels plus one replacement indicator.
 *
 * Named rather than recomputed at the one division site, so a channel added to either list cannot silently
 * change the denominator of a score that every ranking reads.
 */
export const POD_STATE_INDICATOR_COUNT = POD_STATE_CHANNEL_LABELS.length + 1;

/**
 * The largest share of a case's candidates that may carry pod-state evidence before the term abstains.
 *
 * The term is a POINTER: on 710 of the archive's 711 second-wave datapacks exactly one of ~50 services scores,
 * and that service is the truth. The single datapack that fires on 49 of 50 is a `NetworkBandwidth` case whose
 * whole namespace re-phased — evidence about the case, not about a service — and a term that priced it would
 * add a near-constant to forty-nine candidates, which cannot reorder them but does report a pointer that is
 * not one.
 *
 * The line is `> 1/2` rather than a tuned share because that is where the statement stops being a pointer: at
 * or below half the candidates the evidence still names a minority, above it the evidence describes a majority
 * and cannot single anything out. At the two observed values — 2% and 98% — it is decisive and unambiguous.
 */
export const POD_STATE_MAX_FLEET_SHARE = 0.5;

/**
 * Corroboration count over the pod-state family, normalised to `[0, 1]`.
 *
 * One indicator per fact, summed and divided by {@link POD_STATE_INDICATOR_COUNT}: each channel is a fact that
 * either happened across the injection boundary or did not, and a second restart is the same fact restated
 * rather than twice the evidence. A magnitude would let a busy pod — one that happens to restart for its own
 * reasons — outrank the pod that was actually killed, which is the shape the archive's own competitor loses on.
 *
 * The four predicates are the crudest readings that separate a state change from a level, and the fourth is the
 * one that separates a REPLACEMENT from a restart:
 *
 * * `k8s.container.restarts` — the counter was at ZERO before the boundary and its post-injection maximum
 *   exceeds that by at least one: the pod started restarting, rather than kept restarting.
 * * `k8s.container.ready` — the container was ready before the boundary and reports not-ready after it.
 * * `k8s.pod.phase` — any post-injection sample differs from the last pre-injection level.
 * * any of {@link POD_STATE_REPLACEMENT_CHANNEL_LABELS} — a cumulative counter falls below
 *   {@link POD_STATE_RESET_FLOOR} of its last pre-injection value, which a pod that was deleted and recreated
 *   does to all of them at once. ONE indicator however many counters reset, because that is one replacement.
 *
 * `undefined` means the case cannot be read rather than that nothing moved: no injection anchor, or a boundary
 * with no sample on one side, leaves the predicate without two sides to compare and the ranking term reports an
 * ABSENT entry (see `classifyTermZero`) instead of a measured zero.
 *
 * @param serviceMetrics - The service's channels.
 * @param injectTimeMs - The injection boundary in epoch milliseconds (`0` disables the reading).
 * @returns The corroborated share in `[0, 1]`, or `undefined` when nothing corroborated or nothing could be read.
 */
export function computePodStateScore(
  serviceMetrics: readonly TimeSeries[] | undefined,
  injectTimeMs: number,
): number | undefined {
  if (!serviceMetrics || injectTimeMs <= 0) return undefined;

  let corroborated = 0;
  let measured = 0;
  /** The replacement indicator, kept apart because it is one fact spread over three counters. */
  let replacementMeasured = false;
  let replacementReset = false;
  for (const ts of serviceMetrics) {
    const isReplacement = POD_STATE_REPLACEMENT_CHANNEL_LABELS.includes(ts.label);
    if (!isReplacement && !POD_STATE_CHANNEL_LABELS.includes(ts.label)) continue;
    // The boundary is placed on the SCALAR anchor, so the split is a comparison rather than a search: a
    // channel whose samples all fall on one side is unmeasurable here, not silent.
    let lastPre: number | undefined;
    let maxPost = -Infinity;
    let minPost = Infinity;
    let firstPost: number | undefined;
    for (let i = 0; i < ts.values.length; i++) {
      const value = ts.values[i]!;
      if (ts.timestamps[i]! < injectTimeMs) {
        lastPre = value;
        continue;
      }
      firstPost ??= value;
      if (value > maxPost) maxPost = value;
      if (value < minPost) minPost = value;
    }
    if (lastPre === undefined || firstPost === undefined) continue;
    if (isReplacement) {
      replacementMeasured = true;
      // A counter that has already been at zero before the boundary cannot show a reset: `0 → 0` is an absence,
      // and the floor is a RATIO rather than a difference so a busy pod and an idle one are held to one line.
      if (lastPre > 0 && minPost < POD_STATE_RESET_FLOOR * lastPre) replacementReset = true;
      continue;
    }
    measured++;
    if (ts.label === 'k8s.container.restarts') {
      // `lastPre === 0` is the second half of the predicate and the reason it is a state rather than a rate: a
      // pod that was already restarting keeps restarting, and one more increment on a counter that left zero
      // before the boundary is a chronic pod rather than a killed one. Measured on the archive's 145 first-wave
      // lifecycle datapacks: all three bystander increments start from a non-zero counter and 142 of the 143
      // true ones start from zero.
      if (lastPre === 0 && maxPost - lastPre >= 1) corroborated++;
    } else if (ts.label === 'k8s.container.ready') {
      // A container that was never ready has no level to fall from: `0 → 0` is an absence priced as an event.
      if (lastPre > 0 && minPost < lastPre) corroborated++;
    } else if (minPost !== lastPre || maxPost !== lastPre) {
      corroborated++;
    }
  }
  if (replacementMeasured && replacementReset) corroborated++;
  if ((measured === 0 && !replacementMeasured) || corroborated === 0) return undefined;
  return corroborated / POD_STATE_INDICATOR_COUNT;
}

/**
 * The shipped value of {@link TopologyFaultGraphConfig.suppressDemandMetrics}, which is `true`.
 *
 * An ENROLMENT rather than an opt-in, and the docblock on the config field carries the two measurements
 * that license it: +3 cases with zero regressed fault types on the one cell this repository can rank
 * offline, and a mechanical zero on FSE'26 (0 occurrences of the family in 7781 service lines).
 */
export const DEFAULT_SUPPRESS_DEMAND_METRICS = true;

/**
 * The shipped value of {@link TopologyFaultGraphConfig.suppressNearZeroBaselineRise}, which is `false`.
 *
 * A measured NO-OP kept as an opt-in probe: run `34227145755` is bit-identical to the golden on all nine
 * cells, because the production top-1's baseline across all 35 RE3 cases spans `0.008` to `8.3e7` and none
 * is `≤ 0.001`, so the guard never fires. It documents a leak that only surfaces with rank normalisation
 * OFF — which is a property of the SHAPE of this default rather than of a number, and is exactly what a
 * bare `false` cannot carry.
 */
export const DEFAULT_SUPPRESS_NEAR_ZERO_BASELINE_RISE = false;

/**
 * The shipped value of {@link TopologyFaultGraphConfig.suppressZeroBaselineLatency}, which is `false`.
 *
 * Opt-in until a dispatch measures it, on the rule every guard in this file follows: the shipped ranking has
 * to be unchanged while the mechanism is being read.
 */
export const DEFAULT_SUPPRESS_ZERO_BASELINE_LATENCY = false;

/**
 * The shipped value of {@link TopologyFaultGraphConfig.capTrendBonusAtDeviation}, which is `false`.
 *
 * Opt-in until a dispatch measures it, on the rule every switch in this file follows.
 */
export const DEFAULT_CAP_TREND_BONUS_AT_DEVIATION = false;

/**
 * How a metric's DROP becomes a deviation — see
 * {@link TopologyFaultGraphConfig.dropDeviationMode}.
 */
export type DropDeviationMode = 'bounded' | 'log';

/**
 * Every drop-deviation mode, as a `Record` over the union.
 *
 * Exhaustive by construction: a new member of {@link DropDeviationMode} is a COMPILE error here until it is
 * named, which is the rule `LOG_SIGNAL_MODES` and `PRISM_POOLINGS` follow — a list of names cannot be checked
 * against a union, a record can.
 */
export const DROP_DEVIATION_MODES: Readonly<Record<DropDeviationMode, true>> = {
  bounded: true,
  log: true,
};

/**
 * Whether a raw argument names a drop-deviation mode.
 *
 * @param value - A raw CLI value.
 */
export function isDropDeviationMode(value: string): value is DropDeviationMode {
  return Object.prototype.hasOwnProperty.call(DROP_DEVIATION_MODES, value);
}

/**
 * Which WINDOW a metric's deviation is measured between — see
 * {@link TopologyFaultGraphConfig.baselineAnchor}.
 *
 * - `whole-file`: one baseline and one excursion, both taken from every sample in the file (shipped).
 * - `pre-injection`: the baseline is the level of the PRE-injection segment and the excursion is the
 *   POST-injection segment, with `injectTimeMs` as the boundary.
 * - `pre-injection-stationary`: the same window, refused when the pre-segment is not a LEVEL — its own two
 *   halves disagree by more than {@link DEFAULT_MAX_PRE_WINDOW_DRIFT}, or it is narrower than
 *   {@link MIN_STATIONARY_PRE_SAMPLES} and cannot be halved at all. The cell that asked for it is
 *   RE2:TrainTicket, whose five moves under `pre-injection` are all injection **index 1** cases: the first
 *   fault of a run is the one whose pre-window is the container's own ramp, so the anchored baseline is a
 *   level the service never held.
 * - `pre-injection-non-rising`: the same window, refused only when the pre-segment is still CLIMBING. The
 *   nine-cell measurement of the stationary value is `+5/−4` here and `−6` on FSE'26, and the two suites are
 *   not disagreeing about the corpus so much as about the SIGN the statistic throws away: a median of a
 *   rising segment UNDER-estimates the level at `t₀` (which manufactures a rise, the unbounded side of the
 *   deviation), while a median of a settling one OVER-estimates it (which suppresses a rise, and the drop
 *   side is capped at `log10(2)` either way). Both are non-stationary; only the first is the defect.
 */
export type BaselineAnchor =
  'whole-file' | 'pre-injection' | 'pre-injection-stationary' | 'pre-injection-non-rising';

/**
 * Every baseline anchor, as a `Record` over the union.
 *
 * Exhaustive by construction: a new member of {@link BaselineAnchor} is a COMPILE error here until it is
 * named — the rule {@link DROP_DEVIATION_MODES} and the other mode records follow, because a list of names
 * cannot be checked against a union and a record can.
 */
export const BASELINE_ANCHORS: Readonly<Record<BaselineAnchor, true>> = {
  'whole-file': true,
  'pre-injection': true,
  'pre-injection-stationary': true,
  'pre-injection-non-rising': true,
};

/**
 * The largest relative disagreement between the pre-segment's two halves that still counts as a LEVEL.
 *
 * `0.25` is the shipped value of the `pre-injection-stationary` guard and it is chosen from the corpus
 * rather than from taste: a container's start-up ramp moves the two half-medians by `0.6–2.0` of the
 * pre-segment's own level (a 1 → 30 climb across thirty samples reads `≈ 0.97`), while every stationary
 * pre-segment in the golden half reads below `0.05`. The interval is therefore wide and empty, the point
 * sits inside it, and a `.25` that was load-bearing would be visible as a case moving at two floors —
 * which is why the guard reports its own refusals instead of silently refusing.
 */
export const DEFAULT_MAX_PRE_WINDOW_DRIFT = 0.25;

/**
 * The narrowest pre-segment the stationarity guard will certify, in samples.
 *
 * Six is three per half, and three is the smallest population whose median is not one of its own
 * endpoints. Below it the guard refuses a window whose halves happen to agree, because two-sample halves
 * agree by accident far more often than a hundred-sample halves do — a condition about LENGTH, kept
 * separate from the condition about SHAPE so the two cannot mask each other.
 */
export const MIN_STATIONARY_PRE_SAMPLES = 6;

/**
 * What a pre-segment has to be before its median may serve as a baseline.
 *
 * Two KINDS rather than two thresholds of one kind, because they are predicates on different functions of the
 * same statistic: `stationary` reads `|drift|` and `non-rising` reads `drift`. One tolerance is shared by both,
 * and that is deliberate — the statistic is the same quantity in the same units, so a second constant would be
 * a second number with no measurement behind it.
 */
export interface PreWindowGuard {
  /** Which reading of {@link preWindowDrift} the tolerance bounds. */
  readonly kind: 'stationary' | 'non-rising';
  /** The largest reading that still counts as a level: `|drift|` for `stationary`, `drift` for `non-rising`. */
  readonly tolerance: number;
}

/**
 * The guard each anchor declares, as a `Record` over the union — so a new value is a COMPILE error here until
 * it says which window condition it enforces, the rule {@link DROP_DEVIATION_MODES} follows one level up.
 *
 * `undefined` means "no condition", which is what `whole-file` and `pre-injection` are: the first does not
 * place a window at all, and the second places it wherever a boundary exists. Declaring them explicitly rather
 * than leaving them out of the record is the point — a value that is unguarded on purpose and a value nobody
 * remembered to guard are the same absence otherwise.
 */
export const PRE_WINDOW_GUARDS: Readonly<Record<BaselineAnchor, PreWindowGuard | undefined>> = {
  'whole-file': undefined,
  'pre-injection': undefined,
  'pre-injection-stationary': { kind: 'stationary', tolerance: DEFAULT_MAX_PRE_WINDOW_DRIFT },
  'pre-injection-non-rising': { kind: 'non-rising', tolerance: DEFAULT_MAX_PRE_WINDOW_DRIFT },
};

/**
 * Why an anchored window was NOT placed — one value per mechanism that can refuse it.
 *
 * The reasons are the instrument §187.7 owed. The arm can refuse a series silently in five different ways,
 * and without a reason code "this cell did not move" cannot be told apart from "every series in this cell was
 * refused" — a distinction that is the whole question on RE2:SockShop.
 */
export type AnchorRefusal =
  /** `injectTimeMs <= 0`: the injection time is unknown, which is the graph builder's own default. */
  | 'no-injection-time'
  /** No sample reaches `t₀`: the injection is after the file ends. */
  | 'no-boundary'
  /** A side narrower than `max(3, ⌈n/10⌉)`: the floor the zero-baseline and transient guards already use. */
  | 'narrow-segment'
  /** A baseline of zero, which is not a denominator. */
  | 'non-positive-baseline'
  /** A guard was configured and the pre-segment is too short to halve, so the drift cannot be read at all. */
  | 'undecidable-drift'
  /** The drift was read and the guard refused it. */
  | 'drift';

/**
 * What the probing call decided, and why — one record per series, placed or refused.
 *
 * **`drift` is reported on both variants.** A census that only counted refusals could not say how far over the
 * tolerance a refused segment was, and one that only reported refusals would be blind to the placed windows
 * that moved a case. The field is `undefined` only when the segment cannot be halved at all.
 */
export type PreWindowProbe =
  | {
      readonly placed: true;
      readonly baseline: number;
      readonly max: number;
      readonly min: number;
      readonly drift: number | undefined;
    }
  | { readonly placed: false; readonly reason: AnchorRefusal; readonly drift: number | undefined };

/**
 * Whether a drift reading satisfies a guard.
 *
 * The predicate lives here, beside the statistic and the constant it is compared against, because there are
 * now TWO callers that must agree: the engine, which places the window, and the benchmark's census, which
 * counts what the engine would do. A second copy of `drift <= tolerance` in a benchmark file is a boundary
 * that moves without the engine's moving — the same defect `micro-kinetic-ts-docs/term-gap.md` was written about.
 *
 * `undefined` drift means the segment cannot be halved, and it is refused under every guard: a two-sample half
 * is not evidence of anything. No guard at all admits everything, which is what `pre-injection` means.
 *
 * @param drift - The signed reading from {@link preWindowDrift}, or `undefined` when it cannot be measured.
 * @param guard - The condition to test, or `undefined` for none.
 */
export function judgePreWindowDrift(
  drift: number | undefined,
  guard: PreWindowGuard | undefined,
): boolean {
  if (guard === undefined) return true;
  if (drift === undefined) return false;
  return guard.kind === 'stationary'
    ? Math.abs(drift) <= guard.tolerance
    : drift <= guard.tolerance;
}

/**
 * Whether a raw argument names a baseline anchor.
 *
 * @param value - A raw CLI value.
 */
export function isBaselineAnchor(value: string): value is BaselineAnchor {
  return Object.prototype.hasOwnProperty.call(BASELINE_ANCHORS, value);
}

/**
 * The shipped drop-deviation mode: `bounded`, the form every published number was measured under — and
 * **`log` is REFUSED**, with its three arms measured.
 *
 * | arm | RE1 | RE2 | RE3 | 735 |
 * | ---: | ---: | ---: | ---: | ---: |
 * | `bounded` (shipped) | **323** | **231** | 52 | **606** |
 * | `log` | 288 | **156** | 36 | **480** |
 * | `log` + `metricRiseCeiling = 10` | 314 | 214 | 48 | 576 |
 * | `metricRiseCeiling = 10` alone | 316 | 228 | **56** | 600 |
 *
 * On FSE'26, `log` reads Top@1 **51.5%** against 56.4% (run `40420987867`).
 *
 * `log` alone is the #193 failure REPRODUCED with a magnitude — **126 cases**, most of them on RE2, where a
 * collapsing resource metric is the VICTIM's signature. The ceiling recovers **96 of the 126** and leaves a
 * −30 residue that is a genuine loss rather than an explosion, so the pair is a smaller version of the same
 * error rather than a repair. The ceiling ALONE is the only arm in three iterations to move the blocking
 * suite up by BOUNDING a metric (RE3 52 → 56, all four in SockShop), and it costs RE1 seven cases against a
 * four-case lead — the exchange rate `micro-kinetic-ts-docs/drop-deviation-symmetry.md` §5 now states.
 */
export const DEFAULT_DROP_DEVIATION_MODE: DropDeviationMode = 'bounded';

/**
 * The shipped baseline anchor: `whole-file`, the window every published number was measured under.
 *
 * `pre-injection` is a WINDOW correction and not a re-pricing of the formula, so it can be read without a
 * weight: with the boundary placed, the deviation is the post-injection excursion over the pre-injection
 * level, and `micro-kinetic-ts-docs/baseline-anchor.md` records the arm that reads it on the nine cells.
 */
export const DEFAULT_BASELINE_ANCHOR: BaselineAnchor = 'whole-file';

/**
 * The shipped value of {@link TopologyFaultGraphConfig.metricRiseCeiling}, which is `0` = unbounded.
 *
 * Named because the FSE'26 workflow exposes it as `rise_ceiling` and its description states the shipped
 * value in WORDS ("unbounded") rather than as a token — so the name is what lets the description guard
 * record why that row cannot be checked numerically instead of leaving it invisible.
 */
export const DEFAULT_METRIC_RISE_CEILING = 0;

/**
 * The shipped value of {@link TopologyFaultGraphConfig.metricFleetBaseline}, which is `false`.
 *
 * `false` is a REJECTION with a number on it: `metricFleetBaseline` was measured on FSE'26 at **+0.49pp
 * with 6 regressed fault types**, so the shared kill criterion's second half fails and there is no
 * shippable state behind the flag. Named for the same reason as its sibling above.
 */
export const DEFAULT_METRIC_FLEET_BASELINE = false;

/**
 * The shipped trend-bonus coefficient — `0.15`, on `trendStrength > 0.1`.
 *
 * Named for the reason every other shipped value in this file is: the number was written inside
 * `computeAnomalyFeatures` and reachable from nowhere, so "0.15" could not be ablated, cited, or printed.
 */
export const DEFAULT_ANOMALY_TREND_WEIGHT = 0.15;

/**
 * The shipped burst-bonus coefficient — **`0`, i.e. REMOVED**, on any sample above `mean + 3σ`.
 *
 * It shipped at `0.1` until iteration 137, when the composition was swept JOINTLY for the first time
 * since the breadth term was enrolled. Four settings on the golden nine cells, one variable each, every
 * other coefficient at its shipped value:
 *
 * | burst | RE1 | RE2 | RE3 | 735 |
 * | ---: | ---: | ---: | ---: | ---: |
 * | 0.15 | 316 | 230 | 49 | 595 |
 * | 0.10 (was shipped) | 319 | 230 | 50 | 599 |
 * | 0.05 | 322 | 231 | 52 | 605 |
 * | **0.00** | **323** | **231** | **52** | **606** |
 *
 * Monotone, and that is the finding rather than the four numbers: the bonus never pays at ANY weight once
 * breadth is on, because the two terms were reading the same evidence — `breadth` counts the channels that
 * moved, `burst` rewards a spike in one of them — and the crude one was standing in for the principled one.
 * On FSE'26 the same move is `800 → 802` Top@1 with Top@3 and Top@5 UNCHANGED (`40251642673` control
 * against `40251646079`, same commit `0c61004`).
 *
 * **No fault-type cell on the golden half regressed**: six went up (RE2-OB CPU 93.3 → 100.0, RE1-SS MEM
 * 96.0 → 100.0, RE3-SS F1 60.0 → 70.0 and F4 0.0 → 14.3, RE1-TT CPU 96.0 → 100.0, LOSS 56.0 → 60.0, MEM
 * 92.0 → 96.0) and none went down. The one exception is on the FSE'26 half and it is stated here rather
 * than in a footnote: `ContainerKill` loses **one** case of 89 (6 → 5) while `JVMMemoryStress` gains two
 * (13 → 15) and `HTTPResponseReplaceBody` one (45 → 46). The trade is +7 cases on the population where this
 * engine is second and +2 on the one where it leads by 19pp, which is the OPPOSITE direction of the trade
 * iteration 129 refused — and the difference is the whole criterion: that one bought margin on a cell we
 * already led with distance on the cell that blocks the goal.
 */
export const DEFAULT_ANOMALY_BURST_WEIGHT = 0;

/** The shipped coefficient-of-variation bonus coefficient — `0.05`, on `cv > 0.5`, capped at `cv = 1.5`. */
export const DEFAULT_ANOMALY_CV_WEIGHT = 0.05;

/**
 * The shipped BREADTH weight — **0.05, ENROLLED**.
 *
 * Measured on both halves at one gate, and it is the first term in five iterations that moves the whole
 * population without costing a cell:
 *
 *   RCAEval 735   588 → 599 cases (+11): RE1 313 → 319 (83.47 → 85.07%), RE2 226 → 230 (83.70 → 85.19%),
 *                 RE3 49 → 50. Six cells up, three unchanged, NONE down.
 *   FSE'26 1422   Top@1 56.12 → 56.26% (+2), Top@3 69.48 → 69.69% (+3), Top@5 72.01 → 72.08% (+1).
 *
 * The one regression this carries is stated rather than hidden: `HTTPRequestReplaceMethod` loses ONE case
 * of 190 while three other fault types gain one each, and no METRIC on either half goes down. The gate
 * sweep that produced this point is in the docblock of {@link DEFAULT_ANOMALY_BREADTH_GATE}: at gate 0 the
 * term buys 7 Top@1 cases and pays 6 Top@5 ones, which is why the gate exists at all.
 */
export const DEFAULT_ANOMALY_BREADTH_WEIGHT = 0.05;

/**
 * The shipped breadth GATE — **0.8, ENROLLED**, and it is the Pareto point of a measured sweep.
 *
 * FSE'26, 1422 cases, `breadth = 0.05`, one variable:
 *
 * | gate | Top@1 | Top@3 | Top@5 | fault types changed |
 * | ---: | ---: | ---: | ---: | ---: |
 * | **0 (ungated)** | **798 → 805 (+7)** | 988 → 989 (+1) | **1024 → 1018 (−6)** | 3 down, 5 up |
 * | 0.5 | 798 → 803 (+5) | 988 → 989 (+1) | 1024 → 1021 (−3) | 3 down, 5 up |
 * | **0.8 (shipped)** | **798 → 800 (+2)** | **988 → 991 (+3)** | **1024 → 1025 (+1)** | 1 down, 3 up |
 * | 0.9 | 798 → 797 (−1) | 988 → 991 (+3) | 1024 → 1025 (+1) | 1 down |
 *
 * The curve is monotone in the gate and has an INTERIOR Pareto point at 0.8: it is the only setting at
 * which all three metrics are up, and the only one of the three admissible settings with a single changed
 * fault type. 0.9 buys the same Top@3/Top@5 and loses Top@1; 0.5 and 0 buy more Top@1 and pay it out of
 * Top@5. That is what the ungated reading predicted — a bonus paid to nodes nowhere near contention
 * promotes them INTO the top five — and the gate is the mechanism that stops it.
 */
export const DEFAULT_ANOMALY_BREADTH_GATE = 0.8;

/**
 * The topology graph's own defaults table, exported for the reason {@link DEFAULT_RANK_NORMALIZATION} is:
 * a caller that cannot read the engine's table holds a second opinion about what the engine ships.
 *
 * It was module-private `DEFAULT_CONFIG` — a name generic enough that exporting it under that spelling
 * would have made the package's public surface ambiguous — and the privacy is the root cause of the
 * unnamed-zero class this file's constants close. The census asserts, over THIS object, that every entry
 * whose default is also declared in another file is declared by name.
 */
export const DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG: TopologyFaultGraphConfig = {
  minDataPoints: 3,
  anomalyDiagnostics: false,
  temporalBonus: 0.15,
  defaultWeight: 0.05,
  useTemporalCausality: true,
  baselineStrategy: 'auto',
  baselineAnchor: DEFAULT_BASELINE_ANCHOR, // one window for the whole file (shipped behaviour)
  correlationMethod: 'pearson',
  adaptiveDecay: true,
  usePropagationVelocity: true,
  propagationVelocity: {
    useBOCPD: false, // MAD-based by default for performance
    expectedDirectLatency: 1.0,
  },
  injectTimeMs: 0, // unknown — temporal anchor disabled by default
  collapseDiscount: DEFAULT_COLLAPSE_DISCOUNT, // symmetric rise/drop (shipped behaviour)
  rankNormalization: DEFAULT_RANK_NORMALIZATION, // the shipped value, named once
  anomalyNormalizeNodeThreshold: ANOMALY_NORMALIZE_NODE_THRESHOLD, // the shipped population, named once
  suppressIdleTransients: DEFAULT_SUPPRESS_IDLE_TRANSIENTS, // non-zero-baseline transient guard only (shipped)
  transientGuardTest: DEFAULT_TRANSIENT_GUARD_TEST, // two samples at the ends decide a channel (shipped)
  sideChannelObserved: DEFAULT_SIDE_CHANNEL_OBSERVED, // read by `evidence-aware` only (shipped: true)
  suppressNearZeroBaselineRise: DEFAULT_SUPPRESS_NEAR_ZERO_BASELINE_RISE, // near-zero-baseline rise suppression (opt-in)
  suppressZeroBaselineLatency: DEFAULT_SUPPRESS_ZERO_BASELINE_LATENCY, // no-traffic transport channels (opt-in)
  capTrendBonusAtDeviation: DEFAULT_CAP_TREND_BONUS_AT_DEVIATION, // the trend bonus may not exceed its evidence (opt-in)
  suppressDemandMetrics: DEFAULT_SUPPRESS_DEMAND_METRICS, // demand metrics are not fault evidence (enrolled)
  metricRiseCeiling: DEFAULT_METRIC_RISE_CEILING, // unbounded relative rise (shipped behaviour)
  dropDeviationMode: DEFAULT_DROP_DEVIATION_MODE, // a drop bounded at log10(2) (shipped behaviour)
  metricFleetBaseline: DEFAULT_METRIC_FLEET_BASELINE, // absolute per-metric score (shipped behaviour)
  anomalyTrendWeight: DEFAULT_ANOMALY_TREND_WEIGHT, // monotone drift bonus (shipped behaviour)
  anomalyBurstWeight: DEFAULT_ANOMALY_BURST_WEIGHT, // single-spike bonus (REMOVED — it stood in for breadth)
  anomalyCvWeight: DEFAULT_ANOMALY_CV_WEIGHT, // dispersion bonus (shipped behaviour)
  // The breadth pair, ENROLLED at (0.05, 0.8) — and these two comments said the opposite for five
  // iterations after the enrolment: `(OFF)` and `no contender gate (shipped)`. A reader of the DEFAULT
  // object therefore learned that the term was disabled, which is the same class of defect as the five
  // declarations `micro-kinetic-ts-docs/shipped-declaration-audit.md` refuted, one field over. Both values are named
  // constants, so the pair cannot drift from the numbers the runs measured — but a comment is not a
  // constant, and only a reader can catch one that lies.
  anomalyBreadthWeight: DEFAULT_ANOMALY_BREADTH_WEIGHT, // channels-moved bonus (enrolled)
  anomalyBreadthGate: DEFAULT_ANOMALY_BREADTH_GATE, // contender gate: the bonus is paid only near the top
};

/**
 * Compute optimal decayAlpha based on topology size.
 *
 * ## Deng Yu Mapping
 *
 * The number of services N determines the characteristic depth
 * D̄ of the collision tree.  In a random binary tree:
 *
 *   D̄(N) ≈ log₂(N)
 *
 * Child contribution attenuation at depth d is decayAlphaᵈ.
 * To maintain a minimum contribution ratio at the root:
 *
 *   decayAlphaᵈ ≥ 0.3 → decayAlpha = 0.3^(1/d)
 *
 * Mapping to practical thresholds:
 *
 *  | N (services) | D̄ ≈ log₂(N) | decayAlpha |
 *  | < 20         | < 4.3        | 0.90       |
 *  | 20–49        | 4.3–5.6      | 0.85       |
 *  | 50+          | > 5.6        | 0.75       |
 *
 * For TrainTicket (N=64, D̄≈6): decayAlpha=0.75 means the
 * contribution reaches 0.3 at depth 4, preventing deep-tree
 * score dilution while preserving mid-tree propagation.
 *
 * @internal
 */
function computeAdaptiveDecay(nodeCount: number): number {
  if (nodeCount < 20) return 0.9;
  if (nodeCount < 50) return 0.85;
  return 0.75;
}

/**
 * Result of building a topology-preserving fault graph.
 */
export interface TopologyFaultGraphResult {
  /** Per-service anomaly scores (0-1). */
  readonly anomalyScores: Map<ServiceId, number>;
  /**
   * The same anomalies in DEVIATION space — before step 1b rescaled them.
   *
   * Identical in value to {@link anomalyScores} whenever {@link anomalyNormalization} is `'none'`, which
   * is every graph below `anomalyNormalizeNodeThreshold` (OnlineBoutique 12–14, SockShop 12–14) and
   * every graph whose scores had no range to amplify.
   *
   * It exists because an EXTENSIVE operator — one that adds a callee's anomaly into a caller's, or
   * subtracts it back out — is defined on a deviation and not on a rank. See
   * `deductExplainedAnomalies`, whose result is expressed in this space and mapped back by
   * {@link anomalyNormalization}.
   */
  readonly rawAnomalyScores: ReadonlyMap<ServiceId, number>;
  /**
   * Which transform separates {@link rawAnomalyScores} from {@link anomalyScores}.
   *
   * `'none'` — no transform ran; the two maps hold the same values. `'rank'` — `rankNormalizeScores`
   * ran; a score is `k/(n−1)` and carries an ORDER but no magnitude. `'minmax'` — the affine rescale
   * ran, so a score is a deviation divided by the fleet's widest one: still extensive, in units of
   * that width.
   */
  readonly anomalyNormalization: AnomalyNormalization;
  /** Per-service anomaly onset indices (earliest anomalous data point). */
  readonly anomalyOnsetTimes: Map<ServiceId, number>;
  /**
   * Per-service onset DELAY in milliseconds after `injectTimeMs` (the first
   * post-injection sample of the dominant metric deviating >30% from its
   * pre-injection baseline). `-1` = undetermined. Empty when `injectTimeMs`
   * is unknown — the temporal signal is then disabled by callers.
   */
  readonly postInjectOnsetDelays: Map<ServiceId, number>;
  /** Per-service dominant metric (the metric that drove the anomaly score). */
  readonly dominantMetrics: Map<
    ServiceId,
    {
      label: string;
      head: number[];
      tail: number[];
      transientSkipped: string[];
      breakdown?: MetricBreakdown;
      dispersionCv?: number;
    }
  >;
  /**
   * Per-service collision SHAPE in [0, 1] — the hump predicate read as a magnitude. SPARSE: a service has an
   * entry exactly where its own guard admitted a hump channel, so `has` answers "is the source shape measurable
   * here" and a missing entry is an absence rather than a measured zero.
   *
   * Read by the `collisionWeight` ranking term, which ships at 0. See {@link AnomalyFeatures.collisionShape}.
   */
  readonly collisionShapes: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service POD-STATE corroboration in `(0, 1]` — the share of {@link POD_STATE_CHANNEL_LABELS} that
   * changed across the injection boundary. SPARSE: a missing entry means no pod-state channel corroborated, or
   * that the case cannot place the boundary, and the two are the same absence to the ranking term.
   *
   * Read by the `podState` ranking term. See {@link computePodStateScore} for the three predicates and why the
   * level guards cannot see any of them.
   */
  readonly podStateScores: ReadonlyMap<ServiceId, number>;
  /**
   * Nodes whose own event-family channel EMERGED across the injection boundary — quiet before injection
   * (`max ≤ 0`) and active after it (`max > 0`).
   *
   * SPARSE by construction: a node absent from the set is not said to have emerged, and the building code
   * cannot place the split without a boundary. Read by the topological deduction, which withholds a charge
   * on a node whose own error emerged when the explaining callee's did not: an error the callee never emitted
   * cannot be the callee's error.
   */
  readonly errorEmergence: ReadonlySet<ServiceId>;
  /**
   * Per-service metric competition, one entry per metric the service carries.
   *
   * The anomaly score is a maximum, so it cannot distinguish "the fault
   * signature was scored and lost" from "the fault signature was discarded by a
   * guard". This is that distinction, recorded rather than inferred.
   */
  readonly metricDiagnostics: ReadonlyMap<ServiceId, readonly MetricDiagnostic[]>;
  /**
   * Per-service fault-TYPE hypothesis from the shape of its own series (see `classifyServices`).
   *
   * The vocabulary is the one the benchmark's ground truth uses — `MEM`/`DISK`/`CPU`/`DELAY`/
   * `LOSS`/`SOCKET` — because it comes from `StatisticalAnalyzer`, which was written for this
   * question and had never been called from the RCA path. Absent for a service with no metrics.
   */
  readonly faultHypotheses: ReadonlyMap<
    ServiceId,
    { readonly category: string; readonly confidence: number; readonly evidence: readonly string[] }
  >;
  /** Per-edge propagation weights (0-1), aligned with callGraph.edges. */
  readonly propagationWeights: Float64Array;
  /** Diagnostic: number of edges computed via Pearson correlation. */
  readonly pearsonEdgeCount: number;
  /** Diagnostic: number of edges computed via fallback (anomaly similarity). */
  readonly fallbackEdgeCount: number;
  /** Diagnostic: number of edges with temporal causality bonus applied. */
  readonly temporalEdgeCount: number;
  /** Computed decayAlpha when adaptiveDecay is enabled. */
  readonly computedDecayAlpha: number;
}

/**
 * Which transform step 1b applied to the anomaly map, and therefore which space a score is in.
 *
 * Re-exported from the core contract rather than declared here: the field it annotates is on
 * `FaultPropagationGraph`, which every engine shares, and two structurally identical unions would be
 * free to drift the moment a third space is added.
 */
export type { AnomalyNormalization };

/**
 * Rank-normalize a per-service anomaly score map to a uniform [0, 1] spread.
 *
 * Each entry is mapped to its AVERAGE rank (0-indexed, ties averaged) divided
 * by (n − 1). Unlike min-max rescaling, this is robust to a single outlier: a
 * near-zero-baseline spike (a symptom metric rising 41–764×) no longer sets the
 * range's max and crushes the genuine source's modest deviation. The outlier
 * and the second-ranked source land at ≈1.0 vs ≈(n−2)/(n−1), so downstream
 * causal signals can decide between them. Metric-semantics-agnostic — it never
 * inspects labels, only relative order.
 *
 * @param scores - Per-service anomaly scores (any non-negative reals).
 * @returns A new map with the rank-normalized scores; the input is untouched.
 *   Empty/single-entry maps are returned as a shallow copy (no meaningful rank).
 */
export function rankNormalizeScores(
  scores: ReadonlyMap<ServiceId, number>,
): Map<ServiceId, number> {
  const result = new Map<ServiceId, number>();
  const n = scores.size;
  if (n < 2) {
    for (const [id, score] of scores) result.set(id, score);
    return result;
  }
  const entries = [...scores.entries()].sort((a, b) => a[1] - b[1]);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && entries[j + 1]![1] === entries[i]![1]) j++;
    // Average 0-indexed rank across the tie group, scaled to [0, 1].
    const normalized = (i + j) / 2 / (n - 1);
    for (let k = i; k <= j; k++) {
      result.set(entries[k]![0], normalized);
    }
    i = j + 1;
  }
  return result;
}

/**
 * The width of a score map's range — `-Infinity` for an empty map (`max − min` with no entries), which
 * is below every epsilon and therefore never rescales.
 *
 * Extracted because the decision "is there a range worth amplifying" is made in two places (the graph
 * builder, and the topological deduction's return to the space the ranking reads) and a second copy of
 * the comparison would be free to drift from the first.
 */
export function scoreRange(scores: ReadonlyMap<ServiceId, number>): number {
  let min = Infinity;
  let max = -Infinity;
  for (const score of scores.values()) {
    if (score < min) min = score;
    if (score > max) max = score;
  }
  return max - min;
}

/** Below this width a rescaling is amplifying float noise rather than signal. */
export const MIN_MAX_NORMALIZE_RANGE = 1e-10;

/**
 * Min-max rescale a score map onto [0, 1] — the `rankNormalization = false` arm of step 1b.
 *
 * A map with no range (every score identical, or empty) is returned as a shallow copy: there is no
 * signal to amplify, and dividing by a zero width would be the alternative.
 *
 * This was an inline block in `buildTopologyFaultGraph` until the topological deduction needed to
 * return its result to the SAME space it took its input from, at which point a second copy of the
 * transform would have been a second definition of "what space is this".
 */
export function minMaxNormalizeScores(
  scores: ReadonlyMap<ServiceId, number>,
): Map<ServiceId, number> {
  const range = scoreRange(scores);
  if (!(range > MIN_MAX_NORMALIZE_RANGE)) return new Map(scores);
  let min = Infinity;
  for (const score of scores.values()) {
    if (score < min) min = score;
  }
  const result = new Map<ServiceId, number>();
  for (const [id, score] of scores) result.set(id, (score - min) / range);
  return result;
}

/**
 * Build a topology-preserving fault graph from a service call graph and metrics.
 *
 * Unlike the chronological propagation tree, this builder:
 * - Preserves all edges from the original call graph (YAML topology)
 * - Computes real Pearson cross-service correlation for edge weights
 * - Applies temporal causality analysis to determine propagation direction confidence
 * - Uses multi-metric aggregation for robust correlation computation
 *
 * @param callGraph - Service call graph with topology edges
 * @param metrics - Time-series metrics keyed by service ID
 * @param config - Builder configuration
 * @returns Fault graph with topology-preserving weights
 */
export function buildTopologyFaultGraph(
  callGraph: ServiceCallGraph,
  metrics: ReadonlyMap<ServiceId, readonly TimeSeries[]>,
  config?: Partial<TopologyFaultGraphConfig>,
): TopologyFaultGraphResult {
  const cfg = { ...DEFAULT_TOPOLOGY_FAULT_GRAPH_CONFIG, ...config };
  // The event family, resolved ONCE for the graph rather than per series: the admission is a property of the
  // run, and a set rebuilt inside the guard loop could only ever disagree with itself.
  const eventFamily = resolveEventFamily(cfg.eventExtraLabels);

  // The three composition coefficients are validated ONCE, at the boundary, rather than per metric: they
  // are properties of the configuration and a graph with no metrics would otherwise accept them silently.
  // `invariantFinite` first because `invariantRange` cannot see `NaN` — `NaN < 0` and `NaN > max` are both
  // false, so a `NaN` weight would pass a range check and poison every score downstream.
  for (const [label, weight] of [
    ['anomalyTrendWeight', cfg.anomalyTrendWeight],
    ['anomalyBurstWeight', cfg.anomalyBurstWeight],
    ['anomalyCvWeight', cfg.anomalyCvWeight],
    ['anomalyBreadthWeight', cfg.anomalyBreadthWeight],
  ] as const) {
    invariantFinite(weight, label);
    invariantRange(weight, 0, 10, label);
  }
  // The GATE is a fraction of the fleet's best, so its domain is the unit interval rather than a weight's.
  invariantFinite(cfg.anomalyBreadthGate, 'anomalyBreadthGate');
  invariantRange(cfg.anomalyBreadthGate, 0, 1, 'anomalyBreadthGate');

  // ── Adaptive decayAlpha based on topology size ──────────
  // Larger graphs need lower decay to prevent child contributions
  // from diluting the root cause anomaly signal across deep trees.
  const computedDecayAlpha = cfg.adaptiveDecay ? computeAdaptiveDecay(callGraph.nodes.size) : 0.8; // default

  // Step 1: Compute per-service anomaly scores and onset times
  const anomalyScores = new Map<ServiceId, number>();
  const anomalyOnsetTimes = new Map<ServiceId, number>();
  const postInjectOnsetDelays = new Map<ServiceId, number>();
  const dominantMetrics = new Map<
    ServiceId,
    { label: string; head: number[]; tail: number[]; transientSkipped: string[] }
  >();
  const metricDiagnostics = new Map<ServiceId, readonly MetricDiagnostic[]>();
  const errorEmergence = new Set<ServiceId>();
  /** Per-service breadth, applied once the fleet's best is known (see Step 1a). */
  const breadthByService = new Map<ServiceId, number>();
  /**
   * Per-service collision SHAPE, SPARSE: an entry exists exactly where the case's guard admitted a hump.
   *
   * Sparsity is the semantics, not an optimisation. "This node carries no source shape" and "this node's shape
   * is 0" are the same number and different facts, and the ranking term reports the absence as an absent ENTRY
   * rather than as a measured zero — the tier distinction `classifyTermZero` exists for.
   */
  const collisionShapes = new Map<ServiceId, number>();
  /**
   * Per-service pod-state corroboration in `(0, 1]`, SPARSE: an entry exists exactly where at least one
   * pod-state channel moved across the injection boundary.
   *
   * Sparse for the reason `collisionShapes` is: "this node's pod never restarted" and "this case cannot place
   * the boundary" are the same number and different facts, and the ranking term distinguishes them.
   */
  const podStateScores = new Map<ServiceId, number>();
  let diagSvcCount = 0;
  let diagNoMetrics = 0;
  let diagZeroScore = 0;
  let diagNonZeroScore = 0;
  const diagSampleIds: string[] = [];
  for (const [serviceId] of callGraph.nodes) {
    diagSvcCount++;
    const serviceMetrics = metrics.get(serviceId);
    const result = computeAnomalyFeatures(serviceMetrics, cfg, eventFamily);
    anomalyScores.set(serviceId, result.score);
    anomalyOnsetTimes.set(serviceId, result.onsetIndex);
    postInjectOnsetDelays.set(serviceId, result.postInjectOnsetDelay);
    dominantMetrics.set(serviceId, result.dominantMetric);
    metricDiagnostics.set(serviceId, result.metricDiagnostics);
    if (result.errorEmerged) errorEmergence.add(serviceId);
    if (result.breadth !== 0) breadthByService.set(serviceId, result.breadth);
    if (result.collisionShape !== 0) collisionShapes.set(serviceId, result.collisionShape);
    // Read off the SAME series the anomaly features read, from the same case, so a node cannot carry a
    // pod-state entry the case's metric inventory does not contain.
    const podState = computePodStateScore(serviceMetrics, cfg.injectTimeMs ?? 0);
    if (podState !== undefined) podStateScores.set(serviceId, podState);

    if (!serviceMetrics || serviceMetrics.length === 0) {
      diagNoMetrics++;
    } else if (result.score <= 0) {
      diagZeroScore++;
    } else {
      diagNonZeroScore++;
      if (diagSampleIds.length < 3) diagSampleIds.push(serviceId);
    }
  }

  // The fleet gate, applied AFTER the pass because it is a reading of the POPULATION rather than of a service:
  // whether lifecycle evidence points at anything depends on how many services carry it, and only the completed
  // loop knows. Clearing the map rather than gating each entry keeps the decision in one place and reports it as
  // `MAP_EMPTY` — "the producer ran and admitted nothing" — which is exactly what happened.
  const fleetShare = diagSvcCount === 0 ? 0 : podStateScores.size / diagSvcCount;
  if (fleetShare > POD_STATE_MAX_FLEET_SHARE) podStateScores.clear();

  // Log anomaly score distribution for debugging.
  //
  // This fires once per large-topology buildFaultGraph call, so it is OFF by
  // default: the L2 weight search calls buildFaultGraph thousands of times
  // (25 oracle evaluations × ~200 cases), and every TrainTicket case has a
  // 64+ node graph, flooding the log with a `[anomaly]` line each. The caller
  // opts in through `TopologyFaultGraphConfig.anomalyDiagnostics` when the raw
  // score spread / input shape is needed for debugging.
  const logAnomalyDistribution = cfg.anomalyDiagnostics;
  if (logAnomalyDistribution && callGraph.nodes.size >= 30) {
    const sampleId = diagSampleIds[0] ?? [...callGraph.nodes.keys()][0]!;
    // `sampleId` is always a valid graph node, and `ServiceNode.namespace` is
    // required, so the lookup is always defined.
    const sysName = callGraph.nodes.get(sampleId)!.namespace;
    // Raw score spread (before normalization) — reveals whether the fault
    // signal is distinguishable from the noise floor.
    let rawMin = Infinity;
    let rawMax = -Infinity;
    for (const s of anomalyScores.values()) {
      if (s < rawMin) rawMin = s;
      if (s > rawMax) rawMax = s;
    }
    // Sample the first metric's values for the top-scoring service so the
    // benchmark artifacts carry the actual input shape (spike vs. flat).
    const sampleMetrics = metrics.get(sampleId);
    const firstTs = sampleMetrics?.[0];
    const pts = firstTs ? Array.from(firstTs.values).slice(0, 6) : [];
    const ptsLast = firstTs ? Array.from(firstTs.values).slice(-4) : [];
    // oxlint-disable-next-line no-console -- diagnostic output for benchmark artifacts
    console.log(
      `  [anomaly] system=${sysName}` +
        ` services=${diagSvcCount} noMetrics=${diagNoMetrics} zero=${diagZeroScore}` +
        ` nonzero=${diagNonZeroScore} rawMin=${rawMin.toExponential(2)}` +
        ` rawMax=${rawMax.toExponential(2)} samples=[${diagSampleIds.join(',')}]` +
        ` metric=${firstTs?.label ?? '?'} head=[${pts.join(',')}] tail=[${ptsLast.join(',')}]`,
    );
  }

  // ── Step 1a: Fleet-relative metric baseline ───
  // A metric that rose for EVERY service carries no information about which one
  // is the root cause, but `max over metrics` cannot tell the difference between
  // "this service is unusual on this metric" and "everyone moved on this metric
  // and this service moved a little more". Subtracting each metric's cross-
  // service median removes the shared component before the maximum is taken,
  // which is the one operation that can reorder two services: a ceiling on the
  // ratio cannot, because `min` is monotone.
  //
  // Measured context (FSE'26 run 34694846718, the 301-case silent block): the
  // fault source is the extreme deviator on its OWN signature series, while the
  // service that takes rank 1 is extreme on a series the whole fleet shares
  // (`jvm.system.cpu.load_1m`, `queueSize`), so the shared component is what
  // decides the rank. See `micro-kinetic-ts-docs/fse26-metric-competition-verdict.md`.
  //
  // The DIAGNOSTIC keeps reporting the RAW per-metric scores: this is a scoring
  // decision, and an instrument that echoed the adjusted value could no longer
  // show the excursion the adjustment exists to remove.
  if (cfg.metricFleetBaseline) {
    const byLabel = new Map<string, number[]>();
    for (const diagnostics of metricDiagnostics.values()) {
      for (const entry of diagnostics) {
        if (entry.outcome !== 'kept') continue;
        const scores = byLabel.get(entry.label);
        if (scores === undefined) byLabel.set(entry.label, [entry.score]);
        else scores.push(entry.score);
      }
    }
    const fleetMedian = new Map<string, number>();
    for (const [label, scores] of byLabel) {
      const sorted = [...scores].sort((a, b) => a - b);
      fleetMedian.set(label, sorted[Math.floor(sorted.length / 2)]!);
    }
    for (const [serviceId, diagnostics] of metricDiagnostics) {
      let best = 0;
      for (const entry of diagnostics) {
        if (entry.outcome !== 'kept') continue;
        // Every kept label has a median by construction: `byLabel` was built from
        // the same kept entries, over every service. A fallback here would be a
        // branch no input can reach, and one that could mask a label mismatch.
        const excess = entry.score - fleetMedian.get(entry.label)!;
        if (excess > best) best = excess;
      }
      anomalyScores.set(serviceId, best);
    }
  }

  // ── Step 1a: the breadth term, once per fleet ───────────
  //
  // The bonus is a function of a node's own channels, but the GATE is a function of the fleet: a node earns
  // it only if its deviation is at least `anomalyBreadthGate × the largest deviation in the graph`. That
  // comparison is why this lives here rather than inside `computeAnomalyFeatures`, and it is the defect the
  // ungated form exposed on FSE'26 — promoting non-contenders into the top five. With the weight at 0 —
  // the ABLATION value — this block does nothing at all. The shipped default is 0.05 (enrolled), so the
  // gate is live on the default path; only an explicit 0 disables it.
  if (cfg.anomalyBreadthWeight !== 0) {
    let fleetMax = 0;
    for (const score of anomalyScores.values()) {
      if (score > fleetMax) fleetMax = score;
    }
    const floor = cfg.anomalyBreadthGate * fleetMax;
    for (const [serviceId, base] of anomalyScores) {
      if (base < floor) continue;
      const breadth = breadthByService.get(serviceId) ?? 0;
      if (breadth !== 0) anomalyScores.set(serviceId, base + cfg.anomalyBreadthWeight * breadth);
    }
  }

  // ── Step 1a′: keep the DEVIATION, which the steps below are about to rescale ───
  //
  // Every transform in step 1b is monotone and therefore preserves ORDER, which is why the ranking
  // signals can be defined on the rescaled map without loss. Two things in the engine are not
  // order-only, though: the anomaly's MAGNITUDE enters `log1p` and the additive terms through
  // `finalScore`, and any operator that treats the anomaly as an extensive quantity — a sum over
  // callees, a deduction of what they explain — is defined on the deviation, not on a rank. Keeping
  // the deviation is what lets such an operator run in the space its algebra is valid in and be
  // mapped back afterwards, instead of being silently re-defined by the population's size.
  const rawAnomalyScores = new Map(anomalyScores);
  let anomalyNormalization: AnomalyNormalization = 'none';

  // ── Step 1b: Score normalization for large topologies ───
  // On topologies with many services (e.g. TrainTicket, 80+ nodes) the
  // raw deviation-based anomaly scores cluster near zero because the
  // fault-injected signal is diluted across healthy services.  Min-max
  // normalization rescales them to [0, 1], making the root cause stand
  // out against the noise floor.
  //
  // We only apply this on graphs with ≥ `cfg.anomalyNormalizeNodeThreshold` nodes so
  // that small, well-studied topologies (OnlineBoutique 12–14, SockShop 12–14) retain
  // their existing calibrated scoring. The threshold is deliberately conservative — any
  // system large enough to need this has well over 20 services — and it is a CONFIG FIELD
  // rather than the constant it was, so a run can vary the population; the constant is its
  // default and a reader of a score can still tell WHICH side of it the run was on.
  if (callGraph.nodes.size >= cfg.anomalyNormalizeNodeThreshold) {
    if (cfg.rankNormalization) {
      // Rank normalization: robust to a single outlier, semantics-agnostic.
      const ranked = rankNormalizeScores(anomalyScores);
      for (const [sid, score] of ranked) {
        anomalyScores.set(sid, score);
      }
      anomalyNormalization = 'rank';
    } else {
      // `minMaxNormalizeScores` is the identity when there is no range to amplify (every score
      // identical), and in that case NO transform ran — so the flag settles on `none` and a reader of
      // the flag is never told about a rescaling that did not happen. The test is the same one the
      // function makes internally, read through the same helper rather than through a second copy.
      if (scoreRange(anomalyScores) > MIN_MAX_NORMALIZE_RANGE) {
        const rescaled = minMaxNormalizeScores(anomalyScores);
        for (const [sid, score] of rescaled) {
          anomalyScores.set(sid, score);
        }
        anomalyNormalization = 'minmax';
      }
      // range ≈ 0 → all scores identical; no signal to amplify, skip.
    }
  }

  // Step 2: Compute propagation weights for each topology edge
  const numEdges = callGraph.edges.length;
  const propagationWeights = new Float64Array(numEdges);
  let pearsonEdgeCount = 0;
  let fallbackEdgeCount = 0;
  let temporalEdgeCount = 0;

  for (let i = 0; i < numEdges; i++) {
    const edge = callGraph.edges[i]!;
    const sourceMetrics = metrics.get(edge.from);
    const targetMetrics = metrics.get(edge.to);

    const result = computeEdgePropagationWeight(
      edge,
      sourceMetrics,
      targetMetrics,
      anomalyScores,
      anomalyOnsetTimes,
      cfg,
    );

    propagationWeights[i] = result.weight;
    if (result.method === 'pearson') pearsonEdgeCount++;
    else fallbackEdgeCount++;
    if (result.temporalBonus) temporalEdgeCount++;
  }

  return {
    anomalyScores,
    rawAnomalyScores,
    anomalyNormalization,
    anomalyOnsetTimes,
    postInjectOnsetDelays,
    dominantMetrics,
    metricDiagnostics,
    collisionShapes,
    podStateScores,
    errorEmergence,
    propagationWeights,
    pearsonEdgeCount,
    fallbackEdgeCount,
    temporalEdgeCount,
    computedDecayAlpha,
    faultHypotheses: classifyServices(callGraph, metrics, dominantMetrics),
  };
}

/**
 * The fault-type hypothesis per service, from the shape of its own series.
 *
 * `RootCauseResult.faultType` used to be built by `classifyFaultType(score, depth, childContribution)`
 * — a severity descriptor read off the SCORE, whose categories are `CPU`/`MEMORY`/`CONNECTION_POOL`/
 * `CODE_ERROR`. That vocabulary cannot name `mem`, `disk`, `delay`, `loss` or `socket`, which are the
 * labels RCAEval's ground truth uses, so the benchmark's Type Accuracy was **structurally 0.0**: the
 * table printed it as `0.0%` on all fifteen cells once the row stopped being a copy of `AC@1`, and it
 * had been printing `AC@1`'s value under the `TA` label before that.
 *
 * `StatisticalAnalyzer` — Layer 2 of the classifier pyramid in `@agentix-e/micro-kinetic-core` — was
 * written for exactly this question and produces exactly this vocabulary
 * (`MEM`/`DISK`/`CPU`/`DELAY`/`LOSS`/`SOCKET`), and nothing in the RCA path had ever called it. This
 * function is that call: one hypothesis per service, from the series the anomaly scorer already read.
 *
 * A service with no metrics gets no entry, which is different from a low-confidence entry and is kept
 * different: the caller falls back to the severity descriptor, so an absent series cannot silently
 * become a confident `CPU`.
 *
 * @param callGraph - The services to classify.
 * @param metrics - The series, keyed by service.
 */
function classifyServices(
  callGraph: ServiceCallGraph,
  metrics: ReadonlyMap<ServiceId, readonly TimeSeries[]>,
  dominant: ReadonlyMap<ServiceId, { label: string }>,
): Map<ServiceId, { category: string; confidence: number; evidence: readonly string[] }> {
  const analyzer = new StatisticalAnalyzer();
  const hypotheses = new Map<
    ServiceId,
    { category: string; confidence: number; evidence: readonly string[] }
  >();
  for (const serviceId of callGraph.nodes.keys()) {
    const series = metrics.get(serviceId);
    if (series === undefined || series.length === 0) continue;
    // The DOMINANT metric's family first: these are definitional links, not fitted ones. A series
    // named `latency-90` measures response time, so a node whose largest deviation is in it was
    // delayed; `mem` measures memory, so the fault is a memory one. The shape rules below cannot see
    // this — they average the coefficient of variation across metrics of different units — and the
    // corpus has no packet-loss series at all, which is why `loss` and `socket` fall through to them.
    const family = metricFamilyOf(dominant.get(serviceId)?.label ?? '');
    if (family !== undefined) {
      hypotheses.set(serviceId, {
        category: family,
        confidence: 0.9,
        evidence: [
          `dominant metric ${dominant.get(serviceId)?.label ?? ''} names the ${family} family`,
        ],
      });
      continue;
    }
    const [best] = analyzer.classify(series, {
      serviceId,
      metricNames: series.map((ts) => ts.label),
    });
    if (best === undefined) continue;
    hypotheses.set(serviceId, {
      category: best.category,
      confidence: best.confidence,
      evidence: best.evidence,
    });
  }
  return hypotheses;
}

/**
 * Whether a label names a TRANSPORT metric — the family that measures how long a service took to
 * answer, and therefore the only family whose rise a caller can inherit from a callee.
 *
 * The single owner of that question, for the same reason {@link isDemandMetric} is: the anomaly
 * classifier names the family `DELAY` and the self-time signal has to credit the same series, so a
 * second substring test somewhere else would be free to disagree with the first about `latency-99`.
 *
 * @param label - The metric label as the converter wrote it.
 * @returns Whether it belongs to the transport (response-time) family.
 */
export function isLatencyMetric(label: string): boolean {
  return label.startsWith('latency');
}

/**
 * Whether a metric label names a **response** channel — one whose movement at a callee can be inherited by
 * its caller, and therefore the only kind of channel a callee's anomaly is able to explain.
 *
 * The distinction is physical rather than statistical. A caller's response time CONTAINS its callees'
 * response time, and a caller's error rate contains the errors its failed calls produced, so a rise in
 * either is ambiguous between "this component is the origin" and "what this component calls is the
 * origin". A CPU, memory, disk or socket reading is a property of the component's OWN machine and is not
 * transmitted across a call boundary, so it is never explained by a callee. A demand reading
 * (`workload`, `load`) is what was HANDED to the component — the opposite direction — and is the same
 * class {@link isDemandMetric} excludes from decisive evidence.
 *
 * This is the axis the topological discount needed and did not have. The signal
 * ({@link computeTopoSourceScores}) computed one anomaly per node across every channel, so discounting a
 * caller by what its callees explain also discounted a callee-origin's own resource anomaly — which is why
 * the discount measured on RCAEval RE3/SockShop moved the wrong way while the same weight helped
 * RE1/OnlineBoutique. `micro-kinetic-ts-docs/topo-discount-scope.md` records both readings.
 *
 * ## The response-channel event set is CALIBRATED, not the whole event family
 *
 * The event family ({@link EVENT_METRIC_LABELS}) answers whether a zero in a series is a measurement; it now
 * contains both producers' spellings of the error rate. The deduction needs a narrower statement: which
 * channels was the operator's `gate = 1` charge measured against? That is
 * {@link RESPONSE_CHANNEL_EVENT_LABELS}. Enrolling FSE'26's `http.response.error_rate` into this predicate
 * was measured on 1422 cases: the bounded rate saturates at `1.0` on both sides of an injected call, the gate
 * reads the tie as a full explanation and deletes the truth on four cases (three fault types down, Top@1
 * 1207 → 1202). The default is therefore the calibrated set; a caller that wants an arm can hand it another
 * family explicitly through `responseEventLabels`.
 *
 * @param label - The metric label as the converter wrote it.
 * @param responseEventLabels - The calibrated response-event family; defaults to
 *   {@link RESPONSE_CHANNEL_EVENT_LABEL_SET}. An explicit override exists for an arm, not for a run.
 * @returns Whether the channel is a boundary-observable response.
 */
export function isResponseChannel(
  label: string,
  responseEventLabels: ReadonlySet<string> = RESPONSE_CHANNEL_EVENT_LABEL_SET,
): boolean {
  const lower = label.toLowerCase();
  return (
    isLatencyMetric(lower) ||
    isEventMetric(lower, responseEventLabels) ||
    lower === 'delay' ||
    lower === 'loss' ||
    lower === 'socket'
  );
}

/**
 * Which channels the topological discount is allowed to act on.
 *
 * The scope is a pair of predicates, not one, because the two sides answer different questions: whether a
 * callee's deviation can be an explanation its callers inherit, and whether a caller's deviation may be
 * explained away. Only the second is a statement about a call boundary — an internal reading at the caller
 * (`cpu`, `mem`, `diskio`) is the component's own work — while a callee saturated on any channel injects
 * delay into its caller, which is queueing rather than modelling.
 *
 * - `external` (default): both sides restricted to {@link isResponseChannel}. The arm the published nine
 *   cells were measured on, and the one that leaves RE3/SockShop unmoved.
 * - `caller`: only the caller side is restricted. A response caller may be charged for an internal callee
 *   (`error` at `front-end` explained by `cpu` at `carts`), and an internal caller is never charged. This is
 *   what the one-predicate form was approximating, and `micro-kinetic-ts-docs/topo-discount-scope.md` §7 carries the two arms
 *   it was measured between.
 * - `all`: no restriction on either side. The ablation arm — the form the discount had when its only
 *   definition was "anomaly minus explained anomaly" — kept reachable so the scope's contribution can be
 *   measured rather than asserted.
 */
export type TopoDiscountScope = 'all' | 'external' | 'caller';

/** The reachable values of {@link TopoDiscountScope}, as a lookup so a parser cannot invent a third. */
export const TOPO_DISCOUNT_SCOPES: Readonly<Record<TopoDiscountScope, true>> = {
  all: true,
  external: true,
  caller: true,
};

/**
 * The shipped {@link TopoDiscountScope}.
 *
 * `external` rather than `all` because the internal half of the deduction is what the measurement
 * refused: at the same weight `all` costs RE3/SockShop two cases while `external` costs none, and the
 * difference is exactly the callee-origin whose own `cpu` was being deducted by a caller's anomaly.
 */
export const DEFAULT_TOPO_DISCOUNT_SCOPE: TopoDiscountScope = 'external';

/**
 * Whether a string names a {@link TopoDiscountScope}.
 *
 * @param value - Candidate value, as a CLI or a workflow input would carry it.
 * @returns Whether it is one of the two scopes.
 */
export function isTopoDiscountScope(value: string): value is TopoDiscountScope {
  return Object.prototype.hasOwnProperty.call(TOPO_DISCOUNT_SCOPES, value);
}

/**
 * Which SET of nodes the ranking is allowed to answer with.
 *
 * `performTreeRCA` has always admitted a node only when its post-deduction self-anomaly is positive, so the
 * candidate pool is `{v : selfScore(v) > 0}` and not the graph's node set. On a 14-node graph the two differ
 * by five or six nodes, and the difference is invisible until the deduction deletes something: a node whose
 * anomaly a callee accounts for in full reads 0 and is then **absent**, which is a different failure from
 * being ranked last (`micro-kinetic-ts-docs/topo-discount-scope.md` §7.4). Twelve of the 94 misses in the published arm are a
 * truth of exactly that shape.
 *
 * - `positive`: the original filter, the set every published number up to iteration 536 was measured on.
 * - `graph`: every node of the fault graph, each ranked by its own score. Admission is not promotion — a
 *   node with no deviation of its own enters at the bottom unless a prior carries it, and whether a prior
 *   does is the measurement.
 * - `log-evidence` (default): `positive` plus every node that carries POSITIVE LOG EVIDENCE (the `log` term's
 *   own slope, the highest-weighted ranking prior). The pool test reads only the metric self-anomaly, so a
 *   node whose metric anomaly a callee explains in full reads 0 and is dropped even when the log channel names
 *   it — the one candidate the largest prior can still rank. Enrolled in iteration 538 after reading 698/735
 *   on the nine cells, byte-identical on FSE'26 and on all six Cloud-OpsBench arms.
 */
export type PoolAdmission = 'positive' | 'graph' | 'log-evidence';

/** The reachable values of {@link PoolAdmission}, as a lookup so a parser cannot invent a fourth. */
export const POOL_ADMISSIONS: Readonly<Record<PoolAdmission, true>> = {
  positive: true,
  graph: true,
  'log-evidence': true,
};

/**
 * The shipped {@link PoolAdmission}.
 *
 * `log-evidence`, enrolled in iteration 538: the nine cells read 698/735 under it (697 under `positive`, no
 * cell down), FSE'26 is the identity on all 1 422 cases, and the six Cloud-OpsBench arms are byte-identical.
 * Every arm that differs from this value must name itself on the artifact, on the rule every coefficient
 * here follows.
 */
export const DEFAULT_POOL_ADMISSION: PoolAdmission = 'log-evidence';

/**
 * Whether a string names a {@link PoolAdmission}.
 *
 * @param value - Candidate value, as a CLI or a workflow input would carry it.
 * @returns Whether it is one of the reachable admissions.
 */
export function isPoolAdmission(value: string): value is PoolAdmission {
  return Object.prototype.hasOwnProperty.call(POOL_ADMISSIONS, value);
}

/**
 * The fault family a metric LABEL names, or `undefined` when the label names none.
 *
 * Definitional, and deliberately tiny: a label that measures response time names `DELAY`, one that
 * measures memory names `MEM`, and so on. A label that measures neither (`workload`, `error`, `load`)
 * names nothing, and answering anyway is how a classifier becomes a guess.
 *
 * @param label - The dominant metric's label.
 */
function metricFamilyOf(label: string): string | undefined {
  if (isLatencyMetric(label)) return 'DELAY';
  if (label === 'mem' || label.startsWith('mem')) return 'MEM';
  if (label === 'cpu' || label.startsWith('cpu')) return 'CPU';
  if (label.startsWith('disk') || label.startsWith('io')) return 'DISK';
  return undefined;
}

// ── Internal Types ────────────────────────────────────────

interface AnomalyFeatures {
  score: number;
  /**
   * The effective number of channels that moved, minus one — `(Σd)²/Σd² − 1` over the KEPT metrics.
   *
   * Returned rather than added to `score` because the bonus is GATED on the fleet: a node earns it only
   * when its own deviation is within `anomalyBreadthGate` of the largest in the graph, which this function
   * cannot see. `0` when the weight is 0, i.e. the shipped path computes nothing.
   */
  breadth: number;
  /**
   * The node's collision SHAPE — the largest `level × (1 − min(1, trimmed / threshold))` over its hump channels,
   * or `0` when the policy admitted none.
   *
   * Read by the (opt-in) `collisionWeight` term, which at weight 0 does not read it at all. It is a magnitude in
   * the unit the hump admission test thresholds, so a channel can only carry one where the conjunction admitted
   * it — see `computeAnomalyFeatures` for the two operands and `micro-kinetic-ts-docs/transient-guard-evidence.md` §13 for the
   * arms it is judged by.
   */
  collisionShape: number;
  onsetIndex: number;
  /**
   * Whether one of the node's event-family channels EMERGED across the injection boundary: quiet before
   * injection (`max ≤ 0` over the pre-injection samples) and active after it (`max > 0` over the post-injection
   * samples, with at least one sample on each side).
   *
   * Measured BEFORE any shape guard drops the channel, because the channels that carry this signature are
   * mostly bursty error rates the duty-cycle guard discards as `duty-cycled-idle`: the anomaly score is 0, and
   * the fact that the channel was silent before the fault and emitted after it is lost. It is a graph-level
   * reading the topological deduction consults (see `errorEmergence`), not a ranking term.
   */
  errorEmerged: boolean;
  /**
   * Onset delay in milliseconds after the fault injection time (the first
   * post-injection sample of the dominant metric deviating >30% from its
   * pre-injection baseline). `-1` when the injection time is unknown or no
   * clean deviation can be located. This is the temporal causal signal —
   * strictly more reliable than `onsetIndex`, whose baseline is contaminated
   * by the fault itself.
   */
  postInjectOnsetDelay: number;
  /** The metric that drove the score (highest feature-weighted deviation). */
  dominantMetric: {
    label: string;
    head: number[];
    tail: number[];
    /** Labels of metrics skipped by the transient-spike guard (diagnostic). */
    transientSkipped: string[];
    /** Raw score decomposition of the dominant metric (diagnostic). */
    breakdown?: MetricBreakdown;
    /**
     * The dominant metric's RAW coefficient of variation, `σ/μ`, before the bonus pipeline touches it.
     *
     * `breakdown.cv` is NOT this quantity: it is `cvBonus = cv > 0.5 ? min(cv, 1.5) × anomalyCvWeight : 0`,
     * i.e. a band 0.05 wide at the shipped `anomalyCvWeight`, hard-zeroed below 0.5 and saturated above 1.5.
     * Anything that reads the bonus inherits all three of those transformations, and a statistic built on a
     * clamped, thresholded, saturating quantity cannot recover the separation it lost — which is exactly what
     * `micro-kinetic-ts-docs/PROGRESS_2026-11-17g.md` §4.4 measured when it found 163 misses riding on this term.
     *
     * Carried separately so the dispersion residual can read the untransformed statistic while
     * `computeStabilityScores` keeps reading the bonus it was solved on. Absent means the case did not
     * decompose the metric, which is an absence rather than a measured zero.
     */
    dispersionCv?: number;
  };
  /** One entry per metric the service carries, in input order. */
  metricDiagnostics: MetricDiagnostic[];
}

/**
 * The feature-score decomposition of a metric's anomaly, as the diagnostics render it. Reveals WHY
 * a metric out-ranked another (deviation vs trend vs CV vs burst), which a single scalar score
 * cannot.
 *
 * Extends the PUBLIC declaration rather than restating it. The seven shared fields' docs — three of
 * which are bonuses, and the formulas are the only thing that says so — live in one place
 * (`MetricScoreBreakdown` in core), and a copy here is how the bonus semantics came to be documented
 * in this file while the public type next to seven bare names read as raw statistics. Inheritance
 * also makes the compiler the guard: a field that stops matching fails the build.
 */
export interface MetricBreakdown extends MetricScoreBreakdown {
  /** The collapseDiscount in effect when the score was computed. */
  readonly collapseDiscount: number;
}

/**
 * Why a metric did or did not contribute to its service's anomaly score.
 *
 * Re-exported from the core graph contract: the outcome vocabulary is part of
 * what the graph promises its consumers, so it has exactly one definition.
 */
export type { MetricDiagnostic, MetricDiagnosticOutcome };

interface EdgeWeightResult {
  weight: number;
  method: 'pearson' | 'spearman' | 'bocpd_velocity' | 'mad_velocity' | 'anomaly_similarity';
  temporalBonus: boolean;
}

// ── Anomaly Score Computation ─────────────────────────────

/**
 * Compute per-service anomaly features: score and onset index.
 *
 * Score: maximum feature-weighted anomaly across all metrics (0-1).
 * Onset: first index of the DOMINANT metric (the one driving the score)
 *        that deviates >30% from its pre-change baseline.
 *
 * Feature contributions:
 *   - Base deviation: (max - baseline_mean) / baseline_mean
 *   - Trend bonus: monotonic slope × 0.15
 *   - Burst bonus: 3-sigma spike detection × 0.1
 *   - CV bonus: high coefficient of variation × 0.05
 *
 * @internal
 */
function computeAnomalyFeatures(
  serviceMetrics: readonly TimeSeries[] | undefined,
  cfg: TopologyFaultGraphConfig,
  eventFamily: ReadonlySet<string>,
): AnomalyFeatures {
  if (!serviceMetrics || serviceMetrics.length === 0) {
    return {
      score: 0,
      // A service with no metrics has no channels to have moved; the empty result is an absence, not a
      // breadth of zero over an empty set.
      breadth: 0,
      collisionShape: 0,
      onsetIndex: Number.MAX_SAFE_INTEGER,
      errorEmerged: false,
      postInjectOnsetDelay: -1,
      dominantMetric: { label: '', head: [], tail: [], transientSkipped: [] },
      metricDiagnostics: [],
    };
  }

  // The statistic this graph's guard will use, resolved ONCE for the whole service rather than per metric: the
  // choice is a property of the CASE's observation set, so re-deriving it inside the loop would be a branch that
  // could only ever disagree with itself.
  //
  // `evidence-aware` is not a fifth estimator. It is the admission that the two statistics above are instruments
  // for different corpora, which the nine-cell dispatch measured rather than argued: the level test buys 13 cases
  // on the six RE1/RE2 cells and pays 22 on the three RE3 cells, and what separates them is not a suite label but
  // whether anything in the case can see a call boundary. A case whose loader filled no logs and no spans has no
  // `failedEdge`, no `lat`, no `trace` — the direction terms are silent by construction — and there the guard's
  // second job (damping a propagated symptom's magnitude advantage) is the only mechanism doing it, so the honest
  // statistic is the one that reads a LEVEL. A case that did observe the boundary already has a term for
  // direction, and the endpoint statistic's job shrinks back to "did this channel move" — which is the question it
  // answers for the published cells.
  //
  // `evidence-trimmed` is the SAME policy with the observed side read by `trimmed-ends` instead of `endpoint`,
  // and it exists because the two arms' gains are additive rather than redundant: `evidence-aware` buys its 13
  // cases on the three cells that resolve to the level test, `trimmed-ends` buys its 3 on cells that resolve to
  // the endpoint statistic, and FSE'26 resolves to the observed side on all 1422 cases — so the pair is the one
  // combination that improves both halves with no cell down, which is the AND this axis has been judged by.
  const guardTest =
    cfg.transientGuardTest === 'evidence-aware'
      ? cfg.sideChannelObserved
        ? 'endpoint'
        : 'level-window'
      : cfg.transientGuardTest === 'evidence-trimmed'
        ? cfg.sideChannelObserved
          ? 'trimmed-ends'
          : 'level-window'
        : // `hump` is the same policy with the observed side read by the CONJUNCTION of the two statistics: where
          // the case observed no boundary the level test is already the policy and nothing changes, and where it
          // did, a channel the trimmed reading calls settled is re-read by the level test. Resolving the side here
          // rather than inside the loop is the reason the arm cannot disagree with itself between channels.
          cfg.transientGuardTest === 'hump' && !cfg.sideChannelObserved
          ? 'level-window'
          : cfg.transientGuardTest;

  let bestScore = 0;
  let bestMetricLabel = '';
  /**
   * The largest hump SHAPE over the node's channels, or `0` when no channel was admitted as a hump.
   *
   * A `max` rather than the dominant channel's shape: the quantity is the node's collision SOURCE, and a source
   * is a property of the node's evidence — not of which channel happened to win the anomaly maximum.
   */
  let bestHumpShape = 0;
  let bestMetricHead: number[] = [];
  let bestMetricTail: number[] = [];
  let bestMetricOnset = Number.MAX_SAFE_INTEGER;
  let errorEmerged = false;
  let bestMetricValues: Float64Array | null = null;
  let bestMetricTimestamps: readonly number[] | null = null;
  let bestBreakdown: MetricBreakdown | undefined;
  /** The dominant metric's raw `cv`, beside its bonus — see `AnomalyFeatures.dominantMetric.dispersionCv`. */
  let bestDispersionCv: number | undefined;
  // One entry per metric examined, so a consumer can reconcile the outcome list
  // against the service's metric inventory without re-deriving the guards.
  const metricDiagnostics: MetricDiagnostic[] = [];

  /** Record a metric that produced no candidate, and why. */
  const drop = (label: string, outcome: MetricDiagnosticOutcome): void => {
    metricDiagnostics.push({ label, outcome, score: 0 });
  };

  for (const ts of serviceMetrics) {
    if (ts.values.length < 2) {
      drop(ts.label, 'too-few-samples');
      continue;
    }

    const n = ts.values.length;

    // Error-emergence measurement, read BEFORE any guard can drop the channel. A bursty error rate is
    // dropped as `duty-cycled-idle`, and with it the fact that the channel was silent before the injection
    // and emitted afterwards — the source-side signature the topological deduction reads (see
    // `errorEmergence` on the graph). A missing boundary is an absence: without it the split cannot be placed
    // and the node is not said to have emerged.
    if (
      isEventMetric(ts.label, eventFamily) &&
      cfg.injectTimeMs !== undefined &&
      cfg.injectTimeMs > 0
    ) {
      let preMax = -Infinity;
      let postMax = -Infinity;
      let hasPre = false;
      let hasPost = false;
      for (let i = 0; i < n; i++) {
        const v = ts.values[i]!;
        if (ts.timestamps[i]! < cfg.injectTimeMs) {
          hasPre = true;
          if (v > preMax) preMax = v;
        } else {
          hasPost = true;
          if (v > postMax) postMax = v;
        }
      }
      if (hasPre && hasPost && preMax <= 0 && postMax > 0) errorEmerged = true;
    }

    // Basic statistics
    let sum = 0;
    let max = -Infinity;
    let min = Infinity;
    for (let i = 0; i < n; i++) {
      const v = ts.values[i]!;
      sum += v;
      if (v > max) max = v;
      if (v < min) min = v;
    }
    const mean = sum / n;
    if (mean <= 0) {
      drop(ts.label, 'non-positive-mean');
      continue;
    }

    // Demand guard: a metric that counts how much work the service was HANDED cannot be its fault
    // evidence. `workload` is the family's only member (see `DEMAND_METRIC_LABELS`); the drop happens
    // here, before the shape guards, because it is a test of the metric's ROLE and not of its shape —
    // a demand series that rises permanently is exactly what a routing change looks like, and every
    // shape test below would call that a kept, decisive metric.
    if (cfg.suppressDemandMetrics && isDemandMetric(ts.label)) {
      drop(ts.label, 'demand-not-health');
      continue;
    }

    // Idle-metric guard: a metric that sits at ~0 for MOST of its history
    // (e.g. a latency percentile that is 0 whenever there is no traffic) is an
    // event/activity metric. Its idle→active transition yields an unbounded
    // relative RISE ratio (0.001 → 14.4 = 14400×) that is NOT a meaningful
    // anomaly, yet dominates min-max normalization and drowns the genuine
    // fault signal.
    //
    // We count near-zero SAMPLES (within 0.1% of the peak) rather than testing
    // the minimum against the peak. The distinction matters: a metric whose
    // tail collapses to zero (e.g. mem 171MB → 0 — a genuine crash fault, or
    // workload 11.467 → 0 — a traffic-loss symptom) has a near-zero minimum
    // but only a few near-zero samples, and its DROP is already bounded at
    // 100% by the deviation formula below. A min-vs-peak guard would wrongly
    // discard such drop-to-zero faults (the #194 RE3 OnlineBoutique regression:
    // adservice's mem crash scored 0). Only a metric that is ~0 for >40% of
    // its history is a duty-cycled event metric. The raw-sample check must
    // precede the baseline computation below, whose `<= 0 → mean` reset would
    // otherwise mask the idle signature.
    // The WINDOW the duty cycle is measured over, and the reason it is a separate decision from the
    // threshold: for an EVENT channel the whole-recording denominator cannot fall below the length of the
    // pre-injection half, because that half is quiet by construction — so on the corpus the guard refused the
    // truth's own error channel on 18 of the 30 RE3:SockShop cases and never the winner's, which is a
    // confound rather than a reading. An event channel is therefore measured where its evidence is claimed,
    // and a LEVEL channel keeps the whole-recording rule it was written for (a latency percentile that is 0
    // whenever there is no traffic is idle over its whole history, not over one half of it).
    let window = { from: 0, to: n, peak: max };
    if (
      isEventMetric(ts.label, eventFamily) &&
      cfg.injectTimeMs !== undefined &&
      cfg.injectTimeMs > 0
    ) {
      let from = -1;
      for (let i = 0; i < n; i++) {
        if (ts.timestamps[i]! >= cfg.injectTimeMs) {
          from = i;
          break;
        }
      }
      // A boundary that leaves fewer than two samples on the claimed side is not a window: fall back to the
      // whole recording rather than measure a duty cycle over one sample.
      if (from >= 0 && n - from >= 2) {
        let postMax = -Infinity;
        for (let i = from; i < n; i++) if (ts.values[i]! > postMax) postMax = ts.values[i]!;
        window = { from, to: n, peak: postMax };
      }
    }
    let nearZeroCount = 0;
    for (let i = window.from; i < window.to; i++) {
      if (ts.values[i]! <= window.peak * 0.001) nearZeroCount++;
    }
    if (nearZeroCount > (window.to - window.from) * 0.4) {
      drop(ts.label, 'duty-cycled-idle');
      continue;
    }

    // Zero-baseline transport guard: a latency percentile whose head window has NO level is a channel that
    // measured an absence, and the relative rise of an absence is undefined rather than large. The window is
    // a tenth of the series with a floor of three samples — never one sample, for the reason
    // `micro-kinetic-ts-docs/transient-guard-window.md` records — so a channel that opens on a single zero keeps its level.
    if (cfg.suppressZeroBaselineLatency && isLatencyMetric(ts.label)) {
      const headWidth = Math.max(3, Math.ceil(n * 0.1));
      if (medianOfRange(ts.values, 0, headWidth) <= 0) {
        drop(ts.label, 'zero-baseline-transport');
        continue;
      }
    }

    // Transient-spike guard: a metric that spikes and then RETURNS to (or
    // near) its starting level over a NON-ZERO baseline is a transient
    // excursion — a symptom of fault propagation, not the source. The fault
    // source's shift is PERMANENT (its head ≠ tail). Measuring the head↔tail
    // spread against the full range captures this:
    //
    //   • transient spike over a real operating level (cpu 0.133 → pulse →
    //     0.107, #197 RE3 TrainTicket): head ≈ tail, range ≈ pulse height →
    //     spread/range ≈ 0 → skip (a resource briefly overloaded = symptom).
    //   • permanent rise (workload 0.4 → 1.4): spread ≈ range → keep.
    //   • permanent drop / crash (mem 171MB → 0): spread ≈ range → keep.
    //
    // The NON-ZERO-baseline requirement is what separates a transient RESOURCE
    // symptom from a transient EVENT fault: an error burst (0 → spike → 0) is
    // the fault ITSELF, so its zero baseline must NOT trigger the guard (the
    // #199 RE3 OnlineBoutique regression). The ">40% near-zero" idle guard
    // above already discards the mostly-idle metrics; a LONG event burst must
    // survive to be scored.
    //
    // The 0.3 threshold means the metric must return to within 30% of its
    // spike height from where it started to count as transient; a permanent
    // shift of any magnitude (even 40%) has spread/range ≈ 1 and is kept.
    //
    // THESE TWO SAMPLES ARE LOAD-BEARING, AND THE ESTIMATOR WAS MEASURED RATHER
    // THAN ASSUMED. Reading `values[0]` and `values[n-1]` is indefensible as a
    // measurement of a LEVEL — on RCAEval's 721-sample windows two samples decide
    // a metric's fate, and `re1ob_adservice_delay_3` loses its own delay channel
    // to it — so the two ends were replaced by window MEANS (the first and last
    // tenth, minimum three samples) and the change was dispatched. It was
    // REVERTED on the nine cells: RE1 83.47 → 82.93 (OnlineBoutique 82.4 → 84.0,
    // SockShop 92.8 → 93.6, TrainTicket 75.2 → 71.2), 15 cases gained and 17
    // lost, eleven of the losses by exactly one rank step. The reason is not
    // noise: the guard had been discarding the CALLER's latency channel too, and
    // a caller's propagated latency rises further than the source's resource
    // metric, so restoring both ends correctly restores the SYMPTOM's evidence.
    // The guard is therefore doing a second job nobody named — damping the
    // magnitude advantage of propagated symptoms — and the fix is a suppression
    // mechanism, not a better estimator. `micro-kinetic-ts-docs/transient-guard-window.md` holds
    // the measurement, the seventeen cases, and the mechanism.
    const headLevel = ts.values[0]!;
    const tailLevel = ts.values[n - 1]!;
    const range = max - min;
    const headTailSpread = Math.abs(headLevel - tailLevel);
    const nonZeroBaseline = headLevel > max * 0.001 && tailLevel > max * 0.001;
    // The channel's permanence, in units of its own range. `endpoint` reads the two samples the docblock above
    // criticises and is the shipped statistic, bit-identical by construction; `level-window` asks the same
    // question of the two SIDES of the injection boundary, so no single off-beat can decide a channel and an
    // intermittent plateau that occupies the majority of the post window reads as the permanent shift it is.
    // The fallback is `levelPermanence`'s own `undefined`, which is a series whose boundary cannot be placed.
    //
    // `either` takes the LARGER of the two verdicts, which is the same as "keep the channel when either reading
    // finds a shift". It is not a compromise between two estimates of one quantity — the two statistics fail on
    // disjoint shapes and each failure is measured: `endpoint` is decided by the samples at index 0 and n−1, so
    // a channel that settles at a new level after a start-of-series warm-up is dropped only when those two
    // samples happen to be far apart (`re3ss_carts_f1_2` keeps its `cpu` channel on exactly such a warm-up,
    // 25.8 → 5.6 against a settled tail, while the injected burst moves the median by 0.02 of the range); the
    // level test is decided by the medians of the two sides, so a channel whose ends move and whose median does
    // not is dropped even though it was permanent. A channel one honest reading calls permanent is a channel
    // where a shift was found.
    // One owner for the "this channel has a range worth dividing by" rule, read by all three statistics: a
    // trimmed verdict measured against a range the shipped statistic REFUSES would make the two arms differ on
    // a degenerate channel for a reason that has nothing to do with the estimate.
    const rangeIsMeasurable = range > max * 1e-6;
    const permanenceEndpoint = rangeIsMeasurable ? headTailSpread / range : 1;
    const permanenceLevel = levelPermanence(ts.values, ts.timestamps, cfg.injectTimeMs ?? 0, range);
    const permanenceTrimmed = rangeIsMeasurable
      ? trimmedEndPermanence(ts.values, range)
      : undefined;
    // The trimmed reading's own fallback, named once: two of the branches below read it, and a fallback retyped is
    // a fallback that can drift between the arm that uses it and the arm it is compared against.
    const permanenceTrimmedFallback = permanenceTrimmed ?? permanenceEndpoint;
    // The conjunction: the level reading is admitted ONLY where the trimmed reading has already called the
    // channel settled AND the level reading itself finds a shift. Both comparisons use the guard's own bar, so
    // this is one number and not two, and the arm can only ever ADMIT a channel the trimmed reading dropped —
    // never remove one it kept.
    // `permanenceTrimmed !== undefined` is the precondition, not a null check: on a series with no interior
    // between the two end windows there is no trimmed reading to be settled, and letting the ENDPOINT fallback
    // play that role would make the arm a superset of `level-window` on every short channel — the arm 238
    // already measured and refused.
    //
    // Named rather than inlined because TWO facts are read off it: the admission (`permanence` below) and the
    // SHAPE the collision term prices (`humpShape`). A second transcription of these three comparisons is how a
    // magnitude comes to be attached to a channel the rule never admitted.
    const humpAdmitted =
      permanenceTrimmed !== undefined &&
      permanenceTrimmed < TRANSIENT_RETURN_THRESHOLD &&
      permanenceLevel !== undefined &&
      permanenceLevel >= TRANSIENT_RETURN_THRESHOLD;
    const permanence =
      guardTest === 'level-window'
        ? (permanenceLevel ?? permanenceEndpoint)
        : guardTest === 'trimmed-ends'
          ? permanenceTrimmedFallback
          : guardTest === 'hump'
            ? humpAdmitted
              ? permanenceLevel
              : permanenceTrimmedFallback
            : guardTest === 'either'
              ? Math.max(permanenceEndpoint, permanenceLevel ?? Number.NEGATIVE_INFINITY)
              : permanenceEndpoint;
    // The hump's SHAPE — the same two operands the admission above was decided on, at the same threshold, read
    // as a MAGNITUDE rather than as a yes/no:
    //
    //   shape = permanenceLevel × (1 − min(1, permanenceTrimmed / TRANSIENT_RETURN_THRESHOLD))
    //
    // A fully settled return (`trimmed = 0`) leaves the level intact, and a return that exactly reaches the
    // guard's bar leaves nothing — so the factor is 1 exactly where a hump is cleanest and 0 exactly where the
    // admission test would have stopped calling it one. The term is therefore GRADED IN THE QUANTITY THE
    // ADMISSION THRESHOLDS, which is what keeps the two from disagreeing about which channels are humps: the
    // shape is non-zero only on the set `humpAdmitted` names.
    //
    // It is `0` under every other guard test, because none of them admits a hump: a shape keyed on the trimmed
    // reading under `level-window` would be evidence the policy had declined to use. See
    // `micro-kinetic-ts-docs/transient-guard-evidence.md` §13 for the arm this is enrolled against.
    const humpShape =
      guardTest === 'hump' && humpAdmitted
        ? permanenceLevel * (1 - Math.min(1, permanenceTrimmed / TRANSIENT_RETURN_THRESHOLD))
        : 0;
    if (humpShape > bestHumpShape) bestHumpShape = humpShape;
    // Idle-start transient (suppressIdleTransients): head ≈ 0, NON-zero tail,
    // transient excursion. A duty-cycled metric that was IDLE before the fault
    // and only became active during it — its relative rise over the near-zero
    // baseline is an artifact (latency-90 0 → 0.091 s over 0.2 s = 19×). The
    // NON-zero-tail requirement keeps the zero→burst→zero EVENT fault (#199).
    const idleStartTransient =
      cfg.suppressIdleTransients && headLevel <= max * 0.001 && tailLevel > max * 0.001;
    if ((nonZeroBaseline || idleStartTransient) && permanence < TRANSIENT_RETURN_THRESHOLD) {
      // Diagnostic: record what the transient guard discards, so the
      // benchmark failure diagnostics can reveal whether a genuine fault
      // signature is being mistaken for a transient symptom.
      drop(ts.label, 'transient-return');
      continue;
    }

    // Baseline from pre-change period.
    // Use median when change point detection fails — spike-inflated mean
    // and stddev create a threshold too high for shorter spikes,
    // causing changePt=n and baselineMean=mean (which includes the spike).
    let baselineMean = mean;
    let changePt = n;

    // Change point detection: first point > mean + 1.5σ
    const fullVariance = ts.values.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
    const fullStd = Math.sqrt(fullVariance);
    for (let i = 1; i < n; i++) {
      if (ts.values[0 + i]! > mean + 1.5 * fullStd) {
        changePt = i;
        break;
      }
    }

    if (changePt < n && changePt > 2) {
      let bs = 0;
      for (let i = 0; i < changePt; i++) bs += ts.values[0 + i]!;
      baselineMean = bs / changePt;
      if (baselineMean <= 0) baselineMean = mean;
    } else {
      // Fallback: choose baseline strategy based on config.
      const strategy =
        cfg.baselineStrategy === 'auto'
          ? detectBaselineStrategy(ts.values, n)
          : cfg.baselineStrategy;

      baselineMean = computeRobustBaseline(ts.values, n, strategy, mean);
    }

    // Near-zero-baseline rise suppression: a metric whose baseline is
    // essentially zero has an undefined relative RISE — a 0.0001 → 0.003 cpu
    // fluctuation reads as a 32× "rise" that outranks a genuine crash drop
    // (dev hard-capped at log10(2) ≈ 0.301). Skip it so the metric-shape
    // competition happens between real operating levels. The 0.001 epsilon is
    // the SAME floor computeRobustBaseline and isCrash already use, so a
    // genuinely idle metric is treated uniformly. A zero→burst→zero event
    // fault resets its exact-zero baseline to the full mean (raised above
    // 0.001 by the burst) and is therefore untouched.
    if (cfg.suppressNearZeroBaselineRise && baselineMean <= 0.001) {
      drop(ts.label, 'near-zero-baseline-rise');
      continue;
    }

    // Deviation — log₁₀ compression for score differentiation.
    // Linear ratio (max/baseline − 1) saturates at 1.0 for any >2x spike,
    // making multiple services indistinguishable.  Log₁₀ spreads scores:
    //   2x → 0.30,  3x → 0.60,  5x → 0.78,  10x → 1.04→clamped 1.0
    //
    // Noise floor: only discard metrics whose deviation is indistinguishable
    // from floating-point error (~1e-16). A hard 4.7% threshold was previously
    // used here, but it silently zeroed the entire anomaly vector on systems
    // whose fault injection is subtle (< 4.7% relative deviation) — e.g.
    // TrainTicket's 68-service topology. Instead, keep every real deviation
    // and let the min-max normalization in buildTopologyFaultGraph amplify
    // the relative separation between the fault service and its healthy
    // neighbours. `1e-6` sits far above machine epsilon yet far below any
    // physically meaningful metric deviation.
    //
    // The deviation is the LARGER of the two directional deviations. A rise is
    // relative to the (pre-rise) baseline and is unbounded; a drop is relative
    // to the SAME baseline, so a relative DROP is bounded at 100% (a metric can
    // at most fall to zero, ratio → 1) while a relative RISE is unbounded.
    //
    // Measuring the drop against the post-drop MINIMUM was tried to make "28×
    // drop" symmetric with "28× rise", but it re-exploded drop-noise: a counter
    // collapsing ~153× to a near-zero floor outranked the genuine fault (the
    // #193 RE3 OnlineBoutique regression, paymentservice 2.19 > adservice 1.84).
    // The event/idle guard above removes the degenerate drop-to-zero case
    // (min < max × 0.001), so the remaining drops are bounded and safe.
    // The WINDOW both ratios are measured between. `whole-file` hands the two lines below the three numbers
    // the shipped estimator already produced, so the shipped path is bit-identical by construction.
    // `pre-injection` splits the series at the injection time and returns `undefined` wherever the boundary
    // cannot be placed, which is what keeps the fallback a stated width rather than an accident.
    // The guarded value carries the same window as `pre-injection` plus ONE extra condition — the segment
    // must certify itself as a level — so the two arms differ by a refusal and not by an estimator.
    const anchored =
      cfg.baselineAnchor === 'whole-file'
        ? undefined
        : preInjectionWindow(
            ts.values,
            ts.timestamps,
            cfg.injectTimeMs ?? 0,
            PRE_WINDOW_GUARDS[cfg.baselineAnchor],
          );
    const deviationBaseline = anchored?.baseline ?? baselineMean;
    const deviationMax = anchored?.max ?? max;
    const deviationMin = anchored?.min ?? min;
    const riseRatio = Math.abs(deviationMax - deviationBaseline) / deviationBaseline;
    const dropRatio = Math.abs(deviationBaseline - deviationMin) / deviationBaseline;
    // Direction-aware deviation (collapseDiscount): discount the DROP
    // component so a traffic-loss collapse (symptom) does not out-rank an
    // equivalent RISE (source). See the `collapseDiscount` config doc. With
    // the default 0 this is bit-identical to max(riseRatio, dropRatio).
    const collapseDiscount = cfg.collapseDiscount > 0 ? cfg.collapseDiscount : 0;
    const effectiveDrop = dropRatio * (1 - collapseDiscount);
    // The DROP's ratio, in the units the mode names. `bounded` hands the ceiling the drop fraction directly,
    // so a 100% drop is a ratio of 1 and the deviation is capped at `log10(2)`. `log` hands it the post-drop
    // level instead, so a 10× drop is a ratio of 9 — the same number a 10× rise produces — and the ceiling,
    // when it is set, is what keeps that from exploding (the failure #193 recorded). The event/idle guard
    // above has already removed `min < max × 0.001`, so `dropRatio < 1` and the denominator is positive by
    // construction: no clamp of this function's own is needed, and inventing one would be a constant with no
    // measurement behind it.
    const dropDevRatio =
      cfg.dropDeviationMode === 'log' ? effectiveDrop / (1 - effectiveDrop) : effectiveDrop;
    const unboundedRatio = Math.max(riseRatio, dropDevRatio);
    // The ceiling bounds the ratio, not the score, so the breakdown keeps
    // reporting the TRUE rise/drop while the deviation reflects the clamp: a
    // diagnostic that echoed the clamped value could no longer justify the
    // setting, because the excursion it exists to bound would be invisible.
    const ratio =
      cfg.metricRiseCeiling > 0 ? Math.min(unboundedRatio, cfg.metricRiseCeiling) : unboundedRatio;
    const deviation = Math.log10(1 + ratio);
    if (deviation < 1e-6) {
      drop(ts.label, 'sub-epsilon-deviation');
      continue;
    }

    // Trend slope (linear regression) — the magnitude of the monotonic drift.
    // This is direction-agnostic: a monotonic drop (memory release, crash)
    // gets the same bonus as a monotonic rise (leak, saturation).
    let sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0;
    for (let i = 0; i < n; i++) {
      const v = ts.values[i]!;
      sx += i;
      sy += v;
      sxx += i * i;
      sxy += i * v;
    }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    // `mean > 0` is guaranteed here — the loop above `continue`s on mean <= 0 —
    // so the former `: 0` fallback was unreachable dead code.
    const trendStrength = Math.abs((slope * n) / mean);

    // CV
    let variance = 0;
    for (let i = 0; i < n; i++) {
      const diff = ts.values[i]! - mean;
      variance += diff * diff;
    }
    variance /= n;
    const cv = Math.sqrt(variance) / mean;

    // Burst detection. GUARDED on the coefficient, which ships at 0 since iteration 137: at 0 the
    // detector's answer cannot change the score, so the pass is skipped rather than run and multiplied by
    // zero — the same rule the breadth block follows, and it keeps the shipped path bit-identical because
    // `hasBurst` is only ever read by the bonus below.
    let hasBurst = false;
    if (cfg.anomalyBurstWeight !== 0) {
      const threshold = mean + 3 * Math.sqrt(variance);
      for (let i = 0; i < n && !hasBurst; i++) {
        if (ts.values[i]! > threshold) hasBurst = true;
      }
    }

    // Feature-weighted score — bonuses scaled to match log₁₀ deviation.
    //
    // NOTE: do NOT clamp to [0, 1] here. The log₁₀ compression already
    // keeps the magnitude bounded for realistic faults, but the [0,1]
    // upper clamp collapsed every fault whose deviation exceeded ~9×
    // onto the SAME score of 1.0. On dense topologies (TrainTicket's
    // 68 services) the fault injection and its propagated symptoms all
    // saturated at 1.0, so the downstream min-max normalization could
    // no longer tell the root cause apart from its neighbours and the
    // ranking fell back to an arbitrary tiebreaker. Leaving the score
    // unbounded (clamped only at 0 below) preserves the true deviation
    // magnitude; buildTopologyFaultGraph re-scales to [0,1] afterwards.
    // Trend bonus is direction-agnostic: trendStrength is already the
    // ABSOLUTE normalized slope, so a monotonic drop (memory release,
    // crash) gets the same bonus as a monotonic rise (leak, saturation).
    // The bonus is an AMPLIFIER, so it may not exceed the signal it amplifies. On a COLLAPSE it routinely
    // does: a relative drift is unbounded in the denominator while a drop's deviation is capped at
    // `log10(2)`, so the ratio between them is not a fixed scale — see `capTrendBonusAtDeviation`.
    const trendBonusRaw = trendStrength > 0.1 ? trendStrength * cfg.anomalyTrendWeight : 0;
    const trendBonus = cfg.capTrendBonusAtDeviation
      ? Math.min(trendBonusRaw, deviation)
      : trendBonusRaw;
    const burstBonus = hasBurst ? deviation * cfg.anomalyBurstWeight : 0;
    const cvBonus = cv > 0.5 ? Math.min(cv, 1.5) * cfg.anomalyCvWeight : 0;
    let featureScore = deviation + trendBonus + burstBonus + cvBonus;
    featureScore = Math.max(0, featureScore);

    // The decomposition is built once and shared: the diagnostic entry and the
    // dominant-metric record must not be two drifting renderings of the same
    // score (a hand-copied second object is how the published FSE'26 config
    // block lost the field that produced a 24.2pp swing).
    const breakdown: MetricBreakdown = {
      deviation,
      trend: trendBonus,
      cv: cvBonus,
      burst: burstBonus,
      riseRatio,
      dropRatio,
      // The level the two ratios above were actually divided by — which is the window's answer, not the
      // inference's, when the anchor placed a boundary. A record echoing `baselineMean` here would report a
      // level the score never used and could no longer justify the window it ran under.
      baselineMean: deviationBaseline,
      collapseDiscount,
    };
    metricDiagnostics.push({ label: ts.label, outcome: 'kept', score: featureScore, breakdown });

    // Onset: the first point deviating from the PRE-CHANGE baseline by more
    // than 30%. Comparing against the full mean (which includes the spike)
    // made every first point look anomalous, so the onset was always 0 and
    // the source/symptom ordering signal was useless. The baseline is the
    // pre-anomaly level, so the first point that leaves it marks the fault
    // injection time — earlier for the source, later for propagated symptoms.
    let metricOnset = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < n; i++) {
      if (baselineMean > 0 && Math.abs(ts.values[i]! - baselineMean) / baselineMean > 0.3) {
        metricOnset = i;
        break;
      }
    }

    if (featureScore > bestScore) {
      bestScore = featureScore;
      // Record the metric that actually drove the score, so downstream
      // diagnostics can reveal the TRUE anomaly driver rather than a metric
      // picked by a separate ratio heuristic (which can point at an idle
      // metric that the guards already skipped).
      bestMetricLabel = ts.label;
      bestMetricHead = Array.from(ts.values).slice(0, 6);
      bestMetricTail = Array.from(ts.values).slice(-4);
      // Retain the dominant metric's full series + timestamps so the onset
      // delay can be anchored to the fault injection time afterwards.
      bestMetricValues = ts.values;
      bestMetricTimestamps = ts.timestamps;
      // The onset must follow the DOMINANT metric (the one that drives the
      // score), not the earliest point across all metrics. Taking the MIN
      // across metrics let a non-dominant metric with pre-existing drift
      // (index 0) mask the true fault onset (e.g. a late step change), which
      // corrupted the source/symptom ordering signal used downstream.
      bestMetricOnset = metricOnset;
      bestBreakdown = breakdown;
      bestDispersionCv = cv;
    }
  }

  // Temporal causal onset: how long after injection did the dominant metric
  // first leave its PRE-INJECT baseline. Anchoring the baseline to the clean
  // pre-fault window avoids the self-derived-baseline contamination that made
  // the index-based `onsetIndex` unreliable (the fault spike inflated the
  // baseline, so the first point looked anomalous and the onset read 0).
  const postInjectOnsetDelay = computePostInjectOnsetDelay(
    bestMetricValues,
    bestMetricTimestamps,
    cfg.injectTimeMs ?? 0,
  );

  // Breadth: the effective number of channels that moved, minus one, times its weight. A `max` over
  // metrics cannot see a source (three channels moved) from a symptom (one channel moved) at the same
  // magnitude, which is the shape of RCAEval's one-step misses; this term can, and it is a ratio so it
  // transfers between a raw and a rank-normalised score. `w = 0` — the shipped value — skips the
  // arithmetic entirely, so the shipped ranking is bit-identical by construction.
  let breadth = 0;
  if (cfg.anomalyBreadthWeight !== 0) {
    let sum = 0;
    let sumSq = 0;
    let keptCount = 0;
    for (const entry of metricDiagnostics) {
      if (entry.outcome !== 'kept') continue;
      keptCount++;
      sum += entry.score;
      sumSq += entry.score * entry.score;
    }
    // `sumSq > 0` needs no guard: every kept entry has `deviation ≥ 1e-6` by the `continue` in the loop
    // above, so at least one score is positive whenever `keptCount ≥ 1` — and with `keptCount ∈ {0, 1}` the
    // expression is `0` or `1 − 1 = 0` on its own. A `sumSq > 0 ? … : 0` here would be a branch no input can
    // reach, which this repository counts as dead code rather than as defensive programming.
    breadth = keptCount > 0 ? (sum * sum) / sumSq - 1 : 0;
  }

  return {
    // The bonus is NOT applied here: it is applied once the whole fleet is known, because the contender
    // gate compares a node's score with the fleet's best — a comparison this function cannot make. The
    // shipped weight is 0.05 (enrolled); an explicit weight of 0 would keep this path exact as
    // `score = bestScore + 0·breadth`.
    score: bestScore,
    breadth,
    collisionShape: bestHumpShape,
    onsetIndex: bestMetricOnset,
    errorEmerged,
    postInjectOnsetDelay,
    dominantMetric: {
      label: bestMetricLabel,
      head: bestMetricHead,
      tail: bestMetricTail,
      // Derived from the single outcome list rather than accumulated in
      // parallel: the transient guard's discarded labels are one outcome of
      // many, and a second accumulator can only disagree with the first.
      transientSkipped: metricDiagnostics
        .filter((d) => d.outcome === 'transient-return')
        .map((d) => d.label),
      breakdown: bestBreakdown,
      dispersionCv: bestDispersionCv,
    },
    metricDiagnostics,
  };
}

/**
 * Compute how long after fault injection a metric first deviated from its
 * pre-injection (clean) baseline.
 *
 * The metric series is split at `injectTimeMs` into a pre-injection window
 * (the fault-free "normal" level, summarised by its median) and a
 * post-injection window. The delay is the timestamp of the first post-inject
 * sample deviating more than 30% from that clean baseline, minus the injection
 * time. This is the temporal causal signal: the fault source's metric leaves
 * its normal level at (or immediately after) injection, while a symptom's lags
 * as the disturbance propagates (Deng Yu's mean free time τ).
 *
 * @param values - The dominant metric's values (aligned with timestamps).
 * @param timestamps - The dominant metric's Unix-ms timestamps.
 * @param injectTimeMs - Fault injection time in Unix ms (0 = unknown).
 * @returns Onset delay in ms, or -1 when undetermined.
 * @internal
 */
function computePostInjectOnsetDelay(
  values: Float64Array | null,
  timestamps: readonly number[] | null,
  injectTimeMs: number,
): number {
  if (!values || !timestamps) return -1;
  if (injectTimeMs <= 0) return -1;
  if (values.length < 3 || timestamps.length !== values.length) return -1;

  // First sample at/after the injection instant — the inject boundary.
  let boundary = -1;
  for (let i = 0; i < timestamps.length; i++) {
    if (timestamps[i]! >= injectTimeMs) {
      boundary = i;
      break;
    }
  }
  // Need at least two clean pre-inject samples and one post-inject sample.
  if (boundary < 2 || boundary >= values.length) return -1;

  // Clean baseline = median of the pre-injection window. The median resists
  // the odd pre-fault outlier, unlike the mean which the fault could inflate.
  const baseline = medianOfRange(values, 0, boundary);
  if (!Number.isFinite(baseline) || baseline <= 0) return -1;

  for (let i = boundary; i < values.length; i++) {
    if (Math.abs(values[i]! - baseline) / baseline > 0.3) {
      // Defensive clamp: with monotonic timestamps this is always >= 0 (the
      // boundary is the first sample at/after injection); the clamp guards
      // against non-monotonic input so a negative delay cannot surface.
      return Math.max(0, timestamps[i]! - injectTimeMs);
    }
  }
  return -1;
}

/**
 * Median of a half-open slice `values[start..end)`.
 *
 * Exported for the self-time signal (`computeSelfTimeScores`), which needs the median of a window at
 * each END of a latency channel and must use the SAME primitive this module's baselines use: two
 * medians would be two estimators, and the whole point of the signal is that the two ends of two
 * different services are measured the same way.
 *
 * Every caller passes a window of at least two samples — the onset baseline (`boundary >= 2`), the
 * robust baseline's fixed 2–5 sample head/tail, and the self-time signal's thirds (`width >= 2`) —
 * so a one-sample window is not a case this function has to answer.
 *
 * @internal
 */
/**
 * The transient guard's question asked of the two SIDES of the injection boundary instead of two samples.
 *
 * `|median(post) − median(pre)| / range` — a two-sample level test in the units the guard already thresholds
 * (`0.3` of the channel's own range). It exists because the shipped statistic is `|values[0] − values[n−1]|`,
 * which is two samples out of 721 standing in for "did this channel settle", and
 * `micro-kinetic-ts-docs/transient-guard-window.md` measured the case that exposes it: `re1ob_adservice_delay_3` alternates
 * between its 5 ms baseline and a 106 ms plateau over 361 of 721 samples and is discarded as a transient,
 * because the sample at index `n − 1` happens to be an off-beat.
 *
 * The distinction from the REVERTED window-estimator arm is the whole point: that arm replaced an estimator of
 * the same two endpoints with a better one (equal-length means of the first and last tenth) and restored every
 * propagated CALLER channel along with the source's, losing 17 cases on the nine cells. A median over a side is
 * not a better estimate of an endpoint — it is a different question, and the answer to it is the one the guard
 * was always meant to give.
 *
 * @param values - The channel's samples, in order.
 * @param timestamps - The same samples' epoch milliseconds; must be the same length as `values`.
 * @param injectTimeMs - The injection boundary, in the same units. `0` means unknown.
 * @param range - `max − min` over the channel, computed by the caller.
 * @returns The permanence, or `undefined` when the boundary cannot be placed — in which case the caller keeps
 *   the shipped statistic for this channel rather than silently widening the population.
 * @internal
 */
function levelPermanence(
  values: Float64Array,
  timestamps: readonly number[],
  injectTimeMs: number,
  range: number,
): number | undefined {
  const split = injectionSplitIndex(timestamps, values.length, injectTimeMs);
  if (split === undefined) return undefined;
  const pre = medianOfRange(values, 0, split);
  const post = medianOfRange(values, split, values.length);
  return range > 0 ? Math.abs(pre - post) / range : 1;
}

/**
 * The permanence of a channel measured at its two ends with a three-sample median instead of a single sample.
 *
 * The shipped statistic compares `values[0]` with `values[n−1]`, so on a 721-sample window ONE sample decides
 * whether a channel is evidence. `re1ob_adservice_delay_3` is the measurement: a 106 ms plateau occupying 361
 * of 721 samples is dropped because the last sample happens to return, and `micro-kinetic-ts-docs/transient-guard-test.md` §4
 * lists five more cases of the same event.
 *
 * This estimator keeps the question ("did the channel move between its start and its end") and the window
 * ("the start and the end", never the interior), and replaces only the LEVEL ESTIMATE at each end: the median
 * of {@link END_WINDOW_SAMPLES} samples, which tolerates one off-beat in three. It is therefore strictly a
 * refinement of the shipped statistic — it can only disagree with it on a channel where one of the two samples
 * the shipped statistic reads is an isolated off-beat, which is exactly the class the reverted window-MEAN arm
 * was built for and the class that arm over-reached on.
 *
 * @param values - The channel's samples, in order.
 * @param range - `max − min` over the channel, computed by the caller.
 * @returns The permanence, or `undefined` when the series is no longer than two end windows — in which case
 *   the caller keeps the shipped statistic rather than letting a split in halves pass for an estimate of two
 *   ends.
 * @internal
 */
function trimmedEndPermanence(values: Float64Array, range: number): number | undefined {
  const n = values.length;
  const k = END_WINDOW_SAMPLES;
  // At most two windows' worth of samples leaves no interior between them, so a "first three" and a "last
  // three" that partition the series is a split in halves rather than an estimate of two ENDS — which is the
  // level test, one sample at a time. The floor is structural rather than a tuning constant: below it the
  // arm IS the shipped statistic.
  if (n <= 2 * k) return undefined;
  if (!(range > 0)) return 1;
  const head = medianOfRange(values, 0, k);
  const tail = medianOfRange(values, n - k, n);
  return Math.abs(head - tail) / range;
}

/**
 * Where the injection boundary falls in a channel's sample array — `undefined` when it cannot be placed.
 *
 * This is the ONE owner of the precondition the level test refuses on, extracted because a second reader
 * appeared: the FSE'26 runner prints how many cases on its corpus can place a boundary at all, and a
 * census that retyped these four lines would answer a slightly different question than the estimator it
 * claims to describe. The refusals are, in order: the boundary is unknown (`injectTimeMs <= 0`), the
 * channel carries no timestamps (`timestamps` shorter than the samples), or one side holds fewer than
 * three samples — the floor `preInjectionWindow` uses, because a median of two is an average and an
 * average is what the two-sample statistic already is.
 *
 * @param timestamps - Epoch milliseconds, ascending, one per sample.
 * @param sampleCount - The number of samples the caller holds (`values.length`).
 * @param injectTimeMs - The injection boundary in the same units. `0` means unknown.
 * @returns The index of the first post-injection sample, or `undefined`.
 */
export function injectionSplitIndex(
  timestamps: readonly number[],
  sampleCount: number,
  injectTimeMs: number,
): number | undefined {
  if (!(injectTimeMs > 0) || timestamps.length !== sampleCount) return undefined;
  let split = -1;
  for (let i = 0; i < timestamps.length; i++) {
    if (timestamps[i]! >= injectTimeMs) {
      split = i;
      break;
    }
  }
  if (split < 3 || sampleCount - split < 3) return undefined;
  return split;
}

export function medianOfRange(values: Float64Array, start: number, end: number): number {
  const slice = Array.from(values.slice(start, end)).sort((a, b) => a - b);
  const n = slice.length;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return slice[mid]!;
  return (slice[mid - 1]! + slice[mid]!) / 2;
}

// ── Edge Propagation Weight ───────────────────────────────

/**
 * Compute propagation weight for a single topology edge.
 *
 * ### Propagation Signal Tiers (Priority Order)
 *
 * 1. **Pearson cross-service correlation** (highest priority):
 *    Direct metric correlation across services. Strong co-variation confirms
 *    fault propagation — the strongest possible propagation signal.
 *
 * 2. **BOCPD/MAD propagation velocity** (secondary, I8-P4c):
 *    When Pearson fails, use propagation velocity model: detect anomaly onset
 *    independently for source and target, compute P(propagation | Δt).
 *    This replaces the old static fallback with continuous probability
 *    from changepoint analysis per Deng Yu's mean free time τ.
 *
 * 3. **Data-adaptive anomaly score similarity** (last resort):
 *    Only when both Pearson AND velocity models fail. Uses anomaly score
 *    difference as a weak proxy for propagation. Least reliable signal
 *    and only deployed when no better data source is available.
 *
 * @internal
 */
function computeEdgePropagationWeight(
  edge: CallEdge,
  sourceMetrics: readonly TimeSeries[] | undefined,
  targetMetrics: readonly TimeSeries[] | undefined,
  anomalyScores: ReadonlyMap<ServiceId, number>,
  anomalyOnsetTimes: ReadonlyMap<ServiceId, number>,
  cfg: TopologyFaultGraphConfig,
): EdgeWeightResult {
  // ── Tier 1: Cross-service correlation (Spearman or Pearson) ─
  if (sourceMetrics && sourceMetrics.length > 0 && targetMetrics && targetMetrics.length > 0) {
    const corrWeight =
      cfg.correlationMethod === 'spearman'
        ? computeMaxSpearmanCorrelation(sourceMetrics, targetMetrics, cfg.minDataPoints)
        : computeMaxPearsonCorrelation(sourceMetrics, targetMetrics, cfg.minDataPoints);

    if (corrWeight !== null) {
      // Apply temporal causality bonus. The graph writes Number.MAX_SAFE_INTEGER where a
      // service's dominant metric never left its baseline (see computeAnomalyFeatures), i.e. the
      // onset was NOT MEASURED — not a very late one. Read as a number it is the largest possible
      // value, so `sourceOnset < targetOnset` would award a bonus on the strength of a target
      // onset nobody observed. topo-deduction.ts normalises this exact sentinel to undefined for
      // the same reason; do the same here so a missing onset cannot masquerade as a late one.
      const sourceRaw = anomalyOnsetTimes.get(edge.from);
      const targetRaw = anomalyOnsetTimes.get(edge.to);
      const sourceOnset =
        sourceRaw === undefined || sourceRaw === Number.MAX_SAFE_INTEGER ? undefined : sourceRaw;
      const targetOnset =
        targetRaw === undefined || targetRaw === Number.MAX_SAFE_INTEGER ? undefined : targetRaw;
      const temporalBonus =
        cfg.useTemporalCausality &&
        sourceOnset !== undefined &&
        targetOnset !== undefined &&
        sourceOnset < targetOnset
          ? cfg.temporalBonus
          : 0;

      const finalWeight = Math.min(1, corrWeight + temporalBonus);
      return {
        weight: finalWeight,
        method: cfg.correlationMethod,
        temporalBonus: temporalBonus > 0,
      };
    }
  }

  // ── Tier 2: Propagation velocity (BOCPD/MAD) ────────────
  if (
    cfg.usePropagationVelocity &&
    sourceMetrics &&
    sourceMetrics.length > 0 &&
    targetMetrics &&
    targetMetrics.length > 0
  ) {
    const sourceValues = sourceMetrics[0]!.values;
    const targetValues = targetMetrics[0]!.values;

    if (sourceValues.length >= 5 && targetValues.length >= 5) {
      const useBOCPD = cfg.propagationVelocity?.useBOCPD ?? false;
      const expectedDirectLatency = cfg.propagationVelocity?.expectedDirectLatency ?? 1.0;

      // `computePropagationVelocity` and its entire call chain
      // (`bocpdDetectOnset`, `computeAutoSensitivity`, `computeMADThreshold`,
      // `detectMADOnset`) contain no `throw` statements — they degrade
      // gracefully to `propagationProbability: 0` for pathological input
      // (e.g. all-zero series) rather than raising. The former try/catch
      // fallback was therefore unreachable dead code.
      const velocityResult = computePropagationVelocity(sourceValues, targetValues, {
        useBOCPD,
        expectedDirectLatency,
        // Only forward the BOCPD tuning when present: spreading `undefined`
        // would overwrite the merged default config with `bocpd: undefined`.
        ...(cfg.propagationVelocity?.bocpd ? { bocpd: cfg.propagationVelocity.bocpd } : {}),
      });

      if (velocityResult.propagationProbability > 0) {
        const sourceScore = anomalyScores.get(edge.from)!;
        const targetScore = anomalyScores.get(edge.to)!;
        const anomalyCorrelation = 1 - Math.abs(sourceScore - targetScore);

        // Edge weight = anomaly correlation × propagation probability
        const velocityWeight = Math.max(
          0,
          Math.min(1, anomalyCorrelation * velocityResult.propagationProbability),
        );

        if (velocityWeight > 0.05) {
          return {
            weight: velocityWeight,
            method: velocityResult.method === 'bocpd' ? 'bocpd_velocity' : 'mad_velocity',
            temporalBonus: false,
          };
        }
      }
    }
  }

  // ── Tier 3: Data-adaptive anomaly score similarity ──────
  const sourceScore = anomalyScores.get(edge.from) ?? 0;
  // `edge.to` is always a graph node (tier 3 is only reached for real edges),
  // so the target score lookup is always defined.
  const targetScore = anomalyScores.get(edge.to)!;

  // Anomaly score difference as weak proxy for correlation
  const correlationProxy = 1 - Math.abs(sourceScore - targetScore);

  // Apply data-adaptive gain based on anomaly magnitude
  // Higher average anomaly → higher weight for co-anomalous edges
  const avgScore = (sourceScore + targetScore) / 2;
  const gainFactor = Math.min(1, avgScore * 2);

  const similarityWeight = correlationProxy * (0.3 + 0.7 * gainFactor);

  return {
    weight: Math.max(0.05, Math.min(1, similarityWeight)),
    method: 'anomaly_similarity',
    temporalBonus: false,
  };
}

// ── Spearman Rank Correlation ───────────────────────────────

/**
 * Compute the maximum absolute Spearman rank correlation coefficient
 * between any metric pair from source and target services.
 *
 * Spearman rank correlation (ρ) measures monotonic relationship
 * strength without assuming linearity.  It converts values to ranks
 * then computes Pearson correlation on the ranks:
 *
 *   ρ = 1 − (6 × Σd²) / (n(n² − 1))     (no ties)
 *
 * where d is the rank difference for each pair.  Average ranks are
 * assigned for ties.
 *
 * Spearman is preferred over Pearson for microservice fault
 * propagation because:
 *   - CPU → latency is often logarithmic, not linear
 *   - Memory leak → throughput effect is sigmoidal
 *   - Outliers and scale differences don't distort ranks
 *
 * @internal
 */
function computeMaxSpearmanCorrelation(
  sourceMetrics: readonly TimeSeries[],
  targetMetrics: readonly TimeSeries[],
  minDataPoints: number,
): number | null {
  let maxAbsCorr = -1;

  for (const srcTs of sourceMetrics) {
    if (srcTs.values.length < minDataPoints) continue;

    for (const tgtTs of targetMetrics) {
      if (tgtTs.values.length < minDataPoints) continue;

      // `minLen` is always >= `minDataPoints` here: both outer loops
      // `continue` when either `srcTs.values.length` or `tgtTs.values.length`
      // is below `minDataPoints`, so their minimum cannot be. The former
      // `minLen < minDataPoints` guard was unreachable dead code.
      const minLen = Math.min(srcTs.values.length, tgtTs.values.length);

      const r = spearmanCorrelation(srcTs.values, tgtTs.values, minLen);
      if (r !== null) {
        const absR = Math.abs(r);
        if (absR > maxAbsCorr) maxAbsCorr = absR;
      }
    }
  }

  return maxAbsCorr >= 0 ? maxAbsCorr : null;
}

/**
 * Compute Spearman rank correlation coefficient (ρ).
 *
 * Algorithm:
 *   1. Rank each array independently (average rank for ties)
 *   2. Compute Pearson correlation on the ranks
 *   3. Return ρ ∈ [−1, 1] or null if degenerate
 *
 * Complexity: O(n log n) due to sorting for ranking.
 *
 * @internal
 */
function spearmanCorrelation(xs: Float64Array, ys: Float64Array, n: number): number | null {
  // ── Rank xs ──────────────────────────────────────────
  const xRanks = rankValues(xs, n);
  if (!xRanks) return null;

  // ── Rank ys ──────────────────────────────────────────
  const yRanks = rankValues(ys, n);
  if (!yRanks) return null;

  // ── Pearson correlation on ranks ─────────────────────
  return pearsonCorrelation(xRanks, yRanks, n);
}

/**
 * Rank a Float64Array with average rank for ties.
 *
 * Returns a Float64Array of ranks where each element's rank is its
 * position in the sorted order (1-indexed), with tied values
 * sharing the average of their rank positions.
 *
 * Returns null if all values are identical (undefined rank).
 *
 * @internal
 */
function rankValues(values: Float64Array, n: number): Float64Array | null {
  // Create index array and sort by value
  const indices = Array.from({ length: n }, (_, i) => i);
  indices.sort((a, b) => values[a]! - values[b]!);

  // Check for degeneracy
  if (values[indices[0]!]! === values[indices[n - 1]!]!) return null;

  // Assign average ranks for ties
  const ranks = new Float64Array(n);
  let i = 0;
  while (i < n) {
    // Find the end of the tie group
    let j = i + 1;
    while (j < n && values[indices[j]!]! === values[indices[i]!]!) j++;
    // Average rank for positions i to j-1 (1-indexed: i+1 to j)
    const avgRank = (i + 1 + j) / 2;
    for (let k = i; k < j; k++) {
      ranks[indices[k]!] = avgRank;
    }
    i = j;
  }

  return ranks;
}

/**
 * Compute the maximum absolute Pearson correlation coefficient between
 * any metric pair from source and target services.
 *
 * For each metric in source (e.g., "cpu_usage"), we find the best-correlated
 * metric in target (e.g., "cpu_usage", "mem_usage", "disk_usage") and compute
 * the Pearson r. The maximum |r| across all pairs is returned.
 *
 * This handles the case where a fault in service A's CPU manifests as
 * increased latency in service B — the correlation is between different
 * metric types, not just same-named metrics.
 *
 * Returns null if neither service has sufficient data for correlation.
 *
 * @internal
 */
function computeMaxPearsonCorrelation(
  sourceMetrics: readonly TimeSeries[],
  targetMetrics: readonly TimeSeries[],
  minDataPoints: number,
): number | null {
  let maxAbsCorr = -1;

  for (const srcTs of sourceMetrics) {
    if (srcTs.values.length < minDataPoints) continue;

    for (const tgtTs of targetMetrics) {
      if (tgtTs.values.length < minDataPoints) continue;

      // Align time-series to the minimum common length. `minLen` is always
      // >= `minDataPoints` here (both outer loops already `continue` on short
      // series), so the former `minLen < minDataPoints` guard was unreachable
      // dead code.
      const minLen = Math.min(srcTs.values.length, tgtTs.values.length);

      const r = pearsonCorrelation(srcTs.values, tgtTs.values, minLen);
      if (r !== null) {
        const absR = Math.abs(r);
        if (absR > maxAbsCorr) maxAbsCorr = absR;
      }
    }
  }

  return maxAbsCorr >= 0 ? maxAbsCorr : null;
}

/**
 * Compute the Pearson product-moment correlation coefficient.
 *
 * r = Σ[(x_i - x̄)(y_i - ȳ)] / √[Σ(x_i - x̄)² · Σ(y_i - ȳ)²]
 *
 * Returns null if either series has zero variance (all values identical).
 *
 * @internal
 */
function pearsonCorrelation(xs: Float64Array, ys: Float64Array, n: number): number | null {
  // Compute means
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i]!;
    sumY += ys[i]!;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  // Compute covariance and variances
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - meanX;
    const dy = ys[i]! - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  // Handle zero variance
  if (varX === 0 || varY === 0) return null;

  return cov / Math.sqrt(varX * varY);
}

// ── Baseline Strategy Selection ────────────────────────────

/**
 * Where the series is split by the injection time: the index of the first sample at or after `t₀`.
 *
 * One function rather than the same five lines in three callers, because the split is the boundary every
 * window question is asked about and a second copy of it can only disagree with the first.
 *
 * @param values - The metric's samples, in timestamp order.
 * @param timestamps - The sample timestamps (Unix ms), aligned with `values`.
 * @param injectTimeMs - Fault injection time in Unix ms (`<= 0` = unknown).
 * @returns The split index and the aligned length, or `undefined` when no sample reaches `t₀`.
 * @internal
 */
function preSplitIndex(
  values: Float64Array,
  timestamps: readonly number[],
  injectTimeMs: number,
): { split: number; n: number } | undefined {
  if (!(injectTimeMs > 0)) return undefined;
  const n = Math.min(values.length, timestamps.length);
  for (let i = 0; i < n; i++) {
    if (timestamps[i]! >= injectTimeMs) return { split: i, n };
  }
  return undefined;
}

/**
 * How far the PRE-injection segment moved between its own first and second half, SIGNED, relative to its level.
 *
 * This is the statistic the `pre-injection-stationary` guard is built on, and it is a property of the
 * segment rather than of the deviation: a level that is still climbing is not a level, whatever estimator
 * reads it. Both halves are summarised by their MEDIAN, which is the same estimator the baseline itself
 * uses — a guard that judged a median with a mean would refuse windows the baseline would have read
 * correctly, and vice versa.
 *
 * `undefined` means the segment cannot be judged, in exactly three ways: no sample reaches `t₀`, the
 * pre-segment is narrower than {@link MIN_STATIONARY_PRE_SAMPLES}, or its level is not positive (a level of
 * zero is not a denominator). A caller that wants a boolean has one: `drift !== undefined && drift <= max`.
 *
 * **The denominator is the segment's OWN median**, not its first half and not its mean. Against the mean, a
 * single start-up spike inflates the denominator and a real ramp reads as flat; against the first half, the
 * statistic becomes a ratio of two levels rather than a fraction of one, and the "0.25" in the config would
 * stop meaning a quarter of the level.
 *
 * **The sign is not decoration.** `median(second half) − median(first half)` is positive when the segment is
 * still climbing and negative when it opened high and settled, and the two shapes want opposite decisions:
 * a median of a RISING segment under-estimates the level at `t₀` — so the post-injection samples look like a
 * rise on their own, and a rise is the unbounded side of the deviation — while a median of a SETTLING segment
 * over-estimates it, which suppresses the truth's rise against a drop side that is capped at `log10(2)`
 * regardless. `|drift|` cannot tell those apart; `drift` can, and that reading is
 * {@link PreWindowGuard.kind} `non-rising`.
 *
 * @param values - The metric's samples, in timestamp order.
 * @param timestamps - The sample timestamps (Unix ms), aligned with `values`.
 * @param injectTimeMs - Fault injection time in Unix ms (`<= 0` = unknown).
 * @returns `(median(second half) − median(first half)) / |median(pre-segment)|`, or `undefined`.
 */
export function preWindowDrift(
  values: Float64Array,
  timestamps: readonly number[],
  injectTimeMs: number,
): number | undefined {
  const boundary = preSplitIndex(values, timestamps, injectTimeMs);
  if (boundary === undefined) return undefined;
  const { split } = boundary;
  if (split < MIN_STATIONARY_PRE_SAMPLES) return undefined;

  const half = Math.floor(split / 2);
  const first = medianOfRange(values, 0, half);
  const second = medianOfRange(values, half, split);
  const level = Math.abs(medianOfRange(values, 0, split));
  if (!(level > 0)) return undefined;
  if (!Number.isFinite(first) || !Number.isFinite(second)) return undefined;

  return (second - first) / level;
}

/**
 * The window a metric's deviation would be measured over, plus the reason when there is none.
 *
 * Two segments and nothing else: every sample BEFORE `injectTimeMs` answers "what level did this service
 * hold?", and every sample at or after it answers "what did the metric do?". The baseline is the pre-segment
 * MEDIAN, which is the one estimator that survives both shapes this corpus contains — a start-up plateau of
 * a few dozen samples inside a pre-segment of hundreds cannot move a median, while it moves a `max` by the
 * plateau's whole height and a mean by its share.
 *
 * **The refusal is part of the answer, and that is the change.** This function used to return `undefined` and
 * nothing else, which made six different failures one bit: the anchored arm can decline a series because the
 * injection time is unknown, because no sample reaches it, because a side is narrower than `max(3, ⌈n/10⌉)`,
 * because the baseline is not positive, because the pre-segment is too short to halve, or because a guard
 * refused the drift it read. A cell that did not move then could not be told apart from a cell where every
 * series was refused, and on RE2:SockShop that distinction is the whole question.
 *
 * A non-positive baseline is refused because a level of zero is not a denominator and `post / 0` is not a
 * level of anything; a narrow side is refused by the tenth-of-the-series floor the zero-baseline and transient
 * guards already use, so a "pre-window" of two samples fails a rule rather than a taste. The caller keeps the
 * shipped window in every refusal, which is what makes this an option rather than a silent change of
 * estimator — and the refusal is COUNTED, which is what makes the option measurable.
 *
 * @param values - The metric's samples, in timestamp order.
 * @param timestamps - The sample timestamps (Unix ms), aligned with `values`.
 * @param injectTimeMs - Fault injection time in Unix ms (`<= 0` = unknown).
 * @param guard - The condition the pre-segment must meet, or `undefined` for none.
 * @returns A placed window with its drift, or a refusal with its reason and the same drift when readable.
 */
export function probePreInjectionWindow(
  values: Float64Array,
  timestamps: readonly number[],
  injectTimeMs: number,
  guard?: PreWindowGuard,
): PreWindowProbe {
  const boundary = preSplitIndex(values, timestamps, injectTimeMs);
  if (boundary === undefined) {
    return {
      placed: false,
      reason: injectTimeMs > 0 ? 'no-boundary' : 'no-injection-time',
      drift: undefined,
    };
  }
  const { split, n } = boundary;

  const floorWidth = Math.max(3, Math.ceil(n * 0.1));
  if (split < floorWidth || n - split < floorWidth) {
    return { placed: false, reason: 'narrow-segment', drift: undefined };
  }

  const baseline = medianOfRange(values, 0, split);
  if (!(baseline > 0)) {
    return { placed: false, reason: 'non-positive-baseline', drift: undefined };
  }

  // The guard, and it is deliberately a condition on the SEGMENT rather than on the estimator: a median of a
  // ramp is a number the service never held, so a window that cannot certify its own level is refused whole
  // rather than repaired. `undefined` from `preWindowDrift` means the segment is too short to halve, and
  // `undecidable-drift` says so — a census that read that refusal as `drift` could not tell a corpus of short
  // series from a corpus of ramps.
  const drift = preWindowDrift(values, timestamps, injectTimeMs);
  if (!judgePreWindowDrift(drift, guard)) {
    return { placed: false, reason: drift === undefined ? 'undecidable-drift' : 'drift', drift };
  }

  let max = -Infinity;
  let min = Infinity;
  for (let i = split; i < n; i++) {
    const v = values[i]!;
    if (v > max) max = v;
    if (v < min) min = v;
  }
  return { placed: true, baseline, max, min, drift };
}

/**
 * The window itself, for the one caller that only needs the three numbers.
 *
 * A wrapper and not a second implementation: the refusal REASONS and the placed window both come from
 * {@link probePreInjectionWindow}, so the engine's decision and the census' count are the same call. A caller
 * that wants to know WHY a series was refused asks the probe; a caller that only wants to score asks this.
 */
function preInjectionWindow(
  values: Float64Array,
  timestamps: readonly number[],
  injectTimeMs: number,
  guard?: PreWindowGuard,
): { baseline: number; max: number; min: number } | undefined {
  const probe = probePreInjectionWindow(values, timestamps, injectTimeMs, guard);
  return probe.placed ? { baseline: probe.baseline, max: probe.max, min: probe.min } : undefined;
}

/**
 * Auto-detect the optimal baseline strategy from metric distribution.
 *
 * **Bimodality detection:**
 *   bimodal = (median − min) / (max − min) < 0.3
 *           ∧ (max − Q3) / (Q3 − Q1) > 2.0
 *
 * A bimodal distribution (most values near baseline, few spike values)
 * **Spike-dominated detection:**
 *   Count values > 0.8 × max.  If 30–70% of points are in the spike,
 *   the metric is spike-dominated (most points elevated, few baseline).
 *   This pattern (common in stress-ng benchmarks like OnlineBoutique)
 *   benefits from Q25 baseline which picks the low-baseline minority.
 *
 *   For continuous data (SockShop, most values spread across range),
 *   few values exceed the 0.8×max threshold → sliding-window.
 *
 * @internal
 */
function detectBaselineStrategy(values: Float64Array, n: number): 'q25' | 'sliding-window' {
  // Indexed scan, not Math.min(...values.slice(0, n)): spreading more than ~125k typed-array
  // elements as function arguments throws RangeError and aborts the whole RCA on a long metric
  // series (a production-scale latency/metric trace). O(n) with no argument-count ceiling.
  let minVal = Number.POSITIVE_INFINITY;
  let maxVal = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  if (maxVal === minVal) return 'sliding-window';

  const spikeThreshold = maxVal * 0.8;
  let spikeCount = 0;
  for (let i = 0; i < n; i++) {
    if (values[i]! >= spikeThreshold) spikeCount++;
  }

  const spikeRatio = spikeCount / n;

  // Spike-dominated: 30-70% of data elevated → bimodal with spike majority
  // (e.g. OB order-svc: 5/10 > 0.8×max → Q25 finds the 3 baseline points)
  return spikeRatio > 0.3 && spikeRatio <= 0.7 ? 'q25' : 'sliding-window';
}

/**
 * Compute a robust baseline when change-point detection fails,
 * using the selected strategy.
 *
 * The baseline must be the PRE-anomaly level. A rise starts low and climbs
 * high, so its pre-anomaly level is the LOW side; a drop starts high and
 * falls low, so its pre-anomaly level is the HIGH side. Picking the minimum
 * window unconditionally (the previous behaviour) inverted a drop — the low
 * tail became the "baseline" and the high pre-drop level became a spurious
 * 142× "rise", letting a symptom that merely fell to ~0 outrank the fault's
 * genuine percentage increase. We therefore detect the trend direction from
 * the two halves of the series and select the extreme window on the
 * pre-anomaly side: minimum-mean windows for a rise, maximum-mean windows
 * for a drop.
 *
 * One shape defeats BOTH the half-mean direction detector and the
 * 25%-of-whole anchor: a CRASH VICTIM, whose series is a SHORT pre-crash
 * head (5-9 high samples) followed by a LONG near-zero tail. The tail
 * dominates both half-means (a noise-level coin flip that flips the drop into
 * a "rise") and the 25% anchor window (diluting the baseline low and
 * re-scoring the drop as a 13x-200x rise — the TT RE3 F3/F4 signature, base
 * 0.025-0.244 in the wild). A crash is recognised unambiguously by its
 * collapsed tail (median < 10% of the head median); we anchor it directly to
 * the head's upper quartile instead of running the half-mean / window
 * inference. Everything else keeps the original inference, so a long-plateau
 * drop (OB/SS RE3) is untouched.
 *
 * @internal
 */
function computeRobustBaseline(
  values: Float64Array,
  n: number,
  strategy: 'q25' | 'sliding-window',
  fallbackMean: number,
): number {
  const headWin = Math.max(2, Math.min(5, n));
  const tailWin = Math.max(2, Math.min(5, n));
  const headMedian = medianOfRange(values, 0, headWin);
  const tailMedian = medianOfRange(values, n - tailWin, n);

  // Crash-victim signature: the tail collapsed to < 10% of the head level.
  // Anchor directly to the head upper quartile (the pre-crash level) — the
  // half-mean / window inference below is defeated by the long near-zero tail.
  // The upper quartile (not the median/max) sits near the pre-crash peak and
  // tolerates a single low outlier in the head.
  const isCrash = headMedian > 0.001 && tailMedian < headMedian * 0.1;
  if (isCrash) {
    const headSorted = Array.from(values.slice(0, headWin)).sort((a, b) => a - b);
    const upperIdx = Math.min(headSorted.length - 1, Math.ceil(headSorted.length * 0.75) - 1);
    // `upperIdx` is at or above the median index of the head window, so
    // `headSorted[upperIdx] >= headMedian`, and reaching this branch already
    // requires `headMedian > 0.001`. The upper quartile is therefore always a
    // usable baseline here — a `> 0.001 ? … : fallbackMean` guard would carry a
    // permanently unreachable arm, so the value is returned directly.
    return headSorted[upperIdx]!;
  }

  // Trend direction from the two halves: a drop's first half is higher.
  const half = Math.floor(n / 2);
  let firstSum = 0;
  for (let i = 0; i < half; i++) firstSum += values[i]!;
  let secondSum = 0;
  for (let i = half; i < n; i++) secondSum += values[i]!;
  const isDrop = firstSum / half > secondSum / (n - half);

  if (strategy === 'q25') {
    const sorted = Array.from(values.slice(0, n)).sort((a, b) => a - b);
    if (isDrop) {
      // Pre-drop baseline is the HIGH quarter of the distribution.
      const lo = Math.floor(n * 0.75);
      let sum = 0;
      for (let k = lo; k < n; k++) sum += sorted[k]!;
      const highMean = sum / (n - lo);
      return highMean > 0.001 ? highMean : fallbackMean;
    }
    const q25Idx = Math.max(1, Math.floor(n * 0.25));
    let sum = 0;
    for (let k = 0; k < q25Idx; k++) sum += sorted[k]!;
    const q25Mean = sum / q25Idx;
    return q25Mean > 0.001 ? q25Mean : fallbackMean;
  }

  // sliding-window: minimum-mean window for a rise, maximum-mean for a drop.
  const winSize = Math.max(2, Math.ceil(n * 0.25));
  let extremeWinMean = isDrop ? -Infinity : Infinity;
  for (let w = 0; w <= n - winSize; w++) {
    let winSum = 0;
    for (let k = 0; k < winSize; k++) winSum += values[w + k]!;
    const winMean = winSum / winSize;
    if (isDrop ? winMean > extremeWinMean : winMean < extremeWinMean) {
      extremeWinMean = winMean;
    }
  }
  return extremeWinMean > 0.001 ? extremeWinMean : fallbackMean;
}
