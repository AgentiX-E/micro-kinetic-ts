/**
 * Re-score a recorded arm under a weight vector it was not dispatched with, and report the denominator it can see.
 *
 * ## Why this exists
 *
 * The one question this programme asks more often than any other is "what would this cell read if a term's weight
 * were different", and until now every answer cost a dispatch: a battery of nine cells is a corpus walk per cell,
 * and the workflow's own queue is the scarcest resource the project has. But the dump a run writes already carries
 * the whole arithmetic — every candidate's `[name, weight, slope]` triples, and `finalScore` is exactly their sum
 * (735 of 735 cases reproduce to the last bit). A weight is a FACTOR of one term, so changing it is arithmetic on
 * data that is already on disk.
 *
 * What a replay cannot do is reproduce the engine's ORDER, and the reason is the reason this module states a
 * denominator instead of a total alone: after the sort, two RELATIONAL passes permute a finished list one position
 * at a time, reading instruments no term scores (an excursion against a fault-free band; a net flow of failed
 * calls). Their decisions are not functions of the weights, so no arithmetic over the dump can predict them. A
 * replay therefore measures **what a term vector would answer**, which is precisely what a weight question is
 * about, and it reports how many cases the run's own order left that arithmetic — the cases where a pass decided.
 *
 * ## The three switches a reader actually asks about
 *
 * The label prior is the only term whose arrival is conditional on a second quantity, so a replay has to model the
 * two conditions the engine applies to it, and both are read from the case rather than tuned here:
 *
 * - **The gate.** `priorSpeaks = gap >= gate`, where `gap` is the engine's own first-versus-second separation
 *   BEFORE the term is added. The direction is the counter-intuitive half and is the engine's: a head the
 *   evidence already separated is a head an external statement cannot hurt, so that is where the term is allowed
 *   to speak. `gap` of a one-candidate pool is infinite — there is nothing to separate it from.
 * - **The jurisdiction.** `tail` publishes the head the SILENT order would have reported and lets the prior order
 *   everything below it, which makes "Top@1 is invariant under the prior" a construction rather than a hope.
 *   `everywhere` lets the prior decide the head, which is the only configuration in which it can change an answer.
 *
 * A case whose prior is silent is ordered by its base totals under every jurisdiction, so the two coincide there.
 * That is asserted rather than assumed: it is the property that makes `two arms, one artifact` a valid comparison.
 *
 * @module benchmarks/weight-replay
 */

import type { ParsedTermCase } from './terms-dump.js';

/** The term whose arrival the engine gates, and the only one a replay models conditionally. */
const PRIOR_TERM = 'labelPrior';

/** Jurisdictions the engine implements, as the replay spells them. */
export const REPLAY_JURISDICTIONS = ['tail', 'everywhere'] as const;

/** Which part of the order the prior may decide. */
export type ReplayJurisdiction = (typeof REPLAY_JURISDICTIONS)[number];

/** What a replay is asked to change. Absent fields mean "the configuration the artifact recorded". */
export interface ReplayOverrides {
  /** Term name → the weight to price it at. Every name must be one the case carries. */
  readonly weights?: Readonly<Record<string, number>>;
  /** The smallest separation at which the prior may speak. `0` speaks everywhere, which is what ships. */
  readonly labelPriorGate?: number;
  /** Which part of the order the prior may decide. Absent means the shipped `tail`. */
  readonly labelPriorJurisdiction?: ReplayJurisdiction;
}

/** One case's replay. */
export interface ReplayCaseResult {
  /** The order the arithmetic produces, best first. */
  readonly order: readonly string[];
  /** Whether that order equals the artifact's — `false` is a case a relational pass decided. */
  readonly divergedFromArtifact: boolean;
  /** Whether the artifact's accepted set contains the replay's head. */
  readonly correct: boolean;
}

/** A population's replay. */
export interface ReplayReport {
  readonly cases: number;
  readonly correct: number;
  /** Cases whose order the replay could not reproduce, because a relational pass moved them. */
  readonly diverged: number;
}

/** One candidate's weight × slope sum, with `null` read as the absence it is. */
function sumTerms(
  terms: ParsedTermCase['candidates'][number]['terms'],
  weights: Readonly<Record<string, number>> | undefined,
): number {
  let total = 0;
  const seen = new Set<string>();
  for (const [name, weight, slope] of terms) {
    seen.add(name);
    if (slope === null) continue;
    const requested = weights?.[name];
    if (requested !== undefined && !Number.isFinite(requested)) {
      throw new Error(`weight for ${name} is not a finite number: ${String(requested)}`);
    }
    total += (requested ?? weight ?? 0) * slope;
  }
  for (const name of Object.keys(weights ?? {})) {
    if (!seen.has(name)) {
      throw new Error(
        `no candidate of this case carries a ${name} term, so its weight cannot be replayed`,
      );
    }
  }
  return total;
}

/**
 * The score a candidate would carry under `overrides`.
 *
 * @param candidate - One row of the dump.
 * @param overrides - The weights to replace; absent ones keep the recorded value.
 * @returns The sum the engine would have sorted by.
 * @throws When an override names a term the row does not carry, or is not a finite number.
 */
