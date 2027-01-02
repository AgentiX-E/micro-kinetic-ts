/**
 * Gated LLM head for OpenRCA ICLR'25 predictions.
 *
 * The deterministic engine is the control arm and costs zero tokens. This module adds an
 * opt-in second arm behind `--llm-head` that shows a bounded evidence package — the query
 * window, the closed reason vocabulary, and the strongest metric evidence of a handful of
 * candidate components — to an OpenAI-compatible chat endpoint, then verifies every field
 * the model returns before it can replace a deterministic field.
 *
 * A reply is never trusted as prose: reasons must be one of the corpus's published
 * vocabulary strings, components must name a case entity, and timestamps must parse back to
 * themselves and land inside the query window. Invalid or missing fields fall back to the
 * deterministic value, and the record keeps the raw reply plus the accepted/rejected field
 * counts so an arm's score can be audited without re-running the endpoint.
 *
 * Cost is bounded structurally: only tasks that ask for the reason field call the endpoint
 * in `reason` mode, the candidate and label lists are capped, and the client's response cap
 * stays small. The endpoint's reported token usage is accumulated verbatim.
 *
 * @module benchmarks/openrca-llm
 */

import type { ChatClient, ChatTurn } from './chat-completions.js';
import {
  formatOpenRcaDatetime,
  taskFields,
  type OpenRcaCase,
  type OpenRcaFailure,
  type OpenRcaSystem,
} from './openrca-model.js';
import { OPENRCA_ONSET_PROFILES, summarizeSeriesTotals } from './openrca-onset.js';
import {
  classifyBankMetric,
  classifyMarketMetric,
  classifyTelecomMetric,
  familyScoresForCase,
  isOpenRcaAnomalyNoiseLabel,
} from './openrca-reason.js';

/** Which optional LLM head runs for one producer invocation. */
export type OpenRcaLlmMode = 'off' | 'reason' | 'full';

/** Every accepted `--llm-head` value, in the order the CLI reports them. */
export const OPENRCA_LLM_MODES: readonly OpenRcaLlmMode[] = ['off', 'reason', 'full'];

/** Closed reason vocabularies published by the OpenRCA ICLR'25 query files. */
export const OPENRCA_REASON_VOCABULARY: Readonly<Record<OpenRcaSystem, readonly string[]>> = {
  Bank: [
    'high CPU usage',
    'high memory usage',
    'network latency',
    'network packet loss',
    'high disk I/O read usage',
    'high disk space usage',
    'high JVM CPU load',
    'JVM Out of Memory (OOM) Heap',
  ],
  Market: [
    'container CPU load',
    'container memory load',
    'container network packet retransmission',
    'container network packet corruption',
    'container network latency',
    'container packet loss',
    'container process termination',
    'container read I/O load',
    'container write I/O load',
    'node CPU load',
    'node CPU spike',
    'node memory consumption',
    'node disk read I/O consumption',
    'node disk write I/O consumption',
    'node disk space consumption',
  ],
  Telecom: ['CPU fault', 'network delay', 'network loss', 'db connection limit', 'db close'],
};

/** Default number of candidate components shown to the model. */
export const OPENRCA_LLM_MAX_CANDIDATES = 5;
/** Default number of metric labels shown per candidate component. */
export const OPENRCA_LLM_MAX_LABELS = 8;

/**
 * Minimum share of a component's non-noise family evidence a proposed reason must command
 * before it can replace the deterministic reason. At 0.5 the model can only override the
 * deterministic classifier when the failure's own component carries at least half of its
 * physical evidence in the proposed reason's semantic family; unsupported overrides (the
 * dominant failure mode of an unconstrained LLM arm) are rejected as evidence-free claims.
 */
export const OPENRCA_LLM_REASON_SUPPORT_GATE = 0.5;

