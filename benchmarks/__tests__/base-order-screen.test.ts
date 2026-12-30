import { describe, expect, it } from 'vitest';

import {
  ADDITIVITY_TOLERANCE,
  CONFLICT_TOLERANCE,
  conflictResidual,
  contributionTotal,
  differenceVector,
  enumeratePairCertificates,
  evaluatePublished,
  evaluateQuietArm,
  findMisses,
  halfOf,
  paretoComparison,
  paretoLedger,
  parsePerCaseRecords,
  parseTermsRecords,
  prepareScreenCase,
  QUIET_BAND_EPSILONS,
  QUIET_GATE_GAPS,
  QUIET_GATE_MARGINS,
  quietArmActs,
  quietArmLabel,
  quietArms,
  quietOrder,
  screenQuietGrid,
  splitHalves,
  TERM_NAMES,
  termContributions,
  termValues,
  verifyAdditivity,
  witnessOf,
  type ConflictRow,
  type QuietArm,
  type RecordedCandidate,
  type RecordedPerCase,
  type RecordedTermsCase,
  type ScreenCandidate,
  type ScreenCase,
} from '../src/base-order-screen.js';

/** Build a candidate whose 25 triples carry `weight = 1` for the named terms and `null` otherwise. */
function candidate(
  id: string,
  score: number,
  values: Partial<Record<string, number>> = {},
): RecordedCandidate {
  const terms = TERM_NAMES.map((name) => {
    const value = values[name];
    if (value === undefined) return [name, null, null] as const;
    return [name, 1, value] as const;
  });
  return { id, score, terms };
}

function record(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly RecordedCandidate[],
  faultType = 'NetworkCorrupt',
): RecordedTermsCase {
  return { datapack, faultType, accepted, candidates };
}

function perCase(
  datapack: string,
  accepted: readonly string[],
  ranked: readonly string[],
  truthRank = 1,
): RecordedPerCase {
  return { datapack, faultType: 'NetworkCorrupt', accepted, ranked, truthRank };
}

function screenCandidate(id: string, score: number, quiet: number): ScreenCandidate {
  return { id, score, quiet };
}

function screenCase(
  datapack: string,
  accepted: readonly string[],
  candidates: readonly ScreenCandidate[],
): ScreenCase {
  return { datapack, accepted, candidates };
}

const QUIET_TOP: QuietArm = { family: 'quiet-top' };

