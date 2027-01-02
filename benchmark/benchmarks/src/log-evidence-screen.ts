/**
 * The FSE'26 raw-log evidence screen.
 *
 * ## The question (`docs-repository:the pre-registration record)
 *
 * A previous revision read the FSE'26 raw corpus as a **logs-free prefix** (`readRawCasePrefix` cuts at the
 * `"logs"` key); the 565/566 screens read folded fingerprints; the 568/570 audits read the recorded
 * artifacts. The raw `logs` array — one entry per line with `timestamp`, `service`, `level` and
 * `message` — has never been screened on this panel. This module prices that surface offline at
 * ¥0.00: a fixed 19-literal grid over four hypotheses (error timing/count, warning timing/count,
 * volume shift, absence) and the 171 unordered two-literal conjunctions, scored with the shared
 * 565/566 row definitions and the 566/567 decision functions.
 *
 * Like the 567 screen, every raw `case.json` is parsed one file at a time by the runner so no
 * corpus-scale allocation is held live; the reader here receives the file's text and returns the
 * validated log entries plus the per-service 60-second window summary.
 *
 * @module benchmarks/log-evidence-screen
 */

import type { CandidateFingerprint } from '../../src/ai/agent/index.js';

import type { ReadbackCase } from './claim-verifier-readback.js';
import type { DiscriminatorRow } from './conjunction-discriminator.js';

/** The marker that starts the last key of every corpus case record. */
export const LOGS_MARKER = '"logs":';

/** Length of the pre and post windows around the injection, in milliseconds. */
export const LOG_WINDOW_MS = 60_000;

/** The levels treated as error-class in the screen. */
export const ERROR_CLASS_LEVELS: ReadonlySet<string> = new Set(['ERROR', 'FATAL', 'SEVERE']);

/** The lowercase mechanism words counted in post-window error and warning messages. */
export const LOG_MECHANISM_KEYWORDS: readonly string[] = [
  'refused',
  'timeout',
  'timed out',
  'exception',
  'unavailable',
  'no route',
  'unknown host',
  'reset',
  'broken pipe',
  'failed',
  'failure',
  'error',
];

/** One raw log line of a FSE'26 case. */
export interface LogEntry {
  readonly timestamp: number;
  readonly service: string;
  readonly level: string;
  readonly message: string;
}

/** The per-service summary over the symmetric 60-second pre/post windows. */
export interface LogFeatures {
  readonly hasLogs: boolean;
  readonly nPre: number;
  readonly nPost: number;
  readonly errPre: number;
  readonly errPost: number;
  readonly warnPre: number;
  readonly warnPost: number;
  readonly firstPost: number | null;
  readonly firstErr: number | null;
  readonly firstWarn: number | null;
  readonly keywordPost: number;
}

/** The features one case's candidate services carry after summarisation. */
export type CaseLogFeatures = ReadonlyMap<string, LogFeatures>;

/** One alternative candidate with its log features. */
export interface PreparedLogAlternative {
  readonly candidate: CandidateFingerprint;
  readonly features: LogFeatures;
}

/** One joined case prepared for the raw-log screen. */
export interface PreparedLogCase {
  readonly datapack: string;
  readonly head: CandidateFingerprint;
  readonly headFeatures: LogFeatures;
  readonly headAccepted: boolean;
  readonly accepted: ReadonlySet<string>;
  readonly alternatives: readonly PreparedLogAlternative[];
}

/** One literal of the pre-registered 19-literal grid. */
export type LogLiteral =
  | { readonly kind: 'error-present' }
  | { readonly kind: 'error-absent' }
  | { readonly kind: 'error-more' }
  | { readonly kind: 'error-2x-head' }
  | { readonly kind: 'error-earlier' }
  | { readonly kind: 'error-earlier-by'; readonly delta: 250 | 1000 }
  | { readonly kind: 'warn-more' }
  | { readonly kind: 'warn-earlier' }
  | { readonly kind: 'first-log-earlier' }
  | { readonly kind: 'post-lower' }
  | { readonly kind: 'post-more' }
  | { readonly kind: 'pre-lower' }
  | { readonly kind: 'rate-drop-2' }
  | { readonly kind: 'rate-rise-2' }
  | { readonly kind: 'keyword-present' }
  | { readonly kind: 'keyword-more' }
  | { readonly kind: 'silent-post' }
  | { readonly kind: 'absent' };

