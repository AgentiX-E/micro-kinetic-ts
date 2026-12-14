/**
 * The absence LEDGER — an absent truth's owner, per cell and by name.
 *
 * `docs/pool-absence-ledger.md` opens with the number this instrument exists for: nine of the sixty-nine misses on
 * the nine cells have no rank at all, and the census that counts them cannot say who deleted them. `explained` was
 * an inference — measured before, absent now, therefore the operator — and it is an inference that is only valid
 * where the pool filter reads the space the operator wrote. On a graph the builder normalised it is not: the
 * transform's floor removes a node no charge touched.
 *
 * These tests pin the four things that make the ledger a reading:
 *
 * 1. **The split comes from `classifyTruthAbsence`**, not from a second set of thresholds spelled here, so a
 *    boundary that moves moves the report with it.
 * 2. **A cell's counts sum to the absences it has**, with `unmeasured` and `errored` printed outside the split
 *    rather than inside as zeros — a population that could not be measured is not a population that is empty.
 * 3. **The named cases carry both rises**, and `explainerWeaker` is absent rather than `false` when either rise is
 *    missing: a comparison that could not be made is not a comparison that came out negative.
 * 4. **The order is stable**, because a named population is only useful if the same names come back in the same
 *    places when two artifacts are diffed.
 */

import { describe, expect, it } from 'vitest';

import {
  absenceCases,
  explainerWeaker,
  formatAbsenceLedger,
  summarizeAbsenceLedger,
  type LossRecord,
} from '../src/loss-census.js';

/** A census row with every field the ledger reads, defaulted to a ranked, correct case. */
function record(overrides: Partial<LossRecord> & { caseId: string }): LossRecord {
  return {
    cell: 'RE2:OnlineBoutique',
    faultType: 'delay',
    truth: 'checkoutservice',
    correct: false,
    pool: 6,
    truthInGraph: true,
    ...overrides,
  };
}

describe('summarizeAbsenceLedger', () => {
  it('counts the measured classes apart, per cell, and orders the cells', () => {
    const rows = summarizeAbsenceLedger([
      record({ caseId: 'a', cell: 'RE2:SockShop', truthAnomalyBefore: 0.7, truthAnomalyAfter: 0 }),
      record({ caseId: 'b', truthAnomalyBefore: 1.85, truthAnomalyAfter: 0 }),
      record({ caseId: 'c', truthAnomalyBefore: 1.85, truthAnomalyAfter: 1.2 }),
      record({ caseId: 'd', truthAnomalyBefore: 1.85, truthAnomalyAfter: 1.85 }),
      record({ caseId: 'e', truthAnomalyBefore: 0, truthAnomalyAfter: 0 }),
      record({ caseId: 'f', truthAnomalyBefore: 1.1 }),
      record({ caseId: 'g', truthInGraph: false }),
      record({ caseId: 'h', correct: true, truthRank: 1 }),
    ]);
    expect(rows.map((r) => `${r.suite}:${r.system}`)).toEqual([
      'RE2:OnlineBoutique',
      'RE2:SockShop',
    ]);
    const ob = rows[0]!;
    expect(ob.cases).toBe(7);
    expect(ob.misses).toBe(6);
    expect(ob.zeroed).toBe(1);
    expect(ob.partial).toBe(1);
    expect(ob.floored).toBe(1);
    expect(ob.silent).toBe(1);
    expect(ob.explained).toBe(1);
    expect(ob.notInGraph).toBe(1);
    expect(ob.unmeasured).toBe(0);
    expect(ob.errored).toBe(0);
    // The other cell is one deletion and nothing else, which is what makes the per-cell split a statement rather
    // than a total restated nine times.
    expect(rows[1]!.zeroed).toBe(1);
    expect(rows[1]!.cases).toBe(1);
  });

  it('counts a thrown analysis outside the split, because it has no candidate set to be absent from', () => {
    const rows = summarizeAbsenceLedger([
      record({ caseId: 'boom', errored: true, truthInGraph: false }),
      record({ caseId: 'fine', truthAnomalyBefore: 1, truthAnomalyAfter: 0 }),
    ]);
    expect(rows[0]!.errored).toBe(1);
    expect(rows[0]!.zeroed).toBe(1);
    // The two populations outside the split are printed on their own line, so a zero in a column can never be
    // read as "this class is empty" when the truth is "this artifact could not measure it".
    const lines = formatAbsenceLedger(rows, absenceCases([
      record({ caseId: 'boom', errored: true, truthInGraph: false }),
    ])).join('\n');
    expect(lines).toContain('1 errored');
  });

  it('counts the weaker-explainer population inside the zeroed one, and only when both rises exist', () => {
    const rows = summarizeAbsenceLedger([
      // A charge from a callee that rose less than the truth: the pre-registered story of §4.
      record({
        caseId: 'weak',
        truthAnomalyBefore: 1.85,
        truthAnomalyAfter: 0,
        truthLevelRise: 21.04,
        truthExplainer: { via: 'emailservice', contribution: 2.2, levelRise: 3.1 },
      }),
      // A charge from a callee that rose more: the operator read the data correctly.
      record({
        caseId: 'strong',
        truthAnomalyBefore: 1.85,
        truthAnomalyAfter: 0,
        truthLevelRise: 2,
        truthExplainer: { via: 'cartservice', contribution: 2.2, levelRise: 9 },
      }),
      // A charge with no rise on the explainer's side: unmeasurable, so it is neither.
      record({
        caseId: 'unmeasured-rise',
        truthAnomalyBefore: 1.85,
        truthAnomalyAfter: 0,
        truthLevelRise: 4,
        truthExplainer: { via: 'adservice', contribution: 2.2 },
      }),
      // A partial charge cannot be counted here at all: the count is about `zeroed`.
      record({
        caseId: 'partial',
        truthAnomalyBefore: 2,
        truthAnomalyAfter: 1,
        truthLevelRise: 9,
        truthExplainer: { via: 'adservice', contribution: 1, levelRise: 1 },
      }),
    ]);
    expect(rows[0]!.zeroed).toBe(3);
    expect(rows[0]!.partial).toBe(1);
    expect(rows[0]!.weakerExplainer).toBe(1);
  });
});

