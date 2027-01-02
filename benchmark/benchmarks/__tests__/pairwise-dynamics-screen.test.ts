import { describe, expect, it } from 'vitest';

import type { CandidateFingerprint } from '../../src/ai/agent/index.js';

import type { RawSeries } from '../src/causal-order-screen.js';
import type { ReadbackCase } from '../src/claim-verifier-readback.js';
import {
  ANOMALY_Z,
  conjunctionRow,
  dynamicsLiteralGrid,
  dynamicsLiteralLabel,
  dynamicsScreen,
  FLAT_SCALE_FRACTION,
  GRID_STEP_MS,
  LAG_BINS,
  literalHolds,
  MAD_SCALE,
  MIN_LAG_PAIRS,
  MIN_POST_SAMPLES,
  MIN_PRE_SAMPLES,
  ONSET_CONSECUTIVE,
  onsetOf,
  pairFeatures,
  POST_BINS,
  prepareDynamicsCases,
  serviceSignal,
  singleRow,
  summariseCaseSignals,
  type DynamicsLiteral,
  type PairFeatures,
  type PreparedDynamicsCase,
  type ServiceSignal,
} from '../src/pairwise-dynamics-screen.js';

function sig(values: readonly (number | null)[]): ServiceSignal {
  const bins: (number | null)[] = [];
  for (let k = 0; k < POST_BINS; k += 1) bins.push(values[k] ?? null);
  return { bins };
}

function series(pairs: readonly (readonly [number, number])[]): RawSeries {
  return { timestamps: pairs.map(([t]) => t), values: pairs.map(([, v]) => v) };
}

function pf(partial: Partial<PairFeatures> = {}): PairFeatures {
  return {
    onsetX: null,
    onsetH: null,
    peakBinX: null,
    peakBinH: null,
    peakValX: null,
    peakValH: null,
    bestLag: null,
    bestCorr: null,
    leadCorrMax: null,
    trailCorrMax: null,
    leadExcess: null,
    ...partial,
  };
}

function candidate(service: string, rank: number): CandidateFingerprint {
  return { service, rank, score: 1 - rank / 10, channels: [] };
}

function readbackCase(
  datapack: string,
  accepted: readonly string[],
  services: readonly string[],
): ReadbackCase {
  return {
    datapack,
    faultType: 'NetworkDelay',
    accepted,
    ranked: [...services],
    candidates: services.map((service, rank) => candidate(service, rank)),
  };
}

/** A 30-point non-linear pattern: its shifts are correlated but not perfectly. */
const PATTERN = [
  1, 2, 4, 8, 16, 8, 4, 2, 1, 3, 6, 12, 24, 12, 6, 3, 5, 10, 20, 40, 20, 10, 5, 7, 14, 28, 56, 28,
  14, 7,
];

const LEAD_X = sig(PATTERN);

/** The head delayed by two bins behind the candidate, with two leading nulls. */
const LEAD_H = sig(
  PATTERN.map((_, k) => (k >= 2 && k - 2 < PATTERN.length ? (PATTERN[k - 2] as number) : null)),
);

describe('constants', () => {
  it('exposes the pre-registered constants', () => {
    expect(GRID_STEP_MS).toBe(5_000);
    expect(POST_BINS).toBe(48);
    expect(LAG_BINS).toBe(6);
    expect(MIN_LAG_PAIRS).toBe(10);
    expect(ANOMALY_Z).toBe(4);
    expect(ONSET_CONSECUTIVE).toBe(2);
    expect(MIN_PRE_SAMPLES).toBe(4);
    expect(MIN_POST_SAMPLES).toBe(2);
    expect(MAD_SCALE).toBe(1.4826);
    expect(FLAT_SCALE_FRACTION).toBe(0.02);
  });
});

