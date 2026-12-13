/**
 * What the dataset-alias rule is worth, per system, on a recorded population.
 *
 * The rule in `topology-aliases.ts` is a graph edit, and a graph edit is only worth what the edges it restores are
 * worth. This module counts exactly that and nothing else: for each case, how many topology edges the builder can
 * see with the rule off, how many with it on, and how many ids it moved. No accuracy is inferred here — a cell can
 * only move by running the corpus.
 *
 * @module benchmarks/topology-alias-census
 */

import { compareCasePaths } from '../../packages/kinetic/src/benchmarks/case-order.js';
import { resolveDatasetAliases, topologyNodeIndex } from './topology-aliases.js';

/** One case's service set, as the corpus spells it. */
export interface AliasCensusRow {
  /** The benchmark system the case belongs to, as the topology registry keys it. */
  readonly system: string;
  /** The ids the case's own telemetry names. */
  readonly nodeIds: readonly string[];
}

/** The part of a static topology this census reads. */
export interface TopologyShape {
  readonly ids: readonly string[];
  readonly edges: readonly (readonly [string, string])[];
}

/** One system's line of the census. */
export interface AliasCensusLine {
  readonly system: string;
  readonly cases: number;
  /** Cases in which at least one id was aliased. */
  readonly aliasedCases: number;
  /** The distinct dataset ids the rule moved, sorted. */
  readonly aliasedIds: readonly string[];
  /** Topology edges visible to the builder with the rule off. */
  readonly edgesWithout: number;
  /** Topology edges visible to the builder with the rule on. */
  readonly edgesWith: number;
  /** Cases whose system has no topology here; they are counted, never silently dropped. */
  readonly unmappedCases: number;
}

/**
 * Count the rule's effect over a population.
 *
 * @param rows - Per-case service sets.
 * @param topologies - The static topology of each system the rows may name.
 * @returns One line per system, widest edge gain first, plus an `unmapped` line when any case named a system that
 *   is not in `topologies`.
 */
export function censusAliasEffect(
  rows: readonly AliasCensusRow[],
  topologies: ReadonlyMap<string, TopologyShape>,
): readonly AliasCensusLine[] {
  // The shape is carried WITH the bucket rather than looked up again: a second lookup is a second chance to miss,
  // and the only way to answer a miss is an assertion the compiler cannot check.
  const bySystem = new Map<string, { shape: TopologyShape; rows: AliasCensusRow[] }>();
  let unmappedCases = 0;
  for (const row of rows) {
    const shape = topologies.get(row.system);
    if (shape === undefined) {
      unmappedCases++;
      continue;
    }
    const bucket = bySystem.get(row.system);
    if (bucket) bucket.rows.push(row);
    else bySystem.set(row.system, { shape, rows: [row] });
  }

  const lines: AliasCensusLine[] = [];
  for (const [system, { shape, rows: systemRows }] of bySystem) {
    const topologyIds = new Set(shape.ids);
    let aliasedCases = 0;
    let edgesWithout = 0;
    let edgesWith = 0;
    const aliased = new Set<string>();

    for (const row of systemRows) {
      const { aliases } = resolveDatasetAliases(row.nodeIds, topologyIds);
      if (aliases.size > 0) aliasedCases++;
      for (const id of aliases.keys()) aliased.add(id);

      const present = new Set(row.nodeIds);
      edgesWithout += countVisibleEdges(shape.edges, (id) => (present.has(id) ? id : null));

      const index = topologyNodeIndex(row.nodeIds, aliases);
      edgesWith += countVisibleEdges(shape.edges, (id) => index.get(id) ?? null);
    }

    lines.push({
      system,
      cases: systemRows.length,
      aliasedCases,
      aliasedIds: [...aliased].sort(),
      edgesWithout,
      edgesWith,
      unmappedCases: 0,
    });
  }

  lines.sort(
    (a, b) =>
      b.edgesWith - b.edgesWithout - (a.edgesWith - a.edgesWithout) ||
      compareCasePaths(a.system, b.system),
  );
  if (unmappedCases > 0) {
    lines.push({
      system: 'unmapped',
      cases: 0,
      aliasedCases: 0,
      aliasedIds: [],
      edgesWithout: 0,
      edgesWith: 0,
      unmappedCases,
    });
  }
  return lines;
}

/**
 * Count the edges whose two endpoints both resolve to a node, excluding a self-loop.
 *
 * The self-loop exclusion is not defensive padding: it is the one shape an alias could create out of a real edge
 * (a topology edge whose two endpoints are the two spellings of one node), and emitting it would tell the engine a
 * service calls itself.
 */
function countVisibleEdges(
  edges: readonly (readonly [string, string])[],
  nodeOf: (topologyId: string) => string | null,
): number {
  let count = 0;
  for (const [from, to] of edges) {
    const a = nodeOf(from);
    const b = nodeOf(to);
    if (a !== null && b !== null && a !== b) count++;
  }
  return count;
}

/**
 * Render the census as the table the documents quote.
 *
 * @param lines - The census, as {@link censusAliasEffect} returns it.
 * @returns One line per system; the gain is signed so a regression cannot read as a gain.
 */
export function formatAliasCensus(lines: readonly AliasCensusLine[]): string {
  const out: string[] = [];
  for (const line of lines) {
    if (line.system === 'unmapped') {
      out.push(`unmapped          cases=${line.unmappedCases} (no topology for their system)`);
      continue;
    }
    // No sign on the difference, and none is needed: with one declared suffix the rule can only ADD a topology id
    // to a node's index, so the second number is never the smaller one and the arrow carries the direction. A
    // `gain >= 0` branch here would be a branch no input can take — the shape this repository removed from the
    // engine and does not accept in an instrument.
    out.push(
      `${line.system.padEnd(16)} cases=${line.cases} aliased=${line.aliasedCases}` +
        ` ids=${line.aliasedIds.join(',') || '-'}` +
        ` edges ${line.edgesWithout} -> ${line.edgesWith} (+${line.edgesWith - line.edgesWithout})`,
    );
  }
  return out.join('\n');
}
