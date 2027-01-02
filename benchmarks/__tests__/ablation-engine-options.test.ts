/**
 * Guards on the ABLATION artifact's configuration — the register's ablation reference.
 *
 * ## The defect
 *
 * `ablation-re1-results` printed `Running: BASELINE (all OFF)` and a JSON record of twelve BOOLEANS, and
 * **not one weight**. That file is what the register reads a feature's worth from, and a reader could not
 * reconstruct a single run from it:
 *
 * - the flags are the study's INPUTS; the run is decided by the numbers they map to
 *   (`flags.logSignal ? 1.0 : 0.0`), and that mapping lived only in `run-ablation.ts` — a file that calls
 *   `main()` at import time and is therefore importable by nothing;
 * - six weights were named by neither the flags nor the artifact, because the construction site did not
 *   pass them: `latWeight`, `latMinRise`, `poolMetricPenaltyWeight`, `stabilityWeight`, `temporalWeight`
 *   and `onsetShape` fell through to `DEFAULT_TREE_PRUNER_OPTIONS`;
 * - so the row labelled `BASELINE (all OFF)` ran with the four terms that dominate the shipped ranking ON.
 *   The label asserted a configuration the run did not have, which is the same failure as a document that
 *   outlives its correction — in an artifact, where a reader takes it for data.
 *
 * This is `REPORTED_CONFIG_FIELDS`' own stated consequence, on the third artifact to need it: *an artifact
 * that omits one cannot be compared with another artifact; the difference is unexplained.*
 *
 * ## What the repair does not change
 *
 * The six terms are now passed explicitly from their owner constants. Their values are byte-identical to the
 * defaults they already received, so **no measurement may move** — the change is that the artifact can state
 * them. `formatAblationConfigLine` is that statement, rendered in the shape the golden half's artifact uses
 * so one reader covers both.
 *
 * @module benchmarks/__tests__/ablation-engine-options
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FAILED_EDGE_WEIGHT,
  DEFAULT_LAT_MIN_RISE,
  DEFAULT_LAT_WEIGHT,
  DEFAULT_LOG_SIGNAL_MODE,
  DEFAULT_ONSET_SHAPE,
  DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
  DEFAULT_PRISM_POOLING,
  DEFAULT_STABILITY_WEIGHT,
  DEFAULT_TEMPORAL_WEIGHT,
  isPrismPooling,
} from '../../src/tree/index.js';

import {
  PRODUCTION_ROWS,
  buildAblationEngineOptions,
  formatAblationConfigLine,
  isProductionFlags,
  productionFlags,
  type AblationFeatureFlags,
} from '../src/ablation-engine-options.js';
import { REPORTED_CONFIG_FIELDS } from '../src/fse26-report.js';
import {
  UNREPORTED_BY_ABLATION_BATTERY,
  UNREPORTED_BY_ENGINE_RUNNERS,
} from '../src/reported-config.js';
import { PRUNER_OPTION_MEMBERS, TOPOLOGY_MEMBERS, namedOn } from './helpers/engine-interfaces.js';
// The stripper lives in `helpers/` rather than here: this fence found the defect it guards against, and the
// sibling fence in `accuracy-aggregation` needs the same reader. Two copies of a stripper are two answers to
// "what does this file say" — the shape both fences exist to catch, one level up.
import { batteryRows } from './helpers/ablation-battery.js';
import { stripComments } from './helpers/source-text.js';

/** Every flag off — the configuration the artifact used to label `BASELINE (all OFF)`. */
const ALL_OFF: AblationFeatureFlags = {
  collisionAggregation: false,
  extraTraceValidation: false,
  logSignal: false,
  topoSignal: false,
  collisionSignal: false,
  collapseDiscount: false,
  riseSignal: false,
  traceSignal: false,
  rankNormalization: false,
  suppressIdleTransients: false,
  suppressDemandMetrics: true,
  prismSignal: false,
};

/** The same flags with every ENGINE-visible one turned on. */
const ALL_ON: AblationFeatureFlags = {
  ...ALL_OFF,
  collisionAggregation: true,
  logSignal: true,
  topoSignal: true,
  collisionSignal: true,
  collapseDiscount: true,
  riseSignal: true,
  traceSignal: true,
  rankNormalization: true,
  suppressIdleTransients: true,
  prismSignal: true,
};

const off = buildAblationEngineOptions(ALL_OFF);
const on = buildAblationEngineOptions(ALL_ON);

describe('the ablation engine arguments are the two objects the constructor takes', () => {
  it('sends only TreePrunerOptions members in the first argument', () => {
    const foreign = Object.keys(off.signals).filter((key) => !PRUNER_OPTION_MEMBERS.includes(key));
    expect(
      foreign,
      'a field the engine option type does not declare is inert in the FIRST argument',
    ).toEqual([]);
    expect(Object.keys(off.signals).length).toBeGreaterThanOrEqual(14);
  });

  it('sends only TopologyFaultGraphConfig members in the second argument', () => {
    const foreign = Object.keys(off.topology).filter((key) => !TOPOLOGY_MEMBERS.includes(key));
    expect(foreign, 'the second argument takes topology fields only').toEqual([]);
    const signals = new Set(Object.keys(off.signals));
    for (const key of Object.keys(off.topology)) {
      expect(signals.has(key), `${key} is in BOTH arguments`).toBe(false);
    }
    expect(Object.keys(off.topology).length).toBeGreaterThanOrEqual(3);
  });
});

