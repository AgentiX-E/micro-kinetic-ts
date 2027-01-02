/**
 * Public regression fixture (issue #1, request 6).
 *
 * `fixtures/public-regression.json` pins a small deterministic case (graph + metric
 * windows + expected top-k) that a downstream host can reuse to detect ranking changes.
 * The engine must reproduce the documented order and must be deterministic across runs.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildCallGraph, buildMetricMap } from '../../input.js';
import { analyzeDetailed, type AnalyzeOptions } from '../../scenarios.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

interface Fixture {
  readonly name: string;
  readonly scenario: 'acute' | 'chronic' | 'alert-storm' | 'full';
  readonly topK: number;
  readonly graph: unknown;
  readonly metrics: unknown;
  readonly expectedRootCauses: ReadonlyArray<{ readonly serviceId: string; readonly rank: number }>;
}

const fixture = JSON.parse(
  readFileSync(join(ROOT, 'fixtures', 'public-regression.json'), 'utf8'),
) as Fixture;

function options(): AnalyzeOptions {
  return { scenario: fixture.scenario, topK: fixture.topK };
}

describe('public regression fixture', () => {
  it('ranks the expected top-k on the documented graph and metric windows', async () => {
    const result = await analyzeDetailed(
      buildCallGraph(fixture.graph),
      buildMetricMap(fixture.metrics),
      options(),
    );

    expect(result.degraded).toBeUndefined();
    expect(result.rootCauses.map((r) => ({ serviceId: r.serviceId, rank: r.rank }))).toEqual(
      fixture.expectedRootCauses,
    );
  });

  it('is deterministic: two runs produce the same ordering and scores', async () => {
    const graph = buildCallGraph(fixture.graph);
    const metrics = buildMetricMap(fixture.metrics);
    const first = await analyzeDetailed(graph, metrics, options());
    const second = await analyzeDetailed(graph, metrics, options());

    expect(second.rootCauses.map((r) => r.serviceId)).toEqual(
      first.rootCauses.map((r) => r.serviceId),
    );
    expect(second.rootCauses.map((r) => r.finalScore)).toEqual(
      first.rootCauses.map((r) => r.finalScore),
    );
  });

  it('reports terms for the head that sum to finalScore', async () => {
    const result = await analyzeDetailed(
      buildCallGraph(fixture.graph),
      buildMetricMap(fixture.metrics),
      options(),
    );
    const head = result.rootCauses[0];
    expect(head).toBeDefined();
    const sum = head!.terms!.reduce((acc, term) => acc + term.contribution, 0);
    expect(sum).toBeCloseTo(head!.finalScore!, 10);
  });
});
