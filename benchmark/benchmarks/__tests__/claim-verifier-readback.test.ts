import { describe, expect, it } from 'vitest';

import type { CandidateFingerprint, ChannelFingerprint } from '../../src/ai/agent/index.js';
import { CLAIM_REJECTIONS, verifyClaim } from '../../src/ai/agent/index.js';

import type { RecordedPerCase } from '../src/base-order-screen.js';
import {
  admitsSwitch,
  candidateFeatures,
  CENSUS_FIELDS,
  channelDeparture,
  claimFamilies,
  clearsBar564,
  coverageBound,
  DOMINANCE_DELTAS,
  EXCURSION_RATIOS,
  familyLabel,
  familyRow,
  FLOOR_STEPS,
  isReachableAtReference,
  joinReadbackCases,
  latticeCensus,
  MAX_INFORMATIVE_RATE,
  MIN_BREAK_EVEN_564,
  outOfBand,
  parseFingerprintRecords,
  readbackScreen,
  readbackVerdict,
  REFERENCE_ACCURACY,
  statisticOf,
  truthfulClaim,
  type ClaimFamily,
  type FamilyRow,
  type FingerprintCase,
  type ReadbackCase,
} from '../src/claim-verifier-readback.js';

/** A channel with the given band and post, in-band unless `post` leaves `[0, 10]`. */
function chan(
  label: string,
  post: number,
  options: { rate?: number; onset?: number; band?: readonly [number, number] } = {},
): ChannelFingerprint {
  const band = options.band ?? [0, 10];
  return {
    label,
    pre: 2,
    post,
    band: [band[0], band[1]],
    rate: options.rate ?? 0,
    ...(options.onset === undefined ? {} : { onset: options.onset }),
  };
}

/** A candidate at `rank` with the given channels. */
function cand(
  service: string,
  channels: readonly ChannelFingerprint[],
  rank = 0,
): CandidateFingerprint {
  return { service, rank, score: 1, channels };
}

/** A readback case from its candidates (``ranked`` mirrors candidate order). */
function rb(
  accepted: readonly string[],
  candidates: readonly CandidateFingerprint[],
): ReadbackCase {
  return {
    datapack: 'case',
    faultType: 'Cpu',
    accepted,
    ranked: candidates.map((candidate) => candidate.service),
    candidates,
  };
}

/** `count` out-of-band channels, informative unless `informative` is false. */
function outs(count: number, informative = true, prefix = 'c'): readonly ChannelFingerprint[] {
  return Array.from({ length: count }, (_, index) =>
    chan(`${prefix}${index}`, 20, { rate: informative ? 0 : 0.95 }),
  );
}

/** Raw channel object for the JSON parser tests. */
function rawChannel(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { label: 'cpu', pre: 1, post: 1, band: [0, 2], rate: 0, ...over };
}

/** Raw candidate object for the JSON parser tests. */
function rawCandidate(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { service: 'a', rank: 0, score: 1, channels: [rawChannel()], ...over };
}

/** Raw census object for the JSON parser tests. */
function rawCensus(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    considered: 1,
    offered: 1,
    unmeasurable: 0,
    unprofiled: 0,
    shadowed: 0,
    capped: 0,
    ...over,
  };
}

/** Raw record object for the JSON parser tests. */
function rawRecord(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    datapack: 'case-1',
    faultType: 'Cpu',
    injectTimeMs: 1,
    candidates: [rawCandidate(), rawCandidate({ service: 'b', rank: 1 })],
    census: rawCensus(),
    ...over,
  };
}

/** One JSON line from an overridden raw record. */
function line(over: Record<string, unknown> = {}): string {
  return JSON.stringify(rawRecord(over));
}

/** A fingerprint case for join tests. */
function fpCase(datapack: string, services: readonly string[]): FingerprintCase {
  return {
    datapack,
    faultType: 'Cpu',
    candidates: services.map((service, rank) => cand(service, [chan('cpu', 1)], rank)),
  };
}

/** A per-case answer record for join tests. */
function perCase(
  datapack: string,
  accepted: readonly string[],
  ranked: readonly string[],
): RecordedPerCase {
  return { datapack, faultType: 'Cpu', accepted, ranked, truthRank: 1 };
}

