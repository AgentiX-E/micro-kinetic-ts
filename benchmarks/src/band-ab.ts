/**
 * The paired A/B for the containment pass's fault-free band, as an instrument rather than as YAML.
 *
 * ## The question
 *
 * `containmentOrder` is the engine default and it has never moved a golden case: without a profile,
 * `latencyExcursions` answers an empty map and the pass returns the fused order unchanged, which is why
 * every published artifact prints `containmentExcursions=absent` and why the 666/735 is a pure term-vector
 * reading. `--fault-free-band corpus` estimates one band per cell from that cell's own pre-injection
 * segments. This module runs both arms and prices the difference.
 *
 * ## Why the pair is an instrument and not two workflow steps
 *
 * An A/B is worth running only if the arms differ in ONE field, and two steps in a workflow can differ in
 * more without saying so: an embedding backend that degraded between them, a path that changed, a knob a
 * dispatch left set. The two arms are therefore built HERE from one suite name, each with its own output
 * paths, and the run REFUSES to compare them unless their configuration lines differ in exactly one token —
 * the token that names the band. That is a check the YAML could not make and a reviewer would not make
 * either, because the two lines are 1 200 characters long and the difference is one word.
 *
 * ## What the diff is read from
 *
 * The TERM dumps, through `arm-diff`: the same instrument the alias A/B used, so the two experiments are
 * read the same way and a reader does not have to hold two definitions of "gained". The accuracy column is
 * each arm's Top@1 over the cases it scored, which is what the runner prints and what the dump reproduces.
 *
 * @module benchmarks/band-ab
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

import type { ArmDiffRow } from './arm-diff.js';
import { diffArms, formatArmDiff } from './arm-diff.js';
import { corpusCellOf } from './pass-ledger.js';
import { parseTermsDump } from './terms-dump.js';

/** One arm of the pair: what it runs, and where its three artifacts go. */
export interface BandAbArm {
  /** Which arm this is. The names are the report's two column headings. */
  readonly name: 'control' | 'band';
  /** Arguments for `run-rcaeval.ts`, after the script name. */
  readonly args: readonly string[];
  /** The run's console transcript, which carries the configuration line. */
  readonly results: string;
  /** The per-candidate term dump, which the diff is read from. */
  readonly terms: string;
  /** The per-case loss census, kept so a losing cell can be explained without a second dispatch. */
  readonly census: string;
}

/**
 * The two arms of the RE1 band experiment.
 *
 * The control passes no band flag at all — it is the configuration every published artifact was taken in,
 * spelled by omission rather than by `--fault-free-band off`, so a change to the flag's default cannot make
 * the control silently stop being the control.
 *
 * @param suite - The suite to measure, `re1` by default at the call site.
 * @returns The control first, the band arm second.
 */
export function bandAbArms(suite: string): readonly [BandAbArm, BandAbArm] {
  const arm = (name: 'control' | 'band', bandFlag: readonly string[]): BandAbArm => {
    const stem = `rcaeval-${suite}-band${name}`;
    return {
      name,
      args: [
        '--suite',
        suite,
        ...bandFlag,
        '--terms-dump',
        `${stem}.ndjson`,
        '--loss-census',
        `${stem}-census.jsonl`,
      ],
      results: `${stem}-results.txt`,
      terms: `${stem}.ndjson`,
      census: `${stem}-census.jsonl`,
    };
  };
  return [arm('control', []), arm('band', ['--fault-free-band', 'corpus'])];
}

/**
 * The `signals:` line of a run's transcript.
 *
 * The line is the only place a run says which configuration produced its numbers, and the transcript is
 * where the runner prints it before reading a case. A transcript without one is refused rather than
 * compared: two arms whose configurations are unknown are two numbers, not an A/B.
 *
 * @param transcript - The run's console output.
 * @returns The line, trimmed.
 * @throws When no line starts with `signals:`.
 */
export function configurationLine(transcript: string): string {
  for (const line of transcript.split('\n')) {
    if (line.startsWith('signals:')) return line.trim();
  }
  throw new Error('band-ab: the transcript carries no `signals:` line to compare');
}

/**
 * Refuse a pair whose arms differ in more than the band.
 *
 * Token-wise, because the line is a sequence of `key=value` fields: the two arms are one configuration
 * apart only if exactly one token differs, and that token must be the one this experiment moves. Anything
 * else — a weight, a backend, a floor — makes the delta uninterpretable, and the failure mode without this
 * guard is a table that looks like a measurement of the band and is a measurement of two configurations.
 *
 * @param control - The control's `signals:` line.
 * @param band - The band arm's.
 * @returns The two differing tokens, for the report.
 * @throws When the lines differ in any other number of tokens, or in a token that is not the band's.
 */