describe('base-order-screen parsing', () => {
  it('lists 25 sorted term names', () => {
    expect(TERM_NAMES).toHaveLength(25);
    expect([...TERM_NAMES].sort()).toEqual([...TERM_NAMES]);
  });

  it('parses a terms line with non-null and null triples', () => {
    const line = JSON.stringify({
      datapack: 'dp-1',
      faultType: 'NetworkDelay',
      accepted: ['svc-a'],
      candidates: [
        {
          id: 'svc-a',
          score: 1.5,
          terms: [
            ['selfAnomalyLog1p', 1, 0.5],
            ['lat', null, null],
          ],
        },
      ],
    });
    const parsed = parseTermsRecords(`\n${line}\n\n`);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.datapack).toBe('dp-1');
    expect(parsed[0]!.faultType).toBe('NetworkDelay');
    expect(parsed[0]!.candidates[0]!.terms).toEqual([
      ['selfAnomalyLog1p', 1, 0.5],
      ['lat', null, null],
    ]);
  });

  it('refuses a malformed terms line by its line number', () => {
    expect(() => parseTermsRecords('{not json')).toThrow(/terms line 1: invalid JSON/);
    expect(() => parseTermsRecords('42')).toThrow(/terms line 1 must be an object/);
    expect(() => parseTermsRecords('{"faultType":"x"}')).toThrow(/datapack must be a string/);
    expect(() =>
      parseTermsRecords('{"datapack":"d","faultType":1,"accepted":[],"candidates":[]}'),
    ).toThrow(/faultType must be a string/);
    expect(() =>
      parseTermsRecords('{"datapack":"d","faultType":"f","accepted":"x","candidates":[]}'),
    ).toThrow(/accepted must be an array of strings/);
    expect(() =>
      parseTermsRecords('{"datapack":"d","faultType":"f","accepted":[],"candidates":{}}'),
    ).toThrow(/candidates must be an array/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":"c","score":"x","terms":[]}]}',
      ),
    ).toThrow(/d candidate 0 score must be a finite number/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":"c","score":1,"terms":1}]}',
      ),
    ).toThrow(/terms must be an array/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":1,"score":1,"terms":[]}]}',
      ),
    ).toThrow(/candidate 0 id must be a string/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":"c","score":1,"terms":[["lat",1]]}]}',
      ),
    ).toThrow(/must be a \[name, weight, value\] triple/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":"c","score":1,"terms":[[1,1,1]]}]}',
      ),
    ).toThrow(/term 0 name must be a string/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":"c","score":1,"terms":[["mystery",1,1]]}]}',
      ),
    ).toThrow(/unknown term name: mystery/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":"c","score":1,"terms":[["lat","x",1]]}]}',
      ),
    ).toThrow(/term 0 weight must be a finite number/);
    expect(() =>
      parseTermsRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"candidates":[{"id":"c","score":1,"terms":[["lat",1,"x"]]}]}',
      ),
    ).toThrow(/term 0 value must be a finite number/);
  });

  it('parses a per-case line and skips blank lines', () => {
    const line = JSON.stringify({
      datapack: 'dp-1',
      faultType: 'NetworkDelay',
      accepted: ['svc-a'],
      ranked: ['svc-b', 'svc-a'],
      truthRank: 2,
    });
    const parsed = parsePerCaseRecords(`\n${line}\n`);
    expect(parsed).toEqual([
      {
        datapack: 'dp-1',
        faultType: 'NetworkDelay',
        accepted: ['svc-a'],
        ranked: ['svc-b', 'svc-a'],
        truthRank: 2,
      },
    ]);
  });

  it('refuses a malformed per-case line', () => {
    expect(() => parsePerCaseRecords('oops')).toThrow(/per-case line 1: invalid JSON/);
    expect(() => parsePerCaseRecords('42')).toThrow(/per-case line 1 must be an object/);
    expect(() =>
      parsePerCaseRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"ranked":[],"truthRank":1}',
      ),
    ).toThrow(/empty ranked array/);
    expect(() =>
      parsePerCaseRecords(
        '{"datapack":"d","faultType":"f","accepted":[],"ranked":["a"],"truthRank":"x"}',
      ),
    ).toThrow(/truthRank must be a finite number/);
  });
});

