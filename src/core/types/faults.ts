/**
 * Fault and root cause analysis types.
 *
 * @module types/faults
 */

/** Severity level of a fault. */
export type FaultSeverity = 'critical' | 'major' | 'minor' | 'warning' | 'info';

import type { TimeSeries } from './time-series.js';

/** Categories of fault types for classification. */
export type FaultCategory =
  | 'CPU'
  | 'MEMORY'
  | 'MEM'
  | 'DISK'
  | 'NETWORK_DELAY'
  | 'NETWORK_LOSS'
  | 'SOCKET'
  | 'DELAY'
  | 'LOSS'
  | 'JVM_GC'
  | 'JVM_OOM'
  | 'CONNECTION_POOL'
  | 'MEMORY_LEAK'
  | 'DATA_SKEW'
  | 'CODE_ERROR'
  | 'MISCONFIGURATION'
  | 'DNS_FAILURE'
  | 'UNKNOWN';

/** Type identifier for a specific fault. */
export interface FaultType {
  readonly category: FaultCategory;
  readonly subType: string;
  readonly severity: FaultSeverity;
}

/** Indicator of chronic (slow-degrading) fault behavior. */
export interface ChronicFaultIndicator {
  /** The metric showing degradation */
  readonly metric: string;
  /** Estimated degradation rate (e.g., 1 KB/s for memory leak) */
  readonly degradationRate: number;
  /** Correlation coefficient with time (0-1) */
  readonly temporalCorrelation: number;
  /** Whether this indicator shows monotonic degradation */
  readonly isMonotonic: boolean;
}

/** A single root cause analysis result. */
export interface RootCauseResult {
  /** Service identified as root cause */
  readonly serviceId: string;
  /** Fault type classification */
  readonly faultType: FaultType;
  /** Confidence score (0-1) */
  readonly confidence: number;
  /** Rank in Top-K results (1-based) */
  readonly rank: number;
  /**
   * The raw ranking score this result was ordered by, in the (log-space)
   * `finalScore` produced by the tree pruner:
   *
   *   finalScore(v) = log1p(selfAnomaly(v)) + Σ signalWeight × signal(v)
   *
   * Unlike `confidence` — which folds in propagation-depth and error-bound
   * penalties for display — `finalScore` is the exact value the sort uses, so
   * the gap between two candidates' `finalScore` values is the engine's true
   * ranking margin. It is only populated by the tree pruner; other producers
   * (log/trace/fusion providers) leave it `undefined`.
   *
   * **Except at the head, where the label prior's `tail` jurisdiction pins it.** The prior may reorder the tail
   * and may not decide the answer, so the published head is the one the prior-SILENT arithmetic produced —
   * while the prior's contribution is still summed into every `finalScore`. On a case where the prior speaks and
   * its swing exceeds the head-to-tail separation, the printed order is therefore NOT the order of the printed
   * numbers, and the gap between the head's and the runner-up's `finalScore` is not a margin the engine used.
   * Measured on the 19 TrainTicket near-ties (`micro-kinetic-ts-docs/head-pin-price.md` §2): 16 of them print the truth's score
   * ABOVE the score of the answer placed ahead of it. A reader differencing two candidates' breakdowns to ask
   * what a case was lost on must check that pin first — the arithmetic is sound, the ORDER is what the pin
   * decides, and the difference is not visible in either number.
   */
  readonly finalScore?: number;
  /**
   * The NAMED contributions that sum to {@link finalScore}, as the producer computed them.
   *
   * ## Why a score needs its own breakdown
   *
   * `finalScore` is a sum, so it can say that one candidate outranked another and never which of the thirteen
   * terms did it. That is the difference between knowing a ranker lost and knowing what it lost on — and it is
   * not recoverable downstream: a reader given `finalScore` and the graph would have to re-implement the sum
   * to take it apart, which is the second implementation of a quantity this project treats as a defect.
   *
   * So the breakdown comes from the ONE place that knows it, and it carries an invariant that makes it
   * checkable rather than merely informative: **the contributions sum exactly to `finalScore`**, term for term,
   * in the order the formula states them. A breakdown that does not add up is a description of a different
   * score, and the fence asserts the identity instead of trusting the two to stay in step.
   *
   * Populated by the tree pruner only; other producers leave it `undefined`, for the same reason they leave
   * `finalScore` unset — they do not compute this sum.
   */
  readonly terms?: readonly ScoreTerm[];
  /** Time of root cause event (Unix ms) */
  readonly timestamp?: number;
  /** Supporting evidence metrics */
  readonly evidenceMetrics: ReadonlyArray<{
    readonly metric: string;
    readonly value: number;
    readonly threshold: number;
  }>;
  /** Propagation depth from root to first observable symptom */
  readonly propagationDepth: number;
  /** The error bound at this propagation depth */
  readonly propagationErrorBound: number;
  /** Whether this result was found via tree search (vs full graph) */
  readonly viaTreeSearch: boolean;
}

