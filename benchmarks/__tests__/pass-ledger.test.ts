/**
 * The pass ledger prices the two relational passes on the repository's own artifact, so these tests are about the
 * arithmetic a reader will reproduce — not about the engine.
 *
 * Each case is built so the two readings disagree in exactly one way, because a fixture where they agree cannot
 * tell `gained` from `both`: the whole instrument is the four-way split, and a population that only exercises one
 * of the four cells would pass a broken split.
 */

import { describe, expect, it } from 'vitest';

import {
  buildPassLedger,
  controlOrder,
  corpusCellOf,
  formatPassLedger,
  scoreOrder,
  type PassLedgerInput,
} from '../src/pass-ledger.js';

/** A candidate as the dump spells it. */
function at(id: string, score: number): { id: string; score: number } {
  return { id, score };
}

/**
 * A candidate carrying the triples the control needs.
 *
 * `base` and `prior` are stated as the two contributions rather than as a total, because the whole point of the
 * control is that the two are separable: the prior is what the pin silences, and the base is what it re-orders.
 */
function withTerms(
  id: string,
  base: number,
  prior = 0,
): {
  id: string;
  score: number;
  terms: ReadonlyArray<readonly [string, number | null, number | null]>;
} {
  return {
    id,
    score: base + prior,
    terms: [
      ['selfAnomalyLog1p', 1, base],
      ['labelPrior', 0.1, prior / 0.1],
    ],
  };
}

/** A dump row with exactly one acceptable answer unless the test says otherwise. */
function row(
  datapack: string,
  accepted: readonly string[],
  candidates: PassLedgerInput['candidates'],
): PassLedgerInput {
  return { datapack, accepted, candidates };
}

const ONE_CELL = (): string => 'C';

describe('scoreOrder — the proxy, for a dump without terms', () => {
  it('sorts by descending score', () => {
    expect(scoreOrder([at('a', 1), at('b', 3), at('c', 2)])).toEqual([1, 2, 0]);
  });

  it('breaks a tie by the RECORDED index, so the order is reproducible', () => {
    // A stable tie-break is a choice rather than a measurement, and this is the choice. The ledger reports how
    // often it could have mattered (`tiedHeads`) precisely because no assertion here can make it correct.
    expect(scoreOrder([at('a', 2), at('b', 2), at('c', 2)])).toEqual([0, 1, 2]);
  });

  it('is a permutation: it invents no candidate and drops none', () => {
    const order = scoreOrder([at('a', -1), at('b', 7.5), at('c', 0)]);
    expect([...order].sort((x, y) => x - y)).toEqual([0, 1, 2]);
  });

  it('keeps a null score at the floor rather than dropping the candidate', () => {
    // A producer that left `score` null (an older dump, a diagnostic arm) still has a published order, and the
    // proxy must be a permutation of it: dropping the row would silently shrink the population.
    const order = scoreOrder([{ id: 'a', score: null }, at('b', 1)]);
    expect(order).toEqual([1, 0]);
  });
});

describe('scoreOrder — the tie-break the row reports', () => {
  it('breaks a tie by the recorded index, so two null scores keep their order', () => {
    const order = scoreOrder([
      { id: 'a', score: null },
      { id: 'b', score: null },
    ]);
    expect(order).toEqual([0, 1]);
  });
});

