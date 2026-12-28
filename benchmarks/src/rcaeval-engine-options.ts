/**
 * The RCAEval runner's engine-option assembly, and the configuration line its artifact carries.
 *
 * ## Why these two live here rather than in the runner
 *
 * They lived inside `run-rcaeval.ts`, which calls `main()` at import time and is therefore
 * importable by nothing — the exact defect `fse26-engine-options.ts` records having fixed on ITS
 * half: *"This lived inside `run-fse26.ts`'s `main()`, which calls itself on import and therefore
 * cannot be called from a test — so nothing could check that an option reached the engine."* The
 * same hole was closed on the FSE'26 side and left open on the golden side, and the cost was not
 * hypothetical: the line this module renders **omitted three of the fifteen fields
 * `REPORTED_CONFIG_FIELDS` requires**, including the two that dominate the shipped ranking.
 *
 * Extracting them makes both halves checkable, and it is the check that matters rather than the
 * extraction: `buildRCAEvalEngineOptions` returns the exact object the engine's constructor
 * receives, and {@link formatSignalLine} renders the artifact's record of it, so a test can hold
 * the two against each other instead of against a list somebody remembered to update.
 *
 * ## The rule the line obeys
 *
 * Every option the runner FORWARDS is named, unconditionally — and, since iteration 292, so are the three
 * engine defaults this half cannot dispatch (`containmentOrder`, `failureContainment`, `failureAttribution`),
 * read from the constants rather than restated. The reason is a run rather than a principle: iteration 291
 * flipped `failureContainment` under every golden cell and the line did not move a byte, so two runs with
 * different engines produced byte-identical artifacts on the one surface whose job is to say otherwise. That is
 * stricter than the FSE'26
 * line's `omit when it holds its default`, and deliberately so: that rule is only safe while the
 * default is ZERO, and the shipped values here are not — `latWeight=0.561495` with
 * `latMinRise=10.3` were measured as a PAIR (+56 cases, none regressed), `poolMetricPenaltyWeight`
 * as +6, and `stabilityWeight` as +1 — so an omission would render the shipped run and its ablation
 * byte-identically, which is the defect the line exists to prevent.
 *
 * @module benchmarks/rcaeval-engine-options
 */

import type {
  BaselineAnchor,
  CalleeResourcePromotion,
  DropDeviationMode,
  DualFamilyGateMode,
  FailedEdgeCredit,
  FailedEdgeGateMode,
  FailedEdgeMutualRule,
  FailedEdgeOverrideRule,
  FaultFreeProfile,
  FaultFreeSelection,
  LabelPriorHeadPin,
  LabelPriorJurisdiction,
  LogNormalisation,
  LogSignalMode,
  OnsetShape,
  PoolAdmission,
  PrismPooling,
  SelfTimeScope,
  StabilityScope,
  TopoClosure,
  TopoDiscountScope,
  TopoEdgeRise,
  TopoPrecedence,
  TransientGuardTest,
} from '../../src/tree/index.js';
import {
  DEFAULT_CONTAINMENT_ORDER,
  DEFAULT_FAILURE_ATTRIBUTION,
  DEFAULT_FAILURE_CONTAINMENT,
  formatTopoEdgeRise,
  type ContainmentScale,
  type SourceScreen,
} from '../../src/tree/index.js';

import type { CliOptions } from './rcaeval-cli.js';

/** The ranking options, consumed by the pruner's first constructor argument. */
export interface RCAEvalSignalOptions {
  readonly temporalWeight: number;
  readonly onsetShape: OnsetShape;
  readonly stabilityWeight: number;
  /**
   * Weight on the fault-free frequency prior. Required for the reason every weight here is: the shipped value
   * is 0, which is exactly what a silently dropped option produces.
   */
  readonly faultFreeWeight: number;
  /** Which channel that prior reads. Two hypotheses, not two spellings — see `fault-free-profile.ts`. */
  readonly faultFreeSelection: FaultFreeSelection;
  /**
   * The corpus profile, when this run has one.
   *
   * DECLARED here but never WRITTEN by {@link buildRCAEvalEngineOptions}: the profile is data rather than
   * configuration, so the runner merges it in after the projection. Declaring it keeps the merge type-checked
   * instead of passing an excess property, and leaving it unwritten keeps the option-key fence honest — a key
   * with no parser counterpart would make that fence unprovable rather than false.
   */
  readonly faultFreeProfile?: FaultFreeProfile | undefined;

