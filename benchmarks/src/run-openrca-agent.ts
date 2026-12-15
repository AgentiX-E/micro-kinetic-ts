/**
 * OpenRCA ICLR'25 prediction producer — runs the deterministic engine over converted cases.
 *
 * Reads the per-query case JSON emitted by `scripts/openrca_convert.py`, builds the
 * engine's fault graph for each case, ranks components with the shipped `TreePruner`, and
 * writes the `(row_id, prediction)` CSV the evaluation workflow scores. By default no LLM
 * or embedding call is made: the deterministic path is the control arm and costs zero model
 * tokens. `--llm-head off|reason|full` opens the gated LLM head (default `off`); `reason`
 * only asks on tasks that request a reason, `full` also lets the model propose time and
 * component. Every proposed field is verified against the closed vocabulary and case
 * entities before it can replace a deterministic field. `--llm-report <path>` writes one
 * JSONL audit row per model call (raw reply, accepted/rejected fields, token usage).
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-openrca-agent.ts \
 *     --cases <case-json-dir> --out <predictions.csv> --system <Bank|Market|Telecom> \
 *     [--llm-head off|reason|full] [--llm-model deepseek-chat] [--llm-report <path>] \
 *     [--llm-support-gate 0.5]
 *
 * @module benchmarks/run-openrca-agent
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { toFaultGraphOptions } from '../../packages/kinetic/src/benchmarks/index.js';
import { TreePruner } from '../../packages/tree/src/pruning/pruner.js';

import { createChatClientFromEnv } from './chat-completions.js';
import { toOpenRcaBenchCase } from './openrca-case.js';
import {
  applyOpenRcaLlmHead,
  mergeOpenRcaLlmUsage,
  OPENRCA_LLM_MODES,
  OPENRCA_LLM_ZERO_USAGE,
  type OpenRcaLlmMode,
  type OpenRcaLlmRowRecord,
} from './openrca-llm.js';
import {
  buildPredictionJson,
  formatOpenRcaCsvRow,
  OPENRCA_SYSTEMS,
  parseOpenRcaCase,
  type OpenRcaFailure,
  type OpenRcaSystem,
} from './openrca-model.js';
import { rankOpenRcaComponents, selectOpenRcaFailures } from './openrca-rank.js';

interface Args {
  readonly cases: string;
  readonly out: string;
  readonly system: OpenRcaSystem;
  readonly maxCases: number;
  readonly llmHead: OpenRcaLlmMode;
  readonly llmModel: string;
  readonly llmReport: string | null;
  readonly llmSupportGate: number | undefined;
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
  const llmHead = map.get('--llm-head') ?? 'off';
  if (!(OPENRCA_LLM_MODES as readonly string[]).includes(llmHead)) {
    throw new Error(`--llm-head must be one of ${OPENRCA_LLM_MODES.join(', ')}`);
  }
  const llmModel = map.get('--llm-model') ?? 'deepseek-chat';
  const llmReport = map.get('--llm-report') ?? null;
  const gateText = map.get('--llm-support-gate');
  let llmSupportGate: number | undefined;
  if (gateText !== undefined) {
    const gate = Number.parseFloat(gateText);
    if (!Number.isFinite(gate) || gate < 0 || gate > 1) {
      throw new Error('--llm-support-gate must be a number between 0 and 1');
    }
    llmSupportGate = gate;
  }
  return {
    cases,
    out,
    system: system as OpenRcaSystem,
    maxCases,
    llmHead: llmHead as OpenRcaLlmMode,
    llmModel,
    llmReport,
    llmSupportGate,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let llmClient: ReturnType<typeof createChatClientFromEnv>['client'] = null;
  if (args.llmHead !== 'off') {
    const resolved = createChatClientFromEnv(args.llmModel);
    if (resolved.client === null) throw new Error(resolved.reason);
    llmClient = resolved.client;
  }
  const casesDir = resolve(args.cases);
  const files = readdirSync(casesDir)
    .filter((name) => name.endsWith('.json') && name !== 'convert-summary.json')
    .sort();
  const selected = args.maxCases > 0 ? files.slice(0, args.maxCases) : files;
  if (selected.length === 0) throw new Error(`no case JSON files in ${casesDir}`);

  const pruner = new TreePruner();
  const rows: string[] = ['row_id,task_index,prediction'];
  const records: OpenRcaLlmRowRecord[] = [];
  let usage = OPENRCA_LLM_ZERO_USAGE;
  let llmCalls = 0;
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
    let finalFailures: readonly OpenRcaFailure[] = failures;
    if (llmClient !== null && args.llmHead !== 'off') {
      const ordered = rankOpenRcaComponents(args.system, data, ranking);
      const outcome = await applyOpenRcaLlmHead(args.system, data, failures, ordered, llmClient, {
        mode: args.llmHead,
        ...(args.llmSupportGate !== undefined ? { reasonSupportGate: args.llmSupportGate } : {}),
      });
      finalFailures = outcome.failures;
      if (outcome.called) llmCalls += 1;
      usage = mergeOpenRcaLlmUsage(usage, outcome.usage);
      if (outcome.record !== null) records.push(outcome.record);
    }
    const prediction = buildPredictionJson(data.taskIndex, finalFailures);
    rows.push(formatOpenRcaCsvRow(data.rowId, data.taskIndex, prediction));
  }

  mkdirSync(dirname(resolve(args.out)), { recursive: true });
  writeFileSync(args.out, `${rows.join('\n')}\n`, 'utf8');
  if (args.llmReport !== null) {
    mkdirSync(dirname(resolve(args.llmReport)), { recursive: true });
    const lines = records.map((record) => JSON.stringify(record));
    writeFileSync(args.llmReport, lines.length === 0 ? '' : `${lines.join('\n')}\n`, 'utf8');
  }
  process.stdout.write(
    `OpenRCA predictions: ${selected.length} rows -> ${args.out}\n` +
      `  fallback-graph rows ${fallbackRows}  engine errors ${engineErrors}\n` +
      `  llm-head ${args.llmHead} calls ${llmCalls} prompt ${usage.promptTokens} completion ${usage.completionTokens} ` +
      `accepted ${usage.acceptedFields} rejected ${usage.rejectedFields} errors ${usage.errors}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
