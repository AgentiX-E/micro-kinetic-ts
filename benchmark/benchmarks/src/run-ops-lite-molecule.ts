/**
 * CLI: read the same frozen OPS-Lite artifact as iterations 394/395 and print the collision-history-
 * MOLECULE readings beside the FLAT (service-projected) ones, so the grounding-semantics gap is measured
 * on real data rather than asserted. No re-ranking, no model call, ¥0.
 *
 * Usage:
 *   tsx benchmarks/src/run-ops-lite-molecule.ts \
 *     --verdict <per-case.ndjson> --graphs <causal_graphs-dir> [--json <out>]
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  formatMoleculeScore,
  scoreMolecules,
  type MoleculeCase,
} from './ops-lite-molecule-score.js';
import {
  formatProcessPct,
  parseCausalGraph,
  scoreProcess,
  type ProcessCase,
  type RawCausalGraph,
} from './ops-lite-process-score.js';

interface VerdictRow {
  readonly datapack: string;
  readonly ranked: readonly string[];
}

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function readVerdicts(path: string): VerdictRow[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as VerdictRow);
}

function readGraphs(dir: string): Map<string, RawCausalGraph> {
  const graphs = new Map<string, RawCausalGraph>();
  // Sorted so the join and the artifact digest are deterministic regardless of filesystem order.
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json')) continue;
    const name = file.slice(0, -'.json'.length);
    graphs.set(name, JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as RawCausalGraph);
  }
  return graphs;
}

function main(): void {
  const verdictPath = arg('verdict');
  const graphsDir = arg('graphs');
  if (!verdictPath || !graphsDir) {
    console.error('usage: --verdict <per-case.ndjson> --graphs <causal_graphs-dir> [--json <out>]');
    process.exitCode = 2;
    return;
  }

  const verdicts = readVerdicts(verdictPath);
  const graphs = readGraphs(graphsDir);
  const flatCases: ProcessCase[] = [];
  const moleculeCases: MoleculeCase[] = [];
  let noGraph = 0;
  for (const verdict of verdicts) {
    const raw = graphs.get(verdict.datapack);
    if (raw === undefined) {
      noGraph += 1;
      continue;
    }
    const gt = parseCausalGraph(raw);
    flatCases.push({ datapack: verdict.datapack, ranked: verdict.ranked, gt });
    moleculeCases.push({ datapack: verdict.datapack, ranked: verdict.ranked, gt });
  }

  const flat = scoreProcess(flatCases);
  const molecule = scoreMolecules(moleculeCases);
  const groundedGap = flat.grounded - molecule.moleculeGrounded;
  const artifact = JSON.stringify({ verdictPath, graphsDir, flat, molecule, groundedGap });
  const sha = createHash('sha256').update(artifact).digest('hex');

  console.log(formatMoleculeScore(molecule));
  console.log('  FLAT comparison (service-projected, iterations 394/395):');
  console.log(`    Flat grounded      ${formatProcessPct(flat.grounded)}`);
  console.log(`    Flat path reach    ${formatProcessPct(flat.pathReachability)}`);
  console.log('  Grounding-semantics gap (flat - molecule):');
  console.log(`    grounded           ${(groundedGap * 100).toFixed(1)} pp`);
  console.log(
    `  verdict cases ${verdicts.length}  joined ${flatCases.length}  no graph ${noGraph}`,
  );
  console.log(`  artifact sha256 ${sha}`);

  const jsonOut = arg('json');
  if (jsonOut) {
    writeFileSync(
      jsonOut,
      JSON.stringify(
        {
          flat,
          molecule,
          groundedGap,
          verdictCases: verdicts.length,
          joined: flatCases.length,
          noGraph,
          sha,
        },
        null,
        2,
      ),
    );
  }
}

main();
