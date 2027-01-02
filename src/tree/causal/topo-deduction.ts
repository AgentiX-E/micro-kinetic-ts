/**
 * The topological deduction: what a node's CALLEES explain about its own anomaly.
 *
 * ## The operator
 *
 *     explained(v) = ⊕ over callees c with weight(v→c) > 0 of weight(v→c) × anomaly(c)
 *     charged(v)   = min(anomaly(v), explained(v)) >= gate × anomaly(v)
 *                    ? rho × min(anomaly(v), explained(v))
 *                    : 0
 *     anomaly′(v)  = anomaly(v) − charged(v)
 *
 * `⊕` is {@link TopoClosure}: a MAXIMUM when a caller's request takes one branch of its fan-out, and a SUM
 * when it fans out and waits for every branch. It ships as the maximum, which is what every published
 * population was measured under; `micro-kinetic-ts-docs/topo-closure.md` is the ablation.
 *
 * A node that calls nothing anomalous keeps all of its anomaly; a node whose anomaly is entirely
 * accounted for by what it calls loses `rho` of it and no more; and a node whose anomaly is only
 * PARTLY accounted for is left alone entirely, which is what `gate` decides and what §"The gate"
 * below is about.
 *
 * The `min` is inside the `rho`, not outside, and that placement is the operator: it makes the relative
 * effect `rho × min(1, explained/anomaly)`, **bounded by `rho` on every population**, while at `rho = 1`
 * it is exactly the plain subtraction `max(0, anomaly − explained)` — the influx balance this operator
 * is a relaxation of. Clamping the result instead (`max(0, a − rho·e)`) bounds nothing: for `rho·e ≥ a`
 * it removes the node's WHOLE anomaly, which is the regime that zeroed TrainTicket's cells.
 *
 * ## Why this is an EXTENSIVE operator, and why that is the whole story
 *
 * `explained` is a SUM-shaped quantity: it adds a callee's anomaly into a caller's, weighted by the
 * fraction of the caller's traffic that reaches that callee. An operator built out of it is therefore
 * defined on quantities that ADD — deviations — and it is not defined on quantities that only ORDER.
 *
 * That distinction is not academic here, because the engine's own graph builder rescales the anomaly
 * before any of this runs: `buildTopologyFaultGraph` step 1b rank-normalises it on every graph with at
 * least `anomalyNormalizeNodeThreshold` nodes, so on TrainTicket (63–69 nodes) a score is `k/(n−1)` and
 * on OnlineBoutique (12–14 nodes) it is a raw deviation of order 1–3.
 *
 * **The population law, which is the defect this module's signature exists to prevent.** On a rank
 * surface, a node at rank `k` has `a = k/(n−1)` while its callee sits at `a_c ≈ 1`, so the relative
 * effect of the deduction is
 *
 *     rho × explained / a = rho × w × (n−1) / k
 *
 * — **linear in the population**. At `rho = 0.5`, `w = 0.5` and the top rank that is 15.5× the node's
 * own anomaly, i.e. the node is zeroed; the identical weight on OnlineBoutique's deviation is a 25%
 * nudge. Same weight, same topology, same physics, a verdict that differs by the number of services in
 * the fleet. Iteration 157 measured exactly that: RE1:TrainTicket 83.2% → 77.6% and RE2:TrainTicket
 * 83.3% → 81.1% while RE1:OnlineBoutique gained, and the fault families that lost (DELAY 64.0% → 56.0%,
 * LOSS 52.0% → 32.0%) are the ones whose anomalies sit highest on the rank surface.
 *
 * ## So the function takes the space as an argument
 *
 * `anomalies` is required to be in DEVIATION space — `FaultPropagationGraph.rawAnomalyScores`, not
 * `anomalyScores` — and the result is in that same space. The caller maps it back with
 * {@link applyAnomalyNormalization}, using the graph's own `anomalyNormalization`. On a graph the
 * builder never normalised (OnlineBoutique, SockShop) this is the identity, which is why the published
 * numbers on those cells are unchanged by construction rather than by luck.
 *
 * ## The two refusals that produced the form
 *
 * The first form was a ratio, `anomaly × (1 − rho·(1 − topoSource))`, and it was refused because it
 * applies a callee's correction to the node's WHOLE anomaly: on RE3/SockShop it deducted a
 * callee-origin's own `cpu` by its caller's response anomaly, losing cases at every weight (RE1
 * 83.47% → 68.53% at `rho = 0.25`). The second form is this subtraction, and it is the one that lost
 * TrainTicket for a reason unrelated to the correction's direction — the space it ran in. Restricting
 * the deduction to {@link isResponseChannel} channels (the only ones a call boundary transmits) is
 * orthogonal to both and is carried by {@link TopoDiscountScope}.
 *
 * ## The gate, which is the one thing that document named and did not measure
 *
 * `micro-kinetic-ts-docs/topo-discount-scope.md` §6 leaves exactly two arms unrun, and names this one:
 *
 * > …or to gate the deduction on `explained / anomaly >= θ`, so a node that a callee explains only
 * > slightly is not moved at all.
 *
 * The measurement that motivates it is the shape of the nine cells at `rho = 1`, in deviation space,
 * against a control that reproduces the shipped run case for case (`micro-kinetic-ts-docs/anomaly-space.md` §6):
 * five cells gain eight cases and three cells lose four, for `631 → 635`. A weight cannot separate
 * those two groups — raising it gains and loses in the same direction, because the operator charges
 * every caller whose callee moves at all. What separates them is a property of the NODE rather than of
 * the configuration: a symptom's anomaly is *mostly* its callees' (that is what containment means),
 * while a source's callee accounts for a *fraction* of it, because the source's own reading is the
 * fault. `gate` is that fraction, and at `rho = 1` it turns the operator from "deduct a share" into
 * "deduct everything, but only from a node that is mostly explained" — the influx balance of §"The
 * operator" with a support condition instead of a linearisation.
 *
 * **`gate = 0` is not a small default, it is the operator without the gate**, because
 * `min(a, e) >= 0` holds for every node. That is the same standard `topoDiscount = 0` is held to: a
 * default that had to be defended against the published cells would be a change, and this one is
 * inert by construction — no branch that can be reached, no float that can round.
 *
 * ## The share, which is what the gate reads and what the artifact could not say
 *
 * The gate's question is a ratio, so the operator returns the ratio beside the result
 * ({@link TopoDeductionResult}): `share(v) = min(a, e) / a`, capped at 1, for every node the scope let it
 * consider and whose anomaly is positive. It is a property of the NODE, not of the configuration — the same
 * share comes back at every gate — because the gate decides *whether* to charge and the share says *how
 * much* was explained. Reporting it is what turns "run a grid and see which cells move" into "read why this
 * case moved", and it is the only quantity that can be read on a case the deduction REMOVED from the
 * candidate pool, since such a node has no post-deduction score to report at all.
 *
 * ## The channel, which is a NAME, and the edge, which is a MEASUREMENT
 *
 * Every form above decides admission by `isResponseChannel` — a vocabulary test on a metric label. It is
 * the right test where the telemetry names responses, and it is unavailable where it does not: FSE'26's 87
 * metric names are all `container.*` or `k8s.*`, so the predicate is false for every node of every case and
 * the operator returns its input unchanged. {@link TopoEdgeRise} is the reading that survives that corpus —
 * an out-edge whose span duration multiplied is a response that degraded, observed rather than named — and
 * it relaxes both sides of admission because one measurement answers both questions.
 *
 * @module causal/topo-deduction
 */