/** A syntactically valid family row for the verdict helper tests. */
function rowOf(over: Partial<FamilyRow> = {}): FamilyRow {
  return {
    family: { family: 'verify-only' },
    label: 'verify-only',
    admitted: 10,
    admittedHits: 8,
    admittedMisses: 2,
    ceiling: 5,
    repairs: 2,
    breaks: 3,
    breakEvenPrecision: 0.8,
    ceilingPrecision: 0.5,
    ceilingNet: -1,
    ...over,
  };
}

describe('parseFingerprintRecords', () => {
  it('parses records, skips blank lines and reads a null onset as absent', () => {
    const first = line({
      candidates: [
        rawCandidate({
          service: 'a',
          rank: 0,
          channels: [rawChannel({ onset: null }), rawChannel({ label: 'mem', onset: 12 })],
        }),
        rawCandidate({ service: 'b', rank: 1 }),
      ],
    });
    const second = line({ datapack: 'case-2' });
    const records = parseFingerprintRecords(`\n${first}\n\n${second}\n`);
    expect(records).toHaveLength(2);
    const head = records[0]!;
    expect(head.datapack).toBe('case-1');
    expect(head.faultType).toBe('Cpu');
    expect(head.candidates).toHaveLength(2);
    expect(head.candidates[0]!.channels[0]!.onset).toBeUndefined();
    expect(head.candidates[0]!.channels[1]!.onset).toBe(12);
    expect(records[1]!.datapack).toBe('case-2');
  });

  it('refuses invalid JSON', () => {
    expect(() => parseFingerprintRecords('{')).toThrow('fingerprints line 1: invalid JSON');
  });

  it('refuses a non-object line', () => {
    expect(() => parseFingerprintRecords('[]')).toThrow('fingerprints line 1 must be an object');
  });

  it('refuses a missing or empty datapack', () => {
    expect(() => parseFingerprintRecords(line({ datapack: '' }))).toThrow('datapack');
    expect(() => parseFingerprintRecords(line({ datapack: 7 }))).toThrow('datapack');
  });

  it('refuses a missing or empty faultType', () => {
    expect(() => parseFingerprintRecords(line({ faultType: 7 }))).toThrow('faultType');
  });

  it('refuses a non-finite injectTimeMs', () => {
    expect(() => parseFingerprintRecords(line({ injectTimeMs: 'now' }))).toThrow('injectTimeMs');
  });

  it('refuses a census that is not an object', () => {
    expect(() => parseFingerprintRecords(line({ census: [] }))).toThrow('census must be an object');
  });

  it('refuses every malformed census counter', () => {
    for (const field of CENSUS_FIELDS) {
      expect(() => parseFingerprintRecords(line({ census: rawCensus({ [field]: -1 }) }))).toThrow(
        `census ${field}`,
      );
    }
    expect(() => parseFingerprintRecords(line({ census: rawCensus({ considered: 1.5 }) }))).toThrow(
      'census considered',
    );
    expect(() => parseFingerprintRecords(line({ census: rawCensus({ capped: 'x' }) }))).toThrow(
      'census capped',
    );
  });

  it('refuses a non-array candidates field', () => {
    expect(() => parseFingerprintRecords(line({ candidates: {} }))).toThrow(
      'candidates is not an array',
    );
  });

  it('refuses a candidate that is not an object', () => {
    expect(() =>
      parseFingerprintRecords(line({ candidates: [7, rawCandidate({ service: 'b', rank: 1 })] })),
    ).toThrow('candidate 0: candidate must be an object');
  });

  it('refuses a missing candidate service, rank, score or channels', () => {
    const bad = (over: Record<string, unknown>): string =>
      line({
        candidates: [rawCandidate(over), rawCandidate({ service: 'b', rank: 1 })],
      });
    expect(() => parseFingerprintRecords(bad({ service: '' }))).toThrow('candidate service');
    expect(() => parseFingerprintRecords(bad({ rank: -1 }))).toThrow('candidate rank');
    expect(() => parseFingerprintRecords(bad({ rank: 1.5 }))).toThrow('candidate rank');
    expect(() => parseFingerprintRecords(bad({ score: 'x' }))).toThrow('candidate score');
    expect(() => parseFingerprintRecords(bad({ channels: {} }))).toThrow(
      'candidate channels is not an array',
    );
  });

  it('refuses a channel that is not an object', () => {
    const text = line({
      candidates: [rawCandidate({ channels: [7] }), rawCandidate({ service: 'b', rank: 1 })],
    });
    expect(() => parseFingerprintRecords(text)).toThrow('channel must be an object');
  });

  it('refuses a malformed channel label, band, rate, pre, post or onset', () => {
    const bad = (over: Record<string, unknown>): string =>
      line({
        candidates: [
          rawCandidate({ channels: [rawChannel(over)] }),
          rawCandidate({ service: 'b', rank: 1 }),
        ],
      });
    expect(() => parseFingerprintRecords(bad({ label: '' }))).toThrow('channel label');
    expect(() => parseFingerprintRecords(bad({ band: 'x' }))).toThrow('channel band is not a pair');
    expect(() => parseFingerprintRecords(bad({ band: [1] }))).toThrow('channel band is not a pair');
    expect(() => parseFingerprintRecords(bad({ band: ['x', 1] }))).toThrow('channel band[0]');
    expect(() => parseFingerprintRecords(bad({ band: [0, 'x'] }))).toThrow('channel band[1]');
    expect(() => parseFingerprintRecords(bad({ band: [2, 1] }))).toThrow('low > high');
    expect(() => parseFingerprintRecords(bad({ rate: 'x' }))).toThrow('channel rate');
    expect(() => parseFingerprintRecords(bad({ rate: -0.1 }))).toThrow('outside [0, 1]');
    expect(() => parseFingerprintRecords(bad({ rate: 1.1 }))).toThrow('outside [0, 1]');
    expect(() => parseFingerprintRecords(bad({ pre: 'x' }))).toThrow('channel pre');
    expect(() => parseFingerprintRecords(bad({ post: 'x' }))).toThrow('channel post');
    expect(() => parseFingerprintRecords(bad({ onset: 'x' }))).toThrow('channel onset');
  });
});

