/**
 * Integration bridge: wire RCAConfiguration into the RCA pipeline.
 *
 * Provides factory functions that create configured engine instances
 * without modifying existing package internals.  The TreePruner
 * constructor already accepts partial TreePrunerOptions — we map
 * RCAConfiguration's fields onto those options.
 *
 * This keeps the optimize package decoupled from the tree/kinetic
 * packages: only this single file imports from them.
 */

import type { TopologyFaultGraphConfig, TreePrunerOptions } from '../tree/index.js';
import {
  DEFAULT_LAT_MIN_RISE,
  DEFAULT_LAT_WEIGHT,
  DEFAULT_ONSET_SHAPE,
  DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
  DEFAULT_STABILITY_WEIGHT,
  TreePruner,
} from '../tree/index.js';
import type { RCAConfiguration } from './config-space.js';
import { DEFAULT_CONFIG } from './config-space.js';

/**
 * The `TreePrunerOptions` fields {@link configToPrunerOptions} does NOT set, each with the reason.
 *
 * A field that a mapping does not set is not absent from the run — it INHERITS the engine's default — and
 * this record is what turns that inheritance from invisible into stated. It exists because of what its
 * absence cost: the L2 weight search builds its engine through this mapping, and its artifact reported
 * *"baseline (default weights)"* and *"tuned weights: source=… log=1.00 …"* — seven of the twenty-seven
 * options the engine was actually constructed with. A reader could not tell that `latWeight`,
 * `latMinRise`, `poolMetricPenaltyWeight` and `stabilityWeight` — the four terms that dominate the shipped
 * ranking — were ON in that search, inherited, and outside its search space.
 *
 * `Record` rather than a list, for the reason `OPERATIONAL_OPTIONS` is not a list: "deliberately not
 * searched" and "forgotten" are the same shape in a set, and the reason is the only thing that separates
 * them. The guard asserts the exact key set, so a field that starts being mapped — or stops — has to be
 * moved here on purpose.
 */
