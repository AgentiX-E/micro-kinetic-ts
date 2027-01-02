import { describe, expect, it } from 'vitest';

import {
  DEEPSEEK_CHAT_RATES,
  auditCost,
  byCostThenName,
  costOf,
  distinctFloors,
  lossFreeFloor,
  nullableNumber,
  requireTokenCount,
  ruleEdges,
  skipAt,
  type CostRow,
} from '../src/cost-model.js';
import { DEEPSEEK_FLASH_RATES, DEEPSEEK_CHAT_RATES as RATES_DIRECT } from '../src/token-rates.js';

/**
 * A row as an artifact writes it, in the fields the audit reads.
 *
 * The default is a case the model answered correctly at the corpus's own average (7 188 prompt tokens, 32
 * completion), so a test that changes one field changes exactly one thing.
 */
function row(over: Partial<CostRow> = {}): CostRow {
  return {
    datapack: 'x',
    promptTokens: 7_188,
    completionTokens: 32,
    answeredBy: 'model',
    correct: true,
    engineWinner: 'svc',
    engineMargin: 0.5,
    truth: ['svc'],
    ...over,
  };
}

describe('the rate table', () => {
  it('is the same tariff at two time tiers, and the older table is the PEAK one', () => {
    // A previous revision read the 1.87× as a conversion error. It is not: the published CNY card lists 1 / 4 off-peak and
    // 2 / 8 at peak, exactly double, so the table every artifact was priced with is a real tariff and the runs behind
    // those figures were mostly taken under the other one. Stated as a ratio so the two columns cannot drift apart.
    expect(DEEPSEEK_CHAT_RATES.inputPerMillion / DEEPSEEK_FLASH_RATES.inputPerMillion).toBe(2);
    expect(DEEPSEEK_CHAT_RATES.outputPerMillion / DEEPSEEK_FLASH_RATES.outputPerMillion).toBe(2);
    expect(DEEPSEEK_CHAT_RATES.cacheHitPerMillion! / DEEPSEEK_FLASH_RATES.cacheHitPerMillion!).toBe(
      2,
    );
  });

  it('prices a cache hit at 1/50th of a miss, which is why a two-number table cannot price a run', () => {
    // The ratio the whole report turns on: 81.25 % of one run's prompt tokens were hits, and a table that billed them
    // at the miss price overstated that run by 4.9×.
    expect(DEEPSEEK_FLASH_RATES.inputPerMillion / DEEPSEEK_FLASH_RATES.cacheHitPerMillion!).toBe(
      50,
    );
  });

  it('is one table, re-exported rather than restated', () => {
    // The audit imports the rates from `token-rates` and re-exports them for callers that only need the audit. Two
    // tables would drift silently: a provider change would move one price and leave the other billing at the old one.
    expect(DEEPSEEK_CHAT_RATES).toEqual(RATES_DIRECT);
  });
});

