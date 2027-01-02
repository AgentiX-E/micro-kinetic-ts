/**
 * Two instruments that make a MISS readable, and the reason both were needed.
 *
 * A Top-1 accuracy is a single number, and it hides two completely different failures. A benchmark whose
 * root cause never entered the candidate set cannot be improved by ranking, and one whose root cause entered
 * it and was placed second can be. The distinction is not academic: the framework this project is measured
 * against reports `Avg@5`, so a miss there may be a retrieval miss or a reranking miss and the published
 * table cannot say which — and a competitor's recent decomposition of exactly that question is why this
 * module exists.
 *
 * **Neither instrument is a new measurement.** Both read what a run already produced:
 *
 * - {@link formatRankingLadder} renders a ranked list, and it exists because the shipped renderer printed a
 *   quantity that is not the one the order came from, which made every ladder line unverifiable.
 * - {@link classifyLoss} consumes a {@link LossRecord} — one case, its candidate pool, and where the truth
 *   was placed in it — and names the failure. {@link summarizeLoss} counts them per (suite, system).
 *
 * **The pool is the set the ranker ADMITTED, which is not the graph.** `performTreeRCA` ranks only nodes whose
 * post-deduction self-anomaly is positive, so `{v : selfScore(v) > 0}` is the set a rank can index into — eight
 * or nine nodes of a fourteen-node graph — while `truthInGraph` is a claim about the graph. The two are
 * different objects and the difference is load-bearing: a node the topological deduction explained in full
 * reads zero and is then ABSENT rather than last, which is a failure no rank can describe. `Iteration 166`
 * (`micro-kinetic-ts-docs/topo-discount-scope.md` §7.4) found twelve published misses of exactly that shape, which is why
 * {@link LossRecord.truthAnomalyBefore} exists and why {@link classifyTruthAbsence} splits an absent truth into
 * the three things it can be. {@link LossRecord.pool} still records the admitted set's size, because a fraction
 * without a denominator is not a rate — but the denominator is the ranker's, not the graph's.
 *
 * @module benchmarks/loss-census
 */

import type { ServiceCallGraph, TimeSeries } from '../../src/core/index.js';

import { compareCasePaths } from '../../src/kinetic/benchmarks/case-order.js';
import { rollupSuiteAccuracy } from '../../src/kinetic/benchmarks/runners/suite-accuracy.js';

import type { AnchorCensus } from './anchor-census.js';
import type { LatencyRouteEntry } from './directional-evidence.js';

/**
 * One entry of a ranked candidate list, as the diagnostic carries it.
 *
 * `finalScore` is the value the ranking sorted by; `confidence` is a display value that folds in
 * propagation-depth and error-bound penalties and therefore does NOT have to decrease with rank. Both are
 * carried, and the ladder prints the one it ordered by.
 */
export interface RankedService {
  /** The candidate service. */
  readonly serviceId: string;
  /** The display confidence, which need not be monotone in rank. */
  readonly confidence: number;
  /**
   * The exact value the ranking sorted by, or `undefined` when the artifact predates this field.
   *
   * Optional rather than defaulted, because substituting `confidence` for a missing sort key is precisely
   * the defect this field was added to remove.
   */
  readonly finalScore?: number | undefined;
  /** Propagation depth from the root, as the engine reported it. */
  readonly depth: number;
}

/** The decimal places the ladder prints for a ranking score. */
export const LADDER_SCORE_DECIMALS = 3;

/**
 * Render a ranked list as one line.
 *
 * **The contract is that the printed number is the sort key.** `finalScore` decreases with rank by
 * construction — the engine sorts by it, tie-broken on service id — so a reader can check the line against
 * itself, and a line whose numbers rise is a bug rather than a puzzle. Where the score is absent the cell
 * reads `-`, which is a statement that this artifact does not carry it: never a silent substitution of the
 * display value, because a reader has no way to tell a substituted quantity from a measured one.
 *
 * @param entries - The ranked candidates, best first.
 * @returns The rendered line, ending without a newline.
 */
export function formatRankingLadder(entries: readonly RankedService[]): string {
  const cells = entries.map((e) => {
    const score = e.finalScore === undefined ? '-' : e.finalScore.toFixed(LADDER_SCORE_DECIMALS);
    return `${e.serviceId}(${score},d${e.depth})`;
  });
  return `    Top-K: ${cells.join(' | ')}`;
}

/** How deep in the ranking a miss still counts as a *shallow* one. */
export const DEFAULT_SHALLOW_DEPTH = 5;

/**
 * Why a case was missed.
 *
 * `RETRIEVAL` means the truth is not in the set the engine ranked, so **no ranking of that set could have
 * returned it** — the definition is about the pool and not about the mechanism that emptied it of the truth.
 * Why it is absent is reported separately (see {@link LossRow.retrievalNotInGraph} and
 * {@link LossRow.retrievalNotRanked}), because the two mechanisms have different owners and the record cannot
 * always tell them apart; asserting one of them here would be asserting more than was measured.
 */
export type LossClass = 'CORRECT' | 'ENGINE_ERROR' | 'RETRIEVAL' | 'RERANK_SHALLOW' | 'RERANK_DEEP';

/** One case, as the census records it. */
export interface LossRecord {
  /** Stable case identifier. */
  readonly caseId: string;
  /** System-level cell key, e.g. `RE1:OnlineBoutique`. */
  readonly cell: string;
  /** Lowercase fault type. */
  readonly faultType: string;
  /** Ground-truth root-cause service id. */
  readonly truth: string;
  /** The engine's top-1 prediction, or `undefined` when it produced none. */
  readonly predicted?: string | undefined;
  /** Whether the top-1 prediction is the ground truth. */
  readonly correct: boolean;
  /** How many services the ranker could choose between. */
  readonly pool: number;
  /** Whether the ground truth is a node of the case's constructed graph. */
  readonly truthInGraph: boolean;
  /**
   * The truth's 1-based rank in the engine's FULL ranking, or `undefined` when it does not appear.
   *
   * Full, and not a top-5 prefix: a prefix cannot tell a truth at rank 6 from one at rank 40, and the
   * difference between those two is most of what a reranking fix is worth.
   */
  readonly truthRank?: number | undefined;
  /**
   * The truth's anomaly BEFORE the topological deduction, or absent when the truth is not a node of this graph.
   *
   * The one number that separates the two ways a truth can be missing from the ranking. `0` means nothing moved
   * at the origin — a signal problem, owned by the corpus or the detector. `> 0` with no rank means the node DID
   * deviate and the deduction deleted it, which is the operator doing exactly what `gate = 1`, `rho = 1` says it
   * does, and which `micro-kinetic-ts-docs/topo-discount-scope.md` §7.4 counts at twelve of ninety-four misses. Recorded as the
   * measured value rather than as a boolean: a boolean would have to pick a threshold, and the threshold that
   * matters here is `0`, which the value states itself.
   */
  readonly truthAnomalyBefore?: number | undefined;
  /**
   * The truth's anomaly AFTER the topological deduction, in the same space as {@link truthAnomalyBefore}.
   *
   * The measurement that makes {@link classifyTruthAbsence} a reading rather than an inference. Without it, "the
   * truth moved and is absent" is filed as the operator's deletion, which is true on a graph the builder never
   * normalised and NOT true on one it did: `rankNormalizeScores` sends the least anomalous node to exactly `0`
   * regardless of what the operator wrote there, so the pool filter can floor a node no charge touched.
   *
   * Absent when the artifact predates the column or the engine reports no deduction; the classifier falls back to
   * the inference and says so in the name it returns.
   */
  readonly truthAnomalyAfter?: number | undefined;
  /**
   * The deduction's own share for the truth, `min(anomaly, explained) / anomaly` in deviation space.
   *
   * A ratio, and therefore comparable across the two spaces: `1` is a callee accounting for everything, which at
   * the shipped `gate = 1` is the only share that is charged, and a value below `1` with an unchanged
   * `truthAnomalyAfter` is the gate refusing a measured share.
   */
  readonly truthShare?: number | undefined;
  /**
   * Which callee the charge was attributed to, with that callee's own level rise on the same case.
   *
   * The pair of rises is the whole point: the operator compares `a_callee` with `a_caller`, two deviations each
   * measured in its own series' dispersion, while a level rise is a ratio and needs no common unit. If a charged
   * truth's explainer rose by LESS than the truth did, the charge rests on the incomparable quantity and the arm
   * is a change of unit; if it rose by more, the operator read the data correctly and the case is a label or
   * geometry problem instead (`micro-kinetic-ts-docs/pool-absence-ledger.md` §4 is the pre-registration).
   */
  readonly truthExplainer?: TruthExplainer | undefined;
  /**
   * The truth's own LEVEL rise, measured on the series the engine was given — `max` over its metrics of the
   * post-injection median over the pre-injection median.
   *
   * {@link truthAnomalyBefore} is the engine's opinion about whether the origin moved; this is the input. The two
   * are not redundant: on the RCABench TrainTicket archive, 182 of 553 misses carry a level rise of at least
   * threefold, and **61 of those were scored below `0.1`** — a population no reading of the score alone can
   * separate from the cases where the origin genuinely stood still. `classifyDetectorBlindness` is the reader.
   *
   * Absent rather than `0` when no metric had enough samples on both sides of the anchor: a `0` would read as a
   * level that fell to nothing, which is a measurement this statistic did not take.
   */
  readonly truthLevelRise?: number | undefined;
  /**
   * The channel {@link truthLevelRise} was read from.
   *
   * Carried beside the number because the number is a maximum and a maximum names nothing: without it the ledger
   * can only compare the truth's strongest channel against the explainer's strongest channel and call the result
   * a comparison of two rises, which is how a pair of ratios of different quantities would pass for one.
   */
  readonly truthLevelRiseMetric?: string | undefined;
  /**
   * The truth's rises on every channel it reports, keyed by metric label.
   *
   * Paired with {@link TruthExplainer.channelRises} by the ledger, because the two maxima the charge compares are
   * one channel each and nothing guarantees they are the same channel. A charge whose sign flips between channels
   * is a charge about which channel the closure happened to pick, not about the data.
   */
  readonly truthChannelRises?: ChannelRises | undefined;
  /**
   * Whether the engine threw before producing a ranking.
   *
   * Its own class rather than a kind of miss, because such a case has no candidate pool to be inside or
   * outside of — `truthInGraph` would be a statement about a graph that was never built.
   */
  readonly errored?: boolean | undefined;
  /**
   * The truth's OWN evidence, as the engine recorded it, or absent when the ranking never surfaced it.
   *
   * The field that lets a `RERANK_DEEP` miss say whether the origin deviated AT ALL. A rank cannot: a truth
   * ranked 26th of 68 because 25 services moved and it did not is a signal problem, and one ranked 26th among
   * comparably-moving candidates is a ranking problem — and only the second is reachable by a ranking change.
   *
   * **Mirrored by LITERAL from `packages/kinetic`'s `TruthEvidence`**, because `benchmarks` does not depend on
   * that package and a cross-package import typechecks-fails (the vitest alias resolves it for tests only).
   * The agreement of the two declarations is fenced by test rather than assumed; a field renamed on one side
   * and not the other would otherwise leave this record describing a shape nothing produces.
   */
  readonly truthEvidence?: TruthEvidence | undefined;
  /**
   * The WINNER's `finalScore` broken into its named terms, as the engine emitted them.
   *
   * The other half of an attribution, and the reason this record can now answer a question it could only raise
   * before: a rank says a case was lost; the two breakdowns together say what it was lost TO. "Which term did
   * the truth lose on" is a question about a GAP, and the gap is `Σ (winner_i − truth_i)` — so one side is a
   * list of contributions to an unknown difference and both are needed.
   *
   * A literal mirror of the runner's `ScoreTerm`, fenced by test like `TruthEvidence` is.
   *
   * **The subtraction is only valid when the two candidates are on the same side of the label prior's pin.** Under
   * the shipped `tail` jurisdiction the published head is the one the prior-SILENT arithmetic produced, and the
   * prior's contribution is still summed into both sides — so on a case where the prior speaks and its swing
   * exceeds the separation, `Σ top1Terms` is BELOW the truth's `finalScore` although the truth was ranked second.
   * That is not an arithmetic error: it is the pin, and a census that differences the two sides without checking it
   * reports the sign of the gap backwards. Measured at 16 of the 19 TrainTicket near-ties
   * (`micro-kinetic-ts-docs/head-pin-price.md` §2); `benchmarks/src/weight-replay.ts`'s `replayCase` reproduces the order and names
   * the divergence, which is the check this field requires.
   */
  readonly top1Terms?: readonly ScoreTerm[] | undefined;
  /**
   * What the LATENCY CHANNEL's corpus supplied for THIS case, as the corpus owner wrote it.
   *
   * The census counts the channel by (suite, system) — which is the unit a percentage is reported in and not
   * the unit a decision is made in. The channel's own measurement (`micro-kinetic-ts-docs/latency-channel-views.md`) closed it as
   * an unconditional default and left a ROUTING question whose population is the case: on the run that supplied
   * the whole-file view, RE3 TrainTicket gained 8 cases and lost none while RE3 OnlineBoutique lost 5 and gained
   * 2, so the two cells want opposite configurations and the difference is not a system's name.
   *
   * REQUIRED rather than optional: every record is built from a case the corpus owner assembled, so an absent
   * supply would mean the instrument did not run — and an optional field would file "this case carried no
   * spans" and "nobody recorded what it carried" as the same record, which reads a missing measurement as a
   * measured zero. The three row counts are the CORPUS's, not the run's: `wholeFileRows` stays populated on a
   * run whose own view is `shipped`, which is what lets an artifact say *the corpus could supply this and the
   * configuration declines to read it*.
   *
   * The OWNER's type rather than a mirror of it. `TruthEvidence` above is mirrored because `benchmarks` does not
   * depend on `packages/kinetic`; inside one package a second declaration of one shape is an owner with none.
   */
  readonly latencySupply: LatencyRouteEntry;
  /**
   * Where the winner sat relative to the truth in THIS case's call graph — see {@link classifyWinnerRelation}.
   *
   * Optional because it is a fact about the winner, and a case the engine answered correctly has no loss to
   * direct; a record read back from an artifact written before the field existed also has none, which is a
   * different absence and is reported as `unstated` rather than folded into `unrelated`.
   */
  readonly winnerRelation?: WinnerRelation | undefined;
  /** The hop count {@link winnerRelation} holds at, or absent with it. */
  readonly winnerHops?: number | undefined;
  /**
   * What the anchored window did to THIS case's series — placed, refused, and why.
   *
   * The instrument §187.7 owed and §188.5 proved could not be built against the corpus rows: the loader aligns
   * and reshapes a series before the engine sees it, so a census over `metrics.json` measures a different
   * object. This one is taken on the series the ENGINE receives, through the engine's own
   * `probePreInjectionWindow` and `judgePreWindowDrift`, so a refusal counted here is a refusal that happened.
   *
   * REQUIRED, on the rule `latencySupply` follows: an absent census would mean the instrument did not run, and
   * an optional field would file "no window was placed" and "nobody counted" as the same record.
   */
  readonly anchorCensus: AnchorCensus;
}

