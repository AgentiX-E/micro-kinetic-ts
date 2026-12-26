/**
 * Every row of the ablation battery must differ from every other row in something the engine reads.
 *
 * ## The defect this file was written for
 *
 * The battery reported five rows that set `selfLearning: true` — `+SelfLearn`, `+Collision+SelfLearn`,
 * `+Trace+SelfLearn`, a two-flag row labelled `LEGACY FLAGS ON (3 of 12)` and the twelve-way corner. The flag
 * reached no constructor argument: `buildAblationEngineOptions` maps eleven flags onto thirty engine options
 * and had never read that one. So each of those rows built byte-identical arguments to a row printed above it,
 * and the battery — whose whole reading is *"the delta between two rows is what the difference between them is
 * worth"* — reported the difference between a mechanism and itself.
 *
 * The mechanism had already been withdrawn on the record: `signals/weight-calibrator.ts` carried a deprecation
 * naming three reasons (weights never consumed, a "gradient" that was the sign of a correctness flag, and
 * training inside the evaluation loop as leakage). The flag outlived it by four iterations, which is the actual
 * finding: **a withdrawal written in a docblock does not reach a table.**
 *
 * ## What replaced it
 *
 * `duplicateRows` — the table's own set property, computed from the configuration each row builds plus the
 * corpus axis it builds it on — and a guard the battery calls before it spends its first run. The fence below
 * asserts the table satisfies it AND that the predicate rejects a table that does not, because a guard that has
 * never been shown to bite is a comment.
 *
 * @module benchmarks/__tests__/ablation-row-claims
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  buildAblationEngineOptions,
  formatAblationConfigLine,
  type AblationFeatureFlags,
} from '../src/ablation-engine-options.js';
import {
  ALL_OFF_FLAGS,
  CONFIGS,
  assertRowsAreDistinct,
  duplicateRows,
  type AblationRow,
} from '../src/ablation-rows.js';
import { stripComments } from './helpers/source-text.js';

/** Every flag the table can set, as keys rather than as a second list of booleans. */
const FLAG_NAMES = Object.keys(ALL_OFF_FLAGS) as Array<keyof AblationFeatureFlags>;

/** One row, as the table would hold it. */
const row = (label: string, flags: AblationFeatureFlags): AblationRow => ({ flags, label });

describe('a flag is a claim that a run reads something', () => {
  /**
   * The flags whose effect is a step the RUNNER takes on the corpus, before the engine sees it.
   *
   * `extraTraceValidation` is the only one: it selects a second trace-validation pass (`run-ablation.ts`,
   * `config.flags.extraTraceValidation ? { … } : undefined`), which changes the graph the engine is handed
   * rather than an argument it is constructed with. It is named here so the fence below can tell "acts one level
   * up" from "acts nowhere" — and the name is checked against the runner's own source, so a flag that stops
   * being read cannot keep sitting in this list.
   */
  const RUNNER_LEVEL_FLAGS: ReadonlySet<string> = new Set(['extraTraceValidation']);

  /** The runner's source, comments removed: the only place a runner-level read can be seen. */
  const runnerSource = (): string =>
    stripComments(
      readFileSync(
        resolve(dirname(fileURLToPath(import.meta.url)), '../src/run-ablation.ts'),
        'utf8',
      ),
    );

  it('declares at least ten flags, so this fence is not vacuous', () => {
    expect(FLAG_NAMES.length).toBeGreaterThanOrEqual(10);
  });

  it.each(FLAG_NAMES.map((name) => [name]))(
    'flipping %s changes what the run is given, or is read by the runner by name',
    (name) => {
      // The engine's arguments, not the flag's own name: a flag is worth what it sets. `selfLearning` set
      // nothing anywhere, and this is the assertion that says so.
      const off = formatAblationConfigLine({ ...ALL_OFF_FLAGS, [name]: false });
      const on = formatAblationConfigLine({ ...ALL_OFF_FLAGS, [name]: true });
      const reachesEngine = on !== off;
      // A runner-level flag has to be READ, not merely listed: the consumer is a `flags.<name>` expression in
      // the runner's own source.
      const readByRunner = new RegExp(`flags\\.${name}\\b`).test(runnerSource());

      if (reachesEngine) {
        // And through the constructor arguments, not through a string that is printed only.
        expect(buildAblationEngineOptions({ ...ALL_OFF_FLAGS, [name]: true })).not.toEqual(
          buildAblationEngineOptions({ ...ALL_OFF_FLAGS, [name]: false }),
        );
        return;
      }
      expect(
        readByRunner && RUNNER_LEVEL_FLAGS.has(name),
        `flag ${name} reaches no engine argument and is read by nothing: it is a word`,
      ).toBe(true);
    },
  );

  it('keeps the runner-level list honest, so it cannot outlive the read it describes', () => {
    const source = runnerSource();
    for (const name of RUNNER_LEVEL_FLAGS) {
      expect(source, `${name} is listed as runner-level but the runner never reads it`).toMatch(
        new RegExp(`flags\\.${name}\\b`),
      );
    }
  });
});

describe('the battery is a set of configurations, not a list of labels', () => {
  it('has more than twenty rows, so the checks below are not vacuous', () => {
    expect(CONFIGS.length).toBeGreaterThan(20);
  });

  it('holds no row whose configuration repeats another row’s', () => {
    expect(duplicateRows(CONFIGS)).toEqual([]);
  });

  it('passes its own pre-run guard', () => {
    expect(() => assertRowsAreDistinct(CONFIGS)).not.toThrow();
  });

  it('rejects a table that repeats a configuration, and names both rows', () => {
    // The falsification: the predicate has to bite on the shape it exists for, or it is a comment. This is the
    // `+SelfLearn` shape exactly — a second label over the first row's configuration.
    const silentlyIdentical = [row('BASELINE', ALL_OFF_FLAGS), row('+SelfLearn', ALL_OFF_FLAGS)];
    expect(duplicateRows(silentlyIdentical)).toEqual([
      '+SelfLearn (same configuration as BASELINE)',
    ]);
    expect(() => assertRowsAreDistinct(silentlyIdentical)).toThrow(/\+SelfLearn.*BASELINE/s);
  });

  it('does not confuse a second corpus with a second configuration', () => {
    // The corpus rows build the shipped arguments on purpose; they are a different INPUT, not a repeat. A guard
    // that ignored `latencyView` would delete the propagation channel's only crossed cell.
    const crossCorpus = [
      row('BASELINE', ALL_OFF_FLAGS),
      { ...row('LAT WHOLE FILE', ALL_OFF_FLAGS), latencyView: 'whole-file' as const },
    ];
    expect(duplicateRows(crossCorpus)).toEqual([]);
  });
});

describe('no row label names a mechanism the table no longer carries', () => {
  it('has no self-learning row, in any spelling', () => {
    // The flag is gone, so a label that names it would be a row claiming a mechanism that cannot be set at all —
    // the same defect one level up, and the one a rename would otherwise reintroduce silently.
    for (const config of CONFIGS) {
      expect(config.label).not.toMatch(/self.?learn/i);
    }
  });

  it('neither does any flag vector', () => {
    for (const config of CONFIGS) {
      expect(Object.keys(config.flags)).not.toContain('selfLearning');
    }
  });
});
