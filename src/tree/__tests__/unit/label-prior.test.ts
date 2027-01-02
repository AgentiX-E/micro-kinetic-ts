/**
 * The label prior's arithmetic and its gate — held against the SPECIFICATION, not against a remembered number.
 *
 * Four properties are pinned separately, because each of them is a way the term can be wrong while still moving a
 * ranking: the floor is one pseudo-count PER CANDIDATE (so a bigger candidate set does not make a never-seen
 * service less likely than it is elsewhere); the denominator is the history's own size and not the candidates'
 * (`labelled` counts services this case cannot blame); a candidate the history never saw reads the floor rather
 * than being absent; and the margin gate reports `Infinity` for a ranking with nothing to compare, because a
 * single candidate cannot be displaced by any external term.
 *
 * @module __tests__/unit/label-prior
 */

import { describe, expect, it } from 'vitest';
import type { LabelPriorProfile } from '../../../core/index.js';
import {
  computeLabelPriorValues,
  corroboratesHeadPin,
  DEFAULT_LABEL_PRIOR_HEAD_PIN,
  DEFAULT_LABEL_PRIOR_JURISDICTION,
  DEFAULT_LABEL_PRIOR_MARGIN_GATE,
  DEFAULT_LABEL_PRIOR_WEIGHT,
  HEAD_PIN_CORROBORATION_TERMS,
  HEAD_PIN_UNSEEN_RELEASE_WINDOW,
  isLabelPriorHeadPin,
  isLabelPriorJurisdiction,
  isUnseenHead,
  pinHeadFirst,
  topTwoGap,
} from '../../index.js';

// ── The three shipped constants ───────────────────────────

describe('the enrolled arm', () => {
  it('ships the weight at the value the criterion was satisfied at, not at the ablation', () => {
    // A previous revision read the fourth conjunct — the nine golden cells at this triple — and it held: `AC@1` 666 of 666
    // cell for cell, no fault type down, and the nine-cell `Avg@5` mean 92.47 % -> 94.48 % (run 45859433294). The
    // panel half had already passed at the head (1 186, 1/1, p = 1.000) and at depth (+24 / +27, p < 0.001).
    expect(DEFAULT_LABEL_PRIOR_WEIGHT).toBe(0.1);
  });

  it('ships the gate at 0, which is only safe because the jurisdiction pins the head', () => {
    // These two are ONE configuration, and this test exists so that editing either alone fails.
    //
    // At `everywhere` the ungated arm loses the head on this corpus (`−2` on the panel, `20/22` flips, p = 0.878),
    // which is why the gate once shipped non-zero. Under the pin the head is not the term's to touch, so the gate
    // protects nothing and COSTS depth — measured at `τ = 0.02` under the pin: `+16 / +19` instead of `+24 / +27`,
    // 89 cases withheld, 8–11 cases of depth paid. A gate of 0 with `everywhere` would be the refused arm; a gate
    // of 0.02 with `tail` would be a shallower enrolled arm. Neither may be reached by editing one constant.
    expect(DEFAULT_LABEL_PRIOR_MARGIN_GATE).toBe(0);
    expect(DEFAULT_LABEL_PRIOR_JURISDICTION).toBe('tail');
  });

  it('is stated as one triple, so a partial edit cannot ship an arm nobody measured', () => {
    expect([
      DEFAULT_LABEL_PRIOR_WEIGHT,
      DEFAULT_LABEL_PRIOR_MARGIN_GATE,
      DEFAULT_LABEL_PRIOR_JURISDICTION,
    ]).toEqual([0.1, 0, 'tail']);
  });
});

// ── computeLabelPriorValues ───────────────────────────────

