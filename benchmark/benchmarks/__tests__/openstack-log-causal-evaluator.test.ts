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

/**
 * Verbatim TypeScript translation of the benchmark's published `_check_correct`
 * (`framework/baselines/evaluate.py`, evaluate.py:413-424). This is the oracle: our `isCorrect`
 * must agree with it on every input, because the accuracy we publish has to be the benchmark's
 * accuracy, not a friendlier variant of it.
 *
 * TWO faithfulness points, both found by executing the official Python source against our mirror
 * (a previous revision) rather than by translating it twice:
 *
 * 1. Python `len()` counts Unicode CODE POINTS, while JavaScript `s.length` counts UTF-16 CODE
 *    UNITS. For a non-BMP character (e.g. an emoji) those differ (len 😀 = 1 in Python, 2 in JS),
 *    so the `abs(len) <= 5` partial-match test diverges. The oracle therefore uses a code-point
 *    count (`[...s].length`), which is what the published evaluator actually does.
 * 2. The third clause: after `replace("-", "_")` the string `ceph-osd` can never be present (its
 *    hyphen is gone), so that clause is dead code in the published evaluator. A faithful mirror
 *    reproduces that behaviour, not "fix" it — otherwise it would report a higher score than the
 *    benchmark on a wrong-osd-id prediction.
 *
 * The oracle is checked against 28 golden labels captured by EXECUTING the official source below
 * (`officialSourceGoldenLabels`), so a shared mistranslation cannot hide behind agreeing copies.
 */
const codePointLength = (s: string): number => [...s].length;

const publishedCheckCorrect = (predicted: string, truth: string): boolean => {
  const p = predicted
    .toLowerCase()
    .replace(/-/g, '_')
    .replace(/\.service/g, '');
  const t = truth
    .toLowerCase()
    .replace(/-/g, '_')
    .replace(/\.service/g, '');
  if (p === t) return true;
  if ((t.includes(p) || p.includes(t)) && Math.abs(codePointLength(p) - codePointLength(t)) <= 5)
    return true;
  if (p.includes('ceph-osd') && t.includes('ceph-osd')) return true;
  return false;
};

/**
 * Golden labels obtained by EXECUTING `framework/baselines/evaluate.py::_check_correct` from the
 * OpenStack-RCA-Bench v2 artifact (Zenodo 20136820, md5 27c01c78...), not by hand translation.
 * The function body was extracted verbatim from the artifact and run under CPython 3.11. These
 * labels are the benchmark's own verdicts and are the independent truth our mirror must match.
 */
const officialSourceGoldenLabels: readonly {
  readonly p: string;
  readonly t: string;
  readonly expected: boolean;
}[] = [
  { p: 'grafana', t: 'grafana', expected: true },
  { p: 'nova-compute', t: 'nova_compute', expected: true },
  { p: 'grafana.service', t: 'grafana', expected: true },
  { p: 'CEPH-OSD-0', t: 'ceph-osd-0', expected: true },
  { p: 'nova_api', t: 'nova-api', expected: true },
  { p: 'heat-api', t: 'heat-api-cfn', expected: true },
  { p: 'heat', t: 'heat-api-cfn', expected: false },
  { p: 'a', t: 'abcde', expected: true },
  { p: 'a', t: 'abcdef', expected: true },
  { p: 'a', t: 'abcdefg', expected: false },
  { p: 'ceph-osd-0', t: 'ceph-osd-2', expected: false },
  { p: 'ceph-osd-0', t: 'ceph-osd-0', expected: true },
  { p: 'ceph-osd', t: 'ceph-osd-0', expected: true },
  { p: 'ceph-mon', t: 'ceph-mgr', expected: false },
  { p: 'ceph-mon', t: 'ceph-mon.service', expected: true },
  { p: 'keystone', t: 'nova-api', expected: false },
  { p: 'neutron', t: 'neutron-api', expected: true },
  { p: 'unknown', t: 'grafana', expected: false },
  { p: 'unknown', t: 'unknown', expected: true },
  { p: '', t: '', expected: true },
  { p: '', t: 'grafana', expected: false },
  { p: 'grafana.service', t: 'GRAFANA.SERVICE', expected: true },
  { p: 'ovn-northd', t: 'ovn-cluster-northd', expected: false },
  { p: 'aos-billing-worker', t: 'worker', expected: false },
  { p: 'placement', t: 'placement-api', expected: true },
  { p: 'nova-compute', t: 'nova', expected: false },
  { p: 'cinder', t: 'cinder-volume', expected: false },
  { p: 'glance-api', t: 'glance-api-internal', expected: false },
];

