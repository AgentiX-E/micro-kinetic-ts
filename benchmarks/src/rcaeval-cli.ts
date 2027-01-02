/**
 * Argument parsing for the RCAEval benchmark runner.
 *
 * Extracted from `run-rcaeval.ts` for the reason `fse26-cli.ts` records about itself: that file
 * calls `main()` at import time and therefore cannot be imported by a test, so its parser was
 * unreachable to every guard in `benchmarks/__tests__/`. The hole that survived in the FSE'26
 * parser survived here too, and here it is wider.
 *
 * ## An unrecognised argument used to be DISCARDED SILENTLY
 *
 * The chain ended with the last `else if` and no `else`: a token the runner did not test left the
 * loop untouched, so the run proceeded at the shipped configuration and printed a confident number
 * for a configuration nobody had asked for. `fse26-cli.ts` records the sibling failure — a dispatch
 * asking for `--log-mode count` ran `logicHttp` and reported 47.3% — and closes it for the VALUE,
 * by making the accepted modes an exhaustive `Record<LogSignalMode, true>`. The FLAG was left open,
 * and a flag is the wider hole: a value that falls back still names its switch, while a switch that
 * falls away leaves nothing in the artifact to say so.
 *
 * ## Why the two runners make this sharp
 *
 * They do not share a vocabulary, and the log mode is where the divergence bites:
 *
 *     run-fse26.ts    --log-mode <count|novelty|logicHttp|logicHttpJoint|logicHttpDominant|logicHttpEndpoint|all>
 *     run-rcaeval.ts  --log-signal-mode <count|novelty|logicHttp|logicHttpJoint|logicHttpDominant|logicHttpEndpoint|all>
 *
 * `run-rcaeval.ts --log-mode novelty` is a request this runner cannot honour, and the run it
 * produced was indistinguishable from one asked for `--log-signal-mode count`. It now throws and
 * names the token, which is the only part of the input the parser is certain about.
 *
 * ## The vocabulary is the UNION's, and it used to be narrower here
 *
 * The second line above read `<count|novelty>` until this iteration. The engine's
 * `LogSignalMode` has six members and implements all six, the loader classifies every line it
 * needs (`isLogicException`, `isHttpException`, `isStackTrace`), and the FSE'26 parser accepted
 * all six — but this parser tested `mode === 'novelty'` and wrote `count` for everything else.
 * So `--log-signal-mode all` ran `count` and printed a confident number, which is the defect
 * `fse26-cli.ts` records closing on its own side and the reason `all` had never been measured:
 * it was not merely undispatched on this half, it was UNEXPRESSIBLE. The parse now consults the
 * shared guard beside the union (`packages/tree`, `isLogSignalMode`).
 *
 * @module benchmarks/rcaeval-cli
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { TopoDiscountScope } from '../../src/tree/causal/topology-fault-graph.js';
import {
  DEFAULT_TOPO_DISCOUNT_SCOPE,
  isTopoDiscountScope,
} from '../../src/tree/causal/topology-fault-graph.js';
import {
  CONTAINMENT_SCALES,
  DEFAULT_CONTAINMENT_SCALE,
  DEFAULT_SOURCE_SCREEN,
  isContainmentScale,
  isSourceScreen,
  SOURCE_SCREENS,
  type ContainmentScale,
  type SourceScreen,
} from '../../src/tree/index.js';
import {
  FAULT_FREE_SELECTIONS,
  isFaultFreeSelection,
  type FaultFreeSelection,
} from '../../src/tree/pruning/fault-free-profile.js';
import type { OnsetShape } from '../../src/tree/pruning/pruner.js';
import {
  DEFAULT_COLLISION_WEIGHT,
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  DEFAULT_DUAL_FAMILY_WEIGHT,
  DEFAULT_EMISSION_WEIGHT,
  DEFAULT_FAILED_EDGE_CREDIT,
  DEFAULT_FAILED_EDGE_GATE_MODE,
  DEFAULT_FAILED_EDGE_GATE_SHARE,
  DEFAULT_FAILED_EDGE_MUTUAL_RULE,
  DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
  DEFAULT_FAILED_EDGE_WEIGHT,
  DEFAULT_FAULT_FREE_WEIGHT,
  DEFAULT_LAT_MIN_RISE,
  DEFAULT_LAT_WEIGHT,
  DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
  DEFAULT_LOG_NORMALISATION,
  DEFAULT_LOG_SIGNAL_MODE,
  DEFAULT_LOG_WEIGHT,
  DEFAULT_ONSET_SHAPE,
  DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
  DEFAULT_PRISM_WEIGHT,
  DEFAULT_RESTART_WEIGHT,
  DEFAULT_SELF_ANOMALY_WEIGHT,
  DEFAULT_SELF_TIME_SCOPE,
  DEFAULT_SELF_TIME_WEIGHT,
  DEFAULT_STABILITY_SCOPE,
  DEFAULT_STABILITY_WEIGHT,
  DEFAULT_TEMPORAL_WEIGHT,
  DEFAULT_TOPO_DISCOUNT,
  DEFAULT_TOPO_DISCOUNT_GATE,
  DEFAULT_TOPO_WEIGHT,
  DEFAULT_TRACE_WEIGHT,
  DEFAULT_VICTIM_WEIGHT,
  isDualFamilyGateMode,
  isFailedEdgeCredit,
  isFailedEdgeGateMode,
  isFailedEdgeMutualRule,
  isFailedEdgeOverrideRule,
  isOnsetShape,
  isSelfTimeScope,
  isStabilityScope,
  SELF_TIME_SCOPES,
  STABILITY_SCOPES,
  type DualFamilyGateMode,
  type FailedEdgeCredit,
  type FailedEdgeGateMode,
  type FailedEdgeMutualRule,
  type FailedEdgeOverrideRule,
} from '../../src/tree/pruning/pruner.js';
import { BAND_MODES, isBandMode, type BandMode } from './cell-band.js';

import { SERVICE_FIELD_DECIMALS } from '../../src/kinetic/benchmarks/fse26-diagnose.js';
import type {
  BaselineAnchor,
  CalleeResourcePromotion,
  DropDeviationMode,
  LabelPriorHeadPin,
  LabelPriorJurisdiction,
  LogNormalisation,
  LogSignalMode,
  PoolAdmission,
  PrismPooling,
  SelfTimeScope,
  StabilityScope,
  TopoClosure,
  TopoEdgeRise,
  TopoPrecedence,
} from '../../src/tree/index.js';
import {
  ANOMALY_NORMALIZE_NODE_THRESHOLD,
  DEFAULT_ANOMALY_BREADTH_GATE,
  DEFAULT_ANOMALY_BREADTH_WEIGHT,
  DEFAULT_ANOMALY_BURST_WEIGHT,
  DEFAULT_ANOMALY_CV_WEIGHT,
  DEFAULT_ANOMALY_TREND_WEIGHT,
  DEFAULT_BASELINE_ANCHOR,
  DEFAULT_CALLEE_RESOURCE_PROMOTION,
  DEFAULT_CAP_TREND_BONUS_AT_DEVIATION,
  DEFAULT_COLLAPSE_DISCOUNT,
  DEFAULT_DROP_DEVIATION_MODE,
  DEFAULT_LABEL_PRIOR_HEAD_PIN,
  DEFAULT_LABEL_PRIOR_JURISDICTION,
  DEFAULT_LABEL_PRIOR_MARGIN_GATE,
  DEFAULT_LABEL_PRIOR_WEIGHT,
  DEFAULT_METRIC_RISE_CEILING,
  DEFAULT_POOL_ADMISSION,
  DEFAULT_PRISM_POOLING,
  DEFAULT_RANK_NORMALIZATION,
  DEFAULT_SUPPRESS_DEMAND_METRICS,
  DEFAULT_SUPPRESS_IDLE_TRANSIENTS,
  DEFAULT_SUPPRESS_NEAR_ZERO_BASELINE_RISE,
  DEFAULT_SUPPRESS_ZERO_BASELINE_LATENCY,
  DEFAULT_TOPO_CLOSURE,
  DEFAULT_TOPO_EDGE_RISE,
  DEFAULT_TOPO_PRECEDENCE,
  DEFAULT_TRACE_SKIPS_LEADER,
  DEFAULT_TRANSIENT_GUARD_TEST,
  isBaselineAnchor,
  isCalleeResourcePromotion,
  isDropDeviationMode,
  isLabelPriorHeadPin,
  isLabelPriorJurisdiction,
  isLogNormalisation,
  isLogSignalMode,
  isPoolAdmission,
  isPrismPooling,
  isTopoClosure,
  isTopoPrecedence,
  isTransientGuardTest,
  parseTopoEdgeRise,
  TRANSIENT_GUARD_TESTS,
  type TransientGuardTest,
} from '../../src/tree/index.js';

import {
  hasValue,
  parseFieldDecimals,
  parseNodeCount,
  parseUnitInterval,
  parseWeight,
} from './cli-args.js';
// The view union, from the module that OWNS the three views. A `type` import would leave the guard
// unimported, and a guard restated here would be a second answer to "is this a view" — the defect
// `--prism-pooling` was repaired for, moved to the third vocabulary on this surface.
import { DEFAULT_LATENCY_SOURCE, isLatencySource, type LatencySource } from './rcaeval-corpus.js';

/** The three benchmark systems, spelt as the loader stamps them on a case. */
export type CaseSystemName = 'OnlineBoutique' | 'SockShop' | 'TrainTicket';

/** What `--system` may select: one of the three, or all of them. */
export type SystemFilter = 'all' | CaseSystemName;

/**
 * The codes `--system` is documented to take, mapped to the names a case carries.
 *
 * A `Record` for the reason every other word-vocabulary in this repository is one: `--system` used to be
 * stored as the raw token and compared, in the ONE place it was read, against the three canonical names
 * rather than against itself —
 *
 *     if (opts.system !== 'all' && c.system !== 'OnlineBoutique' && c.system !== 'SockShop' &&
 *         c.system !== 'TrainTicket') continue;
 *
 * — which is false for every case any corpus contains, so the flag filtered nothing, `--system xyz`
 * included, and the banner printed the filter it had been asked for instead of the one it applied. Both
 * manual dump workflows dispatch this flag, so their artifacts named one system and held three.
 *
 * The repair is a parsed value rather than a corrected comparison: a comparison in place is exactly what
 * rotted, because nothing could call it.
 */
export const RCAEVAL_SYSTEM_CODES: Readonly<Record<string, CaseSystemName>> = {
  ob: 'OnlineBoutique',
  ss: 'SockShop',
  tt: 'TrainTicket',
};

/**
 * Fold a dispatched `--system` value to the canonical name, or refuse it by name.
 *
 * Case-insensitive, and both spellings of each system are accepted: a dispatch's spelling is not a ranking
 * input, so `tt`, `TT` and `TrainTicket` name the same cell and refusing one of them would be a refusal of
 * a filter the runner can honour. `all` is its own value rather than a system name, because it selects the
 * LOADER's leftovers too (a case whose system could not be read is kept by `all` and by nothing else).
 *
 * @param value - The token that followed `--system`.
 * @returns The canonical filter.
 * @throws Error naming the token and listing the accepted codes, because a silent fallback to `all` would
 * publish nine cells under a flag that claims one.
 */
export function parseSystemFilter(value: string): SystemFilter {
  const folded = value.trim().toLowerCase();
  if (folded === 'all') return 'all';
  for (const [code, name] of Object.entries(RCAEVAL_SYSTEM_CODES)) {
    if (folded === code || folded === name.toLowerCase()) return name;
  }
  throw new Error(
    `--system takes ${Object.keys(RCAEVAL_SYSTEM_CODES).join(', ')}, or all, got '${value}'`,
  );
}