describe('costOf', () => {
  it('prices input and output separately, at the published rates', () => {
    // 1 M input at 2 and 1 M output at 8: the two columns are not interchangeable, and a single blended rate
    // would hide the 222:1 ratio that dominates this corpus.
    const cost = costOf(
      { promptTokens: 1_000_000, completionTokens: 1_000_000 },
      DEEPSEEK_CHAT_RATES,
    );
    expect(cost).toBeCloseTo(10, 9);
  });

  it('reproduces the invoice of the full-corpus run from its own token columns', () => {
    // The 20.81 CNY of run 45531140696, from 10 221 261 prompt and 46 085 completion tokens. This is the
    // arithmetic that identifies the bill as 98.2 % input rather than leaving it as a claim.
    const cost = costOf(
      { promptTokens: 10_221_261, completionTokens: 46_085 },
      DEEPSEEK_CHAT_RATES,
    );
    expect(cost).toBeCloseTo(20.81, 2);
  });

  it('refuses a corrupt token count instead of returning a negative or NaN bill', () => {
    // prompt and cache counts are clamped to >= 0, but completionTokens goes straight into the sum, and a
    // NaN in either column propagates. One bad artifact row then makes the whole invoice negative or NaN —
    // a number no reader can act on, printed as if measured.
    // A negative completion count is floored at zero (a clamp, like the other columns), not a refund.
    expect(costOf({ promptTokens: 100, completionTokens: -100 })).toBeGreaterThanOrEqual(0);
    // Non-finite counts cannot be clamped meaningfully — they are garbage and must be refused.
    expect(() => costOf({ promptTokens: Number.NaN, completionTokens: 0 })).toThrow(/promptTokens/);
    expect(() => costOf({ promptTokens: 100, completionTokens: Number.NaN })).toThrow(
      /completionTokens/,
    );
    expect(() =>
      costOf({ promptTokens: 100, completionTokens: 0, cacheHitTokens: Number.POSITIVE_INFINITY }),
    ).toThrow(/cacheHitTokens/);
  });

  it('refuses a rate that would make the bill negative or free', () => {
    expect(() =>
      costOf({ promptTokens: 1, completionTokens: 1 }, { inputPerMillion: 0, outputPerMillion: 8 }),
    ).toThrow(/inputPerMillion/);
    expect(() =>
      costOf(
        { promptTokens: 1, completionTokens: 1 },
        { inputPerMillion: 2, outputPerMillion: -1 },
      ),
    ).toThrow(/outputPerMillion/);
  });
});

describe('auditCost', () => {
  it('names the input share, which is the number the savings live in', () => {
    const audit = auditCost([row({ promptTokens: 9_000_000, completionTokens: 100_000 })]);
    expect(audit.inputShare).toBeGreaterThan(0.95);
    expect(audit.inputTokens).toBe(9_000_000);
  });

  it('groups by who settled the case, because a case the model did not settle is not a model cost', () => {
    const audit = auditCost([
      row({ datapack: 'a', answeredBy: 'model' }),
      row({ datapack: 'b', answeredBy: 'model' }),
      row({ datapack: 'c', answeredBy: 'prior' }),
    ]);
    const by = new Map(audit.strata.map((s) => [s.by, s]));
    expect(by.get('model')?.cases).toBe(2);
    expect(by.get('prior')?.cases).toBe(1);
    // Sorted by cost descending, so the largest line is the first one a reader sees.
    expect(audit.strata[0]!.by).toBe('model');
  });

  it('reports per-case cost, which is the only figure comparable across corpora', () => {
    const audit = auditCost([row({ promptTokens: 500_000, completionTokens: 0 })]);
    expect(audit.perCase).toBeCloseTo(1, 9);
  });

  it('refuses an empty artifact rather than reporting a zero average over no cases', () => {
    expect(() => auditCost([])).toThrow(/no rows/);
  });

  it('counts an unattributed row under its own name instead of dropping it', () => {
    const audit = auditCost([row({ answeredBy: null })]);
    expect(audit.strata.map((s) => s.by)).toEqual(['unattributed']);
  });
});

