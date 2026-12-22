/**
 * Host-facing contract: pre-flight validation and the self-describing engine (issue #1).
 *
 * A host adapter integrates through the documented JSON documents and the one-line API.
 * Two facts it must be able to rely on before calling: whether an input is analysable
 * (`validateCallGraph` / `validateMetricMap`) and what the engine promises about its
 * output (`describe`). The drift guards at the bottom pin the descriptions to the real
 * type union and the real scoring-term list, so documentation can never age silently.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  describe as describeEngine,
  validateCallGraph,
  validateMetricMap,
} from '../../contract.js';
import { buildCallGraph, buildMetricMap } from '../../input.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

const validGraph = buildCallGraph({
  nodes: [{ id: 'gw' }, { id: 'db' }],
  edges: [{ from: 'gw', to: 'db', type: 'REST' }],
});
const validMetrics = buildMetricMap({
  db: [{ label: 'cpu', timestamps: [0, 1, 2], values: [1, 2, 3] }],
});

describe('validateCallGraph', () => {
  it('accepts the documented graph unchanged', () => {
    expect(validateCallGraph(validGraph)).toEqual({ ok: true, issues: [] });
  });

  it('refuses a value that is not an object, naming what arrived', () => {
    expect(validateCallGraph(null)).toEqual({
      ok: false,
      issues: ['graph must be a ServiceCallGraph, received null'],
    });
    expect(validateCallGraph([]).ok).toBe(false);
    expect(validateCallGraph('graph').issues[0]).toContain('received a string');
  });

  it('names graph.nodes when a plain object is passed where a Map is required', () => {
    const document = { nodes: { gw: { id: 'gw' } }, edges: [], systemLoad: 0.5 };
    const result = validateCallGraph(document);
    expect(result.ok).toBe(false);
    expect(result.issues[0]).toContain('graph.nodes must be a Map');
  });

  it('names graph.edges when it is not an array', () => {
    const broken = { ...validGraph, edges: 'gw->db' };
    expect(validateCallGraph(broken).issues[0]).toContain('graph.edges must be an array');
  });

  it('names an edge that is not an edge, by index', () => {
    const broken = { ...validGraph, edges: ['gw->db'] };
    expect(validateCallGraph(broken).issues[0]).toContain('graph.edges[0] must be an object with');
  });

  it('names an edge endpoint that is not in the node set', () => {
    const broken = {
      ...validGraph,
      edges: [
        { from: 'gw', to: 'replica-db', type: 'REST', callRate: 1, p99Latency: 1, errorRate: 0 },
      ],
    };
    expect(validateCallGraph(broken).issues[0]).toContain("graph.edges[0].to names 'replica-db'");
  });

  it('names systemLoad when it is missing or not finite', () => {
    const { systemLoad: _omit, ...rest } = validGraph;
    expect(validateCallGraph(rest).issues[0]).toContain('graph.systemLoad must be a finite number');
    expect(validateCallGraph({ ...validGraph, systemLoad: Number.NaN }).ok).toBe(false);
  });

  it('reports an edge-less graph as not analysable, instead of letting the pipeline throw', () => {
    const degenerate = buildCallGraph({ nodes: [{ id: 'svc-a' }], edges: [] });
    const result = validateCallGraph(degenerate);
    expect(result.ok).toBe(false);
    expect(result.issues[0]).toContain('graph.edges is empty');
  });

  it('reports an empty node set as not analysable', () => {
    const empty = { nodes: new Map(), edges: [], systemLoad: 0.5 };
    expect(validateCallGraph(empty).issues[0]).toContain('graph.nodes is empty');
  });
});

describe('validateMetricMap', () => {
  it('accepts a valid metric map', () => {
    expect(validateMetricMap(validMetrics)).toEqual({ ok: true, issues: [] });
  });

  it('names metrics when it is not a Map', () => {
    const result = validateMetricMap({ db: [] });
    expect(result.ok).toBe(false);
    expect(result.issues[0]).toContain('metrics must be a Map');
  });

  it('reports an empty metric map as not analysable', () => {
    const result = validateMetricMap(new Map());
    expect(result.ok).toBe(false);
    expect(result.issues[0]).toContain('metrics is empty');
  });
});

describe('describe (the self-describing engine)', () => {
  const info = describeEngine();

  it('reports the published name and the manifest version', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
    };
    expect(info.name).toBe('@agentix-e/micro-kinetic');
    expect(info.version).toBe(manifest.version);
  });

  it('ships a minimal runnable example', () => {
    expect(info.example).toContain('buildCallGraph');
    expect(info.example).toContain('buildMetricMap');
    expect(info.example).toContain('analyze');
  });

  it('documents the input schema facts a host must satisfy', () => {
    expect(info.inputs.callGraph).toContain('nodes');
    expect(info.inputs.callGraph).toContain('systemLoad');
    expect(info.inputs.metrics).toContain('timestamps');
    expect(info.inputs.metrics).toContain('NaN');
  });

  it('documents the output contract and the confidence/ordering semantics', () => {
    expect(info.outputs.rootCause).toContain('finalScore');
    expect(info.outputs.rootCause).toContain('terms');
    expect(info.confidence).toContain('[0, 1]');
    expect(info.confidence).toContain('finalScore');
    expect(info.ordering).toContain('serviceId');
    expect(info.topK).toContain('upper bound');
    expect(info.inputs.metrics).toContain('missing from the map is tolerated');
  });

  it('describes all four scenarios', () => {
    expect(info.scenarios.map((s) => s.name)).toEqual(['acute', 'chronic', 'alert-storm', 'full']);
    for (const scenario of info.scenarios) {
      expect(scenario.stages.length).toBeGreaterThan(0);
      expect(scenario.useCase.length).toBeGreaterThan(0);
    }
  });

  it('describes every fault category the core type declares (no drift)', () => {
    const src = readFileSync(join(ROOT, 'src/core/types/faults.ts'), 'utf8');
    const block = /export type FaultCategory =([\s\S]*?);/.exec(src)?.[1] ?? '';
    const declared = [...block.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]!);
    expect(declared.length).toBeGreaterThan(0);
    expect(info.faultTypes.map((t) => t.category).sort()).toEqual([...declared].sort());
    for (const fault of info.faultTypes) expect(fault.meaning.length).toBeGreaterThan(0);
  });

  it('describes every scoring term the pruner actually builds (no drift)', () => {
    const src = readFileSync(join(ROOT, 'src/tree/pruning/pruner.ts'), 'utf8');
    const built = [...src.matchAll(/buildTerm\(\s*'([A-Za-z0-9_]+)'/g)].map((m) => m[1]!);
    expect(built.length).toBeGreaterThan(0);
    expect(info.scoreTerms.map((t) => t.name).sort()).toEqual([...new Set(built)].sort());
    for (const term of info.scoreTerms) expect(term.meaning.length).toBeGreaterThan(0);
  });
});
