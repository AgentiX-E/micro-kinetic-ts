/**
 * The switch-arm admission envelope on FSE'26: what an abstain-first LLM/agent override would
 * have to be right about, measured offline over the recorded 1 422-case panel with no model call.
 *
 * ## The arm this screen prices (`docs-repository:the pre-registration record)
 *
 * The product keeps the engine as the decision maker. A provider-agnostic proposer may name at
 * most one recorded candidate per case, and an abstain-first verifier decides whether the name is
 * admitted: absent, malformed, unlisted, agreeing with the engine head or refused by the gate
 * leaves the engine's `ranked[0]` standing. Nothing here calls a model or changes the engine.
 *
 * ## The arithmetic
 *
 * For a gate that opens on a set of cases, let `misses` be the opened cases whose head is not
 * accepted (the **ceiling**: a perfect proposer repairs them) and `hits` the opened cases whose
 * head is accepted (the **exposure**: a wrong override breaks them). If every opened case is
 * overridden with probability `p` of being right, the expected net Top@1 is
 * `p × opened − hits`. The break-even precision bar is therefore `hits / opened`: any arm on that
 * gate must be right more often on the opened population than the engine already is.
 *
 * ## The gates (16, fixed grid)
 *
 * `all`; seven `margin-band:{t}` gates (`margin = score[0] − score[1] ≥ 0`, `margin < t`); seven
 * `relative-band:{t}` gates (`spread = score[0] − min(score) > 0`, `margin ≥ 0`,
 * `margin / spread < t`); and `reversed` (`margin < 0`: the published order is not score-sorted).
 *
 * @module benchmarks/switch-arm-envelope
 */

import {
  parsePerCaseRecords,
  parseTermsRecords,
  type RecordedPerCase,
  type RecordedTermsCase,
} from './base-order-screen.js';

/** The fixed threshold grid for both band families. */
export const SWITCH_ENVELOPE_THRESHOLDS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5] as const;

/** The reference line: best published LLM-agent end-to-end accuracy on RCABench (ThinkDepth.ai + Sonnet). */
export const REFERENCE_ACCURACY = 0.9;

/** The precision grid of the expected-net frontier. */
export const PRECISION_GRID = [0.9, 0.92, 0.95, 0.97, 0.99] as const;

/** One case joined from the terms dump and the per-case artifact. */
export interface SwitchCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly ranked: readonly string[];
  readonly candidateIds: readonly string[];
  /** `score(candidates[0])` in the published order. */
  readonly headScore: number;
  /** `score(candidates[1])` in the published order. */
  readonly secondScore: number;
  /** Minimum score over the case's candidate array. */
  readonly minScore: number;
  /** `headScore − minScore`. */
  readonly spread: number;
  /** `headScore − secondScore` (negative when the published order is not score-sorted). */
  readonly margin: number;
}

/** One pre-registered admission gate. */
export type EnvelopeGate =
  | { readonly family: 'all' }
  | { readonly family: 'margin-band'; readonly threshold: number }
  | { readonly family: 'relative-band'; readonly threshold: number }
  | { readonly family: 'reversed' };

/** A gate's envelope reading over the panel. */
export interface EnvelopeRow {
  readonly gate: EnvelopeGate;
  readonly label: string;
  readonly opened: number;
  readonly misses: number;
  readonly hits: number;
  /** `hits / opened`, or `null` when the gate opens nothing. */
  readonly breakEvenPrecision: number | null;
  /** A perfect proposer's repair count on this gate (`misses`). */
  readonly maxNet: number;
}

/** The best gate at one claimed override precision. */
export interface BestGateReading {
  readonly gate: EnvelopeGate;
  readonly label: string;
  readonly expectedNet: number;
}

/** What a proposal map does on one gate. */
export interface ProposalReplayRow {
  readonly gate: EnvelopeGate;
  readonly label: string;
  readonly proposals: number;
  readonly noop: number;
  readonly refusedUnlisted: number;
  readonly refusedGate: number;
  readonly repairs: number;
  readonly breaks: number;
  readonly admitted: number;
  readonly net: number;
  readonly precision: number | null;
}

