/**
 * The specification for the discriminator screen.
 *
 * The distinguishing specs here are not about the arithmetic: they are about the three
 * disciplines the module claims — the features cannot see the label, the reported net is
 * HELD OUT, and a conflict that no feature resolves is reported as such rather than fitted
 * into existence.
 */

import { describe, expect, it } from 'vitest';

import { formatFSE26Diagnostic } from '../../src/kinetic/benchmarks/index.js';
import {
  DEFAULT_HTTP_DOMINANCE_THRESHOLD,
  DEFAULT_ONSET_SHAPE,
  DEFAULT_TEMPORAL_WEIGHT,
} from '../../src/tree/index.js';

import { parseDiagnosticDump } from '../src/fse26-diagnose-analyze.js';
import type { CaseOutcome } from '../src/fse26-discriminator.js';
import {
  DISCRIMINATOR_FEATURES,
  boundedReweightConfigs,
  caseOutcomes,
  configDeltas,
  discriminatorConfigs,
  discriminatorScreen,
  evaluateRule,
  fitStump,
  foldOf,
  formatDiscriminatorReport,
  termPreservingMenu,
} from '../src/fse26-discriminator.js';
import type { TermOracleOptions } from '../src/fse26-term-oracle.js';

const OPTS: TermOracleOptions = {
  logWeight: 1,
  latWeight: 0.561495,
  latFloor: 10.3,
  dominance: DEFAULT_HTTP_DOMINANCE_THRESHOLD,
  dominanceGrid: [],
  poolWeight: 0.0679,
  // The shipped pair: this file's expectations are about the discriminator's folds, and
  // the configuration it reads is the one the engine actually ran.
  temporalWeight: DEFAULT_TEMPORAL_WEIGHT,
  onsetShape: DEFAULT_ONSET_SHAPE,
};

/** One rendered block, in the shape the producer writes it. */
function block(
  specs: readonly {
    serviceId: string;
    selfAnomaly?: number;
    logScore?: number;
    latRise?: number;
    dominant?: string;
  }[],
  overrides: {
    datapack?: string;
    faultType?: string;
    groundTruth?: readonly string[];
    topPredictions?: readonly string[];
  } = {},
): string {
  const n = specs.length;
  const services = specs.map((spec, index) => ({
    serviceId: spec.serviceId,
    metricNames: ['cpu'],
    dominantMetric: spec.dominant ?? 'cpu',
    selfAnomaly: spec.selfAnomaly ?? (n < 2 ? 1 : (n - 1 - index) / (n - 1)),
    logScore: spec.logScore ?? 0,
    failedEdgeScore: 0,
    failedEdgeRecords: 0,
    latRise: spec.latRise,
    latEdges: 0,
    errorCount: 0,
    fatalCount: 0,
    logicExceptionCount: 0,
    httpExceptionCount: 0,
    sampleErrorMessages: [],
    exceptionClasses: [],
    metricOutcomes: undefined,
  }));
  services.sort((a, b) => b.selfAnomaly - a.selfAnomaly);
  return formatFSE26Diagnostic({
    datapack: overrides.datapack ?? 'dp-1',
    faultType: overrides.faultType ?? 'JVMMemoryStress',
    groundTruthServices: [...(overrides.groundTruth ?? ['ts-root'])],
    services,
    topPredictions: [...(overrides.topPredictions ?? [])],
    logSignalMode: 'logicHttp',
  });
}

/** A hand-built outcome, so the fitting specs do not depend on the reconstruction. */
function outcome(
  datapack: string,
  covered: readonly string[],
  features: Readonly<Record<string, number | undefined>> = {},
  faultType = 'JVMMemoryStress',
): CaseOutcome {
  return { datapack, faultType, covered, features };
}

