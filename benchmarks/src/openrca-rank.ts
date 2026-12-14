/**
 * Turn an engine ranking and a converted OpenRCA case into failure tuples.
 *
 * The engine ranks components; OpenRCA's scorer expects `(datetime, component, reason)`
 * tuples in chronological order. This module owns the two translations that sit between
 * them: detecting the onset timestamp from the winning component's own series, and mapping
 * the engine's fault category to the corpus reason vocabulary. Both are pure functions so
 * the producer's choices can be asserted without re-running the engine.
 *
 * @module benchmarks/openrca-rank
 */

import type { OpenRcaCase, OpenRcaFailure, OpenRcaSeries, OpenRcaSystem } from './openrca-model.js';
import { mapOpenRcaReason } from './openrca-model.js';
import { detectOnsetFromSeries, fallbackQueryMidpointMs } from './openrca-onset.js';

/** The minimal ranking shape the assembler reads (a structural subset of RootCauseResult). */
export interface OpenRcaRankedCause {
  readonly serviceId: string;
  readonly faultType?: { readonly category?: string };
}

/**
 * Pick the onset timestamp of one component within the query window.
 *
 * Returns the first minute where any of the component's series deviates from its pre-query
 * baseline by more than three robust standard deviations. When no series crosses that bar
 * the query's midpoint is used, which is the least-assuming point inside the declared range.
 */
export function detectComponentOnset(
  series: readonly OpenRcaSeries[],
  queryStartMs: number,
  queryEndMs: number,
): number {
  return (
    detectOnsetFromSeries(series, queryStartMs, queryEndMs) ??
    fallbackQueryMidpointMs(queryStartMs, queryEndMs)
  );
}

/**
 * Assemble the query's predicted failure tuples from the engine ranking.
 *
 * The number of tuples always equals the query's declared failure count: the scorer's
 * object count is part of the protocol and a short list scores zero even when its entries
 * are right. Candidates are the ranked components in rank order; if the ranking is short
 * (an empty graph or a small node set) the remaining slots fall back to the first entity
 * name or `unknown`, never to a dropped tuple.
 */
export function selectOpenRcaFailures(
  system: OpenRcaSystem,
  data: OpenRcaCase,
  ranking: readonly OpenRcaRankedCause[],
): OpenRcaFailure[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const cause of ranking) {
    if (!seen.has(cause.serviceId)) {
      seen.add(cause.serviceId);
      ordered.push(cause.serviceId);
    }
  }
  if (ordered.length === 0) {
    for (const entity of Object.keys(data.entities).sort()) ordered.push(entity);
  }

  const failures: OpenRcaFailure[] = [];
  const categoryByComponent = new Map<string, string>();
  for (const cause of ranking) {
    if (!categoryByComponent.has(cause.serviceId)) {
      categoryByComponent.set(
        cause.serviceId,
        (cause.faultType?.category ?? 'UNKNOWN').toUpperCase(),
      );
    }
  }

  for (let index = 0; index < data.failureCount; index += 1) {
    const component = ordered[index] ?? ordered[ordered.length - 1] ?? 'unknown';
    const series = data.entities[component] ?? [];
    const timeMs = detectComponentOnset(series, data.queryStartMs, data.queryEndMs);
    const category = categoryByComponent.get(component) ?? 'UNKNOWN';
    failures.push({
      timeMs,
      component,
      reason: mapOpenRcaReason(system, component, category),
    });
  }

  return failures.sort((left, right) => {
    if (left.timeMs !== right.timeMs) return left.timeMs - right.timeMs;
    return left.component < right.component ? -1 : left.component > right.component ? 1 : 0;
  });
}
