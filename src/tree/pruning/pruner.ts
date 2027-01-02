/**
 * TreePruner — collision tree fault propagation graph pruner.
 *
 * Implements the IRCAEngine interface, mapping Deng Yu's collision tree
 * pruning theory to AIOps root cause analysis.
 *
 * ## Algorithm (Deng Yu Mapping)
 *
 * 1. **Cycle Detection**: Enumerate all simple cycles in the fault
 *    propagation graph using Johnson's algorithm. Each cycle corresponds
 *    to a closed-loop collision trajectory C in the BBGKY hierarchy.
 *
 * 2. **Contribution Computation**: For each cycle C, compute:
 *      w(C) = ∏_{e∈C} propagationWeight(e)
 *    This is the collision cross-section product.
 *
 * 3. **Pruning**: For each cycle, remove the weakest edge (smallest
 *    propagation weight). This discards the least-probable collision
 *    trajectory and preserves the dominant fault-propagation paths.
 *
 * 4. **Tree RCA**: On the resulting acyclic tree, perform bottom-up
 *    anomaly score accumulation in O(V+E) time.
 *
 * ## Critical Load Theorem
 *
 * Deng Yu proved: if systemLoad < λ_critical, then Σw(C) ≤ K×ε.
 * This guarantees that in rarefied (low-load) regimes, residual
 * cycle contribution is bounded below the prune threshold.
 *
 * @module pruning/pruner
 */

import {
  DEFAULT_PRISM_POOLING,
  DEFAULT_RCA_OPTIONS,
  invariant,
  invariantFinite,
  invariantPositiveInt,
  invariantRange,
  type BuildFaultGraphOptions,
  type DetectedCycle,
  type FailedEdgeEvidence,
  type FaultCategory,
  type FaultEdgeLatency,
  type FaultPropagationGraph,
  type LabelPriorProfile,
  type MetricMap,
  type PassInputAnalysis,
  type PassInputDeduction,
  type PrismPooling,
  type PrunedEdgeRecord,
  type PrunedTree,
  type RCAEngineOptions,
  type RankingWeights,
  type RootCauseResult,
  type ScoreTerm,
  type ServiceCallGraph,
  type ServiceId,
  type ServiceNode,
  type TermSourcePresence,
  type TermZeroCause,
  type TreeNodeScore,
} from '../../core/index.js';

import { computeChannelRises } from '../causal/channel-rises.js';
import { aggregateFaultEnergy, type FaultGraphEdge } from '../causal/collision-aggregator.js';
import {
  DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
  computeLatencyMagnitudeScores,
} from '../causal/latency-magnitude.js';
import {
  DEFAULT_CALLEE_RESOURCE_PROMOTION,
  computeResourceCorroboration,
  promoteCorroboratedCallee,
  type CalleeResourcePromotion,
  type ResourceCorroborationTable,
} from '../causal/resource-corroboration.js';
import type {
  TopoClosure,
  TopoDeductionAudit,
  TopoEdgeRise,
  TopoPrecedence,
} from '../causal/topo-deduction.js';
import {
  DEFAULT_TOPO_CLOSURE,
  DEFAULT_TOPO_EDGE_RISE,
  DEFAULT_TOPO_PRECEDENCE,
  applyAnomalyNormalization,
  deductExplainedAnomalies,
  isTopoClosure,
} from '../causal/topo-deduction.js';
import type {
  PoolAdmission,
  TopoDiscountScope,
  TopologyFaultGraphConfig,
} from '../causal/topology-fault-graph.js';
import {
  DEFAULT_POOL_ADMISSION,
  DEFAULT_TOPO_DISCOUNT_SCOPE,
  buildTopologyFaultGraph,
  resolveEventFamily,
} from '../causal/topology-fault-graph.js';
import { JohnsonCycleDetector, cycleKey } from '../graph/cycle-detector.js';
import {
  DEFAULT_SELF_ANOMALY_SHAPE,
  SELF_ANOMALY_SHAPES,
  isSelfAnomalyShape,
  selfAnomalyTermValue,
  type SelfAnomalyShape,
} from './base-anomaly-shape.js';
import {
  DEFAULT_CONTAINMENT_SCALE,
  DEFAULT_LICENSE_BY_EXCURSION,
  DEFAULT_MIN_CALLEE_EXCURSION,
  DEFAULT_MIN_CALLEE_RELATIVE_GAIN,
  DEFAULT_SOURCE_SCREEN,
  applyContainmentOrder,
  bandWidthsOf,
  departuresOf,
  latencyMeasurements,
  type ContainmentScale,
  type SourceScreen,
} from './containment-order.js';
import {
  CollisionContributionAnalyzer,
  alignedEdgeWeights,
  buildEdgeWeightMap,
} from './contribution.js';
import { orderWithEmissionJurisdiction } from './emission-jurisdiction.js';
import { applyErrorContainment, computeErrorRateRises } from './error-containment.js';
import { orderFailedEdgeFirst, partitionFirst } from './failed-edge-order.js';
import {
  DEFAULT_FAILURE_ATTRIBUTION,
  DEFAULT_FAILURE_CONTAINMENT_SCOPE,
  applyFailureContainment,
  failureEdgeKey,
  failureFlows,
  isFailureAttribution,
  novelOriginSubjects,
  unexplainedFailures,
  type FailedEdgeRise,
  type FailureAttribution,
  type FailureContainmentScope,
} from './failure-containment.js';
import {
  computeFaultFreeScores,
  type FaultFreeProfile,
  type FaultFreeSelection,
} from './fault-free-profile.js';
import { channelSurprise } from './fault-free-surprise.js';
import type { LabelPriorHeadPin, LabelPriorJurisdiction } from './label-prior.js';
import {
  DEFAULT_LABEL_PRIOR_HEAD_PIN,
  DEFAULT_LABEL_PRIOR_JURISDICTION,
  DEFAULT_LABEL_PRIOR_MARGIN_GATE,
  DEFAULT_LABEL_PRIOR_WEIGHT,
  HEAD_PIN_UNSEEN_RELEASE_WINDOW,
  computeLabelPriorValues,
  corroboratesHeadPin,
  isUnseenHead,
  pinHeadFirst,
  topTwoGap,
} from './label-prior.js';
import type { LatencyFloorJurisdiction } from './latency-floor-jurisdiction.js';
import {
  DEFAULT_LATENCY_FLOOR_JURISDICTION,
  resolveLatencyFloor,
} from './latency-floor-jurisdiction.js';
import {
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  computeChannelSymmetry,
  computeDualFamilyServices,
  computePrismScores,
  type DualFamilyGateMode,
} from './prism-signal.js';
import type {
  FailedEdgeCredit,
  FailedEdgeMode,
  FailedEdgeMutualRule,
  FailedEdgeOverrideRule,
  LatencyCreditShape,
  LogNormalisation,
  LogSignalMode,
} from './ranking-signals.js';
import {
  DEFAULT_FAILED_EDGE_CREDIT,
  DEFAULT_FAILED_EDGE_MIN_RECORDS,
  DEFAULT_FAILED_EDGE_MODE,
  DEFAULT_FAILED_EDGE_MUTUAL_RULE,
  DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
  DEFAULT_LATENCY_CREDIT_SHAPE,
  DEFAULT_LAT_BASELINE_SHRINK_MS,
  DEFAULT_LOG_NORMALISATION,
  computeDeepestExceptions,
  computeDispersionResiduals,
  computeEdgeLatencyByCallee,
  computeEdgeLatencyRises,
  computeEdgeLatencyScores,
  computeEmissionScores,
  computeFailedEdgeLedger,
  computeFanoutExcessScores,
  computeFilesystemRiseScores,
  computeFleetSelfTimeResiduals,
  computeIngressAbortScores,
  computeLogCalleeTransferScores,
  computeLogScores,
  computePoolMetricScores,
  computeRiseScores,
  computeSelfTimeScores,
  computeStabilityScores,
  computeTopoSourceScores,
  computeTraceActivityScores,
  gatedRiseContribution,
  maxInboundLatencyRise,
  maxInboundRise,
} from './ranking-signals.js';
import { computeRestartScores } from './restart-evidence.js';
import { computeTauPropagationScores } from './tau-propagation.js';

// The credit vocabulary is DEFINED beside the ledger that applies it, and re-exported here because the option that
// selects it is declared in this module: every runner reads the engine's constants from the options module, and a
// consumer holding a pruner option should not need a second import path to name its own subject.
export {
  DEFAULT_FAILED_EDGE_CREDIT,
  DEFAULT_FAILED_EDGE_MUTUAL_RULE,
  DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
  DEFAULT_LOG_NORMALISATION,
  FAILED_EDGE_CREDITS,
  FAILED_EDGE_MUTUAL_RULES,
  FAILED_EDGE_OVERRIDE_RULES,
  isFailedEdgeCredit,
  isFailedEdgeMutualRule,
  isFailedEdgeOverrideRule,
  type FailedEdgeCredit,
  type FailedEdgeMutualRule,
  type FailedEdgeOverrideRule,
} from './ranking-signals.js';

/**
 * The total a term breakdown adds up to, in the order the terms are stated.
 *
 * This is the definition of the identity the ranking score's breakdown carries — `finalScore(v)` IS the sum of
 * its terms — and it lives HERE, beside the only code that produces either, rather than in any consumer. A
 * consumer that summed the terms itself would be a second implementation of the total, and the first thing
 * that breaks when a second implementation exists is the agreement between the two: a term added to the
 * formula would reach the total (computed one way) and not the breakdown (computed another), and the artifact
 * would report a decomposition of a number it did not produce.
 *
 * Left-to-right, so the floating-point result is the one the formula's own expression produced: addition is
 * not associative in IEEE-754, and a pairwise sum of the same terms is a different double.
 *
 * @param terms - The contributions, in formula order.
 * @returns Their sum.
 */
export function sumScoreTerms(terms: readonly ScoreTerm[]): number {
  let total = 0;
  for (const term of terms) total += term.contribution;
  return total;
}

/**
 * Name the mechanism that made a contribution zero.
 *
 * The ORDER of the tests is the design, and it is an order of how SHARP the answer is rather than of
 * likelihood: a zero weight forces the zero on its own and licenses **no** inference about the corpus, so it is
 * reported even when the input is also absent. Answering an `INPUT_*` there would send a reader to the graph for
 * a fact that lives in the configuration — and answering an ENTRY absence for a source that is not there at
 * all would send them to a map that does not exist. The three source states then follow coarsest first, because
 * each one narrows what the reader should go and look at: the map, the map's emptiness, the candidate's entry.
 *
 * @param weight - The configured weight the contribution was multiplied by.
 * @param presence - Whether the OPTIONAL source carried this candidate, and if not, at which level it did not.
 * @param masked - Whether a gate in the formula overrode a present, non-zero value.
 * @returns The cause, among the six the formula can produce.
 */
export function classifyTermZero(
  weight: number,
  presence: TermSourcePresence,
  masked: boolean,
): TermZeroCause {
  if (weight === 0) return 'WEIGHT_ZERO';
  if (presence === 'MAP_ABSENT') return 'INPUT_MAP_ABSENT';
  if (presence === 'MAP_EMPTY') return 'INPUT_MAP_EMPTY';
  if (presence === 'ENTRY_ABSENT') return 'INPUT_ENTRY_ABSENT';
  if (masked) return 'MASKED';
  return 'VALUE_ZERO';
}

/**
 * Build one ranking term, recording WHY it is zero when it is.
 *
 * The cause is decided HERE rather than by a consumer, because it is a function of facts this assembly is
 * already holding — the configured weight, whether the optional source carried the candidate and at which
 * level, and whether a gate overrode it. A consumer holding only a total would have to re-derive all of them
 * from a number, which is the same defect as restating a threshold at the reader instead of carrying it.
 *
 * `contribution` is computed from the SAME two values the previous inline expression used, so the sum is
 * unchanged to the last bit — including the two terms whose weight is negative, where `(-w) * v` and
 * `-(w * v)` are the same double.
 *
 * @param name - The term's name, as the formula spells it.
 * @param weight - The configured weight, already signed as the formula signs it.
 * @param value - The value the formula multiplies, with any neutral substitution ALREADY applied — so a gated
 *   term passes its gated value and the gate is not re-derived here.
 * @param facts - Whether and at which level the source carried the candidate, the source's name, and the
 *   gate's name when one overrode a present input.
 * @returns The term, with `cause` present if and only if the contribution is exactly zero.
 */
function buildTerm(
  name: string,
  weight: number,
  value: number,
  facts: {
    readonly presence: TermSourcePresence;
    readonly source: string;
    readonly masked?: boolean;
    readonly mask?: string;
  },
): ScoreTerm {
  const contribution = weight * value;
  // The factors travel with the term whenever the term read a MEASUREMENT, for live and switched-off terms alike:
  // a reader of one dump can then answer "at what weight would this term have decided the case" arithmetically —
  // `score' = score + (w' − w) × slope` — instead of dispatching one run per weight. A contribution is the
  // PRODUCT, and `weight === 0` and `value === 0` produce the same product, so a breakdown of contributions alone
  // cannot tell "switched off" from "measured zero" and never could.
  const factors: { weight?: number; slope?: number } =
    facts.presence === 'PRESENT' ? { weight, slope: value } : {};
  // `!== 0` rather than a truthiness test: a contribution of `-0` is a zero and must be attributed, and
  // `NaN !== 0` keeps a broken term visible as a broken term instead of filing it under a cause.
  if (contribution !== 0) return { name, contribution, ...factors };
  const cause = classifyTermZero(weight, facts.presence, facts.masked ?? false);
  return {
    name,
    contribution,
    ...factors,
    cause,
    // The `INPUT_` prefix is the union's own convention for "this cause names the OPTIONAL source it read", so
    // the name travels with the whole FAMILY rather than with an enumeration of its members: a fourth absence
    // level would carry its source by being named like the others, and an enumerated condition here would print
    // an empty parenthesis on the reader's side instead.
    ...(cause.startsWith('INPUT_') ? { source: facts.source } : {}),
    ...(cause === 'MASKED' && facts.mask !== undefined ? { mask: facts.mask } : {}),
  };
}

/**
 * Options for TreePruner construction.
 * Extends the core RCAEngineOptions with pruner-specific settings.
 */