describe('controlOrder — the reconstruction first, the proxy only as a fallback', () => {
  it('reads the reconstruction when every candidate carries terms', () => {
    // `b` out-scores `a` (2.0 against 1.0) and is published SECOND, which is the pin: `a` leads the order the
    // prior would have produced had it been silent. The control must reproduce the PUBLISHED order here, not the
    // score order, or every such case is filed as a pass loss — the defect a previous revision measured at 56 cases on
    // RCAEval.
    const control = controlOrder([withTerms('a', 1), withTerms('b', 0.5, 1.5)]);
    expect(control).toEqual({ order: [0, 1], proxy: false, jurisdictionMoves: true });
  });

  it('falls back to the proxy when the dump carries no terms, and says so', () => {
    const control = controlOrder([at('a', 1), at('b', 2)]);
    expect(control).toEqual({ order: [1, 0], proxy: true, jurisdictionMoves: false });
  });

  it('falls back rather than guessing when the terms do not reproduce the score', () => {
    const control = controlOrder([
      { id: 'a', score: 9, terms: [['selfAnomalyLog1p', 1, 1]] as const },
      { id: 'b', score: 2, terms: [['selfAnomalyLog1p', 1, 2]] as const },
    ]);
    expect(control).toMatchObject({ proxy: true, order: [0, 1] });
  });

  it('is a permutation of the published array, so no index can escape it', () => {
    const control = controlOrder([
      withTerms('a', 0.5, 1.5),
      withTerms('b', 1),
      withTerms('c', 0.2),
    ]);
    expect([...control.order].sort((x, y) => x - y)).toEqual([0, 1, 2]);
  });
});

