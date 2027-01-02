/**
 * CLI command bodies and renderers, exercised end to end against real files.
 *
 * Every case writes a real document into a temporary directory and calls the command the
 * CLI calls. Nothing is stubbed: the tree RCA engine, the adaptive cutter, the induction
 * prover, the denoiser and the benchmark loader are the production implementations, which
 * is the only way a defect in their assembly (as opposed to in each engine) can surface.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { RunResult } from '../../../benchmarks/runners/benchmark-runner.js';
import {
  analyzeFiles,
  benchmarkDataset,
  denoiseFile,
  parseScenario,
} from '../../../cli/commands.js';
import { renderAnalyze, renderBenchmark, renderDenoise } from '../../../cli/render.js';
import { resolveCliVersion } from '../../../cli/version.js';
import { KineticInputError } from '../../../input.js';
import type { RCAPipelineResult } from '../../../pipeline/rca-pipeline.js';

// ── Fixtures on disk ──────────────────────────────────────

let workDir: string;

/** The README's documented graph shape, written as JSON exactly as a user would. */
const GRAPH = {
  nodes: {
    gw: { id: 'gw', name: 'api-gateway', namespace: 'prod' },
    'svc-a': { id: 'svc-a', name: 'orders', namespace: 'prod' },
    'svc-b': { id: 'svc-b', name: 'payments', namespace: 'prod' },
    db: { id: 'db', name: 'postgres', namespace: 'prod' },
  },
  edges: [
    { from: 'gw', to: 'svc-a', type: 'REST', callRate: 100, p99Latency: 10, errorRate: 0 },
    { from: 'gw', to: 'svc-b', type: 'REST', callRate: 80, p99Latency: 15, errorRate: 0 },
    { from: 'svc-a', to: 'db', type: 'gRPC', callRate: 200, p99Latency: 5, errorRate: 0.01 },
    { from: 'svc-b', to: 'db', type: 'gRPC', callRate: 150, p99Latency: 3, errorRate: 0.02 },
  ],
  systemLoad: 0.6,
};

/** The README's metric: db CPU rising 20 → 97 over six samples. */
const METRICS = {
  db: [
    {
      label: 'cpu',
      timestamps: [0, 60_000, 120_000, 180_000, 240_000, 300_000],
      values: [20, 45, 65, 82, 93, 97],
      unit: '%',
    },
  ],
};

const ALERTS = [
  {
    id: 'a1',
    serviceId: 'svc-a',
    severity: 'warning',
    timestamp: 60_000,
    metric: 'latency',
    value: 900,
    threshold: 500,
    message: 'latency high',
  },
  {
    id: 'a2',
    serviceId: 'svc-b',
    severity: 'critical',
    timestamp: 61_000,
    metric: 'cpu',
    value: 99,
    threshold: 90,
    message: 'cpu saturated',
  },
  {
    id: 'a3',
    serviceId: 'svc-a',
    severity: 'info',
    timestamp: 62_000,
    metric: 'latency',
    value: 510,
    threshold: 500,
    message: 'latency slightly high',
  },
];

/** Write a document and return its path. */
function writeJson(name: string, value: unknown): string {
  const filePath = join(workDir, name);
  writeFileSync(filePath, JSON.stringify(value), 'utf-8');
  return filePath;
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'mkt-cli-'));
  writeJson('graph.json', GRAPH);
  writeJson('metrics.json', METRICS);
  writeJson('alerts.json', ALERTS);
  writeJson('empty-alerts.json', []);
  // Written raw: `writeJson` would serialise the malformed text as a valid JSON string.
  writeFileSync(join(workDir, 'broken.json'), '{not json', 'utf-8');
  writeFileSync(join(workDir, 'not-a-graph.json'), JSON.stringify({ edges: [] }), 'utf-8');
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

// ── analyze ───────────────────────────────────────────────