export const HELD_AT_ENGINE_DEFAULT: Readonly<Record<string, string>> = {
  defaultTopK: 'pruning breadth; the search space does not carry it',
  maxPropagationDepth: 'pruning depth; the search space does not carry it',
  decayBeta: 'the second decay exponent; only decayAlpha is a search axis',
  useTwoHopDecay: 'a propagation shape the search space does not carry',
  maxCycles: 'a cycle-solver bound, not a ranking decision',
  onsetShape: 'the temporal shape; the search tunes temporalWeight, not its shape',
  logSignalMode: 'which log lines count; the search tunes the log WEIGHT only',
  logNormalisation:
    'the SCALE the log signal is measured on, which is a different question from how much weight it carries: ' +
    'the search tunes the weight, and a scale that decides how strong the evidence is cannot be a coefficient ' +
    'the search moves at the same time',
  edgeLatency: 'whether the latency term reads per-edge durations at all',
  selfAnomalyWeight:
    "the BASE term's coefficient, held at the engine's 1: it is the UNIT the other weights are expressed " +
    'against, so a search that moved it would make every coefficient it reports relative to a moving scale ' +
    'and none of them identifiable. Its value is a dispatch question (micro-kinetic-ts-docs/base-term-price.md)',
  selfAnomalyShape:
    'the SHAPE of the base term (log1p | relaxed-rank): a discrete curve over the same rank share, not a ' +
    'magnitude, so the search holds it at the shipped reading — the same reason latCreditShape is held; its ' +
    'arm is admitted or declined by a paired screen, never by a continuous search',
  latWeight:
    'the largest shipped ranking weight, solved by an FSE-26 screen and held OUT of this search space',
  tauWeight:
    "the τ propagation-support term, shipped OFF at 0 until a paired A/B moves a published Top@1: it is the scoring-path form of Deng Yu's exp(-latency/τ) shape, and a continuous search would spend its evaluations interpolating toward an arm the benchmark has not admitted",
  tauMs:
    'the propagation time constant τ the term reads, shipped at the TreeRCAEngine value 1000 ms: it scales no term while tauWeight is 0 and is a physical constant of the attenuation curve rather than a fusion coefficient, so a search over weights would move it only by accident — a dispatch axis like the other shape parameters above',
  latMinRise:
    'the latency term\u2019s rise floor; measured as a PAIR with latWeight, so never searched alone',
  latFloorJurisdiction:
    'WHERE that floor applies (every-case | unadjudicated): a discrete jurisdiction over cases the calibrated ' +
    'floor cannot arbitrate rather than a magnitude, so the search holds it at the shipped reading — the same ' +
    'reason labelPriorJurisdiction is held',
  latCreditShape:
    'the SHAPE of the latency credit (linear | convex): a discrete curve over the same share, not a magnitude, ' +
    'so the search holds it at the shipped reading — the same reason latFloorJurisdiction is held',
  latBaselineShrinkMs:
    'the latency credit baseline-shrink pseudocount: a calibration of the FSE26 runner edge ratios, held at ' +
    'the shipped reading while the optimizer searches the weights on the golden RCAEval half, which reads 0',
  fanoutLatencyWeight:
    'the entry fan-out-excess latency weight: a calibration of the FSE26 runner edge increments, held at the ' +
    'shipped reading while the optimizer searches the weights on the golden RCAEval half, whose loader emits ' +
    'no traceEdgeLatency rows',
  ingressAbortWeight:
    'the ingress-abort evidence weight: a calibration of the FSE26 panel external-caller metrics, held at the ' +
    'shipped reading while the optimizer searches the weights on the golden RCAEval half, whose metric ' +
    'spellings do not carry the client-side error-rate channel the term reads',
  logTransferWeight:
    'the log callee-transfer weight: a calibration of the FSE26 panel per-edge latency channel, held at ' +
    'the shipped reading while the optimizer searches the weights on the golden RCAEval half, which emits ' +
    'no traceEdgeLatency rows for the term to read',
  filesystemRiseWeight:
    'the container filesystem-rise weight: a calibration of the FSE26 panel container filesystem channel, ' +
    'held at the shipped reading while the optimizer searches the weights on the golden RCAEval half, ' +
    'whose injection window and container usage channel are not the panel cells it was measured on',
  restartWeight:
    'the restart-evidence weight: a binary share over the log stream lifecycle channel, held at its shipped ' +
    'reading while the optimizer searches the weights on the golden RCAEval half, whose logs are not ' +
    'assembled with the lifecycle filter the term was measured under',
  poolMetricPenaltyWeight: 'the pool penalty, solved outside this search space',
  prismPooling:
    'which of PRISM\u2019s two combination functions its signal uses; the search tunes the PRISM WEIGHT only, and the pooling is a per-context CHOICE rather than a weight',
  stabilityWeight: 'the decisive-stability prior, solved outside this search space',
  dualFamilyWeight:
    'the dual-family presence bonus, shipped OFF and measured outside this search space: it is a 0/1 shape indicator whose weight is a dispatch question, not a fusion coefficient the search can move while it is 0',
  dualFamilyGate:
    'the dual-family membership\u2019s population, shipped at 0.25: it does not scale any term but selects WHO is paid the 0/1 bonus, so a search over weights could only move it by accident \u2014 a discrete population belongs to a dispatch, where its effect is one number per arm',
  dualFamilyGateMode:
    'the dual-family gate\u2019s comparison (min | channel | channel-rise), shipped at channel-rise: it changes WHICH bar the gate sets rather than any term\u2019s magnitude, so it is a discrete population choice a dispatch states and a weight search cannot move',
  labelPriorWeight:
    'the label prior, shipped at the enrolled 0.1 and measured outside this search space: its input is a per-CASE ' +
    'history of labelled incidents rather than anything a tuning corpus carries, so a weight this search moved ' +
    'would be priced against a profile the search cannot build — the triple it belongs to lives in ' +
    'micro-kinetic-ts-docs/label-prior.md section 5',
  labelPriorMarginGate:
    'the margin at which that prior may speak, shipped at 0 because the jurisdiction below pins the head: the gate ' +
    'selects WHERE the term is spent rather than how much it is worth, so it is a discrete population of rankings ' +
    'a dispatch states — a search over weights could only move it by accident, the same reason dualFamilyGate is ' +
    'held',
  labelPriorJurisdiction:
    'WHERE that prior may act (everywhere | tail), shipped at tail and the reason the gate may ship at 0: it ' +
    'selects a position in the reported order rather than a magnitude, so a continuous search could only ' +
    'interpolate between two orders — a discrete population a dispatch states, the same reason labelPriorMarginGate ' +
    'is held. Editing this without the gate ships a configuration nobody measured',
  labelPriorHeadPin:
    'WHEN that prior may pin the head (always | corroborated), shipped at corroborated since iteration 535 ' +
    '(entrance-credit or bounded unseen-head release): it releases a position in the reported order rather than ' +
    'resizing a term, so it is a discrete population a dispatch states, the same reason labelPriorJurisdiction ' +
    'is held',
  victimWeight:
    'the internal/external symmetry mask, shipped OFF and measured outside this search space: it is the PRISM axiom expressed as a discount on a candidate own evidence, a dispatch question rather than a fusion coefficient while its weight is 0',
  selfTimeWeight:
    'the self-time prior, shipped OFF and measured outside this search space: it is a transport-causality term whose weight is a dispatch question, not a fusion coefficient the search can move while it is 0',
  selfTimeScope:
    'the SCALE that prior is read against (absolute | fleet), which is a different question from how much weight it carries: `absolute` is the share `micro-kinetic-ts-docs/self-time-share.md` §6 refused and `fleet` is the degree-conditioned residual built in its place, so the two are different populations of evidence and a search interpolating between them would be averaging two readings — the same reason `logNormalisation` and `topoDiscountScope` are held',
  stabilityScope:
    'the STATISTIC the decisive-stability weight reads (rank | fleet | fleet_unbinned), which is a different question from how much weight it carries: the rank is the reading `DEFAULT_STABILITY_WEIGHT`\u2019s criterion intersection was solved on and the fleet residual is a different population of evidence, so a search interpolating across them would be averaging two readings \u2014 the same reason `logNormalisation`, `topoDiscountScope` and `selfTimeScope` are held',
  emissionWeight:
    'the emission term, shipped OFF and REFUSED at the weight it was measured at (micro-kinetic-ts-docs/emission-intensity.md: +9 on RE3:SockShop for -3, -2 and two -1s on four other cells), so there is no fusion coefficient here to search — a continuous search would spend its evaluations interpolating toward an arm the record already rejected',
  latencyMagnitudeWeight:
    'the latency-magnitude term, enrolled at 0.2 in iteration 545 (719/735 = 97.82 %, held-out validated; ' +
    'micro-kinetic-ts-docs/latency-magnitude.md): the weight is a calibrated prior on a golden-channel amplitude, not a fusion ' +
    'coefficient this harness has any other corpus to search on',
  traceSkipsLeader:
    'the trace vote\u2019s leader mask, shipped false: it withholds a BINARY unit from one named candidate rather than scaling any term, so a weight search could only move it by accident \u2014 a discrete precondition belongs to a dispatch',
  failedEdgeWeight:
    "ships at 3 since iteration 125 (a GATED term: +41 cases on FSE'26, zero regressed types), so every run this mapping builds carries it at the engine default and the search does not tune it",
  failedEdgeFirst:
    'the failed-edge PARTITION switch, shipped OFF and refused at the reading it was measured at (-170 on the ' +
    'corpus: micro-kinetic-ts-docs/failed-edge-jurisdiction.md), so there is no fusion coefficient here to search - a continuous ' +
    'search would spend its evaluations interpolating toward an arm the record already rejected',
  failedEdgeFirstScope:
    'WHICH membership that partition ranks first (credited | unexplained): a discrete population of candidates ' +
    'rather than a magnitude, so a search interpolating between the two would be averaging two readings - the ' +
    'same reason logNormalisation and selfTimeScope are held',
  failedEdgeMode: 'meaningless without a weight to aggregate (see failedEdgeWeight)',
  failedEdgeMinRecords: 'meaningless without a weight to threshold (see failedEdgeWeight)',
  failedEdgeGateMode:
    'the BAR that weight is read against (absolute | fleet): it changes which rise the gate admits rather than any term magnitude, so it is the same kind of discrete choice as the dual-family gate mode above — a dispatch axis, never a fusion coefficient',
  failedEdgeCredit:
    'the CREDIT that bar scales, shipped at `constant` (the term keeps its full weight for the promoted callee): a discrete rule about how much of a fixed weight the evidence buys, so it is a dispatch axis like the bar above rather than a coefficient, and a search interpolating between two credit rules would be averaging two populations',
  failedEdgeOverrideRule:
    'the rule that decides whether a charge may OVERRIDE the ranking when the same channel also charges a service the charged callee has its own net rise against, shipped at `override`: `return-path` removes a callee rather than resizing one, so a search interpolating between the two rules would be averaging two different populations of candidates',
  failedEdgeMutualRule:
    'the rule a mutually failing PAIR is read under, shipped at `credit`: it decides whether both charges are kept or dropped, so it is a discrete choice about which evidence exists at all rather than a coefficient — a search interpolating between two rules would be averaging two populations',
  failedEdgeGateShare:
    'the share a fleet bar is made of, read only at `fleet` and inert at the shipped mode (`either` reads its absolute half only): a population parameter like the dual-family gate, so a continuous search over it would be tuning a threshold on a term whose weight it does not move',
  failedEdgeMarginShare:
    'the share a MARGIN bar is made of, read only at `margin` and inert at the shipped mode (`either` reads its absolute half only): the same population parameter as the share above, in a field of its own because the two are fractions of two different maxima (a fleet champion\u2019s rise there, the term\u2019s own span here) and one field cannot carry two defaults \u2014 a search over it would tune a threshold on a term whose weight it does not move',
  faultFreeWeight:
    'the outlier-baseline term, shipped OFF at 0 and not searched: it scores a service by how rarely its pre-injection windows depart from their own centre, so what its weight buys is one number per arm (micro-kinetic-ts-docs/architecture-audit-265.md records the sweep, which found one case at 130 and a dose-response that turns over past 0.3) — a continuous search would spend its evaluations on a coefficient whose sign of benefit the record has not established',
  faultFreeSelection:
    'WHICH aggregate the term reads rather than how much of it: `rarest` takes the minimum departure rate over a service\u2019s channels and `dominant` takes the rate on the channels its fused candidacy implies, so the two are different populations of evidence and a search interpolating between them would be averaging two readings',
  faultFreeProfile:
    'the fitted profile itself rather than a parameter of the ranking: it is an ARTIFACT of the corpus (built by benchmarks/src/build-fault-free-profile.ts from the same datapacks a run ranks), so a search cannot search it and a mapping cannot synthesise it — a run whose weight is non-zero without it is refused rather than read as zero',
  topoDiscount:
    'the topological deduction, shipped ON at 1 since iteration 163 and not searched: its scale-free form is recorded in micro-kinetic-ts-docs/topo-discount-scope.md, and its weight is a dispatch question whose answer the occupancy of the candidate pool decides rather than a fusion coefficient a continuous search can interpolate',
  topoDiscountScope:
    'the deduction QUANTITY rather than a number: `all` and `external` are two physical claims about which channels cross a call boundary, so it is a dispatch axis and not a fusion coefficient the search can interpolate',
  topoDiscountGate:
    'a SUPPORT CONDITION on the deduction rather than a weight: it decides which nodes the operator may charge at all, so it belongs to the same dispatch axis as the weight and the scope above',
  topoClosure:
    'the deduction’s AGGREGATION rather than a number: `max` and `sum` are two claims about the request shape of a fan-out (one branch, or all of them), so it is a dispatch axis like the scope above — a continuous search has nothing to interpolate between two named operators',
  topoPrecedence:
    'the deduction’s relation in TIME rather than a number: `off` and `onset` are two claims about whether a call boundary can carry a movement that had not happened yet, so it belongs to the same dispatch axis as the weight, the scope, the gate and the closure above — a continuous search has nothing to interpolate between two readings, and its shipped `off` is the identity that leaves every published cell unmoved',
  calleeResourcePromotion:
    'a reordering rule rather than a coefficient: `on` promotes a corroborated direct callee ahead of an ' +
    'uncorroborated head without resizing any term, and the arm is DECLINED at its measured +2 because its ' +
    'floors were fitted on the same corpus (micro-kinetic-ts-docs/resource-corroboration.md), so there is nothing for a search ' +
    'to interpolate and its shipped `off` is the identity a mapping must keep',
  topoEdgeRise:
    'the EVIDENCE a charge may rest on rather than a number: the field names a threshold AND the quantity it is ' +
    'divided by (`absolute` | `inbound`), so the two are different admission rules and not two settings of one — ' +
    'a continuous search interpolating between them would be averaging two populations of evidence. Both forms are ' +
    'measured and refused (micro-kinetic-ts-docs/topo-edge-explained.md), which is the second reason it is held: there is no ' +
    'coefficient here whose sign of benefit the record has established',
  poolAdmission:
    'the SET the ranking covers rather than a coefficient: `positive` and `graph` admit different candidate sets, so the two readings have different denominators and a search that interpolated between them would be reporting a rate over a population it changed — dispatched, never tuned',
  containmentOrder:
    'the CONTAINMENT pass, a structural rule rather than a coefficient: it inverts an adjacent caller/callee pair when the callee own latency left its fault-free band and the caller did not, so what it changes is which of two candidates is above the other and not any term magnitude — a discrete axiom belongs to a dispatch, and a search that interpolated it would be averaging two populations',
  errorContainment:
    "the ERROR-CONTAINMENT order, the error-channel mirror of the containment pass: it lifts a callee above its caller when the interface failed with no novel shape and both ends error rates rose, which moves a pair rather than resizing a term, and it is measured on FSE'26 only — a discrete axiom belongs to a dispatch and its golden readback has not run, so the search holds the engine default",
  containmentMargin:
    'the margin of that pass, in band widths, read only where the pass runs and shipped at 0: like the failed-edge bar it selects WHICH pairs qualify rather than how much any term weighs, so it is a dispatch axis on the same rule as the pass itself',
  minCalleeExcursion:
    "the callee's minimum resolvable excursion, shipped at 0.1 band widths: an ABSOLUTE noise floor on whether the callee left its band at all, not a coefficient on any ranking term, so a weight search moving it would be changing which pairs the axiom speaks about rather than how much a signal counts — a dispatch constant, like the margin beside it",
  minCalleeRelativeGain:
    'the callee-to-caller excursion ratio the band arm requires, shipped at 1.4628: a RELATIVE hysteresis on the same pairwise inequality, not a coefficient on any ranking term, so a weight search moving it would change which caller/callee pairs the axiom may invert rather than how much a signal weighs — a dispatch constant, like the floor and the margin beside it',
  containmentScale:
    'the UNIT the containment pass compares a pair in, shipped at `band`: band widths are a RELATIVE deviation and ' +
    'channel units are the delay a call chain propagates, so the two are two claims about the same pair rather than ' +
    'two settings of one coefficient — a continuous search interpolating between a ratio and a duration would be ' +
    'averaging two orderings, which is why this is a dispatch axis like the scope fields above',
  containmentSourceScreen:
    'whether the containment pass asks its CALLEE to be a source, shipped OFF: the screen reads a fault-free ' +
    'surprise over the callee own channels and refuses an inversion where nothing the callee spent moved, which is ' +
    'a discrete question about WHICH pairs the axiom speaks about rather than how much any term weighs — a dispatch ' +
    'axis on the same rule as the pass, and a continuous search interpolating it would be averaging two ' +
    'populations of candidate pairs',
  licenseByExcursion:
    'the excursion LICENCE on the containment pass, shipped ON: it decides WHETHER a silent-interface pair may be inverted when the callee resolves above the floor — a discrete axiom on the same structural rule as the containment order, not a term magnitude, so a continuous search interpolating it would be averaging two populations of candidate pairs',
  failureContainment:
    'the SECOND relational pass, and the same kind of object as the containment order: it inverts an adjacent caller/callee pair when the callee own interface failures are not explained by its own calls while the caller own are, so what it changes is which of two candidates is above the other and never a term magnitude — a discrete axiom belongs to a dispatch, and a continuous search interpolating it would average two populations',
  failureAttribution:
    'the READING the failure-flow pass applies, not a magnitude: shape charges a rise that arrived on a request shape the edge had never carried to the caller that sent it, counts charges every counted rise where the count lands, so what it changes is which of two candidates is above the other — a discrete axiom on the same rule as the pass, and a continuous search interpolating between the two readings would be averaging two populations',
  failureContainmentScope:
    'the REACH of the failure-flow pass, and the same kind of axis as the reading above: adjacent, global and ' +
    'global-measured are three POPULATIONS of candidate pairs rather than three magnitudes, so a search ' +
    'interpolating between them would be averaging three orderings - exactly the reason logNormalisation and ' +
    'selfTimeScope are held',
  podStateWeight:
    'the pod-state corroboration term, whose value is a DISPATCH question rather than a fusion coefficient: the term reads a 0/1 STATE transition per pod-lifecycle channel and pays for the share of channels that crossed the injection boundary, so what its weight buys is one number per arm (micro-kinetic-ts-docs/pod-state-term.md records the sweep) and a continuous search over it would have no gradient to follow on corpora that carry no pod-lifecycle channel at all',
};

