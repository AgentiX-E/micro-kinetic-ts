/**
 * The base-order screen on FSE'26: the additive identity of the recorded candidate score, the
 * Pareto ledger of the 22 misses over the 25 recorded term names, the pairwise conflict certificate,
 * and the 24 pre-registered quiet-truth reorder arms.
 *
 * ## What the dump is
 *
 * The benchmark measure writes two artifacts on the 1 422-case panel:
 *
 * - a terms dump: per case the accepted answers and, for every candidate, the recorded `score`
 *   plus 25 `[name, weight | null, value | null]` triples. The candidates array is the published
 *   order — its first five entries are the per-case `ranked` array;
 * - a per-case artifact: `datapack`, `faultType`, `accepted[]`, `ranked[]`, `truthRank`.
 *
 * A term's **contribution** on a candidate is `weight × value` when both are non-null, else `0`; its
 * **value** is `value` under the same condition. This module is offline arithmetic over those two
 * files: no engine call, no model call, no network.
 *
 * ## The three parts of the pre-registered screen (`docs-repository:the pre-registration record)
 *
 * - **Part A — additive identity and Pareto ledger.** Every candidate's recorded score must equal
 *   the sum of its 25 recorded contributions within `ADDITIVITY_TOLERANCE`; any mismatch is a
 *   mismatch row, not a silent skip. For each miss (`ranked[0]` not accepted) the head is compared
 *   with the highest-scoring accepted witness on the recorded contributions: the witness is
 *   Pareto-dominated when it leads on no term at all — then no non-negative reweighting can lift it.
 * - **Part B — pairwise conflict certificate.** For each miss the difference vector of recorded
 *   **values** `truth − head` is built. A pair `(i, j)` is a certificate when a convex combination
 *   `λ d_i + (1 − λ) d_j` is `≤ 0` componentwise (within `CONFLICT_TOLERANCE`): no non-negative
 *   weight vector can put the truth ahead of the head on both cases at once.
 * - **Part C — the quiet-truth reorder arms.** Three families over the recorded (published) order:
 *   `quiet-band` (the quietest candidate inside the head's score band becomes head), `quiet-gate`
 *   (the same swap, gated by a minimum quietness gap) and `quiet-top` (the quietest of the recorded
 *   top five becomes head). "Quiet" is the recorded `selfAnomalyLog1p` contribution.
 *
 * @module benchmarks/base-order-screen
 */

import { hashId } from './agentic-sampling.js';

/** The 25 recorded term names, code-unit sorted. A triple outside this set is refused at parse. */
export const TERM_NAMES: readonly string[] = [
  'collision',
  'dualFamily',
  'emission',
  'failedEdge',
  'fanout',
  'faultFree',
  'filesystemRise',
  'ingressAbort',
  'labelPrior',
  'lat',
  'log',
  'logTransfer',
  'podState',
  'pool',
  'prism',
  'rise',
  'selfAnomalyLog1p',
  'selfTime',
  'source',
  'stability',
  'tau',
  'temporal',
  'topo',
  'trace',
  'victim',
];

/** One recorded term triple: `[name, weight | null, value | null]`. */
export type TermTriple = readonly [string, number | null, number | null];

/** One candidate as the terms dump records it. */
export interface RecordedCandidate {
  readonly id: string;
  readonly score: number;
  readonly terms: readonly TermTriple[];
}

/** One case as the terms dump records it (candidates in published order). */
export interface RecordedTermsCase {
  readonly datapack: string;
  readonly faultType: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly RecordedCandidate[];
}

/** One case as the per-case artifact records it. */
export interface RecordedPerCase {
  readonly datapack: string;
  readonly faultType: string;
  readonly accepted: readonly string[];
  readonly ranked: readonly string[];
  readonly truthRank: number;
}

/** The tolerance on the recorded-score identity `score = Σ weight × value`. */
export const ADDITIVITY_TOLERANCE = 1e-9;

/** The tolerance on term comparisons between two candidates. */
export const COMPARE_TOLERANCE = 1e-9;

