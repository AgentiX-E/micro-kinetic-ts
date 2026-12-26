import { describe, expect, it } from 'vitest';

import type { OpenRcaSeries } from '../src/openrca-model.js';
import {
  detectOnsetFromSeries,
  fallbackQueryMidpointMs,
  median,
  ONSET_SPIKE_WEIGHT,
  scoreChangeEvidence,
  scoreEntityAnomalies,
  scoreSustainedChanges,
  selectGlobalOnsetTimes,
  summarizeEntityAnomaly,
  type EntityAnomaly,
} from '../src/openrca-onset.js';

const MIN = 60_000;
/** Minute 47 of an hour, away from the clock-hour artifact band. */
const BASE = 3_600_000 * 1000 + 47 * MIN;

function makeSeries(
  values: readonly number[],
  startMs = BASE - 10 * MIN,
  label = 'cpu',
): OpenRcaSeries {
  return {
    label,
    timestamps: values.map((_, index) => startMs + index * MIN),
    values,
  };
}

const BASELINE = Array.from({ length: 21 }, () => 10);
const PULSE = BASELINE.map((value, index) => (index >= 12 && index <= 15 ? 30 : value));

describe('median', () => {
  it('returns the middle element for odd samples', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the two middle elements for even samples', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('scoreSustainedChanges', () => {
  it('detects the start of a sustained rectangular pulse', () => {
    const scores = scoreSustainedChanges([makeSeries(PULSE)], BASE, BASE + 6 * MIN);
    expect(scores.size).toBeGreaterThan(0);
    const peak = [...scores.entries()].sort((left, right) => right[1] - left[1])[0]!;
    expect(peak[0]).toBe(BASE + MIN);
    expect(peak[1]).toBeGreaterThan(0.5);
  });

  it('sums contributions from several series at the same bucket', () => {
    const single = scoreSustainedChanges([makeSeries(PULSE)], BASE, BASE + 6 * MIN);
    const double = scoreSustainedChanges(
      [makeSeries(PULSE, undefined, 'cpu'), makeSeries(PULSE, undefined, 'memory')],
      BASE,
      BASE + 6 * MIN,
    );
    expect(double.get(BASE + MIN)).toBeCloseTo(2 * single.get(BASE + MIN)!, 10);
  });

  it('ignores flat series and rounded sub-threshold jitter', () => {
    expect(scoreSustainedChanges([makeSeries(BASELINE)], BASE, BASE + 6 * MIN).size).toBe(0);
    const jitter = BASELINE.map((value, index) => (index >= 12 ? value + 0.1 : value));
    expect(scoreSustainedChanges([makeSeries(jitter)], BASE, BASE + 6 * MIN).size).toBe(0);
  });

  it('rejects a robustly significant but relatively tiny step', () => {
    const values = Array.from({ length: 21 }, (_, index) => (index >= 12 ? 105 : 100));
    // MAD is zero, so the 5% relative floor makes the scale 5.25 and z ~ 0.95, below threshold.
    expect(scoreSustainedChanges([makeSeries(values)], BASE, BASE + 6 * MIN).size).toBe(0);
  });

  it('handles a zero baseline with a non-zero excursion', () => {
    const values = BASELINE.map((_, index) => (index >= 12 && index <= 14 ? 5 : 0));
    const scores = scoreSustainedChanges([makeSeries(values)], BASE, BASE + 5 * MIN);
    expect(scores.get(BASE + MIN)).toBeGreaterThan(0);
  });

  it('suppresses candidates inside the clock-hour artifact band', () => {
    const hour = 3_600_000;
    const values = Array.from({ length: 21 }, (_, index) => (index >= 10 && index <= 12 ? 30 : 10));
    const series = makeSeries(values, hour - 10 * MIN);
    const start = hour;
    const end = hour + 4 * MIN;
    expect(scoreSustainedChanges([series], start, end).size).toBe(0);
    const unguarded = scoreSustainedChanges([series], start, end, { hourArtifactMinutes: 0 });
    expect(unguarded.get(hour)).toBeGreaterThan(0);
  });

  it('skips buckets outside the query window and respects custom options', () => {
    const scores = scoreSustainedChanges([makeSeries(PULSE)], BASE + 60 * MIN, BASE + 70 * MIN);
    expect(scores.size).toBe(0);
    const custom = scoreSustainedChanges([makeSeries(PULSE)], BASE, BASE + 6 * MIN, {
      preWindow: 3,
      postWindow: 2,
      zThreshold: 1,
      minRelativeChange: 0.01,
      relativeFloor: 0.01,
      contributionCap: 2,
      hourArtifactMinutes: 0,
    });
    expect(custom.size).toBeGreaterThan(0);
  });

  it('keeps scores that start at the query start and excludes earlier ones', () => {
    const scores = scoreSustainedChanges([makeSeries(PULSE)], BASE + 2 * MIN, BASE + 6 * MIN);
    expect(scores.has(BASE + 2 * MIN)).toBe(true);
    expect([...scores.keys()].every((timestamp) => timestamp >= BASE + 2 * MIN)).toBe(true);
  });

  it('scales windows to a coarse series cadence when adaptiveWindows is enabled', () => {
    const start = BASE - 6 * MIN;
    const values = [10, 10, 10, 10, 30, 30, 30, 30];
    const series: OpenRcaSeries = {
      label: 'cpu',
      values,
      timestamps: values.map((_, index) => start + index * 2 * MIN),
    };
    expect(scoreSustainedChanges([series], BASE, BASE + 8 * MIN).size).toBe(0);
    const adaptive = scoreSustainedChanges([series], BASE, BASE + 8 * MIN, {
      adaptiveWindows: true,
    });
    expect(adaptive.get(BASE + 2 * MIN)).toBeGreaterThan(0);
  });

  it('defaults the adaptive spacing when a series has no positive interval', () => {
    const single: OpenRcaSeries = { label: 'cpu', timestamps: [BASE], values: [10] };
    expect(
      scoreSustainedChanges([single], BASE, BASE + 6 * MIN, { adaptiveWindows: true }).size,
    ).toBe(0);
    const repeated: OpenRcaSeries = {
      label: 'cpu',
      timestamps: [BASE, BASE, BASE + 2 * MIN, BASE + 4 * MIN, BASE + 6 * MIN, BASE + 8 * MIN],
      values: [10, 10, 10, 30, 30, 30],
    };
    expect(
      scoreSustainedChanges([repeated], BASE, BASE + 8 * MIN, { adaptiveWindows: true }).size,
    ).toBeGreaterThan(0);
  });

  it('rejects a high-z step whose relative change is below the threshold', () => {
    const values = Array.from({ length: 21 }, (_, index) => (index >= 12 ? 101 : 100));
    expect(
      scoreSustainedChanges([makeSeries(values)], BASE, BASE + 6 * MIN, {
        relativeFloor: 0.001,
      }).size,
    ).toBe(0);
  });

  it('requires every post sample to clear the consistency fraction of the step', () => {
    const unguarded = scoreSustainedChanges([makeSeries(PULSE)], BASE, BASE + 6 * MIN);
    expect(unguarded.has(BASE + MIN)).toBe(true);
    const guarded = scoreSustainedChanges([makeSeries(PULSE)], BASE, BASE + 6 * MIN, {
      minPostConsistency: 0.1,
    });
    expect(guarded.has(BASE + MIN)).toBe(false);
    expect(guarded.get(BASE + 2 * MIN)).toBeGreaterThan(0);

    const down = BASELINE.map((value, index) => (index >= 12 && index <= 15 ? 0 : 30));
    const downGuarded = scoreSustainedChanges([makeSeries(down)], BASE, BASE + 6 * MIN, {
      minPostConsistency: 0.1,
    });
    expect(downGuarded.get(BASE + 2 * MIN)).toBeGreaterThan(0);

    const mixed = BASELINE.map((value, index) =>
      index >= 12 && index <= 14 ? 30 : index === 15 ? 10 : value,
    );
    const mixedUnguarded = scoreSustainedChanges([makeSeries(mixed)], BASE, BASE + 6 * MIN);
    expect(mixedUnguarded.has(BASE + MIN)).toBe(true);
    const mixedGuarded = scoreSustainedChanges([makeSeries(mixed)], BASE, BASE + 6 * MIN, {
      minPostConsistency: 0.1,
    });
    expect(mixedGuarded.has(BASE + MIN)).toBe(false);
    expect(mixedGuarded.size).toBeLessThan(mixedUnguarded.size);
  });
});

describe('summarizeEntityAnomaly and scoreEntityAnomalies', () => {
  it('reports the earliest bucket holding the peak score', () => {
    const anomaly = summarizeEntityAnomaly(
      'A',
      new Map([
        [3, 0],
        [2, 4],
        [1, 4],
      ]),
    );
    expect(anomaly).toMatchObject({ entity: 'A', peak: 4, peakTimeMs: 1 });
  });

  it('reports a null peak time when no bucket is positive', () => {
    const anomaly = summarizeEntityAnomaly('B', new Map([[1, 0]]));
    expect(anomaly).toMatchObject({ entity: 'B', peak: 0, peakTimeMs: null });
  });

  it('scores all entities and keeps an empty map for series-free entities', () => {
    const anomalies = scoreEntityAnomalies({ A: [makeSeries(PULSE)], B: [] }, BASE, BASE + 6 * MIN);
    expect(anomalies.map((entry) => entry.entity)).toEqual(['A', 'B']);
    expect(anomalies[0]!.peakTimeMs).toBe(BASE + MIN);
    expect(anomalies[1]!.peak).toBe(0);
  });
});

describe('detectOnsetFromSeries', () => {
  it('returns the sustained change peak and null without evidence', () => {
    expect(detectOnsetFromSeries([makeSeries(PULSE)], BASE, BASE + 6 * MIN)).toBe(BASE + MIN);
    expect(detectOnsetFromSeries([makeSeries(BASELINE)], BASE, BASE + 6 * MIN)).toBeNull();
    expect(detectOnsetFromSeries([], BASE, BASE + 6 * MIN)).toBeNull();
  });
});

describe('selectGlobalOnsetTimes', () => {
  const entity = (
    name: string,
    peak: number,
    entries: readonly (readonly [number, number])[],
  ): EntityAnomaly => ({
    entity: name,
    peak,
    peakTimeMs: peak > 0 ? entries[0]![0] : null,
    scores: new Map(entries),
  });

  it('returns an empty list when no onset is requested', () => {
    expect(selectGlobalOnsetTimes([entity('A', 5, [[10, 5]])], 0)).toEqual([]);
  });

  it('picks the strongest bucket per timestamp across entities', () => {
    const anomalies = [
      entity('zero', 0, [[10, 99]]),
      entity('A', 5, [
        [0, 0],
        [100, 3],
        [200, 5],
      ]),
      entity('B', 8, [
        [100, 7],
        [200, 4],
        [400, 6],
      ]),
    ];
    const times = selectGlobalOnsetTimes(anomalies, 2, 50);
    // 100 wins with 7 over 3; 200 is within 50 ms of 100 and skipped; 400 is separated.
    expect(times).toEqual([100, 400]);
  });

  it('keeps peaks separated in the first pass and fills leftovers in score order', () => {
    const anomalies = [
      entity('A', 10, [
        [1000, 10],
        [1001, 9],
        [5000, 4],
        [9000, 2],
      ]),
    ];
    expect(selectGlobalOnsetTimes(anomalies, 3, 2000)).toEqual([1000, 5000, 9000]);
    expect(selectGlobalOnsetTimes(anomalies, 4, 2000)).toEqual([1000, 1001, 5000, 9000]);
  });

  it('breaks equal scores by timestamp and handles no positive candidates', () => {
    expect(
      selectGlobalOnsetTimes(
        [
          entity('A', 3, [
            [20, 3],
            [10, 3],
          ]),
        ],
        1,
        0,
      ),
    ).toEqual([10]);
    expect(selectGlobalOnsetTimes([entity('A', 0, [])], 1)).toEqual([]);
    expect(selectGlobalOnsetTimes([entity('A', 5, [[10, 0]])], 1)).toEqual([]);
  });
});

describe('includeLabel gate', () => {
  it('excludes filtered labels from sustained-change scores while keeping others', () => {
    const series = [
      makeSeries(PULSE, BASE - 10 * MIN, 'kept'),
      makeSeries(PULSE, BASE - 10 * MIN, 'ignored'),
    ];
    const all = scoreSustainedChanges(series, BASE, BASE + 12 * MIN);
    const filtered = scoreSustainedChanges(series, BASE, BASE + 12 * MIN, {
      includeLabel: (label) => label !== 'ignored',
    });
    const onlyKept = scoreSustainedChanges([series[0]!], BASE, BASE + 12 * MIN);
    expect(filtered.size).toBeGreaterThan(0);
    expect([...filtered.entries()]).toEqual([...onlyKept.entries()]);
    for (const [timestamp, score] of filtered) {
      expect(score).toBeLessThan(all.get(timestamp)!);
    }
  });

  it('drops every series when the gate rejects all labels', () => {
    const scores = scoreSustainedChanges([makeSeries(PULSE)], BASE, BASE + 12 * MIN, {
      includeLabel: () => false,
    });
    expect(scores.size).toBe(0);
  });
});

describe('fallbackQueryMidpointMs', () => {
  it('rounds the midpoint down to a whole second', () => {
    expect(fallbackQueryMidpointMs(1_000_000, 1_030_000)).toBe(1_015_000);
    expect(fallbackQueryMidpointMs(1_000_500, 1_001_499)).toBe(1_000_000);
  });
});

describe('scoreChangeEvidence impulse blend', () => {
  it('exposes a zero default weight and matches sustained scores when unused', () => {
    expect(ONSET_SPIKE_WEIGHT).toBe(0);
    const sustained = scoreSustainedChanges([makeSeries(PULSE)], BASE, BASE + 6 * MIN);
    expect(scoreChangeEvidence([makeSeries(PULSE)], BASE, BASE + 6 * MIN)).toEqual(sustained);
    expect(
      scoreChangeEvidence([makeSeries(PULSE)], BASE, BASE + 6 * MIN, { spikeWeight: 0 }),
    ).toEqual(sustained);
  });

  it('adds a one-sample impulse that the sustained median misses', () => {
    const values = BASELINE.map((value, index) => (index === 12 ? 30 : value));
    expect(scoreSustainedChanges([makeSeries(values)], BASE, BASE + 6 * MIN).size).toBe(0);
    const blended = scoreChangeEvidence([makeSeries(values)], BASE, BASE + 6 * MIN, {
      spikeWeight: 0.5,
    });
    expect(blended.get(BASE + 2 * MIN)).toBeGreaterThan(0);
    const single = scoreChangeEvidence([makeSeries(values)], BASE, BASE + 6 * MIN, {
      spikeWeight: 1,
    });
    expect(single.get(BASE + 2 * MIN)).toBeCloseTo(2 * blended.get(BASE + 2 * MIN)!, 10);
  });

  it('handles downward and zero-baseline impulses', () => {
    const down = BASELINE.map((value, index) => (index === 12 ? 1 : value));
    const downScores = scoreChangeEvidence([makeSeries(down)], BASE, BASE + 6 * MIN, {
      spikeWeight: 1,
    });
    expect(downScores.get(BASE + 2 * MIN)).toBeGreaterThan(0);
    const zeroBase = BASELINE.map((_, index) => (index === 12 ? 5 : 0));
    const zeroScores = scoreChangeEvidence([makeSeries(zeroBase)], BASE, BASE + 6 * MIN, {
      spikeWeight: 1,
    });
    expect(zeroScores.get(BASE + 2 * MIN)).toBeGreaterThan(0);
  });

  it('applies the label gate, window bounds, relative floor, and hour artifact filter', () => {
    const spike = BASELINE.map((value, index) => (index === 12 ? 30 : value));
    expect(
      scoreChangeEvidence([makeSeries(spike)], BASE, BASE + 6 * MIN, {
        spikeWeight: 1,
        includeLabel: () => false,
      }).size,
    ).toBe(0);
    expect(
      scoreChangeEvidence([makeSeries(spike)], BASE + 60 * MIN, BASE + 70 * MIN, {
        spikeWeight: 1,
      }).size,
    ).toBe(0);
    const tiny = Array.from({ length: 21 }, (_, index) => (index === 12 ? 105 : 100));
    expect(
      scoreChangeEvidence([makeSeries(tiny)], BASE, BASE + 6 * MIN, { spikeWeight: 1 }).size,
    ).toBe(0);
    // The spike sits one bucket past the query end, so the impulse timestamp is out of range.
    expect(
      scoreChangeEvidence([makeSeries(spike)], BASE, BASE + MIN, { spikeWeight: 1 }).size,
    ).toBe(0);
    // With a tiny relative floor, a sharp but small relative jump clears z and fails the ratio.
    const around = Array.from({ length: 21 }, () => 100);
    around[5] = 100.2;
    around[6] = 100.3;
    around[7] = 100.1;
    around[8] = 100.2;
    around[10] = 110;
    const smallRelative = scoreChangeEvidence([makeSeries(around)], BASE, BASE + 2 * MIN, {
      spikeWeight: 1,
      relativeFloor: 0.001,
    });
    expect(smallRelative.size).toBe(0);
    // Flat series has zero peak deviation and never opens the impulse channel.
    expect(
      scoreChangeEvidence([makeSeries(BASELINE)], BASE, BASE + 6 * MIN, { spikeWeight: 1 }).size,
    ).toBe(0);
    const hour = 3_600_000;
    const values = Array.from({ length: 21 }, (_, index) => (index === 10 ? 30 : 10));
    const series = makeSeries(values, hour - 10 * MIN);
    expect(scoreChangeEvidence([series], hour, hour + 4 * MIN, { spikeWeight: 1 }).size).toBe(0);
    expect(
      scoreChangeEvidence([series], hour, hour + 4 * MIN, {
        spikeWeight: 1,
        hourArtifactMinutes: 0,
      }).get(hour),
    ).toBeGreaterThan(0);
  });

  it('attributes an impulse to the bucket where the post window peaks', () => {
    const values = BASELINE.map((value, index) => (index >= 12 && index <= 14 ? 30 : value));
    const scores = scoreChangeEvidence([makeSeries(values)], BASE, BASE + 6 * MIN, {
      spikeWeight: 1,
    });
    expect(scores.get(BASE + 2 * MIN)).toBeGreaterThan(scores.get(BASE) ?? 0);
  });
});