  /**
   * The BASE term's coefficient — see `CliOptions.selfAnomalyWeight`.
   *
   * Required for the reason every weight here is, and for one more: this is the coefficient every published
   * score is built on, so a runner that inherited the engine's default by omission would still produce the right
   * number today and an unattributable one the day the constant moves.
   */
  readonly selfAnomalyWeight: number;
  /**
   * The SELF-TIME prior: the share of a service's own latency rise that no callee can explain.
   *
   * Required here for the reason every other weight is: the engine's default is 0, and a runner that
   * inherited it by omission could not state the term on an artifact — the defect this file exists to
   * prevent, one term over. It ships at the engine's 0 until a measurement enrols it.
   */
  readonly selfTimeWeight: number;
  /**
   * The scale that weight reads — `absolute` (every published number) or `fleet` (the degree-conditioned
   * residual).
   *
   * Required for the reason the weight is: the two are ONE configuration, and a runner that inherited the scope
   * by omission would report a run whose weight multiplies a statistic it never named.
   */
  readonly selfTimeScope: SelfTimeScope;
  readonly stabilityScope: StabilityScope;
  /**
   * The emission term — the collision source's own `Δλ`, in errors per request.
   *
   * Required here for the reason every other weight is: the engine ships it at 0, so a runner that inherited
   * the default by omission could not state the term on an artifact, and the measured arm and the shipped run
   * would render identically.
   */
  readonly emissionWeight: number;
  /**
   * The latency-magnitude term — the candidate's own `latency-90` level rise read as a magnitude.
   *
   * Required here for the reason every other weight is: the engine ships it at 0, so a runner that
   * inherited the default by omission could not state the term on an artifact, and the measured arm and the
   * shipped run would render identically.
   */
  readonly latencyMagnitudeWeight: number;
  /**
   * The unit the containment pass compares a pair in — see `CliOptions.containmentScale`.
   *
   * Required rather than optional, on the rule every field in this interface follows: an absent field inherits the
   * pruner's default silently, and the shipped default is exactly what a dropped option produces.
   */
  readonly containmentScale: ContainmentScale;
  /**
   * Whether the containment pass asks its callee to be a source — see `CliOptions.containmentSourceScreen`.
   *
   * REQUIRED rather than optional, on the rule `containmentScale` states beside it: a signal block that omitted it
   * would inherit the default silently, and a run that meant to carry the screen would publish the control's cells
   * under a configuration line that agreed with them.
   */
  readonly containmentSourceScreen: SourceScreen;
  /** The internal/external symmetry mask — see `CliOptions.victimWeight`. */
  readonly victimWeight: number;
  /** The dual-family presence bonus — see `CliOptions.dualFamilyWeight`. */
  readonly dualFamilyWeight: number;
  /**
   * The label prior's price — see `CliOptions.labelPriorWeight`.
   *
   * The PROFILE it prices is not on this object: it is per case, because a case is scored on its own candidate set
   * and the case in hand is excluded from its own history. It travels on the graph
   * (`BenchmarkCase.labelPrior` → `BuildFaultGraphOptions.labelPrior`), which is why this projection carries the
   * weight and the gate and nothing else.
   */
  readonly labelPriorWeight: number;
  /** The margin gate that decides when that weight may be spent — see `CliOptions.labelPriorMarginGate`. */
  readonly labelPriorMarginGate: number;
  /**
   * Where in the ranking that price may be spent — see `CliOptions.labelPriorJurisdiction`.
   *
   * On the projection rather than left to the engine's default because the two words are the difference between
   * the refused arm and the one that survives on the panel this half is the control for, and a dropped key would
   * report the depth of the pinned arm under the shipped configuration's name.
   */
  readonly labelPriorJurisdiction: LabelPriorJurisdiction;
  /**
   * The `tail` head pin's RELEASE policy — see `CliOptions.labelPriorHeadPin`.
   *
   * On the projection rather than left to the engine's default because a bare run of the shipped engine IS this
   * value, and a dropped key would report the 519 order under the shipped configuration's name. `corroborated`
   * is the shipped policy since iteration 535; `always` stays reachable so a dispatch can ablate it.
   */
  readonly labelPriorHeadPin: LabelPriorHeadPin;
  /**
   * The dual-family membership's POPULATION — see `CliOptions.dualFamilyGate`.
   *
   * Required rather than optional for the reason every weight here is: the engine's default is 0, so a
   * dropped key would run the ungated membership while the artifact reported a gated one.
   */
  readonly dualFamilyGate: number;
  /** Which fleet-relative comparison that gate applies — see `CliOptions.dualFamilyGateMode`. */
  readonly dualFamilyGateMode: DualFamilyGateMode;
  /**
   * The per-edge latency pair — a WEIGHT and the RISE FLOOR it was measured with.
   *
   * The two are one configuration rather than two settings: the floor is not safe on its own, and
   * the weight's zero-regression window ends far below its shipped value without it. They are
   * required fields here, not optionals, for the reason `fse26-engine-options.ts` records about its
   * own: a PARTIAL passed through would be a silent no-op if a key were ever misspelled, and this
   * module exists because an option did exactly that — it was absent, and nothing could see it.
   */
  readonly latWeight: number;
  readonly latMinRise: number;
  /**
   * The failed-edge direction term's weight, on the same footing as the latency pair above.
   *
   * Required rather than optional for the reason this whole interface exists: a partial passed through would be
   * a silent no-op, and this field spent six iterations absent — the golden half of the kill criterion could
   * not be asked for at all.
   */
  readonly failedEdgeWeight: number;
  /** Which bar that weight's rise is read against — see `CliOptions.failedEdgeGateMode`. */
  readonly failedEdgeGateMode: FailedEdgeGateMode;
  /** The share of the case's own champion the rise must clear, read only at `fleet`. */
  readonly failedEdgeGateShare: number;
  /** How much of the term's weight the failed-call channel's evidence buys — see `TreePrunerOptions.failedEdgeCredit`. */
  readonly failedEdgeCredit: FailedEdgeCredit;
  /** What a mutually failing pair contributes — see `TreePrunerOptions.failedEdgeMutualRule`. */
  readonly failedEdgeMutualRule: FailedEdgeMutualRule;
  /** Whether a charge may override when its own evidence is contradicted — see `TreePrunerOptions.failedEdgeOverrideRule`. */
  readonly failedEdgeOverrideRule: FailedEdgeOverrideRule;
  readonly poolMetricPenaltyWeight: number;
  readonly collisionWeight: number;
  readonly topoWeight: number;
  /** Topological deduction strength (0 = off). */
  readonly topoDiscount: number;
  /** Which channels the topological deduction may act on — see `TopoDiscountScope`. */
  readonly topoDiscountScope: TopoDiscountScope;
  /** The smallest explained share at which the deduction may charge a node — see `TreePrunerOptions.topoDiscountGate`. */
  readonly topoDiscountGate: number;
  /** How the deduction's explanation is aggregated over a caller's callees — see `TopoClosure`. */
  readonly topoClosure: TopoClosure;
  /** Whether a call boundary may carry a movement backwards in time — see `TopoPrecedence`. */
  readonly topoPrecedence: TopoPrecedence;
  /** Whether a corroborated callee is promoted ahead of an uncorroborated head — see `CalleeResourcePromotion`. */
  readonly calleeResourcePromotion: CalleeResourcePromotion;
  /** The smallest out-edge rise at which an edge stands in for a response channel — see `TopoEdgeRise`. */
  readonly topoEdgeRise: TopoEdgeRise | null;
  /** Which SET of nodes the ranking may answer with — see `PoolAdmission`. */
  readonly poolAdmission: PoolAdmission;
  readonly logWeight: number;
  readonly restartWeight: number;
  readonly logSignalMode: LogSignalMode;
  /**
   * The log term's SCALE — see `LogNormalisation`.
   *
   * Parsed and reported on this chain even though this chain does not dispatch it: the gap is registered in
   * `dispatch-surface-census.test.ts` with its reason, and a field that cannot be stated would make the gap
   * unevaluable rather than merely undispatched.
   */
  readonly logNormalisation: LogNormalisation;
  readonly traceWeight: number;
  /** Whether the trace vote is withheld from the anomaly leader — see `CliOptions.traceSkipsLeader`. */
  readonly traceSkipsLeader: boolean;
  readonly prismWeight: number;
  readonly prismPooling: PrismPooling;
}

