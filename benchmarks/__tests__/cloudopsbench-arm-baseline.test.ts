import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  ARM_METRICS,
  compareArms,
  parseArmBaseline,
  ranksToReading,
  renderArmComparison,
  strictDominance,
  type ArmBaseline,
  type ArmLogs,
  type ArmReading,
} from '../src/cloudopsbench-arm-baseline.js';

const reading = (over: Partial<ArmReading> = {}): ArmReading => ({
  arm: 'shipped',
  weight: 0,
  gate: 0,
  jurisdiction: 'tail',
  labelPriorHeadPin: 'corroborated',
  dualFamilyWeight: 0.25,
  dualFamilyGate: 0.25,
  dualFamilyGateMode: 'channel-rise',
  cases: 156,
  at1: 80,
  at3: 110,
  at5: 129,
  ...over,
});

const baselineOf = (arms: readonly ArmReading[]): ArmBaseline => ({
  corpus: 'LLM4Ops/Cloud-OpsBench',
  revision: 'main@3b7c1e9',
  arms,
});

const json = (arms: readonly ArmReading[]): string => JSON.stringify(baselineOf(arms));

describe('ranksToReading', () => {
  it('counts a null rank as outside every threshold, never as first', () => {
    const one = ranksToReading(
      'arm',
      {
        weight: 0.1,
        gate: 0,
        jurisdiction: 'tail',
        labelPriorHeadPin: 'corroborated',
        dualFamilyWeight: 0.25,
        dualFamilyGate: 0.25,
        dualFamilyGateMode: 'channel-rise',
      },
      [1, 3, 5, 6, null],
    );
    expect(one).toEqual({
      arm: 'arm',
      weight: 0.1,
      gate: 0,
      jurisdiction: 'tail',
      labelPriorHeadPin: 'corroborated',
      dualFamilyWeight: 0.25,
      dualFamilyGate: 0.25,
      dualFamilyGateMode: 'channel-rise',
      cases: 5,
      at1: 1,
      at3: 2,
      at5: 3,
    });
  });

  it('is monotone in the threshold, because the thresholds are nested', () => {
    const one = ranksToReading(
      'arm',
      {
        weight: 1,
        gate: 0,
        jurisdiction: 'tail',
        labelPriorHeadPin: 'corroborated',
        dualFamilyWeight: 0.25,
        dualFamilyGate: 0.25,
        dualFamilyGateMode: 'channel-rise',
      },
      [2, 4, 7, 1, 2],
    );
    expect(one.at1).toBeLessThanOrEqual(one.at3);
    expect(one.at3).toBeLessThanOrEqual(one.at5);
    expect(one.at5).toBeLessThanOrEqual(one.cases);
  });

  it('reads an empty population as zero cases rather than refusing, so the caller decides', () => {
    const one = ranksToReading(
      'arm',
      {
        weight: 0,
        gate: 0,
        jurisdiction: 'tail',
        labelPriorHeadPin: 'corroborated',
        dualFamilyWeight: 0.25,
        dualFamilyGate: 0.25,
        dualFamilyGateMode: 'channel-rise',
      },
      [],
    );
    expect(one.cases).toBe(0);
    expect(one.at1).toBe(0);
  });

  it('carries the RESOLVED configuration, not a copy of a flag', () => {
    const one = ranksToReading(
      'arm',
      {
        weight: 0.05,
        gate: 0.02,
        jurisdiction: 'everywhere',
        labelPriorHeadPin: 'always',
        dualFamilyWeight: 0.4,
        dualFamilyGate: 0.1,
        dualFamilyGateMode: 'min',
        logs: { weight: 1, mode: 'count' },
      },
      [1],
    );
    expect([one.weight, one.gate, one.jurisdiction]).toEqual([0.05, 0.02, 'everywhere']);
    expect(one.labelPriorHeadPin).toBe('always');
    expect([one.dualFamilyWeight, one.dualFamilyGate, one.dualFamilyGateMode]).toEqual([
      0.4,
      0.1,
      'min',
    ]);
    expect(one.logs).toEqual({ weight: 1, mode: 'count' });
  });
});

