/**
 * The claim-verifier readback on FSE'26 recorded fingerprints: what the product's `verifyClaim`
 * admits on the recorded evidence, and whether any content claim family over that evidence can
 * clear the 564 break-even bar before a token is spent.
 *
 * ## The question (`docs-repository:the pre-registration record)
 *
 * A previous revision priced the switch arm by gate: the tightest break-even on the panel is 0.902439
 * (`margin-band:0.1`: 41 opened = 4 misses + 37 hits) and no gate is reachable at the 0.90
 * reference line. The proposed next lever was an abstain-first **content verifier**: a proposer
 * names a candidate and a claim quoting recorded evidence, the mechanical verifier admits the
 * claim only when every field of it is true against the recorded fingerprint. This module prices
 * that verifier offline over the recorded evidence dump — no model call, no embedding, no network.
 *
 * ## Part A: the verifier's own admission
 *
 * The product's `verifyClaim` is called verbatim on the **truthful claim lattice**: for every
 * case, every ordered pair `(r, k)` of distinct recorded candidates, every channel label in the
 * union of the two candidates' labels and every statistic in `{post, delta, onset}`, the claim
 * that quotes `r`'s own recorded value, band and rate. The census tallies what the verifier
 * admits and refuses by family, and how many cases admit a truthful switch claim `(head → slot)`.
 *
 * ## Part B: the 20 content claim families
 *
 * A switch `head → x` is admitted by a family when its predicate holds over the recorded
 * fingerprint of the two candidates (`verify-only`, `contrast`, `reverse-contrast`, four
 * `out-dominance`, four `info-dominance`, two `excursion-ratio`, `earlier-onset`, three
 * `info-floor`, three `out-floor`). For each family the readback reports the admitted population,
 * the ceiling (admitted cases whose admission set contains an accepted candidate), repairs,
 * breaks, the engine's own accuracy on the admitted population (the break-even bar) and the
 * ceiling precision. The pre-registered kill rule then decides whether any family clears the bar.
 *
 * @module benchmarks/claim-verifier-readback
 */

import {
  CLAIM_REJECTIONS,
  CLAIM_STATISTICS,
  verifyClaim,
  type CandidateFingerprint,
  type ChannelFingerprint,
  type ClaimRejection,
  type ClaimStatistic,
  type EliminationClaim,
} from '../../src/ai/agent/index.js';

import type { RecordedPerCase } from './base-order-screen.js';

/** The product's consultation gate discounts channels out of band in more than nine fault-free windows in ten. */
export const MAX_INFORMATIVE_RATE = 0.9;

/** The 564 reference line: best published LLM-agent end-to-end accuracy on RCABench (ThinkDepth.ai + Sonnet). */
export const REFERENCE_ACCURACY = 0.9;

/** The tightest 564 break-even precision over positive-ceiling gates (`margin-band:0.1`). */
export const MIN_BREAK_EVEN_564 = 0.902439;

/** The deltas of the two dominance family grids. */
export const DOMINANCE_DELTAS = [1, 2, 3, 4] as const;

/** The ratios of the excursion-ratio family grid. */
export const EXCURSION_RATIOS = [2, 4] as const;

/** The floors of the two floor family grids. */
export const FLOOR_STEPS = [6, 7, 8] as const;

/** The six census counters every fingerprint record carries. */
export const CENSUS_FIELDS = [
  'considered',
  'offered',
  'unmeasurable',
  'unprofiled',
  'shadowed',
  'capped',
] as const;

/** One parsed fingerprint record: the evidence a model would have been shown for this case. */
export interface FingerprintCase {
  readonly datapack: string;
  readonly faultType: string;
  readonly candidates: readonly CandidateFingerprint[];
}

/** One fingerprint joined to its per-case answer record. */
export interface ReadbackCase {
  readonly datapack: string;
  readonly faultType: string;
  readonly accepted: readonly string[];
  readonly ranked: readonly string[];
  readonly candidates: readonly CandidateFingerprint[];
}

