/**
 * CLI: re-score OPS-Lite's causal process ground truth against an engine verdict artifact.
 *
 * Reads a per-case verdict NDJSON (the file `run-fse26.ts` writes) and the directory of PAVE
 * `causal_graph.json` files downloaded from the same HF snapshot, joins them by case name, and
 * prints OpenRCA 2.0's three rungs beside the published 11-LLM band. No model call, no dispatch, ¥0.
 *
 * Usage:
 *   tsx benchmarks/src/run-ops-lite-process.ts \
 *     --verdict <per-case.ndjson> --graphs <causal_graphs-dir> [--json <out>]
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  formatProcessScore,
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
  // Sorted so the join and the artifact digest are deterministic regardless of filesystem order — the
  // corpus-traversal census requires every readdirSync site to canonicalise what it walks.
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
  const cases: ProcessCase[] = [];
  let noGraph = 0;
  for (const verdict of verdicts) {
    const raw = graphs.get(verdict.datapack);
    if (raw === undefined) {
      noGraph += 1;
      continue;
    }
    cases.push({ datapack: verdict.datapack, ranked: verdict.ranked, gt: parseCausalGraph(raw) });
  }

  const score = scoreProcess(cases);
  const artifact = JSON.stringify({ verdictPath, graphsDir, cases, score });
  const sha = createHash('sha256').update(artifact).digest('hex');

  console.log(formatProcessScore(score));
  console.log(`  verdict cases ${verdicts.length}  joined ${cases.length}  no graph ${noGraph}`);
  console.log(`  artifact sha256 ${sha}`);

  const jsonOut = arg('json');
  if (jsonOut) {
    writeFileSync(
      jsonOut,
      JSON.stringify(
        { score, verdictCases: verdicts.length, joined: cases.length, noGraph, sha },
        null,
        2,
      ),
    );
  }
}

main();