describe('discriminatorConfigs', () => {
  it('names the shipped configuration as a point of the same menu', () => {
    const configs = discriminatorConfigs(OPTS);
    expect(configs.map((config) => config.name)).toEqual([
      'log only',
      'metric only',
      'lat only',
      'shipped',
    ]);
    // The shipped point carries the run's own weights, so a rule that "chooses shipped" is
    // choosing the configuration under test and not a lookalike.
    expect(configs.at(-1)).toEqual({ name: 'shipped', logWeight: 1, latWeight: 0.561495 });
  });
});

describe('DISCRIMINATOR_FEATURES — the label is not reachable', () => {
  it('gives the same feature vector for two cases that differ ONLY in their ground truth', () => {
    // The discipline, made behavioural: a feature that could tell the two apart would be a
    // feature that read the answer, and every number fitted on it would be circular.
    const caseA = parseDiagnosticDump(
      block(
        [
          { serviceId: 'ts-a', selfAnomaly: 0.9, logScore: 0.5, latRise: 100 },
          { serviceId: 'ts-b', selfAnomaly: 0.4, dominant: 'k8s.pod.phase' },
        ],
        { datapack: 'same', groundTruth: ['ts-a'], topPredictions: ['ts-a'] },
      ),
    )[0]!;
    const caseB = parseDiagnosticDump(
      block(
        [
          { serviceId: 'ts-a', selfAnomaly: 0.9, logScore: 0.5, latRise: 100 },
          { serviceId: 'ts-b', selfAnomaly: 0.4, dominant: 'k8s.pod.phase' },
        ],
        { datapack: 'same', groundTruth: ['ts-b'], topPredictions: ['ts-a'] },
      ),
    )[0]!;

    for (const feature of DISCRIMINATOR_FEATURES) {
      expect(feature.name).toBeTruthy();
      expect(Number.isFinite(feature.of(caseA))).toBe(true);
      expect(feature.of(caseA)).toBe(feature.of(caseB));
    }
  });

  it('declares every feature by name, so a rule can be printed', () => {
    expect(DISCRIMINATOR_FEATURES.map((feature) => feature.name)).toEqual([
      'n',
      'metricTopGap',
      'metricSpread',
      'logCoverage',
      'latCoverage',
      'poolCoverage',
      'predictedIsTop',
      'predictedAnomaly',
    ]);
  });
});

describe('caseOutcomes', () => {
  it('records which configurations name a root, and the feature vector', () => {
    const cases = parseDiagnosticDump(
      block(
        [
          { serviceId: 'ts-root', selfAnomaly: 0.9 },
          { serviceId: 'ts-other', selfAnomaly: 0.1 },
        ],
        { datapack: 'easy', groundTruth: ['ts-root'], topPredictions: ['ts-root'] },
      ),
    );
    const [one] = caseOutcomes(cases, OPTS);

    expect(one!.datapack).toBe('easy');
    // The root is the top anomaly, so every configuration that ranks by it names the root.
    expect(one!.covered).toContain('shipped');
    expect(one!.features['metricTopGap']).toBeCloseTo(0.8, 9);
    expect(one!.features['predictedIsTop']).toBe(1);
  });

  it('skips a case with no acceptable root rather than counting it as covered by none', () => {
    const cases = parseDiagnosticDump(block([{ serviceId: 'ts-a' }], { groundTruth: [] }));
    expect(caseOutcomes(cases, OPTS)).toEqual([]);
  });
});

describe('configDeltas — the two populations a rule must separate', () => {
  it('partitions the cases into fixed, broken and neutral', () => {
    const outcomes = [
      outcome('a', ['shipped']),
      outcome('b', ['log only']),
      outcome('c', ['shipped', 'log only']),
      outcome('d', []),
    ];
    const [delta] = configDeltas(outcomes);

    expect(delta!.config).toBe('log only');
    expect(delta!.fixed).toEqual(['b']);
    expect(delta!.broken).toEqual(['a']);
    // A case both configurations get right, another neither gets: where the choice is moot.
    expect(delta!.neutral).toBe(2);
  });
});

