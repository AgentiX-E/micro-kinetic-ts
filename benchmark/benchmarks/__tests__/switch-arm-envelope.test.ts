import { describe, expect, it } from 'vitest';

import type {
  RecordedCandidate,
  RecordedPerCase,
  RecordedTermsCase,
} from '../src/base-order-screen.js';
import {
  bestGateAt,
  buildSwitchCases,
  envelopeGateLabel,
  envelopeGates,
  envelopeRow,
  envelopeScreen,
  expectedNet,
  gateOpens,
  isMiss,
  isReachable,
  parseSwitchCases,
  PRECISION_GRID,
  REFERENCE_ACCURACY,
  replayProposals,
  replayProposalScreen,
  SWITCH_ENVELOPE_THRESHOLDS,
  type EnvelopeGate,
  type EnvelopeRow,
  type SwitchCase,
} from '../src/switch-arm-envelope.js';

function cand(id: string, score: number): RecordedCandidate {
  return { id, score, terms: [] };
}

function termsCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly RecordedCandidate[],
): RecordedTermsCase {
  return { datapack, faultType: 'cpu', accepted, candidates };
}

function perCase(
  datapack: string,
  accepted: readonly string[],
  ranked: readonly string[],
): RecordedPerCase {
  return { datapack, faultType: 'cpu', accepted, ranked, truthRank: 1 };
}

function sw(params: {
  datapack?: string;
  margin: number;
  spread?: number;
  accepted?: readonly string[];
  ranked?: readonly string[];
  candidateIds?: readonly string[];
}): SwitchCase {
  const ranked = params.ranked ?? ['head', 'second'];
  const spread = params.spread ?? 1;
  return {
    datapack: params.datapack ?? 'case',
    accepted: params.accepted ?? ['head'],
    ranked,
    candidateIds: params.candidateIds ?? ['head', 'second'],
    headScore: 1,
    secondScore: 1 - params.margin,
    minScore: 1 - spread,
    spread,
    margin: params.margin,
  };
}

describe('buildSwitchCases', () => {
  it('joins the two records and computes head, second, min, spread and margin', () => {
    const cases = buildSwitchCases(
      [
        termsCase('a', ['a'], [cand('a', 2), cand('b', 1), cand('c', 0.5)]),
        termsCase('b', ['a'], [cand('a', 0.5), cand('b', 1)]),
      ],
      [perCase('a', ['a'], ['a', 'b']), perCase('b', ['a'], ['a', 'b'])],
    );
    expect(cases).toHaveLength(2);
    expect(cases[0]).toEqual({
      datapack: 'a',
      accepted: ['a'],
      ranked: ['a', 'b'],
      candidateIds: ['a', 'b', 'c'],
      headScore: 2,
      secondScore: 1,
      minScore: 0.5,
      spread: 1.5,
      margin: 1,
    });
    expect(cases[1]!.minScore).toBe(0.5);
    expect(cases[1]!.margin).toBe(-0.5);
  });

  it('refuses a duplicate terms datapack', () => {
    expect(() =>
      buildSwitchCases(
        [
          termsCase('x', ['a'], [cand('a', 1), cand('b', 0.5)]),
          termsCase('x', ['a'], [cand('a', 1), cand('b', 0.5)]),
        ],
        [perCase('x', ['a'], ['a', 'b'])],
      ),
    ).toThrow('switch envelope: duplicate terms record: x');
  });

  it('refuses a per-case without a terms record', () => {
    expect(() =>
      buildSwitchCases(
        [termsCase('x', ['a'], [cand('a', 1), cand('b', 0.5)])],
        [perCase('x', ['a'], ['a', 'b']), perCase('missing', ['a'], ['a', 'b'])],
      ),
    ).toThrow('switch envelope: no terms record for missing');
  });

  it('refuses a terms record that has no per-case', () => {
    expect(() =>
      buildSwitchCases(
        [
          termsCase('x', ['a'], [cand('a', 1), cand('b', 0.5)]),
          termsCase('y', ['a'], [cand('a', 1), cand('b', 0.5)]),
        ],
        [perCase('x', ['a'], ['a', 'b'])],
      ),
    ).toThrow('switch envelope: terms record not in per-case: y');
  });

  it('refuses a case with fewer than two candidates', () => {
    expect(() =>
      buildSwitchCases([termsCase('x', ['a'], [cand('a', 1)])], [perCase('x', ['a'], ['a'])]),
    ).toThrow('switch envelope: x has fewer than two candidates');
  });

  it('refuses a head that is not candidates[0]', () => {
    expect(() =>
      buildSwitchCases(
        [termsCase('x', ['a'], [cand('a', 1), cand('b', 0.5)])],
        [perCase('x', ['a'], ['b', 'a'])],
      ),
    ).toThrow('switch envelope: head mismatch for x');
  });
});

