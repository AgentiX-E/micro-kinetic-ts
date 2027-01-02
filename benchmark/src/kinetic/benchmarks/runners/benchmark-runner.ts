/**
 * Benchmark Runner — executes RCA engine against benchmark suites.
 *
 * Orchestrates the full RCA pipeline against benchmark datasets and
 * computes standard evaluation metrics: Avg@K, Location Accuracy,
 * Type Accuracy, per-fault-type breakdown, and composite scores.
 *
 * Supports three output formats: text (human-readable), JSON (structured),
 * and HTML (interactive report).
 *
 * @module benchmarks/runners/benchmark-runner
 */

import {
  DI_TOKENS,
  type FaultPropagationGraph,
  type FaultType,
  type IContainer,
  type IFaultClassifier,
  type IRCAEngine,
  type PassInputDeduction,
  type RootCauseResult,
  type ServiceCallGraph,
  type ServiceId,
  bestHypothesisToFaultType,
} from '../../../core/index.js';

import type { TimeSeries, TraceSpan } from '../../../core/index.js';

import type { BenchmarkCase, BenchmarkSuite } from '../loaders/types.js';
import { acceptedTruthServiceIds, bestAcceptedRank } from '../loaders/types.js';

import { toFaultGraphOptions } from './fault-graph-options.js';
import { computeAvgAtKMultiLabel, computeTA } from './metrics.js';
import type { RiserVector } from './riser-vector.js';
import { riserVectorOf } from './riser-vector.js';
import { caseWeightedMean } from './suite-accuracy.js';
import type { TraceSignificance } from './trace-significance.js';
import { traceSignificanceOf } from './trace-significance.js';

/**
 * Pick the time series with the largest RELATIVE change (max/min ratio,
 * symmetric) from a service's metrics.
 *
 * The anomaly scorer is relative (log10 of max/baseline), so a metric whose
 * absolute range is small but whose relative swing is huge (a counter going
 * 0 → N) drives the score far more than a memory metric whose absolute range
 * is millions of bytes but whose relative swing is only ~2x. Picking by raw
 * value range therefore hid the metric that actually produced the anomaly.
 * Used by the failure diagnostics to surface the fault signature when the
 * ground-truth metric name is absent (e.g. RCAEval RE3's generic f1..f5).
 *
 * @internal
 */
function pickDominantMetric(series: readonly TimeSeries[] | undefined): TimeSeries | undefined {
  if (!series || series.length === 0) return undefined;
  let best: TimeSeries | undefined;
  let bestRatio = -Infinity;
  for (const ts of series) {
    const values = ts.values;
    if (values.length < 2) continue;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < values.length; i++) {
      const v = values[i]!;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    // Symmetric relative swing; guard min == 0 (a flat/idle counter).
    const denom = min > 0 ? min : max > 0 ? 1e-9 : 0;
    const ratio = denom > 0 ? Math.max(max / denom, denom / max) : 0;
    if (ratio > bestRatio) {
      bestRatio = ratio;
      best = ts;
    }
  }
  return best;
}

// ── Runner Types ──────────────────────────────────────────

/** Per-fault-type accuracy breakdown. */
export interface FaultTypeMetric {
  /** Total cases of this fault type. */
  readonly cases: number;
  /** Cases whose FIRST-ranked service is the ground truth. */
  readonly correct: number;
  /** Top-1 accuracy (0-1). This is the column the RCAEval table prints as `AC@1`. */
  readonly accuracy: number;
  /**
   * Cases whose ground truth is anywhere in the first five ranked services — `Acc@5`, a DIAGNOSTIC.
   *
   * It is not `Avg@5`. RCAEval's `Avg@5` is `(1/5)·Σ_{k=1..5} Acc@k`, so a case at rank 3 contributes
   * `3/5` and a case at rank 1 contributes `1`; a hit-at-5 count is that sum's last term alone. The two
   * coincide only when every case that is inside five is at rank one, which is why the distinction has to
   * be a field name rather than a comment.
   */
  readonly top5Correct: number;
  /** `Acc@5` ratio (0-1): the share of cases with the truth inside the first five. */
  readonly acc5: number;
  /** RCAEval's `Avg@5`: the mean over cases of `(1/5)·Σ_{k=1..5} Acc@k` (0-1). */
  readonly avg5: number;

  /** Cases whose top-1 prediction names the ground-truth FAULT TYPE. */
  readonly typeCorrect: number;
  /** Fault-type accuracy of the top-1 prediction (0-1). */
  readonly typeAccuracy: number;
}

/** A case that failed analysis. */
export interface FailedCase {
  /** Case identifier. */
  readonly caseId: string;
  /** Expected ground truth service ID. */
  readonly expectedService: string;
  /** Expected ground truth fault type. */
  readonly expectedFaultType: string;
  /** Actual top prediction (if any). */
  readonly actualTop?: string;
  /** Actual predicted fault type (if any). */
  readonly actualFaultType?: string;
  /** Error reason. */
  readonly reason: string;
  /** Per-case diagnostics (anomaly scores, predictions). */
  readonly diag?: {
    readonly gtAnomaly: number;
    readonly maxAnomaly: number;
    /**
     * The truth's 1-based position in the FULL ranking, and how many candidates that ranking has.
     *
     * The two are what make a failure block answer the only question that decides whether a cell is winnable
     * by the engine's own criterion: is the truth BELOW the candidates that beat it, or merely outside the
     * printed top five? `gtAnomaly` and `maxAnomaly` bound the answer but cannot give it — a truth at rank 6
     * of 64 and a truth at rank 64 of 64 print identical blocks today, and they call for opposite fixes.
     *
     * Measured on RE3-TrainTicket (the re3-quiet-truth benchmark note): 11 of 14 sampled misses have the truth below
     * EVERY candidate in the top five, and this pair is what says whether it is also below the rest.
     */
    readonly gtRank: number;
    readonly candidateCount: number;
    readonly topK: readonly {
      readonly serviceId: string;
      readonly confidence: number;
      /**
       * The raw ranking score this entry was ordered by.
       *
       * Carried because the ladder renders a RANKED list, and a ranked list that does not print its sort key
       * cannot be checked against itself: `confidence` folds in propagation-depth and error-bound penalties
       * for display and therefore need not decrease with rank, so a line printed from it reads as unsorted.
       */
      readonly finalScore?: number | undefined;
      readonly depth: number;
    }[];
    readonly gtInGraph: boolean;
    readonly edges: number;
    /** Ground-truth metric name (root_cause_metric or dominant metric). */
    readonly gtMetric?: string;
    /** Head/tail of the ground-truth metric time series (fault signature). */
    readonly gtMetricHead?: readonly number[];
    readonly gtMetricTail?: readonly number[];
    /** The GT's ACTUAL driving metric (highest feature-weighted deviation). */
    readonly gtDominantLabel?: string;
    readonly gtDominantHead?: readonly number[];
    readonly gtDominantTail?: readonly number[];
    /** Metrics discarded by the transient-spike guard (GT / top-1 service). */
    readonly gtTransientSkipped?: readonly string[];
    readonly top1TransientSkipped?: readonly string[];
    /** Top-3 services by raw anomaly score, for noise/symptom inspection. */
    readonly topAnomaly?: readonly { serviceId: string; score: number }[];
    /** Signature of the top-1 anomaly service's dominant metric. */
    readonly top1MetricLabel?: string;
    readonly top1MetricHead?: readonly number[];
    readonly top1MetricTail?: readonly number[];
    /**
     * Anomaly ONSET indices for the ground-truth service and the top-1
     * anomaly service, to validate whether the source (GT) changed EARLIER
     * than the symptom (top-1). If so, the onset-ordering signal can separate
     * them; if not, the onset detection needs work before re-enabling it.
     */
    readonly gtOnset?: number;
    readonly topOnset?: number;
    /**
     * Injection-anchored onset DELAYS (ms after inject_time) for the GT and
     * the top-1 anomaly service (-1 = undetermined). These reveal whether the
     * temporal causal signal placed the source EARLIER than the symptom.
     */
    readonly gtInjectDelay?: number;
    readonly topInjectDelay?: number;
    /**
     * The three auxiliary ranking signals (log volume, collision ratio, and
     * topological source) for the GT and the top-1 anomaly service, so the
     * benchmark artifacts can reveal whether each signal is helping or hurting
     * source/symptom separation. Absent when the signal is disabled or the
     * case carried no relevant data.
     */
    readonly gtLogScore?: number;
    readonly topLogScore?: number;
    readonly gtCollisionShape?: number;
    readonly topCollisionShape?: number;
    readonly gtTopoSource?: number;
    readonly topTopoSource?: number;
    /**
     * Trace span-activity rise signal diagnostics: the ground-truth service's
     * pre/post span counts and its rise ratio, plus the service with the
     * highest post/pre ratio (the signal's top candidate). Absent when the
     * case carried no trace-activity counts.
     */
    readonly gtTraceActivity?: { pre: number; post: number; ratio: number };
    readonly topTraceActivity?: { service: string; pre: number; post: number; ratio: number };
    /**
     * Raw feature-score decomposition of the GT / top-1 anomaly service's
     * dominant metric (deviation / trend / cv / burst / riseRatio / dropRatio
     * / baselineMean). Preformatted for the failure diagnostic — reveals WHY
     * one metric out-ranked another (the component that dominates), which a
     * single scalar anomaly cannot.
     */
    readonly gtBreakdown?: string;
    readonly top1Breakdown?: string;
  };
}