describe('skipAt', () => {
  it('prices the cases a floor would not call the model on, and what that costs in accuracy', () => {
    const rows = [
      row({ datapack: 'a', engineMargin: 2, correct: true }),
      row({ datapack: 'b', engineMargin: 1.2, correct: false, truth: ['svc'] }),
      row({ datapack: 'c', engineMargin: 0.2, correct: true }),
    ];
    const reading = skipAt(rows, 1);
    expect(reading.skipped).toBe(2);
    // Skipped cases answer with the engine's winner, so `b` becomes right: the delta is +1, not −1.
    expect(reading.gains).toBe(1);
    expect(reading.losses).toBe(0);
    expect(reading.delta).toBe(1);
    expect(reading.saved).toBeGreaterThan(0);
    expect(reading.accuracy).toBeCloseTo(1, 9);
  });

  it('separates a repair from a break, because a net zero over 30 and 30 is not a no-op', () => {
    // The single number `delta` cannot tell a rule that changes no answer from a rule that changes two and happens
    // to sum to nothing. The pair can, and the next corpus moves the second one.
    const rows = [
      row({ datapack: 'r', engineMargin: 2, correct: false, engineWinner: 'svc', truth: ['svc'] }),
      row({ datapack: 'b', engineMargin: 2, correct: true, engineWinner: 'wrong', truth: ['svc'] }),
    ];
    const reading = skipAt(rows, 1);
    expect(reading.gains).toBe(1);
    expect(reading.losses).toBe(1);
    expect(reading.delta).toBe(0);
    // And the accuracy is unchanged although two of two answers moved, which is exactly the reading the pair adds.
    expect(reading.accuracy).toBeCloseTo(0.5, 9);
  });

  it('is exclusive at the floor, because the shipped rule it prices is', () => {
    // `engineCertainty` fires on `margin > bar`. An inclusive price would sell a case the arm investigates, and the
    // only corpus on which that is invisible is one whose margins never equal a round number.
    const rows = [row({ datapack: 'edge', engineMargin: 0.9 })];
    expect(skipAt(rows, 0.9).skipped).toBe(0);
    expect(skipAt(rows, 0.9 - 1e-9).skipped).toBe(1);
  });

  it('treats a missing margin as below every floor, so an old artifact cannot silently skip everything', () => {
    const reading = skipAt([row({ engineMargin: null })], 0.9);
    expect(reading.skipped).toBe(0);
  });

  it('treats a non-finite margin as unmeasured, not as an infinitely high confidence', () => {
    // `nullableNumber` runs Number() on the JSON cell: a corrupt "abc" becomes NaN, which is finite-checked
    // nowhere. `NaN <= floor` is false, so the bad row is counted as a confident skip and its cost is added
    // to the "saved" column — a saving that exists only because the measurement was garbage. A non-finite
    // margin must be refused the same way a null one is: keep the model call, claim no saving.
    expect(nullableNumber('abc')).toBeNull();
    expect(nullableNumber(Number.POSITIVE_INFINITY)).toBeNull();
    expect(nullableNumber(Number.NaN)).toBeNull();
    const bad = [row({ engineMargin: Number.NaN })];
    const reading = skipAt(bad, 0.9);
    expect(reading.skipped).toBe(0);
    expect(reading.saved).toBe(0);
  });

  it('refuses an artifact with no margin column at all, because a skip curve read from it is fiction', () => {
    const noMargin = [{ ...row(), engineMargin: undefined }] as unknown as CostRow[];
    expect(() => skipAt(noMargin, 0.9)).toThrow(/engineMargin/);
  });

  it('refuses a floor outside the range the margin is measured on', () => {
    expect(() => skipAt([row()], Number.NaN)).toThrow(/floor/);
  });
});

describe('lossFreeFloor', () => {
  it('finds the floor that skips the most cases without losing a single one', () => {
    const rows = [
      // Three cases the engine already settles, at margins 3, 2 and 1.5.
      row({ datapack: 'a', engineMargin: 3, correct: true }),
      row({ datapack: 'b', engineMargin: 2, correct: true }),
      row({ datapack: 'c', engineMargin: 1.5, correct: true }),
      // One the model repairs, and which a floor above 0.2 would hand back to the engine, wrongly.
      row({
        datapack: 'd',
        engineMargin: 0.2,
        correct: true,
        engineWinner: 'wrong',
        truth: ['svc'],
      }),
    ];
    const floor = lossFreeFloor(rows);
    expect(floor).not.toBeNull();
    // The threshold is the highest margin that still DESTROYS a case — `d`, at 0.2 — and not the lowest margin in
    // the skipped set. That is the number a reader can act on: one step below it and the saving starts costing
    // cases. `skipAt` reproduces the same three skips from it, because the comparison is exclusive and `d` sits
    // exactly on the threshold rather than above it.
    expect(floor!.floor).toBeCloseTo(0.2, 9);
    expect(floor!.skipped).toBe(3);
    expect(floor!.gains).toBe(0);
    expect(floor!.losses).toBe(0);
    expect(floor!.delta).toBe(0);
  });

  it('returns null when no floor is loss-free, rather than reporting a saving that costs accuracy', () => {
    // Every case is a repair the engine gets wrong, so any skip loses one.
    const rows = [row({ engineMargin: 5, correct: true, engineWinner: 'wrong', truth: ['svc'] })];
    expect(lossFreeFloor(rows)).toBeNull();
  });

  it('silences every measured case when the engine answer never destroys one', () => {
    // No cliff means no threshold to sit under: the rule is loss-free everywhere, so the maximal saving is every
    // case that carries a margin. A floor returned as `null` here would hide a saving, not protect one.
    const rows = [
      row({ datapack: 'a', engineMargin: 3 }),
      row({ datapack: 'b', engineMargin: 0.1 }),
      row({ datapack: 'c', engineMargin: null }),
    ];
    const floor = lossFreeFloor(rows);
    expect(floor).not.toBeNull();
    expect(floor!.skipped).toBe(2);
    expect(floor!.losses).toBe(0);
    // The unmeasured row keeps its call: the floor is a threshold on a number, and this case has none.
    expect(floor!.accuracy).toBeCloseTo(1, 9);
  });
});