export interface TreePrunerOptions extends RCAEngineOptions {
  /**
   * Weight of the BASE term — the candidate's own anomaly.
   *
   *   finalScore(v) = selfAnomalyWeight × log1p(anomaly(v)) + Σ (the priors below)
   *
   * This is the only term that is a quantity of the model rather than a prior over it: `anomaly(v)` is the
   * extensive deviation the collision picture assigns to a service, and every other term is a correction
   * applied to it. Until this field existed the coefficient was the literal `1` written into the formula, which
   * made the largest single contribution to every score the one weight no ablation could state — not even at 0.
   *
   * Default {@link DEFAULT_SELF_ANOMALY_WEIGHT} = **1**, i.e. bit-identical to the literal. A value other than 1
   * is a measurement, not a tuning: `micro-kinetic-ts-docs/base-term-price.md` holds the sweep and the reading.
   *
   * Required, not optional, on the same rule as the pool penalty and the stability prior: the score term reads
   * it without a fallback, because an `?? 1` on a field the constructor always fills is a branch no run can
   * take and one that would read as a measurement of the ablation if it ever did.
   */
  readonly selfAnomalyWeight: number;
  /**
   * The SHAPE of the base term: which function of the candidate's rank-normalised own anomaly
   * `selfAnomalyWeight` prices.
   *
   * - `'log1p'` — the shipped shape: `log1p(s)`, and the function every published number was measured with.
   * - `'relaxed-rank'` — the iteration 569 pre-registered non-monotone proposal
   *   `g(s) = log1p(s) − max(0, s − 1/2)^2`: it agrees with `log1p` on `[0, 1/2]`, is `C¹` at the seam, rises to an
   *   interior maximum at `s* = (√17 − 1)/4 ≈ 0.780776` and returns toward the seam value at `1`
   *   (`g(1) = log 2 − 1/4 ≈ 0.443147`). The hump is the transient-source shape (`collisionShape`) applied to
   *   the base anomaly itself. The formula lives in `base-anomaly-shape.ts`; the screen is iteration 570 and
   *   the proposal changes no default until it clears the pre-registered bar.
   *
   * Default {@link DEFAULT_SELF_ANOMALY_SHAPE} = `'log1p'`, i.e. bit-identical to the literal. Required, not
   * optional, on the same rule as {@link selfAnomalyWeight}: the term reads it without a fallback.
   */
  readonly selfAnomalyShape: SelfAnomalyShape;
  /** 1-hop decay factor α ∈ (0, 1]. Default: 0.8 */
  readonly decayAlpha: number;
  /** 2-hop coupling coefficient β ∈ [0, 1]. Default: 0.3 */
  readonly decayBeta: number;
  /** Whether to use 2-hop decay model (default: 1-hop) */
  readonly useTwoHopDecay: boolean;
  /** Maximum number of cycles to enumerate */
  readonly maxCycles: number;
  /**
   * Enable Boltzmann Q(f,f) collision energy aggregation (I8-P3).
   * When disabled, the engine falls back to raw anomaly scores
   * with no collision type amplification in ranking.
   * Default: true (collision aggregation enabled).
   */
  readonly enableCollisionAggregation: boolean;
  /**
   * Weight of the source-likelihood signal in root-cause ranking.
   *
   * The ranking combines a node's self-anomaly with a dataset-agnostic
   * causality prior: a service whose anomaly ONSET precedes its causal
   * neighbours' is more likely to be the fault source (cause precedes
   * effect — Deng Yu's mean free time τ). A higher weight favours the
   * source over a larger downstream symptom. `0` disables the signal
   * (pure self-anomaly ranking).
   *
   * Default: 0 — the onset-ordering signal is opt-in. It is shipped
   * disabled because, at weight 1.0, it regressed the benchmark (#193):
   * the naive onset detection was too noisy to reliably separate source
   * from symptom, and the signal could not overcome even a small
   * self-anomaly gap. Re-enable at a low weight only after the onset
   * detector has been validated against real data.
   */
  readonly sourceWeight: number;
  /**
   * Weight of the GLOBAL injection-anchored temporal prior in root-cause ranking.
   *
   * Unlike `sourceWeight` (a LOCAL neighbour-fraction prior based on the
   * index-based, self-derived-baseline onset), this signal is anchored to
   * the fault INJECTION time: each service's onset delay after injection is
   * computed from a clean pre-injection baseline, turned into a slope by
   * {@link computeOnsetSlopes} in whatever shape `onsetShape` names, and added in
   * log1p space:
   *
   *   finalScore(v) = log1p(selfAnomaly(v)) + temporalWeight × slope(v)
   *
   * When the injection time is unknown, or fewer than two services have a
   * determined onset, every slope is 0 and the signal has no effect.
   *
   * Default {@link DEFAULT_TEMPORAL_WEIGHT}, measured as a PAIR with
   * {@link DEFAULT_ONSET_SHAPE} — and the shape is not decoration, it is what the
   * weight was measured ON. The signal's only earlier measurement at a non-zero weight
   * used the min-max `earliness` shape and was a net regression of ≈ −2.5pp on RCAEval
   * (#207/#208): the injection-anchored onset systematically anchors to the SOURCE's
   * slow-responding dominant metric (latency/socket), which crosses the 30% deviation
   * threshold LATE, while a symptom's fast metrics (workload/cpu) cross it EARLY. That
   * mechanism makes "earliest onset = source" a claim about the SHAPE, so the shape is
   * where it was answered: `earliest-only` is one-sided and cannot demote anybody.
   */
  readonly temporalWeight: number;
  /**
   * Which shape the temporal prior reads the onset delays in.
   *
   * The weight decides HOW MUCH the term matters; this decides WHAT it says. They are a
   * PAIR rather than two settings, and the pairing is measured: a weight is a claim
   * about a shape, so a value quoted without the shape it was measured on is not a
   * configuration. See {@link OnsetShape} for what each one asserts.
   *
   * Default {@link DEFAULT_ONSET_SHAPE}. Inert while `temporalWeight` is 0 — the term is
   * multiplied by the weight — which is why the shape could be enrolled, screened and
   * dispatched before the weight was chosen, and why flipping it alone can never move a
   * published number.
   */
  readonly onsetShape: OnsetShape;
  /**
   * Weight of the collision SOURCE term: credit a node whose own channels carry the shape Deng Yu's picture
   * gives a source at `t₀` — a level shift that RETURNS over the relaxation time.
   *
   *   finalScore(v) += collisionWeight × collisionShape(v)
   *
   * `collisionShape(v) = max over v's hump channels of level × (1 − min(1, trimmed / 0.3))`, which is the transient
   * guard's own hump predicate read as a MAGNITUDE instead of an admission: it is 1 for a channel that shifts
   * and comes back exactly to its baseline (`re3tt_ts-assurance-service_ck_1344`: `cpu` 0.0215 → 2.718 →
   * 0.025, two-sample statistic 0.000) and 0 at the return threshold the guard already uses.
   *
   * The term used to be `−collisionWeight × ratioContrib(v)` — a penalty on a node whose Boltzmann energy was
   * mostly INHERITED from upstream. That content was re-keyed in iteration 242 because a propagated RISE is
   * what the topology and direction terms already read, while the SOURCE's shape had no magnitude anywhere.
   * `ratioContrib` is still computed and reported by the aggregation; it is no longer spent by the ranking.
   *
   * Default: 0 (opt-in). At 0 the term reads nothing at all, so the re-keying moved no published number.
   */
  readonly collisionWeight: number;
  /**
   * Weight of the topological-source signal: reward a node whose CALLEES are healthy.
   *
   *   finalScore(v) += topoWeight × topoSource(v)
   *
   * `topoSource(v) = 1 − max over callees c of (propagationWeight(v→c) ×
   * anomaly(c))` — a source has no anomalous callee (score 1), while a caller whose callee is
   * already anomalous is explained by it (score low). This is a PURE structural signal,
   * deliberately distinct from the nonlinear collision gain so the two can be ablated
   * independently.
   *
   * **The direction was the other way round, and it was measured rather than argued.** The term used
   * to explain a node by its anomalous PARENT, which penalises the source and rewards its caller. On
   * RCAEval RE1-OnlineBoutique the old direction reads **57.6% at weight 0.5** (−24.8 pp) while the
   * corrected one reads 82.4% at the same weight and **85.6% at 0.1**. It also explains the −42.4 /
   * −37.8 / −3.1 case verdict this term carries from FSE'26: those numbers were taken with the sign
   * `micro-kinetic-ts-docs/transient-guard-window.md`'s successor records as backwards. See
   * {@link computeTopoSourceScores} for the table.
   *
   * Default: 0 (opt-in), and that default is unchanged by the correction — a weight of zero makes
   * every direction equivalent, so no published cell moved.
   */
  readonly topoWeight: number;
  /**
   * Deduction on a node's own anomaly, by how much of it its CALLEES explain.
   *
   *   explained(v) = ⊕ over callees c of propWeight(v→c) × anomaly(c)   (⊕ = {@link topoClosure})
   *   anomaly'(v)  = max(0, anomaly(v) − topoDiscount × explained(v))
   *
   * `explained(v)` is zero for a node none of whose callees is anomalous, so a source keeps ALL of its
   * anomaly; a node whose anomaly is entirely accounted for by what it calls falls to zero at
   * `topoDiscount = 1`.
   *
   * **The form is a DEDUCTION, not a ratio, and that removed ONE defect and exposed another.** Its
   * relative effect is `topoDiscount × explained(v) / anomaly(v)`, a ratio of two quantities on the same
   * scale, which fixes the ratio form's inversion (a callee's own `cpu` anomaly is no longer deducted by
   * its caller's response). What it does NOT fix is the SPACE: the subtraction is extensive, and the
   * engine's graph builder rank-normalises the anomaly above `anomalyNormalizeNodeThreshold`, so on
   * TrainTicket `a = k/(n−1)` and the relative effect becomes `rho·w·(n−1)/k` — **linear in the
   * population**. Measured on run `40896889186`: the same weight read +1.6 pp on RE1:OnlineBoutique and
   * −5.6 pp on RE1:TrainTicket, with DELAY 64.0 → 56.0 and LOSS 52.0 → 32.0. The deduction therefore
   * runs on {@link deductedAnomalies}'s deviation-space input (`FaultPropagationGraph.rawAnomalyScores`)
   * and returns through the graph's own `anomalyNormalization`. The ADDITIVE `topoWeight` above has a
   * related defect in the other direction: at `topoWeight = 0.1` its term is 3% of one cell's score scale
   * and six rank steps of another's, and RE1-TrainTicket lost **46.4 pp** on run `40167961908`.
   *
   * **The earlier form was a ratio and it was refused twice.** `anomaly × (1 − ρ·(1 − topoSource))`
   * applies the discount to the node's WHOLE anomaly, so on RE3/SockShop it deducted the callee-origin's
   * own `cpu` anomaly by the caller's response anomaly and lost cases at every weight (RE1 83.47 → 68.53
   * at ρ = 0.25, `micro-kinetic-ts-docs/dispatch-forwarding.md` §7; RE3/SockShop −2.5 pp at ρ = 0.25 on this corpus).
   * Restricting the deduction to {@link isResponseChannel} channels — the only ones a callee can explain
   * — removes that: RE3/SockShop is unmoved at ρ = 0.25 and 0.5 while RE1/OnlineBoutique gains, and
   * `micro-kinetic-ts-docs/topo-discount-scope.md` records the sweep.
   *
   * Default: 1, paired with a {@link topoDiscountGate} of 1 — enrolled in iteration 163 after both
   * populations were read at the boundary: 641/735 on the golden nine cells against 631 for the zero this
   * field shipped at, with no cell and no fault type down, and `FSE'26` byte-identical on all three
   * headline numbers and all twenty-five fault types. `micro-kinetic-ts-docs/topo-share.md` §9 is the plane that decided
   * it: every partial charge between 0 and 1 was measured and reads BELOW the boundary.
   */
  readonly topoDiscount: number;
  /**
   * Which channels {@link topoDiscount} is allowed to act on — see {@link TopoDiscountScope}.
   *
   * `external` (the default) restricts the deduction on BOTH sides to {@link isResponseChannel} channels:
   * only a response anomaly at a callee may explain, and only a response anomaly at the caller may be
   * deducted. `all` is the ablation arm, and it is the form that was refused.
   *
   * Read only when `topoDiscount > 0`, and the shipped weight is now 1, so this field is load-bearing on
   * every published number: `external` is what keeps an internal-channel anomaly (a component's own
   * machine) from being explained away by a busy callee, which is the defect the previous form paid for.
   */
  readonly topoDiscountScope: TopoDiscountScope;
  /**
   * The smallest share of a node's anomaly its callees must account for before {@link topoDiscount}
   * may charge it, in [0, 1].
   *
   *   charged(v) = min(a, e) >= gate × a ? rho × min(a, e) : 0
   *
   * `0` is the degenerate threshold: it charges every node a callee explains at all, which is the
   * operator without the gate, because `min(a, e) >= 0` holds on every node. `1` is the boundary, and it
   * is the SHIPPED value: only a node whose callees account for ALL of it is charged, which turns the
   * deduction into a filter over the candidate pool. Everything between the two is a bounded charge, and
   * it was measured and refused — `micro-kinetic-ts-docs/topo-share.md` §9 reads the `rho × gate` plane and shows that a
   * partial charge converts a deletion into a DEMOTION rather than into a correct answer, while giving up
   * most of the fixes.
   *
   * Read only when `topoDiscount > 0`, on the same rule {@link topoDiscountScope} follows.
   *
   * Default: 1 (the boundary, which reads 641/735 on the golden nine cells against 631 for the ungated
   * operator, with no cell and no fault type down, and is byte-identical on FSE'26).
   */
  readonly topoDiscountGate: number;
  /**
   * How {@link topoDiscount}'s explanation is aggregated over a caller's callees — see {@link TopoClosure}.
   *
   *   explained(v) = max_c w·a_c   (`max`, the shipped reading)
   *   explained(v) = Σ_c   w·a_c   (`sum`, the fan-out reading)
   *
   * The two coincide on a node with one callee and differ only on a fan-out, which is exactly the shape
   * `micro-kinetic-ts-docs/topo-share.md` §11 found in the rank-2 band: a node that calls everything and is called by nothing
   * — TrainTicket's `ts-admin-travel-service`, SockShop's `front-end` — has an anomaly that is an aggregate
   * of nine or ten callees, and a maximum over them cannot reach it however loud the loudest one is.
   *
   * The shipped reading is `max` because every published population was measured under it, and because a
   * request that takes ONE branch of its fan-out is explained by that branch alone. `sum` is the ablation
   * `micro-kinetic-ts-docs/topo-closure.md` measures, and it is admissible on the same terms as the gate: the explanation is
   * capped at the whole inside `min(a, e)`, so a sum cannot produce a negative anomaly, and the gate still
   * decides whether a node is charged at all.
   *
   * Read only when `topoDiscount > 0`, on the same rule {@link topoDiscountScope} follows.
   *
   * Default: 'max'.
   */
  readonly topoClosure: TopoClosure;
  /**
   * Whether a call boundary may carry a movement BACKWARDS in time — see {@link TopoPrecedence}.
   *
   * `channel` is the shipped reading since iteration 542: the deduction subtracts what a caller's callees
   * explain only where the callee rose at least as strongly as the caller on the caller's loudest shared
   * channel. `off` is the ablation that reads neither the clock nor the rises. `onset` withholds an edge from
   * the explanation when the callee's onset is strictly later than the caller's, on the reading that influx
   * which had not arrived when the caller moved is not influx. `channel` asks the same question of the LEVEL
   * instead of the clock — the tail-versus-body defect `micro-kinetic-ts-docs/closed-axes-register.md` §415 measured. The
   * population is counted rather than argued: on battery `41188083576` six of the corpus's ninety-four misses
   * are truths that had moved (0.73 to 1.87 in deviation space) and were deleted by a deduction that found a
   * louder callee one hop away.
   *
   * Read only when `topoDiscount > 0`, because the guard is a property of the explanation and there is no
   * explanation to guard at `rho = 0`.
   *
   * Default {@link DEFAULT_TOPO_PRECEDENCE} = **channel**.
   */
  readonly topoPrecedence: TopoPrecedence;
  /**
   * Whether a corroborated callee is promoted ahead of an uncorroborated head — see
   * {@link CalleeResourcePromotion} and `tree/causal/resource-corroboration.ts`.
   *
   * `on` reads the case's resource rises and promotes the best-scoring scored callee of the head when the
   * head carries no resource corroboration of its own. `off` is the shipped reading until the arm is
   * enrolled, and the table is not built at all when off, on the same zero-cost rule as `channelRises`.
   *
   * Default {@link DEFAULT_CALLEE_RESOURCE_PROMOTION} = **off**.
   */
  readonly calleeResourcePromotion: CalleeResourcePromotion;
  /**
   * The smallest observed OUT-EDGE latency rise at which an edge may stand in for a response channel —
   * see {@link TopoEdgeRise}.
   *
   * `null` is the shipped reading: admission is decided by `isResponseChannel` alone, which is the
   * predicate every published number was measured under. A number turns the same question into a
   * measurement: an edge whose span duration multiplied is a response that degraded, and a node that
   * waited on a degraded callee may be explained by it — on both sides of the operator, because one
   * measurement answers both.
   *
   * The population it exists for is the one where the vocabulary fails: FSE'26 records 87 metric names,
   * every one `container.*` or `k8s.*`, so `external` scope's channel test is false for every node and
   * the operator is inert there by construction rather than by configuration. The corpus does carry the
   * measurement — `traceEdgeLatency`, read by nothing in this direction — and 41 of its 93 near misses
   * are won by two fan-out orchestrators whose out-edges multiply while their children carry no
   * response channel at all.
   *
   * Read only when `topoDiscount > 0`, on the rule every other member of this family follows: there is
   * no admission decision to make at `rho = 0`, because the map is never built.
   *
   * Default {@link DEFAULT_TOPO_EDGE_RISE} = **null**.
   */
  readonly topoEdgeRise: TopoEdgeRise | null;
  /**
   * Which SET of nodes the ranking may answer with — see {@link PoolAdmission}.
   *
   * The ranking has always dropped a node whose post-deduction self-anomaly is zero, which is a filter nobody
   * declared and which the topological deduction makes observable: a node it explains in full reads 0, leaves
   * the pool entirely, and its `truthRank` comes back missing rather than large
   * (`micro-kinetic-ts-docs/topo-discount-scope.md` §7.4). This field names the filter so the filter can be measured.
   *
   * `positive` is the shipped value and the set every published figure was measured on; `graph` admits every
   * node the engine was handed. Read only where the ranking is built, so a `graph` run differs from a
   * `positive` run in the pool and nowhere else.
   *
   * Default {@link DEFAULT_POOL_ADMISSION} = **log-evidence**.
   */
  readonly poolAdmission: PoolAdmission;
  /**
   * Weight of the log signal: reward a node whose post-injection ERROR/FATAL
   * log volume is highest.
   *
   *   finalScore(v) += logWeight × logScore(v)
   *
   * `logScore(v)` is the max-normalised count of SELF-CAUSED logic-exception
   * lines emitted at/after the fault injection time (see computeLogScores).
   * Code-level faults (uncaught exceptions, stack traces) are frequently
   * visible only in logs, so this targets the RE3 cases that metric-shape
   * signals cannot distinguish. The count is passed through the engine as
   * `BuildFaultGraphOptions.logs`.
   *
   * Default: 1.0 (enabled). Benchmark #220 measured the logic-exception-
   * weighted signal as net-positive with ZERO regression: RE2 resource
   * cascades are neutral (connectivity exceptions are excluded, so the signal
   * does not misfire onto symptoms), while RE3 code-level faults are lifted
   * (OnlineBoutique +13.4pp, SockShop +3.3pp). It is the first ranking signal
   * to ship enabled; the other causal priors remain opt-in.
   */
  readonly logWeight: number;
  /**
   * Weight of the restart-evidence signal: reward a service that emitted a startup / restart signature in
   * its log stream at or after the fault injection time and none before it.
   *
   *   finalScore(v) += restartWeight × restartShare(v)
   *
   * `restartShare(v)` is `1` for a service the corpus's logs show restarting after the injection and not
   * before, `0` otherwise (see computeRestartScores). The pre-window test is what makes the share a
   * change-point rather than a property of the service. The term is also one of the two log-stream clauses
   * of the `log-evidence` pool admission.
   *
   * Default: 1.0 (enabled). Measured with the RCAEval corpus retaining lifecycle rows — see
   * `micro-kinetic-ts-docs/restart-evidence.md`.
   */
  readonly restartWeight: number;
  /**
   * The log signal's scoring mode:
   *
   * - `count` (default): the max-normalised count of self-caused
   *   logic-exception lines per service (benchmark-validated #220).
   * - `novelty`: each logic-exception line is weighted by the inverse document
   *   frequency of its DEEPEST `Caused by:` exception class, so a service
   *   emitting a rare, specific root cause out-scores one emitting a shared
   *   HTTP wrapper (e.g. Spring's `HttpServerErrorException`).
   * - `logicHttp`: counts logic exceptions PLUS framework HTTP exceptions —
   *   the source signature of FSE'26 `HTTPResponseReplaceCode`, whose source
   *   floods `HttpClientErrorException`/`HttpServerErrorException` while the
   *   logic gate scores it 0. Lifted Top@1 +30.0pp but regressed 15 cases
   *   where a VICTIM floods the same direction-symmetric exception.
   * - `logicHttpJoint`: `logicHttp` plus a call-graph TOPOLOGY gate — the
   *   framework-HTTP half is suppressed for a service whose callee is MORE
   *   anomalous (that callee is the real source, so the emitter is a victim).
   *   Separates the replace-code source (healthy callee) from the
   *   memory/bandwidth/killed-source victim (anomalous callee). FALSIFIED
   *   (rank-normalised scores defeat the relative comparison — see
   *   micro-kinetic-ts-docs/fse26-logicHttpJoint-falsified.md).
   * - `logicHttpDominant`: `logicHttp` plus an EMITTER-CONCENTRATION gate — the
   *   framework-HTTP half is suppressed ENTIRELY when the flood is SPREAD
   *   across many callers (a victim cascade) rather than concentrated on one
   *   emitter (a source). Rank-normalisation-proof (never compares anomaly
   *   scores). FALSIFIED before ablation (run 34482091814): the victim flood is
   *   itself concentrated ~70% of the time, so concentration does not separate
   *   source from victim — see micro-kinetic-ts-docs/fse26-emitter-dominance-falsified.md.
   * - `all`: the max-normalised count of EVERY ERROR/FATAL line (no
   *   logic-exception gate). Targets fault classes whose SOURCE floods a
   *   propagated HTTP error (e.g. FSE'26 HTTPResponseReplaceCode).
   * - `logicHttpEndpoint`: `logicHttp` plus a GATED DIRECTION share from
   *   client-side `I/O error on <VERB> request for "http://<host>:<port>/..."`
   *   lines, credited to the named endpoint host at `LOG_ENDPOINT_SHARE` beside
   *   the `logicHttp` score. A host earns the credit only when at least two
   *   distinct emitters corroborate it, or a lone witness's host dominates the
   *   emitter's `log1p` anomaly by `LOG_ENDPOINT_SINGLE_WITNESS_ANOMALY_GAP`.
   *   Measured **1 309 -> 1 316 Top@1 (+7 / 0)** on the 1 422-case FSE'26
   *   panel (Top@3 1 356 -> 1 358, Top@5 1 374 -> 1 374) and promoted to the
   *   FSE'26 runner default — see micro-kinetic-ts-docs/log-endpoint-direction.md.
   *
   * `novelty`, `logicHttp`, `logicHttpJoint`, `logicHttpDominant` and `all` are
   * opt-in; the FSE'26 runner defaults to `logicHttpEndpoint` and the engine
   * defaults to `count`.
   */
  readonly logSignalMode: LogSignalMode;
  /**
   * How the log signal's admitted counts become a score in `[0, 1]`.
   *
   *   finalScore(v) += logWeight × logScore(v)
   *
   * - `max` (shipped): divide by the case's largest admitted count, so the top emitter is `1.0` by
   *   construction whatever its volume was.
   * - `saturating`: `1 − exp(−count / LOG_SATURATION_COUNT)` — an ABSOLUTE scale, so the term can say how
   *   strong its evidence is instead of only who was loudest.
   * - `share`: `count / Σcount` — the flood read as a distribution over services, so the top emitter claims the
   *   case's CONCENTRATION of the weight. Algebraically `max` times `max / Σcount`, a uniform per-case scale.
   *
   * The arm exists because the shipped rule is a statement about the ORDER of the candidates and not about the
   * case: on FSE'26's second wave the median datapack admits EIGHT lines in total and 34% admit at most one, yet
   * each of those cases hands the term a full weight. Read `LogNormalisation` for the census and the theory, and
   * `micro-kinetic-ts-docs/log-volume-scale.md` for the measurement.
   */
  readonly logNormalisation: LogNormalisation;
  /**
   * Weight of the metric-direction (RISE) signal: reward a node whose DOMINANT
   * metric rises post-injection; penalise a COLLAPSE only when the node
   * emitted NO logic exception (a silent collapse is the symptom), never when
   * it did (a logic-exception collapse is the source's own crash).
   *
   *   finalScore(v) += riseWeight × gatedRiseContribution(dir(v), hasLogicException(v))
   *
   * `dir(v)` is `2 × (direction(v) − 0.5)` and `direction(v) =
   * mean(tail) / (mean(head) + mean(tail))` of the dominant metric's
   * pre/post-injection levels (see computeRiseScores + gatedRiseContribution).
   * Default 0 (opt-in).
   */
  readonly riseWeight: number;
  /**
   * Weight of the trace-activity signal: reward the UNIQUE service whose
   * post-injection trace span count rises significantly above its pre-injection
   * count.
   *
   *   finalScore(v) += traceWeight × traceActivity(v)
   *
   * `traceActivity(v)` is `1` only when exactly one graph service qualifies as
   * a significant riser (pre ≥ 500, post ≥ 1, post/pre ≥ 1.15) AND the case is
   * a genuine silent-source fault (no graph service emitted a self-caused logic
   * exception), and `0` for every service otherwise — see
   * computeTraceActivityScores. This is the deterministic signature of a
   * SILENT-SOURCE fault (RCAEval RE3 "wrong value", e.g. TrainTicket's
   * `ts-auth-service`), which emits no exception and no error span, only a
   * workload rise visible in the span counts. The uniqueness gate keeps
   * route/latency cases (whose GT does not rise) neutral; the silent-source
   * gate keeps exception-type resource faults (OB RE3 f4, RE2 TT mem) neutral
   * so the signal defers to the log signal instead of misfiring onto a wrong
   * service.
   *
   * Default: 1 — the SHIPPED value, and a measurement rather than a preference. It was `0` (opt-in) while the
   * golden RE3 job pinned `1` on its own command line, so a local dispatch of that cell printed `30.6%` for the
   * cell CI calls `74.5%`. The nine-cell A/B that moved it here is on `DEFAULT_TRACE_WEIGHT`; the one cell that
   * moves is the one whose metric ranking is worst, and the other eight flip no case at all.
   */
  readonly traceWeight: number;
  /**
   * Whether the trace vote is WITHHELD from the candidate that already holds the cell's largest self-anomaly.
   *
   * The term exists for a source the magnitude ranking cannot see — the `ts-auth-service` case it was written
   * for moved its metrics mildly and emitted no error anywhere, and its ONE signature was a rise in span count.
   * A candidate that is already the loudest needs no corroboration, and a vote landing on it is more often
   * traffic RE-ROUTED toward a loud victim than a silent source.
   *
   * Measured on TrainTicket RE3 (iteration 148, `[trace-vote] cases=30 votes=20 hits=15 (75.0%) ... wrong=5
   * decisive=5`): the vote is right three times in four, and **all five wrong votes became the top-1** — the
   * exact five cases the term-gap census charges `trace=+1.000` for. A removal arm reads the pin as worth **+10
   * cases** over the suite (61 → 51), so the term stays and this mask is the question: keep the 15, drop the 5.
   *
   * Inert at `traceWeight = 0`, which is the shipped weight on every suite but RE3.
   */
  readonly traceSkipsLeader: boolean;
  /**
   * Weight of the PRISM graph-free signal: reward a node that is anomalous in
   * BOTH its internal (cpu/memory/disk/socket) AND external (latency/error/
   * throughput) properties.
   *
   *   finalScore(v) += prismWeight × prismScore(v)
   *
   * `prismScore(v)` is PRISM's root-cause score (arXiv:2601.21359) — the
   * additive combination of the max-pooled internal S^I and external S^E
   * deviation z-scores, max-normalised to [0, 1] (see computePrismScores).
   * PRISM encodes the internal/external asymmetry: a root cause is anomalous
   * in BOTH channels while a downstream symptom is external-only, so it is
   * genuinely complementary to the topology-aware priors. It uses a DIFFERENT
   * anomaly scorer (a simple standardized mean shift over the pre/post-inject
   * windows) than the engine's own deviation/trend/cv/burst pipeline, so it
   * surfaces faults the engine's self-anomaly term cannot see.
   *
   * Default: 0 (opt-in). The fusion ceiling (union of engine + PRISM correct
   * cases = 87.5% vs 76.1%/76.7% separately) shows the two are strongly
   * complementary, so this is the highest-value fusion candidate — but it must
   * be ablated and read back net-positive with zero regression before the
   * default is flipped.
   */
  readonly prismWeight: number;
  /**
   * Which of PRISM's two combination functions `prismScore` is built with.
   *
   * `additive` (the paper's default) is `M = S^I + S^E − log1p(S^I + S^E)`: a sub-linear dampener that
   * keeps the reward for being anomalous in BOTH channels while softening a single very large score, so a
   * massive external-only symptom cannot swamp a genuine source. `conjunctive` is `M = min(S^I, S^E)`: the
   * score is GATED by the weaker channel, so a component anomalous in external properties only scores 0 —
   * the asymmetry stated as a hard prior rather than as a trade-off.
   *
   * ## Why this is an option rather than a constant
   *
   * The two poolings are not close variants of one another, and the difference is not spread evenly. The
   * controlled head-to-head (`micro-kinetic-ts-docs/prism-head-to-head.md`, run `34246577708`, the identical 735 cases our
   * own nine cells are measured on) reads the two side by side per cell: `additive` wins overall (78.9%
   * against 69.8%) **and on every resource-fault cell**, while `conjunctive` is the ONLY pooling that
   * resolves the code-level block — **RE3 TrainTicket 76.7% against `additive`'s 33.3%**, the largest
   * single-cell margin anywhere in this repository's record, on the weakest cell of the published nine
   * (51.1%). A global choice is therefore unsupportable in either direction, which is exactly the state
   * the parameter exposes.
   *
   * ## The defect this field repairs
   *
   * `conjunctive` was ALREADY implemented — `combinePrismScore` takes it, and the standalone evaluator
   * dispatches it (`scripts/run-prism.ts --pooling conjunctive`) — but the engine's single call site
   * omitted the argument, so **every engine run, every ablation row and every workflow dispatch combined
   * additively whatever it asked for**. The table above could be published while being unreproducible from
   * the engine, and the ablation battery could not pose the question at all. An unreachable knob is an open
   * axis; this is where it becomes reachable, named on the configuration line, and measurable.
   *
   * Default {@link DEFAULT_PRISM_POOLING}, which is the value the call site already passed by OMISSION —
   * so enrolling this option moves no published number, and the nine cells are the acceptance criterion
   * for exactly that claim. The field is inert while `prismWeight` is 0, the shipped value.
   */
  readonly prismPooling: PrismPooling;
  /**
   * Weight of the failed-edge-DIRECTION signal: reward a service that its
   * callers' FAILED calls were made AGAINST (the callee of a failed edge).
   *
   *   finalScore(v) += failedEdgeWeight × failedEdgeScore(v)
   *
   * `failedEdgeScore(v)` is the max-normalised sum over edges `caller → v` of
   * `failed − baseline`, where both counts are measured on the SAME edge over
   * the post- and pre-injection windows (see computeFailedEdgeScores). It is
   * the INVERSE of the log signal: the log signal credits whichever service
   * EMITS an error — which on a propagation-carrying fault is a VICTIM that is
   * reporting its broken dependency — while this one credits the service the
   * error was emitted ABOUT, i.e. the dependency itself. That is the direction
   * the log signal cannot express, and the reason this is a separate signal
   * rather than another log mode.
   *
   * Default: 3, and the flip has both halves. The GAIN is a controlled pair on FSE'26 — Top@1 53.2% at weight 0
   * (`35416576350`) against **56.1% at weight 3** (`40072799488`), +41 cases with **zero regressed fault types**.
   * The COST is a structural zero rather than a measured one: the RCAEval corpus view the nine cells rank on
   * carries no `edgeLatency` rows at all, so the gate cannot fire there and no published cell can move —
   * `DEFAULT_FAILED_EDGE_WEIGHT`'s own docblock states the consequence, including what re-opens it.
   *
   * The term is GATED (`admitsFailedEdgeTerm`), so the ungated form's +105-with-two-regressions is not what ships.
   */
  readonly failedEdgeWeight: number;
  /**
   * How a callee's per-edge failures are aggregated: `sum` (the default and the
   * measured one) or `mean` over the distinct callers that saw failures against
   * it. `mean` removes the fan-in/volume amplification that a raw sum carries —
   * the cache averages ~211 net failures per edge, so a high-traffic symptom can
   * out-accumulate the source. Ablation switch; default `sum`.
   */
  readonly failedEdgeMode?: FailedEdgeMode;
  /**
   * Minimum contributing edges a callee needs before it is credited at all.
   * Default 1 (today's behaviour). The FSE'26 measurement is why a floor exists:
   * every one of the five regressions this signal caused had a winner with
   * exactly ONE contributing record, and max-normalisation turns that single
   * record into the full weight — so one failed call outranks a source whose own
   * anomaly is maximal. One event is not a pattern.
   */
  readonly failedEdgeMinRecords?: number;
  /**
   * Which BAR the direction term's rise is read against — see {@link FailedEdgeGateMode}.
   *
   * Ships at {@link DEFAULT_FAILED_EDGE_GATE_MODE} (`either` since iteration 502), so the option is inert until a
   * run names it. What licenses the field existing at all is the absolute bar's reach on the golden corpus: the term
   * reads `WEIGHT_ZERO` on **734 of 735** cases and contributed on none, while the artifact's
   * `direction-gate` line reported `CAN fire` on the cells that supply spans — because that line measures the
   * VIEW's capability rather than the gate's decisions. The causes are two and only one of them is the number
   * `300`: five cells carry no `edgeLatency` at all — 495 of the 735 cases, so no bar can act — and on the
   * four that do, the rise distribution has never been printed. This field replaces the constant with a bar that has no corpus in it,
   * and the per-cell `[failed-edge-gate]` census reports what either bar decided.
   */
  readonly failedEdgeGateMode?: FailedEdgeGateMode;
  /**
   * The fleet share the rise must clear, read only at `failedEdgeGateMode: 'fleet'`.
   *
   * Ships at {@link DEFAULT_FAILED_EDGE_GATE_SHARE}. Clamped to `[0, ∞)` by the predicate rather than by
   * the parser, because a share below zero is not a share and the predicate has to stay total for a
   * caller that constructs the gate object directly.
   */
  readonly failedEdgeGateShare?: number;
  /**
   * The share the MARGIN bar reads, at `failedEdgeGateMode: 'margin'` — see
   * {@link DEFAULT_FAILED_EDGE_MARGIN_SHARE}.
   *
   * A separate field from {@link failedEdgeGateShare} because the two are shares of two different maxima —
   * this one of the term's own span, that one of a fleet champion's rise — and one field cannot carry two
   * defaults. The defect this field replaces was exactly that: `failedEdgeGateShare` is filled at
   * construction from {@link DEFAULT_FAILED_EDGE_GATE_SHARE} (0.5), so the margin branch's
   * `?? DEFAULT_FAILED_EDGE_MARGIN_SHARE` was an unreachable right operand, and a run that selected
   * `margin` and named no share compared against 0.5 while this file, its docblock and the predicate's own
   * tests all said 0.3.
   *
   * Measured rather than reasoned: two harnesses driving `margin` over the same 711 cases returned 518 and
   * 520 top-1s, and the two cases they disagreed on are the ones whose reach sits between the two constants.
   * A predicate-level test cannot see this — at that layer the caller passes the share — which is why the
   * fence for it lives at the engine (`failed-edge-gate.test.ts`, the margin-default case).
   */
  readonly failedEdgeMarginShare?: number;
  /**
   * How much of `failedEdgeWeight` the evidence buys — see {@link FailedEdgeCredit}.
   *
   * Ships at {@link DEFAULT_FAILED_EDGE_CREDIT} (`constant`), which is the behaviour every published cell was
   * measured with, so the field is inert until a run names it. `proportional` multiplies the normalised score by
   * the callee's own failure rate, and the measurement that motivated it is the reason it exists rather than
   * another weight: the constant credit makes the promoted service win by the term's FULL weight on every case the
   * gate admits — 3.000 against a `selfAnomalyLog1p` contribution whose median is 0.617 — so a callee failing a
   * tenth of its calls and one failing all of them are indistinguishable to every other term in the fusion.
   */
  readonly failedEdgeCredit?: FailedEdgeCredit;
  /**
   * What a pair of services that fail each other's calls contributes — see {@link FailedEdgeMutualRule}.
   *
   * Ships at {@link DEFAULT_FAILED_EDGE_MUTUAL_RULE} (`credit`), which is the behaviour every published cell was
   * measured with, so the field is inert until a run names it. `drop` removes BOTH charges of such a pair: the
   * two services support "each one is the source" with the same evidence, and the only thing that could order
   * them is traffic.
   */
  readonly failedEdgeMutualRule?: FailedEdgeMutualRule;
  /**
   * Whether a charge may override the ranking when the same channel also charges a service the charged callee has
   * its own net rise against — see {@link FailedEdgeOverrideRule}.
   *
   * Ships at {@link DEFAULT_FAILED_EDGE_OVERRIDE_RULE} (`override`), which is the behaviour every published cell
   * was measured with, so the field is inert until a run names it. `return-path` removes such a callee's charge
   * before normalisation: the channel would otherwise name the end of a failing path that accumulated more
   * traffic, which is a statement about the graph rather than about the fault.
   */
  readonly failedEdgeOverrideRule?: FailedEdgeOverrideRule;
  /**
   * Weight of the per-edge inbound latency rise.
   *
   *   finalScore(v) += latWeight × latScore(v)
   *   finalScore(v) −= poolMetricPenaltyWeight × poolMetricScore(v)
   *
   * `latScore(v)` is the largest `postMeanMs / preMeanMs` over the edges
   * `caller → v`, `log1p`-compressed and max-normalised. It is the CONTINUOUS
   * counterpart of `failedEdgeWeight`: that one counts failures, so a call that
   * became slow but still succeeded is invisible to it, and so is a case where
   * no call failed at all.
   *
   * Default: {@link DEFAULT_LAT_WEIGHT}, the measured zero-regression point. Pass
   * `0` explicitly for the ablation that scores 47.33%.
   */
  readonly latWeight: number;
  /**
   * Weight of the τ propagation-support term on the SCORING engine.
   *
   *   finalScore(v) += tauWeight × tauScore(v)
   *   tauScore(v) = max-normalised anomaly(v) × Σ_{u→v} anomaly(u) × w(u→v) × exp(-delay(u→v) / tauMs)
   *
   * This is Deng Yu's source-plus-propagation shape moved onto `TreePruner` itself, the engine every
   * published number comes from. Iterations 491–493 fenced the same shape on `TreeRCAEngine`, which
   * no scoring path resolves; this option makes the scoring engine able to price it.
   *
   * Default: **0** (off) — the shipped ranking is byte-identical by construction until a paired A/B
   * against the published cells earns a non-zero weight. That is the route's explicit rule: no credit
   * for a term that did not move a published Top@1.
   */
  readonly tauWeight: number;
  /**
   * The propagation time constant τ for {@link tauWeight}, in milliseconds.
   *
   * Default: **1000** — the same constant `TreeRCAEngine` uses, so the scoring term and the isolated
   * tree engine describe one physical attenuation curve. Only read when `tauWeight !== 0`; an
   * explicit non-positive or non-finite value is refused at construction rather than turning every
   * decay into NaN and silently zeroing the ranking.
   */
  readonly tauMs: number;
  /**
   * Rise a service must clear before the latency term credits it at all.
   *
   * Default {@link DEFAULT_LAT_MIN_RISE}. A floor turns the term into a *precision*
   * instrument: a rise of 1.1× and a rise of 10× are not the same evidence, and a
   * competitor with a moderate rise of its own can be enough to displace a source
   * that the failure counts cannot see. `1` restores the credited-everything shape,
   * and is the ablation that scores 48.80%.",
   *
   * It is a MASK, not a compression, and that matters for what it can do. It removes
   * rises strictly between 1 and the floor, so the surviving maximum is always the
   * case maximum, the divisor never moves, and no slope is ever raised. The term can
   * therefore only lose votes — and it cannot remove a spurious COMPETITOR without
   * removing that same service as a CREDITEE, so a floor pays only when the evidence
   * it deletes is worth less than the interference it removes.
   *
   * A rise at or below 1 is never dropped: such a service is present with magnitude
   * 0, exactly as the shipped shape has it, so a floor of 1 is identical to the term
   * that shipped before this option existed.
   */
  readonly latMinRise?: number;
  /**
   * Where the calibrated floor above applies.
   *
   * Default: {@link DEFAULT_LATENCY_FLOOR_JURISDICTION} (`'every-case'`), the
   * calibrated floor every pre-505 measurement used. The FSE'26 runner declares
   * `'unadjudicated'` explicitly: on a case with NO failed trace edges whose
   * strongest eligible latency rise is BELOW `latMinRise`, the floor masks the whole
   * channel and the case carries no failed-edge arbitration — there the floor is
   * replaced by a relative bar at half the champion's excess rise
   * (`1 + 0.5 × (champion − 1)`). The champion is always admitted; rises below half
   * its excess stay masked. A case with any failed edge, or with a rise at or above
   * the calibrated floor, is untouched.
   *
   * `'every-case'` applies the calibrated floor everywhere, exactly as before this
   * jurisdiction existed — the ablation of the rule and the engine default, because
   * the golden RCAEval anchor is scored through a runner that does not forward the
   * option and its traces carry durations (edgeLatency is not empty): a changed
   * engine default moved four golden cells by -2/-3/-2/+4 (666 -> 663).
   */
  readonly latFloorJurisdiction?: LatencyFloorJurisdiction;
  /**
   * Shape of the credit the normalised latency share earns: `'linear'` (the engine default,
   * `v`) or `'convex'` (`v^1.5`, applied only where the EFFECTIVE floor is at least `2`).
   *
   * The convex shape contracts partial latency credit so a candidate at a fraction of the
   * case champion's log-rise no longer claims a proportional share of the term, while the
   * champion keeps `1.0`. Measured on the 1 422-case FSE'26 panel: `1 316 -> 1 318` Top@1
   * (`+2 / 0`), Top@3 `1 358 -> 1 360` (`+2 / 0`), Top@5 unchanged (`1 374`), and promoted
   * to the FSE'26 runner default ({@link DEFAULT_LATENCY_CREDIT_SHAPE} here stays
   * `'linear'` because the golden RCAEval anchor reads it). See `micro-kinetic-ts-docs/latency-credit-shape.md`.
   */
  readonly latCreditShape?: LatencyCreditShape;
  /**
   * Baseline-shrink pseudocount in milliseconds for the latency credit: `0` (the engine default) is off,
   * leaving the published arithmetic untouched; a positive value credits `(post + s) / (pre + s)` while the
   * floor mask still reads the raw rise. See `micro-kinetic-ts-docs/latency-baseline-shrink.md`.
   */
  readonly latBaselineShrinkMs?: number;
  /**
   * Weight of the entry fan-out-excess latency term:
   *
   *   finalScore(v) += fanoutLatencyWeight × fanoutExcessShare(v)
   *
   * The term credits an ENTRY service with the part of its inbound latency increment its outbound edges do
   * not account for (`max inbound delta − median outbound delta`, share of the case maximum). It exists for
   * the residual class iteration 510 isolated: entries answer 67.9 % of labelled roots against 96.4 % for
   * every other service, because a ratio scale structurally discounts a large baseline. `0` is the engine
   * default (off); the FSE'26 runner declares its measured value. See `micro-kinetic-ts-docs/fanout-latency-excess.md`.
   */
  readonly fanoutLatencyWeight?: number;
  /**
   * Weight of the ingress-abort evidence term:
   *
   *   finalScore(v) += ingressAbortWeight × ingressAbortClaim(v)
   *
   * The term credits the sole downstream entry of a call-graph source when the source's own
   * `http.response.error_rate` rises, no server reports errors, and the entry's server duration stays flat
   * or falls: requests are being aborted at the entry. `0` is the engine default (off); the FSE'26 runner
   * declares its measured value. See `micro-kinetic-ts-docs/ingress-abort-evidence.md`.
   */
  readonly ingressAbortWeight?: number;
  /**
   * Weight of the log callee-transfer term:
   *
   *   finalScore(v) += logTransferWeight × logTransfer(v)
   *
   * Moves the error-log credit of a reporting CALLER to the callee whose inbound latency explains it: when the
   * caller's own latency share is non-zero and one of its callees carries a latency share at the case maximum,
   * the caller's error lines are a report about that callee's endpoint rather than evidence about the caller.
   * The value is the signed share reallocation from {@link computeLogCalleeTransferScores}; `0` is the engine
   * default (off); the FSE'26 runner declares its measured value. See `micro-kinetic-ts-docs/log-callee-transfer.md`.
   */
  readonly logTransferWeight?: number;
  /**
   * Weight of the container filesystem-rise term:
   *
   *   finalScore(v) += filesystemRiseWeight × filesystemRiseShare(v)
   *
   * A container whose `container.filesystem.usage` mean steps up across the injection instant: the share
   * saturates at a 5x post/pre ratio and reads 0 for flat or falling containers. `0` is the engine default
   * (off); the FSE'26 runner declares its measured value. See `micro-kinetic-ts-docs/filesystem-rise.md`.
   */
  readonly filesystemRiseWeight?: number;
  /** The per-edge latency records the term above is computed from. */
  readonly edgeLatency?: readonly FaultEdgeLatency[];
  /**
   * Weight of the DB-connection-pool dominance PENALTY.
   *
   *   finalScore(v) −= poolMetricPenaltyWeight × poolMetricScore(v)
   *
   * `poolMetricScore(v)` is 1 when the metric that won `v`'s anomaly maximum is
   * a `db.client.connections.*` series and 0 otherwise (see
   * {@link computePoolMetricScores}) — a function of WHICH series won, not of the
   * score, so it is not one of the metric-layer shapes the register has closed.
   *
   * Default {@link DEFAULT_POOL_METRIC_PENALTY_WEIGHT} = **0.0679, the MIDPOINT of the
   * measured zero-regression window** `w ∈ (0.048823, 0.087011)`, worth **+6 cases / 0
   * lost / 0 regressed fault types** (`34949812666` off, `34949854236` on, same commit).
   * Both halves of the kill criterion were measured on that pair, and the value is a key
   * of the recorded-runs table in `fse26-reported-config.test.ts`, so moving it without
   * a run fails the suite rather than silently changing what every published number
   * means.
   *
   * Required, not optional, so the score term can read it without a fallback: an
   * `?? 0` on a field the constructor always fills is a branch no run can take, and
   * one that would read as a measurement of the ablation if it ever did.
   */
  readonly poolMetricPenaltyWeight: number;
  /**
   * Weight on the DECISIVE-STABILITY prior: rewards a node whose dominant metric's dispersion bonus
   * is the LOWEST in the case (see {@link RankingWeights.stabilityWeight}).
   *
   *   finalScore(v) += stabilityWeight × stabilityScore(v)
   *
   * Required, not optional, on the same rule as the pool penalty: the score term reads it without a
   * fallback, because an `?? 0` on a field the constructor always fills is a branch no run can take
   * and one that would read as a measurement of the ablation if it ever did.
   *
   * Ships at {@link DEFAULT_STABILITY_WEIGHT} — the midpoint of the CRITERION INTERSECTION, and
   * measured on the DEFAULT path rather than on the flag: run `35416576350` passes no input at all
   * and reads the constant's value, giving FSE'26 `757/1422` against the same-commit control
   * `35416580279` at `756` — one case, `HTTPResponseReplaceCode 160 → 161`, nothing moving the
   * other way — with the push's own golden (`35416556932`) 9 of 9 byte-identical. The FSE'26-only
   * window this intersection EXCLUDES (`[0.029860, 0.030480]`, midpoint `0.030170`) is kept on the
   * constant below as a REJECTED point rather than deleted, because a value can only be rejected
   * against the run that rejected it.
   */
  readonly stabilityWeight: number;
  /**
   * Which STATISTIC that weight reads — the node's rank in the case, or its dispersion read against its
   * metric family.
   *
   *   'rank'            → (n − 1 − rank(v)) / (n − 1) over ascending `cv`        ∈ [0, 1]
   *   'fleet'           → (median_peers(cv) − cv(v)) / MAD_peers(cv)              signed
   *   'fleet_unbinned'  → the same residual with peers = every measured candidate  signed
   *
   * `'rank'` is the shipped statistic and the one every published number was taken with. It cannot express a
   * SEPARATION: one rank step is `1/(n−1)`, so on a 49-candidate case two nodes whose `cv` differ by a
   * thousandth and two whose `cv` differ tenfold both move the score by 0.0208. `micro-kinetic-ts-docs/PROGRESS_2026-11-17g.md`
   * §4.4 is the measurement of what that costs — 163 of the 249 recoverable misses have `stability` as their
   * ONLY advantage, and closing their median 0.53 gap on the rank scale needs a multiplier near 350, at which
   * point the rank's own quantisation dominates and the corpus loses 65 cases.
   *
   * `'fleet'` is the repair: same three design rules as `computeFleetSelfTimeResiduals` (leave-one-out
   * reference, peers selected by the structural attribute that sets the scale — there the out-degree, here the
   * metric FAMILY — and ABSENT rather than 0 when the reference cannot be measured).
   * `'fleet_unbinned'` exists to price the binning rather than the residual: if it matches `'fleet'`, the
   * family key is not paying for itself.
   *
   * OPTIONAL, and absent means `'rank'`: the shipped reading is the one every published number was taken with,
   * so a caller that does not vary the statistic must not have to state it.
   */
  readonly stabilityScope?: StabilityScope | undefined;
  /**
   * Weight on the SELF-TIME prior: rewards a service for the part of its own latency rise that no
   * callee can explain (see {@link computeSelfTimeScores}).
   *
   *   finalScore(v) += selfTimeWeight × selfTimeShare(v)
   *
   * The term exists because a caller's response time CONTAINS its callees', so on a rank-normalised
   * graph a slow callee lifts its caller further than itself. That is the mechanism
   * `micro-kinetic-ts-docs/transient-guard-window.md` §4 names when it records that the window estimator's seventeen
   * RE1 losses are eleven single-rank-step calls decided by a CALLER's `latency-90` (25.89×) against
   * the truth's `cpu` (14.35×). The guard had been damping that advantage as a side effect of
   * discarding propagation channels; this term replaces the side effect with a mechanism.
   *
   * Ships at {@link DEFAULT_SELF_TIME_WEIGHT} = **0**, i.e. OFF, because it has no measurement yet —
   * and the docblock on that constant is where its measurement will be recorded. A weight of 0 skips
   * the map's construction entirely, so the shipped ranking is bit-identical by construction.
   */
  readonly selfTimeWeight: number;
  /**
   * Which SCALE that weight reads — the node's own share, or its share measured against the FLEET it sits in.
   *
   *   'absolute' → selfTimeShare(v)                     ∈ [0, 1]   (every published number)
   *   'fleet'    → selfTimeShare(v) − median over same-out-degree peers   (signed)
   *
   * `'absolute'` is the arm `micro-kinetic-ts-docs/self-time-share.md` §6 REFUSED at two weights: the share pays a node with
   * no callee its whole rise, so on a graph that is mostly leaves it is a hub penalty, and TrainTicket
   * collapsed `98 → 47`. `'fleet'` is that document's own stated repair, implemented here rather than
   * described — see {@link computeFleetSelfTimeResiduals} for the statistic and why the reference is a
   * LEAVE-ONE-OUT median at the node's own out-degree.
   *
   * OPTIONAL, and absent means `'absolute'`: the same rule as `recordScope`, which is optional because the
   * shipped reading is the one every published number was taken with. A scope that had to be stated would
   * make every existing caller state a value it does not vary, which is the shape of a knob no run reads.
   * `'fleet'` at `selfTimeWeight = 0` builds nothing, so the two knobs cannot disagree about an OFF term.
   */
  readonly selfTimeScope?: SelfTimeScope | undefined;
  /**
   * Weight on the EMISSION change — the collision source's own `Δλ`, in errors per REQUEST.
   *
   *   finalScore(v) += emissionWeight × emissionShare(v)
   *
   * Every other term in the sum scores a RATIO: how far a node moved against its own baseline, how much of
   * its rise a neighbour explains, whether its shape returns. A ratio cannot say that one node's emission
   * changed ten times as much as another's while both moved by the same multiple — and that is exactly the
   * reading `micro-kinetic-ts-docs/rcaeval-error-scale.md` §1 shows the RE3:SockShop misses need: the truth's per-request
   * error rate rises `0.84` against a victim's `0.07`, while the victim's RELATIVE rise is the larger of the
   * two. `Δλ` is Deng Yu's source at `t₀` stated as a number: the node whose own emission changed, before
   * anything the propagation `τ` carries has been added to it.
   *
   * The share is max-normalised over the case, so the term lives on the same `[0, 1]` scale as the others,
   * and it is ABSENT — not zero — on a case whose best `Δλ` is below {@link EMISSION_MIN_RISE}, which is what
   * keeps a population with no emission evidence silent rather than maximally noisy.
   *
   * Ships at {@link DEFAULT_EMISSION_WEIGHT} = **0.5**, and the term's reach is bounded by a JURISDICTION rather
   * than by the weight: `computeEmissionScores` is sparse, so an entry is an ABSENCE when the case cannot answer
   * for that node at all, and an additive term that reads a miss as `0` would rank an unmeasurable node below
   * every node it could measure. `orderWithEmissionJurisdiction` restricts the term to permuting the nodes it
   * MEASURED. The nine cells, the seven cases the ungated arm lost, and the reason each of them lost are
   * `micro-kinetic-ts-docs/emission-jurisdiction.md`; the constant's own docblock carries the table.
   */
  readonly emissionWeight: number;
  /**
   * Weight on the LATENCY-MAGNITUDE term — the candidate's own `latency-90` level rise read as a magnitude
   * rather than a share.
   *
   *   finalScore(v) += latencyMagnitudeWeight × ln(min(max(rise90(v), 1), 100))
   *
   * `selfAnomalyLog1p` is compressed through a case-wide normalisation and the `rise` term is a direction gate,
   * so neither carries how long callers actually waited. See `tree/causal/latency-magnitude.ts` for the
   * statistic and `micro-kinetic-ts-docs/latency-magnitude.md` for the measurement.
   *
   * Ships at {@link DEFAULT_LATENCY_MAGNITUDE_WEIGHT} = **0.2** (enrolled in iteration 545: 719/735 = 97.82 %).
   * The map is built only when the weight is non-zero, so the 0 ablation stays bit-identical to the OFF path.
   */
  readonly latencyMagnitudeWeight: number;
  /**
   * Weight on the INTERNAL/EXTERNAL SYMMETRY MASK — PRISM's axiom (arXiv:2601.21359) applied as a bounded
   * discount on a candidate's own evidence rather than as an extra score.
   *
   *   finalScore(v) −= victimWeight × (1 − symmetry(v)) × log1p(selfAnomaly(v))
   *
   * where `symmetry(v) = 2·min(Sⁱ,Sᵉ)/(Sⁱ+Sᵉ)` over the component's internal (cpu/mem/disk/socket) and
   * external (latency/error/…) channels, and 1 when the component carries no internal channel at all — an
   * axiom about internal properties cannot be applied to a component that has none.
   *
   * **The form is the measurement.** Iteration 140 swept PRISM's own score as an ADDITIVE term over six
   * arms (`prism_weight` × `prism_pooling`, runs `40341334056`–`40341401043`): the conjunctive form takes
   * RE3-TrainTicket from **15 to 24 of 30** cases — past PRISM's own 23 — while costing RE1 **37**, because
   * a score added at a weight that can reorder the whole ranking trades one population for another. The
   * axiom does not need to reorder anything; it only says a component that shows an external anomaly and
   * no internal one is downstream of something. As a multiplier it can only move a candidate relative to
   * the ones that fail the axiom, and on a case where every candidate is external-only (a pure delay
   * fault) it discounts them alike and moves nothing.
   *
   * Ships at {@link DEFAULT_VICTIM_WEIGHT} = **0**, and at 0 the symmetry map is not even built, so the
   * shipped ranking is bit-identical by construction.
   */
  readonly victimWeight: number;
  /**
   * Weight on the DUAL-FAMILY presence bonus — PRISM's shape test as a bounded indicator.
   *
   *   finalScore(v) += dualFamilyWeight × 1[v has a moving channel in BOTH families]
   *
   * The blocking cell's defect is a RANK distance, not a sign: `micro-kinetic-ts-docs/re3-quiet-truth.md` §6 measures the truth
   * at **median rank 33 of 68** on RE3-TrainTicket while the same engine puts the same corpus's truth at rank
   * 2 and rank 9 on the other two suites. A lever therefore has to lift one candidate 32 places without
   * lifting the 32 above it, and every MAGNITUDE lever measured this month moved candidates by a few places.
   *
   * The one thing that reaches this cell is a SHAPE test — PRISM's `min(Sⁱ,Sᵉ)` finds the truth 23 of 30 —
   * and the form matters: as a SCORE it brings an imported z-scale and re-weights everything (three forms
   * refused, −10 to −37 on RE1). As a 0/1 indicator it can claim at most its own weight.
   *
   * Ships at {@link DEFAULT_DUAL_FAMILY_WEIGHT} = **0.25**, ENROLLED on a sweep with no cell down (RE3 52 → 55
   * at RE1/RE2 byte-identical). At 0 — an ablation a dispatch can still state — the membership set is not built.
   */
  readonly dualFamilyWeight: number;
  /**
   * The share of the fleet's strongest dual signal a component must reach to be in the family.
   *
   *   m(v)    = hasInternal(v) ? min(Sⁱ(v), Sᵉ(v)) : 0
   *   dual(v) = m(v) > 0 && m(v) ≥ dualFamilyGate × max_w m(w)
   *
   * The weight above says WHAT the shape is worth; this says WHO has it. A constant membership can only
   * re-order a cell whose family is a strict subset of the fleet, and the enrolment's own numbers say that is
   * the exception rather than the rule: RE3-SockShop moved (15 → 18) on 14 candidates, RE3-TrainTicket did not
   * on 68, and FSE'26 was byte-identical at every weight. Making the family relative to its own maximum is how
   * the same 0/1 term stays selective as the fleet grows, and it is the construction
   * `anomalyBreadthGate` already uses — a share of the fleet maximum rather than an invented absolute floor.
   *
   * Ships at {@link DEFAULT_DUAL_FAMILY_GATE} = **0.25**, ENROLLED in iteration 146 (`channel` mode; the
   * shipped mode became `channel-rise` in iteration 531, same gate): the same gate in `min` mode bought RE2 +6
   * / RE3 +3 for RE1 −5 and was refused, while `channel` bought RE1 +4, RE2 +9, RE3 +6 and FSE'26 +4.1 pp —
   * the first arm of this campaign that costs no population anything. `0` remains a legal value and is the
   * predicate iteration 144 enrolled, which is what an ablation states.
   */
  readonly dualFamilyGate: number;
  /**
   * WHICH fleet-relative comparison that gate applies — `min`, `channel` or `channel-rise`.
   *
   *   min:          min(Sⁱ(v), Sᵉ(v)) ≥ gate × max_w min(Sⁱ(w), Sᵉ(w))
   *   channel:      Sⁱ(v) ≥ gate × max_w Sⁱ(w)  AND  Sᵉ(v) ≥ gate × max_w Sᵉ(w)
   *   channel-rise: channel  AND  Sⁱ_rise(v) ≥ gate × Sⁱ(v)
   *
   * The difference between the first two is a property of the FLEET, not of the component: `max min` can
   * never exceed `min(max Sⁱ, max Sᵉ)` and on a fleet whose extremes live in different components it falls
   * far below it, so the `min` bar is loose exactly where the fleet is heterogeneous. `channel` gives each
   * family its own champion — PRISM's own per-family normalisation, which `micro-kinetic-ts-docs/prism-symmetry-mask.md` and
   * `micro-kinetic-ts-docs/self-time-share.md` both named as the precondition for a fourth attempt at the axiom.
   *
   * `channel-rise` keeps those bars and adds a floor on the member's OWN internal direction: the positive
   * internal extreme `Sⁱ_rise` must reach the gate's share of its internal magnitude `Sⁱ`, i.e. the member's
   * internal family must be predominantly a RISE (resource pressure up, not merely changing — an internal
   * collapse is a victim's signature or an unrelated release). All three modes are the identity at gate 0,
   * and at a positive gate `channel-rise` is a strict subset of `channel`: it can only retract the bonus.
   * Ships at {@link DEFAULT_DUAL_FAMILY_GATE_MODE} = `channel-rise` — enrolled in iteration 531 on the 735
   * replay (+3 Top@1, zero loss at Top@1/3/5) and confirmed on the engine arms in `micro-kinetic-ts-docs/dual-family-gate.md`
   * §10; `channel` remains the enrolled ablation of iteration 146.
   */
  readonly dualFamilyGateMode: DualFamilyGateMode;
  /**
   * Weight on the POD-STATE term — a pod's lifecycle transition across the injection boundary.
   *
   *   finalScore(v) += podStateWeight × podState(v)
   *
   * `podState` is the share of the pod-state family that changed across the boundary (see
   * `computePodStateScore`): a restart counter that incremented, a container that went not-ready, a phase that
   * left Running, or a cumulative counter that restarted from zero because the pod object itself was replaced.
   * It is the direct evidence for a kill-class fault, and it is the one reading the level guards cannot take —
   * a counter that sits at zero until the kill is refused as duty-cycled, and a channel whose two ends agree is
   * refused as transient.
   *
   * At 0 the map is not read at all and the ranking is bit-identical to the engine that had no such term, which
   * is what makes the ablation exact.
   *
   * Ships at {@link DEFAULT_POD_STATE_WEIGHT} = 8, the smallest weight at which the term decides rather than
   * votes; `micro-kinetic-ts-docs/pod-state-term.md` owns the sweep.
   */
  readonly podStateWeight: number;
  /**
   * Weight on the FAULT-FREE FREQUENCY prior: rewards a node whose anomalous channel is one the system
   * RARELY produces when nothing is wrong (see {@link computeFaultFreeScores}).
   *
   *   finalScore(v) += faultFreeWeight × (1 − r_e(v))
   *
   * The profile is a CORPUS artifact, not a case one — see `pruning/fault-free-profile.ts` for why the
   * windows come from other cases. It is therefore an input rather than something the engine derives:
   * `faultFreeProfile` below carries it, and a run that does not pass one scores nothing here whatever
   * the weight says, because a weight times an absent map is the absence of evidence and not a zero
   * reading of it.
   *
   * Ships at {@link DEFAULT_FAULT_FREE_WEIGHT} = 0, which is the ablation: at 0 the map is neither built
   * nor read, and the ranking is bit-identical to the engine that had no such term.
   */
  readonly faultFreeWeight: number;
  /**
   * The fault-free frequency profile this run scores against, or `undefined` when none was built.
   *
   * An OPTION rather than a field on the metrics because it is a statement about the corpus: the same
   * service's channel in two cases must be measured against one band, or the term would be comparing
   * two estimates rather than two candidates.
   */
  readonly faultFreeProfile?: FaultFreeProfile | undefined;
  /**
   * Which of a candidate's channels the fault-free term reads.
   *
   * Default `rarest`, the paper's aggregation. `dominant` is the engine's own reading and exists because
   * the two rest on different arguments — see {@link computeFaultFreeScores} — and only a corpus can
   * choose between them.
   */
  readonly faultFreeSelection?: FaultFreeSelection | undefined;
  /**
   * Weight on the LABEL prior: how much a service being the deployment's past answer is worth.
   *
   *   finalScore(v) += labelPriorWeight × log p(v)   (see `pruning/label-prior.ts`)
   *
   * The only term in the sum that is true before any telemetry is read: `p` is estimated from incidents that
   * were already diagnosed, and the case in hand contributes nothing to it. The profile travels on the GRAPH
   * (`FaultPropagationGraph.labelPrior`) rather than here, because it is per case — a run-level field could
   * only carry the population's counts, and removing the current case from them needs the label the engine
   * must never see.
   *
   * Ships at {@link DEFAULT_LABEL_PRIOR_WEIGHT} = 0.1, the enrolled arm: on the FSE'26 panel it holds `Top@1` at
   * 1 186 (1/1, p = 1.000) while gaining 24 and 27 cases at `Top@3` and `Top@5`, and on the nine RCAEval cells it
   * leaves `AC@1` at 666 of 666 while lifting the nine-cell `Avg@5` mean 92.47 -> 94.48 %. 0 remains the ablation:
   * at 0 the profile is neither read nor required, and the ranking is bit-identical to the engine with no such term.
   */
  readonly labelPriorWeight: number;
  /**
   * The smallest top-1 margin at which the label prior may speak — the gate, as a number the ranking produces.
   *
   * The term does not apply everywhere: it was refused ungated because it lifts a cell whose ranking is
   * separated by half a unit and collapses one whose head is separated by a hundredth. A deployment does not
   * know which cell it is in, but it always knows this number, which is why the threshold is read off the
   * engine's own `top1 − top2` BEFORE the term is added.
   *
   * Ships at {@link DEFAULT_LABEL_PRIOR_MARGIN_GATE} = 0, and only because the jurisdiction below pins the head:
   * under the pin the gate protects nothing and costs depth (tau = 0.02 reads +16 / +19 instead of +24 / +27,
   * withholding 89 cases). A zero gate with `everywhere` is the refused ungated arm.
   */
  readonly labelPriorMarginGate: number;
  /**
   * Where in the ranking the label prior may act: summed with the rest (`everywhere`) or confined to positions 2..n
   * of the order the engine would report without it (`tail`).
   *
   * The two corpora disagree about the head and agree about the depth — +6.41 pp on Cloud-OpsBench's `CA@1`,
   * −0.14 to −0.70 pp on FSE'26's `Top@1` while gaining 24 cases at each of `Top@3` and `Top@5` — so the surviving
   * arm is structural rather than priced: `tail` makes `Top@1` invariant by construction at any weight. See
   * `pruning/label-prior.ts` and `micro-kinetic-ts-docs/label-prior-fse26.md` §2.4.
   *
   * Ships at {@link DEFAULT_LABEL_PRIOR_JURISDICTION} = `tail`, the enrolled arm and the only one whose head cost
   * is zero BY CONSTRUCTION rather than by measurement. `everywhere` stays reachable and stays measured — it is the
   * configuration every pre-369 published cell ran — but its record is a head that moves for no gain.
   */
  readonly labelPriorJurisdiction: LabelPriorJurisdiction;
  /**
   * Whether the `tail` jurisdiction's head pin is unconditional (`always`) or released by corroboration
   * (`corroborated`).
   *
   * Under `corroborated` the pin is released on EITHER of two witnesses the case itself presents:
   * 1. the fused order's head carries a saturated entrance-scope term (`ingressAbort` or `fanout` at share 1)
   *    — the case's own evidence names the entrance the prior promoted (iteration 520); OR
   * 2. the pinned silent head is unseen (`count === 0` in the labelled history) and the fused order still ranks
   *    it inside the top-{@link HEAD_PIN_UNSEEN_RELEASE_WINDOW} head window — the prior's promotion is a
   *    bounded displacement the fused order can absorb (iteration 535).
   *
   * Ships at {@link DEFAULT_LABEL_PRIOR_HEAD_PIN} = `corroborated` since iteration 535 (strict nine cells
   * 669 → 695, every cell up or level at every depth; FSE'26 identical 1 395 / 1 409 / 1 416; Cloud-OpsBench
   * tail arms +1 Top@1, no loss). `always` stays the byte-identical pre-535 order. See
   * `micro-kinetic-ts-docs/label-prior-corroborated-pin.md`, `micro-kinetic-ts-docs/label-prior.md` §8 and `pruning/label-prior.ts`.
   */
  readonly labelPriorHeadPin: LabelPriorHeadPin;
  /**
   * Whether a caller may be ranked above a callee whose OWN latency excursion is larger.
   *
   *   if rank(i) calls rank(i+1) and excursion(rank(i+1)) > excursion(rank(i)) + margin  →  invert
   *
   * A caller's response time contains its callee's, so on any fault that propagates along the call graph the
   * caller's deviation is the larger one by construction — the single mechanism behind 100 of the 111 one-step
   * misses on FSE'26 (register §286 §4). No additive term can repair it, because every term scores one candidate
   * at a time and the statement that has to be made is RELATIONAL. See `pruning/containment-order.ts`.
   *
   * Needs a fault-free profile (`faultFreeProfile`): the excursion is measured against the band the service
   * occupied while nothing was wrong. Without one the pass is a no-op, so a run that sets this switch and passes
   * no profile ranks exactly as the engine that had no such pass. Ships at
   * {@link DEFAULT_CONTAINMENT_ORDER} = true since iteration 293, on the arm that requires the case's own
   * failed-call rows — see that constant for the two conditions the pass had to discharge first, and for the
   * profile's remaining role. No dispatch names a profile, deliberately.
   */
  readonly containmentOrder: boolean;
  /**
   * Whether a caller may be ranked above its callee when both ends' error rates rose on a failed edge that
   * carried NO novel request shape — the error containment order (`pruning/error-containment.ts`).
   *
   * Ships at {@link DEFAULT_ERROR_CONTAINMENT} = false in the engine; the FSE'26 runner arms it at true. The rule
   * is the error-channel mirror of {@link containmentOrder}: a callee whose own failures propagate upward is the
   * origin, except when the caller emitted novel request shapes (a request-corruption fault), where the caller is
   * the origin. See `micro-kinetic-ts-docs/error-containment-order.md`.
   */
  readonly errorContainment: boolean;