/**
 * The engine's SECOND constructor argument: `Partial<TopologyFaultGraphConfig>`.
 *
 * These four travelled in the object above until this split, and the cost was not theoretical:
 * `TreePrunerOptions` does not declare any of them, so `new TreePruner(options)` spread them into the
 * pruner's own options **where nothing read them** — the fault graph is built from
 * `...this.topologyConfig` alone. They reached the engine through a hand-written SECOND literal at the
 * call site instead, which is a second owner of the same four values and the place a silent omission
 * would hide: drop one there and that term silently reverts to the engine's default with nothing
 * failing.
 *
 * The FSE'26 half has separated the two from the start (`Fse26EngineOptions.signals` /
 * `.topology`). This is that shape, and the membership of each list is asserted against the engine's
 * own declarations rather than remembered.
 */
export interface RCAEvalTopologyOptions {
  readonly collapseDiscount: number;
  /** The largest ratio one metric's deviation may reflect; `0` = unbounded. */
  readonly metricRiseCeiling: number;
  /** How a metric's drop becomes a deviation (`bounded` = shipped, `log` = symmetric). */
  readonly dropDeviationMode: DropDeviationMode;
  /**
   * Which WINDOW the deviation is measured between (`whole-file` = shipped, `pre-injection` = the
   * post-injection excursion over the pre-injection level).
   *
   * Beside the drop mode because the two answer the same question at different depths: the mode decides how a
   * direction becomes a number, the window decides which samples that number is measured on. Both are
   * arguments to `TopologyFaultGraphConfig`, i.e. to the graph's construction rather than to the ranking.
   */
  readonly baselineAnchor: BaselineAnchor;
  readonly rankNormalization: boolean;
  /**
   * The node count at or above which `rankNormalization` runs at all.
   *
   * In this list rather than in `signals`, and not because it is a switch: it is an argument to
   * {@link TopologyFaultGraphConfig}, which is this object's subject — the fault graph's own construction. A
   * value that decided the population of a *ranking term* would belong above; this one decides which graphs
   * the graph BUILDER rescales, so a reader looking for which cases a mechanism reached finds it beside the
   * mechanism's flag.
   */
  readonly anomalyNormalizeNodeThreshold: number;
  readonly suppressIdleTransients: boolean;
  /** The transient guard's statistic — see `TransientGuardTest`; ships at `endpoint`. */
  readonly transientGuardTest: TransientGuardTest;
  readonly suppressNearZeroBaselineRise: boolean;
  /** Discard a transport channel whose head window has no level — see `CliOptions`. */
  readonly suppressZeroBaselineLatency: boolean;
  /** Cap the trend bonus at its deviation — see `CliOptions`. */
  readonly capTrendBonusAtDeviation: boolean;
  /** The demand guard — see `CliOptions.suppressDemandMetrics` for the measurement that enrolled it. */
  readonly suppressDemandMetrics: boolean;
  /**
   * The anomaly composition's three coefficients — see `CliOptions.anomalyTrendWeight`.
   *
   * Here rather than in `signals` for the reason {@link RCAEvalTopologyOptions.anomalyNormalizeNodeThreshold}
   * gives: they are arguments to the graph builder, not terms in the ranking. On RCAEval RE1 the graph
   * builder's output IS the ranking, so the distinction is about which function reads the value, not about
   * which number it moves.
   */
  readonly anomalyTrendWeight: number;
  readonly anomalyBurstWeight: number;
  readonly anomalyCvWeight: number;
  /** The channels-moved term — see `CliOptions.anomalyBreadthWeight`. */
  readonly anomalyBreadthWeight: number;
  /** The contender gate — see `CliOptions.anomalyBreadthGate`. */
  readonly anomalyBreadthGate: number;
}