describe('ruleEdges', () => {
  it('names the highest margin at which the engine answer destroys a correct case, and the highest it repairs', () => {
    // These two numbers are the whole difference between a rule and a fit: above the first, the floor changes no
    // case at all, and the saving is proved rather than observed.
    const rows = [
      row({ datapack: 'destroy-high', engineMargin: 0.86, correct: true, engineWinner: 'wrong' }),
      row({ datapack: 'destroy-low', engineMargin: 0.3, correct: true, engineWinner: 'wrong' }),
      row({ datapack: 'repair', engineMargin: 0.55, correct: false, engineWinner: 'svc' }),
      row({ datapack: 'same', engineMargin: 4, correct: true }),
    ];
    const edges = ruleEdges(rows);
    expect(edges.destroys).toBeCloseTo(0.86, 9);
    expect(edges.repairs).toBeCloseTo(0.55, 9);
    // Above the cliff the priced rule is a no-op, which is the claim a dispatch can then falsify in one run.
    const reading = skipAt(rows, edges.destroys!);
    expect(reading.skipped).toBe(1);
    expect(reading.gains).toBe(0);
    expect(reading.losses).toBe(0);
  });

  it('keeps the MAXIMUM when the destroying margins arrive in ascending order', () => {
    // The edge is a maximum, not "the last one seen". Artifact order is the sample's order, which is the corpus's, so a
    // walk that kept the last destroying margin would answer a different number on a different export of the same run —
    // and the floor derived from it would be a fit to the file rather than to the arm.
    const edges = ruleEdges([
      row({ datapack: 'low', engineMargin: 0.3, correct: true, engineWinner: 'wrong' }),
      row({ datapack: 'low-repair', engineMargin: 0.2, correct: false, engineWinner: 'svc' }),
      row({ datapack: 'high', engineMargin: 0.86, correct: true, engineWinner: 'wrong' }),
      row({ datapack: 'high-repair', engineMargin: 0.55, correct: false, engineWinner: 'svc' }),
      // And two that would LOWER each edge, so the maximum is asserted from both directions rather than by first sight.
      row({ datapack: 'lower-repair', engineMargin: 0.1, correct: false, engineWinner: 'svc' }),
      row({ datapack: 'lower-destroy', engineMargin: 0.2, correct: true, engineWinner: 'wrong' }),
    ]);
    expect(edges.destroys).toBeCloseTo(0.86, 9);
    expect(edges.repairs).toBeCloseTo(0.55, 9);
  });

  it('reports no cliff when nothing is ever destroyed, which is a different claim from a zero margin', () => {
    const edges = ruleEdges([row({ engineMargin: 2, correct: true })]);
    expect(edges.destroys).toBeNull();
    expect(edges.repairs).toBeNull();
  });

  it('ignores a case whose margin was never measured, because an absent number has no edge', () => {
    const edges = ruleEdges([
      row({ engineMargin: null, correct: true, engineWinner: 'wrong' }),
      row({ engineMargin: 0.4, correct: true, engineWinner: 'wrong' }),
    ]);
    expect(edges.destroys).toBeCloseTo(0.4, 9);
  });

  it('refuses an artifact with no margin column, for the same reason the curve does', () => {
    const noMargin = [{ ...row(), engineMargin: undefined }] as unknown as CostRow[];
    expect(() => ruleEdges(noMargin)).toThrow(/engineMargin/);
  });
});