describe('foldOf', () => {
  it('is deterministic, in range, and spreads over the folds', () => {
    const names = Array.from({ length: 200 }, (_, index) => `ts0-case-${index}`);
    const first = names.map((name) => foldOf(name, 5));
    expect(first).toEqual(names.map((name) => foldOf(name, 5)));
    expect(first.every((fold) => fold >= 0 && fold < 5)).toBe(true);
    expect(new Set(first).size).toBe(5);
  });
});

describe('fitStump', () => {
  it('finds the threshold that separates the fixed cases from the broken ones', () => {
    // `metricTopGap` is large exactly on the cases the alternative fixes, and small on the
    // cases it breaks, so a threshold exists and the fit must find it.
    const outcomes = [
      outcome('f1', ['log only'], { metricTopGap: 0.9 }),
      outcome('f2', ['log only'], { metricTopGap: 0.8 }),
      outcome('b1', ['shipped'], { metricTopGap: 0.1 }),
      outcome('b2', ['shipped'], { metricTopGap: 0.2 }),
    ];
    const choice = fitStump(outcomes, 'log only');

    expect(choice?.feature).toBe('metricTopGap');
    expect(choice?.direction).toBe(1);
    expect(choice!.threshold).toBeGreaterThan(0.5);
    expect(evaluateRule(outcomes, choice!).net).toBe(2);
  });

  it('returns nothing when no threshold has a positive net', () => {
    // The populations overlap: whatever threshold is chosen, every fix is paid for.
    const outcomes = [
      outcome('a', ['log only'], { n: 1 }),
      outcome('b', ['shipped'], { n: 1 }),
      outcome('c', ['log only'], { n: 2 }),
      outcome('d', ['shipped'], { n: 2 }),
    ];
    expect(fitStump(outcomes, 'log only')).toBeUndefined();
  });
});

describe('evaluateRule', () => {
  it('leaves a case the rule does not fire on with the baseline', () => {
    const outcomes = [outcome('a', ['shipped'], { n: 0 }), outcome('b', ['log only'], { n: 9 })];
    const choice = { config: 'log only', feature: 'n', threshold: 5, direction: 1 } as const;

    // `unmeasured` is part of the report rather than absorbed into the two counters: a case the rule cannot
    // CLASSIFY has not been left with the baseline, it has not been decided, and a feature that is undetermined
    // exactly on the cases a rule would have broken would otherwise read as a clean rule.
    expect(evaluateRule(outcomes, choice)).toEqual({
      fixed: 1,
      broken: 0,
      net: 1,
      unmeasured: 0,
    });
  });
});