export function assertBandOnlyDifference(
  control: string,
  band: string,
): { readonly controlToken: string; readonly bandToken: string } {
  const left = control.split(/\s+/);
  const right = band.split(/\s+/);
  if (left.length !== right.length) {
    throw new Error(
      `band-ab: the arms' configuration lines carry ${left.length} and ${right.length} fields — ` +
        `the runs are not one configuration apart`,
    );
  }
  const differing = left
    .map((token, index) => ({ index, left: token, right: right[index]! }))
    .filter((entry) => entry.left !== entry.right);
  if (differing.length !== 1) {
    throw new Error(
      `band-ab: the arms differ in ${differing.length} fields (${differing
        .map((entry) => entry.left.split('=')[0])
        .join(', ')}), so the delta is not the band's`,
    );
  }
  const [only] = differing;
  if (
    !only!.left.startsWith('containmentExcursions=') ||
    !only!.right.startsWith('containmentExcursions=')
  ) {
    throw new Error(
      `band-ab: the arms differ in ${only!.left.split('=')[0]}, not in containmentExcursions`,
    );
  }
  return { controlToken: only!.left, bandToken: only!.right };
}

/**
 * Refuse a pair whose arms differ in more than the fields the caller names.
 *
 * The general form of {@link assertBandOnlyDifference}, added when a second experiment needed the same guard on a
 * different axis: a pair of arms is a measurement only if the fields that moved are the ones it MEANT to move.
 * Token-wise, because the configuration line is a sequence of `key=value` fields.
 *
 * @param left - The first arm's `signals:` line.
 * @param right - The second arm's.
 * @param fields - The field names this pair is allowed to differ in, in any order.
 * @returns The differing tokens, for the report.
 * @throws When the lines differ in a field outside `fields`, or in a different number of them.
 */
export function assertFieldsDiffer(
  left: string,
  right: string,
  fields: readonly string[],
): readonly { readonly left: string; readonly right: string }[] {
  const a = left.split(/\s+/);
  const b = right.split(/\s+/);
  if (a.length !== b.length) {
    throw new Error(
      `band-ab: the arms' configuration lines carry ${a.length} and ${b.length} fields — ` +
        `the runs are not one configuration apart`,
    );
  }
  const differing = a
    .map((token, index) => ({ left: token, right: b[index]! }))
    .filter((entry) => entry.left !== entry.right);
  if (differing.length !== fields.length) {
    throw new Error(
      `band-ab: the arms differ in ${differing.length} fields (${differing
        .map((entry) => entry.left.split('=')[0])
        .join(', ')}) where this pair is allowed ${fields.join(' + ')}`,
    );
  }
  for (const entry of differing) {
    const field = entry.left.split('=')[0]!;
    if (!fields.includes(field)) {
      throw new Error(`band-ab: the arms differ in ${field}, which is not this pair's axis`);
    }
  }
  return differing;
}

/** What one A/B reports. */
export interface BandAbReport {
  /** The paired per-cell table, from `arm-diff`. */
  readonly rows: readonly ArmDiffRow[];
  /** The two configuration lines, as the arms printed them. */
  readonly controlLine: string;
  readonly bandLine: string;
}

/** What {@link runBandAb} needs from its caller, so a test can run it without a corpus. */
export interface BandAbInput {
  readonly arms: readonly [BandAbArm, BandAbArm];
  /**
   * Executes one arm and returns its console transcript; must throw when the arm fails, or the pair would
   * be half-measured.
   *
   * Returns the transcript rather than a status, because the runner writes its transcript to STDOUT and
   * nowhere else: the workflow's own steps wrap it in `tee`, and the first version of this interface assumed
   * a file the runner has never written. The dispatch that found it (`rcaeval-re1-band`, run `49125888155`)
   * measured both arms and then failed on `ENOENT rcaeval-re1-bandcontrol-results.txt` — the arms' dumps
   * were on the artifact and the transcripts were only in the job log, which is the shape of a harness that
   * assumed its own convention.
   */
  readonly run: (arm: BandAbArm) => string;
  /** Writes a transcript to its artifact path, so the configuration line is kept beside the dumps. */
  readonly write: (path: string, text: string) => void;
  /** Reads a text artifact — the term dumps, and nothing else. */
  readonly read: (path: string) => string;
}

/**
 * Run both arms and pair them.
 *
 * @param input - The arms and the two effects.
 * @returns The table and the two configuration lines.
 * @throws When either arm's transcript has no configuration line, when the arms differ in more than the
 *   band, or when the dumps do not carry the same cases (`arm-diff` throws and names the case).
 */
