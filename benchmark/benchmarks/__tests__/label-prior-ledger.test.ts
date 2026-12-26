import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  formatPriorLedger,
  headDelta,
  parsePriorLedger,
  shippedArmOf,
  type PriorLedger,
} from '../src/label-prior-ledger.js';

/** One arm, so each test states only the field it is about. */
function arm(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    corpus: 'rcaeval',
    arm: 'shipped',
    weight: 0.1,
    gate: 0,
    jurisdiction: 'tail',
    cases: 735,
    head: 666,
    at3: 1917,
    at5: 2739,
    shipped: true,
    ...overrides,
  };
}

function ledger(arms: Record<string, unknown>[]): PriorLedger {
  return parsePriorLedger({ corpora: ['rcaeval'], arms });
}

describe('parsePriorLedger', () => {
  it('reads a row into the fields the sentence about it needs', () => {
    expect(ledger([arm()]).arms[0]).toEqual({
      corpus: 'rcaeval',
      arm: 'shipped',
      weight: 0.1,
      gate: 0,
      jurisdiction: 'tail',
      cases: 735,
      head: 666,
      at3: 1917,
      at5: 2739,
      shipped: true,
    });
  });

  it('refuses a corpus the ledger does not declare', () => {
    // A typo in a corpus name would file an arm under a heading no reader looks at, and the arm would then be
    // missing from the one place a cross-corpus sentence is checked.
    expect(() => ledger([arm({ corpus: 'rcabench' })])).toThrow(/corpus/);
  });

  it('refuses a head count above the case count', () => {
    // `head` is a COUNT of cases answered at the first position; a value above the denominator is not a worse
    // reading, it is a different quantity, and a table that printed it would be quoting a percentage over 100.
    expect(() => ledger([arm({ head: 736 })])).toThrow(/head/);
  });

  it('refuses a depth count below the head count', () => {
    // Accuracy is nested by construction: every case answered at rank 1 is answered at rank 3. A row that violates
    // nesting was transcribed from two runs or measured on two populations.
    expect(() => ledger([arm({ at3: 665 })])).toThrow(/nested/);
  });

  it('accepts a depth nobody measured, and keeps it absent rather than zero', () => {
    // RCAEval's golden runner reports `Top@1` and nothing deeper. Writing 0 there would be the reading "no case was
    // answered at rank 3", which is false and is the kind of absent-as-zero substitution this repository refuses.
    const row = ledger([arm({ at3: undefined, at5: undefined })]).arms[0]!;
    expect(row.at3).toBeUndefined();
    expect(row.at5).toBeUndefined();
  });

  it('refuses the same arm named twice in one corpus', () => {
    expect(() => ledger([arm(), arm({ head: 600 })])).toThrow(/twice/);
  });

  it('refuses two shipped arms in one corpus, where no delta has a zero', () => {
    expect(() => ledger([arm(), arm({ arm: 'other' })])).toThrow(/shipped/);
  });

  it('refuses a metric vocabulary it does not know', () => {
    expect(() =>
      parsePriorLedger({ corpora: ['rcaeval'], metrics: { rcaeval: 'Acc@1' }, arms: [arm()] }),
    ).toThrow(/metric/);
  });

  it('refuses a field it cannot interpret, where a typo would read as the shipped configuration', () => {
    // `gat: 0.02` spelled `gat` would be dropped and the row would claim the shipped gate while its `gate` said
    // otherwise — the class of defect the dispatch surface refuses an unknown knob name for.
    expect(() => ledger([{ ...arm(), gat: 0.02 }])).toThrow(/not a field/);
  });

  it('refuses a jurisdiction outside the engine vocabulary', () => {
    expect(() => ledger([arm({ jurisdiction: 'head' })])).toThrow(/jurisdiction/);
  });

  it('refuses a document with no corpus list, which would file every arm under nothing', () => {
    expect(() => parsePriorLedger({ arms: [] })).toThrow(/corpora/);
    expect(() => parsePriorLedger({ corpora: [], arms: [] })).toThrow(/corpora/);
  });

  it('refuses a document that is not an object, and a count that is not a number', () => {
    // Both are the same defect one layer apart: a value the reader cannot interpret must stop the table rather
    // than reach it as `NaN` — a NaN head prints as `NaN` and compares as false against every delta.
    expect(() => parsePriorLedger(null)).toThrow(/object/);
    expect(() => ledger([arm({ cases: '735' })])).toThrow(/finite number/);
  });

  it('refuses a depth below a shallower one, even when the head is absent', () => {
    // The nesting check has to survive an absent middle rung: `at3` missing and `at5` present is legal only if
    // nothing contradicts it, and `at5` below `head` contradicts it.
    expect(() => ledger([arm({ at3: 1200, at5: 1100 })])).toThrow(/nested/);
    expect(ledger([arm({ at3: null, at5: 2739 })]).arms[0]!.at3).toBeUndefined();
  });
});

