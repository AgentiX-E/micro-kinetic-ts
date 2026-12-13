/**
 * CLI command bodies, separated from argument parsing and printing.
 *
 * Each function performs one command and returns its result. Parsing, printing and exit
 * codes stay in `index.ts`, so every command below is exercised by calling it with real
 * files on disk — no process spawning, and no stubbing of the engines or of `console`.
 *
 * @module cli/commands
 */

import { readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';

import type {
  AlertRecord,
  DenoiseResult,
  IDenoiseEngine,
  MetricMap,
  ServiceCallGraph,
} from '@agentix-e/micro-kinetic-core';
import { DI_TOKENS } from '@agentix-e/micro-kinetic-core';

import { RCAEvalLoader } from '../benchmarks/loaders/rcaeval-loader.js';
import { BenchmarkRunner, type RunResult } from '../benchmarks/runners/benchmark-runner.js';
import { createDefaultContainer } from '../di/container.js';
import { createPipeline, type PipelineScenario } from '../pipeline/pipeline-factory.js';
import { RCAPipeline, type RCAPipelineResult } from '../pipeline/rca-pipeline.js';

import {
  KineticInputError,
  buildAlerts,
  buildCallGraph,
  buildMetricMap,
  graphFromAlerts,
} from '../input.js';

/** The four pipeline scenarios a caller may select. */
export const SCENARIOS: readonly PipelineScenario[] = ['acute', 'chronic', 'alert-storm', 'full'];

/** The RCAEval suites the `benchmark` command can load, and the loader's own suite ids. */
const RCAEVAL_SUITES: Readonly<Record<string, 'RE1' | 'RE2' | 'RE3'>> = {
  'rcaeval-re1': 'RE1',
  'rcaeval-re2': 'RE2',
  'rcaeval-re3': 'RE3',
};

/** Read and parse a JSON document, naming the file in every error. */
export function readJsonDocument(filePath: string): unknown {
  const resolved = path.resolve(filePath);
  let raw: string;
  try {
    raw = readFileSync(resolved, 'utf-8');
  } catch {
    throw new KineticInputError(`Cannot read ${resolved}`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new KineticInputError(`Invalid JSON in ${resolved}: ${reason}`);
  }
}

/**
 * Validate a scenario name coming from the command line.
 *
 * @param value - Raw `--scenario` value.
 * @returns The matching scenario.
 * @throws {KineticInputError} When the value is not one of {@link SCENARIOS}.
 */
export function parseScenario(value: string): PipelineScenario {
  const scenario = SCENARIOS.find((candidate) => candidate === value);
  if (scenario === undefined) {
    throw new KineticInputError(
      `--scenario must be one of ${SCENARIOS.join(', ')}, received "${value}"`,
    );
  }
  return scenario;
}

/** Options for {@link analyzeFiles}. */
export interface AnalyzeRequest {
  /** Path to the service-graph document. */
  readonly graphFile: string;
  /** Path to the metrics document. */
  readonly metricsFile: string;
  /** Pipeline scenario to assemble. */
  readonly scenario: PipelineScenario;
  /** Number of root causes to rank. */
  readonly topK: number;
  /** Observed alerts, when the operator has a monitoring feed. */
  readonly alerts?: readonly AlertRecord[];
}

/**
 * Run the analysis pipeline over two documents.
 *
 * @param request - Files, scenario and ranking width.
 * @returns The pipeline result.
 * @throws {KineticInputError} When a document cannot be read or adapted.
 */
export async function analyzeFiles(request: AnalyzeRequest): Promise<RCAPipelineResult> {
  const graph: ServiceCallGraph = buildCallGraph(readJsonDocument(request.graphFile));
  const metrics: MetricMap = buildMetricMap(readJsonDocument(request.metricsFile));

  const container = createDefaultContainer();
  const { config } = createPipeline(container, request.scenario);
  // The scenario preset decides which stages run; `--top-k` decides how many are ranked.
  const pipeline = new RCAPipeline(container, { ...config, topK: request.topK });

  return pipeline.execute(graph, metrics, request.alerts);
}

/**
 * Denoise an alert document.
 *
 * The coupling matrix is computed from the graph of alerting services (see
 * {@link graphFromAlerts}), because an alert file carries no topology of its own.
 *
 * @param alertsFile - Path to the alerts document.
 * @returns The denoising result.
 * @throws {KineticInputError} When the document cannot be read, adapted, or is empty.
 */
export async function denoiseFile(alertsFile: string): Promise<DenoiseResult> {
  const alerts = buildAlerts(readJsonDocument(alertsFile));
  const container = createDefaultContainer();
  const engine = container.resolve<IDenoiseEngine>(DI_TOKENS.DENOISE_ENGINE);
  const coupling = engine.computeCouplingSparsity(alerts, graphFromAlerts(alerts));
  return engine.denoise(alerts, coupling);
}

/** Options for {@link benchmarkDataset}. */
export interface BenchmarkRequest {
  /** Dataset id, e.g. `rcaeval-re1`. */
  readonly datasetId: string;
  /** Directory holding the dataset's case directories. */
  readonly dataDir: string;
}

/**
 * Run one benchmark suite over a dataset directory.
 *
 * This command reports measured numbers or refuses to report any. The previous
 * implementation returned a hardcoded result (100 cases, 92 passed, Top-1 0.72) without
 * reading a single file, which is indistinguishable from a fabricated score — precisely the
 * failure mode that RCAEval itself documents in its own errata.
 *
 * @param request - Dataset id and directory.
 * @returns The measured run result.
 * @throws {KineticInputError} When the dataset is unknown or its directory is unusable.
 */
export async function benchmarkDataset(request: BenchmarkRequest): Promise<RunResult> {
  const suiteName = RCAEVAL_SUITES[request.datasetId];
  if (suiteName === undefined) {
    throw new KineticInputError(
      `--dataset "${request.datasetId}" has no wired loader; supported: ${Object.keys(RCAEVAL_SUITES).join(', ')}`,
    );
  }

  const dataDir = path.resolve(request.dataDir);
  let isDirectory = false;
  try {
    isDirectory = statSync(dataDir).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    throw new KineticInputError(`--data-dir ${dataDir} is not a readable directory`);
  }

  const loader = new RCAEvalLoader();
  const rawSuite = loader.loadSuite(dataDir, suiteName);
  if (rawSuite.cases.length === 0) {
    throw new KineticInputError(`--data-dir ${dataDir} contains no case directories`);
  }

  // No per-system topology overrides: the loader then builds each case's call graph from its
  // own telemetry (`buildFallbackCallGraph`), which is the documented path when a caller has
  // no curated topology for the benchmark system.
  const suite = loader.toBenchmarkSuite(rawSuite, {});
  const container = createDefaultContainer();
  return new BenchmarkRunner(container).runSuite(suite);
}