/** A single case's top-1 prediction, for downstream fusion analysis. */
export interface CasePrediction {
  /** Case identifier. */
  readonly caseId: string;
  /** Ground-truth service id — the corpus's FIRST declared label, the one a frequency prior is over. */
  readonly truth: string;
  /**
   * Every accepted label, when the corpus declares more than one.
   *
   * Present only for multi-label ground truth, exactly as on {@link BenchmarkGroundTruth.serviceIds}. It is
   * recorded because two consumers need it and neither can reconstruct it: `correct` is a statement about the
   * SET, and a reader that only has `truth` cannot recompute it — the archive reads 42.69% against the sets
   * and 32.28% against their first members, and those two numbers differ by 148 cases with nothing else
   * changed.
   */
  readonly accepted?: readonly string[] | undefined;
  /** The engine's top-1 prediction, or `undefined` when analysis threw. */
  readonly top1: string | undefined;
  /**
   * Whether `top1` is an accepted answer — `accepted.includes(top1)` when a set is declared, `top1 === truth`
   * otherwise. With one label the two forms are the same statement.
   */
  readonly correct: boolean;
  /**
   * The engine's top-2 prediction, or `undefined` when fewer than two
   * candidates were ranked. Used by routing analysis to measure the engine's
   * ranking margin.
   */
  readonly top2?: string | undefined;
  /** The engine's top-1 ranking `finalScore` (the raw sort value). */
  readonly top1Score?: number;
  /**
   * The engine's top-2 ranking `finalScore`, when a top-2 exists.
   */
  readonly top2Score?: number;
  /**
   * The ground truth's 1-based rank in the engine's FULL ranking, or `undefined` when the truth does not
   * appear in it at all.
   *
   * Full and not a top-K prefix, because a prefix cannot tell a truth at rank 6 from one at rank 40 — and
   * the whole difference between a RETRIEVAL problem and a RERANKING one is whether the truth appears
   * anywhere in the ranking at all. Recorded, not derived: the ranked list is the engine's own output and
   * this is where it is still in hand.
   */
  readonly truthRank?: number | undefined;
  /**
   * How many services the engine actually ranked: the size of the set `truthRank` indexes into.
   *
   * Not the graph's node count — the engine scores the graph it was handed, and that is the set a ranking
   * could have returned a member of. The denominator of the census, and the reason a retrieval count belongs
   * beside it: a truth outside this set cannot be returned by any ranking of it, however good, so the count
   * without the size would read as an engine miss.
   */
  readonly pool?: number;
  /**
   * Whether the engine threw before producing a ranking.
   *
   * Kept distinct from a miss, because a case whose analysis failed has no candidate pool to be inside or
   * outside of: reporting it as a truth absent from the pool would attribute an engine failure to the data.
   */
  readonly errored?: boolean;
  /**
   * The ground truth's OWN evidence, as the engine recorded it — present only when the truth appears in the
   * ranking, because a truth the ranking never surfaces has no score of its own to report.
   *
   * ## Why this is here rather than inferred
   *
   * `truthRank` says WHICH FAILURE a miss is (retrieval or reranking). It cannot say whether the truth was
   * rankable at all: a truth ranked 26th of 68 and a truth ranked 26th because nothing moved at its origin
   * are the same rank and completely different problems, and only one of them is a ranking problem. The
   * field that separates them is the truth's own local evidence, and the engine already computes it —
   * `rca_score`, the self-anomaly term of `finalScore(v) = log1p(selfAnomaly(v)) + Σ signalWeight × signal(v)`,
   * with the threshold it was judged against.
   *
   * **Read from the producer, not recomputed.** The threshold travels with the value so the boundary between
   * "no local evidence" and "local evidence, ranked deep" is the ENGINE'S OWN and not a constant invented
   * here: a re-derived copy of a threshold is the defect this repository keeps recording, and it would let a
   * change to the engine's own cut silently move a count that claims to be about it.
   */
  readonly truthEvidence?: TruthEvidence | undefined;
  /**
   * The truth's anomaly BEFORE the topological deduction, on the map the ranking reads.
   *
   * The field that separates the two ways a truth can be missing from the ranking, which the census has been
   * unable to tell apart: a truth that never deviated (`0`, i.e. no telemetry or no movement at its origin) and
   * a truth the deduction EXPLAINED AWAY (`> 0`, deleted by the operator and therefore absent rather than
   * last). Read from the fault graph the engine was handed, which is the pre-deduction map by construction —
   * `deductExplainedAnomalies` returns a new map and leaves the graph's own untouched.
   *
   * Absent for a truth that is not a node of this case's graph, which is a third and unrelated absence.
   */
  readonly truthAnomalyBefore?: number | undefined;
  /**
   * The truth's anomaly AFTER the topological deduction, in the SAME space as {@link truthAnomalyBefore}.
   *
   * The measurement that turns the census's `explained` from an inference into a reading. Before it existed the
   * label was derived from the pair (`before > 0` and absent ⇒ the operator deleted it), which is valid only when
   * the pool filter reads the same space the operator wrote — and it does not on a graph the builder normalised.
   * There, `rankNormalizeScores` maps the least anomalous node to exactly `0` whatever the operator did, so an
   * absent truth with a positive `before` can be a node the TRANSFORM floored rather than one the operator
   * charged. `after === 0` with a share of 1 is a deletion; `after > 0` reads 0 to the filter and is a floor.
   *
   * Absent when the engine reports no deduction, which is `topoDiscount = 0` and every engine that has none.
   */
  readonly truthAnomalyAfter?: number | undefined;
  /**
   * The deduction's own share for the truth: `min(anomaly, explained) / anomaly` in DEVIATION space.
   *
   * A RATIO, so it survives the graph's normalisation: the quantity is space-free even though the two maps it was
   * computed from are not. `1` is "a callee accounts for all of it", which at `gate = 1` is the only share the
   * shipped configuration charges; anything below is a share the gate refused and the node keeps its anomaly.
   *
   * Absent for a node the operator never considered — a scope refusal is not a measured zero — and for a truth
   * outside the graph.
   */
  readonly truthShare?: number | undefined;
  /**
   * Which callee the deduction charged the truth to, and how much it contributed.
   *
   * The identity is what separates the two populations a share of 1 cannot: a caller charged by the injected
   * service is a symptom being demoted, and a source charged by a louder callee is the operator comparing two
   * deviations measured in two different series' dispersions. The pool-absence-ledger benchmark note is the reading, and it
   * pre-registers what the pair of level rises has to look like for the second story to be the true one.
   *
   * Absent when nothing explained the truth, which is a different fact from a contribution of zero.
   */
  readonly truthExplainer?: { readonly via: ServiceId; readonly contribution: number } | undefined;
  /**
   * The WINNER's `finalScore` broken into its named terms.
   *
   * The other half of an attribution. "Which term did the truth lose on" is a question about a GAP, and a gap
   * has two sides: the truth's own breakdown (inside {@link truthEvidence}) says where it gained, and this says
   * where the candidate that beat it did. Recorded together because they are only meaningful together — a
   * breakdown of one side is a list of contributions to an unknown difference.
   *
   * Not part of `truthEvidence` deliberately: the winner is not evidence about the truth, and folding it there
   * would put a second candidate's scores under a name that promises they belong to the first.
   */
  readonly top1Terms?: readonly ScoreTerm[] | undefined;
  /**
   * EVERY ranked candidate's `finalScore`, broken into its named terms, in rank order.
   *
   * The other side of every margin, and the only field that makes a weight decision defensible from a single run.
   * The truth's terms and the winner's answer "what would it take to win this case BACK"; they cannot answer "what
   * would it cost", because on a CORRECT case the case that would be lost is the first candidate that a knob lifts
   * over the truth — and which candidate that is depends on the knob. Recording the runner-up alone bounds that
   * question against one candidate and is optimistic by construction: the weight that costs a cell a case is set by
   * whichever candidate breaks first, and on a cell with eighteen correct cases there are eighteen chances for it
   * to be a third place.
   *
   * The arrays are the engine's own, carried by reference rather than copied — the ranking already holds them, and a
   * copy would double a suite's term allocation to state something the reference states exactly.
   *
   * Absent from records written before this field existed, which a census reports as a case it could not guard
   * rather than as an infinite cap.
   */
  readonly rankedTerms?: readonly (readonly ScoreTerm[])[] | undefined;
  /**
   * The fault type this case injects, as the suite labels it (`cpu`, `delay`, `loss`, `f1` …).
   *
   * The axis a miss has to be read on, because the populations are not comparable: a `cpu` fault is a permanent
   * resource shift whose signature is a large stable deviation at the injected service, and a `loss` fault is a
   * fractional degradation that reads as a modest tail-latency rise there and a larger one at its callers. An
   * accuracy averaged over the two is moved by whichever is larger and cannot say whether a change addressed a
   * defect or exchanged one population for another.
   *
   * Absent when the suite carries no label. Kept absent rather than defaulted to a string, so a census can report
   * "unlabelled" as its own bucket instead of inventing a fault type.
   */
  readonly faultType?: string | undefined;
  /**
   * The service the TRACE-ACTIVITY term voted for on this case, or `undefined` when it abstained.
   *
   * The term pays a BINARY unit to the unique service whose span count rose while its peers held or fell
   * (`minPreCount` 500, `riseThreshold` 1.15, and `minFleetShare` 2 — the candidate must out-rise the fleet's
   * median move, which is what removes the five route-fault votes on a flat fleet). It is the only ranking term
   * whose value is a decision rather than a magnitude, and it is pinned ON for RE3 alone — where the term-gap
   * census of a previous revision reads it as the single largest cost on the blocking cell (+1.000 on 5 of
   * TrainTicket's 11 misses) while a removal arm reads the pin as worth **+10 cases** over the whole suite. Both
   * are true, and the resolution is not a weight: it is WHICH votes are wrong, which no artifact could say
   * because the diagnostics printed the highest-ratio service rather than the one the rule actually chose.
   *
   * Recorded from the graph's own `traceActivityScores`, so it cannot disagree with the contribution, and absent
   * when the term was off (`traceWeight === 0`) because then no vote exists to report — the distinction
   * `unmeasured` exists for everywhere else in these censuses.
   */
  readonly traceVote?: string | undefined;
  /**
   * Where that vote landed in the cell's per-node anomaly ranking: `1` is the largest anomaly in the cell.
   *
   * The decision above says WHAT the term chose; this says how LOUD the service it chose was. It exists because
   * the first refinement built on the decision returned a null arm — `traceSkipsLeader`, which withholds the
   * unit from the candidate holding the cell's largest self-anomaly, moved nothing on any of the nine cells
   * (RE3 61 of 90 before and after) — and a null has two causes that call for opposite next moves: the mask
   * never fired, or it fired and bought nothing. A vote at rank 1 is the only vote the mask can act on, so this
   * rank is what tells the two apart.
   *
   * Measured over `faultGraph.anomalyScores` — the same map the pruner copies into its own `selfScores` — as
   * `1 + |{v : anomaly(v) > anomaly(vote)}|`. Rank 1 therefore means "no service scored louder", which is the
   * mask's condition; on rank-NORMALISED anomalies (`rankNormalization`, the shipped configuration) the values
   * are distinct, so rank 1 identifies one service exactly as the pruner's `=== max` comparison does.
   */
  readonly traceVoteRank?: number | undefined;
  /**
   * The evidence that stood BESIDE the rise, for the vote and for the truth.
   *
   * `traceVote` says what the rule chose and `traceVoteRank` how loud it was; neither can say why the rule did not
   * choose the truth. On TrainTicket RE3 it votes 20 of 30 and is right 15, and all five wrong votes became the
   * top-1 — while the rank histogram kills every rank-shaped explanation (`atMax=2/2`: the two loudest votes are
   * both correct). What is left is a property of the CANDIDATE: a riser that is a SOURCE does more work per
   * request, a riser that is a VICTIM is re-routed traffic or a retry storm, and the two differ in the direction
   * of the failures beside them and in the size of the rise itself.
   *
   * Recorded for the truth as well as the vote, because the question is a COMPARISON and one side alone cannot
   * answer it. Absent when the term cast no vote — there is no candidate to describe — and the truth's side is
   * absent when the case carries no span counts at all, which is a different statement from a truth that emitted
   * no spans (see `riserVectorOf`).
   */
  readonly traceRiser?: TraceRiserEvidence | undefined;
  /**
   * The scale-free axis: every graph member's count change in units of its own Poisson fluctuation.
   *
   * Recorded for EVERY case that carries a trace file, not only for the cases the rule voted on. That population
   * difference is the point: the rule is silent on ten of TrainTicket RE3's thirty cases, and an axis measured
   * only where the rule spoke could not say whether a selector built on it would have spoken there.
   *
   * Absent when the case has no span counts, or when no graph member carried a pre-injection baseline. See
   * `traceSignificanceOf` for the normalisation — the drift is the unweighted median of the per-service ratios,
   * which is what keeps a fault in the fleet's largest service from normalising itself away.
   */
  readonly traceSignificance?: TraceSignificance | undefined;
}