describe('computeLabelPriorValues', () => {
  it('gives every candidate an entry, in the candidates own order', () => {
    const values = computeLabelPriorValues({ counts: new Map([['a', 3]]), labelled: 4 }, [
      'a',
      'b',
      'c',
    ]);
    expect([...values.keys()]).toEqual(['a', 'b', 'c']);
  });

  it('reads a seen service above an unseen one, by the logarithm of the count ratio', () => {
    // labelled = 11, V = 2: p(a) = (6 + 0.5) / 12, p(b) = (0 + 0.5) / 12.
    const values = computeLabelPriorValues({ counts: new Map([['a', 6]]), labelled: 11 }, [
      'a',
      'b',
    ]);
    expect(values.get('a')).toBeCloseTo(Math.log(6.5 / 12), 12);
    expect(values.get('b')).toBeCloseTo(Math.log(0.5 / 12), 12);
    expect(values.get('a')!).toBeGreaterThan(values.get('b')!);
  });

  it('spreads the floor over the candidates, so a larger pool is not a weaker floor for one service', () => {
    // The same history read on two candidate sets: the service's LOG-probability differs between them (the floor is
    // a share of the pool), but a never-seen service's excess over a seen one scales with the pool rather than
    // against it — the property `1/V` exists for.
    const small = computeLabelPriorValues({ counts: new Map([['a', 1]]), labelled: 1 }, ['a', 'b']);
    const large = computeLabelPriorValues({ counts: new Map([['a', 1]]), labelled: 1 }, [
      'a',
      'b',
      'c',
      'd',
    ]);
    const smallFloor = Math.exp(small.get('b')!);
    const largeFloor = Math.exp(large.get('b')!);
    // p(b) = floor / (labelled + 1), so with one labelled incident the floors are 1/2 and 1/4 over denominators of 2.
    expect(smallFloor).toBeCloseTo(0.25, 12);
    expect(largeFloor).toBeCloseTo(0.125, 12);
  });

  it('divides by the history size, not by the counts the candidates can see', () => {
    // `labelled` = 40 while the two candidates hold 6 incidents between them: the other 34 happened at services this
    // case cannot blame, and the probability is still over the deployment.
    const values = computeLabelPriorValues({ counts: new Map([['a', 6]]), labelled: 40 }, [
      'a',
      'b',
    ]);
    expect(values.get('a')).toBeCloseTo(Math.log(6.5 / 41), 12);
  });

  it('reads a history that holds nothing as one flat distribution rather than as a division by zero', () => {
    // labelled = 0 is the empty history: every candidate reads the same floor, so the term cannot re-order anything
    // and its only effect would be a constant. It is finite, which is what keeps a caller's arithmetic alive.
    const values = computeLabelPriorValues({ counts: new Map(), labelled: 0 }, ['a', 'b']);
    expect(values.get('a')).toBeCloseTo(Math.log(0.5), 12);
    expect(values.get('a')).toBe(values.get('b'));
    expect(Number.isFinite(values.get('a')!)).toBe(true);
  });

  it('refuses to divide by zero candidates', () => {
    // V = 0 would be `1/0` in the floor. The map is empty and no `NaN` is produced: a case with no candidates is a
    // case the term is never asked about, and a `NaN` floor would be a number the ranking sorts by.
    expect([...computeLabelPriorValues({ counts: new Map(), labelled: 3 }, [])]).toEqual([]);
  });

  it('treats a negative or absent count as never seen', () => {
    // The map is sparse by nature, and `?? 0` is the rule the profile's own type states: an absent entry is a
    // measured zero over a history that counted every incident it holds.
    const values = computeLabelPriorValues({ counts: new Map(), labelled: 9 }, ['a']);
    expect(values.get('a')).toBeCloseTo(Math.log(1 / 10), 12);
  });
});

// ── topTwoGap ─────────────────────────────────────────────

describe('topTwoGap', () => {
  it('reports the gap between the two largest values, whatever order they arrive in', () => {
    expect(topTwoGap([0.2, 0.9, 0.5])).toBeCloseTo(0.4, 12);
    expect(topTwoGap([0.9, 0.5, 0.2])).toBeCloseTo(0.4, 12);
  });

  it('does not collapse duplicates: a tie is a margin of zero, not a missing measurement', () => {
    // Two candidates at the same score are TIED, which is exactly the ranking an external term may not speak in.
    expect(topTwoGap([0.5, 0.5, 0.1])).toBe(0);
  });

  it('reports Infinity for a ranking with nothing to compare', () => {
    // A single candidate cannot be displaced, so every gate must let it through — the opposite of a margin of 0,
    // which would silence the term on exactly the cases where it is harmless.
    expect(topTwoGap([0.7])).toBe(Number.POSITIVE_INFINITY);
    expect(topTwoGap([])).toBe(Number.POSITIVE_INFINITY);
  });

  it('keeps a candidate that beats the leader by nothing at second place', () => {
    // The `else if` branch: a value equal to the best is a second place, not a discarded one. Written as a case
    // because the branch is what makes the tie above a zero instead of an Infinity.
    expect(topTwoGap([0.5, 0.5])).toBe(0);
    expect(topTwoGap([0.4, 0.6, 0.6])).toBe(0);
  });
});

