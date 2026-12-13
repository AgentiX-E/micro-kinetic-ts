/**
 * Tests for the per-cell fault-free band.
 *
 * The properties under test are the ones the experiment rests on, and each is asserted against a fixture
 * where the two readings DIFFER — a band estimated per cell rather than per system, a window that ends at
 * the anchor rather than at the end of the file, and a refusal rather than an empty map:
 *
 * 1. two cells that share a service name get two bands, each centred on its own cell's level;
 * 2. a case whose post-injection segment explodes does not move the centre, which is what "fault-free"
 *    means and the one property that would make the experiment a leak if it failed;
 * 3. a case without an anchor is counted as unusable rather than silently dropped, and a cell whose whole
 *    population is unusable is REFUSED (an empty profile is not a small one: the pass would run against it
 *    and publish the control's order under a line saying it was measured);
 * 4. the loader is called once per directory, in order, so the pass streams instead of holding a cell;
 * 5. the mode reaches the artifact's configuration line, in all three of its states.
 *
 * @module benchmarks/__tests__/cell-band.test
 */

import { describe, expect, it } from 'vitest';

import type { MetricMap, TimeSeries } from '../../packages/core/src/index.js';
import {
  BAND_MODES,
  buildCellBands,
  formatBandCoverage,
  isBandMode,
  type BandSource,
} from '../src/cell-band.js';
import { parseRCAEvalArgs } from '../src/rcaeval-cli.js';
import { formatSignalLine } from '../src/rcaeval-engine-options.js';

/** An arbitrary but fixed clock, so no assertion depends on when it runs. */
const T0 = 1_700_000_000_000;

/** Six pre-injection samples followed by six post ones — the anchor sits between them. */
const ANCHOR = T0 + 6_000;

/**
 * One channel, sampled once per second.
 *
 * @param label - The metric name.
 * @param values - The samples, in order.
 * @param startMs - The first sample's timestamp.
 * @returns A series shaped exactly as the loader builds them.
 */
function channel(label: string, values: readonly number[], startMs = T0): TimeSeries {
  return {
    label,
    timestamps: values.map((_, index) => startMs + index * 1000),
    values: Float64Array.from(values),
    unit: 'ms',
  };
}

/**
 * A case contributing one `latency-90` channel per service.
 *
 * @param levels - Service name → the level the series holds for all twelve samples.
 * @param injectTimeMs - The anchor; the default is the fixture's own midpoint.
 * @param postScale - Multiplier applied to the post-anchor samples, so a test can make the fault enormous.
 * @returns What the loader's `loadMetricSnapshot` answers.
 */
function caseOf(
  levels: Readonly<Record<string, number>>,
  injectTimeMs: number = ANCHOR,
  postScale = 1,
): BandSource {
  const metrics: MetricMap = new Map(
    Object.entries(levels).map(([service, level]) => {
      const values = Array.from({ length: 12 }, (_, index) =>
        index < 6 ? level : level * postScale,
      );
      return [service, [channel('latency-90', values)]];
    }),
  );
  return { metrics, injectTimeMs };
}

/**
 * A loader over a fixed set of directories, recording the order it was asked for them.
 *
 * @param entries - Directory → the case it holds.
 * @returns The loader and the call log it fills.
 */
function loaderOf(entries: ReadonlyMap<string, BandSource>): {
  load: (dir: string) => BandSource;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    load: (dir: string): BandSource => {
      calls.push(dir);
      const found = entries.get(dir);
      if (found === undefined) throw new Error(`unexpected directory ${dir}`);
      return found;
    },
  };
}

/** The centre of one service's one channel, or a failure naming what was asked for. */
function centreOf(
  bands: ReturnType<typeof buildCellBands>,
  cell: string,
  service: string,
  label = 'latency-90',
): number {
  const band = bands.get(cell);
  expect(band, `cell ${cell}`).toBeDefined();
  const channelReading = band!.profile.get(service)?.get(label);
  expect(channelReading, `${cell}/${service}/${label}`).toBeDefined();
  return channelReading!.centre;
}

