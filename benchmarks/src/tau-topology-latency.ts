/**
 * Latency-scale census for the real topology configs — falsifies (or confirms) the premise behind the
 * τ-channel ablation's "benchmark" column.
 *
 * A previous revision ran the τ switch on a hand-built case with `p99Latency = 1` and reported that the benchmark
 * corpora never exercise the term, citing "benchmark topology builders emit p99Latency=1". That is only true
 * of ring-connect FALLBACK edges: the topology-matched edges carry the real per-edge p99Latency from the YAML
 * configs (10–100 ms), which is at or above the engine's real-scale threshold. This module classifies a
 * population of edge latencies at that same threshold, so the claim can be measured against the shipped
 * corpora rather than asserted from a synthetic proxy.
 *
 * The module is pure: it takes already-parsed latencies and performs no IO. Parsing the YAML is the caller's
 * job (a test or a runner), which keeps this measured module free of `readFileSync` — the traversal census
 * forbids file IO in a module under coverage.
 *
 * @module benchmarks/tau-topology-latency
 */

import { REAL_SCALE_THRESHOLD } from './tau-ablation-report.js';

export { REAL_SCALE_THRESHOLD };

/** The scale class of one edge latency, mirroring the engine's real-vs-normalised split. */
export type EdgeLatencyScale = 'real' | 'normalised';

/**
 * Classify one edge latency at the engine's threshold.
 *
 * A non-finite latency (NaN, ±Infinity) is normalised, not real: an undefined decay cannot be trusted to
 * exercise the propagation channel, so it is counted with the inert population rather than silently credited.
 */
export function classifyLatencyScale(p99Latency: number): EdgeLatencyScale {
  return Number.isFinite(p99Latency) && p99Latency >= REAL_SCALE_THRESHOLD ? 'real' : 'normalised';
}

/** Population summary of edge latency scales. */
export interface LatencyScaleSummary {
  readonly total: number;
  readonly realScale: number;
  readonly normalised: number;
  readonly minMs: number;
  readonly maxMs: number;
  /** Fraction of edges on the real scale; 0 for an empty population. */
  readonly realFraction: number;
}

/** Summarise a population of per-edge latencies. Pure; never mutates its input. */
export function summariseLatencyScales(latencies: readonly number[]): LatencyScaleSummary {
  let realScale = 0;
  let normalised = 0;
  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  for (const latency of latencies) {
    if (classifyLatencyScale(latency) === 'real') realScale += 1;
    else normalised += 1;
    if (latency < minMs) minMs = latency;
    if (latency > maxMs) maxMs = latency;
  }
  const total = latencies.length;
  return {
    total,
    realScale,
    normalised,
    minMs: total === 0 ? 0 : minMs,
    maxMs: total === 0 ? 0 : maxMs,
    realFraction: total === 0 ? 0 : realScale / total,
  };
}
