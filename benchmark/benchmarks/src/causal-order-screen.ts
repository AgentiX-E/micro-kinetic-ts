/**
 * The causal-ordering screen over FSE'26 raw trace topology, edge latency and raw telemetry onset.
 *
 * ## The question (`docs-repository:the pre-registration record)
 *
 * previous revisions closed every decision axis expressible over the recorded fingerprints: the
 * uncertainty gates (0/16 reachable at 0.90), the truthful-claim gate and its 20 content families
 * (0/20; best ceiling precision 0.038251), and the two-literal conjunction grid over 57 recorded
 * literals (0/1 596 authorising; best 5.0 at two admitted cases). The 566 kill clause left exactly
 * one evidence surface unread: the raw corpus itself — the directed call graph (`traceEdges`), the
 * per-edge pre/post latency (`traceEdgeLatency`) and the raw metric series (`metrics`) from which
 * a service-level onset and departure can be recomputed without the engine's folded fingerprint.
 *
 * This module prices that surface offline at ¥0.00: a fixed 33-literal grid (topology, edge
 * latency, recorded onset, raw onset and raw departure, score and channel-count references), every
 * unordered pair of distinct literals as a conjunction (528 rows), the 565/566 row arithmetic, and
 * the 566 decision functions (`discriminatorVerdict`, `clearsBar`, `isSupported`, `authorisesArm`)
 * re-used verbatim so the bar, the support floor and the reachability reference cannot drift.
 *
 * The raw reader reads only the part before the `logs` key: every corpus `case.json` ends with
 * `"logs":[...]`, so the prefix is one JSON object and a file can be read a megabyte at a time until
 * the marker appears, instead of loading the 38 GB corpus whole. The corpus stores metric series in
 * two encodings — explicit `{timestamps, values}` and a regular `{start, step, values}` grid
 * (`timestamps[i] = start + i * step`) — and the parser normalises the grid to explicit timestamps
 * so that every series enters the features.
 *
 * @module benchmarks/causal-order-screen
 */

import { closeSync, openSync, readSync } from 'node:fs';

import type { CandidateFingerprint } from '../../src/ai/agent/index.js';

import { candidateFeatures, type ReadbackCase } from './claim-verifier-readback.js';
import type { DiscriminatorRow } from './conjunction-discriminator.js';

/** Bytes read from a raw `case.json` per syscall while looking for the `logs` key. */
export const RAW_CHUNK_BYTES = 1 << 20;

/** The largest prefix the reader will assemble before refusing a file that has no `logs` key. */
export const RAW_MAX_BYTES = 16 << 20;

/** The marker that starts the last key of every corpus case record. */
export const LOGS_MARKER = '"logs":';

/** A raw metric series: timestamps and values of equal length. */
export interface RawSeries {
  readonly timestamps: readonly number[];
  readonly values: readonly number[];
}

/** The raw case fields the screen reads from the logs-free prefix. */
export interface RawCase {
  readonly injectTimeMs: number;
  readonly edges: readonly (readonly [string, string])[];
  readonly edgeLatency: readonly (readonly [string, string, number, number])[];
  readonly metrics: Readonly<Record<string, readonly RawSeries[]>>;
}

/** The raw-telemetry features of one service over its kept series. */
export interface RawServiceFeatures {
  readonly nseries: number;
  readonly rawOnset: number | null;
  readonly rawNOnset: number;
  readonly rawMaxDep: number | null;
  readonly rawMaxRel: number | null;
}

/** The graph and edge-latency aggregates of one raw case. */
export interface TopologyFeatures {
  readonly adjacency: ReadonlyMap<string, ReadonlySet<string>>;
  readonly depth: ReadonlyMap<string, number>;
  readonly outMax: ReadonlyMap<string, number>;
  readonly inMax: ReadonlyMap<string, number>;
  readonly outDeg: ReadonlyMap<string, number>;
  readonly inDeg: ReadonlyMap<string, number>;
}

/** The per-candidate features the literal grid reads. */
export interface CausalFeatures {
  readonly fpOnset: number | null;
  readonly nout: number;
  readonly score: number;
  readonly rawOnset: number | null;
  readonly rawNOnset: number;
  readonly rawMaxRel: number;
  readonly nseries: number;
  readonly depth: number;
  readonly outdeg: number;
  readonly indeg: number;
  readonly outMax: number;
  readonly inMax: number;
}