/**
 * The engine's SECOND constructor argument, which {@link createEngineWithConfig} does not pass at all.
 *
 * `TreePruner(options, topologyConfig)` takes two, and this mapping supplies one, so the fault graph is
 * built with ITS OWN defaults.
 *
 * **That used to be a mismatch and is no longer one.** When this constant was added, the engine's default for
 * `rankNormalization` was `false` while the golden set `true` from its parser's default — so the search and
 * the published numbers were different configurations in an axis this repository keeps ON, and nothing in
 * either artifact said so. Iteration 52 made the ENGINE's default the shipped value
 * (`DEFAULT_RANK_NORMALIZATION`), which is what it should always have been: a caller who passes nothing now
 * gets the configuration the published numbers were measured under. The flag is inert below
 * `ANOMALY_NORMALIZE_NODE_THRESHOLD` nodes, so the correction moves small topologies not at all.
 *
 * The constant stays, with the field it names, because the FACT is still true and still worth stating: this
 * path supplies one argument, so every topology option it does not name is the engine's default, and a
 * reader of the search's artifact should be able to see that rather than infer it.
 */
export const UNPASSED_SECOND_ARGUMENT = true;

/** The held fields {@link formatEngineConfigLine} names by value; the rest it refers to by record. */
const HELD_PRINTED: readonly string[] = [
  'latWeight',
  'latMinRise',
  'poolMetricPenaltyWeight',
  'stabilityWeight',
  'onsetShape',
];

