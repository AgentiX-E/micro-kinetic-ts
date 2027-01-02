/**
 * Graph types for microservice topology and fault propagation modeling.
 *
 * These types model the "Collision Tree" concept from Deng Yu's kinetic theory:
 * - Service nodes ↔ particles in a gas
 * - Call edges ↔ collision interactions
 * - Propagation weights ↔ collision cross-sections
 * - Cycles ↔ closed-loop collisions (proven to vanish in rarefied gas limit)
 *
 * @module types/graph
 */

import type { FailedEdgeEvidence } from '../interfaces/rca-engine.js';
import type { LabelPriorProfile } from './label-prior.js';

/** Unique identifier for a service node. */
export type ServiceId = string;

/** Edge type within a microservice call graph. */
export type EdgeType = 'REST' | 'gRPC' | 'MQ' | 'CALLBACK' | 'ASYNC';

/** A single service node in the call graph. */
export interface ServiceNode {
  /** Unique identifier, e.g. "checkoutservice" */
  readonly id: ServiceId;
  /** Human-readable name */
  readonly name: string;
  /** Kubernetes namespace or logical grouping */
  readonly namespace: string;
  /** Arbitrary key-value labels for categorization */
  readonly labels: Readonly<Record<string, string>>;
}

/** A directed call edge between two services. */
export interface CallEdge {
  /** Source service ID */
  readonly from: ServiceId;
  /** Target service ID */
  readonly to: ServiceId;
  /** Protocol/transport type */
  readonly type: EdgeType;
  /** Call rate in calls per minute */
  readonly callRate: number;
  /** P99 latency in milliseconds */
  readonly p99Latency: number;
  /** Error rate (0-1) */
  readonly errorRate: number;
}

/** The input service call graph (pre-analysis). */
export interface ServiceCallGraph {
  /** All service nodes, keyed by ID */
  readonly nodes: ReadonlyMap<ServiceId, ServiceNode>;
  /** All directed call edges */
  readonly edges: readonly CallEdge[];
  /** Normalized system load (0-1), used for load threshold theorem */
  readonly systemLoad: number;
}

/** A detected directed cycle in the propagation graph. */
export interface DetectedCycle {
  /** Ordered list of node IDs forming the cycle */
  readonly nodePath: readonly ServiceId[];
  /**
   * Collision contribution weight: w(C) = ∏_{e∈C} propagationWeight(e)
   * Maps to Deng Yu's cycle contribution in the collision tree expansion.
   */
  readonly contribution: number;
  /** True if contribution exceeds the prune threshold */
  readonly significant: boolean;
}

/**
 * Why one metric did or did not contribute to its node's anomaly score.
 *
 * Every early exit inside the anomaly scorer is named, because collapsing them
 * into a single "skipped" bucket destroys the only distinction that matters: a
 * metric discarded by a guard calls for a guard fix, while a metric that was
 * scored and out-competed calls for a scoring fix.
 *
 * - `kept` — scored, and contributed a candidate to the maximum.
 * - `too-few-samples` — fewer than two samples; no deviation is definable.
 * - `non-positive-mean` — a non-positive mean makes every ratio meaningless.
 * - `duty-cycled-idle` — zero for over 40% of its history, so its idle→active
 *   step yields an unbounded artifact ratio rather than an anomaly.
 * - `transient-return` — returns to its starting level over a non-zero
 *   baseline: a propagated symptom, not a source shift.
 * - `near-zero-baseline-rise` — baseline below the 0.001 floor, so a relative
 *   rise is undefined.
 * - `sub-epsilon-deviation` — a relative deviation indistinguishable from
 *   floating-point error.
 */
export type MetricDiagnosticOutcome =
  | 'kept'
  | 'too-few-samples'
  | 'non-positive-mean'
  | 'duty-cycled-idle'
  | 'transient-return'
  | 'near-zero-baseline-rise'
  | 'sub-epsilon-deviation'
  /**
   * The metric counts how much work the service was HANDED (the demand family, `workload`), which is a
   * routing outcome rather than a property of the service's behaviour. A separate member from the shape
   * guards above on purpose: those say the metric's series is uninformative, and this says the metric is
   * informative about the wrong thing.
   */
  | 'demand-not-health'
  /**
   * A TRANSPORT channel (a latency percentile) whose head window has no level at all — the service answered
   * nothing there, so the channel's relative rise measures the ARRIVAL OF TRAFFIC rather than slowness.
   *
   * Its own member rather than `near-zero-baseline-rise`, because the two ask different questions: that
   * guard tests the BASELINE MEAN against epsilon `0.001` for every family, while this one tests whether
   * the transport channel had a LEVEL — a percentile reading exactly `0` is an absence, not a small value,
   * and `0.002` passes the epsilon while still being "no traffic at the start of the window".
   */
  | 'zero-baseline-transport';

/**
 * The decomposition of a metric's feature-weighted anomaly score.
 *
 * **THREE of the seven fields hold BONUSES, not the statistics their names claim.** The names are
 * the raw features that enter the bonus; the value is what the bonus ADDED to the score:
 *
 *   score = deviation + trend + cv + burst
 *
 * Named for what it IS rather than `MetricBreakdown`, because the failure diagnostics carry a
 * RICHER record of the same shape — `MetricBreakdown` in the tree package, which adds the collapse
 * discount and inherits this one. Two hand-written copies of one shape is how the bonus semantics
 * came to be documented in one place and read as raw statistics in the other: a screen built on `cv`
 * as if it were a coefficient of variation reported a bimodal dispersion from a clamped bonus.
 */