describe('the reading this iteration publishes', () => {
  it('is reproducible from the artifact it quotes', () => {
    // The corpus's own shape, coarsened to four strata: the audit must place the cost where the artifact puts it.
    const rows = [
      row({ datapack: 'a', answeredBy: 'model', promptTokens: 7_262 * 2, engineMargin: 0.3 }),
      row({ datapack: 'b', answeredBy: 'prior', promptTokens: 7_147, engineMargin: 1.4 }),
      row({ datapack: 'c', answeredBy: 'interface', promptTokens: 7_123, engineMargin: 1.1 }),
    ];
    const audit = auditCost(rows);
    expect(audit.cases).toBe(3);
    // 786 of 1 422 cases in the real artifact are settled without the model; here two of three are.
    expect(audit.strata.filter((s) => s.by !== 'model').reduce((sum, s) => sum + s.cases, 0)).toBe(
      2,
    );
  });
});

describe('the floor column a report prints', () => {
  it('lists one row per printed value, because the cliff is a margin and 0.863 is a rounding of it', () => {
    // `ruleEdges` answers with the corpus's own margin, `0.8629602…`. A reader who also asked for 0.863 would see the
    // same reading twice under two spellings, which looks like a step in a curve that has none.
    expect(distinctFloors([0.863, 0.8629602, 0.5])).toEqual([0.5, 0.8629602]);
  });

  it('keeps floors that differ by more than the printed resolution, and sorts them', () => {
    expect(distinctFloors([1.5, 0.3, 0.5, 0.87])).toEqual([0.3, 0.5, 0.87, 1.5]);
    // 0.863 and 0.870 print differently and are two rows; 0.863 and 0.8634 print the same and are one.
    expect(distinctFloors([0.8634, 0.863])).toEqual([0.863]);
  });

  it('answers with nothing for nothing, rather than with a placeholder row', () => {
    expect(distinctFloors([])).toEqual([]);
    expect(distinctFloors([1.5])).toEqual([1.5]);
  });

  it('dedupes on the PRINTED value (toFixed(3)), not on a fixed 5e-4 numeric gap', () => {
    // The contract is "one row per printed value", and the table prints with `toFixed(3)` (run-cost-audit.ts).
    // A 5e-4 gap is not that key: 0.8626 and 0.8634 differ by 8e-4 so both survived, yet both print "0.863" and
    // appeared as two identical rows; 0.8624 and 0.8628 differ by 4e-4 so the second was swallowed, yet they print
    // "0.862" and "0.863" and are two legitimate rows. Keying on the printed string fixes both directions.
    expect(distinctFloors([0.8626, 0.8634])).toEqual([0.8626]);
    expect(distinctFloors([0.8624, 0.8628])).toEqual([0.8624, 0.8628]);
  });
});

describe('the branches an artifact of one shape never reaches', () => {
  it('orders two strata of equal cost by name, so a report does not reshuffle between runs', () => {
    // A tie is not hypothetical: `door` and `certainty` differ by a fraction of a case's cost in a small sample,
    // and a sort that fell back to insertion order would print the table in artifact order.
    const audit = auditCost([
      row({ datapack: 'a', answeredBy: 'zeta' }),
      row({ datapack: 'b', answeredBy: 'alpha' }),
    ]);
    expect(audit.strata.map((s) => s.by)).toEqual(['alpha', 'zeta']);
  });

  it('reports a zero input share rather than NaN for an artifact that spent nothing', () => {
    // A dry run writes rows with zero tokens. Dividing by its total would put NaN in the column a reader trusts.
    const audit = auditCost([row({ promptTokens: 0, completionTokens: 0 })]);
    expect(audit.inputShare).toBe(0);
    expect(audit.perCase).toBe(0);
  });

  it('keeps the model call for a row whose margin is missing even though the column exists', () => {
    // The first row proves the column is there; the second is a case written before the value was carried. It must
    // not be skipped — a decision taken on a number that is not in the file is a decision nobody can re-read.
    const rows = [
      row({ datapack: 'a', engineMargin: 3 }),
      { ...row({ datapack: 'b' }), engineMargin: undefined } as unknown as CostRow,
    ];
    const reading = skipAt(rows, 0.5);
    expect(reading.skipped).toBe(1);
    expect(reading.accuracy).toBe(1);
  });

  it('returns no floor when no case carries a margin, rather than an empty skip that reads as a saving', () => {
    const rows = [row({ engineMargin: null }), row({ datapack: 'b', engineMargin: null })];
    expect(lossFreeFloor(rows)).toBeNull();
  });
});