/**
 * The two sides of one trace vote: the candidate the rule chose, and the ground truth it did not.
 *
 * A pair rather than two fields on {@link CasePrediction} so the two cannot be recorded apart — a vote described
 * without the truth beside it is a vector nobody compares, which is the state this iteration exists to end.
 */
export interface TraceRiserEvidence {
  /** The winning candidate's rise and failure direction. */
  readonly vote: RiserVector | undefined;
  /** The ground truth's, or `undefined` when the truth appears in no span of a case that does carry spans. */
  readonly truth: RiserVector | undefined;
}

export type { RiserVector } from './riser-vector.js';
export type { ServiceSignificance, TraceSignificance } from './trace-significance.js';

/**
 * The ground truth's own score and the evidence the engine recorded for it, in the engine's own terms.
 *
 * Every field is copied from the truth's {@link RootCauseResult}: `rcaScore` and `rcaThreshold` out of its
 * `evidenceMetrics` (where `rca_score` carries the threshold it was judged against), `collisionGain` when the
 * collision term contributed, and the depth and search route the ranking reported. Nothing is recomputed and
 * nothing is defaulted — an absent metric stays absent, so "the engine did not report it" is distinguishable
 * from "the engine reported zero", which is the whole reason the split below can be trusted.
 */
export interface TruthEvidence {
  /** The truth's `rca_score`: the self-anomaly term of its `finalScore`. */
  readonly rcaScore?: number | undefined;
  /** The threshold `rca_score` was judged against, AS THE ENGINE RECORDED IT. */
  readonly rcaThreshold?: number | undefined;
  /** The truth's collision contribution, when the collision term produced one. */
  readonly collisionGain?: number | undefined;
  /** The truth's `finalScore` — the value the ranking sorted by — when the pruner produced one. */
  readonly finalScore?: number | undefined;
  /**
   * The truth's `finalScore` broken into its named terms, as the pruner emitted them.
   *
   * The field that answers the question a rank cannot: WHICH term the truth lost on. `rcaScore` says the origin
   * deviated; only the breakdown says whether the loss sits in the base term or somewhere a weight could move.
   * Read from the result rather than recomputed — `sumScoreTerms(terms) === finalScore` is an invariant the
   * producer's own fence asserts, so a second sum here would be a second implementation of a value the engine
   * already publishes, and it would agree with the first until one of them was edited.
   */
  readonly terms?: readonly ScoreTerm[] | undefined;
  /** The truth's propagation depth, as the ranking reported it. */
  readonly depth: number;
  /** Whether the ranking found the truth by tree search rather than in the full graph. */
  readonly viaTreeSearch: boolean;
  /** How many evidence metrics the engine recorded for the truth. Zero is a fact, not a missing measurement. */
  readonly metricCount: number;
  /**
   * The share of the truth's own anomaly its callees accounted for, as the topological deduction measured it.
   *
   * Present only when the deduction ran (`topoDiscount ≠ 0`) AND the truth was a subject it considered: a
   * node the deduction's scope never looked at has no share, and this field stays absent rather than
   * reporting a zero it did not measure.
   *
   * ## Why the truth needs this and its post-deduction score cannot supply it
   *
   * The deduction's gate asks "was this node mostly explained by what it calls", and the artifact records
   * only the ANOMALY that decision produced. A previous revision could not choose the next gate from its own
   * artifacts for exactly that reason: the one case that blocked the arm sat at the same post-deduction
   * anomaly at every gate, so the reading said "no gate reaches it" without saying whether that was because
   * its share was above the grid's top or because something else had moved. The share is that missing
   * quantity, and it is also the only reading available on a truth the deduction removed from the candidate
   * pool entirely — such a node has no score at all, because a fully explained one is not a candidate.
   */
  readonly topoShare?: number | undefined;
  /**
   * The gate the share was compared with, in [0, 1].
   *
   * Recorded beside the value rather than left to the run's configuration line because a share means nothing
   * without it: 0.62 is charged at a gate of 0.5 and refused at 0.75. The pair is the operator's whole
   * statement about this candidate — "how much was explained" and "what had to be explained to count".
   */
  readonly topoGate?: number | undefined;
}

/**
 * WHY a term contributed exactly zero — one value per mechanism the ranking formula actually has.
 *
 * A literal mirror of the core package's union of the same name, for the reason {@link TruthEvidence} gives
 * about the shape it is nested in: this project does not depend on the core package, so the members are copied
 * and the agreement of the two declarations is fenced by test rather than assumed.
 */
export type TermZeroCause =
  | 'WEIGHT_ZERO'
  | 'INPUT_MAP_ABSENT'
  | 'INPUT_MAP_EMPTY'
  | 'INPUT_ENTRY_ABSENT'
  | 'MASKED'
  | 'VALUE_ZERO';

/**
 * One named contribution to a ranking score, already multiplied by its weight.
 *
 * A literal mirror of the core package's `ScoreTerm`, for the reason {@link TruthEvidence} gives about the shape
 * it is nested in: this project does not depend on the core package, so the shape is copied and the agreement of
 * the two declarations is fenced by test rather than assumed.
 */
export interface ScoreTerm {
  /** The term's name, as the ranking formula spells it. */
  readonly name: string;
  /** Its contribution to the total score, weight already applied. May be negative. */
  readonly contribution: number;
  /** Present only when `contribution === 0`, naming the mechanism that made it zero. */
  readonly cause?: TermZeroCause;
  /** For every `INPUT_*` cause: the OPTIONAL source that was absent, so the field is named. */
  readonly source?: string;
  /** For `MASKED`: the gate that forced the zero. */
  readonly mask?: string;
  /** The weight the formula multiplied by, sign included; present only when the term read a measurement. */
  readonly weight?: number;
  /** The term's contribution per unit of {@link weight}; present exactly where {@link weight} is. */
  readonly slope?: number;
}

/**
 * Extract the ground truth's own evidence from the ranking it appears in.
 *
 * **The precondition is real rather than defensive, and it is stated here because the obvious guards are arms no
 * input can reach.** Its only caller has already established `at >= 0` by finding the truth with `findIndex`, and
 * that same search makes `ranking[at]` a valid element — so an `at < 0` branch and a `ranking[at] === undefined`
 * branch would both be dead code, which the coverage gate then reports as uncovered arms (the lesson `median()` in
 * `benchmarks/src/loss-census.ts` records). The index assertion is therefore the whole guard, and it is the same
 * one `median()` uses on a sorted array whose non-emptiness its caller established.
 *
 * @param ranking - The engine's full ranked output.
 * @param at - The truth's 0-based index in `ranking`. MUST be `>= 0`, i.e. the truth IS in the ranking.
 * @returns The evidence recorded for the truth at that index.
 */
/**
 * The service the trace-activity rule voted for, when it voted at all.
 *
 * The scores are `0` or `1` per service and the rule is defined to award the unit to a UNIQUE riser — zero or
 * several candidates stay neutral — so a second `1` would be a defect in the producer rather than a tie to break.
 * A caller that finds one reads the vote; a caller that finds none reads `undefined` and reports an abstention.
 *
 * @param scores - The graph's own per-service trace-activity scores.
 */
function traceVoteIn(scores: ReadonlyMap<string, number> | undefined): string | undefined {
  let vote: string | undefined;
  for (const [serviceId, score] of scores ?? []) {
    if (score <= 0) continue;
    if (vote !== undefined) return undefined;
    vote = serviceId;
  }
  return vote;
}

/**
 * The anomaly rank of one candidate, `1` being the loudest, or `undefined` when either side is unmeasured.
 *
 * `1 + |{v : anomaly(v) > anomaly(vote)}|`, counted with `>` rather than `>=` so a tie shares a rank instead of
 * inventing an order — and over the whole map rather than a sorted copy, because the only question asked of it
 * is "did anything score louder", which is a count and not a sort.
 *
 * @param scores - The graph's own per-node anomaly scores.
 * @param id - The candidate to place, when the case produced a vote.
 * @returns The rank, or `undefined` for no vote or no entry.
 */
function anomalyRankIn(
  scores: ReadonlyMap<string, number> | undefined,
  id: string | undefined,
): number | undefined {
  if (scores === undefined || id === undefined) return undefined;
  const own = scores.get(id);
  if (own === undefined) return undefined;
  let rank = 1;
  for (const score of scores.values()) {
    if (score > own) rank += 1;
  }
  return rank;
}

function truthEvidenceIn(ranking: readonly RootCauseResult[], at: number): TruthEvidence {
  const hit = ranking[at]!;
  const metric = (name: string): number | undefined =>
    hit.evidenceMetrics.find((m) => m.metric === name)?.value;
  const threshold = hit.evidenceMetrics.find((m) => m.metric === 'rca_score')?.threshold;
  // The deduction's own row, when the engine wrote one. Its threshold is the run's gate, so the value and
  // the cut that judged it are read from the SAME row — a gate taken from the configuration instead would
  // be a second source for the number that decided, and the two could disagree after a configuration change.
  const topo = hit.evidenceMetrics.find((m) => m.metric === 'topo_share');
  return {
    rcaScore: metric('rca_score'),
    rcaThreshold: threshold,
    collisionGain: metric('collision_gain'),
    finalScore: hit.finalScore,
    // Copied through untouched: the breakdown is the producer's, and this record's job is to carry it rather
    // than to re-derive, re-name or re-sign any part of it.
    terms: hit.terms,
    depth: hit.propagationDepth,
    viaTreeSearch: hit.viaTreeSearch,
    metricCount: hit.evidenceMetrics.length,
    // Absent rather than zero when the engine wrote no row: a deduction that did not run and a deduction
    // that found nothing to explain are different facts about different objects.
    ...(topo === undefined ? {} : { topoShare: topo.value, topoGate: topo.threshold }),
  };
}

/**
 * One diagnosed case, handed to a {@link CaseDiagnosticSink}.
 *
 * Carries the three objects the engine produced and nothing else: the case it scored, the graph it
 * built, and the ranking it returned. A sink that needs a per-service magnitude re-derives it from
 * these, which is the point — a runner that pre-chewed them would be a second implementation of the
 * scoring it just delegated.
 */
export interface DiagnosedCaseRecord {
  readonly case: BenchmarkCase;
  /** The graph the engine built and ranked over — the input to every diagnostic. */
  readonly graph: FaultPropagationGraph;
  readonly ranking: readonly RootCauseResult[];
  /**
   * The call graph the engine consumed, AFTER any trace-topology refinement.
   *
   * Not `case.callGraph`: a runner with trace validation enabled prunes and discovers edges before
   * scoring, and a diagnostic that reported the pre-refinement graph would describe a topology the
   * ranking never saw.
   */
  readonly callGraph: ServiceCallGraph;
  /**
   * The order the engine's RELATIONAL PASSES were handed, when the engine reports it.
   *
   * ABSENT means the engine cannot say — not "the same as `ranking`". The two are different lists by construction:
   * a relational pass permutes the list it receives, so a consumer that re-walked such a pass over `ranking` would
   * be examining its own answer, and would report that the pass never fired. That is what a census of the
   * containment sweep did before this field existed: zero inversions on a corpus where sixteen heads moved.
   */
  readonly passInput?: readonly ServiceId[] | undefined;
  /**
   * The engine's topological deduction, when it ran one.
   *
   * Handed to the sink beside the ranking because it is the only account of a candidate the charge deleted: such a
   * node has no `RootCauseResult`, so every per-candidate field downstream is unavailable for exactly the
   * population a deletion is about. Absent means the engine reports no deduction — either it has none or its
   * weight is zero — and a consumer must not read that absence as "nothing was deleted".
   */
  readonly deduction?: PassInputDeduction | undefined;
}