describe('discriminatorScreen — the net must be held out', () => {
  it('reports a POSITIVE held-out net when a feature really separates', () => {
    // Sixteen cases, one fold-worth distinguishable by the feature: the rule fitted on the
    // other folds has to carry over, so this measures generalisation and not the fit.
    const outcomes = Array.from({ length: 20 }, (_, index) =>
      index % 2 === 0
        ? outcome(`fix-${index}`, ['log only'], { metricTopGap: 0.9 })
        : outcome(`keep-${index}`, ['shipped'], { metricTopGap: 0.1 }),
    );
    const screen = discriminatorScreen(outcomes, 5);

    expect(screen.folds).toBe(5);
    expect(screen.baselineCorrect).toBe(10);
    expect(screen.oracleCeiling).toBe(20);
    expect(screen.rules[0]!.config).toBe('log only');
    expect(screen.rules[0]!.heldOutNet).toBe(10);
    // The same fit scores higher on the data it saw, which is exactly why the held-out
    // number is the one the report leads with.
    expect(screen.rules[0]!.inSampleNet).toBe(10);
  });

  it('reports NO positive net when the two populations share their feature values', () => {
    const outcomes = [
      outcome('a', ['log only'], { metricTopGap: 0.5 }),
      outcome('b', ['shipped'], { metricTopGap: 0.5 }),
      outcome('c', ['log only'], { metricTopGap: 0.5 }),
      outcome('d', ['shipped'], { metricTopGap: 0.5 }),
    ];
    const screen = discriminatorScreen(outcomes, 2);

    expect(screen.rules[0]!.heldOutNet).toBeLessThanOrEqual(0);
    expect(formatDiscriminatorReport(screen)).toContain('no rule beats the baseline');
  });

  it('scores a fold whose training set chose no rule as zero, not as absent', () => {
    // A fold with no positive training net leaves its cases with the baseline; skipping the
    // fold instead would let a rule's net be reported from the folds that happened to work.
    // Twenty cases with a CONSTANT feature vector: every threshold is a coin flip, so no
    // training set finds a positive net, and the held-out total must be zero from a full
    // set of folds rather than from an empty one.
    const outcomes = Array.from({ length: 20 }, (_, index) =>
      index % 2 === 0
        ? outcome(`fix-${index}`, ['log only'], { n: 1 })
        : outcome(`keep-${index}`, ['shipped'], { n: 1 }),
    );
    const screen = discriminatorScreen(outcomes, 4);

    expect(screen.rules[0]!.folds).toHaveLength(4);
    expect(screen.rules[0]!.folds.every((fold) => fold.choice === undefined)).toBe(true);
    expect(screen.rules[0]!.heldOutNet).toBe(0);
  });
});

describe('the degenerate shapes a real dump contains', () => {
  /**
   * A service row is OPTIONAL in every one of these features, and a feature that divides by
   * the candidate count has to survive a count of zero. Rendered through the real formatter
   * with no services at all, a block is still a block — and the features must return numbers
   * rather than `NaN`, because a threshold fit over `NaN` silently drops the case.
   */
  const shape = (
    overrides: Parameters<typeof block>[1] = {},
    specs: Parameters<typeof block>[0] = [],
  ) => caseOutcomes(parseDiagnosticDump(block(specs, overrides)), OPTS)[0];

  it('returns a finite feature vector for a case with NO service rows', () => {
    const one = shape({ datapack: 'empty', groundTruth: ['ts-root'], topPredictions: ['ts-root'] });

    expect(one).toBeDefined();
    // Every feature answers a NUMBER here, and that is the point of the case: a dump with no service rows has
    // no undetermined VALUE, only absent ones, so `undefined` would be the wrong answer for all of them — the
    // two absences are different and only one of them is undetermined.
    for (const feature of DISCRIMINATOR_FEATURES) {
      expect(one!.features[feature.name]).toBe(0);
    }
  });

  it('reads a prediction that names no service as 0, and one that names a missing row as 0', () => {
    const noPrediction = shape(
      { datapack: 'no-pred', groundTruth: ['ts-root'], topPredictions: [] },
      [{ serviceId: 'ts-root', selfAnomaly: 0.9 }],
    );
    const missingRow = shape(
      { datapack: 'missing', groundTruth: ['ts-root'], topPredictions: ['ts-absent'] },
      [{ serviceId: 'ts-root', selfAnomaly: 0.9 }],
    );

    // A prediction the engine made about a service its own dump does not describe is a fact
    // about the case, not a measurement: it reads as 0 rather than as `NaN`.
    expect(noPrediction!.features['predictedIsTop']).toBe(0);
    expect(missingRow!.features['predictedAnomaly']).toBe(0);
  });

  it('records the configurations that DO name the root, and omits the rest', () => {
    // Both arms of the coverage test in one fixture. Note that the metric term cannot be
    // switched OFF — every point of the menu keeps `log1p(metric)` as its base — so "log
    // only" is the metric base plus the log term, and the root has to out-score the top
    // anomaly on the LOG term alone for any configuration to name it.
    const one = shape({ datapack: 'mixed', groundTruth: ['ts-mid'], topPredictions: ['ts-top'] }, [
      { serviceId: 'ts-top', selfAnomaly: 0.9 },
      { serviceId: 'ts-mid', selfAnomaly: 0.5, logScore: 1 },
    ]);

    expect(one!.covered).toContain('log only');
    expect(one!.covered).not.toContain('metric only');
  });

  it('records an EMPTY coverage rather than omitting the case (the unreachable block)', () => {
    // A case no configuration in the menu names is not skipped: it is a row with an empty
    // coverage, which is what makes `oracleCeiling < cases` a readable statement rather
    // than a silent one. Here the log term credits the top anomaly and every other term
    // agrees with it, so the root at the bottom is out of the menu's reach.
    const one = shape(
      { datapack: 'unreachable', groundTruth: ['ts-low'], topPredictions: ['ts-high'] },
      [
        { serviceId: 'ts-high', selfAnomaly: 0.9, logScore: 1 },
        { serviceId: 'ts-low', selfAnomaly: 0.1 },
      ],
    );

    expect(one!.covered).toEqual([]);
  });
});