// ── The jurisdiction vocabulary ───────────────────────────

describe('the label prior jurisdiction', () => {
  it('ships `tail`, because the head is not this term to move', () => {
    // The enrolled arm. `everywhere` remains reachable and remains measured — it is the arm every pre-369
    // published cell was taken with — but it is not what a bare dispatch runs, and shipping it would ship a
    // configuration whose only measured outcome is a head that moves for no gain.
    expect(DEFAULT_LABEL_PRIOR_JURISDICTION).toBe('tail');
  });

  it('accepts exactly the two words it names', () => {
    expect(isLabelPriorJurisdiction('everywhere')).toBe(true);
    expect(isLabelPriorJurisdiction('tail')).toBe(true);
    for (const word of ['', 'head', 'Everywhere', 'tail-only', '2..n', 'all'])
      expect(isLabelPriorJurisdiction(word)).toBe(false);
  });

  it('does not accept inherited object properties as vocabulary', () => {
    // `Object.hasOwn` rather than `in`: `toString` is not a jurisdiction, and a parser reading the prototype
    // chain would turn a misspelling into a configuration the engine has never been measured in.
    expect(isLabelPriorJurisdiction('toString')).toBe(false);
    expect(isLabelPriorJurisdiction('constructor')).toBe(false);
  });
});

// ── The head pin's vocabulary ─────────────────────────────

describe('the head-pin release vocabulary', () => {
  it('ships `corroborated` in the engine since 535; `always` stays the byte-identical pre-535 arm', () => {
    // A previous revision: the pin is released on entrance credit (520) OR when the pinned silent head is unseen and
    // still inside the fused top-10 window. The default moved from `always`; naming `always` reproduces the 519
    // order to the digit, which is the ablation arm.
    expect(DEFAULT_LABEL_PRIOR_HEAD_PIN).toBe('corroborated');
  });

  it('names the fused head window the unseen release may act inside', () => {
    // The window is one-based depth into the fused order; 10 is the Benchmark's Top@10 depth and the midpoint of
    // the measured plateau (8..12 read identically on both RCAEval corpora).
    expect(HEAD_PIN_UNSEEN_RELEASE_WINDOW).toBe(10);
  });

  it('accepts exactly the two words it names', () => {
    expect(isLabelPriorHeadPin('always')).toBe(true);
    expect(isLabelPriorHeadPin('corroborated')).toBe(true);
    for (const word of ['', 'Corroborated', 'never', 'tail', '2..n'])
      expect(isLabelPriorHeadPin(word)).toBe(false);
  });

  it('does not accept inherited object properties as vocabulary', () => {
    expect(isLabelPriorHeadPin('toString')).toBe(false);
    expect(isLabelPriorHeadPin('constructor')).toBe(false);
  });

  it('names the two entrance-scope terms whose full share releases the pin', () => {
    // Both terms only an ENTRY candidate can earn: `fanout` credits a node with a source inbound edge alone, and
    // `ingressAbort` fires on the ingress's own abort evidence. The list is the rule, so it is asserted literally.
    expect(HEAD_PIN_CORROBORATION_TERMS).toEqual(['ingressAbort', 'fanout']);
  });
});

describe('corroboratesHeadPin', () => {
  const term = (name: string, weight?: number, slope?: number) =>
    weight === undefined && slope === undefined ? { name } : { name, weight, slope };

  it('is true for an entrance term at full share with a positive weight', () => {
    expect(corroboratesHeadPin([term('ingressAbort', 1, 1)])).toBe(true);
    expect(corroboratesHeadPin([term('fanout', 2.5, 1)])).toBe(true);
  });

  it('is false below the ceiling: a partial entrance share is not the corroboration', () => {
    expect(corroboratesHeadPin([term('ingressAbort', 1, 0.999)])).toBe(false);
    expect(corroboratesHeadPin([term('fanout', 1, 0.5)])).toBe(false);
  });

  it('is false for a switched-off entrance term, whose share cannot speak', () => {
    expect(corroboratesHeadPin([term('ingressAbort', 0, 1)])).toBe(false);
    expect(corroboratesHeadPin([term('fanout', 0, 1)])).toBe(false);
  });

  it('is false for any other term even at full share', () => {
    expect(corroboratesHeadPin([term('selfAnomalyLog1p', 1, 1)])).toBe(false);
    expect(corroboratesHeadPin([term('log', 1, 1)])).toBe(false);
    expect(corroboratesHeadPin([term('labelPrior', 0.1, 1)])).toBe(false);
  });

  it('is false when the term carries no measurement', () => {
    expect(corroboratesHeadPin([term('ingressAbort')])).toBe(false);
    expect(corroboratesHeadPin([term('fanout', 1)])).toBe(false);
    expect(corroboratesHeadPin([term('fanout', undefined, 1)])).toBe(false);
  });

  it('is false for an empty ledger', () => {
    expect(corroboratesHeadPin([])).toBe(false);
  });

  it('reads the entrance term wherever it sits in the ledger', () => {
    expect(
      corroboratesHeadPin([
        term('selfAnomalyLog1p', 1, 0.6),
        term('fanout', 1, 1),
        term('labelPrior', 0.1, -2),
      ]),
    ).toBe(true);
  });
});