describe('the ablation artifact states the configuration it ran', () => {
  it('names exactly the options it forwards, in both directions', () => {
    const named = namedOn(formatAblationConfigLine(ALL_OFF)).sort();
    const forwarded = [...Object.keys(off.signals), ...Object.keys(off.topology)].sort();
    // Both directions in one equality: a forwarded option the line omits is a run nobody can reconstruct,
    // and a name the line invents is a configuration nobody ran.
    expect(named).toEqual(forwarded);
    expect(named.length).toBeGreaterThanOrEqual(17);
  });

  it('names every reported field whose shipped value is non-zero, or exempts it with a reason', () => {
    // The repository's declared standard, applied to the artifact that had none of it. The exemption record
    // is SHARED with the golden half: both runners reach the engine through `TreePruner`, so both are
    // inapplicable to the same six fields for the same reasons, and two copies would be two answers.
    const named = new Set(namedOn(formatAblationConfigLine(ALL_OFF)));
    // TWO records since a previous revision, and the split is a fact rather than a convenience: the golden half
    // prints the topological deduction on every line, so those three fields cannot be exempt there, and the
    // battery prints none of them because no row of it sets their weight. One shared record would have to
    // answer both questions with one answer, and it cannot.
    const exemptRecords = { ...UNREPORTED_BY_ENGINE_RUNNERS, ...UNREPORTED_BY_ABLATION_BATTERY };
    const exempt = new Set(Object.keys(exemptRecords));
    const namedReported = REPORTED_CONFIG_FIELDS.filter((field) => named.has(field));
    expect([...namedReported, ...exempt].sort()).toEqual([...REPORTED_CONFIG_FIELDS].sort());
    for (const field of namedReported) {
      expect(exempt.has(field), `${field} is both printed and exempt`).toBe(false);
    }
    for (const [field, reason] of Object.entries(exemptRecords)) {
      expect(reason.length, `${field}'s reason`).toBeGreaterThan(40);
    }
  });

  it('names the six terms the study holds at the shipped value, from their owners', () => {
    // The defect this file exists for: these six were in neither the flags nor the artifact, so the row
    // could not be attributed. Each is now named AND taken from its constant, so a moved default moves the
    // artifact with it instead of leaving it describing a configuration the engine no longer ships.
    const line = formatAblationConfigLine(ALL_OFF);
    for (const [name, value] of [
      ['logSignalMode', DEFAULT_LOG_SIGNAL_MODE],
      ['latWeight', DEFAULT_LAT_WEIGHT],
      ['latMinRise', DEFAULT_LAT_MIN_RISE],
      ['poolMetricPenaltyWeight', DEFAULT_POOL_METRIC_PENALTY_WEIGHT],
      // Added in a previous revision, when the field stopped being exempt: the battery's artifact must state it for the
      // same reason the golden artifact must, and both read one exemption record.
      ['failedEdgeWeight', DEFAULT_FAILED_EDGE_WEIGHT],
      ['stabilityWeight', DEFAULT_STABILITY_WEIGHT],
      ['temporalWeight', DEFAULT_TEMPORAL_WEIGHT],
      ['onsetShape', DEFAULT_ONSET_SHAPE],
    ] as const) {
      expect(line, `${name} is named`).toContain(`${name}=${String(value)}`);
    }
  });

  it('shows that the row it calls BASELINE is not a configuration with everything off', () => {
    // The claim the old label made, measured: with every flag off, the four terms that dominate the shipped
    // ranking are still ON, because they are inherited and the label cannot turn them off.
    const line = formatAblationConfigLine(ALL_OFF);
    for (const name of ['latWeight', 'latMinRise', 'poolMetricPenaltyWeight', 'stabilityWeight']) {
      expect(line, `${name} is ON in the base row`).not.toContain(`${name}=0 `);
    }
    expect(line).toContain(`latWeight=${DEFAULT_LAT_WEIGHT}`);
    // And the flags the study DOES drive are off in that row, so the line distinguishes the two.
    expect(line).toContain('logWeight=0');
    expect(line).toContain('traceWeight=0');
    expect(line).toContain('collisionWeight=0');
  });

  it('renders the line from the flags alone, so the artifact and the run cannot diverge', () => {
    expect(formatAblationConfigLine(ALL_OFF)).toBe(formatAblationConfigLine({ ...ALL_OFF }));
    // A flag that changes a weight changes that field and nothing else's VALUE.
    expect(formatAblationConfigLine(ALL_ON)).toContain('logWeight=1');
    expect(formatAblationConfigLine(ALL_ON)).toContain('traceWeight=1');
    expect(formatAblationConfigLine(ALL_ON)).toContain('rankNormalization=true');
    // The PRISM sweep's override is the one field a sweep point changes.
    expect(
      formatAblationConfigLine({ ...ALL_OFF, prismSignal: true }, { prismWeight: 0.35 }),
    ).toContain('prismWeight=0.35');
    expect(formatAblationConfigLine({ ...ALL_OFF, prismSignal: true })).toContain('prismWeight=1');
    expect(formatAblationConfigLine(ALL_OFF)).toContain('prismWeight=0');
    // And the two configurations really differ, so the join above is not comparing a line to itself.
    expect(formatAblationConfigLine(ALL_ON)).not.toBe(formatAblationConfigLine(ALL_OFF));
    expect(on.signals.logWeight).toBe(1);
    expect(off.signals.logWeight).toBe(0);
  });
});