describe('base-order-screen evidence projections', () => {
  it('sums contributions over repeated triples and skips null sides', () => {
    const one: RecordedCandidate = {
      id: 'c',
      score: 3,
      terms: [
        ['lat', 1, 1],
        ['lat', 2, 0.5],
        ['log', null, 2],
        ['logTransfer', 2, null],
      ],
    };
    expect(termContributions(one).lat).toBe(2);
    expect(termContributions(one).log).toBe(0);
    expect(termContributions(one).logTransfer).toBe(0);
    expect(termContributions(one).selfAnomalyLog1p).toBe(0);
    expect(termValues(one).lat).toBe(0.5);
    expect(termValues(one).log).toBe(0);
    expect(contributionTotal(one)).toBe(2);
  });

  it('verifies the additive identity and reports mismatches', () => {
    const good = verifyAdditivity([record('d1', ['a'], [candidate('a', 1, { lat: 1 })])]);
    expect(good).toEqual({ candidates: 1, mismatches: [] });
    const bad = verifyAdditivity([
      record(
        'd2',
        ['a'],
        [candidate('a', 1, { lat: 1 }), { ...candidate('b', 2, { lat: 1 }), score: 2 + 1e-6 }],
      ),
    ]);
    expect(bad).toEqual({ candidates: 2, mismatches: ['d2/b'] });
    const edge = verifyAdditivity([
      record('d3', ['a'], [{ ...candidate('c', 1 + ADDITIVITY_TOLERANCE * 0.5, { lat: 1 }) }]),
    ]);
    expect(edge.mismatches).toEqual([]);
  });

  it('finds misses and picks the highest-scoring accepted witness', () => {
    const misses = findMisses([perCase('h', ['a'], ['a', 'b']), perCase('m', ['a'], ['b', 'a'])]);
    expect(misses.map((one) => one.datapack)).toEqual(['m']);
    const rec = record(
      'm',
      ['a'],
      [
        candidate('b', 9, { lat: 1 }),
        candidate('a', 5, { lat: 1 }),
        candidate('not-accepted', 99, { lat: 1 }),
      ],
    );
    expect(witnessOf(rec, ['a'])!.id).toBe('a');
    expect(witnessOf(rec, ['missing'])).toBeUndefined();
  });

  it('breaks a score tie by the smaller service id', () => {
    const rec = record('m', ['a'], [candidate('b', 5), candidate('a', 5)]);
    expect(witnessOf(rec, ['a', 'b'])!.id).toBe('a');
    const keep = record('m', ['a'], [candidate('a', 5), candidate('b', 5)]);
    expect(witnessOf(keep, ['a', 'b'])!.id).toBe('a');
  });

  it('compares head and witness contributions term by term', () => {
    const head = candidate('head', 3, { lat: 1, log: 0.5 });
    const witness = candidate('truth', 2, { lat: 0.25, log: 0.5, stability: 1 });
    const comparison = paretoComparison(head, witness);
    expect(comparison.headLeads).toEqual(['lat']);
    expect(comparison.truthLeads).toEqual(['stability']);
    expect(comparison.ties).toHaveLength(23);
    expect(comparison.ties).toContain('log');
  });

  it('builds the Pareto ledger and the channel census', () => {
    const records = [
      record('hit', ['a'], [candidate('a', 2, { lat: 1 }), candidate('b', 1)]),
      record(
        'miss',
        ['a'],
        [candidate('b', 2, { lat: 2 }), candidate('a', 1, { lat: 1, stability: 0.5 })],
      ),
      record('dominated', ['a'], [candidate('b', 2, { lat: 2 }), candidate('a', 1, { lat: 1 })]),
    ];
    const perCases = [
      perCase('hit', ['a'], ['a', 'b']),
      perCase('miss', ['a'], ['b', 'a'], 2),
      perCase('dominated', ['a'], ['b', 'a'], 2),
    ];
    const ledger = paretoLedger(records, perCases);
    expect(ledger.misses).toBe(2);
    expect(ledger.dominated).toBe(1);
    expect(ledger.reachable).toBe(1);
    expect(ledger.channelTruthLeads.lat).toBe(0);
    expect(ledger.channelTruthLeads.stability).toBe(1);
    expect(ledger.channelHeadLeads.lat).toBe(2);
    expect(ledger.rows[0]).toMatchObject({
      datapack: 'miss',
      head: 'b',
      witness: 'a',
      truthRank: 2,
    });
    expect(ledger.rows[1]!.comparison.truthLeads).toEqual([]);
  });

  it('refuses an inconsistent ledger input', () => {
    const missingCase = perCase('gone', ['a'], ['b', 'a']);
    expect(() => paretoLedger([], [missingCase])).toThrow(/terms dump has no case gone/);
    const headMissing = record('m', ['a'], [candidate('a', 1), candidate('c', 2)]);
    expect(() => paretoLedger([headMissing], [perCase('m', ['a'], ['b', 'a'])])).toThrow(
      /head b of m is not among its candidates/,
    );
    const noWitness = record('m', ['a'], [candidate('b', 1), candidate('c', 2)]);
    expect(() => paretoLedger([noWitness], [perCase('m', ['a'], ['b', 'a'])])).toThrow(
      /case m has no accepted candidate/,
    );
  });
});

