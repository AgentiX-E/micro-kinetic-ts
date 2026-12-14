/**
 * Tests for the source-screen A/B's instrument.
 *
 * The properties that decide whether the four tables are measurements: the arms are built from one suite name and
 * differ only in the flags naming the axis, every pair REFUSES a difference outside its own axis, the control
 * table is read from the dumps rather than from the console, and the arm set is four because the screen composes
 * with the unit rather than replacing it.
 *
 * @module benchmarks/__tests__/containment-source-ab.test
 */

import { describe, expect, it } from 'vitest';

import { configurationLine, type RunnableArm } from '../src/band-ab.js';
import { formatSourceAbReport, runSourceAb, sourceAbArms } from '../src/containment-source-ab.js';

/** A `signals:` line shaped as the runner prints it, with the three fields these arms move. */
function line(scale: string, screen: string, excursions: string): string {
  return (
    `signals: stabilityWeight=0.007352 latWeight=0.561495 emissionWeight=0.5 ` +
    `containmentOrder=true failureContainment=true failureAttribution=shape ` +
    `containmentScale=${scale} containmentSourceScreen=${screen} containmentExcursions=${excursions}`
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
      { id: head === 'api' ? 'cart' : 'api', score: 0.5, terms: [] },
    ],
  });
}

describe('sourceAbArms', () => {
  it('builds four arms that differ in the flags naming the axis, and in no path', () => {
    const [noband, band, screen, absolute] = sourceAbArms('re1');
    expect([noband.name, band.name, screen.name, absolute.name]).toEqual([
      'noband',
      'band',
      'screen',
      'absolute',
    ]);

    // `noband` is the published configuration SPELLED BY OMISSION: either default can move and it stays the
    // control, because it names neither flag.
    expect(noband.args).not.toContain('--fault-free-band');
    expect(noband.args).not.toContain('--containment-source-screen');
    // `band` adds the band and keeps the shipped reading, which is the control the screen is priced against.
    expect(band.args.join(' ')).toContain('--fault-free-band corpus');
    expect(band.args).not.toContain('--containment-source-screen');
    // `screen` adds the screen BESIDE the band, and the comparator is untouched.
    expect(screen.args.join(' ')).toContain('--fault-free-band corpus');
    expect(screen.args.join(' ')).toContain('--containment-source-screen callee');
    expect(screen.args).not.toContain('--containment-scale');
    // `absolute` composes the two corrections: the unit AND the screen. It is the arm that could ship, so it is
    // measured rather than inferred from the two single-axis tables.
    expect(absolute.args.join(' ')).toContain('--containment-scale absolute');
    expect(absolute.args.join(' ')).toContain('--containment-source-screen callee');

    // The arms cannot overwrite each other's artifacts, and every path carries the suite the caller asked for.
    const stems = [noband, band, screen, absolute].flatMap((arm) => [
      arm.terms,
      arm.census,
      arm.results,
      arm.pairs,
    ]);
    expect(new Set(stems).size).toBe(stems.length);
    for (const arm of [noband, band, screen, absolute]) {
      expect(arm.args[0]).toBe('--suite');
      expect(arm.args[1]).toBe('re1');
      expect(arm.terms).toContain('re1');
      // The pair census rides on every arm, because a silent screen has two causes and only this file separates
      // them.
      expect(arm.args.join(' ')).toContain('--containment-pairs');
      expect(arm.pairs).toContain('re1');
    }
  });

  it('keeps the suite the caller asked for on every arm, so a second suite cannot be read as re1', () => {
    const arms = sourceAbArms('re2');
    for (const arm of arms) {
      expect(arm.args.slice(0, 2)).toEqual(['--suite', 're2']);
      expect(arm.terms).toContain('re2');
      expect(arm.census).toContain('re2');
      expect(arm.results).toContain('re2');
    }
  });
});

