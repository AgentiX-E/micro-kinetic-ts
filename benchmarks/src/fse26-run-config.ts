/**
 * Build the REPORTED configuration for the FSE'26 half — the record the `Config:` line and the JSON artifact
 * are both rendered from.
 *
 * ## The defect this module closes
 *
 * `topoClosure` was forwarded to the engine (`buildFse26EngineOptions`) and **not** to this record. Dispatch
 * `41053711414` asked for `topo_closure=sum`, the engine ran `sum`, and the run's own configuration line read
 * `topoClosure=max` — the shipped value — because {@link FSE26RunConfig.topoClosure} is optional and the line
 * renders `?? DEFAULT_TOPO_CLOSURE`. The numbers were therefore a `sum` measurement published under a `max`
 * label: an artifact asserting a configuration the run did not have, which is the same failure
 * `micro-kinetic-ts-docs/dispatch-surface-audit.md` records in the other direction (a knob that reaches the label and not the
 * engine).
 *
 * The hole was structural rather than clerical. The golden half renders its line straight from the parsed
 * options (`rcaeval-engine-options.ts`), so it cannot disagree with itself; this half renders from a RECORD,
 * and an optional field on that record is a field a producer may forget. `fse26-engine-options.ts` was
 * extracted from `main()` for exactly this reason — "a file that calls `main()` at import time is importable
 * by nothing" — and this module is the same extraction for the other object, so that the mapping from parsed
 * options to the reported record is checkable in a test instead of readable only in a 60-line literal.
 *
 * ## What the invariant is
 *
 * {@link buildFse26RunConfig} and {@link buildFse26EngineOptions} are two projections of one input, and the
 * property that matters is that they agree: **every option the engine receives must be an option the artifact
 * can state**, at the same value. `fse26-run-config.test.ts` asserts that over the key sets rather than over a
 * hand-written list, and `NOT_REPORTED_FSE26_OPTION_KEYS` names the options that are deliberately absent (the
 * run harness's own switches, which describe the invocation rather than the configuration).
 *
 * @module benchmarks/fse26-run-config
 */

import { DEFAULT_CONTAINMENT_ORDER } from '../../src/tree/index.js';

import type { Fse26CliOptions } from './fse26-cli.js';
import { DEFAULT_FSE26_ERROR_CONTAINMENT } from './fse26-cli.js';
import type { FSE26RunConfig } from './fse26-report.js';

/**
 * Engine options that are deliberately NOT part of the reported configuration, and are not options at all.
 *
 * `faultFreeProfile` is a CORPUS ARTIFACT — hundreds of `(service, channel, centre, scale, rate, windows)`
 * records — handed to the engine as a second argument because the engine is a pure function of its
 * options. It is excluded from the record on the same rule that keeps `dataDir` off it: a multi-megabyte copy
 * of a file the run never quotes is not a configuration field.
 *
 * **The profile is not, however, fully described by the reported weights.** This docblock used to claim it was
 * — "determined by the profile FILE and by the two fields that ARE reported (`faultFreeWeight`,
 * `faultFreeSelection`)" — and that claim is false whenever `faultFreeWeight` is `0`, which is the shipped
 * value. The profile has a SECOND consumer: `latencyExcursions` reads it to measure the per-service excursion
 * the containment order inverts on. With the weight at `0` the first consumer is silent and the second is not,
 * so the profile's *identity* is a configuration field after all — see
 * {@link FaultFreeProfileState} and `FSE26RunConfig.faultFreeProfileDigest`. The blob stays out of the record;
 * its digest goes in.
 *
 * It is named here, rather than silently skipped, so that a reader of this module can tell an exclusion
 * from an oversight — and so that the parity test's filter has one owner.
 */
export const NOT_REPORTED_ENGINE_KEYS = ['faultFreeProfile'] as const;

/**
 * The one thing an artifact needs to know about the fault-free profile: which one it was scored against.
 *
 * A digest and not the path — a path is a location, and two runs of one configuration from two directories are
 * one configuration, which is why `dataDir` is not reported. A digest is a content identity, so two runs that
 * differ only in the band they were scored against stop looking identical.
 *
 * `null` rather than an empty string, because "no profile" is a distinct state and not a missing value: it is
 * the state in which the containment pass cannot fire.
 */
export interface FaultFreeProfileState {
  /** First 16 hex characters of the profile file's SHA-256, or `null` when the run supplied none. */
  readonly digest: string | null;
}

/** The state of a run that supplied no profile. Named, so a call site says which case it is in. */
export const NO_FAULT_FREE_PROFILE: FaultFreeProfileState = { digest: null };

