import { describe, expect, it } from 'vitest';

import type { ParsedTermCase } from '../src/terms-dump.js';
import {
  byServiceId,
  formatReplayReport,
  orderFor,
  replayCase,
  replaySuite,
  scoreUnder,
} from '../src/weight-replay.js';

/**
 * A case with the shape the engine writes: `[name, weight, slope]` triples, a score per candidate and the whole
 * order. The numbers are chosen so every branch below is decidable by hand.
 */
function caseOf(
  candidates: readonly {
    readonly id: string;
    readonly score: number;
    readonly terms: readonly (readonly [string, number | null, number | null])[];
  }[],
  accepted: readonly string[] = ['a'],
): ParsedTermCase {
  return {
    datapack: 'case',
    faultType: 'cpu',
    accepted,
    candidates: candidates.map((one) => ({
      id: one.id,
      score: one.score,
      terms: one.terms,
    })),
  };
}

/** A candidate carrying `self` and the prior's contribution. */
function node(id: string, self: number, prior: number) {
  return {
    id,
    score: self + prior,
    terms: [
      ['selfAnomalyLog1p', 1, self],
      ['labelPrior', 0.1, prior / 0.1],
    ] as const,
  };
}

describe('scoreUnder', () => {
  it('reads the sum of weight × slope, which is the number the dump calls the score', () => {
    // The identity is what makes a replay possible at all: `finalScore` is the sum of its own breakdown, and a
    // module that recomputed it some other way would be a second definition of the ranking.
    expect(scoreUnder(node('a', 1.5, -0.2), {})).toBeCloseTo(1.3, 12);
  });

  it('replaces a weight rather than scaling the stored contribution', () => {
    // A contribution is a PRODUCT, and half of what a replay asks is "what if the weight were different". Scaling
    // the recorded product would answer "what if the slope were different", which is a different question.
    expect(scoreUnder(node('a', 1.5, -0.2), { weights: { selfAnomalyLog1p: 2 } })).toBeCloseTo(
      2.8,
      12,
    );
  });

  it('treats a null weight as zero and a null slope as a term the case never carried', () => {
    const bare: ParsedTermCase['candidates'][number] = {
      id: 'a',
      score: 0,
      terms: [
        ['selfAnomalyLog1p', null, 3],
        ['collision', 2, null],
      ],
    };
    expect(scoreUnder(bare, {})).toBe(0);
  });

  it('refuses a weight the row does not carry, rather than adding a term the case never had', () => {
    // An override for a term this dump does not name is a typo or a schema drift, and either one silently adds
    // nothing while the report says the arm was measured under it.
    expect(() => scoreUnder(node('a', 1, 0), { weights: { prism: 1 } })).toThrow(/prism/);
  });

  it('refuses a non-finite weight', () => {
    expect(() => scoreUnder(node('a', 1, 0), { weights: { labelPrior: Number.NaN } })).toThrow(
      /labelPrior/,
    );
  });
});