/**
 * Join the terms dump and the per-case artifact into switch cases, refusing any broken join.
 *
 * The join requires every per-case to have a terms record, no duplicate terms datapack, no terms
 * record without a per-case, `candidates[0].id === ranked[0]`, and at least two candidates.
 */
export function buildSwitchCases(
  terms: readonly RecordedTermsCase[],
  perCases: readonly RecordedPerCase[],
): readonly SwitchCase[] {
  const termsByDatapack = new Map<string, RecordedTermsCase>();
  for (const record of terms) {
    if (termsByDatapack.has(record.datapack)) {
      throw new Error(`switch envelope: duplicate terms record: ${record.datapack}`);
    }
    termsByDatapack.set(record.datapack, record);
  }
  const used = new Set<string>();
  const cases: SwitchCase[] = [];
  for (const perCase of perCases) {
    const record = termsByDatapack.get(perCase.datapack);
    if (record === undefined) {
      throw new Error(`switch envelope: no terms record for ${perCase.datapack}`);
    }
    const candidates = record.candidates;
    if (candidates.length < 2) {
      throw new Error(`switch envelope: ${perCase.datapack} has fewer than two candidates`);
    }
    const head = candidates[0]!;
    if (head.id !== perCase.ranked[0]) {
      throw new Error(`switch envelope: head mismatch for ${perCase.datapack}`);
    }
    used.add(perCase.datapack);
    let minScore = head.score;
    for (const candidate of candidates) {
      if (candidate.score < minScore) minScore = candidate.score;
    }
    const second = candidates[1]!;
    cases.push({
      datapack: perCase.datapack,
      accepted: perCase.accepted,
      ranked: perCase.ranked,
      candidateIds: candidates.map((candidate) => candidate.id),
      headScore: head.score,
      secondScore: second.score,
      minScore,
      spread: head.score - minScore,
      margin: head.score - second.score,
    });
  }
  for (const record of terms) {
    if (!used.has(record.datapack)) {
      throw new Error(`switch envelope: terms record not in per-case: ${record.datapack}`);
    }
  }
  return cases;
}

/** A miss is a case whose published head is not accepted. */
export function isMiss(one: SwitchCase): boolean {
  return !one.accepted.includes(one.ranked[0]!);
}

/** The 16 pre-registered gates in grid order. */
export function envelopeGates(): readonly EnvelopeGate[] {
  const gates: EnvelopeGate[] = [{ family: 'all' }];
  for (const threshold of SWITCH_ENVELOPE_THRESHOLDS) {
    gates.push({ family: 'margin-band', threshold });
  }
  for (const threshold of SWITCH_ENVELOPE_THRESHOLDS) {
    gates.push({ family: 'relative-band', threshold });
  }
  gates.push({ family: 'reversed' });
  return gates;
}

/** A gate's label (`all`, `reversed`, `margin-band:0.1`, `relative-band:0.1`). */
export function envelopeGateLabel(gate: EnvelopeGate): string {
  if (gate.family === 'all') return 'all';
  if (gate.family === 'reversed') return 'reversed';
  return `${gate.family}:${gate.threshold}`;
}

/** Whether a gate opens on a case. */
export function gateOpens(gate: EnvelopeGate, one: SwitchCase): boolean {
  if (gate.family === 'all') return true;
  if (gate.family === 'reversed') return one.margin < 0;
  if (gate.family === 'margin-band') return one.margin >= 0 && one.margin < gate.threshold;
  return one.spread > 0 && one.margin >= 0 && one.margin / one.spread < gate.threshold;
}