describe('parseArmBaseline', () => {
  it('reads a well-formed file', () => {
    const parsed = parseArmBaseline(json([reading()]));
    expect(parsed.corpus).toBe('LLM4Ops/Cloud-OpsBench');
    expect(parsed.arms).toHaveLength(1);
  });

  it('refuses a corpus that is not owner/name, so a reading cannot be attributed to the wrong corpus', () => {
    expect(() =>
      parseArmBaseline(JSON.stringify({ corpus: 'Cloud-OpsBench', revision: 'x', arms: [] })),
    ).toThrow(/`corpus` must be `owner\/name`/);
  });

  it('refuses a revision that names nothing', () => {
    expect(() =>
      parseArmBaseline(JSON.stringify({ corpus: 'a/b', revision: '', arms: [reading()] })),
    ).toThrow(/`revision` must name what was measured/);
  });

  it('refuses an empty arm list, which would compare equal to every run', () => {
    expect(() => parseArmBaseline(json([]))).toThrow(/compares equal to nothing/);
  });

  it('refuses a file whose `arms` is not a list', () => {
    expect(() =>
      parseArmBaseline(JSON.stringify({ corpus: 'a/b', revision: 'r', arms: 3 })),
    ).toThrow(/compares equal to nothing/);
  });

  it('refuses an arm with no name', () => {
    expect(() => parseArmBaseline(json([reading({ arm: '' })]))).toThrow(/needs a name/);
  });

  it('refuses two arms with one name, because the comparison is keyed on it', () => {
    expect(() => parseArmBaseline(json([reading(), reading()]))).toThrow(/named twice/);
  });

  it('refuses a non-finite weight', () => {
    expect(() => parseArmBaseline(json([reading({ weight: Number.NaN })]))).toThrow(
      /non-finite weight or gate/,
    );
  });

  it('refuses a non-finite gate', () => {
    expect(() => parseArmBaseline(json([reading({ gate: Number.POSITIVE_INFINITY })]))).toThrow(
      /non-finite weight or gate/,
    );
  });

  it('refuses an arm with no jurisdiction word', () => {
    expect(() => parseArmBaseline(json([reading({ jurisdiction: '' })]))).toThrow(
      /names no jurisdiction/,
    );
  });

  it('refuses a reading of zero cases', () => {
    expect(() => parseArmBaseline(json([reading({ cases: 0, at1: 0, at3: 0, at5: 0 })]))).toThrow(
      /scored 0 cases/,
    );
  });

  it('refuses a fractional case count', () => {
    expect(() => parseArmBaseline(json([reading({ cases: 15.5 })]))).toThrow(/scored 15.5 cases/);
  });

  it('refuses a count above the population', () => {
    expect(() => parseArmBaseline(json([reading({ at5: 157 })]))).toThrow(/not a count within 156/);
  });

  it('refuses a negative count', () => {
    expect(() => parseArmBaseline(json([reading({ at1: -1 })]))).toThrow(/not a count within 156/);
  });

  it('refuses a non-integer count', () => {
    expect(() => parseArmBaseline(json([reading({ at3: 1.5 })]))).toThrow(/not a count within 156/);
  });

  it('reads the log channel an arm ran with, and leaves it absent when the arm read no log', () => {
    // The corpus states `raw_data/logs.json` in all 754 directories — the suite's own comment said it stated none
    // until a previous revision — so an arm's identity is (label prior, log channel). `null` and absence both mean "no
    // artefact was read"; a `{ weight, mode }` means one was, and at which price and mode.
    const withLogs = parseArmBaseline(
      json([reading({ logs: { weight: 1, mode: 'count' } }), reading({ arm: 'bare' })]),
    );
    expect(withLogs.arms[0]!.logs).toEqual({ weight: 1, mode: 'count' });
    expect(withLogs.arms[1]!.logs).toBeUndefined();
  });

  it('refuses a log channel that is not an object, rather than reading a null as no artefact', () => {
    // `null` serialises through JSON as a present key; treating it as "no log" would hide a corrupt baseline entry.
    expect(() => parseArmBaseline(json([reading({ logs: null as unknown as ArmLogs })]))).toThrow(
      /logs` is not an object/,
    );
  });

  it('refuses a log channel whose price is not a price', () => {
    for (const weight of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(() => parseArmBaseline(json([reading({ logs: { weight, mode: 'count' } })]))).toThrow(
        /log weight/,
      );
    }
  });

  it('refuses a log channel with no mode, because the six modes are not interchangeable', () => {
    expect(() => parseArmBaseline(json([reading({ logs: { weight: 1, mode: '' } })]))).toThrow(
      /log mode/,
    );
  });

  it('reads the dual-family triple an arm ran under, and refuses a reading that does not name it', () => {
    // Added in a previous revision after a previous revision moved the gate mode default: every arm on this corpus moved with
    // it, and the label prior's fields alone could not say which engine produced the reading.
    const parsed = parseArmBaseline(json([reading()]));
    expect([
      parsed.arms[0]!.dualFamilyWeight,
      parsed.arms[0]!.dualFamilyGate,
      parsed.arms[0]!.dualFamilyGateMode,
    ]).toEqual([0.25, 0.25, 'channel-rise']);
    for (const dualFamilyWeight of [Number.NaN, Number.POSITIVE_INFINITY, -0.1]) {
      expect(() => parseArmBaseline(json([reading({ dualFamilyWeight })]))).toThrow(
        /dual-family weight/,
      );
    }
    for (const dualFamilyGate of [Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1.01]) {
      expect(() => parseArmBaseline(json([reading({ dualFamilyGate })]))).toThrow(
        /dual-family gate/,
      );
    }
    expect(() => parseArmBaseline(json([reading({ dualFamilyGateMode: '' })]))).toThrow(
      /dual-family gate mode/,
    );
  });

  it('reads the head pin release policy an arm ran under, and refuses a reading that does not name it', () => {
    // Added in a previous revision after the shipped pin moved from `always` to `corroborated`: the prior's fields said
    // `tail` and not which head the arm pinned or released, so a reading taken under `corroborated` could be
    // filed as `always`.
    const parsed = parseArmBaseline(json([reading()]));
    expect(parsed.arms[0]!.labelPriorHeadPin).toBe('corroborated');
    expect(() => parseArmBaseline(json([reading({ labelPriorHeadPin: '' })]))).toThrow(
      /names no label-prior head pin/,
    );
  });

  it('refuses a reading whose thresholds are not nested, which no ranking can produce', () => {
    expect(() => parseArmBaseline(json([reading({ at1: 100, at3: 99 })]))).toThrow(
      /which is not nested/,
    );
  });
});

describe('compareArms', () => {
  it('refuses the same arm name on two different configurations', () => {
    // The gate compared COUNTS ONLY until a previous revision, so an arm whose label prior or log channel moved while its
    // three counts happened to land on the same values passed silently — and the reading would keep the OLD
    // configuration's name. A recorded arm is a configuration, not a row of numbers.
    const baseline = parseArmBaseline(json([reading({ weight: 0.1 })]));
    expect(() => compareArms(baseline, [reading({ weight: 0.5 })])).toThrow(
      /`shipped` recorded weight 0.1 and this run scored 0.5/,
    );
    expect(() => compareArms(baseline, [reading({ weight: 0.1, gate: 0.02 })])).toThrow(
      /recorded gate 0 and this run scored 0.02/,
    );
    expect(() =>
      compareArms(baseline, [reading({ weight: 0.1, jurisdiction: 'everywhere' })]),
    ).toThrow(/recorded jurisdiction tail and this run scored everywhere/);
    expect(() =>
      compareArms(baseline, [reading({ weight: 0.1, logs: { weight: 1, mode: 'count' } })]),
    ).toThrow(/recorded log channel null and this run scored/);
    expect(() =>
      compareArms(parseArmBaseline(json([reading({ logs: { weight: 1, mode: 'count' } })])), [
        reading({ logs: { weight: 1, mode: 'all' } }),
      ]),
    ).toThrow(/log channel/);
    expect(() => compareArms(baseline, [reading({ weight: 0.1, dualFamilyWeight: 0.5 })])).toThrow(
      /recorded dualFamilyWeight 0.25 and this run scored 0.5/,
    );
    // Both directions of the log-channel mismatch: recorded null vs actual present above, and the reverse here.
    expect(() =>
      compareArms(
        parseArmBaseline(json([reading({ weight: 0.1, logs: { weight: 1, mode: 'count' } })])),
        [reading({ weight: 0.1 })],
      ),
    ).toThrow(/recorded log channel/);
    expect(() => compareArms(baseline, [reading({ weight: 0.1, dualFamilyGate: 0.1 })])).toThrow(
      /recorded dualFamilyGate 0.25 and this run scored 0.1/,
    );
    expect(() =>
      compareArms(baseline, [reading({ weight: 0.1, dualFamilyGateMode: 'channel' })]),
    ).toThrow(/recorded dualFamilyGateMode channel-rise and this run scored channel/);
    expect(() =>
      compareArms(baseline, [reading({ weight: 0.1, labelPriorHeadPin: 'always' })]),
    ).toThrow(/recorded labelPriorHeadPin corroborated and this run scored always/);
  });

  it('compares counts when the configuration is the same', () => {
    const baseline = parseArmBaseline(json([reading()]));
    expect(compareArms(baseline, [reading({ at1: 90 })]).movements).toEqual([
      { arm: 'shipped', metric: 'at1', baseline: 80, actual: 90 },
    ]);
  });

  it('reports nothing when every recorded arm reads the same', () => {
    const comparison = compareArms(baselineOf([reading()]), [reading()]);
    expect(comparison.movements).toEqual([]);
    expect(comparison.absent).toEqual([]);
    expect(comparison.unexpected).toEqual([]);
  });

  it('reports each moved metric separately, so a trade is visible as a trade', () => {
    const comparison = compareArms(baselineOf([reading()]), [
      reading({ at1: 90, at3: 124, at5: 138 }),
    ]);
    expect(comparison.movements).toEqual([
      { arm: 'shipped', metric: 'at1', baseline: 80, actual: 90 },
      { arm: 'shipped', metric: 'at3', baseline: 110, actual: 124 },
      { arm: 'shipped', metric: 'at5', baseline: 129, actual: 138 },
    ]);
  });

  it('names an arm the run did not produce rather than skipping it', () => {
    const comparison = compareArms(baselineOf([reading(), reading({ arm: 'enrolled' })]), [
      reading(),
    ]);
    expect(comparison.absent).toEqual(['enrolled']);
  });

  it('names an arm the baseline does not record rather than comparing it to nothing', () => {
    const comparison = compareArms(baselineOf([reading()]), [
      reading(),
      reading({ arm: 'new-arm' }),
    ]);
    expect(comparison.unexpected).toEqual(['new-arm']);
  });

  it('throws on a population change, which is an announcement and not a regression', () => {
    expect(() => compareArms(baselineOf([reading()]), [reading({ cases: 155, at5: 128 })])).toThrow(
      /that is a different population, not a movement/,
    );
  });
});

describe('strictDominance', () => {
  it('holds when one arm is never worse and somewhere better', () => {
    expect(strictDominance(reading({ at3: 124, at5: 141 }), reading())).toBe(true);
  });

  it('fails when the arm is worse on the head, however much depth it gains', () => {
    expect(strictDominance(reading({ at1: 79, at3: 124, at5: 141 }), reading())).toBe(false);
  });

  it('fails when the two arms read identically, because nothing was bought', () => {
    expect(strictDominance(reading(), reading())).toBe(false);
  });

  it('reads every metric in the tuple, so a metric added to the reading is not silently ignored', () => {
    expect(ARM_METRICS).toEqual(['at1', 'at3', 'at5']);
  });
});

describe('renderArmComparison', () => {
  it('renders a signed delta per movement', () => {
    const text = renderArmComparison(compareArms(baselineOf([reading()]), [reading({ at1: 90 })]));
    expect(text).toContain('shipped at1: 80 -> 90 (+10)');
  });

  it('renders a negative delta without a plus sign', () => {
    const text = renderArmComparison(compareArms(baselineOf([reading()]), [reading({ at1: 79 })]));
    expect(text).toContain('shipped at1: 80 -> 79 (-1)');
  });

  it('renders absent and unrecorded arms', () => {
    const text = renderArmComparison(
      compareArms(baselineOf([reading(), reading({ arm: 'gone' })]), [reading({ arm: 'fresh' })]),
    );
    expect(text).toContain('arm absent                  gone');
    expect(text).toContain('arm unrecorded              fresh');
  });

  it('says so plainly when nothing moved', () => {
    const text = renderArmComparison(compareArms(baselineOf([reading()]), [reading()]));
    expect(text).toContain('every recorded arm reads the same');
  });
});

describe('the committed reading of the third corpus', () => {
  const recorded = (): ArmBaseline =>
    parseArmBaseline(
      readFileSync(new URL('../baselines/cloudopsbench-arms.json', import.meta.url), 'utf8'),
    );
  const arm = (name: string): ArmReading => {
    const found = recorded().arms.find((one) => one.arm === name);
    if (found === undefined) throw new Error(`no arm \`${name}\``);
    return found;
  };

  it('parses, so a hand edit cannot leave the file unreadable by the gate that uses it', () => {
    const parsed = recorded();
    expect(parsed.corpus).toBe('LLM4Ops/Cloud-OpsBench');
    expect(parsed.revision).toMatch(/^[0-9a-f]{8}$/);
    expect(parsed.arms).toHaveLength(6);
  });

  it('records the log arms with the channel they ran, and the metric-only arms without one', () => {
    // The corpus states `raw_data/logs.json` in 754 of 754 directories. `logs-side-channel` attaches the artefact and
    // prices the log term at nothing, which is a DIFFERENT configuration from `enrolled`: the entries flip
    // `sideChannelObserved` inside `buildFaultGraph`, so the engine's transient guard reads a different case. The
    // baseline is where that distinction lives, and it is the difference the two readings show — 100 versus 85 at
    // `at1` and 145 versus 142 at `at5` (re-recorded in a previous revision: the restart-evidence term reads the attached
    // lifecycle rows, which the metric-only arm never has).
    expect(arm('logs-side-channel').logs).toEqual({ weight: 0, mode: 'count' });
    expect(arm('logs-count').logs).toEqual({ weight: 1, mode: 'count' });
    for (const name of [
      'enrolled',
      'shipped-before-enrolment',
      'gate-0.02-everywhere-0.1',
      'gate-0.02-everywhere-0.05',
    ])
      expect(arm(name).logs).toBeUndefined();
  });

  it('records the log channel as buying BOTH the head and depth on this corpus since the restart term', () => {
    // Re-recorded in a previous revision. The two log arms were a trade through a previous revision (`logs-side-channel` 85 /
    // 124 / 144 against `enrolled` 85 / 125 / 142: the head held, depth traded). The restart-evidence term reads
    // lifecycle rows only the log artefact carries, and both arms now dominate `enrolled` — 100 / 129 / 145 and
    // 99 / 129 / 145 against 85 / 125 / 142 — with every one of the 15 head gains inside one fault block
    // (`boutique/codedefect` 69–84, truth `productcatalogservice`, whose log prints `starting grpc server at :3550`
    // after onset and not before). The ablation at `--restart-weight 0` reproduces the 538 readings byte for byte
    // (85 / 124 / 144 and 84 / 124 / 144), so the term is the whole of the movement. The shipped arm stays
    // metric-only: this corpus's log artefact is not part of the product's default input, so the default reading
    // here remains `enrolled`.
    expect(arm('logs-side-channel').at1).toBe(100);
    expect(arm('logs-count').at1).toBe(99);
    expect(arm('logs-count').at5).toBe(145);
    expect(arm('logs-side-channel').at5).toBe(145);
    expect(strictDominance(arm('logs-count'), arm('enrolled'))).toBe(true);
    expect(strictDominance(arm('logs-side-channel'), arm('enrolled'))).toBe(true);
  });

  it('states the label-prior head pin every recorded arm was read under', () => {
    // A previous revision moved the shipped pin from `always` to `corroborated`; every arm here was re-read under it (the
    // weight-0 and `everywhere` arms are inert to it by construction). A future default move must fail
    // `compareArms` on this field rather than quietly re-capturing counts under the old name.
    for (const one of recorded().arms) {
      expect(one.labelPriorHeadPin).toBe('corroborated');
    }
  });

  it('states the dual-family triple every recorded arm was read under', () => {
    // A previous revision moved `DEFAULT_DUAL_FAMILY_GATE_MODE` from `channel` to `channel-rise`; this file was re-read
    // in 532 and the old reading reproduces exactly when `channel` is forced. A future default move must fail
    // `compareArms` on these fields rather than quietly re-capturing the counts under the old name.
    for (const one of recorded().arms) {
      expect({
        weight: one.dualFamilyWeight,
        gate: one.dualFamilyGate,
        mode: one.dualFamilyGateMode,
      }).toEqual({ weight: 0.25, gate: 0.25, mode: 'channel-rise' });
    }
  });

  it('records the channel-rise reading of all six arms', () => {
    expect(
      [
        'shipped-before-enrolment',
        'enrolled',
        'gate-0.02-everywhere-0.1',
        'gate-0.02-everywhere-0.05',
        'logs-side-channel',
        'logs-count',
      ].map((name) => {
        const one = arm(name);
        return [one.at1, one.at3, one.at5];
      }),
    ).toEqual([
      [84, 111, 129],
      [85, 125, 142],
      [90, 126, 139],
      [91, 119, 133],
      [100, 129, 145],
      [99, 129, 145],
    ]);
  });

  it('records the corroborated pin release moving the head by exactly one case', () => {
    // Under `always` the pin clamped the silent head unconditionally, so the prior moved the head by exactly
    // zero by construction (previous revisions). A previous revision ships `corroborated`, which releases the pin on
    // saturated entrance credit or on an unseen silent head still inside the fused top-10 window: on this
    // corpus three cases move at the head (two gained, one lost) and the enrolled arm reads 85 against 84.
    expect(arm('enrolled').at1).toBe(85);
    expect(arm('enrolled').at1 - arm('shipped-before-enrolment').at1).toBe(1);
  });

  it('records the enrolled arm as a strict improvement on the third corpus, not a trade', () => {
    expect(strictDominance(arm('enrolled'), arm('shipped-before-enrolment'))).toBe(true);
  });

  it('records the two summed arms as NOT dominated, so the trade cannot be tidied into a hierarchy', () => {
    // Both summed arms buy head accuracy this corpus measures and pay depth for it. If a later change makes
    // `enrolled` dominate them, that is a result worth announcing — and this assertion is what forces the
    // announcement instead of letting the table drift.
    expect(strictDominance(arm('enrolled'), arm('gate-0.02-everywhere-0.1'))).toBe(false);
    expect(strictDominance(arm('enrolled'), arm('gate-0.02-everywhere-0.05'))).toBe(false);
    expect(strictDominance(arm('gate-0.02-everywhere-0.1'), arm('enrolled'))).toBe(false);
  });

  it("keeps every arm on one population, which is the corpus's whole warning", () => {
    const cases = new Set(recorded().arms.map((one) => one.cases));
    expect([...cases]).toEqual([156]);
  });
});