describe('the weights the study VARIES, as opposed to the flags it switches', () => {
  // Twelve flags each map to `1.0` or `0.0`, so the battery could not express a question about a term whose
  // SHIPPED weight is neither — and the three that dominate the ranking are exactly those. `latWeight`
  // (0.561495) is the one varied here first, because it is the only one of the three whose input did not
  // exist on the RCAEval path at all: it multiplied an empty map in every row of every previous battery.

  it('honours an override of ZERO, which `||` could not', () => {
    // THE ASSERTION THIS WHOLE INTERFACE EXISTS FOR. The value an override most needs to express is zero —
    // "turn this term off" — and a falsy check silently returns the shipped weight instead, so the row
    // labelled `LAT OFF` would measure the term ON. The failure is invisible: the line would print
    // `latWeight=0.561495` and the row would be a duplicate of the baseline wearing a different label.
    expect(buildAblationEngineOptions(ALL_OFF, { latWeight: 0 }).signals.latWeight).toBe(0);
    expect(buildAblationEngineOptions(ALL_OFF, { latMinRise: 0 }).signals.latMinRise).toBe(0);
    expect(formatAblationConfigLine(ALL_OFF, { latWeight: 0 })).toContain('latWeight=0 ');
  });

  it('leaves every field it was not given at its owner constant', () => {
    // An override is a POINT in the space, not a new configuration: the term it does not name must still be
    // the shipped one, or a row would differ from its siblings in more than the knob it is about.
    const overridden = buildAblationEngineOptions(ALL_OFF, { latWeight: 0 }).signals;
    expect(overridden.latMinRise).toBe(DEFAULT_LAT_MIN_RISE);
    expect(overridden.poolMetricPenaltyWeight).toBe(DEFAULT_POOL_METRIC_PENALTY_WEIGHT);
    expect(overridden.stabilityWeight).toBe(DEFAULT_STABILITY_WEIGHT);
    expect(overridden.logSignalMode).toBe(DEFAULT_LOG_SIGNAL_MODE);
    expect(overridden.onsetShape).toBe(DEFAULT_ONSET_SHAPE);
    // And the no-override case is the identical object, so "not overridden" is not a second code path.
    expect(buildAblationEngineOptions(ALL_OFF)).toEqual(buildAblationEngineOptions(ALL_OFF, {}));
  });

  it('changes the named field and NOTHING else, so a row moves for one reason', () => {
    const base = buildAblationEngineOptions(ALL_OFF);
    const floorless = buildAblationEngineOptions(ALL_OFF, { latMinRise: 1 });
    const differing = Object.keys(base.signals).filter(
      (k) =>
        base.signals[k as keyof typeof base.signals] !==
        floorless.signals[k as keyof typeof floorless.signals],
    );
    expect(differing).toEqual(['latMinRise']);
    expect(floorless.topology).toEqual(base.topology);
  });

  it('states the overridden value on the line, so the artifact cannot describe the wrong run', () => {
    // The configuration line is the only thing a reader has; `REPORTED_CONFIG_FIELDS`' own consequence.
    const line = formatAblationConfigLine(ALL_OFF, { latWeight: 0, latMinRise: 1 });
    expect(line).toContain('latWeight=0 ');
    expect(line).toContain('latMinRise=1 ');
    // The floor's removal is spelled `1`, and that is the engine's own reference point rather than a number
    // chosen here: `computeEdgeLatencyScores` documents `1` as identical to the pre-floor term.
    expect(line).not.toContain('latMinRise=10.3');
  });
});

describe('the second PRISM knob, which is not a weight', () => {
  // The record was called `AblationWeightOverrides` and every member was a number. The pooling is the
  // member that made the name untrue, and keeping it out is what the engine did: `combinePrismScore`
  // takes both poolings and the standalone evaluator dispatches them (`run-prism.ts --pooling
  // conjunctive`), while no engine run, battery row or dispatch could select the second one — the call
  // site omitted the argument. A record whose name promised numbers would have had to leave the axis
  // outside the study, which is the state being repaired.

  it('takes the overridden pooling, and only when the row names one', () => {
    expect(
      buildAblationEngineOptions(ALL_OFF, { prismPooling: 'conjunctive' }).signals.prismPooling,
    ).toBe('conjunctive');
    // `??` rather than `||`, for the same reason the weights use it: one reading of the record for
    // every field beats two, and a `||` reintroduces a falsy-discards-the-override path the moment a
    // pooling is ever spelled `''`.
    expect(buildAblationEngineOptions(ALL_OFF).signals.prismPooling).toBe(DEFAULT_PRISM_POOLING);
    expect(isPrismPooling(DEFAULT_PRISM_POOLING)).toBe(true);
  });

  it('changes the named field and NOTHING else, so a pooling row moves for one reason', () => {
    // The property that makes the delta attributable to the pooling: the flags are identical and the
    // only differing field is the one the row is about. A row that retyped twelve booleans would
    // attribute a flag's effect to the pooling.
    const base = buildAblationEngineOptions(ALL_OFF);
    const conjunctive = buildAblationEngineOptions(ALL_OFF, { prismPooling: 'conjunctive' });
    const differing = Object.keys(base.signals).filter(
      (k) =>
        base.signals[k as keyof typeof base.signals] !==
        conjunctive.signals[k as keyof typeof conjunctive.signals],
    );
    expect(differing).toEqual(['prismPooling']);
    expect(conjunctive.topology).toEqual(base.topology);
  });

  it('states the overridden pooling on the line, so the artifact cannot describe the wrong run', () => {
    // The configuration line is the only thing a reader has; `REPORTED_CONFIG_FIELDS`' own consequence.
    const line = formatAblationConfigLine(ALL_OFF, { prismPooling: 'conjunctive' });
    expect(line).toContain('prismPooling=conjunctive');
    expect(formatAblationConfigLine(ALL_OFF)).toContain(`prismPooling=${DEFAULT_PRISM_POOLING}`);
    // And the two lines really differ, so the assertion above is not comparing a line to itself.
    expect(formatAblationConfigLine(ALL_OFF, { prismPooling: 'conjunctive' })).not.toBe(
      formatAblationConfigLine(ALL_OFF),
    );
  });

  it('is inert while the signal is off, which is why the rows must also carry the flag', () => {
    // The one override here whose effect the weight gates. A row that varied the pooling with
    // `prismSignal: false` would move nothing and read as a measurement that the pooling does not
    // matter — which is why the two rows in the battery are the ADDITIVE rows' siblings, flags and all.
    expect(
      buildAblationEngineOptions(ALL_OFF, { prismPooling: 'conjunctive' }).signals.prismWeight,
    ).toBe(0);
    expect(
      buildAblationEngineOptions({ ...ALL_OFF, prismSignal: true }, { prismPooling: 'conjunctive' })
        .signals.prismWeight,
    ).toBe(1);
  });
});