/** The tolerance on the conflict certificate's componentwise non-positivity. */
export const CONFLICT_TOLERANCE = 1e-12;

/** A term name known to the dump contract. */
const KNOWN_TERMS = new Set(TERM_NAMES);

/** Require a plain object. */
function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Require a string. */
function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`${what} must be a string`);
  return value;
}

/** Require a finite number. */
function requireNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${what} must be a finite number`);
  }
  return value;
}

/** Require an array of strings. */
function requireStringArray(value: unknown, what: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${what} must be an array of strings`);
  }
  return value as readonly string[];
}

/** Parse one `[name, weight | null, value | null]` triple. */
function parseTriple(raw: unknown, what: string): TermTriple {
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new Error(`${what} must be a [name, weight, value] triple`);
  }
  const name = requireString(raw[0], `${what} name`);
  if (!KNOWN_TERMS.has(name)) throw new Error(`${what} has an unknown term name: ${name}`);
  const weight = raw[1] === null ? null : requireNumber(raw[1], `${what} weight`);
  const value = raw[2] === null ? null : requireNumber(raw[2], `${what} value`);
  return [name, weight, value];
}

/** Parse one recorded candidate. */
function parseTermCandidate(raw: unknown, what: string): RecordedCandidate {
  const row = requireRecord(raw, what);
  const id = requireString(row.id, `${what} id`);
  const score = requireNumber(row.score, `${what} score`);
  if (!Array.isArray(row.terms)) throw new Error(`${what} terms must be an array`);
  const terms = row.terms.map((item, index) => parseTriple(item, `${what} term ${index}`));
  return { id, score, terms };
}

/** Parse one line of a JSONL dump, refusing a malformed line by its line number. */
function parseLine(line: string, where: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new Error(`${where}: invalid JSON`);
  }
  return requireRecord(parsed, where);
}

/** Parse the terms dump: blank lines skipped, every record validated. */
export function parseTermsRecords(text: string): readonly RecordedTermsCase[] {
  const records: RecordedTermsCase[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (line === '') continue;
    const row = parseLine(line, `terms line ${index + 1}`);
    const datapack = requireString(row.datapack, 'datapack');
    const faultType = requireString(row.faultType, 'faultType');
    const accepted = requireStringArray(row.accepted, 'accepted');
    if (!Array.isArray(row.candidates)) throw new Error('candidates must be an array');
    const candidates = row.candidates.map((item, candidateIndex) =>
      parseTermCandidate(item, `${datapack} candidate ${candidateIndex}`),
    );
    records.push({ datapack, faultType, accepted, candidates });
  }
  return records;
}

/** Parse the per-case artifact: blank lines skipped, `ranked` must hold at least one entry. */
export function parsePerCaseRecords(text: string): readonly RecordedPerCase[] {
  const records: RecordedPerCase[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (line === '') continue;
    const row = parseLine(line, `per-case line ${index + 1}`);
    const datapack = requireString(row.datapack, 'datapack');
    const faultType = requireString(row.faultType, 'faultType');
    const accepted = requireStringArray(row.accepted, 'accepted');
    const ranked = requireStringArray(row.ranked, 'ranked');
    if (ranked.length === 0) throw new Error(`${datapack} has an empty ranked array`);
    const truthRank = requireNumber(row.truthRank, 'truthRank');
    records.push({ datapack, faultType, accepted, ranked, truthRank });
  }
  return records;
}

/** A candidate's contribution per term name: `weight × value`, `0` when either is null. */
export function termContributions(candidate: RecordedCandidate): Readonly<Record<string, number>> {
  const contributions: Record<string, number> = {};
  for (const name of TERM_NAMES) contributions[name] = 0;
  for (const [name, weight, value] of candidate.terms) {
    if (weight === null || value === null) continue;
    contributions[name] = contributions[name]! + weight * value;
  }
  return contributions;
}

/** A candidate's recorded value per term name: `value`, `0` when either is null. */
export function termValues(candidate: RecordedCandidate): Readonly<Record<string, number>> {
  const values: Record<string, number> = {};
  for (const name of TERM_NAMES) values[name] = 0;
  for (const [name, weight, value] of candidate.terms) {
    if (weight === null || value === null) continue;
    values[name] = value;
  }
  return values;
}

