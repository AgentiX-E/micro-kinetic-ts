/**
 * Degenerate-input boundary matrix for the deterministic scoring contract.
 *
 * Every row is one input a caller can actually construct and the typed outcome the API owes for it. Two
 * kinds of outcome exist and both are stated: a refusal (`throws` with the error name, code and the field
 * it names) and a documented non-throwing result (a structured degradation or a finite empty ranking). The
 * one outcome the matrix never accepts is "returned a row containing NaN/Infinity" — a non-throwing case is
 * accepted only when every returned row is finite.
 *
 * The matrix lives in code rather than JSON because JSON cannot carry `NaN`/`Infinity`, and a degenerate
 * input written as a string marker would test the parser instead of the guard.
 *
 * @module scoring-contract/boundary
 */

import { TreePruner } from '../../tree/pruning/pruner.js';
import { buildCallGraph, buildMetricMap } from '../input.js';
import { analyzeDetailed } from '../scenarios.js';

/** Version of the boundary-matrix observation shape. */
export const BOUNDARY_OBSERVATION_SCHEMA_VERSION = 'boundary-observation/v1';

/** What a boundary row expects the API to do. */
export interface BoundaryExpectation {
  readonly throws: boolean;
  readonly errorName?: string;
  readonly errorCode?: string;
  readonly messageIncludes?: string;
  /** Required degradation code for a non-throwing case; `null` means no degradation. */
  readonly degraded?: string | null;
  /** Minimum number of ranked rows a non-throwing case must return, when it asserts one. */
  readonly minRankedRows?: number;
}

/** What the API actually did for a boundary row. */
export interface BoundaryObserved {
  readonly throws: boolean;
  readonly errorName: string | null;
  readonly errorCode: string | null;
  readonly message: string | null;
  readonly degraded: string | null;
  readonly rankedRows: number;
  readonly nonFiniteRows: number;
}

/** One measured boundary row. */
export interface BoundaryObservation {
  readonly id: string;
  readonly expected: BoundaryExpectation;
  readonly observed: BoundaryObserved;
  readonly accepted: boolean;
}

/** The shape `analyzeDetailed` returns, as far as this matrix reads it. */
interface AnalysisOutcome {
  readonly degraded?: { readonly code: string } | undefined;
  readonly rootCauses: readonly { readonly finalScore: number; readonly confidence: number }[];
}

/** Run one case and record what it did. */
async function capture(run: () => Promise<unknown> | unknown): Promise<BoundaryObserved> {
  try {
    const value = await run();
    const outcome = value as AnalysisOutcome | undefined;
    const rows = outcome?.rootCauses ?? [];
    const nonFiniteRows = rows.filter(
      (row) => !Number.isFinite(row.finalScore) || !Number.isFinite(row.confidence),
    ).length;
    return {
      throws: false,
      errorName: null,
      errorCode: null,
      message: null,
      degraded: outcome?.degraded?.code ?? null,
      rankedRows: rows.length,
      nonFiniteRows,
    };
  } catch (error) {
    if (error instanceof Error) {
      const coded = error as Error & { errorCode?: string };
      return {
        throws: true,
        errorName: error.name,
        errorCode: coded.errorCode ?? null,
        message: error.message,
        degraded: null,
        rankedRows: 0,
        nonFiniteRows: 0,
      };
    }
    return {
      throws: true,
      errorName: 'NonErrorThrow',
      errorCode: null,
      message: String(error),
      degraded: null,
      rankedRows: 0,
      nonFiniteRows: 0,
    };
  }
}

/** Whether an observation satisfies the row's expectation. */
function matchesExpectation(expected: BoundaryExpectation, observed: BoundaryObserved): boolean {
  if (expected.throws !== observed.throws) return false;
  if (expected.throws) {
    if (expected.errorName !== undefined && observed.errorName !== expected.errorName) return false;
    if (expected.errorCode !== undefined && observed.errorCode !== expected.errorCode) return false;
    if (
      expected.messageIncludes !== undefined &&
      !(observed.message ?? '').includes(expected.messageIncludes)
    ) {
      return false;
    }
    return true;
  }
  if (expected.degraded !== undefined && observed.degraded !== expected.degraded) return false;
  if (observed.nonFiniteRows !== 0) return false;
  if (expected.minRankedRows !== undefined && observed.rankedRows < expected.minRankedRows) {
    return false;
  }
  return true;
}