/**
 * Map an RCAConfiguration to TreePrunerOptions.
 * Returns DEFAULT_TREE_PRUNER_OPTIONS overridden by config values.
 *
 * Every field it does not return is named in {@link HELD_AT_ENGINE_DEFAULT}: the mapping's coverage of the
 * engine's option surface is the union of the two, and the guard asserts that partition rather than trusting
 * this comment.
 */
export function configToPrunerOptions(config: RCAConfiguration): Partial<TreePrunerOptions> {
  return {
    decayAlpha: config.continuous.decayAlpha,
    pruneEpsilon: config.continuous.pruneEpsilon,
    enableCollisionAggregation: config.discrete.enableCollisionAggregation,
    criticalLoadThreshold: 0.7,
    // Ranking fusion weights — the L2 optimizer tunes these directly.
    sourceWeight: config.ranking.sourceWeight,
    temporalWeight: config.ranking.temporalWeight,
    collisionWeight: config.ranking.collisionWeight,
    topoWeight: config.ranking.topoWeight,
    logWeight: config.ranking.logWeight,
    riseWeight: config.ranking.riseWeight ?? 0,
    traceWeight: config.ranking.traceWeight ?? 0,
    prismWeight: config.ranking.prismWeight ?? 0,
  };
}

/**
 * Create a TreePruner instance configured from an RCAConfiguration.
 */