import type { AnomalyNormalization, CallEdge, ServiceId } from '../../core/index.js';
import { invariant, invariantFinite, invariantRange } from '../../core/index.js';

import type { TopoDiscountScope } from './topology-fault-graph.js';
import {
  isResponseChannel,
  minMaxNormalizeScores,
  rankNormalizeScores,
} from './topology-fault-graph.js';

/**
 * The three inputs the deduction reads, named as a structural type so a test can build one without a
 * whole `FaultPropagationGraph`.
 */
export interface TopoDeductionInput {
  /** Anomalies in DEVIATION space — a quantity that adds. */
  readonly anomalies: ReadonlyMap<ServiceId, number>;
  /** The call graph's edges; `propagationWeights` is aligned with this array. */
  readonly edges: readonly CallEdge[];
  /** Per-edge propagation weights, indexed as `edges`. */
  readonly propagationWeights: Float64Array;
  /**
   * Per-node dominant metric, read only for its LABEL: which channel a node is anomalous on decides
   * whether a call boundary can transmit it at all.
   */
  readonly dominantMetrics?: ReadonlyMap<ServiceId, { readonly label: string }>;
  /**
   * Per-node ONSET index — when the node's dominant metric first left its pre-change baseline.
   *
   * Read only under {@link TopoPrecedence} `onset`, and absent on a graph that measured none: an absent map
   * leaves the operator exactly as it ships, because a guard that acted on a missing measurement would report
   * a corpus gap as a measured ordering. The graph's own sentinel for "never left the baseline" is
   * `Number.MAX_SAFE_INTEGER`, and it is read as an ABSENCE rather than as the latest possible onset — see
   * {@link TopoPrecedence}.
   */
  readonly onsets?: ReadonlyMap<ServiceId, number>;
  /**
   * Per-EDGE observed latency rise, raw, indexed exactly as `edges` — how much the caller of each
   * edge waited for that callee, `NaN` where the case measured nothing for it.
   *
   * A property of the CASE rather than of the run, which is why it lives here and not beside the
   * threshold that reads it: absent means the corpus cannot answer the question (every RCAEval case
   * records no span durations), and a run cannot supply a measurement it was not given.
   */
  readonly edgeLatencyRises?: Float64Array;
  /**
   * Nodes whose OWN event-family channel emerged across the injection boundary: quiet before injection and
   * active after it (see `TopologyFaultGraphResult.errorEmergence`).
   *
   * Read by the error-emergence guard: a caller that emitted new errors may only be charged by a callee that
   * also emitted errors. An error the callee never produced cannot have crossed the call boundary, so the
   * callee's latency deviation explains none of the caller's own error evidence. Absent means the case cannot
   * place the boundary (or the graph carries no event-family channel), and the operator is then exactly as it
   * ships — the guard acts on a measured ordering, not on a missing measurement.
   */
  readonly errorEmergence?: ReadonlySet<ServiceId>;
  /**
   * Per-service, per-channel LEVEL rises: `serviceId → metric label → post median / pre median`.
   *
   * Read only under {@link TopoPrecedence} `channel`, and absent on a graph that measured none: an absent
   * map leaves the operator exactly as it ships, because a guard that withheld a charge on a missing
   * measurement would report a corpus gap as a channel mismatch. See `channel-rises.ts` for the statistic
   * and its refusals.
   */
  readonly channelRises?: ReadonlyMap<ServiceId, ReadonlyMap<string, number>>;
}

/**
 * How a caller's explanation is AGGREGATED over its callees.
 *
 * ## Why this is a choice rather than a constant
 *
 * The operator has defined `explained` as a maximum since iteration 158, with the reason written beside it:
 * "the caller's traffic splits across its callees, so the fractions do not compose into a total". That
 * sentence describes a caller whose request takes ONE branch — the traffic splits, so at most one callee is
 * on the path of any given request, and the worst of them is the explanation.
 *
 * It is false for a caller whose request fans OUT and waits for every branch. Such a caller's anomaly is the
 * INFLUX from all of its callees at once: `sum`. The two shapes coexist in one fleet (a checkout service fans
 * out; a frontend route takes one branch), and which one a node is cannot be read from the graph, so the
 * aggregation is held as a named choice and measured rather than assumed.
 *
 * `max` is the shipped value and every published number on the golden nine cells was read under it. `sum` is
 * the ablation `micro-kinetic-ts-docs/topo-closure.md` measures, and the reason it is admissible at all is {@link
 * TopoDeductionResult}: the explanation stays capped at the whole inside `min(a, e)`, and the gate still
 * decides WHETHER a node is charged, so the two closures are one operator with two readings rather than two
 * operators.
 */
export type TopoClosure = 'max' | 'sum';

/** The reachable values of {@link TopoClosure}, as a lookup so a parser cannot invent a third. */
export const TOPO_CLOSURES: Readonly<Record<TopoClosure, true>> = { max: true, sum: true };

/**
 * The shipped {@link TopoClosure}.
 *
 * `max` rather than `sum` because that is what the published populations were measured under, and a default
 * that changed underneath them would make every artifact in `docs/` describe a configuration nobody ran.
 */
export const DEFAULT_TOPO_CLOSURE: TopoClosure = 'max';

/**
 * Whether a string names a {@link TopoClosure}.
 *
 * @param value - The string to test.
 * @returns True when it is one of {@link TOPO_CLOSURES}'s keys.
 */