/** Closed reason vocabulary -> semantic family code used by the support gate. */
const REASON_FAMILY: Readonly<Record<OpenRcaSystem, Readonly<Record<string, string>>>> = {
  Bank: {
    'high CPU usage': 'CPU',
    'high memory usage': 'MEM',
    'network latency': 'NET',
    'network packet loss': 'NET',
    'high disk I/O read usage': 'DISK_R',
    'high disk space usage': 'DISK_SPACE',
    'high JVM CPU load': 'JVM_CPU',
    'JVM Out of Memory (OOM) Heap': 'JVM_MEM',
  },
  Market: {
    'container CPU load': 'C_CPU',
    'container memory load': 'C_MEM',
    'container read I/O load': 'C_READ',
    'container write I/O load': 'C_WRITE',
    'container process termination': 'C_PROC',
    'container network packet retransmission': 'N_RETRANS',
    'container network packet corruption': 'N_ERR',
    'container network latency': 'LAT',
    'container packet loss': 'C_NETDROP',
    'node CPU load': 'N_CPU',
    'node CPU spike': 'N_CPU',
    'node memory consumption': 'N_MEM',
    'node disk read I/O consumption': 'N_READ',
    'node disk write I/O consumption': 'N_WRITE',
    'node disk space consumption': 'N_SPACE',
  },
  Telecom: {
    'CPU fault': 'CPU',
    'network delay': 'PING',
    'network loss': 'NET',
    'db connection limit': 'CONN',
    'db close': 'CONN',
  },
};

/** Per-row token and verification ledger. */
export interface OpenRcaLlmUsage {
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cacheHitTokens: number;
  readonly cacheMissTokens: number;
  readonly acceptedFields: number;
  readonly rejectedFields: number;
  readonly errors: number;
}

/** The empty ledger every `off` invocation returns. */
export const OPENRCA_LLM_ZERO_USAGE: OpenRcaLlmUsage = {
  calls: 0,
  promptTokens: 0,
  completionTokens: 0,
  cacheHitTokens: 0,
  cacheMissTokens: 0,
  acceptedFields: 0,
  rejectedFields: 0,
  errors: 0,
};

