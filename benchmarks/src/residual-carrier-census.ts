/**
 * The residual carrier census on FSE'26: `log`, `failedEdge` and `labelPrior`.
 *
 * ## Question
 *
 * After the `fanout`, `lat`, `logTransfer`, `selfAnomalyLog1p` and `dualFamily` axes were closed
 * (register the earlier record, the earlier record, the earlier record–the earlier record), the 22-miss residual attributes four misses to three other terms:
 * `log` (2), `failedEdge` (1) and `labelPrior` (1). This module replays the three terms from each
 * case's raw metrics and logs through the production engine pipeline under the FSE'26 published
 * defaults so a runner can verify the recorded contribution of every candidate before reading
 * anything, and it holds the pure rank and profile arithmetic the census reports.
 *
 * ## What the replay reads
 *
 * `log` is `logWeight × logScores.get(v)` at the shipped weight 1; `failedEdge` is
 * `failedEdgeWeight × failedEdgeScores.get(v)` at weight 3 when the direction gate admits the case
 * (otherwise 0); `labelPrior` is `labelPriorWeight × log p(v)` at weight 0.1, where `p` comes from the
 * deployment's leave-one-out incident history and `computeLabelPriorValues`. The replay attaches the
 * caller-supplied label-prior profile to the benchmark case before the graph is built, so the
 * `labelPrior` term the engine emits is the term the published run emitted, and it is checked against a
 * fresh `computeLabelPriorValues` call over the scored candidate list (the independent reading, the
 * counterpart of the membership check the 561 census made for `dualFamily`). A result without a numeric
 * contribution for any of the three terms, or without a numeric `labelPrior` slope, is a broken replay
 * rather than a zero, so the extractors refuse by name.
 *
 * ## No arms
 *
 * The census is descriptive: it adopts nothing, changes no option and gates no candidate.
 *
 * @module benchmarks/residual-carrier-census
 */