describe('analyzeFiles', () => {
  it('localises the documented fault to the database at rank 1', async () => {
    const result = await analyzeFiles({
      graphFile: join(workDir, 'graph.json'),
      metricsFile: join(workDir, 'metrics.json'),
      scenario: 'full',
      topK: 3,
    });

    expect(result.rootCauses.length).toBeGreaterThan(0);
    expect(result.rootCauses[0]?.serviceId).toBe('db');
    expect(result.rootCauses[0]?.rank).toBe(1);
  });

  it('honours --top-k as the width of the ranking', async () => {
    const result = await analyzeFiles({
      graphFile: join(workDir, 'graph.json'),
      metricsFile: join(workDir, 'metrics.json'),
      scenario: 'full',
      topK: 1,
    });

    expect(result.rootCauses).toHaveLength(1);
  });

  it('runs only the tree stage under the acute scenario', async () => {
    const result = await analyzeFiles({
      graphFile: join(workDir, 'graph.json'),
      metricsFile: join(workDir, 'metrics.json'),
      scenario: 'acute',
      topK: 3,
    });

    const stageNames = result.stages.map((stage) => stage.stage);
    expect(stageNames).toContain('Collision Tree RCA');
    expect(stageNames).not.toContain('Chronic Cutting (segmenting)');
    expect(stageNames).not.toContain('Stosszahlansatz Denoising');
  });

  it('accepts observed alerts and denoises exactly them', async () => {
    const result = await analyzeFiles({
      graphFile: join(workDir, 'graph.json'),
      metricsFile: join(workDir, 'metrics.json'),
      scenario: 'full',
      topK: 3,
      alerts: ALERTS.map((alert) => ({ ...alert, severity: alert.severity as 'warning' })),
    });

    expect(result.denoiseInputAlerts).toHaveLength(3);
    expect(result.denoiseResult).toBeDefined();
  });

  it('names the file and the reason when a document is not valid JSON', async () => {
    await expect(
      analyzeFiles({
        graphFile: join(workDir, 'broken.json'),
        metricsFile: join(workDir, 'metrics.json'),
        scenario: 'acute',
        topK: 3,
      }),
    ).rejects.toThrow(/Invalid JSON.*broken\.json/);
  });

  it('refuses a graph document without nodes instead of analysing an empty graph', async () => {
    await expect(
      analyzeFiles({
        graphFile: join(workDir, 'not-a-graph.json'),
        metricsFile: join(workDir, 'metrics.json'),
        scenario: 'acute',
        topK: 3,
      }),
    ).rejects.toThrow(KineticInputError);
  });

  it('refuses a missing file', async () => {
    await expect(
      analyzeFiles({
        graphFile: join(workDir, 'absent.json'),
        metricsFile: join(workDir, 'metrics.json'),
        scenario: 'acute',
        topK: 3,
      }),
    ).rejects.toThrow(/Cannot read/);
  });
});

describe('parseScenario', () => {
  it('accepts the four documented scenarios', () => {
    for (const scenario of ['acute', 'chronic', 'alert-storm', 'full'] as const) {
      expect(parseScenario(scenario)).toBe(scenario);
    }
  });

  it('rejects anything else, naming the alternatives', () => {
    expect(() => parseScenario('turbo')).toThrow(/acute, chronic, alert-storm, full/);
  });
});

// ── denoise ───────────────────────────────────────────────

describe('denoiseFile', () => {
  it('denoises a real alert document', async () => {
    const result = await denoiseFile(join(workDir, 'alerts.json'));

    expect(typeof result.sparsityScore).toBe('number');
    expect(result.sparsityScore).toBeGreaterThanOrEqual(0);
    expect(result.sparsityScore).toBeLessThanOrEqual(1);
  });

  it('refuses an empty alert document, which the denoiser cannot accept', async () => {
    await expect(denoiseFile(join(workDir, 'empty-alerts.json'))).rejects.toThrow(
      /contains no alerts/,
    );
  });
});

// ── benchmark ─────────────────────────────────────────────

describe('benchmarkDataset', () => {
  it('refuses a dataset id without a wired loader, rather than inventing a score', async () => {
    await expect(benchmarkDataset({ datasetId: 'aiops2025', dataDir: workDir })).rejects.toThrow(
      /no wired loader.*rcaeval-re1/,
    );
  });

  it('refuses a directory that does not exist', async () => {
    await expect(
      benchmarkDataset({ datasetId: 'rcaeval-re1', dataDir: join(workDir, 'absent') }),
    ).rejects.toThrow(/not a readable directory/);
  });

  it('refuses a directory with no case directories', async () => {
    const emptyDir = join(workDir, 'empty-suite');
    mkdirSync(emptyDir, { recursive: true });
    await expect(benchmarkDataset({ datasetId: 'rcaeval-re1', dataDir: emptyDir })).rejects.toThrow(
      /contains no case directories/,
    );
  });

  it('runs a real suite and reports the number of cases it actually measured', async () => {
    // A minimal RE1 suite in the layout the loader documents: `re1ob_<service>_<fault>_<n>`
    // holding a metrics.json keyed by service. One case, so a fabricated "100 cases" result
    // cannot satisfy this assertion.
    const suiteDir = join(workDir, 're1-suite');
    const caseDir = join(suiteDir, 're1ob_checkout_cpu_1');
    mkdirSync(caseDir, { recursive: true });
    writeFileSync(
      join(caseDir, 'metrics.json'),
      JSON.stringify({
        checkout: [
          { timestamp: 0, value: 10, metric_name: 'cpu_usage' },
          { timestamp: 60, value: 95, metric_name: 'cpu_usage' },
        ],
        cart: [
          { timestamp: 0, value: 20, metric_name: 'cpu_usage' },
          { timestamp: 60, value: 40, metric_name: 'cpu_usage' },
        ],
      }),
      'utf-8',
    );

    const run = await benchmarkDataset({ datasetId: 'rcaeval-re1', dataDir: suiteDir });

    expect(run.suiteName).toBe('rcaeval-re1');
    expect(run.totalCases).toBe(1);
    expect(run.avgTop1).toBeGreaterThanOrEqual(0);
    expect(run.avgTop1).toBeLessThanOrEqual(1);
    expect(typeof run.duration).toBe('number');
  });
});

