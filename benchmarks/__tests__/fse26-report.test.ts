/**
 * Unit tests for the FSE'26 structured result summary.
 *
 * The summary is the machine-readable half of a run: the CI workflow uploads it
 * as an artifact and every downstream reader works from it. These tests pin the
 * property that made it untrustworthy — the artifact did not carry the
 * configuration that produced its numbers.
 *
 * The concrete case: the 47.3% (`logicHttp`) and 23.1% (`count`) runs of
 * 2026-09-11 published an IDENTICAL `config` block,
 * `{"logWeight":1,"rankNormalization":true}`, because both fields that differ
 * were missing from it. Two artifacts 24.2pp apart could not be told apart.
 *
 * @module benchmarks/__tests__/fse26-report
 */

import { describe, expect, it } from 'vitest';

// The threshold's default, READ from its owner rather than restated: a test that hard-coded 20 would keep
// passing after the engine's default moved, and the line it guards would then describe a run nobody made.
import {
  ANOMALY_NORMALIZE_NODE_THRESHOLD,
  DEFAULT_CALLEE_RESOURCE_PROMOTION,
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  DEFAULT_FAILURE_CONTAINMENT_SCOPE,
  DEFAULT_LICENSE_BY_EXCURSION,
  DEFAULT_POOL_ADMISSION,
  DEFAULT_TOPO_CLOSURE,
  DEFAULT_TOPO_DISCOUNT_GATE,
  DEFAULT_TOPO_DISCOUNT_SCOPE,
  DEFAULT_TOPO_EDGE_RISE,
  DEFAULT_TRACE_SKIPS_LEADER,
  DEFAULT_TRANSIENT_GUARD_TEST,
} from '../../src/tree/index.js';

import type { FSE26RunConfig } from '../src/fse26-report.js';
import {
  buildFSE26Report,
  formatFailedEdgeCoverageLine,
  formatFSE26ConfigLine,
  missingReportedConfigFields,
  REPORTED_CONFIG_FIELDS,
  summariseFailedEdgeCoverage,
} from '../src/fse26-report.js';

const ANCHOR = { sotaAvgTop1: 0.21, sotaBestTop1: 0.37 };