export function createEngineWithConfig(config: RCAConfiguration): TreePruner {
  const options = configToPrunerOptions(config);
  return new TreePruner(options);
}

/**
 * The configuration an engine built by {@link createEngineWithConfig} actually runs, as one line.
 *
 * Written where the mapping lives, so the line and the mapping cannot disagree — and written at all because
 * they DID: the L2 weight search's artifact reported a baseline and a tuned set of SEVEN weights while the
 * engine was constructed with twenty-seven options, and the four terms that dominate the shipped ranking
 * were among the ones it did not name.
 *
 * Three parts, in the order a reader needs them:
 *
 * 1. what the SEARCH sets,
 * 2. what is held at the engine's default and is therefore ON (or off) in every candidate it evaluates —
 *    the four dominant ranking terms among them,
 * 3. the engine's second constructor argument, which this path does not pass, and the term that costs.
 *
 * @param config - The configuration to describe.
 * @returns One line, without a trailing newline.
 */
export function formatEngineConfigLine(config: RCAConfiguration): string {
  const o = configToPrunerOptions(config);
  return (
    `engine: sourceWeight=${o.sourceWeight} temporalWeight=${o.temporalWeight} ` +
    `collisionWeight=${o.collisionWeight} topoWeight=${o.topoWeight} logWeight=${o.logWeight} ` +
    `riseWeight=${o.riseWeight} traceWeight=${o.traceWeight} prismWeight=${o.prismWeight} | ` +
    `held at the engine default: latWeight=${DEFAULT_LAT_WEIGHT} latMinRise=${DEFAULT_LAT_MIN_RISE} ` +
    `poolMetricPenaltyWeight=${DEFAULT_POOL_METRIC_PENALTY_WEIGHT} ` +
    `stabilityWeight=${DEFAULT_STABILITY_WEIGHT} onsetShape=${DEFAULT_ONSET_SHAPE} ` +
    // `logSignalMode` is held too and is enumerated in HELD_AT_ENGINE_DEFAULT with its reason, but it is not
    // printed here: this package consumes the engine through its BUILT typings, so a constant the engine
    // exported after the last build is not nameable from here. Naming it as a literal would be a second
    // owner of a value the engine ships, which is worse than a reader following the record. The count is
    // DERIVED, so a held field added below needs no edit here.
    `(plus ${Object.keys(HELD_AT_ENGINE_DEFAULT).length - HELD_PRINTED.length} more, ` +
    `see HELD_AT_ENGINE_DEFAULT) | ` +
    `second constructor argument NOT PASSED: every topology option is the engine's default, which since ` +
    `iteration 52 IS the shipped configuration`
  );
}