describe('the battery really carries the propagation-channel rows', () => {
  // Source-shape, and the source is now `ablation-rows.ts`: the row table moved there in a previous revision so
  // that a row could be imported and asserted as a value. What stays textual is the property that a row
  // SPREADS A NAMED CONSTANT rather than retyping twelve booleans — that is a fact about the source form,
  // and a resolved object cannot state it.
  const ROWS_SRC = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../src/ablation-rows.ts'),
    'utf8',
  );
  const RUNNER = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../src/run-ablation.ts'),
    'utf8',
  );

  it('has all four cells of the 2x2 — the shipped one being the baseline row it already had', () => {
    expect(ROWS_SRC, 'the channel OFF').toContain('latWeight: 0');
    expect(ROWS_SRC, 'the floor removed').toContain('latMinRise: 1');
    expect(ROWS_SRC, 'and both, to separate the two knobs from their interaction').toContain(
      'latWeight: 0, latMinRise: 1',
    );
    // The shipped cell is the baseline, so it must still hold the shipped weight.
    expect(formatAblationConfigLine(ALL_OFF)).toContain(`latWeight=${DEFAULT_LAT_WEIGHT}`);
  });

  it('holds the flags IDENTICAL across the numeric rows, so a difference is the weight', () => {
    // The rows spread a NAMED constant. A row that differed in a flag would attribute that flag's effect to a
    // weight, which is the one thing a numeric ablation must not do.
    //
    // THIS TEST USED TO COUNT THE SPREAD GLOBALLY and expect three. A previous revision added a second numeric group
    // and made the global count six, which is a correct failure of an assertion whose encoding had stopped
    // describing the group it names. The property is per-GROUP, and the group is identified by its overrides:
    //
    // **A previous revision found the encoding wrong in the other direction.** It was written as an adjacent
    // `flags: { ... }, overrides: { ... }` pair, and the corpus rows name `latencyView` in the gap between the
    // two — so those three rows were matched by their predecessors' patterns and released from the assertion
    // entirely, and the row added in 88 would have been released the same way. The property is per-ROW, so it is
    // asked of each row's own literal rather than of an adjacency in the file.
    const rows = batteryRows(ROWS_SRC);
    // Non-vacuity: an extraction that found nothing would satisfy the loop below by never entering it.
    expect(rows.length).toBeGreaterThan(20);
    const knobRows = rows.filter((row) => row.overrides !== undefined);
    expect(knobRows.length, 'rows that vary a knob').toBeGreaterThan(5);
    for (const row of knobRows) {
      // A NAMED constant, so what the row differs in is enumerable from the file rather than retyped at the row.
      expect(row.flags, `${row.label} must spread a named flag constant`).toMatch(
        /^\{ \.\.\.[A-Z_]+FLAGS/,
      );
    }
    // And the rows varying a NUMBER start from the all-off set, so the movement cannot be a flag's. The split is
    // by what the row VARIES and not by which group it sits in: `prismPooling` is a form selector rather than a
    // number, and its two rows name the PRISM constants.
    for (const row of knobRows.filter((r) => !/prismPooling/.test(r.overrides!))) {
      expect(row.flags, `${row.label}: a numeric row must spread ALL_OFF_FLAGS`).toBe(
        '{ ...ALL_OFF_FLAGS }',
      );
    }
    // And the population is pinned WITH its composition named, so a row forces a decision instead of silently
    // joining a group whose flags nobody re-checked: three for the propagation channel's weight x floor 2x2,
    // three for the corpus rows that rank on another view of `edgeLatency` — which change the INPUT rather than
    // a weight, and must therefore hold the engine's flags identical for the same reason the six above do — and
    // one for the CROSSED cell of the 2x2 over {corpus, floor}, which names its view AND its floor.
    expect(ROWS_SRC.split('flags: { ...ALL_OFF_FLAGS }').length - 1, '10 numeric rows').toBe(10);
    expect(ROWS_SRC, 'and it is defined once').toContain(
      'export const ALL_OFF_FLAGS: FeatureFlags = {',
    );
  });

  it('threads the override through the container factory, not only through the printed line', () => {
    // A line that states an override the engine never received is worse than no line: it is a false record.
    expect(RUNNER).toContain('buildContainer(config.flags, config.overrides)');
    expect(RUNNER).toContain('buildAblationEngineOptions(flags, overrides)');
    // The sweep's own construction site names BOTH dimensions of its axis, so a column cannot be
    // measured at a configuration its label does not describe.
    expect(RUNNER).toContain('prismWeight: point.weight');
    expect(RUNNER).toContain('prismPooling: point.pooling');
  });

  it('attaches BOTH direction inputs, so a weight on either is measurable', () => {
    // The defect this test was written for: the loader attached `failedTraceEdges` and never `edgeLatency`,
    // so the shipped `latWeight` multiplied an empty map in every row — and a weight times an empty map is
    // zero whether the term is useful or not.
    //
    // It used to assert the runner's own INLINE attachment, including that it derived both fields from one
    // streaming pass. That attachment is now in the one corpus owner this runner shares with the golden path,
    // which is a stronger guarantee than the inline one: the two cannot drift, because there is one of them.
    // The owner's composition — in-memory `edgeLatency`, streaming `failedTraceEdges`, deliberately not
    // unified because `latWeight` multiplies the capped one — is pinned in `corpus-assembly.test.ts`.
    expect(RUNNER).toContain('assembleRCAEvalCase(');
    expect(RUNNER).toContain('augmentFromTraces: true');
    expect(RUNNER, 'the runner no longer assembles the corpus itself').not.toContain(
      'countDirectionalInputs(',
    );
    expect(RUNNER).not.toContain('countFailedTraceEdges(');
  });

  it('reports the coverage of those inputs, so a zero can be read as starved or inert', () => {
    expect(RUNNER).toContain('summarizeDirectionalCoverage(bundle.cases)');
    expect(RUNNER).toContain('formatDirectionalCoverage(');
  });

  it('carries the pooling rows as the additive rows’ SIBLINGS, flags and all', () => {
    // Source-shape, read from `ablation-rows.ts` — the file that owns the rows since a previous revision. The runner
    // calls `main()` at import time, so a row is only ever checkable as text or through the table's own module. The rows exist because the
    // pooling axis was unmeasured, and they must differ from their additive siblings in the POOLING
    // and in nothing else: a row that retyped twelve booleans would attribute a flag's effect to the
    // pooling, which is the one thing a single-knob ablation must not do.
    expect(ROWS_SRC).toContain('const PRISM_ONLY_FLAGS: FeatureFlags = {');
    expect(ROWS_SRC).toContain('const PRODUCTION_PRISM_FLAGS: FeatureFlags = {');
    const spills = ROWS_SRC.split('flags: { ...PRISM_ONLY_FLAGS }').length - 1;
    const production = ROWS_SRC.split('flags: { ...PRODUCTION_PRISM_FLAGS }').length - 1;
    expect(spills, 'the isolated-signal row and its pooling sibling').toBe(2);
    expect(production, 'the production-configuration row and its pooling sibling').toBe(2);
    expect(ROWS_SRC.split("overrides: { prismPooling: 'conjunctive' }").length - 1).toBe(2);
    // And the two named constants really are the rows they claim to be — read from the SOURCE rather
    // than transcribed, so the siblings are the runner's own flags and not a second copy of them.
    expect(ROWS_SRC).toMatch(
      /const PRISM_ONLY_FLAGS: FeatureFlags = \{\s*\.\.\.ALL_OFF_FLAGS,\s*prismSignal: true,\s*\}/,
    );
    expect(ROWS_SRC).toMatch(
      /const PRODUCTION_PRISM_FLAGS: FeatureFlags = \{\s*\.\.\.ALL_OFF_FLAGS,\s*logSignal: true,\s*traceSignal: true,\s*rankNormalization: true,\s*prismSignal: true,\s*\}/,
    );
    // The production flags are the shipped configuration's, so the row's label is a claim the source
    // supports: `logWeight = 1`, `traceWeight = 1` and rank normalisation are what the nine cells run.
    expect(
      formatAblationConfigLine({
        ...ALL_OFF,
        logSignal: true,
        traceSignal: true,
        rankNormalization: true,
        prismSignal: true,
      }),
    ).toContain('logWeight=1');
  });
});