describe('joinReadbackCases', () => {
  it('joins fingerprints to their per-case records', () => {
    const joined = joinReadbackCases(
      [fpCase('one', ['a', 'b'])],
      [perCase('one', ['b'], ['a', 'b'])],
    );
    expect(joined).toHaveLength(1);
    expect(joined[0]!.datapack).toBe('one');
    expect(joined[0]!.accepted).toEqual(['b']);
    expect(joined[0]!.ranked).toEqual(['a', 'b']);
    expect(joined[0]!.candidates[0]!.service).toBe('a');
  });

  it('refuses a duplicate per-case record', () => {
    expect(() =>
      joinReadbackCases(
        [fpCase('one', ['a', 'b'])],
        [perCase('one', ['a'], ['a', 'b']), perCase('one', ['a'], ['a', 'b'])],
      ),
    ).toThrow('duplicate per-case record');
  });

  it('refuses a duplicate fingerprint record', () => {
    expect(() =>
      joinReadbackCases(
        [fpCase('one', ['a', 'b']), fpCase('one', ['a', 'b'])],
        [perCase('one', ['a'], ['a', 'b'])],
      ),
    ).toThrow('duplicate fingerprint record');
  });

  it('refuses a fingerprint without its per-case record', () => {
    expect(() => joinReadbackCases([fpCase('one', ['a', 'b'])], [])).toThrow(
      'missing per-case record',
    );
  });

  it('refuses a per-case record without its fingerprint', () => {
    expect(() =>
      joinReadbackCases(
        [fpCase('one', ['a', 'b'])],
        [perCase('one', ['a'], ['a', 'b']), perCase('two', ['a'], ['a', 'b'])],
      ),
    ).toThrow('missing fingerprint record: two');
  });

  it('refuses a posterior with fewer than two candidates', () => {
    expect(() => joinReadbackCases([fpCase('one', ['a'])], [perCase('one', ['a'], ['a'])])).toThrow(
      'fewer than two candidates',
    );
  });

  it('refuses a rank sequence that is not 0..n-1', () => {
    const broken: FingerprintCase = {
      datapack: 'one',
      faultType: 'Cpu',
      candidates: [cand('a', [chan('cpu', 1)], 0), cand('b', [chan('cpu', 1)], 2)],
    };
    expect(() => joinReadbackCases([broken], [perCase('one', ['a'], ['a', 'b'])])).toThrow(
      'ranks are not 0..n-1',
    );
  });

  it('refuses a head that is not ranked[0]', () => {
    expect(() =>
      joinReadbackCases([fpCase('one', ['a', 'b'])], [perCase('one', ['b'], ['b', 'a'])]),
    ).toThrow('head is not ranked[0]');
  });
});

