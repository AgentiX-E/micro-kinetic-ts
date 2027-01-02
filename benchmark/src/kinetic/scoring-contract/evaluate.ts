/**
 * Deterministic collection of the scoring contract's observations.
 *
 * Each probe runs through the SAME public entry a host calls — `analyzeDetailed` from the documented graph
 * and metric documents — not through an internal scoring shortcut, so what the evidence pins is the product
 * surface rather than a re-implementation of it. The observation carries only values that are functions of
 * the input: no timestamps, no durations, no paths. Duration fields from the pipeline are dropped on
 * purpose; they are instrumentation, not a measurement the contract can compare byte-for-byte.
 *
 * @module scoring-contract/evaluate
 */

import { resolve } from 'node:path';

import type { RootCauseResult } from '../../core/index.js';
import { buildCallGraph, buildMetricMap } from '../input.js';
import { analyzeDetailed } from '../scenarios.js';
import { runBoundaryMatrix, type BoundaryObservation } from './boundary.js';
import { canonicalJson, sha256Hex } from './digest.js';
import { scanHostBoundary, type HostBoundaryReport } from './host-boundary.js';
import { SCORING_CONTRACT_SCHEMA_VERSION, type ScoringContract } from './schema.js';
import type { ThresholdResult } from './thresholds.js';

/** Version of the observation shape (the hashed, replayable measurement). */
export const SCORING_OBSERVATIONS_SCHEMA_VERSION = 'scoring-observations/v1';

/** Version of the evidence document (observations + determinism + thresholds). */
export const SCORING_EVIDENCE_SCHEMA_VERSION = 'scoring-evidence/v1';

/** Decimal places every score in the evidence is quantized to. */
export const EVIDENCE_SCORE_DECIMALS = 9;

/** A ranking entry with raw numeric values, before evidence serialization. */
export interface RankedMeasurement {
  readonly serviceId: string;
  readonly finalScore: number;
  readonly confidence: number;
}

/** A ranking entry as serialized: non-finite numbers become their literal name (`"NaN"`, `"Infinity"`). */
export interface EvidenceRankedRow {
  readonly serviceId: string;
  readonly finalScore: number | string;
  readonly confidence: number | string;
}

/** The six checks each probe reports. */
export interface ProbeChecks {
  readonly order: boolean;
  readonly scores: boolean;
  readonly finite: boolean;
  readonly unique: boolean;
  readonly 'non-increasing': boolean;
  readonly 'within-top-k': boolean;
}

/** One probe's deterministic observation. */
export interface ProbeObservation {
  readonly id: string;
  readonly inputDigest: string;
  readonly ranked: readonly EvidenceRankedRow[];
  readonly checks: ProbeChecks;
  readonly nonFiniteRows: number;
  readonly scoreMaxAbsError: number | null;
  readonly failures: readonly string[];
  readonly accepted: boolean;
}

/** Everything one evaluation of the contract observed. */
export interface ScoringObservations {
  readonly schemaVersion: typeof SCORING_OBSERVATIONS_SCHEMA_VERSION;
  readonly probes: readonly ProbeObservation[];
  readonly boundary: readonly BoundaryObservation[];
  readonly hostBoundary: HostBoundaryReport;
}

/** Determinism verdict from two evaluations of the same contract. */
export interface DeterminismEvidence {
  readonly byteIdentical: boolean;
  readonly digest: string;
}

/** The full replayable evidence document. */
export interface ScoringEvidence {
  readonly schemaVersion: typeof SCORING_EVIDENCE_SCHEMA_VERSION;
  readonly contractVersion: string;
  readonly determinism: DeterminismEvidence;
  readonly observations: ScoringObservations;
  readonly thresholds: readonly ThresholdResult[];
}

/** Round a finite number to evidence precision; keep non-finite values visible as their name. */
function serializeNumber(value: number): number | string {
  return Number.isFinite(value) ? Number(value.toFixed(EVIDENCE_SCORE_DECIMALS)) : String(value);
}

/** Highest absolute error among the expected scores the ranking contained. */
function scoreError(
  ranked: readonly RankedMeasurement[],
  expected: Readonly<Record<string, number>> | undefined,
  tolerance: number,
): { readonly sorted: boolean; readonly maxAbsError: number | null; readonly failure?: string } {
  if (expected === undefined) return { sorted: true, maxAbsError: null };
  let maxAbsError: number | null = null;
  for (const [serviceId, want] of Object.entries(expected)) {
    const row = ranked.find((candidate) => candidate.serviceId === serviceId);
    if (row === undefined) {
      return { sorted: false, maxAbsError, failure: `scores: missing '${serviceId}'` };
    }
    const error = Math.abs(row.finalScore - want);
    maxAbsError = maxAbsError === null ? error : Math.max(maxAbsError, error);
    if (!(error <= tolerance)) {
      return {
        sorted: false,
        maxAbsError,
        failure: `scores: '${serviceId}' expected ${want}, error ${error} > tolerance ${tolerance}`,
      };
    }
  }
  return { sorted: true, maxAbsError };
}

/**
 * Score the six checks over one ranking and describe every failed one.
 *
 * Exported for unit tests so every refusal branch — a wrong order, a missing or drifted score, a duplicate
 * id, a rising score, too many rows — is exercised with a synthetic ranking rather than waited for.
 */