describe('the two failure shapes a skip can hide', () => {
  it('counts a kept case that is wrong as wrong, and does not credit its engine answer', () => {
    // Below the floor the model runs; if the engine was also wrong, nothing about this case improves and the
    // accuracy column must not borrow the engine's answer for it.
    const rows = [
      row({ engineMargin: 0.1, correct: false, engineWinner: 'wrong', truth: ['svc'] }),
    ];
    const reading = skipAt(rows, 0.9);
    expect(reading.skipped).toBe(0);
    expect(reading.accuracy).toBe(0);
    expect(reading.saved).toBe(0);
  });

  it('lets the free-floor walk cross a case the engine repairs, which is a gain and not a loss', () => {
    // Engine right, model wrong, high margin: skipping it is +1, and a walk that stopped on any change would
    // stop here and report a floor of null.
    const rows = [
      row({ datapack: 'a', engineMargin: 2, correct: false, engineWinner: 'svc', truth: ['svc'] }),
      row({ datapack: 'b', engineMargin: 1.5, correct: true }),
    ];
    const floor = lossFreeFloor(rows);
    expect(floor!.skipped).toBe(2);
    expect(floor!.delta).toBe(1);
    expect(floor!.accuracy).toBe(1);
  });
});

describe('the risk the floor carries, stated in the same units', () => {
  it('reports a negative delta when a high-margin case was one only the model got right', () => {
    // The floor is a bet, and this is what losing it looks like: the engine was confident and wrong, the model was
    // right, and the case costs one point to skip. A reading that could not express this would be a sales sheet.
    const rows = [row({ engineMargin: 4, correct: true, engineWinner: 'wrong', truth: ['svc'] })];
    const reading = skipAt(rows, 0.9);
    expect(reading.delta).toBe(-1);
    expect(reading.accuracy).toBe(0);
    expect(reading.saved).toBeGreaterThan(0);
  });
});

describe('byCostThenName', () => {
  it('orders by cost first, so the largest line is the decision a reader sees', () => {
    expect(byCostThenName({ cost: 1, by: 'z' }, { cost: 2, by: 'a' })).toBeGreaterThan(0);
  });

  it('breaks a tie by code unit, ascending', () => {
    expect(byCostThenName({ cost: 1, by: 'alpha' }, { cost: 1, by: 'zeta' })).toBe(-1);
    expect(byCostThenName({ cost: 1, by: 'zeta' }, { cost: 1, by: 'alpha' })).toBe(1);
  });

  it('is a total order, so equal entries do not permute between runs', () => {
    // Two strata cannot share a name inside one audit, but a comparator that returned a non-zero for equal input
    // would make `sort` unstable across engines — the defect that costs a reader the ability to diff two reports.
    expect(byCostThenName({ cost: 1, by: 'x' }, { cost: 1, by: 'x' })).toBe(0);
  });
});