export interface MetricScoreBreakdown {
  /** `log10(1 + ratio)` — the direction-aware deviation magnitude, the score's main term. */
  readonly deviation: number;
  /** The monotonic-slope BONUS: `trendStrength × 0.15`, or 0 below a strength of 0.1. */
  readonly trend: number;
  /**
   * The coefficient-of-variation BONUS: `min(cv, 1.5) × 0.05`, or 0 when the raw cv is at or below
   * 0.5. Clamped at both ends, so it takes only three kinds of value — `0`, the ceiling `0.075`,
   * and the 50 steps between `0.025` and `0.075`.
   */
  readonly cv: number;
  /** The burst BONUS: `deviation × 0.1` when a point exceeds mean + 3σ, else 0. */
  readonly burst: number;
  /** `(max − baseline) / baseline` — the raw rise component. */
  readonly riseRatio: number;
  /** `(baseline − min) / baseline` — the raw drop component. */
  readonly dropRatio: number;
  /** The pre-anomaly baseline both ratios were measured against. */
  readonly baselineMean: number;
}

/**
 * The fate of one metric inside one node's anomaly competition.
 *
 * Every metric a node carries yields exactly one entry, so the list can be
 * reconciled against the metric inventory that produced it — a silently missing
 * metric would be indistinguishable from a discarded one.
 */
export interface MetricDiagnostic {
  /** The metric label, as it appears in the node's series. */
  readonly label: string;
  /** What happened to the metric. */
  readonly outcome: MetricDiagnosticOutcome;
  /**
   * The feature-weighted score the metric reached. Zero for every outcome other
   * than `kept`; for a kept metric it is the SAME number the node's anomaly
   * score was maximised over, not a re-derivation that could drift from it.
   */
  readonly score: number;
  /** The score decomposition. Present only when `outcome` is `kept`. */
  readonly breakdown?: MetricScoreBreakdown;
}

/**
 * Which transform separates a graph's reported anomalies from their deviations.
 *
 * See {@link FaultPropagationGraph.anomalyNormalization}.
 */
export type AnomalyNormalization = 'none' | 'rank' | 'minmax';

/**
 * Fault propagation graph — the core data structure for collision tree RCA.
 *
 * This is built from a ServiceCallGraph by annotating edges with
 * propagation probabilities derived from metric anomalies.
 */