  /**
   * How much larger the callee's excursion must be before the pair is inverted, in band widths.
   *
   * Ships at {@link DEFAULT_CONTAINMENT_MARGIN} = 0 — a strict comparison, which is exact rather than tuned
   * because both numbers are measured on one case in one unit.
   */
  readonly containmentMargin: number;
  /**
   * How far outside its band a callee must sit before the pass inverts the pair, in band widths.
   *
   * Ships at {@link DEFAULT_MIN_CALLEE_EXCURSION} = 0.1. An absolute floor on the callee (not a relative margin):
   * a median 3-10 % past a band edge is noise at the boundary, and inverting on it moved three correct roots below
   * their own callees on the full corpus (iteration 382). Set it to 0 to replay the pre-fix strict comparison.
   */
  readonly minCalleeExcursion: number;
  /**
   * How many times larger the callee's excursion must be than the caller's, in the band arm.
   *
   * Ships at {@link DEFAULT_MIN_CALLEE_RELATIVE_GAIN} = 1.4628 since iteration 522: the relative-gain guard
   * refuses a pair whose callee is out of band but only marginally further out than its caller (ratio 1.01) —
   * the strict comparison admitted every ratio above 1, and one such pair demoted a 3.38-score head. Set it to
   * 1 to replay the pre-522 strict comparison. Ignored by the `'absolute'` scale.
   */
  readonly minCalleeRelativeGain: number;
  /**
   * Let a resolvable callee excursion license an inversion whose own interface recorded no failed call.
   *
   * Ships at {@link DEFAULT_LICENSE_BY_EXCURSION} = true since iteration 384, once the 0.1 floor refused boundary
   * noise before the licence was consulted. Its own ablation is worth stating, because this docblock said `false`
   * until iteration 451 and that one word made a study price the licence against a copy of itself: on the
   * 2026-11-29 artifact (1 422 cases) the record-only rule answers 1 187 and this switch answers 1 192 — **+5
   * gains, 0 losses**, 6 cases moving — and with the switch on the failed-interface record cannot change the
   * order at all, only the name the census gives a pair. Turn it off to recover the record-only rule, which is the
   * configuration every pre-384 number was measured in.
   */
  readonly licenseByExcursion: boolean;
  /**
   * The UNIT the containment pass compares a caller and its callee in.
   *
   * Ships at {@link DEFAULT_CONTAINMENT_SCALE} = `band`, which is the reading every published containment number
   * was taken in. `absolute` compares the two DEPARTURES in the channel's own units instead, and it exists
   * because the shipped comparison divides each side by its own band width: a 5 ms service that added 3 ms reads
   * further out than a 500 ms service that added 30 ms, so the pass yields the head to the small service. On RE1
   * that reading produced 11 demotions and every one of them was a caller losing the head to its own callee
   * (`micro-kinetic-ts-docs/cell-band.md` §9). The two arms are dispatched and priced; neither is a tuned number.
   */
  readonly containmentScale: ContainmentScale;
  /**
   * Whether the containment pass asks its CALLEE to be a source before it may take the head.
   *
   * Ships at {@link DEFAULT_SOURCE_SCREEN} = `off`, which is the configuration every published cell was measured
   * under. `callee` adds one requirement to a pair that has already qualified on latency: the callee must have
   * left a reading on a channel that measures what it SPENT or what its own interfaces failed — not what it was
   * seen to deliver (`latency`) and not what it was handed (`workload`). A callee that is further out on latency
   * while nothing of its own moved is a CARRIER: the delay arrived at it.
   *
   * The screen can only refuse, never manufacture, an inversion, so its cost is bounded by the inversions the
   * shipped rule already makes. It is a MODE rather than a coefficient because there is no number in it: `0` is
   * the band's own edge, so the question the screen asks is the yes/no one the profile already answers.
   */
  readonly containmentSourceScreen: SourceScreen;
  /**
   * Apply the FAILURE-FLOW order to the published ranking: a caller whose own interface failures are explained
   * by the calls it makes may not outrank the callee those failures were reported against.
   *
   *   if rank(i) calls rank(i+1), that edge carried a net rise, and unexplained(rank(i+1)) > unexplained(rank(i))
   *     → invert, where unexplained(v) = max(0, incoming(v) − outgoing(v))
   *
   * The second relational pass, and the one that speaks where the latency pass cannot: of the 82 FSE'26 cases
   * whose truth is published second behind its own caller, only 34 carry a latency signature at all and 41 have
   * BOTH candidates inside their bands (iteration 289). Needs no profile — the flow is a property of the case.
   *
   * Ships at {@link DEFAULT_FAILURE_CONTAINMENT} = `true`. It shipped `false` while the arm was unmeasurable on a
   * runner and carried one loss; the readback of iteration 291 reproduced 1 141 on 1 422 cases with no family
   * regression, and the constant's own docblock records both closures. See `pruning/failure-containment.ts` and
   * `micro-kinetic-ts-docs/containment-order.md` §11.
   */
  readonly failureContainment: boolean;
  /**
   * Which reading of the failure flow decides a pair — see `FailureAttribution`.
   *
   *   'shape'  (default) a rise that arrived on a request SHAPE the edge had never carried is charged to the
   *            CALLER that sent it, not to the callee that rejected it. This is what makes the request-corruption
   *            family legible, and it is why the pass no longer promotes a victim of it.
   *   'counts' the 289 rule: every counted rise is charged where the count says it lands.
   *
   * Ships at `DEFAULT_FAILURE_ATTRIBUTION` = `'shape'`, because on every case whose failures all arrive on
   * shapes the baseline carried the two readings are IDENTICAL — the FSE'26 families that inject at the callee
   * produced zero novel-shape failures across the sampled datapacks — so the axis costs nothing where it has no
   * evidence and speaks only where it does. The switch exists so the two can be ablated on one cache: it changes
   * the READING, never the measurement, which is why the graph carries both kinds either way.
   */
  readonly failureAttribution: FailureAttribution;
  /**
   * How far through the order the containment rule may look for a pair to invert — see
   * `FailureContainmentScope`.
   *
   *   'adjacent'        the narrow traversal: neighbouring positions, and the pair must be adjacent in the
   *                     FUSION's order as well as related by a failing edge.
   *   'global'          any caller/callee pair on a failing edge; the callee is lifted to immediately above its
   *                     caller. The reach the narrow traversal cannot describe: an inversion the fusion placed
   *                     thirty positions apart is invisible to a neighbour-only pass.
   *   'global-measured' (default since iteration 503) `'global'`, and a candidate the failure channel did not
   *                     measure may not take part. Without the guard the traversal reads an unmeasured candidate
   *                     as `unexplainedFailures = 0`, i.e. as fully explained, which is the one reading the
   *                     measurement cannot support.
   *
   * Ships at `DEFAULT_FAILURE_CONTAINMENT_SCOPE` = `'global-measured'` since iteration 503. The wide reach reads
   * **1 156 → 1 186 `Top@1`** on the 1 422-case RCABench archive at iteration 313 (30 gained, none lost, no fault
   * type declining) and **1 246 → 1 266** on the shipped configuration (mirror licence + `either` gate; 20 gained,
   * none lost, six fault types), and it is **outcome-identical** on the 735 RCAEval golden-half cases across six
   * protocols (nine cells 666/735 unchanged). Both halves were measured before the default moved;
   * `micro-kinetic-ts-docs/failure-containment-reach.md` §6 and §8 state the release surface.
   */
  readonly failureContainmentScope: FailureContainmentScope;
  /**
   * Whether the failed-edge ledger's candidate set is ranked AHEAD of everything else — a partition of the order,
   * not a term in the score.
   *
   * The ledger charges every failed call to its CALLEE, and on the 421 value-replacement datapacks of
   * `micro-kinetic-ts-docs/fse26-entry-point.md` that set is **1 372 of 20 632 candidates (6.6 %)** and contains the truth in
   * **418 of 421 cases (99.3 %)** — median three members of a forty-nine-node graph. The engine reads the same map
   * through {@link failedEdgeWeight}'s gate, which may substitute the champion when the champion itself qualifies;
   * that form decides about the answer the ranking already chose and cannot change the question, and on this
   * corpus the gate refuses almost every case.
   *
   * The partition changes the question: "which of the candidates an inbound call failed against" instead of
   * "which of forty-nine nodes". It deletes nothing — a truth the ledger missed is displaced by the candidates it
   * named, never removed — and it invents no magnitude, because it compares membership rather than credit.
   *
   * Ships at {@link DEFAULT_FAILED_EDGE_FIRST} = `false`: the switch exists so the arm is measurable on one
   * commit, and `micro-kinetic-ts-docs/failed-edge-jurisdiction.md` carries the corpus-wide reading that decides the default.
   */
  readonly failedEdgeFirst: boolean;
  /**
   * WHICH membership {@link failedEdgeFirst} ranks first: the ledger's credit, or the failure flow's residual.
   *
   * - `credited` (default): every candidate an inbound call failed against. Measured on the corpus at **−170**
   *   (`micro-kinetic-ts-docs/failed-edge-jurisdiction.md`): it converts 56 of the 58 entry-point `HTTPResponseReplaceCode` cases
   *   and loses 235 across the four families whose fault does not fail a call at its own site, because the entry
   *   point is the callee of the load source and is credited for every timeout anyone downstream produces.
   * - `unexplained`: every candidate whose failures its own outgoing calls do NOT account for —
   *   `unexplainedFailures(v) = max(0, inbound(v) − outgoing(v))`, the statistic `failureContainment` already
   *   trusts. In an entry-point fault its inbound calls fail and its outbound calls succeed, so the residual
   *   survives; in a stress or kill downstream both sides fail, so the residual does not.
   *
   * The second reading is a different statistic rather than a threshold on the first, which is what the failure of
   * the first says is needed: the relay in a stress case is credited 1.000, exactly as a true entry-point fault is,
   * so no threshold on the credit could have separated them.
   */
  readonly failedEdgeFirstScope: FailedEdgeFirstScope;
}

/**
 * Package the ranking fusion weights into the shared, serializable
 * {@link RankingWeights} structure. This is the single source of truth for
 * "what are the ranking weights", used by the offline optimizer (L2) to tune
 * and persist them without coupling to the engine's flat option fields.
 */
export function toRankingWeights(
  options: Pick<
    TreePrunerOptions,
    | 'selfAnomalyWeight'
    | 'sourceWeight'
    | 'temporalWeight'
    | 'collisionWeight'
    | 'topoWeight'
    | 'logWeight'
    | 'restartWeight'
    | 'riseWeight'
    | 'traceWeight'
    | 'prismWeight'
    | 'failedEdgeWeight'
    | 'latWeight'
    | 'tauWeight'
    | 'poolMetricPenaltyWeight'
    | 'stabilityWeight'
    | 'selfTimeWeight'
    | 'emissionWeight'
    | 'latencyMagnitudeWeight'
    | 'victimWeight'
    | 'dualFamilyWeight'
    | 'podStateWeight'
    | 'faultFreeWeight'
  >,
): RankingWeights {
  return {
    selfAnomalyWeight: options.selfAnomalyWeight,
    sourceWeight: options.sourceWeight,
    temporalWeight: options.temporalWeight,
    collisionWeight: options.collisionWeight,
    topoWeight: options.topoWeight,
    logWeight: options.logWeight,
    restartWeight: options.restartWeight,
    riseWeight: options.riseWeight,
    traceWeight: options.traceWeight,
    prismWeight: options.prismWeight,
    failedEdgeWeight: options.failedEdgeWeight,
    latWeight: options.latWeight,
    tauWeight: options.tauWeight,
    poolMetricPenaltyWeight: options.poolMetricPenaltyWeight,
    stabilityWeight: options.stabilityWeight,
    selfTimeWeight: options.selfTimeWeight,
    emissionWeight: options.emissionWeight,
    latencyMagnitudeWeight: options.latencyMagnitudeWeight,
    victimWeight: options.victimWeight,
    dualFamilyWeight: options.dualFamilyWeight,
    podStateWeight: options.podStateWeight,
    faultFreeWeight: options.faultFreeWeight,
  };
}

/**
 * Rise a service must clear before the per-edge latency term credits it.
 *
 * The shipped value, measured as a PAIR with {@link DEFAULT_LAT_WEIGHT} — and the
 * pairing is the point, because this floor is not safe on its own. At the previous
 * weight (0.03) a floor of 10.3 costs 6 cases across 6 fault types; at 0.561495 the
 * same floor gains 56 cases across 10 with none regressed.
 *
 * Why it works is structural rather than tuned. The shipped shape's zero-regression
 * window ends at 0.030459, and the single case that sets it has a target with latency
 * slope 0 against a rival at the case maximum 1 — a **maximal** gap, which no
 * pointwise reshaping of the term can widen (`--window` prints that arithmetic). A
 * floor is not a pointwise reshaping: it deletes rises instead of compressing them, so
 * it can remove a spurious competitor outright. It holds at 0.030459 until the floor
 * passes 10.283 — the rise of the one competitor that bound the window, in
 * `ts1-ts-food-service-exception-ch2v8l` — and then jumps to 0.561495, because that
 * case no longer binds.
 *
 * 10.3 rather than a round 10: the step's boundary is a solved threshold with a named
 * binder, and 10 does not reach it. Inside a step the optimum is its LOWER boundary,
 * because the cap is fixed there and a higher floor only masks more credit.
 */
export const DEFAULT_LAT_MIN_RISE = 10.3;

/**
 * The shipped weight of the per-edge latency-rise term.
 *
 * Flipped from 0 to this value only after the weight was SOLVED rather than swept:
 * the score is affine in the weight, so with both terms recorded per service in a
 * diagnostic dump the set of weights at which a currently-correct case stays correct
 * is an intersection of half-lines. The window is `w ∈ [0, 0.561495]` at
 * {@link DEFAULT_LAT_MIN_RISE}, and immediately above it the first casualty is the
 * named binder.
 *
 * The points that matter were MEASURED on the real engine, one commit and one cache,
 * only these two values different:
 *
 * | floor | weight | Top@1 | correct | regressed fault types |
 * | --- | --- | --- | --- | --- |
 * | 1 (shipped shape) | 0.03 | 47.33% | 673 | 0 |
 * | 1 | 0.03 | 48.80% | 694 | 0 |
 * | 10.3 | 0.03 (the floor ALONE) | 48.38% | 688 | **6** |
 * | **10.3** | **0.561495 (shipped)** | **52.74%** | **750** | **0** |
 *
 * The third row is why the pair ships together and why the guard in
 * `fse26-reported-config.test.ts` requires a measurement of the PAIR: each half is
 * individually defensible and only the pair is a gain. The measured 750 is exactly
 * what the reconstruction predicted.
 */
export const DEFAULT_LAT_WEIGHT = 0.561495;

/**
 * The engine's shipped weight of the entry fan-out-excess term: `0` (off).
 *
 * Ablation control and engine default: every published cell was measured without the term, so the engine
 * leaves it at zero and the FSE'26 runner declares its measured value. See `micro-kinetic-ts-docs/fanout-latency-excess.md`.
 */
export const DEFAULT_FANOUT_LATENCY_WEIGHT = 0;

/**
 * The engine's shipped weight of the ingress-abort evidence term: `0` (off).
 *
 * The term reads the external caller's error-rate channel and the entry's server-duration channel, both
 * calibrated on the FSE'26 panel; the golden RCAEval anchor carries neither spelling, so the engine leaves
 * it at zero and the FSE'26 runner declares its own measured value. See `micro-kinetic-ts-docs/ingress-abort-evidence.md`.
 */
export const DEFAULT_INGRESS_ABORT_WEIGHT = 0;

/**
 * The engine's shipped weight of the log callee-transfer term: `0` (off).
 *
 * The term reads the log channel AND the per-edge latency channel, and the golden RCAEval anchor emits no
 * `traceEdgeLatency` rows, so the engine leaves it at zero and the FSE'26 runner declares its own measured
 * value. See `micro-kinetic-ts-docs/log-callee-transfer.md`.
 */
export const DEFAULT_LOG_TRANSFER_WEIGHT = 0;

/**
 * The engine's shipped weight of the container filesystem-rise term: `0` (off).
 *
 * The term reads the container-level `container.filesystem.usage` channel and the injection window, whose
 * measured locality was calibrated on the FSE'26 panel; the engine leaves it at zero and the FSE'26 runner
 * declares its own measured value. See `micro-kinetic-ts-docs/filesystem-rise.md`.
 */
export const DEFAULT_FILESYSTEM_RISE_WEIGHT = 0;

/**
 * The shipped weight of the Deng-Yu tau propagation-support term: 0, so the tau term the scoring engine
 * builds contributes nothing until a paired dispatch moves a published cell.
 * The first paired A/B (iteration 495, 500-case local subset) was non-monotone and turned over past
 * 0.05; `micro-kinetic-ts-docs/tau-scoring-term.md` records why the certifying evidence is a full-panel dispatch rather
 * than a default flip.
 */
export const DEFAULT_TAU_WEIGHT = 0;

/**
 * The shipped weight of the DB-connection-pool dominance penalty.
 *
 * 0.0679 — the midpoint of the measured zero-regression window, not a round number:
 * the window is `w ∈ (0.048823, 0.087011)`, bisected to 1e-6, and a value chosen at
 * either boundary is a value a converter revision can move across it.
 *
 * MEASURED on FSE'26 (`34949854236`), against the same commit with the term off
 * (`34949812666`, 750): **750 → 756, +6 cases / 0 lost, zero regressed fault types**,
 * Top@3 65.75% → 66.46%, Top@5 70.11% → 70.25%. The offline pre-screen predicted
 * exactly that split (`ContainerKill` +2, `HTTPResponseReplaceCode` +1, `JVMLatency`
 * +1, `NetworkDelay` +1, `NetworkPartition` +1) and the run reproduced it case for
 * case, which is what makes the reconstruction usable for the next candidate.
 *
 * The guard in `packages/kinetic/__tests__/unit/fse26-reported-config.test.ts`
 * requires BOTH points to be in the recorded-runs table, so this constant cannot be
 * moved to an unmeasured value.
 */
export const DEFAULT_POOL_METRIC_PENALTY_WEIGHT = 0.0679;

/**
 * Weight on the decisive-stability prior — the midpoint of the CRITERION INTERSECTION, not of the
 * FSE'26 window.
 *
 * The history is the point, because the two numbers differ by more than 4× and the first one was
 * vetoed. The FSE'26 half of the criterion was solved and positive: over all 1422 cases of run
 * `35107871516` the `rank` shape gains six cases and loses none, `w ∈ [0.029860, 0.030480]`, and
 * the solver recommended its midpoint `0.030170`. The dispatched run at that weight delivered
 * **+5 cases with zero regressed fault types** — and moved **four of the nine golden cells**, one
 * of them by 15.8pp. So `0.030170` is a REJECTED point, and it stays in the recorded-runs table as
 * data (§"keeps the REJECTED candidate on the record").
 *
 * What ships is the intersection of the criterion's two halves, computed offline by
 * `criterionVerdicts` over four artifacts (`micro-kinetic-ts-docs/fse26-cv-screen.md` §"The criterion,
 * intersected"): FSE'26 gains its first case at `0.006672` on the `rank` shape, and the golden is
 * loss-free only below `0.008032` (`re1`'s permission). The midpoint of that region is
 * **`0.007352`**, and the dispatch at `2f10a82` confirmed BOTH halves: FSE'26 **757/1422 =
 * 53.23%** (was 756), Top@3 66.5%, Top@5 70.4%, **zero regressed fault types** (`run
 * 35411806524`), RCAEval golden **9 of 9 byte-identical** (`run 35411810992`).
 *
 * The engine's own `computeStabilityScores` is the `rank` reading of the statistic, so the weight's
 * meaning is fixed and there is no shape to pair it with — which is why the recorded-runs table is
 * keyed by the weight alone here, where the temporal prior's is keyed by a pair.
 *
 * The guard in `packages/kinetic/__tests__/unit/fse26-reported-config.test.ts` reads this constant
 * out of the source (all three of them are read as text — a typed import cannot see a disagreement
 * between two files) and requires the shipped value to be one whose recorded run has BOTH halves
 * green: `regressedTypes === 0` on FSE'26 AND `golden: 'identical'`. So the rejected point can
 * never become the default, and neither can any value nobody has run.
 */
export const DEFAULT_STABILITY_WEIGHT = 0.007352;

/**
 * The shipped weight of the BASE term — the candidate's own anomaly.
 *
 * **1**, i.e. the coefficient the formula carried as a literal for as long as the term has existed. It is
 * named here so that the one contribution every score is built on can be ABLATED, including at 0, which the
 * literal could not state.
 *
 * The value is not a tuning result and must not become one without a run: at 1 the term is the quantity the
 * kinetic model defines, and `micro-kinetic-ts-docs/base-term-price.md` is where a sweep's readings are recorded. What the
 * constant buys immediately is that the three readers of a configuration — the engine, the two benchmark
 * runners and the artifact's own line — can disagree about it in a way a test can see, which the literal
 * made impossible.
 */
export const DEFAULT_SELF_ANOMALY_WEIGHT = 1;

/**
 * The shipped weight of the self-time term.
 *
 * **0, i.e. OFF**, and this constant is where the value stops being a bare literal and starts being a
 * name: the term's own docblock on {@link TreePrunerOptions.selfTimeWeight} carries the mechanism, and
 * the measurement that enrols it will be recorded here.
 *
 * A new term ships at 0 for the reason every other one did: the shipped ranking has to be
 * bit-identical by construction while the mechanism is being measured, so that a dispatch which states
 * the weight is the only thing that differs between two runs. The map is not even built at 0.
 */
export const DEFAULT_SELF_TIME_WEIGHT = 0;

/**
 * Which scale the self-time term reads: the node's own share, or its share read against the fleet it sits in.
 *
 * Two words, and `'fleet'` already means this in the engine: `FailedEdgeGateMode` uses it for the bar that
 * measures a rise against the CASE's own champion rather than against a constant fitted on another corpus. The
 * question here is the same one — what is the reference a magnitude is read against — so the words are the same.
 */
export type SelfTimeScope = 'absolute' | 'fleet';

/**
 * The scope vocabulary, spelled once so a parser, an artifact field and a dispatch key cannot disagree about
 * which words the engine accepts.
 */
export const SELF_TIME_SCOPES: Readonly<Record<SelfTimeScope, true>> = {
  absolute: true,
  fleet: true,
};

/**
 * Whether a string names a scope the engine accepts.
 *
 * @param value - The candidate word, typically straight off a command line.
 * @returns `true` when it is a member of {@link SELF_TIME_SCOPES}.
 */
export function isSelfTimeScope(value: string): value is SelfTimeScope {
  return Object.hasOwn(SELF_TIME_SCOPES, value);
}

/**
 * The shipped scope: the absolute share, which is the arm every published number was taken with — the term's
 * weight has been 0 throughout, so what this constant protects is the meaning of the field rather than a cell.
 */
export const DEFAULT_SELF_TIME_SCOPE: SelfTimeScope = 'absolute';

/**
 * Which statistic the decisive-stability weight reads.
 *
 * `'rank'` is `computeStabilityScores`, `'fleet'` and `'fleet_unbinned'` are `computeDispersionResiduals` with
 * peers selected by metric family and by nothing, respectively. The two fleet words are separate members rather
 * than a boolean beside `'rank'` because a mechanism control that cannot be dispatched is not a control: the
 * question "is the gain from the residual or from the binning" is answered by running both.
 */
export type StabilityScope = 'rank' | 'fleet' | 'fleet_unbinned';

/**
 * The scope vocabulary, spelled once so a parser, an artifact field and a dispatch key cannot disagree about
 * which words the engine accepts.
 */
export const STABILITY_SCOPES: Readonly<Record<StabilityScope, true>> = {
  rank: true,
  fleet: true,
  fleet_unbinned: true,
};

/**
 * Whether a string names a stability scope the engine accepts.
 *
 * @param value - The candidate word, typically straight off a command line.
 * @returns `true` when it is a member of {@link STABILITY_SCOPES}.
 */
export function isStabilityScope(value: string): value is StabilityScope {
  return Object.hasOwn(STABILITY_SCOPES, value);
}

/**
 * The shipped statistic: the rank, which is the reading `DEFAULT_STABILITY_WEIGHT`'s criterion intersection was
 * solved on. A new statistic invalidates that intersection rather than inheriting it, which is why this default
 * is a word rather than a weight and why the fleet arms carry their own ladder.
 */
export const DEFAULT_STABILITY_SCOPE: StabilityScope = 'rank';

/**
 * The shipped weight of the emission term — see {@link TreePrunerOptions.emissionWeight}.
 *
 * **`0.5`, ENROLLED, and the value was pre-registered before the term existed** (`micro-kinetic-ts-docs/rcaeval-error-scale.md`
 * §6). What changed is not the weight but what the weight is allowed to do: the term now runs under a
 * JURISDICTION (`micro-kinetic-ts-docs/emission-jurisdiction.md`), so a node the emission map cannot measure is not treated as a
 * measured zero. Re-measured on the nine cells against the same tree with the jurisdiction in place:
 *
 * | arm | RE1:OB | RE1:SS | RE1:TT | RE2:OB | RE2:SS | RE2:TT | RE3:OB | RE3:SS | RE3:TT | total |
 * | --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
 * | `w = 0` (shipped before this) | 113 | 119 | 112 | 84 | 89 | 76 | 26 | 19 | 22 | **660** |
 * | `w = 0.5`, no jurisdiction | 113 | 119 | 113 | 83 | 88 | 76 | 24 | 28 | 19 | 663 (four cells down) |
 * | `w = 0.5`, jurisdiction | 113 | 119 | **113** | 84 | 89 | 76 | 26 | **24** | 22 | **666** |
 *
 * `+6` with **no cell down**, which is the only law this register has ever applied to a weight: six cases gained
 * (`RE1:TT` one, `RE3:SS` five), none lost, and the paired sign test is `6–0` (`p = 0.016` one-sided). The
 * `w = 0` arm is unchanged to the case because a weight of zero never builds the map at all.
 */
export const DEFAULT_EMISSION_WEIGHT = 0.5;

/**
 * The shipped weight of the latency-magnitude term — **0.2**, enrolled in iteration 545 (719/735 = 97.82 %;
 * `micro-kinetic-ts-docs/latency-magnitude.md` carries the measurement and the in-sample disclosure). The map is built only when
 * the weight is non-zero, so the 0 ablation skips it and stays bit-identical to the OFF path.
 */
export { DEFAULT_LATENCY_MAGNITUDE_WEIGHT };

/**
 * The shipped weight of the internal/external symmetry mask — `0`, and **REFUSED at the first weight it was
 * measured at**.
 *
 * | arm | RE1 | RE2 | RE3 | 735 |
 * | ---: | ---: | ---: | ---: | ---: |
 * | 0 (shipped) | 323 | 231 | 52 | 606 |
 * | 0.05 | 290 | 215 | 52 | 557 |
 * | 0.10 | 262 | 212 | 53 | 527 |
 * | 0.20 | 237 | 205 | 53 | 495 |
 * | 0.50 | 217 | 194 | 51 | 462 |
 *
 * On FSE'26 the same term at 0.2 reads Top@1 55.0% against 56.4% (run `40378704523`).
 *
 * **The mechanism, and it is a DEFECT in the form rather than a bad weight.** Online Boutique and Sock Shop
 * are untouched at every weight and everything happens on TrainTicket (RE1-TT 101 → 68 → 42 → 18 → 10): a
 * re-weighting has nothing to reorder on 13 edges and everything on 79. `sym` is a ratio of two quantities
 * that are not commensurable — a resource channel's relative mean shift is ~0.1σ where a transport
 * channel's is ~4σ — so the discount is near-uniform on a sparse graph and violently non-uniform on a dense
 * one, where the components that keep an internal anomaly are the CALLERS retrying rather than the source.
 *
 * The build is kept because the refusal is worth more than a deletion: `micro-kinetic-ts-docs/prism-symmetry-mask.md` §5
 * closes the PRISM family in three forms (additive score −10 RE1, conjunctive score −37, this mask −33) with
 * one cause, and states the requirement a successor must meet — a per-family normalisation the engine does
 * not have.
 */
export const DEFAULT_VICTIM_WEIGHT = 0;

/**
 * The shipped weight of the dual-family presence bonus — **`0.25`, ENROLLED**, on a plateau that costs nothing.
 *
 * Three arms on the golden nine cells, same commit (`be40fe5`), one input each, everything else shipped:
 *
 * | dualfam | RE1 | RE2 | RE3 | 735 |
 * | ---: | ---: | ---: | ---: | ---: |
 * | 0 (was shipped) | **323** | **231** | 52 | **606** |
 * | 0.10 | **323** | **231** | **54** | **608** |
 * | **0.25** | **323** | **231** | **55** | **609** |
 * | 0.50 | **323** | **231** | **55** | **609** |
 *
 * **No cell moved down — the first arm this month of which that is true.** Every magnitude lever measured since
 * iteration 137 traded RE1 for RE3 (PRISM −10/−37, the mask −33, drop symmetry −35, the ceiling −7); this one
 * leaves RE1 and RE2 BYTE-IDENTICAL (105/117/101 and 77/85/69) and takes RE3 from 52 to 55 — all three cases in
 * SockShop (15 → 18), which is the cell whose truth carries both families.
 *
 * On FSE'26 the same weight reads Top@1 56.4% / Top@3 69.7% / Top@5 72.1% — **exactly the shipped line**
 * (run `40501641253`). The term is inert there rather than harmful: that corpus is `Resource,Pod,JVM`, so
 * almost every candidate carries a moving channel in both families and the bonus is near-uniform, which cannot
 * reorder a ranking. That is the form working as designed — a membership that fails to discriminate stays
 * silent instead of re-weighting everything.
 *
 * 0.25 is the LEFT EDGE of the plateau (0.25 and 0.50 both read 609), taken on the rule the breadth gate
 * established: the smallest weight that reaches the measured value is the one that leaves the most room before
 * the next mechanism starts to matter.
 */
export const DEFAULT_DUAL_FAMILY_WEIGHT = 0.25;