describe('fitStump — the direction that fires on LOW values', () => {
  it('fits a `<=` rule when the small values are the ones to switch on', () => {
    // The mirror of the `>=` spec, and a real shape: `n` being small can mean the case is
    // sparse enough that the metric-only configuration is the trustworthy one.
    const outcomes = [
      outcome('f1', ['metric only'], { n: 3 }),
      outcome('f2', ['metric only'], { n: 4 }),
      outcome('b1', ['shipped'], { n: 60 }),
      outcome('b2', ['shipped'], { n: 70 }),
    ];
    const choice = fitStump(outcomes, 'metric only');

    expect(choice?.feature).toBe('n');
    expect(choice?.direction).toBe(-1);
    expect(evaluateRule(outcomes, choice!).net).toBe(2);
  });

  it('renders a `<=` rule as such, so a reader cannot apply the wrong side', () => {
    const outcomes = [
      outcome('f1', ['metric only'], { n: 3 }),
      outcome('f2', ['metric only'], { n: 4 }),
      outcome('b1', ['shipped'], { n: 60 }),
    ];
    const text = formatDiscriminatorReport(discriminatorScreen(outcomes, 3));

    expect(text).toContain('<=');
  });
});

describe('discriminatorScreen — fewer cases than folds', () => {
  it('skips an empty test fold rather than scoring it as zero', () => {
    // With more folds than cases a fold can be empty. Scoring it as zero and scoring it as
    // absent differ in the fold COUNT, which is what a report's arithmetic is checked
    // against — so the empty fold is dropped and the count says so.
    const outcomes = [
      outcome('only-1', ['log only'], { metricTopGap: 0.9 }),
      outcome('only-2', ['log only'], { metricTopGap: 0.9 }),
    ];
    const screen = discriminatorScreen(outcomes, 5);

    expect(screen.rules[0]!.folds.length).toBeLessThan(5);
    expect(screen.rules[0]!.folds.every((fold) => fold.test > 0)).toBe(true);
  });
});