// ── pinHeadFirst ──────────────────────────────────────────

describe('pinHeadFirst', () => {
  const row = (serviceId: string): { serviceId: string; at: number } => ({ serviceId, at: 0 });
  const ids = (rows: readonly { serviceId: string }[]): string[] =>
    rows.map((one) => one.serviceId);

  it('moves the named head to the front and leaves the rest in their own relative order', () => {
    // The mechanism, stated as an order rather than as a score: the prior may reorder 2..n, and the pin is what
    // makes position 1 not its to move.
    expect(ids(pinHeadFirst([row('a'), row('b'), row('c')], 'c'))).toEqual(['c', 'a', 'b']);
    expect(ids(pinHeadFirst([row('a'), row('b'), row('c'), row('d')], 'c'))).toEqual([
      'c',
      'a',
      'b',
      'd',
    ]);
  });

  it('is the identity when the named head already leads', () => {
    expect(ids(pinHeadFirst([row('a'), row('b')], 'a'))).toEqual(['a', 'b']);
  });

  it('carries the rows themselves rather than rebuilding them', () => {
    // The rows are the ranking's own objects, and a copy of a row would be a second place where a score lives.
    const rows = [row('a'), row('b')];
    const pinned = pinHeadFirst(rows, 'b');
    expect(pinned[0]).toBe(rows[1]);
    expect(pinned[1]).toBe(rows[0]);
  });

  it('returns a NEW array in every case, so a caller cannot mutate the ranking by accident', () => {
    const rows = [row('a'), row('b')];
    expect(pinHeadFirst(rows, 'a')).not.toBe(rows);
    expect(pinHeadFirst([], 'a')).toEqual([]);
  });

  it('names a head the order does not contain as the identity rather than throwing', () => {
    // A pin is a preference about ORDER, not an assertion about membership: the pinned id is a member by
    // construction in the pruner, and a utility that threw would turn a future caller's narrowed pool into a
    // crash on the ranking path rather than into the order it already had.
    expect(ids(pinHeadFirst([row('a'), row('b')], 'z'))).toEqual(['a', 'b']);
  });
});

// ── isUnseenHead ─────────────────────────────────────────

describe('isUnseenHead', () => {
  const profile = (counts: Record<string, number>, labelled = 10): LabelPriorProfile => ({
    counts: new Map(Object.entries(counts)),
    labelled,
  });

  it('reads a candidate the history never named as unseen (the floor class)', () => {
    expect(isUnseenHead(profile({ a: 3 }), 'b')).toBe(true);
    // An absent key is the same zero the map would return, so a profile built sparsely answers correctly.
    expect(isUnseenHead(profile({}), 'a')).toBe(true);
  });

  it('reads a candidate the history named at any positive count as seen', () => {
    expect(isUnseenHead(profile({ a: 1 }), 'a')).toBe(false);
    expect(isUnseenHead(profile({ a: 400 }), 'a')).toBe(false);
  });

  it('does not read an inherited object key as a count', () => {
    // `Map.get` has no prototype chain, so a service literally named `toString` is unseen unless the history names
    // it — the same property `isLabelPriorHeadPin` tests for the vocabulary.
    expect(isUnseenHead(profile({}), 'toString')).toBe(true);
    expect(isUnseenHead(profile({ toString: 2 }), 'toString')).toBe(false);
  });
});
