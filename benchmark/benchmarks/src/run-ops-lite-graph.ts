/**
 * CLI: score OpenRCA 2.0's process-layer graph metrics (Node F1 / Edge F1) on OPS-Lite.
 *
 * Joins three frozen artifacts: the per-case verdict NDJSON (`run-fse26.ts` output), the directory of PAVE
 * `causal_graph.json` files, and the converted case JSON directory (`ops_lite_convert.py` output) that carries
 * each case's observed `traceEdges`. Writes a deterministic JSON artifact when `--json` is given and prints the
 * corpus and per-system readings. No model call, no dispatch, ¥0.
 *
 * Usage:
 *   tsx benchmarks/src/run-ops-lite-graph.ts \
 *     --verdict <per-case.ndjson> --graphs <causal_graphs-dir> --cases <json-dir> [--json <out>]
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  formatGraphScore,
  parseTraceEdges,
  scoreGraphCases,
  type GraphScoreCase,
  type RawGraphDocument,
} from './ops-lite-graph-score.js';

interface VerdictRow {
  readonly datapack: string;
  readonly ranked: readonly string[];
}

interface CaseRow {
  readonly traceEdges?: unknown;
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

function readGraphs(dir: string): Map<string, RawGraphDocument> {
  const graphs = new Map<string, RawGraphDocument>();
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json')) continue;
    const name = file.slice(0, -'.json'.length);
    graphs.set(name, JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as RawGraphDocument);
  }
  return graphs;
}

function main(): void {
  const verdictPath = arg('verdict');
  const graphsDir = arg('graphs');
  const casesDir = arg('cases');
  if (!verdictPath || !graphsDir || !casesDir) {
    console.error(
      'usage: --verdict <per-case.ndjson> --graphs <causal_graphs-dir> --cases <json-dir> [--json <out>]',
    );
    process.exitCode = 2;
    return;
  }
  const verdicts = readVerdicts(verdictPath);
  const graphs = readGraphs(graphsDir);
  const cases: GraphScoreCase[] = [];
  let noGraph = 0;
  let noCase = 0;
  for (const verdict of verdicts) {
    const graph = graphs.get(verdict.datapack);
    if (graph === undefined) {
      noGraph += 1;
      continue;
    }
    const casePath = resolve(casesDir, verdict.datapack, 'case.json');
    if (!existsSync(casePath)) {
      noCase += 1;
      continue;
    }
    const caseRow = JSON.parse(readFileSync(casePath, 'utf8')) as CaseRow;
    cases.push({
      datapack: verdict.datapack,
      ranked: verdict.ranked,
      callEdges: parseTraceEdges(caseRow.traceEdges),
      gt: graph,
    });
  }
  const score = scoreGraphCases(cases);
  const output = arg('json');
  if (output !== undefined) {
    const body = JSON.stringify({
      verdictCases: verdicts.length,
      noGraph,
      noCase,
      cases: cases.length,
      score,
    });
    const sha = createHash('sha256').update(body).digest('hex');
    writeFileSync(
      output,
      `${JSON.stringify({ verdictCases: verdicts.length, noGraph, noCase, cases: cases.length, score, sha })}\n`,
      'utf8',
    );
    console.log(`  sha256 ${sha}`);
  }
  console.log(formatGraphScore(score));
}

main();