/** The verdict tally of the truthful claim lattice (Part A). */
export interface LatticeCensus {
  /** Truthful claims constructed and verified. */
  readonly claims: number;
  /** Claims `verifyClaim` admitted. */
  readonly admitted: number;
  /** Claims `verifyClaim` refused. */
  readonly refused: number;
  /** Refusals by family; the values sum to {@link refused}. */
  readonly byReason: Readonly<Record<ClaimRejection, number>>;
  /** Per non-head slot (1..n−1): cases with at least one admitted truthful claim on `(head → slot)`. */
  readonly switchCasesBySlot: readonly number[];
  /** Cases with at least one admitted truthful claim on some `(head → slot)` pair. */
  readonly verifyCases: number;
}

/** The recorded per-candidate features the content families compare. */
export interface CandidateFeatures {
  readonly outOfBandLabels: readonly string[];
  readonly informativeLabels: readonly string[];
  readonly nout: number;
  readonly ninf: number;
  readonly excursion: number;
  readonly onsetMin: number | null;
}

/** One pre-registered content claim family. */
export type ClaimFamily =
  | { readonly family: 'verify-only' }
  | { readonly family: 'contrast' }
  | { readonly family: 'reverse-contrast' }
  | { readonly family: 'out-dominance'; readonly delta: number }
  | { readonly family: 'info-dominance'; readonly delta: number }
  | { readonly family: 'excursion-ratio'; readonly ratio: number }
  | { readonly family: 'earlier-onset' }
  | { readonly family: 'info-floor'; readonly floor: number }
  | { readonly family: 'out-floor'; readonly floor: number };

/** One family's reading over the panel (Part B). */
export interface FamilyRow {
  readonly family: ClaimFamily;
  readonly label: string;
  /** Cases with a non-empty admission set. */
  readonly admitted: number;
  /** Admitted cases whose head is accepted. */
  readonly admittedHits: number;
  /** Admitted cases whose head is not accepted. */
  readonly admittedMisses: number;
  /** Admitted cases whose admission set contains an accepted candidate. */
  readonly ceiling: number;
  /** Admitted misses with an accepted candidate in the admission set. */
  readonly repairs: number;
  /** Admitted hits with no accepted candidate in the admission set. */
  readonly breaks: number;
  /** `admittedHits / admitted`, or `null` when nothing is admitted. */
  readonly breakEvenPrecision: number | null;
  /** `ceiling / admitted`, or `null` when nothing is admitted. */
  readonly ceilingPrecision: number | null;
  /** `repairs − breaks`. */
  readonly ceilingNet: number;
}

/** What the 20 families add up to against the pre-registered kill rule. */
export interface ReadbackVerdict {
  /** The highest ceiling precision over families with an admitted case. */
  readonly bestCeilingPrecision: number | null;
  readonly bestCeilingFamily: string | null;
  /** The largest repair count over all families. */
  readonly maxRepairs: number;
  /** Families reachable at the 0.90 reference line. */
  readonly reachable: readonly string[];
  /** Families whose ceiling precision clears the 0.902439 bar. */
  readonly clearingBar: readonly string[];
  /** True when the pre-registered kill rule refuses the claim-verifier gate family. */
  readonly refused: boolean;
}

/** How many misses the recorded five-candidate array can even contain. */
export interface CoverageBound {
  readonly cases: number;
  readonly misses: number;
  /** Misses with at least one accepted candidate among the recorded candidates. */
  readonly missesInCandidates: number;
}

/** Require a plain object. */
function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Require a non-empty string. */
function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${what} must be a non-empty string`);
  }
  return value;
}

/** Require a finite number. */
function requireFinite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${what} must be a finite number`);
  }
  return value;
}

