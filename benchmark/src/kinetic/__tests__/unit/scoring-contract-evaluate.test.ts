/**
 * Probe checks and observation collection for the deterministic scoring contract.
 *
 * The check function is exercised directly with synthetic rankings so every refusal branch — inconsistent
 * order, a missing or drifted score, duplicate ids, rising scores, over-width output, non-finite values — is
 * pinned, and observation collection is then run through the real engine on the shipped fixture.
 *
 * @module __tests__/unit/scoring-contract-evaluate
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../../scoring-contract/digest.js';
import {
  collectObservations,
  evaluateRankedChecks,
  type RankedMeasurement,
} from '../../scoring-contract/evaluate.js';
import { parseScoringContract, type ScoringProbe } from '../../scoring-contract/schema.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** A probe expectation used to drive `evaluateRankedChecks` with synthetic rows. */
function probe(overrides: Partial<ScoringProbe['expected']> = {}): ScoringProbe {
  return {
    id: 'synthetic',
    description: 'synthetic',
    scenario: 'acute',
    topK: 2,
    input: { graph: {}, metrics: {} },
    expected: {
      order: ['svc', 'other'],
      scores: { svc: 0.5 },
      invariants: ['finite', 'unique', 'non-increasing', 'within-top-k'],
      ...overrides,
    },
  };
}

const row = (serviceId: string, finalScore: number, confidence = 0.25): RankedMeasurement => ({
  serviceId,
  finalScore,
  confidence,
});

describe('evaluateRankedChecks', () => {
  it('accepts a ranking that satisfies order, scores and every invariant', () => {
    const result = evaluateRankedChecks([row('svc', 0.5), row('other', 0.2)], probe(), 1e-9);
    expect(result.checks).toEqual({
      order: true,
      scores: true,
      finite: true,
      unique: true,
      'non-increasing': true,
      'within-top-k': true,
    });
    expect(result.nonFiniteRows).toBe(0);
    expect(result.scoreMaxAbsError).toBe(0);
    expect(result.failures).toEqual([]);
  });

  it('treats an absent score pin as satisfied with no measured error', () => {
    const expectation = probe();
    delete (expectation.expected as { scores?: unknown }).scores;
    const result = evaluateRankedChecks([row('svc', 0.5), row('other', 0.2)], expectation, 1e-9);
    expect(result.checks.scores).toBe(true);
    expect(result.scoreMaxAbsError).toBeNull();
  });

  it('reports a wrong order with both sequences', () => {
    const result = evaluateRankedChecks([row('other', 0.6), row('svc', 0.1)], probe(), 1e-9);
    expect(result.checks.order).toBe(false);
    expect(result.failures[0]).toBe('order: expected [svc, other] got [other, svc]');
  });

  it('reports a missing pinned service, a drifted score and tracks the largest error', () => {
    const missing = evaluateRankedChecks(
      [row('other', 0.2)],
      probe({ order: ['other'], scores: { svc: 0.5 } }),
      1e-9,
    );
    expect(missing.checks.scores).toBe(false);
    expect(missing.failures).toContain("scores: missing 'svc'");
    expect(missing.scoreMaxAbsError).toBeNull();

    const drifted = evaluateRankedChecks(
      [row('svc', 0.52), row('other', 0.2)],
      probe({ scores: { svc: 0.5, other: 0.25 } }),
      1e-9,
    );
    expect(drifted.checks.scores).toBe(false);
    expect(drifted.failures[0]).toContain("'svc' expected 0.5, error");
    expect(drifted.failures[0]).toContain('> tolerance 1e-9');
    expect(drifted.scoreMaxAbsError).toBeCloseTo(0.02, 12);

    const within = evaluateRankedChecks(
      [row('svc', 0.5000000004), row('other', 0.2)],
      probe({ scores: { svc: 0.5 } }),
      1e-9,
    );
    expect(within.checks.scores).toBe(true);
    expect(within.scoreMaxAbsError).toBeCloseTo(4e-10, 14);
  });

  it('counts non-finite rows and reports duplicate, rising and over-wide rankings', () => {
    const nonFinite = evaluateRankedChecks(
      [row('svc', Number.NaN), row('other', 0.2, Number.POSITIVE_INFINITY)],
      probe(),
      1e-9,
    );
    expect(nonFinite.checks.finite).toBe(false);
    expect(nonFinite.nonFiniteRows).toBe(2);
    expect(nonFinite.failures).toContain('finite: 2 row(s) carry a non-finite value');

    const duplicate = evaluateRankedChecks([row('svc', 0.5), row('svc', 0.4)], probe(), 1e-9);
    expect(duplicate.checks.unique).toBe(false);
    expect(duplicate.failures).toContain('unique: duplicate service id in [svc, svc]');

    const rising = evaluateRankedChecks(
      [row('svc', 0.5), row('other', 0.7)],
      probe({ scores: undefined }),
      1e-9,
    );
    expect(rising.checks['non-increasing']).toBe(false);
    expect(rising.failures).toContain('non-increasing: scores rise along the ranking');

    const wide = evaluateRankedChecks(
      [row('svc', 0.5), row('other', 0.2), row('third', 0.1)],
      { ...probe(), topK: 1 },
      1e-9,
    );
    expect(wide.checks['within-top-k']).toBe(false);
    expect(wide.failures).toContain('within-top-k: 3 rows for topK 1');
  });
});