export function isTopoClosure(value: string): value is TopoClosure {
  return Object.prototype.hasOwnProperty.call(TOPO_CLOSURES, value);
}

/**
 * Whether a call boundary may carry a movement BACKWARDS in time.
 *
 * ## What the operator assumes, and what it never checked
 *
 *     explained(v) = ⊕ over callees c with weight(v→c) > 0 of weight(v→c) × anomaly(c)
 *
 * is an INFLUX balance, and an influx has a direction in time as well as in the graph. A callee that started
 * moving AFTER its caller cannot be why the caller moved, and until this axis existed the operator read only
 * magnitudes: the call graph said which edges exist, and nothing said which way the movement travelled.
 *
 * ## The population it is for, counted rather than argued
 *
 * On battery `41188083576`, twelve of the corpus's ninety-four misses are cases whose truth is a node of the
 * graph and is absent from the ranking. **Six of the twelve carry a pre-deduction anomaly of 0.73 to 1.87** —
 * a node that had moved, deleted by an operator that found a louder callee one hop away. TopoEvo
 * (`arXiv:2605.15611`) reports **3.44 pp** on root-cause localisation from adjudicating exactly this with two
 * tests, temporal precedence and path consistency, and this is the first of them.
 *
 * ## Why the three values are these three
 *
 * - `off` is the identity and the ablation: the onsets and the channel rises are not read at all, so a run
 *   under it is the pre-542 charge by construction rather than by the guard happening to abstain on it.
 * - `onset` withholds an edge from the explanation when the callee's onset is **strictly later** than the
 *   caller's. Two abstentions are part of the definition rather than of the implementation: a TIE is not an
 *   order (two services in one sampling bucket cannot be told apart, so the charge stands), and a MISSING
 *   onset is not lateness (the graph's `MAX_SAFE_INTEGER` sentinel marks a metric that never left its
 *   baseline, and a gap in the telemetry may not withhold a charge).
 *
 * The form is therefore monotone in a way that bounds any arm run with it: every withheld edge removes one term
 * from a maximum (or a sum), so `discounted` under `onset` is never BELOW `discounted` under `off` on any node
 * of any graph. The guard can only give anomaly back — which makes the cost population of an arm exactly the
 * cases where a charge was withheld, and no case where the operator never acted at all.
 *
 * ## `channel` — the same question asked of a LEVEL instead of a clock
 *
 * `onset` asks which way the movement travelled in TIME. `channel` asks it of the data's own amplitude: an
 * influx that a call boundary carried must show up on the callee's own channel at least as strongly as on
 * the caller's, on the SAME channel. `micro-kinetic-ts-docs/closed-axes-register.md` §415 measured that the operator's charge
 * compares one service's tail with another's body — on all six of the corpus's charged truths the caller
 * rose on one channel and the callee on another — and named the repair: withhold an edge unless the callee
 * rose on the channel where the caller rose.
 *
 * The rule, stated on the level rises {@link TopoDeductionInput.channelRises} hands over:
 *
 *   peak(v)   = the largest rise of `v` over the channels BOTH it and its callee report
 *   carry(v→c) ⇐ rise(c, channel of peak(v)) ≥ peak(v)
 *
 * The three abstentions are the same shape the `onset` arm keeps: an absent table, a channel only one side
 * reports, and a caller that rose on no shared channel (`peak ≤ 1`) are ABSENCES, and an absent measurement
 * keeps the shipped charge rather than withholding on a fact the case never measured. The literal is a
 * comparison of two ratios, so no constant is chosen — `1` is the identity "the callee rose at least as
 * much as the caller on the channel the caller rose most on".
 *
 * `channel` is the shipped reading since iteration 542: the arm moved the nine cells 709 -> 711 with no cell
 * falling by more than one and RE3 held at 90/90, and the register carries its price and its two predicted
 * losses (`re1ss_payment_loss_1`, `re2ss_user_loss_2`).
 */
export type TopoPrecedence = 'off' | 'onset' | 'channel';

/** The reachable values of {@link TopoPrecedence}, as a lookup so a parser cannot invent a fourth. */
export const TOPO_PRECEDENCES: Readonly<Record<TopoPrecedence, true>> = {
  off: true,
  onset: true,
  channel: true,
};

/**
 * The shipped {@link TopoPrecedence}.
 *
 * `channel`, enrolled by iteration 542 (nine cells 709 -> 711, RE3 90/90): a call boundary may carry a
 * movement only where the callee rose at least as strongly on the caller's loudest shared channel.
 */
export const DEFAULT_TOPO_PRECEDENCE: TopoPrecedence = 'channel';

/**
 * Whether a string names a {@link TopoPrecedence}.
 *
 * @param value - The string to test.
 * @returns True when it is one of {@link TOPO_PRECEDENCES}'s keys.
 */
export function isTopoPrecedence(value: string): value is TopoPrecedence {
  return Object.prototype.hasOwnProperty.call(TOPO_PRECEDENCES, value);
}