import type { LabelPriorProfile, RootCauseResult, ScoreTerm } from '../../src/core/index.js';
import type { FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { FSE26Loader, toFaultGraphOptions } from '../../src/kinetic/benchmarks/index.js';
import { computeLabelPriorValues, type TreePruner } from '../../src/tree/index.js';
import type { TermTriple } from './lat-carrier-census.js';
import { termContribution } from './lat-carrier-census.js';
import { compareIds } from './log-transfer-carrier-census.js';
import { createFse26Pruner } from './self-anomaly-carrier-census.js';

/** The log-evidence term (`logWeight × logScores[f(v)]`, shipped weight 1). */
export const LOG_TERM = 'log';

/** The failed-edge direction term (`failedEdgeWeight × failedEdgeScores[f(v)]`, shipped weight 3). */
export const FAILED_EDGE_TERM = 'failedEdge';

/** The deployment-history term (`labelPriorWeight × log p(f(v))`, shipped weight 0.1). */
export const LABEL_PRIOR_TERM = 'labelPrior';

/** The three residual carrier terms, in the fixed walk order. */
export const RESIDUAL_TERMS = [LOG_TERM, FAILED_EDGE_TERM, LABEL_PRIOR_TERM] as const;

/** One of the three residual carrier terms. */
export type ResidualTerm = (typeof RESIDUAL_TERMS)[number];

/** One candidate of a terms-dump row. */
export interface ResidualCandidate {
  /** The service id. */
  readonly service: string;
  /** The candidate's recorded score (the ranking key before any reordering). */
  readonly score: number;
  /** The candidate's recorded `[name, weight | null, value | null]` triples. */
  readonly terms: readonly TermTriple[];
}

/**
 * The three contributions of one engine result.
 *
 * The engine emits every term for every scored candidate, with a numeric contribution even when the
 * term was refused (`0` beside a cause). A result missing a term or a numeric contribution is a broken
 * replay, so the extractor throws by name instead of substituting a zero.
 */
export function residualContributionsOfResult(
  result: Pick<RootCauseResult, 'serviceId' | 'terms'>,
): Record<ResidualTerm, number> {
  const out: Record<ResidualTerm, number> = { log: 0, failedEdge: 0, labelPrior: 0 };
  for (const name of RESIDUAL_TERMS) {
    const term: ScoreTerm | undefined = result.terms?.find((candidate) => candidate.name === name);
    if (term === undefined || typeof term.contribution !== 'number') {
      throw new Error(`${result.serviceId} carries no ${name} contribution`);
    }
    out[name] = term.contribution;
  }
  return out;
}

/**
 * The `labelPrior` slope of one engine result (the log-probability the term read).
 *
 * A result without the term or without a numeric slope is a broken replay, so the extractor refuses
 * by name rather than returning `0` (which is what a masked term records as its contribution).
 */
export function labelPriorSlopeOfResult(
  result: Pick<RootCauseResult, 'serviceId' | 'terms'>,
): number {
  const term: ScoreTerm | undefined = result.terms?.find(
    (candidate) => candidate.name === LABEL_PRIOR_TERM,
  );
  if (term === undefined || typeof term.slope !== 'number') {
    throw new Error(`${result.serviceId} carries no ${LABEL_PRIOR_TERM} slope`);
  }
  return term.slope;
}

/** One service on which two numeric maps disagree. */
export interface NumberMapMismatch {
  /** The service id. */
  readonly service: string;
  /** The left (recorded) value, or `null` when the left map has no entry. */
  readonly recorded: number | null;
  /** The right (replayed) value, or `null` when the right map has no entry. */
  readonly replayed: number | null;
}

/** The outcome of comparing two service-id keyed numeric maps. */
export interface NumberMapCheck {
  /** Services compared (the union of both id sets). */
  readonly checked: number;
  /** The mismatching rows, in service id code-unit order. */
  readonly mismatches: readonly NumberMapMismatch[];
}

/**
 * Compare two service-id keyed numeric maps at a tolerance.
 *
 * A row mismatches when either side lacks the service or `|left − right| > tolerance`. Walk order is
 * service id code-unit ascending so the mismatch list is deterministic.
 */
export function compareNumberMaps(
  recorded: ReadonlyMap<string, number>,
  replayed: ReadonlyMap<string, number>,
  tolerance = 1e-6,
): NumberMapCheck {
  const services = [...new Set([...recorded.keys(), ...replayed.keys()])].sort(compareIds);
  const mismatches: NumberMapMismatch[] = [];
  for (const service of services) {
    const expected = recorded.get(service);
    const actual = replayed.get(service);
    if (expected === undefined || actual === undefined || Math.abs(expected - actual) > tolerance) {
      mismatches.push({ service, recorded: expected ?? null, replayed: actual ?? null });
    }
  }
  return { checked: services.length, mismatches };
}

/** One contribution on which the recorded and replayed maps disagree. */
export interface ResidualReplayMismatch {
  /** Which residual term the row belongs to. */
  readonly term: ResidualTerm;
  /** The candidate service id. */
  readonly service: string;
  /** The recorded contribution, or `null` when the record carries no such candidate. */
  readonly recorded: number | null;
  /** The replayed contribution, or `null` when the engine returned no such candidate. */
  readonly replayed: number | null;
}

/** The outcome of comparing the recorded contributions with the replayed ones for all three terms. */
export interface ResidualReplayCheck {
  /** Candidate-term rows compared (three per candidate over the union of both candidate sets). */
  readonly checked: number;
  /** The mismatching rows, in term order then service id code-unit order. */
  readonly mismatches: readonly ResidualReplayMismatch[];
}

/**
 * Compare the recorded and replayed contribution maps on all three residual terms.
 *
 * The walk is term-major in the fixed order `log`, `failedEdge`, `labelPrior`; inside a term the
 * service order is the one {@link compareNumberMaps} produces.
 */
export function compareResidualReplay(
  recorded: Readonly<Record<ResidualTerm, ReadonlyMap<string, number>>>,
  replayed: Readonly<Record<ResidualTerm, ReadonlyMap<string, number>>>,
  tolerance = 1e-6,
): ResidualReplayCheck {
  let checked = 0;
  const mismatches: ResidualReplayMismatch[] = [];
  for (const term of RESIDUAL_TERMS) {
    const one = compareNumberMaps(recorded[term], replayed[term], tolerance);
    checked += one.checked;
    for (const mismatch of one.mismatches) {
      mismatches.push({ term, ...mismatch });
    }
  }
  return { checked, mismatches };
}

/** What one case's replay yields: the three contribution maps and the evidence the profile reads. */
export interface ResidualReplay {
  /** The engine's contribution per residual term and scored candidate. */
  readonly contributions: Readonly<Record<ResidualTerm, ReadonlyMap<string, number>>>;
  /** The graph's log scores (`graph.logScores`), or `undefined` when the graph built none. */
  readonly logScores: ReadonlyMap<string, number> | undefined;
  /** The graph's failed-edge scores (`graph.failedEdgeScores`), or `undefined` when it built none. */
  readonly failedEdgeScores: ReadonlyMap<string, number> | undefined;
  /** The label-prior profile the graph was built with (`graph.labelPrior`). */
  readonly labelPrior: LabelPriorProfile | undefined;
  /** The independent `computeLabelPriorValues` reading over the scored candidates, when a prior exists. */
  readonly labelPriorValues: ReadonlyMap<string, number> | undefined;
  /** The engine's `labelPrior` slope per scored candidate. */
  readonly labelPriorSlopes: ReadonlyMap<string, number>;
}

/**
 * Replay the three residual terms of one raw case through the production engine pipeline.
 *
 * @param raw - The normalized raw FSE'26 case.
 * @param labelPrior - The case's leave-one-out label-prior profile, attached to the benchmark case
 *   before the graph is built; omitted, the run has no history and the prior contributes nothing.
 * @param pruner - The engine instance to reuse; omitted, one is built at the FSE'26 published defaults.
 * @returns The three contribution maps, the graph's log and failed-edge maps, the prior profile, the
 *   independent prior values and the engine's prior slopes.
 */
export function replayResidualTerms(
  raw: FSE26RawCase,
  labelPrior?: LabelPriorProfile,
  pruner: TreePruner = createFse26Pruner(),
): ResidualReplay {
  const loader = new FSE26Loader();
  const base = loader.toBenchmarkCase(raw);
  const benchCase = labelPrior === undefined ? base : { ...base, labelPrior };
  const graph = pruner.buildFaultGraph(
    benchCase.callGraph,
    benchCase.metrics,
    toFaultGraphOptions(benchCase, raw.injectTimeMs),
  );
  const analysis = pruner.analyzeWithFusion(graph, benchCase.callGraph.nodes.size);
  const contributions: Record<ResidualTerm, Map<string, number>> = {
    log: new Map(),
    failedEdge: new Map(),
    labelPrior: new Map(),
  };
  const scoredIds = analysis.results.map((result) => result.serviceId);
  const labelPriorValues =
    labelPrior === undefined || labelPrior.labelled === 0
      ? undefined
      : computeLabelPriorValues(labelPrior, scoredIds);
  const labelPriorSlopes = new Map<string, number>();
  for (const result of analysis.results) {
    const extracted = residualContributionsOfResult(result);
    for (const term of RESIDUAL_TERMS) contributions[term].set(result.serviceId, extracted[term]);
    if (labelPriorValues !== undefined) {
      labelPriorSlopes.set(result.serviceId, labelPriorSlopeOfResult(result));
    }
  }
  return {
    contributions,
    logScores: graph.logScores,
    failedEdgeScores: graph.failedEdgeScores,
    labelPrior: graph.labelPrior,
    labelPriorValues,
    labelPriorSlopes,
  };
}

/**
 * Rank a case's candidates by `score − contribution(term)`, or by `score` alone when no term is given.
 *
 * Ties are broken by service id code-unit ascending, the same tie rule the recorded-score re-sort of
 * the 561 counterfactual used, so a term-off leader can be compared with its baseline on one rule.
 */
export function rankCandidates(
  candidates: readonly ResidualCandidate[],
  subtract?: ResidualTerm,
): readonly string[] {
  const rows = candidates.map((candidate) => ({
    service: candidate.service,
    value:
      candidate.score - (subtract === undefined ? 0 : termContribution(candidate.terms, subtract)),
  }));
  rows.sort((left, right) => {
    if (left.value !== right.value) return right.value - left.value;
    return compareIds(left.service, right.service);
  });
  return rows.map((row) => row.service);
}

/**
 * The accepted candidate with the highest recorded score (the 554 witness definition).
 *
 * Ties are broken by service id code-unit ascending. Returns `undefined` when no accepted service is a
 * candidate of the case.
 */
export function highestScoringAccepted(
  candidates: readonly ResidualCandidate[],
  accepted: readonly string[],
): ResidualCandidate | undefined {
  const acceptedSet = new Set(accepted);
  let best: ResidualCandidate | undefined;
  for (const candidate of candidates) {
    if (!acceptedSet.has(candidate.service)) continue;
    if (
      best === undefined ||
      candidate.score > best.score ||
      (candidate.score === best.score && compareIds(candidate.service, best.service) < 0)
    ) {
      best = candidate;
    }
  }
  return best;
}

/** The replay-side evidence the term detail reads. */
export interface ResidualEvidence {
  /** The graph's log map. */
  readonly logScores: ReadonlyMap<string, number> | undefined;
  /** The graph's failed-edge map. */
  readonly failedEdgeScores: ReadonlyMap<string, number> | undefined;
  /** The label-prior profile the graph was built with. */
  readonly labelPrior: LabelPriorProfile | undefined;
}

/** Input of the per-(case, witness) profile. */
export interface ResidualProfileInput {
  /** The case id. */
  readonly datapack: string;
  /** The case's fault type. */
  readonly faultType: string;
  /** The carrier term of this row. */
  readonly carrier: ResidualTerm;
  /** The published winner (`ranked[0]`). */
  readonly head: string;
  /** The highest-scoring accepted candidate. */
  readonly witness: string;
  /** The per-case artifact's full-depth rank of the first accepted answer, when recorded. */
  readonly truthRank: number | null;
  /** Number of scored candidates in the case. */
  readonly pool: number;
  /** Every scored candidate of the case. */
  readonly candidates: readonly ResidualCandidate[];
  /** Replay-side evidence of the row's case. */
  readonly evidence: ResidualEvidence;
}

/** Fields shared by every residual carrier profile. */
export interface ResidualBaseProfile {
  readonly datapack: string;
  readonly faultType: string;
  readonly carrier: ResidualTerm;
  readonly head: string;
  readonly witness: string;
  readonly truthRank: number | null;
  readonly pool: number;
  /** The head's recorded score. */
  readonly headScore: number;
  /** The witness's recorded score. */
  readonly witnessScore: number;
  /** `headScore − witnessScore`. */
  readonly margin: number;
  /** The head's recorded contribution of the carrier term. */
  readonly headContribution: number;
  /** The witness's recorded contribution of the carrier term. */
  readonly witnessContribution: number;
  /** `headContribution − witnessContribution`. */
  readonly carrierGap: number;
  /** `margin − carrierGap`: the margin left after the carrier gap is removed. */
  readonly marginWithoutCarrier: number;
  /** The head's recorded weight of the carrier term, or `null` when the triple carries none. */
  readonly headWeight: number | null;
  /** The witness's recorded weight of the carrier term, or `null` when the triple carries none. */
  readonly witnessWeight: number | null;
  /** The head's recorded value (slope) of the carrier term, or `null`. */
  readonly headValue: number | null;
  /** The witness's recorded value (slope) of the carrier term, or `null`. */
  readonly witnessValue: number | null;
}

/** Detail read for a `log` carrier row. */
export interface LogCarrierDetail {
  readonly kind: typeof LOG_TERM;
  /** Number of entries in the replay's log map, or `null` when there is no map. */
  readonly logMapSize: number | null;
  /** The head's replay log score, or `null` when the map does not hold the head. */
  readonly headLogScore: number | null;
  /** The witness's replay log score, or `null` when the map does not hold the witness. */
  readonly witnessLogScore: number | null;
}

/** Detail read for a `failedEdge` carrier row. */
export interface FailedEdgeCarrierDetail {
  readonly kind: typeof FAILED_EDGE_TERM;
  /** Number of entries in the replay's failed-edge map, or `null` when there is no map. */
  readonly failedEdgeMapSize: number | null;
  /** The head's replay failed-edge score, or `null` when the map does not hold the head. */
  readonly headFailedEdgeScore: number | null;
  /** The witness's replay failed-edge score, or `null` when the map does not hold the witness. */
  readonly witnessFailedEdgeScore: number | null;
}

/** Detail read for a `labelPrior` carrier row. */
export interface LabelPriorCarrierDetail {
  readonly kind: typeof LABEL_PRIOR_TERM;
  /** Labelled incidents in the leave-one-out history. */
  readonly labelled: number;
  /** Number of services the history counts. */
  readonly vocabulary: number;
  /** The head's incident count in the history (`0` when unseen). */
  readonly headCount: number;
  /** The witness's incident count in the history (`0` when unseen). */
  readonly witnessCount: number;
  /** The head's recorded log p (the term's slope), or `null`. */
  readonly headLogP: number | null;
  /** The witness's recorded log p (the term's slope), or `null`. */
  readonly witnessLogP: number | null;
}

/** The profile of one (miss, accepted witness) row whose carrier is one of the residual terms. */
export type ResidualCarrierProfile =
  | (ResidualBaseProfile & { readonly detail: LogCarrierDetail })
  | (ResidualBaseProfile & { readonly detail: FailedEdgeCarrierDetail })
  | (ResidualBaseProfile & { readonly detail: LabelPriorCarrierDetail });

/** The first non-null weight and value pair recorded for one term, or `{ null, null }`. */
function recordedWeightAndValue(
  terms: readonly TermTriple[],
  term: ResidualTerm,
): { readonly weight: number | null; readonly value: number | null } {
  for (const [name, weight, value] of terms) {
    if (name !== term || weight === null || value === null) continue;
    return { weight, value };
  }
  return { weight: null, value: null };
}

/**
 * Build the profile of one carrier row from its recorded candidates and replay-side evidence.
 *
 * The head and witness must be candidates of the case; a row naming a service the candidate set does
 * not hold is a broken input, so it refuses by name. A `labelPrior` carrier without a prior profile is
 * refused the same way; the log and failed-edge maps may be absent (a case with no logs or no failed
 * edges), which the detail reports as `null`.
 */
export function profileResidualCarrier(input: ResidualProfileInput): ResidualCarrierProfile {
  const headCandidate = input.candidates.find((candidate) => candidate.service === input.head);
  if (headCandidate === undefined) {
    throw new Error(`${input.datapack}: head ${input.head} is not a candidate`);
  }
  const witnessCandidate = input.candidates.find(
    (candidate) => candidate.service === input.witness,
  );
  if (witnessCandidate === undefined) {
    throw new Error(`${input.datapack}: witness ${input.witness} is not a candidate`);
  }
  const headContribution = termContribution(headCandidate.terms, input.carrier);
  const witnessContribution = termContribution(witnessCandidate.terms, input.carrier);
  const headRecorded = recordedWeightAndValue(headCandidate.terms, input.carrier);
  const witnessRecorded = recordedWeightAndValue(witnessCandidate.terms, input.carrier);
  const margin = headCandidate.score - witnessCandidate.score;
  const carrierGap = headContribution - witnessContribution;
  const base: ResidualBaseProfile = {
    datapack: input.datapack,
    faultType: input.faultType,
    carrier: input.carrier,
    head: input.head,
    witness: input.witness,
    truthRank: input.truthRank,
    pool: input.pool,
    headScore: headCandidate.score,
    witnessScore: witnessCandidate.score,
    margin,
    headContribution,
    witnessContribution,
    carrierGap,
    marginWithoutCarrier: margin - carrierGap,
    headWeight: headRecorded.weight,
    witnessWeight: witnessRecorded.weight,
    headValue: headRecorded.value,
    witnessValue: witnessRecorded.value,
  };
  if (input.carrier === LOG_TERM) {
    const scores = input.evidence.logScores;
    return {
      ...base,
      detail: {
        kind: LOG_TERM,
        logMapSize: scores === undefined ? null : scores.size,
        headLogScore: scores?.get(input.head) ?? null,
        witnessLogScore: scores?.get(input.witness) ?? null,
      },
    };
  }
  if (input.carrier === FAILED_EDGE_TERM) {
    const scores = input.evidence.failedEdgeScores;
    return {
      ...base,
      detail: {
        kind: FAILED_EDGE_TERM,
        failedEdgeMapSize: scores === undefined ? null : scores.size,
        headFailedEdgeScore: scores?.get(input.head) ?? null,
        witnessFailedEdgeScore: scores?.get(input.witness) ?? null,
      },
    };
  }
  if (input.carrier === LABEL_PRIOR_TERM) {
    const profile = input.evidence.labelPrior;
    if (profile === undefined) throw new Error(`${input.datapack}: no label-prior profile`);
    return {
      ...base,
      detail: {
        kind: LABEL_PRIOR_TERM,
        labelled: profile.labelled,
        vocabulary: profile.counts.size,
        headCount: profile.counts.get(input.head) ?? 0,
        witnessCount: profile.counts.get(input.witness) ?? 0,
        headLogP: headRecorded.value,
        witnessLogP: witnessRecorded.value,
      },
    };
  }
  // Unreachable through the union; kept for a runtime value read from a JSON artifact.
  throw new Error(`unknown carrier term: ${String(input.carrier)}`);
}
