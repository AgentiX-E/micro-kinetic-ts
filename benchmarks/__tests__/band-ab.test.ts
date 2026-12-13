/**
 * Tests for the band A/B's instrument.
 *
 * The properties are the ones that decide whether a table is a measurement: the two arms are built from one
 * suite name and differ in one flag, the configuration lines are compared token-wise and the comparison
 * REFUSES a pair that differs anywhere else, and the table is read from the dumps rather than from the
 * console. Every refusal is asserted with the failure it rules out named in the assertion.
 *
 * @module benchmarks/__tests__/band-ab.test
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  assertBandOnlyDifference,
  bandAbArms,
  bandAbEffects,
  configurationLine,
  formatBandAbReport,
  runBandAb,
  type BandAbArm,
} from '../src/band-ab.js';

/** A `signals:` line shaped as the runner prints it, with the two fields this suite moves. */
function line(excursions: string, weight = '0.561495'): string {
  return (
    `signals: stabilityWeight=0.007352 faultFreeWeight=0 latWeight=${weight} ` +
    `emissionWeight=0.35 containmentOrder=true failureContainment=true containmentExcursions=${excursions}`
  );
}

/** One term-dump row whose head is `head`, with `api` as the only acceptable answer. */
function dumpRow(head: string): string {
  return JSON.stringify({
    datapack: 'rcaeval-re1_re1ob_api_cpu_1',
    faultType: 'cpu',
    accepted: ['api'],
    candidates: [
      { id: head, score: 1, terms: [] },
      // The acceptable answer is always REACHABLE, whichever head the arm published: `arm-diff` excludes a
      // case one arm could not answer from the four-way split, so a fixture that dropped it would measure
      // retrieval rather than the ranking and report the loss as unreachable.
      { id: head === 'api' ? 'cart' : 'api', score: 0.5, terms: [] },
    ],
  });
}

describe('bandAbArms', () => {
  it('builds two arms that differ in exactly one flag, and in no path', () => {
    const [control, band] = bandAbArms('re1');

    expect(control.name).toBe('control');
    expect(band.name).toBe('band');
    // The control is the shipped configuration SPELLED BY OMISSION: `--fault-free-band off` would move with
    // the flag's default, and a control that follows a default is not a control.
    expect(control.args).not.toContain('--fault-free-band');
    expect(band.args.join(' ')).toContain('--fault-free-band corpus');
    // One flag apart, so the difference between the arg vectors is exactly two tokens.
    const flagsOf = (arm: BandAbArm): string[] =>
      arm.args.filter((token) => token.startsWith('--'));
    expect(flagsOf(band).filter((flag) => !flagsOf(control).includes(flag))).toEqual([
      '--fault-free-band',
    ]);
    // And the arms cannot overwrite each other's artifacts.
    expect(control.terms).not.toBe(band.terms);
    expect(control.census).not.toBe(band.census);
    expect(control.results).not.toBe(band.results);
    // Both name the suite the caller asked for, and each output path carries it.
    for (const arm of [control, band]) {
      expect(arm.args[0]).toBe('--suite');
      expect(arm.args[1]).toBe('re1');
      expect(arm.terms).toContain('re1');
    }
  });
});

describe('configurationLine', () => {
  it('finds the line among the runner’s other output', () => {
    const transcript = [
      'Micro-Kinetic — RCAEval',
      'Cases discovered: 375',
      line('absent'),
      '',
    ].join('\n');
    expect(configurationLine(transcript)).toBe(line('absent'));
  });

  it('refuses a transcript with no configuration line', () => {
    expect(() => configurationLine('Data: /tmp\n')).toThrow(/no `signals:` line/);
  });
});

describe('assertBandOnlyDifference', () => {
  it('accepts the pair this experiment moves', () => {
    expect(assertBandOnlyDifference(line('absent'), line('measured(corpus)'))).toEqual({
      controlToken: 'containmentExcursions=absent',
      bandToken: 'containmentExcursions=measured(corpus)',
    });
  });

  it('refuses a pair that also moved a weight, and names the field', () => {
    // The failure this rules out: a dispatch that left `lat_weight` set on one arm, and a table that reads
    // the weight's effect as the band's.
    expect(() => assertBandOnlyDifference(line('absent'), line('measured(corpus)', '0.7'))).toThrow(
      /differ in 2 fields/,
    );
  });

  it('refuses a pair whose lines carry different numbers of fields', () => {
    expect(() =>
      assertBandOnlyDifference(line('absent'), `${line('measured(corpus)')} extra=1`),
    ).toThrow(/not one configuration apart/);
  });

  it('refuses a pair that differs in one field and not the band’s', () => {
    expect(() => assertBandOnlyDifference(line('absent', '0.5'), line('absent', '0.6'))).toThrow(
      /differ in latWeight, not in containmentExcursions/,
    );
  });
});