/**
 * The smallest observed out-edge rise at which an edge may stand in for a response channel — or
 * `null`, which is the shipped reading and reads no edge at all.
 *
 * ## The gap this closes, and why it is an ADMISSION rule rather than a weight
 *
 * {@link TopoDiscountScope}'s `external` asks whether a node's dominant channel is a response
 * channel, because a response is the only thing a call boundary transmits. On a corpus measured
 * through `container.*` and `k8s.*` counters that predicate is false for every node of every case:
 * the operator returns its input unchanged and every one of its four knobs (weight, gate, scope,
 * closure) is a description of a quantity with no referent. Four refusals on two corpora turned out
 * to have one cause — the channel does not exist in that telemetry.
 *
 * The channel itself does exist in the TRACE. `traceEdgeLatency` records, per edge, the mean span
 * duration before and after the injection, measured by the caller; an edge whose duration
 * multiplied is a response that degraded, observed directly. So the admission question becomes
 * answerable without the metric vocabulary:
 *
 *     explainsThrough(v → c) ⇐ isResponseChannel(dominant(c))  OR  rise(v → c) ≥ θ
 *     deductibleOn(v)        ⇐ isResponseChannel(dominant(v))  OR  max out-rise(v) ≥ θ
 *
 * ## Why BOTH sides, when the arm was first written with one
 *
 * The two sides are two questions — see the `external` scope's own note — but here they are
 * answered by ONE measurement, and that is not a coincidence: `rise(v → c) ≥ θ` says the caller
 * waited on that callee, which is at the same time evidence that the callee's deviation is
 * transmissible (the callee side) and that the caller's own reading contains someone else's work
 * (the caller side). Relaxing only the callee side would leave `deductibleOn` false for every node
 * of a `container.*` corpus and the operator inert again — a predicate that cannot fire is not an
 * arm, it is a spelling. The asymmetry `external` encodes is about CHANNELS; on the edge reading
 * the channel has been replaced by a measurement, and the measurement has one direction.
 *
 * ## Why the caller side reads a MAXIMUM and the callee side reads the EDGE
 *
 * They ask different questions of the same array. The callee side asks "did THIS call degrade",
 * and a maximum over the caller's out-edges would admit callee `c` on a rise measured on
 * `v → c'`. The caller side asks "is this node's reading somebody else's work", and one degraded
 * response is enough for that; the identity of the callee is not part of the question.
 *
 * ## Why it is a predicate and not a weight
 *
 * {@link TopoClosure}'s population law says what a new additive term costs: a ratio applied to a
 * rank surface reads `rho·w·(n−1)/k`, linear in the fleet's size. A predicate reads no units — it
 * decides WHETHER an existing charge may be applied, which `gate` already shows can be changed
 * without changing the space.
 *
 * ## The shipped value, and what it is held to
 *
 * `null` means the predicate is not consulted, so both sides reduce to the channel test they had:
 * `isResponseChannel` on the callee for `external`, and the scope's own matrix otherwise. That is
 * the same standard `topoDiscountGate = 0` is held to — inert by construction, no branch that can
 * be reached on a shipped run, and a corpus that carries no per-edge measurement
 * ({@link TopoDeductionInput.edgeLatencyRises} absent, which is every RCAEval case) cannot reach it
 * either.
 */
export interface TopoEdgeRise {
  /** The smallest admitted rise, in units of `against`. */
  readonly threshold: number;
  /**
   * What the threshold is measured AGAINST.
   *
   * - `absolute` divides by 1 and is the first form this axis was measured in: an edge is admitted when its
   *   rise reaches `threshold`. On FSE'26 it is **refused** (`micro-kinetic-ts-docs/closed-axes-register.md` §317): the corpus's
   *   ambient rise varies by two orders of magnitude between cases, so a constant that admits the 199× edge
   *   that IS the fault also admits the 3.9× edge that is the network multiplying everything. Measured over
   *   the 37 cases the absolute arm moved, the charged node's out-rise was ~200× where the charge was right and
   *   ~4× where it was wrong.
   * - `inbound` divides by the CALLER's own inbound rise — the largest rise measured on the edges `u → v`.
   *   The statement it encodes is the queueing split rather than a magnitude: a caller whose own response
   *   slowed has its OWN work in the reading, so a dependent's degradation cannot account for it; a caller
   *   whose response did not slow while its waiting did is a victim. On the same 37 cases the ratio separates
   *   them — the correct charges median 3.69, the wrong ones 1.19, and 14 of the 19 wrong ones have no inbound
   *   measurement at all, i.e. nothing was ever seen waiting on them.
   *
   *   `inbound` requires that measurement to EXIST: a node with no inbound edge has not been shown to be
   *   anything, and an absent divisor is not a divisor of one.
   */
  readonly against: 'absolute' | 'inbound';
}

/** The reachable values of {@link TopoEdgeRise.against}. */
export const TOPO_EDGE_RISE_AGAINST: Readonly<Record<TopoEdgeRise['against'], true>> = {
  absolute: true,
  inbound: true,
};

/** Whether a string names a {@link TopoEdgeRise.against}. */
export function isTopoEdgeRiseAgainst(value: string): value is TopoEdgeRise['against'] {
  return Object.prototype.hasOwnProperty.call(TOPO_EDGE_RISE_AGAINST, value);
}

/**
 * Parse a dispatch's spelling of {@link TopoEdgeRise} — `2` or `2:inbound` — or answer `null`.
 *
 * ## Why this lives with the type rather than in the two parsers that call it
 *
 * The two benchmark CLIs each parse their own flags, and both need this axis: an arm has to be held at the same
 * configuration on both halves of one suite, and a second implementation of the spelling would be free to
 * disagree with the first about what `2:inbound` means — the defect this repository's census exists to find,
 * one level below the flag table. The vocabulary belongs to the type, so the reader of the vocabulary lives
 * beside it and the parsers keep only their own fallback rule.
 *
 * `null` answers "not a usable value", which both callers turn into the shipped reading. A threshold of zero or
 * less is unusable on the same ground the invariant refuses it: it would admit edges that got FASTER.
 *
 * @param value - The argument text, as a dispatch or a shell would carry it.
 * @returns The parsed axis, or `null` when the text names neither a positive threshold nor a known divisor.
 */
export function parseTopoEdgeRise(value: string): TopoEdgeRise | null {
  const [thresholdText, against, ...rest] = value.split(':');
  if (thresholdText === undefined || rest.length > 0) return null;
  const threshold = Number(thresholdText);
  if (!Number.isFinite(threshold) || threshold <= 0) return null;
  if (against === undefined) return { threshold, against: 'absolute' };
  if (!isTopoEdgeRiseAgainst(against)) return null;
  return { threshold, against };
}

/**
 * Render {@link TopoEdgeRise} the way {@link parseTopoEdgeRise} reads it, so a configuration line can be handed
 * back to a dispatch unchanged.
 *
 * The `absolute` suffix is OMITTED rather than printed: it is the axis's first form, every artifact that carries
 * one was taken with it, and a line that grew a suffix would break the round trip it is supposed to have.
 *
 * @param edgeRise - The axis, or `null` for the shipped reading.
 * @returns The dispatch spelling; empty when the axis is absent.
 */
export function formatTopoEdgeRise(edgeRise: TopoEdgeRise | null): string {
  if (edgeRise === null) return '';
  return edgeRise.against === 'absolute'
    ? String(edgeRise.threshold)
    : `${edgeRise.threshold}:${edgeRise.against}`;
}

/**
 * The shipped {@link TopoEdgeRise}: no edge rise, so the channel predicate decides alone.
 *
 * Kept as a named constant rather than as a literal in the option table because the census that
 * reads {@link DEFAULT_TREE_PRUNER_OPTIONS} requires every default to be declared by name — a
 * literal and a constant are two answers to one question, and only a census over both sites can
 * see them disagree.
 */
export const DEFAULT_TOPO_EDGE_RISE: TopoEdgeRise | null = null;