describe('statisticOf', () => {
  const channel = chan('cpu', 5, { onset: 7 });

  it('reads post, delta and onset', () => {
    expect(statisticOf(channel, 'post')).toBe(5);
    expect(statisticOf(channel, 'delta')).toBe(3);
    expect(statisticOf(channel, 'onset')).toBe(7);
  });

  it('returns undefined for an absent onset', () => {
    expect(statisticOf(chan('cpu', 5), 'onset')).toBeUndefined();
  });
});

describe('truthfulClaim', () => {
  const removed = cand('a', [chan('cpu', 5, { rate: 0.25, onset: 9 })], 0);
  const kept = cand('b', [chan('cpu', 1)], 1);

  it('quotes the removed candidate channel for every statistic', () => {
    const postClaim = truthfulClaim(removed, kept, 'cpu', 'post');
    expect(postClaim.remove).toBe('a');
    expect(postClaim.keep).toBe('b');
    expect(postClaim.because.channel).toBe('cpu');
    expect(postClaim.because.statistic).toBe('post');
    expect(postClaim.because.observed).toBe(5);
    expect(postClaim.because.band).toEqual([0, 10]);
    expect(postClaim.because.rate).toBe(0.25);
    expect(truthfulClaim(removed, kept, 'cpu', 'delta').because.observed).toBe(3);
    expect(truthfulClaim(removed, kept, 'cpu', 'onset').because.observed).toBe(9);
  });

  it('writes NaN observed when the statistic is unsupported', () => {
    const channelless = cand('a', [chan('cpu', 5)], 0);
    const claim = truthfulClaim(channelless, kept, 'cpu', 'onset');
    expect(Number.isNaN(claim.because.observed)).toBe(true);
    expect(verifyClaim(claim, [channelless, kept]).ok).toBe(false);
  });

  it('omits band, value and rate when the removed candidate lacks the channel', () => {
    const claim = truthfulClaim(cand('a', [chan('mem', 5)], 0), kept, 'cpu', 'post');
    expect(Number.isNaN(claim.because.observed)).toBe(true);
    expect(claim.because.band).toEqual([0, 0]);
    expect(claim.because.rate).toBeUndefined();
  });
});

describe('latticeCensus', () => {
  const out = chan('cpu', 5, { band: [0, 2] });
  const inside = chan('mem', 1, { band: [0, 2] });

  it('returns zeros for an empty panel', () => {
    const census = latticeCensus([]);
    expect(census.claims).toBe(0);
    expect(census.admitted).toBe(0);
    expect(census.refused).toBe(0);
    expect(census.switchCasesBySlot).toEqual([]);
    expect(census.verifyCases).toBe(0);
    for (const reason of CLAIM_REJECTIONS) expect(census.byReason[reason]).toBe(0);
  });

  it('tallies a two-candidate panel by verdict family and slot', () => {
    const head = cand('a', [out, inside], 0);
    const other = cand('b', [out, inside], 1);
    const census = latticeCensus([rb(['b'], [head, other])]);
    expect(census.claims).toBe(12);
    expect(census.admitted).toBe(4);
    expect(census.refused).toBe(8);
    expect(census.byReason['removed-candidate-is-inside-its-band']).toBe(4);
    expect(census.byReason['unsupported-statistic']).toBe(4);
    expect(census.byReason['unknown-channel']).toBe(0);
    expect(census.byReason['channel-not-observed-on-both']).toBe(0);
    expect(census.switchCasesBySlot).toEqual([1]);
    expect(census.verifyCases).toBe(1);
  });

  it('separates an admitted slot from a slot with no admitted claim', () => {
    const head = cand('h', [chan('cpu', 5, { band: [0, 2] })], 0);
    const disconnected = cand('x', [chan('disk', 1, { band: [0, 2] })], 1);
    const shared = cand('y', [chan('cpu', 1, { band: [0, 2] })], 2);
    const census = latticeCensus([rb(['y'], [head, disconnected, shared])]);
    expect(census.claims).toBe(30);
    expect(census.admitted).toBe(2);
    expect(census.refused).toBe(28);
    expect(census.byReason['unknown-channel']).toBe(12);
    expect(census.byReason['channel-not-observed-on-both']).toBe(12);
    expect(census.byReason['removed-candidate-is-inside-its-band']).toBe(2);
    expect(census.byReason['unsupported-statistic']).toBe(2);
    expect(census.switchCasesBySlot).toEqual([0, 1]);
    expect(census.verifyCases).toBe(1);
  });

  it('leaves verify-admitted counts at zero when every head channel sits inside its band', () => {
    const inside = chan('mem', 1, { band: [0, 2] });
    const census = latticeCensus([rb(['b'], [cand('a', [inside], 0), cand('b', [inside], 1)])]);
    expect(census.admitted).toBe(0);
    expect(census.verifyCases).toBe(0);
    expect(census.switchCasesBySlot).toEqual([0]);
  });

  it('sizes the slot vector by the largest candidate array', () => {
    const two = [cand('a', [out], 0), cand('b', [out], 1)];
    const three = [cand('a', [out], 0), cand('b', [out], 1), cand('c', [inside], 2)];
    const census = latticeCensus([rb(['b'], two), { ...rb(['c'], three), datapack: 'second' }]);
    expect(census.switchCasesBySlot).toHaveLength(2);
    expect(census.verifyCases).toBe(2);
  });
});