/** The sum of a candidate's non-null `weight × value` over all its triples. */
export function contributionTotal(candidate: RecordedCandidate): number {
  let total = 0;
  for (const [, weight, value] of candidate.terms) {
    if (weight === null || value === null) continue;
    total += weight * value;
  }
  return total;
}

/** The additive-identity check over a whole terms dump. */
export interface AdditivityReading {
  /** Candidates checked. */
  readonly candidates: number;
  /** `datapack/id` of every candidate whose score differs from its contribution sum. */
  readonly mismatches: readonly string[];
}

/**
 * Verify the additive identity on every candidate of every case.
 *
 * @param records - The parsed terms dump.
 * @returns The candidate count and the mismatched candidates (`datapack/id`), in dump order.
 */
export function verifyAdditivity(records: readonly RecordedTermsCase[]): AdditivityReading {
  let candidates = 0;
  const mismatches: string[] = [];
  for (const record of records) {
    for (const candidate of record.candidates) {
      candidates++;
      const total = contributionTotal(candidate);
      if (Math.abs(candidate.score - total) > ADDITIVITY_TOLERANCE) {
        mismatches.push(`${record.datapack}/${candidate.id}`);
      }
    }
  }
  return { candidates, mismatches };
}

/** Whether a published head is accepted. */
function isHit(one: RecordedPerCase): boolean {
  return one.accepted.includes(one.ranked[0]!);
}

/** The misses of a per-case artifact, in file order. */
export function findMisses(perCases: readonly RecordedPerCase[]): readonly RecordedPerCase[] {
  return perCases.filter((one) => !isHit(one));
}

/**
 * The highest-scoring accepted candidate among a record's candidates; ties break by id code-unit.
 *
 * @param record - The case's recorded candidates.
 * @param accepted - The accepted answers.
 * @returns The witness, or `undefined` when no accepted answer is among the candidates.
 */
export function witnessOf(
  record: RecordedTermsCase,
  accepted: readonly string[],
): RecordedCandidate | undefined {
  let witness: RecordedCandidate | undefined;
  for (const candidate of record.candidates) {
    if (!accepted.includes(candidate.id)) continue;
    if (
      witness === undefined ||
      candidate.score > witness.score ||
      (candidate.score === witness.score && candidate.id < witness.id)
    ) {
      witness = candidate;
    }
  }
  return witness;
}

/** The head-versus-witness comparison over the recorded contributions. */
export interface ParetoComparison {
  /** Terms on which the head's contribution exceeds the witness's. */
  readonly headLeads: readonly string[];
  /** Terms on which the witness's contribution exceeds the head's. */
  readonly truthLeads: readonly string[];
  /** Terms whose two contributions agree within `COMPARE_TOLERANCE`. */
  readonly ties: readonly string[];
}

/**
 * Compare a head with a witness on the 25 recorded term contributions, in `TERM_NAMES` order.
 *
 * @param head - The published head candidate.
 * @param witness - The accepted witness candidate.
 * @returns The three name lists; the witness is Pareto-dominated when `truthLeads` is empty.
 */
export function paretoComparison(
  head: RecordedCandidate,
  witness: RecordedCandidate,
): ParetoComparison {
  const headMap = termContributions(head);
  const truthMap = termContributions(witness);
  const headLeads: string[] = [];
  const truthLeads: string[] = [];
  const ties: string[] = [];
  for (const name of TERM_NAMES) {
    const difference = headMap[name]! - truthMap[name]!;
    if (difference > COMPARE_TOLERANCE) headLeads.push(name);
    else if (difference < -COMPARE_TOLERANCE) truthLeads.push(name);
    else ties.push(name);
  }
  return { headLeads, truthLeads, ties };
}

/** One row of the Pareto ledger. */
export interface ParetoRow {
  readonly datapack: string;
  readonly faultType: string;
  readonly head: string;
  readonly witness: string;
  readonly truthRank: number;
  readonly comparison: ParetoComparison;
}

