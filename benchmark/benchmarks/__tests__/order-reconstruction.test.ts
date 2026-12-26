/**
 * The reconstruction is the control a "what did the pass do" reading needs, so these tests are about the two
 * order transforms it rebuilds and the three inputs it refuses — not about the engine, whose own functions it
 * calls.
 *
 * Every fixture is stated as `[name, weight, slope]` triples with the score the run published beside them, because
 * that is the only thing the artifact carries: a test that handed the reconstruction a pre-computed score order
 * would be testing the answer it is supposed to derive.
 */

import { describe, expect, it } from 'vitest';

import { readCase, reconstructOrder, type OrderCandidate } from '../src/order-reconstruction.js';

/** One candidate: an id, the score the run published, and its triples. */
function candidate(
  id: string,
  score: number,
  terms: ReadonlyArray<readonly [string, number | null, number | null]>,
): OrderCandidate {
  return { id, score, terms };
}

/** A candidate whose only terms are a base contribution and a prior contribution. */
function withPrior(id: string, base: number, prior: number): OrderCandidate {
  return candidate(id, base + prior, [
    ['selfAnomalyLog1p', 1, base],
    ['labelPrior', 0.1, prior / 0.1],
  ]);
}

/** The absent emission triple every recorded case carries when the map does not hold the node. */
const NO_EMISSION: readonly [string, null, null] = ['emission', null, null];

