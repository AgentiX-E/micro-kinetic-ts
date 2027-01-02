/**
 * Resource-channel corroboration — a callee's own resource footprint across the injection boundary.
 *
 * ## What the statistic is
 *
 * For every service and every RESOURCE channel (`cpu`, `mem`, `diskio`, `socket`), the table records the
 * post-injection median over the pre-injection median (`rise`) and the pre-injection noise-normalised
 * displacement (`z = (median(post) − median(pre)) / populationStdDev(pre)`). A service is *corroborated*
 * when at least one resource channel clears both floors, and the entry keeps the channel with the largest
 * `z`.
 *
 * ## Why a resource channel rather than a response channel
 *
 * `micro-kinetic-ts-docs/closed-axes-register.md` §487 counted the remaining misses: a caller's latency rises when its callee
 * loses packets, and the caller's loud response channel is what the ranking reads. The callee's own resource
 * footprint — the retransmission buffers, the memory a lossy interface holds — is a channel a client cannot
 * produce on the callee's behalf: a caller's latency is downstream of its callee, a callee's memory is not
 * downstream of its caller. The promotion rule in `pruning/pruner.ts` reads this table for a callee only
 * when the head carries no corroboration of its own.
 *
 * ## The refusals are part of the definition
 *
 * - Unplaceable boundary (not a positive finite number): the table is empty.
 * - Fewer than {@link DEFAULT_CHANNEL_RISE_MIN_SAMPLES} finite samples on a side, a non-positive baseline
 *   median or a zero baseline deviation: the channel is an ABSENCE, not a zero.
 * - A repeated label keeps its FIRST reading, so the map cannot depend on loader order.
 *
 * @module tree/causal/resource-corroboration
 */

import type { MetricMap, ServiceId, TimeSeries } from '../../core/index.js';
import { DEFAULT_CHANNEL_RISE_MIN_SAMPLES } from './channel-rises.js';

/**
 * The channels a corroboration may read — the service's own resource footprint.
 *
 * Response channels (`latency-50`, `latency-90`, …) are deliberately excluded: they are the channels a
 * caller's amplification inflates, and the rule exists to find evidence a caller cannot manufacture.
 */
export const RESOURCE_CORROBORATION_CHANNELS: readonly string[] = [
  'cpu',
  'mem',
  'diskio',
  'socket',
];

/**
 * The OpenTelemetry semantic-convention names of the same four resource levels — what a corpus calls a
 * channel when it carries OpenTelemetry telemetry instead of RCAEval's short labels.
 *
 * Every entry is a LEVEL: a gauge of how much of a resource the service holds right now. Cumulative
 * counters are deliberately absent because the statistic is a ratio of post- to pre-injection medians,
 * and on a monotone counter that ratio measures elapsed time rather than a rise.
 *
 * Two suggestive families are excluded by the same reasoning, not by omission:
 *
 * - `jvm.system.cpu.utilization` and `k8s.pod.{cpu,memory}.node.utilization` measure the NODE, not the
 *   service: a co-tenant can move them, which is exactly the evidence a corroboration must not read.
 * - `k8s.pod.network.*` and the `hubble_*_total` families are cumulative counters (the network family
 *   rises on every pod on a linear clock), so their median ratio is a clock rather than a rise.
 *
 * The vocabulary is closed: a name not listed here is not a resource channel, however suggestive its
 * text, so a corpus cannot widen the statistic by naming a metric `cpu.lookalike`.
 */
export const OTEL_RESOURCE_CHANNEL_NAMES: Readonly<Record<string, string>> = {
  // cpu — the pod's or container's own CPU level
  'container.cpu.usage': 'cpu',
  'k8s.pod.cpu.usage': 'cpu',
  'k8s.pod.cpu_limit_utilization': 'cpu',
  'jvm.cpu.recent_utilization': 'cpu',
  // mem — the pod's or container's own memory level
  'container.memory.usage': 'mem',
  'container.memory.working_set': 'mem',
  'container.memory.rss': 'mem',
  'k8s.pod.memory.usage': 'mem',
  'k8s.pod.memory.working_set': 'mem',
  'k8s.pod.memory.rss': 'mem',
  'k8s.pod.memory_limit_utilization': 'mem',
  'jvm.memory.used': 'mem',
  'jvm.memory.used_after_last_gc': 'mem',
  'jvm.buffer.memory.used': 'mem',
  // diskio — the pod's or container's own filesystem level
  'container.filesystem.usage': 'diskio',
  'k8s.pod.filesystem.usage': 'diskio',
  // socket — the client's own open-connection level
  'db.client.connections.usage': 'socket',
};