describe('channel features', () => {
  it('classifies channels inside, below and above the band', () => {
    expect(outOfBand(chan('x', 9, { band: [10, 20] }))).toBe(true);
    expect(outOfBand(chan('x', 10, { band: [10, 20] }))).toBe(false);
    expect(outOfBand(chan('x', 20, { band: [10, 20] }))).toBe(false);
    expect(outOfBand(chan('x', 21, { band: [10, 20] }))).toBe(true);
  });

  it('normalises departure by span and falls back to raw on a degenerate band', () => {
    expect(channelDeparture(chan('x', 15, { band: [10, 20] }))).toBe(0);
    expect(channelDeparture(chan('x', 25, { band: [10, 20] }))).toBe(0.5);
    expect(channelDeparture(chan('x', 5, { band: [10, 20] }))).toBe(0.5);
    expect(channelDeparture(chan('x', 8, { band: [5, 5] }))).toBe(3);
    expect(channelDeparture(chan('x', 5, { band: [5, 5] }))).toBe(0);
  });

  it('summarises out-of-band, informative, excursion and earliest onset', () => {
    const features = candidateFeatures(
      cand(
        'a',
        [
          chan('a', 5, { band: [0, 2], rate: 0.05, onset: 50 }),
          chan('b', 1, { band: [0, 2], rate: 0.05, onset: 100 }),
          chan('c', 6, { band: [0, 2], rate: 0.95 }),
          chan('d', 1, { band: [0, 2], rate: 0, onset: 20 }),
        ],
        0,
      ),
    );
    expect(features.outOfBandLabels).toEqual(['a', 'c']);
    expect(features.informativeLabels).toEqual(['a']);
    expect(features.nout).toBe(2);
    expect(features.ninf).toBe(1);
    expect(features.excursion).toBeCloseTo(3.5, 12);
    expect(features.onsetMin).toBe(20);
  });

  it('reports a null onset minimum when no channel carries an onset', () => {
    const features = candidateFeatures(cand('a', [chan('only', 1, { band: [0, 2] })], 0));
    expect(features.onsetMin).toBeNull();
    expect(features.nout).toBe(0);
    expect(features.ninf).toBe(0);
    expect(features.excursion).toBe(0);
  });
});

describe('claimFamilies and familyLabel', () => {
  it('lists the 20 pre-registered families in grid order', () => {
    expect(claimFamilies().map(familyLabel)).toEqual([
      'verify-only',
      'contrast',
      'reverse-contrast',
      ...DOMINANCE_DELTAS.map((delta) => `out-dominance:${delta}`),
      ...DOMINANCE_DELTAS.map((delta) => `info-dominance:${delta}`),
      ...EXCURSION_RATIOS.map((ratio) => `excursion-ratio:${ratio}`),
      'earlier-onset',
      ...FLOOR_STEPS.map((floor) => `info-floor:${floor}`),
      ...FLOOR_STEPS.map((floor) => `out-floor:${floor}`),
    ]);
    expect(claimFamilies()).toHaveLength(20);
  });

  it('labels every family shape', () => {
    const expected: ReadonlyArray<readonly [ClaimFamily, string]> = [
      [{ family: 'verify-only' }, 'verify-only'],
      [{ family: 'contrast' }, 'contrast'],
      [{ family: 'reverse-contrast' }, 'reverse-contrast'],
      [{ family: 'out-dominance', delta: 2 }, 'out-dominance:2'],
      [{ family: 'info-dominance', delta: 3 }, 'info-dominance:3'],
      [{ family: 'excursion-ratio', ratio: 4 }, 'excursion-ratio:4'],
      [{ family: 'earlier-onset' }, 'earlier-onset'],
      [{ family: 'info-floor', floor: 7 }, 'info-floor:7'],
      [{ family: 'out-floor', floor: 8 }, 'out-floor:8'],
    ];
    for (const [family, label] of expected) expect(familyLabel(family)).toBe(label);
  });
});

