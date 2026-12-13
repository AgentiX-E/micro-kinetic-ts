/**
 * CLI Entry Point — command-line interface for AIOps-Kinetic.
 *
 * Three commands:
 *
 *   micro-kinetic analyze <serviceGraph.json> <metrics.json>
 *     Run root cause analysis on a service graph with metrics.
 *     Optional `--alerts <file>` supplies observed alerts to the denoising stage;
 *     without it, alerts are derived from the metrics (see `pipeline/alert-derivation`).
 *
 *   micro-kinetic benchmark --dataset <rcaeval-re1|rcaeval-re2|rcaeval-re3> --data-dir <dir>
 *     Run one measured suite. It never prints a score it did not measure: an unwired
 *     dataset or an unreadable directory is an error, not a placeholder result.
 *
 *   micro-kinetic denoise <alerts.json>
 *     Denoise a set of alerts using Stosszahlansatz analysis.
 *
 * This module only parses arguments, prints and sets the exit code; every command body
 * lives in `commands.ts` and every renderer in `render.ts`, so both are testable without
 * spawning a process.
 *
 * === Options ===
 *
 *   -o, --output <format>   Output format: table or json (default: table)
 *   -v, --verbose           Enable verbose logging
 *   --top-k <number>        Number of root causes to return (default: 5)
 *   --scenario <scenario>   acute, chronic, alert-storm or full (default: full)
 *
 * === Example ===
 *
 *   micro-kinetic analyze graph.json metrics.json --output json
 *   micro-kinetic analyze graph.json metrics.json --alerts alerts.json --scenario full
 *   micro-kinetic benchmark --dataset rcaeval-re1 --data-dir ./data/RE1
 *   micro-kinetic denoise alerts.json --output table --top-k 10
 *
 * @module cli/index
 */

/* eslint-disable no-console */

import { Command } from 'commander';

import type { AlertRecord } from '@agentix-e/micro-kinetic-core';

import { KineticInputError, buildAlerts } from '../input.js';
import {
  analyzeFiles,
  benchmarkDataset,
  denoiseFile,
  parseScenario,
  readJsonDocument,
} from './commands.js';
import type { OutputFormat } from './render.js';
import { renderAnalyze, renderBenchmark, renderDenoise } from './render.js';
import { resolveCliVersion } from './version.js';

// ── Types ─────────────────────────────────────────────────

/** Options shared by every command. */
interface CommonOptions {
  output: string;
  verbose: boolean;
}

/** Options accepted by `analyze`. */
interface AnalyzeOptions extends CommonOptions {
  topK: string;
  scenario: string;
  alerts?: string;
}

/** Options accepted by `benchmark`. */
interface BenchmarkOptions extends CommonOptions {
  dataset: string;
  dataDir: string;
}

// ── Argument validation ───────────────────────────────────

/** Validate `--output`, defaulting to the table renderer. */
function parseOutputFormat(value: string): OutputFormat {
  if (value === 'table' || value === 'json') return value;
  throw new KineticInputError(`--output must be "table" or "json", received "${value}"`);
}

/** Validate `--top-k` as a positive integer. */
function parseTopK(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new KineticInputError(`--top-k must be a positive integer, received "${value}"`);
  }
  return parsed;
}

/** Read an optional alerts document for `analyze`. */
function readOptionalAlerts(alertsFile: string | undefined): readonly AlertRecord[] | undefined {
  if (alertsFile === undefined) return undefined;
  return buildAlerts(readJsonDocument(alertsFile));
}

// ── Main CLI Setup ────────────────────────────────────────

/**
 * Set up and return the Commander program instance.
 */
export function createProgram(): Command {
  const program = new Command();

  program
    .name('micro-kinetic')
    .description(
      "AIOps-Kinetic: Root cause analysis powered by Deng Yu's kinetic theory.\n" +
        'Applies Fields Medal-winning mathematical results to microservice troubleshooting.',
    )
    // Read from the manifest: a hardcoded version here reported 0.0.1 for a 0.2.0 package.
    .version(resolveCliVersion());

  // ── analyze command ─────────────────────────────────────
  program
    .command('analyze')
    .description('Run RCA on a service graph with time-series metrics')
    .argument('<graphFile>', 'Path to service graph JSON file')
    .argument('<metricsFile>', 'Path to metrics JSON file')
    .option('-o, --output <format>', 'Output format: table or json', 'table')
    .option('-v, --verbose', 'Enable verbose output', false)
    .option('--top-k <number>', 'Number of root causes to return', '5')
    .option('--scenario <scenario>', 'Pipeline scenario: acute, chronic, alert-storm, full', 'full')
    .option('--alerts <file>', 'Observed alerts JSON file (default: derive from metrics)')
    .action(async (graphFile: string, metricsFile: string, options: AnalyzeOptions) => {
      await runCommand(options, async () => {
        const scenario = parseScenario(options.scenario);
        const topK = parseTopK(options.topK);
        const format = parseOutputFormat(options.output);
        logVerbose(options, `Analyzing ${graphFile} with ${metricsFile} (scenario: ${scenario})`);
        const result = await analyzeFiles({
          graphFile,
          metricsFile,
          scenario,
          topK,
          alerts: readOptionalAlerts(options.alerts),
        });
        console.log(renderAnalyze(result, format));
      });
    });

  // ── benchmark command ───────────────────────────────────
  program
    .command('benchmark')
    .description('Run a measured benchmark suite over a dataset directory')
    .requiredOption('--dataset <id>', 'Dataset: rcaeval-re1, rcaeval-re2, rcaeval-re3')
    .requiredOption('--data-dir <path>', 'Directory holding the dataset case directories')
    .option('-o, --output <format>', 'Output format: table or json', 'table')
    .option('-v, --verbose', 'Enable verbose output', false)
    .action(async (options: BenchmarkOptions) => {
      await runCommand(options, async () => {
        const format = parseOutputFormat(options.output);
        logVerbose(options, `Benchmarking ${options.dataset} from ${String(options.dataDir)}`);
        const run = await benchmarkDataset({
          datasetId: options.dataset,
          dataDir: options.dataDir,
        });
        console.log(renderBenchmark(run, format));
      });
    });

  // ── denoise command ─────────────────────────────────────
  program
    .command('denoise')
    .description('Denoise alerts using Stosszahlansatz analysis')
    .argument('<alertsFile>', 'Path to alerts JSON file')
    .option('-o, --output <format>', 'Output format: table or json', 'table')
    .option('-v, --verbose', 'Enable verbose output', false)
    .action(async (alertsFile: string, options: CommonOptions) => {
      await runCommand(options, async () => {
        const format = parseOutputFormat(options.output);
        logVerbose(options, `Denoising ${alertsFile}`);
        console.log(renderDenoise(await denoiseFile(alertsFile), format));
      });
    });

  return program;
}

/**
 * Run a command body, reporting its failure as an exit code rather than as a stack trace.
 *
 * The exit code is set on `process.exitCode` instead of calling `process.exit`, so buffered
 * output is flushed before the process ends.
 */
async function runCommand(options: CommonOptions, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    if (options.verbose && error instanceof Error && error.stack !== undefined) {
      console.error(error.stack);
    }
    process.exitCode = 1;
  }
}

/**
 * Run the CLI. This is the main entry point called from bin/cli.js.
 */
export function runCli(): void {
  const program = createProgram();
  program.parse();
}

/** Log a line to stderr when `--verbose` was passed. */
function logVerbose(options: { verbose: boolean }, ...args: unknown[]): void {
  if (options.verbose) {
    console.error('[verbose]', ...args);
  }
}
