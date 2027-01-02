/**
 * Tests for the comparison-unit A/B's instrument.
 *
 * The properties are the ones that decide whether the three tables are measurements: the arms are built from one
 * suite name and differ only in the flags that name the axis, the configuration lines are compared token-wise and
 * every pair REFUSES a difference outside its own axis, and the tables are read from the dumps rather than from
 * the console. Every refusal is asserted with the failure it rules out named in the assertion.
 *
 * @module benchmarks/__tests__/containment-scale-ab.test
 */

import { describe, expect, it } from 'vitest';

import { configurationLine, type RunnableArm } from '../src/band-ab.js';
import {
  assertFieldsDiffer,
  formatScaleAbReport,
  runScaleAb,
  scaleAbArms,
} from '../src/containment-scale-ab.js';

/** A `signals:` line shaped as the runner prints it, with the two fields these arms move. */
function line(scale: string, excursions: string): string {
  return (
    `signals: stabilityWeight=0.007352 latWeight=0.561495 emissionWeight=0.5 ` +
    `containmentOrder=true failureContainment=true failureAttribution=shape ` +
    `containmentScale=${scale} containmentExcursions=${excursions}`
  );
}

/** One term-dump row whose head is `head`, with `api` as the only acceptable answer. */
function dumpRow(head: string, datapack = 'rcaeval-re1_re1ob_api_cpu_1'): string {
  return JSON.stringify({
    datapack,
    faultType: 'cpu',
    accepted: ['api'],
    candidates: [
      { id: head, score: 1, terms: [] },
      // The acceptable answer is always REACHABLE, whichever head the arm published: `arm-diff` excludes a case
      // one arm could not answer from the four-way split, so a fixture that dropped it would measure retrieval
      // rather than the ranking and report the loss as unreachable.
      { id: head === 'api' ? 'cart' : 'api', score: 0.5, terms: [] },
    ],
  });
}

describe('scaleAbArms', () => {
  it('builds three arms that differ in the flags naming the axis, and in no path', () => {
    const [noband, band, absolute] = scaleAbArms('re1');
    expect([noband.name, band.name, absolute.name]).toEqual(['noband', 'band', 'absolute']);

    // `noband` is the published configuration SPELLED BY OMISSION: either default can move and it stays the
    // control, because it names neither flag.
    expect(noband.args).not.toContain('--fault-free-band');
    expect(noband.args).not.toContain('--containment-scale');
    // `band` adds the band and keeps the shipped comparator.
    expect(band.args.join(' ')).toContain('--fault-free-band corpus');
    expect(band.args).not.toContain('--containment-scale');
    // `absolute` adds the comparator BESIDE the band: the comparator is inert where there is nothing to compare.
    expect(absolute.args.join(' ')).toContain('--fault-free-band corpus');
    expect(absolute.args.join(' ')).toContain('--containment-scale absolute');

    // The arms cannot overwrite each other's artifacts, and every path carries the suite the caller asked for.
    const stems = [noband, band, absolute].flatMap((arm) => [arm.terms, arm.census, arm.results]);
    expect(new Set(stems).size).toBe(stems.length);
    for (const arm of [noband, band, absolute]) {
      expect(arm.args[0]).toBe('--suite');
      expect(arm.args[1]).toBe('re1');
      expect(arm.terms).toContain('re1');
    }
  });
});