describe('admitsSwitch', () => {
  const headOut = cand('h', [chan('cpu', 20), chan('mem', 5)], 0);
  const headIn = cand('h', [chan('cpu', 5), chan('mem', 5)], 0);

  it('verify-only admits when a truthful claim on a shared head channel verifies', () => {
    expect(admitsSwitch(headOut, cand('x', [chan('cpu', 5)], 1), { family: 'verify-only' })).toBe(
      true,
    );
    expect(admitsSwitch(headIn, cand('x', [chan('cpu', 5)], 1), { family: 'verify-only' })).toBe(
      false,
    );
    expect(admitsSwitch(headOut, cand('x', [chan('disk', 5)], 1), { family: 'verify-only' })).toBe(
      false,
    );
  });

  it('contrast needs head out of band and candidate inside band on a shared label', () => {
    const family: ClaimFamily = { family: 'contrast' };
    expect(admitsSwitch(headOut, cand('x', [chan('cpu', 5)], 1), family)).toBe(true);
    expect(admitsSwitch(headOut, cand('x', [chan('cpu', 20)], 1), family)).toBe(false);
    expect(admitsSwitch(headIn, cand('x', [chan('cpu', 5)], 1), family)).toBe(false);
    expect(admitsSwitch(headOut, cand('x', [chan('disk', 5)], 1), family)).toBe(false);
  });

  it('reverse-contrast needs candidate out of band and head inside band on a shared label', () => {
    const family: ClaimFamily = { family: 'reverse-contrast' };
    expect(admitsSwitch(headIn, cand('x', [chan('cpu', 20)], 1), family)).toBe(true);
    expect(admitsSwitch(headOut, cand('x', [chan('cpu', 20)], 1), family)).toBe(false);
    expect(admitsSwitch(headIn, cand('x', [chan('cpu', 5)], 1), family)).toBe(false);
  });

  it('out-dominance compares out-of-band channel counts', () => {
    const head = cand('h', outs(1, false), 0);
    const one = cand('x', outs(1, false), 1);
    const two = cand('x', outs(2, false), 1);
    expect(admitsSwitch(head, two, { family: 'out-dominance', delta: 1 })).toBe(true);
    expect(admitsSwitch(head, one, { family: 'out-dominance', delta: 1 })).toBe(false);
  });

  it('info-dominance compares informative out-of-band channel counts', () => {
    const head = cand('h', outs(1), 0);
    const informative = cand('x', outs(2), 1);
    const noisy = cand('x', [...outs(1), chan('c9', 20, { rate: 0.95 })], 1);
    expect(admitsSwitch(head, informative, { family: 'info-dominance', delta: 1 })).toBe(true);
    expect(admitsSwitch(head, noisy, { family: 'info-dominance', delta: 1 })).toBe(false);
  });

  it('excursion-ratio compares normalised departure against the ratio', () => {
    const head = cand('h', [chan('cpu', 20)], 0);
    const family: ClaimFamily = { family: 'excursion-ratio', ratio: 2 };
    expect(admitsSwitch(head, cand('x', [chan('cpu', 40)], 1), family)).toBe(true);
    expect(admitsSwitch(head, cand('x', [chan('cpu', 25)], 1), family)).toBe(false);
    expect(admitsSwitch(head, cand('x', [chan('cpu', 5)], 1), family)).toBe(false);
  });

  it('earlier-onset compares the earliest recorded onset, absent as +infinity', () => {
    const family: ClaimFamily = { family: 'earlier-onset' };
    const head = cand('h', [chan('cpu', 20, { onset: 10 })], 0);
    expect(admitsSwitch(head, cand('x', [chan('cpu', 20, { onset: 5 })], 1), family)).toBe(true);
    expect(admitsSwitch(head, cand('x', [chan('cpu', 20, { onset: 20 })], 1), family)).toBe(false);
    expect(admitsSwitch(head, cand('x', [chan('cpu', 20)], 1), family)).toBe(false);
    const noOnset = cand('h', [chan('cpu', 20)], 0);
    expect(admitsSwitch(noOnset, cand('x', [chan('cpu', 20, { onset: 5 })], 1), family)).toBe(true);
    expect(admitsSwitch(noOnset, cand('x', [chan('cpu', 20)], 1), family)).toBe(false);
  });

  it('info-floor requires the candidate floor and a strictly higher count', () => {
    const family: ClaimFamily = { family: 'info-floor', floor: 6 };
    expect(admitsSwitch(cand('h', outs(5), 0), cand('x', outs(6), 1), family)).toBe(true);
    expect(admitsSwitch(cand('h', outs(4), 0), cand('x', outs(5), 1), family)).toBe(false);
    expect(admitsSwitch(cand('h', outs(6), 0), cand('x', outs(6), 1), family)).toBe(false);
  });

  it('out-floor requires the candidate floor and a strictly higher count', () => {
    const family: ClaimFamily = { family: 'out-floor', floor: 6 };
    const noisy = (n: number): readonly ChannelFingerprint[] => outs(n, false);
    expect(admitsSwitch(cand('h', noisy(5), 0), cand('x', noisy(6), 1), family)).toBe(true);
    expect(admitsSwitch(cand('h', noisy(4), 0), cand('x', noisy(5), 1), family)).toBe(false);
    expect(admitsSwitch(cand('h', noisy(6), 0), cand('x', noisy(6), 1), family)).toBe(false);
  });
});