/** The engine's two constructor arguments, named so a test can assert both. */
export interface RCAEvalEngineOptions {
  readonly signals: RCAEvalSignalOptions;
  readonly topology: RCAEvalTopologyOptions;
}

/**
 * Every parsed option that must NOT reach the engine.
 *
 * A list of keys here, and a `Record` of reasons in the census
 * (`OPERATIONAL_OPTIONS` in `packages/kinetic/__tests__/unit/dispatch-surface-census.test.ts`), because
 * the two owners answer different questions: this file asserts the PARTITION the builder applies (an
 * option is forwarded or it is not), and the census records WHY each exemption is not a ranking term.
 * "Not a ranking knob" and "a knob that was silently dropped" are the same shape in a set, so an
 * exemption with no stated reason is the failure mode that partition exists to prevent — and the census
 * test asserts the two lists name the same members, in both directions.
 */
export const NON_ENGINE_OPTION_KEYS: readonly string[] = [
  'dataDir',
  'maxCases',
  'system',
  'suite',
  'latencyView',
  'noInjectTime',
  'fusionCeiling',
  'routingProbe',
  'diagnoseDump',
  'diagnoseDecimals',
  // The per-candidate TERM dump. It writes an artifact and changes nothing about the score — the
  // dispatch that produced `fse26-terms.ndjson` reproduced the run's own Top@1 exactly, which is
  // the only reading under which a screen built on such a dump is measuring the engine.
  'termsOut',
  // The containment pass's pair census: an OUTPUT, like the term dump beside it — it re-walks the sweep over the
  // graph the engine already built and writes what it decided, and it changes no score.
  'containmentPairs',
  'lossCensus',
  // How many cases the loader holds at once. A property of the walk, not of the engine: the cell is folded from
  // the slices exactly as it would be folded from one pass (`mergeLoadStats`/`mergeRunResults`), so the published
  // numbers must be identical at any chunk size — `docs/rcaeval-memory-bound.md` measures that invariance.
  'caseChunk',
  // Where the fault-free profile is read FROM. The profile itself reaches the engine through the projection's
  // second argument, because reading a file is IO and this module is the pure projection the fences check; the
  // PATH is a harness option on the same rule as `dataDir` — two runs of one configuration from two files are
  // one configuration.
  'faultFreeProfilePath',
  // Where the band is DERIVED from instead of read. A mode, not a path, and neither a knob nor an output:
  // it selects the estimator's population (`off` = no band, `corpus` = this run's own cells' pre-segments)
  // and the profile reaches the engine through the projection's second argument like any other profile. It
  // is on this list rather than in the artifact's option list because it multiplies nothing — the pass it
  // feeds is `containmentOrder`, which has its own row and its own constant.
  'faultFreeBand',
];

