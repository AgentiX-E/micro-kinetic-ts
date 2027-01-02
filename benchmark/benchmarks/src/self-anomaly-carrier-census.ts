/**
 * The `selfAnomalyLog1p` carrier census on FSE'26.
 *
 * ## Question
 *
 * The base term of the ranking is `selfAnomalyWeight × log1p(anomaly(v))` at the shipped weight `1`,
 * where `anomaly(v)` is the fault graph's post-deduction anomaly for service `v`. On the 22 FSE'26
 * misses the term is the largest head-minus-truth contribution on three cases (the 554 carrier census,
 * register the earlier record). This module replays the term from each case's raw metrics through the production
 * engine pipeline under the FSE'26 published option set, so a runner can verify the replay against the
 * recorded slope on every candidate, and it holds the pure profile arithmetic over the replayed and
 * recorded slopes.
 *
 * ## What the replay reads
 *
 * The FSE'26 published configuration is the parser's own default option set (`parseFSE26Args([])`), the
 * same projection `buildFse26EngineOptions` hands the runner; the graph is built by
 * `TreePruner.buildFaultGraph` from the loader's call graph and metric map, and the slopes are read off
 * the `analyzeWithFusion` results at the full node count so every scored candidate is returned. A term
 * without a slope is a broken replay rather than a reading: the engine emits `selfAnomalyLog1p` for
 * every scored candidate with presence `PRESENT`, so {@link selfSlopeOfResult} refuses instead of
 * guessing a zero.
 *
 * ## No arms
 *
 * The census is descriptive: it adopts nothing, changes no option and gates no candidate.
 *
 * @module benchmarks/self-anomaly-carrier-census
 */