/** One alternative candidate with its features and its relation to the head. */
export interface PreparedCausalAlternative {
  readonly candidate: CandidateFingerprint;
  readonly features: CausalFeatures;
  readonly ancestor: boolean;
  readonly descendant: boolean;
  readonly direct: boolean;
}

/** One joined case prepared for the causal-ordering screen. */
export interface PreparedCausalCase {
  readonly head: CandidateFingerprint;
  readonly headFeatures: CausalFeatures;
  readonly headAccepted: boolean;
  readonly accepted: ReadonlySet<string>;
  readonly alternatives: readonly PreparedCausalAlternative[];
}

/** One literal of the pre-registered 33-literal grid. */
export type CausalLiteral =
  | { readonly kind: 'ancestor' }
  | { readonly kind: 'descendant' }
  | { readonly kind: 'direct' }
  | { readonly kind: 'depth-less' }
  | { readonly kind: 'depth-greater' }
  | { readonly kind: 'outdeg-greater' }
  | { readonly kind: 'indeg-greater' }
  | { readonly kind: 'outlat-ge'; readonly r: 1.5 | 2 | 3 }
  | { readonly kind: 'inlat-ge'; readonly r: 1.5 | 2 | 3 }
  | { readonly kind: 'fp-onset-present' }
  | { readonly kind: 'fp-earlier' }
  | { readonly kind: 'fp-earlier-by'; readonly delta: 250 | 1000 }
  | { readonly kind: 'fp-onset-le'; readonly t: 1000 }
  | { readonly kind: 'head-fp-onset-ge'; readonly t: 1000 }
  | { readonly kind: 'raw-onset-present' }
  | { readonly kind: 'raw-earlier' }
  | { readonly kind: 'raw-earlier-by'; readonly delta: 250 | 1000 }
  | { readonly kind: 'raw-onset-le'; readonly t: 30000 }
  | { readonly kind: 'head-raw-onset-ge'; readonly t: 30000 }
  | { readonly kind: 'raw-rel-ge'; readonly t: 1 | 2 }
  | { readonly kind: 'raw-rel-ratio'; readonly r: 1.5 }
  | { readonly kind: 'raw-onset-frac-ge'; readonly t: 0.5 }
  | { readonly kind: 'score-ratio-ge'; readonly r: 0.5 | 0.8 }
  | { readonly kind: 'nout-greater' }
  | { readonly kind: 'head-score-le'; readonly t: 1 };

function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what}: must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireArray(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what}: must be an array`);
  return value;
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${what}: must be a non-empty string`);
  }
  return value;
}