describe('formatDiscriminatorReport', () => {
  it('prints both nets per configuration, and the rule that was fitted', () => {
    const outcomes = Array.from({ length: 20 }, (_, index) =>
      index % 2 === 0
        ? outcome(`fix-${index}`, ['log only'], { metricTopGap: 0.9 })
        : outcome(`keep-${index}`, ['shipped'], { metricTopGap: 0.1 }),
    );
    const text = formatDiscriminatorReport(discriminatorScreen(outcomes, 5));

    expect(text).toContain('shipped gets 10');
    expect(text).toContain('ANY configuration gets 20');
    expect(text).toContain('held-out');
    expect(text).toContain('in-sample');
    expect(text).toContain('metricTopGap');
    expect(text).toContain('best held-out: log only net +10 (fixed 10, broken 0)');
  });

  it('names the two populations when a configuration both fixes and breaks cases', () => {
    // The conflict in miniature: the alternative fixes ten cases and breaks five, and the
    // feature separates the fixed ones from the broken ones — so the numbers printed on both
    // sides are the ones a reader has to weigh.
    const outcomes = [
      ...Array.from({ length: 10 }, (_, index) =>
        outcome(`fix-${index}`, ['log only'], { metricTopGap: 0.9 }),
      ),
      ...Array.from({ length: 5 }, (_, index) =>
        outcome(`break-${index}`, ['shipped'], { metricTopGap: 0.1 }),
      ),
      ...Array.from({ length: 5 }, (_, index) =>
        outcome(`both-${index}`, ['shipped', 'log only'], { metricTopGap: 0.5 }),
      ),
    ];
    const text = formatDiscriminatorReport(discriminatorScreen(outcomes, 5));

    expect(text).toContain('log only: fixes 10 and breaks 5');
  });

  it('states the TRADES verdict when the best rule is net-positive and still breaks cases out of sample', () => {
    // The report's most consequential sentence, and the SHIPPED measurement is an instance of it:
    // The fse26-discriminator-verdict benchmark note records `lat only` at held-out net **+13** with
    // **25 fixed / 11 broken**, and that document's the earlier record is this clause's own text ("the second half of the
    // criterion fails outright"). No fixture had ever reached it, because every fixture's best rule broke
    // nothing out of sample — so the branch that states the verdict the experiment actually produced was the
    // one branch the suite never ran.
    //
    // The fixture separates NOTHING: the fixed and the broken cases carry the same feature value, which is
    // what makes the trade structural rather than a fitting failure. No threshold between them exists, so
    // every rule that fires on the fixes fires on the breaks as well.
    const outcomes = [
      ...Array.from({ length: 16 }, (_, index) =>
        outcome(`fix-${index}`, ['log only'], { metricTopGap: 0.9 }),
      ),
      ...Array.from({ length: 8 }, (_, index) =>
        outcome(`break-${index}`, ['shipped'], { metricTopGap: 0.9 }),
      ),
    ];
    const screen = discriminatorScreen(outcomes, 5);
    const best = screen.rules[0]!;
    // The clause's precondition, asserted BEFORE the sentence it explains. Without this the text
    // assertions below would pass on a fixture that never reached the arm, which is the whole failure this
    // spec exists to close.
    expect(best.config).toBe('log only');
    expect(best.heldOutNet).toBeGreaterThan(0);
    expect(best.heldOutBroken).toBeGreaterThan(0);

    const text = formatDiscriminatorReport(screen);
    expect(text).toContain('best held-out: log only net +8 (fixed 16, broken 8)');
    expect(text).toContain('this rule TRADES cases');
    expect(text).toContain('cannot pass the kill criterion');
    expect(text).toContain('log only: fixes 16 and breaks 8 if applied to every case');
  });

  it('names no rule when a configuration breaks nothing at all, rather than naming it as breaking zero', () => {
    // The loop's skip. A configuration that fixes cases and breaks NONE is not a population a reader has to
    // weigh, and the sentence it would otherwise print ("breaks 0") is the report claiming a measurement it
    // does not have. The state is reachable whenever a configuration dominates the baseline on the case set;
    // the real corpus does not reach it — every configuration there breaks 88 to 590 cases in sample — which
    // is exactly why it is a fixture rather than a reading.
    const outcomes = [
      ...Array.from({ length: 5 }, (_, index) =>
        outcome(`fix-${index + 3}`, ['log only'], { metricTopGap: 0.9 }),
      ),
      ...Array.from({ length: 5 }, (_, index) =>
        outcome(`neutral-${index}`, ['shipped', 'log only'], { metricTopGap: 0.9 }),
      ),
    ];
    const screen = discriminatorScreen(outcomes, 5);
    // The skip's precondition is the IN-SAMPLE delta, and it is a different number from the held-out split:
    // this rule breaks nothing on any case and is still the one the report names as best.
    expect(screen.rules[0]!.delta.broken).toEqual([]);
    expect(screen.rules[0]!.heldOutNet).toBeGreaterThan(0);
    expect(screen.rules[0]!.heldOutBroken).toBe(0);

    const text = formatDiscriminatorReport(screen);
    expect(text).toContain('best held-out: log only net +5 (fixed 5, broken 0)');
    expect(text).not.toContain('if applied to every case');
    expect(text).not.toContain('TRADES cases');
  });
});