/**
 * WHY a term contributed exactly zero — one value per mechanism the ranking formula actually has.
 *
 * The six are the point of recording one: a zero produced by any of them is the SAME NUMBER and a different
 * problem, and a table of contributions cannot separate them because a difference between two zeros is zero.
 *
 * The `INPUT_` prefix is the union's own convention and means "this cause names the OPTIONAL source it read in
 * `ScoreTerm.source`", which is what lets this module read the name by PREFIX rather than by enumerating the
 * family — see `summarizeTermZeroes`.
 */
export type TermZeroCause =
  /** The term's configured weight is 0, so the zero is a CONFIGURATION fact and licenses no corpus inference. */
  | 'WEIGHT_ZERO'
  /** The whole OPTIONAL source the term reads is ABSENT from the graph. */
  | 'INPUT_MAP_ABSENT'
  /** The OPTIONAL source is present and carries NO candidates at all: a producer that ran and emitted nothing. */
  | 'INPUT_MAP_EMPTY'
  /** The OPTIONAL source is present but carries no entry for this candidate. */
  | 'INPUT_ENTRY_ABSENT'
  /** The weight and the input are present, and a gate in the formula overrode a non-zero value. */
  | 'MASKED'
  /** The weight and the input are present, no gate applies, and the value read is exactly 0. */
  | 'VALUE_ZERO';

/**
 * One named contribution to a ranking score, weight already applied.
 *
 * A literal mirror of the producer's declaration — see `LossRecord.truthEvidence` for why `benchmarks` copies
 * the shape instead of importing it, and for the fence that holds the two declarations together.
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
 * The ground truth's own score and the evidence the engine recorded for it, in the engine's own terms.
 *
 * A literal mirror of `packages/kinetic`'s interface of the same name — see `LossRecord.truthEvidence` for why
 * it is copied rather than imported, and for the fence that holds the two declarations together.
 */
export interface TruthEvidence {
  /** The truth's `rca_score`: the self-anomaly term of its `finalScore`. */
  readonly rcaScore?: number | undefined;
  /** The threshold `rca_score` was judged against, AS THE ENGINE RECORDED IT. */
  readonly rcaThreshold?: number | undefined;
  /** The truth's collision contribution, when the collision term produced one. */
  readonly collisionGain?: number | undefined;
  /** The truth's `finalScore` — the value the ranking sorted by. */
  readonly finalScore?: number | undefined;
  /**
   * The truth's `finalScore` broken into its named terms, as the engine emitted them.
   *
   * The side of the gap that belongs to the truth. Kept on the evidence object rather than as a sibling field
   * because it IS evidence about the truth, and a reader asking "what did the truth score on each term" should
   * not have to know which of two top-level fields holds it.
   */
  readonly terms?: readonly ScoreTerm[] | undefined;
  /** The truth's propagation depth, as the ranking reported it. */
  readonly depth: number;
  /** Whether the ranking found the truth by tree search rather than in the full graph. */
  readonly viaTreeSearch: boolean;
  /** How many evidence metrics the engine recorded for the truth. */
  readonly metricCount: number;
  /**
   * The share of the truth's own anomaly its callees accounted for, when the topological deduction ran and
   * considered the truth.
   *
   * The reading an arm of `topoDiscountGate` cannot be chosen without: the gate's question is a ratio, and
   * the artifact otherwise carries only the anomaly that ratio produced — which is the same value at every
   * gate for a case whose share sits above the grid's top, and says nothing about WHICH gate would spare it.
   */
  readonly topoShare?: number | undefined;
  /** The gate `topoShare` was compared with, so the pair can be judged without the run's configuration line. */
  readonly topoGate?: number | undefined;
}

/**
 * Which of the two problems a `RERANK_DEEP` miss is, decided by the ENGINE'S OWN threshold.
 *
 * `RERANK_DEEP` says the truth was in the pool and placed beyond the shallow depth. It does not say whether the
 * origin's telemetry moved, and the two cases want opposite work: a fully-saturated recall problem wants the
 * ranking fixed, and an origin that never deviated wants the signal found — no reweighting of a candidate
 * whose self-anomaly term did not clear the engine's own bar will lift it, because there is nothing there to
 * weight.
 *
 * The boundary is `rcaScore > rcaThreshold`, where **both values are the engine's**: the threshold travels in
 * the record rather than being restated here, so this module cannot silently disagree with the cut the engine
 * applied. `UNSTATED` is a class rather than a default — a row whose engine produced no `rca_score`, or no
 * threshold with it, is one this split CANNOT decide, and filing it under either answer would be the defect
 * this repository keeps recording: naming a mechanism the instrument cannot see.
 */
export type DeepEvidenceClass = 'LOCAL_EVIDENCE_PRESENT' | 'NO_LOCAL_EVIDENCE' | 'UNSTATED';

/**
 * Decide a deep miss's evidence class, from the truth's own recorded score and threshold.
 *
 * @param evidence - The truth's evidence, or `undefined` when the ranking never surfaced it.
 * @returns The class. `UNSTATED` whenever the engine did not record the value or its threshold.
 */
export function classifyDeepEvidence(evidence: TruthEvidence | undefined): DeepEvidenceClass {
  if (evidence === undefined) return 'UNSTATED';
  const { rcaScore, rcaThreshold } = evidence;
  if (rcaScore === undefined || rcaThreshold === undefined) return 'UNSTATED';
  return rcaScore > rcaThreshold ? 'LOCAL_EVIDENCE_PRESENT' : 'NO_LOCAL_EVIDENCE';
}

/**
 * The term the WINNER won on: the largest contribution advantage it held over the truth.
 *
 * ## The question this answers, and the one it refuses to
 *
 * `finalScore` is a sum, so the margin between two candidates is `Σ (winner_i − truth_i)`. The term with the
 * largest POSITIVE difference is the one that decided the case in the winner's favour — the term the truth
 * "lost on" in the only sense a ranking supports.
 *
 * **It is not a claim about causality, and the name does not pretend otherwise.** A term can be the largest gap
 * for two different reasons: the winner earned more there, or the truth was penalised there. The two are not
 * separated by this function, so it returns the NAME and the caller may report the shares — but no caller may
 * turn it into "this term is the bug", because a gap has two ends and this measures the difference rather than
 * either end. The field the doc points at is the terms themselves, which are both on the record.
 *
 * `undefined` when either side is missing, or when the two sides do not share a single term name — which would
 * mean the record carries breakdowns of two different scores, and a gap between those is not a quantity.
 *
 * @param truthTerms - The truth's breakdown, when the ranking surfaced it.
 * @param winnerTerms - The winner's breakdown.
 * @returns The term name with the largest positive truth-to-winner gap, or `undefined`.
 */
export function dominantLostTerm(
  truthTerms: readonly ScoreTerm[] | undefined,
  winnerTerms: readonly ScoreTerm[] | undefined,
): string | undefined {
  if (truthTerms === undefined || winnerTerms === undefined) return undefined;
  const winner = new Map(winnerTerms.map((t) => [t.name, t.contribution]));
  let best: { name: string; gap: number } | undefined;
  for (const t of truthTerms) {
    const w = winner.get(t.name);
    if (w === undefined) continue;
    const gap = w - t.contribution;
    // ONLY a positive difference is a candidate, and the condition is in the guard rather than in a later
    // filter: a term the truth LEADS on is not a term it lost on, and an implementation that seeded `best`
    // with the first term regardless of sign would name it whenever the truth happened to lead everywhere.
    //
    // Strictly greater, so ties resolve to the FIRST term in the formula's order rather than to whichever the
    // iteration reached last: a tie broken by map order is a different answer on a different engine.
    if (gap > 0 && (best === undefined || gap > best.gap)) best = { name: t.name, gap };
  }
  return best?.name;
}

/**
 * Name the failure in one case.
 *
 * @param record - One case's census row.
 * @param shallowDepth - The deepest rank still called *shallow*.
 * @returns The class.
 */
export function classifyLoss(
  record: LossRecord,
  shallowDepth: number = DEFAULT_SHALLOW_DEPTH,
): LossClass {
  if (record.errored === true) return 'ENGINE_ERROR';
  if (record.correct) return 'CORRECT';
  // The pool is the set the engine ranked, so absence is decided by the rank and not by the graph: a truth the
  // graph holds but the ranking never surfaces is still one no ranking of THIS pool could have returned.
  if (record.truthRank === undefined) return 'RETRIEVAL';
  return record.truthRank <= shallowDepth ? 'RERANK_SHALLOW' : 'RERANK_DEEP';
}