function requireFinite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${what}: must be a finite number`);
  }
  return value;
}

function requireNumberArray(value: unknown, what: string): readonly number[] {
  return requireArray(value, what).map((entry, index) => requireFinite(entry, `${what}[${index}]`));
}

/**
 * Cut the text at its `logs` key and close the object, refusing an absent marker.
 *
 * @param text - The raw case JSON text (a prefix containing the `logs` key, or the whole file).
 * @returns The logs-free JSON object text.
 */
export function truncateBeforeLogs(text: string): string {
  const index = text.lastIndexOf(LOGS_MARKER);
  if (index < 0) throw new Error('raw case: logs key not found');
  const head = text.slice(0, index).replace(/[,\s]*$/, '');
  return `${head}}`;
}

/**
 * Read a raw `case.json` only up to and including its `logs` key, then strip the log array.
 *
 * @param path - Path to `case.json`.
 * @param chunkBytes - Bytes per read.
 * @param maxBytes - Refuse a prefix larger than this.
 * @returns The logs-free JSON object text.
 */
export function readRawCasePrefix(
  path: string,
  chunkBytes: number = RAW_CHUNK_BYTES,
  maxBytes: number = RAW_MAX_BYTES,
): string {
  const fd = openSync(path, 'r');
  try {
    let data = Buffer.alloc(0);
    while (data.indexOf(LOGS_MARKER) < 0) {
      if (data.length >= maxBytes) throw new Error('raw case: logs key not found within maxBytes');
      const chunk = Buffer.allocUnsafe(chunkBytes);
      const read = readSync(fd, chunk, 0, chunkBytes, null);
      if (read === 0) throw new Error('raw case: logs key not found');
      data = Buffer.concat([data, chunk.subarray(0, read)]);
    }
    return truncateBeforeLogs(data.toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

/**
 * Resolve a series' timestamps from either an explicit array or a `start` + `step` grid.
 *
 * The FSE'26 corpus stores some metrics as `{metric, start, step, values}`: the i-th value is
 * sampled at `start + i * step`. Both encodings are normalised to explicit timestamps here so
 * the feature code reads one shape.
 */
function seriesTimestamps(
  series: Record<string, unknown>,
  at: string,
  values: readonly number[],
): readonly number[] {
  if (series.timestamps !== undefined) {
    const timestamps = requireNumberArray(series.timestamps, `${at}.timestamps`);
    if (timestamps.length !== values.length) {
      throw new Error(`${at}: timestamps and values length mismatch`);
    }
    return timestamps;
  }
  if (series.start === undefined && series.step === undefined) {
    throw new Error(`${at}: series needs timestamps or start and step`);
  }
  if (series.start === undefined || series.step === undefined) {
    throw new Error(`${at}: start and step must appear together`);
  }
  const start = requireFinite(series.start, `${at}.start`);
  const step = requireFinite(series.step, `${at}.step`);
  if (step <= 0) throw new Error(`${at}.step: must be positive`);
  return values.map((_, index) => start + index * step);
}

/**
 * Parse the logs-free JSON prefix of one raw case record.
 *
 * @param text - The prefix (without the `logs` key).
 * @returns The validated raw case.
 */
export function parseRawCase(text: string): RawCase {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new Error('raw case: invalid JSON');
  }
  const root = requireObject(decoded, 'raw case');
  const injectTimeMs = requireFinite(root.injectTimeMs, 'raw case.injectTimeMs');
  const metricsRecord = requireObject(root.metrics, 'raw case.metrics');
  const metrics: Record<string, RawSeries[]> = {};
  for (const [service, value] of Object.entries(metricsRecord)) {
    const where = `raw case.metrics.${service}`;
    const list = requireArray(value, where);
    metrics[service] = list.map((entry, index) => {
      const at = `${where}[${index}]`;
      const series = requireObject(entry, at);
      const values = requireNumberArray(series.values, `${at}.values`);
      const timestamps = seriesTimestamps(series, at, values);
      return { timestamps, values };
    });
  }
  const edgeRows = requireArray(root.traceEdges, 'raw case.traceEdges');
  const edges = edgeRows.map((entry, index) => {
    const at = `raw case.traceEdges[${index}]`;
    const pair = requireArray(entry, at);
    if (pair.length !== 2) throw new Error(`${at}: must have two nodes`);
    return [requireString(pair[0], `${at}[0]`), requireString(pair[1], `${at}[1]`)] as const;
  });
  const latencyRows = requireArray(root.traceEdgeLatency, 'raw case.traceEdgeLatency');
  const edgeLatency = latencyRows.map((entry, index) => {
    const at = `raw case.traceEdgeLatency[${index}]`;
    const row = requireArray(entry, at);
    if (row.length !== 4) throw new Error(`${at}: must have four fields`);
    return [
      requireString(row[0], `${at}[0]`),
      requireString(row[1], `${at}[1]`),
      requireFinite(row[2], `${at}[2]`),
      requireFinite(row[3], `${at}[3]`),
    ] as const;
  });
  return { injectTimeMs, edges, edgeLatency, metrics };
}

/** The median of a non-empty array. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  }
  return sorted[mid] as number;
}

interface SeriesContribution {
  readonly dep: number;
  readonly rel: number;
  readonly onset: number | null;
}

/** The departure, relative change and onset of one raw series, or `null` when too short. */
function seriesContribution(series: RawSeries, injectTimeMs: number): SeriesContribution | null {
  const pre: number[] = [];
  const post: { readonly t: number; readonly v: number }[] = [];
  for (let index = 0; index < series.timestamps.length; index += 1) {
    const t = series.timestamps[index] as number;
    const v = series.values[index] as number;
    if (t < injectTimeMs) pre.push(v);
    else post.push({ t, v });
  }
  if (pre.length < 4 || post.length < 2) return null;
  const mu = median(pre);
  const mad = median(pre.map((v) => Math.abs(v - mu)));
  let scale = 1.4826 * mad;
  if (scale <= 0) {
    const mean = pre.reduce((sum, v) => sum + v, 0) / pre.length;
    scale = Math.sqrt(pre.reduce((sum, v) => sum + (v - mean) ** 2, 0) / pre.length);
    if (scale <= 0) scale = Math.max(0.02 * Math.abs(mu), 1e-9);
  }
  const mp = median(post.map((entry) => entry.v));
  const diff = Math.abs(mp - mu);
  const denom = Math.abs(mu) + 1e-9;
  const dep = diff / scale;
  const rel = diff / denom;
  let onset: number | null = null;
  let run = 0;
  for (const entry of post) {
    const step = Math.abs(entry.v - mu);
    if (step > 4 * scale && step / denom > 0.2) {
      run += 1;
      if (run >= 2) {
        onset = entry.t - injectTimeMs;
        break;
      }
    } else {
      run = 0;
    }
  }
  return { dep, rel, onset };
}

/**
 * Compute the raw-telemetry features of one service over its series.
 *
 * @param seriesList - The service's raw series.
 * @param injectTimeMs - The case's injection timestamp.
 * @returns The service aggregates (`null` extrema when no series was kept).
 */
export function rawServiceFeatures(
  seriesList: readonly RawSeries[],
  injectTimeMs: number,
): RawServiceFeatures {
  let nseries = 0;
  let rawOnset: number | null = null;
  let rawNOnset = 0;
  let rawMaxDep: number | null = null;
  let rawMaxRel: number | null = null;
  for (const series of seriesList) {
    const contribution = seriesContribution(series, injectTimeMs);
    if (contribution === null) continue;
    nseries += 1;
    rawMaxDep = rawMaxDep === null ? contribution.dep : Math.max(rawMaxDep, contribution.dep);
    rawMaxRel = rawMaxRel === null ? contribution.rel : Math.max(rawMaxRel, contribution.rel);
    if (contribution.onset !== null) {
      rawNOnset += 1;
      rawOnset = rawOnset === null ? contribution.onset : Math.min(rawOnset, contribution.onset);
    }
  }
  return { nseries, rawOnset, rawNOnset, rawMaxDep, rawMaxRel };
}

/**
 * Build the directed graph aggregates of one raw case.
 *
 * @param raw - A parsed raw case (edges and edge latencies are read).
 * @returns Adjacency, BFS depth from `loadgenerator`, degree and edge-ratio extrema maps.
 */
export function topologyOf(raw: Pick<RawCase, 'edges' | 'edgeLatency'>): TopologyFeatures {
  const adjacency = new Map<string, Set<string>>();
  const inbound = new Map<string, Set<string>>();
  for (const [source, target] of raw.edges) {
    let out = adjacency.get(source);
    if (out === undefined) {
      out = new Set();
      adjacency.set(source, out);
    }
    out.add(target);
    let into = inbound.get(target);
    if (into === undefined) {
      into = new Set();
      inbound.set(target, into);
    }
    into.add(source);
  }
  const depth = new Map<string, number>();
  const queue: string[] = ['loadgenerator'];
  depth.set('loadgenerator', 0);
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index] as string;
    const nextDepth = (depth.get(node) as number) + 1;
    for (const next of adjacency.get(node) ?? []) {
      if (!depth.has(next)) {
        depth.set(next, nextDepth);
        queue.push(next);
      }
    }
  }
  const outMax = new Map<string, number>();
  const inMax = new Map<string, number>();
  for (const [source, target, pre, post] of raw.edgeLatency) {
    if (pre <= 0) continue;
    const ratio = post / pre;
    const currentOut = outMax.get(source) ?? 0;
    if (ratio > currentOut) outMax.set(source, ratio);
    const currentIn = inMax.get(target) ?? 0;
    if (ratio > currentIn) inMax.set(target, ratio);
  }
  const outDeg = new Map<string, number>();
  for (const [node, targets] of adjacency) outDeg.set(node, targets.size);
  const inDeg = new Map<string, number>();
  for (const [node, sources] of inbound) inDeg.set(node, sources.size);
  return { adjacency, depth, outMax, inMax, outDeg, inDeg };
}

/** Whether `from` can reach `to` in at least one edge (`from === to` is false). */
export function reaches(topo: TopologyFeatures, from: string, to: string): boolean {
  if (from === to) return false;
  const seen = new Set<string>([from]);
  const queue: string[] = [from];
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index] as string;
    for (const next of topo.adjacency.get(node) ?? []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/** Minimum finite channel onset of a candidate, or `null` when it never left its band. */
function fpOnsetOf(candidate: CandidateFingerprint): number | null {
  let onset: number | null = null;
  for (const channel of candidate.channels) {
    if (channel.onset !== undefined && (onset === null || channel.onset < onset)) {
      onset = channel.onset;
    }
  }
  return onset;
}

function baseFeatures(
  candidate: CandidateFingerprint,
  raw: RawCase,
  topo: TopologyFeatures,
): CausalFeatures {
  const series = raw.metrics[candidate.service];
  if (series === undefined) {
    throw new Error(`causal screen: missing raw metrics for ${candidate.service}`);
  }
  const rawFeatures = rawServiceFeatures(series, raw.injectTimeMs);
  return {
    fpOnset: fpOnsetOf(candidate),
    nout: candidateFeatures(candidate).nout,
    score: candidate.score,
    rawOnset: rawFeatures.rawOnset,
    rawNOnset: rawFeatures.rawNOnset,
    rawMaxRel: rawFeatures.rawMaxRel ?? 0,
    nseries: rawFeatures.nseries,
    depth: topo.depth.get(candidate.service) ?? Number.POSITIVE_INFINITY,
    outdeg: topo.outDeg.get(candidate.service) ?? 0,
    indeg: topo.inDeg.get(candidate.service) ?? 0,
    outMax: topo.outMax.get(candidate.service) ?? 0,
    inMax: topo.inMax.get(candidate.service) ?? 0,
  };
}

/** Key for joining a case to its raw record. */
export function causalCaseKey(datapack: string, faultType: string): string {
  return `${datapack}\u0000${faultType}`;
}

/**
 * Join every readback case to its raw record and compute per-candidate features once.
 *
 * @param cases - Joined readback cases from 565.
 * @param rawByKey - Parsed raw cases keyed by {@link causalCaseKey}.
 * @returns The prepared cases in input order.
 */
export function prepareCausalCases(
  cases: readonly ReadbackCase[],
  rawByKey: ReadonlyMap<string, RawCase>,
): readonly PreparedCausalCase[] {
  return cases.map((one) => {
    const raw = rawByKey.get(causalCaseKey(one.datapack, one.faultType));
    if (raw === undefined) {
      throw new Error(`causal screen: missing raw case for ${one.datapack} / ${one.faultType}`);
    }
    const topo = topologyOf(raw);
    const head = one.candidates[0] as CandidateFingerprint;
    const headFeatures = baseFeatures(head, raw, topo);
    const accepted = new Set(one.accepted);
    const alternatives = one.candidates.slice(1).map((candidate) => ({
      candidate,
      features: baseFeatures(candidate, raw, topo),
      ancestor: reaches(topo, candidate.service, head.service),
      descendant: reaches(topo, head.service, candidate.service),
      direct:
        (topo.adjacency.get(candidate.service)?.has(head.service) ?? false) ||
        (topo.adjacency.get(head.service)?.has(candidate.service) ?? false),
    }));
    return {
      head,
      headFeatures,
      headAccepted: accepted.has(head.service),
      accepted,
      alternatives,
    };
  });
}

/** The 33-literal grid in the pre-registered order. */
export function causalLiteralGrid(): readonly CausalLiteral[] {
  return [
    { kind: 'ancestor' },
    { kind: 'descendant' },
    { kind: 'direct' },
    { kind: 'depth-less' },
    { kind: 'depth-greater' },
    { kind: 'outdeg-greater' },
    { kind: 'indeg-greater' },
    { kind: 'outlat-ge', r: 1.5 },
    { kind: 'outlat-ge', r: 2 },
    { kind: 'outlat-ge', r: 3 },
    { kind: 'inlat-ge', r: 1.5 },
    { kind: 'inlat-ge', r: 2 },
    { kind: 'inlat-ge', r: 3 },
    { kind: 'fp-onset-present' },
    { kind: 'fp-earlier' },
    { kind: 'fp-earlier-by', delta: 250 },
    { kind: 'fp-earlier-by', delta: 1000 },
    { kind: 'fp-onset-le', t: 1000 },
    { kind: 'head-fp-onset-ge', t: 1000 },
    { kind: 'raw-onset-present' },
    { kind: 'raw-earlier' },
    { kind: 'raw-earlier-by', delta: 250 },
    { kind: 'raw-earlier-by', delta: 1000 },
    { kind: 'raw-onset-le', t: 30000 },
    { kind: 'head-raw-onset-ge', t: 30000 },
    { kind: 'raw-rel-ge', t: 1 },
    { kind: 'raw-rel-ge', t: 2 },
    { kind: 'raw-rel-ratio', r: 1.5 },
    { kind: 'raw-onset-frac-ge', t: 0.5 },
    { kind: 'score-ratio-ge', r: 0.5 },
    { kind: 'score-ratio-ge', r: 0.8 },
    { kind: 'nout-greater' },
    { kind: 'head-score-le', t: 1 },
  ];
}

/** The pre-registered label of one literal. */
export function causalLiteralLabel(spec: CausalLiteral): string {
  switch (spec.kind) {
    case 'ancestor':
      return 'ancestor';
    case 'descendant':
      return 'descendant';
    case 'direct':
      return 'direct';
    case 'depth-less':
      return 'depth-less';
    case 'depth-greater':
      return 'depth-greater';
    case 'outdeg-greater':
      return 'outdeg-greater';
    case 'indeg-greater':
      return 'indeg-greater';
    case 'outlat-ge':
      return `outlat-${spec.r}`;
    case 'inlat-ge':
      return `inlat-${spec.r}`;
    case 'fp-onset-present':
      return 'fp-onset-present';
    case 'fp-earlier':
      return 'fp-earlier';
    case 'fp-earlier-by':
      return `fp-earlier-${spec.delta}`;
    case 'fp-onset-le':
      return `fp-onset-le-${spec.t}`;
    case 'head-fp-onset-ge':
      return `head-fp-onset-ge-${spec.t}`;
    case 'raw-onset-present':
      return 'raw-onset-present';
    case 'raw-earlier':
      return 'raw-earlier';
    case 'raw-earlier-by':
      return `raw-earlier-${spec.delta}`;
    case 'raw-onset-le':
      return `raw-onset-le-${spec.t}`;
    case 'head-raw-onset-ge':
      return `head-raw-onset-ge-${spec.t}`;
    case 'raw-rel-ge':
      return `raw-rel-ge-${spec.t}`;
    case 'raw-rel-ratio':
      return `raw-rel-${spec.r}x-head`;
    case 'raw-onset-frac-ge':
      return `raw-onset-frac-ge-${spec.t}`;
    case 'score-ratio-ge':
      return `score-ratio-ge-${spec.r}`;
    case 'nout-greater':
      return 'nout-greater';
    case 'head-score-le':
      return `head-score-le-${spec.t}`;
  }
}

/**
 * Evaluate one literal on the switch `head → alternative`.
 *
 * @param spec - The literal.
 * @param head - The head's features.
 * @param alternative - The alternative candidate and its features/relation.
 * @returns Whether the literal holds.
 */
export function literalHolds(
  spec: CausalLiteral,
  head: CausalFeatures,
  alternative: PreparedCausalAlternative,
): boolean {
  const x = alternative.features;
  switch (spec.kind) {
    case 'ancestor':
      return alternative.ancestor;
    case 'descendant':
      return alternative.descendant;
    case 'direct':
      return alternative.direct;
    case 'depth-less':
      return x.depth < head.depth;
    case 'depth-greater':
      return x.depth > head.depth;
    case 'outdeg-greater':
      return x.outdeg > head.outdeg;
    case 'indeg-greater':
      return x.indeg > head.indeg;
    case 'outlat-ge':
      return x.outMax >= spec.r * head.outMax && x.outMax > 1.2;
    case 'inlat-ge':
      return x.inMax >= spec.r * head.inMax && x.inMax > 1.2;
    case 'fp-onset-present':
      return x.fpOnset !== null;
    case 'fp-earlier':
      return x.fpOnset !== null && head.fpOnset !== null && x.fpOnset <= head.fpOnset;
    case 'fp-earlier-by':
      return x.fpOnset !== null && head.fpOnset !== null && x.fpOnset <= head.fpOnset - spec.delta;
    case 'fp-onset-le':
      return x.fpOnset !== null && x.fpOnset <= spec.t;
    case 'head-fp-onset-ge':
      return head.fpOnset !== null && head.fpOnset >= spec.t;
    case 'raw-onset-present':
      return x.rawOnset !== null;
    case 'raw-earlier':
      return x.rawOnset !== null && head.rawOnset !== null && x.rawOnset <= head.rawOnset;
    case 'raw-earlier-by':
      return (
        x.rawOnset !== null && head.rawOnset !== null && x.rawOnset <= head.rawOnset - spec.delta
      );
    case 'raw-onset-le':
      return x.rawOnset !== null && x.rawOnset <= spec.t;
    case 'head-raw-onset-ge':
      return head.rawOnset !== null && head.rawOnset >= spec.t;
    case 'raw-rel-ge':
      return x.rawMaxRel >= spec.t;
    case 'raw-rel-ratio':
      return x.rawMaxRel >= spec.r * head.rawMaxRel && x.rawMaxRel > 0.5;
    case 'raw-onset-frac-ge':
      return x.nseries > 0 && x.rawNOnset / x.nseries >= spec.t;
    case 'score-ratio-ge':
      return x.score >= spec.r * head.score;
    case 'nout-greater':
      return x.nout > head.nout;
    case 'head-score-le':
      return head.score <= spec.t;
  }
}

function rowFor(
  prepared: readonly PreparedCausalCase[],
  label: string,
  holds: (one: PreparedCausalCase, alternative: PreparedCausalAlternative) => boolean,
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
  prepared: readonly PreparedCausalCase[],
  spec: CausalLiteral,
): DiscriminatorRow {
  const label = causalLiteralLabel(spec);
  return rowFor(prepared, label, (one, alternative) =>
    literalHolds(spec, one.headFeatures, alternative),
  );
}

/** Evaluate one conjunction `first && second` over the prepared panel. */
export function conjunctionRow(
  prepared: readonly PreparedCausalCase[],
  first: CausalLiteral,
  second: CausalLiteral,
): DiscriminatorRow {
  const firstLabel = causalLiteralLabel(first);
  const secondLabel = causalLiteralLabel(second);
  return rowFor(prepared, `${firstLabel} && ${secondLabel}`, (one, alternative) => {
    return (
      literalHolds(first, one.headFeatures, alternative) &&
      literalHolds(second, one.headFeatures, alternative)
    );
  });
}

/**
 * Screen the panel with every unordered pair of distinct literals, in grid order.
 *
 * @param prepared - Prepared causal cases.
 * @param literals - Literal grid; defaults to the 33 pre-registered literals.
 * @returns One row per conjunction (`n × (n − 1) / 2`).
 */
export function causalScreen(
  prepared: readonly PreparedCausalCase[],
  literals: readonly CausalLiteral[] = causalLiteralGrid(),
): readonly DiscriminatorRow[] {
  const labels = literals.map((literal) => causalLiteralLabel(literal));
  const rows: DiscriminatorRow[] = [];
  for (let first = 0; first < literals.length; first += 1) {
    for (let second = first + 1; second < literals.length; second += 1) {
      rows.push(
        rowFor(
          prepared,
          `${labels[first] as string} && ${labels[second] as string}`,
          (one, alt) => {
            return (
              literalHolds(literals[first] as CausalLiteral, one.headFeatures, alt) &&
              literalHolds(literals[second] as CausalLiteral, one.headFeatures, alt)
            );
          },
        ),
      );
    }
  }
  return rows;
}