/**
 * Build BOTH of the engine's constructor arguments from the parsed options.
 *
 * The two are returned together rather than assembled where the engine is built, because that is what
 * makes them one list: the runner spreads nothing by hand, so a value cannot be present in one argument
 * and absent from the other. The fields this artifact is permitted to omit are not listed here — they are
 * shared with the ablation runner's artifact and live in `reported-config.ts`.
 *
 * @param opts - The parsed command-line options.
 * @returns `signals` (the first constructor argument) and `topology` (the second).
 */
export function buildRCAEvalEngineOptions(
  opts: CliOptions,
  profile?: FaultFreeProfile | undefined,
): RCAEvalEngineOptions {
  return {
    signals: {
      temporalWeight: opts.temporalWeight,
      onsetShape: opts.onsetShape,
      stabilityWeight: opts.stabilityWeight,
      faultFreeWeight: opts.faultFreeWeight,
      faultFreeSelection: opts.faultFreeSelection,
      // Handed in rather than loaded here, for the reason the FSE'26 twin records: this module is the pure
      // projection, and reading a file inside it would make the projection untestable. Built CONDITIONALLY for
      // the twin's second reason too — the profile is not a parsed option, so an always-present key would enter
      // the forwarded set and break `forwarded ∪ nonEngine = parsed`.
      ...(profile === undefined ? {} : { faultFreeProfile: profile }),
      selfAnomalyWeight: opts.selfAnomalyWeight,
      selfTimeWeight: opts.selfTimeWeight,
      selfTimeScope: opts.selfTimeScope,
      stabilityScope: opts.stabilityScope,
      emissionWeight: opts.emissionWeight,
      latencyMagnitudeWeight: opts.latencyMagnitudeWeight,
      // A MODE rather than a magnitude, forwarded because this half CAN dispatch it: the pass is a measurement of
      // the case and a decision of the run, and the axis this runner only lacks is the profile's origin.
      containmentScale: opts.containmentScale,
      containmentSourceScreen: opts.containmentSourceScreen,
      victimWeight: opts.victimWeight,
      dualFamilyWeight: opts.dualFamilyWeight,
      dualFamilyGate: opts.dualFamilyGate,
      dualFamilyGateMode: opts.dualFamilyGateMode,
      labelPriorWeight: opts.labelPriorWeight,
      labelPriorMarginGate: opts.labelPriorMarginGate,
      labelPriorJurisdiction: opts.labelPriorJurisdiction,
      labelPriorHeadPin: opts.labelPriorHeadPin,
      latWeight: opts.latWeight,
      latMinRise: opts.latMinRise,
      failedEdgeWeight: opts.failedEdgeWeight,
      failedEdgeGateMode: opts.failedEdgeGateMode,
      failedEdgeGateShare: opts.failedEdgeGateShare,
      failedEdgeCredit: opts.failedEdgeCredit,
      failedEdgeMutualRule: opts.failedEdgeMutualRule,
      failedEdgeOverrideRule: opts.failedEdgeOverrideRule,
      poolMetricPenaltyWeight: opts.poolMetricPenaltyWeight,
      collisionWeight: opts.collisionWeight,
      topoWeight: opts.topoWeight,
      topoDiscount: opts.topoDiscount,
      topoDiscountScope: opts.topoDiscountScope,
      topoDiscountGate: opts.topoDiscountGate,
      topoClosure: opts.topoClosure,
      topoPrecedence: opts.topoPrecedence,
      calleeResourcePromotion: opts.calleeResourcePromotion,
      topoEdgeRise: opts.topoEdgeRise,
      poolAdmission: opts.poolAdmission,
      logWeight: opts.logWeight,
      restartWeight: opts.restartWeight,
      logSignalMode: opts.logSignalMode,
      logNormalisation: opts.logNormalisation,
      traceWeight: opts.traceWeight,
      traceSkipsLeader: opts.traceSkipsLeader,
      prismWeight: opts.prismWeight,
      prismPooling: opts.prismPooling,
    },
    topology: {
      collapseDiscount: opts.collapseDiscount,
      metricRiseCeiling: opts.metricRiseCeiling,
      dropDeviationMode: opts.dropDeviationMode,
      baselineAnchor: opts.baselineAnchor,
      rankNormalization: opts.rankNormalization,
      anomalyNormalizeNodeThreshold: opts.anomalyNormalizeNodeThreshold,
      suppressIdleTransients: opts.suppressIdleTransients,
      transientGuardTest: opts.transientGuardTest,
      suppressNearZeroBaselineRise: opts.suppressNearZeroBaselineRise,
      suppressZeroBaselineLatency: opts.suppressZeroBaselineLatency,
      capTrendBonusAtDeviation: opts.capTrendBonusAtDeviation,
      suppressDemandMetrics: opts.suppressDemandMetrics,
      anomalyTrendWeight: opts.anomalyTrendWeight,
      anomalyBurstWeight: opts.anomalyBurstWeight,
      anomalyCvWeight: opts.anomalyCvWeight,
      anomalyBreadthWeight: opts.anomalyBreadthWeight,
      anomalyBreadthGate: opts.anomalyBreadthGate,
    },
  };
}