/** Fold one callee's contribution into a caller's explanation by taking the largest. @internal */
function keepLargest(into: Map<ServiceId, number>, from: ServiceId, value: number): void {
  const current = into.get(from);
  into.set(from, current === undefined ? value : Math.max(current, value));
}

/** Fold one callee's contribution into a caller's explanation by adding it. @internal */
function accumulate(into: Map<ServiceId, number>, from: ServiceId, value: number): void {
  into.set(from, (into.get(from) ?? 0) + value);
}

/**
 * What the operator decided, per node — the deduction's result AND the quantity its gate reads.
 *
 * ## Why the share travels with the result rather than being recoverable from it
 *
 * `discounted` is a single number per node, and a reader holding only it cannot say whether the node was
 * left alone because nothing explained it, because the scope excluded it, because the gate refused it, or
 * because `rho` was 0. Those are four different facts about four different objects — a corpus, a
 * configuration, a threshold, a weight — and an artifact that records only the post-deduction anomaly files
 * all four as the same reading. Iteration 195 hit exactly that wall: the one cell the gate could not repair
 * needed the pre-deduction anomaly of a single case, and no artifact carried it, so the next arm had to be
 * chosen by running a grid and watching cells move instead of by reading a mechanism.
 *
 * `share` is therefore the operator's own answer to its own gate's question, in the space the operator works
 * in: `min(a, e) / a`, capped at 1, for every node the scope let it consider and whose anomaly is positive.
 *
 * ## The two absences, which are not a zero
 *
 * A node the scope never considered has NO entry: `external` scope declining to explain a `cpu` reading is a
 * fact about the configuration, and a 0 would report it as a fact about the corpus ("its callees explained
 * nothing"). A node with no anomaly has no entry either, because a fraction of nothing is not a quantity.
 * Both absences are therefore reportable as absences, which is what lets a consumer distinguish a threshold
 * that refused a measured share from a subject the operator never looked at.
 */
export interface TopoDeductionResult {
  /** The anomaly map the ranking should read, in the same space as the input. */
  readonly discounted: ReadonlyMap<ServiceId, number>;
  /** `min(anomaly, explained) / anomaly` for every node the operator considered with `anomaly > 0`. */
  readonly share: ReadonlyMap<ServiceId, number>;
  /**
   * Which callee supplied the LARGEST single contribution to each node's explanation, and how large it was.
   *
   * ## Why the identity is part of the result and not a diagnostic
   *
   * A share of 1 says a node was charged in full. It does not say BY WHOM, and on the two populations this
   * operator has to be right about, that difference is the whole question: a caller charged by the service that
   * was actually injected is a symptom being demoted (the operator working), while a caller charged by a node
   * that merely reads louder is a source being deleted (the operator working on a quantity that has no common
   * unit across nodes — each `anomaly` is measured in its own series' dispersion, so `min(a_v, e_v)` compares
   * two numbers that are only commensurable if the two series' noise scales are).
   *
   * `share` cannot separate those two, because both read 1. The identity of the explainer can, and so can its
   * own LEVEL rise — a ratio, which is unitless and therefore comparable across nodes — and that is the pair the
   * instrument exists to put side by side. The cost of carrying it is nothing: the fold that computes the
   * maximum already visits the contribution the answer is about.
   *
   * Under `closure = 'sum'` this is the largest SINGLE contributor, not the total; the total is
   * `min(anomaly, explained)` and is recoverable from {@link share} and the input anomaly. Reporting the argmax
   * under both closures rather than only under `max` is deliberate: a diagnostic that is absent in one
   * configuration is a diagnostic whose absence a reader cannot tell from "nothing explained this node".
   */
  readonly explainer: ReadonlyMap<ServiceId, TopoExplainer>;
}

/** One callee's contribution to its caller's explanation — see {@link TopoDeductionResult.explainer}. */
export interface TopoExplainer {
  /** The callee that supplied the largest `weight(caller→callee) × anomaly(callee)`. */
  readonly via: ServiceId;
  /** That contribution, in the same deviation space as the input and the result. */
  readonly contribution: number;
}

/**
 * What the deduction measured, and the threshold this run judged it against.
 *
 * The two travel together because a share without its gate cannot be read: 0.62 is "charged" at a gate of
 * 0.5 and "refused" at 0.75, so an artifact carrying only the value would need the run's configuration line
 * to interpret its own evidence — and a record that needs an outside document to be legible is the defect
 * `truthEvidence` exists to avoid for the self-anomaly term.
 */
export interface TopoDeductionAudit {
  /** The share, in DEVIATION space, as {@link deductExplainedAnomalies} computed it. */
  readonly share: ReadonlyMap<ServiceId, number>;
  /** The gate the share was compared with, so the record can be judged against the cut that produced it. */
  readonly gate: number;
}

/**
 * Deduct what a node's callees explain about its own anomaly.
 *
 * @param input - Anomalies in deviation space, the edges, and their weights.
 * @param rho - How much of the explained part to remove, in [0, 1].
 * @param scope - Which channels may explain and be explained through.
 * @param gate - The smallest share `min(a, e) / a` at which the operator runs on a node, in [0, 1].
 *   `0` charges every node a callee explains at all, which is the ungated operator and the shipped
 *   behaviour; a larger value leaves a mostly-unexplained node entirely alone. Required rather than
 *   defaulted, on the rule the engine's other shipped values follow: a parameter whose callers can
 *   omit it is a parameter that silently takes a value nobody declared.
 * @param closure - How a caller's explanation is aggregated over its callees — see {@link TopoClosure}.
 *   Required for the reason `gate` is: the two readings differ on exactly the nodes this operator's subject
 *   is about, so a caller that omitted it would be running an arm it did not name.
 * @param precedence - Whether a call boundary may carry a movement backwards in time — see
 *   {@link TopoPrecedence}. Required on the same rule as the three arguments above: it changes which edges the
 *   explanation is built from, and a caller that omitted it would be running a configuration nobody declared.
 * @param edgeRise - The smallest observed out-edge rise at which an edge may stand in for a response channel,
 *   or `null` for the shipped reading that consults no edge — see {@link TopoEdgeRise}. Required on the same
 *   rule as the four above, and here the omission would be particularly quiet: the operator would run its
 *   channel predicate on a corpus where that predicate has no true instance, and report a deduction that never
 *   fired as a deduction that found nothing to explain.
 * @returns The discounted map, the share it was discounted by, and the callee that supplied the largest
 *   contribution to each node's explanation — all three in the SAME space as `input.anomalies`; the input is
 *   untouched.
 * @throws RangeError if `rho` or `gate` is outside [0, 1] or not finite, if `edgeRise` is neither `null` nor a
 *   positive finite number, if the weight vector is not aligned with the edges, or if `closure` or
 *   `precedence` is not a reachable value.
 */