/**
 * Options that are deliberately NOT part of the reported configuration.
 *
 * Each describes how the run was INVOKED rather than how it was configured: where the corpus was read from,
 * how many cases were taken, where the artifact was written, and what the diagnostic dump was asked to print.
 * Two runs of the same configuration from two directories are the same configuration, so recording the path
 * would make byte-equal configurations look different — the opposite defect to the one above, and the reason
 * this is a named list rather than "everything the builder felt like copying".
 *
 * `fingerprintTopK` is here for a reason worth stating separately, because it is the only member that changes
 * what an ARTIFACT CONTAINS rather than where it is written: it sets the width of the PRESENTATION dump and leaves
 * the published ranking at `analyze(graph, 5)`. It travels with `presentationOut`, which is a path and therefore
 * here for the ordinary reason. The distinction is checkable rather than argued — the ranking is
 * computed before the field is read, so a run at any width writes the same `per-case` rows and the same terms
 * dump. The one thing that does change is the fingerprint's own width, and a dump states that itself: its
 * `capped` census counts the cases the width cut.
 *
 * `topologyBriefOut` is a writer's path, and the thing it writes is not even a rendering of this run's answer: it
 * is the union of the call graphs the engine was handed. It is excluded on the rule that excludes the profile —
 * "no configuration field is a blob" — while the artifact it produces carries its own digest, which is what a
 * replay of the OFFLINE arm names.
 *
 * `dropMetrics` is NOT here: it changes the ranking, so it is reported.
 */
export const NOT_REPORTED_FSE26_OPTION_KEYS = [
  'dataDir',
  'maxCases',
  'output',
  'perCaseOut',
  'leaderboardOut',
  'diagnose',
  'diagnoseLimit',
  'diagnoseDecimals',
  'termsOut',
  'fingerprintOut',
  'presentationOut',
  'depthOut',
  'containmentOut',
  'containmentDepth',
  'fingerprintTopK',
  'topologyBriefOut',
  'faultFreeProfilePath',
] as const;

/**
 * Project parsed options onto the record both renderings of the run configuration come from.
 *
 * Every field is copied EXPRESSLY. A spread of `opts` would make the record complete by accident and would
 * also carry the harness options into it, so the parity test would pass on a record that names the corpus
 * directory — the copy is the point, and the test is what stops it from being forgotten.
 *
 * `profile` is the second argument because it is the one input the command line does not carry. It is
 * `{ digest: null }` when the run supplied no profile, and that is not the same configuration as a run that
 * supplied one: the containment pass reads the profile for its excursions, so with the shipped
 * `faultFreeWeight` of `0` the two runs are identical under every other field and differ by 15 cases.
 *
 * @param opts - Parsed command-line options.
 * @param profile - The content digest of the fault-free profile, or `{ digest: null }` when none was given.
 * @returns The configuration recorded on the header line and in the artifact's `config` block.
 */