// ── renderers ─────────────────────────────────────────────

describe('renderAnalyze', () => {
  const skipped: RCAPipelineResult = {
    rootCauses: [
      {
        serviceId: 'db',
        faultType: { category: 'CPU', subType: 'saturation', severity: 'major' },
        confidence: 0.895,
        rank: 1,
        timestamp: 0,
        evidenceMetrics: [],
        propagationDepth: 1,
        propagationErrorBound: 0,
        viaTreeSearch: true,
      },
    ],
    chronicDetected: false,
    denoiseInputAlerts: [],
    stages: [
      { stage: 'Collision Tree RCA', success: true, durationMs: 1 },
      { stage: 'Stosszahlansatz Denoising', success: true, skipped: true, durationMs: 0 },
    ],
    totalDurationMs: 2,
  };

  it('states how many alerts were considered, and whether denoising was skipped', () => {
    const json = JSON.parse(renderAnalyze(skipped, 'json')) as {
      denoise: { alertsConsidered: number; skipped: boolean };
      stages: { skipped: boolean }[];
    };

    expect(json.denoise.alertsConsidered).toBe(0);
    expect(json.denoise.skipped).toBe(true);
    expect(json.stages[1]?.skipped).toBe(true);
  });

  it('marks a skipped stage as SKIP rather than OK in the table', () => {
    const table = renderAnalyze(skipped, 'table');

    expect(table).toContain('[SKIP] Stosszahlansatz Denoising');
    expect(table).toContain('Alerts considered: 0');
    expect(table).toContain('db');
  });
});

describe('renderBenchmark', () => {
  const run: RunResult = {
    suiteName: 'RE1',
    totalCases: 2,
    avgTop1: 0.5,
    avgTop3: 1,
    avgTop5: 1,
    locationAccuracy: 0.5,
    typeAccuracy: 0.5,
    perFaultType: new Map([
      [
        'cpu',
        {
          cases: 2,
          correct: 1,
          accuracy: 0.5,
          top5Correct: 2,
          acc5: 1,
          avg5: 0.7,
          typeCorrect: 1,
          typeAccuracy: 0.5,
        },
      ],
    ]),
    failures: [],
    casePredictions: [],
    duration: 1234,
  };

  it('renders measured percentages, not placeholder scores', () => {
    const table = renderBenchmark(run, 'table');

    expect(table).toContain('Suite:      RE1');
    expect(table).toContain('Cases:      2');
    expect(table).toContain('Top-1:      50.00%');
    expect(table).toContain('cpu');
    expect(table).toContain('1234ms');
  });

  it('renders the same figures as JSON with the fault breakdown objectified', () => {
    const json = JSON.parse(renderBenchmark(run, 'json')) as {
      avgTop1: number;
      perFaultType: Record<string, { accuracy: number }>;
      failedCases: number;
    };

    expect(json.avgTop1).toBe(0.5);
    expect(json.perFaultType['cpu']?.accuracy).toBe(0.5);
    expect(json.failedCases).toBe(0);
  });
});

describe('renderDenoise', () => {
  it('delegates to the denoise formatter for both formats', async () => {
    const result = await denoiseFile(join(workDir, 'alerts.json'));

    expect(renderDenoise(result, 'table')).toContain('Sparsity');
    expect(JSON.parse(renderDenoise(result, 'json'))).toHaveProperty('sparsityScore');
  });
});

// ── version ───────────────────────────────────────────────

describe('resolveCliVersion', () => {
  it('reports the manifest version instead of a hardcoded literal', () => {
    // Single-package layout: the manifest carrying the CLI name is the repo
    // root, five levels above src/kinetic/__tests__/unit/cli/.
    const manifest = JSON.parse(
      readFileSync(new URL('../../../../../package.json', import.meta.url), 'utf-8'),
    ) as { version: string };

    expect(resolveCliVersion()).toBe(manifest.version);
    expect(resolveCliVersion()).not.toBe('0.0.1');
  });

  it('fails loudly when no manifest of this package exists above the module', () => {
    const orphan = pathToFileURL(join(tmpdir(), 'mkt-no-manifest', 'cli.js')).href;
    expect(() => resolveCliVersion(orphan)).toThrow(/Unable to locate/);
  });
});