describe('serviceSignal and summariseCaseSignals', () => {
  const inj = 100_000;

  it('builds mean |z| per bin with a MAD baseline', () => {
    // pre [8,10,12,9,11]: median 10, mad 1 -> scale 1.4826; post 13 at bin 0, 10 at bin 2.
    const s = series([
      [80_000, 8],
      [85_000, 10],
      [90_000, 12],
      [95_000, 9],
      [98_000, 11],
      [100_000, 13],
      [110_000, 10],
    ]);
    const signal = serviceSignal([s], inj);
    expect(signal.bins).toHaveLength(POST_BINS);
    expect(signal.bins[0]).toBeCloseTo(3 / MAD_SCALE, 12);
    expect(signal.bins[1]).toBeNull();
    expect(signal.bins[2]).toBe(0);
    expect(signal.bins[3]).toBeNull();
  });

  it('falls back to the relative scale on a flat baseline', () => {
    // pre flat 10: scale = 0.02 * 10 = 0.2; |11 - 10| / 0.2 = 5.
    const s = series([
      [70_000, 10],
      [80_000, 10],
      [90_000, 10],
      [95_000, 10],
      [100_000, 11],
      [105_000, 9],
    ]);
    const signal = serviceSignal([s], inj);
    expect(signal.bins[0]).toBeCloseTo(5, 12);
    expect(signal.bins[1]).toBeCloseTo(5, 12);
    expect(signal.bins[2]).toBeNull();
  });

  it('falls back to the population standard deviation when MAD is zero and the series varies', () => {
    // pre [10,10,10,12]: median 10, mad 0, std sqrt(0.75); |12 - 10| / std.
    const s = series([
      [70_000, 10],
      [80_000, 10],
      [90_000, 10],
      [95_000, 12],
      [100_000, 12],
      [105_000, 12],
    ]);
    const signal = serviceSignal([s], inj);
    expect(signal.bins[0]).toBeCloseTo(2 / Math.sqrt(0.75), 12);
    expect(signal.bins[1]).toBeCloseTo(2 / Math.sqrt(0.75), 12);
  });

  it('skips short series, clamps the post window and averages across series', () => {
    const tooFewPre = series([
      [90_000, 10],
      [95_000, 10],
      [100_000, 11],
      [105_000, 11],
    ]);
    const tooFewPost = series([
      [70_000, 10],
      [80_000, 10],
      [90_000, 10],
      [95_000, 10],
      [100_000, 11],
    ]);
    const good = series([
      [70_000, 10],
      [80_000, 10],
      [90_000, 10],
      [95_000, 10],
      [100_000, 11],
      [105_000, 11],
      // At the exact end of the window: ignored.
      [100_000 + POST_BINS * GRID_STEP_MS, 99],
    ]);
    const signal = serviceSignal([tooFewPre, tooFewPost, good], inj);
    expect(signal.bins[0]).toBeCloseTo(5, 12);
    expect(signal.bins[1]).toBeCloseTo(5, 12);
    expect(signal.bins[2]).toBeNull();
    expect(signal.bins[POST_BINS - 1]).toBeNull();
  });

  it('averages samples of several series that share a bin', () => {
    const flat = series([
      [70_000, 10],
      [80_000, 10],
      [90_000, 10],
      [95_000, 10],
      [100_000, 11],
      [105_000, 11],
    ]);
    const spread = series([
      [70_000, 10],
      [80_000, 10],
      [90_000, 10],
      [95_000, 12],
      [100_000, 12],
      [110_000, 12],
    ]);
    const signal = serviceSignal([flat, spread], inj);
    const spreadZ = 2 / Math.sqrt(0.75);
    expect(signal.bins[0]).toBeCloseTo((5 + spreadZ) / 2, 12);
    expect(signal.bins[1]).toBeCloseTo(5, 12);
    expect(signal.bins[2]).toBeCloseTo(spreadZ, 12);
  });

  it('summarises every service of the case map', () => {
    const flat = series([
      [70_000, 10],
      [80_000, 10],
      [90_000, 10],
      [95_000, 10],
      [100_000, 11],
      [105_000, 11],
    ]);
    const signals = summariseCaseSignals({ a: [flat], b: [] }, inj);
    expect([...signals.keys()]).toEqual(['a', 'b']);
    expect(signals.get('a')?.bins[0]).toBeCloseTo(5, 12);
    expect(signals.get('b')?.bins.every((value) => value === null)).toBe(true);
  });
});