describe('buildCellBands — one band per cell, estimated from that cell', () => {
  it('separates two cells that share a service name, each centred on its own level', () => {
    // The failure this rules out is the obvious shortcut: one profile per SERVICE, pooled over suites,
    // which would average a 100 ms deployment with a 1 000 ms one and call the result the band of both.
    const { load } = loaderOf(
      new Map([
        ['a1', caseOf({ api: 100 })],
        ['a2', caseOf({ api: 100 })],
        ['a3', caseOf({ api: 100 })],
        ['b1', caseOf({ api: 1000 })],
        ['b2', caseOf({ api: 1000 })],
        ['b3', caseOf({ api: 1000 })],
      ]),
    );
    const bands = buildCellBands(
      new Map([
        ['Shop:RE1', ['a1', 'a2', 'a3']],
        ['Shop:RE2', ['b1', 'b2', 'b3']],
      ]),
      load,
    );

    expect(centreOf(bands, 'Shop:RE1', 'api')).toBeCloseTo(100, 6);
    expect(centreOf(bands, 'Shop:RE2', 'api')).toBeCloseTo(1000, 6);
    expect(bands.get('Shop:RE1')!.profile).not.toBe(bands.get('Shop:RE2')!.profile);
  });

  it('reads only the pre-injection segment, so a huge fault cannot move the centre', () => {
    // If this failed, the band would be fitted on the fault it is used to detect, and every gain the
    // experiment reports would be a leak. The fixture's post segment is a hundred times its pre level.
    const calm = loaderOf(
      new Map([
        ['c1', caseOf({ api: 50 })],
        ['c2', caseOf({ api: 50 })],
        ['c3', caseOf({ api: 50 })],
      ]),
    );
    const loud = loaderOf(
      new Map([
        ['c1', caseOf({ api: 50 }, ANCHOR, 100)],
        ['c2', caseOf({ api: 50 }, ANCHOR, 100)],
        ['c3', caseOf({ api: 50 }, ANCHOR, 100)],
      ]),
    );
    const cells = new Map([['Shop:RE3', ['c1', 'c2', 'c3']]]);
    const calmBand = buildCellBands(cells, calm.load);
    const loudBand = buildCellBands(cells, loud.load);

    expect(centreOf(calmBand, 'Shop:RE3', 'api')).toBeCloseTo(50, 6);
    expect(centreOf(loudBand, 'Shop:RE3', 'api')).toBeCloseTo(50, 6);
  });

  it('counts an anchorless case as unusable instead of dropping it silently', () => {
    const { load } = loaderOf(
      new Map([
        ['d1', caseOf({ api: 10 })],
        ['d2', caseOf({ api: 10 })],
        ['d3', caseOf({ api: 10 })],
        ['d4', caseOf({ api: 10 }, 0)],
      ]),
    );
    const bands = buildCellBands(new Map([['Shop:RE1', ['d1', 'd2', 'd3', 'd4']]]), load);
    const coverage = bands.get('Shop:RE1')!.coverage;

    expect(coverage).toMatchObject({
      cell: 'Shop:RE1',
      cases: 4,
      anchored: 3,
      services: 1,
      channels: 1,
    });
    // The profile's own count agrees: three windows, because the anchorless case had no split to take.
    expect(bands.get('Shop:RE1')!.profile.get('api')!.get('latency-90')!.windows).toBe(3);
  });

  it('calls the loader once per directory, in the cell order it was given', () => {
    const { load, calls } = loaderOf(
      new Map([
        ['e1', caseOf({ api: 1 })],
        ['e2', caseOf({ api: 1 })],
        ['e3', caseOf({ api: 1 })],
      ]),
    );
    buildCellBands(new Map([['Shop:RE1', ['e3', 'e1', 'e2']]]), load);
    expect(calls).toEqual(['e3', 'e1', 'e2']);
  });

  it('reports the band resolution from its WIDEST channel, not the last one it walked', () => {
    // Two channels on one cell with different window counts, inserted widest-first: a `max` written as
    // "assign every time" would report the channel that happened to be walked last, and coverage is the
    // number a reader uses to judge how much evidence a band rests on.
    const both = (labels: readonly string[], level: number): BandSource => ({
      metrics: new Map([
        [
          'api',
          labels.map((label) =>
            channel(label, [
              level,
              level,
              level,
              level,
              level,
              level,
              level,
              level,
              level,
              level,
              level,
              level,
            ]),
          ),
        ],
      ]),
      injectTimeMs: ANCHOR,
    });
    const { load } = loaderOf(
      new Map([
        ['i1', both(['rtt', 'calls'], 1)],
        ['i2', both(['rtt', 'calls'], 1)],
        ['i3', both(['rtt', 'calls'], 1)],
        ['i4', both(['rtt'], 1)],
      ]),
    );
    const bands = buildCellBands(new Map([['Shop:RE1', ['i1', 'i2', 'i3', 'i4']]]), load);
    const coverage = bands.get('Shop:RE1')!.coverage;

    expect(coverage.channels).toBe(2);
    expect(coverage.resolution).toBe(4);
  });
});