/**
 * Create a TreePruner with default configuration.
 * Equivalent to `new TreePruner()`.
 */
export function createDefaultEngine(): TreePruner {
  return createEngineWithConfig(DEFAULT_CONFIG);
}

/**
 * Extract the topology-level axes this search actually tunes.
 *
 * **The return type is the engine's, and that is the repair.** This module used to declare its own
 * `TopologyFaultGraphConfig` — eight fields under the name of the engine's twenty-seven, the doc comment
 * claiming it was "for use in buildTopologyFaultGraph()". Nothing composed the two packages, so nothing
 * disagreed: the copy could drift from the interface it named, and it had. The moment the umbrella exported
 * both, `tsc` refused the rebuild with `TS2308: Module 'tree' has already exported a member named
 * 'TopologyFaultGraphConfig'` — the duplicate type was never a naming collision to alias away, it was a
 * second contract that had quietly stopped meaning the same thing.
 *
 * A {@link Partial} is the honest type for what a mapper produces: it names the axes this search moves and
 * leaves the other nineteen to the engine's own defaults, which is also what `HELD_AT_ENGINE_DEFAULT` below
 * states for the second constructor argument.
 */
export function configToTopologyConfig(
  config: RCAConfiguration,
): Partial<TopologyFaultGraphConfig> {
  return {
    minDataPoints: 3,
    temporalBonus: config.continuous.temporalBonus,
    defaultWeight: config.continuous.defaultWeight,
    useTemporalCausality: config.discrete.useTemporalCausality,
    baselineStrategy: config.discrete.baselineStrategy,
    correlationMethod: config.discrete.correlationMethod,
    adaptiveDecay: true,
    usePropagationVelocity: true,
  };
}