/**
 * Whether a token is one {@link parseSystemFilter} would accept.
 *
 * @param value - The candidate token.
 * @returns `true` when the value names a system or `all`.
 */
export function isSystemFilter(value: string): boolean {
  try {
    parseSystemFilter(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Apply a `--system` filter to one case.
 *
 * A predicate rather than an inline condition so the rule is reachable from a test: the population this
 * decides is the whole basis of a cell's number, and the version that was only reachable through a
 * nine-cell run was wrong for as long as it existed.
 *
 * @param filter - The parsed filter.
 * @param system - The case's system, as the loader stamped it.
 * @returns `true` when the case belongs to the requested population.
 */
export function systemMatches(filter: SystemFilter, system: string): boolean {
  return filter === 'all' || filter === system;
}

/**
 * How many cases of one cell the runner holds in memory at once, by default.
 *
 * Chosen against a MEASURED residency of 75–85 MB per parsed case (see `--case-chunk`), so sixteen of them are
 * 1.2–1.4 GB — a quarter of the 8 GiB container this runs in, which leaves room for the engine's own graph and
 * embedding state. The number is a machine's answer rather than the corpus's, which is why it is a knob rather
 * than a constant a caller cannot reach.
 */
export const DEFAULT_CASE_CHUNK = 16;

/**
 * Every option the RCAEval runner reads off its command line.
 *
 * Exported with the parser that produces it, so a test can drive the parser directly: the runner
 * itself calls `main()` at import time, which is what kept this type and its contract out of reach.
 */
export interface CliOptions {
  dataDir: string;
  maxCases: number;
  /**
   * How many cases of one cell are held in memory at once, or `0` to hold the whole cell.
   *
   * A MEMORY knob, not a ranking input: a case of this corpus is 47–86 MB once parsed (17 000 log rows, 10 000
   * spans, 100 000 metric points) and a cell is up to 125 of them, so holding a cell resident is 3–10 GB — more
   * than the container this runs in. The runner folds each slice's statistics and results back into the cell's
   * (`mergeLoadStats`, `mergeRunResults`), and both folds are exact, so this value moves the peak and nothing else.
   *
   * It is dispatchable rather than fixed because the right number is a property of the MACHINE, not of the corpus:
   * a runner with 64 GB should be allowed to say so, and a runner with 8 GB must be able to say that too. The
   * default is the smaller machine's answer.
   */
  caseChunk: number;
  /**
   * Filter to one system, or `all`.
   *
   * Canonical rather than the raw token: see {@link RCAEVAL_SYSTEM_CODES} for the run that stored `'tt'`
   * here and then compared it against system NAMES, which filtered nothing.
   */
  system: SystemFilter;
  /** Filter to specific suite: 're1', 're2', 're3', or 'all' */
  suite: string;
  /**
   * Which view of `edgeLatency` the corpus carries — i.e. which corpus the engine ranks on.
   *
   * A CORPUS property rather than a ranking one (`rcaeval-corpus.ts`'s own classification), which is why it
   * is NOT on the engine's option objects and why the configuration line does not name it: that line's
   * membership is held, in both directions, to the options the engine's constructor receives.
   *
   * It is on THIS surface for the reason the `--prism-pooling` flag was enrolled: the shipped view's
   * `edgeLatency` is an empty array, so `latWeight` — the largest weight in the ranking — multiplies nothing
   * in every published cell, and the axis that could supply it was reachable only from the ablation runner,
   * whose numbers are the all-flags-off battery rather than the nine cells the kill criterion judges. A
   * candidate measurable on one instrument and judged on another has an undecidable other half.
   *
   * The default is the SHIPPED view, so a bare dispatch reproduces the published cells exactly.
   */
  latencyView: LatencySource;
  /**
   * Disable the fault injection time signal (dataset-decoupled mode). When
   * set, the runner does NOT forward inject_time to the engine, so the
   * temporal causal onset is neutral and ranking falls back to pure
   * self-anomaly. This produces the production-transferable result; the
   * default (no flag) produces the result comparable to the RCAEval baselines.
   */
  noInjectTime: boolean;
  /**
   * Strength of the injection-time-anchored temporal prior in the ranking.
   *
   * Read from {@link DEFAULT_TEMPORAL_WEIGHT} rather than restated as a literal, and
   * that is the whole point of the field: this runner IS the golden 9-cell, so a
   * private copy of the shipped value would let the gate it feeds stay blind to a
   * signal the engine ships — a cell-by-cell identical RCAEval would then be evidence
   * that the pin held, not that the signal is harmless. Pass `0` explicitly for the
   * ablation; the CLI's fallback on a malformed value is the shipped value, so a typo
   * reproduces the published configuration instead of measuring the term switched off.
   */
  temporalWeight: number;
  /**
   * Which shape the temporal prior reads the onset delays in.
   *
   * Inert while `temporalWeight` is 0 — the term is multiplied by the weight — and
   * read from {@link DEFAULT_ONSET_SHAPE} for the same reason the weight is.
   */
  onsetShape: OnsetShape;
  /**
   * Strength of the decisive-stability prior (reward the service whose decisive metric is the
   * STEADIEST one in its case).
   *
   * Read from {@link DEFAULT_STABILITY_WEIGHT} for the reason `temporalWeight` is: this runner IS
   * the golden 9-cell, so a private copy of the shipped value would let the gate stay blind to a
   * signal the engine ships. The engine's contract makes the field OPTIONAL on `RankingWeights`,
   * which is why the golden stayed byte-identical while the term was enrolled behind the engine's
   * constant — and why a re-measurement of the term on THIS benchmark is reached by dispatching
   * this input rather than by changing the engine's default. The value is the engine's criterion
   * intersection, and deliberately NOT the `0.03017` the FSE'26-only screen solved for: that point
   * was REJECTED for moving four of the nine golden cells, one of them by 15.8pp.
   */
  stabilityWeight: number;
  /**
   * Which STATISTIC that weight reads — `rank`, `fleet` or `fleet_unbinned` (see `StabilityScope`).
   *
   * `rank` is the shipped statistic and the one `DEFAULT_STABILITY_WEIGHT`'s criterion intersection was solved
   * on; the two fleet words are the dispersion residual and its mechanism control (peers by metric family, or
   * by nothing). A new statistic invalidates that intersection rather than inheriting it, which is why the
   * fleet arms carry their own weight ladder.
   *
   * Refused on an unknown word rather than defaulted: the scope decides what the weight multiplies, so a typo
   * that fell back would publish the rank arm under the repair's name.
   */
  stabilityScope: StabilityScope;
  /**
   * Weight on the FAULT-FREE FREQUENCY prior, SHIPPED OFF at the engine's 0.
   *
   * Paired with `--fault-free-profile`: the term reads a CORPUS artifact, so a non-zero weight with no
   * profile scores nothing for every candidate — and the line reports both, so that pairing is visible.
   */
  faultFreeWeight: number;
  /** Where the profile is read from. A harness option: two runs of one configuration from two files agree. */
  faultFreeProfilePath?: string;
  /**
   * Whether the run estimates its band from the corpus it is ranking.
   *
   * `off` is every artifact this repository has published, and the reason the containment pass has never
   * spoken on the golden corpus. `corpus` estimates one band per CELL from that cell's own cases' pre
   * segments — fault-free by construction — and is the only way the pass can be measured here at all,
   * because a dispatch may not name a profile FILE (`--fault-free-profile` is refused by the dispatch
   * census for naming a possibly stale artifact).
   *
   * A MODE rather than a path, and that is the whole distinction: a path can point at a band fitted on a
   * different corpus, while this word can only mean "the corpus this run is about to read", so the
   * reproducibility rule the census protects stays true without an exemption.
   *
   * Mutually exclusive with {@link faultFreeProfilePath}: two sources for one input is a configuration
   * whose artifact could not say which produced it, and the runner refuses the pair.
   */
  faultFreeBand: BandMode;
  /**
   * The unit the containment pass compares an adjacent caller/callee pair in.
   *
   * `band` is the shipped reading and the one every published cell was taken in: both sides are measured in
   * their own band widths, so the comparison is between two RELATIVE deviations. `absolute` compares the two
   * departures in the channel's own units — milliseconds — which is the quantity a call chain propagates.
   *
   * This half can dispatch it because the pass is a MEASUREMENT of the case and a decision of the run; the
   * profile's origin is the axis that cannot be dispatched, and `--fault-free-band corpus` is how this runner
   * supplies one without naming a possibly stale file.
   */
  containmentScale: ContainmentScale;
  /**
   * Whether the containment pass asks its callee to be a SOURCE before it may take the head.
   *
   * `off` is every artifact this repository has published. `callee` adds one requirement to a pair that has
   * already qualified on latency: the callee must have left a reading on a channel that measures what it SPENT or
   * what its own interfaces failed — not what it was seen to deliver (`latency`) and not what it was handed
   * (`workload`). A callee further out on latency while nothing of its own moved is a CARRIER, and the delay the
   * pair measured arrived at it rather than came from it.
   *
   * This half can dispatch it for the same reason it can dispatch the unit: the screen reads a measurement of the
   * case, and the only axis it cannot supply is which profile the band came from.
   */
  containmentSourceScreen: SourceScreen;
  /** Which channel the term reads: `rarest` (the paper's aggregation) or `dominant` (this engine's own). */
  faultFreeSelection: FaultFreeSelection;
  /**
   * Strength of the SELF-TIME prior: the share of a service's own latency rise that no callee can
   * explain.
   *
   * Read from {@link DEFAULT_SELF_TIME_WEIGHT}, which is 0 — the term is OFF until a measurement
   * enrols it. This runner is the golden 9-cell, so the weight a dispatch states here is the only
   * way the term can be measured on the half that decides the goal: on RCAEval RE1 the mechanism it
   * targets is the one `micro-kinetic-ts-docs/transient-guard-window.md` §4 named, a CALLER's `latency-90` (25.89×)
   * outranking the truth's `cpu` (14.35×) because a caller's response time contains its callees'.
   */
  selfTimeWeight: number;
  /**
   * The scale that weight reads: `absolute` (the share itself) or `fleet` (the share minus the median of the
   * node's own out-degree class).
   *
   * A pair with the weight, and the golden half is where the pair was DECIDED: `micro-kinetic-ts-docs/self-time-share.md` §6
   * refused the absolute arm at 0.1 and 0.3 because TrainTicket collapsed 98 → 47 / 42 — the share pays a leaf
   * its whole rise and therefore penalises hubs. A dispatch that stated only the weight would be stating an arm
   * whose meaning this runner had already refused.
   */
  selfTimeScope: SelfTimeScope;
  /**
   * Weight on the EMISSION term — the collision source's own `Δλ`, in errors per request (see
   * `TreePrunerOptions.emissionWeight`).
   *
   * Read from {@link DEFAULT_EMISSION_WEIGHT}. A direct flag rather than a member of a packed block: the
   * packed blocks exist because the golden half's 25-input budget is full, and a flag that only this
   * runner accepts costs no input at all.
   */
  emissionWeight: number;
  /**
   * Weight on the LATENCY-MAGNITUDE term — the candidate's own `latency-90` level rise read as a
   * magnitude rather than a share (see `TreePrunerOptions.latencyMagnitudeWeight`).
   *
   * Read from {@link DEFAULT_LATENCY_MAGNITUDE_WEIGHT}, which is 0.2 since iteration 545 (`micro-kinetic-ts-docs/latency-magnitude.md`).
   * A direct flag rather than a packed-block member: the packed blocks exist because the golden half's 25-input
   * budget is full, and a flag that only this runner accepts costs no input at all.
   */
  latencyMagnitudeWeight: number;
  /**
   * Weight on the BASE term — the candidate's own anomaly, `log1p(anomaly(v))` (see
   * `TreePrunerOptions.selfAnomalyWeight`).
   *
   * The one coefficient in the score that is a quantity of the model rather than a prior over it, and until it
   * was named here it was the one coefficient no arm could state. It travels in the packed `anomaly_knobs`
   * block as `selfanom=<weight>` for the same reason `victim` and `selftime` do: the golden half's 25-input
   * budget is full.
   */
  selfAnomalyWeight: number;
  /**
   * Weight on the internal/external SYMMETRY MASK — PRISM's axiom as a bounded discount on a candidate's
   * own evidence (see `TreePrunerOptions.victimWeight`).
   *
   * Read from {@link DEFAULT_VICTIM_WEIGHT}, which is 0. There is no `workflow_dispatch` input of its own
   * because the golden half's 25-input budget is full — the same constraint the self-time term works
   * under — so it travels in the packed `anomaly_knobs` block as `victim=<weight>`.
   */
  victimWeight: number;
  /**
   * Weight on the DUAL-FAMILY presence bonus — PRISM's shape test as a bounded 0/1 indicator rather than as an
   * imported score (see `TreePrunerOptions.dualFamilyWeight`).
   *
   * The blocking cell's defect is a RANK distance: the truth sits at median rank 33 of 68 on RE3-TrainTicket
   * while the same engine puts the same corpus's truth at rank 2 and 9 on the other two suites, so a lever has
   * to lift one candidate 32 places without lifting the 32 above it. The only thing that has ever reached this
   * cell is a SHAPE test, and a membership cannot claim more than its weight.
   */
  dualFamilyWeight: number;
  /**
   * The share of the fleet's strongest dual signal a component must reach to be a family member
   * (see `TreePrunerOptions.dualFamilyGate`).
   *
   * The weight above buys a bonus; this chooses who is paid it. A membership is a constant, so a family that
   * covers most of a cell cannot re-order that cell — measured as the split between RE3-SockShop (14
   * candidates, 15 → 18) and RE3-TrainTicket (68, unchanged). Travels in the packed `anomaly_knobs` block as
   * `dualfamgate=<share>` because the golden half's 25-input budget is full.
   */
  dualFamilyGate: number;
  /**
   * WHICH fleet-relative comparison the gate applies — `min`, `channel` or `channel-rise`
   * (see `TreePrunerOptions.dualFamilyGateMode`).
   *
   * The distinction is a property of the FLEET: `max min(Sⁱ,Sᵉ)` can never exceed `min(max Sⁱ, max Sᵉ)` and on a
   * fleet whose extremes live in different components it falls far below it, so the `min` bar is loose exactly
   * where the fleet is heterogeneous. `channel` gives each family its own champion — PRISM's own per-family
   * normalisation. `channel-rise` adds the member's own rise floor (`internalRise ≥ gate · internal`: the
   * internal family must be predominantly a RISE), the default since iteration 531. Travels in the packed
   * `anomaly_knobs` block as `dualfamgatemode=<min|channel|channel-rise>`; ships at `channel-rise`.
   */
  dualFamilyGateMode: DualFamilyGateMode;
  /**
   * Weight on the LABEL prior — the only term whose input is not this case's telemetry
   * (see `TreePrunerOptions.labelPriorWeight`).
   *
   * `p` is estimated from incidents the deployment already diagnosed, over the case's own candidate set and
   * EXCLUDING the case being scored, so the term is available at inference time rather than only in hindsight.
   * Travels in the packed `anomaly_knobs` block as `labelprior=<weight>` because the golden half's 25-input
   * budget is full — the same seam `dualfamgate` uses, and for the same reason.
   */
  labelPriorWeight: number;
  /**
   * The smallest top-1 margin at which the label prior may speak
   * (see `TreePrunerOptions.labelPriorMarginGate`).
   *
   * Ships at {@link DEFAULT_LABEL_PRIOR_MARGIN_GATE} = 0, and only because the jurisdiction below ships at `tail`:
   * under the pin the gate protects nothing and costs depth — on the FSE'26 panel `tau = 0.02` reads `+16 / +19` at
   * `Top@3 / Top@5` where `0` reads `+24 / +27`, withholding 89 cases. A zero gate with `everywhere` is the ungated
   * arm that was refused. Travels as `labelpriorgate=<margin>`; one configuration with the weight above.
   */
  labelPriorMarginGate: number;
  /**
   * Where in the ranking the label prior may act (`TreePrunerOptions.labelPriorJurisdiction`).
   *
   * `everywhere` sums it with the rest; `tail` clamps the base head and lets it reorder 2..n, which makes `Top@1`
   * invariant at any weight. Ships at {@link DEFAULT_LABEL_PRIOR_JURISDICTION} = `tail`, the arm both halves of the
   * kill criterion were satisfied at; `everywhere` stays reachable and is what every pre-369 published cell ran, so
   * an old dispatch that moved only the weight now needs this word to reproduce its number. Travels as
   * `labelpriorjurisdiction=<word>`; the golden half carries the field so the arm is dispatchable on BOTH halves of
   * a kill criterion that is an AND, and so the artifact of a pinned run cannot be mistaken for the shipped
   * configuration.
   */
  labelPriorJurisdiction: LabelPriorJurisdiction;
  /**
   * The `tail` head pin's RELEASE policy (`TreePrunerOptions.labelPriorHeadPin`).
   *
   * `always` keeps the 519 pin (the silent order's head clamped to position 1 for every case); `corroborated`
   * (the shipped policy since iteration 535) releases it on either case-level witness: the fused head's ledger
   * carries a saturated entrance term (`ingressAbort` / `fanout`, iteration 520), or the pinned silent head is
   * unseen by the history and still sits inside the fused top-10 head window (iteration 535). Travels as
   * `labelpriorheadpin=<word>` in the packed `anomaly_knobs` block, so the golden half can ablate the policy
   * without a new workflow input (25/25 used).
   */
  labelPriorHeadPin: LabelPriorHeadPin;
  /**
   * Strength of the per-edge LATENCY-rise term, the largest of the shipped ranking weights.
   *
   * Read from {@link DEFAULT_LAT_WEIGHT} for the reason `stabilityWeight` is, and with a second one
   * on top of it: this value is not merely a copy that could drift, it was previously **absent from
   * this runner entirely**. The golden artifact therefore rendered its configuration without the
   * weight that carries the largest part of the ranking — `latWeight=0.561495` with
   * {@link DEFAULT_LAT_MIN_RISE} is a PAIR measured at +56 cases across 10 fault types with none
   * regressed — and a reader reconstructing the golden's configuration from its own artifact could
   * not state it. Naming the constant puts it on the line the artifact carries.
   */
  latWeight: number;
  /**
   * The rise a service must clear before the latency term credits it (see {@link DEFAULT_LAT_MIN_RISE}).
   *
   * Carried beside the weight rather than folded into it because the two are ONE measured
   * configuration: the floor is not safe on its own (at the previous weight of 0.03 it costs 6 cases
   * across 6 fault types) and the weight's zero-regression window ends far below the shipped value
   * without it. An artifact that named one and not the other would describe a configuration nobody
   * ran.
   */
  latMinRise: number;
  /**
   * Strength of the failed-edge DIRECTION term — the callee of a failed call is the candidate.
   *
   * Read from {@link DEFAULT_FAILED_EDGE_WEIGHT} (0), which is why the field looks inert, and it is here for
   * the opposite reason: the term has a MEASURED gate in the engine (`admitsFailedEdgeTerm` — +42 on FSE'26
   * with zero regressed fault types, ported in iteration 123), and until this field existed **no dispatch could
   * state a weight for the golden half of the kill criterion**. The criterion is an AND over two benchmarks, so
   * a knob one half can vary and the other cannot leaves the other half undecidable — the same seam
   * `latWeight`, `latMinRise` and `poolMetricPenaltyWeight` were repaired for, found the same way.
   *
   * The term's second half reads `edgeLatency`, so a weight here is only interpretable BESIDE the corpus view:
   * on the shipped view that array is empty on every RCAEval cell and the gate cannot fire. The runner prints
   * `direction-gate[...]` beside the latency census for exactly that reason.
   */
  failedEdgeWeight: number;
  /**
   * Which BAR the direction term's rise is read against — `absolute` (shipped), `fleet`, or `evidence`
   * (see `TreePrunerOptions.failedEdgeGateMode`).
   *
   * The absolute bar is 300 and was fitted on FSE'26, where an injection adds hundreds of milliseconds to a
   * sub-millisecond baseline. The golden corpus's latencies are SECONDS, so its rank-1 rises are 1.2–8 and **no
   * case can reach the bar** — the term reads `WEIGHT_ZERO` on 734 of 735 cases, which is the shape of a refusal
   * and not of a measurement. The fleet bar is the same statement without the corpus in it (`share × this case's
   * own champion`, the construction `anomalyBreadthGate` and `dualFamilyGate` already use), so this field is what
   * makes the term EXPRESSIBLE on the half the kill criterion is measured on.
   *
   * `evidence` is not a third bar on that rise: it reads a different observable — the failed-call channel's own
   * failure fraction (net failed calls at the strongest failing callee over the calls that reached it) — and
   * consults neither the dominant metric's name nor any latency. It exists because on this corpus the name half
   * refuses 1 030 of 1 422 cases (72.4%) before any bar is consulted, so no choice of bar can make the term act
   * on more than one case in seven.
   *
   * Named unconditionally on the configuration line: at `absolute` the option is inert, and an omitted-when-
   * default rule would render the fleet arm and the shipped run identically on the artifact whose whole job is to
   * attribute the difference. Travels in the packed `anomaly_knobs` block as `failededgegate=<mode>`
   * because a `workflow_dispatch` accepts at most 25 inputs and this workflow is at that budget.
   */
  failedEdgeGateMode: FailedEdgeGateMode;
  /**
   * The share the active bar must clear — of the case's own champion at `fleet`, of the failing interface's calls
   * at `evidence` (see `TreePrunerOptions.failedEdgeGateShare`).
   *
   * A share rather than a rise, because a rise is only comparable inside the corpus that produced it: at 1 the
   * gate admits only the case's own largest rise, at 0 every measured rise. Travels as
   * `failededgegateshare=<share>` beside the mode — the two are one configuration, and an artifact that named one
   * without the other would describe a bar nobody read.
   */
  failedEdgeGateShare: number;
  /**
   * How much of `failedEdgeWeight` the failed-call channel's evidence buys — `constant` (shipped) or
   * `proportional` (see `TreePrunerOptions.failedEdgeCredit`).
   *
   * The bar says whether the term may speak; this says how loudly. Under `constant` the promoted callee takes the
   * term's full weight on every admitted case — 3.000 against a `selfAnomalyLog1p` contribution whose median is
   * 0.617 — so a callee failing a tenth of its calls outranks a source whose own anomaly is maximal exactly as
   * hard as one failing all of them. `proportional` multiplies the normalised score by the callee's own failure
   * rate, which is the quantity the bar already reads and was discarding. Named on the configuration line only
   * when it is not the shipped value, because at `constant` the artifact must stay byte-identical to the cells it
   * already explains.
   */
  failedEdgeCredit: FailedEdgeCredit;
  /**
   * What a pair of services that fail each other's calls contributes — `credit` (shipped) or `drop` (see
   * `TreePrunerOptions.failedEdgeMutualRule`).
   *
   * The direction term charges a failed call to its callee, so `a → b` failing names `b`. When `b → a` fails as
   * well, the same two services support both statements and only traffic can order them, which is a property of
   * the graph rather than a hypothesis about the fault. `drop` removes both charges of such a pair and lets the
   * term speak about the next candidate. Always printed, like the credit, because a default-valued field that is
   * omitted from the line makes two different arms produce byte-identical artifacts.
   */
  failedEdgeMutualRule: FailedEdgeMutualRule;
  /**
   * Whether a charge may override the ranking when the same channel also charges a service the charged callee has
   * its own net rise against — `override` (shipped) or `return-path` (see
   * `TreePrunerOptions.failedEdgeOverrideRule`).
   *
   * The term does not vote, it overrides: the winner is `1.0` by construction, so its contribution is the term's
   * full weight. `return-path` removes the charge of a credited callee that has its own net rise against another
   * credited callee, before normalisation, so the survivors are rescaled and the term names the next candidate.
   * Always printed, like the credit and the mutual rule, because a default-valued field that is omitted from the
   * line makes two different arms produce byte-identical artifacts.
   */
  failedEdgeOverrideRule: FailedEdgeOverrideRule;
  /**
   * Strength of the DB-connection-pool dominance penalty (see
   * {@link DEFAULT_POOL_METRIC_PENALTY_WEIGHT}).
   *
   * Read from the constant for the same reason as the two above, and it is the third field this
   * runner used to inherit in silence: the penalty is +6 cases with zero regressed fault types, so
   * the artifact must be able to say whether a run applied it.
   */
  poolMetricPenaltyWeight: number;
  /** Strength of the collision-energy signal (penalise upstream-inherited energy). */
  collisionWeight: number;
  /** Strength of the topological-source signal (reward no-anomalous-parent nodes). */
  topoWeight: number;
  /** Topological deduction strength (0 = off; see `TreePrunerOptions.topoDiscount`). */
  topoDiscount: number;
  /**
   * Which channels the topological deduction may act on (see `TopoDiscountScope`).
   *
   * A field of its own rather than a second meaning for the weight, because the two answer different
   * questions and a run that changes one must still be able to say which the other was: the weight says HOW
   * MUCH of an explained anomaly is deducted, the scope says WHICH anomalies a callee is allowed to explain.
   */
  topoDiscountScope: TopoDiscountScope;
  /**
   * The smallest share of a node's anomaly its callees must account for before the deduction may charge
   * it (see `TreePrunerOptions.topoDiscountGate`). 0 = no gate, which is the shipped operator.
   */
  topoDiscountGate: number;
  /**
   * How the deduction's explanation is aggregated over a caller's callees (see `TopoClosure`).
   *
   * The axis `micro-kinetic-ts-docs/topo-share.md` §11 asked for: the rank-2 band's largest single group is a node that CALLS
   * everything and is called by nothing, whose anomaly is an aggregate of its fan-out — a maximum over the
   * callees cannot reach it, a sum can. `max` is the shipped reading and every published number was measured
   * under it.
   */
  topoClosure: TopoClosure;
  /**
   * Whether a call boundary may carry a movement BACKWARDS in time (see `TopoPrecedence`).
   *
   * `off` is the shipped reading and the identity: the deduction never read an onset. `onset` withholds an
   * edge from a caller's explanation when the callee's onset is strictly later than the caller's, and the
   * population it is for is counted rather than argued — six of the corpus's ninety-four misses on battery
   * `41188083576` are truths that had moved (0.73 to 1.87 in deviation space) and were deleted by a deduction
   * that found a louder callee one hop away (`micro-kinetic-ts-docs/topo-precedence.md`).
   */
  topoPrecedence: TopoPrecedence;
  /**
   * Whether a corroborated callee is promoted ahead of an uncorroborated head (see `CalleeResourcePromotion`).
   *
   * `off` is the shipped reading. `on` reads each case's resource rises and promotes the best-scoring scored
   * callee of the head when the head carries no resource corroboration of its own.
   */
  calleeResourcePromotion: CalleeResourcePromotion;
  /**
   * The smallest OUT-EDGE latency rise at which an edge may stand in for a response channel (see
   * `TopoEdgeRise`).
   *
   * Reachable on this half for one reason: an arm has to be held at the SAME configuration on both halves of
   * one suite, and a flag the golden parser rejected would make "the golden cells did not move" a claim about
   * a battery that could not have run there. It is provably inert here — RCAEval records no span durations, so
   * `FaultPropagationGraph.edgeLatencyRises` is absent on all 735 cases and the predicate is unreachable —
   * and the value is printed on the configuration line when set precisely so that inertness is a measurement
   * on the artifact rather than an argument in a document.
   */
  topoEdgeRise: TopoEdgeRise | null;
  /**
   * Which SET of nodes the ranking may answer with (see `PoolAdmission`).
   *
   * A field of its own rather than a hard-wired filter, because the filter is a decision: the ranking admits
   * only nodes whose post-deduction anomaly is positive, so a node the deduction explains in full is ABSENT
   * rather than last, and twelve published misses are a truth of that shape. `positive` is what every published
   * number ran under; `graph` admits the whole graph and is the arm `micro-kinetic-ts-docs/topo-discount-scope.md` §7.4 names.
   */
  poolAdmission: PoolAdmission;
  /** Strength of the log signal (reward post-injection ERROR/FATAL volume). */
  logWeight: number;
  /** Strength of the restart-evidence signal (a lifecycle marker after the injection and none before). */
  restartWeight: number;
  /**
   * Log signal scoring mode.
   *
   * The ENGINE's union, not a subset of it. This option used to be typed
   * `'count' | 'novelty'` and parsed with `mode === 'novelty' ? 'novelty' : 'count'`, so the
   * other four members of {@link LogSignalMode} — `logicHttp`, `logicHttpJoint`,
   * `logicHttpDominant` and `all` — were silently replaced by `count`. That is the same
   * defect `fse26-cli.ts` records having closed on its own side ("a list of names cannot be
   * checked against a union"), left open here; the parse now consults the shared
   * `isLogSignalMode`, and an unrecognised token still falls back to
   * {@link DEFAULT_LOG_SIGNAL_MODE} rather than inventing a configuration.
   */
  logSignalMode: LogSignalMode;
  /**
   * How the log signal's counts become a score — `max` (shipped) divides by the case's largest admitted
   * count, `saturating` by a fixed volume. See `LogNormalisation` in `packages/tree`.
   */
  logNormalisation: LogNormalisation;
  /**
   * Strength of the trace span-activity rise signal in the ranking. Default 0
   * (disabled). When > 0, the loader computes per-service pre/post span counts
   * from traces.csv — SCOPED to the RE3 suite only, because the "more spans ⇒
   * source" mechanism holds only for RE3 code-level faults (the source does
   * MORE work). On RE1/RE2 (route / latency / memory / resource faults) a span
   * rise is not a source signature, so the expensive traces.csv scan is skipped
   * and the signal stays neutral there.
   */
  traceWeight: number;
  /**
   * Strength of the PRISM graph-free internal/external asymmetry signal in the
   * ranking. Default 0 (disabled). When > 0, the engine computes PRISM's
   * root-cause score M(C) per service (max-pooled internal/external deviation
   * z-scores, combined additively) and max-normalises it to [0, 1], rewarding
   * the node anomalous in BOTH channels. Genuinely complementary to the
   * topology-aware priors (fusion ceiling union 87.5%).
   */
  prismWeight: number;
  /**
   * Which of PRISM's two combination functions the PRISM signal is built with.
   *
   * `additive` (the paper's default, and the shipped one) and `conjunctive` are not close variants:
   * the controlled head-to-head (`micro-kinetic-ts-docs/prism-head-to-head.md`) reads `additive` at 78.9% overall while
   * `conjunctive` resolves the code-level block — **RE3 TrainTicket 76.7% against `additive`'s 33.3%**,
   * on the weakest cell of the published nine (51.1%). The engine accepted no pooling at all until this
   * iteration, so the second column of that table was reproducible only by the standalone evaluator.
   *
   * Inert while {@link prismWeight} is 0, which is the shipped value and the reason this flag cannot
   * move a published number on its own. Read from {@link DEFAULT_PRISM_POOLING} rather than restated.
   */
  prismPooling: PrismPooling;
  /**
   * Direction-aware deviation: discount the DROP component of a metric's
   * deviation by this factor (0 = symmetric, 1 = ignore drops entirely). A
   * traffic-loss collapse (symptom) is discounted so it cannot out-rank an
   * equivalent rise (source). Opt-in; default 0.
   */
  collapseDiscount: number;
  /**
   * The largest ratio ONE metric's deviation may reflect (`0` = unbounded).
   *
   * Exposed on this half because the axis it belongs to — how a DROP becomes a deviation — is a PAIR, and a
   * pair measurable on one half only has an undecidable other half. It had been FSE'26-only, so the golden
   * half could not state the value every published number ran at.
   */
  metricRiseCeiling: number;
  /**
   * How a metric's DROP becomes a deviation (`bounded` = shipped, `log` = symmetric with a rise).
   *
   * The blocking cell's defect: RE3-TrainTicket's truth is a `socket` drop (18 → 11) against victims whose
   * latency sits at `dev` 1.2–2.9, and the bounded form caps a drop at `log10(2) = 0.301` while a rise is
   * unbounded. `log` makes a 10× drop score what a 10× rise scores — and it is the form #193 reverted, which
   * is why it is only meaningful together with `metricRiseCeiling`.
   */
  dropDeviationMode: DropDeviationMode;
  /**
   * Which WINDOW a metric's deviation is measured between (`whole-file` = shipped, `pre-injection` = the
   * post-injection excursion over the pre-injection level).
   *
   * Not a lever and not a weight: the formula is untouched, and what moves is the pair of segments the same
   * `log10(1 + ratio)` reads. `micro-kinetic-ts-docs/baseline-anchor.md` records the defect it addresses — a series that opens
   * with a container warm-up has its baseline AND its maximum taken from that warm-up — and the arm that
   * measured it on the nine cells.
   */
  baselineAnchor: BaselineAnchor;
  /**
   * Rank-based anomaly-score normalization on large topologies. Robust to a
   * single near-zero-baseline outlier that would otherwise stretch the min-max
   * range. SHIPPED ON (`DEFAULT_RANK_NORMALIZATION`) — the register keeps the axis on, and this
   * comment said "Opt-in; default false" after both had stopped being true.
   */
  rankNormalization: boolean;
  /**
   * The node count at or above which the rescale runs at all — `rankNormalization`'s POPULATION.
   *
   * Separate from the flag because it decides WHICH cases the flag can act on, and on this corpus that is
   * most of them: 487 of the 735 cases are below the shipped 20 (OnlineBoutique and SockShop), so the flag
   * is not read there and no run can have measured it. Dispatchable so the population stops being a
   * constant, and printing it so an artifact says which population it describes.
   */
  anomalyNormalizeNodeThreshold: number;
  /**
   * Extend the transient-spike guard to idle-start transients: a metric that
   * starts at ~0, has a transient excursion, and settles at a NON-zero tail.
   * Suppresses the near-zero-baseline latency spike that outranks a genuine
   * permanent drop (ts-route-service RE3). Opt-in; default false.
   */
  suppressIdleTransients: boolean;
  /**
   * Which statistic answers the transient guard's question — "did this channel SETTLE at a new level, or did it
   * return to the one it started at".
   *
   * `endpoint` is the shipped statistic and it reads two of 721 samples; `level-window` compares the medians of
   * the two sides of the injection boundary instead, so an off-beat at either end cannot decide a channel and an
   * intermittent plateau that fills most of the post window survives. Transported in the packed `anomaly_knobs`
   * block as `transguard=<member>`; ships at `endpoint`, which is bit-identical by construction.
   *
   * `evidence-aware` is accepted here for the same reason as the other two: it is a member of
   * {@link TransientGuardTest}, and a dispatch that names it has to reach the engine rather than fall back. It
   * needs no CLI field of its own — the second input it reads, `sideChannelObserved`, is not a knob but a fact
   * about the case, and `TreePruner.buildFaultGraph` derives it from the loader arrays (`logs`, `traceActivity`,
   * `failedTraceEdges`, `edgeLatency`) before the graph is built. A flag that let a caller assert the fact
   * independently of the corpus would be a way to publish a suite under a claim the corpus contradicts.
   */
  transientGuardTest: TransientGuardTest;
  /**
   * Suppress a metric whose baseline is essentially zero (≤ 0.001) from scoring
   * its RISE: a near-zero-baseline cpu/diskio fluctuation reads as a spurious
   * 32× "rise" and outranks a genuine crash drop (dev capped at ≈0.301). Opt-in;
   * default false.
   */
  suppressNearZeroBaselineRise: boolean;
  /**
   * Discard a TRANSPORT channel (a latency percentile) whose head window has no level.
   *
   * The RE3-TrainTicket lever, measured from the acceptance artifact: the winning service's decisive channel
   * is `latency-90` at `head=[0,0,0,0,0,0]` and `tail=[0.0235, …]` — a 764× "rise" that is the arrival of
   * traffic, not slowness — against a truth whose own evidence is a `socket` drop. Read from
   * {@link DEFAULT_SUPPRESS_ZERO_BASELINE_LATENCY}, which is `false` until a dispatch measures it.
   */
  suppressZeroBaselineLatency: boolean;
  /**
   * Cap the TREND bonus at the deviation it augments.
   *
   * The RE3-TrainTicket lever of iteration 138's diff: the winner after the zero-baseline guard scored
   * `latency-90` 2.35 → 0.021 (a collapse, `dev=0.301`) with a **trend bonus of 0.661** — an amplifier
   * larger than the signal it amplifies, which can only happen on the collapse side because a drop's
   * deviation is capped at `log₁₀(2)`. `false` until a dispatch measures it.
   */
  capTrendBonusAtDeviation: boolean;
  /**
   * Whether the trace vote is withheld from the cell's anomaly LEADER — see
   * `TreePrunerOptions.traceSkipsLeader`.
   *
   * The vote is right three times in four on the blocking cell (`[trace-vote] votes=20 hits=15`), ALL five wrong
   * votes became the top-1, and removing the term costs ten cases — so the refinement is WHO is paid, not how
   * much. Inert at `traceWeight = 0`, so a suite without the pin cannot see it. Travels in the packed
   * `anomaly_knobs` block as `traceskipsleader=1|0`.
   */
  traceSkipsLeader: boolean;
  /**
   * Whether a DEMAND metric (`workload` — how much work a service was HANDED) may be a node's decisive
   * evidence. Shipped `true` since iteration 127, on the measurement `micro-kinetic-ts-docs/rcaeval-local-harness.md` carries:
   * the family is decisive for 4.0% of ground truths against 12.5% of bystanders, and removing it takes
   * RE1-OnlineBoutique 100/125 → 103/125 with zero regressed fault types.
   *
   * The flag exists in the NEGATIVE (`--no-suppress-demand-metrics`) for the reason `no_rank_normalization`
   * does: the shipped pole is the one an artifact must be able to reproduce without an input, and the
   * ablation is the value worth typing.
   */
  suppressDemandMetrics: boolean;
  /**
   * Weight of the TREND bonus in the anomaly composition — `deviation + trend + burst + cv`.
   *
   * These three coefficients ARE the RCAEval RE1 ranking: on that population every other term is
   * `WEIGHT_ZERO` or `INPUT_MAP_EMPTY` on all 374 analysable cases, so the published RE1 number is this
   * composition plus a `0.007352` tie-break. They had never been named in the artifact or reachable from
   * a dispatch. Defaults are the shipped 0.15 / 0.1 / 0.05; a weight above the engine's bound of 10 is
   * refused at graph build rather than clamped here, because that is the only place that knows the bound.
   */
  anomalyTrendWeight: number;
  /** Weight of the BURST bonus (`deviation × w` on any sample above `mean + 3σ`). Default 0.1. */
  anomalyBurstWeight: number;
  /** Weight of the CV bonus (`min(cv, 1.5) × w` on `cv > 0.5`). Default 0.05. */
  anomalyCvWeight: number;
  /**
   * Weight of the BREADTH term — the effective number of a service's channels that moved, minus one.
   *
   * The aggregation elsewhere is a `max`, which cannot tell three moving channels from one; on RCAEval that
   * is the shape of the 26 one-step misses. Default 0 = OFF (bit-identical to the shipped ranking).
   */
  anomalyBreadthWeight: number;
  /**
   * CONTENDER gate for the breadth term: the bonus is paid only to nodes whose own deviation is at least
   * this fraction of the fleet's largest (0 = no gate, the shipped value).
   *
   * The gate exists because the UNGATED term's two halves disagree: +11 cases on RCAEval with no cell down,
   * but +7 Top@1 and −6 Top@5 on FSE'26 — the shape of a bonus paid to non-contenders. Accepts 0..1; a
   * value outside falls back to the shipped 0 rather than being clamped, because a fraction outside the
   * unit interval is a different quantity (the rule `--topo-discount` recorded).
   */
  anomalyBreadthGate: number;
  /**
   * When set, compute the PRISM graph-free baseline on the SAME loaded cases
   * and emit the fusion-ceiling analysis (engine vs PRISM union of correct
   * cases) as JSON to this path, in addition to the normal benchmark table.
   */
  fusionCeiling: string;
  /**
   * When set, emit a per-case routing-feasibility probe to this path: for each
   * case it records the engine's top-1/top-2 ranking scores and PRISM's
   * top-1/top-2 M-scores, plus the fault type, so the zero-regression routing
   * frontier can be derived offline. Pairs with the benchmark table.
   */
  routingProbe: string;
  /**
   * When set, write the FSE'26 signal diagnostic for every diagnosed case to this path.
   *
   * The SAME artifact the FSE'26 runner emits, assembled by the same function, so the analyzer's
   * screens — the weight solver, the family screen, the decisive-stability screen — run on THIS
   * benchmark with no second instrument. That is what makes a weight's second half checkable before
   * a dispatch instead of after one: `benchmark-rcaeval.yml` can produce the dump once, and every
   * candidate weight is then solved offline against it.
   *
   * The file is written ONCE per invocation and opens with the run's signal configuration, so one
   * artifact states its own mode and holds every group the suite covered — `--suite re1` evaluates
   * three systems, and a file per group would keep only the last one.
   *
   * Empty means "do not write one": the flag allocates the file, not the runner.
   */
  diagnoseDump: string;
  /**
   * The per-candidate TERM dump, or empty for none.
   *
   * The diagnostic dump above reads a case BODY and prints what the graph held; this one records
   * the arithmetic — every candidate, every term, with the weight and slope that produced its
   * contribution — so that any weight vector can be re-scored OFFLINE
   * (`scripts/terms-oracle.py`) and the question "what is left in the weights" becomes an LP
   * rather than one dispatch per point (`scripts/terms-fit.py`).
   *
   * Two corpora have to produce the same format for a screen to subtract one column from the
   * other, which is why the writer is `terms-dump.ts` and not a block in each runner.
   */
  termsOut: string;
  /**
   * When set, write the containment sweep's PAIR CENSUS to this path, one JSON object per case.
   *
   * The pass's third axis was dispatched as a four-arm A/B and the screen arm read exactly the control, which is
   * two findings wearing one number — the screen refused nothing because every callee had a reading of its own, or
   * it refused nothing because the corpus could not price any callee's own channels. Without this artifact no
   * reader can tell them apart, because the pass's verdicts are discarded by `applyContainmentOrder` and the
   * ranking artifact records an ANSWER rather than an examination. Empty means no census.
   */
  containmentPairs: string;
  /**
   * How many decimals the dump's per-service fields are rendered with.
   *
   * Defaults to the producer's {@link SERVICE_FIELD_DECIMALS}, so a dispatch that says nothing gets
   * exactly the artifact every existing dump is — and the dump STATES the value it got in its header,
   * so a reader never has to know which invocation produced the file.
   */
  diagnoseDecimals: number;
  /**
   * When set, write the per-case LOSS CENSUS to this path, one JSON object per line.
   *
   * One line per case of EVERY group the invocation covers, correct cases included — deliberately not a
   * sample of the failures. The benchmark already prints failure diagnostics, but it prints the first few
   * per fault type, so a decomposition computed from them would be a decomposition of a sample, and a
   * conclusion may not rest on one. This artifact is the census instead: the same question asked of every
   * case, so the split it reports is about the population that produced the accuracy.
   *
   * The fields are the split itself: the size of the candidate pool the ranker chose from, whether the
   * ground truth is a member of it, and the truth's rank in the FULL ranking. A truth outside the pool is a
   * RETRIEVAL failure no ranking can recover; a truth inside it and placed second is a RERANKING failure.
   * The published accuracy cannot tell those apart, which is why the artifact exists.
   *
   * Empty means "do not write one": the flag allocates the file, not the runner.
   */
  lossCensus: string;
}

export function parseRCAEvalArgs(args: readonly string[]): CliOptions {
  const opts: CliOptions = {
    dataDir: join(homedir(), 'RCAEval-json'),
    maxCases: 0,
    caseChunk: DEFAULT_CASE_CHUNK,
    system: 'all',
    suite: 'all',
    // From the corpus owner, so this runner cannot describe a corpus the assembler does not have: the three
    // views are its union, and a literal here would be a second owner of the value the published nine cells
    // were measured with. Inert on RE1, which carries no spans in any view.
    latencyView: DEFAULT_LATENCY_SOURCE,
    noInjectTime: false,
    temporalWeight: DEFAULT_TEMPORAL_WEIGHT,
    onsetShape: DEFAULT_ONSET_SHAPE,
    stabilityWeight: DEFAULT_STABILITY_WEIGHT,
    stabilityScope: DEFAULT_STABILITY_SCOPE,
    faultFreeWeight: DEFAULT_FAULT_FREE_WEIGHT,
    faultFreeProfilePath: undefined,
    faultFreeBand: 'off',
    containmentScale: DEFAULT_CONTAINMENT_SCALE,
    containmentSourceScreen: DEFAULT_SOURCE_SCREEN,
    faultFreeSelection: 'rarest',
    selfTimeWeight: DEFAULT_SELF_TIME_WEIGHT,
    selfTimeScope: DEFAULT_SELF_TIME_SCOPE,
    emissionWeight: DEFAULT_EMISSION_WEIGHT,
    latencyMagnitudeWeight: DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
    selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
    victimWeight: DEFAULT_VICTIM_WEIGHT,
    dualFamilyWeight: DEFAULT_DUAL_FAMILY_WEIGHT,
    dualFamilyGate: DEFAULT_DUAL_FAMILY_GATE,
    dualFamilyGateMode: DEFAULT_DUAL_FAMILY_GATE_MODE,
    // The label prior's pair, from the engine's own constants. Both are inert at the shipped weight of 0, and named
    // anyway: the line that describes the run must describe the arm, and an arm at weight 0 that prints no gate is
    // a run whose gate nobody can read.
    labelPriorWeight: DEFAULT_LABEL_PRIOR_WEIGHT,
    labelPriorMarginGate: DEFAULT_LABEL_PRIOR_MARGIN_GATE,
    labelPriorJurisdiction: DEFAULT_LABEL_PRIOR_JURISDICTION,
    labelPriorHeadPin: DEFAULT_LABEL_PRIOR_HEAD_PIN,
    // The three terms the golden half used to inherit without naming. They are read from the
    // engine's own constants, so this runner cannot describe a configuration the engine does not
    // ship, and they are threaded by `buildRCAEvalEngineOptions` so the artifact states them.
    latWeight: DEFAULT_LAT_WEIGHT,
    latMinRise: DEFAULT_LAT_MIN_RISE,
    // The direction term's shipped weight, from the engine's own constant. 0 is what every published cell ran
    // with, so a bare dispatch still reproduces them; a non-zero value is the measurement this runner gained.
    failedEdgeWeight: DEFAULT_FAILED_EDGE_WEIGHT,
    // The bar that weight is read against, from the engine's own constants. `absolute` is the bar the weight was
    // measured under on FSE'26, so a bare dispatch still reproduces it; the goldens' units are why a dispatch has
    // to be able to name the other one.
    failedEdgeGateMode: DEFAULT_FAILED_EDGE_GATE_MODE,
    failedEdgeGateShare: DEFAULT_FAILED_EDGE_GATE_SHARE,
    failedEdgeCredit: DEFAULT_FAILED_EDGE_CREDIT,
    failedEdgeMutualRule: DEFAULT_FAILED_EDGE_MUTUAL_RULE,
    failedEdgeOverrideRule: DEFAULT_FAILED_EDGE_OVERRIDE_RULE,
    poolMetricPenaltyWeight: DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
    collisionWeight: DEFAULT_COLLISION_WEIGHT,
    topoWeight: DEFAULT_TOPO_WEIGHT,
    topoDiscount: DEFAULT_TOPO_DISCOUNT,
    topoDiscountScope: DEFAULT_TOPO_DISCOUNT_SCOPE,
    topoDiscountGate: DEFAULT_TOPO_DISCOUNT_GATE,
    topoClosure: DEFAULT_TOPO_CLOSURE,
    topoPrecedence: DEFAULT_TOPO_PRECEDENCE,
    calleeResourcePromotion: DEFAULT_CALLEE_RESOURCE_PROMOTION,
    topoEdgeRise: DEFAULT_TOPO_EDGE_RISE,
    poolAdmission: DEFAULT_POOL_ADMISSION,
    logWeight: DEFAULT_LOG_WEIGHT,
    restartWeight: DEFAULT_RESTART_WEIGHT,
    // From the ENGINE's owner, not from a local copy of it: this runner needs the value in two places (the
    // default a bare dispatch resolves to, and the fallback for a mode the guard rejects), and it used to
    // carry a local alias for that — `DEFAULT_RCAEVAL_LOG_SIGNAL_MODE`, one line of `= DEFAULT_LOG_SIGNAL_MODE`
    // and a second NAME for one value. The census reads a name by resolving it, so an alias is not an owner;
    // the alias is gone and both sites read this one.
    logSignalMode: DEFAULT_LOG_SIGNAL_MODE,
    logNormalisation: DEFAULT_LOG_NORMALISATION,
    collapseDiscount: DEFAULT_COLLAPSE_DISCOUNT,
    metricRiseCeiling: DEFAULT_METRIC_RISE_CEILING,
    dropDeviationMode: DEFAULT_DROP_DEVIATION_MODE,
    baselineAnchor: DEFAULT_BASELINE_ANCHOR,
    // Named rather than a literal, and this site is WHY the census exists: `traceWeight` had a constant and
    // a guarded description while the field default the no-flag path resolves to still wrote `0`. The
    // fallback below and this default are two answers to one question, and a guard that reads only the
    // fallback cannot see them disagree. See `micro-kinetic-ts-docs/ranking-default-owners.md`.
    traceWeight: DEFAULT_TRACE_WEIGHT,
    prismWeight: DEFAULT_PRISM_WEIGHT,
    // From the owner, not a literal: the engine's own constructor default is the same constant, so this
    // runner cannot describe a pooling the engine does not ship. Inert at `prismWeight = 0`.
    prismPooling: DEFAULT_PRISM_POOLING,
    // Rank/quantile normalization of per-service anomaly scores is the default:
    // it is robust to a single near-zero-baseline symptom spike that would
    // otherwise set the min-max range max and crush the genuine source toward
    // ~0. Monotonic, so it is a no-op on small graphs (<20 nodes) and whenever
    // traceWeight is 0; it only materialises when a downstream causal signal
    // (trace/topo) can exploit the compressed anomaly gap.
    // Read from the engine's owner rather than restated: this parser and the FSE'26 one both carried a
    // literal `true` while the engine's own default was `false`, which is three owners of one shipped value.
    rankNormalization: DEFAULT_RANK_NORMALIZATION,
    // …and the population it acts on, from the same owner, for the same reason. Named on the artifact even
    // when it holds its default: this one decides which CASES the flag above can reach, so an omitted value
    // would leave a reader unable to tell a run that measured the flag from one that never consulted it.
    anomalyNormalizeNodeThreshold: ANOMALY_NORMALIZE_NODE_THRESHOLD,
    suppressIdleTransients: DEFAULT_SUPPRESS_IDLE_TRANSIENTS,
    transientGuardTest: DEFAULT_TRANSIENT_GUARD_TEST,
    suppressNearZeroBaselineRise: DEFAULT_SUPPRESS_NEAR_ZERO_BASELINE_RISE,
    suppressZeroBaselineLatency: DEFAULT_SUPPRESS_ZERO_BASELINE_LATENCY,
    capTrendBonusAtDeviation: DEFAULT_CAP_TREND_BONUS_AT_DEVIATION,
    traceSkipsLeader: DEFAULT_TRACE_SKIPS_LEADER,
    suppressDemandMetrics: DEFAULT_SUPPRESS_DEMAND_METRICS,
    anomalyTrendWeight: DEFAULT_ANOMALY_TREND_WEIGHT,
    anomalyBurstWeight: DEFAULT_ANOMALY_BURST_WEIGHT,
    anomalyCvWeight: DEFAULT_ANOMALY_CV_WEIGHT,
    anomalyBreadthWeight: DEFAULT_ANOMALY_BREADTH_WEIGHT,
    anomalyBreadthGate: DEFAULT_ANOMALY_BREADTH_GATE,
    fusionCeiling: '',
    routingProbe: '',
    diagnoseDump: '',
    termsOut: '',
    containmentPairs: '',
    diagnoseDecimals: SERVICE_FIELD_DECIMALS,
    lossCensus: '',
  };
  /**
   * The first `--log-signal-mode` this command line stated, and what it resolved to.
   *
   * A SECOND statement of the flag is not a repetition to be collapsed, because the two can
   * disagree — and one of them does, in the workflow this runner is driven by. The RE3 job runs
   * its `novelty` reference as `run-rcaeval.ts … --log-signal-mode novelty "${RANKING_ARG[@]}"`,
   * and `RANKING_ARG` carries `--log-signal-mode "${{ inputs.log_signal_mode }}"`. With the last
   * occurrence winning, a dispatch asking for `all` ran `all` inside the step whose entire purpose
   * is the `novelty` reference, and the artifact is still uploaded as
   * `rcaeval-re3-novelty-results.txt` — the same failure as the `count` → `logicHttp` fallback this
   * chain was closed for, with the roles of "request" and "default" exchanged.
   *
   * Both values are kept: the RAW token, because a value that is not a mode resolves to the
   * default and the dispatcher needs to see what they typed, and the RESOLVED mode, because that
   * is what two statements actually conflict about.
   */
  let statedLogSignalMode: { raw: string; mode: LogSignalMode } | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir' && hasValue(args, i + 1)) opts.dataDir = args[++i]!;
    else if (args[i] === '--max-cases' && hasValue(args, i + 1))
      opts.maxCases = parseInt(args[++i]!, 10) || 0;
    else if (args[i] === '--case-chunk' && hasValue(args, i + 1)) {
      // A NEGATIVE or unparseable value falls back to the shipped slice rather than to "the whole cell", because
      // those two failures have opposite consequences: the shipped slice is safe on every machine, whereas a
      // silent `0` would reintroduce the peak this option exists to bound and would do it only under a typo.
      const parsed = parseInt(args[++i]!, 10);
      opts.caseChunk = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CASE_CHUNK;
    } else if (args[i] === '--system' && hasValue(args, i + 1))
      // Through the vocabulary, which is also the refusal: the raw token reached the run for as long as
      // this line stored it, and the comparison that consumed it could not match anything.
      opts.system = parseSystemFilter(args[++i]!);
    else if (args[i] === '--suite' && hasValue(args, i + 1)) opts.suite = args[++i]!;
    else if (args[i] === '--no-inject-time') opts.noInjectTime = true;
    else if (args[i] === '--temporal-weight' && hasValue(args, i + 1))
      opts.temporalWeight = parseWeight(args[++i]!, DEFAULT_TEMPORAL_WEIGHT);
    else if (args[i] === '--onset-shape' && hasValue(args, i + 1)) {
      // Strict, falling back to the SHIPPED shape on an unknown value: a typo must
      // reproduce a published configuration rather than invent one. Inert while the
      // weight is 0, so a dispatch that only meant to set the shape is safe.
      const shape = args[++i]!;
      opts.onsetShape = isOnsetShape(shape) ? shape : DEFAULT_ONSET_SHAPE;
    } else if (args[i] === '--stability-weight' && hasValue(args, i + 1))
      opts.stabilityWeight = parseWeight(args[++i]!, DEFAULT_STABILITY_WEIGHT);
    else if (args[i] === '--stability-scope' && hasValue(args, i + 1)) {
      // Refused rather than defaulted, on `--self-time-scope`'s rule: the scope decides what the weight
      // multiplies, so a typo that fell back to `rank` would publish the rank arm under the repair's name.
      const value = args[++i]!;
      if (!isStabilityScope(value))
        throw new Error(
          `--stability-scope must be one of ${Object.keys(STABILITY_SCOPES).join(', ')}, got ${value}`,
        );
      opts.stabilityScope = value;
    } else if (args[i] === '--fault-free-weight' && hasValue(args, i + 1))
      opts.faultFreeWeight = parseWeight(args[++i]!, DEFAULT_FAULT_FREE_WEIGHT);
    else if (args[i] === '--fault-free-profile' && hasValue(args, i + 1))
      opts.faultFreeProfilePath = args[++i]!;
    else if (args[i] === '--fault-free-band' && hasValue(args, i + 1)) {
      // Refused rather than defaulted on an unknown word, on the rule every mode in this parser follows: a
      // dispatch that asked for a band and silently ran without one would publish the control's cells under
      // the experiment's name, and the configuration line would agree with the wrong answer.
      const value = args[++i]!;
      if (!isBandMode(value))
        throw new Error(`--fault-free-band must be one of ${BAND_MODES.join(', ')}, got ${value}`);
      opts.faultFreeBand = value;
    } else if (args[i] === '--containment-scale' && hasValue(args, i + 1)) {
      // Refused on an unknown word, on the rule every mode in this parser follows: a dispatch that asked to
      // compare delays and silently compared band widths would publish the control's cells under the arm's name.
      const value = args[++i]!;
      if (!isContainmentScale(value))
        throw new Error(
          `--containment-scale must be one of ${CONTAINMENT_SCALES.join(', ')}, got ${value}`,
        );
      opts.containmentScale = value;
    } else if (args[i] === '--containment-source-screen' && hasValue(args, i + 1)) {
      // Refused on an unknown word, on the rule every mode in this parser follows: a dispatch that asked for the
      // screen and silently ran the control would publish the control's cells under the arm's name.
      const value = args[++i]!;
      if (!isSourceScreen(value))
        throw new Error(
          `--containment-source-screen must be one of ${SOURCE_SCREENS.join(', ')}, got ${value}`,
        );
      opts.containmentSourceScreen = value;
    } else if (args[i] === '--fault-free-selection' && hasValue(args, i + 1)) {
      // Fails rather than falls back, on the rule the FSE'26 half records: a run that asked for `dominant`
      // and silently read `rarest` would publish one aggregation's numbers under the other's name.
      const value = args[++i]!;
      if (!isFaultFreeSelection(value))
        throw new Error(
          `--fault-free-selection must be one of ${FAULT_FREE_SELECTIONS.join(', ')}, got ${value}`,
        );
      opts.faultFreeSelection = value;
    } else if (args[i] === '--self-time-weight' && hasValue(args, i + 1))
      opts.selfTimeWeight = parseWeight(args[++i]!, DEFAULT_SELF_TIME_WEIGHT);
    else if (args[i] === '--self-time-scope' && hasValue(args, i + 1)) {
      // Refused rather than defaulted on an unknown word, on the same rule as every other mode this parser
      // reads: the scope decides what the weight MULTIPLIES, so a typo that fell back would publish the refused
      // arm under the repair's name.
      const value = args[++i]!;
      if (!isSelfTimeScope(value))
        throw new Error(
          `--self-time-scope must be one of ${Object.keys(SELF_TIME_SCOPES).join(', ')}, got ${value}`,
        );
      opts.selfTimeScope = value;
    } else if (args[i] === '--emission-weight' && hasValue(args, i + 1))
      opts.emissionWeight = parseWeight(args[++i]!, DEFAULT_EMISSION_WEIGHT);
    else if (args[i] === '--latency-magnitude-weight' && hasValue(args, i + 1))
      opts.latencyMagnitudeWeight = parseWeight(args[++i]!, DEFAULT_LATENCY_MAGNITUDE_WEIGHT);
    else if (args[i] === '--self-anomaly-weight' && hasValue(args, i + 1))
      opts.selfAnomalyWeight = parseWeight(args[++i]!, DEFAULT_SELF_ANOMALY_WEIGHT);
    else if (args[i] === '--victim-weight' && hasValue(args, i + 1))
      opts.victimWeight = parseWeight(args[++i]!, DEFAULT_VICTIM_WEIGHT);
    else if (args[i] === '--dual-family-weight' && hasValue(args, i + 1))
      opts.dualFamilyWeight = parseWeight(args[++i]!, DEFAULT_DUAL_FAMILY_WEIGHT);
    // A SHARE, so it takes the unit-interval parser rather than the weight parser: 1.5 is not a member
    // share and a negative one is not a gate.
    else if (args[i] === '--dual-family-gate' && hasValue(args, i + 1))
      opts.dualFamilyGate = parseUnitInterval(args[++i]!, DEFAULT_DUAL_FAMILY_GATE);
    else if (args[i] === '--dual-family-gate-mode' && hasValue(args, i + 1)) {
      // The union's own guard, not a hand-written pair — the `--prism-pooling` rule. An unusable value falls
      // back to the SHIPPED mode: a typo must reproduce a published configuration rather than invent one.
      const mode = args[++i]!;
      opts.dualFamilyGateMode = isDualFamilyGateMode(mode) ? mode : DEFAULT_DUAL_FAMILY_GATE_MODE;
    }
    // `parseWeight` for the price (non-negative, and a negative one would REWARD the services the history has never
    // seen, which is the opposite of the statement) and the same parser for the gate, whose domain is a margin
    // rather than a share: a score gap is not bounded above across terms.
    else if (args[i] === '--label-prior-weight' && hasValue(args, i + 1))
      opts.labelPriorWeight = parseWeight(args[++i]!, DEFAULT_LABEL_PRIOR_WEIGHT);
    else if (args[i] === '--label-prior-margin-gate' && hasValue(args, i + 1))
      opts.labelPriorMarginGate = parseWeight(args[++i]!, DEFAULT_LABEL_PRIOR_MARGIN_GATE);
    // A vocabulary rather than a number, so an unusable word falls back to the SHIPPED jurisdiction on the rule
    // `--dual-family-gate-mode` records: a typo must reproduce a published configuration rather than invent one,
    // and the two words differ by exactly the cases the head decides.
    else if (args[i] === '--label-prior-jurisdiction' && hasValue(args, i + 1)) {
      const word = args[++i]!;
      opts.labelPriorJurisdiction = isLabelPriorJurisdiction(word)
        ? word
        : DEFAULT_LABEL_PRIOR_JURISDICTION;
    }
    // The head pin's release policy — the fourth word of the same configuration: a typo falls back to the SHIPPED
    // policy on the same rule as the two vocabulary flags above (a misspelling must reproduce a published
    // configuration rather than invent one), and the two words differ by which cases move position 1.
    else if (args[i] === '--label-prior-head-pin' && hasValue(args, i + 1)) {
      const word = args[++i]!;
      opts.labelPriorHeadPin = isLabelPriorHeadPin(word) ? word : DEFAULT_LABEL_PRIOR_HEAD_PIN;
    }
    // ── The three the artifact NAMED before any command line could set them ──
    //
    // All three are declared in `CliOptions`, defaulted from the engine's own constants, forwarded to the
    // engine's constructor and printed on every artifact's configuration line — and none of them had a
    // branch here, so the line asserted a configuration no invocation could state. The golden half of the
    // kill criterion is read from that line, which is why this is a defect and not an omission: a candidate
    // that moves the largest weight in the ranking had an undecidable other half, exactly as the `logWeight`
    // dispatch input records about the REJECTED temporal candidate.
    //
    // Each mirrors the FSE'26 runner's arm for the same flag, SPELLING INCLUDED, so one value means one
    // thing in both workflows — the rule the `no_rank_normalization` input states for its own pole.
    else if (args[i] === '--lat-weight' && hasValue(args, i + 1))
      // Falls back to the SHIPPED weight, not to 0: `--lat-weight 0` is a MEASURED configuration (the
      // latency term switched off), so a typo must reproduce the published one rather than run that
      // experiment under the published configuration's name.
      opts.latWeight = parseWeight(args[++i]!, DEFAULT_LAT_WEIGHT);
    else if (args[i] === '--lat-min-rise' && hasValue(args, i + 1)) {
      // The floor is the ONE weight-like value whose domain is not `parseWeight`'s: below 1 it suppresses
      // nothing, so accepting `0` would report a configuration the operator believes changed something.
      const rise = Number(args[++i]!);
      opts.latMinRise = Number.isFinite(rise) && rise >= 1 ? rise : DEFAULT_LAT_MIN_RISE;
    } else if (args[i] === '--failed-edge-weight' && hasValue(args, i + 1))
      // `parseWeight` and the SHIPPED fallback, like every weight above: `--failed-edge-weight 0` is a measured
      // configuration (the term switched off is what the published cells ran), so a typo must reproduce the
      // published one rather than run that experiment under its name.
      opts.failedEdgeWeight = parseWeight(args[++i]!, DEFAULT_FAILED_EDGE_WEIGHT);
    else if (args[i] === '--failed-edge-gate-mode' && hasValue(args, i + 1)) {
      // The union's own guard, not a hand-written pair — the `--dual-family-gate-mode` rule. An unusable value
      // falls back to the SHIPPED bar: a typo must reproduce the measured configuration rather than invent one.
      const mode = args[++i]!;
      opts.failedEdgeGateMode = isFailedEdgeGateMode(mode) ? mode : DEFAULT_FAILED_EDGE_GATE_MODE;
    } else if (args[i] === '--failed-edge-gate-share' && hasValue(args, i + 1))
      // A SHARE, so it takes the unit-interval parser: 1.5 is not a share of a champion and a negative one is
      // not a bar.
      opts.failedEdgeGateShare = parseUnitInterval(args[++i]!, DEFAULT_FAILED_EDGE_GATE_SHARE);
    else if (args[i] === '--failed-edge-credit' && hasValue(args, i + 1)) {
      // The vocabulary's own guard, like the gate mode above: an unusable value falls back to the SHIPPED credit,
      // because a typo must reproduce the measured configuration rather than invent a half-applied one.
      const credit = args[++i]!;
      opts.failedEdgeCredit = isFailedEdgeCredit(credit) ? credit : DEFAULT_FAILED_EDGE_CREDIT;
    } else if (args[i] === '--failed-edge-mutual-rule' && hasValue(args, i + 1)) {
      // The vocabulary's own guard again: an unusable value falls back to the SHIPPED rule, never to a
      // half-applied one.
      const mutual = args[++i]!;
      opts.failedEdgeMutualRule = isFailedEdgeMutualRule(mutual)
        ? mutual
        : DEFAULT_FAILED_EDGE_MUTUAL_RULE;
    } else if (args[i] === '--failed-edge-override-rule' && hasValue(args, i + 1)) {
      // The same guard, one rule further: an unusable value falls back to the SHIPPED rule rather than to a
      // half-applied one.
      const override = args[++i]!;
      opts.failedEdgeOverrideRule = isFailedEdgeOverrideRule(override)
        ? override
        : DEFAULT_FAILED_EDGE_OVERRIDE_RULE;
    } else if (args[i] === '--pool-penalty' && hasValue(args, i + 1))
      // Through `parseWeight` rather than an inline parse, for the empty-value reason: `--pool-penalty 0`
      // is the ablation, so a blank flag must select the shipped 0.0679 rather than it.
      opts.poolMetricPenaltyWeight = parseWeight(args[++i]!, DEFAULT_POOL_METRIC_PENALTY_WEIGHT);
    // ── The corpus axis, which is not an engine option at all ──
    else if (args[i] === '--latency-view' && hasValue(args, i + 1)) {
      // `edgeLatency` is the input `latWeight` multiplies, and WHICH of the three views supplies it is a
      // property of the CORPUS rather than of the ranking — `rcaeval-corpus.ts`'s own words. It is offered
      // here because the floor and the corpus are an INTERACTION: neither axis moves a published cell on its
      // own, and only their cross product moves one at all, so an instrument that can vary one of the two
      // cannot measure the effect either of them has. The published cells' view stays the default, so a
      // bare dispatch reproduces them.
      //
      // The whole union, by the union's own guard rather than a hand-written pair — the repair
      // `--prism-pooling` carries, applied to the third two-and-three-member vocabulary on this surface. An
      // unusable value falls back to the SHIPPED view, like every other mode flag here: a typo must
      // reproduce a published corpus rather than invent one.
      const view = args[++i]!;
      opts.latencyView = isLatencySource(view) ? view : DEFAULT_LATENCY_SOURCE;
    } else if (args[i] === '--collision-weight' && hasValue(args, i + 1))
      opts.collisionWeight = parseWeight(args[++i]!, DEFAULT_COLLISION_WEIGHT);
    else if (args[i] === '--topo-weight' && hasValue(args, i + 1))
      opts.topoWeight = parseWeight(args[++i]!, DEFAULT_TOPO_WEIGHT);
    else if (args[i] === '--topo-discount' && hasValue(args, i + 1))
      opts.topoDiscount = parseUnitInterval(args[++i]!, DEFAULT_TOPO_DISCOUNT);
    else if (args[i] === '--topo-discount-scope' && hasValue(args, i + 1)) {
      // Falls back to the SHIPPED scope on an unusable value, on the rule every mode flag here follows: a
      // typo must reproduce a published corpus rather than invent one.
      const scope = args[++i]!;
      opts.topoDiscountScope = isTopoDiscountScope(scope) ? scope : DEFAULT_TOPO_DISCOUNT_SCOPE;
    } else if (args[i] === '--topo-discount-gate' && hasValue(args, i + 1))
      opts.topoDiscountGate = parseUnitInterval(args[++i]!, DEFAULT_TOPO_DISCOUNT_GATE);
    else if (args[i] === '--topo-closure' && hasValue(args, i + 1)) {
      // Falls back to the SHIPPED closure on an unusable value, on the rule the scope above follows: an
      // unnameable closure must reproduce a published corpus rather than invent a third aggregation.
      const closure = args[++i]!;
      opts.topoClosure = isTopoClosure(closure) ? closure : DEFAULT_TOPO_CLOSURE;
    } else if (args[i] === '--topo-precedence' && hasValue(args, i + 1)) {
      // Falls back to the SHIPPED reading on an unusable value, on the rule the closure above follows: an
      // unnameable guard must reproduce a published corpus rather than invent a third ordering rule.
      const precedence = args[++i]!;
      opts.topoPrecedence = isTopoPrecedence(precedence) ? precedence : DEFAULT_TOPO_PRECEDENCE;
    } else if (args[i] === '--callee-resource-promotion' && hasValue(args, i + 1)) {
      // Falls back to the SHIPPED reading on an unusable value, on the rule the precedence flag above follows.
      const promotion = args[++i]!;
      opts.calleeResourcePromotion = isCalleeResourcePromotion(promotion)
        ? promotion
        : DEFAULT_CALLEE_RESOURCE_PROMOTION;
    } else if (args[i] === '--edge-explained' && hasValue(args, i + 1)) {
      // Falls back to the SHIPPED reading on an unusable value, on the rule the three flags above follow —
      // and the shipped reading here is `null`, because the axis is an absence rather than a value. A
      // threshold of zero or less would admit edges that got FASTER, which is the opposite of the statement.
      // The shared reader, so this half and the FSE'26 half cannot disagree about what `2:inbound` means.
      opts.topoEdgeRise = parseTopoEdgeRise(args[++i]!) ?? DEFAULT_TOPO_EDGE_RISE;
    } else if (args[i] === '--pool-admission' && hasValue(args, i + 1)) {
      // Falls back to the SHIPPED admission on an unusable value, on the rule the scope and closure above
      // follow: a typo must reproduce a published corpus rather than widen the set a rank can index into.
      const admission = args[++i]!;
      opts.poolAdmission = isPoolAdmission(admission) ? admission : DEFAULT_POOL_ADMISSION;
    } else if (args[i] === '--log-weight' && hasValue(args, i + 1))
      // Falls back to the field's own default (1.0), NOT to 0: an inline
      // `parseFloat(x) || 0` read an empty flag as "the log signal off", which is a
      // configuration this runner never described and never recorded.
      opts.logWeight = parseWeight(args[++i]!, DEFAULT_LOG_WEIGHT);
    else if (args[i] === '--restart-weight' && hasValue(args, i + 1))
      // Same rule as `--log-weight`: an unusable value falls back to the SHIPPED weight (1.0) rather than
      // silently switching the term off.
      opts.restartWeight = parseWeight(args[++i]!, DEFAULT_RESTART_WEIGHT);
    else if (args[i] === '--trace-weight' && hasValue(args, i + 1))
      opts.traceWeight = parseWeight(args[++i]!, DEFAULT_TRACE_WEIGHT);
    else if (args[i] === '--prism-weight' && hasValue(args, i + 1))
      opts.prismWeight = parseWeight(args[++i]!, DEFAULT_PRISM_WEIGHT);
    else if (args[i] === '--prism-pooling' && hasValue(args, i + 1)) {
      // The whole vocabulary, by the union's own guard — the `--log-signal-mode` repair applied to the
      // other two-member vocabulary on this surface rather than a second hand-written pair. A test asserts
      // the accepted set is the union rather than a subset of it, because a subset is exactly what this
      // flag would have been given: only one of the two poolings was ever reachable from the engine.
      //
      // An unusable VALUE falls back to the SHIPPED pooling, like every other mode flag here: a typo must
      // reproduce a published configuration rather than invent one. The value is inert while
      // `prismWeight` is 0.
      const pooling = args[++i]!;
      opts.prismPooling = isPrismPooling(pooling) ? pooling : DEFAULT_PRISM_POOLING;
    } else if (args[i] === '--log-signal-mode' && hasValue(args, i + 1)) {
      const raw = args[++i]!;
      // The whole union, by the union's own guard. A hand-written pair lived here, and here is
      // where `all` was thrown away: it is the mode that admits every ERROR/FATAL line, which is
      // the only way a golden run can be asked for the `NetworkPartition`/`errLines` cell.
      //
      // An unusable VALUE still falls back to the published default, which is a different decision
      // from a second statement of the flag and is tested as one. What is refused is the pair that
      // CONTRADICTS: two statements whose modes differ cannot both be honoured, and honouring the
      // later one silently is how a command line that pins its own mode ends up measured at another.
      // Two statements of the SAME mode are one request written twice and stay accepted.
      const mode = isLogSignalMode(raw) ? raw : DEFAULT_LOG_SIGNAL_MODE;
      if (statedLogSignalMode !== undefined && statedLogSignalMode.mode !== mode) {
        throw new Error(
          `--log-signal-mode is stated twice with different values: '${statedLogSignalMode.raw}' ` +
            `and '${raw}'. This runner cannot honour both, so it refuses rather than take the last ` +
            'one — a command line that names a mode twice is a contradiction, not a precedence.',
        );
      }
      statedLogSignalMode = { raw, mode };
      opts.logSignalMode = mode;
    } else if (args[i] === '--log-normalisation' && hasValue(args, i + 1)) {
      // The scale the log signal is measured on. An unusable VALUE falls back to the SHIPPED scale by the same
      // rule `--log-signal-mode` above applies — a typo must reproduce a published configuration rather than
      // invent one — and a second statement is not refused here because the two scales do not contradict each
      // other the way two modes do: the last one wins, which is the ordinary rule for a valued flag.
      const scale = args[++i]!;
      opts.logNormalisation = isLogNormalisation(scale) ? scale : DEFAULT_LOG_NORMALISATION;
    } else if (args[i] === '--collapse-discount' && hasValue(args, i + 1)) {
      const d = parseFloat(args[++i]!);
      opts.collapseDiscount = Number.isFinite(d) ? Math.min(1, Math.max(0, d)) : 0;
    } else if (args[i] === '--rise-ceiling' && hasValue(args, i + 1)) {
      const ceiling = parseFloat(args[++i]!);
      opts.metricRiseCeiling = Number.isFinite(ceiling) && ceiling > 0 ? ceiling : 0;
    } else if (args[i] === '--drop-deviation-mode' && hasValue(args, i + 1)) {
      // Through the guard that owns the union, so a value the engine cannot name is REFUSED rather than
      // silently becoming the shipped mode — the defect `logSignalMode` carried for two iterations.
      const raw = args[++i]!;
      if (isDropDeviationMode(raw)) opts.dropDeviationMode = raw;
      else throw new Error(`--drop-deviation-mode expects bounded|log, got '${raw}'`);
    } else if (args[i] === '--baseline-anchor' && hasValue(args, i + 1)) {
      // Through the guard that owns the union, for the reason the line above states: a value the engine
      // cannot name is refused rather than becoming the shipped window under a dispatch that asked for
      // something else.
      const raw = args[++i]!;
      if (isBaselineAnchor(raw)) opts.baselineAnchor = raw;
      else throw new Error(`--baseline-anchor expects whole-file|pre-injection, got '${raw}'`);
    } else if (args[i] === '--rank-normalization') {
      opts.rankNormalization = true;
    } else if (args[i] === '--no-rank-normalization') {
      opts.rankNormalization = false;
    } else if (args[i] === '--anomaly-normalize-threshold' && hasValue(args, i + 1)) {
      // Through `parseNodeCount`, whose docblock carries why `0` is kept and a fraction is refused. The
      // fallback is the shipped count, so a malformed dispatch reproduces a published population rather
      // than inventing one — and `0` is the widest setting this flag has, not an absent value.
      opts.anomalyNormalizeNodeThreshold = parseNodeCount(
        args[++i]!,
        ANOMALY_NORMALIZE_NODE_THRESHOLD,
      );
    } else if (args[i] === '--suppress-idle-transients') {
      opts.suppressIdleTransients = true;
    } else if (args[i] === '--no-suppress-idle-transients') {
      opts.suppressIdleTransients = false;
    } else if (args[i] === '--transient-guard-test' && hasValue(args, i + 1)) {
      const v = args[++i]!;
      // The union's own guard rather than a hand-written pair: a value this flag cannot honour has to fail the
      // dispatch that named it, because a silent fallback to `endpoint` would publish the shipped cells under a
      // configuration the artifact claims was `level-window`.
      if (!isTransientGuardTest(v)) {
        throw new Error(
          `--transient-guard-test takes ${Object.keys(TRANSIENT_GUARD_TESTS).join(', ')}, got '${v}'`,
        );
      }
      opts.transientGuardTest = v;
    } else if (args[i] === '--no-suppress-demand-metrics') opts.suppressDemandMetrics = false;
    else if (args[i] === '--suppress-demand-metrics') opts.suppressDemandMetrics = true;
    else if (args[i] === '--anomaly-trend-weight' && hasValue(args, i + 1))
      opts.anomalyTrendWeight = parseWeight(args[++i]!, DEFAULT_ANOMALY_TREND_WEIGHT);
    else if (args[i] === '--anomaly-burst-weight' && hasValue(args, i + 1))
      opts.anomalyBurstWeight = parseWeight(args[++i]!, DEFAULT_ANOMALY_BURST_WEIGHT);
    else if (args[i] === '--anomaly-cv-weight' && hasValue(args, i + 1))
      opts.anomalyCvWeight = parseWeight(args[++i]!, DEFAULT_ANOMALY_CV_WEIGHT);
    else if (args[i] === '--anomaly-breadth-weight' && hasValue(args, i + 1))
      opts.anomalyBreadthWeight = parseWeight(args[++i]!, DEFAULT_ANOMALY_BREADTH_WEIGHT);
    else if (args[i] === '--anomaly-breadth-gate' && hasValue(args, i + 1))
      opts.anomalyBreadthGate = parseUnitInterval(args[++i]!, DEFAULT_ANOMALY_BREADTH_GATE);
    else if (args[i] === '--suppress-near-zero-baseline-rise') {
      opts.suppressNearZeroBaselineRise = true;
    } else if (args[i] === '--no-suppress-near-zero-baseline-rise') {
      opts.suppressNearZeroBaselineRise = false;
    } else if (args[i] === '--suppress-zero-baseline-latency') {
      opts.suppressZeroBaselineLatency = true;
    } else if (args[i] === '--no-suppress-zero-baseline-latency') {
      opts.suppressZeroBaselineLatency = false;
    } else if (args[i] === '--cap-trend-bonus-at-deviation') {
      opts.capTrendBonusAtDeviation = true;
    } else if (args[i] === '--no-cap-trend-bonus-at-deviation') {
      opts.capTrendBonusAtDeviation = false;
    } else if (args[i] === '--trace-skips-leader') {
      opts.traceSkipsLeader = true;
    } else if (args[i] === '--no-trace-skips-leader') {
      opts.traceSkipsLeader = false;
    } else if (args[i] === '--fusion-ceiling' && hasValue(args, i + 1)) {
      opts.fusionCeiling = args[++i]!;
    } else if (args[i] === '--routing-probe' && hasValue(args, i + 1)) {
      opts.routingProbe = args[++i]!;
    } else if (args[i] === '--diagnose-dump' && hasValue(args, i + 1)) {
      opts.diagnoseDump = args[++i]!;
    } else if (args[i] === '--terms-dump' && hasValue(args, i + 1)) {
      opts.termsOut = args[++i]!;
    } else if (args[i] === '--containment-pairs' && hasValue(args, i + 1)) {
      opts.containmentPairs = args[++i]!;
    } else if (args[i] === '--loss-census' && hasValue(args, i + 1)) {
      opts.lossCensus = args[++i]!;
    } else if (args[i] === '--diagnose-decimals' && hasValue(args, i + 1)) {
      // Strict, falling back to the SHIPPED precision, for the same reason `--onset-shape` does: a
      // typo must reproduce a published artifact rather than invent one — and here it must also not
      // crash the run, which is what an out-of-domain digit count would do inside `toFixed`.
      opts.diagnoseDecimals = parseFieldDecimals(args[++i]!, SERVICE_FIELD_DECIMALS);
    } else {
      throw new Error(
        `unrecognised argument ${args[i]!} — either this runner does not accept it, ` +
          'or the flag before it is missing its value',
      );
    }
  }
  return opts;
}