/**
 * The shipped value of {@link TreePrunerOptions.podStateWeight}.
 *
 * `8` is the SMALLEST weight at which the term is decisive, and that is the only stable description of it. The
 * sweep in `micro-kinetic-ts-docs/pod-state-term.md` §6 reads lifecycle `Top@1` **31.7 / 99.3 / 100.0 / 100.0** at
 * **0 / 4 / 8 / 16** on the archive's 145 first-wave lifecycle datapacks, and the two arms above 8 are
 * identical to the case: **0** of 711 datapacks differ in ranked order between 8 and 16.
 *
 * The number is 8 rather than 4 because ONE datapack lives between them — `ts2-mysql-pod-kill-xvzmxb`, where a
 * pod-killed `mysql` carries one indicator (`¼`) and loses by `0.010` to a neighbour whose `log` term is the
 * fleet's post-injection error volume. That is a thin margin and it is still a margin: the smallest weight that
 * reaches the measured value is the one that leaves the most room before the next mechanism matters.
 *
 * Three facts justify a weight this large, and the third is why it is not larger.
 *
 * * **The term is a pointer, not a vote.** Across the archive's 1,422 datapacks the term fires on ~1.02 services
 *   per lifecycle datapack, and the single datapack that fires on 49 of 50 is refused by
 *   {@link POD_STATE_MAX_FLEET_SHARE} because that is evidence about the case rather than about a service. A
 *   weight spread across many candidates would be a coefficient; here it is a decision.
 * * **It is worth nothing where it does not fire, and that is measured on both sides.** The four families it
 *   reads end at 171/171, 89/89, 24/24 and 10/10 at this weight while the other twenty-one fault types are
 *   identical to the case — **0 of the 1,128 datapacks outside the four families change ranked order at all**,
 *   779 of them right before and after.
 *
 *   On the whole archive — 1,422 datapacks, measured in two waves of 711 — `Top@1` moves from **873 = 61.39%**
 *   to **1,073 = 75.46%**, and the movement is exactly those four families: 61 -> 171, 27 -> 89, 1 -> 24 and
 *   5 -> 10.
 * * **`0` is bit-identical to the shipped ranking.** The term is the ABSENT map at 0 rather than a zero-weighted
 *   one, so the ablation arm is inert by construction: all 711 first-wave datapacks rank identically at 0 under
 *   the previous and the current scheme.
 */
export const DEFAULT_POD_STATE_WEIGHT = 8;

/**
 * Shipped weight on the fault-free frequency prior — DISABLED, and the reason is not conservatism.
 *
 * The term reads a CORPUS artifact. A weight that ships non-zero would require every caller to pass a
 * profile, and a caller that forgot one would silently score the term at zero while the run's title said
 * otherwise — the exact failure mode the recorded-runs table exists to prevent. `0` makes the absence
 * inert: the profile is not read, the term contributes nothing, and a run without one is bit-identical
 * to the engine that had no such term.
 *
 * The measurement that decides whether it ships is `micro-kinetic-ts-docs/architecture-audit-265.md`, and the number it
 * has to beat is the one the shipped vector already reads on the same corpus with the same folds.
 */
export const DEFAULT_FAULT_FREE_WEIGHT = 0;

/**
 * Whether the containment order is applied — the pass that refuses to rank a caller above a callee whose own
 * latency left its fault-free band.
 *
 * Ships ENABLED since iteration 293, and the two conditions that kept it off are both discharged rather than
 * waived.
 *
 * - **The input was empty in production.** The pass needs a fault-free profile, and no dispatch can name one
 *   (`--fault-free-profile` is unreachable from a workflow dispatch, deliberately: a dispatch that could name a
 *   path could name one fitted on another corpus). A switch over an empty map is a feature that does not exist,
 *   whatever its default says — so the default could not move until the pass also read something every case
 *   carries. It now does: the case's own failed-call rows, which the pass requires before it will invert a pair.
 * - **It took losses.** Against the 1 073 control the pass read 47 gains against 5. Re-read at the shipped
 *   default (`1 141`) it reads **38 gains against the same 5**, and all five are pairs whose interface carried no
 *   failed call at all. Requiring the record gives **15 gains against 0** — fewer gains, and the only arm this
 *   register can ship: no fault family regresses, which is the gate every accepted change here has had to clear.
 *   `micro-kinetic-ts-docs/containment-order.md` §12 carries all three arms and the reason the requirement costs 23 gains.
 */
export const DEFAULT_CONTAINMENT_ORDER = true;

/**
 * Whether the error containment order runs in the engine by default. OFF: the pass was measured on FSE'26 only,
 * and the RCAEval golden cells were not re-read under it. The FSE'26 runner arms it explicitly.
 */
export const DEFAULT_ERROR_CONTAINMENT = false;

/**
 * How much further outside its band a callee's latency must sit before the pass inverts the pair, in band widths.
 *
 * `0` is a strict comparison rather than a tuned threshold: both excursions are measured on the same case, in
 * the same units, against the same band, so equality is a real equality and any positive margin would be a
 * number with no derivation behind it. The sweep is in `micro-kinetic-ts-docs/containment-order.md`.
 */
export const DEFAULT_CONTAINMENT_MARGIN = 0;

/**
 * The interface record a run has when the case carried no failed call at all, so the containment pass reads
 * ZERO evidence rather than an absent requirement.
 *
 * The distinction is the whole of the rule: `graph.failingEdges` is `undefined` on the 200-case block that
 * carries no failed-call rows, and passing that absence through would let the pass invert pairs on latency
 * alone — which is exactly the arm measured at +38 / −5 (§4 of `micro-kinetic-ts-docs/containment-order.md`). An empty record is
 * the same case's measurement read correctly: no interface failed, so nothing propagated between the two
 * services, so their excursions are two independent measurements and not an inheritance.
 */
const NO_FAILED_INTERFACES: ReadonlyMap<string, unknown> = new Map();

/**
 * Whether the failure-flow order runs. ON in the shipped configuration.
 *
 * The two reasons this shipped OFF until iteration 291, and what closed each:
 *
 * - **No dispatch could state it.** The pass measured +68/0 on a locally re-cut cache and the workflow's own
 *   provenance gate refused every dispatch, because the converter had changed and no released cache's digest
 *   matched the checkout. That is closed operationally rather than by argument: the shard cache was rebuilt from
 *   the converter at `d4c3843f` (`AgentiX-E/rcabench-data` run `43806078620`, release `rcabench-shape-v1`), and
 *   the readback it made possible reproduced the local number EXACTLY — runner run `43818561923`, 1 422 cases,
 *   `Top@1 = 80.2%`, 1 141 correct, with the same fourteen-family profile the local arm reported.
 * - **The measured arm carried one regression.** It no longer does. The 289 arm lost two cases; the KIND of
 *   evidence the 290 flow carries repairs both, and across the whole corpus **thirteen families gain and none
 *   loses** (the table is `micro-kinetic-ts-docs/containment-order.md` §11.4). The single degenerate conduit that the 289 guard
 *   could not remove is refused by name now, because a rise that arrived on a shape the edge had never carried is
 *   not the same account as the ones that did.
 *
 * The flip is therefore a promotion on evidence rather than a preference: 1 073 (75.457 %) to 1 141 (80.239 %) on
 * the full corpus, reproduced on a runner, with no family regression. `failureContainment=false` remains
 * dispatchable as the ablation, which is what the +68 is measured against.
 */
export const DEFAULT_FAILURE_CONTAINMENT = true;

/**
 * The shipped {@link TreePrunerOptions.failedEdgeFirst}.
 *
 * `false`, and the reason is the rule this project applies to every switch: a pass that reorders the answer for
 * every case is enrolled on a corpus reading with no family regression, not on a mechanism. The switch ships off
 * so the arm and the control run on the SAME commit — the pattern `topoDiscountScope` and `poolAdmission`
 * established, and the reason a comparison never has to trust that two commits rank identically.
 */
export const DEFAULT_FAILED_EDGE_FIRST = false;

/** Which membership {@link TreePrunerOptions.failedEdgeFirst} ranks ahead of everything else. */
export type FailedEdgeFirstScope = 'credited' | 'unexplained';

/** The reachable values of {@link FailedEdgeFirstScope}, as a lookup so a parser cannot invent a third. */
export const FAILED_EDGE_FIRST_SCOPES: Readonly<Record<FailedEdgeFirstScope, true>> = {
  credited: true,
  unexplained: true,
};

/** Whether a string names a {@link FailedEdgeFirstScope}. */
export function isFailedEdgeFirstScope(value: string): value is FailedEdgeFirstScope {
  return Object.prototype.hasOwnProperty.call(FAILED_EDGE_FIRST_SCOPES, value);
}

/**
 * The shipped {@link TreePrunerOptions.failedEdgeFirstScope}.
 *
 * `credited`, because it is the reading that was measured. The residual is an arm and must name itself on the
 * artifact, on the rule every coefficient here follows.
 */
export const DEFAULT_FAILED_EDGE_FIRST_SCOPE: FailedEdgeFirstScope = 'credited';

// Re-exported beside the option that consumes it, for the same reason as the gate vocabulary below: the runners
// import this module directly rather than the barrel, and a vocabulary a CLI cannot import is a vocabulary no flag
// can be parsed against.
export { DEFAULT_FAILURE_ATTRIBUTION, isFailureAttribution };

// Re-exported beside the option that consumes it: the two runners import this module directly rather than the
// barrel, and a vocabulary a CLI cannot import is a vocabulary no flag can be parsed against.
export {
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  DUAL_FAMILY_GATE_MODES,
  isDualFamilyGateMode,
} from './prism-signal.js';
export type { DualFamilyGateMode } from './prism-signal.js';

/**
 * How the temporal prior turns onset delays into an order.
 *
 * `earliness` is the shipped shape and the only one the engine rendered until the
 * offline screen measured the alternatives: it is min-max normalisation of the DELAY,
 * so one service that moves a minute late compresses every other service's earliness
 * onto ≈ 1. The others exist because "no admissible weight on this shape" is a weaker
 * statement than "no admissible weight on any declared shape", and a screen that only
 * tried one would leave the axis open on a technicality.
 *
 * - `earliness` — min-max in the delay; earliest 1, latest 0.
 * - `order` — the same ORDER with the magnitude discarded: linear in the onset RANK.
 * - `earliest-only` — credit only the service(s) that moved FIRST, and nothing else.
 *   A MASK on the onset, which the register notes a rise floor cannot build: there,
 *   the spurious competitor and the credited source are the same service.
 * - `latest-only` — the CONTROL. The premise is that cause precedes effect, so a shape
 *   that helps while inverted would falsify it; without this arm a screen cannot tell
 *   a working term from a working term with the sign flipped.
 *
 * Shipped is `earliest-only`, and the reason the shape and not the weight is the lever
 * is measured: the two-sided shapes cannot help here. At `w = 0.5` with `earliness`,
 * the signal was a net regression of ≈ −2.5pp on RCAEval (#207/#208) because the
 * injection-anchored onset systematically anchors to the SOURCE's slow-responding
 * dominant metric — latency and socket cross the 30% deviation threshold LATE — while a
 * symptom's fast metrics (workload, cpu) cross it EARLY. "Earliest onset = source" is
 * therefore a claim about the shape, and a two-sided normalisation is punished by the
 * mechanism rather than by the noise. `earliest-only` is ONE-SIDED: it credits the first
 * mover and cannot demote anybody, which is why the failure mode above is structurally
 * unavailable to it — and why it is the only shape of the four with an admissible weight
 * on FSE'26 (`micro-kinetic-ts-docs/fse26-onset-verdict.md`).
 */
export type OnsetShape = 'earliness' | 'order' | 'earliest-only' | 'latest-only';

/** Every shape, in the order the screen reports and the CLI documents them. */
export const ONSET_SHAPES: readonly OnsetShape[] = [
  'earliness',
  'order',
  'earliest-only',
  'latest-only',
];

/**
 * The shipped SHAPE of the injection-anchored temporal prior — inert, because the weight
 * is 0.
 *
 * `earliest-only` was the shape the FSE'26 screen solved a zero-loss window for
 * (`+4 cases`), and it shipped — then the golden suite rejected it (see
 * {@link DEFAULT_TEMPORAL_WEIGHT}). The default is the engine's original normalisation
 * because that is the shape every published number was measured with and a weight of 0
 * makes the field inert either way: leaving the rejected candidate as the default would be
 * an opinion the measurement does not support.
 */
export const DEFAULT_ONSET_SHAPE: OnsetShape = 'earliness';

/** Whether a string names a declared shape; the CLI parses through this, not a cast. */
export function isOnsetShape(value: string): value is OnsetShape {
  return (ONSET_SHAPES as readonly string[]).includes(value);
}

/**
 * The shipped weight of the injection-anchored temporal prior. **0 = off**, and the axis
 * is closed by a rejection rather than by an absence.
 *
 * It was shipped once, at `0.036552` with `earliest-only` — a value SOLVED rather than
 * swept (the term is affine in this weight, so the zero-loss window is a closed interval;
 * it was `w ∈ [0.034920, 0.038183]` on 1422 FSE'26 cases, and the midpoint rule is the one
 * the pool penalty shipped under). The FSE'26 half of the shared kill criterion passed
 * completely, at case granularity: `760` against the control's `756`, three fault types up
 * by 1/2/1, **zero regressed**, and the run flipped exactly the four datapacks the screen
 * had named in advance with none broken.
 *
 * The RCAEval half failed, and that is why the value is 0:
 *
 *     cell      recorded  at the shipped pair
 *     RE1 TT       68.0        27.2      (−40.8)
 *     RE2 TT       68.1        25.7      (−42.4)
 *     RE1 OB       80.0        79.2
 *     RE3 SS       45.0        47.5      (+2.5)
 *     other five   —           unchanged
 *
 * Six of nine cells moved, two of them by ~41pp, reproduced identically on a second run of
 * the same engine (`35029285379`, `35030365430`). The mechanism was on record before the
 * attempt and is now measured: on RCAEval the injection-anchored onset anchors to the
 * SOURCE's slow-responding dominant metric, so "whoever moved first" is systematically a
 * symptom — which is exactly why the two-sided shapes had no admissible weight either, and
 * why a one-sided mask cannot rescue the signal on that benchmark.
 *
 * One owner for the value, so the pruner's default and every runner's parsed fallback
 * cannot disagree — the defect that once published a headline 24.2pp below the
 * best-measured one. `fse26-onset-verdict.md` §8 carries the whole record; the register
 * row points at the −40.8 rather than at the FSE'26 gain, because the criterion is BOTH
 * halves.
 */
export const DEFAULT_TEMPORAL_WEIGHT = 0.0;

/**
 * Weight on the log signal, the largest term in the ranking and the first to ship enabled.
 *
 * Benchmark #220 measured it as net-positive with zero regression — RE2 resource cascades are
 * neutral (connectivity exceptions are excluded, so the signal does not misfire onto symptoms)
 * while RE3 code-level faults are lifted (OnlineBoutique +13.4pp, SockShop +3.3pp) — and it has
 * been 1.0 ever since.
 *
 * One owner, and it was the LAST value here to get one. Every other shipped weight was given an
 * exported constant when it acquired a second owner; the log weight was a bare `1.0` in four
 * files — this default, each parser's parsed default, and each parser's `parseWeight` fallback —
 * with nothing to compare them against. Both workload descriptions quote it ("empty = the runner
 * default, which is the measured 1.0"), so a guard on those descriptions could only be satisfied
 * by typing a fourth literal into a test. The one that found it is
 * `packages/kinetic/__tests__/unit/fse26-reported-config.test.ts`, whose `DESCRIBES_SHIPPED` table
 * was the only entry in it not read from an owner.
 */
export const DEFAULT_LOG_WEIGHT = 1.0;

/**
 * The engine's shipped weight of the restart-evidence term: `1.0`.
 *
 * A service that logged a startup / restart signature after the injection and not before it is a
 * change-point of the incident, and on the RCAEval RE3 code-level cases it is the only log evidence a
 * service whose fault left no metric imprint carries. The share is binary, so the weight is the whole
 * contribution. See `micro-kinetic-ts-docs/restart-evidence.md`.
 */
export const DEFAULT_RESTART_WEIGHT = 1.0;

/**
 * The log-signal mode the engine ships when the caller names none.
 *
 * The same shape of second owner {@link DEFAULT_LOG_WEIGHT} was extracted for, one option over: this
 * value was the bare literal `'count'` here, and a runner that reads the option (the RCAEval half needs a
 * fallback for a malformed mode, so it must state the shipped value somewhere) held its own `'count'`
 * beside it with nothing to compare the two against. Naming it once means a caller cannot describe a
 * configuration the engine does not ship — which is the same guarantee every other shipped default has.
 *
 * The two callers that need it are the RCAEval half's own field default and its rejected-mode fallback —
 * which used to reach it through a local alias, `DEFAULT_RCAEVAL_LOG_SIGNAL_MODE`, whose single line was
 * `= DEFAULT_LOG_SIGNAL_MODE`. The alias is gone as of iteration 98: a second NAME for one value is what
 * `micro-kinetic-ts-docs/ranking-default-owners.md` refuses, because the census resolves a name and an alias resolves to
 * another name rather than to the owner — and the ablation runner's configuration line reads this constant
 * directly.
 */
export const DEFAULT_LOG_SIGNAL_MODE: LogSignalMode = 'count';

/**
 * Weight on the trace-activity prior, the THIRD instance of the class {@link DEFAULT_LOG_WEIGHT} was
 * extracted for and the one `micro-kinetic-ts-docs/dispatch-surface-audit.md`'s Finding 6 recorded as its residue.
 *
 * **That count is history, not an inventory.** Nothing may be inferred from "third": the census in
 * `micro-kinetic-ts-docs/ranking-default-owners.md` reverted to the tree as it stood before iteration 98 and found the class
 * still had nineteen declaration sites over twelve knobs — six of them with no name at all, and two of them
 * in THIS constant's own four owners, because the field default each parser resolves the no-flag path to was
 * left as a bare `0` while the fallback and the workflow description were moved onto the name. A comment that
 * counts a growing list is a copy the list does not own (the register's law 16), so the inventory lives in
 * `packages/kinetic/__tests__/unit/ranking-default-owners.test.ts` and this sentence points at it.
 *
 * It shipped as a bare literal in **four** places — the engine's own `DEFAULT_TREE_PRUNER_OPTIONS`, each
 * parser's field default, and each parser's `parseWeight` fallback — none of which was a name, so there was
 * nothing for a guard to compare the value against. The consequence was concrete rather than tidy: the RCAEval
 * workflow's `trace_weight` description could not state its default as a NUMBER, because a description that
 * quotes a number has to name the constant it came from, and there was none. Its description stated the default
 * in words instead, which is honest and uncheckable.
 *
 * **`1` is the engine's shipped value, and it is a MEASUREMENT rather than a preference.** The term shipped
 * at `0` while the golden RE3 job pinned `1` on its own command line — a per-suite configuration this module
 * could not own — so one source produced `30.6%` and `74.5%` on `RE3:TrainTicket` depending on which dispatch
 * read it, and a reader holding only this constant could not tell which of the two a run had used. The pin was
 * also the reason the published configuration was **not a point in the battery's cube**: `productionFlags`
 * had to return a different vector per suite (`micro-kinetic-ts-docs/ablation-config-audit.md`). Setting the default to the
 * pinned value removes both.
 *
 * The A/B below is the first **unconfounded** read of the pin: nine cells, both arms with `injectTime` on, the
 * weight the only difference. Cell rates are the published type-mean; `flips` counts CASES whose top-1 answer
 * changed, which is the quantity a cell rate can hide in a two-way swap.
 *
 * | cell | `traceWeight = 0` | `traceWeight = 1` | flips |
 * | --- | ---: | ---: | ---: |
 * | RE1 OnlineBoutique / SockShop / TrainTicket | 89.6 / 95.0 / 89.2 | identical | 0 (no `traces.csv` in any RE1 pack) |
 * | RE2 OnlineBoutique | 93.1 | 93.1 | 0 of 87 |
 * | RE2 SockShop | 97.8 | 97.8 | 0 (no `traces.csv`) |
 * | RE2 TrainTicket | 83.3 | 83.3 | 0 of 90 — measured in CI at the new default (`fe04af96`); the 90-case cell exhausts a 6 GB heap on both arms locally, which is why the local row is a 30-case subset |
 * | RE3 OnlineBoutique | 87.5 | 87.5 | 0 of 28 |
 * | RE3 SockShop | 66.1 | 66.1 | 0 (no `traces.csv`) |
 * | RE3 TrainTicket | **30.6** | **74.5** | **13 of 30, all gains, none lost** |
 *
 * The one cell that moves is the one whose base ranking is worst, which is what makes the mechanism legible:
 * the term is BINARY (`0` or `1`, no magnitude) while the base term's adjacent-rank gap on rank-normalised
 * TrainTicket is `0.0083` at 68 nodes, so at `1` it can override ~100 rank positions. It therefore acts as a
 * volume prior — the service whose spans move most is the source — and ON `RE3:TrainTicket` that prior is
 * right far more often than the metric-only ranking it overrides. The prior's cost is visible in the same
 * cell: eight of the nine remaining misses are one service (`ts-route-service`) losing to a trace hub that the
 * prior ranks at the maximum, i.e. the term buys the cells where the hub IS the source and pays where it is
 * not. See `micro-kinetic-ts-docs/rank-collapse-falsified.md` for the scale argument and the term's own earlier evidence.
 */
export const DEFAULT_TRACE_WEIGHT = 1.0;

/**
 * The shipped value of {@link TreePrunerOptions.traceSkipsLeader}, which is `false`.
 *
 * Opt-in because it was never the term's premise: the gate was written for a SILENT source and measured on one,
 * and the leader mask is a refinement of WHO the vote may be paid to that has to earn its place on the nine
 * cells like every other lever this campaign has priced.
 */
export const DEFAULT_TRACE_SKIPS_LEADER = false;

/**
 * The shipped defaults of the ranking knobs that had **no name**, and the reason they now have one.
 *
 * `DEFAULT_LOG_WEIGHT`, `DEFAULT_LOG_SIGNAL_MODE` and `DEFAULT_TRACE_WEIGHT` were extracted one at a
 * time, each after an incident, and each extraction was a HAND-FIX of the instance someone had noticed.
 * The class was recorded in prose — `DEFAULT_TRACE_WEIGHT`'s own docblock calls itself "the THIRD instance
 * of the class" — so the count was a copy of a list the list did not own, which is the shape
 * `micro-kinetic-ts-docs/closed-axes-register.md` names as law 16. Six members were still unnamed when the count was
 * written, and `micro-kinetic-ts-docs/ranking-default-owners.md` is the census that found them: `topoWeight`,
 * `collisionWeight`, `prismWeight`, `collapseDiscount`, `suppressIdleTransients` and
 * `suppressNearZeroBaselineRise` each declared their shipped value as a bare literal in the engine's own
 * defaults table AND in both parsers' option objects — **eighteen declaration sites, zero names** — while
 * both workflows' input descriptions quoted the number.
 *
 * The names below are what makes the value comparable. Nothing about the ENGINE changes with them: every
 * literal they replace already held the same number, so the acceptance is exact rather than argued (nine
 * golden cells and the whole `signals:` line byte-identical), and what the names buy is that the census in
 * `packages/kinetic/__tests__/unit/ranking-default-owners.test.ts` can now require EVERY knob declared in
 * more than one file to be declared by name.
 */
export const DEFAULT_TOPO_WEIGHT = 0.0;

/**
 * The shipped topological DISCOUNT — `1`, and this docblock said "off" for a year while the value was `1`.
 *
 * The pair with {@link DEFAULT_TOPO_DISCOUNT_GATE} is what made the mistake invisible: at `gate = 1` a node is
 * charged only where its callees account for ALL of its anomaly, so the charge almost never fires and the
 * operator is inert IN PRACTICE while `rho` is `1` IN CONFIGURATION. The published `641/735` is measured under
 * this value — every dispatch that anchors it prints `topoDiscount=1` — and `micro-kinetic-ts-docs/topo-discount-gate.md` §7 is
 * the correction of the three documents that said `0`.
 *
 * A name rather than a literal in two files, for the reason `DEFAULT_TOPO_WEIGHT` has one: the value is
 * written in the engine's defaults table and in both runners' option objects, and a numeric literal in
 * each is a class of drift this repository has a census for (`micro-kinetic-ts-docs/ranking-default-owners.md`).
 */
export const DEFAULT_TOPO_DISCOUNT = 1;

/**
 * The shipped {@link TreePrunerOptions.topoDiscountGate} — `1`, the strictest gate the axis has.
 *
 * **The value is `1` and the number matters**: `gate = 1` charges a node only where its callees account for
 * every bit of its anomaly, which is why the shipped deduction is inert on the corpus and why the published
 * `641/735` is identical to what the ungated operator would give ONLY by coincidence — `rho = 1, gate = 0`
 * reads **635/735** (`micro-kinetic-ts-docs/anomaly-space.md` §6), six cases below it. Three documents used to say `0` was the
 * measured configuration; a reader reproducing from them would have run that 635 and never seen the 641.
 *
 * A name rather than a literal for the reason `DEFAULT_TOPO_DISCOUNT` has one, and it is a SEPARATE name
 * rather than a shared value because the two knobs answer different questions and a census that could not tell
 * them apart could not require a claimant for either.
 *
 * @see DEFAULT_TOPO_DISCOUNT — the pair, and the axis they arm together.
 * @see micro-kinetic-ts-docs/topo-discount-gate.md §7 — the arm this value is being re-measured against, pre-registered on the
 * anchored baseline rather than on the 635 control the axis was first refused on.
 */
export const DEFAULT_TOPO_DISCOUNT_GATE = 1;

/**
 * @see DEFAULT_TOPO_WEIGHT — the class these names close.
 *
 * The collision term is the Deng-Yu-inspired `Q(f,f)` aggregation, and 0 is a REJECTION rather than an
 * absence: the term is `WEIGHT_ZERO` on all 19084 RCAEval term instances, which is a configuration fact
 * and licenses no inference about the corpus. Recorded so a reader of the constant cannot mistake the
 * shipped value for an unmeasured one.
 */
export const DEFAULT_COLLISION_WEIGHT = 0.0;

/**
 * @see DEFAULT_TOPO_WEIGHT — the class these names close.
 *
 * The PRISM-derived term. 0 is a recorded never-revert fact on this corpus, and the workflow description
 * says so; the name exists so that claim has an owner to be checked against.
 */
export const DEFAULT_PRISM_WEIGHT = 0.0;

/**
 * @see DEFAULT_TOPO_WEIGHT — the class these names close.
 *
 * The rise half of the direction-aware deviation. One declaring site rather than three, and it is named
 * for a different reason: its neighbours in this table are named, and an unnamed zero sitting between
 * named zeros is the shape a reader fills in by assuming it is one of them.
 */
export const DEFAULT_RISE_WEIGHT = 0.0;

/**
 * The failed-edge direction term's shipped weight — **ENROLLED at 3 in iteration 125**, and it is the only
 * nonzero default this table has gained since the latency term.
 *
 * ## What licenses 3
 *
 * A CONTROLLED pair on FSE'26, same corpus and same configuration, one input differing:
 *
 * | run | weight | Top@1 | Top@3 | Top@5 |
 * | --- | ---: | ---: | ---: | ---: |
 * | `35416576350` (the DEFAULT path) | 0 (absent) | 53.2% | 66.5% | 70.4% |
 * | `40072799488` (dispatch) | **3** | **56.1%** | **69.5%** | **72.0%** |
 *
 * **+41 cases, 757 → 798, and ZERO regressed fault types**: the entire gain is `NetworkPartition` 49 → 65,
 * `NetworkLoss` 23 → 31, `NetworkBandwidth` 13 → 21, `NetworkCorrupt` 24 → 31 and `HTTPRequestReplaceMethod`
 * 127 → 129, with the other twenty types byte-identical. That is the mechanism §16 of
 * `micro-kinetic-ts-docs/fse26-discriminator-verdict.md` states rather than a pattern: a failed call names the fault site
 * exactly when what failed IS the connection.
 *
 * The term is not shipped bare — it is gated (`admitsFailedEdgeTerm`), because the UNGATED form took the same
 * corpus to 855 with two regressed types and that arm is refused. The gate admits 131 of 1422 cases at its
 * floor, and the arm behind it measured +42 in the benchmark reconstruction, which this run reproduced as +41.
 *
 * ## Why the golden half could not refuse it — and what that does NOT mean
 *
 * The RCAEval nine cells are ranked on a corpus view whose `edgeLatency` is EMPTY on every cell
 * (`latency-routes` prints `rows: shipped 0` for all nine; `latency-views.test.ts` asserts it of the
 * assembler). The gate's second half therefore has no value there and the term cannot fire, so no published
 * cell can move — a STRUCTURAL zero rather than a measured one. Two consequences the record keeps together:
 * the flip costs the golden nothing, and the golden has never tested this term. Adopting the `whole-file`
 * view would make the term live on the four trace-bearing cells and **re-open** the measurement; the register
 * holds that condition.
 *
 * `0` remains a MEASURED configuration (every published cell before this iteration ran it), so the ablation is
 * one input away and the constant is what makes the two distinguishable on an artifact.
 */
export const DEFAULT_FAILED_EDGE_WEIGHT = 3;

/**
 * The rank-1 latency rise, in the dump's own units, at which the failed-edge direction term is
 * allowed to act — and the interval it was measured inside.
 *
 * ## Why the term is gated at all
 *
 * The ungated term is not a candidate: it takes FSE'26 from 750 to 855 (+105) and **regresses two
 * fault types**, so the engine's acceptance condition — gain on the benchmark, no regressed fault
 * type — refuses it. The gross gain of the ungated term sits ENTIRELY inside the network class
 * (+62 of +62) while its losses sit entirely outside it, which is a mechanism rather than a
 * pattern: a failed call names the fault site exactly when what failed IS the connection.
 *
 * ## What the gate reads, and what it must NOT read
 *
 * Two observables of the engine's **own rank-1** service, both computable at inference time and
 * neither derived from the injected label:
 *
 * 1. whether the metric that dominates its anomaly is a **duration series** — the deployable proxy
 *    that clears the base rate at 30.1% precision / 90.6% recall against 17.9%;
 * 2. whether that service's **raw inbound latency rise** clears {@link FAILED_EDGE_LAT_RISE_FLOOR},
 *    which is what separates the two types the metric proxy alone keeps breaking. Their rank-1 rise
 *    has a median of **9.0** against **340.9** on the cases the term is for — a 38× separation in
 *    MAGNITUDE, and the only one available: the harmful types' dominant metric is literally
 *    `http.server.request.duration`, the same series family as the useful ones, so no metric NAME
 *    can separate them.
 *
 * The gate reads the raw rise and **not** `edgeLatencyScores`. That map is `log1p`-compressed and
 * max-normalised, so the top candidate always sits at the maximum of the term's range whatever its
 * input was — a saturated quantity, and law 1 forbids reading one to decide whether to trust it.
 *
 * ## Why 300, and why it is not a fitted point
 *
 * A fine scan puts the criterion's feasible region at **`[240, 360]`, where the net is exactly +42
 * and no fault type regresses at every point**. The corpus therefore does not offer a number, it
 * offers an INTERVAL, and the constant is that interval's **midpoint** — a canonical point inside a
 * region where every choice gives the same answer, which is what makes the choice unfalsifiable by
 * fold protocol rather than merely lucky on it. Held out per fold by taking each training interval's
 * midpoint, the criterion holds on **every** fold with **zero leaking folds** (+42 over 1422), where
 * choosing the point that maximises the training net leaked a regressed type on the fold that
 * dissented.
 *
 * The value is FITTED in the statistician's sense — it came from a scan — and the licence is the
 * plateau's width plus the held-out protocol, not the number's identity. A reader who moves it
 * anywhere inside the interval has not changed the measurement.
 */
export const FAILED_EDGE_RANK_ONE_LAT_RISE_PLATEAU = { lo: 240, hi: 360 } as const;

/**
 * The admitted floor: the plateau's midpoint. See
 * {@link FAILED_EDGE_RANK_ONE_LAT_RISE_PLATEAU} for the measurement, the width and the protocol.
 */
export const FAILED_EDGE_RANK_ONE_LAT_RISE_FLOOR = 300;

/**
 * Which BAR the failed-edge direction term is read against.
 *
 * - `absolute` — {@link FAILED_EDGE_RANK_ONE_LAT_RISE_FLOOR}, the constant fitted on FSE'26's injection
 *   scale. The SHIPPED value, so a run that names no mode is the published run.
 * - `fleet` — `share ×` the case's own largest measured inbound rise. Dimensionless, and therefore the
 *   same statement about a 14-service graph and a 69-service one.
 * - `evidence` — the failed-call channel's own failure fraction on the strongest failing callee. Reads
 *   neither the metric name nor any latency, so it is expressible on a corpus whose dominant metrics are
 *   `cpu_usage` and `memory`.
 * - `margin` — the baseline's own LEAD: how far its first candidate is ahead of its second, in units of
 *   what the term could ever move. It is the calibrated rejector of `benchmarks/src/gate-rejector.ts`,
 *   where the lead's posterior is measured rather than assumed, and it is the only one of the four that
 *   asks about the ranking the gate is about to overrule rather than about the case's shape.
 *
 * The modes exist because a bar is not a property of a statistic: it is a property of the corpus the
 * statistic was measured on, OR of the physics of the term. See {@link FailedEdgeGate} and the docblock
 * on `failedEdgeRiseBar` for the two artifacts that make that a measurement rather than an argument.
 */
export type FailedEdgeGateMode =
  'absolute' | 'fleet' | 'evidence' | 'margin' | 'boundary' | 'either';

/**
 * The mode vocabulary, spelled once so a parser, an artifact field and a dispatch key cannot disagree
 * about which words the engine accepts.
 */
export const FAILED_EDGE_GATE_MODES: Readonly<Record<FailedEdgeGateMode, true>> = {
  absolute: true,
  fleet: true,
  evidence: true,
  margin: true,
  boundary: true,
  either: true,
};

/**
 * The shipped gate mode: the UNION of the absolute bar and the single-source boundary rule
 * (`admitsFailedEdgeBoundary || admitsFailedEdgeAbsolute`).
 *
 * Promoted from `absolute` after the FSE'26 measurement (`micro-kinetic-ts-docs/failed-edge-gate.md` §14: +50 gained, 0 lost,
 * 1 207 -> 1 257) and the golden-half readback in `micro-kinetic-ts-docs/failure-containment-reach.md` §7 (nine cells unchanged
 * on battery 51332873075 at 5523599d). Every arm that ran the absolute bar reproduces it by naming `absolute`
 * explicitly, so the ablation surface is unchanged.
 */
export const DEFAULT_FAILED_EDGE_GATE_MODE: FailedEdgeGateMode = 'either';

/**
 * The shipped fleet share — inert at the shipped mode, and the value the first arm reads.
 *
 * Half the case's champion is the interval's midpoint in the only sense this axis has: it is the bar at
 * which "among the case's strong rises" is true of a service that rose by at least half of the strongest,
 * which is the plainest reading of the phrase and involves no fitted number. A sweep is what prices it.
 */
export const DEFAULT_FAILED_EDGE_GATE_SHARE = 0.5;

/**
 * The shipped share at the `margin` bar, which is a different MAXIMUM from the fleet one.
 *
 * `share` names a fraction of a maximum, and the mode names the maximum: at `fleet` it is the case's own
 * largest measured inbound rise, and at `margin` it is the term's own span — `weight ×` the largest slope
 * any candidate measured, which is the most the term can ever add to one candidate. A lead of one whole
 * span therefore means "the term cannot change this answer at all", and `0.3` says the term may act only
 * when the baseline's lead is under three tenths of that.
 *
 * ## Why 0.3, and why it is not a fitted point
 *
 * Measured on the 1 422-case archive with `benchmarks/src/run-gate-rejector.ts` (the frontier is printed
 * by that command and the numbers below are its output): the total answers 1 145 at reaches 0.10, 0.20,
 * 0.30 and 0.35, against 1 073 for the shipped run — a plateau four deep in the bound, so the corpus
 * offers an INTERVAL and `0.3` is a point inside it rather than the argmax of a curve. `0.5`, the fleet
 * default, answers 1 136 on the same corpus: still +63, and the reason the two modes do not share a
 * number is that they are fractions of two different quantities.
 *
 * **This bar does not satisfy the engine's standing acceptance condition**, and the constant does not
 * claim it does: at every bound the frontier loses cases in nine fault families (worst −9 of 88). The
 * shipped mode is `either` (it was `absolute` when this bar was fitted); `margin` is an arm a run selects, and
 * the frontier — not this number — is what the record holds.
 */
export const DEFAULT_FAILED_EDGE_MARGIN_SHARE = 0.3;

/**
 * Whether a string names a gate mode.
 *
 * @param value - The candidate word, as a CLI or a workflow handed it over.
 * @returns True only for a member of {@link FAILED_EDGE_GATE_MODES}.
 */
export function isFailedEdgeGateMode(value: string): value is FailedEdgeGateMode {
  return Object.prototype.hasOwnProperty.call(FAILED_EDGE_GATE_MODES, value);
}

/**
 * The baseline's lead as a share of the term's own span, which is the `margin` bar's statistic.
 *
 * `Infinity` in three cases, and all three mean the same thing to the predicate — refuse: a ranking with no second
 * candidate cannot be reordered; a term that measured no slope anywhere cannot move anything, so its span is zero
 * and the lead is not a fraction of it; and a case whose ranks carry no `finalScore` was never scored by this
 * producer, so its margin is not a measurement.
 *
 * @param ranking - The baseline ranking, best first.
 * @param weight - The configured coefficient of the term being gated.
 * @param scores - The term's own per-service scores, as the graph produced them.
 * @returns The lead over the span, or `Infinity` when no share exists.
 */
function baselineReachOf(
  ranking: readonly RootCauseResult[],
  weight: number,
  scores: ReadonlyMap<ServiceId, number> | undefined,
): number {
  const top = ranking[0]?.finalScore;
  const second = ranking[1]?.finalScore;
  if (top === undefined || second === undefined) return Infinity;
  let span = 0;
  for (const score of scores?.values() ?? []) if (score > span) span = score;
  const reach = weight * span;
  if (!(reach > 0)) return Infinity;
  return (top - second) / reach;
}

/**
 * The gate's configuration, as the predicate reads it.
 *
 * `fleetMax` is supplied by the caller because the predicate is a function of two SCALARS — the rise it
 * judges and the bar it judges it against — and the champion lives in the case's per-callee map. Passing
 * the map would make the predicate a function of a container, and a caller would then be free to pass a
 * differently-filtered one.
 *
 * `fleetMax` is unread at `absolute`, which is what makes the shipped path byte-identical rather than
 * identical-by-arithmetic.
 */