import type { RootCauseResult, ScoreTerm } from '../../src/core/index.js';
import type { FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { FSE26Loader, toFaultGraphOptions } from '../../src/kinetic/benchmarks/index.js';
import { TreePruner } from '../../src/tree/index.js';
import { parseFSE26Args } from './fse26-cli.js';
import { buildFse26EngineOptions } from './fse26-engine-options.js';
import type { TermTriple } from './lat-carrier-census.js';
import { compareIds, termSlope } from './log-transfer-carrier-census.js';

/** The term whose recorded slope this census verifies and whose carrier rows it profiles. */
export const SELF_ANOMALY_TERM = 'selfAnomalyLog1p';

/** One candidate projected to the fields the profile reads. */
export interface SelfCensusCandidate {
  /** The service id. */
  readonly service: string;
  /** The candidate's recorded score (the published ordering key). */
  readonly score: number;
  /** The recorded `selfAnomalyLog1p` slope (`log1p(anomaly)`). */
  readonly selfSlope: number;
}

/** One candidate slope on which the recorded and the replayed maps disagree. */
export interface SelfReplayMismatch {
  /** The candidate service id. */
  readonly service: string;
  /** The recorded slope, or `null` when the record carries no such candidate. */
  readonly recorded: number | null;
  /** The replayed slope, or `null` when the engine returned no such candidate. */
  readonly replayed: number | null;
}

/** The outcome of comparing the recorded slopes with the replayed ones. */
export interface SelfReplayCheck {
  /** Candidate services compared (the union of both id sets). */
  readonly checked: number;
  /** The mismatching rows, in service id code-unit order. */
  readonly mismatches: readonly SelfReplayMismatch[];
}

/** Input of the per-(case, witness) profile. */
export interface SelfCarrierInput {
  /** The case id. */
  readonly datapack: string;
  /** The published winner (`ranked[0]`). */
  readonly head: string;
  /** The accepted service the head is read against. */
  readonly witness: string;
  /** Every scored candidate of the case. */
  readonly candidates: readonly SelfCensusCandidate[];
  /** The per-case artifact's full-depth rank of the first accepted answer, when recorded. */
  readonly truthRank: number | null;
}

/** The profile of one (miss, accepted witness) row whose carrier is `selfAnomalyLog1p`. */
export interface SelfCarrierProfile {
  readonly datapack: string;
  readonly head: string;
  readonly witness: string;
  /** The head's recorded score. */
  readonly headScore: number;
  /** The witness's recorded score. */
  readonly witnessScore: number;
  /** `headScore − witnessScore`. */
  readonly margin: number;
  /** The head's recorded `selfAnomalyLog1p` slope. */
  readonly headSelf: number;
  /** The witness's recorded `selfAnomalyLog1p` slope. */
  readonly witnessSelf: number;
  /** `headSelf − witnessSelf` at the shipped weight 1. */
  readonly selfGap: number;
  /** `margin − selfGap`: the margin left after the self-anomaly gap is removed. */
  readonly marginWithoutSelf: number;
  /** `expm1(headSelf)`: the head's post-deduction anomaly. */
  readonly headAnomaly: number;
  /** `expm1(witnessSelf)`: the witness's post-deduction anomaly. */
  readonly witnessAnomaly: number;
  /** 1-based rank of the head in the case's self-slope order. */
  readonly headSelfRank: number;
  /** 1-based rank of the witness in the case's self-slope order. */
  readonly witnessSelfRank: number;
  /** Number of scored candidates. */
  readonly pool: number;
  /** The per-case artifact's full-depth rank of the first accepted answer. */
  readonly truthRank: number | null;
}

/** The recorded `selfAnomalyLog1p` slope of one candidate: the sum of its weighted term values. */
export function recordedSelfSlope(terms: readonly TermTriple[]): number {
  return termSlope(terms, SELF_ANOMALY_TERM);
}

/** A fresh pruner at the FSE'26 published defaults — the configuration the terms dump was produced under. */
export function createFse26Pruner(): TreePruner {
  const options = buildFse26EngineOptions(parseFSE26Args([]), undefined);
  return new TreePruner(options.signals, options.topology);
}

/**
 * The `selfAnomalyLog1p` slope of one engine result.
 *
 * The engine emits the term for every scored candidate with presence `PRESENT` and a numeric slope
 * (the probe in the tests asserts it for a synthetic case), so a result without one is a broken replay
 * rather than a candidate with a zero anomaly; the function refuses by name instead of returning `0`.
 */
export function selfSlopeOfResult(result: Pick<RootCauseResult, 'serviceId' | 'terms'>): number {
  const term: ScoreTerm | undefined = result.terms?.find(
    (candidate) => candidate.name === SELF_ANOMALY_TERM,
  );
  if (term === undefined || typeof term.slope !== 'number') {
    throw new Error(`${result.serviceId} carries no ${SELF_ANOMALY_TERM} slope`);
  }
  return term.slope;
}

/**
 * Replay the `selfAnomalyLog1p` slopes of one raw case through the production engine pipeline.
 *
 * @param raw - The normalized raw FSE'26 case.
 * @param pruner - The engine instance to reuse; omitted, one is built at the FSE'26 published defaults.
 * @returns The replayed slope per scored candidate.
 */
export function replaySelfAnomalySlopes(
  raw: FSE26RawCase,
  pruner: TreePruner = createFse26Pruner(),
): ReadonlyMap<string, number> {
  const loader = new FSE26Loader();
  const benchCase = loader.toBenchmarkCase(raw);
  const graph = pruner.buildFaultGraph(
    benchCase.callGraph,
    benchCase.metrics,
    toFaultGraphOptions(benchCase, raw.injectTimeMs),
  );
  // The full node count as the width so every scored candidate is returned: the pool is a subset of the
  // nodes and the engine's `topK` caps the returned list.
  const analysis = pruner.analyzeWithFusion(graph, benchCase.callGraph.nodes.size);
  const slopes = new Map<string, number>();
  for (const result of analysis.results) {
    slopes.set(result.serviceId, selfSlopeOfResult(result));
  }
  return slopes;
}

/**
 * Compare the recorded slopes with the replayed ones over the union of both candidate sets.
 *
 * A row mismatches when either side is absent or `|recorded − replayed| > tolerance`. The walk is in
 * service id code-unit order so the mismatch list is deterministic.
 *
 * @param recorded - The recorded slopes keyed by service.
 * @param replayed - The replayed slopes keyed by service.
 * @param tolerance - Absolute tolerance (default `1e-6`).
 * @returns The number of rows checked and the mismatches.
 */
export function compareSelfReplay(
  recorded: ReadonlyMap<string, number>,
  replayed: ReadonlyMap<string, number>,
  tolerance = 1e-6,
): SelfReplayCheck {
  const services = [...new Set([...recorded.keys(), ...replayed.keys()])].sort(compareIds);
  const mismatches: SelfReplayMismatch[] = [];
  for (const service of services) {
    const expected = recorded.get(service);
    const got = replayed.get(service);
    if (expected === undefined || got === undefined || Math.abs(expected - got) > tolerance) {
      mismatches.push({ service, recorded: expected ?? null, replayed: got ?? null });
    }
  }
  return { checked: services.length, mismatches };
}

/**
 * The case's services ordered by `selfAnomalyLog1p` slope descending, service id code-unit ascending.
 *
 * @param candidates - The scored candidates.
 * @returns The ordered service ids.
 */
export function selfAnomalyOrder(candidates: readonly SelfCensusCandidate[]): readonly string[] {
  return [...candidates]
    .sort((left, right) =>
      left.selfSlope !== right.selfSlope
        ? right.selfSlope - left.selfSlope
        : compareIds(left.service, right.service),
    )
    .map((candidate) => candidate.service);
}

/**
 * The 1-based rank of a service in an order produced by {@link selfAnomalyOrder}; `0` when absent.
 *
 * @param order - The ordered service ids.
 * @param service - The service to locate.
 * @returns The 1-based rank, or `0` when the service is not in the order.
 */
export function selfAnomalyRank(order: readonly string[], service: string): number {
  const index = order.indexOf(service);
  return index < 0 ? 0 : index + 1;
}

/**
 * Profile one (miss, accepted witness) row whose carrier term is `selfAnomalyLog1p`.
 *
 * @param input - The case, the head, the witness and the candidate scores/slopes.
 * @returns The profile, or `undefined` when the head or the witness is not among the candidates.
 */
export function profileSelfCarrier(input: SelfCarrierInput): SelfCarrierProfile | undefined {
  const byService = new Map(input.candidates.map((candidate) => [candidate.service, candidate]));
  const head = byService.get(input.head);
  const witness = byService.get(input.witness);
  if (head === undefined || witness === undefined) return undefined;
  const order = selfAnomalyOrder(input.candidates);
  const margin = head.score - witness.score;
  const selfGap = head.selfSlope - witness.selfSlope;
  return {
    datapack: input.datapack,
    head: input.head,
    witness: input.witness,
    headScore: head.score,
    witnessScore: witness.score,
    margin,
    headSelf: head.selfSlope,
    witnessSelf: witness.selfSlope,
    selfGap,
    marginWithoutSelf: margin - selfGap,
    headAnomaly: Math.expm1(head.selfSlope),
    witnessAnomaly: Math.expm1(witness.selfSlope),
    headSelfRank: selfAnomalyRank(order, input.head),
    witnessSelfRank: selfAnomalyRank(order, input.witness),
    pool: input.candidates.length,
    truthRank: input.truthRank,
  };
}