describe('base-order-screen conflict certificate', () => {
  it('builds a value-difference vector truth minus head', () => {
    const head: RecordedCandidate = {
      id: 'head',
      score: 1,
      terms: [['lat', 2, 0.5]],
    };
    const witness: RecordedCandidate = {
      id: 'truth',
      score: 1,
      terms: [['lat', 1, 0.25]],
    };
    const difference = differenceVector(witness, head);
    expect(difference.lat).toBe(-0.25);
    expect(difference.log).toBe(0);
  });

  it('computes the convex residual over the 25 term names', () => {
    const a = { lat: 2 };
    const b = { lat: -2 };
    expect(conflictResidual(a, b, 0.5)).toBeCloseTo(0, 12);
    expect(conflictResidual(a, b, 0)).toBe(0);
    expect(conflictResidual(a, b, 1)).toBe(2);
    const empty = {};
    expect(conflictResidual(empty, empty, 0.5)).toBe(0);
  });

  it('finds a pair certificate and its lambda interval', () => {
    const rows: ConflictRow[] = [
      { datapack: 'a', difference: { lat: 1, log: -1 } },
      { datapack: 'b', difference: { lat: -1, log: 1 } },
    ];
    const certificates = enumeratePairCertificates(rows);
    expect(certificates).toHaveLength(1);
    expect(certificates[0]).toMatchObject({
      first: 0,
      second: 1,
      datapackFirst: 'a',
      datapackSecond: 'b',
    });
    expect(certificates[0]!.lo).toBeCloseTo(0.5, 12);
    expect(certificates[0]!.hi).toBeCloseTo(0.5, 12);
    expect(certificates[0]!.lambda).toBeCloseTo(0.5, 12);
    expect(certificates[0]!.residual).toBeLessThanOrEqual(CONFLICT_TOLERANCE);
  });

  it('rejects a pair with opposite demands on disjoint terms', () => {
    const rows: ConflictRow[] = [
      { datapack: 'a', difference: { lat: 1 } },
      { datapack: 'b', difference: { log: 1 } },
    ];
    expect(enumeratePairCertificates(rows)).toEqual([]);
  });

  it('rejects a pair frozen positive on an equal term', () => {
    const rows: ConflictRow[] = [
      { datapack: 'a', difference: { lat: 1 } },
      { datapack: 'b', difference: { lat: 1 } },
    ];
    expect(enumeratePairCertificates(rows)).toEqual([]);
  });

  it('skips an equal non-positive term and still certifies the pair', () => {
    const rows: ConflictRow[] = [
      { datapack: 'a', difference: { lat: 0, log: 1 } },
      { datapack: 'b', difference: { lat: 0, log: 0 } },
    ];
    const certificates = enumeratePairCertificates(rows);
    expect(certificates).toHaveLength(1);
    expect(certificates[0]!.lambda).toBe(0);
    expect(certificates[0]!.residual).toBe(0);
  });

  it('returns no certificate for an empty row list', () => {
    expect(enumeratePairCertificates([])).toEqual([]);
  });
});