/** The whole Pareto ledger: rows plus the channel census over all misses. */
export interface ParetoLedger {
  readonly misses: number;
  /** Witnesses that lead on no term (no non-negative reweighting can lift them). */
  readonly dominated: number;
  /** Witnesses that lead on at least one term. */
  readonly reachable: number;
  readonly rows: readonly ParetoRow[];
  /** Per term: how many misses' witness leads on it. */
  readonly channelTruthLeads: Readonly<Record<string, number>>;
  /** Per term: how many misses' head leads on it. */
  readonly channelHeadLeads: Readonly<Record<string, number>>;
}

/**
 * Build the Pareto ledger of every miss against its witness.
 *
 * @param records - The parsed terms dump.
 * @param perCases - The parsed per-case artifact.
 * @returns The rows and the per-channel counts; throws on a missing case, head or witness.
 */
export function paretoLedger(
  records: readonly RecordedTermsCase[],
  perCases: readonly RecordedPerCase[],
): ParetoLedger {
  const byDatapack = new Map(records.map((record) => [record.datapack, record]));
  const channelTruthLeads: Record<string, number> = {};
  const channelHeadLeads: Record<string, number> = {};
  for (const name of TERM_NAMES) {
    channelTruthLeads[name] = 0;
    channelHeadLeads[name] = 0;
  }
  const rows: ParetoRow[] = [];
  for (const perCase of perCases) {
    if (isHit(perCase)) continue;
    const record = byDatapack.get(perCase.datapack);
    if (record === undefined) throw new Error(`terms dump has no case ${perCase.datapack}`);
    const headId = perCase.ranked[0]!;
    const head = record.candidates.find((candidate) => candidate.id === headId);
    if (head === undefined) {
      throw new Error(`head ${headId} of ${perCase.datapack} is not among its candidates`);
    }
    const witness = witnessOf(record, perCase.accepted);
    if (witness === undefined) {
      throw new Error(`case ${perCase.datapack} has no accepted candidate`);
    }
    const comparison = paretoComparison(head, witness);
    for (const name of comparison.truthLeads) {
      channelTruthLeads[name] = channelTruthLeads[name]! + 1;
    }
    for (const name of comparison.headLeads) {
      channelHeadLeads[name] = channelHeadLeads[name]! + 1;
    }
    rows.push({
      datapack: perCase.datapack,
      faultType: perCase.faultType,
      head: head.id,
      witness: witness.id,
      truthRank: perCase.truthRank,
      comparison,
    });
  }
  const dominated = rows.filter((row) => row.comparison.truthLeads.length === 0).length;
  return {
    misses: rows.length,
    dominated,
    reachable: rows.length - dominated,
    rows,
    channelTruthLeads,
    channelHeadLeads,
  };
}

/** The value-difference vector `truth − head` over the 25 term names. */
export function differenceVector(
  witness: RecordedCandidate,
  head: RecordedCandidate,
): Readonly<Record<string, number>> {
  const truthValues = termValues(witness);
  const headValues = termValues(head);
  const difference: Record<string, number> = {};
  for (const name of TERM_NAMES) difference[name] = truthValues[name]! - headValues[name]!;
  return difference;
}

/** One difference row for the conflict search. */
export interface ConflictRow {
  readonly datapack: string;
  readonly difference: Readonly<Record<string, number>>;
}

/** One certified conflicting pair. */
export interface PairCertificate {
  /** Row index of the first case in the handed list. */
  readonly first: number;
  /** Row index of the second case. */
  readonly second: number;
  readonly datapackFirst: string;
  readonly datapackSecond: string;
  /** Lower bound of the feasible λ interval. */
  readonly lo: number;
  /** Upper bound of the feasible λ interval. */
  readonly hi: number;
  /** Midpoint of the interval, the reported certificate weight. */
  readonly lambda: number;
  /** The largest component of `λ d_first + (1 − λ) d_second` at the midpoint. */
  readonly residual: number;
}

