import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  assertResultConfigsMatch,
  compareResultConfigs,
  readResultConfig,
} from '../src/result-config-guard.js';

function tempResults(payload: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  const path = join(dir, 'results.json');
  writeFileSync(path, JSON.stringify(payload));
  return path;
}

describe('compareResultConfigs', () => {
  it('reports an identical config as a match over every union key', () => {
    const recorded = { a: 1, b: 'measured', c: null, d: [1, 2], e: { x: true } };
    const fresh = { a: 1, b: 'measured', c: null, d: [1, 2], e: { x: true } };
    const result = compareResultConfigs(recorded, fresh);
    expect(result).toEqual({ comparedFields: 5, match: true, differing: [] });
  });

  it('lists scalar differences sorted by field name', () => {
    const result = compareResultConfigs(
      { z: 'measured', a: 1, m: true },
      { z: undefined, a: 2, m: true },
    );
    expect(result.match).toBe(false);
    expect(result.comparedFields).toBe(3);
    expect(result.differing).toEqual([
      { field: 'a', recorded: 1, fresh: 2 },
      { field: 'z', recorded: 'measured', fresh: undefined },
    ]);
  });

  it('treats a key missing on one side as a difference and counts it in the union', () => {
    const result = compareResultConfigs({ onlyRecorded: 7 }, { onlyFresh: null });
    expect(result.comparedFields).toBe(2);
    expect(result.match).toBe(false);
    expect(result.differing).toEqual([
      { field: 'onlyFresh', recorded: undefined, fresh: null },
      { field: 'onlyRecorded', recorded: 7, fresh: undefined },
    ]);
  });

  it('compares with Object.is, so NaN matches itself and signed zero does not', () => {
    expect(compareResultConfigs({ x: Number.NaN }, { x: Number.NaN }).match).toBe(true);
    const signed = compareResultConfigs({ x: 0 }, { x: -0 });
    expect(signed.match).toBe(false);
    expect(signed.differing).toHaveLength(1);
  });

  it('compares arrays element-wise and nested objects recursively', () => {
    expect(compareResultConfigs({ a: [] }, { a: [] }).match).toBe(true);
    const arrays = compareResultConfigs({ a: [1, 2] }, { a: [1, 3] });
    expect(arrays.match).toBe(false);
    expect(arrays.differing).toEqual([{ field: 'a', recorded: [1, 2], fresh: [1, 3] }]);
    const lengths = compareResultConfigs({ a: [1, 2] }, { a: [1] });
    expect(lengths.match).toBe(false);
    const nested = compareResultConfigs({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } });
    expect(nested.match).toBe(false);
    expect(nested.differing[0]!.field).toBe('a');
    const nestedEqual = compareResultConfigs({ a: { b: { c: 1 } } }, { a: { b: { c: 1 } } });
    expect(nestedEqual.match).toBe(true);
  });

  it('distinguishes an array from an object at the same key', () => {
    const result = compareResultConfigs({ a: [1] }, { a: { 0: 1 } });
    expect(result.match).toBe(false);
  });

  it('distinguishes an object from a scalar at the same key', () => {
    const result = compareResultConfigs({ a: { x: 1 } }, { a: 5 });
    expect(result.match).toBe(false);
    expect(result.differing).toEqual([{ field: 'a', recorded: { x: 1 }, fresh: 5 }]);
  });

  it('treats an empty config as trivially matching with zero fields', () => {
    expect(compareResultConfigs({}, {})).toEqual({
      comparedFields: 0,
      match: true,
      differing: [],
    });
  });
});

describe('assertResultConfigsMatch', () => {
  it('returns the provenance unchanged on a match', () => {
    const result = assertResultConfigsMatch({ a: 1 }, { a: 1 });
    expect(result).toEqual({ comparedFields: 1, match: true, differing: [] });
  });

  it('throws naming every differing field with both values', () => {
    expect(() =>
      assertResultConfigsMatch(
        { containmentExcursions: 'measured', faultFreeProfileDigest: 'd13793d135e3900e' },
        { containmentExcursions: 'absent', faultFreeProfileDigest: null },
      ),
    ).toThrow(
      'Result-config provenance mismatch: containmentExcursions recorded="measured" fresh="absent"; ' +
        'faultFreeProfileDigest recorded="d13793d135e3900e" fresh=null',
    );
  });

  it('renders an absent value as undefined in the message', () => {
    expect(() => assertResultConfigsMatch({ a: 1 }, {})).toThrow('a recorded=1 fresh=undefined');
  });

  it('renders structured values as JSON in the message', () => {
    expect(() => assertResultConfigsMatch({ drop: [] }, { drop: ['cpu'] })).toThrow(
      'drop recorded=[] fresh=["cpu"]',
    );
  });
});

describe('readResultConfig', () => {
  it('returns the config object of a results file', () => {
    const path = tempResults({ config: { a: 1, b: 'x' }, top1: 0.98 });
    expect(readResultConfig(path)).toEqual({ a: 1, b: 'x' });
  });

  it('refuses a results file without a config object', () => {
    const missing = tempResults({ top1: 0.98 });
    expect(() => readResultConfig(missing)).toThrow(
      `results file ${missing} lacks a config object`,
    );
    const stringly = tempResults({ config: 'nope' });
    expect(() => readResultConfig(stringly)).toThrow(
      `results file ${stringly} lacks a config object`,
    );
    const listy = tempResults({ config: [] });
    expect(() => readResultConfig(listy)).toThrow(`results file ${listy} lacks a config object`);
    const nullish = tempResults({ config: null });
    expect(() => readResultConfig(nullish)).toThrow(
      `results file ${nullish} lacks a config object`,
    );
  });
});