export function evaluateRankedChecks(
  ranked: readonly RankedMeasurement[],
  probe: ScoringContract['probes'][number],
  tolerance: number,
): {
  readonly checks: ProbeChecks;
  readonly nonFiniteRows: number;
  readonly scoreMaxAbsError: number | null;
  readonly failures: readonly string[];
} {
  const failures: string[] = [];
  const expectedOrder = probe.expected.order;
  const actualOrder = ranked.map((row) => row.serviceId);
  const order =
    actualOrder.length === expectedOrder.length &&
    actualOrder.every((serviceId, index) => serviceId === expectedOrder[index]);
  if (!order) {
    failures.push(`order: expected [${expectedOrder.join(', ')}] got [${actualOrder.join(', ')}]`);
  }
  const errors = scoreError(ranked, probe.expected.scores, tolerance);
  const scores = errors.sorted;
  if (errors.failure !== undefined) failures.push(errors.failure);
  const nonFiniteRows = ranked.filter(
    (row) => !Number.isFinite(row.finalScore) || !Number.isFinite(row.confidence),
  ).length;
  const finite = nonFiniteRows === 0;
  if (!finite) failures.push(`finite: ${nonFiniteRows} row(s) carry a non-finite value`);
  const unique = new Set(actualOrder).size === actualOrder.length;
  if (!unique) failures.push(`unique: duplicate service id in [${actualOrder.join(', ')}]`);
  const nonIncreasing = ranked.every(
    (row, index) => index === 0 || row.finalScore <= ranked[index - 1]!.finalScore,
  );
  if (!nonIncreasing) failures.push('non-increasing: scores rise along the ranking');
  const withinTopK = ranked.length <= probe.topK;
  if (!withinTopK) failures.push(`within-top-k: ${ranked.length} rows for topK ${probe.topK}`);
  const checks: ProbeChecks = {
    order,
    scores,
    finite,
    unique,
    'non-increasing': nonIncreasing,
    'within-top-k': withinTopK,
  };
  return { checks, nonFiniteRows, scoreMaxAbsError: errors.maxAbsError, failures };
}

/** Convert engine rows into raw measurements before checks and serialization. */
function measureRows(results: readonly RootCauseResult[]): RankedMeasurement[] {
  return results.map((row) => ({
    serviceId: row.serviceId,
    finalScore: row.finalScore ?? Number.NaN,
    confidence: row.confidence,
  }));
}

/** Observe one probe; malformed probe input becomes a failed observation rather than an exception. */
async function observeProbe(
  probe: ScoringContract['probes'][number],
  tolerance: number,
): Promise<ProbeObservation> {
  const inputDigest = sha256Hex(canonicalJson(probe.input));
  let ranked: RankedMeasurement[];
  try {
    const graph = buildCallGraph(probe.input.graph);
    const metrics = buildMetricMap(probe.input.metrics);
    const result = await analyzeDetailed(graph, metrics, {
      scenario: probe.scenario,
      topK: probe.topK,
    });
    ranked = measureRows(result.rootCauses);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const checks: ProbeChecks = {
      order: false,
      scores: false,
      finite: false,
      unique: false,
      'non-increasing': false,
      'within-top-k': false,
    };
    return {
      id: probe.id,
      inputDigest,
      ranked: [],
      checks,
      nonFiniteRows: 0,
      scoreMaxAbsError: null,
      failures: [`input: ${message}`],
      accepted: false,
    };
  }
  const { checks, nonFiniteRows, scoreMaxAbsError, failures } = evaluateRankedChecks(
    ranked,
    probe,
    tolerance,
  );
  const accepted =
    checks.order &&
    checks.scores &&
    probe.expected.invariants.every((invariant) => checks[invariant]);
  return {
    id: probe.id,
    inputDigest,
    ranked: ranked.map((row) => ({
      serviceId: row.serviceId,
      finalScore: serializeNumber(row.finalScore),
      confidence: serializeNumber(row.confidence),
    })),
    checks,
    nonFiniteRows,
    scoreMaxAbsError,
    failures,
    accepted,
  };
}

/**
 * Evaluate every probe, the degenerate-input matrix and the host-boundary scan once.
 *
 * @param contract - Parsed scoring contract.
 * @param options - `root` is the repository root the host-boundary scan walks (default: cwd).
 * @returns The deterministic observations, ready to be canonicalised and digested.
 */
export async function collectObservations(
  contract: ScoringContract,
  options: { readonly root?: string } = {},
): Promise<ScoringObservations> {
  const probes: ProbeObservation[] = [];
  for (const probe of contract.probes) {
    probes.push(await observeProbe(probe, contract.tolerance.scoreAbs));
  }
  const boundary = await runBoundaryMatrix();
  const hostBoundary = scanHostBoundary(resolve(options.root ?? process.cwd()));
  return {
    schemaVersion: SCORING_OBSERVATIONS_SCHEMA_VERSION,
    probes,
    boundary,
    hostBoundary,
  };
}

/** Compose the evidence document from the observations, thresholds and determinism verdict. */
export function buildEvidence(
  contractVersion: string,
  observations: ScoringObservations,
  thresholds: readonly ThresholdResult[],
  determinism: DeterminismEvidence,
): ScoringEvidence {
  return {
    schemaVersion: SCORING_EVIDENCE_SCHEMA_VERSION,
    contractVersion,
    determinism,
    observations,
    thresholds,
  };
}

/** The contract version literal, re-exported for evidence writers that do not import the schema module. */
export { SCORING_CONTRACT_SCHEMA_VERSION };