/** A fake process: records the arms it ran, answers their transcripts, and records what was written. */
function pair(
  controlLine: string,
  bandLine: string,
): {
  input: Parameters<typeof runBandAb>[0];
  ran: string[];
  written: Map<string, string>;
} {
  const [control, band] = bandAbArms('re1');
  const ran: string[] = [];
  const written = new Map<string, string>();
  const transcripts = new Map<string, string>([
    [control.name, `Data: /tmp\n${controlLine}\n`],
    [band.name, `Data: /tmp\n${bandLine}\n`],
  ]);
  const terms = new Map<string, string>([
    // The control answers `cart` and the band answers `api`, so the table must show one gained case.
    [control.terms, `${dumpRow('cart')}\n`],
    [band.terms, `${dumpRow('api')}\n`],
  ]);
  const arms: readonly [BandAbArm, BandAbArm] = [control, band];
  return {
    ran,
    written,
    input: {
      arms,
      // The transcript is the arm's RETURN value: the runner writes it to stdout and to no file, and the
      // first dispatch of this instrument failed on exactly that assumption (`ENOENT
      // rcaeval-re1-bandcontrol-results.txt`, run 49125888155).
      run: (arm) => {
        ran.push(arm.name);
        return transcripts.get(arm.name)!;
      },
      write: (path, text) => {
        written.set(path, text);
      },
      read: (path) => {
        const found = terms.get(path);
        if (found === undefined) throw new Error(`unexpected read ${path}`);
        return found;
      },
    },
  };
}

describe('runBandAb', () => {
  it('runs both arms and pairs them case by case', () => {
    const { input, ran, written } = pair(line('absent'), line('measured(corpus)'));
    const report = runBandAb(input);

    expect(ran).toEqual(['control', 'band']);
    // Each arm's transcript is written to its own artifact path, which is what keeps the configuration line
    // joined to the dumps it explains.
    expect(written.get(bandAbArms('re1')[0].results)).toContain('signals:');
    expect(written.get(bandAbArms('re1')[1].results)).toContain('measured(corpus)');
    expect(report.controlLine).toBe(line('absent'));
    expect(report.bandLine).toBe(line('measured(corpus)'));
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      cell: 'RE1:OnlineBoutique',
      control: 0,
      treated: 1,
      gained: 1,
      lost: 0,
    });
  });

  it('refuses to report a pair whose arms differ in more than the band', () => {
    // Both arms still RUN — the check is after the fact, because the configuration line only exists once a
    // run has printed it. What the refusal prevents is the table.
    const { input, ran } = pair(line('absent'), line('measured(corpus)', '0.4'));
    expect(() => runBandAb(input)).toThrow(/differ in 2 fields/);
    expect(ran).toEqual(['control', 'band']);
  });
});

describe('formatBandAbReport', () => {
  it('prints both configuration lines before the table', () => {
    const { input } = pair(line('absent'), line('measured(corpus)'));
    const text = formatBandAbReport(runBandAb(input));

    expect(text.split('\n')[0]).toBe(`control: ${line('absent')}`);
    expect(text.split('\n')[1]).toBe(`band:    ${line('measured(corpus)')}`);
    // The table's own header travels with it, so a pasted report is readable without this module.
    expect(text).toContain('cell');
    expect(text).toContain('RE1:OnlineBoutique');
  });
});