/**
 * The largest component of `λ d_first + (1 − λ) d_second`.
 *
 * @param first - The first difference row.
 * @param second - The second difference row.
 * @param lambda - The convex weight on the first row.
 * @returns The maximum over `TERM_NAMES`; `≤ 0` (within `CONFLICT_TOLERANCE`) certifies the pair.
 */
export function conflictResidual(
  first: Readonly<Record<string, number>>,
  second: Readonly<Record<string, number>>,
  lambda: number,
): number {
  let residual = -Infinity;
  for (const name of TERM_NAMES) {
    const value = lambda * (first[name] ?? 0) + (1 - lambda) * (second[name] ?? 0);
    if (value > residual) residual = value;
  }
  return residual;
}

/**
 * The feasible λ interval of a pair, or `undefined` when no λ ∈ [0, 1] keeps the convex
 * combination non-positive on every term.
 *
 * @param first - The first difference row.
 * @param second - The second difference row.
 * @returns The interval `{ lo, hi }`, or `undefined`.
 */
function pairInterval(
  first: Readonly<Record<string, number>>,
  second: Readonly<Record<string, number>>,
): { readonly lo: number; readonly hi: number } | undefined {
  let lo = 0;
  let hi = 1;
  for (const name of TERM_NAMES) {
    const a = first[name] ?? 0;
    const b = second[name] ?? 0;
    const slope = a - b;
    const rhs = -b;
    if (slope === 0) {
      if (rhs < 0) return undefined;
      continue;
    }
    const bound = rhs / slope;
    if (slope > 0) hi = Math.min(hi, bound);
    else lo = Math.max(lo, bound);
    if (lo > hi) return undefined;
  }
  return { lo, hi };
}

/**
 * Enumerate every pair certificate over a list of difference rows, in first-index then second-index
 * order.
 *
 * @param rows - The difference rows (one per miss, in miss order).
 * @returns Every pair whose interval exists, with the midpoint certificate and its residual.
 */
export function enumeratePairCertificates(
  rows: readonly ConflictRow[],
): readonly PairCertificate[] {
  const certificates: PairCertificate[] = [];
  for (let first = 0; first < rows.length; first++) {
    for (let second = first + 1; second < rows.length; second++) {
      const rowA = rows[first]!;
      const rowB = rows[second]!;
      const interval = pairInterval(rowA.difference, rowB.difference);
      if (interval === undefined) continue;
      const lambda = (interval.lo + interval.hi) / 2;
      certificates.push({
        first,
        second,
        datapackFirst: rowA.datapack,
        datapackSecond: rowB.datapack,
        lo: interval.lo,
        hi: interval.hi,
        lambda,
        residual: conflictResidual(rowA.difference, rowB.difference, lambda),
      });
    }
  }
  return certificates;
}

// ---------------------------------------------------------------------------------------------
// Part C — the quiet-truth reorder arms
// ---------------------------------------------------------------------------------------------

/** The ε grid of the quiet-band family. */
export const QUIET_BAND_EPSILONS = [0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 1.0] as const;

/** The margin grid of the quiet-gate family. */
export const QUIET_GATE_MARGINS = [0.05, 0.1, 0.2, 0.35] as const;

/** The gap grid of the quiet-gate family. */
export const QUIET_GATE_GAPS = [0.05, 0.1, 0.25, 0.5] as const;

/** One pre-registered quiet reorder arm. */
export type QuietArm =
  | { readonly family: 'quiet-band'; readonly epsilon: number }
  | { readonly family: 'quiet-gate'; readonly margin: number; readonly gap: number }
  | { readonly family: 'quiet-top' };

/** One candidate as a quiet arm sees it: its id, its score and its recorded quietness. */
export interface ScreenCandidate {
  readonly id: string;
  readonly score: number;
  /** The recorded `selfAnomalyLog1p` contribution: smaller is quieter. */
  readonly quiet: number;
}

/** One case as a quiet arm sees it: accepted answers and candidates in published order. */
export interface ScreenCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly ScreenCandidate[];
}

/**
 * Project a recorded case onto what a quiet arm reads.
 *
 * @param record - The case's recorded candidates.
 * @param accepted - The accepted answers to judge the arm against.
 * @returns The screen case with `selfAnomalyLog1p` contributions precomputed.
 */