describe('assertFieldsDiffer', () => {
  it('accepts a pair that differs in exactly the field it is allowed to', () => {
    const differing = assertFieldsDiffer(
      line('band', 'measured(corpus)'),
      line('absolute', 'measured(corpus)'),
      ['containmentScale'],
    );
    expect(differing).toEqual([
      { left: 'containmentScale=band', right: 'containmentScale=absolute' },
    ]);
  });

  it('accepts a pair that differs in two fields when both are named', () => {
    // The no-band pair: the band AND the comparator move, and both are this experiment's subject.
    const differing = assertFieldsDiffer(
      line('band', 'absent'),
      line('absolute', 'measured(corpus)'),
      ['containmentScale', 'containmentExcursions'],
    );
    expect(differing.map((one) => one.left.split('=')[0])).toEqual([
      'containmentScale',
      'containmentExcursions',
    ]);
  });

  it('refuses a pair that differs in no field, which is one arm run twice', () => {
    expect(() =>
      assertFieldsDiffer(line('band', 'measured(corpus)'), line('band', 'measured(corpus)'), [
        'containmentScale',
      ]),
    ).toThrow(/differ in 0 fields/);
  });

  it('refuses a difference outside the pair’s axis, however many fields moved', () => {
    // A weight that moved between two arms makes the delta uninterpretable, and the table would still look like a
    // measurement of the comparator.
    const left = line('band', 'measured(corpus)').replace('latWeight=0.561495', 'latWeight=0.5');
    expect(() =>
      assertFieldsDiffer(left, line('absolute', 'measured(corpus)'), ['containmentScale']),
    ).toThrow(/differ in 2 fields/);
    expect(() =>
      assertFieldsDiffer(left, line('band', 'measured(corpus)'), ['containmentScale']),
    ).toThrow(/differ in latWeight, which is not this pair's axis/);
  });

  it('refuses two lines of different arity, which cannot be compared field by field', () => {
    expect(() =>
      assertFieldsDiffer(line('band', 'absent'), `${line('band', 'absent')} extra=1`, [
        'containmentScale',
      ]),
    ).toThrow(/are not one configuration apart/);
  });
});

describe('runScaleAb', () => {
  const arms = scaleAbArms('re1');

  /** A fake process: three transcripts and three dumps, one per arm. */
  function fixture(options: { readonly bendLine?: (text: string, name: string) => string } = {}) {
    const written = new Map<string, string>();
    const dumps = new Map<string, string>([
      [arms[0].terms, dumpRow('cart')],
      [arms[1].terms, dumpRow('api')],
      [arms[2].terms, dumpRow('cart')],
    ]);
    const transcripts = new Map<string, string>([
      [arms[0].name, `header\n${line('band', 'absent')}\n`],
      [arms[1].name, `header\n${line('band', 'measured(corpus)')}\n`],
      [arms[2].name, `header\n${line('absolute', 'measured(corpus)')}\n`],
    ]);
    return {
      written,
      dumps,
      input: {
        arms,
        run: (arm: RunnableArm) => {
          const text = transcripts.get(arm.name as string) ?? '';
          return options.bendLine === undefined ? text : options.bendLine(text, String(arm.name));
        },
        write: (path: string, text: string) => written.set(path, text),
        read: (path: string) => dumps.get(path) ?? '',
      },
    };
  }

  it('runs three arms, keeps three transcripts, and pairs them on their own axes', () => {
    const probe = fixture();
    const report = runScaleAb(probe.input);

    expect(probe.written.size).toBe(3);
    for (const arm of arms) expect(probe.written.has(arm.results)).toBe(true);
    expect(report.lines.noband).toBe(line('band', 'absent'));
    expect(report.lines.absolute).toBe(line('absolute', 'measured(corpus)'));
    expect(report.comparisons.map((one) => one.label)).toEqual([
      'band → no band',
      'absolute → band',
      'absolute → no band',
    ]);
    expect(report.comparisons.map((one) => one.fields.length)).toEqual([1, 1, 2]);
    // Three real tables, not three empty ones.
    for (const comparison of report.comparisons) expect(comparison.rows.length).toBeGreaterThan(0);
  });

  it('refuses a run whose transcript carries no configuration line rather than comparing two mysteries', () => {
    const probe = fixture({ bendLine: (text) => text.replace('signals:', 'signals (elided):') });
    expect(() => runScaleAb(probe.input)).toThrow(/no `signals:` line/);
  });

  it('refuses a band pair that drifted in a field outside the band', () => {
    // Only the BAND arm drifts, which is the failure this guard exists for: a weight that moved between the two
    // arms of a pair makes their delta uninterpretable, and the table would still look like a reading of the band.
    const probe = fixture({
      bendLine: (text, name) =>
        name === 'band' ? text.replace('latWeight=0.561495', 'latWeight=0.5') : text,
    });
    expect(() => runScaleAb(probe.input)).toThrow(
      /differ in 2 fields \(latWeight, containmentExcursions\)/,
    );
  });
});

describe('formatScaleAbReport', () => {
  it('prints the three configuration lines first, then one headed table per comparison', () => {
    const probe = {
      written: new Map<string, string>(),
      dumps: new Map<string, string>([
        [scaleAbArms('re1')[0].terms, dumpRow('cart')],
        [scaleAbArms('re1')[1].terms, dumpRow('cart')],
        [scaleAbArms('re1')[2].terms, dumpRow('api')],
      ]),
      input: {
        arms: scaleAbArms('re1'),
        run: (arm: RunnableArm) =>
          arm.name === 'noband'
            ? `x\n${line('band', 'absent')}\n`
            : arm.name === 'band'
              ? `x\n${line('band', 'measured(corpus)')}\n`
              : `x\n${line('absolute', 'measured(corpus)')}\n`,
        write: () => undefined,
        read: (path: string) => probe.dumps.get(path) ?? '',
      },
    };
    const text = formatScaleAbReport(runScaleAb(probe.input));
    const headingAt = text.indexOf('### band → no band');
    expect(headingAt).toBeGreaterThan(text.indexOf('noband:'));
    expect(text.indexOf('### absolute → band')).toBeGreaterThan(headingAt);
    expect(text.indexOf('### absolute → no band')).toBeGreaterThan(
      text.indexOf('### absolute → band'),
    );
    expect(text).toContain('absolute: signals:');
  });
});

describe('configurationLine', () => {
  it('finds the line the arms are compared on', () => {
    expect(configurationLine(`a\n${line('band', 'absent')}\n`)).toBe(line('band', 'absent'));
  });
});