describe('base-order-screen quiet arms', () => {
  it('projects a recorded case onto the screen case', () => {
    const prepared = prepareScreenCase(
      record('d', ['a'], [candidate('a', 2, { selfAnomalyLog1p: 0.75 }), candidate('b', 1)]),
      ['a'],
    );
    expect(prepared).toEqual({
      datapack: 'd',
      accepted: ['a'],
      candidates: [
        { id: 'a', score: 2, quiet: 0.75 },
        { id: 'b', score: 1, quiet: 0 },
      ],
    });
  });

  it('keeps the head when an arm has nothing to reorder', () => {
    const empty = screenCase('d', ['a'], []);
    expect(quietOrder(empty, QUIET_TOP)).toEqual([]);
    expect(quietArmActs(empty, QUIET_TOP)).toBe(false);
    const single = screenCase('d', ['a'], [screenCandidate('a', 1, 0.2)]);
    expect(quietOrder(single, QUIET_TOP)).toEqual(['a']);
    expect(quietArmActs(single, QUIET_TOP)).toBe(false);
  });

  it('reorders the top-five quietest candidate as head', () => {
    const one = screenCase(
      'd',
      ['a'],
      [
        screenCandidate('a', 10, 5),
        screenCandidate('b', 9, 3),
        screenCandidate('c', 8, 1),
        screenCandidate('d', 7, 2),
        screenCandidate('e', 6, 4),
        screenCandidate('z', 5, -1),
      ],
    );
    expect(quietOrder(one, QUIET_TOP)).toEqual(['c', 'a', 'b', 'd', 'e', 'z']);
    expect(quietArmActs(one, QUIET_TOP)).toBe(true);
  });

  it('keeps the recorded order when the top-five quietest is the head or a tie', () => {
    const tie = screenCase(
      'd',
      ['a'],
      [screenCandidate('a', 10, 1), screenCandidate('b', 9, 1), screenCandidate('c', 8, 1)],
    );
    expect(quietOrder(tie, QUIET_TOP)).toEqual(['a', 'b', 'c']);
    const shorter = screenCase(
      'd',
      ['a'],
      [screenCandidate('a', 10, 2), screenCandidate('b', 9, 1)],
    );
    expect(quietOrder(shorter, QUIET_TOP)).toEqual(['b', 'a']);
  });

  it('picks the quietest candidate inside the head score band', () => {
    const arm: QuietArm = { family: 'quiet-band', epsilon: 0.5 };
    const one = screenCase(
      'd',
      ['a'],
      [
        screenCandidate('a', 10, 2),
        screenCandidate('b', 9.8, 3),
        screenCandidate('c', 9.6, 1),
        screenCandidate('outside', 9.4, -10),
      ],
    );
    expect(quietOrder(one, arm)).toEqual(['c', 'a', 'b', 'outside']);
    expect(quietArmActs(one, arm)).toBe(true);
  });

  it('breaks a quiet tie by score, then by service id', () => {
    const arm: QuietArm = { family: 'quiet-band', epsilon: 1 };
    const scoreTie = screenCase(
      'd',
      ['a'],
      [screenCandidate('head', 10, 1), screenCandidate('second', 11, 1)],
    );
    expect(quietOrder(scoreTie, arm)).toEqual(['second', 'head']);
    const idTie = screenCase(
      'd',
      ['a'],
      [screenCandidate('head', 10, 1), screenCandidate('aaa', 10, 1)],
    );
    expect(quietOrder(idTie, arm)).toEqual(['aaa', 'head']);
    const same = screenCase(
      'd',
      ['a'],
      [screenCandidate('head', 10, 1), screenCandidate('head', 9.5, 1)],
    );
    expect(quietOrder(same, arm)).toEqual(['head', 'head']);
  });

  it('gates the band swap on the quietness gap and on firing at all', () => {
    const arm: QuietArm = { family: 'quiet-gate', margin: 0.5, gap: 0.25 };
    const fired = screenCase(
      'd',
      ['a'],
      [screenCandidate('a', 10, 2), screenCandidate('b', 9.8, 1.5)],
    );
    expect(quietOrder(fired, arm)).toEqual(['b', 'a']);
    expect(quietArmActs(fired, arm)).toBe(true);
    const smallGap = screenCase(
      'd',
      ['a'],
      [screenCandidate('a', 10, 2), screenCandidate('b', 9.8, 1.9)],
    );
    expect(quietOrder(smallGap, arm)).toEqual(['a', 'b']);
    expect(quietArmActs(smallGap, arm)).toBe(false);
    const noBetter = screenCase(
      'd',
      ['a'],
      [screenCandidate('a', 10, 1), screenCandidate('b', 9.8, 2)],
    );
    expect(quietOrder(noBetter, arm)).toEqual(['a', 'b']);
    expect(quietArmActs(noBetter, arm)).toBe(false);
  });

  it('enumerates 24 arms in the fixed order and labels them', () => {
    const arms = quietArms();
    expect(arms).toHaveLength(
      QUIET_BAND_EPSILONS.length + QUIET_GATE_MARGINS.length * QUIET_GATE_GAPS.length + 1,
    );
    expect(arms[0]).toEqual({ family: 'quiet-band', epsilon: QUIET_BAND_EPSILONS[0] });
    expect(arms[arms.length - 1]).toEqual({ family: 'quiet-top' });
    expect(quietArmLabel({ family: 'quiet-band', epsilon: 0.05 })).toBe('quiet-band:0.05');
    expect(quietArmLabel({ family: 'quiet-gate', margin: 0.1, gap: 0.25 })).toBe(
      'quiet-gate:0.1:0.25',
    );
    expect(quietArmLabel(QUIET_TOP)).toBe('quiet-top');
  });

  it('reads the published order and skips a case with no candidate', () => {
    const cases: ScreenCase[] = [
      screenCase('hit', ['a'], [screenCandidate('a', 10, 1), screenCandidate('b', 9, 2)]),
      screenCase('empty', ['a'], []),
      screenCase(
        'deep',
        ['c'],
        [screenCandidate('a', 10, 1), screenCandidate('b', 9, 2), screenCandidate('c', 8, 3)],
      ),
    ];
    const reading = evaluatePublished(cases);
    expect(reading).toEqual({
      cases: 3,
      scored: 2,
      reach: 0,
      top1: 1,
      top3: 2,
      top5: 2,
      gains: 0,
      losses: 0,
      moved: 0,
    });
  });

  it('reads a hit outside the top three and a case with no hit', () => {
    const cases: ScreenCase[] = [
      screenCase(
        'fourth',
        ['d'],
        [
          screenCandidate('a', 10, 1),
          screenCandidate('b', 9, 1),
          screenCandidate('c', 8, 1),
          screenCandidate('d', 7, 1),
        ],
      ),
      screenCase('absent', ['zz'], [screenCandidate('a', 10, 1)]),
    ];
    const reading = evaluatePublished(cases);
    expect(reading.top1).toBe(0);
    expect(reading.top3).toBe(0);
    expect(reading.top5).toBe(1);
  });

  it('scores an armed order with a hit outside the top three and no hit at all', () => {
    const cases: ScreenCase[] = [
      screenCase(
        'fourth',
        ['d'],
        [
          screenCandidate('a', 10, 1),
          screenCandidate('b', 9, 1),
          screenCandidate('c', 8, 1),
          screenCandidate('d', 7, 1),
        ],
      ),
      screenCase('absent', ['zz'], [screenCandidate('a', 10, 1)]),
    ];
    const reading = evaluateQuietArm(cases, QUIET_TOP);
    expect(reading.top1).toBe(0);
    expect(reading.top3).toBe(0);
    expect(reading.top5).toBe(1);
  });

  it('scores a quiet arm with gains, losses, reach and moved', () => {
    const cases: ScreenCase[] = [
      screenCase('broken', ['a'], [screenCandidate('a', 10, 5), screenCandidate('b', 1, 0)]),
      screenCase('fixed', ['b'], [screenCandidate('a', 10, 5), screenCandidate('b', 9.9, 1)]),
      screenCase('kept', ['a'], [screenCandidate('a', 10, 1), screenCandidate('b', 9, 5)]),
      screenCase('empty', ['z'], []),
      screenCase(
        'top5',
        ['a'],
        [
          screenCandidate('a', 10, 0),
          screenCandidate('b', 9.5, 1),
          screenCandidate('c', 9.4, 1),
          screenCandidate('d', 9.3, 1),
          screenCandidate('e', 9.2, 1),
          screenCandidate('z', 9.1, -5),
        ],
      ),
    ];
    const reading = evaluateQuietArm(cases, QUIET_TOP);
    expect(reading).toEqual({
      cases: 5,
      scored: 4,
      reach: 2,
      top1: 3,
      top3: 4,
      top5: 4,
      gains: 1,
      losses: 1,
      moved: 2,
    });
  });

  it('screens the whole grid with the baseline and honours a handed arm list', () => {
    const cases = [screenCase('d', ['a'], [screenCandidate('a', 1, 0.5)])];
    const grid = screenQuietGrid(cases);
    expect(grid.rows).toHaveLength(24);
    expect(grid.baseline.top1).toBe(1);
    const custom = screenQuietGrid(cases, [QUIET_TOP]);
    expect(custom.rows).toHaveLength(1);
    expect(custom.rows[0]!.label).toBe('quiet-top');
  });

  it('splits the cases by hashId parity, preserving order', () => {
    expect(halfOf('a')).toBe(0);
    expect(halfOf('b')).toBe(1);
    const cases = [
      screenCase('a', ['a'], [screenCandidate('a', 1, 1)]),
      screenCase('b', ['a'], [screenCandidate('a', 1, 1)]),
      screenCase('c', ['a'], [screenCandidate('a', 1, 1)]),
    ];
    const [zero, one] = splitHalves(cases);
    expect(zero.map((oneCase) => oneCase.datapack)).toEqual(['a', 'c']);
    expect(one.map((oneCase) => oneCase.datapack)).toEqual(['b']);
  });
});