describe('onsetOf', () => {
  it('finds the first pair of consecutive bins at or above the threshold', () => {
    expect(onsetOf(sig([5, null, 5, 5]))).toBe(2);
    expect(onsetOf(sig([3, 5, 5]))).toBe(1);
    expect(onsetOf(sig([5, 3, 5, 5]))).toBe(2);
  });

  it('returns null on an empty signal or one without a pair', () => {
    expect(onsetOf(sig([]))).toBeNull();
    expect(onsetOf(sig([5]))).toBeNull();
    expect(onsetOf(sig([3, 3, 3]))).toBeNull();
  });

  it('keeps an onset whose second bin is the last bin', () => {
    const bins = new Array<number | null>(POST_BINS).fill(null);
    bins[POST_BINS - 2] = 4;
    bins[POST_BINS - 1] = 4;
    expect(onsetOf({ bins })).toBe(POST_BINS - 2);
  });
});

describe('pairFeatures', () => {
  it('reads a two-bin lead as the best lag with perfect correlation', () => {
    const pair = pairFeatures(LEAD_H, LEAD_X);
    expect(pair.onsetX).toBe(2);
    expect(pair.onsetH).toBe(4);
    expect(pair.peakBinX).toBe(26);
    expect(pair.peakBinH).toBe(28);
    expect(pair.peakValX).toBe(56);
    expect(pair.peakValH).toBe(56);
    expect(pair.bestLag).toBe(2);
    expect(pair.bestCorr).toBeCloseTo(1, 12);
    expect(pair.leadCorrMax).toBeCloseTo(1, 12);
    expect(pair.trailCorrMax).toBeCloseTo(0.947317365828359, 12);
    expect(pair.leadExcess).toBeCloseTo(0.052682634171640985, 12);
  });

  it('reverses the lead when the candidate is the delayed side', () => {
    const pair = pairFeatures(LEAD_X, LEAD_H);
    expect(pair.bestLag).toBe(-2);
    expect(pair.leadExcess).toBeCloseTo(-0.052682634171640985, 12);
    expect(pair.trailCorrMax).toBeCloseTo(1, 12);
  });

  it('leaves correlations null when one side is constant', () => {
    const constant = Array.from({ length: POST_BINS }, () => 4);
    const varying = Array.from({ length: POST_BINS }, (_, k) => 4 + (k % 3));
    const xConstant = pairFeatures(sig(varying), sig(constant));
    expect(xConstant.bestLag).toBeNull();
    expect(xConstant.leadCorrMax).toBeNull();
    expect(xConstant.trailCorrMax).toBeNull();
    expect(xConstant.leadExcess).toBeNull();
    expect(xConstant.onsetX).toBe(0);
    expect(xConstant.onsetH).toBe(0);
    const bothConstant = pairFeatures(sig(constant), sig(constant));
    expect(bothConstant.bestCorr).toBeNull();
    // Candidate varying, head constant: the head variance is zero.
    const headConstant = pairFeatures(sig(constant), sig(varying));
    expect(headConstant.bestCorr).toBeNull();
  });

  it('reports no peaks on an empty signal', () => {
    const pair = pairFeatures(sig([]), sig([]));
    expect(pair.peakBinX).toBeNull();
    expect(pair.peakBinH).toBeNull();
    expect(pair.peakValX).toBeNull();
    expect(pair.peakValH).toBeNull();
  });

  it('leaves lead-excess null when only the lead side defines correlations', () => {
    const x = Array.from({ length: POST_BINS }, (_, k) => (k < 18 ? 4 + (k % 3) + (k % 2) : null));
    const h = Array.from({ length: POST_BINS }, (_, k) => (k >= 18 && k <= 23 ? 4 + (k % 3) : 1));
    const pair = pairFeatures(sig(h), sig(x));
    expect(pair.bestLag).toBe(1);
    expect(pair.leadCorrMax).toBeCloseTo(0.3799802978286742, 12);
    expect(pair.trailCorrMax).toBeNull();
    expect(pair.leadExcess).toBeNull();
  });

  it('requires the minimum number of defined pairs per lag', () => {
    const x = Array.from({ length: POST_BINS }, (_, k) => (k < 12 ? 4 + (k % 3) : null));
    const h = Array.from({ length: POST_BINS }, (_, k) => (k < 12 ? 4 + ((k * 2) % 5) : null));
    const pair = pairFeatures(sig(h), sig(x));
    expect(pair.bestLag).toBe(-1);
    expect(pair.bestCorr).toBeCloseTo(0.1707331179673417, 12);
    expect(pair.leadCorrMax).toBeCloseTo(0.17025130615174972, 12);
    expect(pair.trailCorrMax).toBeCloseTo(0.1707331179673417, 12);
    expect(pair.leadExcess).toBeCloseTo(-0.0004818118155919815, 12);
  });
});

