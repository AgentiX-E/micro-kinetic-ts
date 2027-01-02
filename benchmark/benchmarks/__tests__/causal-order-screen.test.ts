import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CandidateFingerprint, ChannelFingerprint } from '../../src/ai/agent/index.js';

import {
  causalCaseKey,
  causalLiteralGrid,
  causalLiteralLabel,
  causalScreen,
  conjunctionRow,
  literalHolds,
  parseRawCase,
  prepareCausalCases,
  RAW_CHUNK_BYTES,
  RAW_MAX_BYTES,
  rawServiceFeatures,
  reaches,
  readRawCasePrefix,
  singleRow,
  topologyOf,
  truncateBeforeLogs,
  type CausalFeatures,
  type CausalLiteral,
  type PreparedCausalAlternative,
  type PreparedCausalCase,
  type RawCase,
} from '../src/causal-order-screen.js';
import { joinReadbackCases, type ReadbackCase } from '../src/claim-verifier-readback.js';
import { discriminatorVerdict } from '../src/conjunction-discriminator.js';

function feat(partial: Partial<CausalFeatures> = {}): CausalFeatures {
  return {
    fpOnset: null,
    nout: 0,
    score: 0,
    rawOnset: null,
    rawNOnset: 0,
    rawMaxRel: 0,
    nseries: 0,
    depth: 0,
    outdeg: 0,
    indeg: 0,
    outMax: 0,
    inMax: 0,
    ...partial,
  };
}

function alt(
  service: string,
  features: Partial<CausalFeatures> = {},
  relation: { ancestor?: boolean; descendant?: boolean; direct?: boolean } = {},
): PreparedCausalAlternative {
  return {
    candidate: { service, rank: 1, score: features.score ?? 0, channels: [] },
    features: feat(features),
    ancestor: relation.ancestor ?? false,
    descendant: relation.descendant ?? false,
    direct: relation.direct ?? false,
  };
}

function pcase(
  headAccepted: boolean,
  accepted: readonly string[],
  alternatives: readonly PreparedCausalAlternative[],
  headFeatures: Partial<CausalFeatures> = {},
): PreparedCausalCase {
  return {
    head: { service: 'head', rank: 0, score: headFeatures.score ?? 0, channels: [] },
    headFeatures: feat(headFeatures),
    headAccepted,
    accepted: new Set(accepted),
    alternatives,
  };
}

function series(
  timestamps: number[],
  values: number[],
): { timestamps: number[]; values: number[] } {
  return { timestamps, values };
}

function raw(partial: Partial<RawCase> = {}): RawCase {
  return {
    injectTimeMs: 1000,
    edges: [],
    edgeLatency: [],
    metrics: {},
    ...partial,
  };
}

function chan(
  label: string,
  post: number,
  options: { onset?: number; band?: readonly [number, number] } = {},
): ChannelFingerprint {
  const band = options.band ?? [0, 10];
  return {
    label,
    pre: 2,
    post,
    band: [band[0], band[1]],
    rate: 0,
    ...(options.onset === undefined ? {} : { onset: options.onset }),
  };
}

describe('truncateBeforeLogs', () => {
  it('cuts at the logs key and closes the object', () => {
    expect(truncateBeforeLogs('{"a":1,"logs":[1,2,3]}')).toBe('{"a":1}');
  });

  it('handles whitespace before logs and a missing comma', () => {
    expect(truncateBeforeLogs('{"a":1 ,  "logs":[])')).toBe('{"a":1}');
    expect(truncateBeforeLogs('{"logs":[]}')).toBe('{}');
  });

  it('throws when the marker is absent', () => {
    expect(() => truncateBeforeLogs('{"a":1}')).toThrow('logs key not found');
  });
});