export function runBandAb(input: BandAbInput): BandAbReport {
  const [control, band] = input.arms;
  // The transcript is CAPTURED, written beside the dumps, and read for the configuration line — one text,
  // three uses, so the line the report quotes and the line the artifact keeps cannot disagree.
  const transcripts = input.arms.map((arm) => {
    const text = input.run(arm);
    input.write(arm.results, text);
    return text;
  });
  const controlLine = configurationLine(transcripts[0]!);
  const bandLine = configurationLine(transcripts[1]!);
  assertBandOnlyDifference(controlLine, bandLine);
  const rows = diffArms(
    parseTermsDump(input.read(control.terms)),
    parseTermsDump(input.read(band.terms)),
    corpusCellOf,
  );
  return { rows, controlLine, bandLine };
}

/**
 * The report, as the console prints it and the artifact keeps.
 *
 * The two configuration lines come FIRST and in full. A reader who takes the table without them is taking a
 * delta without the one thing that says what it is a delta of, and the lines are what a later audit compares
 * against the engine's own defaults.
 *
 * @param report - The A/B's readings.
 * @returns The block of text.
 */
export function formatBandAbReport(report: BandAbReport): string {
  return [
    `control: ${report.controlLine}`,
    `band:    ${report.bandLine}`,
    '',
    formatArmDiff(report.rows),
  ].join('\n');
}

/**
 * The fields a spawn reads off an arm.
 *
 * Structural rather than `BandAbArm`, because the comparison-unit experiment runs three arms of the same shape and a
 * nominal parameter type would force a second copy of the spawn — which is the boundary that cost this instrument
 * two dispatches, and the last place a second copy belongs.
 */
export interface RunnableArm {
  readonly name: string;
  readonly args: readonly string[];
}

/** What a spawn reports, narrowed to the three fields the effects read. */
export interface SpawnOutcome {
  readonly status: number | null;
  readonly stdout: string | null;
  readonly stderr: string | null;
}

/** The spawn this module needs, injectable so a test can answer without starting a benchmark. */
export type SpawnArm = (
  command: string,
  args: readonly string[],
  options: { readonly encoding: 'utf8'; readonly maxBuffer: number },
) => SpawnOutcome;

/**
 * The three effects {@link runBandAb} needs, wired to a process and a filesystem.
 *
 * Here rather than in `run-band-ab.ts` because the first two dispatches of this instrument failed in that file:
 * it read a transcript from a results FILE the runner has never written, and then it did not pass the `write`
 * effect at all, so the second dispatch died on `input.write is not a function` after the control arm had run.
 * Both defects are in the boundary between the library and the process, and a boundary with no test is where a
 * dispatch is the first reader.
 *
 * The transcript is taken from the child's STDOUT: the runner prints its configuration line there and nowhere
 * else, and the workflow's own steps wrap that stream in `tee`. It is also echoed, so the job log keeps a copy
 * even if the artifact upload fails.
 *
 * @param scriptPath - The runner to spawn, absolute.
 * @param spawn - The spawn, defaulting to `spawnSync`.
 * @param echo - Where the transcript is echoed, defaulting to this process's stdout.
 * @returns The effects, ready to spread into {@link runBandAb}.
 */
export function bandAbEffects(
  scriptPath: string,
  // The default is the function itself rather than an arrow around it: an arrow here is a line no test can
  // reach without starting a benchmark, and the two dispatches this module has already cost were both failures
  // of exactly this kind — a default nobody exercised.
  spawn: SpawnArm = spawnSync as unknown as SpawnArm,
  echo: (text: string) => void = (text) => process.stdout.write(text),
): {
  readonly run: (arm: RunnableArm) => string;
  readonly write: (path: string, text: string) => void;
  readonly read: (path: string) => string;
} {
  return {
    run: (arm: RunnableArm) => {
      const result = spawn('pnpm', ['exec', 'tsx', scriptPath, ...arm.args], {
        encoding: 'utf8',
        // Raised because RE1 prints a diagnostic block per case — about a megabyte at 375 cases — and a
        // truncated transcript is one whose `signals:` line might be the part that fell off.
        maxBuffer: 64 * 1024 * 1024,
      });
      echo(result.stdout ?? '');
      if (result.stderr !== null && result.stderr !== '') process.stderr.write(result.stderr);
      // A failed arm is refused rather than compared: a half-measured pair would still produce a table, and
      // the table would be read as the difference between the two arms when it is the difference between a
      // run and a crash.
      if (result.status !== 0) {
        throw new Error(`band-ab: the ${arm.name} arm exited ${result.status ?? 'on a signal'}`);
      }
      return result.stdout ?? '';
    },
    write: (path, text) => writeFileSync(path, text),
    read: (path) => readFileSync(path, 'utf8'),
  };
}