/**
 * Why the truth does or does not appear in the ranking, with the ABSENCES kept apart.
 *
 * `RETRIEVAL` is one class and several different facts. Until iteration 166 the census could not separate them,
 * because `truthRank === undefined` is the same record whether the graph never held the service, the service
 * never deviated, or the topological deduction deleted it — and the three have different owners: the first is a
 * corpus or graph-construction question, the second a detector or telemetry one, and the third is the operator
 * behaving exactly as `gate = 1` says it should (`micro-kinetic-ts-docs/topo-discount-scope.md` §7.4).
 *
 * ## The two generations of this answer, and why both are still here
 *
 * `explained` is an INFERENCE: `truthAnomalyBefore > 0` and no rank, therefore the operator deleted it. It is
 * valid where the pool filter reads the space the operator wrote — a graph the builder never normalised, i.e.
 * the OnlineBoutique and SockShop cells — and it is an assumption on the TrainTicket cells, where
 * `rankNormalizeScores` sends the least anomalous node to exactly `0` whatever the operator wrote. There, an
 * absent truth with a positive `before` can be a node the TRANSFORM floored: the operator charged nothing and the
 * filter still refused it.
 *
 * `truthAnomalyAfter` and `truthShare` turn the inference into a reading. When they are present the three
 * absences are decided by what the operator actually did — `zeroed` (charged in full, `after = 0`), `floored`
 * (`after > 0`, so the filter's zero came from somewhere other than this operator), `partial` (`0 < after <
 * before`, a charge the gate let through without reaching zero) — and `explained` survives only for the artifacts
 * that carry no after-column. A record that cannot be measured is never reported as a measured answer, which is
 * the rule this module applies to every other absence.
 */
export type TruthAbsence =
  | 'ranked'
  | 'zeroed'
  | 'partial'
  | 'floored'
  | 'explained'
  | 'silent'
  | 'not-in-graph'
  | 'errored'
  | 'unmeasured';

/**
 * Classify why the truth is or is not in the ranking — see {@link TruthAbsence}.
 *
 * @param record - The case's census row, or the subset of it a caller has in hand.
 * @returns The absence, or `ranked` when the truth carries a rank.
 */
export function classifyTruthAbsence(record: {
  readonly truthInGraph: boolean;
  readonly errored?: boolean | undefined;
  readonly truthRank?: number | undefined;
  readonly truthAnomalyBefore?: number | undefined;
  readonly truthAnomalyAfter?: number | undefined;
}): TruthAbsence {
  if (record.errored === true) return 'errored';
  // The rank first: an admitted truth needs no explanation, and asking for one would make this function's
  // answer depend on a column an older artifact may not carry.
  if (record.truthRank !== undefined) return 'ranked';
  if (!record.truthInGraph) return 'not-in-graph';
  if (record.truthAnomalyBefore === undefined) return 'unmeasured';
  // A truth that never deviated has nothing to be charged for, and the after-column cannot change that: the
  // measured and the inferred answer are the same word here, which is why this branch comes before the split.
  if (!(record.truthAnomalyBefore > 0)) return 'silent';
  const after = record.truthAnomalyAfter;
  if (after === undefined) return 'explained';
  // `<= 0` rather than `=== 0`: a float that underflows to `-1e-18` is a node the filter refuses exactly as it
  // refuses a zero, and reporting it as `partial` would name a charge that left a positive anomaly behind.
  if (!(after > 0)) return 'zeroed';
  return after < record.truthAnomalyBefore ? 'partial' : 'floored';
}

/**
 * One callee's charge against the truth, with the two LEVEL rises the charge can be judged by.
 *
 * See {@link LossRecord.truthExplainer} for why the pair of rises is the reading rather than the contribution.
 */
export interface TruthExplainer {
  /** The callee whose `weight × anomaly` was the largest single contribution to the truth's explanation. */
  readonly via: string;
  /** That contribution, in the space the operator worked in. */
  readonly contribution: number;
  /**
   * The explainer's own LEVEL rise — `max` over its metrics of post-median over pre-median — or absent when no
   * metric had enough samples.
   *
   * Measured on the same case, the same series map and the same cut as the truth's own rise, so the comparison
   * is between two measurements of one statistic rather than between a statistic and a score.
   */
  readonly levelRise?: number | undefined;
  /**
   * The channel {@link levelRise} was read from, when the artifact carries it.
   *
   * A maximum over a service's metrics is one channel's ratio rather than an aggregate, so a pair of rises is
   * only a like-for-like comparison when both came from the SAME channel — `latency-90`'s twentyfold rise and
   * `error`'s fortyfold one are not two readings of one quantity. Absent on artifacts that predate the field,
   * and absent is not "different": an unnamed channel is a comparison the ledger declines to call.
   */
  readonly levelRiseMetric?: string | undefined;
  /**
   * The explainer's rises on EVERY channel it reports, keyed by metric label.
   *
   * The maxima in {@link levelRise} and {@link LossRecord.truthLevelRise} are two channels' ratios, and they can be
   * different channels — which is why a pair of maxima is not automatically a comparison. This map is what lets
   * the ledger pair the two services channel by channel and say whether the sign of the comparison survives.
   */
  readonly channelRises?: ChannelRises | undefined;
}

/** The fewest samples a side of the injection boundary needs before its median is a median. */
export const DEFAULT_LEVEL_MIN_SAMPLES = 3;

/** How far the truth's own level must rise before the movement is a movement this census will name. */
export const DEFAULT_DETECTOR_BLIND_RISE = 3;

/**
 * The score below which the engine is said to have reported nothing about a channel that moved.
 *
 * A bar, and the sensitivity of the count to it is recorded rather than assumed: on the 1 303 paired RCABench
 * cases the flagged population is 13 at 0.02, 38 at 0.05, **61 at 0.10**, 62 at 0.20 and 65 at 0.50, against
 * 0, 1, **1**, 2 and 15 on the 750 cases the same arm gets right. The separation is flat between 0.05 and 0.20
 * and the hits stay at or near zero across it, which is what makes the bar a reading rather than a fit.
 */
export const DEFAULT_DETECTOR_BLIND_SCORE = 0.1;

/**
 * The truth's own LEVEL rise, measured on the series the engine was given — the largest ratio of a post-injection
 * median to the same metric's pre-injection median.
 *
 * ## Why this exists next to `truthAnomalyBefore`, which measures the same question
 *
 * It does not. `truthAnomalyBefore` is the engine's OPINION about whether the origin moved, and a detector can be
 * blind to a shape: `re3tt_ts-assurance-service_ck_1344` carries a `cpu` level that goes `0.0215 → 2.718` and the
 * engine reports `0.000`. A census that reads only the score cannot tell "nothing moved at the origin" from
 * "something moved and the detector did not see it", and those two have different owners — the corpus and the
 * estimator respectively.
 *
 * So the level is read from the INPUT: each metric's pre-injection median against its post-injection median, split
 * at the case's own anchor. The statistic is a median on both sides rather than a mean or an endpoint because a
 * kill-and-restart is a HUMP: it ramps, holds and returns, so an endpoint reading of either end sees baseline and
 * a mean is diluted by whichever side the restart happens on. The maximum over the truth's metrics is taken
 * because a fault shows in one channel, not in all of them, and requiring more than one would make the census a
 * statement about the fault's breadth rather than about the engine's blindness.
 *
 * @param series - The truth's metrics, as the engine received them (already reshaped by the loader).
 * @param injectTimeMs - The case's injection anchor, in the series' own units.
 * @param minSamples - The fewest samples either side needs; a median of two is an average.
 * @returns The largest ratio, or `undefined` when no metric had enough samples on both sides — an absence, never
 *   a `0`, because a `0` would read as "the level fell to nothing".
 */
export function measureTruthLevelRise(
  series: readonly TimeSeries[] | undefined,
  injectTimeMs: number,
  minSamples: number = DEFAULT_LEVEL_MIN_SAMPLES,
): number | undefined {
  return measureLevelRise(series, injectTimeMs, minSamples)?.rise;
}

/** A level rise and the channel it came from. */
export interface LevelRiseReading {
  /** The largest post-over-pre median ratio over the service's metrics. */
  readonly rise: number;
  /**
   * The metric that produced it.
   *
   * The maximum is not an aggregate: `10` is one channel's ratio and states nothing about the rest, so two of
   * these compared without their names are two ratios of possibly different quantities. That is the objection
   * `micro-kinetic-ts-docs/pool-absence-ledger.md` §4 raises against comparing two z-scores, and a closure that takes a maximum
   * over a per-service channel set can reintroduce it one level down. Naming the argmax is what makes the pair
   * auditable; it is the same move the topological deduction's own `explainer` makes on `via`.
   */
  readonly metric: string;
}

/**
 * Read a service's level rise and name the channel that carried it.
 *
 * One implementation behind both signatures: {@link measureTruthLevelRise} returns this reading's `rise` and
 * nothing else, so a ledger comparing a rise with a rise cannot accidentally compare a rise with a different
 * statistic. Ties resolve to the first series in the given order — the order the loader produced, which is stable
 * across runs — so an artifact's own `metric` field is reproducible rather than "whichever channel happened to win".
 *
 * @param series - A service's metrics, as the engine received them.
 * @param injectTimeMs - The case's injection anchor.
 * @param minSamples - The fewest samples either side of the anchor needs.
 * @returns The largest ratio with its channel name, or `undefined` when no channel qualified.
 */
export function measureLevelRise(
  series: readonly TimeSeries[] | undefined,
  injectTimeMs: number,
  minSamples: number = DEFAULT_LEVEL_MIN_SAMPLES,
): LevelRiseReading | undefined {
  if (series === undefined || series.length === 0) return undefined;
  if (!Number.isFinite(injectTimeMs)) return undefined;
  let best: LevelRiseReading | undefined;
  for (const ts of series) {
    const rise = channelRise(ts, injectTimeMs, minSamples);
    if (rise === undefined) continue;
    if (best === undefined || rise > best.rise) best = { rise, metric: ts.label };
  }
  return best;
}

/** One service's level rises, keyed by the metric each was read from. */
export type ChannelRises = Readonly<Record<string, number>>;

/**
 * Read EVERY channel's level rise, rather than the maximum over them.
 *
 * The maximum answers "did anything move", which is the question `classifyDetectorBlindness` asks. It is the wrong
 * question for a CHARGE: the operator compares `a_v` with `w·a_c`, two maxima over two different channel sets, and
 * a maximum is one channel's ratio — so the comparison can be arithmetically right and still put `latency-50`
 * against `latency-90`. Only the whole map says whether the sign of the comparison holds on a channel both
 * services reported, which is the only form of the question that has one answer.
 *
 * @param series - A service's metrics, as the engine received them.
 * @param injectTimeMs - The case's injection anchor.
 * @param minSamples - The fewest samples either side of the anchor needs.
 * @returns Every channel a ratio could be read from, or `undefined` when none could — never an empty object, so a
 *   service nothing was measured on cannot be read as a service that moved by nothing.
 */
export function measureChannelRises(
  series: readonly TimeSeries[] | undefined,
  injectTimeMs: number,
  minSamples: number = DEFAULT_LEVEL_MIN_SAMPLES,
): ChannelRises | undefined {
  if (series === undefined || series.length === 0) return undefined;
  if (!Number.isFinite(injectTimeMs)) return undefined;
  const rises: Record<string, number> = {};
  let measured = 0;
  for (const ts of series) {
    const rise = channelRise(ts, injectTimeMs, minSamples);
    if (rise === undefined) continue;
    // First writer wins, so a corpus that repeats a label cannot make the map depend on the second copy.
    if (ts.label in rises) continue;
    rises[ts.label] = rise;
    measured++;
  }
  return measured === 0 ? undefined : rises;
}

/**
 * One series' post-over-pre median ratio.
 *
 * @param ts - One metric series.
 * @param injectTimeMs - The case's injection anchor.
 * @param minSamples - The fewest samples either side of the anchor needs.
 * @returns The ratio, or `undefined` when the channel cannot be read — too few samples on a side, a non-positive
 *   baseline, or a ratio that overflows.
 */