/** Require a non-negative integer. */
function requireCount(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${what} must be a non-negative integer`);
  }
  return value;
}

/** Parse one channel, refusing anything `verifyClaim` could not re-check. */
function parseChannel(raw: unknown, where: string): ChannelFingerprint {
  const record = requireObject(raw, `${where}: channel`);
  const label = requireString(record.label, `${where}: channel label`);
  const bandValue = record.band;
  if (!Array.isArray(bandValue) || bandValue.length !== 2) {
    throw new Error(`${where}: channel band is not a pair`);
  }
  const low = requireFinite(bandValue[0], `${where}: channel band[0]`);
  const high = requireFinite(bandValue[1], `${where}: channel band[1]`);
  if (low > high) throw new Error(`${where}: channel band has low > high`);
  const rate = requireFinite(record.rate, `${where}: channel rate`);
  if (rate < 0 || rate > 1) throw new Error(`${where}: channel rate is outside [0, 1]`);
  const pre = requireFinite(record.pre, `${where}: channel pre`);
  const post = requireFinite(record.post, `${where}: channel post`);
  const onsetValue = record.onset;
  let onset: number | undefined;
  if (onsetValue !== undefined && onsetValue !== null) {
    onset = requireFinite(onsetValue, `${where}: channel onset`);
  }
  return {
    label,
    pre,
    post,
    band: [low, high],
    rate,
    ...(onset === undefined ? {} : { onset }),
  };
}

/** Parse one candidate. */
function parseCandidate(raw: unknown, where: string): CandidateFingerprint {
  const record = requireObject(raw, `${where}: candidate`);
  const service = requireString(record.service, `${where}: candidate service`);
  const rank = requireCount(record.rank, `${where}: candidate rank`);
  const score = requireFinite(record.score, `${where}: candidate score`);
  const channelsValue = record.channels;
  if (!Array.isArray(channelsValue)) {
    throw new Error(`${where}: candidate channels is not an array`);
  }
  const channels = channelsValue.map((channel, index) =>
    parseChannel(channel, `${where}: channel ${index}`),
  );
  return { service, rank, score, channels };
}

/** Refuse a census object with a missing or malformed counter. */
function assertCensus(raw: unknown, where: string): void {
  const record = requireObject(raw, `${where}: census`);
  for (const field of CENSUS_FIELDS) {
    requireCount(record[field], `${where}: census ${field}`);
  }
}

/**
 * Parse the fingerprint dump: one JSON object per line, refusing any field the verifier or the
 * readback could not take at face value. An `onset` of `null` is read as absent.
 *
 * @param text - The raw JSONL text.
 * @returns The parsed records in file order.
 */
export function parseFingerprintRecords(text: string): readonly FingerprintCase[] {
  const records: FingerprintCase[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (line === '') continue;
    const where = `fingerprints line ${index + 1}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`${where}: invalid JSON`);
    }
    const row = requireObject(parsed, where);
    const datapack = requireString(row.datapack, `${where}: datapack`);
    const faultType = requireString(row.faultType, `${where}: faultType`);
    requireFinite(row.injectTimeMs, `${where}: injectTimeMs`);
    assertCensus(row.census, where);
    const candidatesValue = row.candidates;
    if (!Array.isArray(candidatesValue)) {
      throw new Error(`${where}: candidates is not an array`);
    }
    const candidates = candidatesValue.map((candidate, position) =>
      parseCandidate(candidate, `${where}: candidate ${position}`),
    );
    records.push({ datapack, faultType, candidates });
  }
  return records;
}

/**
 * Join fingerprints and the per-case answer records, refusing every broken link.
 *
 * @param fingerprints - Parsed fingerprint records.
 * @param perCases - Parsed per-case answer records.
 * @returns The joined cases in fingerprint order.
 */