describe('literalHolds', () => {
  const h = pf({
    onsetX: 2,
    onsetH: 4,
    peakBinX: 2,
    peakBinH: 5,
    peakValX: 10,
    peakValH: 8,
    bestLag: 2,
    bestCorr: 0.7,
    leadCorrMax: 0.7,
    trailCorrMax: 0.6,
    leadExcess: 0.3,
  });

  const cases: readonly [DynamicsLiteral, PairFeatures, boolean][] = [
    [{ kind: 'x-anomalous' }, pf({ onsetX: 2 }), true],
    [{ kind: 'x-anomalous' }, pf(), false],
    [{ kind: 'x-quiet' }, pf(), true],
    [{ kind: 'x-quiet' }, pf({ onsetX: 2 }), false],
    [{ kind: 'x-leads-onset' }, pf({ onsetX: 2, onsetH: 4 }), true],
    [{ kind: 'x-leads-onset' }, pf({ onsetX: 4, onsetH: 4 }), false],
    [{ kind: 'x-leads-onset' }, pf({ onsetX: null, onsetH: 4 }), false],
    [{ kind: 'x-leads-onset' }, pf({ onsetX: 2, onsetH: null }), false],
    [{ kind: 'x-leads-onset-2' }, pf({ onsetX: 2, onsetH: 4 }), true],
    [{ kind: 'x-leads-onset-2' }, pf({ onsetX: 3, onsetH: 4 }), false],
    [{ kind: 'x-leads-onset-2' }, pf({ onsetX: null, onsetH: 4 }), false],
    [{ kind: 'x-lags-onset' }, pf({ onsetX: 5, onsetH: 4 }), true],
    [{ kind: 'x-lags-onset' }, pf({ onsetX: 4, onsetH: 4 }), false],
    [{ kind: 'x-lags-onset' }, pf({ onsetX: 5, onsetH: null }), false],
    [{ kind: 'co-onset' }, pf({ onsetX: 2, onsetH: 3 }), true],
    [{ kind: 'co-onset' }, pf({ onsetX: 2, onsetH: 4 }), false],
    [{ kind: 'co-onset' }, pf({ onsetX: null, onsetH: 4 }), false],
    [{ kind: 'co-onset' }, pf({ onsetX: 2, onsetH: null }), false],
    [{ kind: 'x-peak-earlier' }, pf({ peakBinX: 2, peakBinH: 5 }), true],
    [{ kind: 'x-peak-earlier' }, pf({ peakBinX: 5, peakBinH: 5 }), false],
    [{ kind: 'x-peak-earlier' }, pf({ peakBinX: null, peakBinH: 5 }), false],
    [{ kind: 'x-peak-earlier' }, pf({ peakBinX: 2, peakBinH: null }), false],
    [{ kind: 'x-peak-earlier-2' }, pf({ peakBinX: 2, peakBinH: 4 }), true],
    [{ kind: 'x-peak-earlier-2' }, pf({ peakBinX: 4, peakBinH: 5 }), false],
    [{ kind: 'x-peak-earlier-2' }, pf({ peakBinX: null, peakBinH: 5 }), false],
    [{ kind: 'x-peak-later' }, pf({ peakBinX: 6, peakBinH: 5 }), true],
    [{ kind: 'x-peak-later' }, pf({ peakBinX: 5, peakBinH: 5 }), false],
    [{ kind: 'x-peak-later' }, pf({ peakBinX: 6, peakBinH: null }), false],
    [{ kind: 'x-peak-higher' }, pf({ peakValX: 11, peakValH: 8 }), true],
    [{ kind: 'x-peak-higher' }, pf({ peakValX: 8, peakValH: 8 }), false],
    [{ kind: 'x-peak-higher' }, pf({ peakValX: null, peakValH: 8 }), false],
    [{ kind: 'x-peak-higher' }, pf({ peakValX: 9, peakValH: null }), false],
    [{ kind: 'x-lead-corr' }, pf({ leadCorrMax: 0.5 }), true],
    [{ kind: 'x-lead-corr' }, pf({ leadCorrMax: 0.49 }), false],
    [{ kind: 'x-lead-corr' }, pf(), false],
    [{ kind: 'x-lead-corr-hi' }, pf({ leadCorrMax: 0.8 }), true],
    [{ kind: 'x-lead-corr-hi' }, pf({ leadCorrMax: 0.79 }), false],
    [{ kind: 'x-lead-corr-hi' }, pf(), false],
    [{ kind: 'x-trail-corr' }, pf({ trailCorrMax: 0.5 }), true],
    [{ kind: 'x-trail-corr' }, pf({ trailCorrMax: 0.49 }), false],
    [{ kind: 'x-trail-corr' }, pf(), false],
    [{ kind: 'x-lag-pos' }, pf({ bestLag: 1 }), true],
    [{ kind: 'x-lag-pos' }, pf({ bestLag: 0 }), false],
    [{ kind: 'x-lag-pos' }, pf(), false],
    [{ kind: 'x-lag-pos-2' }, pf({ bestLag: 2 }), true],
    [{ kind: 'x-lag-pos-2' }, pf({ bestLag: 1 }), false],
    [{ kind: 'x-lag-pos-2' }, pf(), false],
    [{ kind: 'lead-excess-pos' }, pf({ leadExcess: 0.2 }), true],
    [{ kind: 'lead-excess-pos' }, pf({ leadExcess: 0.19 }), false],
    [{ kind: 'lead-excess-pos' }, pf(), false],
    [{ kind: 'lead-excess-hi' }, pf({ leadExcess: 0.5 }), true],
    [{ kind: 'lead-excess-hi' }, pf({ leadExcess: 0.49 }), false],
    [{ kind: 'lead-excess-hi' }, pf(), false],
    [{ kind: 'corr-hi' }, pf({ bestCorr: 0.6 }), true],
    [{ kind: 'corr-hi' }, pf({ bestCorr: 0.59 }), false],
    [{ kind: 'corr-hi' }, pf(), false],
  ];

  it('evaluates every literal on both sides of its threshold', () => {
    for (const [spec, pair, expected] of cases) {
      expect(literalHolds(spec, pair), dynamicsLiteralLabel(spec)).toBe(expected);
    }
    expect(literalHolds({ kind: 'x-lead-corr' }, h)).toBe(true);
  });

  it('lists the 18 pre-registered labels in grid order', () => {
    expect(dynamicsLiteralGrid().map((literal) => dynamicsLiteralLabel(literal))).toEqual([
      'x-anomalous',
      'x-quiet',
      'x-leads-onset',
      'x-leads-onset-2',
      'x-lags-onset',
      'co-onset',
      'x-peak-earlier',
      'x-peak-earlier-2',
      'x-peak-later',
      'x-peak-higher',
      'x-lead-corr',
      'x-lead-corr-hi',
      'x-trail-corr',
      'x-lag-pos',
      'x-lag-pos-2',
      'lead-excess-pos',
      'lead-excess-hi',
      'corr-hi',
    ]);
  });
});