export function prepareScreenCase(
  record: RecordedTermsCase,
  accepted: readonly string[],
): ScreenCase {
  const candidates = record.candidates.map((candidate) => ({
    id: candidate.id,
    score: candidate.score,
    quiet: termContributions(candidate)['selfAnomalyLog1p']!,
  }));
  return { datapack: record.datapack, accepted, candidates };
}

/** Whether `candidate` beats `incumbent` as the quietest choice: quieter, then higher score, then id. */
function betterQuiet(candidate: ScreenCandidate, incumbent: ScreenCandidate): boolean {
  if (candidate.quiet !== incumbent.quiet) return candidate.quiet < incumbent.quiet;
  if (candidate.score !== incumbent.score) return candidate.score > incumbent.score;
  return candidate.id < incumbent.id;
}

/**
 * The candidate a quiet arm names as head.
 *
 * @param candidates - The case's candidates in published order.
 * @param arm - The arm.
 * @returns The chosen candidate's index; `0` when the published head keeps the position.
 */
function quietChoice(candidates: readonly ScreenCandidate[], arm: QuietArm): number {
  if (candidates.length === 0) return 0;
  const head = candidates[0]!;
  if (arm.family === 'quiet-top') {
    const limit = Math.min(5, candidates.length);
    let best = 0;
    for (let index = 1; index < limit; index++) {
      if (candidates[index]!.quiet < candidates[best]!.quiet) best = index;
    }
    return best;
  }
  const epsilon = arm.family === 'quiet-band' ? arm.epsilon : arm.margin;
  const limit = head.score - epsilon;
  let best = candidates[0]!;
  let bestIndex = 0;
  for (let index = 1; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    if (candidate.score < limit) continue;
    if (betterQuiet(candidate, best)) {
      best = candidate;
      bestIndex = index;
    }
  }
  if (arm.family === 'quiet-gate') {
    if (bestIndex === 0) return 0;
    if (head.quiet - best.quiet < arm.gap) return 0;
  }
  return bestIndex;
}

/**
 * Whether an arm moves the head of a case.
 *
 * @param one - The screen case.
 * @param arm - The arm.
 * @returns `true` when the arm names another candidate as head.
 */
export function quietArmActs(one: ScreenCase, arm: QuietArm): boolean {
  return quietChoice(one.candidates, arm) !== 0;
}

/**
 * The order an arm produces for a case: the chosen head, then the rest in recorded order.
 *
 * @param one - The screen case.
 * @param arm - The arm.
 * @returns The candidate ids, best first.
 */
export function quietOrder(one: ScreenCase, arm: QuietArm): readonly string[] {
  const order = one.candidates.map((candidate) => candidate.id);
  const chosen = quietChoice(one.candidates, arm);
  if (chosen === 0) return order;
  const picked = order[chosen]!;
  return [picked, ...order.filter((_, index) => index !== chosen)];
}

/** One arm's reading over the cases it was handed. */
export interface QuietReading {
  readonly cases: number;
  /** Cases with at least one candidate. */
  readonly scored: number;
  /** Cases where the arm moved the head. */
  readonly reach: number;
  readonly top1: number;
  readonly top3: number;
  readonly top5: number;
  /** Cases the arm fixed at Top@1 against the published order. */
  readonly gains: number;
  /** Cases the arm broke at Top@1 against the published order. */
  readonly losses: number;
  /** Cases whose head differs from the published head. */
  readonly moved: number;
}

/** One row of the quiet-arm grid. */
export interface QuietRow {
  readonly arm: QuietArm;
  readonly label: string;
  readonly reading: QuietReading;
}

/** Whether any of the first `k` services is an accepted answer. */
function hitWithin(order: readonly string[], accepted: readonly string[], k: number): boolean {
  return order.slice(0, k).some((service) => accepted.includes(service));
}

/**
 * The published-order reading of a case list.
 *
 * @param cases - The screen cases.
 * @returns The baseline counts.
 */