/**
 * A per-case hook, called once per SUCCESSFULLY diagnosed case.
 *
 * A case whose analysis threw is not handed over, because there is no graph and no ranking to
 * report — and a record with an empty graph would read, in every downstream analysis, as a case the
 * engine scored and got wrong rather than one it never scored.
 */
export type CaseDiagnosticSink = (record: DiagnosedCaseRecord) => void;

/** Result of running a single benchmark suite. */
export interface RunResult {
  readonly suiteName: string;
  /** Total cases run. */
  readonly totalCases: number;
  /** Average accuracy at Top-1. */
  readonly avgTop1: number;
  /** Average accuracy at Top-3. */
  readonly avgTop3: number;
  /** Average accuracy at Top-5. */
  readonly avgTop5: number;
  /** Location accuracy (predicted service matches ground truth). */
  readonly locationAccuracy: number;
  /** Type accuracy (predicted fault type matches ground truth). */
  readonly typeAccuracy: number;
  /** Per-fault-type breakdown. */
  readonly perFaultType: Map<string, FaultTypeMetric>;
  /** Cases that failed. */
  readonly failures: readonly FailedCase[];
  /** Per-case top-1 predictions, aligned with case order. */
  readonly casePredictions: readonly CasePrediction[];
  /** Total execution time in milliseconds. */
  readonly duration: number;
}

/**
 * Fold several results of the SAME suite into one.
 *
 * The runner answers one `RunResult` per `runSuite` call, and the RCAEval path calls it once per MEMORY SLICE of
 * a cell rather than once per cell: a case there is 47–86 MB of parsed telemetry (17 000 log rows, 10 000 spans,
 * 100 000 metric points) and the container's ceiling is 8 GiB, so a 90-case group cannot be resident at once. A
 * noisier budget would have made this function unnecessary; the budget is real, so slicing a cell has to be a
 * rewrite of the ORDER a cell is processed in and of nothing else.
 *
 * That is exactly what this function is for, and why every field is reconstructible rather than approximable:
 *
 * - `totalCases`, `duration` and each `perFaultType` count are COUNTS — added.
 * - `avgTop1`, `avgTop3`, `avgTop5`, `locationAccuracy`, `typeAccuracy`, `acc5` and `typeAccuracy` are ratios
 *   over those counts — recomputed from the sums, never averaged. An unweighted mean of two slices' rates is a
 *   different number whenever the slices have different sizes, which is the whole population being sliced into
 *   uneven remainders.
 * - `avg5` (RCAEval's `Avg@5`) is the one field with no count beside it, so its SUM is recovered as
 *   `avg5 × cases` before being divided by the total. The recovery is exact up to floating point because the
 *   per-slice value was produced by exactly that division.
 * - `failures` and `casePredictions` are per-case RECORDS — concatenated in slice order, which is the case
 *   order, so the merged list is the list a single call would have produced.
 *
 * @param results - Slice results of one suite, in slice order. Must be non-empty.
 * @returns The result a single `runSuite` over the whole suite would have produced.
 */
export function mergeRunResults(results: readonly RunResult[]): RunResult {
  const first = results[0];
  if (first === undefined) throw new Error('mergeRunResults needs at least one slice');

  const totalCases = results.reduce((sum, r) => sum + r.totalCases, 0);
  const weighted = (pick: (r: RunResult) => number): number =>
    caseWeightedMean(results.map((r) => ({ accuracy: pick(r), cases: r.totalCases })));

  const perFaultType = new Map<string, FaultTypeMetric>();
  for (const r of results) {
    for (const [faultType, m] of r.perFaultType) {
      const seen = perFaultType.get(faultType);
      if (seen === undefined) {
        perFaultType.set(faultType, m);
        continue;
      }
      const cases = seen.cases + m.cases;
      const correct = seen.correct + m.correct;
      const top5Correct = seen.top5Correct + m.top5Correct;
      const typeCorrect = seen.typeCorrect + m.typeCorrect;
      perFaultType.set(faultType, {
        cases,
        correct,
        accuracy: correct / cases,
        top5Correct,
        acc5: top5Correct / cases,
        // `avg5` is a MEAN with no count of its own beside it, so the sum is recovered before the fold. See
        // the docblock: the per-slice mean was produced by dividing that same sum by that same `cases`.
        avg5: (seen.avg5 * seen.cases + m.avg5 * m.cases) / cases,
        typeCorrect,
        typeAccuracy: typeCorrect / cases,
      });
    }
  }

  return {
    suiteName: first.suiteName,
    totalCases,
    avgTop1: weighted((r) => r.avgTop1),
    avgTop3: weighted((r) => r.avgTop3),
    avgTop5: weighted((r) => r.avgTop5),
    locationAccuracy: weighted((r) => r.locationAccuracy),
    typeAccuracy: weighted((r) => r.typeAccuracy),
    perFaultType,
    failures: results.flatMap((r) => r.failures),
    casePredictions: results.flatMap((r) => r.casePredictions),
    duration: results.reduce((sum, r) => sum + r.duration, 0),
  };
}

/** Complete benchmark report across all suites. */
export interface CompleteBenchmarkReport {
  /** Individual suite results. */
  readonly suiteResults: readonly RunResult[];
  /** Aggregated total cases. */
  readonly totalCases: number;
  /** Aggregated Avg@1. */
  readonly aggregateAvgTop1: number;
  /** Aggregated Avg@5. */
  readonly aggregateAvgTop5: number;
  /** Aggregated location accuracy. */
  readonly aggregateLA: number;
  /** Aggregated type accuracy. */
  readonly aggregateTA: number;
  /** Total failures across all suites. */
  readonly totalFailures: number;
  /** Total execution time in milliseconds. */
  readonly totalDuration: number;
  /** Timestamp of the report. */
  readonly timestamp: string;
}

// ── Benchmark Runner ──────────────────────────────────────

/**
 * Benchmark Runner — executes RCA analysis on benchmark suites.
 *
 * Uses the DI container to resolve the RCA engine and runs
 * benchmark cases, tracking accuracy metrics and generating reports.
 *
 * @example
 * ```typescript
 * const container = createDefaultContainer();
 * const runner = new BenchmarkRunner(container);
 * const result = runner.runSuite(mySuite);
 * const report = runner.generateReport([result], 'json');
 * ```
 */
/**
 * Trace topology validation options for BenchmarkRunner (I9).
 */
export interface TraceValidationOptions {
  /** Enable trace-based topology validation. Default: false. */
  enabled: boolean;
  /** Prune edges not observed in any trace span. Default: true. */
  pruneUnobserved?: boolean;
  /** Discover new edges from trace parent→child patterns. Default: true. */
  discoverNewEdges?: boolean;
  /** Minimum call frequency to keep an edge. Default: 1. */
  minCallFrequency?: number;
  /** Trace spans from the anomaly period. */
  spans: readonly TraceSpan[];
}

export class BenchmarkRunner {
  private readonly container: IContainer;
  private readonly classifier: IFaultClassifier | undefined;

  /** Trace topology validation options (I9). */
  private readonly traceOptions?: {
    readonly enabled: boolean;
    readonly pruneUnobserved: boolean;
    readonly discoverNewEdges: boolean;
    readonly minCallFrequency: number;
    readonly spans: readonly TraceSpan[];
  };
  /**
   * Whether to forward the case's fault injection time to the RCA engine.
   *
   * The fault injection time (`benchCase.injectTime`) anchors the engine's
   * temporal causal onset signal — the same "detected anomaly / alert time"
   * input that the RCAEval framework passes to every published baseline. Set
   * to `false` to measure the engine's performance WITHOUT that signal, i.e.
   * the production-transferable, dataset-decoupled number.
   */
  private readonly useInjectTime: boolean;

  /**
   * @param container - DI container with at least RCA_ENGINE registered.
   * @param classifier - Optional fault type classifier. When provided, the runner
   *                     enriches each engine prediction with a classifier-generated
   *                     faultType based on per-service metric data, enabling
   *                     meaningful Type Accuracy (TA) computation.
   * @param traceValidation - Optional trace topology validation (I9). When enabled,
   *                          the runner first augments the call graph using distributed
   *                          trace span data to prune noise edges and discover missing
   *                          causal links.
   * @param useInjectTime - Forward the fault injection time to the engine (default
   *                        true, matching the RCAEval baseline protocol).
   */
  constructor(
    container: IContainer,
    classifier?: IFaultClassifier,
    traceValidation?: TraceValidationOptions,
    useInjectTime = true,
  ) {
    this.container = container;
    this.classifier = classifier;
    this.useInjectTime = useInjectTime;
    this.traceOptions = traceValidation?.enabled
      ? {
          enabled: true,
          pruneUnobserved: traceValidation.pruneUnobserved ?? true,
          discoverNewEdges: traceValidation.discoverNewEdges ?? true,
          minCallFrequency: traceValidation.minCallFrequency ?? 1,
          spans: traceValidation.spans,
        }
      : undefined;
  }

  /**
   * Run a single benchmark suite and return metrics.
   *
   * @param suite - The benchmark suite to run.
   * @param onDiagnosedCase - Optional per-case hook, handed the case, the graph the engine built and
   *   the ranking it returned. It is how a runner emits a diagnostic dump without owning the format:
   *   the assembler lives beside the dump's formatter, and this runner only forwards what it already
   *   has in hand.
   * @returns RunResult with all computed metrics.
   */
  async runSuite(suite: BenchmarkSuite, onDiagnosedCase?: CaseDiagnosticSink): Promise<RunResult> {
    const startTime = Date.now();
    const engine = this.container.resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE);
    const topK = 5;
    /**
     * How many candidates the engine is asked to rank — the WHOLE candidate set, not the top five.
     *
     * `topK` above is the REPORTING width and stays 5: the metrics read prefixes of the ranking and the first
     * element, so widening the call cannot move them. But the loss census needs the truth's rank wherever it
     * falls and the size of the set it fell in, and neither survives a five-element slice: a truth at rank 6
     * is indistinguishable from one at rank 400, and the difference between those is most of a reranking
     * fix's value.
     *
     * Bounded by the graph the engine was handed rather than by a constant, because a constant is a silent
     * cap: the audit of this benchmark records telemetry exposing 12 to 70 services per system, and a hard
     * number above that would be correct today and quietly wrong the moment a system grew past it. `pool` in
     * each census record is what the engine actually ranked, so a shortfall is visible in the artifact rather
     * than inferred from the call.
     */
    const rankingCaptureDepth = (graph: { readonly nodes: ReadonlyMap<string, unknown> }): number =>
      Math.max(topK, graph.nodes.size);

    // Collect all predictions and ground truths
    const predictions: RootCauseResult[] = [];
    /**
     * The ACCEPTED SET per case, aligned with `predictions` by push order.
     *
     * One array, not a `truthServiceIds` beside it: every accuracy the run reports is scored against the
     * accepted set, so a parallel single-label array would be state nothing reads — which is exactly the
     * shape of dead weight the registers hunt. It was that array until the set rule was applied here.
     */
    const acceptedPerCase: string[][] = [];
    const truthFaultTypes: string[] = [];
    const failures: FailedCase[] = [];
    // Full ranked service-ID list per case (for correct Avg@K computation).
    // Aligned with `predictions` and `acceptedPerCase` by push order.
    const caseRankedPredictions: string[][] = [];
    // Per-case top-1 record (caseId / truth / top1), aligned with the cases,
    // for downstream fusion-ceiling analysis. Populated once per case — in the
    // success path and in the catch path — so the length always equals
    // `suite.cases.length`.
    const casePredictionRecords: CasePrediction[] = [];