describe('familyRow and readbackScreen', () => {
  const headIn = (service: string): CandidateFingerprint => cand(service, [chan('cpu', 5)], 0);
  const switchable = (datapack: string, accepted: readonly string[]): ReadbackCase => ({
    datapack,
    faultType: 'Cpu',
    accepted,
    ranked: ['h', 'x'],
    candidates: [headIn('h'), cand('x', [chan('cpu', 20)], 1)],
  });

  const panel: readonly ReadbackCase[] = [
    switchable('repair', ['x']),
    switchable('break', ['h']),
    switchable('hit-with-accepted-candidate', ['h', 'x']),
    switchable('miss-without-accepted-candidate', ['z']),
    {
      datapack: 'no-switch',
      faultType: 'Cpu',
      accepted: ['h'],
      ranked: ['h', 'x'],
      candidates: [headIn('h'), cand('x', [chan('cpu', 5)], 1)],
    },
  ];
  const dominance: ClaimFamily = { family: 'out-dominance', delta: 1 };

  it('counts admitted hits, misses, ceiling, repairs and breaks', () => {
    const row = familyRow(panel, dominance);
    expect(row.label).toBe('out-dominance:1');
    expect(row.admitted).toBe(4);
    expect(row.admittedHits).toBe(2);
    expect(row.admittedMisses).toBe(2);
    expect(row.ceiling).toBe(2);
    expect(row.repairs).toBe(1);
    expect(row.breaks).toBe(1);
    expect(row.breakEvenPrecision).toBe(0.5);
    expect(row.ceilingPrecision).toBe(0.5);
    expect(row.ceilingNet).toBe(0);
  });

  it('reports null precisions when nothing is admitted', () => {
    const row = familyRow(panel.slice(-1), dominance);
    expect(row.admitted).toBe(0);
    expect(row.admittedHits).toBe(0);
    expect(row.admittedMisses).toBe(0);
    expect(row.ceiling).toBe(0);
    expect(row.breakEvenPrecision).toBeNull();
    expect(row.ceilingPrecision).toBeNull();
  });

  it('screens the default grid and a custom subset', () => {
    const rows = readbackScreen(panel);
    expect(rows).toHaveLength(20);
    expect(rows[0]!.label).toBe('verify-only');
    const subset = readbackScreen(panel, [dominance]);
    expect(subset).toHaveLength(1);
    expect(subset[0]!.admitted).toBe(4);
  });
});

