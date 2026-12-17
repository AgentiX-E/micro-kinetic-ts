/**
 * An A/B is a paired observation per case, so these tests are about the pairing — the four-way split, the two
 * reachability columns, and the refusals — not about the engine.
 *
 * Each fixture makes the two arms disagree in exactly one way, because a population where they agree cannot tell
 * `gained` from `both`, and a population where the truth is unreachable in both cannot tell retrieval from ranking.
 */

import { describe, expect, it } from 'vitest';

import { diffArms, formatArmDiff, type ArmDiffRow } from '../src/arm-diff.js';
import { corpusCellOf, type PassLedgerInput } from '../src/pass-ledger.js';

/** A dump row. `candidates` is in the ENGINE's order, so element 0 is the arm's answer. */
function at(id: string, order: readonly string[]): PassLedgerInput {
  return {
    datapack: id,
    accepted: ['truth'],
    candidates: order.map((candidate) => ({ id: candidate, score: 0 })),
  };
}

/** A row whose acceptable answers are the given list. */
function judged(
  id: string,
  accepted: readonly string[],
  order: readonly string[],
): PassLedgerInput {
  return {
    datapack: id,
    accepted,
    candidates: order.map((candidate) => ({ id: candidate, score: 0 })),
  };
}

const ONE_CELL = (): string => 'C';

describe('diffArms — the four-way split', () => {
  it('reports a case both arms answer as `both`', () => {
    const [row] = diffArms([at('x', ['truth', 'other'])], [at('x', ['truth', 'other'])], ONE_CELL);
    expect(row).toMatchObject({
      cell: 'C',
      total: 1,
      control: 1,
      treated: 1,
      both: 1,
      gained: 0,
      lost: 0,
      neither: 0,
      unreachable: 0,
      reachChanged: 0,
      unjudged: 0,
    });
  });

  it('reports a case only the treated arm answers as what the knob gave', () => {
    const [row] = diffArms([at('x', ['other', 'truth'])], [at('x', ['truth', 'other'])], ONE_CELL);
    expect(row).toMatchObject({ control: 0, treated: 1, both: 0, gained: 1, lost: 0, neither: 0 });
  });

  it('reports a case only the control arm answers as what the knob cost', () => {
    const [row] = diffArms([at('x', ['truth', 'other'])], [at('x', ['other', 'truth'])], ONE_CELL);
    expect(row).toMatchObject({ control: 1, treated: 0, both: 0, gained: 0, lost: 1, neither: 0 });
  });

  it('reports a case neither arm answers as `neither`, which the knob is not blamed for', () => {
    const [row] = diffArms([at('x', ['other', 'truth'])], [at('x', ['other', 'truth'])], ONE_CELL);
    expect(row).toMatchObject({ control: 0, treated: 0, neither: 1, unreachable: 0 });
  });
});

describe('diffArms — the reachability columns', () => {
  it('counts a truth the control could not reach and the treated could, and does NOT call it a gain', () => {
    // The knob put the truth into the candidate set. That is retrieval, and folding it into `gained` would report a
    // change in which nodes exist as a change in how they are ordered — two different findings.
    const [row] = diffArms([at('x', ['other'])], [at('x', ['truth', 'other'])], ONE_CELL);
    expect(row).toMatchObject({
      control: 0,
      treated: 1,
      gained: 0,
      lost: 0,
      both: 0,
      neither: 0,
      unreachable: 1,
      reachChanged: 1,
    });
  });

  it('counts a truth unreachable in both arms once, and not as a reachability change', () => {
    const [row] = diffArms([at('x', ['other'])], [at('x', ['other', 'third'])], ONE_CELL);
    expect(row).toMatchObject({ unreachable: 1, reachChanged: 0, neither: 0 });
  });

  it('keeps an unreachable case in the raw counts, so the two accuracies the reader compares are the published ones', () => {
    // A cell table counts 666/735 including the nine cases no method can answer. If the diff dropped them the two
    // percentages on the last line would no longer be the numbers the cells print.
    const rows = diffArms(
      [at('x', ['truth']), at('y', ['other'])],
      [at('x', ['truth']), at('y', ['other'])],
      ONE_CELL,
    );
    const [row] = rows;
    expect(row).toMatchObject({ total: 2, control: 1, treated: 1, unreachable: 1 });
    expect(formatArmDiff(rows).split('\n').at(-1)).toContain('control 50.00% (1/2)');
  });
});