describe('the cache, which is 81 % of the tokens and 7 % of the bill', () => {
  it('bills a hit at the hit price and a miss at the miss price', () => {
    // 1 000 prompt tokens of which 800 hit: 200 at 1.00 + 800 at 0.02 = 216 micro-CNY, against 1 000 at the miss price.
    const priced = costOf(
      { promptTokens: 1_000, completionTokens: 0, cacheHitTokens: 800 },
      DEEPSEEK_FLASH_RATES,
    );
    expect(priced).toBeCloseTo(0.000216, 9);
    expect(priced).toBeLessThan(
      costOf({ promptTokens: 1_000, completionTokens: 0 }, DEEPSEEK_FLASH_RATES),
    );
  });

  it('bills every prompt token at the miss price when the table states no hit price', () => {
    // The no-cache bound, and the reason the hit price is opt-in: a cheaper number nobody named must not appear.
    const rates = { inputPerMillion: 1, outputPerMillion: 4 };
    expect(
      costOf({ promptTokens: 1_000, completionTokens: 0, cacheHitTokens: 800 }, rates),
    ).toBeCloseTo(0.001, 9);
  });

  it('floors a corrupt hit count at the prompt count instead of turning it into a discount', () => {
    // A record whose hit column exceeds its prompt column is corrupt; billing the difference as negative input would
    // report a refund.
    expect(
      costOf(
        { promptTokens: 10, completionTokens: 0, cacheHitTokens: 5_000 },
        DEEPSEEK_FLASH_RATES,
      ),
    ).toBeCloseTo(10 * 0.02 * 1e-6, 12);
    expect(
      costOf({ promptTokens: -5, completionTokens: 0, cacheHitTokens: 3 }, DEEPSEEK_FLASH_RATES),
    ).toBe(0);
  });

  it('prices an artifact conservatively when the table states no hit price', () => {
    // The audit's strata and its total both go through `costOf`, so a two-number table bills every prompt token at the
    // miss price in BOTH — the cache is still COUNTED (900 of 1 000), it is simply not discounted.
    const rows = [row({ promptTokens: 1_000, completionTokens: 0, cacheHitTokens: 900 })];
    const bound = auditCost(rows, { inputPerMillion: 1, outputPerMillion: 4 });
    expect(bound.total).toBeCloseTo(0.001, 9);
    expect(bound.cacheHitTokens).toBe(900);
    expect(bound.inputShare).toBeCloseTo(1, 9);
  });

  it('refuses a negative hit price, which would invert every saving in the report', () => {
    expect(() =>
      costOf(
        { promptTokens: 1, completionTokens: 0 },
        { inputPerMillion: 1, outputPerMillion: 1, cacheHitPerMillion: -1 },
      ),
    ).toThrow(/cacheHitPerMillion/);
  });

  it('refuses a hit price ABOVE the miss price, the other way to invert every saving', () => {
    // `assertRates`'s own comment says a hit that costs MORE than a miss "is not a tariff, it is a typo that would
    // invert every saving in the report" — but the guard only checked `>= 0`. A tariff with hit 100 and miss 1 was
    // accepted and priced a fully-cached 1M-token prompt at 100 CNY against a 1 CNY no-cache bound: the cache
    // became a 100× penalty. That is the same inversion as a negative price, from the opposite side of zero.
    // Both entry points call `assertRates`, so both must refuse it.
    const inverted = { inputPerMillion: 1, outputPerMillion: 1, cacheHitPerMillion: 100 };
    expect(() =>
      costOf({ promptTokens: 1_000_000, completionTokens: 0, cacheHitTokens: 1_000_000 }, inverted),
    ).toThrow(/cacheHitPerMillion/);
    expect(() => auditCost([row({ cacheHitTokens: 1_000_000 })], inverted)).toThrow(
      /cacheHitPerMillion/,
    );
  });

  it('accepts a hit price EQUAL to the miss price, which is the no-discount bound', () => {
    // Equality is NOT the typo: a table that prices a hit at the miss price states "the cache buys nothing", which
    // is the conservative two-number reading. Only STRICTLY above is refused, so the guard is `>` and not `>=`.
    const noDiscount = { inputPerMillion: 1, outputPerMillion: 1, cacheHitPerMillion: 1 };
    expect(
      costOf(
        { promptTokens: 1_000_000, completionTokens: 0, cacheHitTokens: 1_000_000 },
        noDiscount,
      ),
    ).toBe(1);
  });

  it('reports an unrecorded cache as unknown and a recorded zero as zero', () => {
    const unrecorded = auditCost([row({ promptTokens: 1_000, completionTokens: 0 })]);
    expect(unrecorded.cacheHitTokens).toBeNull();
    expect(unrecorded.cacheHitShare).toBeNull();
    const zero = auditCost([row({ promptTokens: 1_000, completionTokens: 0, cacheHitTokens: 0 })]);
    expect(zero.cacheHitTokens).toBe(0);
    expect(zero.cacheHitShare).toBe(0);
    const half = auditCost([
      row({ promptTokens: 1_000, completionTokens: 0, cacheHitTokens: 500 }),
    ]);
    expect(half.cacheHitShare).toBeCloseTo(0.5, 9);
  });

  it('survives an artifact whose only rows are unmeasured, without dividing by zero', () => {
    const empty = auditCost([row({ promptTokens: 0, completionTokens: 0, cacheHitTokens: 0 })]);
    expect(empty.cacheHitShare).toBeNull();
  });

  it('clamps a corrupt hit count in the audit summary to the prompt column, so the printed share cannot exceed 100 %', () => {
    // `costOf` (the bill) clamps hits to prompt, but `auditCost`'s own `cacheHitTokens` sum did not: a corrupt row
    // with more hits than prompt tokens printed "5,000.0 % of input" beside a bill that priced only 10 hits —
    // two arithmetics in one report, the exact shape this module has retracted three times. Run 45531140696's
    // real rows (6,204,649 / 7,636,769 = 81.25 %) are unaffected; this is the damaged-row boundary only.
    const audit = auditCost([
      row({ promptTokens: 10, completionTokens: 0, cacheHitTokens: 5_000 }),
    ]);
    expect(audit.cacheHitTokens).toBe(10);
    expect(audit.cacheHitShare).toBeCloseTo(1, 9);
  });
});