export function buildFse26RunConfig(
  opts: Fse26CliOptions,
  profile: FaultFreeProfileState,
): FSE26RunConfig {
  return {
    selfAnomalyWeight: opts.selfAnomalyWeight,
    logWeight: opts.logWeight,
    restartWeight: opts.restartWeight,
    logSignalMode: opts.logMode,
    logNormalisation: opts.logNormalisation,
    rankNormalization: opts.rankNormalization,
    anomalyNormalizeNodeThreshold: opts.anomalyNormalizeNodeThreshold,
    dropMetrics: opts.dropMetrics,
    eventExtraLabels: opts.eventExtraLabels,
    metricRiseCeiling: opts.metricRiseCeiling,
    dropDeviationMode: opts.dropDeviationMode,
    baselineAnchor: opts.baselineAnchor,
    transientGuardTest: opts.transientGuardTest,
    metricFleetBaseline: opts.metricFleetBaseline,
    suppressDemandMetrics: opts.suppressDemandMetrics,
    failedEdgeWeight: opts.failedEdgeWeight,
    failedEdgeMode: opts.failedEdgeMode,
    failedEdgeMinRecords: opts.failedEdgeMinRecords,
    latWeight: opts.latWeight,
    latMinRise: opts.latMinRise,
    latFloorJurisdiction: opts.latFloorJurisdiction,
    latCreditShape: opts.latCreditShape,
    latBaselineShrinkMs: opts.latBaselineShrinkMs,
    fanoutLatencyWeight: opts.fanoutLatencyWeight,
    ingressAbortWeight: opts.ingressAbortWeight,
    logTransferWeight: opts.logTransferWeight,
    filesystemRiseWeight: opts.filesystemRiseWeight,
    tauWeight: opts.tauWeight,
    poolMetricPenaltyWeight: opts.poolMetricPenaltyWeight,
    stabilityWeight: opts.stabilityWeight,
    faultFreeWeight: opts.faultFreeWeight,
    faultFreeSelection: opts.faultFreeSelection,
    faultFreeProfileDigest: profile.digest,
    // The label prior's pair. Stated unconditionally on the record for the reason the closure is: the term ships
    // OFF, so these two fields are the only thing that can tell a measured arm from the shipped run on an
    // artifact — and the history behind them is DERIVED from the corpus (never a path), which is why no third
    // field follows them.
    labelPriorWeight: opts.labelPriorWeight,
    labelPriorMarginGate: opts.labelPriorMarginGate,
    // Stated unconditionally on the same rule as the pair above, and for a sharper reason: `tail` is the only arm
    // on this axis that can keep `Top@1`, so an artifact that recorded the weight and the gate but not the
    // jurisdiction could not tell the surviving arm from the refused one.
    labelPriorJurisdiction: opts.labelPriorJurisdiction,
    labelPriorHeadPin: opts.labelPriorHeadPin,
    containmentExcursions:
      // The ENGINE's default, not `!== false`: the pass ships ON, so reading `undefined` as "off" would
      // report `absent` for a run that asked for nothing and got the shipped behaviour.
      (opts.containmentOrder ?? DEFAULT_CONTAINMENT_ORDER) && profile.digest !== null
        ? 'measured'
        : 'absent',
    selfTimeWeight: opts.selfTimeWeight,
    latencyMagnitudeWeight: opts.latencyMagnitudeWeight,
    selfTimeScope: opts.selfTimeScope,
    stabilityScope: opts.stabilityScope,
    victimWeight: opts.victimWeight,
    dualFamilyWeight: opts.dualFamilyWeight,
    podStateWeight: opts.podStateWeight,
    dualFamilyGate: opts.dualFamilyGate,
    dualFamilyGateMode: opts.dualFamilyGateMode,
    temporalWeight: opts.temporalWeight,
    onsetShape: opts.onsetShape,
    // The eight the mirror made reachable on this half. Carried on the config rather than left to the
    // line's default so that the JSON artifact records them too: the line may OMIT a default, and a
    // reader of the JSON must not have to know that an absent key means the shipped value.
    traceWeight: opts.traceWeight,
    traceSkipsLeader: opts.traceSkipsLeader,
    containmentOrder: opts.containmentOrder,
    errorContainment: opts.errorContainment ?? DEFAULT_FSE26_ERROR_CONTAINMENT,
    // Stated unconditionally, like `containmentOrder`: the switch ships ON, so a run that turned it off must
    // name itself on the artifact rather than render byte-identically to the shipped configuration.
    licenseByExcursion: opts.licenseByExcursion,
    containmentMargin: opts.containmentMargin,
    failureContainment: opts.failureContainment,
    failureAttribution: opts.failureAttribution,
    failureContainmentScope: opts.failureContainmentScope,
    failedEdgeFirst: opts.failedEdgeFirst,
    failedEdgeFirstScope: opts.failedEdgeFirstScope,
    failedEdgeGateMode: opts.failedEdgeGateMode,
    topoWeight: opts.topoWeight,
    topoDiscount: opts.topoDiscount,
    topoDiscountScope: opts.topoDiscountScope,
    topoDiscountGate: opts.topoDiscountGate,
    // The deduction's CLOSURE, and the field whose absence from this object is the defect in the module
    // docblock: the engine aggregated by `sum` while the line reported the shipped `max`.
    topoClosure: opts.topoClosure,
    // The ADMISSION threshold, carried for the same reason the closure is: an arm that reads an edge the
    // shipped run does not read must be able to attribute its own number, and `null` (the shipped reading)
    // is recorded rather than omitted so the JSON says "the channel predicate decided alone" instead of
    // leaving a reader to infer it from an absence.
    topoEdgeRise: opts.topoEdgeRise,
    // Carried at the parsed value since iteration 551: the FSE'26 CLI can now arm the corroborated-callee rule
    // (`--callee-resource-promotion on`), so the record states the rule the engine actually ran rather than the
    // shipped default it used to be able to assume. Recorded at `off` too, so the artifact says which rule
    // produced it.
    calleeResourcePromotion: opts.calleeResourcePromotion,
    // …and the SET the ranking covered, which is the field `micro-kinetic-ts-docs/topo-discount-scope.md` §7.4 makes
    // load-bearing: a node the deduction explains in full is absent rather than last, so a run that widened the
    // set must say so on its own line rather than leave it to be inferred from the score column.
    poolAdmission: opts.poolAdmission,
    collisionWeight: opts.collisionWeight,
    prismWeight: opts.prismWeight,
    prismPooling: opts.prismPooling,
    collapseDiscount: opts.collapseDiscount,
    suppressIdleTransients: opts.suppressIdleTransients,
    suppressNearZeroBaselineRise: opts.suppressNearZeroBaselineRise,
    suppressZeroBaselineLatency: opts.suppressZeroBaselineLatency,
    capTrendBonusAtDeviation: opts.capTrendBonusAtDeviation,
    // The anomaly composition: carried so the JSON records it too, and printed unconditionally by the
    // line, because on the golden half these four ARE the ranking.
    anomalyTrendWeight: opts.anomalyTrendWeight,
    anomalyBurstWeight: opts.anomalyBurstWeight,
    anomalyCvWeight: opts.anomalyCvWeight,
    anomalyBreadthWeight: opts.anomalyBreadthWeight,
    anomalyBreadthGate: opts.anomalyBreadthGate,
  };
}