export function joinReadbackCases(
  fingerprints: readonly FingerprintCase[],
  perCases: readonly RecordedPerCase[],
): readonly ReadbackCase[] {
  const perByDatapack = new Map<string, RecordedPerCase>();
  for (const record of perCases) {
    if (perByDatapack.has(record.datapack)) {
      throw new Error(`claim readback: duplicate per-case record: ${record.datapack}`);
    }
    perByDatapack.set(record.datapack, record);
  }
  const seen = new Set<string>();
  const cases: ReadbackCase[] = [];
  for (const fingerprint of fingerprints) {
    if (seen.has(fingerprint.datapack)) {
      throw new Error(`claim readback: duplicate fingerprint record: ${fingerprint.datapack}`);
    }
    seen.add(fingerprint.datapack);
    const perCase = perByDatapack.get(fingerprint.datapack);
    if (perCase === undefined) {
      throw new Error(`claim readback: missing per-case record: ${fingerprint.datapack}`);
    }
    if (fingerprint.candidates.length < 2) {
      throw new Error(`claim readback: fewer than two candidates: ${fingerprint.datapack}`);
    }
    for (let index = 0; index < fingerprint.candidates.length; index++) {
      if (fingerprint.candidates[index]!.rank !== index) {
        throw new Error(`claim readback: candidate ranks are not 0..n-1: ${fingerprint.datapack}`);
      }
    }
    if (fingerprint.candidates[0]!.service !== perCase.ranked[0]) {
      throw new Error(`claim readback: head is not ranked[0]: ${fingerprint.datapack}`);
    }
    cases.push({
      datapack: fingerprint.datapack,
      faultType: fingerprint.faultType,
      accepted: perCase.accepted,
      ranked: perCase.ranked,
      candidates: fingerprint.candidates,
    });
  }
  for (const datapack of perByDatapack.keys()) {
    if (!seen.has(datapack)) {
      throw new Error(`claim readback: missing fingerprint record: ${datapack}`);
    }
  }
  return cases;
}

/** Reads the statistic a claim is about; `undefined` when the channel does not carry it. */
export function statisticOf(
  channel: ChannelFingerprint,
  statistic: ClaimStatistic,
): number | undefined {
  if (statistic === 'post') return channel.post;
  if (statistic === 'delta') return channel.post - channel.pre;
  return channel.onset;
}

/**
 * Build the truthful claim for a label and statistic on a `(removed, kept)` pair.
 *
 * When the removed candidate does not carry the label, the claim carries `observed = NaN` and
 * `band = [0, 0]` and no rate; the product verifier refuses it at the channel check before any of
 * those fields is read.
 */
export function truthfulClaim(
  removed: CandidateFingerprint,
  kept: CandidateFingerprint,
  label: string,
  statistic: ClaimStatistic,
): EliminationClaim {
  const channel = removed.channels.find((candidateChannel) => candidateChannel.label === label);
  if (channel === undefined) {
    return {
      remove: removed.service,
      keep: kept.service,
      because: { channel: label, statistic, observed: Number.NaN, band: [0, 0] },
    };
  }
  const observed = statisticOf(channel, statistic);
  return {
    remove: removed.service,
    keep: kept.service,
    because: {
      channel: label,
      statistic,
      observed: observed ?? Number.NaN,
      band: [channel.band[0], channel.band[1]],
      rate: channel.rate,
    },
  };
}

/** A fresh all-zero refusal counter, one slot per declared refusal family. */
function emptyReasonCounts(): Record<ClaimRejection, number> {
  const counts = {} as Record<ClaimRejection, number>;
  for (const reason of CLAIM_REJECTIONS) counts[reason] = 0;
  return counts;
}

/**
 * Run the truthful claim lattice through the product's `verifyClaim` (Part A).
 *
 * @param cases - Joined cases.
 * @returns The census: total claims, admitted and refused counts by family, per-slot and total
 *   verify-admitted case counts.
 */
