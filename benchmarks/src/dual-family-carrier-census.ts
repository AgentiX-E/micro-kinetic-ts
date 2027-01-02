/**
 * The `dualFamily` carrier census on FSE'26.
 *
 * ## Question
 *
 * The `dualFamily` term is `dualFamilyWeight × 1[v ∈ dualFamilyServices]` at the shipped weight **0.25**:
 * a bounded indicator that a component's internal and external channels are both moving relative to their
 * own fleet champions (`computeDualFamilyServices`, gate `0.25`, mode `channel-rise`). On the 22 FSE'26
 * misses the term is the largest head-minus-witness contribution on two cases (register the earlier record, the earlier record).
 * This module replays the term from each case's raw metrics through the production engine pipeline under
 * the FSE'26 published option set, so a runner can verify the recorded contribution on every candidate
 * and the membership set itself, and it holds the pure profile arithmetic over the recorded scores, the
 * recorded memberships and the channel extremes behind the gate.
 *
 * ## What the replay reads
 *
 * The graph is built by `TreePruner.buildFaultGraph` from the loader's call graph and metric map at the
 * `createFse26Pruner()` defaults, the contribution is read off the `dualFamily` term of the
 * `analyzeWithFusion` results at the full node count, and the membership is read twice: from
 * `graph.dualFamilyServices` and from a fresh `computeDualFamilyServices` call over
 * `computeChannelExtremes`. A result without a numeric `dualFamily` contribution is a broken replay
 * rather than a zero, so {@link dualFamilyContributionOfResult} refuses by name.
 *
 * ## Gate share
 *
 * A member needs `hasInternal`, `internal > 0`, `external > 0`,
 * `internal ≥ gate · max internal`, `external ≥ gate · max external` and
 * `internalRise ≥ gate · internal`. For any service with positive extremes that is exactly
 * `gateShare ≥ gate`, where `gateShare = min(internal/maxInternal, external/maxExternal,
 * internalRise/internal)`: the largest gate at which the service stays a member, and `0` when the
 * service cannot be a member at any gate.
 *
 * ## No arms
 *
 * The census is descriptive: it adopts nothing, changes no option and gates no candidate.
 *
 * @module benchmarks/dual-family-carrier-census
 */