describe('orderFor', () => {
  it('pins the SILENT head when the jurisdiction is tail, which is what the engine ships', () => {
    // `b` carries the better score only because of the prior; without it `a` leads. Tail jurisdiction is the
    // statement "the prior may order the tail and may not decide the answer", so the head is the silent one.
    const one = caseOf([node('a', 2.0, 0), node('b', 1.9, 0.3)]);
    expect(orderFor(one, {})).toEqual(['a', 'b']);
    expect(orderFor(one, { labelPriorJurisdiction: 'everywhere' })).toEqual(['b', 'a']);
  });

  it('lets the prior decide the head when the jurisdiction is everywhere', () => {
    const one = caseOf([node('a', 1.0, 0), node('b', 0.9, 0.4)]);
    expect(orderFor(one, { labelPriorJurisdiction: 'everywhere' })).toEqual(['b', 'a']);
  });

  it('keeps one head under both jurisdictions when the evidence already separated it', () => {
    // The gate reads the margin the engine produced BEFORE the term is added, and the engine lets the prior speak
    // where that margin is LARGE — a head the evidence separated is a head an external statement cannot hurt.
    const one = caseOf([node('a', 2.0, 0), node('b', 1.0, 0.4)]);
    expect(orderFor(one, { labelPriorGate: 0.5 })).toEqual(['a', 'b']);
    expect(orderFor(one, { labelPriorGate: 0.5, labelPriorJurisdiction: 'everywhere' })).toEqual([
      'a',
      'b',
    ]);
  });

  it('silences the prior when the separation is BELOW the gate, which is the direction the engine reads', () => {
    // A ranking whose head is separated by a tenth of a unit has no room for an external statement, so the term is
    // masked and the silent order stands — under either jurisdiction, because a silent prior orders nothing.
    const one = caseOf([node('a', 2.0, 0), node('b', 1.9, 0.3)]);
    expect(orderFor(one, { labelPriorGate: 0.5, labelPriorJurisdiction: 'everywhere' })).toEqual([
      'a',
      'b',
    ]);
    // And at the shipped gate the same case is decided by the prior.
    expect(orderFor(one, { labelPriorJurisdiction: 'everywhere' })).toEqual(['b', 'a']);
  });

  it('reads a one-candidate pool as infinitely separated, so the prior always speaks there', () => {
    const one = caseOf([node('a', 1, 0.2)]);
    expect(orderFor(one, { labelPriorGate: 10 })).toEqual(['a']);
  });

  it('breaks a tie by service id, which is the comparison the engine sorts with', () => {
    // Not by the dump's order: the order is the pass output, so tie-breaking on it would replay the answer's
    // arrangement instead of the arithmetic's.
    const one = caseOf([node('b', 1, 0), node('a', 1, 0)]);
    expect(orderFor(one, {})).toEqual(['a', 'b']);
  });

  it('is the identity on a case that carries no prior at all', () => {
    const bare = caseOf([
      { id: 'a', score: 1, terms: [['selfAnomalyLog1p', 1, 1]] },
      { id: 'b', score: 2, terms: [['selfAnomalyLog1p', 1, 2]] },
    ]);
    expect(orderFor(bare, {})).toEqual(orderFor(bare, { labelPriorJurisdiction: 'everywhere' }));
    expect(orderFor(bare, {})).toEqual(['b', 'a']);
  });

  it('reads a prior whose weight is null as no contribution, which is what a masked term looks like', () => {
    // A masked row still carries its slope — the quantity the term WOULD have contributed — and reading that as a
    // contribution would replay an arm nobody ran.
    const masked = caseOf([
      {
        id: 'a',
        score: 1,
        terms: [
          ['selfAnomalyLog1p', 1, 1],
          ['labelPrior', null, 2],
        ],
      },
      {
        id: 'b',
        score: 0.5,
        terms: [
          ['selfAnomalyLog1p', 1, 0.5],
          ['labelPrior', null, -1],
        ],
      },
    ]);
    expect(orderFor(masked, { labelPriorJurisdiction: 'everywhere' })).toEqual(['a', 'b']);
  });

  it('compares ids in both directions, and answers zero for the same id', () => {
    // The comparator is the engine's tie-break, so its three answers matter: a screen that tied on the dump's order
    // would replay the arrangement rather than the arithmetic.
    expect(byServiceId({ id: 'a' }, { id: 'b' })).toBe(-1);
    expect(byServiceId({ id: 'b' }, { id: 'a' })).toBe(1);
    expect(byServiceId({ id: 'a' }, { id: 'a' })).toBe(0);
  });

  it('orders three tied candidates by id, not by the order the dump recorded', () => {
    const tied = caseOf([node('c', 1, 0), node('b', 1, 0), node('a', 1, 0)]);
    expect(orderFor(tied, {})).toEqual(['a', 'b', 'c']);
  });

  it('refuses a negative gate, which no margin can be', () => {
    const one = caseOf([node('a', 1, 0)]);
    expect(() => orderFor(one, { labelPriorGate: -1 })).toThrow(/gate/);
  });
});

describe('replayCase', () => {
  it('reproduces the artifact on a case the relational passes left alone', () => {
    const one = caseOf([node('a', 2, 0), node('b', 1, 0.4)]);
    const replay = replayCase(one, {});
    expect(replay.order).toEqual(['a', 'b']);
    expect(replay.divergedFromArtifact).toBe(false);
  });

  it('names the divergence rather than absorbing it, because a pass is outside its reach', () => {
    // The dump is the ORDER the engine published, and two relational passes permute it after the sort. A replay
    // that reported a total without that denominator would be quoting a rate over cases it cannot see.
    const one = caseOf([node('a', 2, 0), node('b', 1, 0.4)]);
    const published: ParsedTermCase = { ...one, candidates: [...one.candidates].reverse() };
    const replay = replayCase(published, {});
    expect(replay.order).toEqual(['a', 'b']);
    expect(replay.divergedFromArtifact).toBe(true);
  });

  it('scores against the accepted SET, not against one label', () => {
    const one = caseOf([node('a', 1, 0), node('b', 2, 0)], ['b', 'c']);
    expect(replayCase(one, {}).correct).toBe(true);
  });
});

describe('replaySuite', () => {
  it('counts cases, hits and divergences over a mixed population', () => {
    const moved = caseOf([node('a', 2, 0), node('b', 1, 0.4)]);
    const publishedMoved: ParsedTermCase = {
      ...moved,
      candidates: [...moved.candidates].reverse(),
    };
    const plain = caseOf([node('a', 3, 0), node('b', 1, 0)], ['b']);
    const report = replaySuite([publishedMoved, plain], {});
    expect(report).toEqual({ cases: 2, correct: 1, diverged: 1 });
  });

  it('prints one line a reader can quote, with the denominator and the divergences', () => {
    const text = formatReplayReport('arm', { cases: 735, correct: 689, diverged: 85 });
    expect(text).toContain('arm');
    expect(text).toContain('689/735');
    expect(text).toContain('93.74 %');
    expect(text).toContain('85');
  });

  it('refuses to divide by an empty population', () => {
    expect(() => formatReplayReport('arm', { cases: 0, correct: 0, diverged: 0 })).toThrow(
      /no cases/,
    );
  });
});