function channelRise(ts: TimeSeries, injectTimeMs: number, minSamples: number): number | undefined {
  const pre: number[] = [];
  const post: number[] = [];
  const n = Math.min(ts.timestamps.length, ts.values.length);
  for (let i = 0; i < n; i++) {
    const value = ts.values[i]!;
    if (!Number.isFinite(value)) continue;
    (ts.timestamps[i]! < injectTimeMs ? pre : post).push(value);
  }
  if (pre.length < minSamples || post.length < minSamples) return undefined;
  const before = median(pre);
  const after = median(post);
  // A non-positive baseline cannot be divided into a ratio: the rise would be `Infinity` and the census would
  // name a movement no bar could ever be compared against — the same refusal `computeEdgeLatencyByCallee`
  // makes of a zero pre-window, and for the same reason.
  if (!(before > 0)) return undefined;
  const rise = after / before;
  return Number.isFinite(rise) ? rise : undefined;
}

/** Which side a shared channel favours. */
export type ChannelVerdict = 'truth-higher' | 'explainer-higher' | 'tied';

/** One channel both services reported, with both ratios and which side is larger. */
export interface ChannelPair {
  /** The metric label the two ratios were read from. */
  readonly metric: string;
  /** The truth's ratio on this channel. */
  readonly truthRise: number;
  /** The explainer's ratio on the same channel. */
  readonly explainerRise: number;
  /** Which side rose further. A tie is a tie: it is neither side's evidence. */
  readonly verdict: ChannelVerdict;
}

/**
 * Pair two services' channel maps and say which side wins each shared channel.
 *
 * A channel only one side reports is not a comparison and is dropped; two maps with no shared label return an
 * empty array, which the ledger prints as "no common channel" rather than as a tie.
 *
 * @param truth - The truth's channel rises, or absent when nothing could be measured.
 * @param explainer - The explainer's, likewise.
 * @returns One entry per shared channel, ordered by metric name through the repository's one order convention so
 *   two artifacts can be diffed line by line.
 */
export function compareChannels(
  truth: ChannelRises | undefined,
  explainer: ChannelRises | undefined,
): ChannelPair[] {
  if (truth === undefined || explainer === undefined) return [];
  const shared = Object.keys(truth).filter((metric) => metric in explainer);
  shared.sort(compareCasePaths);
  return shared.map((metric) => {
    const truthRise = truth[metric]!;
    const explainerRise = explainer[metric]!;
    const verdict: ChannelVerdict =
      truthRise === explainerRise
        ? 'tied'
        : truthRise > explainerRise
          ? 'truth-higher'
          : 'explainer-higher';
    return { metric, truthRise, explainerRise, verdict };
  });
}

/** What the pair of measurements says about one miss: see {@link classifyDetectorBlindness}. */
export type DetectorBlindness = 'blind' | 'scored' | 'unmoved' | 'unmeasured' | 'correct';

/**
 * Did the truth move, and did the engine report it?
 *
 * Four answers, and the fourth is the one this class exists to keep out of the others:
 *
 * - `correct` — nothing to explain;
 * - `unmoved` — the truth's own level did not rise by {@link DEFAULT_DETECTOR_BLIND_RISE}; the fault is not in
 *   this channel and no estimator change would find it there;
 * - `scored` — the truth moved AND the engine gave it at least {@link DEFAULT_DETECTOR_BLIND_SCORE}; the case was
 *   lost on ORDERING, which is the population `micro-kinetic-ts-docs/loss-decomposition.md` §5 already owns;
 * - `blind` — the truth moved and the engine gave it less than that. **This is the class no other instrument can
 *   name**, and it is the one a new estimator statistic can act on;
 * - `unmeasured` — either measurement is missing. Reported rather than folded into `unmoved`: a record from an
 *   artifact written before the column existed is not a record of a level that did not move.
 *
 * @param record - The case's census row, or the subset of it a caller has in hand.
 * @returns Which of the five holds.
 */
export function classifyDetectorBlindness(record: {
  readonly correct: boolean;
  readonly truthLevelRise?: number | undefined;
  readonly truthAnomalyBefore?: number | undefined;
}): DetectorBlindness {
  if (record.correct) return 'correct';
  const rise = record.truthLevelRise;
  const score = record.truthAnomalyBefore;
  if (rise === undefined || score === undefined) return 'unmeasured';
  if (!(rise >= DEFAULT_DETECTOR_BLIND_RISE)) return 'unmoved';
  return score < DEFAULT_DETECTOR_BLIND_SCORE ? 'blind' : 'scored';
}

/** How many misses fall in each {@link DetectorBlindness} class. */
export type DetectorBlindnessCounts = Readonly<Record<DetectorBlindness, number>>;

/**
 * Count the five classes over a set of records.
 *
 * The reader for {@link LossRecord.truthLevelRise}: a column nothing reads is a column that drifts, and this
 * repository has paid for that class before (`root_cause_services` was written to disk with no reader).
 *
 * @param records - Every case's census row.
 * @returns The counts, with every class present — a class whose count is absent and one whose count is zero are
 *   different facts about an artifact, and `0` states the second.
 */
export function countDetectorBlindness(
  records: readonly {
    readonly correct: boolean;
    readonly truthLevelRise?: number | undefined;
    readonly truthAnomalyBefore?: number | undefined;
  }[],
): DetectorBlindnessCounts {
  const counts: Record<DetectorBlindness, number> = {
    correct: 0,
    blind: 0,
    scored: 0,
    unmoved: 0,
    unmeasured: 0,
  };
  for (const record of records) counts[classifyDetectorBlindness(record)]++;
  return counts;
}

/** The counts for one (suite, system) group. */
export interface LossRow {
  /** Suite name, as the case id declared it. */
  readonly suite: string;
  /** System name. */
  readonly system: string;
  /** Cases in the group. */
  readonly cases: number;
  /** Cases answered correctly. */
  readonly correct: number;
  /** Cases whose analysis threw: no ranking exists, so they are neither retrieved nor reranked. */
  readonly engineError: number;
  /** Misses whose truth is not in the candidate pool: no ranking of that pool could have returned it. */
  readonly retrieval: number;
  /** Of those, the truth was never a node of the case's graph. */
  readonly retrievalNotInGraph: number;
  /**
   * Of those, the truth IS a node of the case's graph and the ranking never surfaces it.
   *
   * Reported as a mechanism rather than as a verdict: the pruner may legitimately have removed the node from
   * what it scored, and separating that from a ranker that dropped a candidate it was handed needs the scored
   * set, which this record does not carry. Both are retrieval failures; only one would be a defect.
   */
  readonly retrievalNotRanked: number;
  /** Misses whose truth was in the pool and placed inside the shallow depth. */
  readonly rerankShallow: number;
  /** Misses whose truth was in the pool and placed deeper than the shallow depth. */
  readonly rerankDeep: number;
  /**
   * Of the deep half, how many had NO local evidence above the engine's own threshold.
   *
   * The origin's self-anomaly did not clear the bar the engine judged it against, so it was ranked deep among
   * candidates that did — a signal problem, and not one a reweighting recovers.
   */
  readonly deepNoLocalEvidence: number;
  /** Of the deep half, how many DID clear the bar and were still placed deep: a ranking problem. */
  readonly deepLocalEvidencePresent: number;
  /**
   * Of the deep half, how many this split cannot decide.
   *
   * Non-zero means the engine did not record `rca_score` or the threshold it was judged against, and it is
   * reported rather than folded into either answer for the reason {@link DeepEvidenceClass} gives.
   */
  readonly deepEvidenceUnstated: number;
  /**
   * Misses whose truth MOVED and whose score says the engine did not see it — {@link DetectorBlindness}'s
   * `blind` class, counted in the same pass as everything else.
   *
   * Reported beside `deepNoLocalEvidence` because the two are read as if they were one: "no local evidence" is
   * the engine's opinion, and this is the input. A cell whose `deepNoLocalEvidence` is large and whose
   * `detectorBlind` is zero is a cell whose origin genuinely stood still; a cell where the two agree is a cell
   * whose estimator is dropping what the corpus supplied.
   */
  readonly detectorBlind: number;
  /**
   * Of the deep half, which TERM the winner won on, by count.
   *
   * The attribution the block was missing: the truth carried local evidence, was scored, was placed deep — and
   * this says which contribution the candidate that beat it was ahead on. Sorted by count descending and, on a
   * tie, by term NAME rather than by insertion order: a distribution whose order depends on the iteration order
   * of a map is a different table on a different engine, and an artifact that changes when nothing changed is
   * one nobody can diff.
   *
   * Deep cases whose breakdowns are absent from the record are NOT counted here — they appear in
   * {@link deepAttributionUnavailable} — because a case that could not be attributed is a fact about the
   * record, and folding it into a term would read as one.
   */
  readonly deepLostOn: readonly { readonly term: string; readonly count: number }[];
  /** Deep cases this module could not attribute, because the record lacks one side's breakdown. */
  readonly deepAttributionUnavailable: number;
  /** The median candidate-pool size, so the retrieval half has a denominator. */
  readonly poolMedian: number;
  /**
   * The same cases, tallied by fault type.
   *
   * Carried on the row because the published cell `AVERAGE` is the UNWEIGHTED MEAN of the per-type
   * accuracies while {@link cases}/{@link correct} weight every case equally — two quantities under one
   * noun, agreeing on RE1 and separating on RE2 and RE3. Printing the pair needs the population, and a
   * formatter that recomputes it from counts alone cannot have it: the mean over types is not a function
   * of the two totals. Before this field the report quoted **another run's** pair as if it described the
   * run printing it, which is the defect this row exists to close.
   *
   * Ordered by fault type, so the printed breakdown is stable across artifacts.
   */
  readonly faultTypes: readonly FaultTypeTally[];
}

/** One fault type's share of a cell: the denominator and numerator of its own accuracy. */
export interface FaultTypeTally {
  /** Lowercase fault type, as the record declared it. */
  readonly faultType: string;
  /** Cases of this type in the cell. */
  readonly cases: number;
  /** Of those, the ones answered correctly — classified by {@link classifyLoss}, the same rule `correct` uses. */
  readonly correct: number;
}

/** The suite and system a cell key declares, or `('unrecognised', 'unrecognised')`. */
export function splitCell(cell: string): readonly [string, string] {
  const at = cell.indexOf(':');
  if (at <= 0 || at === cell.length - 1) return ['unrecognised', 'unrecognised'];
  return [cell.slice(0, at), cell.slice(at + 1)];
}

/**
 * Count the classes per (suite, system).
 *
 * @param records - Every case's census row.
 * @param shallowDepth - The deepest rank still called *shallow*.
 * @returns One row per group, ordered by suite then system.
 */