function makeConfig(overrides: Partial<FSE26RunConfig> = {}): FSE26RunConfig {
  return {
    logWeight: 1,
    restartWeight: 1,
    logSignalMode: 'logicHttp',
    logNormalisation: 'max',
    rankNormalization: true,
    // The failed-edge partition's switch, which ships OFF. Carried by the fixture rather than omitted because
    // it is on the census list: a field that reorders every case must be in the record, and a fixture that
    // left it out would describe a configuration the engine never ships.
    failedEdgeFirst: false,
    failedEdgeFirstScope: 'credited',
    // The failure-flow pass's REACH, at its shipped reading since iteration 313 (`global-measured`, measured at
    // 1 156 → 1 186 `Top@1` with no loss). Carried for the same reason the partition's two fields are: it decides
    // which candidate pairs may be compared, so a fixture that omitted it would describe a configuration no run
    // ships — and a fixture pinned to `adjacent` would print a field the shipped line does not.
    failureContainmentScope: DEFAULT_FAILURE_CONTAINMENT_SCOPE,
    anomalyNormalizeNodeThreshold: ANOMALY_NORMALIZE_NODE_THRESHOLD,
    // Shipped composition. The four are REQUIRED fields rather than optional ones so that a test fixture
    // cannot omit them: an optional field here is a fixture that silently describes a different engine.
    anomalyTrendWeight: 0.15,
    // The coefficient was REMOVED in iteration 137 (the joint sweep's monotone curve); the fixture states
    // the shipped value, because a fixture that retyped the old one would describe an engine we no longer ship.
    anomalyBurstWeight: 0,
    anomalyCvWeight: 0.05,
    // The SHIPPED pair, so this fixture describes the engine a default run builds — an enrolment is two
    // numbers and a fixture frozen at the pre-enrolment zeroes would describe an engine nobody runs.
    anomalyBreadthWeight: 0.05,
    anomalyBreadthGate: 0.8,
    dropMetrics: [],
    metricRiseCeiling: 0,
    metricFleetBaseline: false,
    failedEdgeWeight: 0,
    failedEdgeMode: 'sum',
    failedEdgeMinRecords: 1,
    latWeight: 0,
    latMinRise: 1,
    latFloorJurisdiction: 'unadjudicated',
    latCreditShape: 'convex',
    latBaselineShrinkMs: 3,
    fanoutLatencyWeight: 1.0,
    ingressAbortWeight: 1.0,
    logTransferWeight: 1.0,
    filesystemRiseWeight: 1.0,
    tauWeight: 0,
    poolMetricPenaltyWeight: 0,
    stabilityWeight: 0,
    // The pair travels together here too: the weight alone could belong to either statistic.
    stabilityScope: 'rank',
    faultFreeWeight: 0,
    faultFreeSelection: 'rarest',
    // The label prior's pair, at the shipped values: OFF, with the gate that pairs it. Carried rather than
    // omitted for the reason the fixture states every shipped field — a fixture that left it out would print
    // `undefined` on the line and describe a configuration the engine cannot build.
    labelPriorWeight: 0,
    labelPriorMarginGate: 0.02,
    labelPriorJurisdiction: 'everywhere',
    labelPriorHeadPin: 'corroborated',
    faultFreeProfileDigest: null,
    containmentExcursions: 'absent',
    selfTimeWeight: 0,
    latencyMagnitudeWeight: 0,
    // The pair travels together: the weight alone could belong to either arm.
    selfTimeScope: 'absolute',
    victimWeight: 0,
    dualFamilyWeight: 0,
    // The pod-state term, at its shipped 0: this fixture stays the published configuration. Present so
    // `missingReportedConfigFields` answers about the line rather than about the fixture.
    podStateWeight: 0,
    // The base term's coefficient, at the shipped 1: this fixture stays the published configuration, and the
    // field is present so `missingReportedConfigFields` is answering about the line rather than about the fixture.
    selfAnomalyWeight: 1,
    // The membership's POPULATION, at the identity: gate 0 is the family the weight above was enrolled on, so
    // this fixture is still the published configuration rather than a configuration nobody ran.
    dualFamilyGate: DEFAULT_DUAL_FAMILY_GATE,
    // The comparison the gate applies; `min` is the shipped one, so this fixture is still the published
    // configuration rather than a configuration nobody ran.
    dualFamilyGateMode: DEFAULT_DUAL_FAMILY_GATE_MODE,
    // The trace vote's leader mask, at the shipped `false`: inert at the FSE'26 half's `traceWeight = 0`, and
    // named anyway so the artifact can distinguish a masked arm from the shipped run.
    traceSkipsLeader: DEFAULT_TRACE_SKIPS_LEADER,
    temporalWeight: 0,
    onsetShape: 'earliness',
    // The eight the mirror made reachable on this half, all at their SHIPPED values — which is what makes
    // this fixture the published configuration rather than a configuration nobody ran.
    traceWeight: 0,
    topoWeight: 0,
    topoDiscount: 0,
    topoDiscountScope: DEFAULT_TOPO_DISCOUNT_SCOPE,
    // The deduction's gate, at the shipped 0. Nested under a zero weight on the line, so it prints nothing —
    // and it is present in the object so `missingReportedConfigFields` is answering about the line.
    topoDiscountGate: DEFAULT_TOPO_DISCOUNT_GATE,
    // The deduction's closure, at the shipped maximum. Present for the same reason the gate is: it is nested
    // under a zero weight on the LINE and its presence here is what makes `missingReportedConfigFields` an
    // answer about the line rather than about the object.
    topoClosure: DEFAULT_TOPO_CLOSURE,
    // The deduction's ADMISSION threshold, at the shipped `null`: this fixture stays the published
    // configuration, and the field is present so `missingReportedConfigFields` answers about the line.
    topoEdgeRise: DEFAULT_TOPO_EDGE_RISE,
    // The set the ranking covers. Present for the same reason: it prints unconditionally, so the object and
    // the line agree about it and `missingReportedConfigFields` is an answer about the line.
    poolAdmission: DEFAULT_POOL_ADMISSION,
    // The corroborated-callee arm, at the shipped reading: the fixture describes the engine a default run
    // builds, and the field is present so `missingReportedConfigFields` answers about the line rather than
    // about the object. The line omits it at this reading, which is what keeps the published header intact.
    calleeResourcePromotion: DEFAULT_CALLEE_RESOURCE_PROMOTION,
    collisionWeight: 0,
    prismWeight: 0,
    prismPooling: 'additive',
    collapseDiscount: 0,
    baselineAnchor: 'whole-file',
    // The guard's statistic, at the shipped value: the fixture has to describe the engine a default run
    // builds, and the field is REQUIRED for the reason the composition's four are — an optional one is a
    // fixture that silently describes a different engine.
    transientGuardTest: DEFAULT_TRANSIENT_GUARD_TEST,
    dropDeviationMode: 'bounded',
    suppressIdleTransients: false,
    suppressNearZeroBaselineRise: false,
    suppressZeroBaselineLatency: false,
    capTrendBonusAtDeviation: false,
    // The demand guard's SHIPPED pole, so this fixture remains the published configuration.
    suppressDemandMetrics: true,
    ...overrides,
  };
}

function makeReport(overrides: Partial<Parameters<typeof buildFSE26Report>[0]> = {}) {
  return buildFSE26Report({
    anchor: ANCHOR,
    config: makeConfig(),
    cases: 1422,
    top1: 0.4732770745428973,
    top3: 0.6068917018284107,
    top5: 0.6575246132208158,
    loadErrors: 0,
    engineErrors: 0,
    emptyGraphs: 0,
    perFaultType: new Map([
      ['HTTPResponseReplaceCode', { total: 231, correct: 159 }],
      ['JVMMemoryStress', { total: 171, correct: 4 }],
      ['HTTPRequestReplaceMethod', { total: 190, correct: 123 }],
    ]),
    ...overrides,
  });
}