describe('isMiss', () => {
  it('is true when the published head is not accepted and false when it is', () => {
    expect(isMiss(sw({ margin: 0.1, accepted: ['other'], ranked: ['head', 'second'] }))).toBe(true);
    expect(isMiss(sw({ margin: 0.1, accepted: ['head'], ranked: ['head', 'second'] }))).toBe(false);
  });
});

describe('the 16 gates', () => {
  it('lists all 16 gates in grid order with their labels', () => {
    const gates = envelopeGates();
    expect(gates).toHaveLength(16);
    expect(SWITCH_ENVELOPE_THRESHOLDS).toEqual([0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5]);
    expect(gates.map(envelopeGateLabel)).toEqual([
      'all',
      'margin-band:0.01',
      'margin-band:0.02',
      'margin-band:0.05',
      'margin-band:0.1',
      'margin-band:0.2',
      'margin-band:0.3',
      'margin-band:0.5',
      'relative-band:0.01',
      'relative-band:0.02',
      'relative-band:0.05',
      'relative-band:0.1',
      'relative-band:0.2',
      'relative-band:0.3',
      'relative-band:0.5',
      'reversed',
    ]);
  });

  it('opens `all` on every case', () => {
    expect(gateOpens({ family: 'all' }, sw({ margin: -2 }))).toBe(true);
  });

  it('opens `reversed` only on a negative margin', () => {
    const gate: EnvelopeGate = { family: 'reversed' };
    expect(gateOpens(gate, sw({ margin: -0.2 }))).toBe(true);
    expect(gateOpens(gate, sw({ margin: 0 }))).toBe(false);
    expect(gateOpens(gate, sw({ margin: 0.2 }))).toBe(false);
  });

  it('opens `margin-band` on a non-negative margin strictly below the threshold', () => {
    const gate: EnvelopeGate = { family: 'margin-band', threshold: 0.1 };
    expect(gateOpens(gate, sw({ margin: 0 }))).toBe(true);
    expect(gateOpens(gate, sw({ margin: 0.05 }))).toBe(true);
    expect(gateOpens(gate, sw({ margin: 0.1 }))).toBe(false);
    expect(gateOpens(gate, sw({ margin: -0.2 }))).toBe(false);
  });

  it('opens `relative-band` on a positive spread, non-negative margin and ratio below the threshold', () => {
    const gate: EnvelopeGate = { family: 'relative-band', threshold: 0.1 };
    expect(gateOpens(gate, sw({ margin: 0.1, spread: 2 }))).toBe(true);
    expect(gateOpens(gate, sw({ margin: 0.2, spread: 2 }))).toBe(false);
    expect(gateOpens(gate, sw({ margin: 0.05, spread: 0 }))).toBe(false);
    expect(gateOpens(gate, sw({ margin: -0.1, spread: 2 }))).toBe(false);
  });
});