export function summarizeLoss(
  records: readonly LossRecord[],
  shallowDepth: number = DEFAULT_SHALLOW_DEPTH,
): LossRow[] {
  const groups = new Map<string, LossRecord[]>();
  for (const r of records) {
    const at = groups.get(r.cell);
    if (at === undefined) groups.set(r.cell, [r]);
    else at.push(r);
  }
  const rows: LossRow[] = [];
  for (const cell of [...groups.keys()].sort()) {
    const members = groups.get(cell)!;
    const [suite, system] = splitCell(cell);
    const counts: Record<LossClass, number> = {
      CORRECT: 0,
      ENGINE_ERROR: 0,
      RETRIEVAL: 0,
      RERANK_SHALLOW: 0,
      RERANK_DEEP: 0,
    };
    let notInGraph = 0;
    // The deep half's evidence split, accumulated in the SAME pass as the class counts: a second walk of
    // `members` would be a second answer to "which rows are DEEP", and the two agree until one is edited.
    const deepEvidence: Record<DeepEvidenceClass, number> = {
      LOCAL_EVIDENCE_PRESENT: 0,
      NO_LOCAL_EVIDENCE: 0,
      UNSTATED: 0,
    };
    // The detector-blindness count, accumulated in the same pass for the same reason.
    let detectorBlind = 0;
    // The attribution, accumulated in the same pass for the same reason.
    const lostOn = new Map<string, number>();
    let deepUnattributed = 0;
    // The per-fault-type tally, in the SAME pass: a second walk would be a second answer to "how many of
    // this type are correct", and the two agree until one of them is edited. The numerator is the class,
    // not the record's own `correct` flag, so the tally and the case-level numerator cannot disagree.
    const byType = new Map<string, { cases: number; correct: number }>();
    const bump = (m: Map<string, number>, k: string): void => {
      m.set(k, (m.get(k) ?? 0) + 1);
    };
    for (const m of members) {
      const cls = classifyLoss(m, shallowDepth);
      counts[cls]++;
      const tally = byType.get(m.faultType) ?? { cases: 0, correct: 0 };
      tally.cases++;
      if (cls === 'CORRECT') tally.correct++;
      byType.set(m.faultType, tally);
      if (cls === 'RETRIEVAL' && !m.truthInGraph) notInGraph++;
      if (classifyDetectorBlindness(m) === 'blind') detectorBlind++;
      if (cls === 'RERANK_DEEP') {
        deepEvidence[classifyDeepEvidence(m.truthEvidence)]++;
        const term = dominantLostTerm(m.truthEvidence?.terms, m.top1Terms);
        if (term === undefined) deepUnattributed++;
        else bump(lostOn, term);
      }
    }
    rows.push({
      suite,
      system,
      cases: members.length,
      correct: counts.CORRECT,
      engineError: counts.ENGINE_ERROR,
      retrieval: counts.RETRIEVAL,
      retrievalNotInGraph: notInGraph,
      retrievalNotRanked: counts.RETRIEVAL - notInGraph,
      rerankShallow: counts.RERANK_SHALLOW,
      rerankDeep: counts.RERANK_DEEP,
      deepNoLocalEvidence: deepEvidence.NO_LOCAL_EVIDENCE,
      deepLocalEvidencePresent: deepEvidence.LOCAL_EVIDENCE_PRESENT,
      deepEvidenceUnstated: deepEvidence.UNSTATED,
      detectorBlind,
      deepLostOn: [...lostOn.entries()]
        .map(([term, count]) => ({ term, count }))
        .sort((a, b) => b.count - a.count || (a.term < b.term ? -1 : 1)),
      deepAttributionUnavailable: deepUnattributed,
      poolMedian: median(members.map((m) => m.pool)),
      faultTypes: [...byType.entries()]
        .map(([faultType, t]) => ({ faultType, cases: t.cases, correct: t.correct }))
        .sort((a, b) => (a.faultType < b.faultType ? -1 : 1)),
    });
  }
  return rows;
}

/** Ascending numeric order, named so the comparator is a value rather than an inline closure. */
function ascending(a: number, b: number): number {
  return a - b;
}

/**
 * The median of a NON-EMPTY list of numbers.
 *
 * The precondition is real rather than defensive, and it is stated here because the obvious guard is an arm no
 * input can reach: the only caller passes a group's members, and a group is created by pushing its first
 * member — so there is no empty group to take the median of, and a `values.length === 0` branch would be dead
 * code that the coverage gate would then be reporting as an uncovered arm.
 */