/**
 * The resource channel a metric label denotes.
 *
 * @param label - The metric label as the corpus carries it.
 * @returns The short channel name (`cpu`, `mem`, `diskio`, `socket`), or `undefined` when the label is
 *   neither a short channel name nor a name in {@link OTEL_RESOURCE_CHANNEL_NAMES}.
 */
export function resolveResourceChannel(label: string): string | undefined {
  if (RESOURCE_CORROBORATION_CHANNELS.includes(label)) return label;
  return OTEL_RESOURCE_CHANNEL_NAMES[label];
}

/** Smallest post/pre median ratio a resource channel must show to corroborate its service. */
export const DEFAULT_RESOURCE_RISE_FLOOR = 1.2;

/** Smallest noise-normalised displacement (`z`) a resource channel must show to corroborate its service. */
export const DEFAULT_RESOURCE_Z_FLOOR = 20;

/** One corroborating channel's readings. */
export interface ResourceCorroboration {
  readonly channel: string;
  readonly rise: number;
  readonly z: number;
}

/**
 * Whether the callee-promotion rule is armed.
 *
 * `off` is the shipped reading: the promotion reads the case's resource rises and reorders the head, so it is
 * an arm with a re-anchor of its own and stays off until its measurement clears the enrolment rule.
 */
export type CalleeResourcePromotion = 'off' | 'on';

/** The callee-promotion vocabulary, spelled once so a CLI parser and a dispatch cannot disagree. */
export const CALLEE_RESOURCE_PROMOTIONS: Readonly<Record<CalleeResourcePromotion, true>> = {
  off: true,
  on: true,
};

/** Whether a string names a callee-promotion policy the engine accepts. */
export function isCalleeResourcePromotion(value: string): value is CalleeResourcePromotion {
  return Object.hasOwn(CALLEE_RESOURCE_PROMOTIONS, value);
}

/** The shipped callee-promotion reading — {@link CalleeResourcePromotion}. */
export const DEFAULT_CALLEE_RESOURCE_PROMOTION: CalleeResourcePromotion = 'off';

/** `serviceId → strongest corroborating resource channel`, absent for services with none. */
export type ResourceCorroborationTable = ReadonlyMap<ServiceId, ResourceCorroboration>;

/** Median of a non-empty list of finite numbers. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Population standard deviation of a non-empty list of finite numbers. */
function populationStdDev(values: readonly number[], mean: number): number {
  let squares = 0;
  for (const value of values) squares += (value - mean) ** 2;
  return Math.sqrt(squares / values.length);
}

/**
 * One channel's noise-normalised rise across the injection boundary.
 *
 * @param series - The channel's timestamps and values (aligned, as `TimeSeries` guarantees).
 * @param injectTimeMs - The case's injection anchor; samples strictly before it are the pre side.
 * @param minSamples - The fewest finite samples either side needs before the channel is measured.
 * @returns The rise and its `z`, or `undefined` where the channel cannot be read.
 */
export function channelResourceRise(
  series: Pick<TimeSeries, 'timestamps' | 'values'>,
  injectTimeMs: number,
  minSamples: number = DEFAULT_CHANNEL_RISE_MIN_SAMPLES,
): { readonly rise: number; readonly z: number } | undefined {
  if (!Number.isFinite(injectTimeMs) || injectTimeMs <= 0) return undefined;
  const n = Math.min(series.timestamps.length, series.values.length);
  const pre: number[] = [];
  const post: number[] = [];
  for (let i = 0; i < n; i++) {
    const value = series.values[i]!;
    if (!Number.isFinite(value)) continue;
    (series.timestamps[i]! < injectTimeMs ? pre : post).push(value);
  }
  if (pre.length < minSamples || post.length < minSamples) return undefined;
  const before = median(pre);
  if (!(before > 0)) return undefined;
  const after = median(post);
  const rise = after / before;
  if (!Number.isFinite(rise)) return undefined;
  const sd = populationStdDev(pre, before);
  if (!(sd > 0)) return undefined;
  const z = (after - before) / sd;
  if (!Number.isFinite(z)) return undefined;
  return { rise, z };
}