describe('a feature the case cannot answer is not a zero', () => {
  // `one.features[choice.feature] ?? 0` was the reading in both the firing test and the threshold search, and
  // `??` does not fire on a `NaN` — so a `NaN` feature stayed `NaN`, `NaN >= t` and `NaN <= t` are each false,
  // and the case was classified as "the rule did not fire". The search also collected the observed values into
  // `new Set(...)` and sorted them with `(a, b) => a - b`, which returns `NaN` for a `NaN` operand, i.e.
  // "equal" — so a threshold of `NaN`, a rule that fires on nothing, was a legal answer to `fitStump`.

  const choice = { config: 'log only', feature: 'n', threshold: 5, direction: 1 } as const;

  it('counts a case it cannot classify in `unmeasured`, and in neither of the other two', () => {
    const outcomes = [
      outcome('a', ['log only'], { n: 9 }),
      outcome('b', ['shipped'], { n: undefined }),
    ];
    // Both directions in one assertion: the case the rule FIRES on is fixed, and the case it cannot read is
    // neither fixed nor broken — the reading that matters, because a feature undetermined exactly on the cases
    // a rule would have broken must not read as a clean rule.
    expect(evaluateRule(outcomes, choice)).toEqual({
      fixed: 1,
      broken: 0,
      net: 1,
      unmeasured: 1,
    });
  });

  it('never lets the threshold search choose a threshold no value can satisfy', () => {
    const outcomes = [
      outcome('a', ['log only'], { n: undefined }),
      outcome('b', ['shipped'], { n: 3 }),
      outcome('c', ['log only'], { n: 9 }),
    ];
    const fitted = fitStump(outcomes, 'log only', ['n']);
    expect(fitted).toBeDefined();
    expect(Number.isFinite(fitted!.threshold)).toBe(true);
    // And the thresholds it may choose from are the OBSERVED ones, with the undetermined case contributing none.
    expect([3, 9]).toContain(fitted!.threshold);
  });

  it('reports NO feature as a non-number on a block whose every formattable field is non-finite', () => {
    // The whole-case version of the fence the census file owns: this file's fixture goes through the producer,
    // so the token is the producer's render rather than a string typed here.
    const specs = [
      { serviceId: 'ts-a', selfAnomaly: Number.NaN, logScore: Number.NaN },
      { serviceId: 'ts-b', selfAnomaly: Number.NaN, logScore: Number.NaN },
      { serviceId: 'ts-c', selfAnomaly: 0.25, logScore: 0.5 },
      { serviceId: 'ts-d', selfAnomaly: 0.1, logScore: 0.5 },
    ];
    const one = caseOutcomes(parseDiagnosticDump(block(specs, { datapack: 'flag' })), OPTS)[0];
    expect(one).toBeDefined();
    const illegal: Record<string, string> = {};
    for (const feature of DISCRIMINATOR_FEATURES) {
      const value = one!.features[feature.name];
      if (value !== undefined && !Number.isFinite(value)) {
        illegal[feature.name] = String(value);
      }
    }
    expect(illegal).toEqual({});
    // Named, so the answer to a failure is which feature broke rather than "something was NaN": the two
    // AGGREGATES are unmeasurable on this case and the ORDER STATISTICS still answer, which is the distinction
    // the feature set's own comment draws.
    expect(one!.features.metricSpread).toBeUndefined();
    expect(one!.features.logCoverage).toBeUndefined();
    expect(one!.features.n).toBe(4);
    // The ORDER STATISTIC still answers, and the difference is not a detail: the two highest MEASURED anomalies
    // are `byAnomalyDescending`'s first two whatever the rest hold, so the gap between them is a measurement —
    // while the spread needs every member, and one undetermined member makes it a lower bound wearing the
    // spread's name. That is the whole rule, visible in one fixture.
    expect(one!.features.metricTopGap).toBeCloseTo(0.15, 10);
  });
});