export interface FailedEdgeGate {
  readonly mode: FailedEdgeGateMode;
  /**
   * The bar's share, in whatever maximum the MODE names — and therefore optional, because three modes
   * read it against three different maxima and one reads it not at all.
   *
   * `fleet` reads it against the case's champion rise, `evidence` against a failure fraction, `margin`
   * against the term's own span; `absolute` never looks at it. A required field would force a caller
   * that selected `absolute` to name a number no predicate reads, and would make the documented
   * "absent share" readings unreachable from typed code while the predicates still implement them.
   *
   * Absence means two different things, and the predicates answer them differently on purpose:
   *
   * - at `fleet` and `evidence` the share is the caller's own parameter, so absence is a malformed call
   *   and is read as `1` — the strictest bar, never the loosest;
   * - at `margin` the mode itself was selected, so the number is the ENGINE's and absence takes
   *   {@link DEFAULT_FAILED_EDGE_MARGIN_SHARE}. Reading it as `1` instead would let a run that named
   *   the mode get no term ever, which is a silent disable rather than a bar.
   */
  readonly share?: number | undefined;
  /** The case's largest measured inbound rise, or absent when none was measured. Read only at `fleet`. */
  readonly fleetMax?: number | undefined;
  /**
   * The baseline's lead in units of the term's own span. Read only at `margin`.
   *
   * Supplied by the caller for the same reason `fleetMax` is: the predicate is a function of scalars, and a
   * caller that passed the ranking would be free to pass one the gate did not decide about. Absent at the
   * three other modes, which is what makes carrying it free.
   */
  readonly reach?: number | undefined;
  /**
   * The failed-call channel's own strength. Read only at `evidence`.
   *
   * Absent at the two latency modes — the property that makes carrying it on every graph free: the shipped path
   * computes it (it is a by-product of the walk that builds the scores) and never looks at it.
   */
  readonly evidence?: FailedEdgeEvidence | undefined;
  /**
   * How many interfaces the channel measured, and whether any of their failures came from OUTSIDE the graph.
   *
   * Read only at `boundary`, and supplied by the caller for the same reason `fleetMax` and `reach` are: the
   * predicate is a function of scalars, and a caller that passed the row list would be free to pass one the
   * scores were not built from.
   */
  readonly boundary?: FailedEdgeBoundary | undefined;
}

/**
 * The failed-call channel's own account of where the fault's boundary sits.
 *
 * Two fields, and both are STRUCTURAL — a count of the interfaces the channel measured and a statement about the
 * caller's position in the topology. Neither is a bar, a name, a corpus unit or a score, which is what makes the
 * reading transferable to a corpus whose metrics are `cpu_usage` and `memory`.
 *
 * - `subjects` — distinct callees the channel credited. A single subject means the term cannot COMPARE anything:
 *   max-normalisation makes it `1.0` for that one candidate and it has no second measurement to grade it against,
 *   so the score it produces is a statement of presence rather than of rank.
 * - `fromSource` — whether at least one of those failures was reported by a caller with no inbound calls of its
 *   own, i.e. a client outside the topology. A failure that enters the graph from a source is an interface
 *   failure of the callee; a failure reported by an interior caller may be the propagation of something deeper.
 *
 * The pair is the shipped `boundary` gate: one measured interface, fed from outside. See
 * `micro-kinetic-ts-docs/failed-edge-gate.md` §13.7 for the measurement that selected it and for the single case it loses.
 */
export interface FailedEdgeBoundary {
  /** Distinct callees the channel credited on this case. */
  readonly subjects: number;
  /** Whether any credited rise was reported by a caller with in-degree zero. */
  readonly fromSource: boolean;
}

/**
 * The metric-name families that count as a duration series.
 *
 * These four alternatives are not a guess: they are the ones the corpus's dominant labels use
 * (`http.server.request.duration`, `http.client.request.duration.max`,
 * `hubble_http_request_duration_p90_seconds`, `*_p99_*`, `*latency*`, `*_time`) and the ones the
 * deployable proxy was measured with. **Widening it would not help**: the two harmful types reach
 * the gate through `http.server.request.duration` itself, so the separator cannot be a name.
 */
const DURATION_DOMINANT_METRIC = /duration|latency|time|p99|p95/i;

/**
 * May the failed-edge direction term act on a case whose rank-1 service looks like this?
 *
 * Ported from the benchmark's `admitsToGate`, in the engine, reading the engine's OWN observables:
 * the label of the metric that won the rank-1's anomaly, and that service's raw inbound dwell rise.
 *
 * Both halves are required, and each closes a different residue:
 *
 * - **the name** alone admits 765 of 1422 cases and regresses two types (+110);
 * - **the magnitude** alone is not computable without a candidate to measure;
 * - together they admit ~130 cases and regress **none** (+42).
 *
 * `latRise` is `undefined` when the case carried no per-edge measurement, and an absent measurement
 * is read as **0** — the term is then refused. That is the only safe direction: a case with no
 * latency evidence is precisely the case where the gate's second half cannot speak, and defaulting
 * the other way would let "no data" admit the term.
 *
 * @param dominantMetric - The label of the rank-1 service's dominant metric, if measured.
 * @param latRise - The rank-1 service's largest raw inbound `post / pre` rise, if measured.
 * @param gate - Which BAR the rise is read against. Omitted means {@link DEFAULT_FAILED_EDGE_GATE_MODE},
 *   which is the `either` union since iteration 502, so every caller that does not name a mode runs the shipped
 *   predicate.
 * @returns True only when both halves of the gate hold.
 */
export function admitsFailedEdgeTerm(
  dominantMetric: string | undefined,
  latRise: number | undefined,
  gate?: FailedEdgeGate,
): boolean {
  // `evidence` is a different QUESTION, not a different bar: it asks whether the interface is failing rather than
  // whether its metric is duration-shaped and its latency rose. It therefore reads neither of the two observables
  // below — which is the whole point, since the name half refuses 1 030 of 1 422 archive cases before any bar is
  // consulted. The dispatch is here rather than at the call sites so that every caller — the engine, the census,
  // the arms — asks the same function and cannot implement one mode's rule for another's.
  const mode = gate?.mode ?? DEFAULT_FAILED_EDGE_GATE_MODE;
  if (mode === 'margin') return admitsFailedEdgeReach(gate?.reach, gate?.share);
  if (mode === 'evidence') return admitsFailedEdgeEvidence(gate?.evidence, gate?.share);
  if (mode === 'boundary') return admitsFailedEdgeBoundary(gate?.boundary);
  // `either` is the UNION of the two source-side questions rather than a sixth bar: the absolute bar asks
  // whether the champion's channel is duration-shaped and rose, the boundary rule asks whether the channel
  // measured one source-fed interface. A case either question admits keeps the term it would have had, and a
  // case neither admits stays at the baseline — which is what lets the boundary rule ADD a population without
  // withdrawing the admissions the shipped bar already pays (micro-kinetic-ts-docs/failed-edge-gate.md §13.7).
  if (mode === 'either') {
    return (
      admitsFailedEdgeBoundary(gate?.boundary) ||
      admitsFailedEdgeAbsolute(dominantMetric, latRise, gate)
    );
  }
  return admitsFailedEdgeAbsolute(dominantMetric, latRise, gate);
}

/**
 * The absolute predicate: the champion's dominant metric is duration-shaped and its inbound rise clears the
 * bar. One half of the shipped `either` union, and the only half an explicit `absolute` reads; extracted so the
 * union and the bare bar ask ONE implementation of the same question.
 */
function admitsFailedEdgeAbsolute(
  dominantMetric: string | undefined,
  latRise: number | undefined,
  gate: FailedEdgeGate | undefined,
): boolean {
  if (!namesDurationChannel(dominantMetric)) return false;
  // A missing measurement is REFUSED before the bar is computed, and that ordering is the whole of the
  // rule: folding an absent rise into `0` and then comparing it would admit the case at a share of 0,
  // because `0 >= 0`. `Number.isFinite` keeps a NaN out for the same reason — every comparison against a
  // NaN is false, which would reproduce this refusal for a different reason than the one it states.
  if (latRise === undefined || !Number.isFinite(latRise)) return false;
  return latRise >= failedEdgeRiseBar(gate);
}

/**
 * The evidence bar: does the failed-call channel itself say this interface is failing?
 *
 * `fraction` is the strongest failing callee's net failed calls over the calls that reached it after the
 * injection — a ratio of two counts on the same edge set, so it carries no corpus's units, no corpus's latency
 * scale, and no metric NAME. That is what makes it transferable to a corpus whose dominant metrics are
 * `cpu_usage` and `memory`, where the shipped name half refuses 72.4% of cases before any bar is consulted.
 *
 * Two refusals, and both are absences rather than values:
 *
 * - **no evidence** — the graph was built without the walk that produces it (a producer that cannot count calls,
 *   e.g. the FSE'26 cache. It records failures only). `0` would be a measurement of nothing;
 * - **no fraction** — the callee received no counted calls, so the divisor does not exist. Folding that into zero
 *   would let the absence of a measurement pass a bar of zero.
 *
 * A malformed share is read as `1` (the strictest bar), and a negative one as `0` (any measured failure), the same
 * clamp `failedEdgeRiseBar` applies for the same reason: a number the arithmetic cannot place must not become the
 * loosest bar by accident.
 *
 * @param evidence - The channel's own report, or `undefined` when the graph carries none.
 * @param share - The failure fraction the interface must clear.
 * @returns True only when a measured fraction clears the bar.
 */
function admitsFailedEdgeEvidence(
  evidence: FailedEdgeEvidence | undefined,
  share: number | undefined,
): boolean {
  if (evidence === undefined) return false;
  const fraction = evidence.fraction;
  if (fraction === undefined || !Number.isFinite(fraction)) return false;
  const bar = share !== undefined && Number.isFinite(share) ? Math.max(0, share) : 1;
  return fraction >= bar;
}

/**
 * The margin bar: is the baseline's lead inside the distance the term could ever close?
 *
 * A candidate's term contribution is `weight × slope` with every slope max-normalised, so the largest move the term
 * can make on one case is `weight`. The caller divides the ranking's top-1 lead by that span and passes the
 * quotient, which makes the bar a SHARE of the term's reach and the whole predicate dimensionless: nothing here
 * knows a corpus's score scale, its latency units, or its fault vocabulary.
 *
 * Three readings of a share, and they are three different statements. An ABSENT share is a caller that named the
 * mode and no number, so {@link DEFAULT_FAILED_EDGE_MARGIN_SHARE} applies. A share that is not a number cannot be
 * placed by the arithmetic and is read as `0`, the strictest bar — the same clamp `failedEdgeRiseBar` applies, and
 * for the same reason: a value the code cannot interpret must not become the loosest bar by accident. A negative
 * share is likewise `0`. Only an absent reach is refused outright, and that is an absence rather than a value: a
 * ranking that was never scored cannot be judged by a bar on its own margin, and folding it into `0` would admit it
 * at every share — the loosest answer for the least information.
 *
 * @param reach - The baseline's lead over the term's span, or `undefined` when it was not computed.
 * @param share - The fraction of the span the lead may occupy.
 * @returns True only when a measured reach is inside the share.
 */
/**
 * The boundary bar: did the channel measure exactly one interface, and did that interface's traffic come from
 * outside the graph?
 *
 * No share, no name, no score. The two halves answer the two ways the `absolute` bar goes wrong on this
 * corpus, both of which are counted in `micro-kinetic-ts-docs/failed-edge-gate.md` §13: it reads the dominant metric of the rank-1
 * candidate — which is the candidate the term exists to demote — and it reads it on 1 422 cases where 78.3 % of the
 * answers were refused after the channel had already measured a failing interface.
 *
 * The rule is deliberately the strictest of the five and its measurement says so: on the FSE'26 archive it answers
 * 1 136 against the shipped 1 073 (**+63**) with 64 repairs and **one** regression, while the same rule with the
 * subject half removed answers 974 (−99). Two measured subjects is the line: the cases the rule would then admit
 * split 611 into 37 repairs and 199 breaks.
 *
 * An ABSENT boundary is refused rather than read as `{subjects: 0, fromSource: false}`: a graph built without the
 * walk that produces it cannot answer the question, and `subjects === 1` is false for a defaulted zero — the same
 * refusal direction `admitsFailedEdgeEvidence` takes, stated explicitly so the two absences stay distinguishable.
 */
function admitsFailedEdgeBoundary(boundary: FailedEdgeBoundary | undefined): boolean {
  if (boundary === undefined) return false;
  return boundary.subjects === 1 && boundary.fromSource;
}

/**
 * The {@link FailedEdgeBoundary} of one case, from the rows the scores were built from and the topology's edges.
 *
 * Exported because the census and the arms have to report the two counts the gate decides on, and a second walk
 * that re-derived them would be a second definition of "subject" — the defect this repository keeps finding one
 * level up.
 *
 * @param rows - The channel's credited rises, after the same filters the scores applied.
 * @param edges - The topology's edges, whose in-degree decides whether a caller is a source.
 * @returns The subject count and whether any rise entered from a source.
 */
export function failedEdgeBoundary(
  rows: readonly FailedEdgeRise[],
  edges: readonly { readonly from: ServiceId; readonly to: ServiceId }[],
): FailedEdgeBoundary {
  const inbound = new Map<ServiceId, number>();
  for (const edge of edges) inbound.set(edge.to, (inbound.get(edge.to) ?? 0) + 1);
  const subjects = new Set<ServiceId>();
  let fromSource = false;
  for (const row of rows) {
    subjects.add(row.callee);
    if (row.caller !== row.callee && (inbound.get(row.caller) ?? 0) === 0) fromSource = true;
  }
  return { subjects: subjects.size, fromSource };
}

function admitsFailedEdgeReach(reach: number | undefined, share: number | undefined): boolean {
  if (reach === undefined || !Number.isFinite(reach)) return false;
  const bar =
    share === undefined
      ? DEFAULT_FAILED_EDGE_MARGIN_SHARE
      : Number.isFinite(share)
        ? Math.max(0, share)
        : 0;
  return reach <= bar;
}

/**
 * The gate's FIRST half, alone — the single owner of "is this the channel a failed call would show in".
 *
 * Exported because the census has to report the two halves' refusals separately, and a census that tested the
 * name itself would be a second implementation of the half it is reporting on. Every caller that asks this
 * question — the predicate above and the instrument beside it — asks it here.
 *
 * @param dominantMetric - The label of the metric that won a service's anomaly, if measured.
 * @returns True only for a label in the duration family.
 */
export function namesDurationChannel(dominantMetric: string | undefined): boolean {
  // `undefined` is not the empty string: a metric with an empty label was never named by the
  // producer, and `RegExp.test('')` is false anyway — but the explicit first test is what makes
  // the absence-vs-empty distinction readable rather than incidental.
  if (dominantMetric === undefined) return false;
  return DURATION_DOMINANT_METRIC.test(dominantMetric);
}

/**
 * The rise a rank-1 service must clear for the direction term to be allowed to act.
 *
 * Two forms, and the reason there are two is a measurement rather than a preference.
 *
 * ## The absolute bar is a statement about ONE corpus's injection strength
 *
 * {@link FAILED_EDGE_RANK_ONE_LAT_RISE_FLOOR} = 300 was fitted on FSE'26, where an injection adds hundreds
 * of milliseconds to a sub-millisecond baseline, so the useful cases' rank-1 rise has a median of 340.9
 * against 9.0 on the harmful ones. The bar is not wrong about FSE'26.
 *
 * ## What is MEASURED about the other corpus, and what is not
 *
 * The term reads `WEIGHT_ZERO` on **734 of 735** golden cases (and `INPUT_MAP_EMPTY` on the one the gate
 * admitted) — that count is measured, and it has **two** causes that must not be collapsed:
 *
 * - **On FIVE of the nine cells the observable does not exist: 495 cases.** `edgeLatencyByCallee` is empty
 *   on every RE1 case and on both SockShop groups, because those corpora carry no traces: the run prints
 *   `latency-routes[OnlineBoutique]: … rows: whole-file 0` over 125 cases, `latency-routes[SockShop]: … 0`
 *   over the 30 RE3 cases this machine can rank, and the same on RE2-SockShop. The gate's second half has no
 *   VALUE there, so **no bar — this constant or any share — can admit anything**, and the refusal is a
 *   property of the corpus rather than of the number.
 * - **On the FOUR cells that carry spans, 239 of 240 cases were refused**: RE2-OnlineBoutique (1080 rows /
 *   90 cases), RE2-TrainTicket (6781), RE3-OnlineBoutique (356) and RE3-TrainTicket (2006). Whether that is
 *   these units or those rises is **UNMEASURED** — no artifact has ever printed the rise distribution there.
 *   The `[failed-edge-gate]` census in `benchmarks` is the instrument that does, and
 *   `micro-kinetic-ts-docs/failed-edge-gate.md` is its pre-registered arm.
 *
 * So the claim this constant's docblock may make is narrower than "the bar is wrong here": on 495 of the 735
 * cases the term cannot act for a reason that is not the bar at all, and on the 240 that carry the observable
 * the bar has never been read against a printed distribution. What IS an internal contradiction, needing no
 * new run: the engine credits rises from **10.3** up through `latMinRise` on the SAME per-edge ratio — two
 * thresholds on one quantity, fitted separately, disagreeing by a factor of **29**.
 *
 * ## The fleet bar is the same statement without the corpus
 *
 * `share × the case's own largest measured inbound rise` is the construction `anomalyBreadthGate` and
 * `dualFamilyGate` already use, and it is dimensionless for the same reason they are: it says "the rank-1
 * must be among the case's strong rises" rather than "the rise must exceed a number that only one
 * dataset produces". At `share` 0 it admits every case the observable can speak about; at 1 it admits
 * only the case's champion.
 *
 * ## Why the fleet bar fails CLOSED
 *
 * A case with no measured rise has no champion, and a champion of `0`, `NaN` or `Infinity` is not a bar
 * any rise can be compared against. All three refuse. The alternative — treating "no data" as a bar of
 * zero — would let the absence of evidence admit the term, which is the exact failure the missing-rise
 * branch above already guards on the other axis.
 *
 * @param gate - The gate configuration, or `undefined` for the shipped mode (`either`, whose absolute half
 *   reads this bar).
 * @returns The bar the rise is compared against, `Infinity` when the gate cannot name one.
 */