export function latticeCensus(cases: readonly ReadbackCase[]): LatticeCensus {
  const byReason = emptyReasonCounts();
  let claims = 0;
  let admitted = 0;
  let slots = 0;
  for (const one of cases) slots = Math.max(slots, one.candidates.length - 1);
  const switchCasesBySlot = Array.from({ length: slots }, () => 0);
  let verifyCases = 0;
  for (const one of cases) {
    const { candidates } = one;
    const slotAdmitted = Array.from({ length: candidates.length - 1 }, () => false);
    let caseAdmitted = false;
    for (let r = 0; r < candidates.length; r++) {
      for (let k = 0; k < candidates.length; k++) {
        if (r === k) continue;
        const removed = candidates[r]!;
        const kept = candidates[k]!;
        const labels = new Set<string>();
        for (const channel of removed.channels) labels.add(channel.label);
        for (const channel of kept.channels) labels.add(channel.label);
        for (const label of labels) {
          for (const statistic of CLAIM_STATISTICS) {
            const verdict = verifyClaim(truthfulClaim(removed, kept, label, statistic), candidates);
            claims += 1;
            if (verdict.ok) {
              admitted += 1;
              if (r === 0) {
                slotAdmitted[k - 1] = true;
                caseAdmitted = true;
              }
            } else {
              byReason[verdict.reason] = byReason[verdict.reason]! + 1;
            }
          }
        }
      }
    }
    for (let slot = 0; slot < slotAdmitted.length; slot++) {
      if (slotAdmitted[slot]) switchCasesBySlot[slot] = switchCasesBySlot[slot]! + 1;
    }
    if (caseAdmitted) verifyCases += 1;
  }
  return { claims, admitted, refused: claims - admitted, byReason, switchCasesBySlot, verifyCases };
}

/** Whether a channel's recorded `post` is strictly outside its fault-free band. */
export function outOfBand(channel: ChannelFingerprint): boolean {
  return channel.post < channel.band[0] || channel.post > channel.band[1];
}

/**
 * The channel's departure from its band in band widths: `raw / span`, or `raw` when the band is
 * degenerate (`hi === lo`). Zero inside the band.
 */
export function channelDeparture(channel: ChannelFingerprint): number {
  const low = channel.band[0];
  const high = channel.band[1];
  const raw = Math.max(0, channel.post - high, low - channel.post);
  const span = high - low;
  return span > 0 ? raw / span : raw;
}

/** The recorded features of one candidate. */
export function candidateFeatures(candidate: CandidateFingerprint): CandidateFeatures {
  const outOfBandLabels: string[] = [];
  const informativeLabels: string[] = [];
  let excursion = 0;
  let onsetMin: number | null = null;
  for (const channel of candidate.channels) {
    excursion += channelDeparture(channel);
    if (outOfBand(channel)) {
      outOfBandLabels.push(channel.label);
      if (channel.rate <= MAX_INFORMATIVE_RATE) informativeLabels.push(channel.label);
    }
    if (channel.onset !== undefined && (onsetMin === null || channel.onset < onsetMin)) {
      onsetMin = channel.onset;
    }
  }
  return {
    outOfBandLabels,
    informativeLabels,
    nout: outOfBandLabels.length,
    ninf: informativeLabels.length,
    excursion,
    onsetMin,
  };
}

/** The 20 pre-registered content claim families, in grid order. */
export function claimFamilies(): readonly ClaimFamily[] {
  return [
    { family: 'verify-only' },
    { family: 'contrast' },
    { family: 'reverse-contrast' },
    ...DOMINANCE_DELTAS.map((delta) => ({ family: 'out-dominance' as const, delta })),
    ...DOMINANCE_DELTAS.map((delta) => ({ family: 'info-dominance' as const, delta })),
    ...EXCURSION_RATIOS.map((ratio) => ({ family: 'excursion-ratio' as const, ratio })),
    { family: 'earlier-onset' },
    ...FLOOR_STEPS.map((floor) => ({ family: 'info-floor' as const, floor })),
    ...FLOOR_STEPS.map((floor) => ({ family: 'out-floor' as const, floor })),
  ];
}

/** The stable label of a family. */
export function familyLabel(family: ClaimFamily): string {
  switch (family.family) {
    case 'verify-only':
      return 'verify-only';
    case 'contrast':
      return 'contrast';
    case 'reverse-contrast':
      return 'reverse-contrast';
    case 'out-dominance':
      return `out-dominance:${family.delta}`;
    case 'info-dominance':
      return `info-dominance:${family.delta}`;
    case 'excursion-ratio':
      return `excursion-ratio:${family.ratio}`;
    case 'earlier-onset':
      return 'earlier-onset';
    case 'info-floor':
      return `info-floor:${family.floor}`;
    case 'out-floor':
      return `out-floor:${family.floor}`;
  }
}