    // Per-fault-type tracking
    // Four counters per fault type, because the table prints four rows. `correct` is Top-1,
    // `top5` is a hit anywhere in the first five (RCAEval's `Avg@5` numerator), and `type` is the
    // top-1 prediction naming the ground-truth fault type. They were one counter until the printed
    // `Avg@5`/`LA`/`TA` rows were found to be the `AC@1` column reprinted.
    const faultTypeTracker = new Map<
      string,
      { cases: number; correct: number; top5: number; avg5: number; type: number }
    >();

    for (const benchCase of suite.cases) {
      // Scoped before try so catch block can access diagnostic data
      let gtAnomaly = 0;
      let maxAnomaly = 0;
      let effectiveCallGraph = benchCase.callGraph;
      let topPredictions: Array<{ serviceId: string; confidence: number; depth: number }> = [];
      try {
        // ── Trace Topology Validation (I9) ──
        if (this.traceOptions?.enabled) {
          const { validateTopologyWithTraces } = await import('../../signals/trace-validator.js');
          // Prefer per-case traces (benchCase.traces) when present — they
          // describe the actual fault-period call flow for THIS case. Fall
          // back to the constructor-level spans for synthetic cases that
          // carry no per-case trace data.
          const spans = benchCase.traces ?? this.traceOptions.spans;
          const traceResult = validateTopologyWithTraces(benchCase.callGraph, spans, {
            minCallFrequency: this.traceOptions.minCallFrequency,
            discoverNewEdges: this.traceOptions.discoverNewEdges,
            pruneUnobserved: this.traceOptions.pruneUnobserved,
          });
          effectiveCallGraph = traceResult.refinedGraph;
        }

        const faultGraph = engine.buildFaultGraph(
          effectiveCallGraph,
          benchCase.metrics,
          toFaultGraphOptions(benchCase, this.useInjectTime ? benchCase.injectTime : 0),
        );
        // ONE call, and the engine reports both what it answered and the list its relational passes were handed.
        // The pass input is not recoverable from the answer — a pass permutes the list it receives — and it is not
        // recoverable by analysing twice either: a second computation of one thing differs exactly on the cases
        // where the difference is invisible. An engine that cannot report it leaves the field absent, which a
        // consumer must read as "this engine cannot say" rather than substitute the answer for.
        const depth = rankingCaptureDepth(effectiveCallGraph);
        const reported = engine.analyzeWithPassInput?.(faultGraph, depth);
        const analysis: {
          readonly results: readonly RootCauseResult[];
          readonly passInput?: readonly ServiceId[] | undefined;
          readonly deduction?: PassInputDeduction | undefined;
        } =
          reported === undefined
            ? { results: await engine.analyze(faultGraph, depth) }
            : await reported;
        const results = analysis.results;

        // The diagnostic hook, after the ranking exists and before anything else touches the case:
        // what it is handed is what the engine just produced, not a copy that later steps may
        // enrich. Inside the `try` on purpose, so a case whose analysis threw is never reported as
        // one the engine scored.
        onDiagnosedCase?.({
          case: benchCase,
          graph: faultGraph,
          ranking: results,
          callGraph: effectiveCallGraph,
          ...(analysis.passInput === undefined ? {} : { passInput: analysis.passInput }),
          ...(analysis.deduction === undefined ? {} : { deduction: analysis.deduction }),
        });

        // Capture the full ranked service-ID list for correct Avg@K.
        caseRankedPredictions.push(results.slice(0, topK).map((r) => r.serviceId));

        // Per-case top-1 record for fusion analysis (success path).
        //
        // `caseTruth` is the ACCEPTED LABEL THE ENGINE PLACED BEST. It is NOT the record's `truth` field —
        // that one stays the corpus's first declared label, because a frequency prior is over the corpus and
        // not over the engine's answers. `caseTruth` exists for the EVIDENCE fields (the truth's own anomaly,
        // its riser vector, its trace significance, its rank), each of which describes one service and must
        // describe the accepted service the run actually reached.
        //
        // One definition here makes every downstream site set-correct without touching any of them:
        //
        //   top1 ∈ accepted  ⟺  top1 == caseTruth
        //
        // because if the top prediction is an accepted answer then it IS the best-placed accepted answer
        // (nothing outranks rank 1). So `truthRank`, the truth's own anomaly, its riser vector and its trace
        // significance all inherit the accepted-set rule from this one line, and `correct` — which is written
        // as `accepted.includes(top1)` — cannot disagree with them.
        //
        // With a single label — every RCAEval directory — this is `benchCase.groundTruth.serviceId`, byte for
        // byte. That is why the nine published cells are unchanged, and it is why `correct === (top1 === truth)`
        // still holds on every single-label corpus (the record's `truth` IS `caseTruth` there).
        const accepted = acceptedTruthServiceIds(benchCase.groundTruth);
        const acceptedRank = bestAcceptedRank(results, accepted);
        const caseTruth =
          acceptedRank > 0 ? results[acceptedRank - 1]!.serviceId : benchCase.groundTruth.serviceId;
        const predTop1 = results[0]?.serviceId;
        // One search of the full ranking for both the truth's rank and its own evidence.
        const placement = truthPlacementIn(results, caseTruth);
        // The vote and its standing, taken from ONE lookup so the two fields cannot describe different services:
        // a rank read for a vote the record does not carry would be an answer about a candidate nobody named.
        const traceVote = traceVoteIn(faultGraph.traceActivityScores);
        casePredictionRecords.push({
          caseId: benchCase.id,
          // The DECLARED first label, not `caseTruth`. A frequency prior is over the corpus's labels, and a
          // prior computed over "the accepted label the engine reached" would be the engine's own output
          // wearing the truth's name — circular on every case the run got right. `truthRank` below is the
          // field that describes the best-placed accepted answer; this one is the declared label.
          truth: benchCase.groundTruth.serviceId,
          ...(accepted.length > 1 ? { accepted } : {}),
          top1: predTop1,
          correct: predTop1 !== undefined && accepted.includes(predTop1),
          // The population this case belongs to, so a miss can be read on the axis that names its owner rather
          // than averaged into a cell's five types at once.
          faultType: benchCase.groundTruth.faultType,
          top2: results[1]?.serviceId,
          top1Score: results[0]?.finalScore,
          top2Score: results[1]?.finalScore,
          // `findIndex` over the WHOLE ranked list, so a truth placed below the recorded top-K is still
          // ranked rather than reported as absent — the two are different failures and the census is what
          // tells them apart. `-1` becomes `undefined`, which the type distinguishes from rank 1.
          truthRank: placement.rank,
          pool: results.length,
          // The truth's OWN evidence, so a miss can say whether the origin deviated at all. A rank cannot:
          // rank 26 of 68 chosen because the other 25 moved and this one did not is a different problem
          // from rank 26 of 68 chosen between comparably-moving candidates, and only the second is a
          // ranking failure. Absent when the truth is not ranked, because then it has no score of its own.
          truthEvidence: placement.evidence,
          // …and the truth's anomaly BEFORE the deduction, which is what makes an absent truth readable: `0`
          // means nothing moved at the origin, `> 0` means the operator deleted a node that HAD moved, and the
          // two were the same record until this field existed (the topo-discount-scope benchmark note).
          truthAnomalyBefore: faultGraph.anomalyScores.get(caseTruth),
          // …and the same quantity AFTER the deduction, with the share that produced it and the callee it was
          // charged to. The three are one record rather than three because a deletion is only readable as a
          // mechanism: `after` alone cannot distinguish the operator from the transform's floor, `share` alone
          // cannot say whether the gate refused a measured share or the scope never looked, and the identity of
          // the explainer is what says whether the charge is about a symptom or about a source.
          truthAnomalyAfter: analysis.deduction?.after.get(caseTruth),
          truthShare: analysis.deduction?.share.get(caseTruth),
          truthExplainer: analysis.deduction?.explainer.get(caseTruth),
          // And the winner's breakdown, so the two sides of the gap are recorded where both are still in
          // hand. Without it the census can say a case was lost and not what it was lost to.
          top1Terms: results[0]?.terms,
          // …and every candidate's, by reference, so the cost side of a weight can be computed against the one that
          // actually breaks first rather than against the runner-up.
          rankedTerms: results.map((r) => r.terms ?? []),
          // The trace term's DECISION on this case, when it made one: the unique service the rule chose. `0` is
          // the term's abstention, which is a fact about the case and not about the term's weight.
          traceVote,
          // And how loud that choice was, because the refinement that acts on the decision — the leader mask —
          // can only act on a vote at rank 1, and its null arm cannot say whether it ever saw one.
          traceVoteRank: anomalyRankIn(faultGraph.anomalyScores, traceVote),
          // And the evidence that stood BESIDE the rise, for both sides of the decision. Absent without a vote:
          // the vectors describe a candidate, and a case the rule stayed silent on has none. The truth's own
          // side is taken from the SAME case input the rule reads, so the comparison the census prints is
          // between two services on one file rather than between a measurement and an inference.
          traceRiser:
            traceVote === undefined
              ? undefined
              : {
                  vote: riserVectorOf(traceVote, benchCase),
                  truth: riserVectorOf(caseTruth, benchCase),
                },
          // And the axis the four refused refinements leave standing: the count change of EVERY graph member in
          // units of its own fluctuation, with the fleet's common-mode drift divided out. Computed for every case
          // that carries a trace file rather than only for the cases the rule voted on, because the question the
          // next arm has to answer is whether a selector on this axis would have spoken on the cases the rule left
          // silent — and a population that contains only the votes cannot answer it. The node set is the graph the
          // engine RANKED (`effectiveCallGraph`), the same set `computeTraceActivityScores` was handed, so this
          // measurement and the rule are about one population.
          traceSignificance: traceSignificanceOf({
            traceActivity: benchCase.traceActivity,
            nodeIds: new Set(effectiveCallGraph.nodes.keys()),
            truth: caseTruth,
          }),
        });

        // ── Diagnostic snapshot for failing cases ──────────────────
        gtAnomaly = faultGraph.anomalyScores.get(caseTruth) ?? 0;
        maxAnomaly = Math.max(...faultGraph.anomalyScores.values());
        topPredictions = results.slice(0, topK).map((r) => ({
          serviceId: r.serviceId,
          confidence: r.confidence,
          // The value the ranking sorted by, carried so the rendered ladder can print the quantity its own
          // order came from. Without it the line shows `confidence` — which folds in depth and error-bound
          // penalties and therefore need not decrease with rank — so the printed numbers contradict the
          // order and no reader can check the line against itself.
          finalScore: r.finalScore,
          depth: r.propagationDepth,
        }));

        // Capture the ground-truth metric signature (name + head/tail) so the
        // benchmark artifacts can reveal whether the fault manifests as a rise
        // or a drop, and whether it is the largest deviation in the system.
        //
        // RE3 cases carry generic fault labels (f1..f5) with no root_cause_metric,
        // so we pick the GT's most-deviating metric by value range instead of
        // relying on the (often absent) ground-truth metric name.
        const gtMetricName = benchCase.groundTruth.metric;
        const gtMetricSeries = benchCase.metrics.get(caseTruth);
        const gtTs =
          (gtMetricName ? gtMetricSeries?.find((ts) => ts.label === gtMetricName) : undefined) ??
          pickDominantMetric(gtMetricSeries);
        const gtMetricHead = gtTs ? Array.from(gtTs.values).slice(0, 6) : [];
        const gtMetricTail = gtTs ? Array.from(gtTs.values).slice(-4) : [];
        // The GT's ACTUAL driving metric (the one computeAnomalyFeatures scored)
        // — reveals whether the fault signal was discarded by a guard (e.g. the
        // transient-spike guard) rather than being genuinely small. This is
        // distinct from the root_cause_metric label above, which for RE3's
        // generic f1..f5 labels is often absent or misleading.
        const gtDominant = faultGraph.dominantMetrics?.get(caseTruth);
        const gtDominantLabel = gtDominant?.label ?? '';
        const gtDominantHead = gtDominant?.head ?? [];
        const gtDominantTail = gtDominant?.tail ?? [];
        const gtTransientSkipped = gtDominant?.transientSkipped ?? [];
        // Top-3 services by raw anomaly score (post-normalization) to expose
        // whether the max is the injected fault, a consistent symptom, or noise.
        const topAnomaly = [...faultGraph.anomalyScores.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([serviceId, score]) => ({ serviceId, score }));
        // Signature of the top-anomaly service's ACTUAL driving metric — the
        // one computeAnomalyFeatures selected as the highest feature-weighted
        // deviation — to reveal whether the "max" is a near-zero-baseline
        // artifact or a real symptom. (A separate ratio heuristic used to pick
        // this, but it could point at an idle metric the guards already
        // skipped, which was misleading.)
        const top1Dominant = faultGraph.dominantMetrics?.get(topAnomaly[0]?.serviceId ?? '');
        const top1MetricLabel = top1Dominant?.label ?? '';
        const top1MetricHead = top1Dominant?.head ?? [];
        const top1MetricTail = top1Dominant?.tail ?? [];
        const top1TransientSkipped = top1Dominant?.transientSkipped ?? [];
        // Raw feature-score decomposition of the GT and top-1 anomaly service's
        // dominant metric — reveals the component (deviation/trend/cv/burst)
        // that makes a symptom out-rank the source.
        const gtBreakdown = formatBreakdown(gtDominant?.breakdown);
        const top1Breakdown = formatBreakdown(top1Dominant?.breakdown);
        // Onset indices for the GT vs the top-anomaly service, to validate
        // whether the source changed earlier than the symptom.
        const gtOnset = faultGraph.anomalyOnsetTimes.get(caseTruth);
        const topOnset = faultGraph.anomalyOnsetTimes.get(topAnomaly[0]?.serviceId ?? '');
        // Injection-anchored onset delays (ms after inject_time) for the same
        // pair — the temporal causal signal's actual input.
        const gtInjectDelay = faultGraph.postInjectOnsetDelays?.get(caseTruth);
        const topInjectDelay = faultGraph.postInjectOnsetDelays?.get(
          topAnomaly[0]?.serviceId ?? '',
        );
        // The three auxiliary ranking signals for the GT and top-1 anomaly
        // service — log volume, collision ratio, and topological source. These
        // reveal whether each signal is helping (GT > symptom) or hurting
        // (symptom > GT) the source/symptom separation.
        const gtLogScore = faultGraph.logScores?.get(caseTruth);
        const topLogScore = faultGraph.logScores?.get(topAnomaly[0]?.serviceId ?? '');
        // The collision term's INPUT. It used to be `ratioContrib` (the inherited share of Boltzmann energy);
        // a previous revision re-keyed the term on the hump shape, so the diagnostic that says whether the term
        // helps or hurts has to read what the term reads.
        const gtCollisionShape = faultGraph.collisionShapes?.get(caseTruth);
        const topCollisionShape = faultGraph.collisionShapes?.get(topAnomaly[0]?.serviceId ?? '');
        const gtTopoSource = faultGraph.topoScores?.get(caseTruth);
        const topTopoSource = faultGraph.topoScores?.get(topAnomaly[0]?.serviceId ?? '');
        // Trace span-activity rise diagnostics: the GT's pre/post span counts
        // and rise ratio, plus the highest-ratio service (the signal's top
        // candidate). Only populated when the case carries trace-activity
        // counts; defensive against an empty map.
        let gtTraceActivity: { pre: number; post: number; ratio: number } | undefined;
        let topTraceActivity:
          { service: string; pre: number; post: number; ratio: number } | undefined;
        if (benchCase.traceActivity && benchCase.traceActivity.size > 0) {
          const gtCounts = benchCase.traceActivity.get(caseTruth);
          if (gtCounts) {
            gtTraceActivity = {
              pre: gtCounts.pre,
              post: gtCounts.post,
              ratio: traceActivityRiseRatio(gtCounts),
            };
          }
          let best: { service: string; pre: number; post: number; ratio: number } | undefined;
          for (const [service, counts] of benchCase.traceActivity) {
            const ratio = traceActivityRiseRatio(counts);
            if (!best || ratio > best.ratio) {
              best = { service, pre: counts.pre, post: counts.post, ratio };
            }
          }
          // The map is non-empty here (size > 0 guard above) and every ratio
          // is >= 0, so the first iteration always selects a winner.
          topTraceActivity = best;
        }

        // ── Enrich predictions with classifier-generated fault types ──
        const enrichedResults = this.classifier
          ? results.map((r) => this.enrichPrediction(r, benchCase.metrics))
          : results;
        const enrichedTop = enrichedResults[0];

        // The accepted answers for this case were computed above, beside `caseTruth`, so the Top-1 counter,
        // the Top-5 counter, the Avg@5 accumulator, the location accuracy and the diagnostic's rank are five
        // readings of one rule — five copies of a rule is how the rule drifted from `run-fse26.ts` in the
        // first place.

        // Track prediction
        predictions.push(
          enrichedTop ?? {
            serviceId: '',
            faultType: { category: 'UNKNOWN', subType: '', severity: 'info' },
            confidence: 0,
            rank: 0,
            evidenceMetrics: [],
            propagationDepth: 0,
            propagationErrorBound: 0,
            viaTreeSearch: false,
          },
        );
        acceptedPerCase.push([...accepted]);
        truthFaultTypes.push(benchCase.groundTruth.faultType);

        // Check correctness
        const faultTypeKey = benchCase.groundTruth.faultType;
        let tracker = faultTypeTracker.get(faultTypeKey);
        if (!tracker) {
          tracker = { cases: 0, correct: 0, top5: 0, avg5: 0, type: 0 };
          faultTypeTracker.set(faultTypeKey, tracker);
        }
        tracker.cases++;

        // Check if correct at Top-1 (an accepted service is the single highest-ranked prediction).
        // This value feeds perFaultType.accuracy, which is reported as AC@1 and must therefore be
        // Top-1, NOT Top-K.
        //
        // Scored against the ACCEPTED SET, not against `serviceId` alone. The two are the same on every
        // single-label corpus — which is why the nine published RCAEval cells do not move — and differ on
        // any corpus that declares an edge-injected fault as neither endpoint alone. `run-fse26.ts` always
        // used the set; this runner used the single ID, and on the 1,422-pack RCABench corpus that cost
        // 148 cases (32.28% -> 42.69%). One rule, one owner: `acceptedTruthServiceIds`.
        const top1Service = results[0]?.serviceId;
        // The hit-at-5 share and the fault-type share are counted here, beside the Top-1 count and
        // from the same ranking, so the three printed rows describe one run rather than three passes.
        if (results.slice(0, 5).some((r) => accepted.includes(r.serviceId))) {
          tracker.top5++;
        }
        // RCAEval's `Avg@5`: the mean of Acc@1..Acc@5 for THIS case, summed and divided by cases below.
        let accSum = 0;
        for (let k = 1; k <= 5; k++) {
          if (results.slice(0, k).some((r) => accepted.includes(r.serviceId))) {
            accSum++;
          }
        }
        tracker.avg5 += accSum / 5;
        // The per-fault-type TA cell and the suite-level `predictions` must score the SAME
        // prediction. The engine's raw top result carries the pruner's UNKNOWN faultType; only
        // `enrichedTop` carries the classifier's type (when one ran). Reading the raw result here
        // made every published per-fault-type typeAccuracy 0 while the suite-level TA was correct —
        // two readings of one run that disagreed. `enrichedTop` falls back to `results[0]` when no
        // classifier is configured, so the no-classifier path is unchanged.
        const topResult = enrichedTop ?? results[0];
        if (topResult !== undefined && computeTA(topResult, faultTypeKey) === 1) {
          tracker.type++;
        }
        if (top1Service !== undefined && accepted.includes(top1Service)) {
          tracker.correct++;
        } else if (enrichedTop) {
          failures.push({
            caseId: benchCase.id,
            expectedService: caseTruth,
            expectedFaultType: benchCase.groundTruth.faultType,
            actualTop: enrichedTop.serviceId,
            actualFaultType: formatFaultType(enrichedTop.faultType),
            reason:
              accepted.length > 1
                ? `Top prediction "${enrichedTop.serviceId}" is none of the accepted answers [${accepted.join(', ')}]`
                : `Top prediction "${enrichedTop.serviceId}" does not match ground truth "${benchCase.groundTruth.serviceId}"`,
            diag: {
              gtAnomaly: gtAnomaly,
              maxAnomaly: maxAnomaly,
              // `results` is the ranking the correctness checks above were counted from, so the rank and the
              // verdict are two readings of ONE array rather than two passes over the engine.
              gtRank: bestAcceptedRank(results, accepted),
              candidateCount: results.length,
              topK: topPredictions,
              gtInGraph: accepted.some((id) => effectiveCallGraph.nodes.has(id)),
              edges: effectiveCallGraph.edges.length,
              gtMetric: gtMetricName ?? gtTs?.label ?? '',
              gtMetricHead,
              gtMetricTail,
              gtDominantLabel,
              gtDominantHead,
              gtDominantTail,
              gtTransientSkipped,
              top1TransientSkipped,
              topAnomaly,
              top1MetricLabel,
              top1MetricHead,
              top1MetricTail,
              gtOnset,
              topOnset,
              gtInjectDelay,
              topInjectDelay,
              gtLogScore,
              topLogScore,
              gtCollisionShape,
              topCollisionShape,
              gtTopoSource,
              topTopoSource,
              gtTraceActivity,
              topTraceActivity,
              gtBreakdown,
              top1Breakdown,
            },
          });
        } else {
          failures.push({
            caseId: benchCase.id,
            expectedService: caseTruth,
            expectedFaultType: benchCase.groundTruth.faultType,
            reason: 'No predictions generated',
          });
        }
      } catch (err) {
        // A previous revision: keep ALL five per-case arrays aligned, not just caseRankedPredictions.
        // The success path pushes predictions / acceptedPerCase / truthFaultTypes together; the
        // error path used to push only caseRankedPredictions (and casePredictionRecords). That left
        // computeAvgAtKMultiLabel walking the longer casePrediction list and reading acceptedPerCase[i]
        // ?? [], so every case AFTER an error was paired with an empty accepted set, while LA/TA walked
        // the shorter predictions list — two aggregates, two denominators, one suite. Push neutral
        // placeholders here so a failed case is counted as incorrect (never matches an accepted set,
        // never matches a fault type) and every later case keeps its own label.
        caseRankedPredictions.push([]);
        predictions.push({
          serviceId: '',
          faultType: { category: 'UNKNOWN', subType: '', severity: 'info' },
          confidence: 0,
          rank: 0,
          timestamp: 0,
          evidenceMetrics: [],
          propagationDepth: 0,
          propagationErrorBound: 0,
          viaTreeSearch: false,
        });
        acceptedPerCase.push([...acceptedTruthServiceIds(benchCase.groundTruth)]);
        truthFaultTypes.push(benchCase.groundTruth.faultType);
        // A previous revision: the errored case still belongs to its fault-type population. The success path
        // creates/increments the tracker at line 1212-1218 AFTER buildFaultGraph()/analyze(), so an engine
        // throw in this catch never reaches it. (A classifier throw no longer lands here: enrichPrediction
        // degrades to the engine's faultType.) Without this, the failed case is silently dropped from
        // perFaultType and the surviving cells report accuracy over only the cases that happened to run —
        // contradicting `totalCases` and the docblock below. Create the cell and increment only `cases`;
        // correct/top5/avg5/type stay 0, so the failure counts as incorrect on every per-fault-type row,
        // matching casePredictionRecords(errored:true) and suite LA/TA.
        const errorFaultTypeKey = benchCase.groundTruth.faultType;
        let errorTracker = faultTypeTracker.get(errorFaultTypeKey);
        if (!errorTracker) {
          errorTracker = { cases: 0, correct: 0, top5: 0, avg5: 0, type: 0 };
          faultTypeTracker.set(errorFaultTypeKey, errorTracker);
        }
        errorTracker.cases++;
        // Per-case top-1 record for fusion analysis (error path): analysis
        // threw before producing a ranking, so the prediction is undefined.
        casePredictionRecords.push({
          caseId: benchCase.id,
          truth: benchCase.groundTruth.serviceId,
          top1: undefined,
          correct: false,
          // The label travels even on this path: an engine failure is not exempt from the population it failed
          // on, and a fault-type census that silently lost the errored cases would report a rate over the cases
          // that happened to run.
          faultType: benchCase.groundTruth.faultType,
          // No ranking exists and no graph was necessarily built, so the census must be able to say
          // "the engine failed" rather than filing this as a truth absent from a pool. The two are
          // different failures and only one of them is about the data.
          errored: true,
          pool: 0,
        });
        failures.push({
          caseId: benchCase.id,
          // The DECLARED label, not `caseTruth`: this branch is the engine throwing before any ranking
          // exists, so there is no best-placed accepted answer to name and the corpus's first label is the
          // only honest answer available.
          expectedService: benchCase.groundTruth.serviceId,
          expectedFaultType: benchCase.groundTruth.faultType,
          reason:
            err instanceof Error
              ? `${err.message}\n${err.stack?.split('\n')[1]?.trim() ?? ''}`
              : String(err),
          diag: {
            gtAnomaly: gtAnomaly,
            maxAnomaly: maxAnomaly,
            // No ranking exists on this path — the engine threw — so the rank is 0 and the denominator 0,
            // which the renderer prints as `ABSENT` rather than as a position. An errored case is not a
            // retrieval failure and must not be counted as one.
            gtRank: 0,
            candidateCount: 0,
            topK: topPredictions,
            gtInGraph: effectiveCallGraph.nodes.has(benchCase.groundTruth.serviceId),
            edges: effectiveCallGraph.edges.length,
          },
        });
      }
    }