function requireLogEntry(value: unknown, index: number): LogEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`raw logs[${index}]: must be an object`);
  }
  const row = value as Record<string, unknown>;
  if (typeof row.timestamp !== 'number' || !Number.isFinite(row.timestamp)) {
    throw new Error(`raw logs[${index}].timestamp: must be a finite number`);
  }
  if (typeof row.service !== 'string' || row.service.length === 0) {
    throw new Error(`raw logs[${index}].service: must be a non-empty string`);
  }
  if (typeof row.level !== 'string' || row.level.length === 0) {
    throw new Error(`raw logs[${index}].level: must be a non-empty string`);
  }
  if (typeof row.message !== 'string') {
    throw new Error(`raw logs[${index}].message: must be a string`);
  }
  return {
    timestamp: row.timestamp,
    service: row.service,
    level: row.level,
    message: row.message,
  };
}

/**
 * Parse the `logs` array out of a complete raw case record.
 *
 * @param text - The case file's JSON text (its last key is `logs`).
 * @returns The validated log entries, in file order.
 */
export function parseLogsText(text: string): readonly LogEntry[] {
  const marker = text.lastIndexOf(LOGS_MARKER);
  if (marker < 0) throw new Error('raw logs: logs key not found');
  const rest = text.slice(marker + LOGS_MARKER.length).trimStart();
  const end = rest.lastIndexOf(']');
  if (!rest.startsWith('[') || end < 0) throw new Error('raw logs: logs value is not an array');
  let decoded: unknown;
  try {
    decoded = JSON.parse(rest.slice(0, end + 1));
  } catch {
    throw new Error('raw logs: invalid JSON');
  }
  return (decoded as readonly unknown[]).map((entry, index) => requireLogEntry(entry, index));
}

interface MutableFeatures {
  hasLogs: boolean;
  nPre: number;
  nPost: number;
  errPre: number;
  errPost: number;
  warnPre: number;
  warnPost: number;
  firstPost: number | null;
  firstErr: number | null;
  firstWarn: number | null;
  keywordPost: number;
}

function emptyFeatures(): MutableFeatures {
  return {
    hasLogs: false,
    nPre: 0,
    nPost: 0,
    errPre: 0,
    errPost: 0,
    warnPre: 0,
    warnPost: 0,
    firstPost: null,
    firstErr: null,
    firstWarn: null,
    keywordPost: 0,
  };
}

/**
 * Summarise one case's log entries for the candidate services over the fixed windows.
 *
 * @param entries - The case's validated log entries.
 * @param services - The services to summarise (the case's candidates).
 * @param injectTimeMs - The case's injection timestamp.
 * @returns One feature vector per requested service, in input service order.
 */
export function summariseCaseLogs(
  entries: readonly LogEntry[],
  services: readonly string[],
  injectTimeMs: number,
): CaseLogFeatures {
  const accumulators = new Map<string, MutableFeatures>();
  for (const service of services) accumulators.set(service, emptyFeatures());
  const preStart = injectTimeMs - LOG_WINDOW_MS;
  const postEnd = injectTimeMs + LOG_WINDOW_MS;
  for (const entry of entries) {
    const acc = accumulators.get(entry.service);
    if (acc === undefined) continue;
    const t = entry.timestamp;
    if (t < preStart) continue;
    if (t < injectTimeMs) {
      acc.hasLogs = true;
      acc.nPre += 1;
      if (ERROR_CLASS_LEVELS.has(entry.level)) acc.errPre += 1;
      else if (entry.level === 'WARN') acc.warnPre += 1;
      continue;
    }
    if (t > postEnd) continue;
    acc.hasLogs = true;
    acc.nPost += 1;
    const rel = t - injectTimeMs;
    if (acc.firstPost === null || rel < acc.firstPost) acc.firstPost = rel;
    const errorClass = ERROR_CLASS_LEVELS.has(entry.level);
    if (errorClass) {
      acc.errPost += 1;
      if (acc.firstErr === null || rel < acc.firstErr) acc.firstErr = rel;
    } else if (entry.level === 'WARN') {
      acc.warnPost += 1;
      if (acc.firstWarn === null || rel < acc.firstWarn) acc.firstWarn = rel;
    }
    if (errorClass || entry.level === 'WARN') {
      const message = entry.message.toLowerCase();
      if (LOG_MECHANISM_KEYWORDS.some((keyword) => message.includes(keyword))) {
        acc.keywordPost += 1;
      }
    }
  }
  const out = new Map<string, LogFeatures>();
  for (const [service, acc] of accumulators) out.set(service, acc);
  return out;
}