/**
 * The run's whole configuration, as one line.
 *
 * One owner for two renderings — the console banner and the diagnostic dump's header — for the
 * reason `fse26-report.ts` records about its own pair: a second copy is a second owner, and the day
 * the two drift the artifact describes a configuration nobody ran.
 *
 * It names the configuration the RUN used rather than one of the two arguments it reached the engine
 * through: the fields of `signals` and `topology` together, in a fixed order. That is deliberate, and
 * the test holds the line to the union — an artifact that named only the first argument would omit the
 * four topology switches, which is the same class of omission as naming neither.
 *
 * The order is the order this line has always printed, so splitting the arguments into two objects did
 * not change a byte of the artifacts. The three fields the golden half could not name at all until the
 * previous iteration are marked, because a reader meeting this function next should be able to see
 * which ones the artifact used to lack.
 *
 * @param opts - The parsed options.
 * @returns The line the banner prints and the dump stores verbatim.
 */
export function formatSignalLine(opts: CliOptions): string {
  // The one field on this line whose rendering is not a template: the axis carries a second half
  // (`absolute` / `inbound`) and only the shared formatter knows its spelling. Computed once and hoisted, so
  // the line cannot render two spellings of one option and the parse/format pair stays the only definition.
  const edgeRise = formatTopoEdgeRise(opts.topoEdgeRise);
  return (
    `signals: stabilityWeight=${opts.stabilityWeight} faultFreeWeight=${opts.faultFreeWeight} faultFreeSelection=${opts.faultFreeSelection} collisionWeight=${opts.collisionWeight} ` +
    `topoWeight=${opts.topoWeight} topoDiscount=${opts.topoDiscount} topoDiscountScope=${opts.topoDiscountScope} logWeight=${opts.logWeight} restartWeight=${opts.restartWeight} logSignalMode=${opts.logSignalMode} logNormalisation=${opts.logNormalisation} ` +
    // The three the golden half inherited in silence until this line named them.
    `latWeight=${opts.latWeight} latMinRise=${opts.latMinRise} ` +
    `poolMetricPenaltyWeight=${opts.poolMetricPenaltyWeight} ` +
    // The direction term, named unconditionally like the three above. It is 0 on every published cell, so an
    // omitted-when-default rule would render the measured arm and the shipped configuration byte-identically —
    // the defect this line exists to prevent, one term over.
    `failedEdgeWeight=${opts.failedEdgeWeight} ` +
    // The BAR that weight is read against, named on the failed-edge rule: `absolute` is inert, so an
    // omitted-when-default field would render the fleet arm and the shipped run identically on the artifact
    // whose whole job is to attribute the difference between them.
    `failedEdgeGateMode=${opts.failedEdgeGateMode} failedEdgeGateShare=${opts.failedEdgeGateShare} ` +
    // The CREDIT, named unconditionally on the bar's own rule one field above: it ships at `constant`, where it is
    // inert, and a line that printed only non-defaults would render the proportional arm and the shipped run
    // byte-identically — on the artifact whose whole job is to say how much of the weight the evidence bought.
    `failedEdgeCredit=${opts.failedEdgeCredit} ` +
    // The MUTUAL-PAIR rule, unconditional for the credit's reason: it ships at `credit`, where it is inert, and a
    // line that printed only non-defaults would render the drop arm and the shipped run identically.
    `failedEdgeMutualRule=${opts.failedEdgeMutualRule} ` +
    // The OVERRIDE rule, unconditional for the same reason: it ships at `override`, where it is inert, and a line
    // that printed only non-defaults would render the return-path arm and the shipped run identically.
    `failedEdgeOverrideRule=${opts.failedEdgeOverrideRule} ` +
    `collapseDiscount=${opts.collapseDiscount} metricRiseCeiling=${opts.metricRiseCeiling} ` +
    `dropDeviationMode=${opts.dropDeviationMode} baselineAnchor=${opts.baselineAnchor} ` +
    `traceWeight=${opts.traceWeight} ` +
    // Unconditional: the mask is inert at traceWeight 0, so this field is the only thing that can distinguish a
    // masked arm from the shipped run on the seven cells where the term is off.
    `traceSkipsLeader=${opts.traceSkipsLeader} ` +
    `prismWeight=${opts.prismWeight} prismPooling=${opts.prismPooling} ` +
    `rankNormalization=${opts.rankNormalization} ` +
    `anomalyNormalizeNodeThreshold=${opts.anomalyNormalizeNodeThreshold} ` +
    `suppressIdleTransients=${opts.suppressIdleTransients} ` +
    `transientGuardTest=${opts.transientGuardTest} ` +
    `suppressNearZeroBaselineRise=${opts.suppressNearZeroBaselineRise} ` +
    `suppressZeroBaselineLatency=${opts.suppressZeroBaselineLatency} ` +
    `capTrendBonusAtDeviation=${opts.capTrendBonusAtDeviation} ` +
    // Named unconditionally even though it ships `true`: the ablation is `false`, and a line that printed
    // only the non-default would render this run and its ablation identically — the defect the failed-edge
    // weight's comment above records, one guard over.
    `suppressDemandMetrics=${opts.suppressDemandMetrics} ` +
    // The anomaly COMPOSITION. On this corpus it is the ranking itself (every other term is inert on RE1),
    // so an artifact that omitted it could not attribute a RE1 movement to anything at all.
    `anomalyTrendWeight=${opts.anomalyTrendWeight} ` +
    `anomalyBurstWeight=${opts.anomalyBurstWeight} anomalyCvWeight=${opts.anomalyCvWeight} ` +
    `anomalyBreadthWeight=${opts.anomalyBreadthWeight} anomalyBreadthGate=${opts.anomalyBreadthGate} ` +
    // The self-time term, named unconditionally for the failed-edge reason: it ships at 0, so an
    // omitted-when-default rule would render the measured arm and the shipped run identically.
    // Unconditional, unlike the FSE'26 twin's: this half's census test requires every REPORTED field to be
    // named on the line, and the scope is reported. On a half that prints the weight, printing it without the
    // scale it multiplies is the one omission the artifact cannot survive — `docs/self-time-share.md` §6 refused
    // the `absolute` arm and this is the field that names its replacement.
    `selfTimeWeight=${opts.selfTimeWeight} selfTimeScope=${opts.selfTimeScope} ` +
    // The STATISTIC that weight reads, printed beside the scope of the term above it because both answer
    // "which quantity does this coefficient multiply". Unconditional for the census reason: every REPORTED
    // field has to be named on this line, and a half that could print the weight without the statistic it
    // reads would render the rank arm and the residual arm identically.
    `stabilityScope=${opts.stabilityScope} ` +
    `victimWeight=${opts.victimWeight} ` +
    `dualFamilyWeight=${opts.dualFamilyWeight} ` +
    // Unconditional on the self-time rule: it ships at 0, so an omitted-when-default field would render the
    // gated arm and the shipped run identically on the artifact that is supposed to attribute the difference.
    `dualFamilyGate=${opts.dualFamilyGate} dualFamilyGateMode=${opts.dualFamilyGateMode} ` +
    // The label prior's PAIR, printed unconditionally on the self-time rule: both ship at a value (0 and 0.02), so an
    // omitted-when-default field would render the arm and the shipped run identically on the artifact whose whole job
    // is to attribute the difference. The pair is NOT in `REPORTED_CONFIG_FIELDS`, and the reason is that list's own
    // contract: it is obeyed by every runner that builds a configuration record, and the ablation surface carries no
    // prior at all — so registering the pair here would require that line to name a term its own runner cannot
    // supply. The field is stated on BOTH measurement lines instead, which is the pair of artifacts the reading is
    // compared across.
    `labelPriorWeight=${opts.labelPriorWeight} labelPriorMarginGate=${opts.labelPriorMarginGate} ` +
    // APPENDED on the same rule, and unconditional because the SHIPPED word is a value rather than an absence: an
    // arm that pins the head differs from the shipped run only by this token, so the artifact that omits it cannot
    // attribute the difference it exists to record.
    `labelPriorJurisdiction=${opts.labelPriorJurisdiction} ` +
    // APPENDED on the same rule: the policy that decides WHEN the pin is released is a value the shipped run
    // carries, and the 519 order is reproducible only when the artifact says which of the two words produced it.
    `labelPriorHeadPin=${opts.labelPriorHeadPin} ` +
    `temporalWeight=${opts.temporalWeight} onsetShape=${opts.onsetShape} ` +
    // APPENDED, not inserted: every byte before this one is what the artifacts already carry, and the field is
    // unconditional on the failed-edge rule because 1 is a value a dispatch can ablate.
    `selfAnomalyWeight=${opts.selfAnomalyWeight} ` +
    // APPENDED on the same rule, and unconditional because 0 is the shipped gate: an omitted-when-default
    // field would render the gated arm and the shipped run identically on the artifact whose whole job is to
    // attribute the difference between them.
    `topoDiscountGate=${opts.topoDiscountGate} ` +
    // APPENDED on the same rule as the two fields above: every byte before this one is what the artifacts
    // already carry, and the field is unconditional because it ships at a VALUE rather than at a toggle —
    // an omitted-when-default closure would render the `sum` arm and the shipped run identically.
    `topoClosure=${opts.topoClosure}` +
    // APPENDED on the same rule as the three fields above, and for the same reason: `positive` is a VALUE the
    // published corpus ran under, so a line that omitted it on the default would render the `graph` arm and the
    // published run identically on the one artifact whose job is to say which set a rank could index into.
    ` poolAdmission=${opts.poolAdmission}` +
    // APPENDED on the same rule as the four fields above, and unconditional for the same reason: `off` is a
    // VALUE the published corpus ran under, so a line that omitted it on the default would render the `onset`
    // arm and the published run identically on the one artifact whose job is to say which guard was armed.
    ` topoPrecedence=${opts.topoPrecedence}` +
    // CONDITIONAL at the default, like `topoEdgeRise` above and for a reason of its own: the arm is REFUSED, so
    // printing `calleeResourcePromotion=off` would rewrite the configuration line of a published corpus without an
    // enrolment to point at — and the anchor is a reading of that line. When armed the field is printed, so the
    // arm's artifact still states the switch on its own header.
    (opts.calleeResourcePromotion === 'off'
      ? ''
      : ` calleeResourcePromotion=${opts.calleeResourcePromotion}`) +
    // CONDITIONAL at the default, like `calleeResourcePromotion` above and for the same shape of reason: the
    // term ships at 0 (OFF) until `docs/latency-magnitude.md` records its readback, so printing
    // `latencyMagnitudeWeight=0` would rewrite the configuration line of a published corpus with nothing
    // enrolled to point at. When armed the field is printed, so the arm's artifact states the knob on its own
    // header.
    (opts.latencyMagnitudeWeight === 0
      ? ''
      : ` latencyMagnitudeWeight=${opts.latencyMagnitudeWeight}`) +
    // The ONE field on this line that is CONDITIONAL, and the exception is the axis's own shape: every other
    // field here ships at a VALUE of its axis, so omitting it on the default would render an arm and the
    // published run identically. This one ships at the ABSENCE of its axis, so printing `topoEdgeRise=null`
    // would rewrite the configuration line of every published run — while printing it when a threshold was
    // set is what lets an arm's artifact say, on its own header, that the golden half ran with an operator it
    // could not reach.
    //
    // Rendered through `formatTopoEdgeRise` because the axis carries a SECOND half: `2` and `2:inbound` share
    // a threshold and differ in what it is divided by, so a line built from the number alone would attribute
    // an inbound arm's number to the absolute reading, and the two dispatches would be byte-identical on the
    // one artifact whose job is to tell them apart.
    (edgeRise === '' ? '' : ` topoEdgeRise=${edgeRise}`) +
    // APPENDED on the same rule as every field above, and unconditional because 0 is the shipped weight: a
    // line that omitted it on the default would render the measured arm and the shipped run identically.
    ` emissionWeight=${opts.emissionWeight}` +
    // APPENDED on the same rule as every field above, and these three are the line's only CONSTANT-sourced
    // fields: the golden half cannot DISPATCH the two relational passes or the attribution reading — GitHub's
    // 25-input ceiling on the FSE'26 workflow left no room, and this half never grew the inputs at all — so the
    // engine's own defaults are what these runs execute. Iteration 291 flipped `failureContainment` under this
    // artifact and NOTHING in it moved, because the field was not on the line: a run before the flip and a run
    // after it were byte-identical on the one surface whose job is to say which configuration produced a number.
    // Reading them from the constants rather than writing the values keeps that from recurring — the line follows
    // a flip without an edit here, and the test asserts the equality rather than the current words.
    ` containmentOrder=${DEFAULT_CONTAINMENT_ORDER} failureContainment=${DEFAULT_FAILURE_CONTAINMENT}` +
    ` failureAttribution=${DEFAULT_FAILURE_ATTRIBUTION}` +
    // …and whether that pass could SPEAK. This half cannot dispatch `containmentOrder` — it runs the engine
    // default, ON — so the pass is always asked for, and the only thing that can stop it is a missing profile:
    // without one `latencyExcursions` returns an empty map and the sweep returns the ranking unchanged, silently.
    // On the FSE 26 corpus that state reads 1 141 against 1 156 Top@1, so the two are different configurations
    // and this line is the only place that can say which one produced a cell.
    // Which UNIT that pass compares a pair in. Unconditional on the same rule as the fields above: `band` is the
    // shipped reading and a line that omitted it would render the arm and the published run identically.
    ` containmentScale=${opts.containmentScale}` +
    // Which QUESTION that comparison is asking. Unconditional on the same rule as the field above: `off` is the
    // shipped reading and a line that omitted it would render the arm and the published run identically.
    ` containmentSourceScreen=${opts.containmentSourceScreen}` +
    ` containmentExcursions=${
      // Three states, because the pass's silence has two causes and they are different configurations. A
      // run with no band at all is every artifact published before `--fault-free-band`; a run reading a
      // file and a run estimating from its own cells are two bands, and the second one cannot be checked
      // against any file a reader might still have. The word after `measured` names which.
      opts.faultFreeProfilePath !== undefined
        ? 'measured(file)'
        : opts.faultFreeBand === 'corpus'
          ? 'measured(corpus)'
          : 'absent'
    }`
  );
}