/** The channels a head and a candidate both carry, as `[headChannel, candidateChannel]` pairs. */
function sharedChannels(
  head: CandidateFingerprint,
  candidate: CandidateFingerprint,
): readonly (readonly [ChannelFingerprint, ChannelFingerprint])[] {
  const byLabel = new Map<string, ChannelFingerprint>();
  for (const channel of candidate.channels) byLabel.set(channel.label, channel);
  const shared: (readonly [ChannelFingerprint, ChannelFingerprint])[] = [];
  for (const headChannel of head.channels) {
    const other = byLabel.get(headChannel.label);
    if (other !== undefined) shared.push([headChannel, other]);
  }
  return shared;
}

/** True when the product verifier admits a truthful claim on some shared label of `(head, candidate)`. */
function verifyOnlyAdmits(head: CandidateFingerprint, candidate: CandidateFingerprint): boolean {
  return sharedChannels(head, candidate).some(
    ([headChannel]) =>
      verifyClaim(truthfulClaim(head, candidate, headChannel.label, 'post'), [head, candidate]).ok,
  );
}

/** `null` counts as `+∞` for the earlier-onset comparison. */
function onsetValue(onsetMin: number | null): number {
  return onsetMin === null ? Number.POSITIVE_INFINITY : onsetMin;
}

/** The family predicate for one switch `head → candidate`. */
function familyHolds(
  head: CandidateFingerprint,
  headFeatures: CandidateFeatures,
  candidate: CandidateFingerprint,
  candidateFeaturesOf: CandidateFeatures,
  family: ClaimFamily,
): boolean {
  switch (family.family) {
    case 'verify-only':
      return verifyOnlyAdmits(head, candidate);
    case 'contrast':
      return sharedChannels(head, candidate).some(
        ([headChannel, candidateChannel]) => outOfBand(headChannel) && !outOfBand(candidateChannel),
      );
    case 'reverse-contrast':
      return sharedChannels(head, candidate).some(
        ([headChannel, candidateChannel]) => outOfBand(candidateChannel) && !outOfBand(headChannel),
      );
    case 'out-dominance':
      return candidateFeaturesOf.nout - headFeatures.nout >= family.delta;
    case 'info-dominance':
      return candidateFeaturesOf.ninf - headFeatures.ninf >= family.delta;
    case 'excursion-ratio':
      return (
        candidateFeaturesOf.excursion > 0 &&
        candidateFeaturesOf.excursion > family.ratio * headFeatures.excursion
      );
    case 'earlier-onset':
      return onsetValue(candidateFeaturesOf.onsetMin) < onsetValue(headFeatures.onsetMin);
    case 'info-floor':
      return (
        candidateFeaturesOf.ninf >= family.floor && candidateFeaturesOf.ninf > headFeatures.ninf
      );
    case 'out-floor':
      return (
        candidateFeaturesOf.nout >= family.floor && candidateFeaturesOf.nout > headFeatures.nout
      );
  }
}

/**
 * Whether a family admits the switch `head → candidate`.
 *
 * @param head - The engine head (rank 0).
 * @param candidate - A non-head candidate.
 * @param family - One pre-registered family.
 * @returns The family predicate.
 */
export function admitsSwitch(
  head: CandidateFingerprint,
  candidate: CandidateFingerprint,
  family: ClaimFamily,
): boolean {
  return familyHolds(
    head,
    candidateFeatures(head),
    candidate,
    candidateFeatures(candidate),
    family,
  );
}

/**
 * One family's reading over the joined panel (Part B).
 *
 * @param cases - Joined cases.
 * @param family - The family to score.
 * @returns Admitted counts, ceiling, repairs, breaks and both precisions.
 */