function median(values: readonly number[]): number {
  const sorted = [...values].sort(ascending);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const pct = (hit: number, of: number): string =>
  of === 0 ? 'n/a' : `${((hit / of) * 100).toFixed(1)}%`;

/**
 * The two conventions a cell's accuracy can be read under, from the row's own population.
 *
 * `caseLevel` is `correct / cases` — every case weighted equally, which is what this report's totals are.
 * `typeMean` is the unweighted mean of the per-fault-type accuracies, which is what RCAEval's `AVERAGE`
 * column prints and therefore what every published cell of ours is quoted as. They coincide if and only if
 * every fault type holds the same number of cases, which is RE1 and is neither RE2 nor RE3.
 *
 * Computed rather than quoted: the pair a report prints has to be the pair its own rows produce. A version
 * of this block that carried a historical figure read as a statement about the run printing it, and was
 * wrong by 20 points on the suite it named once the engine improved.
 *
 * @param row - One (suite, system) cell.
 * @returns Both readings, and how many fault-type cells the mean was taken over.
 */
export function cellConventions(row: LossRow): {
  readonly caseLevel: number;
  readonly typeMean: number;
  readonly typeCells: number;
} {
  // Both conventions from the OWNER, not from a fifth copy of the fold. `rollupSuiteAccuracy` returns the
  // published mean and the case-weighted one together, which is the whole point of that module — and its
  // case-weighted arm is `Σ(accuracy × cases) / Σcases`, i.e. exactly `correct / cases` here, so this is
  // value-preserving rather than a re-derivation. There is no zero-case guard below, and the reason is the
  // one {@link median} gives: a group is created by pushing its first member, so `cases >= 1`.
  const rollup = rollupSuiteAccuracy(
    row.faultTypes.map((t) => ({ accuracy: t.correct / t.cases, cases: t.cases })),
  );
  return {
    caseLevel: rollup.caseWeighted,
    typeMean: rollup.faultTypeMean,
    typeCells: rollup.faultTypes,
  };
}

/**
 * The report, as lines. Pure, so every arm of it is testable without a corpus.
 *
 * The two totals are the reading: **retrieval** is the part of the loss no ranking change can recover, and
 * **reranking** is the part a ranking change can. A report that printed only the accuracy would make the
 * two indistinguishable — which is the whole reason this module exists.
 *
 * @param rows - The per-group counts.
 * @param shallowDepth - The deepest rank still called *shallow*.
 * @returns The report lines.
 */
export function formatLossReport(
  rows: readonly LossRow[],
  shallowDepth: number = DEFAULT_SHALLOW_DEPTH,
): string[] {
  if (rows.length === 0) {
    return ['no cases found: nothing to census, and saying so beats printing a zero.'];
  }
  const lines = [
    `  loss decomposition (a miss at rank <= ${shallowDepth} is RERANK_SHALLOW; beyond it, RERANK_DEEP)`,
    `  ${'suite'.padEnd(6)} ${'system'.padEnd(15)} ${'cases'.padStart(6)} ${'correct'.padStart(8)} ` +
      `${'RETRIEVAL'.padStart(10)} ${'shallow'.padStart(8)} ${'deep'.padStart(6)} ` +
      `${'notG'.padStart(5)} ${'ERR'.padStart(5)} ${'pool'.padStart(6)}   ` +
      `deep: ${'noGain'.padStart(6)} ${'hasGain'.padStart(7)} ${'unstated'.padStart(8)}`,
  ];
  let cases = 0;
  let correct = 0;
  let engineError = 0;
  let retrieval = 0;
  let shallow = 0;
  let deep = 0;
  let notInGraph = 0;
  let deepNo = 0;
  let deepHas = 0;
  let deepUnstated = 0;
  let detectorBlind = 0;
  const lostOnTotal = new Map<string, number>();
  let deepUnattributedTotal = 0;
  for (const r of rows) {
    cases += r.cases;
    correct += r.correct;
    engineError += r.engineError;
    retrieval += r.retrieval;
    shallow += r.rerankShallow;
    deep += r.rerankDeep;
    notInGraph += r.retrievalNotInGraph;
    deepNo += r.deepNoLocalEvidence;
    deepHas += r.deepLocalEvidencePresent;
    deepUnstated += r.deepEvidenceUnstated;
    detectorBlind += r.detectorBlind;
    deepUnattributedTotal += r.deepAttributionUnavailable;
    for (const e of r.deepLostOn) lostOnTotal.set(e.term, (lostOnTotal.get(e.term) ?? 0) + e.count);
    lines.push(
      `  ${r.suite.padEnd(6)} ${r.system.padEnd(15)} ${String(r.cases).padStart(6)} ` +
        `${String(r.correct).padStart(8)} ${String(r.retrieval).padStart(10)} ` +
        `${String(r.rerankShallow).padStart(8)} ${String(r.rerankDeep).padStart(6)} ` +
        `${String(r.retrievalNotInGraph).padStart(5)} ${String(r.engineError).padStart(5)} ` +
        `${r.poolMedian.toFixed(1).padStart(6)}   ` +
        `${String(r.deepNoLocalEvidence).padStart(11)} ${String(r.deepLocalEvidencePresent).padStart(7)} ` +
        `${String(r.deepEvidenceUnstated).padStart(8)}`,
    );
  }
  const misses = cases - correct;
  // Both readings, for every cell where this run's two conventions disagree at the printed precision. The
  // printed precision is the comparison unit rather than a tolerance: a pair that rounds to the same figure
  // cannot mislead a reader who quotes it, and a 0.04 pp gap would otherwise be printed forever as a
  // disagreement nobody can act on.
  const diverging = rows
    .map((r) => ({ cell: `${r.suite}:${r.system}`, row: r, ...cellConventions(r) }))
    .filter((d) => (d.caseLevel * 100).toFixed(1) !== (d.typeMean * 100).toFixed(1));
  const conventionLines =
    diverging.length === 0
      ? [
          '    none — every cell of this run reads the same figure both ways (types carry equal case counts).',
        ]
      : diverging.map(
          (d) =>
            `    ${d.cell.padEnd(22)} ${`${(d.caseLevel * 100).toFixed(1)}%`.padStart(6)} case-level · ` +
            `${`${(d.typeMean * 100).toFixed(1)}%`.padStart(6)} per fault type · ` +
            `${d.typeCells} types (${d.row.faultTypes.map((t) => t.cases).join('/')} cases)`,
        );
  lines.push(
    `  ${'TOTAL'.padEnd(6)} ${''.padEnd(15)} ${String(cases).padStart(6)} ${String(correct).padStart(8)} ` +
      `${String(retrieval).padStart(10)} ${String(shallow).padStart(8)} ${String(deep).padStart(6)} ` +
      `${String(notInGraph).padStart(5)} ${String(engineError).padStart(5)}`,
    // The convention is named BEFORE the reading, because it is the context the reading is in — and the
    // reading line stays LAST, which is where a caller that reads only the final line expects it.
    //
    // This line and the published cell `AVERAGE` are the same word for two different quantities. Every case
    // is weighted equally here; the published `AVERAGE` column is the UNWEIGHTED MEAN OF THE FAULT-TYPE
    // ACCURACIES (`micro-kinetic-ts-docs/accuracy-aggregation.md`), so the two separate wherever a cell's fault types carry
    // unequal case counts. Two conventions under one noun is the shape an instrument must not contribute to,
    // so the reading states which one it is — and prints the other from ITS OWN rows.
    // The one number no other line of this report carries: the misses whose truth MOVED and whose score says
    // the engine saw nothing. `noGain` above is the engine's opinion of the origin; this is the input, measured
    // as the ratio of the truth's own two medians, and the two disagree exactly where an estimator is blind.
    `  detector-blind misses (truth's own level rose >= ${DEFAULT_DETECTOR_BLIND_RISE}x, engine scored it below ` +
      `${DEFAULT_DETECTOR_BLIND_SCORE}): ${detectorBlind} of ${misses}`,
    '  "case-level" weights every case equally. The published cell AVERAGE is the unweighted mean of the',
    '  fault-type accuracies; the pair this run produces, cell by cell, where the two differ:',
    // The pair itself, or the fact that there is no pair to print. A run on RE1 alone reads the same figure
    // both ways, and saying so is the difference between "no divergence" and "not looked at".
    ...conventionLines,
    '  see `micro-kinetic-ts-docs/accuracy-aggregation.md`, and read the SPLIT below against either.',
    // The deep half split, and the sentence it exists for: a deep miss whose origin never cleared the
    // engine's OWN threshold is not reachable by reweighting, and the two blocks want opposite work.
    `  of the ${deep} DEEP misses: NO local evidence above the engine's own threshold ${deepNo}, ` +
      `local evidence PRESENT and still ranked deep ${deepHas} (a ranking problem), ` +
      `undecidable ${deepUnstated} (the record lacks rca_score or its threshold)`,
    // WHICH TERM the winner won on, over the deep half — the attribution, printed beside the split because a
    // split says where the work is and this says what to change. Names only, and the doc states why: a gap has
    // two ends and this measures the difference, so the name is a lead the terms themselves must confirm.
    `  of those ${deep}: the winner's largest per-term advantage was ` +
      (lostOnTotal.size === 0
        ? 'not attributable — no deep case carried both breakdowns'
        : [...lostOnTotal.entries()]
            .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
            .slice(0, 6)
            .map(([term, count]) => `${term} ${count}`)
            .join(' · ')) +
      (deepUnattributedTotal > 0 ? ` · unattributable ${deepUnattributedTotal}` : ''),
    `  accuracy ${pct(correct, cases)} CASE-LEVEL · of ${misses} misses: RETRIEVAL ${pct(retrieval, misses)} ` +
      `(no ranking change can recover these; ${notInGraph} were never a graph node and ` +
      `${retrieval - notInGraph} a node the ranking does not surface), ` +
      `RERANKING ${pct(shallow + deep, misses)} (shallow ${pct(shallow, misses)}, deep ${pct(deep, misses)}), ` +
      `ENGINE ERROR ${pct(engineError, misses)}`,
  );
  return lines;
}

/**
 * How the zero terms came about, one row per (term, cause, named detail).
 *
 * A term's zero has six possible mechanisms and a table of contributions cannot separate them, because a
 * difference between two zeros is zero. This is that separation.
 */
export interface TermZeroRow {
  /** The term's name, as the ranking formula spells it. */
  readonly term: string;
  /** The mechanism that produced the zero. */
  readonly cause: TermZeroCause;
  /**
   * For every `INPUT_*` cause the absent source, for `MASKED` the gate; `''` for the others.
   *
   * Determined by the cause's PREFIX rather than by enumerating the family: see `summarizeTermZeroes`.
   */
  readonly detail: string;
  /** How many term instances in the read population carried exactly this (term, cause, detail). */
  readonly count: number;
}

/** The zero-term table and the population it was read from. */
export interface TermZeroSummary {
  /** How many reranking misses carried a breakdown on the requested side — the table's denominator. */
  readonly cases: number;
  /** Which side's breakdown was read, carried so the report cannot print a heading for the other one. */
  readonly side: 'truth' | 'winner';
  /** One row per distinct (term, cause, detail). */
  readonly rows: readonly TermZeroRow[];
}

/**
 * Count WHY each zero term is zero, over the reranking misses of the records given.
 *
 * The population is the reranking misses and not every case, and that is a decision rather than a filter: a
 * term that is zero on a case the engine already got right is not a loss, and including it would let 600
 * correct cases dilute the mechanism that decides the 159 that are lost. `LossClass` is asked rather than
 * re-derived so "a miss" has one definition in this repository.
 *
 * The truth's side is the default and the winner's is available, because the two answers differ for the causes
 * that are facts about the corpus (`INPUT_MAP_ABSENT`, `INPUT_MAP_EMPTY`, `INPUT_ENTRY_ABSENT`, `VALUE_ZERO`)
 * and coincide for the one that is a fact about the configuration (`WEIGHT_ZERO`, which no candidate can
 * escape).
 *
 * @param records - The census rows.
 * @param opts - `shallowDepth` as `classifyLoss` takes it, and which side's breakdown to read.
 * @returns The denominator and one row per distinct (term, cause, detail), in a stable order.
 */
export function summarizeTermZeroes(
  records: readonly LossRecord[],
  opts: {
    readonly shallowDepth?: number;
    readonly side?: 'truth' | 'winner';
  } = {},
): TermZeroSummary {
  const depth = opts.shallowDepth ?? DEFAULT_SHALLOW_DEPTH;
  const side = opts.side ?? 'truth';
  // Keyed by the row's whole identity, so two causes of the same term are two rows and two DETAILS of one
  // cause are also two — a missing `topoScores` and a missing `logScores` are different absences.
  const tally = new Map<
    string,
    { term: string; cause: TermZeroCause; detail: string; count: number }
  >();
  let cases = 0;
  for (const r of records) {
    const cls = classifyLoss(r, depth);
    if (cls !== 'RERANK_SHALLOW' && cls !== 'RERANK_DEEP') continue;
    const terms = side === 'truth' ? r.truthEvidence?.terms : r.top1Terms;
    // A miss with no breakdown on this side contributes to NEITHER the denominator nor a row. Counting it in
    // the denominator would make every row's share read low for a reason that is about the artifact rather
    // than about the term.
    if (terms === undefined) continue;
    cases += 1;
    for (const t of terms) {
      // A term that contributed something has no cause, and the table is OF zeros: a term with no cause is
      // not filed under one.
      const cause = t.cause;
      if (cause === undefined) continue;
      // The name a cause carries: the absent FIELD for the source-bearing family, the GATE for the decline, and
      // nothing for the two that name nothing.
      //
      // The family is read by its `INPUT_` PREFIX rather than by enumerating its members, because the members
      // are three levels of one absence and a fourth would be a legitimate addition: an enumerated read here
      // would file every row of a new member under `''`, printing an empty parenthesis in a report that looks
      // like a term with no detail rather than like a mis-read. The producer guarantees the name, and the
      // convention is pinned on BOTH sides by `loss-census.test.ts`.
      //
      // The `!` is a stated precondition rather than a hope — the producer sets `source` on every `INPUT_*`
      // cause and `mask` on every `MASKED` one (`buildTerm` in `packages/tree`) — and a `?? ''` in its place
      // would be a guard no input can reach. The coverage gate reports such a guard as an untaken branch, and a
      // report would print an empty parenthesis rather than the mismatch it actually is.
      const detail = cause.startsWith('INPUT_') ? t.source! : cause === 'MASKED' ? t.mask! : '';
      const key = `${t.name}\u0000${cause}\u0000${detail}`;
      const found = tally.get(key);
      if (found === undefined) tally.set(key, { term: t.name, cause, detail, count: 1 });
      else found.count += 1;
    }
  }
  const rows = [...tally.values()].sort(compareTermZeroRows);
  return { cases, side, rows };
}

/**
 * The order the zero-term rows are reported in: term, then cause, then the named detail.
 *
 * Exported and named rather than left inline in the sort, for the reason this repository extracts reports as
 * pure functions: **a comparator whose arms are reachable only through `Array.sort` is a comparator nobody
 * checks** — the arms that happen to be taken depend on the engine's sort implementation and on the arrival
 * order of the rows, so a missing arm reads as covered on one engine and as untaken on another. Tested
 * directly, every arm is asserted, including the two equality arms that only a hand-built pair can reach.
 *
 * @param a - One row.
 * @param b - Another row.
 * @returns Negative, positive or zero, as `Array.prototype.sort` expects.
 */
export function compareTermZeroRows(a: TermZeroRow, b: TermZeroRow): number {
  if (a.term !== b.term) return a.term < b.term ? -1 : 1;
  if (a.cause !== b.cause) return a.cause < b.cause ? -1 : 1;
  if (a.detail !== b.detail) return a.detail < b.detail ? -1 : 1;
  return 0;
}

/**
 * Render the zero-term table, grouped by term so a term's causes read together.
 *
 * @param summary - The output of {@link summarizeTermZeroes}.
 * @returns The report lines, in the same shape as the other census reports.
 */
export function formatTermZeroes(summary: TermZeroSummary): readonly string[] {
  const lines = [
    `  why the zero terms are zero — ${summary.cases} reranking misses, terms on the ${summary.side}'s side`,
  ];
  let term = '';
  let parts: string[] = [];
  const flush = (): void => {
    if (term === '') return;
    lines.push(`    ${term.padEnd(18)} ${parts.join(' · ')}`);
  };
  for (const r of summary.rows) {
    if (r.term !== term) {
      flush();
      term = r.term;
      parts = [];
    }
    const label = r.detail === '' ? r.cause : `${r.cause}(${r.detail})`;
    parts.push(`${label} ${pct(r.count, summary.cases)}`);
  }
  flush();
  if (summary.rows.length === 0)
    lines.push('    none — every term contributed something on every miss');
  return lines;
}

/**
 * Where the winner SAT relative to the truth, in the call graph — the direction of a loss.
 *
 * ## Why this is a third instrument rather than a fourth column
 *
 * The two instruments above ask *why* a case was missed: whether the truth was reachable, and if so what the
 * winner won on. Neither asks **which way the answer pointed**, and on the enrolled configuration that is the
 * dominant structure of what remains: of the 94 misses, 31 sit at rank two and a single shape accounts for the
 * largest group — a node that CALLS everything and is called by nothing
 * (`ts-admin-travel-service`, `front-end`), ranked above the thing it is observing.
 *
 * `micro-kinetic-ts-docs/topo-share.md` §11 attributes those cases by NAME, which is the defect this instrument removes: a
 * service id does not carry its edge direction, so "nine observers and twenty-two callees" was a reading of
 * identifiers rather than of edges. `Blast Radius Bench` publishes the same quantity as a first-class metric —
 * a **reversed-causality count**, "how many edges the model inverted, claiming a downstream victim caused an
 * upstream service" — and calls it the single most diagnostic error in incident reasoning
 * (`micro-kinetic-ts-docs/benchmark-corpus-completeness.md` §11).
 *
 * ## The four values, and the one that is not a direction
 *
 * A call edge is `caller → callee` (the caller depends on the callee) and a fault at a callee propagates to its
 * caller. So for a miss with truth `t` and winner `w`:
 *
 * - `caller` — `w` reaches `t`: **`w` is a victim of `t`**, and the ranking blamed the symptom. Reversed
 *   causality, the error the metric is named for.
 * - `callee` — `t` reaches `w`: the ranking blamed something the truth DEPENDS ON, which the truth's own fault
 *   cannot have caused. The opposite inversion, and a different repair.
 * - `unrelated` — neither reaches the other: no topological operator can reach these, and filing them with the
 *   other two would credit a direction fix with cases about scoring.
 * - `self` — `w` IS `t`. Only a correct case, and present so the function is total.
 */
export type WinnerRelation = 'self' | 'caller' | 'callee' | 'unrelated';

/** A relation and the distance it holds at, in call edges. */
export interface WinnerDirection {
  /** Which way the winner sits relative to the truth. */
  readonly relation: WinnerRelation;
  /**
   * The shortest path length: from the winner down to the truth for `caller`, from the truth down to the
   * winner for `callee`. `0` for `self` and for `unrelated`, which are not distances.
   */
  readonly hops: number;
}

/**
 * The shortest number of call edges from `from` to `to`, or `undefined` when `to` is unreachable.
 *
 * Breadth-first and bounded by the node set, which is what makes it safe on a graph with cycles: a depth-first
 * walk would not terminate on `a → b → a`, and the shortest path is also the one a repair has to cross.
 *
 * @param graph - The case's call graph. Only `edges` is read.
 * @param from - The source node.
 * @param to - The target node.
 * @returns The hop count, or `undefined` when no directed path exists.
 */
function hopsBetween(
  graph: Pick<ServiceCallGraph, 'edges'>,
  from: string,
  to: string,
): number | undefined {
  // No `from === to` guard, and the reason is the one {@link median} gives for its missing empty-list arm:
  // the only caller has already returned `self` for that pair, so the guard is a branch no input reaches —
  // and an unreachable branch is dead code that the coverage gate would then be reporting as a gap.
  // Built per call rather than cached: a case's graph is walked ONCE, and a cache keyed on a graph object would
  // be a second lifetime to reason about for a saving of one O(E) pass over at most a few hundred edges.
  const next = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const at = next.get(edge.from);
    if (at === undefined) next.set(edge.from, [edge.to]);
    else at.push(edge.to);
  }
  const seen = new Set<string>([from]);
  let frontier: string[] = [from];
  for (let hops = 1; frontier.length > 0; hops++) {
    const following: string[] = [];
    for (const node of frontier) {
      for (const child of next.get(node) ?? []) {
        if (child === to) return hops;
        if (seen.has(child)) continue;
        seen.add(child);
        following.push(child);
      }
    }
    frontier = following;
  }
  return undefined;
}