describe('the sweep axis is two-dimensional, and its first column is the shipped configuration', () => {
  // Source-shape, because the runner calls `main()` at import time. What these fences hold is the
  // property the frontier depends on: the axis's FIRST column IS the baseline — the shipped weight with
  // the shipped pooling — because the whole output of the sweep is "no cell fell below the baseline",
  // and a frontier measured against any other configuration describes a run nobody ships. The pure
  // analyzer refuses a misordered axis at run time; these make the mistake unreachable at the source.
  //
  // The reader is per-describe rather than shared, matching the sibling block below: a hoisted constant
  // would have to be read at module scope, before the suite's own setup runs.
  const RUNNER = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../src/run-ablation.ts'),
    'utf8',
  );

  it('leads the pooling list with the SHIPPED pooling, so the first column is the baseline', () => {
    // `PRISM_SWEEP_WEIGHTS` starts at 0 and the weights are mapped in order, so the axis's first point
    // is (0, <first pooling>). The shipped pooling must therefore LEAD this list.
    expect(RUNNER).toMatch(
      /const PRISM_SWEEP_POOLINGS: readonly PrismPooling\[\] = \[DEFAULT_PRISM_POOLING, 'conjunctive'\]/,
    );
    // …and the ladder must still start at zero, which is what makes the shipped column the FIRST one.
    expect(RUNNER).toMatch(/const PRISM_SWEEP_WEIGHTS = \[0,/);
  });

  it('builds the axis as the cross product, so every pooling is measured at every weight', () => {
    // A pooling measured at only some weights would make the frontier's "best point" a comparison
    // between two different ladders rather than between two configurations at one weight.
    expect(RUNNER).toMatch(
      /const PRISM_SWEEP_AXIS: readonly AxisPoint\[\] = PRISM_SWEEP_POOLINGS\.flatMap\(\(pooling\) =>\s*PRISM_SWEEP_WEIGHTS\.map\(\(weight\) => axisPoint\(weight, pooling\)\),\s*\);/,
    );
    // Both dimensions reach the engine at the CONSTRUCTION site, not only the weight.
    expect(RUNNER).toContain('prismWeight: point.weight');
    expect(RUNNER).toContain('prismPooling: point.pooling');
    // The old 1-D construction — a container built from a bare weight — must be gone, or the axis
    // would still be one column per weight with the pooling inherited by omission. That omission is
    // exactly the defect the enrolment repaired, so its return is worth a fence.
    expect(RUNNER).not.toMatch(/buildContainer\(PRISM_SWEEP_FLAGS, \{ prismWeight: weight \}\)/);
    expect(RUNNER).not.toMatch(/analyzePrismSweep\(PRISM_SWEEP_WEIGHTS/);
  });

  it('asserts the no-op control from the DATA, not from the construction', () => {
    // `prismWeight = 0` multiplies the signal away whatever the pooling, so the two weight-0 columns
    // must agree. The sweep prints that comparison rather than trusting it: if the pooling ever
    // reached the ranking at weight zero, a column would be a configuration other than its label.
    expect(RUNNER).toContain('no-op control');
    expect(RUNNER).toMatch(/r\.point\.weight === 0/);
  });

  it('names the pooling in the best-point report, because the weight alone is now ambiguous', () => {
    // Two configurations share every weight on this axis; a report that printed only the weight would
    // be ambiguous between one that can regress and one that does not.
    expect(RUNNER).toContain('prismPooling=${b.point.pooling}');
    expect(RUNNER).toContain('${b.point.label}');
  });

  it('states the AVG/CW rule AS A RULE, and never as a list of the suites that satisfy it', () => {
    // The header line used to read "…which is RE1 alone". The run that corrected RE2's corpus falsified it:
    // RE2's AVG and CW both read 83.7% with all six fault types at 45 case-reps, so the suite the
    // parenthetical excluded turned out to be a second counter-example. A NAMED answer to a population
    // question goes stale the next time the population moves; the rule does not.
    //
    // THE CHECK READS COMMENTS-STRIPPED SOURCE, and it has to. Its first version asserted on the raw text and
    // FAILED twice over — on the comment directly above it, which quotes the phrase it exists to forbid, and
    // then on the block JSDoc of the constant that replaced it, which quotes it too. The same thing is already
    // in the register (the workflow sampler check matched the comment explaining why the flag was removed), so
    // the repair is general: strip both comment forms first, and then a text assertion is an assertion about
    // the STATEMENT rather than about the prose that describes it.
    const code = stripComments(RUNNER);
    expect(code).not.toContain('which is RE1 alone');
    // And ONE owner, with both renderings reading it: a second hand-written copy of this fact is exactly the
    // defect being repaired, so its return is a failure rather than an omission.
    expect(code.match(/const FOLD_CONVENTIONS/g)?.length, 'one definition').toBe(1);
    expect(
      code.match(/for \(const line of FOLD_CONVENTIONS\)/g)?.length,
      'two renderings read it',
    ).toBe(2);
    expect(code).toMatch(/coincide exactly when every fault type holds the same case count/);
    expect(code, 'and it points at the evidence').toContain('print that count');
  });

  it('states the unit of the per-fault-type count, and keeps its cause in view', () => {
    // The table's `(n)` is a CASE-REP count, because `perFaultType` is allocated outside the repetition loop
    // and accumulated inside it — so after three repetitions every entry holds `3 x cases`. The loader prints
    // `N cases` for the same system a few lines above, so two quantities differing by exactly REPETITIONS were
    // printed under one word. This is the repository's own law ("two instruments may not share one word")
    // arriving at the artifact the register quotes its sample sizes from: capped RE2 read `27/27/27/27/24/18`,
    // which is 9/9/9/9/8/6 cases at three repetitions.
    //
    // The ORDER is asserted, not just the label: the label would stay true if someone moved the allocation
    // inside the loop and forgot to say so, so the fence pins the cause as well as the statement.
    const declaration = RUNNER.indexOf('const perFaultType = new Map<');
    const repLoop = RUNNER.indexOf('for (let rep = 0; rep < REPETITIONS; rep++)');
    expect(declaration, 'the accumulator is declared').toBeGreaterThan(-1);
    expect(repLoop, 'the repetition loop is present').toBeGreaterThan(-1);
    expect(
      declaration,
      'and it is declared OUTSIDE the repetition loop, which is why (n) is a case-rep count',
    ).toBeLessThan(repLoop);
    // So the unit MUST be stated where the table is printed — the one place a reader reconciles it with the
    // `N cases` line — and it must name both the factor and its source rather than only the word.
    // …and the ARTIFACT carries the unit too, because a JSON reader has no header. An entry named `cases`
    // holding `REPETITIONS x cases` is a label that disagrees with its own value, and it is the shape that
    // misled one reading of `ablation-results.json` by a factor of three before the console header was compared
    // against it. Both the declared type and the serializer are pinned: a rename in one place only would put the
    // two back into disagreement without failing anything.
    expect(RUNNER).toContain('perFaultType: Map<string, { caseReps: number; accuracy: number }>');
    expect(RUNNER).not.toMatch(/perFaultType[^\n]*\{ cases: number/);
    expect(RUNNER).toContain('(n) = case-reps: cases x REPETITIONS');
    expect(RUNNER).toMatch(/cases x REPETITIONS \(\$\{REPETITIONS\}\)/);
  });
});

describe('the row that IS the published configuration, and the label that was not', () => {
  /** The runner's source, for the same reason the block above reads it: `main()` runs at import time. */
  const RUNNER_SRC = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../src/run-ablation.ts'),
    'utf8',
  );
  /** The row table's source — the file that owns the rows since a previous revision. */
  const ROWS_SRC = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../src/ablation-rows.ts'),
    'utf8',
  );
  // Two levels up: this file lives in `benchmarks/__tests__`, and the workflow is at the repository root.
  const WORKFLOW_SRC = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../.github/workflows/benchmark-rcaeval.yml',
    ),
    'utf8',
  );

  it('states the published configuration as ONE point, which is what moving the pin into the engine bought', () => {
    // The defect this replaces was a per-suite pin: `traceWeight` was 1 on RE3 because the dispatch said so and
    // 0 on the other two because the runner default said so, so no single flag vector could be "production" and
    // the row that looked like it was production was a THREE-flag row with every ranking signal at zero. With
    // the pin inside `DEFAULT_TRACE_WEIGHT` the published configuration is one vector, and the assertion below
    // is what makes a second suite dependence impossible to introduce silently.
    expect(productionFlags('re1')).toEqual(productionFlags('re3'));
    expect(productionFlags('re2')).toEqual(productionFlags('re3'));
    for (const suite of ['re1', 're2', 're3'] as const) {
      const flags = productionFlags(suite);
      expect(flags.logSignal, `${suite}: logWeight is 1 everywhere`).toBe(true);
      expect(flags.traceSignal, `${suite}: traceWeight is 1 everywhere`).toBe(true);
      expect(flags.rankNormalization, `${suite}: rank normalisation is ON`).toBe(true);
      expect(flags.prismSignal, `${suite}: prismWeight is the shipped 0`).toBe(false);
      expect(flags.collisionSignal, `${suite}: collisionWeight is the shipped 0`).toBe(false);
      expect(flags.topoSignal, `${suite}: topoWeight is the shipped 0`).toBe(false);
      expect(flags.suppressDemandMetrics, `${suite}: the demand guard ships ON`).toBe(true);
      // Two signals, rank normalisation and the demand guard: four of the thirteen are true, against twelve in
      // the row the artifact used to call the stack.
      expect(Object.values(flags).filter(Boolean), `${suite}: four on`).toHaveLength(4);
    }
  });

  it('no longer pins the weight in the workflow, because the engine owns it now', () => {
    // The pin used to be a fact of `benchmark-rcaeval.yml`: exactly one literal `--trace-weight 1`, in the guard
    // block that precedes the RE3 command. It moved into `DEFAULT_TRACE_WEIGHT`, and the measurement that moved
    // it is a nine-cell A/B on that constant. What is asserted here is the absence — a dispatch that restated
    // the value would be a SECOND owner of the published configuration, which is the defect rather than the fix.
    const lines = WORKFLOW_SRC.split('\n');
    const pinLines = lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => /RANKING_ARG\+=\(--trace-weight 1\)/.test(line));
    expect(pinLines, 'no hard-coded trace pin survives in the workflow').toHaveLength(0);
    // The input still exists and still forwards an explicit value: it is how an ABLATION states the other arm.
    expect(WORKFLOW_SRC).toContain('--trace-weight "${{ inputs.trace_weight }}"');
    const otherPins = lines.filter((line) => /--(log|topo|prism|collision)-weight 1\b/.test(line));
    expect(otherPins, 'no other signal is pinned by a literal').toEqual([]);
  });

  it('answers the production question by FLAGS, never by a label', () => {
    expect(isProductionFlags(productionFlags('re2'), 're2')).toBe(true);
    expect(isProductionFlags(productionFlags('re1'), 're1')).toBe(true);
    expect(isProductionFlags(productionFlags('re3'), 're3')).toBe(true);
    // One vector serves every suite, so a vector that is production for one suite IS production for the others —
    // the separation the old per-suite pin bought is gone by construction, which is the point of the move.
    expect(isProductionFlags(productionFlags('re1'), 're3')).toBe(true);
    expect(isProductionFlags(productionFlags('re3'), 're2')).toBe(true);
    // A row that differs only in the switch nobody watches is not production either: the comparison is over
    // EVERY member, which is the rule the docblock states and this asserts.
    expect(isProductionFlags({ ...productionFlags('re3'), riseSignal: true }, 're3')).toBe(false);
    // A suite-less filter ('all') has no published configuration to name, and the caller is a `find` over the
    // battery, so "no row is production here" has to be an answer rather than a throw.
    expect(isProductionFlags(productionFlags('re3'), 'all')).toBe(false);
  });

  it('carries ONE production row and one single-flag counterfactual per term it prices', () => {
    const claimed = PRODUCTION_ROWS.flatMap((row) => row.suites);
    expect([...claimed].sort(), 'every suite is claimed exactly once').toEqual([
      're1',
      're2',
      're3',
    ]);
    for (const row of PRODUCTION_ROWS) {
      for (const suite of row.suites) {
        expect(row.flags, `${row.label} is production for ${suite}`).toEqual(
          productionFlags(suite),
        );
      }
    }
    expect(PRODUCTION_ROWS.map((row) => row.label)).toEqual([
      'PRODUCTION (log + trace + rank)',
      'PRODUCTION LESS TRACE (log + rank)',
      'PRODUCTION LESS LOG (trace + rank)',
      'PRODUCTION LESS RANK (log + trace)',
    ]);
    // Every counterfactual claims NO suite: it is not the published configuration of anything, and a row that
    // claimed one would be reported as production while measuring the other arm.
    for (const row of PRODUCTION_ROWS.slice(1)) expect(row.suites).toEqual([]);
    // Each is a SINGLE-flag pair with production, and no two price the same flag — that is what lets the
    // battery answer "what does this term buy" at all, and it is why the list is grown here rather than in the
    // runner, where a second copy of the vector would drift.
    const priced = PRODUCTION_ROWS.slice(1).map((row) =>
      (Object.keys(PRODUCTION_ROWS[0]!.flags) as Array<keyof AblationFeatureFlags>).filter(
        (key) => PRODUCTION_ROWS[0]!.flags[key] !== row.flags[key],
      ),
    );
    for (const differing of priced) expect(differing).toHaveLength(1);
    expect(priced.flat().sort()).toEqual(['logSignal', 'rankNormalization', 'traceSignal']);
  });

  it('prints the production row differently from the other rows, and says which one it is', () => {
    // The statement has to reach the ARTIFACT, not only the flag table: the defect was an artifact in which no
    // row was identified as the shipped engine, so the annotation is part of the repair.
    const code = stripComments(RUNNER_SRC);
    expect(code).toContain('this row IS the published configuration for this suite');
    // The anchor of every Δ is that row, resolved by flags and per suite — and the artifact says which anchor
    // it used, including the case where there is none.
    expect(code).toMatch(/const productionRun = allRuns\.find/);
    expect(code).toMatch(/isProductionFlags\(run\.flags, suiteKey\)/);
    expect(code).toContain('Δ anchor:');
    expect(code).toContain('is NOT a contribution over production');
    // The anchor is `productionRun`, not `allRuns[0]`: a fallback that silently returned to the stripped control
    // would restore the defect with the annotation still in place.
    expect(code).toMatch(/const baseline = productionRun \?\? allRuns\[0\]!/);
  });

  it('no longer ships a row that claims to be the whole stack while turning on a subset', () => {
    // The defect, stated as what it did rather than as what it was called: `FULL STACK (all ON)` turned on
    // `collisionAggregation`, `extraTraceValidation` and `selfLearning`, with `collisionWeight`, `topoWeight`,
    // `logWeight`, `traceWeight`, `riseWeight` and `prismWeight` all at 0 — and measured value-identical to
    // `BASELINE (flags OFF)` in every fault-type column of all three systems on both RE1 and RE3: the eight-row
    // legacy cluster is one distinct value-string across all six system blocks, 224 cells.
    //
    // A previous revision removed the second of those rows too, and for a sharper reason: `LEGACY FLAGS ON (3 of 12)`
    // named three flags of which one (`selfLearning`) reached no constructor argument, so its third flag was a
    // word. With that flag gone the row is `+Collision+Trace` under a second name, and a duplicate row is a
    // measurement reported twice.
    const code = stripComments(ROWS_SRC);
    expect(code, 'the label that lied').not.toContain('FULL STACK');
    expect(code, 'the rows come from their owner').toContain('...PRODUCTION_ROWS.map');
    // And the corner of the cube is measured under a name that states how many flags it turns on.
    expect(code).toContain('ALL ELEVEN FLAGS ON (cube corner)');
    expect(code, 'the two-flag row under a three-flag name is gone').not.toContain(
      'LEGACY FLAGS ON',
    );
  });

  it('renders the production vector and its counterfactual as the configurations they are', () => {
    const re3 = formatAblationConfigLine(productionFlags('re3'));
    expect(re3).toContain('logWeight=1');
    expect(re3).toContain('traceWeight=1');
    expect(re3).toContain('rankNormalization=true');
    expect(re3).toContain('prismWeight=0');
    const re1 = formatAblationConfigLine(productionFlags('re1'));
    expect(re1).toContain('traceWeight=1');
    // The counterfactual is the only row that renders a zero here, and it renders it because it states the
    // OTHER arm rather than because a suite inherits a different default.
    expect(formatAblationConfigLine(PRODUCTION_ROWS[1]!.flags)).toContain('traceWeight=0');
    // The engine arguments follow the flags, which is the mapping the artifact is read through.
    expect(buildAblationEngineOptions(productionFlags('re3')).signals.traceWeight).toBe(1);
    expect(buildAblationEngineOptions(productionFlags('re2')).signals.traceWeight).toBe(1);
  });
});