describe('buildPassLedger — the four-way split', () => {
  it('reports a case both readings answer as `both` and in neither pass column', () => {
    const [ledger] = buildPassLedger([row('x1', ['a'], [at('a', 2), at('b', 1)])], ONE_CELL);
    expect(ledger).toMatchObject({
      cell: 'C',
      total: 1,
      published: 1,
      controlled: 1,
      both: 1,
      gained: 0,
      lost: 0,
      neither: 0,
    });
  });

  it('reports a case only the PUBLISHED order answers as what the passes gave', () => {
    // The pass moved `a` to the head although `b` out-scores it: this is the case the passes exist for.
    const [ledger] = buildPassLedger([row('x1', ['a'], [at('a', 1), at('b', 2)])], ONE_CELL);
    expect(ledger).toMatchObject({ published: 1, controlled: 0, gained: 1, lost: 0 });
  });

  it('reports a case only the RE-SORTED order answers as what the passes cost', () => {
    // The truth OUT-SCORES the published head, so the pass demoted a candidate the term vector had ranked first.
    // This is the shape 29 of the 32 rank-2 misses on the recorded RCAEval corpus have, and the fixture has to
    // state it in that direction: a case where the published head merely scores higher is a case the re-sort
    // cannot change, which is `neither`, not a cost.
    const [ledger] = buildPassLedger([row('x1', ['a'], [at('b', 1), at('a', 2)])], ONE_CELL);
    expect(ledger).toMatchObject({ published: 0, controlled: 1, gained: 0, lost: 1 });
  });

  it('counts a row read against the proxy, so an upper bound says so on its face', () => {
    // Without terms the control is one transform away from the engine. The count is the reader's only warning.
    const [ledger] = buildPassLedger([row('x1', ['a'], [at('a', 2), at('b', 1)])], ONE_CELL);
    expect(ledger).toMatchObject({ proxied: 1, jurisdictionMoves: 0 });
  });

  it('files a pin case as `neither` rather than as a pass cost, because the control reproduces the pin', () => {
    // The truth is the candidate the pin DEMOTED. Under the proxy it reads as a pass loss (−1); under the
    // reconstruction the control never had it first either, so the miss belongs to the term vector.
    const [ledger] = buildPassLedger(
      [row('x1', ['b'], [withTerms('a', 1), withTerms('b', 0.5, 1.5)])],
      ONE_CELL,
    );
    expect(ledger).toMatchObject({
      published: 0,
      controlled: 0,
      gained: 0,
      lost: 0,
      neither: 1,
      proxied: 0,
      jurisdictionMoves: 1,
    });
  });

  it('reports a case neither reading answers as `neither`, which no pass is blamed for', () => {
    // The truth is a NODE here, third by score, so both readings have a head and both heads are wrong: this is the
    // term vector's own miss and neither column may take credit for it. (A truth that is not a node at all is
    // `truthAbsent`, below — a different fact with a different owner.)
    const [ledger] = buildPassLedger(
      [row('x1', ['c'], [at('a', 2), at('b', 1), at('c', 0)])],
      ONE_CELL,
    );
    expect(ledger).toMatchObject({ neither: 1, gained: 0, lost: 0, published: 0, controlled: 0 });
  });

  it('accepts any of several acceptable answers, as the FSE`26 dump requires', () => {
    // 254 of that corpus's 1 422 cases carry two. A ledger that read `accepted[0]` only would report a pass
    // loss every time the engine answered the second acceptable service correctly.
    const [ledger] = buildPassLedger([row('x1', ['a', 'b'], [at('b', 1), at('c', 2)])], ONE_CELL);
    expect(ledger).toMatchObject({ published: 1, gained: 1 });
  });

  it('excludes an unjudged case from every column and counts it', () => {
    // An artifact with no acceptable answer is a gap in the artifact. Folding it into `neither` would report a
    // term vector's failure where nothing was asked.
    const [ledger] = buildPassLedger(
      [row('x1', [], [at('a', 1)]), row('x2', ['a'], [at('a', 1)])],
      ONE_CELL,
    );
    expect(ledger).toMatchObject({
      total: 2,
      unjudged: 1,
      published: 1,
      controlled: 1,
      neither: 0,
    });
  });

  it('counts an unreachable truth apart from a miss, because no reading can answer it', () => {
    // The corpus's own floor: the engine ranks the nodes its telemetry names, so a truth outside that set is
    // unreachable by construction. Folding it into `neither` would report it as the term vector's failure, and
    // that is the difference between "we missed this" and "nothing can get this".
    const [ledger] = buildPassLedger(
      [row('x1', ['ghost'], [at('a', 2), at('b', 1)]), row('x2', ['a'], [at('a', 2), at('b', 1)])],
      ONE_CELL,
    );
    expect(ledger).toMatchObject({ total: 2, truthAbsent: 1, published: 1, neither: 0 });
  });

  it('counts a tied head, because a tied head makes the row unreadable', () => {
    // With the head tied, both readings answer the same candidate whatever the tie-break, so a tied row can never
    // show a gain or a cost — and that is exactly why the count is reported: a row with a non-zero `tiedHeads` has
    // nothing for the two middle columns to measure.
    const [ledger] = buildPassLedger([row('x1', ['b'], [at('a', 1), at('b', 1)])], ONE_CELL);
    expect(ledger).toMatchObject({ tiedHeads: 1, published: 0, controlled: 0, neither: 1 });
  });

  it('does not call a single-candidate case a tie', () => {
    // The guard is `length > 1`: a one-candidate population has no second score to compare, and reading index 1
    // unconditionally would be an out-of-bounds read dressed as a measurement.
    const [ledger] = buildPassLedger([row('x1', ['a'], [at('a', 1)])], ONE_CELL);
    expect(ledger).toMatchObject({ tiedHeads: 0, published: 1 });
  });

  it('counts a tie between two candidates whose scores are both absent', () => {
    // Two null scores are a tie at the floor, not an error: the row is unreadable for the same reason two equal
    // numbers are, and the count has to say so.
    const [ledger] = buildPassLedger(
      [
        row(
          'x1',
          ['a'],
          [
            { id: 'a', score: null },
            { id: 'b', score: null },
          ],
        ),
      ],
      ONE_CELL,
    );
    expect(ledger).toMatchObject({ tiedHeads: 1, published: 1, controlled: 1, proxied: 1 });
  });

  it('orders rows by net gain, widest first', () => {
    const rows = [
      row('x1', ['a'], [at('a', 1), at('b', 2)]), // the pass moved the truth up: +1
      row('x2', ['a'], [at('b', 1), at('a', 2)]), // the pass moved the truth down: −1
      row('x3', ['a'], [at('a', 3), at('b', 2)]), // both readings agree: net 0
    ];
    const ledger = buildPassLedger(rows, (r) => r.datapack);
    expect(ledger.map((l) => l.cell)).toEqual(['x1', 'x3', 'x2']);
  });

  it('breaks a net tie by name, not by the host', () => {
    const rows = [row('SockShop', ['a'], [at('a', 1)]), row('OnlineBoutique', ['a'], [at('a', 1)])];
    expect(buildPassLedger(rows, (r) => r.datapack).map((l) => l.cell)).toEqual([
      'OnlineBoutique',
      'SockShop',
    ]);
    // The other direction, because a comparator is only tested by a pair it has to REVERSE: a fixture already in
    // order exercises one arm and would pass a comparator that answered `-1` unconditionally.
    const reversed = [row('Alpha', ['a'], [at('a', 1)]), row('Zulu', ['a'], [at('a', 1)])];
    expect(buildPassLedger(reversed, (r) => r.datapack).map((l) => l.cell)).toEqual([
      'Alpha',
      'Zulu',
    ]);
  });

  it('returns nothing for an empty population rather than a row of zeros', () => {
    // The vacuity floor for every caller: an empty dump must not render as a cell that scored 0/0/0.
    expect(buildPassLedger([], ONE_CELL)).toEqual([]);
  });
});