/**
 * Which services carry a corroborating resource channel.
 *
 * A series is read when its label resolves to a channel through {@link resolveResourceChannel}: a short
 * channel name (`cpu`, `mem`, `diskio`, `socket`) or an OpenTelemetry level name from
 * {@link OTEL_RESOURCE_CHANNEL_NAMES}. The reported `channel` is always the short channel name.
 *
 * @param metrics - The case's telemetry, keyed by service id.
 * @param injectTimeMs - The case's injection anchor.
 * @param riseFloor - The smallest median ratio that corroborates.
 * @param zFloor - The smallest `z` that corroborates.
 * @param minSamples - The fewest finite samples either side needs before a channel is measured.
 * @returns `serviceId →` its strongest corroborating channel. Services with none are absent, and the table
 *   is empty when the boundary cannot be placed.
 */
export function computeResourceCorroboration(
  metrics: MetricMap,
  injectTimeMs: number,
  riseFloor: number = DEFAULT_RESOURCE_RISE_FLOOR,
  zFloor: number = DEFAULT_RESOURCE_Z_FLOOR,
  minSamples: number = DEFAULT_CHANNEL_RISE_MIN_SAMPLES,
): ResourceCorroborationTable {
  const table = new Map<ServiceId, ResourceCorroboration>();
  if (!Number.isFinite(injectTimeMs) || injectTimeMs <= 0) return table;
  for (const [serviceId, series] of metrics) {
    const seen = new Set<string>();
    let best: ResourceCorroboration | undefined;
    for (const metric of series) {
      const label = resolveResourceChannel(metric.label);
      if (label === undefined) continue;
      // First writer wins, so a corpus that repeats a label (or carries both a short name and an OTel
      // name of the same channel) cannot make the map depend on a later copy.
      if (seen.has(label)) continue;
      seen.add(label);
      const reading = channelResourceRise(metric, injectTimeMs, minSamples);
      if (reading === undefined) continue;
      if (reading.rise < riseFloor || reading.z < zFloor) continue;
      if (best === undefined || reading.z > best.z) {
        best = { channel: label, rise: reading.rise, z: reading.z };
      }
    }
    if (best !== undefined) table.set(serviceId, best);
  }
  return table;
}

/**
 * Promote a corroborated callee ahead of an uncorroborated head.
 *
 * The rule reads only the reported order, the head's outgoing edges and the corroboration table:
 *
 * 1. An empty order, or a head that is itself corroborated, is returned unchanged.
 * 2. Among the head's callees (outgoing edges) that are scored candidates AND corroborated, the highest
 *    ranked one takes position 1; every other candidate keeps its relative order.
 * 3. No corroborated callee scored in the order: the order is returned unchanged.
 *
 * @param order - The reported ranking, best first.
 * @param calleesOf - The head's outgoing callee ids.
 * @param table - Which services carry a corroborating resource channel.
 * @returns A new array; the input is never mutated.
 */
export function promoteCorroboratedCallee<T extends { readonly serviceId: ServiceId }>(
  order: readonly T[],
  calleesOf: (id: ServiceId) => readonly ServiceId[],
  table: ResourceCorroborationTable,
): T[] {
  if (order.length === 0 || table.size === 0) return [...order];
  const head = order[0]!;
  if (table.has(head.serviceId)) return [...order];
  const callees = new Set(calleesOf(head.serviceId));
  let at = -1;
  for (let i = 1; i < order.length; i++) {
    const id = order[i]!.serviceId;
    if (callees.has(id) && table.has(id)) {
      at = i;
      break;
    }
  }
  if (at < 0) return [...order];
  return [order[at]!, ...order.slice(0, at), ...order.slice(at + 1)];
}