export function deductExplainedAnomalies(
  input: TopoDeductionInput,
  rho: number,
  scope: TopoDiscountScope,
  gate: number,
  closure: TopoClosure,
  precedence: TopoPrecedence,
  edgeRise: TopoEdgeRise | null,
): TopoDeductionResult {
  // `invariantFinite` first: `invariantRange` cannot see NaN — `NaN < 0` and `NaN > 1` are both false,
  // so a NaN weight would pass a range check and poison every anomaly downstream.
  invariantFinite(rho, 'topoDiscount');
  invariantRange(rho, 0, 1, 'topoDiscount');
  // The gate is checked the same way and for the same reason, and the failure it prevents is the
  // quieter of the two: a NaN gate makes `min(a, e) >= NaN` false on EVERY node, so the deduction
  // switches itself off while the configuration line reports it on.
  invariantFinite(gate, 'topoDiscountGate');
  invariantRange(gate, 0, 1, 'topoDiscountGate');
  // The closure is checked for the reason the two numbers above are: the type is a union, and this function
  // is public. A string from a config file would otherwise fall through to whichever branch happened to be
  // `else` — and the artifact's `signals:` line would then report a closure the run did not use.
  invariant(
    isTopoClosure(closure),
    `topoClosure must be one of ${Object.keys(TOPO_CLOSURES).join('|')}, got '${closure}'`,
  );
  // The precedence is checked for the reason the closure is, one step further: an unknown value would fall
  // through to the branch that happened to be `else`, and the artifact's `signals:` line would report a guard
  // the run did not use — while the operator silently ran the shipped arm.
  invariant(
    isTopoPrecedence(precedence),
    `topoPrecedence must be one of ${Object.keys(TOPO_PRECEDENCES).join('|')}, got '${precedence}'`,
  );
  // The weight vector is aligned with the edge array by construction upstream, and this function is
  // public: a caller that hands over a shorter vector would otherwise read `undefined` and produce a
  // NaN anomaly, which no ranking can see. The check is the contract, stated where the contract is.
  invariant(
    input.propagationWeights.length === input.edges.length,
    `propagationWeights must match edges length (${input.propagationWeights.length} vs ${input.edges.length})`,
  );
  // The edge rises are aligned by the same argument, and the failure they would otherwise hide is
  // quieter than the weights': a short array reads `undefined` at the tail, which the admission test
  // turns into "this edge did not rise" — an arm that silently stops admitting halfway through a graph
  // and reports the same number as a corpus with no measurements.
  invariant(
    input.edgeLatencyRises === undefined || input.edgeLatencyRises.length === input.edges.length,
    `edgeLatencyRises must match edges length (${String(input.edgeLatencyRises?.length)} vs ${input.edges.length})`,
  );
  // The threshold is checked for the reason the gate is, one level down: `NaN` would make every
  // comparison false — the arm would report itself ON while admitting nothing — and a non-positive
  // value would admit every edge the dump mentions, including the ones that got FASTER, which is the
  // opposite of the physical statement. `null` is the shipped reading and bypasses both checks.
  invariant(
    edgeRise === null ||
      (Number.isFinite(edgeRise.threshold) &&
        edgeRise.threshold > 0 &&
        isTopoEdgeRiseAgainst(edgeRise.against)),
    `topoEdgeRise must be null or { threshold: a positive finite number, against: one of ` +
      `${Object.keys(TOPO_EDGE_RISE_AGAINST).join('|')} }, got '${JSON.stringify(edgeRise)}'`,
  );

  // ── The channel scope: TWO questions, and only one of them is about a call boundary ──────────────
  //
  // Until iteration 166 both sides were decided by one predicate, on the argument that "does this channel
  // cross a call boundary" is one question. It is two, and the physical statement holds for one of them:
  //
  //   - the CALLEE side asks whether this node's deviation may be an explanation its callers inherit. The
  //     answer cannot depend on the callee's channel: a callee saturated on `cpu` injects DELAY into its
  //     caller, and that is queueing rather than modelling. Restricting this side — which is what `external`
  //     does — makes a `cpu` fault at `carts` invisible to the `error` rise it produces at `front-end`, and
  //     that refusal is measured: `re3ss_carts_f1_1` is one of five cases the middle arm recovers.
  //   - the CALLER side asks whether this node's deviation may be explained AWAY. The answer does depend on
  //     the caller's channel, because an internal reading (`cpu`, `mem`, `diskio`) is the component's own
  //     work. No callee produces a caller's CPU, and charging it is what cost `all` four cases on the same
  //     cell (`micro-kinetic-ts-docs/topo-discount-scope.md` §7 records both arms against the same control).
  //
  // So `all` frees both sides, `external` restricts both, and `caller` keeps the conjunct that is physical and
  // drops the one that is not. The names are the matrix, and the fence in
  // `__tests__/causal/topo-discount-scope.test.ts` pins which scope appears in which predicate.
  const isResponseChannelOf = (nodeId: ServiceId): boolean => {
    const dominant = input.dominantMetrics?.get(nodeId);
    return dominant !== undefined && isResponseChannel(dominant.label);
  };
  // ── The EDGE reading: one measurement, both sides, one direction ───────────────────────────────
  //
  // The two channel predicates below were the whole of the admission question while the only evidence
  // available was a metric family. On a corpus whose metrics are all `container.*`/`k8s.*` they are
  // false everywhere, and the operator is then a description of a quantity with no referent rather
  // than a misconfigured one — four knobs refused on two corpora, one cause.
  //
  // `edgeLatencyRises[i]` is that missing evidence, read in the direction nothing else reads it: how
  // long the caller of edge `i` waited for that callee. The reading is the same statement the channel
  // predicate encodes — a caller's response contains its callee's — measured instead of named, so it
  // answers BOTH sides of the question at once. That is why the arm relaxes both and why relaxing
  // only the callee side would have been inert on exactly the corpus it was built for.
  //
  // `NaN` is the "not measured" answer throughout: an edge the dump does not mention cannot satisfy a
  // threshold, and `NaN >= θ` is false for every θ. Converted to a local rather than tested at each
  // use, so the three reads below cannot disagree about what an absent measurement means.
  const riseOf = (index: number): number => {
    const value = input.edgeLatencyRises?.[index];
    return value !== undefined && Number.isFinite(value) ? value : Number.NaN;
  };
  // The caller side's statistic: this node's largest out-edge rise, i.e. the worst it waited. Built
  // only when the arm is on, so a shipped run does no work for a predicate it never consults — the
  // same zero-cost rule `topoDiscountGate = 0` is held to. It is a MAXIMUM rather than a per-edge test
  // because the question is "is this node's reading partly somebody else's work", which one degraded
  // response settles and whose identity is not part of it.
  const maxOutRise = new Map<ServiceId, number>();
  // The inbound twin, built by the same walk and read only by the `inbound` divisor — one pass over one array,
  // so the two sides of a node cannot be read from two differently-filtered populations.
  const maxInRise = new Map<ServiceId, number>();
  if (edgeRise !== null) {
    for (let i = 0; i < input.edges.length; i++) {
      const rise = riseOf(i);
      if (Number.isNaN(rise)) continue;
      keepLargest(maxOutRise, input.edges[i]!.from, rise);
      keepLargest(maxInRise, input.edges[i]!.to, rise);
    }
  }
  /**
   * Whether a rise on an edge LEAVING `nodeId` clears the threshold, against the axis this run named.
   *
   * `absolute` divides by one, which is the first form of this axis; `inbound` divides by the caller's own
   * inbound rise, which is the queueing split: a caller whose own response slowed has its own work in the
   * reading and a dependent's degradation cannot account for it. The second form exists because the first was
   * measured and refused (`micro-kinetic-ts-docs/closed-axes-register.md` §317): on FSE'26 the ambient rise differs by two
   * orders of magnitude between cases, so one constant admits both the edge that IS the fault and the one the
   * network multiplied along with everything else.
   *
   * An absent inbound measurement returns FALSE rather than dividing by one. A node nothing was seen waiting
   * on has not been shown to be a victim, and reading the absence as a unit baseline would charge it on the
   * strength of a measurement the corpus does not contain — which is what 14 of the 19 wrong charges in the
   * absolute arm's census were.
   */
  const admitted = (nodeId: ServiceId, rise: number): boolean => {
    if (edgeRise === null) return false;
    const against = edgeRise.against === 'inbound' ? maxInRise.get(nodeId) : 1;
    if (against === undefined) return false;
    return rise >= edgeRise.threshold * against;
  };
  /**
   * Whether this node was SEEN waiting on a callee whose response multiplied.
   *
   * One predicate, both sides of the operator: the caller side reads it as "this node's own reading is partly
   * somebody else's work", and the callee side reads the same array one edge at a time. `undefined` is not a
   * measurement — an absent array and an absent entry both mean the case cannot answer, and a caller whose
   * worst out-edge is unknown has not been seen waiting.
   */
  const waitedOn = (nodeId: ServiceId): boolean => {
    const out = maxOutRise.get(nodeId);
    return out !== undefined && admitted(nodeId, out);
  };
  // The EDGE, not the node: "did THIS call degrade" cannot be answered by a maximum over the caller's other
  // calls, which is the one thing that separates this side from `waitedOn` one level down.
  const explainsThrough = (edge: CallEdge, index: number): boolean => {
    if (scope === 'external') {
      return isResponseChannelOf(edge.to) || admitted(edge.from, riseOf(index));
    }
    return true;
  };
  const deductibleOn = (nodeId: ServiceId): boolean => {
    if (scope === 'all') return true;
    return isResponseChannelOf(nodeId) || waitedOn(nodeId);
  };
  // ── The boundary's THIRD question: which way the movement travelled ────────────────────────────
  //
  // The two predicates above ask whether a channel crosses a call boundary. This one asks whether the
  // boundary could have carried this particular movement at all, and its answer is a property of the PAIR
  // rather than of either node: influx that started after the caller moved is not influx.
  //
  // The two abstentions are the definition and not an implementation detail. A TIE keeps the shipped charge
  // because two services in one sampling bucket cannot be told apart, and withholding on "did not move first"
  // would act on the absence of an order rather than on an order. A MISSING onset keeps it for the same
  // reason one level down: the graph writes `Number.MAX_SAFE_INTEGER` where a metric never left its baseline,
  // and read as a number that sentinel is the LATEST possible onset — which would let a gap in the telemetry
  // withhold a charge the corpus never measured a reason for.
  const onsetOf = (nodeId: ServiceId): number | undefined => {
    const onset = input.onsets?.get(nodeId);
    return onset === undefined || onset === Number.MAX_SAFE_INTEGER ? undefined : onset;
  };
  // ── The boundary's FIFTH question: did the callee rise where the caller rose? ────────────────────
  //
  // `onset` compares WHEN the two nodes moved; this compares HOW FAR, on the channel the caller moved
  // most. The rule and its three abstentions are stated on {@link TopoPrecedence}'s `channel` value. Two
  // properties are load-bearing here: it can only WITHHOLD (a refused edge removes one term from the fold,
  // so the charge can only shrink), and every absence keeps the shipped charge — a missing table, a
  // channel only one side reports, and a caller that rose on no shared channel are not evidence of a
  // mismatch.
  const channelConsistent = (caller: ServiceId, callee: ServiceId): boolean => {
    const callerRises = input.channelRises?.get(caller);
    const calleeRises = input.channelRises?.get(callee);
    if (callerRises === undefined || calleeRises === undefined) return true;
    let peakChannel: string | undefined;
    let peakRise = Number.NEGATIVE_INFINITY;
    for (const [channel, rise] of callerRises) {
      if (!calleeRises.has(channel)) continue;
      if (rise > peakRise) {
        peakChannel = channel;
        peakRise = rise;
      }
    }
    if (peakChannel === undefined || !(peakRise > 1)) return true;
    return calleeRises.get(peakChannel)! >= peakRise;
  };
  const canCarry = (caller: ServiceId, callee: ServiceId): boolean => {
    // ── The boundary's FOURTH question: did the callee emit the evidence at all? ─────────────────────
    //
    // A caller whose own event-family channel EMERGED across the injection boundary — quiet before,
    // active after — carries direct evidence that it failed AFTER the fault. That evidence can be
    // explained across a call boundary only by a callee that emitted errors too: an error the callee
    // never produced cannot be the callee's error, and a callee silent on the event channel explains
    // none of the caller's own error evidence. Absent map means the case cannot place the boundary (or
    // the graph carries no event channel), and the operator then runs exactly as it ships — the guard
    // acts on a measured ordering, never on a missing measurement. Checked BEFORE the precedence so it
    // does not depend on onsets being present: emergence is its own measured boundary crossing.
    const emerged = input.errorEmergence;
    if (emerged !== undefined && emerged.has(caller) && !emerged.has(callee)) return false;
    if (precedence === 'off') return true;
    if (precedence === 'channel') return channelConsistent(caller, callee);
    const callerOnset = onsetOf(caller);
    const calleeOnset = onsetOf(callee);
    if (callerOnset === undefined || calleeOnset === undefined) return true;
    // `<=` rather than `<`: a callee that moved in the SAME bucket as its caller has not been shown to be
    // later, and the charge stands. An order is what licenses withholding, and a tie is not one.
    return calleeOnset <= callerOnset;
  };

  // The aggregation over callees, chosen once here rather than branched per edge: a `max` and a `sum` over the
  // same single term are the same number, which is why the closure is invisible on a tree and decisive on a
  // fan-out (`micro-kinetic-ts-docs/topo-closure.md` measures the second).
  const fold = closure === 'max' ? keepLargest : accumulate;

  // The largest single term, kept BESIDE the fold rather than derived from it: under `sum` the total is a sum of
  // contributions and its largest term is not recoverable from the total, so a consumer that wanted the identity
  // would have to re-walk the edges — a second answer to a question this loop has already answered
  // ({@link TopoDeductionResult.explainer}).
  const explainer = new Map<ServiceId, TopoExplainer>();
  /** Keep the largest contribution seen so far; a TIE keeps the earlier edge, so the report is deterministic. */
  const recordExplainer = (from: ServiceId, via: ServiceId, contribution: number): void => {
    const current = explainer.get(from);
    if (current === undefined || contribution > current.contribution) {
      explainer.set(from, { via, contribution });
    }
  };

  const explained = new Map<ServiceId, number>();
  for (let i = 0; i < input.edges.length; i++) {
    const edge = input.edges[i]!;
    if (!explainsThrough(edge, i)) continue;
    const weight = input.propagationWeights[i]!;
    if (!(weight > 0)) continue;
    // A callee CAN be an edge endpoint and carry no anomaly at all — a node with no telemetry explains
    // nothing — so this default is reachable and stays.
    const calleeAnomaly = input.anomalies.get(edge.to) ?? 0;
    if (!(calleeAnomaly > 0)) continue;
    if (!canCarry(edge.from, edge.to)) continue;
    const contribution = weight * calleeAnomaly;
    fold(explained, edge.from, contribution);
    recordExplainer(edge.from, edge.to, contribution);
  }

  const discounted = new Map<ServiceId, number>();
  // The share the gate reads, recorded as it is computed rather than re-derived by a consumer: `capped`
  // already holds the capped explanation, and a second division outside this loop would be a second answer
  // to the same question — the shape this repository's analyzer exists to find.
  const share = new Map<ServiceId, number>();
  for (const [nodeId, anomaly] of input.anomalies) {
    if (!deductibleOn(nodeId)) {
      discounted.set(nodeId, anomaly);
      continue;
    }
    // A PART CANNOT EXCEED THE WHOLE. When the linearisation says a callee explains more than its
    // caller's entire anomaly, the linearisation has broken down; the admissible reading is "entirely
    // explained", not "explained by six times as much". Capping the EXPLAINED quantity inside the
    // weight — rather than clamping the subtraction's result at zero — is what makes the relative effect
    // `rho × min(1, e/a)` bounded by `rho`, which an unclamped subtraction has only while the
    // subtrahend happens to stay small.
    const capped = Math.min(anomaly, explained.get(nodeId) ?? 0);
    // The gate reads the SAME capped quantity the charge does, so the two halves of one sentence cannot
    // disagree about how much was explained: with `e = 10` against `a = 2` the raw share is 5 and the
    // capped share is 1, and only the second is a share a gate inside [0, 1] can express. Written as a
    // comparison against `gate × anomaly` rather than as a ratio of the two because `anomaly`
    // is not guaranteed positive — a node with no anomaly must read `0` at every gate, and a division
    // would answer `NaN` there and silently switch the deduction off for it. A non-positive anomaly is
    // admitted unconditionally for the same reason: a share of a non-positive whole is not a quantity,
    // and the charge it would gate is `rho × min(a, e) ≤ 0`, which the branch below already absorbs.
    const chargeable = anomaly <= 0 || capped >= gate * anomaly ? rho * capped : 0;
    // Written as a branch rather than a clamp at zero so a fully explained node reads exactly `0` and
    // never `-0`, which the ranking's tie-break would see as a different value from a node whose anomaly
    // genuinely was zero. The clamp that matters is on the EXPLAINED side, above: with `chargeable ≤ rho·a`
    // the subtraction cannot go negative except by float error at `rho = 1`, which the branch absorbs.
    discounted.set(nodeId, chargeable >= anomaly ? 0 : anomaly - chargeable);
    // Recorded for every node the operator considered with something to explain, INCLUDING one the gate
    // refused: the gate's refusal is a decision about a share, and a record that only carried the share of
    // the nodes that were charged could not say whether a threshold was above or below a given node's value
    // — which is the one question the instrument exists to answer. A non-positive anomaly is skipped rather
    // than filed as 0, because a fraction of nothing is not a quantity and the 0 would read as a measurement.
    if (anomaly > 0) share.set(nodeId, capped / anomaly);
  }
  return { discounted, share, explainer };
}

/**
 * Map a deviation-space score map into the space a graph reports its anomalies in.
 *
 * This is the inverse direction of `buildTopologyFaultGraph` step 1b, and it is the same three cases
 * for a reason: an operator that took its input out of the reported space has to put its output back
 * into it, or the ranking reads a score in one unit and the rest of its terms in another.
 *
 * @param scores - Scores in deviation space.
 * @param mode - The graph's own `anomalyNormalization`.
 * @returns The scores as the graph would have reported them.
 */
export function applyAnomalyNormalization(
  scores: ReadonlyMap<ServiceId, number>,
  mode: AnomalyNormalization,
): Map<ServiceId, number> {
  switch (mode) {
    case 'rank':
      return rankNormalizeScores(scores);
    case 'minmax':
      return minMaxNormalizeScores(scores);
    case 'none':
      return new Map(scores);
  }
}
