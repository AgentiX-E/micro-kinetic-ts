/**
 * Print what the dataset-alias rule is worth on a recorded population.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-topology-alias-census.ts <terms-dump.ndjson>…
 *
 * The dump is the per-case TERM dump (`src/terms-dump.ts` writes it), because its `candidates[].id` list is the
 * case's own service set — the exact input the graph builder sees. Reads YAML topologies from `configs/topology`,
 * so the shapes are the ones the builder used, not a copy.
 *
 * @module benchmarks/run-topology-alias-census
 */

import { readFileSync } from 'node:fs';

import {
  identifyBenchmarkSystem,
  initRCAEvalTopology,
  topologyShapeOf,
} from './rcaeval-topology.js';
import {
  censusAliasEffect,
  formatAliasCensus,
  type AliasCensusRow,
  type TopologyShape,
} from './topology-alias-census.js';

/** One row of the term dump, as far as this instrument reads it. */
interface TermsRow {
  readonly datapack: string;
  readonly candidates?: ReadonlyArray<{ readonly id: string }>;
}

async function main(): Promise<void> {
  const paths = process.argv.slice(2);
  if (paths.length === 0) {
    console.error('usage: run-topology-alias-census.ts <terms-dump.ndjson>…');
    process.exitCode = 2;
    return;
  }

  await initRCAEvalTopology();
  const topologies = new Map<string, TopologyShape>();
  for (const system of ['OnlineBoutique', 'SockShop', 'TrainTicket']) {
    const shape = topologyShapeOf(system);
    if (shape !== null) topologies.set(system, shape);
  }

  const rows: AliasCensusRow[] = [];
  let skipped = 0;
  for (const path of paths) {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      const row = JSON.parse(line) as TermsRow;
      // The dump's `datapack` is the artifact's path-shaped id (`rcaeval-re1_re1tt_…`); the builder's own
      // identifier is the `re1tt_…` tail, which is what every other reader of this dump uses too.
      const caseId = /(re\d(?:ob|ss|tt)_.*)$/.exec(row.datapack)?.[1] ?? row.datapack;
      const system = identifyBenchmarkSystem(caseId);
      if (system === null) {
        skipped++;
        continue;
      }
      rows.push({ system, nodeIds: (row.candidates ?? []).map((c) => c.id) });
    }
  }

  console.log(formatAliasCensus(censusAliasEffect(rows, topologies)));
  console.log(
    `cases=${rows.length} skipped=${skipped} (a datapack naming no system has no topology)`,
  );
}

void main();