describe('reconstructOrder — the two jurisdictions, rebuilt from the dump', () => {
  it('publishes the head of the QUIET order, which is the residual the ledger could not explain', () => {
    // The shape of `re1ob_checkoutservice_loss_3` in miniature: `b` out-scores `a` (2.0 against 1.0) and is
    // published SECOND, because `a` leads the order the prior would have produced had it been silent (1.0 against
    // 0.5). The printed scores are self-consistent — this is an order transform, not a rendering slip.
    const result = reconstructOrder([withPrior('a', 1, 0), withPrior('b', 0.5, 1.5)]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.order).toEqual(['a', 'b']);
    expect(result.value.scoreHead).toBe('b');
    expect(result.value.jurisdictionMoves).toBe(true);
  });

  it('keeps an unmeasured node in its slot while the measured stratum permutes', () => {
    // The jurisdiction's slots are the ranking WITHOUT the term (`score − emission`), and only the measured ones
    // are refilled in score order. `c` emits 1.5 per request and so leads on score (2.5 against `a`'s 2.0), while
    // `a` leads without it (2.0 against `c`'s 1.0); `b` measures nothing, so it keeps slot 1 and `a` falls to
    // third — a position `a` would not hold under a plain score sort.
    const result = reconstructOrder([
      candidate('a', 2, [
        ['selfAnomalyLog1p', 1, 2],
        ['emission', 0.5, 0],
      ]),
      candidate('c', 2.5, [
        ['selfAnomalyLog1p', 1, 1],
        ['emission', 0.5, 3],
      ]),
      candidate('b', 1.5, [['selfAnomalyLog1p', 1, 1.5]]),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.order).toEqual(['c', 'b', 'a']);
    expect(result.value.scoreHead).toBe('c');
  });

  it('reads membership from the emission triple, so a measured ZERO still joins the stratum', () => {
    // `x` measures zero and `y` measures 1.5; both are measured, so the stratum is slots {0, 2} and `y` takes the
    // head. With `x`'s triple absent instead the stratum is slot {2} alone, nothing permutes, and `x` keeps the
    // head. The two answers differ only in whether the triple carried factors — the membership the engine reads.
    const both = reconstructOrder([
      candidate('x', 2, [
        ['selfAnomalyLog1p', 1, 2],
        ['emission', 0.5, 0],
      ]),
      candidate('y', 2.5, [
        ['selfAnomalyLog1p', 1, 1],
        ['emission', 0.5, 3],
      ]),
      candidate('z', 1.5, [['selfAnomalyLog1p', 1, 1.5]]),
    ]);
    expect(both.ok).toBe(true);
    if (!both.ok) return;
    expect(both.value.order).toEqual(['y', 'z', 'x']);

    const xAbsent = reconstructOrder([
      candidate('x', 2, [['selfAnomalyLog1p', 1, 2]]),
      candidate('y', 2.5, [
        ['selfAnomalyLog1p', 1, 1],
        ['emission', 0.5, 3],
      ]),
      candidate('z', 1.5, [['selfAnomalyLog1p', 1, 1.5]]),
    ]);
    expect(xAbsent.ok).toBe(true);
    if (!xAbsent.ok) return;
    expect(xAbsent.value.order).toEqual(['x', 'z', 'y']);
  });

  it('treats the writer’s absent triple as unmeasured, the same as no triple at all', () => {
    // `terms-dump.ts` writes `[name, null, null]` for a source that did not carry the candidate — the shape a
    // recorded dump actually uses. It must read as absence, not as a measured zero, or every node in a case with
    // no emission channel would join a stratum it was never measured in.
    const result = reconstructOrder([
      candidate('x', 2, [['selfAnomalyLog1p', 1, 2], NO_EMISSION]),
      candidate('y', 2.5, [
        ['selfAnomalyLog1p', 1, 1],
        ['emission', 0.5, 3],
      ]),
      candidate('z', 1.5, [['selfAnomalyLog1p', 1, 1.5]]),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.order).toEqual(['x', 'z', 'y']);
  });

  it('sums a term that appears twice rather than keeping the last, as the score does', () => {
    // Some families build one term per contributing edge. A reader that overwrote would disagree with the score
    // on exactly the candidates whose score was built from the most evidence.
    const result = reconstructOrder([
      candidate('a', 1.5, [
        ['lat', 0.5, 1],
        ['lat', 0.5, 2],
      ]),
      candidate('b', 1.0, [['lat', 0.5, 2]]),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.order).toEqual(['a', 'b']);
  });

  it('breaks a score tie by id, so the reported head cannot depend on the recorded order', () => {
    // The proxy's tie-break is the recorded index, which is a choice; the SCORE head is stated here with the
    // engine's own comparator (`score` then id) so the two readings cannot disagree about a tie for a reason
    // nobody wrote down.
    const result = reconstructOrder([
      candidate('b', 1, [['selfAnomalyLog1p', 1, 1]]),
      candidate('a', 1, [['selfAnomalyLog1p', 1, 1]]),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.scoreHead).toBe('a');
    expect(result.value.order).toEqual(['a', 'b']);
  });

  it('is a permutation: it invents no candidate and drops none', () => {
    const result = reconstructOrder([
      withPrior('a', 1, 0),
      withPrior('b', 2, 0.3),
      withPrior('c', 0.2, -0.1),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.value.order].sort()).toEqual(['a', 'b', 'c']);
  });

  it('reports an empty case as empty rather than refusing it', () => {
    // A case whose pool admitted nothing has no head to pin, and the pin's own guard is `at <= 0`. The vacuity
    // case must not be an error: a run of an empty population is a fact about the population.
    const result = reconstructOrder([]);
    expect(result).toEqual({
      ok: true,
      value: { order: [], scoreHead: undefined, jurisdictionMoves: false, residual: 0 },
    });
  });
});

describe('reconstructOrder — the three inputs it refuses', () => {
  it('refuses a dump without terms, naming the candidate', () => {
    const result = reconstructOrder([{ id: 'a', score: 1 }]);
    expect(result).toMatchObject({ ok: false, reason: 'no-terms' });
    if (result.ok) return;
    expect(result.detail).toContain('a');
  });

  it('refuses a candidate with no score, because an order needs a key', () => {
    const result = reconstructOrder([{ id: 'a', score: null, terms: [['lat', 1, 1]] }]);
    expect(result).toMatchObject({ ok: false, reason: 'no-score' });
  });

  it('refuses a dump whose terms do not reproduce its own score, and quotes the gap', () => {
    // The order this module builds would otherwise be about a number the artifact never published.
    const result = reconstructOrder([
      candidate('a', 2.5, [['selfAnomalyLog1p', 1, 1]]),
      candidate('b', 1, [['selfAnomalyLog1p', 1, 1]]),
    ]);
    expect(result).toMatchObject({ ok: false, reason: 'sum-disagrees' });
    if (result.ok) return;
    expect(result.detail).toContain('1.5');
  });

  it('accepts a dump whose residual is a printing artefact rather than a different number', () => {
    const result = reconstructOrder([
      candidate('a', 0.1 + 0.2, [
        ['x', 0.1, 1],
        ['y', 0.2, 1],
      ]),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.residual).toBeLessThan(1e-9);
  });
});

describe('readCase — what a reconstruction says about a recorded case', () => {
  it('calls a case the terms explain `terms-explain`, with no difference to name', () => {
    const reading = readCase(['a', 'b'], [withPrior('a', 1, 0), withPrior('b', 0.5, 1.5)]);
    expect(reading).toMatchObject({
      verdict: 'terms-explain',
      firstDifference: -1,
      refusal: undefined,
      jurisdictionMoves: true,
    });
  });

  it('calls a case the passes moved `pass-moved` and names the first position', () => {
    // The reconstruction is the control; a published order that differs from it is a case a pass decided.
    const reading = readCase(['b', 'a'], [withPrior('a', 1, 0), withPrior('b', 0.5, 1.5)]);
    expect(reading).toMatchObject({ verdict: 'pass-moved', firstDifference: 0 });
  });

  it('calls a case it cannot rebuild `refused`, and carries the reason rather than a guess', () => {
    const reading = readCase(['a'], [{ id: 'a', score: 1 }]);
    expect(reading).toMatchObject({ verdict: 'refused', firstDifference: -1 });
    expect(reading.refusal).toContain('no-terms');
  });

  it('compares position by position, so a later divergence is not reported as a head change', () => {
    const reading = readCase(
      ['a', 'c', 'b'],
      [withPrior('a', 1, 0), withPrior('b', 0.5, 1.5), withPrior('c', 0.1, 0)],
    );
    expect(reading).toMatchObject({ verdict: 'pass-moved', firstDifference: 1 });
  });
});