describe('FSE26 report — attribution', () => {
  it('carries every field that can change the number', () => {
    const report = makeReport();
    for (const field of REPORTED_CONFIG_FIELDS) {
      expect(report.config[field]).toBeDefined();
    }
    // Spot-check the value, not just its presence.
    expect(report.config.logSignalMode).toBe('logicHttp');
  });

  it('reports nothing missing for a complete configuration', () => {
    expect(missingReportedConfigFields(makeConfig())).toEqual([]);
  });

  it('detects the exact configuration block the two published runs carried', () => {
    // Verbatim from the artifacts of runs 34604105028 (47.3%) and 34604119657
    // (23.1%). Both fields that differ between those runs are absent, so this
    // check is what would have flagged them as unattributable.
    // `metricRiseCeiling` is additionally absent because it postdates those
    // runs; `failedEdgeWeight` likewise, and `poolMetricPenaltyWeight` too. The point
    // of the check is that TODAY's requirement set flags them — which is why it grows
    // with every reported field rather than being frozen at the published list.
    const published = { logWeight: 1, rankNormalization: true };
    expect(missingReportedConfigFields(published)).toEqual([
      'restartWeight',
      'logSignalMode',
      'logNormalisation',
      'dropMetrics',
      'metricRiseCeiling',
      'dropDeviationMode',
      // Iteration 187: the deviation window's anchor postdates those runs too, and it is the field that decides
      // whether every metric on a case is measured against the level the service actually ran at — so an
      // artifact that omitted it could not be compared with one that carried it.
      'baselineAnchor',
      'metricFleetBaseline',
      'failedEdgeWeight',
      'failedEdgeMode',
      'failedEdgeMinRecords',
      'latWeight',
      'latMinRise',
      'latFloorJurisdiction',
      'latCreditShape',
      'latBaselineShrinkMs',
      'fanoutLatencyWeight',
      'ingressAbortWeight',
      'logTransferWeight',
      'filesystemRiseWeight',
      'tauWeight',
      'poolMetricPenaltyWeight',
      'stabilityWeight',
      'stabilityScope',
      'faultFreeWeight',
      'faultFreeSelection',
      // Added after those runs, and the one that matters most for attribution: with the shipped
      // `faultFreeWeight` of 0 the profile is invisible in every other field, and it changes the ranking
      // through the containment order's excursions.
      'containmentExcursions',
      // The failure-flow partition's switch. On the list because it REORDERS the answer for every case, so a
      // record that omitted it could not be compared with one that carried it — the list's own admission test.
      'failedEdgeFirst',
      'failedEdgeFirstScope',
      // And the reach of the pass that partition belongs to. Postdates those runs like everything above it, and
      // it is the field that says WHICH pairs the pass was allowed to compare — a record that omitted it could
      // carry two runs whose orders were produced by different rules under one name.
      'failureContainmentScope',
      'selfTimeWeight',
      'selfTimeScope',
      'victimWeight',
      'dualFamilyWeight',
      'podStateWeight',
      'selfAnomalyWeight',
      'dualFamilyGate',
      'dualFamilyGateMode',
      'temporalWeight',
      'onsetShape',
      // The deduction's three fields postdate those runs as well: the weight and the scope were reported on
      // the LINE only, and never in the record an artifact is read back into, which is why an artifact that
      // carried a non-zero deduction could not be compared with one that did not.
      'topoDiscount',
      'topoDiscountScope',
      'topoDiscountGate',
      // …and the closure is the fourth: an artifact that carried a `sum` deduction could not be read back
      // without it, because the aggregation is invisible on a tree and decisive on a fan-out.
      'topoClosure',
      // …and the sixth: the ADMISSION threshold, which is `null` on every published run and must still be
      // read back, because a run that set it moved an operator the artifact would otherwise describe as
      // inert. It postdates these artifacts like the four above.
      'topoEdgeRise',
      // The fifth postdating field is not a member of that family at all: `poolAdmission` is the SET the
      // ranking covers, so an artifact that admitted the whole graph cannot be read back into a run whose
      // ranking was a subset — the two have different denominators, and `pool` alone cannot say which.
      'poolAdmission',
      // Iteration 215: and the guard's statistic, appended rather than grouped with the anchor it belongs
      // beside — the ORDER of `REPORTED_CONFIG_FIELDS` is what this list mirrors, and a reader comparing an
      // artifact against it reads a set, not a sequence. The shipped statistic and the arm measured at +13
      // cases on the golden half produce byte-identical artifacts without a field that names which one ran.
      'transientGuardTest',
      // Iteration 543: and the corroborated-callee arm, appended on the same rule — it postdates those runs,
      // it ships `off`, and a record that omitted it could not separate the promoted arm from the published one.
      'calleeResourcePromotion',
      // Iteration 544: the latency-magnitude weight, on the same rule — it ships 0 (OFF) until its readback is
      // recorded, and a record that omitted it could not separate an armed arm from the shipped run.
      'latencyMagnitudeWeight',
    ]);
  });

  it('treats a non-object as carrying nothing', () => {
    expect(missingReportedConfigFields(null)).toEqual([...REPORTED_CONFIG_FIELDS]);
    expect(missingReportedConfigFields('config')).toEqual([...REPORTED_CONFIG_FIELDS]);
    expect(missingReportedConfigFields(undefined)).toEqual([...REPORTED_CONFIG_FIELDS]);
  });
});