/**
 * Classify where the winner sits relative to the truth, from the case's own call graph.
 *
 * A pair inside a cycle reaches both ways and has no direction. That is resolved rather than reported as a tie:
 * the NEARER side wins, and an exact tie reads `caller`, because the counter exists to measure the
 * reversed-causality error and a genuinely undecidable pair is at least a candidate for it. Reporting such a
 * pair as `unrelated` would understate the error the metric is about.
 *
 * @param graph - The case's call graph, as the pipeline constructed it.
 * @param truth - Ground-truth service id.
 * @param winner - The engine's top-1 prediction.
 * @returns The relation and its hop count. Total on every input, including a node absent from the graph.
 */
export function classifyWinnerRelation(
  graph: Pick<ServiceCallGraph, 'edges'>,
  truth: string,
  winner: string,
): WinnerDirection {
  if (truth === winner) return { relation: 'self', hops: 0 };
  // `up` is the direction the causality is REVERSED in: the winner is called by the truth's fault, i.e. it is
  // a victim that a call chain connects back to the cause.
  const up = hopsBetween(graph, winner, truth);
  const down = hopsBetween(graph, truth, winner);
  if (up === undefined && down === undefined) return { relation: 'unrelated', hops: 0 };
  if (down === undefined) return { relation: 'caller', hops: up! };
  if (up === undefined) return { relation: 'callee', hops: down };
  // Both directions exist, so the pair is in a cycle. The nearer side, and `caller` on an exact tie.
  return up <= down ? { relation: 'caller', hops: up } : { relation: 'callee', hops: down };
}

/** One cell's winner directions, over its misses. */
export interface WinnerDirectionRow {
  /** Suite name, as the case id declared it. */
  readonly suite: string;
  /** System name. */
  readonly system: string;
  /** Cases in the group, correct ones included, because the misses are a share of them. */
  readonly cases: number;
  /** Cases the ranking answered correctly. */
  readonly correct: number;
  /** Cases it did not: the denominator every column below is a count of. */
  readonly misses: number;
  /** Misses whose winner CALLS the truth — a victim blamed for its cause. */
  readonly caller: number;
  /** Of those, how many are one hop away: the only ones a one-edge repair can reach. */
  readonly directCaller: number;
  /** Misses whose winner is a dependency OF the truth. */
  readonly callee: number;
  /** Misses with no directed path either way, which no topological operator can reach. */
  readonly unrelated: number;
  /**
   * Misses this instrument cannot place: no prediction was produced, or the record predates the field.
   *
   * Its own column rather than a default, on the rule {@link DeepEvidenceClass} states: a record that did not
   * look must not read as a measurement of `unrelated`.
   */
  readonly unstated: number;
}

/**
 * Count the directions of every miss, per cell.
 *
 * Reads the fields the record already carries rather than walking a graph: the classification happens where the
 * graph exists, and a second walk here would be a second answer to a question the record has answered.
 *
 * @param records - The census rows, one per case.
 * @returns One row per cell, ordered by suite then system.
 */
export function summarizeWinnerDirection(records: readonly LossRecord[]): WinnerDirectionRow[] {
  const groups = new Map<string, LossRecord[]>();
  for (const r of records) {
    const at = groups.get(r.cell);
    if (at === undefined) groups.set(r.cell, [r]);
    else at.push(r);
  }
  const rows: WinnerDirectionRow[] = [];
  for (const cell of [...groups.keys()].sort()) {
    const members = groups.get(cell)!;
    const [suite, system] = splitCell(cell);
    let correct = 0;
    let caller = 0;
    let directCaller = 0;
    let callee = 0;
    let unrelated = 0;
    let unstated = 0;
    for (const m of members) {
      if (m.correct) {
        correct++;
        continue;
      }
      // The winner's ABSENCE is checked before the field that classifies it: a record with no prediction has no
      // winner to place, whatever a neighbouring field says — and that ordering is the assertion.
      if (m.predicted === undefined || m.winnerRelation === undefined) {
        unstated++;
        continue;
      }
      switch (m.winnerRelation) {
        case 'caller':
          caller++;
          if (m.winnerHops === 1) directCaller++;
          break;
        case 'callee':
          callee++;
          break;
        case 'unrelated':
          unrelated++;
          break;
        case 'self':
          // A `self` relation on a case that is not correct is a contradiction: the winner IS the truth. Counted
          // as unstated rather than silently as a direction, because it means the two fields disagree and no
          // reading of either is trustworthy.
          unstated++;
          break;
      }
    }
    rows.push({
      suite,
      system,
      cases: members.length,
      correct,
      misses: members.length - correct,
      caller,
      directCaller,
      callee,
      unrelated,
      unstated,
    });
  }
  return rows;
}

/**
 * Render the direction census.
 *
 * @param rows - The output of {@link summarizeWinnerDirection}.
 * @returns The report lines, in the shape the other census reports use.
 */
export function formatWinnerDirection(rows: readonly WinnerDirectionRow[]): string[] {
  if (rows.length === 0) {
    return ['no misses to place: nothing to census, and saying so beats printing a zero.'];
  }
  const lines = [
    '  winner direction — of the misses, was the winner a VICTIM of the truth (reversed causality), a',
    '  DEPENDENCY of it, or neither? `direct` is the one-hop part of `reversed`, which is all a one-edge',
    '  repair can reach.',
    `  ${'cell'.padEnd(22)} ${'cases'.padStart(6)} ${'misses'.padStart(7)} ${'reversed'.padStart(9)} ` +
      `${'direct'.padStart(7)} ${'depend'.padStart(7)} ${'neither'.padStart(8)} ${'unstated'.padStart(9)}   reversed`,
  ];
  let cases = 0;
  let misses = 0;
  let caller = 0;
  let direct = 0;
  let callee = 0;
  let unrelated = 0;
  let unstated = 0;
  for (const r of rows) {
    lines.push(
      `  ${`${r.suite}:${r.system}`.padEnd(22)} ${String(r.cases).padStart(6)} ${String(r.misses).padStart(7)} ` +
        `${String(r.caller).padStart(9)} ${String(r.directCaller).padStart(7)} ${String(r.callee).padStart(7)} ` +
        `${String(r.unrelated).padStart(8)} ${String(r.unstated).padStart(9)}   ${pct(r.caller, r.misses)}`,
    );
    cases += r.cases;
    misses += r.misses;
    caller += r.caller;
    direct += r.directCaller;
    callee += r.callee;
    unrelated += r.unrelated;
    unstated += r.unstated;
  }
  lines.push(
    `  ${'ALL'.padEnd(22)} ${String(cases).padStart(6)} ${String(misses).padStart(7)} ` +
      `${String(caller).padStart(9)} ${String(direct).padStart(7)} ${String(callee).padStart(7)} ` +
      `${String(unrelated).padStart(8)} ${String(unstated).padStart(9)}   ${pct(caller, misses)}`,
  );
  return lines;
}

/**
 * The fields the absence ledger reads, and nothing else.
 *
 * Narrower than {@link LossRecord} on purpose: a ledger that demanded the whole row would make every caller — and
 * every fixture — fabricate twenty fields it never looks at, and a fixture that fabricates them can disagree with
 * the artifact it claims to model. The type states the dependency instead of inheriting one.
 */
export type AbsenceRow = Pick<
  LossRecord,
  | 'caseId'
  | 'cell'
  | 'truth'
  | 'correct'
  | 'truthInGraph'
  | 'truthRank'
  | 'truthAnomalyBefore'
  | 'truthAnomalyAfter'
  | 'truthShare'
  | 'truthExplainer'
  | 'truthLevelRise'
  | 'truthLevelRiseMetric'
  | 'truthChannelRises'
  | 'errored'
>;

/** One cell's absent truths, split by what the DEDUCTION is measured to have done. */
export interface AbsenceLedgerRow {
  /** Suite name, as the case id declared it. */
  readonly suite: string;
  /** System name. */
  readonly system: string;
  /** Cases in the group, correct ones included. */
  readonly cases: number;
  /** Cases the ranking did not answer correctly. */
  readonly misses: number;
  /** Charged in full: `after` is not positive and `before` was. The operator deleted a node that had moved. */
  readonly zeroed: number;
  /** Charged in part: `0 < after < before`. The gate let a measured charge through without reaching zero. */
  readonly partial: number;
  /** `after` is positive and the filter still refused it — the pool's floor, not this operator. */
  readonly floored: number;
  /** Absent with `before > 0` and no after-column: the inference, kept for artifacts that cannot be measured. */
  readonly explained: number;
  /** Absent with `before` at zero: nothing moved at the origin. */
  readonly silent: number;
  /** Not a node of the graph the engine built. */
  readonly notInGraph: number;
  /** No anomaly column at all: the artifact predates it. */
  readonly unmeasured: number;
  /** The analysis threw. */
  readonly errored: number;
  /**
   * Of {@link zeroed}, the ones whose explainer rose by LESS than the truth did.
   *
   * The pre-registered statistic of `micro-kinetic-ts-docs/pool-absence-ledger.md` §4: the operator compares two deviations, each
   * measured in its own series' dispersion, while the pair of rises is unitless and comparable. A majority here
   * says the charge rests on a quantity with no common unit across nodes; a minority says the operator read the
   * data correctly and the case is a label or geometry problem instead.
   */
  readonly weakerExplainer: number;
  /**
   * Of {@link zeroed}, the ones whose two rises came from the SAME metric.
   *
   * The population {@link weakerExplainer} would have to be counted on to be a test rather than an observation.
   * A rise is a maximum over a service's channels, so two of them are one quantity compared with itself only when
   * the argmax of both is the same channel; where the two maxima fall on different channels the comparison can be
   * numerically correct and still be about two different quantities.
   */
  readonly likeForLike: number;
  /**
   * Of {@link zeroed}, the channels both the truth and its explainer reported.
   *
   * The denominator of the three counts below. Not "the channels that exist": a channel one side never reported is
   * not a comparison, and on this corpus the two sides routinely read different ones.
   */
  readonly channelsCompared: number;
  /** Of those channels, the ones where the TRUTH rose further. */
  readonly truthHigher: number;
  /** Of those channels, the ones where the EXPLAINER rose further. */
  readonly explainerHigher: number;
  /** Zeroed cases whose sign splits across the channels both sides reported — the charge is closure-dependent. */
  readonly splitAcross: number;
}

/** One absent truth, named, with the two rises that decide whose story it is. */
export interface AbsenceLedgerCase {
  /** The case identifier. */
  readonly caseId: string;
  /** Cell key. */
  readonly cell: string;
  /** Ground-truth service. */
  readonly truth: string;
  /** The measurement-based class. */
  readonly absence: TruthAbsence;
  /** The truth's anomaly before the deduction. */
  readonly before?: number | undefined;
  /** Its anomaly after, when the artifact carries it. */
  readonly after?: number | undefined;
  /** The deduction's share, when it considered the node. */
  readonly share?: number | undefined;
  /** The callee the charge was attributed to. */
  readonly via?: string | undefined;
  /** The truth's own level rise. */
  readonly truthRise?: number | undefined;
  /** The channel that rise was read from, when the artifact names it. */
  readonly truthRiseMetric?: string | undefined;
  /** The explainer's level rise, on the same case and the same cut. */
  readonly viaRise?: number | undefined;
  /** The channel the explainer's rise was read from, when the artifact names it. */
  readonly viaRiseMetric?: string | undefined;
  /**
   * The channels both services reported, with both ratios and which side each favours.
   *
   * Empty when either side's map is absent, which the formatter prints as "no common channel" rather than as a
   * verdict: two maxima on two different channels were never a comparison, and this is where that becomes visible.
   */
  readonly pairs: readonly ChannelPair[];
  /**
   * Whether the two rises are readings of the SAME channel.
   *
   * The condition under which the pair is one quantity compared with itself. `undefined` — not `false` — when
   * either name is absent: an artifact that predates the field did not measure two different channels, it did not
   * measure channels at all.
   */
  readonly likeForLike?: boolean | undefined;
  /**
   * Whether the explainer's rise is below the truth's.
   *
   * ABSENT rather than `false` when either rise is unmeasured: a comparison this record could not make is not a
   * comparison that came out negative, and the count above is the one place a missing measurement may not read as
   * a zero.
   */
  readonly explainerWeaker?: boolean | undefined;
}