describe('explainerWeaker', () => {
  it('is absent, not false, when either rise was never measured', () => {
    expect(explainerWeaker({})).toBeUndefined();
    expect(explainerWeaker({ truthLevelRise: 5 })).toBeUndefined();
    expect(explainerWeaker({ truthExplainer: { via: 'x', contribution: 1, levelRise: 2 } })).toBe(
      undefined,
    );
  });

  it('compares the two rises, and a tie is not weaker', () => {
    expect(
      explainerWeaker({
        truthLevelRise: 5,
        truthExplainer: { via: 'x', contribution: 1, levelRise: 4 },
      }),
    ).toBe(true);
    expect(
      explainerWeaker({
        truthLevelRise: 5,
        truthExplainer: { via: 'x', contribution: 1, levelRise: 5 },
      }),
    ).toBe(false);
  });
});

describe('absenceCases', () => {
  it('names every absent truth in a stable order and keeps ranked ones out', () => {
    const cases = absenceCases([
      record({ caseId: 'z2', cell: 'RE2:SockShop', truthAnomalyBefore: 0.7, truthAnomalyAfter: 0 }),
      record({ caseId: 'ok', correct: true, truthRank: 1, truthAnomalyBefore: 3 }),
      record({ caseId: 'a1', truthAnomalyBefore: 1.85, truthAnomalyAfter: 0 }),
    ]);
    expect(cases.map((c) => c.caseId)).toEqual(['a1', 'z2']);
    expect(cases[0]!.absence).toBe('zeroed');
    expect(cases[0]!.before).toBe(1.85);
    expect(cases[0]!.after).toBe(0);
    // Ordering is cell-then-case, so the two cells keep the artifact's own grouping rather than an insertion order
    // that changes with the corpus walk.
    expect(cases[1]!.cell).toBe('RE2:SockShop');
  });

  it('carries the explainer and both rises through, so the ledger can be read without the raw rows', () => {
    const [one] = absenceCases([
      record({
        caseId: 're2ob_checkoutservice_delay_1',
        truthAnomalyBefore: 1.852498304465342,
        truthAnomalyAfter: 0,
        truthShare: 1,
        truthLevelRise: 21.044303797468352,
        truthExplainer: { via: 'emailservice', contribution: 2.2, levelRise: 3.4 },
      }),
    ]);
    expect(one).toEqual({
      caseId: 're2ob_checkoutservice_delay_1',
      cell: 'RE2:OnlineBoutique',
      truth: 'checkoutservice',
      absence: 'zeroed',
      before: 1.852498304465342,
      after: 0,
      share: 1,
      via: 'emailservice',
      truthRise: 21.044303797468352,
      viaRise: 3.4,
      explainerWeaker: true,
    });
  });
});

describe('formatAbsenceLedger', () => {
  it('prints the split, a total, and one line per named case with both rises', () => {
    const records = [
      record({
        caseId: 're2ob_checkoutservice_delay_1',
        truthAnomalyBefore: 1.85,
        truthAnomalyAfter: 0,
        truthShare: 1,
        truthLevelRise: 21.04,
        truthExplainer: { via: 'emailservice', contribution: 2.2, levelRise: 3.1 },
      }),
      record({ caseId: 'silent', truthAnomalyBefore: 0, truthAnomalyAfter: 0 }),
    ];
    const lines = formatAbsenceLedger(
      summarizeAbsenceLedger(records),
      absenceCases(records),
    ).join('\n');
    expect(lines).toContain('absence ledger');
    expect(lines).toContain('ALL');
    // The named line is what a reader uses: class, cell, case, the three numbers and the two rises.
    expect(lines).toContain('zeroed');
    expect(lines).toContain('re2ob_checkoutservice_delay_1');
    expect(lines).toContain('via emailservice');
    expect(lines).toContain('rise 21.04 vs via 3.10  WEAKER');
    // …and a case the ledger cannot place says so rather than printing a comparison it did not make.
    expect(lines).toContain('rise unmeasured');
  });

  it('prints `-` for every number the artifact did not carry', () => {
    const records = [record({ caseId: 'no-columns' })];
    const lines = formatAbsenceLedger(
      summarizeAbsenceLedger(records),
      absenceCases(records),
    ).join('\n');
    expect(lines).toContain('before - after - share -');
    expect(lines).toContain('not in the split: 1 unmeasured');
  });
});
