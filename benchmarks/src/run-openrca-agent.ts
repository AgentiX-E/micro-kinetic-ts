/**
 * OpenRCA ICLR'25 prediction producer — runs the deterministic engine over converted cases.
 *
 * Reads the per-query case JSON emitted by `scripts/openrca_convert.py`, builds the
 * engine's fault graph for each case, ranks components with the shipped `TreePruner`, and
 * writes the `(row_id, prediction)` CSV the evaluation workflow scores. No LLM or embedding
 * call is made: the deterministic path is the control arm and costs zero model tokens.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
 *     --cases <case-json-dir> --out <predictions.csv> --system <Bank|Market|Telecom>
 *
 * @module benchmarks/run-openrca-agent
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { toFaultGraphOptions } from '../../packages/kinetic/src/benchmarks/index.js';
import { TreePruner } from '../../packages/tree/src/pruning/pruner.js';

import { toOpenRcaBenchCase } from './openrca-case.js';
import {
  buildPredictionJson,
  formatOpenRcaCsvRow,
  OPENRCA_SYSTEMS,
  parseOpenRcaCase,
  type OpenRcaSystem,
} from './openrca-model.js';
import { selectOpenRcaFailures } from './openrca-rank.js';

interface Args {
  readonly cases: string;
  readonly out: string;
  readonly system: OpenRcaSystem;
  readonly maxCases: number;
}

function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === undefined || value === undefined) {
      throw new Error(`missing value for argument ${key ?? '(empty)'}`);
    }
    map.set(key, value);
  }
  const cases = map.get('--cases');
  const out = map.get('--out');
  const system = map.get('--system');
  if (cases === undefined) throw new Error('--cases is required');
  if (out === undefined) throw new Error('--out is required');
  if (system === undefined || !(OPENRCA_SYSTEMS as readonly string[]).includes(system)) {
    throw new Error(`--system must be one of ${OPENRCA_SYSTEMS.join(', ')}`);
  }
  const maxText = map.get('--max-cases');
  const maxCases = maxText === undefined ? 0 : Number.parseInt(maxText, 10);
  if (!Number.isInteger(maxCases) || maxCases < 0) {
    throw new Error('--max-cases must be a non-negative integer');
  }
  return { cases, out, system: system as OpenRcaSystem, maxCases };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const casesDir = resolve(args.cases);
  const files = readdirSync(casesDir)
    .filter((name) => name.endsWith('.json') && name !== 'convert-summary.json')
    .sort();
  const selected = args.maxCases > 0 ? files.slice(0, args.maxCases) : files;
  if (selected.length === 0) throw new Error(`no case JSON files in ${casesDir}`);

  const pruner = new TreePruner();
  const rows: string[] = ['row_id,task_index,prediction'];
  let fallbackRows = 0;
  let engineErrors = 0;

  for (const file of selected) {
    const data = parseOpenRcaCase(JSON.parse(readFileSync(join(casesDir, file), 'utf8')));
    const benchCase = toOpenRcaBenchCase(data);
    let ranking: ReturnType<TreePruner['analyze']> = [];
    try {
      if (
        benchCase.callGraph.nodes.size > 0 &&
        benchCase.callGraph.edges.length > 0 &&
        benchCase.metrics.size > 0
      ) {
        const graph = pruner.buildFaultGraph(
          benchCase.callGraph,
          benchCase.metrics,
          toFaultGraphOptions(benchCase, benchCase.injectTime),
        );
        ranking = pruner.analyze(graph, Math.max(1, benchCase.callGraph.nodes.size));
      } else {
        fallbackRows += 1;
      }
    } catch (error) {
      engineErrors += 1;
      if (engineErrors <= 3) {
        process.stderr.write(
          `[engineError] ${file}: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    }
    const failures = selectOpenRcaFailures(args.system, data, ranking);
    const prediction = buildPredictionJson(data.taskIndex, failures);
    rows.push(formatOpenRcaCsvRow(data.rowId, data.taskIndex, prediction));
  }

  mkdirSync(dirname(resolve(args.out)), { recursive: true });
  writeFileSync(args.out, `${rows.join('\n')}\n`, 'utf8');
  process.stdout.write(
    `OpenRCA predictions: ${selected.length} rows -> ${args.out}\n` +
      `  fallback-graph rows ${fallbackRows}  engine errors ${engineErrors}\n`,
  );
}

main();