export interface FaultPropagationGraph {
  /** Underlying service call graph */
  readonly callGraph: ServiceCallGraph;
  /** Flattened propagation weights array, indexed by edge order */
  readonly propagationWeights: Float64Array;
  /** Per-node anomaly scores (0-1, where 1 = fully anomalous) */
  readonly anomalyScores: ReadonlyMap<ServiceId, number>;
  /**
   * The same anomalies in DEVIATION space — before any normalisation rescaled them.
   *
   * A builder that does not normalise reports the same map it reports as `anomalyScores`; a builder
   * that does keeps the pre-transform values here. It exists because an EXTENSIVE operator — one that
   * adds a callee's anomaly into a caller's, or subtracts it back out — is defined on a deviation and
   * not on a rank, and such an operator must be able to find the space its algebra is valid in rather
   * than infer it from the population's size.
   */
  readonly rawAnomalyScores: ReadonlyMap<ServiceId, number>;
  /**
   * Which transform separates {@link rawAnomalyScores} from {@link anomalyScores}.
   *
   * `'none'` — no transform ran. `'rank'` — the scores are average ranks scaled to [0, 1], so they
   * carry an order and no magnitude. `'minmax'` — an affine rescale, so they are still extensive, in
   * units of the fleet's widest deviation.
   */
  readonly anomalyNormalization: AnomalyNormalization;
  /**
   * Per-node anomaly ONSET indices — the earliest data-point index (in the
   * service's own time series) where its metric deviated from normal. Used
   * as a dataset-agnostic causality signal: the fault source's anomaly onset
   * precedes its downstream neighbours'. Derived purely from the time series
   * (change-point detection), never from dataset metadata such as inject_time.
   */
  readonly anomalyOnsetTimes: ReadonlyMap<ServiceId, number>;
  /**
   * Per-node dominant metric — the metric that actually drove the node's
   * anomaly score (highest feature-weighted deviation). Used by diagnostics
   * to surface the TRUE anomaly driver rather than a metric picked by a
   * separate ratio heuristic (which may point at an idle metric the guards
   * already skipped).
   *
   * **It is read by the RANKING too, and this comment used to say it was not.** The failed-edge
   * direction term is gated on whether the engine's own rank-1 service is dominated by a
   * duration series (`admitsFailedEdgeTerm`), so an engine that omits this map does not merely
   * lose a diagnostic: it refuses that term on every case. Omission is therefore safe (the gate
   * fails closed) and is no longer free.
   */
  readonly dominantMetrics?: ReadonlyMap<
    ServiceId,
    {
      readonly label: string;
      readonly head: number[];
      readonly tail: number[];
      /** Labels of metrics discarded by the transient-spike guard. */
      readonly transientSkipped: string[];
      /**
       * The score decomposition (see {@link MetricBreakdown} — three of its fields are BONUSES) —
       * a diagnostic for why one metric out-ranked another. Optional: diagnostic-only, not a
       * ranking input.
       */
      readonly breakdown?: MetricScoreBreakdown;
    }
  >;
  /**
   * Per-node metric competition — one entry per metric the node carries.
   *
   * A node's anomaly score is a MAXIMUM over its metrics, so the scalar alone
   * cannot distinguish "the fault signature was scored and lost to another
   * metric" from "the fault signature was discarded before it was scored".
   * Those are different defects with different fixes, so each guard that can
   * discard a metric is named separately in {@link MetricDiagnosticOutcome}.
   * Optional: a diagnostic convenience, never a ranking input.
   */
  readonly metricDiagnostics?: ReadonlyMap<ServiceId, readonly MetricDiagnostic[]>;
  /**
   * Nodes whose own event-family channel EMERGED across the injection boundary — quiet before injection and
   * active after it.
   *
   * Optional for the same reason the maps beside it are: a graph assembled by hand or by an instrument without
   * an injection boundary has no reading to report, and an absent map is an absence rather than an empty
   * measurement. The topological deduction reads it to withhold a charge on a node whose own error emerged
   * when the explaining callee never emitted one.
   */
  readonly errorEmergence?: ReadonlySet<ServiceId>;
  /**
   * Per-service, per-channel LEVEL rises: `serviceId → metric label → post median / pre median`.
   *
   * Optional for the same reason the maps beside it are: a graph assembled by hand or by an instrument
   * without an injection boundary has no reading to report. The topological deduction reads it only under
   * `topoPrecedence = 'channel'`, to withhold an edge whose callee did not rise on the channel where the
   * caller rose.
   */
  readonly channelRises?: ReadonlyMap<ServiceId, ReadonlyMap<string, number>>;
  /**
   * Per-service resource-channel corroboration: `serviceId → the resource channel with the largest z`
   * among channels that cleared both floors (see `tree/causal/resource-corroboration.ts`).
   *
   * Built only when `calleeResourcePromotion = 'on'`; a graph built by an instrument without an injection
   * boundary carries no entry, and the promotion rule then abstains.
   */
  readonly resourceCorroboration?: ReadonlyMap<
    ServiceId,
    { readonly channel: string; readonly rise: number; readonly z: number }
  >;
  /**
   * Per-service latency-magnitude: `ln(min(max(rise90, 1), cap))` over the service's own `latency-90`
   * pre/post median ratio (see `tree/causal/latency-magnitude.ts`).
   *
   * Built only when `latencyMagnitudeWeight` is non-zero; a graph assembled without an injection boundary
   * carries no entry, and the term then contributes zero on its sparse-map rule.
   */
  readonly latencyMagnitudeScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service fault-TYPE hypothesis, from the shape of that service's own series.
   *
   * `RootCauseResult.faultType` is reported as `TA` (type accuracy) by the benchmark harness, and it
   * used to be a severity descriptor read off the score — `CPU`/`MEMORY`/`CONNECTION_POOL`/
   * `CODE_ERROR` — a vocabulary that cannot name `mem`, `disk`, `delay`, `loss` or `socket`. Since the
   * ground truth uses exactly those, the metric was structurally zero and nobody could see it: the
   * `TA` row of the results table printed the `AC@1` column.
   *
   * Optional, and the absence of an entry is meaningful — a service with no metrics has no hypothesis,
   * which is why the consumer falls back rather than defaulting to a category.
   */
  readonly faultHypotheses?: ReadonlyMap<
    ServiceId,
    { readonly category: string; readonly confidence: number; readonly evidence: readonly string[] }
  >;
  /**
   * Fault injection time in Unix milliseconds, when known.
   *
   * This is the temporal anchor for the causal root-cause signal: the fault
   * source's metric deviates AT (or immediately after) this instant, while
   * symptoms deviate LATER as the disturbance propagates. It is derived from
   * the benchmark case's `inject_time` (analogous to the incident start time
   * an operator observes from alerting), NOT from the ground-truth service id.
   * `0` or `undefined` means "unknown" — the temporal signal must be disabled.
   */
  readonly injectTimeMs?: number;
  /**
   * The deployment's own incident history, as a count over root causes — what the label-prior term reads.
   *
   * The only field on this graph that is not measured on THIS case: every other map above is derived from the
   * case's own telemetry, and this one is derived from cases that were diagnosed before it. That is why it is
   * an input the caller assembles (see `types/label-prior.ts`) rather than something the builder computes:
   * the builder sees one case and a frequency over root causes is a statement about the population.
   *
   * The case being scored must not contribute to it. A caller that counts the history inclusive of this case
   * is measuring hindsight, and the term will reward the answer it is being asked for.
   *
   * Optional, and its absence is the ABLATION rather than an error: a deployment with no incident history has
   * no prior, and the term then has nothing to read whatever its weight says.
   */
  readonly labelPrior?: LabelPriorProfile;
  /**
   * Per-node onset DELAY in milliseconds — how long after `injectTimeMs` the
   * service's dominant metric first deviated from its PRE-INJECT baseline.
   *
   * This replaces the old index-based `anomalyOnsetTimes` as the temporal
   * causality signal: anchoring the baseline to the pre-injection window (a
   * clean, fault-free segment) makes the source/symptom ordering far more
   * reliable than a self-derived baseline contaminated by the fault itself.
   * `-1` (or absent) means "onset undetermined" — the service is treated as
   * temporally neutral (no earliness reward, no lateness penalty).
   */
  readonly postInjectOnsetDelays?: ReadonlyMap<ServiceId, number>;
  /** All detected cycles before pruning */
  readonly detectedCycles: readonly DetectedCycle[];
  /** Sum of all cycle contributions w(C) */
  readonly totalCycleContribution: number;
  /** Threshold ε below which cycle contributions are pruned */
  readonly pruneThreshold: number;
  /**
   * Collision-enhanced fault energy per service (Boltzmann Q(f,f) aggregation).
   *
   * Each entry maps to a collision result containing:
   * - totalEnergy: combined local + collision gain ∈ [0, 1]
   * - collisionType: chain | fan-in | bottleneck | cycle
   * - collisionGain: Boltzmann Q(f,f) value ∈ [0, 1]
   * - ratioContrib: collisionGain / (local + collisionGain) — the fraction of
   *   a node's fault energy inherited from upstream. A source ≈ 0, a fan-in
   *   symptom → 1.
   *
   * `ratioContrib` used to feed the (opt-in) `collisionWeight` ranking signal and no longer does: that term is
   * keyed on {@link collisionShapes}, because on the published populations a propagated rise is what the
   * topology and direction terms already read (see `micro-kinetic-ts-docs/transient-guard-evidence.md` §13). The field is still
   * computed and reported — it is a property of the aggregation, and an entry a reader can check is not the
   * same thing as an entry the ranking spends.
   *
   * When present, this replaces raw anomalyScores as the primary energy
   * source for root cause ranking.
   */
  readonly collisionEnergy?: ReadonlyMap<
    ServiceId,
    {
      readonly totalEnergy: number;
      readonly collisionType: string;
      readonly collisionGain: number;
      readonly ratioContrib: number;
    }
  >;
  /**
   * Per-service log signal score (0-1) — the count of ERROR/FATAL log lines
   * emitted at/after the fault injection time, normalised by the maximum
   * count (the top erroring service scores 1, zero-error services 0). Targets
   * code-level faults (stack traces) that metric-shape signals cannot see.
   * Optional: absent when the case carried no error logs. Feeds the (opt-in)
   * logWeight ranking signal.
   */
  readonly logScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service restart-evidence share in `{0, 1}`: `1` when the service emitted at least one startup /
   * restart signature in its log stream at or after the injection time and none before it, `0` otherwise.
   * Optional: absent when the case carries no logs, no anchor, or nothing flagged — feeds the
   * `restartWeight` ranking term and the `log-evidence` pool admission. See
   * {@link computeRestartScores} and `micro-kinetic-ts-docs/restart-evidence.md`.
   */
  readonly restartScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service failed-edge-direction score (0-1) — the number of
   * post-injection FAILED calls whose CALLEE is this service, net of each
   * edge's own pre-injection baseline, normalised by the maximum (the callee
   * the most failures were made against scores 1).
   *
   * This is the inverse of `logScores`: the log signal credits the service that
   * EMITS an error (the caller), this one credits the service the error was
   * emitted ABOUT (the callee). Optional: absent when the case carried no
   * failed-edge counts. Feeds the (opt-in, default 0) `failedEdgeWeight`.
   */
  readonly failedEdgeScores?: ReadonlyMap<ServiceId, number>;
  /**
   * What the failed-call channel itself says about this case — the strongest net failed-call rise, and the
   * traffic it happened over.
   *
   * The map above is max-normalised and therefore saturated at `1.0` on every case with any failure; a gate that
   * has to ask "is this interface actually failing" cannot read it, and reading it would be the same defect as
   * gating on a rank-normalised term. This field carries the counts instead, from the same walk.
   *
   * Optional: absent when the graph was built elsewhere, and the evidence bar then fails CLOSED.
   */
  readonly failedEdgeEvidence?: FailedEdgeEvidence | undefined;
  /**
   * Per-service inbound latency-rise score (0-1) — the largest
   * `postMeanMs / preMeanMs` over the edges `caller → v`, `log1p`-compressed and
   * normalised by the case maximum.
   *
   * The continuous counterpart of `failedEdgeScores`: that one counts failures,
   * this one measures how long the callers waited, so it is defined exactly on
   * the cases where no call failed at all. Optional: absent when the case
   * carried no per-edge measurements. Feeds the (opt-in, default 0)
   * `latWeight`.
   */
  readonly edgeLatencyScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-entry fan-out-excess share (0-1): the part of an entry service's inbound latency
   * increment that its outbound edges do not account for, normalised by the case maximum.
   * Optional and absent unless `fanoutLatencyWeight` is non-zero. See
   * {@link computeFanoutExcessScores} and `micro-kinetic-ts-docs/fanout-latency-excess.md`.
   */
  readonly fanoutLatencyScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-entry ingress-abort claim (0 or 1): the source's own error rate rose while no server reported errors
   * and the entry's server duration stayed flat or fell. Optional and absent unless `ingressAbortWeight` is
   * non-zero. See {@link computeIngressAbortScores} and `micro-kinetic-ts-docs/ingress-abort-evidence.md`.
   */
  readonly ingressAbortScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-node signed log-share reallocation: negative at a reporting caller whose error log is explained by a
   * callee, positive at the callee whose inbound latency carries the case maximum. Optional and absent unless
   * `logTransferWeight` is non-zero. See {@link computeLogCalleeTransferScores} and `micro-kinetic-ts-docs/log-callee-transfer.md`.
   */
  readonly logTransferScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-node container filesystem-rise share in `[0, 1]`: the `container.filesystem.usage` post/pre mean
   * ratio across the injection instant, normalised by log1p and saturated at 5x. Optional and absent unless
   * `filesystemRiseWeight` is non-zero. See {@link computeFilesystemRiseScores} and `micro-kinetic-ts-docs/filesystem-rise.md`.
   */
  readonly filesystemRiseScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-callee inbound latency rise, **RAW** — the largest `postMeanMs / preMeanMs` over the
   * edges `caller → v`, plus how many edges contributed.
   *
   * This is the OBSERVABLE `edgeLatencyScores` is a term over, and the distinction is
   * load-bearing: that map is `log1p`-compressed, floor-masked and max-normalised, so it is a
   * shape within one case and its units are not comparable across cases. A decision that has to
   * be made in the dump's own units — "is this case's rank-1 rise inside the measured plateau?"
   * — cannot read it, and reading it would be law 1's saturated-term defect: rank normalisation
   * puts the top candidate at the maximum of the term's range whatever the term's input was.
   *
   * Semantics are the diagnostic's, exactly: no node filter, no self-call exclusion, no masking.
   * A gate and the artifact that reports it must read the SAME number or the measurement is
   * about a different quantity than the code.
   *
   * Optional: absent when the case carried no per-edge measurements.
   */
  readonly edgeLatencyByCallee?: ReadonlyMap<
    ServiceId,
    { readonly rise: number; readonly count: number }
  >;
  /**
   * Per-EDGE observed latency rise, **RAW** and indexed as `callGraph.edges` — the OUTBOUND twin
   * of the map above, and the only per-edge form the graph carries.
   *
   * The distinction between this and the two maps around it is a direction, and the direction is
   * the whole of it. `edgeLatencyByCallee` says how much a node's CALLERS waited for it: evidence
   * FOR the node, which is what `edgeLatencyScores` and `latWeight` are built on.
   * `edgeLatencyRises[i]` says how much the caller of edge `i` waited for that particular callee:
   * evidence AGAINST the caller, because a caller's response contains its callee's. Measured on
   * FSE'26, the second reading is the one that separates the corpus's fan-out orchestrators from
   * their children — `ts-route-plan-service`'s out-edges multiply by 185×–1 065× while its children
   * carry `container.*` readings no response channel can describe.
   *
   * A per-caller maximum cannot serve the same purpose: it would say that SOME callee explained the
   * caller without saying WHICH, and an operator that charges a caller for a callee it did not wait
   * on is charging the wrong edge. Hence an array aligned with the call graph rather than a third
   * map: the alignment is the statement, and a row that no measurement covers reads `NaN` rather
   * than `0`, because a rise of zero is a decrease and an unmeasured edge is not one.
   *
   * Optional: absent when the case carried no per-edge measurements, which is every RCAEval case —
   * that loader records no span durations — and the absence is what makes an operator that reads
   * this field inert on the golden population by construction.
   */
  readonly edgeLatencyRises?: Float64Array;
  /**
   * Per-service τ propagation-support score in [0, 1] — the scoring-path form of Deng Yu's
   * source-plus-propagation shape: `anomaly(v) × Σ_{u→v} anomaly(u) × w(u→v) × exp(-latency/τ)`,
   * max-normalised over the candidate set.
   *
   * Optional: ABSENT at `tauWeight = 0` (the shipped default), because the map is not built at all
   * and the shipped path is byte-identical by construction. Feeds the opt-in `tauWeight` term.
   */
  readonly tauScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service topological-source score (0-1) — `1 − maxParentExplanation`,
   * where `maxParentExplanation` is the largest `propagationWeight(p→v) ×
   * anomaly(p)` over a node's upstream parents. A source (no strongly
   * anomalous parent) scores 1; a symptom (explained by a parent) scores low.
   * A pure structural signal, distinct from the nonlinear collision gain.
   * Feeds the (opt-in) topoWeight ranking signal.
   */
  readonly topoScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service metric-direction score [0, 1] — `mean(tail) / (mean(head) +
   * mean(tail))` of the DOMINANT metric's pre/post-injection levels (1 = pure
   * rise, 0 = pure collapse, 0.5 = unchanged). The collapse half is gated by
   * the log signal before fusion (a logic-exception collapse is the source, a
   * silent collapse is the symptom). Feeds the (opt-in) riseWeight signal.
   */
  readonly riseScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service collision SHAPE in [0, 1] — the hump predicate (`ramp → hold → return`) read as a MAGNITUDE
   * rather than as an admission.
   *
   * `level × (1 − min(1, trimmed / 0.3))`: 1 for a channel that returns fully to its baseline after a level
   * shift, 0 at the return threshold the transient guard already uses. Present only for a service whose guard
   * admitted a hump — a missing entry is an absence, not a measured zero. Feeds the (opt-in) `collisionWeight`
   * term, which is the Deng-Yu collision source at `t₀` with the shape its magnitude was always missing.
   */
  readonly collisionShapes?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service POD-STATE corroboration in `(0, 1]` — the share of the pod's lifecycle channels that changed
   * across the injection boundary (restart counter incremented, container went not-ready, phase left Running).
   *
   * Present only for a service whose own pod-state evidence corroborated, so a missing entry is an absence
   * rather than a measured zero — the same rule `collisionShapes` follows. Feeds the `podStateWeight` term,
   * which is the one reading a level statistic cannot take: those channels are a counter that is zero until
   * the kill, a readiness flag that returns to 1, and a categorical phase.
   */
  readonly podStateScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service DB-connection-pool dominance indicator in {0, 1}: 1 when the
   * metric that won the service's anomaly maximum is a `db.client.connections.*`
   * series, 0 otherwise (and 0 — never 1 — when no dominance was measured).
   *
   * A pool's maxima rise for every service sharing the saturated database, so the
   * series wins a service's anomaly maximum whenever contention exists, including
   * for services that are only waiting. Feeds the (opt-in, negative)
   * `poolMetricPenaltyWeight` term. Absent means the case measured no dominance.
   */
  readonly poolMetricScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service decisive-stability score in [0, 1]: the node's rank among the case's candidates by
   * ASCENDING dominant-metric dispersion bonus, mapped to `(n − 1 − rank) / (n − 1)` with tie groups
   * averaged. Feeds the (opt-in) `stabilityWeight` term.
   *
   * SPARSE, like the trace-activity map: a node whose dominant metric carried no composition is
   * ABSENT rather than present with 0, because a fifth of the services in a real case have a raw
   * `cv` at or below the 0.5 threshold and therefore a bonus of exactly 0 — so a 0 here would be
   * indistinguishable from a measurement. Absent means fewer than two services were measured, in
   * which case one bonus is not a comparison and the term is 0 for everyone.
   */
  readonly stabilityScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service FAULT-FREE FREQUENCY score in [0, 1]: the complement of the node's Expected Outlier
   * Baseline, `1 − r_e` — how rarely the node's anomalous channel looks anomalous when nothing is wrong.
   * Feeds the (opt-in) `faultFreeWeight` term, whose default of 0 is the ablation.
   *
   * The ONLY score on this graph that is not derived from the graph: it is read off a corpus profile the
   * caller builds (`buildFaultFreeProfile`) and passes in, because the quantity is a property of the
   * system across cases rather than of any one case. Absent when no profile was supplied, or when the
   * profile cannot speak about this node — never present with a neutral 0.5, which would be a measurement
   * nobody made.
   */
  readonly faultFreeScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service SELF-TIME share in [0, 1]: the fraction of a service's own transport (latency) rise
   * that no callee can explain. Feeds the (opt-in) `selfTimeWeight` term.
   *
   * SPARSE by construction, and the sparseness is the semantics: a service is ABSENT when it carries
   * no measurable latency channel, or when any callee it has carries none. The second case is the one
   * that matters — `micro-kinetic-ts-docs/transient-guard-window.md` records fourteen RE1 failure blocks whose truth
   * lost its own latency channel to the transient guard, and reading that absence as a level of 0
   * would report the CALLER's whole rise as self-created on precisely the cases the term exists for.
   */
  readonly selfTimeScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service change in ABSOLUTE emission intensity — `Δλ`, in errors per REQUEST, max-normalised over the
   * case. Feeds the (opt-in) `emissionWeight` term.
   *
   * The only map here whose unit is a rate rather than a ratio, and the reason it exists: a relative rise
   * cannot separate a source from a victim that carries more traffic, because the node with the smaller
   * baseline wins the ratio. `micro-kinetic-ts-docs/rcaeval-error-scale.md` §1 states the corpus case (`0.84` against `0.07`
   * errors per request under relative rises of 8.8× and 6.1×).
   *
   * ABSENT (not empty) when the weight is 0, when the injection instant is unknown, or when the case's best
   * `Δλ` is below the term's floor — three absences with one meaning: the case carries no emission evidence.
   */
  readonly emissionScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service INTERNAL/EXTERNAL SYMMETRY in [0, 1]: `2·min(Sⁱ,Sᵉ)/(Sⁱ+Sᵉ)` over the component's internal
   * (cpu/mem/disk/socket) and external (latency/error/…) deviation z-scores. Feeds the (opt-in)
   * `victimWeight` term.
   *
   * `1` means the two channels moved alike — nothing to discount; `0` means only ONE moved, which is
   * PRISM's victim signature (arXiv:2601.21359): a fault propagates through observable interfaces and does
   * not penetrate a component's internal state. A component with NO internal channel is `1` rather than
   * `0`, because an axiom about internal properties cannot be applied to a component that carries none.
   *
   * ABSENT (not empty) when the weight is 0, so the shipped path does not build it at all, and when the
   * injection instant is unknown — in both cases the term contributes nothing rather than a measured zero.
   */
  readonly channelSymmetry?: ReadonlyMap<ServiceId, number>;
  /**
   * Members whose anomaly is present in BOTH families — internal AND external — i.e. PRISM's shape test as a
   * membership set. Feeds the (opt-in) `dualFamilyWeight` term.
   *
   * A SET rather than a score, and that is the design: iteration 140 measured PRISM's score as an additive
   * term in three forms and refused all three for re-weighting a tuned ranking by an imported z-scale. A
   * membership cannot claim more than the weight it is given.
   *
   * ABSENT when the weight is 0, so the shipped path does not build it.
   */
  readonly dualFamilyServices?: ReadonlySet<ServiceId>;
  /**
   * Per-service most DISTINCTIVE deepest `Caused by:` exception class (a
   * string, e.g. `MalformedJwtException`). Consumed by the evidence-grounded
   * LLM reranker so the model reasons over the actual exception identity, not
   * only metric shift. Optional: absent when the case carried no logic
   * exceptions.
   */
  readonly deepestExceptions?: ReadonlyMap<ServiceId, string>;
  /**
   * Per-service trace-activity score (sparse, `{service: 1}` or empty). A
   * silent-source fault (RCAEval RE3) makes its source service the UNIQUE
   * significant span-count riser (post-injection count ≫ pre-injection count),
   * so the signal emits exactly one entry `{source: 1}`; when zero or
   * multiple services qualify — or when any service emitted a self-caused
   * logic exception (the case is not a silent-source fault) — it is empty
   * (neutral). Feeds the (opt-in) traceWeight ranking signal.
   */
  readonly traceActivityScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service PRISM graph-free score (0-1) — PRISM's M-score (additive
   * combination of the max-pooled internal S^I and external S^E deviation
   * z-scores), max-normalised so the top service scores 1. PRISM
   * (arXiv:2601.21359) encodes the internal/external asymmetry: a root cause
   * is anomalous in BOTH channels, a downstream symptom external-only. It is
   * topology-free and uses a DIFFERENT anomaly scorer than the engine's own
   * deviation/trend/cv/burst pipeline, so it contributes a genuinely
   * complementary signal. Optional: absent when the injection time is unknown
   * or no service is anomalous. Feeds the (opt-in) prismWeight signal.
   */
  readonly prismScores?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service LATENCY EXCURSION in band widths — how far the service's post-injection latency median sits
   * outside the band the same service occupied while nothing was wrong.
   *
   * Not a term: the containment pass (`pruning/containment-order.ts`) reads it as a RELATIONAL statement about
   * two candidates, "this caller's own latency did not move while its callee's left the band", which no
   * candidate-local sum can express. `0` is a measured no-excursion; a service is ABSENT when the profile
   * cannot speak about it, because an unmeasured candidate read as `0` would look like a candidate that did not
   * move and the pass would invert a pair on missing data.
   *
   * ABSENT (not empty) when the pass is off or the run was given no fault-free profile, so the shipped path
   * does not build it at all.
   */
  readonly containmentExcursions?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service LATENCY DEPARTURE in the channel's own units — how many milliseconds the post-injection median
   * sat past its fault-free band's edge, taken from the channel that produced {@link containmentExcursions}'s
   * value.
   *
   * The excursion is dimensionless and the departure is not, and the difference is not cosmetic: an excursion
   * divides by each service's own band width, so a 5 ms service that added 3 ms reads 2.8 while a 500 ms service
   * that added 30 ms reads 0.25. The pass's shipped comparison is in band widths; its measured alternative is in
   * these units, which is the quantity a call chain actually carries.
   *
   * The SAME absence rule as the excursion map: a service the profile could not measure is absent rather than
   * zero, and the field is absent (not empty) when the run had no profile at all.
   */
  readonly containmentDepartures?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service FAULT-FREE SURPRISE in nats — how improbable the service's own post-injection window is under the
   * rate its channels fire at when nothing is wrong.
   *
   * The same shape as {@link containmentExcursions} and a different measurement: the excursion reads one channel
   * FAMILY (latency, in band widths) and this reads every published channel, priced by its own fault-free rate, so
   * a service whose latency never moved is no longer silent when some other channel of it left its band. Measured
   * for the same reason and under the same rule — `0` is a measured clean window, a service is ABSENT when the
   * profile cannot speak about it — and it exists so that the containment pass can be walked with either map from
   * one artifact rather than re-run per channel family.
   *
   * ABSENT (not empty) when the run was given no fault-free profile.
   */
  readonly containmentSurprises?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service FAULT-FREE SURPRISE over the service's OWN channels, in nats — the same estimator as
   * {@link containmentSurprises} reading only the channels that measure what the service SPENT or what its own
   * interfaces failed, and excluding the ones that measure what it was seen to deliver (`latency`) and what it was
   * handed (`workload`).
   *
   * The second scope of one measurement rather than a second quantity, and it is the only reading that can answer
   * "is this candidate a SOURCE or a CARRIER": a carrier's own channels are quiet by construction. `0` is a
   * measured clean window on every channel it may read and is the value the containment pass's source screen
   * refuses on; a service is ABSENT when none of those channels could be measured — which a consumer must read as
   * silence, not as quiet.
   *
   * ABSENT (not empty) when the run was given no fault-free profile.
   */
  readonly containmentOwnSurprises?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-service FAILURE FLOW — how many net failed calls each service's interfaces reported inbound and how many
   * its own calls reported outbound.
   *
   * The second relational measurement, and the one that speaks when no channel was delayed: a source's incoming
   * rise is produced by nothing it calls, so `incoming − outgoing` is its own, while a victim's incoming rise is
   * produced by the very calls it makes and cancels. `pruning/failure-containment.ts` reads that difference on
   * two candidates; no candidate-local term can express it.
   *
   * A flow carries TWO kinds of evidence as well as two directions, because a count alone cannot say which end
   * of an edge produced it. A callee that broke fails the requests it has always served; a CALLER that corrupted
   * its request emits a shape the callee has never been asked for and is rejected for it (iteration 290). The
   * counts are identical in the two cases — which is why the 289 full-corpus readback lost two
   * `HTTPRequestReplaceMethod` cases — so the flow keeps the novel-shape rises apart from the known-shape ones
   * and the pass decides which end each kind charges.
   *
   * ABSENT (not empty) when the case carried no net rise at all, because a channel that measured nothing is not a
   * channel that measured zero.
   */
  readonly failureFlows?: ReadonlyMap<
    ServiceId,
    {
      readonly knownIn: number;
      readonly knownOut: number;
      readonly novelIn: number;
      readonly novelOut: number;
    }
  >;
  /**
   * The edges that carried a net failed-call rise, keyed by `failureEdgeKey(caller, callee)`.
   *
   * A flow says "this service's interfaces are failing"; only the edge keys say WHICH caller reported it, and the
   * rise is what lets the pass recognise the one configuration in which its own arithmetic carries no direction:
   * a single count replicated at every site of a relay (see `pruning/failure-containment.ts`). `novel` is the part
   * of that rise that arrived on shapes the edge had never carried, so the degeneracy test can compare like with
   * like — a novel count is not the same account as a known one. ABSENT with {@link failureFlows}.
   */
  readonly failingEdges?: ReadonlyMap<string, { readonly rise: number; readonly novel: number }>;
  /**
   * The interfaces that reported MORE failed calls after the injection than before it, keyed by
   * `failureEdgeKey(caller, callee)`, with the excess as the value.
   *
   * This is the RAW reading of the case's failed-call rows, before any of the direction term's credit rules
   * decided which rows to pay: `failedEdges` above is the ledger's view (net rise after the mutual rule, the
   * override rule and the minimum-records floor), so an interface whose rise the term declined to credit is
   * absent from it. The containment pass needs the raw fact and not the decision — "did anything fail on this
   * interface" is a property of the case, while "is this row worth paying" is a property of the run's
   * configuration — which is why the two are separate fields rather than one map read twice.
   *
   * ABSENT when the case carried no failed-call rows at all. An empty map and an absent one mean different
   * things to a reader that needs evidence: the first is a measured "no interface failed", the second is "this
   * case has no such channel".
   */
  readonly failedInterfaces?: ReadonlyMap<string, number>;
  /**
   * Per-service error-rate rise, in percentage points (post mean minus pre mean), over every series whose label
   * names an error rate. A service with no measurable error channel is ABSENT rather than zero. Read by the
   * error-containment order (`pruning/error-containment.ts`). ABSENT when the pass that measures it is off.
   */
  readonly errorRateRises?: ReadonlyMap<ServiceId, number>;
  /**
   * The failed-call channel's own account of where the fault's boundary sits: how many interfaces it credited,
   * and whether any of their failures entered the graph from a caller with no inbound calls of its own.
   *
   * The two counts are a property of the CASE — measured with the channel, on every graph — and the gate that
   * reads them is a property of the RUN, which is why they live here rather than inside the predicate. ABSENT
   * when the channel credited nothing, and absent is not `{subjects: 0}`: a graph built without the walk cannot
   * answer the question, and the gate refuses that absence explicitly.
   */
  readonly failedEdgeBoundary?: {
    readonly subjects: number;
    readonly fromSource: boolean;
  };
  /**
   * The candidates the failed-edge channel names as the origin of a novel-shape cascade — the per-candidate
   * credit the case-wide gate cannot express (`pruning/failure-containment.ts::novelOriginSubjects`).
   *
   * A property of the CASE, measured beside {@link failedEdgeBoundary} and read only by the run that pays the
   * direction term. A candidate here is paid the term's weight while every other candidate is not, because the
   * evidence names that one service: it received failing calls and its own outgoing failing interfaces carry
   * request shapes the baseline never saw. It cannot promote a candidate the channel did not measure.
   * ABSENT when the channel measured no qualifying subject, which is the same absence discipline the boundary
   * field follows rather than an empty set.
   */
  readonly novelOriginSubjects?: ReadonlySet<ServiceId>;
}

