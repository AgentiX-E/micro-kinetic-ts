/**
 * Tests for the OPS-Lite board re-scorer.
 *
 * The scorer is a second reader of a verdict artifact, so the tests pin three
 * things: the multi-label Top@k rule (a hybrid with two roots is credited when
 * EITHER is named), the four-system population split, and — the part a quiet
 * implementation gets wrong — that a defective row is COUNTED, not dropped.
 */

import { describe, expect, it } from 'vitest';

import {
  formatOpsLitePct,
  formatOpsLiteScore,
  OPS_LITE_POPULATIONS,
  opsLitePopulation,
  scoreOpsLite,
  type OpsLiteVerdict,
} from '../src/ops-lite-score.js';

function verdict(over: Partial<OpsLiteVerdict> = {}): OpsLiteVerdict {
  return {
    datapack: 'batch-AAA',
    accepted: ['profile', 'geo'],
    ranked: ['geo', 'profile', 'search', 'rate', 'front'],
    ...over,
  };
}

describe('the population split', () => {
  it('files each of the four system families by its prefix', () => {
    expect(opsLitePopulation('batch-01KQH')).toBe('batch');
    expect(opsLitePopulation('hs0-attractions-pod-failure')).toBe('hs');
    expect(opsLitePopulation('hs14-geo-delay')).toBe('hs');
    expect(opsLitePopulation('ts5-order-service-stress')).toBe('ts');
    expect(opsLitePopulation('ts0-mysql-loss')).toBe('ts');
    expect(opsLitePopulation('otel-demo-weight')).toBe('otel');
  });

  it('files an unknown prefix as other, not as a guessed system', () => {
    expect(opsLitePopulation('mystery-case')).toBe('other');
  });

  it('keeps the four families in a stable report order', () => {
    expect([...OPS_LITE_POPULATIONS]).toEqual(['batch', 'hs', 'ts', 'otel']);
  });
});

describe('the multi-label Top@k re-score', () => {
  it('credits a hybrid whose first rank names either accepted root', () => {
    const score = scoreOpsLite([
      verdict({ ranked: ['geo', 'profile'] }),
      verdict({ ranked: ['profile', 'geo'] }),
    ]);
    expect(score.top1).toBe(1);
    expect(score.top3).toBe(1);
    expect(score.cases).toBe(2);
  });

  it('does not credit a first rank outside the accepted set, even at Top@5', () => {
    const score = scoreOpsLite([verdict({ ranked: ['search', 'rate', 'front', 'x', 'y'] })]);
    expect(score.top1).toBe(0);
    // `profile` and `geo` are accepted and both sit outside the five-wide row.
    expect(score.top3).toBe(0);
    expect(score.top5).toBe(0);
  });

  it('recomputes Top@3 and Top@5 from the same order without a second run', () => {
    const score = scoreOpsLite([
      verdict({ accepted: ['search'], ranked: ['x', 'y', 'search'] }),
      verdict({ accepted: ['y'], ranked: ['x', 'y', 'z'] }),
      verdict({ accepted: ['z'], ranked: ['x', 'a', 'b', 'c', 'z'] }),
    ]);
    expect(score.top1).toBe(0);
    expect(score.top3).toBeCloseTo(2 / 3, 5);
    expect(score.top5).toBe(1);
  });

  it('reports an empty corpus as zero, not as a rate', () => {
    const score = scoreOpsLite([]);
    expect(score.cases).toBe(0);
    expect(score.top1).toBe(0);
    expect(score.subsets).toEqual([]);
  });
});

describe('defective rows are counted, not dropped', () => {
  it('counts an empty ranking as a defect rather than removing the row', () => {
    const score = scoreOpsLite([verdict({ ranked: ['geo'] }), verdict({ ranked: [] })]);
    expect(score.cases).toBe(2);
    expect(score.emptyRanking).toBe(1);
    expect(score.top1).toBeCloseTo(0.5, 5);
  });

  it('counts an empty accepted set as a corpus defect', () => {
    const score = scoreOpsLite([verdict({ accepted: [] })]);
    expect(score.emptyAccepted).toBe(1);
    expect(score.top1).toBe(0);
  });
});

describe('the subset table', () => {
  it('partitions every row into exactly one subset', () => {
    const score = scoreOpsLite([
      verdict({ datapack: 'batch-A', ranked: ['geo'] }),
      verdict({ datapack: 'hs0-x', accepted: ['profile'], ranked: ['profile'] }),
      verdict({ datapack: 'ts5-y', accepted: ['mysql'], ranked: ['other'] }),
      verdict({ datapack: 'otel-z', accepted: ['frontend'], ranked: ['frontend'] }),
    ]);
    expect(score.subsets.map((s) => s.population)).toEqual(['batch', 'hs', 'ts', 'otel']);
    expect(score.subsets.reduce((sum, s) => sum + s.cases, 0)).toBe(4);
    expect(score.subsets.find((s) => s.population === 'hs')!.top1).toBe(1);
    expect(score.subsets.find((s) => s.population === 'ts')!.top1).toBe(0);
  });

  it('omits an empty subset rather than printing a zero-rate row', () => {
    const score = scoreOpsLite([verdict({ datapack: 'batch-A' })]);
    expect(score.subsets).toHaveLength(1);
    expect(score.subsets[0]!.population).toBe('batch');
  });
});

describe('the report', () => {
  it('renders the headline and one line per subset', () => {
    const text = formatOpsLiteScore(
      scoreOpsLite([verdict({ datapack: 'batch-A', ranked: ['geo'] })]),
    );
    expect(text).toContain('1 cases');
    expect(text).toContain('Top@1 100.0%');
    expect(text).toContain('empty ranking 0');
    expect(text).toContain('batch');
  });

  it('formats a fraction as a one-decimal percentage', () => {
    expect(formatOpsLitePct(0.702)).toBe('70.2%');
    expect(formatOpsLitePct(0)).toBe('0.0%');
  });
});