    // Compute metrics
    const totalCases = suite.cases.length;

    // Avg@K — computed from the full ranked per-case lists captured during
    // analysis. Each list holds up to `topK` ranked service IDs; Top-1 uses
    // only the first element, Top-3/Top-5 use the corresponding prefix.
    const casePredictions: ReadonlyArray<readonly string[]> = caseRankedPredictions;

    // The MULTI-LABEL variants, because the accepted set is what a case's answer is scored against. On
    // a single-label corpus `acceptedPerCase[i]` is `[serviceId]` for every case and these are
    // numerically identical to `computeAvgAtK` — the nine published cells were re-read after this change
    // and did not move. On a corpus with declared edge labels they differ, and the single-label variant
    // was reporting 32.28% for rankings that score 42.69%.
    const avgTop1 = computeAvgAtKMultiLabel(casePredictions, acceptedPerCase, 1);
    const avgTop3 = computeAvgAtKMultiLabel(casePredictions, acceptedPerCase, 3);
    const avgTop5 = computeAvgAtKMultiLabel(casePredictions, acceptedPerCase, 5);

    // LA and TA
    let laCorrect = 0;
    let taCorrect = 0;
    for (let i = 0; i < predictions.length; i++) {
      if (acceptedPerCase[i]?.includes(predictions[i]!.serviceId) === true) laCorrect++;
      taCorrect += computeTA(predictions[i]!, truthFaultTypes[i]!);
    }
    const locationAccuracy = predictions.length > 0 ? laCorrect / predictions.length : 0;
    const typeAccuracy = predictions.length > 0 ? taCorrect / predictions.length : 0;