/**
 * Split every absent truth by what the deduction did to it, per cell.
 *
 * The classes come from {@link classifyTruthAbsence} rather than from a second set of thresholds spelled here, so
 * a change to the boundary moves the report and the classifier together.
 *
 * @param records - The census rows, one per case.
 * @returns One row per cell, ordered by suite then system.
 */
export function summarizeAbsenceLedger(records: readonly AbsenceRow[]): AbsenceLedgerRow[] {
  const groups = new Map<string, AbsenceRow[]>();
  for (const r of records) {
    const at = groups.get(r.cell);
    if (at === undefined) groups.set(r.cell, [r]);
    else at.push(r);
  }
  const rows: AbsenceLedgerRow[] = [];
  for (const cell of [...groups.keys()].sort()) {
    const members = groups.get(cell)!;
    const [suite, system] = splitCell(cell);
    const counts = {
      zeroed: 0,
      partial: 0,
      floored: 0,
      explained: 0,
      silent: 0,
      notInGraph: 0,
      unmeasured: 0,
      errored: 0,
      weakerExplainer: 0,
      likeForLike: 0,
      channelsCompared: 0,
      truthHigher: 0,
      explainerHigher: 0,
      splitAcross: 0,
    };
    let correct = 0;
    for (const m of members) {
      if (m.correct) correct++;
      switch (classifyTruthAbsence(m)) {
        case 'ranked':
          break;
        case 'zeroed': {
          counts.zeroed++;
          if (explainerWeaker(m) === true) counts.weakerExplainer++;
          if (sameChannel(m) === true) counts.likeForLike++;
          const pairs = compareChannels(m.truthChannelRises, m.truthExplainer?.channelRises);
          let truthWins = 0;
          let explainerWins = 0;
          for (const p of pairs) {
            if (p.verdict === 'truth-higher') truthWins++;
            else if (p.verdict === 'explainer-higher') explainerWins++;
          }
          counts.channelsCompared += pairs.length;
          counts.truthHigher += truthWins;
          counts.explainerHigher += explainerWins;
          if (truthWins > 0 && explainerWins > 0) counts.splitAcross++;
          break;
        }
        case 'partial':
          counts.partial++;
          break;
        case 'floored':
          counts.floored++;
          break;
        case 'explained':
          counts.explained++;
          break;
        case 'silent':
          counts.silent++;
          break;
        case 'not-in-graph':
          counts.notInGraph++;
          break;
        case 'unmeasured':
          counts.unmeasured++;
          break;
        case 'errored':
          counts.errored++;
          break;
      }
    }
    rows.push({
      suite,
      system,
      cases: members.length,
      misses: members.length - correct,
      ...counts,
    });
  }
  return rows;
}

/**
 * Did the explainer rise by less than the truth, on one case?
 *
 * @param record - A census row.
 * @returns `true`/`false` when both rises are measured, `undefined` when the comparison cannot be made.
 */
export function explainerWeaker(record: {
  readonly truthLevelRise?: number | undefined;
  readonly truthExplainer?: TruthExplainer | undefined;
}): boolean | undefined {
  const truthRise = record.truthLevelRise;
  const viaRise = record.truthExplainer?.levelRise;
  if (truthRise === undefined || viaRise === undefined) return undefined;
  return viaRise < truthRise;
}

/**
 * Were the two rises read from the same channel?
 *
 * @param record - A census row.
 * @returns `true`/`false` when both channels are named, `undefined` when either is not — the artifact did not
 *   measure two different channels, it did not measure channels at all.
 */
export function sameChannel(record: {
  readonly truthLevelRiseMetric?: string | undefined;
  readonly truthExplainer?: TruthExplainer | undefined;
}): boolean | undefined {
  const truthMetric = record.truthLevelRiseMetric;
  const viaMetric = record.truthExplainer?.levelRiseMetric;
  if (truthMetric === undefined || viaMetric === undefined) return undefined;
  return truthMetric === viaMetric;
}

/**
 * Every absent truth, named, with the two rises beside it.
 *
 * Ordered by cell then case id so two artifacts can be diffed line by line — the whole point of a named
 * population is that the same names come back in the same order.
 *
 * @param records - The census rows, one per case.
 * @returns One entry per absent truth, in a stable order.
 */
export function absenceCases(records: readonly AbsenceRow[]): AbsenceLedgerCase[] {
  const out: AbsenceLedgerCase[] = [];
  for (const r of records) {
    const absence = classifyTruthAbsence(r);
    if (absence === 'ranked') continue;
    out.push({
      caseId: r.caseId,
      cell: r.cell,
      truth: r.truth,
      absence,
      before: r.truthAnomalyBefore,
      after: r.truthAnomalyAfter,
      share: r.truthShare,
      via: r.truthExplainer?.via,
      truthRise: r.truthLevelRise,
      truthRiseMetric: r.truthLevelRiseMetric,
      viaRise: r.truthExplainer?.levelRise,
      viaRiseMetric: r.truthExplainer?.levelRiseMetric,
      pairs: compareChannels(r.truthChannelRises, r.truthExplainer?.channelRises),
      likeForLike: sameChannel(r),
      explainerWeaker: explainerWeaker(r),
    });
  }
  // The repository's ONE order convention, twice: a cell key and a case id are both strings a reader diffs, and
  // `localeCompare` would answer from the machine's ICU rather than from the bytes.
  out.sort((a, b) => compareCasePaths(a.cell, b.cell) || compareCasePaths(a.caseId, b.caseId));
  return out;
}

/** Render the absence ledger: the per-cell split, then every named case. */
export function formatAbsenceLedger(
  rows: readonly AbsenceLedgerRow[],
  cases: readonly AbsenceLedgerCase[],
): string[] {
  const lines = [
    '  absence ledger — why a truth has no rank. `zeroed` and `partial` are MEASURED (the after-column),',
    '  `explained` is the INFERENCE kept for artifacts without it, `floored` is a positive after that the pool',
    '  filter still refused, `silent` is an origin that never moved. `weaker` counts the zeroed cases whose',
    '  explainer rose by LESS than the truth — the pre-registered test in `micro-kinetic-ts-docs/pool-absence-ledger.md` §4 —',
    '  and `same` counts the subset whose two rises came from the SAME metric, which is the only subset that',
    '  compares one quantity with itself: a rise is a maximum over a service’s channels, and two maxima on',
    '  different channels are two different quantities however close their numbers are. The last four columns',
    '  pair the two services CHANNEL BY CHANNEL over the ones they both reported — `chans` pairs, `T` and `E` the',
    '  channels the truth and the explainer won, `split` the cases whose sign differs between channels, which is',
    '  a charge about the closure rather than about the data.',
    `  ${'cell'.padEnd(22)} ${'misses'.padStart(7)} ${'zeroed'.padStart(7)} ${'partial'.padStart(8)} ` +
      `${'floored'.padStart(8)} ${'explain'.padStart(8)} ${'silent'.padStart(7)} ${'off-graph'.padStart(10)} ` +
      `${'weaker'.padStart(7)} ${'same'.padStart(5)} ${'chans'.padStart(6)} ${'T'.padStart(3)} ${'E'.padStart(3)} ` +
      `${'split'.padStart(6)}`,
  ];
  const total = {
    misses: 0,
    zeroed: 0,
    partial: 0,
    floored: 0,
    explained: 0,
    silent: 0,
    notInGraph: 0,
    unmeasured: 0,
    errored: 0,
    weakerExplainer: 0,
    likeForLike: 0,
    channelsCompared: 0,
    truthHigher: 0,
    explainerHigher: 0,
    splitAcross: 0,
  };
  for (const r of rows) {
    lines.push(
      `  ${`${r.suite}:${r.system}`.padEnd(22)} ${String(r.misses).padStart(7)} ` +
        `${String(r.zeroed).padStart(7)} ${String(r.partial).padStart(8)} ${String(r.floored).padStart(8)} ` +
        `${String(r.explained).padStart(8)} ${String(r.silent).padStart(7)} ${String(r.notInGraph).padStart(10)} ` +
        `${String(r.weakerExplainer).padStart(7)} ${String(r.likeForLike).padStart(5)} ` +
        `${String(r.channelsCompared).padStart(6)} ${String(r.truthHigher).padStart(3)} ` +
        `${String(r.explainerHigher).padStart(3)} ${String(r.splitAcross).padStart(6)}`,
    );
    total.misses += r.misses;
    total.zeroed += r.zeroed;
    total.partial += r.partial;
    total.floored += r.floored;
    total.explained += r.explained;
    total.silent += r.silent;
    total.notInGraph += r.notInGraph;
    total.unmeasured += r.unmeasured;
    total.errored += r.errored;
    total.weakerExplainer += r.weakerExplainer;
    total.likeForLike += r.likeForLike;
    total.channelsCompared += r.channelsCompared;
    total.truthHigher += r.truthHigher;
    total.explainerHigher += r.explainerHigher;
    total.splitAcross += r.splitAcross;
  }
  lines.push(
    `  ${'ALL'.padEnd(22)} ${String(total.misses).padStart(7)} ${String(total.zeroed).padStart(7)} ` +
      `${String(total.partial).padStart(8)} ${String(total.floored).padStart(8)} ` +
      `${String(total.explained).padStart(8)} ${String(total.silent).padStart(7)} ` +
      `${String(total.notInGraph).padStart(10)} ${String(total.weakerExplainer).padStart(7)} ` +
      `${String(total.likeForLike).padStart(5)} ${String(total.channelsCompared).padStart(6)} ` +
      `${String(total.truthHigher).padStart(3)} ${String(total.explainerHigher).padStart(3)} ` +
      `${String(total.splitAcross).padStart(6)}`,
  );
  if (total.unmeasured > 0 || total.errored > 0) {
    // Its own line rather than two more columns: both are populations the split cannot describe, and a reader who
    // saw them as a zero in a column would read them as a class that is empty.
    lines.push(
      `  not in the split: ${String(total.unmeasured)} unmeasured (no anomaly column), ` +
        `${String(total.errored)} errored`,
    );
  }
  for (const c of cases) {
    const rises =
      c.truthRise === undefined || c.viaRise === undefined
        ? 'rise unmeasured'
        : `rise ${c.truthRise.toFixed(2)}[${c.truthRiseMetric ?? '-'}] vs via ` +
          `${c.viaRise.toFixed(2)}[${c.viaRiseMetric ?? '-'}]` +
          // The channel verdict sits beside the numbers it is about: a reader who sees only `weaker` would take a
          // comparison of two different quantities for a comparison of one.
          (c.likeForLike === undefined ? '' : c.likeForLike ? '  SAME' : '  DIFF') +
          (c.explainerWeaker === true ? '  WEAKER' : '');
    const numbers =
      `before ${fmt(c.before)} after ${fmt(c.after)} share ${fmt(c.share)}` +
      (c.via === undefined ? ' no explainer' : ` via ${c.via}`);
    lines.push(`  ${c.absence.padEnd(12)} ${c.cell.padEnd(20)} ${c.caseId}  ${numbers}  ${rises}`);
    if (c.pairs.length > 0) {
      // The pairs on their own line, because this is the reading the maxima cannot give: truth ratio first,
      // explainer second, and the winning side named. A case whose letters are not all the same is a case where
      // the charge's verdict is a property of which channel the closure picked.
      const listing = c.pairs
        .map(
          (p) =>
            `${p.metric} ${p.truthRise.toFixed(2)}/${p.explainerRise.toFixed(2)}` +
            `(${p.verdict === 'truth-higher' ? 'T' : p.verdict === 'explainer-higher' ? 'E' : '='})`,
        )
        .join(' · ');
      lines.push(`  ${''.padEnd(12)} ${''.padEnd(20)} channels  ${listing}`);
    }
  }
  return lines;
}

/** A number at three decimals, or `-` when it was never measured. */
function fmt(value: number | undefined): string {
  return value === undefined ? '-' : value.toFixed(3);
}
