import { describe, expect, it } from 'vitest';

import {
  armLabel,
  attributionAmount,
  attributionArms,
  attributionFactor,
  evidenceShare,
  rankWithAttribution,
  screenAttribution,
  screenAttributionGrid,
  type AttributionArm,
  type AttributionCandidate,
  type AttributionCase,
} from '../src/entry-attribution-screen.js';

function candidate(
  service: string,
  score: number,
  selfAnomaly: number,
  fanout = 0,
  logTransfer = 0,
): AttributionCandidate {
  return { service, score, selfAnomaly, fanout, logTransfer };
}

function oneCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly AttributionCandidate[],
): AttributionCase {
  return { datapack, accepted, candidates };
}

const GATE_08: AttributionArm = { scope: 'fanout', kind: 'gate', threshold: 0.8 };
const SHARE_BOTH: AttributionArm = { scope: 'both', kind: 'share' };

describe('entry-attribution-screen', () => {
  it('reads positive attribution per scope and clamps negatives to zero', () => {
    const entry = candidate('entry', 1, 0.5, 1.5, 2);
    expect(attributionAmount(entry, 'fanout')).toBe(1.5);
    expect(attributionAmount(entry, 'both')).toBe(3.5);
    const negative = candidate('negative', 1, 0.5, -1, 2);
    expect(attributionAmount(negative, 'fanout')).toBe(0);
    expect(attributionAmount(negative, 'both')).toBe(2);
    expect(attributionAmount(candidate('none', 1, 0), 'both')).toBe(0);
  });

  it('computes the own-evidence share with a zero-maximum guard and a cap', () => {
    expect(evidenceShare(2, 0)).toBe(0);
    expect(evidenceShare(0, 4)).toBe(0);
    expect(evidenceShare(-1, 4)).toBe(0);
    expect(evidenceShare(2, 4)).toBe(0.5);
    expect(evidenceShare(6, 4)).toBe(1);
  });

  it('returns the share for share arms and a binary gate at the threshold', () => {
    expect(attributionFactor(0.42, SHARE_BOTH)).toBe(0.42);
    expect(attributionFactor(0.8, GATE_08)).toBe(1);
    expect(attributionFactor(0.79, GATE_08)).toBe(0);
    expect(attributionFactor(0, GATE_08)).toBe(0);
  });

  it('re-ranks by score descending, id ascending and leaves ties honest', () => {
    const tie = [candidate('b', 5, 1), candidate('a', 5, 1)];
    expect(rankWithAttribution(tie, undefined)).toEqual(['a', 'b']);
    expect(rankWithAttribution([candidate('a', 1, 1), candidate('a', 1, 1)], undefined)).toEqual([
      'a',
      'a',
    ]);
    const zero = [candidate('x', 3, 0), candidate('y', 2, 0)];
    expect(rankWithAttribution(zero, SHARE_BOTH)).toEqual(['x', 'y']);
  });

  it('flips a non-leader entry when the gate or share removes its attribution', () => {
    const cases = [candidate('entry', 8.5, 0.4, 1, 0), candidate('truth', 8.2, 0.8, 0, 0)];
    expect(rankWithAttribution(cases, undefined)).toEqual(['entry', 'truth']);
    expect(rankWithAttribution(cases, GATE_08)).toEqual(['truth', 'entry']);
    expect(rankWithAttribution(cases, SHARE_BOTH)).toEqual(['truth', 'entry']);
    const leader = [candidate('entry', 8.5, 0.8, 1, 0), candidate('truth', 8, 0.8, 0, 0)];
    expect(rankWithAttribution(leader, GATE_08)).toEqual(['entry', 'truth']);
    expect(rankWithAttribution(leader, SHARE_BOTH)).toEqual(['entry', 'truth']);
  });

  it('scores a mixed population with gains, losses, moves and reach', () => {
    const cases: AttributionCase[] = [
      oneCase('fix', ['truth'], [candidate('entry', 8.5, 0.4, 1), candidate('truth', 8, 0.8)]),
      oneCase('break', ['entry'], [candidate('entry', 8.5, 0.4, 1), candidate('other', 8, 0.8)]),
      oneCase('keep', ['entry'], [candidate('entry', 10, 1, 1), candidate('other', 5, 0.5)]),
      oneCase('noattr', ['a'], [candidate('a', 1, 1), candidate('b', 0.5, 0.5)]),
      oneCase('empty', ['a'], []),
    ];
    const baseline = screenAttribution(cases, undefined);
    expect(baseline).toEqual({
      cases: 5,
      scored: 4,
      reach: 0,
      top1: 3,
      top3: 4,
      top5: 4,
      gains: 0,
      losses: 0,
      moved: 0,
    });
    const armed = screenAttribution(cases, GATE_08);
    expect(armed).toEqual({
      cases: 5,
      scored: 4,
      reach: 3,
      top1: 3,
      top3: 4,
      top5: 4,
      gains: 1,
      losses: 1,
      moved: 2,
    });
  });

  it('separates the fanout scope from the both scope on a logTransfer relay', () => {
    const cases = [
      oneCase('relay', ['truth'], [candidate('relay', 8.5, 0.4, 0, 1), candidate('truth', 8, 0.8)]),
    ];
    expect(screenAttribution(cases, GATE_08).top1).toBe(0);
    const both: AttributionArm = { scope: 'both', kind: 'gate', threshold: 0.8 };
    expect(screenAttribution(cases, both).top1).toBe(1);
  });

  it('labels arms and builds the default ten-arm grid', () => {
    expect(armLabel(GATE_08)).toBe('fanout:gate:0.8');
    expect(armLabel(SHARE_BOTH)).toBe('both:share');
    const arms = attributionArms();
    expect(arms).toHaveLength(10);
    expect(arms.map(armLabel)).toEqual([
      'fanout:gate:1.0',
      'fanout:gate:0.9',
      'fanout:gate:0.8',
      'fanout:gate:0.5',
      'fanout:share',
      'both:gate:1.0',
      'both:gate:0.9',
      'both:gate:0.8',
      'both:gate:0.5',
      'both:share',
    ]);
    expect(attributionArms(['both'], [1])).toEqual([
      { scope: 'both', kind: 'gate', threshold: 1 },
      { scope: 'both', kind: 'share' },
    ]);
  });

  it('runs the grid with the baseline and every arm row', () => {
    const cases = [
      oneCase('one', ['truth'], [candidate('entry', 8.5, 0.4, 1), candidate('truth', 8, 0.8)]),
    ];
    const grid = screenAttributionGrid(cases);
    expect(grid.baseline.top1).toBe(0);
    expect(grid.rows).toHaveLength(10);
    expect(grid.rows[0]!.label).toBe('fanout:gate:1.0');
    expect(grid.rows[0]!.reading.top1).toBe(1);
    expect(grid.rows.find((row) => row.label === 'fanout:gate:0.8')!.reading.top1).toBe(1);
  });
});