describe('formatPassLedger — the report a reader reproduces', () => {
  it('prints a header, one line per cell, and a signed corpus total', () => {
    const text = formatPassLedger(
      buildPassLedger(
        [row('x1', ['a'], [at('a', 1), at('b', 2)]), row('x2', ['a'], [at('b', 1), at('a', 2)])],
        ONE_CELL,
      ),
    );
    const lines = text.split('\n');
    expect(lines[0]).toContain('gave');
    expect(lines[0]).toContain('cost');
    expect(lines[0]).toContain('net');
    // One cell, two cases, one correct under each reading and none under both. The two right-hand columns are the
    // jurisdiction footprint and the proxy count: both zero here, because every fixture is read against the proxy
    // and no score pair is tied.
    expect(lines[1]).toMatch(/^C\s+2\s+1\s+1\s+0\s+1\s+1\s+\+0\s+0\s+2\s+0\s+0\s+0/);
    expect(lines[0]).toContain('jur');
    expect(lines.at(-1)).toContain('— total');
    expect(lines.at(-1)).toContain('+0');
  });

  it('prints a negative total with its sign, so a cost cannot read as a gain', () => {
    const text = formatPassLedger(
      buildPassLedger([row('x1', ['a'], [at('b', 1), at('a', 2)])], ONE_CELL),
    );
    expect(text.split('\n').at(-1)).toContain('-1');
  });

  it('keeps the tie and unjudged columns on every row, including when they are zero', () => {
    // A column that appears only when it is non-zero is a column nobody learns to look for, and the two columns
    // here are exactly the ones a reader must consult before believing a row.
    const header = formatPassLedger(
      buildPassLedger([row('x1', ['a'], [at('a', 1)])], ONE_CELL),
    ).split('\n')[0]!;
    expect(header).toContain('tied');
    expect(header).toContain('unj');
  });
});

describe('corpusCellOf — one instrument, two corpora', () => {
  it('reads a RCAEval case id as suite and system', () => {
    expect(corpusCellOf(row('rcaeval-re1_re1ob_adservice_cpu_1', ['a'], []))).toBe(
      'RE1:OnlineBoutique',
    );
    expect(corpusCellOf(row('rcaeval-re3_re3tt_ts-route-service_f2_1', ['a'], []))).toBe(
      'RE3:TrainTicket',
    );
    expect(corpusCellOf(row('rcaeval-re2_re2ss_orders_loss_4', ['a'], []))).toBe('RE2:SockShop');
  });

  it('labels a row that names no suite as the other corpus rather than refusing it', () => {
    // The control is a run of FSE'26 through the same instrument: refusing it would make the one population that
    // proves the instrument reads PASSES rather than corpora the one population it cannot read.
    expect(corpusCellOf(row('ts0-mysql-container-kill-9t6n24', ['a'], []))).toBe('FSE26');
  });

  it('requires the system token to be its own, so a service name cannot be mistaken for one', () => {
    // `ts-route-service` contains `tt` nowhere and `orders` contains `ss` nowhere, but a case id built from a
    // service called `tt` would. The token has to be delimited to count.
    expect(corpusCellOf(row('rcaeval-re1_re1ob_x_cpu_1', ['a'], []))).toBe('RE1:OnlineBoutique');
    expect(corpusCellOf(row('re1_attestation_cpu_1', ['a'], []))).toBe('FSE26');
  });
});