/** One gate's envelope over the panel. */
export function envelopeRow(cases: readonly SwitchCase[], gate: EnvelopeGate): EnvelopeRow {
  let opened = 0;
  let misses = 0;
  let hits = 0;
  for (const one of cases) {
    if (!gateOpens(gate, one)) continue;
    opened += 1;
    if (isMiss(one)) misses += 1;
    else hits += 1;
  }
  return {
    gate,
    label: envelopeGateLabel(gate),
    opened,
    misses,
    hits,
    breakEvenPrecision: opened === 0 ? null : hits / opened,
    maxNet: misses,
  };
}

/** The envelope over all 16 gates. */
export function envelopeScreen(cases: readonly SwitchCase[]): readonly EnvelopeRow[] {
  return envelopeGates().map((gate) => envelopeRow(cases, gate));
}

/** A gate is reachable at the reference line iff it can repair at least one miss and its bar is at or below it. */
export function isReachable(row: EnvelopeRow): boolean {
  return (
    row.misses >= 1 &&
    row.breakEvenPrecision !== null &&
    row.breakEvenPrecision <= REFERENCE_ACCURACY
  );
}

/** Expected net Top@1 of overriding every opened case at a claimed override precision. */
export function expectedNet(row: EnvelopeRow, precision: number): number {
  return precision * row.opened - row.hits;
}

/** The first gate in grid order with the highest expected net at a claimed precision. */
export function bestGateAt(
  rows: readonly EnvelopeRow[],
  precision: number,
): BestGateReading | null {
  let best: BestGateReading | null = null;
  for (const row of rows) {
    const value = expectedNet(row, precision);
    if (best === null || value > best.expectedNet) {
      best = { gate: row.gate, label: row.label, expectedNet: value };
    }
  }
  return best;
}

/**
 * Replay a proposal map on one gate.
 *
 * A proposal key that is not a recorded datapack is an error. Per proposed case: `noop` when the
 * id equals the published head, `refusedUnlisted` when the id is not a recorded candidate,
 * `refusedGate` when the gate is closed, `repair` when the id is accepted, `break` otherwise.
 */
export function replayProposals(
  cases: readonly SwitchCase[],
  gate: EnvelopeGate,
  proposals: ReadonlyMap<string, string>,
): ProposalReplayRow {
  const known = new Set(cases.map((one) => one.datapack));
  for (const datapack of proposals.keys()) {
    if (!known.has(datapack)) {
      throw new Error(`switch envelope: proposal for unknown datapack: ${datapack}`);
    }
  }
  let proposalsCount = 0;
  let noop = 0;
  let refusedUnlisted = 0;
  let refusedGate = 0;
  let repairs = 0;
  let breaks = 0;
  for (const one of cases) {
    const proposed = proposals.get(one.datapack);
    if (proposed === undefined) continue;
    proposalsCount += 1;
    if (proposed === one.ranked[0]) noop += 1;
    else if (!one.candidateIds.includes(proposed)) refusedUnlisted += 1;
    else if (!gateOpens(gate, one)) refusedGate += 1;
    else if (one.accepted.includes(proposed)) repairs += 1;
    else breaks += 1;
  }
  const admitted = repairs + breaks;
  return {
    gate,
    label: envelopeGateLabel(gate),
    proposals: proposalsCount,
    noop,
    refusedUnlisted,
    refusedGate,
    repairs,
    breaks,
    admitted,
    net: repairs - breaks,
    precision: admitted === 0 ? null : repairs / admitted,
  };
}

/** Replay a proposal map on all 16 gates. */
export function replayProposalScreen(
  cases: readonly SwitchCase[],
  proposals: ReadonlyMap<string, string>,
): readonly ProposalReplayRow[] {
  return envelopeGates().map((gate) => replayProposals(cases, gate, proposals));
}

/**
 * Parse both dumps and join them; the runner's single entry into this module.
 */
export function parseSwitchCases(termsText: string, perCaseText: string): readonly SwitchCase[] {
  return buildSwitchCases(parseTermsRecords(termsText), parsePerCaseRecords(perCaseText));
}
