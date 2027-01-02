/**
 * FSE-072 corpus reconciliation (577).
 *
 * Fixed in `docs-repository:the pre-registration record before the module existed. Two corpora that
 * claim the same datapack identity must be reconciled by id, not by count: the differences are
 * the residual the programme has not scored and every shared case whose label differs from the
 * archive's own record. This module is pure — no I/O, no download.
 *
 * @module benchmarks/__tests__/corpus-reconciliation.test
 */

import { describe, expect, it } from 'vitest';

import {
  reconcileCorpus,
  reconciliationDigest,
  type CorpusCase,
} from '../src/corpus-reconciliation.js';

/** One corpus case with a one-label default. */
function caseOf(datapack: string, accepted: readonly string[] = ['svc-a']): CorpusCase {
  return { datapack, accepted };
}

describe('corpus reconciliation (577)', () => {
  it('reports no difference for two identical corpora', () => {
    const corpus = [caseOf('a'), caseOf('b', ['x', 'y'])];
    const out = reconcileCorpus(corpus, corpus);
    expect(out.archiveCount).toBe(2);
    expect(out.localCount).toBe(2);
    expect(out.commonCount).toBe(2);
    expect(out.onlyArchive).toEqual([]);
    expect(out.onlyLocal).toEqual([]);
    expect(out.labelMismatches).toEqual([]);
  });

  it('lists the residual sorted ascending', () => {
    const local = [caseOf('a'), caseOf('b')];
    const archive = [caseOf('z'), caseOf('a'), caseOf('m'), caseOf('b')];
    const out = reconcileCorpus(local, archive);
    expect(out.archiveCount).toBe(4);
    expect(out.localCount).toBe(2);
    expect(out.commonCount).toBe(2);
    expect(out.onlyArchive).toEqual(['m', 'z']);
    expect(out.onlyLocal).toEqual([]);
  });

  it('lists local-only cases sorted ascending when the local set is not a subset', () => {
    const local = [caseOf('a'), caseOf('b'), caseOf('c')];
    const archive = [caseOf('a')];
    const out = reconcileCorpus(local, archive);
    expect(out.onlyArchive).toEqual([]);
    expect(out.onlyLocal).toEqual(['b', 'c']);
    expect(out.commonCount).toBe(1);
  });

  it('does not compare labels of a case present on one side only', () => {
    const local = [caseOf('a', ['x']), caseOf('only-local', ['x'])];
    const archive = [caseOf('a', ['x']), caseOf('only-archive', ['y'])];
    const out = reconcileCorpus(local, archive);
    expect(out.labelMismatches).toEqual([]);
    expect(out.onlyLocal).toEqual(['only-local']);
    expect(out.onlyArchive).toEqual(['only-archive']);
  });

  it('compares a label as a set: order, case, whitespace and repetition do not matter', () => {
    const local = [caseOf('a', [' x ', 'Y', 'y'])];
    const archive = [caseOf('a', ['y', 'X'])];
    const out = reconcileCorpus(local, archive);
    expect(out.labelMismatches).toEqual([]);
  });

  it('reports a mismatch with both raw accepted arrays, sorted by datapack', () => {
    const local = [caseOf('b', ['x']), caseOf('a', ['svc-a', 'svc-b']), caseOf('c', ['z'])];
    const archive = [caseOf('a', ['svc-a']), caseOf('b', ['x']), caseOf('c', ['w', 'z'])];
    const out = reconcileCorpus(local, archive);
    expect(out.labelMismatches).toEqual([
      { datapack: 'a', local: ['svc-a', 'svc-b'], archive: ['svc-a'] },
      { datapack: 'c', local: ['z'], archive: ['w', 'z'] },
    ]);
    expect(out.commonCount).toBe(3);
    expect(out.onlyArchive).toEqual([]);
    expect(out.onlyLocal).toEqual([]);
  });

  it('treats two empty accepted lists as equal and an empty versus non-empty as a mismatch', () => {
    const same = reconcileCorpus([caseOf('a', [])], [caseOf('a', [])]);
    expect(same.labelMismatches).toEqual([]);
    const differs = reconcileCorpus([caseOf('a', [])], [caseOf('a', ['x'])]);
    expect(differs.labelMismatches).toEqual([{ datapack: 'a', local: [], archive: ['x'] }]);
  });

  it('rejects a duplicated datapack id in the local set, naming the id', () => {
    expect(() => reconcileCorpus([caseOf('dup'), caseOf('dup')], [caseOf('dup')])).toThrow(
      'Duplicate datapack id in local: dup',
    );
  });

  it('rejects a duplicated datapack id in the archive set, naming the id', () => {
    expect(() => reconcileCorpus([caseOf('x')], [caseOf('x'), caseOf('x')])).toThrow(
      'Duplicate datapack id in archive: x',
    );
  });

  it('reports only the first duplicate per side', () => {
    expect(() => reconcileCorpus([caseOf('a'), caseOf('a'), caseOf('b'), caseOf('b')], [])).toThrow(
      /Duplicate datapack id in local: a$/,
    );
  });

  it('reports zero counts for two empty corpora', () => {
    const out = reconcileCorpus([], []);
    expect(out).toEqual({
      archiveCount: 0,
      localCount: 0,
      commonCount: 0,
      onlyArchive: [],
      onlyLocal: [],
      labelMismatches: [],
    });
  });

  it('derives counts from the inputs and never from a declared total', () => {
    const out = reconcileCorpus([caseOf('a'), caseOf('b')], [caseOf('a')]);
    expect(out.localCount).toBe(2);
    expect(out.archiveCount).toBe(1);
    expect(out.commonCount).toBe(1);
  });

  it('returns a deterministic 64-hex sha256 digest', () => {
    const out = reconcileCorpus([caseOf('a'), caseOf('b')], [caseOf('a'), caseOf('c')]);
    const d = reconciliationDigest(out);
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(reconciliationDigest(out)).toBe(d);
  });

  it('changes the digest when the residual, a label or a mismatch changes', () => {
    const base = reconcileCorpus([caseOf('a', ['x'])], [caseOf('a', ['x']), caseOf('r')]);
    const d0 = reconciliationDigest(base);

    const moreResidual = reconcileCorpus(
      [caseOf('a', ['x'])],
      [caseOf('a', ['x']), caseOf('r'), caseOf('s')],
    );
    expect(reconciliationDigest(moreResidual)).not.toBe(d0);

    const mismatch = reconcileCorpus([caseOf('a', ['y'])], [caseOf('a', ['x']), caseOf('r')]);
    expect(reconciliationDigest(mismatch)).not.toBe(d0);

    const localExtra = reconcileCorpus(
      [caseOf('a', ['x']), caseOf('l')],
      [caseOf('a', ['x']), caseOf('r')],
    );
    expect(reconciliationDigest(localExtra)).not.toBe(d0);
  });

  it('changes the digest when a mismatch raw list order changes', () => {
    const left = reconcileCorpus([caseOf('a', ['x', 'y'])], [caseOf('a', ['x'])]);
    const right = reconcileCorpus([caseOf('a', ['y', 'x'])], [caseOf('a', ['x'])]);
    expect(reconciliationDigest(left)).not.toBe(reconciliationDigest(right));
  });

  it('keeps the digest stable across equal reconciliations built from different insertion orders', () => {
    const one = reconcileCorpus(
      [caseOf('a'), caseOf('b')],
      [caseOf('b'), caseOf('a'), caseOf('c')],
    );
    const two = reconcileCorpus(
      [caseOf('b'), caseOf('a')],
      [caseOf('a'), caseOf('b'), caseOf('c')],
    );
    expect(reconciliationDigest(one)).toBe(reconciliationDigest(two));
  });
});