describe('prepareDynamicsCases', () => {
  it('pairs every candidate signal with the head signal', () => {
    const cases = [readbackCase('d1', ['b'], ['a', 'b', 'c'])];
    const signals = new Map([
      [
        'd1',
        new Map(
          Object.entries({
            a: sig([]),
            b: sig(PATTERN),
            c: sig(PATTERN),
          }),
        ),
      ],
    ]);
    const prepared = prepareDynamicsCases(cases, signals);
    expect(prepared).toHaveLength(1);
    expect(prepared[0]?.datapack).toBe('d1');
    expect(prepared[0]?.headAccepted).toBe(false);
    expect(prepared[0]?.alternatives.map((a) => a.candidate.service)).toEqual(['b', 'c']);
    expect(prepared[0]?.alternatives[0]?.features.onsetX).toBe(2);
    expect(prepared[0]?.alternatives[0]?.features.onsetH).toBeNull();
  });

  it('refuses a missing case, head or candidate signal', () => {
    const cases = [readbackCase('d1', ['b'], ['a', 'b'])];
    expect(() => prepareDynamicsCases(cases, new Map())).toThrow(/missing signals for d1/);
    const noHead = new Map([['d1', new Map([['b', sig([])]])]]);
    expect(() => prepareDynamicsCases(cases, noHead)).toThrow(/missing signal for head a/);
    const noAlt = new Map([
      [
        'd1',
        new Map([
          ['a', sig([])],
          ['b', sig([])],
        ]),
      ],
    ]);
    expect(() => prepareDynamicsCases(cases, new Map([['d1', new Map([['a', sig([])]])]]))).toThrow(
      /missing signal for candidate b/,
    );
    expect(prepareDynamicsCases(cases, noAlt)).toHaveLength(1);
  });
});

