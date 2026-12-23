/**
 * Double-run verification of the deterministic scoring contract.
 *
 * Two evaluations are collected independently and compared as canonical JSON bytes, not as deep equality:
 * deep equality would accept a difference in key order or a value normalised by the comparison, while the
 * contract's promise is that a replay produces the SAME bytes. The digest is the SHA-256 of those bytes and
 * is reported with the evidence so a reader can pin exactly which measurement was taken.
 *
 * @module scoring-contract/verify
 */

import type { BoundaryObservation } from './boundary.js';
import { canonicalJson, sha256Hex } from './digest.js';
import {
  buildEvidence,
  collectObservations,
  type ScoringEvidence,
  type ScoringObservations,
} from './evaluate.js';
import { measureObservations } from './metrics.js';
import { parseScoringContract } from './schema.js';
import { buildThresholds, type ThresholdResult } from './thresholds.js';

/** The verdict of one contract verification. */
export interface ScoringContractVerdict {
  /** True only when every row of the threshold table passed. */
  readonly accepted: boolean;
  /** SHA-256 of the first pass's canonical observations. */
  readonly digest: string;
  /** Whether the two independent passes produced byte-identical canonical JSON. */
  readonly byteIdentical: boolean;
  /** The evaluated threshold table. */
  readonly thresholds: readonly ThresholdResult[];
  /** The full replayable evidence document (without timestamps or paths). */
  readonly evidence: ScoringEvidence;
  /** One deterministic diagnostic per violation; empty when accepted. */
  readonly failures: readonly string[];
}

/** Format a boundary row for a failure diagnostic. */
function describeBoundaryFailure(row: BoundaryObservation): string {
  return `boundary ${row.id}: expected ${canonicalJson(row.expected)}, observed ${canonicalJson(row.observed)}`;
}

/** Collect every failed threshold, probe, boundary row and host violation as a diagnostic line. */
function describeFailures(
  observations: ScoringObservations,
  thresholds: readonly ThresholdResult[],
  byteIdentical: boolean,
): string[] {
  const failures: string[] = [];
  if (!byteIdentical) failures.push('determinism: the two passes produced different bytes');
  for (const threshold of thresholds) {
    if (!threshold.accepted) {
      failures.push(
        `threshold ${threshold.dimension}: actual ${threshold.actual} failed ${threshold.comparator} ${threshold.threshold}`,
      );
    }
  }
  for (const probe of observations.probes) {
    if (!probe.accepted) failures.push(`probe ${probe.id}: ${probe.failures.join('; ')}`);
  }
  for (const row of observations.boundary) {
    if (!row.accepted) failures.push(describeBoundaryFailure(row));
  }
  for (const violation of observations.hostBoundary.violations) {
    failures.push(`hostBoundary ${violation.file}: ${violation.rule}: ${violation.detail}`);
  }
  return failures;
}

/**
 * Validate a contract document, evaluate it twice, and judge the observations against the threshold table.
 *
 * @param contractValue - Parsed JSON value or an already-parsed contract.
 * @param options - `root` is the repository root the host-boundary scan walks (default: cwd).
 * @returns The verdict, including the evidence document and failures.
 * @throws {ScoringContractError} When the contract document itself is malformed.
 */
export async function verifyScoringContract(
  contractValue: unknown,
  options: { readonly root?: string } = {},
): Promise<ScoringContractVerdict> {
  const contract = parseScoringContract(contractValue);
  const first = await collectObservations(contract, { root: options.root });
  const second = await collectObservations(contract, { root: options.root });
  const firstBytes = canonicalJson(first);
  const secondBytes = canonicalJson(second);
  const byteIdentical = firstBytes === secondBytes;
  const digest = sha256Hex(firstBytes);
  const metrics = measureObservations(first, contract, byteIdentical ? 1 : 0);
  const thresholds = buildThresholds(metrics, contract.tolerance.scoreAbs);
  const evidence = buildEvidence(contract.schemaVersion, first, thresholds, {
    byteIdentical,
    digest,
  });
  const failures = describeFailures(first, thresholds, byteIdentical);
  return {
    accepted: thresholds.every((threshold) => threshold.accepted) && byteIdentical,
    digest,
    byteIdentical,
    thresholds,
    evidence,
    failures,
  };
}