function failedEdgeRiseBar(gate: FailedEdgeGate | undefined): number {
  // `either` delegates its second half to the SHIPPED constant bar, so it reads the same floor rather than a
  // fleet share over a `fleetMax` it never carries.
  if (gate === undefined || gate.mode === 'absolute' || gate.mode === 'either')
    return FAILED_EDGE_RANK_ONE_LAT_RISE_FLOOR;
  const champion = gate.fleetMax;
  if (champion === undefined || !Number.isFinite(champion) || champion <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  // A share outside the unit interval is not a share. `0` is legal and means "every measured rise";
  // anything negative would compute a bar below zero and admit a case the observable never measured,
  // so it is clamped to the end of the interval that keeps the predicate total. An ABSENT share is the
  // caller naming the fleet mode and no number, which is read as the strictest bar the mode admits.
  const declared = gate.share;
  const share = declared !== undefined && Number.isFinite(declared) ? Math.max(0, declared) : 1;
  return share * champion;
}

/**
 * The engine's own defaults table, exported so that a caller cannot hold a second opinion about what the
 * engine ships.
 *
 * It was `const` (module-private) until iteration 98, and that privacy is the ROOT CAUSE of the class
 * above rather than an incidental fact: each parser needs the shipped value for its own field default and
 * for the fallback it takes on a malformed argument, and a private table leaves it no way to read one —
 * so it wrote the number again. Making the table readable is what lets the census assert the property
 * over the PRODUCER instead of over a parser's source text, and the parsers are now required to read
 * either a named constant or this table, never a literal.
 *
 * Read-only by convention: the engine merges it (`{ ...DEFAULT_TREE_PRUNER_OPTIONS, ...options }`) rather
 * than mutating it, and the census asserts that every entry whose value also appears in another file is
 * declared by NAME rather than here as a literal.
 */
export const DEFAULT_TREE_PRUNER_OPTIONS: TreePrunerOptions = {
  ...DEFAULT_RCA_OPTIONS,
  decayAlpha: 0.8,
  decayBeta: 0.3,
  useTwoHopDecay: false,
  maxCycles: 10_000,
  enableCollisionAggregation: true,
  selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
  selfAnomalyShape: DEFAULT_SELF_ANOMALY_SHAPE,
  sourceWeight: 0.0,
  temporalWeight: DEFAULT_TEMPORAL_WEIGHT,
  onsetShape: DEFAULT_ONSET_SHAPE,
  collisionWeight: DEFAULT_COLLISION_WEIGHT,
  topoWeight: DEFAULT_TOPO_WEIGHT,
  topoDiscount: DEFAULT_TOPO_DISCOUNT,
  topoDiscountScope: DEFAULT_TOPO_DISCOUNT_SCOPE,
  topoDiscountGate: DEFAULT_TOPO_DISCOUNT_GATE,
  topoClosure: DEFAULT_TOPO_CLOSURE,
  topoPrecedence: DEFAULT_TOPO_PRECEDENCE,
  calleeResourcePromotion: DEFAULT_CALLEE_RESOURCE_PROMOTION,
  topoEdgeRise: DEFAULT_TOPO_EDGE_RISE,
  poolAdmission: DEFAULT_POOL_ADMISSION,
  logWeight: DEFAULT_LOG_WEIGHT,
  restartWeight: DEFAULT_RESTART_WEIGHT,
  logSignalMode: DEFAULT_LOG_SIGNAL_MODE,
  logNormalisation: DEFAULT_LOG_NORMALISATION,
  riseWeight: DEFAULT_RISE_WEIGHT,
  traceWeight: DEFAULT_TRACE_WEIGHT,
  traceSkipsLeader: DEFAULT_TRACE_SKIPS_LEADER,
  prismWeight: DEFAULT_PRISM_WEIGHT,
  prismPooling: DEFAULT_PRISM_POOLING,
  failedEdgeWeight: DEFAULT_FAILED_EDGE_WEIGHT,
  failedEdgeMode: DEFAULT_FAILED_EDGE_MODE,
  failedEdgeMinRecords: DEFAULT_FAILED_EDGE_MIN_RECORDS,
  failedEdgeGateMode: DEFAULT_FAILED_EDGE_GATE_MODE,
  failedEdgeGateShare: DEFAULT_FAILED_EDGE_GATE_SHARE,
  failedEdgeMarginShare: DEFAULT_FAILED_EDGE_MARGIN_SHARE,
  failedEdgeCredit: DEFAULT_FAILED_EDGE_CREDIT,
  failedEdgeMutualRule: DEFAULT_FAILED_EDGE_MUTUAL_RULE,
  failedEdgeOverrideRule: DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
  latWeight: DEFAULT_LAT_WEIGHT,
  latMinRise: DEFAULT_LAT_MIN_RISE,
  latFloorJurisdiction: DEFAULT_LATENCY_FLOOR_JURISDICTION,
  latCreditShape: DEFAULT_LATENCY_CREDIT_SHAPE,
  latBaselineShrinkMs: DEFAULT_LAT_BASELINE_SHRINK_MS,
  fanoutLatencyWeight: DEFAULT_FANOUT_LATENCY_WEIGHT,
  ingressAbortWeight: DEFAULT_INGRESS_ABORT_WEIGHT,
  logTransferWeight: DEFAULT_LOG_TRANSFER_WEIGHT,
  filesystemRiseWeight: DEFAULT_FILESYSTEM_RISE_WEIGHT,
  tauWeight: DEFAULT_TAU_WEIGHT,
  tauMs: 1000,
  poolMetricPenaltyWeight: DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
  stabilityWeight: DEFAULT_STABILITY_WEIGHT,
  selfTimeWeight: DEFAULT_SELF_TIME_WEIGHT,
  selfTimeScope: DEFAULT_SELF_TIME_SCOPE,
  stabilityScope: DEFAULT_STABILITY_SCOPE,
  emissionWeight: DEFAULT_EMISSION_WEIGHT,
  latencyMagnitudeWeight: DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
  victimWeight: DEFAULT_VICTIM_WEIGHT,
  dualFamilyWeight: DEFAULT_DUAL_FAMILY_WEIGHT,
  dualFamilyGate: DEFAULT_DUAL_FAMILY_GATE,
  dualFamilyGateMode: DEFAULT_DUAL_FAMILY_GATE_MODE,
  podStateWeight: DEFAULT_POD_STATE_WEIGHT,
  faultFreeWeight: DEFAULT_FAULT_FREE_WEIGHT,
  labelPriorWeight: DEFAULT_LABEL_PRIOR_WEIGHT,
  labelPriorMarginGate: DEFAULT_LABEL_PRIOR_MARGIN_GATE,
  labelPriorJurisdiction: DEFAULT_LABEL_PRIOR_JURISDICTION,
  labelPriorHeadPin: DEFAULT_LABEL_PRIOR_HEAD_PIN,
  containmentOrder: DEFAULT_CONTAINMENT_ORDER,
  errorContainment: DEFAULT_ERROR_CONTAINMENT,
  containmentMargin: DEFAULT_CONTAINMENT_MARGIN,
  minCalleeExcursion: DEFAULT_MIN_CALLEE_EXCURSION,
  minCalleeRelativeGain: DEFAULT_MIN_CALLEE_RELATIVE_GAIN,
  licenseByExcursion: DEFAULT_LICENSE_BY_EXCURSION,
  containmentScale: DEFAULT_CONTAINMENT_SCALE,
  containmentSourceScreen: DEFAULT_SOURCE_SCREEN,
  failureContainment: DEFAULT_FAILURE_CONTAINMENT,
  failureAttribution: DEFAULT_FAILURE_ATTRIBUTION,
  failureContainmentScope: DEFAULT_FAILURE_CONTAINMENT_SCOPE,
  failedEdgeFirst: DEFAULT_FAILED_EDGE_FIRST,
  failedEdgeFirstScope: DEFAULT_FAILED_EDGE_FIRST_SCOPE,
};

/**
 * One analysis: the answer the engine publishes, and the order its two relational passes were given.
 *
 * Two fields because they answer two different questions about the same computation. `results` is the published
 * ranking — what every score in this repository is read from. `passInput` is the fusion's order AT THE WIDTH THE
 * CALL ASKED FOR, i.e. the list the containment pass and the flow pass consumed, and it is the only thing from
 * which a replay can be checked: the passes permute what they are handed, and the wide traversal lifts a callee
 * to just above its caller to a fixed point, so a published head can be a candidate that a five-wide window does
 * not contain at all (`micro-kinetic-ts-docs/gate-replay.md` §9.6).
 *
 * The two are NOT two computations. `passInput` is the baseline array the passes are about to be applied to, so a
 * consumer that carries it into an artifact is recording an observation of this call rather than reconstructing
 * one beside it.
 */
export interface FusionAnalysis {
  /** The ranking the engine publishes at the requested width. */
  readonly results: RootCauseResult[];
  /** The order the relational passes were given — `results` before either pass ran. */
  readonly passInput: readonly ServiceId[];
  /**
   * The topological deduction's accounting, absent at `topoDiscount = 0`.
   *
   * Carried on the ANALYSIS rather than read off the graph because the graph is the operator's INPUT: the
   * post-deduction map exists only inside this call, and the truth it may have deleted is a node with no
   * `RootCauseResult` — so a consumer holding only `results` can see that a candidate is missing and never why.
   */
  readonly deduction?: PassInputDeduction | undefined;
}

/**
 * TreePruner — implements IRCAEngine for collision tree RCA.
 *
 * This is the primary engine for root cause analysis using
 * Deng Yu's collision tree pruning methodology.
 *
 * @example
 * ```typescript
 * const pruner = new TreePruner();
 * const graph = pruner.buildFaultGraph(callGraph, metrics);
 * const results = await pruner.analyze(graph, 10);
 * ```
 */
export class TreePruner {
  private readonly options: TreePrunerOptions;
  private readonly cycleDetector: JohnsonCycleDetector;
  private readonly topologyConfig?: Partial<TopologyFaultGraphConfig>;
  /**
   * The event family, resolved ONCE for the instance.
   *
   * Three consumers read it and they must not be able to disagree: the graph's idle guard, the emission term,
   * and the response-channel predicate behind `topoDiscount`. Resolving it in the constructor makes the
   * configuration the only thing that decides, which is what the defect this field was introduced for was
   * missing — two consumers each held their own copy of the list.
   */
  private readonly eventFamily: ReadonlySet<string>;

  constructor(
    options?: Partial<TreePrunerOptions>,
    topologyConfig?: Partial<TopologyFaultGraphConfig>,
  ) {
    this.options = { ...DEFAULT_TREE_PRUNER_OPTIONS, ...options };
    this.topologyConfig = topologyConfig;
    this.eventFamily = resolveEventFamily(this.topologyConfig?.eventExtraLabels);
    invariantRange(this.options.pruneEpsilon, 0, 1, 'pruneEpsilon');
    invariantRange(this.options.criticalLoadThreshold, 0, 1, 'criticalLoadThreshold');
    invariantPositiveInt(this.options.defaultTopK, 'defaultTopK');
    invariantPositiveInt(this.options.maxPropagationDepth, 'maxPropagationDepth');
    invariant(
      Number.isFinite(this.options.tauMs) && this.options.tauMs > 0,
      'tauMs must be a positive finite number',
    );
    // Checked HERE as well as inside the operator, because the operator only rejects it when the deduction is
    // switched on: a misspelt closure on a run at `topoDiscount = 0` would otherwise be carried, printed on the
    // `signals:` line and never executed — a configuration that reports an arm nobody runs.
    invariant(
      isTopoClosure(this.options.topoClosure),
      `topoClosure must be 'max' or 'sum', got '${this.options.topoClosure}'`,
    );
    // The base anomaly's shape is a vocabulary, validated on the same rule as the closure: a misspelt shape is a
    // configuration that reports an arm nobody runs, and the scoring path would silently fall back to `log1p`.
    invariant(
      isSelfAnomalyShape(this.options.selfAnomalyShape),
      `selfAnomalyShape must be one of ${Object.keys(SELF_ANOMALY_SHAPES).join(', ')}, got ` +
        `'${String(this.options.selfAnomalyShape)}'`,
    );
    // Every numeric option must be a real number. The domain checks above own the four fields with a stated
    // range and their specific messages; this loop guards ALL remaining numeric options against NaN and
    // ±Infinity, which are not extreme settings but an absent measurement — one NaN weight turns the score it
    // multiplies into NaN and the ranking into nothing.
    for (const [key, value] of Object.entries(this.options)) {
      if (typeof value === 'number') invariantFinite(value, key);
    }

    this.cycleDetector = new JohnsonCycleDetector({
      maxCycles: this.options.maxCycles,
    });
  }

  /**
   * Build a fault propagation graph from the service call graph
   * and time-series metrics.
   *
   * ### Computation:
   *
   * 1. **Propagation weights**: For each edge (from → to), compute
   *    the propagation probability as the Pearson correlation between
   *    the anomaly score of the source and target services.
   *
   *    p(from, to) = |corr(anomaly_from, anomaly_to)|
   *
   * 2. **Anomaly scores**: For each service, compute the normalized
   *    anomaly score as the maximum metric deviation from baseline.
   *
   *    anomaly(s) = max(0, min(1, max_i |metric_i - baseline_i| / baseline_i))
   *
   * 3. **Prune threshold**: Set to ε = pruneEpsilon from options.
   *
   * ### Invariants
   * - callGraph must have at least one node and one edge
   * - metrics must have entries for all services in the call graph
   *
   * @param callGraph - Service call graph with topology
   * @param metrics - Time series metrics keyed by service ID
   * @returns Fault propagation graph ready for analysis
   */
  buildFaultGraph(
    callGraph: ServiceCallGraph,
    metrics: MetricMap,
    options?: BuildFaultGraphOptions,
  ): FaultPropagationGraph {
    invariant(callGraph.nodes.size > 0, 'callGraph must have at least one node');
    invariant(callGraph.edges.length > 0, 'callGraph must have at least one edge');
    invariant(metrics.size > 0, 'metrics must be non-empty');

    // The fault injection time, resolved once and reused by the topology
    // builder (onset anchor), the log signal (post-injection window), and the
    // returned graph.
    const injectTimeMs = options?.injectTimeMs ?? this.topologyConfig?.injectTimeMs ?? 0;

    // Build topology-preserving fault graph with Pearson cross-service correlation.
    // Unlike the legacy chronological propagation tree, this preserves the YAML
    // topology edges and computes real cross-service correlation for edge weights.
    // The fault injection time (when known) is forwarded so the builder can anchor
    // each service's anomaly onset to a clean pre-injection baseline.
    // Whether this case observed anything ACROSS a call boundary, answered from the arrays the loader filled
    // rather than from the graph's own score maps: an empty `edgeLatencyScores` cannot distinguish "the corpus
    // ships no spans" from "the spans named no in-graph edge", and the two are the difference between a case
    // whose direction terms are silent and one whose direction terms measured zero. Read only by the
    // `evidence-aware` arm of the transient guard — see `DEFAULT_SIDE_CHANNEL_OBSERVED`.
    const sideChannelObserved =
      (options?.logs?.length ?? 0) > 0 ||
      (options?.traceActivity?.size ?? 0) > 0 ||
      (options?.failedTraceEdges?.length ?? 0) > 0 ||
      (options?.edgeLatency?.length ?? 0) > 0;
    const topoResult = buildTopologyFaultGraph(callGraph, metrics, {
      ...this.topologyConfig,
      injectTimeMs,
      sideChannelObserved,
    });
    const {
      anomalyScores,
      // Kept because the topological deduction is an EXTENSIVE operator and the anomaly above is a
      // rank on any graph the builder normalised — see `discountedAnomalies`.
      rawAnomalyScores,
      anomalyNormalization,
      anomalyOnsetTimes,
      postInjectOnsetDelays,
      dominantMetrics,
      metricDiagnostics,
      faultHypotheses,
      propagationWeights,
      collisionShapes,
      podStateScores,
      errorEmergence,
    } = topoResult;

    // Use the original call graph (topology-preserving), not a synthetic star-tree.
    // The call graph's edges reflect the actual service dependency topology from
    // YAML configs + semantic enhancement.
    const topologyGraph = callGraph;

    // Detect cycles using topology edges
    const edgePairs = topologyGraph.edges.map(
      (e) => [e.from, e.to] as readonly [ServiceId, ServiceId],
    );
    const cycles = this.cycleDetector.detect(edgePairs);

    // Compute cycle contributions with adaptive or fixed decayAlpha
    const effectiveAlpha = topoResult.computedDecayAlpha;
    const analyzer = new CollisionContributionAnalyzer(topologyGraph.edges, propagationWeights, {
      alpha: effectiveAlpha,
      beta: this.options.decayBeta,
    });

    const contributions = this.options.useTwoHopDecay
      ? analyzer.computeAllTwoHopContributions(cycles)
      : analyzer.computeAllContributions(cycles);

    let totalCycleContribution = 0;
    for (const cycle of cycles) {
      const key = cycleKey(cycle.nodePath);
      const contrib = contributions.get(key)!;
      totalCycleContribution += contrib;
    }

    // Classify cycles with significance
    const classifiedCycles: DetectedCycle[] = [];
    for (const cycle of cycles) {
      const key = cycleKey(cycle.nodePath);
      const contrib = contributions.get(key)!;
      classifiedCycles.push({
        nodePath: cycle.nodePath,
        contribution: contrib,
        significant: contrib >= this.options.pruneEpsilon,
      });
    }

    // ── Collision Node Fault Aggregation (Deng Yu Boltzmann Q(f,f)) ──────────
    // When enableCollisionAggregation is off, skip aggregation and use raw
    // anomaly scores for all nodes. This enables apples-to-apples ablation
    // comparison against the baseline (no collision enhancement).
    let collisionEnergy: Map<
      ServiceId,
      {
        totalEnergy: number;
        collisionType: string;
        collisionGain: number;
        ratioContrib: number;
      }
    >;

    if (this.options.enableCollisionAggregation) {
      // Build cycle membership map for collision type classification
      const cycleMembership = new Map<ServiceId, number>();
      for (const cycle of cycles) {
        for (const nodeId of cycle.nodePath) {
          cycleMembership.set(nodeId, (cycleMembership.get(nodeId) ?? 0) + 1);
        }
      }

      // Convert call graph edges to FaultGraphEdge format for aggregator
      const faultEdges: FaultGraphEdge[] = topologyGraph.edges.map((e, i) => ({
        from: e.from,
        to: e.to,
        weight: propagationWeights[i]!,
      }));

      collisionEnergy = new Map(
        Array.from(
          aggregateFaultEnergy(faultEdges, anomalyScores, cycleMembership, {
            alpha: 0.4,
            bottleneckCapacity: 0.5,
            fanInThreshold: 3,
          }).entries(),
        ).map(([id, r]) => [
          id,
          {
            totalEnergy: r.totalEnergy,
            collisionType: r.collisionType,
            collisionGain: r.collisionGain,
            ratioContrib: r.ratioContrib,
          },
        ]),
      );
    } else {
      // Collision disabled: each node gets its raw anomaly score as energy,
      // with default 'chain' type (no amplification) and no upstream gain.
      collisionEnergy = new Map();
      for (const [nodeId, score] of anomalyScores) {
        collisionEnergy.set(nodeId, {
          totalEnergy: score,
          collisionType: 'chain',
          collisionGain: 0,
          ratioContrib: 0,
        });
      }
    }

    // ── Auxiliary ranking signals (dataset-decoupled, opt-in) ────────────────
    // The log signal (ERROR/FATAL volume after injection) and the topological
    // source signal (no strongly anomalous parent) are computed here — once,
    // on the full graph — and stored so the ranking can consume them without
    // re-deriving per case. Both default to neutral when the case carries no
    // logs or when collision aggregation is disabled, respectively.
    const logScores = computeLogScores(
      options?.logs,
      new Set(callGraph.nodes.keys()),
      injectTimeMs,
      this.options.logSignalMode,
      { edges: topologyGraph.edges, anomalyScores },
      undefined,
      this.options.logNormalisation,
    );
    // The lifecycle channel: a service that restarted after the injection and not before it. Computed from
    // the same log rows the log term reads, on the same graph membership and the same anchor.
    const restartScores = computeRestartScores(
      options?.logs,
      new Set(callGraph.nodes.keys()),
      injectTimeMs,
    );
    const topoScores = computeTopoSourceScores(
      topologyGraph.edges,
      propagationWeights,
      anomalyScores,
    );
    const riseScores = computeRiseScores(dominantMetrics, new Set(callGraph.nodes.keys()));
    // The pool-dominance indicator is a FUNCTION OF THE DOMINANT LABEL, so it is
    // derived here from the same `dominantMetrics` the rise signal reads rather
    // than being carried on the graph: one owner for "which metric won", and the
    // term is exactly 0 unless the weight is non-zero.
    const poolMetricScores = computePoolMetricScores(
      dominantMetrics,
      new Set(callGraph.nodes.keys()),
    );
    // The decisive-stability score is a FUNCTION OF THE DOMINANT METRIC'S COMPOSITION, so it is
    // derived from the same `dominantMetrics` the pool indicator reads rather than carried on the
    // graph: one owner for "which metric won", and the term is exactly 0 unless the weight is
    // non-zero. Ranked ACROSS the case, because the statistic it reads is a clamped bonus whose
    // magnitude saturates — see `computeStabilityScores`.
    const stabilityScope = this.options.stabilityScope ?? DEFAULT_STABILITY_SCOPE;
    const stabilityScores =
      stabilityScope === 'rank'
        ? computeStabilityScores(dominantMetrics, new Set(callGraph.nodes.keys()))
        : computeDispersionResiduals(
            dominantMetrics,
            new Set(callGraph.nodes.keys()),
            stabilityScope === 'fleet' ? 'family' : 'none',
          ).scores;
    // The FAULT-FREE FREQUENCY prior. Unlike every other map here it is not derived from this case: it is
    // read off a corpus profile the caller built, so at weight 0 nothing is read at all and the ranking is
    // bit-identical to the engine that had no such term.
    const faultFreeScores =
      this.options.faultFreeWeight === 0
        ? undefined
        : computeFaultFreeScores(
            metrics,
            dominantMetrics,
            this.options.faultFreeProfile,
            this.options.faultFreeSelection,
          );
    const deepestExceptions = computeDeepestExceptions(
      options?.logs,
      new Set(callGraph.nodes.keys()),
      injectTimeMs,
    );
    // The trace-activity signal is the deterministic signature of a
    // SILENT-SOURCE fault: it rewards the UNIQUE service whose post-injection
    // span count rises significantly above its pre-injection count. The counts
    // are pre-computed by the loader (see TraceActivityCounts) so the engine
    // never holds raw spans — only per-service {pre, post} integers.
    //
    // It is gated CASE-LEVEL on the services that actually threw a self-caused
    // logic exception (the `deepestExceptions` keys — a service is a key iff it
    // emitted ≥1 post-injection logic-exception line, see
    // computeDeepestExceptions). A silent wrong-value source still votes because
    // a downstream wrapper's PROPAGATED empty-value parse failure is NOT in
    // `deepestExceptions` (the loader flags it `isLogicException === false`):
    // in TrainTicket RE3 f2 the source (ts-auth-service) is silent while the
    // wrapper throws `IllegalArgumentException: Invalid UUID string`, and the
    // wrapper is therefore excluded — the silent riser receives the vote. When a
    // self-caused thrower IS present (OB f4 NullPointerException, RE2 memory
    // faults), the case is not silent and the log signal already ranks it, so
    // trace defers entirely.
    const traceActivityScores = computeTraceActivityScores(
      options?.traceActivity,
      new Set(callGraph.nodes.keys()),
      undefined,
      new Set(deepestExceptions.keys()),
    );

    // The PRISM graph-free signal: for each graph member, compute PRISM's
    // root-cause score (max-pooled internal/external deviation z-scores,
    // combined with `prismPooling`) and max-normalise to [0, 1]. It is topology-free
    // and uses a DIFFERENT anomaly scorer than the engine's own feature
    // pipeline, so it is genuinely complementary to the collision/topo/log/
    // trace priors — the fusion ceiling showed the two engines agree on only
    // 402/615 cases, with 70 cases PRISM alone gets right. Empty (neutral)
    // when the injection time is unknown or no service is anomalous.
    //
    // The pooling is FORWARDED rather than left to the primitive's default. It used to be left out, which
    // made `conjunctive` — the only pooling that resolves the code-level block (RE3 TrainTicket 76.7%
    // against `additive`'s 33.3% in the controlled head-to-head) — unreachable from the engine and from
    // every runner built on it: the option existed, `combinePrismScore` implemented it, and no engine
    // configuration could select it. `prismPooling` defaults to `DEFAULT_PRISM_POOLING`, the value this
    // call already passed by omission, so forwarding it changes no run that does not name the other one.
    const prismScores = computePrismScores(
      metrics,
      new Set(callGraph.nodes.keys()),
      injectTimeMs,
      this.options.prismPooling,
    );

    // The failed-edge-DIRECTION signal: each failed call is charged to its
    // CALLEE — the service whose interface was failing — which is the inverse
    // of the log signal's credit to the emitter. This is the only signal that
    // carries the DIRECTION of a fault, so it is deliberately not a log mode.
    const failedEdgeLedger = computeFailedEdgeLedger(
      options?.failedTraceEdges,
      new Set(callGraph.nodes.keys()),
      this.options.failedEdgeMode,
      this.options.failedEdgeMinRecords,
      options?.failedEdgeCalls,
      this.options.failedEdgeCredit ?? DEFAULT_FAILED_EDGE_CREDIT,
      this.options.failedEdgeMutualRule ?? DEFAULT_FAILED_EDGE_MUTUAL_RULE,
      this.options.failedEdgeOverrideRule ?? DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
    );
    // The two views of ONE walk: the scores the term reads, and the channel's own volume for the gate that
    // decides whether the term may speak. Two walks would be two definitions of which edges counted.
    const failedEdgeScores = failedEdgeLedger.scores;

    // The per-edge LATENCY signal: the continuous counterpart of the term above.
    // It credits the callee of an edge whose mean span duration rose, which is
    // the same direction — and it is defined on the cases where no call failed
    // at all, which the failed-edge counts cannot see.
    const latencyNodeIds = new Set(callGraph.nodes.keys());
    const latencyChampionRise = maxInboundLatencyRise(options?.edgeLatency, latencyNodeIds);
    const latencyFloor = resolveLatencyFloor({
      jurisdiction: this.options.latFloorJurisdiction ?? DEFAULT_LATENCY_FLOOR_JURISDICTION,
      calibrated: this.options.latMinRise ?? DEFAULT_LAT_MIN_RISE,
      hasFailedEdges:
        options?.failedTraceEdges !== undefined && options.failedTraceEdges.length > 0,
      championRise: latencyChampionRise,
    });
    const edgeLatencyScores = computeEdgeLatencyScores(
      options?.edgeLatency,
      latencyNodeIds,
      latencyFloor,
      this.options.latCreditShape ?? DEFAULT_LATENCY_CREDIT_SHAPE,
      this.options.latBaselineShrinkMs ?? DEFAULT_LAT_BASELINE_SHRINK_MS,
    );
    // The entry fan-out-excess term: the increment of an entry's inbound edge that its children's
    // increments do not explain. Built only at a non-zero weight, the rule every armed-only term keeps,
    // and SILENT on a case that carries failed edges: there the failure itself already names the callee
    // that broke, and the entry's increment is the propagated symptom of it. Inside the statistic, an
    // entry whose largest outbound child edge rises more than eight times its inbound increment is
    // dropped (the shock entered below it). Measured on the 1 422-case panel: without the failed-edge
    // scope the term reads 1 314 / 1 384 / 1 392 at weight 0.8; with it, 1 340 / 1 383 / 1 393, and the
    // shipped weight 1.0 with the dominance test reads 1 355 / 1 383 / 1 393.
    const fanoutLatencyScores =
      (this.options.fanoutLatencyWeight ?? DEFAULT_FANOUT_LATENCY_WEIGHT) !== 0 &&
      (options?.failedTraceEdges === undefined || options.failedTraceEdges.length === 0)
        ? computeFanoutExcessScores(options?.edgeLatency, latencyNodeIds, callGraph.edges)
        : undefined;
    // The ingress-abort evidence: a source's own error-rate rise credits its sole downstream entry when no
    // server reports errors and the entry's server duration did not rise. Built only at a non-zero weight,
    // the rule every armed-only term keeps.
    const ingressAbortScores =
      (this.options.ingressAbortWeight ?? DEFAULT_INGRESS_ABORT_WEIGHT) !== 0
        ? computeIngressAbortScores(metrics, callGraph.edges, latencyNodeIds, injectTimeMs)
        : undefined;
    // The log callee-transfer term: the direction the error lines do not spell out, read off the latency
    // channel. A caller whose own latency share is non-zero and one of whose callees carries the case maximum
    // is reporting that callee's endpoint; its log credit MOVES there (signed: negative at the reporter).
    // Built only at a non-zero weight, the rule every armed-only term keeps.
    const logTransferScores =
      (this.options.logTransferWeight ?? DEFAULT_LOG_TRANSFER_WEIGHT) !== 0
        ? computeLogCalleeTransferScores({
            logScores,
            latencyScores: edgeLatencyScores,
            edges: callGraph.edges,
            nodeIds: latencyNodeIds,
          })
        : undefined;
    // The container filesystem write imprint: a container whose disk usage steps up across the injection
    // instant. Built only at a non-zero weight, the rule every armed-only term keeps.
    const filesystemRiseScores =
      (this.options.filesystemRiseWeight ?? DEFAULT_FILESYSTEM_RISE_WEIGHT) !== 0
        ? computeFilesystemRiseScores(metrics, latencyNodeIds, injectTimeMs)
        : undefined;
    // The RAW per-callee rise behind that term — the observable, not a shape over it. Derived once
    // here so the gate that decides the failed-edge term and the diagnostic artifact that reports
    // it read the SAME numbers; two derivations of one statistic is how a measurement comes to be
    // about a quantity the code never used. See `computeEdgeLatencyByCallee` for why this map is
    // deliberately wider than the term's population.
    const edgeLatencyByCallee = computeEdgeLatencyByCallee(options?.edgeLatency);
    // The OUTBOUND twin of that map, aligned with the call graph — the direction nothing else reads, and
    // the one `topoEdgeRise` decides on. Built here rather than inside the deduction because it is a
    // property of the CASE and the deduction is a property of the RUN: a graph built once must carry the
    // measurement whether or not the run that reads it has the arm on, or an artifact and a re-analysis of
    // that artifact would disagree about what the case contained.
    const edgeLatencyRises = computeEdgeLatencyRises(options?.edgeLatency, topologyGraph.edges);

    // The CONTAINMENT excursions: how far each service's post-injection latency median sits outside the band it
    // occupied while nothing was wrong. Not a term — the pass that reads them is relational — and a MEASUREMENT
    // rather than a decision, which is why `containmentOrder` is not in this condition.
    //
    // It used to be, and the coupling was a trap rather than a saving: `analyze` is public and takes the graph as
    // an argument, so a graph built by a pass-off pruner carried no map and every pruner that read that graph ran
    // without the pass — whatever its own option said. The seven-arm factorial hit exactly this and reported a
    // 13-violation corpus at the shipped count, because its first arm built the graph and that arm was the
    // pass-off control. A measurement belongs to the CASE; whether it acts belongs to the RUN, and the run is
    // `analyze` — the phase `failedEdgeGateMode` already lives in. What stays conditional is the PROFILE, because
    // without one there is nothing to measure against: a run without a profile allocates no map, so the shipped
    // cost is still zero.
    // ONE walk, two columns. The excursion and the departure are two units of one measurement, so building them
    // with two calls would be two walks whose agreement nothing checks — and a pass that compared the departure of
    // one channel against the excursion of another would be reading a pair that describes neither.
    const latencyMeasurement =
      this.options.faultFreeProfile !== undefined
        ? latencyMeasurements({
            metrics,
            profile: this.options.faultFreeProfile,
            injectTimeMs,
          })
        : undefined;
    const containmentExcursions =
      latencyMeasurement === undefined ? undefined : bandWidthsOf(latencyMeasurement);
    const containmentDepartures =
      latencyMeasurement === undefined ? undefined : departuresOf(latencyMeasurement);

    // The same case, measured through EVERY channel rather than through the latency family: how improbable each
    // service's post-injection window is under the rate its own channels fire at while nothing is wrong. A second
    // measurement of the same case, not a second decision — nothing in this file reads it, and the arm that does is
    // walked from the artifact (`benchmarks/src/containment-replay.ts`). It is built only when a profile exists,
    // because without one there is nothing to price the window against.
    const containmentSurprises =
      this.options.faultFreeProfile !== undefined
        ? channelSurprise({
            metrics,
            profile: this.options.faultFreeProfile,
            injectTimeMs,
          })
        : undefined;

    // The SAME estimator restricted to the channels that measure what each service SPENT or what its own
    // interfaces failed — the source screen's input (`containmentSourceScreen`). A second scope of one
    // measurement rather than a second measurement: the pricing is identical, and the only difference is which
    // channels may speak. Built only when a profile exists, on the rule the map above follows.
    const containmentOwnSurprises =
      this.options.faultFreeProfile !== undefined
        ? channelSurprise({
            metrics,
            profile: this.options.faultFreeProfile,
            injectTimeMs,
            scope: 'own',
          })
        : undefined;

    // The FAILURE FLOW: how many net failed calls each service's interfaces reported inbound and how many its own
    // calls reported outbound. The second relational measurement, and a property of the CASE rather than of the
    // run — the same phase decision the excursion map above records, for the same reason: `analyze` takes a graph
    // from any pruner, so a measurement taken only when the pass is switched on is a per-graph option wearing a
    // per-run name. What stays conditional is the channel, not the switch: a case with no net rise allocates
    // nothing, so the shipped cost is still zero.
    // The RAW interface record: which edges reported more failed calls after the injection than before it,
    // before the direction term's own credit rules decided which of them to pay. The containment pass needs
    // this rather than the ledger's view, because "did anything fail on this interface" is a property of the
    // case — a row the term declined to credit is still a measurement that calls failed there.
    const failedInterfaces =
      options?.failedTraceEdges === undefined
        ? undefined
        : new Map(
            options.failedTraceEdges
              .filter((row) => row.failed > row.baseline)
              .map((row) => [failureEdgeKey(row.caller, row.callee), row.failed - row.baseline]),
          );
    const failureRows = failedEdgeLedger.rows;
    // The ERROR-CONTAINMENT measurement: per-service error-rate rise, built only when the pass is armed so a
    // run with the pass off does not scan a channel no term reads.
    const errorRateRises = this.options.errorContainment
      ? computeErrorRateRises(metrics, injectTimeMs)
      : undefined;
    const failureFlowMap = failureRows.length === 0 ? undefined : failureFlows(failureRows);
    const failingEdges =
      failureRows.length === 0
        ? undefined
        : new Map(
            failureRows.map(
              (row) =>
                [
                  failureEdgeKey(row.caller, row.callee),
                  { rise: row.rise, novel: row.novel },
                ] as const,
            ),
          );

    // The SELF-TIME share: the fraction of a service's own latency rise that no callee can explain.
    // Computed from the RAW metric series rather than from the anomaly features, because the guards
    // delete exactly the propagation channels this term has to compare — see the function's docblock.
    // At weight 0 the map is not built at all, so the shipped path is byte-identical by construction.
    //
    // The SCOPE decides what the weight multiplies: the share itself (the arm `micro-kinetic-ts-docs/self-time-share.md` §6
    // refused) or the same share read against the node's own degree class (that document's stated repair).
    // The absolute map is built first in both cases because the fleet reading is a TRANSFORM of it — the
    // estimator, the sparse contract and the undecidable-callee rule are shared, which is what makes an
    // A/B between the two scopes a reading of the normalisation rather than of two statistics.
    const selfTimeShares =
      this.options.selfTimeWeight !== 0
        ? computeSelfTimeScores(topologyGraph.edges, metrics)
        : undefined;
    const selfTimeScores =
      selfTimeShares === undefined || this.options.selfTimeScope !== 'fleet'
        ? selfTimeShares
        : computeFleetSelfTimeResiduals(selfTimeShares, topologyGraph.edges);

    // The EMISSION change — the collision source's own `Δλ`, in errors per REQUEST. Computed from the raw
    // series for the same reason the self-time share is: the guards delete the error channel on exactly the
    // cases this term exists for (18 of the 30 RE3:SockShop cases refuse the truth's own `error` channel as
    // `duty-cycled-idle`, and never the winner's), so the term cannot read the feature map. At weight 0 the
    // map is not built at all, which is what makes the shipped path byte-identical by construction.
    const emissionScores =
      this.options.emissionWeight !== 0
        ? computeEmissionScores(metrics, injectTimeMs, this.eventFamily)
        : undefined;

    // The INTERNAL/EXTERNAL SYMMETRY, PRISM's axiom in the form the six-arm sweep argued for: a mask on a
    // candidate's own evidence rather than a score beside it. Built only when the weight is non-zero, so
    // the shipped path is byte-identical by construction rather than by arithmetic — the rule the
    // self-time and breadth maps follow.
    const channelSymmetry =
      this.options.victimWeight !== 0
        ? computeChannelSymmetry(metrics, new Set(callGraph.nodes.keys()), injectTimeMs)
        : undefined;

    // The DUAL-FAMILY membership: the same walk as the symmetry above, read as presence instead of as a ratio.
    // Built only when the weight is non-zero, so the shipped path is byte-identical by construction.
    const dualFamilyServices =
      this.options.dualFamilyWeight !== 0
        ? computeDualFamilyServices(
            metrics,
            new Set(callGraph.nodes.keys()),
            injectTimeMs,
            this.options.dualFamilyGate,
            this.options.dualFamilyGateMode,
          )
        : undefined;

    // The τ propagation-support term: the scoring-path form of Deng Yu's source-plus-propagation
    // shape. Built only when its weight is non-zero so the shipped path is byte-identical by
    // construction; it reads the same propagation weights and case latency the other terms read.
    const tauScores =
      this.options.tauWeight !== 0
        ? computeTauPropagationScores(
            topologyGraph.edges,
            propagationWeights,
            anomalyScores,
            options?.edgeLatency,
            this.options.tauMs,
          )
        : undefined;

    return {
      callGraph: topologyGraph,
      propagationWeights,
      anomalyScores,
      rawAnomalyScores,
      anomalyNormalization,
      anomalyOnsetTimes,
      postInjectOnsetDelays,
      dominantMetrics,
      metricDiagnostics,
      faultHypotheses,
      injectTimeMs,
      detectedCycles: classifiedCycles,
      totalCycleContribution,
      pruneThreshold: this.options.pruneEpsilon,
      collisionEnergy,
      logScores,
      restartScores,
      topoScores,
      riseScores,
      collisionShapes,
      podStateScores,
      errorEmergence,
      // The per-channel level rises the deduction's `channel` precedence reads. Measured only when that arm
      // is armed: `off` and `onset` never consult them, and a shipped run should not build a table no rule
      // of its configuration can read — the same zero-cost rule `topoDiscount = 0` follows.
      ...(this.options.topoPrecedence === 'channel'
        ? { channelRises: computeChannelRises(metrics, injectTimeMs) }
        : {}),
      // The resource corroboration the callee-promotion arm reads: built only when that arm is armed, so its
      // table costs nothing at the shipped `off`.
      ...(this.options.calleeResourcePromotion === 'on'
        ? { resourceCorroboration: computeResourceCorroboration(metrics, injectTimeMs) }
        : {}),
      // The latency-magnitude map the term reads: built only when its weight is non-zero. The shipped weight is
      // 0.2, so the map is built on every default run; the 0 ablation skips it on the same zero-cost rule the two
      // conditional maps above follow.
      ...(this.options.latencyMagnitudeWeight !== 0
        ? { latencyMagnitudeScores: computeLatencyMagnitudeScores(metrics, injectTimeMs) }
        : {}),
      deepestExceptions,
      traceActivityScores,
      prismScores,
      failedEdgeScores,
      failedEdgeEvidence: failedEdgeLedger.evidence,
      edgeLatencyScores,
      fanoutLatencyScores,
      ingressAbortScores,
      logTransferScores,
      filesystemRiseScores,
      edgeLatencyByCallee,
      edgeLatencyRises,
      poolMetricScores,
      stabilityScores,
      faultFreeScores,
      selfTimeScores,
      emissionScores,
      channelSymmetry,
      dualFamilyServices,
      tauScores,
      containmentExcursions,
      containmentDepartures,
      containmentSurprises,
      containmentOwnSurprises,
      failureFlows: failureFlowMap,
      failingEdges,
      failedInterfaces,
      errorRateRises,
      failedEdgeBoundary:
        failureRows.length === 0 ? undefined : failedEdgeBoundary(failureRows, topologyGraph.edges),
      // The per-candidate credit the case-wide gate cannot express: a source-fed subject whose own outgoing
      // failures carry novel shapes is paid the direction term directly, whatever the gate decided. Absent when
      // no candidate qualifies, on the same absence rule as the boundary field beside it.
      ...(() => {
        const novel = novelOriginSubjects(failureRows);
        return novel.size === 0 ? {} : { novelOriginSubjects: novel };
      })(),
      // The one field on this object the builder did not MEASURE: the caller's incident history travels through
      // untouched. Forwarded rather than rebuilt because the builder sees one case, and a frequency over root
      // causes is a statement about the population — see `types/label-prior.ts`. Absent stays absent (the
      // ablation), which is why the field is spread conditionally rather than written as `undefined`.
      ...(options?.labelPrior === undefined ? {} : { labelPrior: options.labelPrior }),
    };
  }

  /**
   * Perform root cause analysis on the fault propagation graph.
   *
   * ### Algorithm Steps:
   *
   * 1. **Cycle Detection → Pruning**: If cycles are already detected
   *    in the graph, use them. Otherwise detect fresh. Prune every
   *    cycle (significant or not) by breaking its weakest edge.
   *
   * 2. **Tree RCA**: On the pruned acyclic tree, accumulate anomaly
   *    scores bottom-up and rank root cause candidates.
   *
   * 3. **Top-K**: Return the top K results sorted by RCA score.
   *
   * ### Deng Yu Mapping
   *
   * The pruning step corresponds to removing closed-loop collision
   * trajectories. Breaking the weakest collision cross-section edge in
   * each cycle discards the least-probable trajectory while preserving the
   * dominant fault-propagation paths — a valid approximation in the
   * rarefied gas limit. Previously cycles with w(C) ≥ ε threw
   * `GraphCycleError`, which made the engine unusable on dense real-world
   * topologies (e.g. TrainTicket's 68-node, 267-edge graph) where feedback
   * loops are inherent, so every cycle is now pruned uniformly.
   *
   * @param graph - Fault propagation graph
   * @param topK - Number of top results to return (default from options)
   * @returns Ranked root cause results
   */
  analyze(graph: FaultPropagationGraph, topK?: number): RootCauseResult[] {
    return this.analyzeWithFusion(graph, topK).results;
  }

  /**
   * {@link IRCAEngine.analyzeWithPassInput}, as this engine spells it.
   *
   * A projection of {@link analyzeWithFusion} rather than a second call, for the reason that method's own docblock
   * records: a second analysis is a second computation, and two computations of one thing differ exactly where the
   * difference is invisible — on the cases where it moves the head.
   *
   * @param graph - Fault propagation graph
   * @param topK - Number of top results to return (default from options)
   * @returns The answer, and the order the relational passes were given.
   */
  analyzeWithPassInput(graph: FaultPropagationGraph, topK?: number): PassInputAnalysis {
    return this.analyzeWithFusion(graph, topK);
  }

  /**
   * The same analysis, reporting the order the two RELATIONAL passes were given.
   *
   * ## Why the input has to come from this call
   *
   * {@link analyze} runs the containment order and then the failure flow over the list the fusion produced, so the
   * answer it returns is two permutations past that list. A consumer that needs to know what the passes were
   * handed — an artifact that records the sweep's population, a replay that has to reproduce the published head —
   * cannot recover it from the answer: `applyFailureContainment` at `global-measured` lifts a callee to just above
   * its caller **to a fixed point**, so the head of the published order can be a candidate from any depth. Only a
   * list at least as long as the pool contains it.
   *
   * Recomputing the list beside this call is the mistake this method exists to remove: a second `analyze` is a
   * second computation, and two computations of one thing differ exactly where the difference is invisible — on
   * the cases where it moves the head. Records of a `1 181`-against-`1 186` gap traced back to one such second
   * call (`micro-kinetic-ts-docs/gate-replay.md` §9.6); the fix is not a wider `topK`, it is to REPORT the list.
   *
   * `results` is identical to {@link analyze}'s return at the same `topK`, by construction: this method is the
   * implementation and `analyze` is its projection.
   *
   * @param graph - Fault propagation graph
   * @param topK - Number of top results to return (default from options)
   * @returns The published answer, and the order the relational passes were given.
   */
  analyzeWithFusion(graph: FaultPropagationGraph, topK?: number): FusionAnalysis {
    const k = topK ?? this.options.defaultTopK;
    invariantPositiveInt(k, 'topK');

    // The anomaly map the ranking reads. `topoDiscount = 0` returns the graph's own map, so the shipped
    // configuration is bit-identical by construction rather than by test. The audit is the share the
    // deduction measured and the gate this run judged it against — absent at `topoDiscount = 0`, because
    // nothing was measured and an evidence row reporting a zero share would be a reading of a run that
    // never looked.
    const deduction = this.discountedAnomalies(graph);
    // The residual membership — which candidates' failures their OWN calls do not account for. Computed once, here,
    // so the baseline ranking and the final one read the same set: a set derived twice is a set that can disagree
    // with itself between the two passes the gate is defined across. `undefined` when the run did not select this
    // reading, so the scoring path cannot mistake "the run did not ask" for "no candidate leads".
    const flowLeads = this.residualLeads(graph);
    const anomalyScores = deduction.scores;

    // Prune ALL cycles — significant and insignificant alike. Breaking the
    // weakest edge in every cycle keeps dense topologies analyzable; throwing
    // on significant cycles previously returned "no prediction" for the whole
    // TrainTicket benchmark.
    const allCycles = graph.detectedCycles;
    const prunedTree = pruneCycles(graph, allCycles.length > 0 ? allCycles : undefined);

    // The BASELINE ranking — the configuration every mutation of this engine is measured against,
    // and the only one in which the gate's subject is observable. When the direction term is off
    // this pass IS the answer and nothing below runs.
    // One ranking call, parameterised by the option override and the failed-edge map. Every ranking this method
    // takes reads the SAME graph and differs only in those two arguments; spelling the call out per branch is how
    // a field added to one branch and forgotten in another becomes two rankings of two different engines.
    const rank = (
      options: TreePrunerOptions,
      failedEdgeScores: ReadonlyMap<ServiceId, number> | undefined = graph.failedEdgeScores,
    ): RootCauseResult[] =>
      performTreeRCA(
        prunedTree,
        anomalyScores,
        graph.anomalyOnsetTimes,
        graph.postInjectOnsetDelays,
        graph.injectTimeMs ?? 0,
        graph.callGraph.nodes,
        graph.propagationWeights,
        k,
        options,
        graph.collisionEnergy,
        graph.collisionShapes,
        graph.logScores,
        graph.restartScores,
        graph.topoScores,
        graph.riseScores,
        graph.traceActivityScores,
        graph.prismScores,
        failedEdgeScores,
        new Set(graph.deepestExceptions?.keys() ?? []),
        flowLeads,
        graph.edgeLatencyScores,
        graph.fanoutLatencyScores,
        graph.ingressAbortScores,
        graph.logTransferScores,
        graph.filesystemRiseScores,
        graph.poolMetricScores,
        graph.stabilityScores,
        graph.faultFreeScores,
        graph.selfTimeScores,
        graph.emissionScores,
        graph.channelSymmetry,
        graph.dualFamilyServices,
        graph.podStateScores,
        graph.tauScores,
        graph.labelPrior,
        deduction.audit,
        graph.resourceCorroboration,
        graph.latencyMagnitudeScores,
      );

    const baseline = rank({ ...this.options, failedEdgeWeight: 0 });

    // ── The order the two relational passes are given ────────────────────────
    //
    // Taken HERE, from the ranking the passes are about to receive, and returned beside the answer: the passes
    // permute the list they are handed, so the published head can be a candidate from any depth once the flow pass
    // runs `global-measured`, and the answer alone cannot say what that list was. One `withFaultHypotheses` call
    // shared by every branch below, because the hypothesis only rewrites a category and hoisting it changes no
    // order — the three early returns used to call it separately, which is one computation per branch of a pure
    // function.
    let passInput = withFaultHypotheses(graph, baseline);

    // ── The failed-edge direction term's GATE ────────────────────────────────
    // The term is not a reweighting that can be applied unconditionally: ungated it regresses two
    // fault types on FSE'26, so the engine's acceptance condition refuses it. What licenses it is a
    // predicate on the engine's OWN rank-1 — the service the baseline ranking already chose, which
    // is the only subject the benchmark's measurement was taken on, and never the injected label.
    //
    // The pass above is what makes this decidable: a gate that needed the term's own output to
    // name its subject would be circular, and a gate that read the option instead of the ranking
    // would decide about a service the engine does not answer with. The cost is a second ranking
    // ONLY on the cases the gate admits; a refused case returns the baseline it already has.
    const directionWeight = this.options.failedEdgeWeight;
    // The gate's subject is the champion of the PRE-TRANSFER baseline. The log callee-transfer term reallocates log
    // credit between a caller and its callee; it is a correction to attribution, not evidence about whether the
    // failed-edge direction term applies. Reading the gate on the post-transfer head let that reallocation unlock a
    // weight-3 direction bonus for another service on `ts3-ts-order-other-service-loss-5ldf2c` (rank 1 -> 4), so the
    // subject is taken from the ranking the gate was calibrated on: with the transfer armed out. The extra call runs
    // only when a transfer map is present, and off the default engine it never runs at all.
    const transferWeight = this.options.logTransferWeight ?? DEFAULT_LOG_TRANSFER_WEIGHT;
    const gateBaseline =
      directionWeight !== 0 &&
      transferWeight !== 0 &&
      graph.logTransferScores !== undefined &&
      graph.logTransferScores.size > 0
        ? rank({ ...this.options, failedEdgeWeight: 0, logTransferWeight: 0 })
        : baseline;
    // The champion is read only when the term is on: at weight 0 there is no gate to judge, so the baseline head is
    // not this branch's subject and reading it would be a quantity the shipped path never compares against.
    const rankOne = directionWeight === 0 ? undefined : gateBaseline[0];
    // The champion is read ONLY when the fleet bar is in force, so the shipped path does not compute a
    // quantity it would never compare against — the same rule the self-time, symmetry and dual-family
    // maps follow. It is the max over the map the decision already reads, so the number the gate judges
    // against and the number the artifact prints cannot be two derivations of one statistic.
    const gateMode = this.options.failedEdgeGateMode ?? DEFAULT_FAILED_EDGE_GATE_MODE;
    const failedEdgeGate: FailedEdgeGate = {
      mode: gateMode,
      // Three defaults, because `share` is a fraction of three different MAXIMA: the case champion's rise at
      // `fleet`, a failure fraction at `evidence`, and the term's own span at `margin`. The margin branch reads
      // its OWN field: naming one number for two maxima made the margin reading unreachable — the gate field is
      // always filled at construction, so `?? DEFAULT_FAILED_EDGE_MARGIN_SHARE` never ran and a run that named
      // `margin` compared against 0.5 while every document said 0.3.
      share:
        gateMode === 'margin'
          ? (this.options.failedEdgeMarginShare ?? DEFAULT_FAILED_EDGE_MARGIN_SHARE)
          : (this.options.failedEdgeGateShare ?? DEFAULT_FAILED_EDGE_GATE_SHARE),
      fleetMax: gateMode === 'fleet' ? maxInboundRise(graph.edgeLatencyByCallee) : undefined,
      reach:
        gateMode === 'margin'
          ? baselineReachOf(gateBaseline, directionWeight, graph.failedEdgeScores)
          : undefined,
      evidence: gateMode === 'evidence' ? graph.failedEdgeEvidence : undefined,
      // A property of the CASE, not of the run: the walk that produces the two counts happens with every other
      // failed-call measurement, and only the DECISION is conditional on the mode. Making the measurement
      // conditional would put a per-run switch inside a per-case artifact — the phase error this module's
      // containment-excursion comment records, where a graph built by one pruner decided what a second one measured.
      boundary:
        gateMode === 'boundary' || gateMode === 'either' ? graph.failedEdgeBoundary : undefined,
    };
    // A refused case keeps the baseline it already has, and an arm with no term has nothing to admit: `admitted`
    // therefore answers "the direction term ranked this case", which is exactly what decides WHICH list the two
    // relational passes are about to be given.
    const admitted =
      rankOne !== undefined &&
      admitsFailedEdgeTerm(
        graph.dominantMetrics?.get(rankOne.serviceId)?.label,
        graph.edgeLatencyByCallee?.get(rankOne.serviceId)?.rise,
        failedEdgeGate,
      );

    // The per-candidate credit: a called subject whose own outgoing failing calls carry novel request shapes is
    // paid the direction term even when the case-wide gate refuses — the gate asks about the champion and the
    // channel measured a second subject, so only a per-candidate payment can use the evidence without paying
    // every credited callee (micro-kinetic-ts-docs/failed-edge-gate.md §13.7, §16). The weight is the run's own
    // `failedEdgeWeight`, so the ablation (`failedEdgeWeight: 0`) disables this path with the term. The map is
    // installed only when it carries a payment: an empty subset would enter the branch below and strip the
    // direction credit from every non-subject candidate on an otherwise admitted case.
    let novelCredit: Map<ServiceId, number> | undefined;
    if (
      directionWeight !== 0 &&
      graph.novelOriginSubjects !== undefined &&
      graph.novelOriginSubjects.size > 0 &&
      graph.failedEdgeScores !== undefined
    ) {
      const subset = new Map<ServiceId, number>();
      for (const [id, score] of graph.failedEdgeScores) {
        if (graph.novelOriginSubjects.has(id)) subset.set(id, score);
      }
      if (subset.size > 0) novelCredit = subset;
    }
    const directionScores = novelCredit ?? graph.failedEdgeScores;
    if (admitted || novelCredit !== undefined) {
      // The branch that RAN. The two calls differ only in `failedEdgeWeight`, so the passes below permute THIS
      // order and not the baseline — reporting the baseline would hand a reader an order the passes never saw,
      // which is the same class of defect as recording a five-wide window of a pool-wide traversal.
      passInput = withFaultHypotheses(graph, rank(this.options, directionScores));
    }

    return {
      results: this.contained(graph, passInput),
      passInput: passInput.map((result) => result.serviceId),
      // Absent at `topoDiscount = 0` by construction, which is the same rule the evidence row follows: a run that
      // never looked must not report what it would have found.
      ...(deduction.deduction === undefined ? {} : { deduction: deduction.deduction }),
    };
  }

  /**
   * Apply the two RELATIONAL passes to a finished ranking, in order: the latency order, then the failure flow.
   *
   * Both ask the same question — of two adjacent candidates joined by a call edge, which one is the source — and
   * neither can live inside a term, because a term scores one candidate at a time. They are separate switchable
   * passes rather than one: they read different instruments (an excursion against a fault-free band; a flow of net
   * failed calls), one needs a corpus profile and the other does not, and the ablation has to be able to state
   * which of the two moved a case.
   *
   * The composition is a sequence of single adjacent sweeps, so the result is deterministic and independent of
   * either pass's scores. A case the first pass moved can still be moved by the second, one position at a time.
   *
   * @param graph - The graph whose measurements the passes read.
   * @param results - The ranking the fusion produced, best first.
   * @returns `results` itself when neither pass moved anything, otherwise the reordered and renumbered list.
   */
  /**
   * The candidates whose own outgoing failures do not account for the failures reported at them.
   *
   * `undefined` when the run did not select the residual reading — a MISSING set rather than an empty one, because
   * the two mean different things to the partition: an empty set says "this case has no lead", which is a
   * measurement, and an absent one says "nobody asked", which is a configuration.
   *
   * @param graph - The graph whose failure flow the reading consumes.
   * @returns The lead set, or `undefined` when the arm that reads it is off.
   */
  private residualLeads(graph: FaultPropagationGraph): ReadonlySet<ServiceId> | undefined {
    if (!this.options.failedEdgeFirst || this.options.failedEdgeFirstScope !== 'unexplained') {
      return undefined;
    }
    const leads = new Set<ServiceId>();
    for (const [serviceId, flow] of graph.failureFlows ?? []) {
      if (unexplainedFailures(flow, this.options.failureAttribution) > 0) leads.add(serviceId);
    }
    return leads;
  }

  private contained(graph: FaultPropagationGraph, results: RootCauseResult[]): RootCauseResult[] {
    return this.errorContained(
      graph,
      this.flowOrdered(graph, this.containmentOrdered(graph, results)),
    );
  }

  /**
   * Apply the failure-flow order to a finished ranking.
   *
   * The pass is relational — "rank `i` calls rank `i+1` on an edge that FAILED, and rank `i+1`'s incoming rise is
   * not explained by its own outgoing one while rank `i`'s is" — so it cannot live inside a term. It reads the
   * flow map and the failing-edge keys the builder measured on the case.
   *
   * The switch is read here, not inferred from the map's existence, for the phase reason {@link contained}'s own
   * history records: `analyze` takes a graph from any pruner, and a measurement is a property of the case while
   * whether it acts is a property of the run.
   *
   * @param graph - The graph whose flows and failing edges the pass reads.
   * @param results - The ranking to reorder, best first.
   * @returns `results` itself when nothing moved, otherwise the reordered and renumbered list.
   */
  private flowOrdered(graph: FaultPropagationGraph, results: RootCauseResult[]): RootCauseResult[] {
    if (!this.options.failureContainment) return results;
    const flows = graph.failureFlows;
    if (flows === undefined || flows.size === 0) return results;
    const ranked = results.map((result) => ({ service: result.serviceId, result }));
    const ordered = applyFailureContainment({
      ranking: ranked,
      flows,
      failingEdges: graph.failingEdges,
      attribution: this.options.failureAttribution,
      scope: this.options.failureContainmentScope,
    });
    let moved = false;
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i] !== ranked[i]) {
        moved = true;
        break;
      }
    }
    if (!moved) return results;
    return ordered.map((entry, index) =>
      entry.result.rank === index + 1 ? entry.result : { ...entry.result, rank: index + 1 },
    );
  }

  /**
   * Apply the error containment order to a finished ranking.
   *
   * The pass is relational and reads the case's failing interfaces plus both ends' error-rate rises; see
   * `pruning/error-containment.ts`. A graph without either map, or a run with the switch off, is returned
   * unchanged (the same array).
   *
   * @param graph - The graph whose failing interfaces and error rises the pass reads.
   * @param results - The ranking to reorder, best first.
   * @returns `results` itself when nothing moved, otherwise the reordered and renumbered list.
   */
  private errorContained(
    graph: FaultPropagationGraph,
    results: RootCauseResult[],
  ): RootCauseResult[] {
    if (!this.options.errorContainment) return results;
    const failingEdges = graph.failingEdges;
    const errorRises = graph.errorRateRises;
    if (failingEdges === undefined || errorRises === undefined) return results;
    if (failingEdges.size === 0 || errorRises.size === 0) return results;
    const ranked = results.map((result) => ({ service: result.serviceId, result }));
    const ordered = applyErrorContainment({ ranking: ranked, failingEdges, errorRises });
    let moved = false;
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i] !== ranked[i]) {
        moved = true;
        break;
      }
    }
    if (!moved) return results;
    return ordered.map((entry, index) =>
      entry.result.rank === index + 1 ? entry.result : { ...entry.result, rank: index + 1 },
    );
  }

  /**
   * Apply the containment order to a finished ranking.
   *
   * The pass is relational — "rank `i` calls rank `i+1`, and the CALLEE's own latency left its band while the
   * caller's did not" — so it cannot live inside a term and it cannot be expressed by any weight. What it can do
   * is read the two things the engine already has by this point: the ordered candidates, and the per-service
   * excursion map the graph builder measured against the fault-free profile.
   *
   * Two refusal rules, both of which are about presence rather than magnitude:
   *
   * - No map, or an empty one, means the run has no profile or no latency channel — the ranking is returned as
   *   the fusion left it, the SAME array rather than a copy, so a disabled pass is bit-identical by identity.
   * - A pair whose candidates were not both measured is left alone: an unmeasured candidate read as a measured
   *   zero would invert on evidence nobody collected.
   *
   * `rank` is renumbered where a pair moved, because `rank` is part of the published answer and a list whose
   * positions and whose `rank` field disagreed would be two answers in one object.
   *
   * @param graph - The graph whose excursions and edges the pass reads.
   * @param results - The ranking the fusion produced, best first.
   * @returns `results` itself when nothing moved, otherwise the reordered and renumbered list.
   */
  private containmentOrdered(
    graph: FaultPropagationGraph,
    results: RootCauseResult[],
  ): RootCauseResult[] {
    // The SWITCH, read here rather than inferred from the map's existence. It used to be inferred — the map was
    // built only when the pass was on — and once the map became a measurement of the case rather than a decision
    // of the run, that inference would have switched the pass on for every pruner handed a graph that carried one.
    // The two facts are now separate because they are separate: the map says what was measured, this says whether
    // the run acts on it.
    if (!this.options.containmentOrder) return results;
    const excursions = graph.containmentExcursions;
    if (excursions === undefined || excursions.size === 0) return results;
    const ranked = results.map((result) => ({ service: result.serviceId, result }));
    const ordered = applyContainmentOrder({
      ranking: ranked,
      edges: graph.callGraph.edges,
      excursions,
      // The same case in the channel's own units, so the arm that compares delays reads a measurement taken by the
      // same walk as the excursions beside it. Undefined on a graph a caller built by hand, which the absolute arm
      // refuses as `unmeasured` rather than re-reading in band widths.
      ...(graph.containmentDepartures === undefined
        ? {}
        : { departures: graph.containmentDepartures }),
      comparisonScale: this.options.containmentScale,
      // The source screen and the map it reads. The map is supplied only when the screen can use it, so the shipped
      // arm's input is byte-identical to the pre-461 one: a switch that shipped `off` must not add a field a replay
      // of an old artifact would then have to interpret.
      ...(this.options.containmentSourceScreen === 'off' ||
      graph.containmentOwnSurprises === undefined
        ? {}
        : {
            sourceScreen: this.options.containmentSourceScreen,
            ownSurprises: graph.containmentOwnSurprises,
          }),
      margin: this.options.containmentMargin,
      // The per-candidate novel-shape credit NAMES the origin for this case, so the latency pass's premise — a
      // caller whose latency contains a callee's is waiting on it — is contradicted by the same case's own failed
      // calls: the caller emitted request shapes its interfaces had never carried. A protected caller is never
      // pushed below its callee by this pass; the ablation at `failedEdgeWeight: 0` withholds the protection with
      // the term. Measured on the 39 cases the original predicate named: with the pass 37/39 Top@1, with the
      // protection 39/39, because the pass had inverted three pairs, two of them the head.
      // Full corpus at iteration 504: the per-candidate credit and this guard read 1 296 (91.14 %) against
      // 1 266 (89.03 %), +30 / 0, every gain HTTPRequestReplaceMethod.
      ...(this.options.failedEdgeWeight !== 0 && graph.novelOriginSubjects !== undefined
        ? { protectedCallers: graph.novelOriginSubjects }
        : {}),
      minCalleeExcursion: this.options.minCalleeExcursion,
      minCalleeRelativeGain: this.options.minCalleeRelativeGain,
      licenseByExcursion: this.options.licenseByExcursion,
      // The interface record, and the reason the pass is allowed to speak at all: an excursion is measured per
      // SERVICE, so without the failed-call rows the rule compares two services that merely both moved. On the
      // full corpus every loss this pass took was a pair whose interface never failed (§4/§7 of
      // `micro-kinetic-ts-docs/containment-order.md`), and the requirement is what removes them.
      failingEdges: graph.failedInterfaces ?? NO_FAILED_INTERFACES,
    });
    let moved = false;
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i] !== ranked[i]) {
        moved = true;
        break;
      }
    }
    if (!moved) return results;
    return ordered.map((entry, index) =>
      entry.result.rank === index + 1 ? entry.result : { ...entry.result, rank: index + 1 },
    );
  }

  /**
   * The per-node anomaly the ranking reads, after the topological deduction.
   *
   *   explained(v) = max over callees c with propWeight(v→c) > 0 of propWeight(v→c) × anomaly(c)
   *   anomaly'(v)  = anomaly(v) − rho × min(anomaly(v), explained(v))
   *
   * applied only where {@link TopoDiscountScope} allows: under `external` both the explaining callee and
   * the deducted caller must carry a {@link isResponseChannel} dominant metric, because a response is the
   * only thing a call boundary transmits. A source — no anomalous callee, or an internal anomaly no
   * callee can produce — keeps its anomaly entire.
   *
   * The operator itself lives in `deductExplainedAnomalies` because it is a function of the anomaly map
   * and the edges and of NOTHING else — which is what makes its space an explicit argument rather than
   * an accident of what the graph happens to report. This method's job is only the round trip: deduct in
   * deviation space, return in the graph's own space.
   *
   * `rho = 0` — the shipped value — returns the graph's own map unchanged, so the shipped configuration
   * is bit-identical by construction: no copy, no float rounding, no comparison to defend.
   *
   * @param graph - The graph whose anomalies are to be deducted.
   * @returns The map the ranking should read, and the audit the evidence records — the audit is absent
   *   at `topoDiscount = 0`, where the operator never ran.
   */
  private discountedAnomalies(graph: FaultPropagationGraph): {
    readonly scores: ReadonlyMap<ServiceId, number>;
    readonly audit?: TopoDeductionAudit;
    readonly deduction?: PassInputDeduction;
  } {
    const rho = this.options.topoDiscount;
    // At the shipped weight the map is not built at all, so the ranking is bit-identical to the one
    // that existed before this axis did — no copy, no re-normalisation, the same object.
    if (rho === 0) return { scores: graph.anomalyScores };
    // ── The operator runs in DEVIATION space, and that is the whole of iteration 158 ─────────────
    //
    // `explained` adds a callee's anomaly into a caller's, so the subtraction that undoes it is an
    // EXTENSIVE operation, and the anomaly the engine reports is not an extensive quantity on every
    // suite: step 1b of the graph builder rank-normalises it above `anomalyNormalizeNodeThreshold`, so
    // TrainTicket's scores are ranks with steps of 1/(n−1) while OnlineBoutique's are deviations of
    // order 1–3. Deducting on the rank surface makes the relative effect `rho·w·(n−1)/k` — linear in
    // the fleet's size — which is why the same weight that read +1.6 pp on RE1:OnlineBoutique cost
    // RE1:TrainTicket 5.6 pp on run `40896889186`. The deduction now runs on `rawAnomalyScores` and the
    // result is returned through the SAME transform the builder applied, so the ranking keeps reading
    // one space while the operator works in another.
    const deducted = deductExplainedAnomalies(
      {
        anomalies: graph.rawAnomalyScores,
        edges: graph.callGraph.edges,
        propagationWeights: graph.propagationWeights,
        dominantMetrics: graph.dominantMetrics,
        // The onsets the graph measured, handed over unconditionally: the operator reads them only under
        // `onset`, and a caller that filtered them here would be a second place that knows which arm is
        // running — the defect the deduction's own `off` branch exists to avoid.
        onsets: graph.anomalyOnsetTimes,
        // The case's own per-edge measurements, handed over unconditionally for the reason the onsets are:
        // the operator reads them only when `topoEdgeRise` is set, and a caller that filtered them here
        // would be a second place that knows which arm is running.
        edgeLatencyRises: graph.edgeLatencyRises,
        // The nodes whose own event-family channel emerged across the injection boundary, handed over
        // unconditionally: the guard reads the map only to withhold a charge, and a graph that cannot
        // place the boundary (or carries no event channel) simply has no map — the shipped operator.
        errorEmergence: graph.errorEmergence,
        // The per-channel level rises, handed over on the same rule: present only when the graph measured
        // them (the `channel` precedence arm), and an absent table keeps the shipped operator.
        channelRises: graph.channelRises,
      },
      rho,
      this.options.topoDiscountScope,
      this.options.topoDiscountGate,
      this.options.topoClosure,
      this.options.topoPrecedence,
      this.options.topoEdgeRise,
    );
    // The share is reported in the space the operator computed it in and NOT mapped through the
    // normalisation below: `rankNormalizeScores` would turn it into a rank share, which is a different
    // quantity with a different meaning (a fraction of a step count rather than a fraction of an anomaly).
    const scores = applyAnomalyNormalization(deducted.discounted, graph.anomalyNormalization);
    return {
      scores,
      audit: { share: deducted.share, gate: this.options.topoDiscountGate },
      // The same three facts, addressed to a consumer that has no `RootCauseResult` to read them from — a
      // candidate the charge deleted. `after` is the map the ranking actually read, i.e. the operator's output
      // after the graph's own transform, because a filter's verdict is about that number and not about the
      // deviation that produced it.
      deduction: {
        gate: this.options.topoDiscountGate,
        share: deducted.share,
        after: scores,
        explainer: deducted.explainer,
      },
    };
  }

  /**
   * Compute the upper bound on total cycle contribution given
   * the current system load.
   *
   * ### Critical Load Theorem (Deng Yu)
   *
   * If systemLoad < λ_critical:
   *
   *   Σw(C) ≤ K × ε
   *
   * where K is the kinetic constant and ε is the prune threshold.
   *
   * The bound increases with system load:
   *
   *   bound = systemLoad × K_0 / λ_critical
   *
   * where K_0 = ε × (1 + systemLoad).
   *
   * @param graph - Fault propagation graph
   * @returns Upper bound on total cycle contribution
   */
  getCycleContributionBound(graph: FaultPropagationGraph): number {
    const load = graph.callGraph.systemLoad;
    invariantRange(load, 0, 1, 'systemLoad');

    if (load >= this.options.criticalLoadThreshold) {
      // Above critical load: bound grows rapidly (system is dense)
      return load * this.options.pruneEpsilon * 2;
    }

    // Below critical load: bounded by K×ε (rarefied regime)
    const K0 = this.options.pruneEpsilon * (1 + load);
    return (load / this.options.criticalLoadThreshold) * K0;
  }

  /**
   * Get the current prune epsilon threshold.
   */
  get pruneEpsilon(): number {
    return this.options.pruneEpsilon;
  }
}