    // Build per-fault-type map
    const perFaultType = new Map<string, FaultTypeMetric>();
    for (const [faultType, tracker] of faultTypeTracker) {
      perFaultType.set(faultType, {
        cases: tracker.cases,
        correct: tracker.correct,
        // `tracker.cases` is always ≥ 1 here — a tracker entry is created and
        // its `cases` incremented before it can appear in `faultTypeTracker`,
        // so the `cases > 0 ? … : 0` guard was unreachable dead code.
        accuracy: tracker.correct / tracker.cases,
        top5Correct: tracker.top5,
        acc5: tracker.top5 / tracker.cases,
        avg5: tracker.avg5 / tracker.cases,
        typeCorrect: tracker.type,
        typeAccuracy: tracker.type / tracker.cases,
      });
    }

    const duration = Date.now() - startTime;

    return {
      suiteName: suite.name,
      totalCases,
      avgTop1,
      avgTop3,
      avgTop5,
      locationAccuracy,
      typeAccuracy,
      perFaultType,
      failures,
      casePredictions: casePredictionRecords,
      duration,
    };
  }

  /**
   * Run all benchmark suites and produce a complete report.
   *
   * @param suites - Array of benchmark suites to run.
   * @returns CompleteBenchmarkReport with aggregated metrics.
   */
  /**
   * Fold these results' metric into one number, in the CASE-WEIGHTED convention.
   *
   * This class used to derive it in nine places: four in {@link runAll}, two in each of the three report
   * formatters. They all agreed, which is why they looked harmless — but they were nine copies of a fold
   * that the published table does NOT use (RCAEval's `AVERAGE` column is the unweighted mean over fault
   * types), and a copy that agrees today is a copy that can stop agreeing without anything failing. The
   * convention is now a CALL, so this file's choice is stated once and the arithmetic lives in one place.
   *
   * @param results - The per-suite results to fold.
   * @param pick - Which metric of a result to fold.
   * @returns The case-weighted mean, or `0` when no result carries a case.
   */
  private caseWeighted(results: readonly RunResult[], pick: (r: RunResult) => number): number {
    return caseWeightedMean(results.map((r) => ({ accuracy: pick(r), cases: r.totalCases })));
  }

  async runAll(suites: readonly BenchmarkSuite[]): Promise<CompleteBenchmarkReport> {
    const startTime = Date.now();
    const suiteResults: RunResult[] = [];

    for (const suite of suites) {
      const result = await this.runSuite(suite);
      suiteResults.push(result);
    }

    const totalCases = suiteResults.reduce((sum, r) => sum + r.totalCases, 0);
    const totalFailures = suiteResults.reduce((sum, r) => sum + r.failures.length, 0);

    // Case-weighted aggregates, and now NAMED as such by calling the owner's function for that
    // convention rather than re-deriving it here. This method's own summary reports it as weighted, so
    // the convention is not a defect — but it was a fourth hand-rolled implementation of the same
    // quantity, and a site that does not go through the owner is a site that can drift from it.
    const aggregateAvgTop1 = this.caseWeighted(suiteResults, (r) => r.avgTop1);
    const aggregateAvgTop5 = this.caseWeighted(suiteResults, (r) => r.avgTop5);
    const aggregateLA = this.caseWeighted(suiteResults, (r) => r.locationAccuracy);
    const aggregateTA = this.caseWeighted(suiteResults, (r) => r.typeAccuracy);

    const totalDuration = Date.now() - startTime;

    return {
      suiteResults,
      totalCases,
      aggregateAvgTop1,
      aggregateAvgTop5,
      aggregateLA,
      aggregateTA,
      totalFailures,
      totalDuration,
      timestamp: new Date().toISOString(),
    };
  }

  // ── Report Generation ──────────────────────────────────

  /**
   * Generate a formatted report from benchmark results.
   *
   * @param results - Array of suite run results.
   * @param format - Output format: 'text', 'json', or 'html'.
   * @returns Formatted report string.
   */
  generateReport(results: readonly RunResult[], format: 'text' | 'json' | 'html'): string {
    switch (format) {
      case 'json':
        return this.generateJsonReport(results);
      case 'html':
        return this.generateHtmlReport(results);
      case 'text':
      default:
        return this.generateTextReport(results);
    }
  }

  private generateTextReport(results: readonly RunResult[]): string {
    const lines: string[] = [];
    lines.push('='.repeat(70));
    lines.push('  Micro-Kinetic Benchmark Report');
    lines.push('='.repeat(70));
    lines.push('');

    const totalCases = results.reduce((s, r) => s + r.totalCases, 0);
    const totalFailures = results.reduce((s, r) => s + r.failures.length, 0);

    for (const result of results) {
      lines.push(`  Suite: ${result.suiteName}`);
      lines.push(`  ──────────────────────────────────────────────────`);
      lines.push(`    Total Cases:      ${result.totalCases}`);
      lines.push(`    Avg@1:            ${(result.avgTop1 * 100).toFixed(1)}%`);
      lines.push(`    Avg@3:            ${(result.avgTop3 * 100).toFixed(1)}%`);
      lines.push(`    Avg@5:            ${(result.avgTop5 * 100).toFixed(1)}%`);
      lines.push(`    Location Accuracy: ${(result.locationAccuracy * 100).toFixed(1)}%`);
      lines.push(`    Type Accuracy:     ${(result.typeAccuracy * 100).toFixed(1)}%`);
      lines.push(`    Duration:          ${result.duration}ms`);
      lines.push('');

      // Per-fault-type breakdown
      if (result.perFaultType.size > 0) {
        lines.push('    Per-Fault-Type Accuracy:');
        for (const [faultType, metric] of result.perFaultType) {
          lines.push(
            `      ${faultType.padEnd(20)} ${metric.cases.toString().padStart(4)} cases  ${(metric.accuracy * 100).toFixed(1).padStart(6)}%`,
          );
        }
        lines.push('');
      }

      // Top failures
      if (result.failures.length > 0) {
        lines.push(`    Failures (${result.failures.length}):`);
        const topFailures = result.failures.slice(0, 5);
        for (const failure of topFailures) {
          lines.push(`      - ${failure.caseId}: ${failure.reason}`);
        }
        if (result.failures.length > 5) {
          lines.push(`      ... and ${result.failures.length - 5} more`);
        }
        lines.push('');
      }
    }

    lines.push('  SUMMARY');
    lines.push(`  ──────────────────────────────────────────────────`);
    lines.push(`    Total Cases:      ${totalCases}`);
    lines.push(`    Total Failures:   ${totalFailures}`);

    if (totalCases > 0) {
      const weightedAvg1 = this.caseWeighted(results, (r) => r.avgTop1);
      const weightedAvg5 = this.caseWeighted(results, (r) => r.avgTop5);
      lines.push(`    Weighted Avg@1:   ${(weightedAvg1 * 100).toFixed(1)}%`);
      lines.push(`    Weighted Avg@5:   ${(weightedAvg5 * 100).toFixed(1)}%`);
    }

    lines.push('');
    lines.push('='.repeat(70));

    return lines.join('\n');
  }

  private generateJsonReport(results: readonly RunResult[]): string {
    const totalCases = results.reduce((s, r) => s + r.totalCases, 0);
    const totalFailures = results.reduce((s, r) => s + r.failures.length, 0);

    const weightedAvg1 = this.caseWeighted(results, (r) => r.avgTop1);
    const weightedAvg5 = this.caseWeighted(results, (r) => r.avgTop5);

    const report = {
      timestamp: new Date().toISOString(),
      suites: results.map((r) => ({
        name: r.suiteName,
        totalCases: r.totalCases,
        avgTop1: r.avgTop1,
        avgTop3: r.avgTop3,
        avgTop5: r.avgTop5,
        locationAccuracy: r.locationAccuracy,
        typeAccuracy: r.typeAccuracy,
        duration: r.duration,
        perFaultType: Object.fromEntries([...r.perFaultType.entries()].map(([k, v]) => [k, v])),
        failures: r.failures.length,
        topFailures: r.failures.slice(0, 10).map((f) => ({
          caseId: f.caseId,
          expectedService: f.expectedService,
          actualTop: f.actualTop,
          reason: f.reason,
          diag: f.diag,
        })),
      })),
      summary: {
        totalCases,
        totalFailures,
        weightedAvgTop1: weightedAvg1,
        weightedAvgTop5: weightedAvg5,
      },
    };

    return JSON.stringify(report, null, 2);
  }

  private generateHtmlReport(results: readonly RunResult[]): string {
    const totalCases = results.reduce((s, r) => s + r.totalCases, 0);
    const totalFailures = results.reduce((s, r) => s + r.failures.length, 0);
    const weightedAvg1 = this.caseWeighted(results, (r) => r.avgTop1);
    const weightedAvg5 = this.caseWeighted(results, (r) => r.avgTop5);

    const suiteRows = results
      .map((r) => {
        const failureDetails = r.failures
          .slice(0, 5)
          .map((f) => `<li>${escapeHtml(f.caseId)}: ${escapeHtml(f.reason)}</li>`)
          .join('');

        const faultTypeRows = [...r.perFaultType.entries()]
          .map(
            ([ft, m]) =>
              `<tr><td>${escapeHtml(ft)}</td><td>${m.cases}</td><td>${(m.accuracy * 100).toFixed(1)}%</td></tr>`,
          )
          .join('');

        return `
      <div class="suite">
        <h2>${escapeHtml(r.suiteName)}</h2>
        <table>
          <tr><th>Metric</th><th>Value</th></tr>
          <tr><td>Total Cases</td><td>${r.totalCases}</td></tr>
          <tr><td>Avg@1</td><td>${(r.avgTop1 * 100).toFixed(1)}%</td></tr>
          <tr><td>Avg@3</td><td>${(r.avgTop3 * 100).toFixed(1)}%</td></tr>
          <tr><td>Avg@5</td><td>${(r.avgTop5 * 100).toFixed(1)}%</td></tr>
          <tr><td>Location Accuracy</td><td>${(r.locationAccuracy * 100).toFixed(1)}%</td></tr>
          <tr><td>Type Accuracy</td><td>${(r.typeAccuracy * 100).toFixed(1)}%</td></tr>
          <tr><td>Duration</td><td>${r.duration}ms</td></tr>
        </table>
        <h3>Per-Fault-Type</h3>
        <table><tr><th>Fault Type</th><th>Cases</th><th>Accuracy</th></tr>${faultTypeRows}</table>
        <h3>Failures (${r.failures.length})</h3>
        <ul>${failureDetails}${r.failures.length > 5 ? `<li>... and ${r.failures.length - 5} more</li>` : ''}</ul>
      </div>`;
      })
      .join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Micro-Kinetic Benchmark Report</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 1000px; margin: 0 auto; padding: 20px; background: #f5f5f5; }
  h1 { color: #333; border-bottom: 2px solid #4a90d9; padding-bottom: 10px; }
  h2 { color: #4a90d9; margin-top: 30px; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; background: white; }
  th, td { border: 1px solid #ddd; padding: 8px 12px; text-align: left; }
  th { background: #4a90d9; color: white; }
  .suite { background: white; padding: 20px; margin: 20px 0; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
  .summary { background: #e8f4fd; padding: 20px; border-radius: 8px; margin: 20px 0; }
  ul { margin: 5px 0; }
  li { margin: 3px 0; color: #c0392b; }
</style>
</head>
<body>
  <h1>Micro-Kinetic Benchmark Report</h1>
  <div class="summary">
    <h2>Summary</h2>
    <table>
      <tr><th>Metric</th><th>Value</th></tr>
      <tr><td>Total Cases</td><td>${totalCases}</td></tr>
      <tr><td>Total Failures</td><td>${totalFailures}</td></tr>
      <tr><td>Weighted Avg@1</td><td>${(weightedAvg1 * 100).toFixed(1)}%</td></tr>
      <tr><td>Weighted Avg@5</td><td>${(weightedAvg5 * 100).toFixed(1)}%</td></tr>
      <tr><td>Report Generated</td><td>${new Date().toISOString()}</td></tr>
    </table>
  </div>
  ${suiteRows}
</body>
</html>`;
  }

  // ── Classifier Integration ──────────────────────────────

  /**
   * Enrich an engine prediction with a classifier-generated fault type.
   *
   * Uses the service's metric data from the benchmark case to run the
   * fault classifier (Layer 1 regex + Layer 2 statistical). The resulting
   * FaultType replaces the engine's default fault type, enabling meaningful
   * Type Accuracy computation.
   *
   * Falls back to the original prediction's faultType if no classifier
   * is configured, if metric data is unavailable, or if the classifier throws.
   *
   * @param prediction - The engine-generated prediction.
   * @param metrics - All per-service metrics from the benchmark case.
   * @returns A new prediction with classifier-enriched faultType.
   */
  private enrichPrediction(
    prediction: RootCauseResult,
    metrics: ReadonlyMap<string, readonly TimeSeries[]>,
  ): RootCauseResult {
    // No `!this.classifier` guard here: `enrichPrediction` is a private helper
    // invoked only from the `this.classifier ? … : …` branch of `runSuite`, so
    // the classifier is always defined at this call site. The guard was
    // unreachable dead code.

    // Look up the predicted service's metric data
    const serviceMetrics = metrics.get(prediction.serviceId);
    if (!serviceMetrics || serviceMetrics.length === 0) return prediction;

    // A previous revision: fault typing is an OPTIONAL enrichment on top of a ranking the engine has already
    // produced. A classifier failure must degrade to the engine's own faultType, not abort the case:
    // throwing here unwinds into runSuite's catch, which discards the valid ranking and replaces it with
    // an errored placeholder — making Avg@K (which reads the captured ranking) and LA/TA (which read the
    // placeholder) disagree about the same case. No classifier failure, no matter which layer raises it,
    // is allowed to rewrite a ranking that already exists.
    let hypotheses;
    try {
      hypotheses = this.classifier!.classify(serviceMetrics, {
        serviceId: prediction.serviceId,
        metricNames: serviceMetrics.map((s) => s.label),
      });
    } catch {
      return prediction;
    }

    // Convert best hypothesis to FaultType
    const classifiedFaultType = bestHypothesisToFaultType(hypotheses);

    // Only override if classifier produced a non-UNKNOWN result
    if (classifiedFaultType.category !== 'UNKNOWN') {
      return {
        ...prediction,
        faultType: classifiedFaultType,
      };
    }

    return prediction;
  }
}

// ── Helpers ───────────────────────────────────────────────

function formatFaultType(ft: FaultType): string {
  if (ft.subType) {
    return `${ft.category}-${ft.subType}`;
  }
  return ft.category;
}

/**
 * Where the ground truth sits in a full ranking, and what the engine recorded for it there.
 *
 * ONE search for two answers, deliberately. `rank` and `evidence` are both facts about the same element, and
 * a second `findIndex` for the second one would be a second implementation of "where is the truth" — the exact
 * shape this repository keeps recording, where two derivations of one quantity agree until one of them is
 * changed. Returning them together makes disagreement impossible rather than unlikely.
 *
 * `findIndex` over the recorded top-K PREFIX is not used: the difference between a truth at rank 6 and one
 * that never appears is the difference between a reranking failure and a retrieval one, and a prefix collapses
 * the two. `undefined` rather than `0` or `-1` for absence, so a caller cannot treat "absent" as a rank — the
 * engine's ranks start at 1 and a sentinel in that domain is a rank that does not exist.
 *
 * @param ranking - The engine's full ranked output.
 * @param truth - The ground-truth service id.
 * @returns The 1-based rank and the truth's own evidence, both absent when the truth is not ranked.
 */
function truthPlacementIn(
  ranking: readonly RootCauseResult[],
  truth: string,
): { rank?: number | undefined; evidence?: TruthEvidence | undefined } {
  const at = ranking.findIndex((r) => r.serviceId === truth);
  if (at < 0) return {};
  return { rank: at + 1, evidence: truthEvidenceIn(ranking, at) };
}

/**
 * Post/pre span-count rise ratio for the trace-activity signal. When the
 * pre-injection count is zero the ratio degenerates to the post count itself
 * (a service that emitted no spans before the fault and then went active is
 * the strongest possible riser).
 */
function traceActivityRiseRatio(counts: { pre: number; post: number }): number {
  return counts.pre > 0 ? counts.post / counts.pre : counts.post;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Format a metric's raw feature-score decomposition for the failure
 * diagnostic: `dev=0.54 trend=0.27 cv=0.08 burst=0 rise=2.50 drop=0.00 base=0.40`.
 * Returns '' when no breakdown is available (e.g. the service had no metric).
 */
function formatBreakdown(
  b:
    | {
        deviation: number;
        trend: number;
        cv: number;
        burst: number;
        riseRatio: number;
        dropRatio: number;
        baselineMean: number;
      }
    | undefined,
): string {
  if (!b) return '';
  return (
    `dev=${b.deviation.toFixed(3)} trend=${b.trend.toFixed(3)} cv=${b.cv.toFixed(3)}` +
    ` burst=${b.burst.toFixed(3)} rise=${b.riseRatio.toFixed(3)} drop=${b.dropRatio.toFixed(3)}` +
    ` base=${b.baselineMean.toFixed(3)}`
  );
}