describe('headDelta', () => {
  it('subtracts the named baseline from the named arm, in cases', () => {
    const l = ledger([
      arm(),
      arm({
        arm: 'everywhere-ungated',
        gate: 0,
        jurisdiction: 'everywhere',
        head: 689,
        shipped: false,
      }),
    ]);
    expect(headDelta(l, 'rcaeval', 'everywhere-ungated', 'shipped')).toBe(23);
  });

  it('is signed, so a loss reads as one', () => {
    const l = ledger([arm(), arm({ arm: 'gated', head: 662, shipped: false })]);
    expect(headDelta(l, 'rcaeval', 'gated', 'shipped')).toBe(-4);
  });

  it('refuses a comparison across corpora, where the metric itself changes', () => {
    // The whole point of this file is that `Top@1` on 735 cases and `CA@1` on 156 are two quantities. A delta
    // between them is the unit error the audit keeps finding, so it is refused rather than computed.
    const l = parsePriorLedger({
      corpora: ['rcaeval', 'cloud-opsbench'],
      arms: [arm(), arm({ corpus: 'cloud-opsbench', cases: 156, head: 80, at3: 124, at5: 141 })],
    });
    expect(() => headDelta(l, 'cloud-opsbench', 'shipped', 'rcaeval:shipped')).toThrow(/corpus/);
  });

  it('refuses an arm the corpus does not carry', () => {
    expect(() => headDelta(ledger([arm()]), 'rcaeval', 'missing', 'shipped')).toThrow(/missing/);
  });
});

describe('shippedArmOf', () => {
  it('returns the row the file itself marks as the engine configuration', () => {
    const l = ledger([
      arm({ arm: 'other', head: 600, shipped: false }),
      arm({ arm: 'engine', head: 666 }),
    ]);
    expect(shippedArmOf(l, 'rcaeval').arm).toBe('engine');
  });

  it('refuses a corpus with no shipped arm, where a delta has no zero', () => {
    expect(() => shippedArmOf(ledger([arm({ shipped: false })]), 'rcaeval')).toThrow(/shipped/);
  });
});