describe('runSourceAb', () => {
  const arms = sourceAbArms('re1');

  /** A fake process: four transcripts and four dumps, one per arm. */
  function fixture(options: { readonly bendLine?: (text: string, name: string) => string } = {}) {
    const written = new Map<string, string>();
    const dumps = new Map<string, string>([
      [arms[0].terms, dumpRow('cart')],
      [arms[1].terms, dumpRow('cart')],
      [arms[2].terms, dumpRow('api')],
      [arms[3].terms, dumpRow('api')],
    ]);
    const transcripts = new Map<string, string>([
      [arms[0].name, `header\n${line('band', 'off', 'absent')}\n`],
      [arms[1].name, `header\n${line('band', 'off', 'measured(corpus)')}\n`],
      [arms[2].name, `header\n${line('band', 'callee', 'measured(corpus)')}\n`],
      [arms[3].name, `header\n${line('absolute', 'callee', 'measured(corpus)')}\n`],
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

  it('runs four arms, keeps four transcripts, and pairs them on their own axes', () => {
    const probe = fixture();
    const report = runSourceAb(probe.input);

    expect(probe.written.size).toBe(4);
    for (const arm of arms) expect(probe.written.has(arm.results)).toBe(true);
    expect(report.lines.noband).toBe(line('band', 'off', 'absent'));
    expect(report.lines.screen).toBe(line('band', 'callee', 'measured(corpus)'));
    expect(report.lines.absolute).toBe(line('absolute', 'callee', 'measured(corpus)'));
    expect(report.comparisons.map((one) => one.label)).toEqual([
      'band → no band',
      'screen → band',
      'absolute → band + screen',
      'absolute → no band',
    ]);
    expect(report.comparisons.map((one) => one.fields)).toEqual([
      ['containmentExcursions'],
      ['containmentSourceScreen'],
      ['containmentScale'],
      ['containmentExcursions', 'containmentScale', 'containmentSourceScreen'],
    ]);
    // Four real tables, not four empty ones.
    for (const comparison of report.comparisons) expect(comparison.rows.length).toBeGreaterThan(0);
  });

  it('prices the screen on the axis it moves, and refuses a pair that drifted elsewhere', () => {
    // The band arm drifts in a weight, which is the failure this guard exists for: the screen/carrier delta would
    // otherwise be read as a measurement of the screen.
    const probe = fixture({
      bendLine: (text, name) =>
        name === 'band' ? text.replace('latWeight=0.561495', 'latWeight=0.5') : text,
    });
    expect(() => runSourceAb(probe.input)).toThrow(
      /differ in 2 fields \(latWeight, containmentExcursions\)/,
    );
  });

  it('refuses a screen arm that also moved the unit, which is a different experiment', () => {
    const probe = fixture({
      bendLine: (text, name) =>
        name === 'screen'
          ? text.replace('containmentScale=band', 'containmentScale=absolute')
          : text,
    });
    expect(() => runSourceAb(probe.input)).toThrow(
      /differ in 2 fields \(containmentScale, containmentSourceScreen\)/,
    );
  });

  it('refuses a run whose transcript carries no configuration line rather than comparing two mysteries', () => {
    const probe = fixture({ bendLine: (text) => text.replace('signals:', 'signals (elided):') });
    expect(() => runSourceAb(probe.input)).toThrow(/no `signals:` line/);
  });

  it('reads each arm’s pair census from its own file, so the price of the screen is in the transcript', () => {
    // The fixture's `read` answers `''` for the pairs paths, which is the state an arm that recorded nothing leaves:
    // four censuses of nought cases rather than a crash. The census below is a real one on the arm that refused.
    const probe = fixture();
    probe.dumps.set(
      arms[2].pairs,
      [
        JSON.stringify({
          datapack: 'rcaeval-re1_re1ob_api_cpu_1',
          scale: 'band',
          screen: 'callee',
          pairs: [
            {
              upper: 'api',
              lower: 'cart',
              decision: 'carrier-callee',
              upperExcursion: 0,
              lowerExcursion: 2,
              lowerOwn: 0,
            },
          ],
        }),
      ].join('\n'),
    );
    const report = runSourceAb(probe.input);
    expect(report.censuses.screen.pairs).toBe(1);
    expect(report.censuses.screen.byDecision['carrier-callee']).toBe(1);
    expect(report.censuses.screen.quietInversions).toBe(0);
    // The control examined nothing, which the divergence reports as a corpus mismatch rather than as agreement.
    expect(report.divergence.screen.onlyInScreen).toBe(1);
    expect(report.divergence.absolute.onlyInScreen).toBe(0);
  });
});

describe('formatSourceAbReport', () => {
  it('prints the four configuration lines first, then one headed table per comparison', () => {
    const arms = sourceAbArms('re1');
    const dumps = new Map<string, string>([
      [arms[0].terms, dumpRow('cart')],
      [arms[1].terms, dumpRow('cart')],
      [arms[2].terms, dumpRow('api')],
      [arms[3].terms, dumpRow('api')],
    ]);
    const lines = new Map<string, string>([
      ['noband', `x\n${line('band', 'off', 'absent')}\n`],
      ['band', `x\n${line('band', 'off', 'measured(corpus)')}\n`],
      ['screen', `x\n${line('band', 'callee', 'measured(corpus)')}\n`],
      ['absolute', `x\n${line('absolute', 'callee', 'measured(corpus)')}\n`],
    ]);
    const text = formatSourceAbReport(
      runSourceAb({
        arms,
        run: (arm: RunnableArm) => lines.get(String(arm.name)) ?? '',
        write: () => undefined,
        read: (path: string) => dumps.get(path) ?? '',
      }),
    );
    const first = text.indexOf('### band → no band');
    expect(first).toBeGreaterThan(text.indexOf('noband:'));
    expect(text.indexOf('### screen → band')).toBeGreaterThan(first);
    expect(text.indexOf('### absolute → band + screen')).toBeGreaterThan(
      text.indexOf('### screen → band'),
    );
    expect(text.indexOf('### absolute → no band')).toBeGreaterThan(
      text.indexOf('### absolute → band + screen'),
    );
    expect(text).toContain('absolute: signals:');
    // Every line is printed, so no table can be read against a configuration the report did not name.
    expect(text).toContain('screen:   signals:');
    // The census follows the tables: it answers what the pass DID, which is a different question from which cells
    // moved, and a reader who stops at the tables cannot tell a screen that refused nought from one that refused
    // forty without moving a head.
    expect(text.indexOf('### pair census')).toBeGreaterThan(text.indexOf('### absolute → no band'));
    expect(text).toContain('### pair census — screen');
    expect(text).toContain('### screening price');
    expect(text).toContain(
      'band vs screen: quiet-callee inversions 0 · refused 0 · cases diverged 0',
    );
  });
});

describe('configurationLine on a source arm', () => {
  it('finds the line the arms are compared on', () => {
    expect(configurationLine(`a\n${line('band', 'callee', 'measured(corpus)')}\n`)).toBe(
      line('band', 'callee', 'measured(corpus)'),
    );
  });
});