describe('bandAbEffects — the boundary the first two dispatches failed on', () => {
  /** A spawn that answers a fixed outcome and records how it was called. */
  function fakeSpawn(outcome: {
    status: number | null;
    stdout: string | null;
    stderr: string | null;
  }): {
    spawn: Parameters<typeof bandAbEffects>[1];
    calls: Array<{ command: string; args: readonly string[]; options: unknown }>;
  } {
    const calls: Array<{ command: string; args: readonly string[]; options: unknown }> = [];
    return {
      calls,
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return outcome;
      },
    };
  }

  it('takes the transcript from STDOUT, because that is where the runner writes it', () => {
    // The first dispatch read `rcaeval-re1-bandcontrol-results.txt`, a file nothing writes: the runner prints and
    // the workflow's `tee` saves. A transcript taken from a file is a transcript that does not exist.
    const { spawn, calls } = fakeSpawn({ status: 0, stdout: 'signals: latency=1\n', stderr: '' });
    const effects = bandAbEffects('/repo/run-rcaeval.ts', spawn, () => undefined);
    const [control] = bandAbArms('re1');

    expect(effects.run(control!)).toBe('signals: latency=1\n');
    expect(calls[0]!.command).toBe('pnpm');
    expect(calls[0]!.args).toEqual(['exec', 'tsx', '/repo/run-rcaeval.ts', ...control!.args]);
    // The buffer is raised for a corpus that prints a block per case: a truncated transcript could lose the
    // very line the comparison is about.
    expect(calls[0]!.options).toMatchObject({ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  });

  it('echoes the transcript, so the job log keeps a copy the artifact cannot lose', () => {
    const echoed: string[] = [];
    const { spawn } = fakeSpawn({ status: 0, stdout: 'line one\nline two\n', stderr: '' });
    const effects = bandAbEffects('/repo/run-rcaeval.ts', spawn, (text) => echoed.push(text));
    const [control] = bandAbArms('re1');

    effects.run(control!);
    expect(echoed).toEqual(['line one\nline two\n']);
  });

  it('refuses an arm that exited non-zero, naming the arm', () => {
    const { spawn } = fakeSpawn({ status: 2, stdout: 'partial\n', stderr: '' });
    const effects = bandAbEffects('/repo/run-rcaeval.ts', spawn, () => undefined);
    const [, band] = bandAbArms('re1');

    expect(() => effects.run(band!)).toThrow(/the band arm exited 2/);
  });

  it('refuses an arm killed by a signal, which reports a null status', () => {
    // `null` is not `0`: a spawn that was killed returns no status at all, and reading it as success would
    // compare a transcript that stops mid-run.
    const { spawn } = fakeSpawn({ status: null, stdout: '', stderr: '' });
    const effects = bandAbEffects('/repo/run-rcaeval.ts', spawn, () => undefined);
    const [control] = bandAbArms('re1');

    expect(() => effects.run(control!)).toThrow(/on a signal/);
  });
});

describe('bandAbEffects — a spawn that reported nothing', () => {
  it('answers an empty transcript rather than "null", and echoes through the default sink', () => {
    // `spawnSync` answers `stdout: null` when it was asked to inherit the stream, and a caller that spread the
    // null into the transcript would hand `configurationLine` the word "null" — a configuration line that does
    // not exist. The default echo is exercised here too: it is the branch a run without an injected sink takes.
    const spawn = (() => ({ status: 0, stdout: null, stderr: null })) as Parameters<
      typeof bandAbEffects
    >[1];
    const effects = bandAbEffects('/repo/run-rcaeval.ts', spawn);
    const [control] = bandAbArms('re1');

    expect(effects.run(control!)).toBe('');

    // …and a spawn that DID report a warning passes it through, so a runner that complained on stderr is not
    // silent in the job log.
    const noisy = (() => ({ status: 0, stdout: '', stderr: 'warning\n' })) as Parameters<
      typeof bandAbEffects
    >[1];
    expect(bandAbEffects('/repo/run-rcaeval.ts', noisy).run(control!)).toBe('');
  });
});

describe('bandAbEffects — the filesystem half', () => {
  it('writes a transcript and reads it back, which is how the line stays joined to the dumps', () => {
    // The `write`/`read` effects are the other half of the boundary: the report quotes a line, the artifact
    // keeps one, and they are the same text only if one function writes what another reads.
    const { spawn } = (() => {
      const outcome = { status: 0, stdout: '', stderr: '' };
      return { spawn: (() => outcome) as Parameters<typeof bandAbEffects>[1] };
    })();
    const effects = bandAbEffects('/repo/run-rcaeval.ts', spawn, () => undefined);
    const dir = mkdtempSync(join(tmpdir(), 'band-ab-'));
    const path = join(dir, 'transcript.txt');
    try {
      effects.write(path, 'signals: a=1\n');
      expect(effects.read(path)).toBe('signals: a=1\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