export function evaluatePublished(cases: readonly ScreenCase[]): QuietReading {
  let scored = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  for (const one of cases) {
    if (one.candidates.length === 0) continue;
    scored++;
    const order = one.candidates.map((candidate) => candidate.id);
    if (hitWithin(order, one.accepted, 1)) top1++;
    if (hitWithin(order, one.accepted, 3)) top3++;
    if (hitWithin(order, one.accepted, 5)) top5++;
  }
  return { cases: cases.length, scored, reach: 0, top1, top3, top5, gains: 0, losses: 0, moved: 0 };
}

/**
 * Run one quiet arm over a case list.
 *
 * @param cases - The screen cases.
 * @param arm - The arm.
 * @returns The counts; gains and losses are against the published order of the same cases.
 */
export function evaluateQuietArm(cases: readonly ScreenCase[], arm: QuietArm): QuietReading {
  let scored = 0;
  let reach = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  let gains = 0;
  let losses = 0;
  let moved = 0;
  for (const one of cases) {
    if (one.candidates.length === 0) continue;
    scored++;
    const published = one.candidates.map((candidate) => candidate.id);
    const armed = quietOrder(one, arm);
    if (quietArmActs(one, arm)) reach++;
    const baseHit = hitWithin(published, one.accepted, 1);
    const armedHit = hitWithin(armed, one.accepted, 1);
    if (armedHit) top1++;
    if (hitWithin(armed, one.accepted, 3)) top3++;
    if (hitWithin(armed, one.accepted, 5)) top5++;
    if (armedHit && !baseHit) gains++;
    if (!armedHit && baseHit) losses++;
    if (armed[0] !== published[0]) moved++;
  }
  return { cases: cases.length, scored, reach, top1, top3, top5, gains, losses, moved };
}

/** Every pre-registered quiet arm: 7 band, 16 gate then 1 top, in a fixed order. */
export function quietArms(): readonly QuietArm[] {
  const arms: QuietArm[] = [];
  for (const epsilon of QUIET_BAND_EPSILONS) arms.push({ family: 'quiet-band', epsilon });
  for (const margin of QUIET_GATE_MARGINS) {
    for (const gap of QUIET_GATE_GAPS) arms.push({ family: 'quiet-gate', margin, gap });
  }
  arms.push({ family: 'quiet-top' });
  return arms;
}

/** A stable label for a quiet arm. */
export function quietArmLabel(arm: QuietArm): string {
  if (arm.family === 'quiet-band') return `quiet-band:${arm.epsilon}`;
  if (arm.family === 'quiet-gate') return `quiet-gate:${arm.margin}:${arm.gap}`;
  return 'quiet-top';
}

/**
 * Run the whole 24-arm grid: the published baseline and one row per arm.
 *
 * @param cases - The screen cases.
 * @param arms - The arms to sweep.
 * @returns The baseline and rows in the arms' order.
 */
export function screenQuietGrid(
  cases: readonly ScreenCase[],
  arms: readonly QuietArm[] = quietArms(),
): { readonly baseline: QuietReading; readonly rows: readonly QuietRow[] } {
  const baseline = evaluatePublished(cases);
  const rows = arms.map((arm) => ({
    arm,
    label: quietArmLabel(arm),
    reading: evaluateQuietArm(cases, arm),
  }));
  return { baseline, rows };
}

/** The `hashId(datapack) % 2` half of a case. */
export function halfOf(datapack: string): 0 | 1 {
  return hashId(datapack) % 2 === 0 ? 0 : 1;
}

/**
 * Split a case list into its two `hashId(datapack) % 2` halves, preserving order.
 *
 * @param cases - The screen cases.
 * @returns The zero half and the one half.
 */
export function splitHalves(
  cases: readonly ScreenCase[],
): readonly [readonly ScreenCase[], readonly ScreenCase[]] {
  const zero: ScreenCase[] = [];
  const one: ScreenCase[] = [];
  for (const screenCase of cases) {
    if (halfOf(screenCase.datapack) === 0) zero.push(screenCase);
    else one.push(screenCase);
  }
  return [zero, one];
}