/** The valid two-service graph every metric case varies. */
const BASE_GRAPH_DOCUMENT = {
  nodes: [{ id: 'gateway' }, { id: 'db' }],
  edges: [
    {
      from: 'gateway',
      to: 'db',
      type: 'REST',
      callRate: 100,
      p99Latency: 10,
      errorRate: 0.01,
    },
  ],
  systemLoad: 0.5,
};

/** Six samples with `db` ramping and `gateway` flat — a clean, analysable baseline. */
const TIMESTAMPS = [0, 60_000, 120_000, 180_000, 240_000, 300_000];
const RAMP = [20, 22, 25, 30, 70, 96];
const FLAT = [20, 20, 20, 20, 20, 20];

/** Build the valid metric map from raw series arrays. */
function metricMap(
  dbValues: readonly unknown[],
  gatewayValues: readonly unknown[] = FLAT,
): Map<
  string,
  readonly { label: string; timestamps: number[]; values: Float64Array; unit: string }[]
> {
  const series = (label: string, values: readonly unknown[]) => ({
    label,
    timestamps: [...TIMESTAMPS],
    values: Float64Array.from(values as readonly number[]),
    unit: '',
  });
  return new Map([
    ['gateway', [series('cpu', gatewayValues)]],
    ['db', [series('cpu', dbValues)]],
  ]);
}

/** Run the one-line API on the base graph and a supplied metric map. */
async function analyzeWith(metrics: unknown, graph = buildCallGraph(BASE_GRAPH_DOCUMENT)) {
  return analyzeDetailed(graph, metrics as never, { scenario: 'acute', topK: 4 });
}

interface BoundaryCase {
  readonly id: string;
  readonly expected: BoundaryExpectation;
  readonly run: () => Promise<unknown> | unknown;
}