/**
 * WHY a term contributed exactly zero — one value per mechanism the ranking formula actually has.
 *
 * The six are the point of recording one: a zero produced by any of them is the SAME NUMBER and a different
 * problem, and a table of contributions cannot separate them because a difference between two zeros is zero.
 *
 * The three `INPUT_*` members are deliberately NOT merged, because an absence happens at one of three LEVELS
 * and each level implies different work. "The graph does not carry this field at all" means an upstream
 * producer that never ran; "the field is there and holds NOTHING" means a producer that ran and had nothing to
 * say; "the field is there and this candidate has no entry in it" means a per-candidate measurement that is
 * missing. The middle one is the case that a two-way split gets wrong in both directions — it is not evidence
 * about the candidate, and it is not a missing tier — and a record that merges it with either cannot be split
 * later without another run.
 *
 * The `INPUT_` prefix is the union's own convention and means "this cause names the OPTIONAL source it read in
 * `ScoreTerm.source`", so a member of the family cannot be added without the name travelling with it.
 */
export type TermZeroCause =
  /**
   * The term's configured weight is exactly 0.
   *
   * The contribution is 0 whatever the corpus says, so **nothing about the corpus can be inferred from it** —
   * this is a CONFIGURATION fact, and the work it implies is to a configuration rather than to the data.
   */
  | 'WEIGHT_ZERO'
  /** The weight is non-zero and the whole OPTIONAL source this term reads is ABSENT from the graph. */
  | 'INPUT_MAP_ABSENT'
  /**
   * The weight is non-zero, the OPTIONAL source is present, and it carries NO candidates at all.
   *
   * The producer ran and emitted an empty tier, which is a statement about the tier rather than about this
   * candidate: unlike `INPUT_ENTRY_ABSENT` it does NOT assert that the map carries other services.
   */
  | 'INPUT_MAP_EMPTY'
  /** The weight is non-zero and the OPTIONAL source is present but carries no entry for this candidate. */
  | 'INPUT_ENTRY_ABSENT'
  /**
   * The weight and the input are both present, and a MASK inside the formula forced the contribution to 0.
   *
   * The named `mask` says which gate, and the value it overrode was NOT zero — so unlike `VALUE_ZERO` this is
   * evidence that arrived and was declined.
   */
  | 'MASKED'
  /**
   * The weight and the input are both present and no mask applies, so the value read is exactly 0.
   *
   * An absence of evidence for this term on this candidate.
   */
  | 'VALUE_ZERO';

/**
 * Whether a term's OPTIONAL source carried the candidate it was asked about.
 *
 * FOUR states rather than a boolean, because "absent" is three different facts about two different places —
 * the graph, the tier, and the pair of the two. The order is the order of the levels, coarsest first: the
 * source is missing, the source is empty, the source does not carry this candidate.
 */