describe('buildCellBands — the refusals', () => {
  it('refuses a band for no cell at all', () => {
    expect(() => buildCellBands(new Map(), () => caseOf({ api: 1 }))).toThrow(/no cell/);
  });

  it('refuses a cell that names no case directory', () => {
    expect(() => buildCellBands(new Map([['Shop:RE1', []]]), () => caseOf({ api: 1 }))).toThrow(
      /Shop:RE1 names no case/,
    );
  });

  it('refuses a cell whose whole population is anchorless, naming the cell and the counts', () => {
    const { load } = loaderOf(
      new Map([
        ['f1', caseOf({ api: 1 }, 0)],
        ['f2', caseOf({ api: 1 }, 0)],
      ]),
    );
    // An empty profile is not a small one: `latencyExcursions` answers an empty map and the pass then
    // returns the fused order unchanged, so this run would publish the control's cells under a line that
    // says `measured(corpus)`.
    expect(() => buildCellBands(new Map([['Shop:RE1', ['f1', 'f2']]]), load)).toThrow(
      /cell Shop:RE1 published no channel from 2 cases \(0 anchored\)/,
    );
  });

  it('refuses a cell whose pre-segments are all below the sample floor', () => {
    // Three anchored cases, but each carries two pre samples where the floor is five — so the refusal is
    // about the SEGMENT, not the anchor, and the message still reports the anchors as usable.
    const short: BandSource = {
      metrics: new Map([
        ['api', [channel('latency-90', [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], T0)]],
      ]),
      injectTimeMs: T0 + 2_000,
    };
    const { load } = loaderOf(
      new Map([
        ['g1', short],
        ['g2', short],
        ['g3', short],
      ]),
    );
    expect(() => buildCellBands(new Map([['Shop:RE1', ['g1', 'g2', 'g3']]]), load)).toThrow(
      /\(3 anchored\)/,
    );
  });
});

describe('formatBandCoverage', () => {
  it('prints one row per cell and nothing at all for no bands', () => {
    const { load } = loaderOf(
      new Map([
        ['h1', caseOf({ api: 1 })],
        ['h2', caseOf({ api: 1 })],
        ['h3', caseOf({ api: 1 })],
      ]),
    );
    const bands = buildCellBands(new Map([['Shop:RE1', ['h1', 'h2', 'h3']]]), load);
    const line = formatBandCoverage(bands);

    expect(line).toBe('Fault-free band (per cell): Shop:RE1 3c/3a 1svc/1ch/3w');
    expect(formatBandCoverage(new Map())).toBe('');
  });
});

describe('the band mode', () => {
  it('accepts exactly its two words', () => {
    expect(BAND_MODES).toEqual(['off', 'corpus']);
    expect(isBandMode('corpus')).toBe(true);
    expect(isBandMode('off')).toBe(true);
    // A path is what the dispatch surface refuses, and this vocabulary is the reason it can: the word
    // cannot name a file, so it cannot name a stale one.
    expect(isBandMode('/tmp/fault-free-profile.json')).toBe(false);
  });

  it('refuses an unknown mode at the parser rather than defaulting to off', () => {
    expect(() => parseRCAEvalArgs(['--fault-free-band', 'cells'])).toThrow(
      /--fault-free-band must be one of off, corpus, got cells/,
    );
    expect(parseRCAEvalArgs([]).faultFreeBand).toBe('off');
    expect(parseRCAEvalArgs(['--fault-free-band', 'corpus']).faultFreeBand).toBe('corpus');
  });

  it('reaches the configuration line in all three of its states', () => {
    // The line is the only place an artifact says whether the containment pass could speak. `measured` used
    // to mean "a file was named"; it now names the SOURCE, because a corpus band is one no file describes.
    expect(formatSignalLine(parseRCAEvalArgs([]))).toContain('containmentExcursions=absent');
    expect(formatSignalLine(parseRCAEvalArgs(['--fault-free-band', 'corpus']))).toContain(
      'containmentExcursions=measured(corpus)',
    );
    expect(
      formatSignalLine(parseRCAEvalArgs(['--fault-free-profile', '/tmp/band.json'])),
    ).toContain('containmentExcursions=measured(file)');
  });
});