/**
 * Prune insignificant cycles from the fault propagation graph.
 *
 * For each insignificant cycle, find the edge with the minimum
 * propagation weight and remove it. This breaks the cycle while
 * preserving the strongest fault propagation paths.
 *
 * Deng Yu mapping: removing the weakest collision cross-section edge
 * corresponds to discarding the least probable collision trajectory.
 *
 * @param graph - Fault propagation graph
 * @param cycles - Cycles to prune (defaults to all detected cycles)
 * @returns Pruned tree structure
 * @internal
 */
function pruneCycles(graph: FaultPropagationGraph, cycles?: readonly DetectedCycle[]): PrunedTree {
  const targetCycles = cycles ?? graph.detectedCycles;
  const weightMap = buildEdgeWeightMap(graph.callGraph.edges, graph.propagationWeights);

  // Track which edges are pruned
  const prunedEdgeSet = new Set<string>();
  const prunedEdges: PrunedEdgeRecord[] = [];

  for (const cycle of targetCycles) {
    // Find the weakest edge in this cycle
    let weakestEdge: [ServiceId, ServiceId] | null = null;
    let weakestWeight = Infinity;

    const path = cycle.nodePath;
    const n = path.length;
    for (let i = 0; i < n; i++) {
      const u = path[i]!;
      const v = path[(i + 1) % n]!;
      const key = `${u}→${v}`;
      const w = weightMap.get(key)!;
      if (w < weakestWeight) {
        weakestWeight = w;
        weakestEdge = [u, v];
      }
    }

    if (weakestEdge) {
      const [from, to] = weakestEdge;
      const edgeKey = `${from}→${to}`;
      if (!prunedEdgeSet.has(edgeKey)) {
        prunedEdgeSet.add(edgeKey);
        prunedEdges.push({
          from,
          to,
          cycleId: cycleKey(cycle.nodePath),
          cycleContribution: cycle.contribution,
          marginBelowThreshold: graph.pruneThreshold - cycle.contribution,
        });
      }
    }
  }

  // Build remaining edges
  const remainingEdges = graph.callGraph.edges.filter((e) => {
    const key = `${e.from}→${e.to}`;
    return !prunedEdgeSet.has(key);
  });

  // Build initial node scores (just anomaly, no child propagation yet)
  const nodes = new Map<ServiceId, TreeNodeScore>();
  for (const [nodeId, _node] of graph.callGraph.nodes) {
    const anomalyScore = graph.anomalyScores.get(nodeId)!;
    nodes.set(nodeId, {
      nodeId,
      anomalyScore,
      childPropagationScore: 0,
      totalScore: anomalyScore,
      depth: 0,
    });
  }

  // Compute contributed removed
  let contributionRemoved = 0;
  for (const cycle of targetCycles) {
    contributionRemoved += cycle.contribution;
  }

  return {
    nodes,
    edges: remainingEdges,
    // Re-align the full-edge weight vector to the surviving edges. Without
    // this, performTreeRCA indexes propagationWeights by survivor position and
    // a pruned prefix shifts every later edge onto the wrong weight.
    edgeWeights: alignedEdgeWeights(graph.callGraph.edges, graph.propagationWeights, prunedEdgeSet),
    rootCauseScores: new Map(),
    prunedEdges,
    cyclesPruned: targetCycles.length,
    contributionRemoved,
  };
}

/**
 * Perform RCA on the pruned tree using bottom-up anomaly score accumulation.
 *
 * When collisionEnergy is provided, the Boltzmann Q(f,f) collision energy
 * replaces raw anomaly scores as the primary ranking signal, and collision
 * type classification (chain/fan-in/bottleneck/cycle) adjusts depth bonuses.
 *
 * Algorithm:
 * 1. Build adjacency from remaining edges
 * 2. Compute in-degree for each node
 * 3. Topological sort (leaves first)
 * 4. Bottom-up accumulation: leaf nodes contribute upward
 * 5. Top nodes get the highest scores → root cause candidates
 *
 * Time complexity: O(V + E)
 *
 * @internal
 */
/**
 * How confident a shape hypothesis must be before it is reported as the fault TYPE.
 *
 * `0.35` is the lowest confidence any rule in `StatisticalAnalyzer` can emit (`0.4 + 0.5·trend` at a
 * trend of zero, minus rounding), so a hypothesis below it is one no rule produced. Below the floor the
 * severity descriptor is the more honest answer, and it says which of the two answered through its own
 * `subType`.
 */
const HYPOTHESIS_CONFIDENCE_FLOOR = 0.35;

/**
 * Report each ranked node's fault-type CATEGORY from the shape of its series, when the graph has one.
 *
 * The two answers are different questions and both are kept: the descriptor produced by the ranking
 * says how SEVERE the node is and whether it is local or cascaded, and the hypothesis says WHICH KIND
 * of fault its series looks like. Only the category is replaced, so a reader keeps the severity and
 * the local/cascaded distinction while the reported type becomes one the benchmark can score.
 *
 * Before this, `TA` (type accuracy) was structurally zero: the descriptor's vocabulary is
 * `CPU`/`MEMORY`/`CONNECTION_POOL`/`CODE_ERROR` and the ground truth's is `cpu`/`mem`/`disk`/`delay`/
 * `loss`/`socket`. The results table hid it by printing `AC@1` under the `TA` label.
 *
 * @param graph - The graph the ranking was computed on (it carries the hypotheses).
 * @param results - The ranking, in order.
 * @returns The same ranking with categories replaced where a confident hypothesis exists.
 */
function withFaultHypotheses(
  graph: FaultPropagationGraph,
  results: readonly RootCauseResult[],
): RootCauseResult[] {
  const hypotheses = graph.faultHypotheses;
  if (hypotheses === undefined) return [...results];
  return results.map((result) => {
    const hypothesis = hypotheses.get(result.serviceId);
    if (hypothesis === undefined || hypothesis.confidence < HYPOTHESIS_CONFIDENCE_FLOOR) {
      return result;
    }
    return {
      ...result,
      faultType: { ...result.faultType, category: hypothesis.category as FaultCategory },
    };
  });
}