describe('FSE26 report — the two renderings agree', () => {
  it('names every reported field in the header line', () => {
    const line = formatFSE26ConfigLine(makeConfig());
    expect(line).toContain('logWeight=1');
    expect(line).toContain('logMode=logicHttp');
    expect(line).toContain('rankNormalization=true');
    // The line and the JSON are rendered from one object; `missingReportedConfigFields`
    // is the executable form of "both carry the same four fields".
    expect(missingReportedConfigFields(makeConfig())).toHaveLength(0);
  });

  it('names the failed-edge weight only when it is non-zero', () => {
    // The shipped value is 0, so a zero-weight line stays byte-identical to the
    // published one — and a flipped switch cannot hide inside it. That is the
    // omission rule this field obeys and the latency weight does NOT, because its
    // shipped value is not zero.
    const shipped = formatFSE26ConfigLine(makeConfig());
    expect(shipped).not.toContain('failedEdgeWeight');
    // The temporal term's two fields are printed UNCONDITIONALLY, unlike this one: its
    // weight is 0 today, so an omission rule would work — and would then render the
    // shipped run and `--temporal-weight 0` byte-identically the day the weight flips,
    // which is the defect the line exists to prevent. A SHAPE has no default-0 to be
    // omitted against at all.
    // …and the rank-normalization axis' second half travels with the boolean, printed unconditionally on the
    // latency weight's rule: its shipped value is 20 rather than 0, so the pair "the flag acted / the flag
    // could not be consulted" is exactly what the two fields together say, and an omitted one would leave the
    // line unable to distinguish the two populations.
    expect(shipped).toBe(
      'Config: logWeight=1 restartWeight=1 logMode=logicHttp logNormalisation=max rankNormalization=true ' +
        `anomalyNormalizeNodeThreshold=${ANOMALY_NORMALIZE_NODE_THRESHOLD} ` +
        // The anomaly composition, unconditional for the threshold's reason: three of the four are non-zero,
        // so an omission rule would render the shipped run and an ablation identically — and the fourth is
        // the knob a dispatch varies.
        'anomalyTrendWeight=0.15 anomalyBurstWeight=0 anomalyCvWeight=0.05 anomalyBreadthWeight=0.05 ' +
        'anomalyBreadthGate=0.8 ' +
        'metricRiseCeiling=0 dropDeviationMode=bounded ' +
        // Iteration 187, on the same unconditional rule and for a sharper reason: the shipped anchor is
        // `whole-file`, so an omitted-when-default field would render the shipped run and a run that measured
        // every metric against the pre-injection segment byte-identically — the exact confusion the line is for.
        'baselineAnchor=whole-file ' +
        'transientGuardTest=hump ' +
        'latWeight=0 latFloorJurisdiction=unadjudicated latCreditShape=convex latBaselineShrinkMs=3 fanoutLatencyWeight=1 ingressAbortWeight=1 logTransferWeight=1 filesystemRiseWeight=1 tauWeight=0 poolMetricPenaltyWeight=0 stabilityWeight=0 ' +
        // The profile's identity, and whether the containment pass could read it. Both are on the line
        // because the pass reads the profile too, and a run without one was byte-identical to the
        // shipped run while reading 15 cases lower.
        'faultFreeWeight=0 faultFreeSelection=rarest labelPriorWeight=0 labelPriorMarginGate=0.02 ' +
        'labelPriorJurisdiction=everywhere labelPriorHeadPin=corroborated ' +
        'faultFreeProfileDigest=none ' +
        'selfTimeWeight=0 victimWeight=0 ' +
        'dualFamilyWeight=0 podStateWeight=0 ' +
        `dualFamilyGate=${DEFAULT_DUAL_FAMILY_GATE} ` +
        `dualFamilyGateMode=${DEFAULT_DUAL_FAMILY_GATE_MODE} ` +
        // The pool, printed OUTSIDE the deduction block because the filter applies at every weight: at
        // `topoDiscount = 0` this config still names the set its ranking covered, which is the whole point of
        // the field being a value rather than a property of the deduction.
        `temporalWeight=0 onsetShape=earliness selfAnomalyWeight=1 ` +
        // Both relational passes are printed unconditionally — not because they share a default (they do not:
        // iteration 291 turned the flow ON) but because an omitted-when-default field would make an arm that
        // switched one OFF byte-identical to the shipped run, on the artifact that is supposed to attribute the
        // difference. Iteration 289 added the second switch here for that reason.
        'containmentOrder=true' +
        ' errorContainment=true' +
        ' licenseByExcursion=true' +
        ' containmentExcursions=absent failureContainment=true ' +
        `poolAdmission=${DEFAULT_POOL_ADMISSION}`,
    );

    // The excursion licence ships ON and comes with an explicit `--no-license-by-excursion` ablation, so it
    // obeys `containmentOrder`'s unconditional rule rather than the omit-when-default one: a run that turned it
    // off must name itself on the line or the artifact would attribute +5 cases to the shipped configuration.
    expect(formatFSE26ConfigLine(makeConfig({ licenseByExcursion: true }))).toContain(
      'licenseByExcursion=true',
    );
    const ablated = formatFSE26ConfigLine(makeConfig({ licenseByExcursion: false }));
    expect(ablated).toContain('licenseByExcursion=false');
    expect(ablated).not.toBe(formatFSE26ConfigLine(makeConfig()));
    // A pre-switch artifact omits the optional field; the renderer must read it back at the ENGINE's default,
    // not as `undefined`, exactly as the topo gate is read back at its owner's value.
    const legacy: { licenseByExcursion?: boolean } = makeConfig();
    delete legacy.licenseByExcursion;
    expect(formatFSE26ConfigLine(legacy as Parameters<typeof formatFSE26ConfigLine>[0])).toContain(
      `licenseByExcursion=${DEFAULT_LICENSE_BY_EXCURSION}`,
    );
    // The attribution is printed only when it is NOT the shipped reading: 'shape' is the default, so printing it
    // would add a token to every published line, while an arm that ran 'counts' must be visible or the artifact
    // cannot attribute the difference it exists to attribute.
    expect(formatFSE26ConfigLine(makeConfig({}))).not.toContain('failureAttribution');
    expect(formatFSE26ConfigLine(makeConfig({ failureAttribution: 'counts' }))).toContain(
      'failureAttribution=counts',
    );
    // The failure-flow REACH is printed only off the shipped traversal, like the attribution above. The shipped
    // traversal is now the wide `global-measured` reading (the one the published RCABench cell runs), so the
    // default line omits it and an arm that names `adjacent` or `global` states the token it moved to.
    expect(formatFSE26ConfigLine(makeConfig({}))).not.toContain('failureContainmentScope');
    expect(
      formatFSE26ConfigLine(makeConfig({ failureContainmentScope: 'global-measured' })),
    ).not.toContain('failureContainmentScope');
    for (const scope of ['adjacent', 'global'] as const) {
      expect(formatFSE26ConfigLine(makeConfig({ failureContainmentScope: scope }))).toContain(
        `failureContainmentScope=${scope}`,
      );
    }
    expect(formatFSE26ConfigLine(makeConfig({ failedEdgeWeight: 1 }))).toContain(
      'failedEdgeWeight=1',
    );
    // The shipped aggregation stays off the line; a non-shipped one must show,
    // or a run that ranks differently looks identical to the published one.
    expect(
      formatFSE26ConfigLine(makeConfig({ failedEdgeWeight: 1, failedEdgeMode: 'mean' })),
    ).toContain('failedEdgeMode=mean');
    // At weight 0 the aggregation cannot change anything, so it is not printed.
    expect(formatFSE26ConfigLine(makeConfig({ failedEdgeMode: 'mean' }))).not.toContain(
      'failedEdgeMode',
    );
    // The shipped floor stays off the line; a raised one must show, because it
    // changes which callees the signal credits at all.
    expect(
      formatFSE26ConfigLine(makeConfig({ failedEdgeWeight: 1, failedEdgeMinRecords: 2 })),
    ).toContain('failedEdgeMinRecords=2');
    expect(formatFSE26ConfigLine(makeConfig({ failedEdgeMinRecords: 2 }))).not.toContain(
      'failedEdgeMinRecords',
    );
  });

  it('names the latency-magnitude weight only when a run arms it', () => {
    // The shipped weight is 0 (OFF) until `docs/latency-magnitude.md` records the readback, so a shipped line
    // omits it — and an armed run must name it or the artifact cannot attribute the movement it exists to
    // record. This is the same omit-when-default rule the mirror's other zero-default weights follow.
    expect(formatFSE26ConfigLine(makeConfig())).not.toContain('latencyMagnitudeWeight');
    expect(formatFSE26ConfigLine(makeConfig({ latencyMagnitudeWeight: 0.2 }))).toContain(
      'latencyMagnitudeWeight=0.2',
    );
    // The record always carries the field, even when the line omits it: the JSON reader must not have to know
    // that an absent key means the shipped value.
    expect(makeConfig().latencyMagnitudeWeight).toBe(0);
  });

  it('names the pool penalty on every run, so an ablation cannot hide behind the default', () => {
    // Unconditional for the same reason as the latency weight, and here it is
    // already load-bearing while the shipped value is still 0: `--pool-penalty 0` is a
    // DIFFERENT measured configuration, and a field printed only when it differs from
    // its default would render the shipped run and that ablation identically the day
    // the default moves.
    expect(formatFSE26ConfigLine(makeConfig())).toContain('poolMetricPenaltyWeight=0');
    expect(formatFSE26ConfigLine(makeConfig({ poolMetricPenaltyWeight: 0.0679 }))).toContain(
      'poolMetricPenaltyWeight=0.0679',
    );
  });

  it('names the latency weight on every run, the shipped value included', () => {
    // UNCONDITIONAL, unlike `riseCeiling` and `fleetBaseline`: the rule that lets a
    // field be omitted when it holds its default only holds while that default is
    // zero. The shipped latency weight is not zero, so an omitted-when-default field
    // would render a 694-case run and a 673-case run with byte-identical `Config:`
    // lines — the exact defect this line exists to prevent.
    expect(formatFSE26ConfigLine(makeConfig())).toContain('latWeight=0');
    expect(formatFSE26ConfigLine(makeConfig({ latWeight: 0.03 }))).toContain('latWeight=0.03');
    expect(formatFSE26ConfigLine(makeConfig({ latWeight: 0.75 }))).toContain('latWeight=0.75');
    // Still printed when the failed-edge weight is 0 — the two terms are
    // independent, and the latency term can be on while that one is off.
    expect(formatFSE26ConfigLine(makeConfig({ latWeight: 0.75, failedEdgeWeight: 0 }))).toContain(
      'latWeight=0.75',
    );
  });

  it('names the latency rise floor only when it is not the shipped 1', () => {
    // The shipped floor is 1, so it stays off the line — and a run with a floor is a
    // DIFFERENT term, not a different weight, so it has to be visible independently
    // of `latWeight`.
    expect(formatFSE26ConfigLine(makeConfig())).not.toContain('latMinRise');
    expect(formatFSE26ConfigLine(makeConfig({ latMinRise: 10.3 }))).toContain('latMinRise=10.3');
    expect(formatFSE26ConfigLine(makeConfig({ latMinRise: 10.3, latWeight: 0 }))).toContain(
      'latMinRise=10.3',
    );
  });

  it('names the ratio ceiling and the drop mode on EVERY run', () => {
    // UNCONDITIONAL since iteration 141, and the token is the FIELD name. Both changed for one reason: the
    // reported-field partition is read by matching `<field>=` on the line, so a shorter token
    // (`riseCeiling=`) left the field looking unreported and forced an exemption that then contradicted the
    // printed name. The ceiling ships at 0 and the mode at `bounded`, so an omitted-when-default rule would
    // render a bounded-drop run and a log-drop run byte-identically — which is exactly what these two
    // fields exist to prevent.
    expect(formatFSE26ConfigLine(makeConfig())).toContain('metricRiseCeiling=0');
    expect(formatFSE26ConfigLine(makeConfig({ metricRiseCeiling: 10 }))).toContain(
      'metricRiseCeiling=10',
    );
    expect(formatFSE26ConfigLine(makeConfig())).toContain('dropDeviationMode=bounded');
    expect(formatFSE26ConfigLine(makeConfig({ dropDeviationMode: 'log' }))).toContain(
      'dropDeviationMode=log',
    );
  });

  it('names the fleet baseline only when it is on', () => {
    expect(formatFSE26ConfigLine(makeConfig())).not.toContain('fleetBaseline');
    expect(formatFSE26ConfigLine(makeConfig({ metricFleetBaseline: true }))).toContain(
      'fleetBaseline=true',
    );
  });

  it('mentions the dropped metric names only when there is an ablation', () => {
    expect(formatFSE26ConfigLine(makeConfig())).not.toContain('dropMetrics');
    const ablated = formatFSE26ConfigLine(
      makeConfig({ dropMetrics: ['http.server.request.duration.max'] }),
    );
    expect(ablated).toContain('dropMetrics=[http.server.request.duration.max]');
  });

  it('renders the mode the report actually ran with', () => {
    const config = makeConfig({ logSignalMode: 'count' });
    const line = formatFSE26ConfigLine(config);
    const report = buildFSE26Report({
      anchor: ANCHOR,
      config,
      cases: 1422,
      top1: 0.2307,
      top3: 0.35,
      top5: 0.444,
      loadErrors: 0,
      engineErrors: 0,
      emptyGraphs: 0,
      perFaultType: new Map(),
    });
    // The value in the line must be the value in the object — the failure mode
    // was a line and an object produced independently.
    expect(line).toContain(`logMode=${String(report.config.logSignalMode)}`);
    expect(report.config.logSignalMode).toBe('count');
  });
});