import type { RootCauseResult, ScoreTerm } from '../../src/core/index.js';
import type { FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { FSE26Loader, toFaultGraphOptions } from '../../src/kinetic/benchmarks/index.js';
import {
  computeChannelExtremes,
  computeDualFamilyServices,
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  type TreePruner,
} from '../../src/tree/index.js';
import type { TermTriple } from './lat-carrier-census.js';
import { compareIds } from './log-transfer-carrier-census.js';
import { createFse26Pruner } from './self-anomaly-carrier-census.js';

/** The term whose recorded contribution this census verifies and whose carrier rows it profiles. */
export const DUAL_FAMILY_TERM = 'dualFamily';

/** One candidate's channel extremes, the fields the gate reads. */
export interface DualExtremes {
  /** `S^I`: the largest internal deviation. */
  readonly internal: number;
  /** `S^E`: the largest external deviation. */
  readonly external: number;
  /** The largest POSITIVE internal deviation. */
  readonly internalRise: number;
  /** Whether the component carries any internal series at all. */
  readonly hasInternal: boolean;
}

/** One candidate projected to the fields the profile reads. */
export interface DualCensusCandidate {
  /** The service id. */
  readonly service: string;
  /** The candidate's recorded score (the published ordering key). */
  readonly score: number;
  /** The recorded `dualFamily` contribution (0.25 for a member, 0 otherwise). */
  readonly dualFamily: number;
}

/** One candidate contribution on which the recorded and the replayed maps disagree. */
export interface DualReplayMismatch {
  /** The candidate service id. */
  readonly service: string;
  /** The recorded contribution, or `null` when the record carries no such candidate. */
  readonly recorded: number | null;
  /** The replayed contribution, or `null` when the engine returned no such candidate. */
  readonly replayed: number | null;
}

/** The outcome of comparing the recorded contributions with the replayed ones. */
export interface DualReplayCheck {
  /** Candidate services compared (the union of both id sets). */
  readonly checked: number;
  /** The mismatching rows, in service id code-unit order. */
  readonly mismatches: readonly DualReplayMismatch[];
}

/** What one case's replay yields: the per-candidate contribution, both membership readings, and the extremes. */
export interface DualReplay {
  /** The engine's `dualFamily` contribution per scored candidate. */
  readonly contributions: ReadonlyMap<string, number>;
  /** The membership the engine graph built (`graph.dualFamilyServices`). */
  readonly membership: ReadonlySet<string>;
  /** The membership a fresh `computeDualFamilyServices` call over the same metrics and extremes yields. */
  readonly independent: ReadonlySet<string>;
  /** Per-service channel extremes the gate reads. */
  readonly extremes: ReadonlyMap<string, DualExtremes>;
  /** The fleet's largest internal extreme. */
  readonly maxInternal: number;
  /** The fleet's largest external extreme. */
  readonly maxExternal: number;
}

/** Input of the per-(case, witness) profile. */
export interface DualCarrierInput {
  /** The case id. */
  readonly datapack: string;
  /** The published winner (`ranked[0]`). */
  readonly head: string;
  /** The accepted service the head is read against. */
  readonly witness: string;
  /** Every scored candidate of the case. */
  readonly candidates: readonly DualCensusCandidate[];
  /** The per-case artifact's full-depth rank of the first accepted answer, when recorded. */
  readonly truthRank: number | null;
  /** The shipped gate the memberships were read at. */
  readonly gate: number;
  /** The fleet's largest internal extreme. */
  readonly maxInternal: number;
  /** The fleet's largest external extreme. */
  readonly maxExternal: number;
  /** Per-service channel extremes from the replay. */
  readonly extremes: ReadonlyMap<string, DualExtremes>;
}

/** The profile of one (miss, accepted witness) row whose carrier is `dualFamily`. */
export interface DualCarrierProfile {
  readonly datapack: string;
  readonly head: string;
  readonly witness: string;
  /** The head's recorded score. */
  readonly headScore: number;
  /** The witness's recorded score. */
  readonly witnessScore: number;
  /** `headScore − witnessScore`. */
  readonly margin: number;
  /** The head's recorded `dualFamily` contribution. */
  readonly headDual: number;
  /** The witness's recorded `dualFamily` contribution. */
  readonly witnessDual: number;
  /** `headDual − witnessDual`. */
  readonly dualGap: number;
  /** `margin − dualGap`: the margin left after the dual-family gap is removed. */
  readonly marginWithoutDual: number;
  /** Whether the head's contribution is positive (a member). */
  readonly headMember: boolean;
  /** Whether the witness's contribution is positive (a member). */
  readonly witnessMember: boolean;
  /** Number of members in the family. */
  readonly members: number;
  /** Number of scored candidates. */
  readonly pool: number;
  /** The per-case artifact's full-depth rank of the first accepted answer. */
  readonly truthRank: number | null;
  /** The gate the memberships were read at. */
  readonly gate: number;
  /** Fleet maximum internal extreme. */
  readonly maxInternal: number;
  /** Fleet maximum external extreme. */
  readonly maxExternal: number;
  /** `gate · maxInternal`. */
  readonly thresholdInternal: number;
  /** `gate · maxExternal`. */
  readonly thresholdExternal: number;
  /** The head's extremes, or `null` when the replay reported none. */
  readonly headExtremes: DualExtremes | null;
  /** The witness's extremes, or `null` when the replay reported none. */
  readonly witnessExtremes: DualExtremes | null;
  /** The largest gate at which the head stays a member (`0` when it cannot be one). */
  readonly headGateShare: number;
  /** The largest gate at which the witness stays a member (`0` when it cannot be one). */
  readonly witnessGateShare: number;
  /** Whether a gate exists that admits the witness while excluding the head. */
  readonly witnessAdmissibleAlone: boolean;
}

/** The recorded `dualFamily` contribution of one candidate: the sum of `weight × value` over its triples. */
export function recordedDualFamilyContribution(terms: readonly TermTriple[]): number {
  let total = 0;
  for (const [name, weight, value] of terms) {
    if (name !== DUAL_FAMILY_TERM || weight === null || value === null) continue;
    total += weight * value;
  }
  return total;
}

/**
 * The `dualFamily` contribution of one engine result.
 *
 * The engine emits the term for every scored candidate; a non-member carries `contribution: 0` with
 * `INPUT_ENTRY_ABSENT`, a member carries `contribution: weight`. A result without a numeric
 * `dualFamily` contribution is a broken replay rather than a non-member, so the function refuses by name.
 */
export function dualFamilyContributionOfResult(
  result: Pick<RootCauseResult, 'serviceId' | 'terms'>,
): number {
  const term: ScoreTerm | undefined = result.terms?.find(
    (candidate) => candidate.name === DUAL_FAMILY_TERM,
  );
  if (term === undefined || typeof term.contribution !== 'number') {
    throw new Error(`${result.serviceId} carries no ${DUAL_FAMILY_TERM} contribution`);
  }
  return term.contribution;
}

/** The fleet's largest internal and external extremes. */
export function fleetMaxima(extremes: ReadonlyMap<string, DualExtremes>): {
  readonly internal: number;
  readonly external: number;
} {
  let internal = 0;
  let external = 0;
  for (const entry of extremes.values()) {
    if (entry.internal > internal) internal = entry.internal;
    if (entry.external > external) external = entry.external;
  }
  return { internal, external };
}

/**
 * Replay the `dualFamily` term of one raw case through the production engine pipeline.
 *
 * @param raw - The normalized raw FSE'26 case.
 * @param pruner - The engine instance to reuse; omitted, one is built at the FSE'26 published defaults.
 * @returns The contributions, both membership readings, the extremes and the fleet maxima.
 */
export function replayDualFamily(
  raw: FSE26RawCase,
  pruner: TreePruner = createFse26Pruner(),
): DualReplay {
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
  const contributions = new Map<string, number>();
  for (const result of analysis.results) {
    contributions.set(result.serviceId, dualFamilyContributionOfResult(result));
  }
  const membership = new Set<string>(graph.dualFamilyServices ?? []);
  const nodeIds = new Set(benchCase.callGraph.nodes.keys());
  const independent = new Set<string>(
    computeDualFamilyServices(
      benchCase.metrics,
      nodeIds,
      raw.injectTimeMs,
      DEFAULT_DUAL_FAMILY_GATE,
      DEFAULT_DUAL_FAMILY_GATE_MODE,
    ),
  );
  const extremes = new Map<string, DualExtremes>(
    computeChannelExtremes(benchCase.metrics, nodeIds, raw.injectTimeMs),
  );
  const maxima = fleetMaxima(extremes);
  return {
    contributions,
    membership,
    independent,
    extremes,
    maxInternal: maxima.internal,
    maxExternal: maxima.external,
  };
}

/**
 * Compare the recorded contributions with the replayed ones over the union of both candidate sets.
 *
 * A row mismatches when either side is absent or `|recorded − replayed| > tolerance`. The walk is in
 * service id code-unit order so the mismatch list is deterministic.
 */
export function compareDualReplay(
  recorded: ReadonlyMap<string, number>,
  replayed: ReadonlyMap<string, number>,
  tolerance = 1e-6,
): DualReplayCheck {
  const services = [...new Set([...recorded.keys(), ...replayed.keys()])].sort(compareIds);
  const mismatches: DualReplayMismatch[] = [];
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
 * The services on which two membership sets disagree, in service id code-unit order.
 *
 * @param left - One membership set.
 * @param right - The other membership set.
 * @returns The symmetric difference, sorted.
 */
export function membershipMismatches(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): readonly string[] {
  const differing: string[] = [];
  for (const service of left) if (!right.has(service)) differing.push(service);
  for (const service of right) if (!left.has(service)) differing.push(service);
  return differing.sort(compareIds);
}

/**
 * The largest gate at which a service is a member, given its extremes and the fleet maxima.
 *
 * For `channel` and `channel-rise` a member needs `hasInternal`, `internal > 0`, `external > 0` and
 * `gateShare ≥ gate` with `gateShare = min(internal/maxInternal, external/maxExternal,
 * internalRise/internal)`. Returns `0` when the service cannot be a member at any gate.
 */
export function gateShareOf(
  extremes: DualExtremes | null | undefined,
  maxInternal: number,
  maxExternal: number,
): number {
  if (extremes === null || extremes === undefined) return 0;
  if (!extremes.hasInternal || extremes.internal <= 0 || extremes.external <= 0) return 0;
  if (!(maxInternal > 0) || !(maxExternal > 0)) return 0;
  const internalShare = extremes.internal / maxInternal;
  const externalShare = extremes.external / maxExternal;
  const riseShare = extremes.internalRise / extremes.internal;
  return Math.max(0, Math.min(internalShare, externalShare, riseShare));
}

/**
 * Profile one (miss, accepted witness) row whose carrier term is `dualFamily`.
 *
 * @param input - The case, the head, the witness, the candidate scores and contributions, the gate and
 *   the channel extremes.
 * @returns The profile, or `undefined` when the head or the witness is not among the candidates.
 */
export function profileDualCarrier(input: DualCarrierInput): DualCarrierProfile | undefined {
  const byService = new Map(input.candidates.map((candidate) => [candidate.service, candidate]));
  const head = byService.get(input.head);
  const witness = byService.get(input.witness);
  if (head === undefined || witness === undefined) return undefined;
  const margin = head.score - witness.score;
  const dualGap = head.dualFamily - witness.dualFamily;
  const headExtremes = input.extremes.get(input.head) ?? null;
  const witnessExtremes = input.extremes.get(input.witness) ?? null;
  const headGateShare = gateShareOf(headExtremes, input.maxInternal, input.maxExternal);
  const witnessGateShare = gateShareOf(witnessExtremes, input.maxInternal, input.maxExternal);
  return {
    datapack: input.datapack,
    head: input.head,
    witness: input.witness,
    headScore: head.score,
    witnessScore: witness.score,
    margin,
    headDual: head.dualFamily,
    witnessDual: witness.dualFamily,
    dualGap,
    marginWithoutDual: margin - dualGap,
    headMember: head.dualFamily > 0,
    witnessMember: witness.dualFamily > 0,
    members: input.candidates.filter((candidate) => candidate.dualFamily > 0).length,
    pool: input.candidates.length,
    truthRank: input.truthRank,
    gate: input.gate,
    maxInternal: input.maxInternal,
    maxExternal: input.maxExternal,
    thresholdInternal: input.gate * input.maxInternal,
    thresholdExternal: input.gate * input.maxExternal,
    headExtremes,
    witnessExtremes,
    headGateShare,
    witnessGateShare,
    witnessAdmissibleAlone: witnessGateShare > headGateShare,
  };
}
