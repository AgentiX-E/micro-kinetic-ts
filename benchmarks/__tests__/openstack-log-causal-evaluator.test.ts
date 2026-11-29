/**
 * Tests for the reproducible OpenStack corpus evaluator. `evaluateCorpus` is the seam between the
 * deterministic ranker and the benchmark's ground truth, so its normalisation must match the
 * published `_check_correct` exactly — otherwise the number we report is not the benchmark's.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  evaluateCorpus,
  formatReport,
  isCorrect,
  runCorpus,
  type Incident,
} from '../src/run-openstack-log-causal.js';

const incident = (
  id: string,
  truth: string,
  logs: string,
  scenario = 'service-stop',
): Incident => ({
  id,
  true: truth,
  scenario,
  logs,
});

describe('isCorrect', () => {
  it('matches the benchmark normalisation for hyphen/underscore and .service', () => {
    expect(isCorrect('nova_compute', 'nova-compute')).toBe(true);
    expect(isCorrect('grafana.service', 'grafana')).toBe(true);
    expect(isCorrect('CEPH-OSD-0', 'ceph-osd-0')).toBe(true);
  });

  it('accepts the published near-length partial match', () => {
    expect(isCorrect('heat-api', 'heat-api-cfn')).toBe(true);
  });

  it('accepts any ceph-osd predicted against any ceph-osd truth', () => {
    expect(isCorrect('ceph-osd-0', 'ceph-osd-2')).toBe(true);
  });

  it('refuses a false partial match with a large length gap', () => {
    expect(isCorrect('aos-billing-worker', 'worker')).toBe(false);
    expect(isCorrect('keystone', 'nova-api')).toBe(false);
  });
});

describe('evaluateCorpus', () => {
  it('scores a mixed corpus and groups by scenario', () => {
    const corpus = [
      incident('A', 'grafana', 'tripleo_grafana.service: Deactivated successfully.'),
      incident(
        'B',
        'keystone',
        'Server keystone_admin_be/host is DOWN, reason: Layer4 timeout',
        'port-block',
      ),
      incident('C', 'redis', 'container health_status abc', 'service-stop'),
    ];
    const r = evaluateCorpus(corpus);
    expect(r.total).toBe(3);
    expect(r.correct).toBe(2);
    expect(r.accuracy).toBeCloseTo(2 / 3);
    expect(r.byScenario['service-stop']).toEqual({ correct: 1, total: 2 });
    expect(r.byScenario['port-block']).toEqual({ correct: 1, total: 1 });
    expect(r.wrong.map((w) => w.id)).toEqual(['C']);
  });

  it('returns a zero accuracy for an empty corpus instead of dividing by zero', () => {
    const r = evaluateCorpus([]);
    expect(r.accuracy).toBe(0);
    expect(r.byScenario).toEqual({});
  });

  it('defaults a missing scenario to the unknown bucket', () => {
    const r = evaluateCorpus([incident('A', 'grafana', 'x', '')]);
    expect(r.byScenario['unknown']).toEqual({ correct: 0, total: 1 });
  });
});

describe('runCorpus', () => {
  it('reads a real corpus file and returns the same report as the in-memory evaluator', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osc-ranker-'));
    try {
      const file = join(dir, 'corpus.json');
      writeFileSync(
        file,
        JSON.stringify([
          incident('A', 'grafana', 'tripleo_grafana.service: Deactivated successfully.'),
        ]),
      );
      expect(runCorpus(file)).toEqual(
        formatReport(
          evaluateCorpus([
            incident('A', 'grafana', 'tripleo_grafana.service: Deactivated successfully.'),
          ]),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('formatReport', () => {
  it('renders the accuracy header, the per-scenario rows and every wrong case', () => {
    const r = evaluateCorpus([
      incident('A', 'grafana', 'tripleo_grafana.service: Deactivated successfully.'),
      incident('B', 'redis', 'container health_status abc', 'service-stop'),
    ]);
    const lines = formatReport(r);
    expect(lines[0]).toBe('CAUSAL RANKER: 1/2 = 50.0 %');
    expect(lines).toContain('  service-stop: 1/2');
    expect(lines).toContain('  B: redis -> unknown (service-stop)');
  });

  it('renders an empty corpus with a zero header and no scenario rows', () => {
    expect(formatReport(evaluateCorpus([]))).toEqual(['CAUSAL RANKER: 0/0 = 0.0 %', 'wrong: 0']);
  });
});