export function scoreUnder(
  candidate: ParsedTermCase['candidates'][number],
  overrides: ReplayOverrides,
): number {
  return sumTerms(candidate.terms, overrides.weights);
}

/** One candidate's contribution from the prior, which the gate may or may not turn into a score. */
function priorContribution(candidate: ParsedTermCase['candidates'][number]): number {
  const triple = candidate.terms.find(([name]) => name === PRIOR_TERM);
  if (triple === undefined || triple[2] === null) return 0;
  return (triple[1] ?? 0) * triple[2];
}

/**
 * The tie-break the engine's own sort uses: ascending service id.
 *
 * Exported because it is a DEFINITION rather than a detail — a replay that broke ties on the dump's order would
 * reproduce the arrangement a pass produced instead of the one the arithmetic produces, and the two differ on
 * exactly the cases a weight question is about.
 *
 * @param left - One candidate.
 * @param right - The other.
 * @returns The comparison the sort expects.
 */
export function byServiceId(left: { readonly id: string }, right: { readonly id: string }): number {
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

/** A case's candidates, best first, by the score `score` returns; ties by service id, as the engine sorts them. */
function ordered<T extends { readonly id: string }>(
  candidates: readonly T[],
  score: (candidate: T) => number,
): T[] {
  return [...candidates].sort((left, right) => {
    const delta = score(right) - score(left);
    if (delta !== 0) return delta;
    return byServiceId(left, right);
  });
}

/**
 * The order the term vector would produce under `overrides`.
 *
 * @param one - The case, as the dump recorded it.
 * @param overrides - Weights, gate and jurisdiction.
 * @returns The candidate ids, best first.
 * @throws When the gate is negative or not finite.
 */
export function orderFor(one: ParsedTermCase, overrides: ReplayOverrides): readonly string[] {
  const gate = overrides.labelPriorGate ?? 0;
  if (!Number.isFinite(gate) || gate < 0) {
    throw new Error(`label prior gate must be a finite, non-negative margin: ${String(gate)}`);
  }
  const jurisdiction = overrides.labelPriorJurisdiction ?? 'tail';
  const live = ordered(one.candidates, (candidate) => scoreUnder(candidate, overrides));
  if (!one.candidates.some((candidate) => priorContribution(candidate) !== 0)) {
    return live.map((candidate) => candidate.id);
  }
  // The silent order is the same pipeline with the prior's contribution read as zero, which is what the engine
  // builds when a `tail` arm is armed — the ONLY definition under which the invariance claim is a construction.
  // It is a subtraction rather than a zero weight because the prior may be absent from a case's triples, and an
  // override for a term the row does not carry is a refusal everywhere else in this module.
  const silentScore = (candidate: ParsedTermCase['candidates'][number]): number =>
    scoreUnder(candidate, overrides) - priorContribution(candidate);
  const silent = ordered(one.candidates, silentScore);
  const gap =
    silent.length < 2
      ? Number.POSITIVE_INFINITY
      : silentScore(silent[0]!) - silentScore(silent[1]!);
  const speaks = gap >= gate;
  if (!speaks) return silent.map((candidate) => candidate.id);
  if (jurisdiction === 'everywhere') return live.map((candidate) => candidate.id);
  const head = silent[0]!.id;
  const rest = live.map((candidate) => candidate.id).filter((id) => id !== head);
  return [head, ...rest];
}

/**
 * Replay one case and say whether the artifact's own order was reproducible.
 *
 * @param one - The case, as the dump recorded it.
 * @param overrides - Weights, gate and jurisdiction.
 * @returns The order, whether it matched the artifact, and whether it is right.
 */
export function replayCase(one: ParsedTermCase, overrides: ReplayOverrides): ReplayCaseResult {
  const order = orderFor(one, overrides);
  const published = one.candidates.map((candidate) => candidate.id);
  const accepted = new Set(one.accepted);
  const head = order[0];
  return {
    order,
    divergedFromArtifact:
      order.length !== published.length || order.some((id, index) => id !== published[index]),
    correct: head !== undefined && accepted.has(head),
  };
}

/**
 * Replay a population.
 *
 * @param cases - The dumps of one arm, in the order they were read.
 * @param overrides - Weights, gate and jurisdiction.
 * @returns Cases, hits, and the cases a relational pass decided.
 */
export function replaySuite(
  cases: readonly ParsedTermCase[],
  overrides: ReplayOverrides,
): ReplayReport {
  let correct = 0;
  let diverged = 0;
  for (const one of cases) {
    const replay = replayCase(one, overrides);
    if (replay.correct) correct += 1;
    if (replay.divergedFromArtifact) diverged += 1;
  }
  return { cases: cases.length, correct, diverged };
}

/**
 * One line a reader can quote, with both numbers it needs: the rate and the population the replay cannot see.
 *
 * @param name - The arm's name, as the caller spells it.
 * @param report - The counts.
 * @returns The line.
 * @throws When the report is over no cases — a rate over nothing is not a reading.
 */
export function formatReplayReport(name: string, report: ReplayReport): string {
  if (report.cases === 0) throw new Error(`${name}: a replay over no cases has no reading`);
  const rate = ((report.correct / report.cases) * 100).toFixed(2);
  return `${name}: ${report.correct}/${report.cases} (${rate} %) · ${report.diverged} case(s) decided by a relational pass`;
}