describe('collectObservations on the shipped fixture', () => {
  it('accepts every probe and boundary row, scans the core, and is byte-identical across passes', async () => {
    const contract = parseScoringContract(
      JSON.parse(readFileSync(join(ROOT, 'fixtures', 'scoring-contract.v1.json'), 'utf8')),
    );
    const first = await collectObservations(contract, { root: ROOT });
    const second = await collectObservations(contract, { root: ROOT });
    expect(canonicalJson(second)).toBe(canonicalJson(first));
    expect(first.probes.every((entry) => entry.accepted)).toBe(true);
    expect(first.boundary.every((entry) => entry.accepted)).toBe(true);
    expect(first.hostBoundary.violations).toEqual([]);
    expect(first.hostBoundary.scannedFiles).toBeGreaterThan(70);
  }, 30_000);

  it('records malformed probe input as a failed observation instead of throwing', async () => {
    const contract = parseScoringContract({
      schemaVersion: 'scoring-contract/v1',
      tolerance: { scoreAbs: 1e-9 },
      probes: [
        {
          id: 'bad-input',
          description: 'graph document without nodes',
          topK: 1,
          input: { graph: {}, metrics: {} },
          expected: { order: [] },
        },
      ],
    });
    const observations = await collectObservations(contract, { root: ROOT });
    const observation = observations.probes[0]!;
    expect(observation.accepted).toBe(false);
    expect(observation.ranked).toEqual([]);
    expect(observation.failures[0]).toMatch(/^input: /);
    expect(Object.values(observation.checks).every((value) => value === false)).toBe(true);
    expect(observation.scoreMaxAbsError).toBeNull();
  }, 30_000);

  it('marks a probe whose order or score pin disagrees as not accepted', async () => {
    const fixture = JSON.parse(
      readFileSync(join(ROOT, 'fixtures', 'scoring-contract.v1.json'), 'utf8'),
    );
    const probeDoc = fixture.probes[0];
    probeDoc.expected = {
      ...probeDoc.expected,
      order: ['payment', 'postgres'],
      scores: { postgres: 0.1 },
    };
    const contract = parseScoringContract({
      schemaVersion: 'scoring-contract/v1',
      tolerance: { scoreAbs: 1e-6 },
      probes: [probeDoc],
    });
    const observations = await collectObservations(contract, { root: ROOT });
    const observation = observations.probes[0]!;
    expect(observation.accepted).toBe(false);
    expect(observation.failures.some((line) => line.startsWith('order:'))).toBe(true);
    expect(observation.failures.some((line) => line.startsWith('scores:'))).toBe(true);
  }, 30_000);
});