/** One row's audit record, written to the JSONL report when `--llm-report` is set. */
export interface OpenRcaLlmRowRecord {
  readonly rowId: number;
  readonly mode: Exclude<OpenRcaLlmMode, 'off'>;
  readonly raw: string | null;
  readonly error: string | null;
  readonly accepted: readonly string[];
  readonly rejected: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** Options controlling the LLM head. */
export interface OpenRcaLlmOptions {
  readonly mode: OpenRcaLlmMode;
  readonly maxCandidates?: number;
  readonly maxLabels?: number;
  /** Share threshold for accepting a proposed reason (see OPENRCA_LLM_REASON_SUPPORT_GATE). */
  readonly reasonSupportGate?: number;
}

/** The result of applying the head to one row. */
export interface OpenRcaLlmOutcome {
  readonly failures: readonly OpenRcaFailure[];
  readonly usage: OpenRcaLlmUsage;
  readonly record: OpenRcaLlmRowRecord | null;
  readonly called: boolean;
}

/** Add two ledgers (used by the runner to total across rows). */
export function mergeOpenRcaLlmUsage(
  left: OpenRcaLlmUsage,
  right: OpenRcaLlmUsage,
): OpenRcaLlmUsage {
  return {
    calls: left.calls + right.calls,
    promptTokens: left.promptTokens + right.promptTokens,
    completionTokens: left.completionTokens + right.completionTokens,
    cacheHitTokens: left.cacheHitTokens + right.cacheHitTokens,
    cacheMissTokens: left.cacheMissTokens + right.cacheMissTokens,
    acceptedFields: left.acceptedFields + right.acceptedFields,
    rejectedFields: left.rejectedFields + right.rejectedFields,
    errors: left.errors + right.errors,
  };
}

function candidateLimit(options: OpenRcaLlmOptions): number {
  return Math.max(1, options.maxCandidates ?? OPENRCA_LLM_MAX_CANDIDATES);
}

function labelLimit(options: OpenRcaLlmOptions): number {
  return Math.max(1, options.maxLabels ?? OPENRCA_LLM_MAX_LABELS);
}

function shortLabel(label: string): string {
  return label.length <= 72 ? label : `${label.slice(0, 69)}...`;
}

/** Format one entity's strongest metric labels by sustained-change total. */
function entityEvidence(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  entity: string,
  limit: number,
): string {
  const series = data.entities[entity];
  if (series === undefined || series.length === 0) return `${entity}: (no telemetry)`;
  const totals = summarizeSeriesTotals(
    series,
    data.queryStartMs,
    data.queryEndMs,
    OPENRCA_ONSET_PROFILES[system],
  );
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const labels = ranked
    .slice(0, limit)
    .map(([label, total]) => `${shortLabel(label)}=${total.toFixed(2)}`)
    .join('; ');
  return `${entity}: ${labels.length === 0 ? '(no sustained change)' : labels}`;
}

/**
 * Build the two-message prompt for one row.
 *
 * The prompt is deterministic for a fixed case and options, so a rerun with the same case
 * asks the same question and the token ledger can be compared across arms.
 */
export function buildOpenRcaLlmPrompt(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  failures: readonly OpenRcaFailure[],
  ordered: readonly string[],
  options: OpenRcaLlmOptions,
): ChatTurn {
  const fields = taskFields(data.taskIndex);
  const labels = labelLimit(options);
  const candidates = [
    ...new Set([...failures.map((failure) => failure.component), ...ordered]),
  ].slice(0, candidateLimit(options));
  const candidateLines = candidates
    .map((entity, index) => `${index + 1}. ${entityEvidence(system, data, entity, labels)}`)
    .join('\n');
  const slots = failures
    .map(
      (failure, index) =>
        `${index + 1}. component=${failure.component} onset=${formatOpenRcaDatetime(failure.timeMs)}`,
    )
    .join('\n');
  const families = [...familyScoresForCase(system, data).entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 8)
    .map(([family, total]) => `${family}=${total.toFixed(2)}`)
    .join(', ');
  const requested = [
    fields.time ? 'datetime' : null,
    fields.component ? 'component' : null,
    fields.reason ? 'reason' : null,
  ]
    .filter((value): value is string => value !== null)
    .join(', ');
  const vocabulary = JSON.stringify(OPENRCA_REASON_VOCABULARY[system]);
  const schema =
    options.mode === 'reason'
      ? '{"reasons":["<reason>", ...]} with exactly one vocabulary string per failure slot, in slot order'
      : '{"failures":[{"datetime":"YYYY-MM-DD HH:MM:SS","component":"<entity>","reason":"<reason>"}]} with exactly one object per failure slot, in slot order';
  const systemMessage =
    'You classify root causes for the OpenRCA benchmark. Answer with one JSON object and nothing else.';
  const user = [
    `system: ${system}`,
    `query window (UTC+08:00): ${formatOpenRcaDatetime(data.queryStartMs)} .. ${formatOpenRcaDatetime(data.queryEndMs)}`,
    `requested fields: ${requested}`,
    `declared failure count: ${data.failureCount}`,
    `closed reason vocabulary: ${vocabulary}`,
    'candidate components and their strongest sustained metric evidence:',
    candidateLines,
    `case semantic family totals: ${families.length === 0 ? '(none)' : families}`,
    'deterministic failure slots:',
    slots,
    `answer shape: ${schema}`,
    'rules: use only the exact vocabulary strings; name only a candidate component; keep every datetime inside the query window.',
  ].join('\n');
  return { system: systemMessage, user };
}

/**
 * Pull one JSON object out of a model reply, tolerating a Markdown fence around it.
 *
 * @returns The parsed object, or `null` when the reply carries no JSON object.
 */
export function extractOpenRcaLlmJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const body = fenced === null ? trimmed : fenced[1]!;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    // The slice starts at `{` and ends at `}`, so a successful parse is always one object.
    return JSON.parse(body.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Parse a strict `YYYY-MM-DD HH:MM:SS` UTC+08:00 timestamp inside `[minMs, maxMs]`. */
function parseDatetimeInWindow(text: unknown, minMs: number, maxMs: number): number | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(trimmed);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Date.UTC(year, month - 1, day, hour - 8, minute, second);
  // Reject calendar roll-over (e.g. 2021-02-31) by round-tripping the formatted wall clock.
  if (formatOpenRcaDatetime(ms) !== trimmed) return null;
  if (ms < minMs || ms > maxMs) return null;
  return ms;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVocabularyReason(system: OpenRcaSystem, value: unknown): value is string {
  return typeof value === 'string' && OPENRCA_REASON_VOCABULARY[system].includes(value);
}

/** Share of a component's non-noise family evidence that supports `reason`. */
function reasonSupport(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  component: string,
  reason: string,
): number {
  const series = data.entities[component];
  if (series === undefined || series.length === 0) return 0;
  const totals = summarizeSeriesTotals(
    series,
    data.queryStartMs,
    data.queryEndMs,
    OPENRCA_ONSET_PROFILES[system],
  );
  const classify =
    system === 'Market'
      ? classifyMarketMetric
      : system === 'Bank'
        ? classifyBankMetric
        : classifyTelecomMetric;
  const target = REASON_FAMILY[system][reason]!;
  let total = 0;
  let supported = 0;
  for (const [label, amount] of totals) {
    if (isOpenRcaAnomalyNoiseLabel(system, label)) continue;
    total += amount;
    if (classify(label) === target) supported += amount;
  }
  return total > 0 ? supported / total : 0;
}

/**
 * Decide whether a proposed reason may replace the deterministic one.
 *
 * The evidence gate measures metric-family support, not precision: a noisy host can show
 * >= 50 % CPU evidence while a higher-precision semantic signature (CPU-idle collapse,
 * FIN-WAIT accumulation, a gap in ICMP pings) names a different fault. Overriding a
 * deterministic family that already has telemetry support on the component therefore lets
 * the model erase correct signatures. A proposal must clear the support gate and either
 * stay inside the deterministic family, replace an evidence-free deterministic family, or
 * replace an unknown reason (which has no family to preserve).
 */
function allowReasonOverride(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  component: string,
  currentReason: string,
  proposedReason: unknown,
  gate: number,
): proposedReason is string {
  if (!isVocabularyReason(system, proposedReason)) return false;
  if (reasonSupport(system, data, component, proposedReason) < gate) return false;
  const families = REASON_FAMILY[system];
  const currentFamily = families[currentReason];
  if (currentFamily === undefined || currentFamily === families[proposedReason]) return true;
  return reasonSupport(system, data, component, currentReason) === 0;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Apply the gated LLM head to one row's deterministic failures.
 *
 * With `mode: 'off'` no prompt is built and the client is never called: the output is a
 * shallow copy of the deterministic failures with a zero ledger and `called: false`.
 * With `mode: 'reason'` the call is skipped for tasks that do not request a reason, so the
 * arm pays nothing on purely time/component questions.
 */
export async function applyOpenRcaLlmHead(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  failures: readonly OpenRcaFailure[],
  ordered: readonly string[],
  client: ChatClient,
  options: OpenRcaLlmOptions,
): Promise<OpenRcaLlmOutcome> {
  const result: OpenRcaFailure[] = failures.map((failure) => ({ ...failure }));
  if (options.mode === 'off') {
    return { failures: result, usage: OPENRCA_LLM_ZERO_USAGE, record: null, called: false };
  }
  const fields = taskFields(data.taskIndex);
  if (options.mode === 'reason' && !fields.reason) {
    return { failures: result, usage: OPENRCA_LLM_ZERO_USAGE, record: null, called: false };
  }
  const mode = options.mode;
  const prompt = buildOpenRcaLlmPrompt(system, data, failures, ordered, options);
  const accepted: string[] = [];
  const rejected: string[] = [];
  let acceptedFields = 0;
  let rejectedFields = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let cacheHitTokens = 0;
  let cacheMissTokens = 0;
  let raw: string | null = null;
  let errorReason: string | null = null;

  const makeRecord = (): OpenRcaLlmRowRecord => ({
    rowId: data.rowId,
    mode,
    raw,
    error: errorReason,
    accepted,
    rejected,
    promptTokens,
    completionTokens,
  });
  const ledger = (errors: number): OpenRcaLlmUsage => ({
    calls: 1,
    promptTokens,
    completionTokens,
    cacheHitTokens,
    cacheMissTokens,
    acceptedFields,
    rejectedFields,
    errors,
  });

  let text: string;
  try {
    const completion = await client.complete(prompt);
    raw = completion.text;
    promptTokens = completion.promptTokens;
    completionTokens = completion.completionTokens;
    cacheHitTokens = completion.cacheHitTokens;
    cacheMissTokens = completion.cacheMissTokens;
    text = completion.text;
  } catch (error) {
    errorReason = errorText(error);
    return { failures: result, usage: ledger(1), record: makeRecord(), called: true };
  }

  const parsed = extractOpenRcaLlmJson(text);
  if (parsed === null) {
    errorReason = 'reply is not a JSON object';
    return { failures: result, usage: ledger(1), record: makeRecord(), called: true };
  }

  const gate = options.reasonSupportGate ?? OPENRCA_LLM_REASON_SUPPORT_GATE;
  if (mode === 'reason') {
    const reasons = parsed['reasons'];
    if (!Array.isArray(reasons)) {
      errorReason = 'reply lacks a reasons array';
      return { failures: result, usage: ledger(1), record: makeRecord(), called: true };
    }
    for (let index = 0; index < result.length; index += 1) {
      const value = reasons[index];
      if (
        allowReasonOverride(
          system,
          data,
          result[index]!.component,
          result[index]!.reason,
          value,
          gate,
        )
      ) {
        result[index] = { ...result[index]!, reason: value };
        accepted.push('reason');
        acceptedFields += 1;
      } else {
        rejected.push('reason');
        rejectedFields += 1;
      }
    }
    return { failures: result, usage: ledger(0), record: makeRecord(), called: true };
  }

  const proposed = parsed['failures'];
  if (!Array.isArray(proposed) || proposed.length !== data.failureCount) {
    errorReason = 'reply failures array does not match the failure count';
    return { failures: result, usage: ledger(1), record: makeRecord(), called: true };
  }
  const entityNames = new Set(Object.keys(data.entities));
  for (let index = 0; index < result.length; index += 1) {
    const item = proposed[index];
    const current = result[index]!;
    if (!isPlainRecord(item)) {
      if (fields.time) {
        rejected.push('time');
        rejectedFields += 1;
      }
      if (fields.component) {
        rejected.push('component');
        rejectedFields += 1;
      }
      if (fields.reason) {
        rejected.push('reason');
        rejectedFields += 1;
      }
      continue;
    }
    let timeMs = current.timeMs;
    if (fields.time) {
      // Validate against the QUERY window, the same one the prompt tells the model to stay within.
      // Using the wider telemetry window admitted times the prompt explicitly forbade (e.g. 14:55 when
      // the query ends 14:53), letting a hallucinated onset overwrite the deterministic one. A previous revision.
      const parsedTime = parseDatetimeInWindow(
        item['datetime'],
        data.queryStartMs,
        data.queryEndMs,
      );
      if (parsedTime === null) {
        rejected.push('time');
        rejectedFields += 1;
      } else {
        timeMs = parsedTime;
        accepted.push('time');
        acceptedFields += 1;
      }
    }
    let component = current.component;
    if (fields.component) {
      const value = item['component'];
      if (typeof value === 'string' && entityNames.has(value)) {
        component = value;
        accepted.push('component');
        acceptedFields += 1;
      } else {
        rejected.push('component');
        rejectedFields += 1;
      }
    }
    let reason = current.reason;
    if (fields.reason) {
      const value = item['reason'];
      if (allowReasonOverride(system, data, component, current.reason, value, gate)) {
        reason = value;
        accepted.push('reason');
        acceptedFields += 1;
      } else {
        rejected.push('reason');
        rejectedFields += 1;
      }
    }
    result[index] = { timeMs, component, reason };
  }
  return { failures: result, usage: ledger(0), record: makeRecord(), called: true };
}