describe('envelopeRow and envelopeScreen', () => {
  const cases: readonly SwitchCase[] = [
    sw({ datapack: 'c1', margin: -0.2, spread: 0.2 }),
    sw({ datapack: 'c2', margin: 0.03, spread: 1 }),
    sw({ datapack: 'c3', margin: 0.03, spread: 1, accepted: ['second'] }),
    sw({ datapack: 'c4', margin: 0.4, spread: 1, accepted: ['second'] }),
  ];

  it('reads misses, hits, ceiling and break-even precision on the `all` gate', () => {
    const row = envelopeRow(cases, { family: 'all' });
    expect(row.label).toBe('all');
    expect(row.opened).toBe(4);
    expect(row.misses).toBe(2);
    expect(row.hits).toBe(2);
    expect(row.breakEvenPrecision).toBe(0.5);
    expect(row.maxNet).toBe(2);
  });

  it('reads an empty gate with a null break-even precision', () => {
    const row = envelopeRow(cases, { family: 'margin-band', threshold: 0.01 });
    expect(row.opened).toBe(0);
    expect(row.misses).toBe(0);
    expect(row.hits).toBe(0);
    expect(row.breakEvenPrecision).toBeNull();
    expect(row.maxNet).toBe(0);
  });

  it('reads the margin-band, relative-band and reversed gates', () => {
    const margin = envelopeRow(cases, { family: 'margin-band', threshold: 0.05 });
    expect(margin.opened).toBe(2);
    expect(margin.misses).toBe(1);
    expect(margin.hits).toBe(1);
    expect(margin.breakEvenPrecision).toBe(0.5);
    const relative = envelopeRow(cases, { family: 'relative-band', threshold: 0.05 });
    expect(relative.opened).toBe(2);
    expect(relative.misses).toBe(1);
    expect(relative.hits).toBe(1);
    const reversed = envelopeRow(cases, { family: 'reversed' });
    expect(reversed.opened).toBe(1);
    expect(reversed.misses).toBe(0);
    expect(reversed.hits).toBe(1);
    expect(reversed.breakEvenPrecision).toBe(1);
  });

  it('screens all 16 gates in order', () => {
    const rows = envelopeScreen(cases);
    expect(rows).toHaveLength(16);
    expect(rows[0]!.label).toBe('all');
    expect(rows[15]!.label).toBe('reversed');
  });
});

describe('isReachable', () => {
  function row(over: Partial<EnvelopeRow>): EnvelopeRow {
    return {
      gate: { family: 'all' },
      label: 'manual',
      opened: 1,
      misses: 1,
      hits: 0,
      breakEvenPrecision: 0.5,
      maxNet: 1,
      ...over,
    };
  }

  it('is false for a gate that opens nothing and reaches no miss', () => {
    expect(
      isReachable(row({ opened: 0, misses: 0, hits: 0, breakEvenPrecision: null, maxNet: 0 })),
    ).toBe(false);
  });

  it('is false when misses exist but the break-even precision is null', () => {
    expect(isReachable(row({ breakEvenPrecision: null }))).toBe(false);
  });

  it('is true at or below the reference accuracy and false above it', () => {
    expect(REFERENCE_ACCURACY).toBe(0.9);
    expect(isReachable(row({ breakEvenPrecision: 0.9 }))).toBe(true);
    expect(isReachable(row({ breakEvenPrecision: 0.9001 }))).toBe(false);
  });
});

describe('expectedNet and bestGateAt', () => {
  function row(label: string, opened: number, hits: number): EnvelopeRow {
    return {
      gate: { family: 'all' },
      label,
      opened,
      misses: 0,
      hits,
      breakEvenPrecision: opened === 0 ? null : hits / opened,
      maxNet: 0,
    };
  }

  it('computes p × opened − hits', () => {
    expect(expectedNet(row('a', 10, 8), 0.9)).toBeCloseTo(1, 9);
  });

  it('returns null on an empty screen', () => {
    expect(bestGateAt([], 0.9)).toBeNull();
  });

  it('picks the highest expected net and keeps the first gate on a tie', () => {
    expect(bestGateAt([row('low', 4, 2), row('high', 10, 2)], 0.5)!.label).toBe('high');
    expect(bestGateAt([row('first', 4, 2), row('second', 8, 4)], 0.5)!.label).toBe('first');
    expect(PRECISION_GRID).toEqual([0.9, 0.92, 0.95, 0.97, 0.99]);
  });
});