describe('diffArms — refusals', () => {
  it('refuses a case the treated arm dropped, naming the case', () => {
    expect(() =>
      diffArms([at('x', ['truth']), at('y', ['truth'])], [at('x', ['truth'])], ONE_CELL),
    ).toThrow('arm-diff: y is in the control arm and not in the treated arm');
  });

  it('refuses a case the treated arm invented', () => {
    expect(() =>
      diffArms([at('x', ['truth'])], [at('x', ['truth']), at('z', ['truth'])], ONE_CELL),
    ).toThrow('arm-diff: z is in the treated arm and not in the control arm');
  });

  it('refuses a control arm that carries one case twice', () => {
    // A directory holding two dumps — the forward and the boundary-free one — pairs a case with itself. Left
    // unchecked, the diff reports the difference between two SUITES as the effect of a knob.
    expect(() =>
      diffArms([at('x', ['truth']), at('x', ['truth'])], [at('x', ['truth'])], ONE_CELL),
    ).toThrow('arm-diff: the control arm carries x twice');
  });

  it('refuses a treated arm that carries one case twice', () => {
    expect(() =>
      diffArms([at('x', ['truth'])], [at('x', ['truth']), at('x', ['truth'])], ONE_CELL),
    ).toThrow('arm-diff: the treated arm carries x twice');
  });

  it('refuses two arms that disagree about what is acceptable, because the truth is not the knob', () => {
    expect(() =>
      diffArms([judged('x', ['a'], ['a'])], [judged('x', ['b'], ['a'])], ONE_CELL),
    ).toThrow(
      'arm-diff: x has acceptable answers [a] in the control arm and [b] in the treated arm',
    );
  });

  it('accepts the same several answers in the same order', () => {
    const [row] = diffArms(
      [judged('x', ['a', 'b'], ['a'])],
      [judged('x', ['a', 'b'], ['b'])],
      ONE_CELL,
    );
    expect(row).toMatchObject({ both: 1 });
  });
});

describe('diffArms — populations and cells', () => {
  it('returns nothing for an empty population rather than a row of zeros', () => {
    expect(diffArms([], [], ONE_CELL)).toEqual([]);
  });

  it('counts an unjudged case and puts it in no other column', () => {
    const [row] = diffArms([judged('x', [], ['a'])], [judged('x', [], ['a'])], ONE_CELL);
    expect(row).toMatchObject({
      total: 1,
      control: 0,
      treated: 0,
      unjudged: 1,
      unreachable: 0,
      both: 0,
    });
  });

  it('splits nine RCAEval cells and orders them the way the published tables print them', () => {
    const control = [
      at('rcaeval-re3_re3ob_adservice_cpu_1', ['truth']),
      at('rcaeval-re1_re1ss_orders_loss_1', ['truth']),
      at('rcaeval-re2_re2tt_payment_delay_1', ['truth']),
      at('rcaeval-re1_re1ob_adservice_cpu_1', ['truth']),
    ];
    const rows = diffArms(control, control, corpusCellOf);
    expect(rows.map((row) => row.cell)).toEqual([
      'RE1:OnlineBoutique',
      'RE1:SockShop',
      'RE2:TrainTicket',
      'RE3:OnlineBoutique',
    ]);
    expect(rows.every((row) => row.both === 1 && row.total === 1)).toBe(true);
  });
});

describe('formatArmDiff — the report a reader reproduces', () => {
  const rows: ArmDiffRow[] = diffArms(
    [at('rcaeval-re1_re1tt_a', ['other', 'truth']), at('rcaeval-re1_re1tt_b', ['truth', 'other'])],
    [at('rcaeval-re1_re1tt_a', ['truth', 'other']), at('rcaeval-re1_re1tt_b', ['other', 'truth'])],
    corpusCellOf,
  );

  it('prints a header, one line per cell, a total, and both accuracies', () => {
    const lines = formatArmDiff(rows).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('cell');
    expect(lines[0]).toContain('reachChg');
    expect(lines[1]).toContain('RE1:TrainTicket');
    expect(lines[2]).toContain('— total');
    expect(lines[3]).toBe(
      'control 50.00% (1/2)  treated 50.00% (1/2)  net +0 cases  (gained 1, lost 1)',
    );
  });

  it('prints the signed net on the row, so a cost cannot read as a gain', () => {
    const swapped = diffArms([at('x', ['truth'])], [at('x', ['other'])], ONE_CELL)[0]!;
    expect(formatArmDiff([swapped]).split('\n')[1]).toContain('-1');
  });

  it('prints a gain with its plus sign, on the row and on the total', () => {
    const rows = diffArms([at('x', ['other', 'truth'])], [at('x', ['truth', 'other'])], ONE_CELL);
    const lines = formatArmDiff(rows).split('\n');
    expect(lines[1]).toContain('+1');
    expect(lines[2]).toContain('+1');
    expect(lines[3]).toContain('net +1 cases');
  });

  it('prints a dash rather than a division for an empty population', () => {
    expect(formatArmDiff([]).split('\n').at(-1)).toBe(
      'control — (0/0)  treated — (0/0)  net +0 cases  (gained 0, lost 0)',
    );
  });

  it('keeps the reachability and unjudged columns on every row, including when they are zero', () => {
    const header = formatArmDiff(rows).split('\n')[0]!;
    expect(header).toContain('unreach');
    expect(header.trimEnd().endsWith('unj')).toBe(true);
  });
});