export function familyRow(cases: readonly ReadbackCase[], family: ClaimFamily): FamilyRow {
  let admitted = 0;
  let admittedHits = 0;
  let ceiling = 0;
  let repairs = 0;
  let breaks = 0;
  for (const one of cases) {
    const { candidates } = one;
    const head = candidates[0]!;
    const accepted = new Set(one.accepted);
    const headFeatures = candidateFeatures(head);
    const admission = candidates
      .slice(1)
      .filter((candidate) =>
        familyHolds(head, headFeatures, candidate, candidateFeatures(candidate), family),
      );
    if (admission.length === 0) continue;
    admitted += 1;
    const headAccepted = accepted.has(head.service);
    if (headAccepted) admittedHits += 1;
    const hasAccepted = admission.some((candidate) => accepted.has(candidate.service));
    if (hasAccepted) ceiling += 1;
    if (!headAccepted && hasAccepted) repairs += 1;
    if (headAccepted && !hasAccepted) breaks += 1;
  }
  return {
    family,
    label: familyLabel(family),
    admitted,
    admittedHits,
    admittedMisses: admitted - admittedHits,
    ceiling,
    repairs,
    breaks,
    breakEvenPrecision: admitted === 0 ? null : admittedHits / admitted,
    ceilingPrecision: admitted === 0 ? null : ceiling / admitted,
    ceilingNet: repairs - breaks,
  };
}

/**
 * Screen the panel with every family in the grid.
 *
 * @param cases - Joined cases.
 * @param families - Families to score; defaults to the 20 pre-registered ones.
 * @returns One row per family, in grid order.
 */
export function readbackScreen(
  cases: readonly ReadbackCase[],
  families: readonly ClaimFamily[] = claimFamilies(),
): readonly FamilyRow[] {
  return families.map((family) => familyRow(cases, family));
}

/** Whether a family is reachable at the reference line: `repairs ≥ 1` and break-even ≤ reference. */
export function isReachableAtReference(
  row: FamilyRow,
  reference: number = REFERENCE_ACCURACY,
): boolean {
  return row.breakEvenPrecision !== null && row.repairs >= 1 && row.breakEvenPrecision <= reference;
}

/** Whether a family clears the 564 bar: `repairs ≥ 1` and ceiling precision ≥ bar. */
export function clearsBar564(row: FamilyRow, bar: number = MIN_BREAK_EVEN_564): boolean {
  return row.ceilingPrecision !== null && row.repairs >= 1 && row.ceilingPrecision >= bar;
}

/**
 * Apply the pre-registered kill rule to the family rows.
 *
 * @param rows - The family rows.
 * @returns The best ceiling precision and family, the largest repair count, the reachable and
 *   bar-clearing lists, and `refused` when both lists are empty.
 */
export function readbackVerdict(rows: readonly FamilyRow[]): ReadbackVerdict {
  let best: FamilyRow | null = null;
  let maxRepairs = 0;
  const reachable: string[] = [];
  const clearingBar: string[] = [];
  for (const row of rows) {
    if (
      row.ceilingPrecision !== null &&
      (best === null || row.ceilingPrecision > best.ceilingPrecision!)
    ) {
      best = row;
    }
    if (row.repairs > maxRepairs) maxRepairs = row.repairs;
    if (isReachableAtReference(row)) reachable.push(row.label);
    if (clearsBar564(row)) clearingBar.push(row.label);
  }
  return {
    bestCeilingPrecision: best === null ? null : best.ceilingPrecision,
    bestCeilingFamily: best === null ? null : best.label,
    maxRepairs,
    reachable,
    clearingBar,
    refused: reachable.length === 0 && clearingBar.length === 0,
  };
}

/**
 * The recorded-posterior coverage bound: how many misses the recorded candidates could even repair.
 *
 * @param cases - Joined cases.
 * @returns Panel size, miss count and misses with an accepted candidate among the recorded ones.
 */
export function coverageBound(cases: readonly ReadbackCase[]): CoverageBound {
  let misses = 0;
  let missesInCandidates = 0;
  for (const one of cases) {
    const accepted = new Set(one.accepted);
    if (accepted.has(one.candidates[0]!.service)) continue;
    misses += 1;
    if (one.candidates.some((candidate) => accepted.has(candidate.service)))
      missesInCandidates += 1;
  }
  return { cases: cases.length, misses, missesInCandidates };
}