/**
 * Build the prepared screen cases from the joined readback panel and per-case features.
 *
 * @param cases - The joined readback cases (565/566/567 join).
 * @param featuresByDatapack - Per-case candidate features, keyed by datapack.
 * @returns The prepared cases in input order.
 */
export function prepareLogCases(
  cases: readonly ReadbackCase[],
  featuresByDatapack: ReadonlyMap<string, CaseLogFeatures>,
): readonly PreparedLogCase[] {
  return cases.map((one) => {
    const features = featuresByDatapack.get(one.datapack);
    if (features === undefined) {
      throw new Error(`log screen: missing log features for ${one.datapack}`);
    }
    const accepted = new Set(one.accepted);
    const head = one.candidates[0] as CandidateFingerprint;
    const headFeatures = features.get(head.service);
    if (headFeatures === undefined) {
      throw new Error(`log screen: missing features for head ${head.service}`);
    }
    const alternatives = one.candidates.slice(1).map((candidate) => {
      const altFeatures = features.get(candidate.service);
      if (altFeatures === undefined) {
        throw new Error(`log screen: missing features for candidate ${candidate.service}`);
      }
      return { candidate, features: altFeatures };
    });
    return {
      datapack: one.datapack,
      head,
      headFeatures,
      headAccepted: accepted.has(head.service),
      accepted,
      alternatives,
    };
  });
}

/** The fixed 19-literal grid in the pre-registered order. */
export function logLiteralGrid(): readonly LogLiteral[] {
  return [
    { kind: 'error-present' },
    { kind: 'error-absent' },
    { kind: 'error-more' },
    { kind: 'error-2x-head' },
    { kind: 'error-earlier' },
    { kind: 'error-earlier-by', delta: 250 },
    { kind: 'error-earlier-by', delta: 1000 },
    { kind: 'warn-more' },
    { kind: 'warn-earlier' },
    { kind: 'first-log-earlier' },
    { kind: 'post-lower' },
    { kind: 'post-more' },
    { kind: 'pre-lower' },
    { kind: 'rate-drop-2' },
    { kind: 'rate-rise-2' },
    { kind: 'keyword-present' },
    { kind: 'keyword-more' },
    { kind: 'silent-post' },
    { kind: 'absent' },
  ];
}

/** The pre-registered label of one literal. */
export function logLiteralLabel(spec: LogLiteral): string {
  switch (spec.kind) {
    case 'error-present':
      return 'error-present';
    case 'error-absent':
      return 'error-absent';
    case 'error-more':
      return 'error-more';
    case 'error-2x-head':
      return 'error-2x-head';
    case 'error-earlier':
      return 'error-earlier';
    case 'error-earlier-by':
      return `error-earlier-${spec.delta}`;
    case 'warn-more':
      return 'warn-more';
    case 'warn-earlier':
      return 'warn-earlier';
    case 'first-log-earlier':
      return 'first-log-earlier';
    case 'post-lower':
      return 'post-lower';
    case 'post-more':
      return 'post-more';
    case 'pre-lower':
      return 'pre-lower';
    case 'rate-drop-2':
      return 'rate-drop-2';
    case 'rate-rise-2':
      return 'rate-rise-2';
    case 'keyword-present':
      return 'keyword-present';
    case 'keyword-more':
      return 'keyword-more';
    case 'silent-post':
      return 'silent-post';
    case 'absent':
      return 'absent';
  }
}

function rateOf(features: LogFeatures): number {
  return (features.nPost + 1) / (features.nPre + 1);
}

function finitePair(x: number | null, y: number | null): boolean {
  return x !== null && y !== null;
}

/**
 * Evaluate one literal on the switch `head → alternative`.
 *
 * @param spec - The literal.
 * @param head - The head's features.
 * @param x - The alternative's features.
 * @returns Whether the literal holds.
 */
