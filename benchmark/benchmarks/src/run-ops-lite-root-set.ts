/**
 * CLI: re-score the OPS-Lite causal-process artifact under GT-faithful root-SET readings.
 *
 * Same frozen inputs as `run-ops-lite-process.ts` — a per-case verdict NDJSON and the PAVE
 * `causal_graph.json` directory — but reports the paper-faithful readings side by side: strict set EM at a
 * fixed k, recall-family coverage@K, and the GT-peeking oracle bound (explicitly NOT fair). It is a SECOND
 * reader of the artifact: no re-ranking, no model call, ¥0.
 *
 * Usage:
 *   tsx benchmarks/src/run-ops-lite-root-set.ts \
 *     --verdict <per-case.ndjson> --graphs <causal_graphs-dir> [--json <out>]
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parseCausalGraph, type RawCausalGraph } from './ops-lite-process-score.js';
import { formatRootSetScore, scoreRootSets, type RootSetCase } from './ops-lite-root-set-score.js';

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
  // Sorted so the join and artifact digest are deterministic regardless of filesystem order — the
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
  const cases: RootSetCase[] = [];
  let noGraph = 0;
  for (const verdict of verdicts) {
    const raw = graphs.get(verdict.datapack);
    if (raw === undefined) {
      noGraph += 1;
      continue;
    }
    cases.push({ datapack: verdict.datapack, ranked: verdict.ranked, gt: parseCausalGraph(raw) });
  }

  const score = scoreRootSets(cases);
  const artifact = JSON.stringify({ verdictPath, graphsDir, cases, score });
  const sha = createHash('sha256').update(artifact).digest('hex');

  console.log(formatRootSetScore(score));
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