describe('replayProposals', () => {
  const cases: readonly SwitchCase[] = [
    sw({
      datapack: 'c1',
      margin: 0.5,
      accepted: ['head'],
      ranked: ['head', 'x'],
      candidateIds: ['head', 'x'],
    }),
    sw({
      datapack: 'c2',
      margin: 0.5,
      accepted: ['t'],
      ranked: ['head', 't'],
      candidateIds: ['head', 't'],
    }),
    sw({
      datapack: 'c3',
      margin: 0.5,
      accepted: ['head'],
      ranked: ['head', 'x'],
      candidateIds: ['head', 'x'],
    }),
    sw({
      datapack: 'c4',
      margin: 0.1,
      accepted: ['t'],
      ranked: ['head', 't'],
      candidateIds: ['head', 't', 'y'],
    }),
    sw({
      datapack: 'c5',
      margin: 0.005,
      accepted: ['t'],
      ranked: ['head', 't'],
      candidateIds: ['head', 't'],
    }),
  ];
  const proposals = new Map<string, string>([
    ['c1', 'head'],
    ['c2', 't'],
    ['c3', 'zzz'],
    ['c4', 'y'],
    ['c5', 't'],
  ]);

  it('counts repairs and breaks on the `all` gate', () => {
    const row = replayProposals(cases, { family: 'all' }, proposals);
    expect(row.label).toBe('all');
    expect(row.proposals).toBe(5);
    expect(row.noop).toBe(1);
    expect(row.refusedUnlisted).toBe(1);
    expect(row.refusedGate).toBe(0);
    expect(row.repairs).toBe(2);
    expect(row.breaks).toBe(1);
    expect(row.admitted).toBe(3);
    expect(row.net).toBe(1);
    expect(row.precision).toBeCloseTo(2 / 3, 12);
  });

  it('refuses a proposal when the gate is closed', () => {
    const row = replayProposals(cases, { family: 'margin-band', threshold: 0.05 }, proposals);
    expect(row.proposals).toBe(5);
    expect(row.noop).toBe(1);
    expect(row.refusedUnlisted).toBe(1);
    expect(row.refusedGate).toBe(2);
    expect(row.repairs).toBe(1);
    expect(row.breaks).toBe(0);
    expect(row.admitted).toBe(1);
    expect(row.net).toBe(1);
    expect(row.precision).toBe(1);
  });

  it('reports a null precision when nothing was admitted', () => {
    const row = replayProposals(
      cases,
      { family: 'all' },
      new Map<string, string>([
        ['c1', 'head'],
        ['c3', 'zzz'],
      ]),
    );
    expect(row.proposals).toBe(2);
    expect(row.noop).toBe(1);
    expect(row.refusedUnlisted).toBe(1);
    expect(row.admitted).toBe(0);
    expect(row.precision).toBeNull();
    expect(row.net).toBe(0);
  });

  it('refuses a proposal for an unknown datapack', () => {
    expect(() => replayProposals(cases, { family: 'all' }, new Map([['nope', 'head']]))).toThrow(
      'switch envelope: proposal for unknown datapack: nope',
    );
  });

  it('replays across the whole 16-gate screen', () => {
    const rows = replayProposalScreen(cases, proposals);
    expect(rows).toHaveLength(16);
    expect(rows[0]!.label).toBe('all');
    expect(rows[0]!.net).toBe(1);
    expect(rows[15]!.label).toBe('reversed');
  });
});

describe('parseSwitchCases', () => {
  it('parses both JSONL dumps and joins them', () => {
    const terms =
      JSON.stringify({
        datapack: 'a',
        faultType: 'cpu',
        accepted: ['a'],
        candidates: [
          { id: 'a', score: 2, terms: [] },
          { id: 'b', score: 1, terms: [] },
        ],
      }) + '\n';
    const per =
      JSON.stringify({
        datapack: 'a',
        faultType: 'cpu',
        accepted: ['a'],
        ranked: ['a', 'b'],
        truthRank: 1,
      }) + '\n';
    const cases = parseSwitchCases(terms, per);
    expect(cases).toHaveLength(1);
    expect(cases[0]!.datapack).toBe('a');
    expect(cases[0]!.margin).toBe(1);
    expect(cases[0]!.spread).toBe(1);
  });
});