export function literalHolds(spec: LogLiteral, head: LogFeatures, x: LogFeatures): boolean {
  switch (spec.kind) {
    case 'error-present':
      return x.errPost > 0;
    case 'error-absent':
      return x.errPost === 0;
    case 'error-more':
      return x.errPost > head.errPost;
    case 'error-2x-head':
      return x.errPost > 0 && x.errPost >= 2 * head.errPost;
    case 'error-earlier':
      return (
        finitePair(x.firstErr, head.firstErr) && (x.firstErr as number) < (head.firstErr as number)
      );
    case 'error-earlier-by':
      return (
        finitePair(x.firstErr, head.firstErr) &&
        (x.firstErr as number) <= (head.firstErr as number) - spec.delta
      );
    case 'warn-more':
      return x.warnPost > head.warnPost;
    case 'warn-earlier':
      return (
        finitePair(x.firstWarn, head.firstWarn) &&
        (x.firstWarn as number) < (head.firstWarn as number)
      );
    case 'first-log-earlier':
      return (
        finitePair(x.firstPost, head.firstPost) &&
        (x.firstPost as number) < (head.firstPost as number)
      );
    case 'post-lower':
      return x.nPost < head.nPost;
    case 'post-more':
      return x.nPost > head.nPost;
    case 'pre-lower':
      return x.nPre < head.nPre;
    case 'rate-drop-2':
      return 2 * rateOf(x) <= rateOf(head);
    case 'rate-rise-2':
      return rateOf(x) >= 2 * rateOf(head);
    case 'keyword-present':
      return x.keywordPost > 0;
    case 'keyword-more':
      return x.keywordPost > head.keywordPost;
    case 'silent-post':
      return x.nPost === 0;
    case 'absent':
      return !x.hasLogs;
  }
}

function rowFor(
  prepared: readonly PreparedLogCase[],
  label: string,
  holds: (one: PreparedLogCase, alternative: PreparedLogAlternative) => boolean,
): DiscriminatorRow {
  let admitted = 0;
  let admittedHits = 0;
  let ceiling = 0;
  let repairs = 0;
  let breaks = 0;
  for (const one of prepared) {
    let fired = false;
    let landed = false;
    for (const alternative of one.alternatives) {
      if (!holds(one, alternative)) continue;
      fired = true;
      if (one.accepted.has(alternative.candidate.service)) landed = true;
    }
    if (!fired) continue;
    admitted += 1;
    if (one.headAccepted) admittedHits += 1;
    if (landed) ceiling += 1;
    if (!one.headAccepted && landed) repairs += 1;
    if (one.headAccepted && !landed) breaks += 1;
  }
  return {
    first: label,
    second: label,
    label,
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

/** Evaluate one literal as a diagnostic row. */
export function singleRow(
  prepared: readonly PreparedLogCase[],
  spec: LogLiteral,
): DiscriminatorRow {
  const label = logLiteralLabel(spec);
  return rowFor(prepared, label, (one, alternative) =>
    literalHolds(spec, one.headFeatures, alternative.features),
  );
}

/** Evaluate one conjunction `first && second` over the prepared panel. */
export function conjunctionRow(
  prepared: readonly PreparedLogCase[],
  first: LogLiteral,
  second: LogLiteral,
): DiscriminatorRow {
  const firstLabel = logLiteralLabel(first);
  const secondLabel = logLiteralLabel(second);
  return rowFor(prepared, `${firstLabel} && ${secondLabel}`, (one, alternative) => {
    return (
      literalHolds(first, one.headFeatures, alternative.features) &&
      literalHolds(second, one.headFeatures, alternative.features)
    );
  });
}

/**
 * Screen the panel with every unordered pair of distinct literals, in grid order.
 *
 * @param prepared - Prepared log cases.
 * @param literals - Literal grid; defaults to the 19 pre-registered literals.
 * @returns One row per conjunction (`n × (n − 1) / 2`).
 */
export function logScreen(
  prepared: readonly PreparedLogCase[],
  literals: readonly LogLiteral[] = logLiteralGrid(),
): readonly DiscriminatorRow[] {
  const labels = literals.map((literal) => logLiteralLabel(literal));
  const rows: DiscriminatorRow[] = [];
  for (let first = 0; first < literals.length; first += 1) {
    for (let second = first + 1; second < literals.length; second += 1) {
      rows.push(
        rowFor(
          prepared,
          `${labels[first] as string} && ${labels[second] as string}`,
          (one, alt) => {
            return (
              literalHolds(literals[first] as LogLiteral, one.headFeatures, alt.features) &&
              literalHolds(literals[second] as LogLiteral, one.headFeatures, alt.features)
            );
          },
        ),
      );
    }
  }
  return rows;
}