describe('formatPriorLedger', () => {
  it('prints one block per corpus, with the metric named in the heading', () => {
    const l = parsePriorLedger({
      corpora: ['rcaeval', 'cloud-opsbench'],
      arms: [arm(), arm({ corpus: 'cloud-opsbench', cases: 156, head: 80, at3: 124, at5: 141 })],
    });
    const text = formatPriorLedger(l).join('\n');
    expect(text).toMatch(/rcaeval.*head = Top@1/);
    expect(text).toMatch(/cloud-opsbench.*head = CA@1/);
  });

  it('prints the delta against the shipped arm, and no sum across corpora', () => {
    // A sum over two corpora whose heads are different metrics is an apple plus an orange, and this table exists
    // because such a sum was once quoted as a reading.
    const l = parsePriorLedger({
      corpora: ['rcaeval', 'cloud-opsbench'],
      arms: [
        arm(),
        arm({ arm: 'everywhere', jurisdiction: 'everywhere', head: 689, shipped: false }),
        arm({ corpus: 'cloud-opsbench', cases: 156, head: 80, at3: 124, at5: 141 }),
        arm({
          corpus: 'cloud-opsbench',
          arm: 'flip',
          jurisdiction: 'everywhere',
          cases: 156,
          head: 90,
          at3: 124,
          at5: 138,
          shipped: false,
        }),
      ],
    });
    const text = formatPriorLedger(l).join('\n');
    expect(text).toMatch(/everywhere.*\+23/);
    expect(text).toMatch(/flip.*\+10/);
    expect(text).not.toMatch(/total/i);
  });

  it('prints a dash for a depth that was never measured', () => {
    const text = formatPriorLedger(ledger([arm({ at3: undefined, at5: undefined })])).join('\n');
    expect(text).toMatch(/shipped\s+0\.10\s+0\.00\s+tail\s+666\s+\u2014\s+\u2014/);
  });

  it('prints a loss as a minus and a tie as a zero, and neither as an absence', () => {
    const text = formatPriorLedger(
      ledger([
        arm(),
        arm({ arm: 'worse', head: 662, shipped: false }),
        arm({ arm: 'same', head: 666, shipped: false }),
      ]),
    ).join('\n');
    expect(text).toMatch(/worse.*\u22124/);
    expect(text).toMatch(/same.*\+0/);
  });

  it('skips a declared corpus that carries no arm, and one whose zero was never marked', () => {
    // An empty block would print a heading over nothing; a block with no shipped arm prints no delta column at
    // all, because the alternative is to invent a zero and call every row a movement against it.
    const l = parsePriorLedger({ corpora: ['rcaeval', 'fse26'], arms: [arm({ shipped: false })] });
    const text = formatPriorLedger(l).join('\n');
    expect(text).toMatch(/rcaeval/);
    expect(text).not.toMatch(/fse26/);
    expect(text).not.toMatch(/\+0/);
  });

  it('refuses to print a ledger with no arms', () => {
    expect(() =>
      formatPriorLedger({ corpora: ['rcaeval'], metrics: { rcaeval: 'Top@1' }, arms: [] }),
    ).toThrow(/no arms/);
  });
});

describe('the repository ledger', () => {
  const raw = JSON.parse(
    readFileSync(new URL('../baselines/label-prior-arms.json', import.meta.url), 'utf8'),
  ) as unknown;

  it('parses, which is the first thing every other claim about it needs', () => {
    expect(() => parsePriorLedger(raw)).not.toThrow();
  });

  it('agrees with the Cloud-OpsBench arm file on every arm both files carry', () => {
    // ONE NUMBER, ONE OWNER. `cloudopsbench-arms.json` is the artifact that run wrote; this ledger is the
    // cross-corpus view of it. A second copy is only safe if a test compares them, and this is that test — the
    // class of defect it prevents is the one that put a `−11` in a document beside an artifact reading `+10`.
    const cob = JSON.parse(
      readFileSync(new URL('../baselines/cloudopsbench-arms.json', import.meta.url), 'utf8'),
    ) as {
      arms: { arm: string; cases: number; at1: number; at3: number; at5: number }[];
    };
    const mirrored = parsePriorLedger(raw).arms.filter((row) => row.corpus === 'cloud-opsbench');
    expect(mirrored.length).toBeGreaterThan(0);
    for (const row of mirrored) {
      const source = cob.arms.find((entry) => entry.arm === row.arm);
      expect(source, `${row.arm} is in the ledger but not in the artifact`).toBeDefined();
      expect([row.cases, row.head, row.at3, row.at5]).toEqual([
        source!.cases,
        source!.at1,
        source!.at3,
        source!.at5,
      ]);
    }
  });

  it('carries the three corpora the prior was measured on, and names their metrics apart', () => {
    const parsed = parsePriorLedger(raw);
    const corpora = [...new Set(parsed.arms.map((row) => row.corpus))].sort();
    expect(corpora).toEqual(['cloud-opsbench', 'fse26', 'rcaeval']);
    expect(parsed.metrics['rcaeval']).toBe('Top@1');
    expect(parsed.metrics['cloud-opsbench']).toBe('CA@1');
  });

  it('names exactly one shipped arm per corpus', () => {
    const parsed = parsePriorLedger(raw);
    for (const corpus of parsed.corpora) {
      expect(parsed.arms.filter((row) => row.corpus === corpus && row.shipped)).toHaveLength(1);
    }
  });
});