/** The complete matrix, in fixed order. */
function boundaryCases(): readonly BoundaryCase[] {
  const validGraph = () => buildCallGraph(BASE_GRAPH_DOCUMENT);
  const goodMetrics = () =>
    buildMetricMap({
      gateway: [{ label: 'cpu', timestamps: TIMESTAMPS, values: FLAT }],
      db: [{ label: 'cpu', timestamps: TIMESTAMPS, values: RAMP }],
    });
  const prunerRows: readonly {
    readonly id: string;
    readonly options: {
      readonly topoDiscount?: number;
      readonly decayBeta?: number;
      readonly pruneEpsilon?: number;
    };
    readonly verified: string;
  }[] = [
    {
      id: 'tree-pruner-nonfinite-weight',
      options: { topoDiscount: Number.NaN },
      verified: 'topoDiscount',
    },
    {
      id: 'tree-pruner-nonfinite-decay',
      options: { decayBeta: Number.POSITIVE_INFINITY },
      verified: 'decayBeta',
    },
    {
      id: 'tree-pruner-out-of-range-epsilon',
      options: { pruneEpsilon: 1.5 },
      verified: 'Expected pruneEpsilon in [0, 1]',
    },
  ];
  return [
    {
      id: 'metric-nan-value',
      expected: {
        throws: true,
        errorName: 'AnalysisInputError',
        errorCode: 'ANALYSIS_INPUT_ERROR',
        messageIncludes: 'metrics.db[0].values[1] must be a finite number, received NaN',
      },
      run: () => analyzeWith(metricMap([20, Number.NaN, 25, 30, 70, 96])),
    },
    {
      id: 'metric-infinity-value',
      expected: {
        throws: true,
        errorName: 'AnalysisInputError',
        errorCode: 'ANALYSIS_INPUT_ERROR',
        messageIncludes: 'metrics.db[0].values[5] must be a finite number, received Infinity',
      },
      run: () => analyzeWith(metricMap([20, 22, 25, 30, 70, Number.POSITIVE_INFINITY])),
    },
    {
      id: 'metric-empty-series',
      expected: {
        throws: true,
        errorName: 'AnalysisInputError',
        errorCode: 'ANALYSIS_INPUT_ERROR',
        messageIncludes: 'metrics.db[0] must carry at least one sample',
      },
      run: () => {
        const metrics = metricMap(RAMP);
        metrics.set('db', [
          { label: 'cpu', timestamps: [], values: new Float64Array(0), unit: '' },
        ]);
        return analyzeWith(metrics);
      },
    },
    {
      id: 'metric-length-mismatch',
      expected: {
        throws: true,
        errorName: 'AnalysisInputError',
        errorCode: 'ANALYSIS_INPUT_ERROR',
        messageIncludes: 'metrics.db[0] has 6 timestamps but 5 values; length must match',
      },
      run: () => {
        const metrics = metricMap(RAMP);
        metrics.set('db', [
          {
            label: 'cpu',
            timestamps: [...TIMESTAMPS],
            values: Float64Array.from([20, 22, 25, 30, 70]),
            unit: '',
          },
        ]);
        return analyzeWith(metrics);
      },
    },
    {
      id: 'metric-non-numeric-value',
      expected: {
        throws: true,
        errorName: 'AnalysisInputError',
        errorCode: 'ANALYSIS_INPUT_ERROR',
        messageIncludes: 'metrics.db[0].values[5] must be a finite number, received a string',
      },
      run: () => {
        const metrics = new Map([
          ['gateway', [{ label: 'cpu', timestamps: TIMESTAMPS, values: FLAT, unit: '' }]],
          [
            'db',
            [
              {
                label: 'cpu',
                timestamps: TIMESTAMPS,
                // A programmatic caller is not restricted to the declared element type at runtime.
                values: [20, 22, 25, 30, 70, '96'],
                unit: '',
              },
            ],
          ],
        ]);
        return analyzeWith(metrics);
      },
    },
    {
      id: 'graph-nan-system-load',
      expected: {
        throws: true,
        errorName: 'AnalysisInputError',
        errorCode: 'ANALYSIS_INPUT_ERROR',
        messageIncludes: 'graph.systemLoad must be a finite number',
      },
      run: () => {
        const graph = { ...validGraph(), systemLoad: Number.NaN };
        return analyzeWith(metricMap(RAMP), graph);
      },
    },
    {
      id: 'graph-nan-edge-latency',
      expected: {
        throws: true,
        errorName: 'AnalysisInputError',
        errorCode: 'ANALYSIS_INPUT_ERROR',
        messageIncludes: 'graph.edges[0].p99Latency must be a finite number, received NaN',
      },
      run: () => {
        const graph = validGraph();
        return analyzeWith(metricMap(RAMP), {
          ...graph,
          edges: graph.edges.map((edge, index) =>
            index === 0 ? { ...edge, p99Latency: Number.NaN } : edge,
          ),
        });
      },
    },
    ...prunerRows.map((row): BoundaryCase => ({
      id: row.id,
      expected: {
        throws: true,
        errorName: 'KineticValidationError',
        errorCode: 'VALIDATION_ERROR',
        messageIncludes: row.verified,
      },
      run: () => new TreePruner(row.options),
    })),
    {
      id: 'empty-metric-map',
      expected: { throws: false, degraded: 'no-metrics' },
      run: () => analyzeWith(new Map(), validGraph()),
    },
    {
      id: 'edge-less-graph',
      expected: { throws: false, degraded: 'no-edges' },
      run: () => {
        const graph = buildCallGraph({
          nodes: [{ id: 'gateway' }, { id: 'db' }],
          edges: [],
          systemLoad: 0.5,
        });
        return analyzeWith(goodMetrics(), graph);
      },
    },
    {
      id: 'zero-variance-series',
      expected: { throws: false, degraded: null },
      run: () => analyzeWith(metricMap(FLAT)),
    },
    {
      id: 'valid-baseline-finite',
      expected: { throws: false, degraded: null, minRankedRows: 1 },
      run: () => analyzeWith(goodMetrics()),
    },
  ];
}

/**
 * Run the complete boundary matrix against the shipped API.
 *
 * @returns One observation per row, in fixed order, each with its `accepted` boolean.
 */
export async function runBoundaryMatrix(): Promise<readonly BoundaryObservation[]> {
  const rows: BoundaryObservation[] = [];
  for (const entry of boundaryCases()) {
    const observed = await capture(entry.run);
    rows.push({
      id: entry.id,
      expected: entry.expected,
      observed,
      accepted: matchesExpectation(entry.expected, observed),
    });
  }
  return rows;
}

/** Exported for the boundary unit tests: the expectation matcher, as a pure function. */
export function boundaryRowMatches(
  expected: BoundaryExpectation,
  observed: BoundaryObserved,
): boolean {
  return matchesExpectation(expected, observed);
}

/** Exported for the boundary unit tests: capture any thunk and report its outcome. */
export async function captureBoundaryOutcome(
  run: () => Promise<unknown> | unknown,
): Promise<BoundaryObserved> {
  return capture(run);
}