describe('row arithmetic and the screen', () => {
  function prepared(): readonly PreparedDynamicsCase[] {
    const mk = (
      datapack: string,
      head: string,
      headAccepted: boolean,
      alternatives: readonly (readonly [string, PairFeatures, boolean])[],
    ): PreparedDynamicsCase => ({
      datapack,
      head: candidate(head, 0),
      headAccepted,
      accepted: new Set([
        headAccepted ? head : 'truth',
        ...alternatives.filter((a) => a[2]).map((a) => a[0]),
      ]),
      alternatives: alternatives.map(([service, features]) => ({
        candidate: candidate(service, 1),
        features,
      })),
    });
    return [
      mk('c1', 'h1', true, [
        ['a1', pf({ onsetX: 1, bestCorr: 0.9 }), true],
        ['a2', pf({ onsetX: null, bestCorr: 0.9 }), false],
      ]),
      mk('c2', 'h2', false, [
        ['b1', pf({ onsetX: 2, bestCorr: 0.1 }), true],
        ['b2', pf({ onsetX: null, bestCorr: 0.9 }), false],
      ]),
      mk('c3', 'h3', true, [['c1', pf({ onsetX: 3, bestCorr: 0.1 }), false]]),
    ];
  }

  it('counts admissions, ceilings, repairs and breaks as the switch definition states', () => {
    const row = singleRow(prepared(), { kind: 'x-anomalous' });
    expect(row.label).toBe('x-anomalous');
    expect(row.admitted).toBe(3);
    expect(row.admittedHits).toBe(2);
    expect(row.admittedMisses).toBe(1);
    expect(row.ceiling).toBe(2);
    expect(row.repairs).toBe(1);
    expect(row.breaks).toBe(1);
    expect(row.breakEvenPrecision).toBeCloseTo(2 / 3, 12);
    expect(row.ceilingPrecision).toBeCloseTo(2 / 3, 12);
    expect(row.ceilingNet).toBe(0);
  });

  it('reports null precisions for a literal that admits nothing', () => {
    const row = singleRow(prepared(), { kind: 'x-lag-pos-2' });
    expect(row.admitted).toBe(0);
    expect(row.breakEvenPrecision).toBeNull();
    expect(row.ceilingPrecision).toBeNull();
    expect(row.ceilingNet).toBe(0);
  });

  it('evaluates a conjunction on both literals', () => {
    const row = conjunctionRow(prepared(), { kind: 'x-anomalous' }, { kind: 'corr-hi' });
    expect(row.label).toBe('x-anomalous && corr-hi');
    expect(row.first).toBe('x-anomalous && corr-hi');
    expect(row.second).toBe('x-anomalous && corr-hi');
    expect(row.admitted).toBe(1);
    expect(row.admittedHits).toBe(1);
    expect(row.ceiling).toBe(1);
    expect(row.repairs).toBe(0);
    expect(row.breaks).toBe(0);
  });

  it('screens a small grid with every unordered pair', () => {
    const literals: readonly DynamicsLiteral[] = [
      { kind: 'x-anomalous' },
      { kind: 'corr-hi' },
      { kind: 'x-lag-pos-2' },
    ];
    const rows = dynamicsScreen(prepared(), literals);
    expect(rows.map((row) => row.label)).toEqual([
      'x-anomalous && corr-hi',
      'x-anomalous && x-lag-pos-2',
      'corr-hi && x-lag-pos-2',
    ]);
  });

  it('screens the default grid to 153 conjunctions', () => {
    const rows = dynamicsScreen(prepared());
    expect(rows).toHaveLength(153);
    expect(new Set(rows.map((row) => row.label)).size).toBe(153);
  });
});