describe('readRawCasePrefix', () => {
  it('reads a file in small chunks until the logs marker', () => {
    const dir = mkdtempSync(join(tmpdir(), 'causal-worker-'));
    try {
      const path = join(dir, 'case.json');
      writeFileSync(path, '{"a":1,"logs":[{"message":"x"}]}');
      expect(readRawCasePrefix(path, 4)).toBe('{"a":1}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws when the file ends before the marker', () => {
    const dir = mkdtempSync(join(tmpdir(), 'causal-worker-'));
    try {
      const path = join(dir, 'case.json');
      writeFileSync(path, '{"a":1}');
      expect(() => readRawCasePrefix(path, 4)).toThrow('logs key not found');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws when the prefix would exceed maxBytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'causal-worker-'));
    try {
      const path = join(dir, 'case.json');
      writeFileSync(path, 'ab');
      expect(() => readRawCasePrefix(path, 1, 1)).toThrow('within maxBytes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes positive defaults', () => {
    expect(RAW_CHUNK_BYTES).toBeGreaterThan(0);
    expect(RAW_MAX_BYTES).toBeGreaterThan(RAW_CHUNK_BYTES);
  });
});

describe('parseRawCase', () => {
  const valid = {
    injectTimeMs: 1000,
    metrics: { svc: [{ metric: 'm', timestamps: [1, 2], values: [3, 4] }] },
    traceEdges: [['a', 'b']],
    traceEdgeLatency: [['a', 'b', 1, 2]],
  };

  it('parses a valid raw case', () => {
    const parsed = parseRawCase(JSON.stringify(valid));
    expect(parsed.injectTimeMs).toBe(1000);
    expect(parsed.edges).toEqual([['a', 'b']]);
    expect(parsed.edgeLatency).toEqual([['a', 'b', 1, 2]]);
    expect(parsed.metrics.svc).toEqual([{ timestamps: [1, 2], values: [3, 4] }]);
  });

  it('refuses invalid JSON', () => {
    expect(() => parseRawCase('{')).toThrow('invalid JSON');
  });

  it('refuses a non-object root', () => {
    expect(() => parseRawCase('[]')).toThrow('raw case: must be an object');
  });

  it('refuses a non-finite injectTimeMs', () => {
    expect(() => parseRawCase(JSON.stringify({ ...valid, injectTimeMs: 'x' }))).toThrow(
      'injectTimeMs: must be a finite number',
    );
  });

  it('refuses non-object metrics and non-array service lists', () => {
    expect(() => parseRawCase(JSON.stringify({ ...valid, metrics: [] }))).toThrow(
      'raw case.metrics: must be an object',
    );
    expect(() => parseRawCase(JSON.stringify({ ...valid, metrics: { svc: {} } }))).toThrow(
      'raw case.metrics.svc: must be an array',
    );
  });

  it('refuses a non-object series entry', () => {
    expect(() => parseRawCase(JSON.stringify({ ...valid, metrics: { svc: [1] } }))).toThrow(
      'raw case.metrics.svc[0]: must be an object',
    );
  });

  it('refuses malformed timestamps and values arrays', () => {
    expect(() =>
      parseRawCase(JSON.stringify({ ...valid, metrics: { svc: [{ timestamps: 1, values: [] }] } })),
    ).toThrow('timestamps: must be an array');
    expect(() =>
      parseRawCase(
        JSON.stringify({ ...valid, metrics: { svc: [{ timestamps: [1], values: [] }] } }),
      ),
    ).toThrow('length mismatch');
    expect(() =>
      parseRawCase(
        JSON.stringify({ ...valid, metrics: { svc: [{ timestamps: ['x'], values: [1] }] } }),
      ),
    ).toThrow('must be a finite number');
    expect(() =>
      parseRawCase(
        JSON.stringify({ ...valid, metrics: { svc: [{ timestamps: [1], values: [] }] } }),
      ),
    ).toThrow('length mismatch');
  });

  it('normalises start/step series into explicit timestamps', () => {
    const parsed = parseRawCase(
      JSON.stringify({
        ...valid,
        metrics: { svc: [{ metric: 'm', start: 1000, step: 100, values: [1, 2, 3] }] },
      }),
    );
    expect(parsed.metrics.svc).toEqual([{ timestamps: [1000, 1100, 1200], values: [1, 2, 3] }]);
  });

  it('refuses a series with neither timestamps nor a start/step grid', () => {
    expect(() =>
      parseRawCase(JSON.stringify({ ...valid, metrics: { svc: [{ values: [1] }] } })),
    ).toThrow('series needs timestamps or start and step');
  });

  it('refuses partial or non-positive start/step grids', () => {
    expect(() =>
      parseRawCase(JSON.stringify({ ...valid, metrics: { svc: [{ start: 1, values: [1] }] } })),
    ).toThrow('start and step must appear together');
    expect(() =>
      parseRawCase(JSON.stringify({ ...valid, metrics: { svc: [{ step: 1, values: [1] }] } })),
    ).toThrow('start and step must appear together');
    expect(() =>
      parseRawCase(
        JSON.stringify({ ...valid, metrics: { svc: [{ start: 1, step: 0, values: [1] }] } }),
      ),
    ).toThrow('step: must be positive');
    expect(() =>
      parseRawCase(
        JSON.stringify({ ...valid, metrics: { svc: [{ start: 'x', step: 1, values: [1] }] } }),
      ),
    ).toThrow('start: must be a finite number');
  });

  it('refuses malformed edges', () => {
    expect(() => parseRawCase(JSON.stringify({ ...valid, traceEdges: {} }))).toThrow(
      'traceEdges: must be an array',
    );
    expect(() => parseRawCase(JSON.stringify({ ...valid, traceEdges: [[1]] }))).toThrow(
      'must have two nodes',
    );
    expect(() => parseRawCase(JSON.stringify({ ...valid, traceEdges: [['', 'b']] }))).toThrow(
      'must be a non-empty string',
    );
    expect(() => parseRawCase(JSON.stringify({ ...valid, traceEdges: [['a', 'b', 'c']] }))).toThrow(
      'must have two nodes',
    );
  });

  it('refuses malformed edge latency rows', () => {
    expect(() => parseRawCase(JSON.stringify({ ...valid, traceEdgeLatency: {} }))).toThrow(
      'traceEdgeLatency: must be an array',
    );
    expect(() =>
      parseRawCase(JSON.stringify({ ...valid, traceEdgeLatency: [['a', 'b']] })),
    ).toThrow('must have four fields');
    expect(() =>
      parseRawCase(JSON.stringify({ ...valid, traceEdgeLatency: [['a', 'b', 1, 'x']] })),
    ).toThrow('must be a finite number');
  });
});

describe('rawServiceFeatures', () => {
  it('handles the constant-zero fallback and even-length pre', () => {
    const result = rawServiceFeatures(
      [series([0, 100, 200, 300, 1000, 1100], [0, 0, 0, 0, 0, 0])],
      1000,
    );
    expect(result).toEqual({
      nseries: 1,
      rawOnset: null,
      rawNOnset: 0,
      rawMaxDep: 0,
      rawMaxRel: 0,
    });
  });

  it('uses the standard-deviation fallback and finds a sustained onset', () => {
    const result = rawServiceFeatures(
      [
        series([0, 100, 200, 300, 1000, 1100, 1200], [0, 0, 0, 10, 100, 100, 100]),
        series([0, 50, 100, 150, 200, 1000, 1100], [1, 2, 3, 4, 5, 50, 50]),
      ],
      1000,
    );
    expect(result.nseries).toBe(2);
    expect(result.rawNOnset).toBeGreaterThanOrEqual(1);
    expect(result.rawOnset).not.toBeNull();
    expect(result.rawMaxDep).not.toBeNull();
    expect(result.rawMaxRel).not.toBeNull();
  });

  it('drops short series and covers a run that resets', () => {
    const result = rawServiceFeatures(
      [
        series([0, 100, 200], [1, 2, 3]),
        series([0, 100, 200, 300, 1000], [1, 2, 3, 4, 5]),
        series([0, 100, 200, 300, 1000, 1100, 1200, 1300], [0, 0, 0, 0, 5, 0, 5, 5]),
      ],
      1000,
    );
    expect(result.nseries).toBe(1);
    expect(result.rawOnset).toBe(300);
    expect(result.rawNOnset).toBe(1);
  });

  it('keeps onset null when the qualifying run never reaches two samples', () => {
    const result = rawServiceFeatures(
      [series([0, 100, 200, 300, 1000, 1100], [0, 0, 0, 0, 5, 0])],
      1000,
    );
    expect(result.rawOnset).toBeNull();
    expect(result.rawNOnset).toBe(0);
  });

  it('ignores a large scale-relative departure with small relative change', () => {
    const result = rawServiceFeatures(
      [series([0, 100, 200, 300, 1000, 1100], [100, 100, 100, 100, 115, 115])],
      1000,
    );
    expect(result.rawOnset).toBeNull();
    expect(result.rawMaxDep).toBeGreaterThan(0);
  });

  it('combines the minima and maxima over several contributing series', () => {
    const a = series([0, 100, 200, 300, 1000, 1100, 1200], [0, 0, 0, 0, 5, 5, 5]);
    const b = series([0, 100, 200, 300, 400, 1000, 1050], [0, 0, 0, 0, 0, 9, 9]);
    const result = rawServiceFeatures([a, b], 1000);
    expect(result.nseries).toBe(2);
    expect(result.rawNOnset).toBe(2);
    expect(result.rawOnset).toBe(50);
    expect(result.rawMaxDep).toBeGreaterThan(0);
  });
});

describe('topologyOf and reaches', () => {
  const topo = topologyOf({
    edges: [
      ['loadgenerator', 'entry'],
      ['entry', 'a'],
      ['entry', 'b'],
      ['a', 'b'],
      ['b', 'a'],
      ['a', 'c'],
    ],
    edgeLatency: [
      ['entry', 'a', 10, 50],
      ['entry', 'b', 10, 15],
      ['a', 'c', 5, 10],
      ['a', 'c', 0, 1000],
      ['missing', 'c', 4, 8],
    ],
  });

  it('builds adjacency, degrees and BFS depth', () => {
    expect(topo.depth.get('loadgenerator')).toBe(0);
    expect(topo.depth.get('entry')).toBe(1);
    expect(topo.depth.get('a')).toBe(2);
    expect(topo.depth.get('b')).toBe(2);
    expect(topo.outDeg.get('entry')).toBe(2);
    expect(topo.inDeg.get('b')).toBe(2);
    expect(topo.outDeg.get('loadgenerator')).toBe(1);
  });

  it('aggregates edge latency ratios and ignores non-positive pre', () => {
    expect(topo.outMax.get('entry')).toBe(5);
    expect(topo.inMax.get('a')).toBe(5);
    expect(topo.outMax.get('a')).toBe(2);
    expect(topo.inMax.get('c')).toBe(2);
    expect(topo.outMax.get('missing')).toBe(2);
  });

  it('answers reachability with direction and no self reach', () => {
    expect(reaches(topo, 'a', 'a')).toBe(false);
    expect(reaches(topo, 'entry', 'c')).toBe(true);
    expect(reaches(topo, 'c', 'entry')).toBe(false);
    expect(reaches(topo, 'missing', 'a')).toBe(false);
    expect(reaches(topo, 'b', 'c')).toBe(true);
  });
});

describe('prepareCausalCases', () => {
  function readbackCase(): ReadbackCase {
    const c1: CandidateFingerprint = {
      service: 'head',
      rank: 0,
      score: 2,
      channels: [chan('a', 50, { onset: 300 }), chan('b', 1)],
    };
    const c2 = {
      service: 'alt',
      rank: 1,
      score: 1,
      channels: [chan('a', 1), chan('b', 11)],
    };
    return {
      datapack: 'dp',
      faultType: 'FT',
      accepted: ['alt'],
      ranked: ['head', 'alt'],
      candidates: [c1, c2],
    };
  }

  it('joins and computes features for every candidate', () => {
    const rawCase = raw({
      injectTimeMs: 1000,
      edges: [
        ['loadgenerator', 'head'],
        ['head', 'alt'],
      ],
      edgeLatency: [['head', 'alt', 10, 40]],
      metrics: {
        head: [series([0, 100, 200, 300, 1000, 1100, 1200], [10, 10, 10, 10, 100, 100, 100])],
        alt: [],
      },
    });
    const prepared = prepareCausalCases(
      [readbackCase()],
      new Map([[causalCaseKey('dp', 'FT'), rawCase]]),
    );
    expect(prepared).toHaveLength(1);
    const one = prepared[0]!;
    expect(one.headAccepted).toBe(false);
    expect(one.headFeatures).toMatchObject({ fpOnset: 300, nout: 1, score: 2, depth: 1 });
    expect(one.headFeatures.rawOnset).not.toBeNull();
    const alternative = one.alternatives[0]!;
    expect(alternative.features).toMatchObject({
      fpOnset: null,
      nout: 1,
      score: 1,
      rawOnset: null,
      rawMaxRel: 0,
      nseries: 0,
    });
    expect(alternative.descendant).toBe(true);
    expect(alternative.direct).toBe(true);
    expect(alternative.ancestor).toBe(false);
  });

  it('takes the earliest onset when a candidate has several onset channels', () => {
    const candidate: CandidateFingerprint = {
      service: 'head',
      rank: 0,
      score: 1,
      channels: [
        chan('a', 1, { onset: 500 }),
        chan('b', 1, { onset: 300 }),
        chan('c', 1, { onset: 300 }),
      ],
    };
    const caseRecord: ReadbackCase = {
      datapack: 'dp',
      faultType: 'FT',
      accepted: [],
      ranked: ['head'],
      candidates: [candidate],
    };
    const rawCase = raw({ metrics: { head: [] } });
    const prepared = prepareCausalCases(
      [caseRecord],
      new Map([[causalCaseKey('dp', 'FT'), rawCase]]),
    );
    expect(prepared[0]!.headFeatures.fpOnset).toBe(300);
  });

  it('marks a candidate with no graph entry as unreachable with zero degrees', () => {
    const rawCase = raw({ metrics: { head: [], alt: [] } });
    const prepared = prepareCausalCases(
      [readbackCase()],
      new Map([[causalCaseKey('dp', 'FT'), rawCase]]),
    );
    expect(prepared[0]!.headFeatures.depth).toBe(Number.POSITIVE_INFINITY);
    expect(prepared[0]!.headFeatures.outdeg).toBe(0);
    expect(prepared[0]!.headFeatures.indeg).toBe(0);
    expect(prepared[0]!.headFeatures.outMax).toBe(0);
    expect(prepared[0]!.headFeatures.inMax).toBe(0);
  });

  it('refuses a missing raw case', () => {
    expect(() => prepareCausalCases([readbackCase()], new Map())).toThrow('missing raw case');
  });

  it('refuses a missing service metric entry', () => {
    const rawCase = raw({ metrics: { head: [] } });
    expect(() =>
      prepareCausalCases([readbackCase()], new Map([[causalCaseKey('dp', 'FT'), rawCase]])),
    ).toThrow('missing raw metrics for alt');
  });

  it('re-uses the join shape of 565', () => {
    const fingerprints = [
      {
        datapack: 'dp',
        faultType: 'FT',
        candidates: readbackCase().candidates.map((candidate) => ({
          ...candidate,
          channels: [...candidate.channels],
        })),
      },
    ];
    const perCases = [
      { datapack: 'dp', faultType: 'FT', accepted: ['alt'], ranked: ['head', 'alt'], truthRank: 2 },
    ];
    const joined = joinReadbackCases(fingerprints, perCases);
    expect(joined).toHaveLength(1);
  });
});

describe('literal grid', () => {
  it('has 33 labels in the pre-registered order', () => {
    const labels = causalLiteralGrid().map((literal) => causalLiteralLabel(literal));
    expect(labels).toEqual([
      'ancestor',
      'descendant',
      'direct',
      'depth-less',
      'depth-greater',
      'outdeg-greater',
      'indeg-greater',
      'outlat-1.5',
      'outlat-2',
      'outlat-3',
      'inlat-1.5',
      'inlat-2',
      'inlat-3',
      'fp-onset-present',
      'fp-earlier',
      'fp-earlier-250',
      'fp-earlier-1000',
      'fp-onset-le-1000',
      'head-fp-onset-ge-1000',
      'raw-onset-present',
      'raw-earlier',
      'raw-earlier-250',
      'raw-earlier-1000',
      'raw-onset-le-30000',
      'head-raw-onset-ge-30000',
      'raw-rel-ge-1',
      'raw-rel-ge-2',
      'raw-rel-1.5x-head',
      'raw-onset-frac-ge-0.5',
      'score-ratio-ge-0.5',
      'score-ratio-ge-0.8',
      'nout-greater',
      'head-score-le-1',
    ]);
    expect(new Set(labels).size).toBe(33);
  });

  function holds(
    literal: CausalLiteral,
    head: Partial<CausalFeatures>,
    x: Partial<CausalFeatures>,
    relation: { ancestor?: boolean; descendant?: boolean; direct?: boolean } = {},
  ): boolean {
    return literalHolds(literal, feat(head), alt('x', x, relation));
  }

  it('evaluates relation and degree literals', () => {
    const grid = causalLiteralGrid();
    const by = (label: string): CausalLiteral => {
      const found = grid.find((literal) => causalLiteralLabel(literal) === label);
      if (found === undefined) throw new Error(label);
      return found;
    };
    expect(holds(by('ancestor'), {}, {}, { ancestor: true })).toBe(true);
    expect(holds(by('ancestor'), {}, {}, { ancestor: false })).toBe(false);
    expect(holds(by('descendant'), {}, {}, { descendant: true })).toBe(true);
    expect(holds(by('descendant'), {}, {}, { descendant: false })).toBe(false);
    expect(holds(by('direct'), {}, {}, { direct: true })).toBe(true);
    expect(holds(by('direct'), {}, {}, { direct: false })).toBe(false);
    expect(holds(by('depth-less'), { depth: 3 }, { depth: 2 })).toBe(true);
    expect(holds(by('depth-less'), { depth: 2 }, { depth: 2 })).toBe(false);
    expect(holds(by('depth-greater'), { depth: 2 }, { depth: 3 })).toBe(true);
    expect(holds(by('depth-greater'), { depth: 2 }, { depth: 2 })).toBe(false);
    expect(holds(by('outdeg-greater'), { outdeg: 1 }, { outdeg: 2 })).toBe(true);
    expect(holds(by('outdeg-greater'), { outdeg: 2 }, { outdeg: 2 })).toBe(false);
    expect(holds(by('indeg-greater'), { indeg: 1 }, { indeg: 2 })).toBe(true);
    expect(holds(by('indeg-greater'), { indeg: 2 }, { indeg: 2 })).toBe(false);
  });

  it('evaluates latency ratio literals with both guards', () => {
    const out15: CausalLiteral = { kind: 'outlat-ge', r: 1.5 };
    const in15: CausalLiteral = { kind: 'inlat-ge', r: 1.5 };
    expect(holds(out15, { outMax: 2 }, { outMax: 3 })).toBe(true);
    expect(holds(out15, { outMax: 2 }, { outMax: 2.9 })).toBe(false);
    expect(holds(out15, { outMax: 0.1 }, { outMax: 1 })).toBe(false);
    expect(holds(in15, { inMax: 2 }, { inMax: 3 })).toBe(true);
    expect(holds(in15, { inMax: 2 }, { inMax: 2.9 })).toBe(false);
    expect(holds(in15, { inMax: 0.1 }, { inMax: 1 })).toBe(false);
  });

  it('evaluates fingerprint-onset literals and their short circuits', () => {
    expect(holds({ kind: 'fp-onset-present' }, {}, { fpOnset: 1 })).toBe(true);
    expect(holds({ kind: 'fp-onset-present' }, {}, { fpOnset: null })).toBe(false);
    expect(holds({ kind: 'fp-earlier' }, { fpOnset: 100 }, { fpOnset: 90 })).toBe(true);
    expect(holds({ kind: 'fp-earlier' }, { fpOnset: 100 }, { fpOnset: 100 })).toBe(true);
    expect(holds({ kind: 'fp-earlier' }, { fpOnset: 100 }, { fpOnset: null })).toBe(false);
    expect(holds({ kind: 'fp-earlier' }, { fpOnset: null }, { fpOnset: 1 })).toBe(false);
    expect(holds({ kind: 'fp-earlier' }, { fpOnset: 100 }, { fpOnset: 101 })).toBe(false);
    expect(holds({ kind: 'fp-earlier-by', delta: 250 }, { fpOnset: 300 }, { fpOnset: 50 })).toBe(
      true,
    );
    expect(holds({ kind: 'fp-earlier-by', delta: 250 }, { fpOnset: 300 }, { fpOnset: 51 })).toBe(
      false,
    );
    expect(holds({ kind: 'fp-earlier-by', delta: 250 }, { fpOnset: 300 }, { fpOnset: null })).toBe(
      false,
    );
    expect(holds({ kind: 'fp-earlier-by', delta: 250 }, { fpOnset: null }, { fpOnset: 1 })).toBe(
      false,
    );
    expect(holds({ kind: 'fp-onset-le', t: 1000 }, {}, { fpOnset: 500 })).toBe(true);
    expect(holds({ kind: 'fp-onset-le', t: 1000 }, {}, { fpOnset: 1500 })).toBe(false);
    expect(holds({ kind: 'fp-onset-le', t: 1000 }, {}, { fpOnset: null })).toBe(false);
    expect(holds({ kind: 'head-fp-onset-ge', t: 1000 }, { fpOnset: 1500 }, {})).toBe(true);
    expect(holds({ kind: 'head-fp-onset-ge', t: 1000 }, { fpOnset: 500 }, {})).toBe(false);
    expect(holds({ kind: 'head-fp-onset-ge', t: 1000 }, { fpOnset: null }, {})).toBe(false);
  });

  it('evaluates raw-onset literals and their short circuits', () => {
    expect(holds({ kind: 'raw-onset-present' }, {}, { rawOnset: 1 })).toBe(true);
    expect(holds({ kind: 'raw-onset-present' }, {}, { rawOnset: null })).toBe(false);
    expect(holds({ kind: 'raw-earlier' }, { rawOnset: 100 }, { rawOnset: 90 })).toBe(true);
    expect(holds({ kind: 'raw-earlier' }, { rawOnset: 100 }, { rawOnset: 100 })).toBe(true);
    expect(holds({ kind: 'raw-earlier' }, { rawOnset: 100 }, { rawOnset: null })).toBe(false);
    expect(holds({ kind: 'raw-earlier' }, { rawOnset: null }, { rawOnset: 1 })).toBe(false);
    expect(holds({ kind: 'raw-earlier' }, { rawOnset: 100 }, { rawOnset: 101 })).toBe(false);
    expect(
      holds({ kind: 'raw-earlier-by', delta: 1000 }, { rawOnset: 5000 }, { rawOnset: 1000 }),
    ).toBe(true);
    expect(
      holds({ kind: 'raw-earlier-by', delta: 1000 }, { rawOnset: 5000 }, { rawOnset: 4001 }),
    ).toBe(false);
    expect(
      holds({ kind: 'raw-earlier-by', delta: 1000 }, { rawOnset: 5000 }, { rawOnset: null }),
    ).toBe(false);
    expect(
      holds({ kind: 'raw-earlier-by', delta: 1000 }, { rawOnset: null }, { rawOnset: 1 }),
    ).toBe(false);
    expect(holds({ kind: 'raw-onset-le', t: 30000 }, {}, { rawOnset: 30000 })).toBe(true);
    expect(holds({ kind: 'raw-onset-le', t: 30000 }, {}, { rawOnset: 30001 })).toBe(false);
    expect(holds({ kind: 'raw-onset-le', t: 30000 }, {}, { rawOnset: null })).toBe(false);
    expect(holds({ kind: 'head-raw-onset-ge', t: 30000 }, { rawOnset: 30000 }, {})).toBe(true);
    expect(holds({ kind: 'head-raw-onset-ge', t: 30000 }, { rawOnset: 29999 }, {})).toBe(false);
    expect(holds({ kind: 'head-raw-onset-ge', t: 30000 }, { rawOnset: null }, {})).toBe(false);
  });

  it('evaluates raw departure, fraction, score and channel literals', () => {
    expect(holds({ kind: 'raw-rel-ge', t: 1 }, {}, { rawMaxRel: 1 })).toBe(true);
    expect(holds({ kind: 'raw-rel-ge', t: 1 }, {}, { rawMaxRel: 0.99 })).toBe(false);
    expect(holds({ kind: 'raw-rel-ratio', r: 1.5 }, { rawMaxRel: 2 }, { rawMaxRel: 3 })).toBe(true);
    expect(holds({ kind: 'raw-rel-ratio', r: 1.5 }, { rawMaxRel: 2 }, { rawMaxRel: 2.9 })).toBe(
      false,
    );
    expect(holds({ kind: 'raw-rel-ratio', r: 1.5 }, { rawMaxRel: 0.1 }, { rawMaxRel: 0.5 })).toBe(
      false,
    );
    expect(holds({ kind: 'raw-onset-frac-ge', t: 0.5 }, {}, { nseries: 2, rawNOnset: 1 })).toBe(
      true,
    );
    expect(holds({ kind: 'raw-onset-frac-ge', t: 0.5 }, {}, { nseries: 2, rawNOnset: 0 })).toBe(
      false,
    );
    expect(holds({ kind: 'raw-onset-frac-ge', t: 0.5 }, {}, { nseries: 0, rawNOnset: 0 })).toBe(
      false,
    );
    expect(holds({ kind: 'score-ratio-ge', r: 0.5 }, { score: 10 }, { score: 5 })).toBe(true);
    expect(holds({ kind: 'score-ratio-ge', r: 0.5 }, { score: 10 }, { score: 4.9 })).toBe(false);
    expect(holds({ kind: 'nout-greater' }, { nout: 2 }, { nout: 3 })).toBe(true);
    expect(holds({ kind: 'nout-greater' }, { nout: 3 }, { nout: 3 })).toBe(false);
    expect(holds({ kind: 'head-score-le', t: 1 }, { score: 1 }, {})).toBe(true);
    expect(holds({ kind: 'head-score-le', t: 1 }, { score: 2 }, {})).toBe(false);
  });
});

describe('rows, screen and verdict', () => {
  const grid = causalLiteralGrid();
  const ancestor = grid[0]!;
  const direct = grid[2]!;

  it('computes admitted, ceiling, repairs and breaks per case', () => {
    const prepared = [
      pcase(true, ['head'], [alt('x', {}, { ancestor: true })]),
      pcase(false, ['x'], [alt('x', {}, { ancestor: true })]),
      pcase(true, ['head', 'x'], [alt('x', {}, { ancestor: true })]),
      pcase(false, ['other'], [alt('x', {}, { ancestor: true })]),
      pcase(false, ['x'], [alt('x', {}, { ancestor: false })]),
    ];
    const row = singleRow(prepared, ancestor);
    expect(row).toMatchObject({
      label: 'ancestor',
      admitted: 4,
      admittedHits: 2,
      admittedMisses: 2,
      ceiling: 2,
      repairs: 1,
      breaks: 1,
      ceilingNet: 0,
    });
    expect(row.breakEvenPrecision).toBeCloseTo(0.5, 12);
    expect(row.ceilingPrecision).toBeCloseTo(0.5, 12);
  });

  it('returns null precisions when nothing is admitted', () => {
    const prepared = [pcase(false, [], [alt('x', {}, { ancestor: false })])];
    const row = singleRow(prepared, ancestor);
    expect(row.admitted).toBe(0);
    expect(row.breakEvenPrecision).toBeNull();
    expect(row.ceilingPrecision).toBeNull();
  });

  it('evaluates conjunctions over multiple alternatives', () => {
    const prepared = [
      pcase(
        false,
        ['y'],
        [
          alt('x', {}, { ancestor: false, direct: true }),
          alt('y', {}, { ancestor: true, direct: true }),
        ],
      ),
      pcase(true, ['head'], [alt('x', {}, { ancestor: true, direct: true })]),
    ];
    const row = conjunctionRow(prepared, ancestor, direct);
    expect(row.label).toBe('ancestor && direct');
    expect(row.admitted).toBe(2);
    expect(row.ceiling).toBe(1);
    expect(row.repairs).toBe(1);
    expect(row.breaks).toBe(1);
  });

  it('screens every unordered pair of the default grid and of a custom grid', () => {
    const prepared = [pcase(false, ['x'], [alt('x', {}, { ancestor: true })])];
    const all = causalScreen(prepared);
    expect(all).toHaveLength((33 * 32) / 2);
    const custom = causalScreen(prepared, [ancestor, direct]);
    expect(custom).toHaveLength(1);
    expect(custom[0]!.label).toBe('ancestor && direct');
  });

  it('hands the rows to the shared 566 verdict', () => {
    const prepared = [pcase(false, ['x'], [alt('x', {}, { ancestor: true, direct: true })])];
    const verdict = discriminatorVerdict(causalScreen(prepared, [ancestor, direct]));
    expect(verdict.maxRepairs).toBe(1);
    expect(verdict.authorising).toEqual([]);
    expect(verdict.refused).toBe(true);
  });
});