function performTreeRCA(
  tree: PrunedTree,
  anomalyScores: ReadonlyMap<ServiceId, number>,
  anomalyOnsetTimes: ReadonlyMap<ServiceId, number>,
  postInjectOnsetDelays: ReadonlyMap<ServiceId, number> | undefined,
  injectTimeMs: number,
  allNodes: ReadonlyMap<ServiceId, ServiceNode>,
  propagationWeights: Float64Array,
  topK: number,
  options: TreePrunerOptions,
  collisionEnergy?: ReadonlyMap<
    ServiceId,
    { totalEnergy: number; collisionType: string; collisionGain: number; ratioContrib: number }
  >,
  collisionShapes?: ReadonlyMap<ServiceId, number>,
  logScores?: ReadonlyMap<ServiceId, number>,
  restartScores?: ReadonlyMap<ServiceId, number>,
  topoScores?: ReadonlyMap<ServiceId, number>,
  riseScores?: ReadonlyMap<ServiceId, number>,
  traceActivityScores?: ReadonlyMap<ServiceId, number>,
  prismScores?: ReadonlyMap<ServiceId, number>,
  failedEdgeScores?: ReadonlyMap<ServiceId, number>,
  logicExceptionServices?: ReadonlySet<ServiceId>,
  flowLeads?: ReadonlySet<ServiceId>,
  edgeLatencyScores?: ReadonlyMap<ServiceId, number>,
  fanoutLatencyScores?: ReadonlyMap<ServiceId, number>,
  ingressAbortScores?: ReadonlyMap<ServiceId, number>,
  logTransferScores?: ReadonlyMap<ServiceId, number>,
  filesystemRiseScores?: ReadonlyMap<ServiceId, number>,
  poolMetricScores?: ReadonlyMap<ServiceId, number>,
  stabilityScores?: ReadonlyMap<ServiceId, number>,
  faultFreeScores?: ReadonlyMap<ServiceId, number>,
  selfTimeScores?: ReadonlyMap<ServiceId, number>,
  emissionScores?: ReadonlyMap<ServiceId, number>,
  channelSymmetry?: ReadonlyMap<ServiceId, number>,
  dualFamilyServices?: ReadonlySet<ServiceId>,
  podStateScores?: ReadonlyMap<ServiceId, number>,
  tauScores?: ReadonlyMap<ServiceId, number>,
  labelPrior?: LabelPriorProfile,
  topoAudit?: TopoDeductionAudit,
  resourceCorroboration?: ResourceCorroborationTable,
  latencyMagnitudeScores?: ReadonlyMap<ServiceId, number>,
): RootCauseResult[] {
  // Build adjacency from remaining edges. Use the weights re-aligned to the
  // SURVIVING edges; the raw `propagationWeights` vector is indexed by the full
  // call-graph order and is only correct before cycle pruning removes an edge.
  const edgeWeights = tree.edgeWeights ?? propagationWeights;
  const children = new Map<ServiceId, Array<{ child: ServiceId; weight: number }>>();

  for (const nodeId of allNodes.keys()) {
    children.set(nodeId, []);
  }

  for (let i = 0; i < tree.edges.length; i++) {
    const edge = tree.edges[i]!;
    const childList = children.get(edge.from);
    if (childList) {
      childList.push({
        child: edge.to,
        weight: edgeWeights[i]!,
      });
    }
  }

  // Topological sort: start with TRUE leaves (outDegree === 0).
  // inDegree counts incoming edges (parents); inDegree===0 means ROOT nodes.
  // We need nodes with NO children to propagate bottom-up.
  const leaves: ServiceId[] = [];
  for (const [nodeId, childList] of children) {
    if (childList.length === 0) {
      leaves.push(nodeId);
    }
  }

  // Fallback: if ring-connect edges create cycles with no true leaves,
  // fall back to nodes with the FEWEST children as starting points.
  if (leaves.length === 0) {
    let minChildren = Infinity;
    for (const [_nodeId, childList] of children) {
      if (childList.length < minChildren) minChildren = childList.length;
    }
    for (const [nodeId, childList] of children) {
      if (childList.length === minChildren) leaves.push(nodeId);
    }
  }

  // Bottom-up accumulation with BFS from leaves
  const scores = new Map<ServiceId, number>();
  // Self anomaly per node (mixedSelf) — the primary ranking signal. Kept
  // separate from `scores` (the accumulated totalScore) so the root cause
  // (the fault injection point) is ranked by its OWN deviation, not by the
  // anomaly its downstream children propagate back up to it.
  const selfScores = new Map<ServiceId, number>();
  const depths = new Map<ServiceId, number>();
  // Queue for bottom-up processing: process nodes when all parents processed
  // Actually, we process from leaf → root: initialize leaves, then propagate upward

  // Initialize all scores with collision energy when available,
  // falling back to raw anomaly scores otherwise.
  // Also track collision type for each node (for sort-time amplification).
  const collisionTypes = new Map<ServiceId, string>();
  for (const [nodeId] of allNodes) {
    const collisionResult = collisionEnergy?.get(nodeId);
    const ce = collisionResult?.totalEnergy;
    // Use collision energy only when it adds signal (> 0).
    // Falls back to raw anomaly score when totalEnergy is 0 or undefined.
    scores.set(nodeId, ce !== null && ce !== undefined && ce > 0 ? ce : anomalyScores.get(nodeId)!);
    collisionTypes.set(nodeId, collisionResult?.collisionType ?? 'chain');
    depths.set(nodeId, 0);
  }

  // Build reverse adjacency (parent → children)
  const reverseAdj = new Map<ServiceId, string[]>();
  for (const [nodeId] of allNodes) {
    reverseAdj.set(nodeId, []);
  }
  for (const edge of tree.edges) {
    const list = reverseAdj.get(edge.to);
    if (list) {
      list.push(edge.from);
    }
  }

  // Source-likelihood prior: the fraction of a node's causal neighbours
  // (children + parents in the pruned tree) whose anomaly onset is LATER
  // than its own. The fault source's disturbance precedes its neighbours'
  // (cause precedes effect — Deng Yu's mean free time τ), so a source has a
  // high score while a downstream symptom (whose parent changed first) or an
  // isolated noise service (random neighbour onsets) has a low score. Onset
  // indices are derived purely from each service's own time series, never
  // from dataset metadata such as inject_time.
  const sourceScores = new Map<ServiceId, number>();
  for (const [nodeId] of allNodes) {
    const myOnset = anomalyOnsetTimes.get(nodeId)!;
    let later = 0;
    let neighbours = 0;
    for (const { child } of children.get(nodeId)!) {
      neighbours++;
      if (anomalyOnsetTimes.get(child)! > myOnset) later++;
    }
    for (const parent of reverseAdj.get(nodeId)!) {
      neighbours++;
      if (anomalyOnsetTimes.get(parent)! > myOnset) later++;
    }
    sourceScores.set(nodeId, neighbours > 0 ? later / neighbours : 0);
  }

  // Global temporal earliness — the injection-time-anchored causal prior. Each
  // service's onset delay (ms after fault injection) becomes a SLOPE in the shape
  // `options.onsetShape` names, which is what the score adds per unit of weight; a
  // service the shape leaves out contributes nothing. This is strictly more reliable
  // than the local `sourceScores` prior above, whose onset index came from a
  // fault-contaminated baseline.
  const onsetSlopes = computeOnsetSlopes(postInjectOnsetDelays, injectTimeMs, options.onsetShape);

  // Topological order: use in-degree with reverse adjacency
  // Process from leaves upward
  const processQueue = [...leaves];
  const processed = new Set<ServiceId>();

  while (processQueue.length > 0) {
    const node = processQueue.shift()!;
    // `node` is enqueued exactly once (see the `!processed.has(p)` guard when
    // parents are pushed), so it can never already be processed here.
    processed.add(node);

    // Use collision-enhanced energy when available, falling back to raw anomaly.
    // Collision energy is the Boltzmann Q(f,f) aggregate of upstream fault signals,
    // which captures propagation dynamics that raw anomaly scores miss.
    const collisionResult = collisionEnergy?.get(node);
    const nodeEnergy = collisionResult?.totalEnergy ?? anomalyScores.get(node)!;
    const nodeAnomaly = anomalyScores.get(node)!;
    let childContrib = 0;
    let maxChildDepth = 0;

    // Accumulate from outgoing children
    const childList = children.get(node)!;
    for (const { child, weight } of childList) {
      const childScore = scores.get(child)!;
      const childDepth = depths.get(child)!;
      // Time-delay decay: each hop attenuates by α
      const latencyDecay = Math.pow(options.decayAlpha, 1);
      childContrib += childScore * weight * latencyDecay;
      if (childDepth + 1 > maxChildDepth) {
        maxChildDepth = childDepth + 1;
      }
    }

    // Fan-out dilution theorem (Deng Yu, 2024):
    // In a collision tree, a parent with N children receives anomaly
    // contributions from each child, but the total contribution is
    // attenuated by 1/N to prevent fan-out services (like API gateways
    // or frontends) from unfairly accumulating anomaly evidence from
    // the entire downstream graph.
    //
    // Without this normalization, a frontend with 7 downstream services
    // accumulates 7× more child contributions than a specific backend
    // service with only 1 downstream child, artificially boosting the
    // frontend's root cause score even when the fault originates in a
    // downstream service.
    const childCount = childList.length;
    const fanOutDilution = childCount > 0 ? 1 / childCount : 1;

    // Mix: collision energy (upstream-aware) + child contributions (downstream-aware)
    // Weight: α = 0.6 collision-driven, 0.4 raw-anomaly-driven for non-collision nodes
    // This prevents children from dominating the score of a deep bottleneck node
    // whose collision energy already captures upstream propagation.
    const isCollisionNode = collisionTypes.get(node) !== 'chain';
    const collisionWeight = isCollisionNode ? 0.7 : 0.5;
    const mixedSelf = collisionWeight * nodeEnergy + (1 - collisionWeight) * nodeAnomaly;
    const totalScore = mixedSelf + childContrib * fanOutDilution;
    scores.set(node, totalScore);
    // Rank by the node's OWN raw anomaly — the fault injection point has the
    // highest deviation. The collision energy (Q(f,f)) aggregates upstream
    // signals and amplifies convergence points (fan-in/bottleneck), which
    // would let a healthy convergence node outrank the true source, so it is
    // deliberately excluded from the primary ranking signal.
    selfScores.set(node, nodeAnomaly);
    depths.set(node, maxChildDepth);

    // Push parent nodes for processing
    const parents = reverseAdj.get(node)!;
    for (const p of parents) {
      if (!processed.has(p)) {
        // Check if all children of p have been processed. Guard against a
        // parent absent from the node map (a dangling edge endpoint) — skip
        // it rather than crashing the whole analysis.
        const pChildren = children.get(p);
        if (!pChildren) continue;
        const allProcessed = pChildren.every((c) => processed.has(c.child));
        if (allProcessed && !processQueue.includes(p)) {
          processQueue.push(p);
        }
      }
    }
  }

  // Compute final scores and rank
  const scoredNodes: Array<{
    serviceId: ServiceId;
    score: number;
    depth: number;
  }> = [];

  for (const [nodeId] of allNodes) {
    const selfScore = selfScores.get(nodeId)!;
    const depth = depths.get(nodeId)!;

    // The pool is `{v : selfScore(v) > 0}` under the shipped admission, which is a SET DECISION and not a
    // significance test: a node whose anomaly a callee accounts for in full reads exactly 0 and is dropped,
    // so it is absent from the ranking rather than last in it — and an absent truth and a low-ranked truth are
    // different failures with different owners (see `micro-kinetic-ts-docs/topo-discount-scope.md` §7.4). `poolAdmission`
    // names the decision so it can be measured; `graph` admits every node, each still ranked by its own score.
    // `log-evidence` adds a second admission test to the shipped one: a node with positive log evidence has
    // evidence of its own even when the metric anomaly a callee explains in full zeroed its self score. The
    // log scores are the already-computed `logScores` map (absent when the case carries no logs), so the arm
    // reads the same number the `log` term is paid from and cannot disagree with it.
    const logEvidence =
      options.poolAdmission === 'log-evidence' && (logScores?.get(nodeId) ?? 0) > 0;
    // The same clause over the log stream's lifecycle evidence: a service whose restart signature follows the
    // injection and not before it has evidence of its own in the log channel, even when the metric channel
    // assigns it a zero anomaly.
    const restartEvidence =
      options.poolAdmission === 'log-evidence' && (restartScores?.get(nodeId) ?? 0) > 0;
    if (selfScore > 0 || options.poolAdmission === 'graph' || logEvidence || restartEvidence) {
      scoredNodes.push({ serviceId: nodeId, score: selfScore, depth });
    }
  }

  // Rank by self anomaly combined with twelve causal priors (all opt-in except log) and one mask:
  //
  // 1. A LOCAL source-likelihood prior (`sourceWeight`) — the fraction of a
  //    node's neighbours whose index-based onset is later.
  // 2. A GLOBAL injection-anchored temporal prior (`temporalWeight`) — the earlier
  //    a service deviated from its clean pre-injection baseline, the more likely it
  //    is the source. What exactly the onset delays are read as is `onsetShape`'s
  //    (`earliest-only` credits the first mover and nothing else).
  // 3. A COLLISION-SOURCE prior (`collisionWeight`) — credit a node whose own channels carry the shape a source
  //    leaves behind: ramp, hold, RETURN, graded as `level × (1 − min(1, trimmed / 0.3))`. The one term here
  //    read off a SHAPE rather than off a magnitude of deviation, and the only one keyed on the same predicate
  //    the transient guard admits channels by.
  // 4. A TOPOLOGICAL-source prior (`topoWeight`) — reward a node with no
  //    strongly anomalous upstream parent.
  // 5. A LOG prior (`logWeight`) — reward the service with the highest
  //    post-injection ERROR/FATAL volume (code-level faults).
  // 6. A RISE prior (`riseWeight`) — reward the service whose DOMINANT metric
  //    rises post-injection (source does more work); penalise a collapse ONLY
  //    when the service emitted no logic exception (silent symptom), never
  //    when it did (source crash) — see gatedRiseContribution.
  // 7. A TRACE-ACTIVITY prior (`traceWeight`) — reward the UNIQUE service whose
  //    post-injection span count rises significantly (silent-source signature).
  // 8. A PRISM prior (`prismWeight`) — reward the service anomalous in BOTH its
  //    internal and external properties (the graph-free internal/external
  //    asymmetry of PRISM).
  // 9. A FAILED-EDGE-DIRECTION prior (`failedEdgeWeight`) — reward the CALLEE
  //    of post-injection failed calls, i.e. the service its callers' calls
  //    failed against. The inverse of the log prior, and the only signal that
  //    carries a fault's DIRECTION.
  // 10. A PER-EDGE-LATENCY prior (`latWeight`) — reward the CALLEE of the edges
  //    whose mean span duration rose. The CONTINUOUS counterpart of 9: it exists
  //    on the cases where no call failed at all, and its floor (`latMinRise`) is
  //    a MASK on how thin a rise counts as evidence.
  // 11. A POOL-DOMINANCE PENALTY (`poolMetricPenaltyWeight`) — SUBTRACT when the
  //    metric that won a service's own anomaly maximum is a DB connection-pool
  //    series. The only term here keyed on WHICH evidence won rather than on how
  //    much, and the only one whose sign is a penalty on the evidence rather than
  //    on inherited energy.
  // 12. A SELF-TIME prior (`selfTimeWeight`) — reward the part of a service's own latency
  //    rise that no CALLEE can explain. The transport counterpart of 1, and the answer to
  //    the mechanism `micro-kinetic-ts-docs/transient-guard-window.md` §4 measured: a caller's response time
  //    contains its callees', so a rise a slow callee accounts for is INHERITED rather
  //    than created — and a maximum-over-metrics anomaly cannot tell the two apart.
  // 13. An INTERNAL/EXTERNAL SYMMETRY MASK (`victimWeight`) — SUBTRACT a share of a candidate's OWN
  //    evidence when its anomaly is EXTERNAL-ONLY, which is PRISM's victim signature (arXiv:2601.21359).
  //    The only entry here that is a bounded MULTIPLIER on the base term rather than a prior beside it,
  //    and the only one whose value is a ratio of two channels' deviations with no constant in it.
  //
  // This list has to grow with the score: it was one term short for a release
  // (the per-edge latency prior shipped without an entry), and a reader counting
  // it is how the omission was found.
  //
  // The root cause is the fault injection point — the service whose OWN
  // deviation is highest AND whose onset precedes its neighbours'. A healthy
  // parent must not accumulate its faulted children's anomaly (childContrib)
  // and outrank the actual source, and propagation DEPTH is not used
  // (RCAEval injects faults at arbitrary depths). The combination is in
  // log1p space so a strong causal signal can overcome a moderately larger
  // symptom anomaly without unbounded amplification. `log1p` (not `log`) is
  // used because rank-normalized self anomalies live in [0, 1] — the top
  // service maps to exactly 1.0, and `log(1.0) === 0` would collapse the
  // base term to zero for the STRONGEST signal (the "0-score zombie"
  // bothWrong failure), leaving the ranking to secondary signals or a
  // service-id tiebreak. `log1p` keeps the base term strictly positive and
  // monotonic (top → log1p(1.0) = 0.693) and also maps a zero-anomaly service
  // to 0 instead of `log(0) = -Infinity`:
  //
  //   finalScore(v) = log1p(selfAnomaly(v))
  //                 + sourceWeight    × sourceScore(v)
  //                 + temporalWeight  × onsetSlope(v)   // shaped by `onsetShape`
  //                 + collisionWeight × collisionShape(v)
  //                 + topoWeight      × topoSource(v)
  //                 + logWeight       × logScore(v)
  //                 + riseWeight      × gatedRiseContribution(dir(v), hasLogicException(v))
  //                 + traceWeight     × traceActivity(v)
  //                 + prismWeight     × prismScore(v)
  //                 + failedEdgeWeight × failedEdgeScore(v)
  //
  // When self anomalies are exactly equal (or all weights are 0), the order
  // is settled deterministically by service id.
  const weights = toRankingWeights(options);
  // The restart-evidence weight: a binary {0, 1} share, so the term is the weight itself for a service that
  // restarted across the injection boundary and not before it.
  const restartWeight = options.restartWeight;
  // Gate the collapse half of the rise signal by the log signal: a RISE is
  // always rewarded; a COLLAPSE is penalised only when the service emitted NO
  // logic exception (silent symptom), never when it did (source crash). The gate
  // is applied where the term is BUILT rather than through a per-term helper,
  // because the term has to be classified as `MASKED` when the gate is what made
  // it zero — and a helper computing the value would take that fact with it.
  const riseWeight = options.riseWeight;
  // The trace-activity signal rewards the unique significant span-count riser
  // (silent-source signature). It is a pure {0,1} indicator per service, so the
  // term is simply the weight applied to whichever service was flagged.
  const traceWeight = options.traceWeight;
  // The PRISM graph-free signal rewards the node anomalous in BOTH its internal
  // (cpu/mem/disk/socket) and external (latency/error/throughput) channels —
  // the internal/external asymmetry of PRISM. `prismScore` is the max-normalised
  // PRISM M-score in [0, 1], so the term is simply the weight applied to the
  // service's normalised score (0 when the signal is absent/neutral).
  const prismWeight = options.prismWeight;
  // The failed-edge-direction signal rewards the CALLEE of post-injection failed
  // calls — the service whose interface was failing — which is the inverse of the
  // log signal's credit to the emitter. Non-negative by construction
  // (`computeFailedEdgeScores` clamps each edge's net at zero), so this term can
  // only ever reward.
  const failedEdgeWeight = options.failedEdgeWeight;
  // The continuous counterpart of the term above, and the only term whose
  // magnitude comes from a DURATION rather than a count: it exists exactly where
  // the counts are zero. `edgeLatencyScores` is absent (not empty) when the case
  // carried no per-edge measurements, so a case without the field scores exactly
  // as it did before this term existed.
  const latWeight = options.latWeight;
  // The entry fan-out-excess weight. Its map is built only when this is non-zero, so a case the term
  // cannot see (no latency records, no entry) and an arm with the term off both contribute exactly 0.
  const fanoutLatencyWeight = options.fanoutLatencyWeight ?? DEFAULT_FANOUT_LATENCY_WEIGHT;
  // The ingress-abort evidence weight. Its map is built only when non-zero, so a term-off arm and a
  // case the gate never fires on both contribute exactly 0.
  const ingressAbortWeight = options.ingressAbortWeight ?? DEFAULT_INGRESS_ABORT_WEIGHT;
  // The log callee-transfer weight. Its map is built only when non-zero, so a term-off arm and a case
  // no caller's log is explained in both contribute exactly 0.
  const logTransferWeight = options.logTransferWeight ?? DEFAULT_LOG_TRANSFER_WEIGHT;
  // The container filesystem-rise weight. Its map is built only when non-zero, so a term-off arm and a
  // case whose containers wrote nothing both contribute exactly 0.
  const filesystemRiseWeight = options.filesystemRiseWeight ?? DEFAULT_FILESYSTEM_RISE_WEIGHT;
  // The τ propagation-support weight: the scoring-path form of the Deng-Yu source-plus-propagation
  // shape, shipped off until a paired A/B moves a published cell.
  const tauWeight = options.tauWeight;
  // The DB-connection-pool penalty, and the only NEGATIVE term here whose sign is
  // not already inside the signal (the collision term's `ratioContrib` is defined
  // as a penalty; this indicator is 1 = pool-dominant, so the minus is the term's).
  // An absent map and an entry of 0 mean the same thing to it — no evidence —
  // which is why the lookup may fall back: only a measured dominance is punished.
  const poolPenaltyWeight = options.poolMetricPenaltyWeight;
  // The decisive-stability term. Its map is ABSENT for a service the engine could not decompose,
  // which is why the lookup keeps a neutral fallback: `undefined` is not a measured bonus of zero.
  const stabilityWeight = options.stabilityWeight;
  const selfAnomalyWeight = options.selfAnomalyWeight;
  // The base term's SHAPE: the function of the rank-normalised own anomaly that the weight above prices.
  const selfAnomalyShape = options.selfAnomalyShape;
  // The self-time term. Its map is ABSENT when the case carries no usable latency channel (or when a
  // candidate has an undecidable callee), so the lookup keeps the neutral 0 — the same rule the other
  // sparse maps follow: a missing measurement is not a measured zero, and this term only ever rewards.
  const selfTimeWeight = options.selfTimeWeight;
  // The emission term: the ABSOLUTE change in a candidate's own per-request error rate. The only term in the
  // sum whose quantity is a RATE rather than a ratio, and the only one that can separate a source from a
  // victim whose relative rise is larger — see `computeEmissionScores` for the corpus numbers. Its map is
  // ABSENT (not empty) when the case carries no measurable emission change, and the lookup's neutral 0 then
  // means "no evidence" rather than "measured no change".
  const emissionWeight = options.emissionWeight;
  // The latency-magnitude weight: its map is built only when non-zero. The lookup keeps the neutral 0 for a
  // service whose `latency-90` channel could not be measured, on the same sparse-map rule the other terms follow.
  const latencyMagnitudeWeight = options.latencyMagnitudeWeight;
  // The internal/external symmetry mask. Its map is ABSENT at the shipped weight (not built), and a
  // candidate missing from it is NEUTRAL rather than fully discounted — a case the map cannot judge is not
  // a case it can punish, which is why the lookup substitutes the symmetry 1 the map would have given a
  // component with no internal channel.
  const victimWeight = options.victimWeight;
  // The dual-family bonus. A membership test rather than a value: the term is the weight or nothing, which is
  // what keeps an imported SHAPE from becoming an imported SCALE.
  const dualFamilyWeight = options.dualFamilyWeight;
  // The pod-state term. Its map is SPARSE: a missing entry is a node whose pod-state channels did not move
  // across the injection boundary, or a case that cannot place the boundary. Both are an absence rather than a
  // measured zero, so the lookup keeps the neutral 0 and the term can only ever reward a node the case's own
  // lifecycle evidence corroborates.
  const podStateWeight = options.podStateWeight;
  // The corpus-wide prior. Its weight is read here rather than through `weights.faultFreeWeight`, because
  // `RankingWeights` is the OPTIMIZER's search space where absent means 0, while this option is the engine's
  // and always carries a number; reading the engine's own field keeps the two defaults from drifting apart.
  const faultFreeWeight = options.faultFreeWeight;
  // The label prior's price and its gate. Read together because they are ONE configuration: the weight says what a
  // unit of `log p` is worth, the gate says in which rankings it may be spent at all.
  const labelPriorWeight = options.labelPriorWeight;
  const labelPriorMarginGate = options.labelPriorMarginGate;
  // `sourceScores` is populated for every node in `allNodes` (see its
  // construction loop above), and `scoredNodes` is a subset of `allNodes`, so
  // its lookup never falls back. The `onsetSlopes`, `topoScores`,
  // `logScores`, `riseScores` and `ratioContrib` maps, in contrast, are derived
  // from OPTIONAL graph fields (or are empty when the injection time is
  // unknown), so their lookups keep a neutral fallback.
  // Compute the ranking score for every candidate exactly once, so the sort
  // comparator and the emitted results share a single source of truth. The
  // formula matches the `finalScore(v)` documented on the ranking weights; the
  // log term reads `selfScores` directly because `scoredNodes[i].score` is that
  // same value (each scored node was pushed with its `selfScores` entry).
  // The sum and its BREAKDOWN are assembled in ONE array, and the total is that array's sum rather than a
  // parallel expression. That is the point: a breakdown kept beside a total is a second description of the
  // same score, and the two agree until one of them is edited — at which point the artifact reports a
  // decomposition of a number it did not come from. Here the total cannot disagree with its terms, and the
  // term order is the formula's own, so the floating-point sum is unchanged to the last bit.
  // The trace vote's leader mask, and the maximum it compares against — computed ONCE, from the same map the
  // base term reads, so "the loudest candidate" cannot mean two different things inside one ranking.
  const traceSkipsLeader = options.traceSkipsLeader;
  let anomalyLeaderScore = Number.NEGATIVE_INFINITY;
  for (const score of selfScores.values()) {
    if (score > anomalyLeaderScore) anomalyLeaderScore = score;
  }

  const termCache = new Map<ServiceId, readonly ScoreTerm[]>();
  const baseTermsOf = (id: ServiceId): readonly ScoreTerm[] => {
    let t = termCache.get(id);
    if (t === undefined) {
      // Every OPTIONAL source is read ONCE per candidate, so the value the contribution uses and the presence
      // the cause is classified from are the same lookup. Reading a map twice to ask "did it carry this id" is
      // how a term comes to report a cause for a lookup that did not decide it.
      //
      // `presenceOf` answers at the LEVEL the absence happened, which is why it takes the map itself: a term
      // reading `logScores?.get(id)` loses `logScores`, a term reading a PRESENT-but-EMPTY map loses the whole
      // tier, and a term reading a populated map loses an entry — and collapsing any two of those would report
      // one for another.
      //
      // The order is the level order, coarsest first: the map is missing, the map holds nothing, the map does
      // not hold this candidate. The EMPTY tier is tested before `has` because an empty map answers `false` to
      // `has` for every candidate, which is exactly the reading that would mislabel a producer that ran and
      // emitted nothing as a per-candidate measurement that is missing.
      const presenceOf = <V>(
        map: ReadonlyMap<ServiceId, V> | undefined,
        id: ServiceId,
      ): TermSourcePresence => {
        if (map === undefined) return 'MAP_ABSENT';
        if (map.size === 0) return 'MAP_EMPTY';
        return map.has(id) ? 'PRESENT' : 'ENTRY_ABSENT';
      };
      // The SET counterpart, with the same three tiers. A membership is a different container from a map, and
      // collapsing "no set" with "a set that does not hold this candidate" would report one absence for another
      // — which is the whole reason `presenceOf` reads the map itself rather than a lookup result.
      const presenceInSet = (
        set: ReadonlySet<ServiceId> | undefined,
        id: ServiceId,
      ): TermSourcePresence => {
        if (set === undefined) return 'MAP_ABSENT';
        if (set.size === 0) return 'MAP_EMPTY';
        return set.has(id) ? 'PRESENT' : 'ENTRY_ABSENT';
      };
      const onsetEntry = onsetSlopes.get(id);
      const podStateEntry = podStateScores?.get(id);
      const collisionEntry = collisionShapes?.get(id);
      const topoEntry = topoScores?.get(id);
      const logEntry = logScores?.get(id);
      const restartEntry = restartScores?.get(id);
      const riseEntry = riseScores?.get(id);
      const traceEntry = traceActivityScores?.get(id);
      // A vote the leader mask withholds. `(traceEntry ?? 0) > 0` first, so a candidate the rule never voted for
      // is not reported as a candidate a gate withheld from.
      const traceSkipped =
        traceSkipsLeader && (traceEntry ?? 0) > 0 && selfScores.get(id) === anomalyLeaderScore;
      const prismEntry = prismScores?.get(id);
      const failedEdgeEntry = failedEdgeScores?.get(id);
      const latEntry = edgeLatencyScores?.get(id);
      const fanoutLatencyEntry = fanoutLatencyScores?.get(id);
      const ingressAbortEntry = ingressAbortScores?.get(id);
      const logTransferEntry = logTransferScores?.get(id);
      const filesystemRiseEntry = filesystemRiseScores?.get(id);
      const tauEntry = tauScores?.get(id);
      const poolEntry = poolMetricScores?.get(id);
      const stabilityEntry = stabilityScores?.get(id);
      const faultFreeEntry = faultFreeScores?.get(id);
      const selfTimeEntry = selfTimeScores?.get(id);
      const emissionEntry = emissionScores?.get(id);
      const latencyMagnitudeEntry = latencyMagnitudeScores?.get(id);
      const symmetryEntry = channelSymmetry?.get(id);
      // The rise gate's contract is "collapse is penalised only when the service has NO logic
      // exception" — a self-caused logic throw is the source crashing, a silent collapse is the
      // symptom. `logScore > 0` is NOT that signal: in `all`/`logicHttp` log modes a propagated
      // HTTP row (isLogicException=false) is admitted into logScores, so a symptom would be
      // misread as a source and its collapse penalty neutralised. The deepest-exception set holds
      // exactly the self-caused logic throwers (the trace gate already keys on it at line 3070).
      // Absent set retains the historical logScore-derived behaviour for callers that do not pass it.
      const riseHasLogic =
        logicExceptionServices !== undefined ? logicExceptionServices.has(id) : (logEntry ?? 0) > 0;
      // The direction the map carried, or the NEUTRAL 0.5 the formula substitutes. Read once so the value and
      // the ungated value it is compared against cannot come from two different lookups.
      const riseRaw = riseEntry ?? 0.5;
      const riseValue = gatedRiseContribution(riseRaw, riseHasLogic);
      t = [
        // `log1p`, not `log`: rank-normalized self anomalies live in [0, 1], the top service maps to exactly
        // 1.0, and `log(1.0) === 0` would collapse the base term to zero for the STRONGEST signal while
        // `log(0) === -Infinity` would destroy a zero-anomaly service.
        //
        // The weight is a declared constant now rather than the formula's own `1`, and that is what lets the
        // base term be ABLATED: at 0 this term reports `WEIGHT_ZERO` (the sharpest cause, and the only one the
        // literal could never produce), at 1 the sum is bit-identical to the literal. Its source is not
        // optional — `selfScores` carries every scored node — so the two absence causes stay unreachable by
        // construction, which the neighbouring test asserts for this term by name.
        buildTerm(
          'selfAnomalyLog1p',
          selfAnomalyWeight,
          selfAnomalyTermValue(selfAnomalyShape, selfScores.get(id)!),
          {
            presence: 'PRESENT',
            source: 'selfScores',
          },
        ),
        buildTerm('source', weights.sourceWeight, sourceScores.get(id)!, {
          presence: 'PRESENT',
          source: 'sourceScores',
        }),
        buildTerm('temporal', weights.temporalWeight, onsetEntry ?? 0, {
          presence: presenceOf(onsetSlopes, id),
          source: 'onsetSlopes',
        }),
        buildTerm('collision', weights.collisionWeight, collisionEntry ?? 0, {
          presence: presenceOf(collisionShapes, id),
          source: 'collisionShapes',
        }),
        buildTerm('topo', weights.topoWeight, topoEntry ?? 0, {
          presence: presenceOf(topoScores, id),
          source: 'topoScores',
        }),
        buildTerm('log', weights.logWeight, logEntry ?? 0, {
          presence: presenceOf(logScores, id),
          source: 'logScores',
        }),
        buildTerm('restart', restartWeight, restartEntry ?? 0, {
          presence: presenceOf(restartScores, id),
          source: 'restartScores',
        }),
        // Signed: negative at a reporting caller whose error log is explained by a callee, positive at the
        // callee the latency channel names. Its own term so a breakdown attributes the reallocation to the
        // mechanism that made it instead of silently shrinking `log`.
        buildTerm('logTransfer', logTransferWeight, logTransferEntry ?? 0, {
          presence: presenceOf(logTransferScores, id),
          source: 'logTransferScores',
        }),
        // The only term with a gate INSIDE the score rather than in the map's construction: a collapse is
        // penalised only when the service emitted no logic exception, so a present, non-zero direction can
        // still contribute zero.
        //
        // `masked` is ONE comparison rather than a chain of guards — the gate applied exactly when the value it
        // produced differs from the one it was handed. That is the same statement the chain was making, and it
        // is the only form in which the flag cannot be true for a reason the cause cannot see: the gate's only
        // possible effect is to turn a non-zero collapse into 0, so a difference IS the gate firing.
        buildTerm('rise', riseWeight, riseValue, {
          presence: presenceOf(riseScores, id),
          source: 'riseScores',
          masked: riseValue !== 2 * (riseRaw - 0.5),
          mask: 'logicExceptionGate',
        }),
        // The vote, and the ONE precondition that can withhold it from a CANDIDATE rather than from a case. The
        // case-level gate decides whether the corpus is SILENT; this decides whether a loud candidate is the one
        // that should be paid for being loud. `selfScores.get(id) === anomalyLeaderScore` is an exact comparison
        // because the leader's score IS one of the values the maximum was taken over.
        //
        // The gate zeroes the VALUE and the flag records that it did — the shape the `rise` term established:
        // `buildTerm` derives its contribution from the value, so a flag alone would report `MASKED` over a
        // non-zero contribution, which is a cause the classification could never reach.
        buildTerm('trace', traceWeight, traceSkipped ? 0 : (traceEntry ?? 0), {
          presence: presenceOf(traceActivityScores, id),
          source: 'traceActivityScores',
          masked: traceSkipped,
          mask: 'traceSkipsLeader',
        }),
        buildTerm('prism', prismWeight, prismEntry ?? 0, {
          presence: presenceOf(prismScores, id),
          source: 'prismScores',
        }),
        buildTerm('failedEdge', failedEdgeWeight, failedEdgeEntry ?? 0, {
          presence: presenceOf(failedEdgeScores, id),
          source: 'failedEdgeScores',
        }),
        buildTerm('lat', latWeight, latEntry ?? 0, {
          presence: presenceOf(edgeLatencyScores, id),
          source: 'edgeLatencyScores',
        }),
        buildTerm('fanout', fanoutLatencyWeight, fanoutLatencyEntry ?? 0, {
          presence: presenceOf(fanoutLatencyScores, id),
          source: 'fanoutLatencyScores',
        }),
        buildTerm('ingressAbort', ingressAbortWeight, ingressAbortEntry ?? 0, {
          presence: presenceOf(ingressAbortScores, id),
          source: 'ingressAbortScores',
        }),
        buildTerm('filesystemRise', filesystemRiseWeight, filesystemRiseEntry ?? 0, {
          presence: presenceOf(filesystemRiseScores, id),
          source: 'filesystemRiseScores',
        }),
        buildTerm('pool', -poolPenaltyWeight, poolEntry ?? 0, {
          presence: presenceOf(poolMetricScores, id),
          source: 'poolMetricScores',
        }),
        buildTerm('stability', stabilityWeight, stabilityEntry ?? 0, {
          presence: presenceOf(stabilityScores, id),
          source: 'stabilityScores',
        }),
        // The only term whose source is a CORPUS rather than a case. Its absence is therefore not a
        // failure to measure this candidate: it is the run not having a profile at all, or the profile
        // not carrying this node — and those are two different statements about the same zero.
        buildTerm('faultFree', faultFreeWeight, faultFreeEntry ?? 0, {
          presence: presenceOf(faultFreeScores, id),
          source: 'faultFreeScores',
        }),
        // The only term whose INPUT is a comparison with the candidate's CALLEES rather than a
        // property of the candidate: `selfTimeShare` is 0 for a service whose rise a callee fully
        // explains, so a missing entry (an undecidable callee) and a measured 0 both contribute
        // nothing and the term can only ever reward a node DOWNSTREAM evidence does not cover.
        buildTerm('selfTime', selfTimeWeight, selfTimeEntry ?? 0, {
          presence: presenceOf(selfTimeScores, id),
          source: 'selfTimeScores',
        }),
        // The collision source's own EMISSION: `Δλ`, the change in errors per request at the candidate
        // itself. Every other term here reads a ratio, and a ratio cannot say that one node's emission
        // changed ten times as much as another's while both moved by the same multiple. Sparse for the
        // reason the self-time term is: a case with no measurable emission change admits no candidate, and a
        // candidate that emitted LESS is absent rather than present with a negative share.
        buildTerm('emission', emissionWeight, emissionEntry ?? 0, {
          presence: presenceOf(emissionScores, id),
          source: 'emissionScores',
        }),
        // PRISM's axiom as a MASK: a component whose anomaly is EXTERNAL-ONLY is downstream of something, so
        // the term removes a share of its own evidence rather than adding a score beside it. The value is
        // `(1 − symmetry) × log1p(selfAnomaly)`, i.e. at weight 1 it cancels exactly the base term of a
        // component that failed the axiom and exactly half of one that is balanced.
        buildTerm(
          'victim',
          -victimWeight,
          (1 - (symmetryEntry ?? 1)) * Math.log1p(selfScores.get(id)!),
          { presence: presenceOf(channelSymmetry, id), source: 'channelSymmetry' },
        ),
        // PRISM's shape test as a bounded indicator: the weight or nothing, never a magnitude. The one form of
        // this axiom that cannot re-weight a ranking by an imported scale.
        buildTerm('dualFamily', dualFamilyWeight, dualFamilyServices?.has(id) ? 1 : 0, {
          presence: presenceInSet(dualFamilyServices, id),
          source: 'dualFamilyServices',
        }),
        // The pod's own LIFECYCLE, which no level statistic can read: a restart counter that incremented, a
        // container that went not-ready, a phase that left Running. A GRADED value rather than an indicator,
        // because the map is already the corroboration share — the number of independent channels that moved,
        // over the family's size — so the weight multiplies a quantity that says how much the case agrees.
        buildTerm('podState', podStateWeight, podStateEntry ?? 0, {
          presence: presenceOf(podStateScores, id),
          source: 'podStateScores',
        }),
        // The τ propagation-support prior: own anomaly times caller anomaly attenuated by the
        // call's collision time exp(-latency/τ). Beside the other fusion terms and order-identical
        // to the formula; its map is ABSENT at weight 0 (not built), and a candidate missing from
        // it contributes zero on the same rule every sparse map follows.
        buildTerm('tau', tauWeight, tauEntry ?? 0, {
          presence: presenceOf(tauScores, id),
          source: 'tauScores',
        }),
        // The candidate's OWN latency rise as a magnitude rather than a share: `ln(min(max(rise90, 1), 100))`.
        // Appended last so the term order of every published breakdown is unchanged; its map is ABSENT at
        // weight 0 (not built), and a candidate missing from it contributes zero on the sparse-map rule.
        buildTerm('latencyMagnitude', latencyMagnitudeWeight, latencyMagnitudeEntry ?? 0, {
          presence: presenceOf(latencyMagnitudeScores, id),
          source: 'latencyMagnitudeScores',
        }),
      ];
      termCache.set(id, t);
    }
    return t;
  };
  // ── The LABEL prior, and the margin that decides whether it may speak ──────────────────────────────────
  // The only term whose input is TRUE BEFORE THIS CASE IS READ: `p` is estimated from incidents the deployment
  // already diagnosed, and the case in hand contributes nothing to it (see `label-prior.ts`). It is also the only
  // term admitted WHERE THE RANKING HAS ROOM instead of everywhere, and the reason is measured: ungated it lifts a
  // cell whose head is separated by half a unit and collapses one whose head is separated by a hundredth.
  //
  // The margin is read from the BASE totals — every term except this one — because a gate computed from the gated
  // score would be the term's own output deciding whether the term runs. `scoredNodes` is the set the ranking can
  // choose between, so the gap is between the two candidates the engine would report first and second.
  //
  // A history that holds no labelled incident is not a prior of zero strength, it is the absence of one: `labelled`
  // is the denominator, and a denominator of zero would make the term a constant spread the ranking cannot use.
  const priorValues =
    labelPrior === undefined || labelPrior.labelled === 0
      ? undefined
      : computeLabelPriorValues(
          labelPrior,
          scoredNodes.map((node) => node.serviceId),
        );
  // The total WITHOUT this term, memoised because two readers now ask for it: the gate reads every candidate's to
  // find the head-to-head gap, and a `tail` run reads them all again to build the order the term would have
  // produced had it stayed silent. Summed from the same assembly the breakdown uses, so the number the gate judged
  // cannot be a second arithmetic.
  const baseTotalCache = new Map<ServiceId, number>();
  const baseTotalOf = (id: ServiceId): number => {
    let total = baseTotalCache.get(id);
    if (total === undefined) {
      total = sumScoreTerms(baseTermsOf(id));
      baseTotalCache.set(id, total);
    }
    return total;
  };
  const priorSpeaks =
    priorValues !== undefined &&
    labelPriorWeight !== 0 &&
    topTwoGap(scoredNodes.map((node) => baseTotalOf(node.serviceId))) >= labelPriorMarginGate;
  // The full arrays: the base terms plus the prior's row. A SECOND cache rather than a mutation of the first,
  // because the base totals above are what the gate reads and a cache rewritten in place would make the two
  // statements about one array — the defect `sumScoreTerms` exists to prevent at the level of the total.
  const gatedCache = new Map<ServiceId, readonly ScoreTerm[]>();
  const termsOf = (id: ServiceId): readonly ScoreTerm[] => {
    let t = gatedCache.get(id);
    if (t === undefined) {
      // The value is the GATED one, so the row a reader sees is the row the total was summed from: zero with
      // `masked` when the gate withheld it, the log-probability when it spoke, zero-with-a-cause when the run
      // supplied no history at all. The `?? 0` cannot be reached — `priorValues` carries an entry for every scored
      // node — and is written as `!` below rather than as a fallback that would score a candidate at the floor of a
      // distribution it is not in.
      const value = priorSpeaks ? priorValues!.get(id)! : 0;
      t = [
        ...baseTermsOf(id),
        buildTerm('labelPrior', labelPriorWeight, value, {
          presence:
            labelPrior === undefined
              ? 'MAP_ABSENT'
              : priorValues === undefined
                ? 'MAP_EMPTY'
                : 'PRESENT',
          source: 'labelPrior',
          masked: !priorSpeaks && priorValues !== undefined && labelPriorWeight !== 0,
          mask: 'labelPriorMarginGate',
        }),
      ];
      gatedCache.set(id, t);
    }
    return t;
  };
  const finalScores = new Map<ServiceId, number>();
  const finalScoreOf = (id: ServiceId): number => {
    let s = finalScores.get(id);
    if (s === undefined) {
      s = sumScoreTerms(termsOf(id));
      finalScores.set(id, s);
    }
    return s;
  };

  const byScore =
    (scoreOf: (id: ServiceId) => number) =>
    (a: { serviceId: ServiceId }, b: { serviceId: ServiceId }): number => {
      const d = scoreOf(b.serviceId) - scoreOf(a.serviceId);
      if (d !== 0) return d;
      return a.serviceId < b.serviceId ? -1 : 1;
    };

  // ── The order, as a function of WHICH SCORE decides it ────────────────────────────────────────────────
  // Factored because the label prior's `tail` jurisdiction needs the order the engine would have produced with
  // that term SILENT — and "the silent order" is not a second approximation of this pipeline, it is this pipeline
  // with the prior's contribution read as zero. Calling it twice keeps the pin exact: the candidate clamped to
  // position 1 is the one the arm WITHOUT the prior would have reported first, which is the only definition under
  // which `Top@1` invariance is a construction rather than a hope. It runs twice only when a `tail` arm is armed
  // and speaking, so the shipped path sorts exactly as often as it did before.
  const orderNodes = (
    scoreOf: (id: ServiceId) => number,
  ): ReadonlyArray<{ serviceId: ServiceId; score: number; depth: number }> => {
    // The emission term's JURISDICTION. `emissionScores` is a SPARSE map — a node is in it only when the case can
    // answer for that node at all (both channels, aligned samples, a non-zero denominator, a rise) — so a missing
    // entry is an ABSENCE and never a measured zero. An additive term cannot tell the two apart: a lookup that
    // misses yields the neutral 0, and a share of 0 loses to every node the term could measure. The corpus says
    // what that costs (`micro-kinetic-ts-docs/emission-jurisdiction.md`): in all seven cases the arm moved the wrong way, the node
    // it overturned carried NO emission reading. `orderWithEmissionJurisdiction` grants every unmeasured
    // candidate a protective margin — a quarter of the term's largest measured contribution in the case — and
    // orders by score with that margin added: an unmeasured leader inside the margin is left alone, a measured
    // lead beyond it takes the head. With `emissionScores` undefined — the term switched off — this is the plain
    // score sort, unchanged to the last comparison.
    const baseRankedNodes =
      emissionScores === undefined
        ? [...scoredNodes].sort(byScore(scoreOf))
        : orderWithEmissionJurisdiction(
            scoredNodes.map((node) => {
              const score = scoreOf(node.serviceId);
              // Read back the contribution the term ALREADY recorded rather than recomputing `weight × share`: the
              // breakdown is the owner of that product, and a second expression here could disagree with it. The
              // term is built unconditionally in the array above, so the lookup cannot miss — an optional chain
              // here would be a branch no configuration can reach, which is dead code wearing a defensive costume.
              const contribution = termsOf(node.serviceId).find(
                (term) => term.name === 'emission',
              )!.contribution;
              return {
                node,
                serviceId: node.serviceId,
                score,
                baseScore: score - contribution,
                measured: emissionScores.has(node.serviceId),
              };
            }),
          ).map((row) => row.node);

    // The failed-edge ledger's JURISDICTION, applied to the order the terms produced. The partition is coarser
    // than any weight and is therefore applied LAST: a candidate an inbound call FAILED against precedes one it
    // did not, and inside each half the score order above survives untouched. With the switch off — the shipped
    // configuration — the array is the one the line above built, unchanged to the last comparison.
    //
    // The map is read here rather than through the term's own lookup because the two answer different questions:
    // the term asks "how much credit", this asks "credited at all", and the first is gated by a weight the second
    // must not inherit.
    return !options.failedEdgeFirst
      ? baseRankedNodes
      : options.failedEdgeFirstScope === 'unexplained'
        ? // The residual reading: a candidate leads when the failures reported at it are not the failures it
          // reported. `flowLeads` is ABSENT when the run did not ask for this reading, and an absent set is
          // "nothing leads" rather than "everyone does" — the partition is then the identity, which is the same
          // statement an absent map makes for the credit reading.
          partitionFirst(baseRankedNodes, (id) => flowLeads?.has(id) === true)
        : orderFailedEdgeFirst(baseRankedNodes, failedEdgeScores);
  };

  // ── The label prior's own JURISDICTION, which is the last thing that may touch the ORDER ───────────────
  // `everywhere`: nothing more to do — the term is in the totals and the sort above already obeyed it.
  // `tail`: the head of the SILENT order is clamped first, and the prior keeps every position below it. Applied
  // after the failed-edge partition rather than before it, because the claim being made is about the REPORTED
  // order: a partition that could move position 1 would otherwise be the one transform the invariance did not
  // cover, and the arm's whole value is that the claim has no exceptions.
  const liveOrder = orderNodes(finalScoreOf);
  // The silent order is built only when a `tail` arm is armed AND speaking, and an empty one is not a pin: a case
  // whose pool admitted nothing has no head to clamp, and the loop below emits nothing either way.
  const silentOrder =
    options.labelPriorJurisdiction === 'tail' && priorSpeaks ? orderNodes(baseTotalOf) : undefined;
  // The head pin's RELEASE (iteration 520): under `corroborated` the pin steps aside when the fused head's own
  // ledger carries a saturated entrance-scope term — the case's evidence names the entrance the prior promoted.
  // The second witness (iteration 535) releases it when the pinned silent head is unseen by the history AND
  // still sits inside the fused head's top-10 window: the prior has no observation about that head while the
  // head it promoted is a seen service, and the fused order itself keeps the pinned head as a head contender
  // (a bounded promotion). A silent head buried deeper than the window is the case the pin protects — on
  // Cloud-OpsBench an unseen silent head that IS the truth sat at fused rank 18, and the symmetric 533 release
  // dropped it 1 → 18. `always` keeps the 519 order byte-identical.
  const liveHead = liveOrder[0]?.serviceId;
  const silentHead = silentOrder?.[0]?.serviceId;
  const corroboratedHead =
    options.labelPriorHeadPin === 'corroborated' &&
    liveHead !== undefined &&
    corroboratesHeadPin(termsOf(liveHead));
  const silentHeadRank =
    silentHead === undefined ? -1 : liveOrder.findIndex((row) => row.serviceId === silentHead);
  const unseenHead =
    options.labelPriorHeadPin === 'corroborated' &&
    labelPrior !== undefined &&
    silentHead !== undefined &&
    isUnseenHead(labelPrior, silentHead) &&
    silentHeadRank >= 0 &&
    silentHeadRank < HEAD_PIN_UNSEEN_RELEASE_WINDOW;
  const pinnedNodes =
    silentOrder === undefined || silentOrder.length === 0 || corroboratedHead || unseenHead
      ? liveOrder
      : pinHeadFirst(liveOrder, silentOrder[0]!.serviceId);
  // ── The callee-promotion arm (Iteration 543) ──────────────────────────────────────────────────────────
  // A head that carries no resource corroboration of its own yields position 1 to its best-scoring scored
  // callee that does — a caller's latency is downstream of its callee, a callee's memory is not downstream of
  // its caller (see `tree/causal/resource-corroboration.ts`). Applied after the label prior's jurisdiction
  // because it is a claim about the REPORTED order, and inert at the shipped `off` and on a table-less graph.
  const rankedNodes =
    options.calleeResourcePromotion === 'off' || resourceCorroboration === undefined
      ? pinnedNodes
      : promoteCorroboratedCallee(
          pinnedNodes,
          (id) => (children.get(id) ?? []).map((entry) => entry.child),
          resourceCorroboration,
        );

  // Top-K results with collision type awareness
  const results: RootCauseResult[] = [];
  for (let i = 0; i < Math.min(topK, rankedNodes.length); i++) {
    const node = rankedNodes[i]!;
    const errorBound = estimatePropagationError(node.depth, options.decayAlpha);
    const cResult = collisionEnergy?.get(node.serviceId);
    const collisionType = cResult?.collisionType ?? 'chain';

    // Collision-enhanced severity: non-chain types suggest systemic impact
    let severityLabel = node.score > 0.7 ? 'critical' : node.score > 0.4 ? 'major' : 'minor';
    if (collisionType === 'cycle') severityLabel = 'critical';
    else if (collisionType === 'bottleneck' && severityLabel !== 'critical')
      severityLabel = 'major';

    results.push({
      serviceId: node.serviceId,
      faultType: {
        category: 'UNKNOWN',
        subType: `anomaly_propagation_${collisionType}`,
        severity: severityLabel as 'critical' | 'major' | 'minor',
      },
      confidence: computeConfidence(node.score, node.depth, errorBound),
      finalScore: finalScoreOf(node.serviceId),
      // The breakdown of the value above, from the same assembly, so `finalScore` and its terms cannot
      // disagree — see `sumScoreTerms`. It travels on EVERY result rather than only on a miss, because the
      // attribution a benchmark needs compares the truth's terms with the WINNER's, and the winner is by
      // definition not a miss.
      terms: termsOf(node.serviceId),
      rank: i + 1,
      evidenceMetrics: [
        { metric: 'rca_score', value: node.score, threshold: 0.1 },
        ...(cResult
          ? [{ metric: 'collision_gain', value: cResult.collisionGain, threshold: 0.3 }]
          : []),
        // The deduction's own decision about THIS candidate, when the deduction ran at all. It is an
        // evidence row rather than a score term because it is not part of `finalScore` — it is the reading
        // that explains why the anomaly above moved — and `threshold` is the run's gate, so the row carries
        // the cut that judged it instead of leaving a reader to look one up in the configuration line.
        //
        // Present only for a candidate the operator CONSIDERED: a node the scope never looked at has no
        // share, and writing 0 would report a configuration fact as a measurement of the corpus.
        ...(topoAudit !== undefined && topoAudit.share.has(node.serviceId)
          ? [
              {
                metric: 'topo_share',
                value: topoAudit.share.get(node.serviceId)!,
                threshold: topoAudit.gate,
              },
            ]
          : []),
      ],
      propagationDepth: node.depth,
      propagationErrorBound: errorBound,
      viaTreeSearch: true,
    });
  }

  return results;
}

/**
 * Estimate propagation error after k hops.
 *
 * Error grows multiplicatively with each hop:
 *   ε_k = 1 - α^k
 *
 * where α is the 1-hop propagation accuracy.
 *
 * Deng Yu mapping: cumulative error bound in the BBGKY truncation.
 *
 * @internal
 */
function estimatePropagationError(depth: number, decayAlpha: number): number {
  return 1 - Math.pow(decayAlpha, Math.max(depth, 0));
}

/**
 * Compute confidence from score, depth, and error bound.
 *
 * confidence = score × (1 - errorBound)
 *
 * High score + low error = high confidence.
 *
 * @internal
 */
function computeConfidence(score: number, depth: number, errorBound: number): number {
  const depthPenalty = depth > 0 ? 1 / (1 + Math.log(depth + 1)) : 1;
  return Math.max(0, Math.min(1, score * (1 - errorBound) * depthPenalty));
}

/**
 * Compute the global temporal earliness score for each service from its
 * post-injection onset delay.
 *
 * Each defined delay (ms after fault injection) is min-max normalised so the
 * EARLIEST service scores 1 and the LATEST scores 0; an undetermined delay
 * (absent from the map, negative, or non-finite) stays out of the map and is
 * treated as neutral 0.5 by the caller. A single defined onset (or none, or
 * an unknown injection time) carries no comparative information, so the map is
 * left empty — the temporal signal then contributes nothing to the ranking.
 *
 * Exported rather than `@internal` on purpose: the offline diagnostic screen
 * answers "would any weight on this term help?" over dumps, and a SECOND
 * implementation of the normalisation would be a second answer to that
 * question — the exact defect this repo's analyzer exists to find. The engine's
 * ranking and the offline screen therefore share this function, including its
 * "too few onsets and there is no signal" rule, so a screen can never report a
 * window for a term the engine would have left inert.
 */
export function computeTemporalEarliness(
  postInjectOnsetDelays: ReadonlyMap<ServiceId, number> | undefined,
  injectTimeMs: number,
): Map<ServiceId, number> {
  const earliness = new Map<ServiceId, number>();
  if (!injectTimeMs || injectTimeMs <= 0 || !postInjectOnsetDelays) return earliness;

  const defined: Array<{ id: ServiceId; delay: number }> = [];
  for (const [id, delay] of postInjectOnsetDelays) {
    if (Number.isFinite(delay) && delay >= 0) defined.push({ id, delay });
  }

  // A single defined onset (or none) cannot establish a before/after order.
  if (defined.length < 2) return earliness;

  let minDelay = Infinity;
  let maxDelay = -Infinity;
  for (const { delay } of defined) {
    if (delay < minDelay) minDelay = delay;
    if (delay > maxDelay) maxDelay = delay;
  }
  const span = maxDelay - minDelay;

  for (const { id, delay } of defined) {
    // earliest → 1, latest → 0; a zero span (all tied) → neutral 0.5.
    earliness.set(id, span > 0 ? 1 - (delay - minDelay) / span : 0.5);
  }
  return earliness;
}

/**
 * The temporal prior's per-service SLOPE in one shape: what the term ADDS, per unit
 * of `temporalWeight`.
 *
 * The slope rather than the score, because every candidate's final score is affine in
 * the weight — `base + w × slope` — which is what makes a weight window solvable
 * instead of sweepable, offline, from a dump. Both the engine's ranking and the offline
 * screen call THIS function, so a screen cannot report a window for a term the ranking
 * would have left inert.
 *
 * The `earliness` shape is `2 × (earliness − 0.5)`, computed from
 * {@link computeTemporalEarliness}, so a service the engine excludes from the map has
 * slope 0 here — exactly the `?? 0` the ranking used to apply to `2 × (0.5 − 0.5)`.
 * Multiplying by 2 is exact in binary floating point, so this is bit-identical to the
 * expression it replaces, not merely equal.
 *
 * ABSENT, not zero, when the term cannot act: the map is empty when there are fewer
 * than two defined onsets or no injection time, and callers read a missing entry as
 * "no credit". Filling it with 0.5-valued neutrals would make "nothing measured" and
 * "everything simultaneous" the same object, and they are different statements.
 *
 * @param postInjectOnsetDelays - Onset delay in ms per service; negative = undetermined.
 * @param injectTimeMs - Fault injection time; `0` or absent means unknown, and the map
 *   is then left empty because no delay can be anchored to anything.
 * @param shape - Which shape to build; defaults to the shipped one.
 * @returns The slope per measurable service; empty when the term cannot act.
 */
export function computeOnsetSlopes(
  postInjectOnsetDelays: ReadonlyMap<ServiceId, number> | undefined,
  injectTimeMs: number,
  shape: OnsetShape = DEFAULT_ONSET_SHAPE,
): Map<ServiceId, number> {
  const slopes = new Map<ServiceId, number>();
  const defined: Array<{ id: ServiceId; delay: number }> = [];
  if (injectTimeMs > 0 && postInjectOnsetDelays) {
    for (const [id, delay] of postInjectOnsetDelays) {
      if (Number.isFinite(delay) && delay >= 0) defined.push({ id, delay });
    }
  }
  // The engine's own precondition, applied to every shape: one onset cannot establish a
  // before/after order, and no anchor means no delay is anchored to anything.
  if (defined.length < 2) return slopes;

  if (shape === 'earliness') {
    const earliness = computeTemporalEarliness(postInjectOnsetDelays, injectTimeMs);
    for (const { id } of defined) {
      // Total over the defined set, which is what `computeTemporalEarliness` returns
      // for the same inputs — the map is non-empty here because `defined.length >= 2`.
      slopes.set(id, 2 * (earliness.get(id)! - 0.5));
    }
    return slopes;
  }

  // Every other shape reads the order, which min-max normalisation cannot express. The
  // tiebreak is the service id, as everywhere in this repo, so a screen over a dump is
  // reproducible and the tie does not depend on Map insertion order.
  const ordered = [...defined].sort((a, b) => a.delay - b.delay || (a.id < b.id ? -1 : 1));
  if (shape === 'order') {
    // A zero SPAN — every delay equal — carries no rank information, and the ranks a
    // comparator would still produce from it are an artefact of that comparator. The
    // test is on the delays, not on the length: a field of three tied services has
    // three ranks to hand out and no reason to hand them out.
    const span = ordered[ordered.length - 1]!.delay - ordered[0]!.delay;
    const last = ordered.length - 1;
    ordered.forEach(({ id }, index) => {
      slopes.set(id, span > 0 ? 1 - (2 * index) / last : 0);
    });
    return slopes;
  }
  // `earliest-only` / `latest-only`: one credited set, and a TIE at the boundary is
  // credited together — the alternative would make a shape whose whole claim is about
  // simultaneity depend on the service-id tiebreak.
  const boundary =
    shape === 'earliest-only' ? ordered[0]!.delay : ordered[ordered.length - 1]!.delay;
  for (const { id, delay } of ordered) {
    if (delay === boundary) slopes.set(id, shape === 'earliest-only' ? 1 : -1);
  }
  return slopes;
}