/** A pruned edge record — documents why an edge was removed. */
export interface PrunedEdgeRecord {
  readonly from: ServiceId;
  readonly to: ServiceId;
  /** Which cycle caused this edge to be pruned */
  readonly cycleId: string;
  /** The cycle's contribution value */
  readonly cycleContribution: number;
  /** How far below threshold the contribution fell */
  readonly marginBelowThreshold: number;
}

/** Score for a node in the pruned tree during RCA traversal. */
export interface TreeNodeScore {
  readonly nodeId: ServiceId;
  /** The node's own anomaly score */
  readonly anomalyScore: number;
  /** Cumulative score from child propagation (weighted sum) */
  readonly childPropagationScore: number;
  /** Total RCA score = anomaly + child propagation */
  readonly totalScore: number;
  /** Tree depth (distance from farthest leaf) */
  readonly depth: number;
}

/**
 * Pruned fault propagation tree — result of collision tree pruning.
 *
 * After pruning, the graph is guaranteed to be acyclic (a tree),
 * enabling polynomial-time root cause search.
 */
export interface PrunedTree {
  /** All nodes with computed scores */
  readonly nodes: ReadonlyMap<ServiceId, TreeNodeScore>;
  /** Remaining (non-pruned) edges */
  readonly edges: readonly CallEdge[];
  /**
   * Propagation weights re-aligned to `edges` after cycle pruning.
   * When absent, consumers fall back to the full-edge weight vector, which is
   * only correct if no edge was pruned. Optional for source compatibility with
   * hand-built trees in tests.
   */
  readonly edgeWeights?: Float64Array;
  /** Root cause scores, sorted descending */
  readonly rootCauseScores: ReadonlyMap<ServiceId, number>;
  /** Pruned edges with justification */
  readonly prunedEdges: readonly PrunedEdgeRecord[];
  /** Total number of cycles pruned */
  readonly cyclesPruned: number;
  /** Total cycle contribution removed */
  readonly contributionRemoved: number;
}