describe('FSE26 report — summary arithmetic', () => {
  it('derives the per-fault-type top1 ratio', () => {
    const report = makeReport();
    expect(report.perFaultType['HTTPResponseReplaceCode']).toEqual({
      total: 231,
      correct: 159,
      top1: 159 / 231,
    });
  });

  it('reports top1 = 0 for a fault type with no cases', () => {
    const report = makeReport({ perFaultType: new Map([['Ghost', { total: 0, correct: 0 }]]) });
    expect(report.perFaultType['Ghost']?.top1).toBe(0);
  });

  it('orders the cells by descending total, then by name', () => {
    const report = makeReport();
    expect(Object.keys(report.perFaultType)).toEqual([
      'HTTPResponseReplaceCode',
      'HTTPRequestReplaceMethod',
      'JVMMemoryStress',
    ]);

    const tied = makeReport({
      perFaultType: new Map([
        ['Zeta', { total: 5, correct: 1 }],
        ['Alpha', { total: 5, correct: 2 }],
        ['Mu', { total: 5, correct: 3 }],
      ]),
    });
    // Equal totals must not fall back to insertion order: the artifact is
    // diffed between runs, so the order has to be a function of the content.
    expect(Object.keys(tied.perFaultType)).toEqual(['Alpha', 'Mu', 'Zeta']);
  });

  it('derives the delta against the anchor average', () => {
    const report = makeReport({ top1: 0.4732770745428973 });
    expect(report.deltaVsSotaAvg).toBeCloseTo(0.4732770745428973 - ANCHOR.sotaAvgTop1, 12);
  });

  it('passes the run counts through unchanged', () => {
    const report = makeReport({ loadErrors: 1, engineErrors: 2, emptyGraphs: 3, cases: 9 });
    expect([report.cases, report.loadErrors, report.engineErrors, report.emptyGraphs]).toEqual([
      9, 1, 2, 3,
    ]);
  });
});