export type TermSourcePresence = 'PRESENT' | 'MAP_ABSENT' | 'MAP_EMPTY' | 'ENTRY_ABSENT';

/**
 * One named contribution to a ranking score, already multiplied by its weight.
 *
 * The name is the formula's own word for the term, so a consumer can group, compare and report contributions
 * without a mapping table — and so a term added to the formula without a name here is a term the breakdown
 * cannot silently absorb into a total.
 */
export interface ScoreTerm {
  /** The term's name, as the ranking formula spells it. */
  readonly name: string;
  /** Its contribution to the total score, weight already applied. May be negative. */
  readonly contribution: number;
  /**
   * Present ONLY when `contribution === 0`, and then naming the mechanism that made it zero.
   *
   * Its ABSENCE is therefore information too: it says the term was live. Reporting a cause beside a non-zero
   * contribution would invite a reader to treat a term that decided something as a term that did not.
   */
  readonly cause?: TermZeroCause;
  /** For every `INPUT_*` cause: the name of the OPTIONAL source, so the field is named. */
  readonly source?: string;
  /** For `MASKED`: the name of the gate that forced the zero, so the override is named. */
  readonly mask?: string;
  /**
   * The weight the formula multiplied by — **the term's own factor, sign included**.
   *
   * Present together with {@link slope} and only when the term read a MEASUREMENT for this candidate
   * (`presence === 'PRESENT'`), so the pair's presence is the record's answer to a question a contribution cannot
   * answer: *could this term have decided anything, and by how much per unit of weight?*
   *
   * The pair is what a weight decision needs and the product alone cannot supply. A contribution is
   * `weight × value`, and both `weight === 0` and `value === 0` produce the same `0` — which is why fourteen terms
   * that ship switched off had never been comparable to each other: the breakdown reported all of them as
   * `WEIGHT_ZERO` with no number beside them, and "this term would have added 0.4 here" was invisible in every
   * artifact. Recording the factors separately is what lets a report ask, per candidate, *at what weight would
   * this term have moved the ranking past that one*, on ONE run rather than one run per weight.
   *
   * The sign is the formula's, not the option's: `collision` and `pool` are SUBTRACTED, so their recorded weight
   * is negative when the knob is positive. Reporting the option's sign instead would make the arithmetic
   * `contribution = weight × slope` false beside the name it is printed under.
   */
  readonly weight?: number;
  /**
   * The term's contribution PER UNIT of {@link weight}, i.e. the `value` the formula read.
   *
   * Its consumer is a counterfactual: changing the weight from `w` to `w'` moves the score by `(w' − w) × slope`
   * exactly, because every term in a breakdown is affine in its own weight. That is a property of THIS list rather
   * than an assumption about the engine: an operator that re-enters the pipeline between two terms (the
   * topological deduction rescales the anomaly the base term reads) is not a member of the breakdown and cannot be
   * read through one.
   *
   * Absent wherever the term had no measurement for the candidate — an absent entry, an empty tier or a missing
   * map — because a slope of `0` is the claim "this term read something and it was zero", and the absences are
   * different claims.
   */
  readonly slope?: number;
}

/** Options for RCA engine configuration. */
export interface RCAEngineOptions {
  /** Pruning epsilon threshold for cycle contributions */
  readonly pruneEpsilon: number;
  /** Critical load threshold below which Σw(C) → 0 */
  readonly criticalLoadThreshold: number;
  /** Default Top-K value */
  readonly defaultTopK: number;
  /** Maximum propagation depth to explore */
  readonly maxPropagationDepth: number;
}

/** Default RCA engine options. */
export const DEFAULT_RCA_OPTIONS: RCAEngineOptions = {
  pruneEpsilon: 0.001,
  criticalLoadThreshold: 0.7,
  defaultTopK: 5,
  maxPropagationDepth: 10,
};

/** Mapping from service ID to its time series metrics. */
export type MetricMap = ReadonlyMap<string, readonly TimeSeries[]>;