describe('the term-preserving menu', () => {
  it('keeps EVERY term, which is the property its name is a claim about', () => {
    // The four-point menu's only term-preserving member is `shipped`, the baseline itself, so every alternative it
    // offers wins by REMOVING a term — which is why the verdict's bar (a mechanism that does not remove a term)
    // could not be cleared from that menu by any rule. These probes scale one weight and zero none.
    const probes = boundedReweightConfigs(OPTS);
    expect(probes.length).toBeGreaterThanOrEqual(2);
    for (const probe of probes) {
      expect(probe.logWeight, `${probe.name} must keep the log term`).toBeGreaterThan(0);
      expect(probe.latWeight, `${probe.name} must keep the latency term`).toBeGreaterThan(0);
    }
  });

  it('contains no restatement of the baseline, by name or by value', () => {
    const probes = boundedReweightConfigs(OPTS);
    const shipped = discriminatorConfigs(OPTS).find((c) => c.name === 'shipped');
    expect(shipped).toBeDefined();
    for (const probe of probes) {
      expect(probe.name).not.toBe('shipped');
      // A probe numerically equal to the baseline is a configuration that CLAIMS to be an alternative and is not.
      const sameWeights =
        probe.logWeight === shipped!.logWeight && probe.latWeight === shipped!.latWeight;
      expect(sameWeights, `${probe.name} restates the shipped weights`).toBe(false);
    }
    expect(new Set(probes.map((p) => p.name)).size, 'names identify the probes').toBe(
      probes.length,
    );
  });

  it('drops a probe whose scaling would zero a weight, because a zero is a removed term', () => {
    // `latWeight: 0` is a legal shipped weight (the latency term off), and `lat x2` of it is still zero. A menu
    // that called that "term-preserving" would be the same defect the verdict is about, wearing a new name.
    const off: TermOracleOptions = { ...OPTS, latWeight: 0 };
    // **The menu is EMPTY, and that is the honest answer rather than a bug.** Every probe inherits the weight it
    // does not scale, so when the shipped formula already has a zero weight, every probe carries that zero:
    // `lat x2` doubles zero, and `log x2` keeps `latWeight: 0`. There is no reweighting of a formula that is
    // already missing a term which preserves all of them — so nothing is offered, and the screen has one member.
    // This assertion is the reason the constructor filters instead of promising.
    expect(boundedReweightConfigs(off)).toEqual([]);
    expect(termPreservingMenu(off).map((c) => c.name)).toEqual(['shipped']);
  });

  it('puts the baseline FIRST and names it `shipped`, which is what the screen scores against', () => {
    // `discriminatorScreen` measures every other member against a configuration called `shipped`; a menu without
    // that name has no baseline to be better than and would report a net against nothing.
    const menu = termPreservingMenu(OPTS);
    expect(menu[0]!.name).toBe('shipped');
    expect(menu.map((c) => c.name)).toEqual([
      'shipped',
      ...boundedReweightConfigs(OPTS).map((c) => c.name),
    ]);
  });

  it('names the menu in the report, so two blocks in one artifact cannot be confused', () => {
    const labelled = formatDiscriminatorReport(
      discriminatorScreen([]),
      'term-preserving reweightings',
    );
    expect(labelled).toContain('Discriminator screen [term-preserving reweightings]');
    // And omitted, the heading is byte-for-byte the one every recorded artifact already carries.
    expect(formatDiscriminatorReport(discriminatorScreen([]))).toContain(
      'Discriminator screen (can a feature pick the configuration per case?):',
    );
  });
});