describe('nullableNumber (a previous revision)', () => {
  it('keeps a JSON null as null instead of Number(null) === 0', () => {
    // `run-cost-audit` wrote `engineMargin: Number(parsed['engineMargin'])`; an artifact row carrying
    // `"engineMargin": null` (a case whose margin was unmeasured) was silently read as 0, so
    // `ruleEdges.destroys` and the loss-free floor priced it as a measured zero margin. A file that
    // never recorded the column and a file that recorded null must stay distinct from a real 0.
    expect(nullableNumber(null)).toBeNull();
    expect(nullableNumber(undefined)).toBeNull();
  });

  it('parses real numbers and numeric strings unchanged', () => {
    expect(nullableNumber(0)).toBe(0);
    expect(nullableNumber(0.1)).toBeCloseTo(0.1, 9);
    expect(nullableNumber('0.25')).toBeCloseTo(0.25, 9);
    expect(nullableNumber(5000)).toBe(5000);
  });
});

describe('requireTokenCount — a billed token column must be measured (a previous revision)', () => {
  it('reads a real token count, including numeric strings', () => {
    expect(requireTokenCount(5000, 'promptTokens')).toBe(5000);
    expect(requireTokenCount('5000', 'promptTokens')).toBe(5000);
    expect(requireTokenCount(0, 'promptTokens')).toBe(0);
  });

  it('refuses a null token cell instead of pricing it as a free case', () => {
    // `Number(null ?? 0)` used to turn a present-but-null token cell into 0: a corrupt row was booked as a
    // case the model answered for free. Unlike engineMargin/cacheHitTokens, token counts are billed fields —
    // absent means unmeasured and must be refused, not silently zeroed. Run-cost-audit's own contract is to
    // exit 1 when an artifact cannot be priced.
    expect(() => requireTokenCount(null, 'promptTokens')).toThrow(/promptTokens/);
    expect(() => requireTokenCount(undefined, 'completionTokens')).toThrow(/completionTokens/);
  });

  it('refuses non-finite and negative token cells', () => {
    expect(() => requireTokenCount(Number.NaN, 'promptTokens')).toThrow(/promptTokens/);
    expect(() => requireTokenCount(Infinity, 'promptTokens')).toThrow(/promptTokens/);
    expect(() => requireTokenCount(-1, 'promptTokens')).toThrow(/promptTokens/);
  });
});