describe('the repetition record is a measurement, not a placeholder', () => {
  /**
   * Source-shape, for the reason every block in this file reads the runner instead of importing it:
   * `main()` runs at import time, so the battery's own arithmetic can only be fenced as text plus the
   * owner's behaviour.
   *
   * The defect this fences was live for the entire life of the field: `reps` was declared "individual
   * repetitions for stddev" and filled from a local `let repA1 = 0` that **nothing ever incremented**, so
   * every configuration of every suite recorded `reps: [0, 0, 0]`. It survived because a zero is a
   * plausible measurement — a run where every case failed looks exactly like it — and because no test read
   * the field. Two properties are pinned: the accumulator is GONE (so it cannot be forgotten again), and
   * the replacement folds per-repetition cells through the suite-accuracy owner, which cannot express a
   * mean without the cases it was taken over.
   */
  const RUNNER = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../src/run-ablation.ts'),
    'utf8',
  );

  it('holds no hand-rolled per-repetition accumulator', () => {
    // The declaration is what is fenced, not the word: the docblock in the runner explains what was removed
    // and names it, and a census that read raw text would forbid its own explanation.
    expect(RUNNER, 'the dead accumulator must not come back').not.toMatch(/repA1\s*(\+=|=)/);
  });

  it('folds each repetition from its own cells, through the owner of the fold', () => {
    expect(RUNNER).toContain('const repCells: AccuracyCell[] = []');
    expect(RUNNER).toContain('repCells.push({ accuracy: result.avgTop1, cases: cellCases })');
    expect(RUNNER).toContain('reps.push(caseWeightedMean(repCells))');
  });

  it('states the unit of the field the artifact carries', () => {
    // A JSON reader has no header, and `reps` is read beside `publishedA1` — so the field's docblock has to
    // say which of the two conventions its three numbers are in.
    expect(RUNNER).toContain('Top-1 of each repetition, case-weighted');
  });
});