describe('reachability and the kill rule', () => {
  it('isReachableAtReference handles null precisions, zero repairs and the boundary', () => {
    expect(isReachableAtReference(rowOf({ breakEvenPrecision: null, repairs: 0 }))).toBe(false);
    expect(isReachableAtReference(rowOf({ breakEvenPrecision: 0.5, repairs: 0 }))).toBe(false);
    expect(
      isReachableAtReference(rowOf({ breakEvenPrecision: REFERENCE_ACCURACY, repairs: 1 })),
    ).toBe(true);
    expect(isReachableAtReference(rowOf({ breakEvenPrecision: 0.900001, repairs: 1 }))).toBe(false);
    expect(isReachableAtReference(rowOf({ breakEvenPrecision: 0.95, repairs: 1 }), 0.95)).toBe(
      true,
    );
  });

  it('clearsBar564 handles null precisions, zero repairs and the boundary', () => {
    expect(clearsBar564(rowOf({ ceilingPrecision: null, repairs: 0 }))).toBe(false);
    expect(clearsBar564(rowOf({ ceilingPrecision: 0.95, repairs: 0 }))).toBe(false);
    expect(clearsBar564(rowOf({ ceilingPrecision: MIN_BREAK_EVEN_564, repairs: 1 }))).toBe(true);
    expect(clearsBar564(rowOf({ ceilingPrecision: 0.9, repairs: 1 }))).toBe(false);
    expect(clearsBar564(rowOf({ ceilingPrecision: 0.5, repairs: 1 }), 0.5)).toBe(true);
  });

  it('readbackVerdict refuses an empty or all-null screen', () => {
    const empty = readbackVerdict([]);
    expect(empty).toEqual({
      bestCeilingPrecision: null,
      bestCeilingFamily: null,
      maxRepairs: 0,
      reachable: [],
      clearingBar: [],
      refused: true,
    });
    const nullPrecision = readbackVerdict([
      rowOf({ ceilingPrecision: null, breakEvenPrecision: null, repairs: 0 }),
    ]);
    expect(nullPrecision.bestCeilingPrecision).toBeNull();
    expect(nullPrecision.bestCeilingFamily).toBeNull();
    expect(nullPrecision.refused).toBe(true);
  });

  it('readbackVerdict picks the best precision and lists reachable and bar-clearing families', () => {
    const verdict = readbackVerdict([
      { ...rowOf({ ceilingPrecision: 0.4, breakEvenPrecision: 0.99, repairs: 1 }), label: 'a' },
      { ...rowOf({ ceilingPrecision: 0.6, breakEvenPrecision: 0.8, repairs: 2 }), label: 'b' },
      { ...rowOf({ ceilingPrecision: 0.95, breakEvenPrecision: 0.85, repairs: 3 }), label: 'c' },
      { ...rowOf({ ceilingPrecision: 0.5, breakEvenPrecision: 0.95, repairs: 0 }), label: 'd' },
    ]);
    expect(verdict.bestCeilingPrecision).toBe(0.95);
    expect(verdict.bestCeilingFamily).toBe('c');
    expect(verdict.maxRepairs).toBe(3);
    expect(verdict.reachable).toEqual(['b', 'c']);
    expect(verdict.clearingBar).toEqual(['c']);
    expect(verdict.refused).toBe(false);
  });
});

describe('coverageBound', () => {
  const headIn = (service: string): CandidateFingerprint => cand(service, [chan('cpu', 5)], 0);

  it('counts misses and how many of them have an accepted candidate in the posterior', () => {
    const cases: readonly ReadbackCase[] = [
      {
        datapack: 'hit',
        faultType: 'Cpu',
        accepted: ['h'],
        ranked: ['h', 'x'],
        candidates: [headIn('h'), cand('x', [chan('cpu', 5)], 1)],
      },
      {
        datapack: 'miss-in',
        faultType: 'Cpu',
        accepted: ['x'],
        ranked: ['h', 'x'],
        candidates: [headIn('h'), cand('x', [chan('cpu', 5)], 1)],
      },
      {
        datapack: 'miss-out',
        faultType: 'Cpu',
        accepted: ['z'],
        ranked: ['h', 'x'],
        candidates: [headIn('h'), cand('x', [chan('cpu', 5)], 1)],
      },
    ];
    expect(coverageBound(cases)).toEqual({ cases: 3, misses: 2, missesInCandidates: 1 });
  });

  it('returns zeros for an empty panel', () => {
    expect(coverageBound([])).toEqual({ cases: 0, misses: 0, missesInCandidates: 0 });
  });
});

describe('constants', () => {
  it('restates the product rate ceiling and the 564 reference values', () => {
    expect(MAX_INFORMATIVE_RATE).toBe(0.9);
    expect(REFERENCE_ACCURACY).toBe(0.9);
    expect(MIN_BREAK_EVEN_564).toBe(0.902439);
  });
});