describe('isCorrect', () => {
  it('matches the benchmark normalisation for hyphen/underscore and .service', () => {
    expect(isCorrect('nova_compute', 'nova-compute')).toBe(true);
    expect(isCorrect('grafana.service', 'grafana')).toBe(true);
    expect(isCorrect('CEPH-OSD-0', 'ceph-osd-0')).toBe(true);
  });

  it('accepts the published near-length partial match', () => {
    expect(isCorrect('heat-api', 'heat-api-cfn')).toBe(true);
  });

  // RED (a previous revision): the published evaluator does NOT fold two different ceph-osd ids —
  // its "ceph-osd" clause is dead after `-`→`_`. Our live clause made this wrongly true.
  it('mirrors the published dead ceph-osd clause: two distinct osd ids are NOT a match', () => {
    expect(isCorrect('ceph-osd-0', 'ceph-osd-2')).toBe(
      publishedCheckCorrect('ceph-osd-0', 'ceph-osd-2'),
    );
    expect(isCorrect('ceph-osd-0', 'ceph-osd-2')).toBe(false);
  });

  it('agrees with the published check across a grid of service-name pairs', () => {
    const names = [
      'nova-compute',
      'nova_compute',
      'nova-api',
      'heat-api',
      'heat-api-cfn',
      'ceph-osd',
      'ceph-osd-0',
      'ceph-osd-2',
      'ceph-mon',
      'ceph-mgr',
      'keystone',
      'grafana.service',
      'aos-billing-worker',
      'worker',
      'unknown',
    ];
    for (const p of names) {
      for (const t of names) {
        expect(isCorrect(p, t)).toBe(publishedCheckCorrect(p, t));
      }
    }
  });

  it('refuses a false partial match with a large length gap', () => {
    expect(isCorrect('aos-billing-worker', 'worker')).toBe(false);
    expect(isCorrect('keystone', 'nova-api')).toBe(false);
  });

  // RED (a previous revision): the oracle must be checked against the official source's own verdicts,
  // otherwise a shared mistranslation (as the UTF-16 length bug was) hides behind agreeing copies.
  it('reproduces every golden label captured by executing the official evaluate.py', () => {
    for (const g of officialSourceGoldenLabels) {
      expect(publishedCheckCorrect(g.p, g.t)).toBe(g.expected);
      expect(isCorrect(g.p, g.t)).toBe(g.expected);
    }
  });

  // RED (a previous revision): Python len() counts code points, JS .length counts UTF-16 code units.
  // These labels were captured by executing the official source; a `.length`-based mirror scored
  // them false where the benchmark scores true. The mirror must count code points to stay faithful.
  it('counts Unicode code points in the partial-match length test, like Python len()', () => {
    const emoji = '\u{1F600}'; // U+1F600 GRINNING FACE: 1 code point, 2 UTF-16 code units.
    // 4 emoji + 'aaaa' = 8 code points / 12 UTF-16 units vs 'aaaa' = 4 / 4.
    // Official: containment true, gap 4 <= 5 -> true. A UTF-16 mirror sees gap 8 -> false.
    expect(isCorrect('aaaa', `${emoji.repeat(4)}aaaa`)).toBe(true);
    expect(publishedCheckCorrect('aaaa', `${emoji.repeat(4)}aaaa`)).toBe(true);
    // 4 emoji + 'ab' = 6 code points / 10 units vs 'ab' = 2 / 2. Gap 4 -> true officially.
    expect(isCorrect('ab', `${emoji.repeat(4)}ab`)).toBe(true);
    // 1 emoji vs 6 emoji = 1 vs 6 code points (gap 5 -> true) but 2 vs 12 UTF-16 units (gap 10).
    expect(isCorrect(emoji, emoji.repeat(6))).toBe(true);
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