describe('summariseFailedEdgeCoverage', () => {
  const oneCase = (
    rows: Array<[string, string, number, number]> | undefined,
    metricKeys: string[],
  ) => ({
    // Mirrors the loader: the bridge's 4-tuples become the engine's per-edge
    // records, so the counter is fed exactly what the signal is fed.
    failedTraceEdges: rows?.map(([caller, callee, failed, baseline]) => ({
      caller,
      callee,
      failed,
      baseline,
    })),
    metricKeys: new Set(metricKeys),
  });

  it('counts the cases, records and in-graph evidence a run actually loaded', () => {
    const coverage = summariseFailedEdgeCoverage([
      oneCase(
        [
          ['a', 'b', 10, 2],
          ['a', 'c', 3, 0],
        ],
        ['a', 'b', 'c'],
      ),
      oneCase([['a', 'b', 5, 5]], ['a', 'b']),
    ]);

    expect(coverage).toEqual({
      cases: 2,
      casesWithEdges: 2,
      edges: 3,
      inGraphEdges: 3,
      // (10 - 2) + 3 + max(0, 5 - 5)
      netFailures: 11,
    });
  });

  it('separates RECORDS from usable evidence when the callee has no metric series', () => {
    // The signal drops an edge to a service with no rankable node, including
    // from its normalisation denominator. Counting it as usable would report
    // evidence the ranking never received — exactly the confusion this counter
    // exists to prevent.
    const coverage = summariseFailedEdgeCoverage([
      oneCase(
        [
          ['a', 'loadgenerator', 400, 0],
          ['a', 'c', 4, 0],
        ],
        ['a', 'c'],
      ),
    ]);

    expect(coverage.edges).toBe(2);
    expect(coverage.inGraphEdges).toBe(1);
    expect(coverage.netFailures).toBe(4);
  });

  it('treats a self-edge as a record but not as in-graph evidence', () => {
    const coverage = summariseFailedEdgeCoverage([oneCase([['a', 'a', 7, 0]], ['a'])]);

    expect(coverage.edges).toBe(1);
    expect(coverage.inGraphEdges).toBe(0);
    expect(coverage.netFailures).toBe(0);
  });

  it('clamps a negative net at zero, like the signal does', () => {
    const coverage = summariseFailedEdgeCoverage([
      oneCase(
        [
          ['a', 'b', 1, 9],
          ['a', 'c', 2, 0],
        ],
        ['a', 'b', 'c'],
      ),
    ]);

    expect(coverage.inGraphEdges).toBe(2);
    expect(coverage.netFailures).toBe(2);
  });

  it('reports an EMPTY evidence class as zero, not as a healthy run', () => {
    // The shape that reads as "the signal changed nothing": every counter zero.
    const absent = summariseFailedEdgeCoverage([oneCase(undefined, ['a'])]);
    expect(absent).toEqual({
      cases: 1,
      casesWithEdges: 0,
      edges: 0,
      inGraphEdges: 0,
      netFailures: 0,
    });
    expect(summariseFailedEdgeCoverage([oneCase([], ['a'])])).toEqual(absent);
    expect(summariseFailedEdgeCoverage([])).toEqual({
      cases: 0,
      casesWithEdges: 0,
      edges: 0,
      inGraphEdges: 0,
      netFailures: 0,
    });
  });

  it('renders one line that names every counter', () => {
    const line = formatFailedEdgeCoverageLine({
      cases: 1422,
      casesWithEdges: 12,
      edges: 30,
      inGraphEdges: 7,
      netFailures: 41,
    });

    expect(line).toBe(
      'Data:   failed edges in 12/1422 cases (30 records, 7 in-graph, net 41 failures)',
    );
  });

  it('names each of the EIGHT the mirror added when it leaves its default, and only then', () => {
    // The shipped line above is the negative half — nothing printed. This is the positive half, and it is
    // the one that matters more: a line that printed NONE of the eight would satisfy every assertion up
    // there, so the omission rule is only fenced once both directions are asserted.
    //
    // Each row is a field, the value a dispatch would send, and the token the line must gain. The shipped
    // value is checked first in the same loop, so a field that printed unconditionally would fail here
    // rather than pass the negative half by accident.
    const rows: readonly { patch: Partial<FSE26RunConfig>; token: string; shipped: string }[] = [
      { patch: { traceWeight: 1 }, token: 'traceWeight=1', shipped: 'traceWeight' },
      { patch: { topoWeight: 0.25 }, token: 'topoWeight=0.25', shipped: 'topoWeight' },
      { patch: { collisionWeight: 0.5 }, token: 'collisionWeight=0.5', shipped: 'collisionWeight' },
      { patch: { prismWeight: 0.125 }, token: 'prismWeight=0.125', shipped: 'prismWeight' },
      {
        patch: { collapseDiscount: 0.4 },
        token: 'collapseDiscount=0.4',
        shipped: 'collapseDiscount',
      },
      {
        patch: { suppressIdleTransients: true },
        token: 'suppressIdleTransients=true',
        shipped: 'suppressIdleTransients',
      },
      {
        patch: { suppressNearZeroBaselineRise: true },
        token: 'suppressNearZeroBaselineRise=true',
        shipped: 'suppressNearZeroBaselineRise',
      },
      // Iteration 190's pair. The WEIGHT rides the same omit-when-default rule — it ships at 0 — and the
      // SCOPE is nested under it, because a scope combined with a zero deduction is not a configuration the
      // engine can distinguish: the map is never built.
      { patch: { topoDiscount: 0.5 }, token: 'topoDiscount=0.5', shipped: 'topoDiscount' },
      // Iteration 195's gate, nested under the same weight as the scope and for the same reason. It is
      // printed whenever the weight is non-zero — INCLUDING at 0, the value it ships with — because a gated
      // arm and an ungated one differ in this field alone, and a line that omitted it at its default would
      // render the two byte-identically on the artifact whose job is to attribute the difference.
      {
        patch: { topoDiscount: 0.5, topoDiscountGate: 0.5 },
        token: 'topoDiscountGate=0.5',
        shipped: 'topoDiscountGate',
      },
      // …and the closure, nested under the same weight. Its shipped value is a NAME rather than a number, so
      // this row is the one that proves the omit-when-default rule was not written for numbers alone: a `sum`
      // arm and the shipped run would otherwise be byte-identical on the artifact that attributes the two.
      {
        patch: { topoDiscount: 0.5, topoClosure: 'sum' },
        token: 'topoClosure=sum',
        shipped: 'topoClosure',
      },
    ];
    for (const { patch, token, shipped } of rows) {
      expect(
        formatFSE26ConfigLine(makeConfig()),
        `${shipped} printed at its shipped value`,
      ).not.toContain(shipped);
      expect(formatFSE26ConfigLine(makeConfig(patch)), `${token} missing`).toContain(token);
    }
    // `prismPooling` is the eighth and the one that is NOT a plain omit-when-default field, because the
    // pooling is INERT at a zero weight: printing it there would report a difference the engine cannot
    // have. So it is nested under the weight, exactly as `failedEdgeMode` is nested under its own — and
    // asserting that nesting is the point, because "omitted when default" and "omitted when inert" are
    // different rules and only one of them is right for a value the engine multiplies by zero.
    expect(formatFSE26ConfigLine(makeConfig({ prismPooling: 'conjunctive' }))).not.toContain(
      'prismPooling',
    );
    expect(
      formatFSE26ConfigLine(makeConfig({ prismWeight: 0.125, prismPooling: 'conjunctive' })),
    ).toContain('prismPooling=conjunctive');
    // …and the shipped pooling stays off even once the weight is on, so an ablation of the pooling alone
    // is visible while the shipped pairing keeps the line it always had.
    expect(formatFSE26ConfigLine(makeConfig({ prismWeight: 0.125 }))).not.toContain('prismPooling');
    // The gate is READ from an artifact that predates it, and reads as the ENGINE'S default rather than as
    // `undefined`: this record is what a JSON artifact is parsed back into, so a run published before the
    // field existed must still render a line a reader can attribute — and the value it renders has to be the
    // one the engine would have used, not the one that happened to be shipped when the field was added.
    const legacy: { topoDiscountGate?: number } = makeConfig({ topoDiscount: 0.5 });
    delete legacy.topoDiscountGate;
    expect(formatFSE26ConfigLine(legacy as Parameters<typeof formatFSE26ConfigLine>[0])).toContain(
      `topoDiscountGate=${DEFAULT_TOPO_DISCOUNT_GATE}`,
    );
  });

  it('renders the edge-rise axis with the quantity it is measured against', () => {
    // The axis gained a SECOND half in iteration 308: `2` compares an edge's rise to a constant and
    // `2:inbound` compares it to the caller's own inbound rise — the same threshold, a different rule, and
    // different units. The renderer tested `typeof … === 'number'`, so an inbound arm would have printed
    // NOTHING, on the one field whose absence is a rule: the line would have reported the absence of an axis
    // that was set. Two dispatches, one artifact, byte-identical.
    //
    // Nested under the weight it belongs to, like the gate and the closure above it: a threshold combined
    // with a zero deduction is not a configuration the engine can distinguish, because the map is never built.
    const absolute: Partial<FSE26RunConfig> = {
      topoDiscount: 0.5,
      topoEdgeRise: { threshold: 2, against: 'absolute' },
    };
    const inbound: Partial<FSE26RunConfig> = {
      topoDiscount: 0.5,
      topoEdgeRise: { threshold: 2, against: 'inbound' },
    };
    expect(formatFSE26ConfigLine(makeConfig())).not.toContain('topoEdgeRise');
    expect(formatFSE26ConfigLine(makeConfig(absolute))).toContain('topoEdgeRise=2');
    expect(formatFSE26ConfigLine(makeConfig(inbound))).toContain('topoEdgeRise=2:inbound');
    // …and the two renderings DIFFER, which is what the record keeping the pair rather than the number buys:
    // the configurations differ by a divisor, so an artifact that collapsed them could not attribute either.
    expect(formatFSE26ConfigLine(makeConfig(absolute))).not.toEqual(
      formatFSE26ConfigLine(makeConfig(inbound)),
    );
    // The `absolute` suffix is OMITTED rather than printed — it is the axis's first form, every artifact that
    // carries one was taken with it, and a line that grew a suffix would break the round trip through
    // `parseTopoEdgeRise` that the configuration line is supposed to have.
    expect(formatFSE26ConfigLine(makeConfig(absolute))).not.toContain(':absolute');
  });

  it('prints the four guard poles, including the one whose shipped value is the silent pole', () => {
    // These four sit outside the mirror: three ship `false` and print only when an arm flips them, and the
    // demand guard ships `true` and prints only when an arm turns it OFF. The last one is the reason this
    // block exists at all — "print what is non-default" and "print what is true" are different rules, and a
    // line that printed `suppressDemandMetrics=true` for the shipped run would claim an ablation nobody ran.
    const offPoles: readonly { patch: Partial<FSE26RunConfig>; token: string }[] = [
      { patch: { traceSkipsLeader: true }, token: 'traceSkipsLeader=true' },
      { patch: { suppressZeroBaselineLatency: true }, token: 'suppressZeroBaselineLatency=true' },
      { patch: { capTrendBonusAtDeviation: true }, token: 'capTrendBonusAtDeviation=true' },
    ];
    for (const { patch, token } of offPoles) {
      const field = token.split('=')[0]!;
      expect(
        formatFSE26ConfigLine(makeConfig()),
        `${field} printed at its shipped pole`,
      ).not.toContain(field);
      expect(formatFSE26ConfigLine(makeConfig(patch)), `${token} missing`).toContain(token);
    }
    // The inverted one. Its shipped pole prints NOTHING, and the ablation's pole prints the `false`.
    expect(formatFSE26ConfigLine(makeConfig())).not.toContain('suppressDemandMetrics');
    expect(
      formatFSE26ConfigLine(makeConfig({ suppressDemandMetrics: false })),
      'an arm that turns the demand guard off must say so',
    ).toContain('suppressDemandMetrics=false');
  });
});
