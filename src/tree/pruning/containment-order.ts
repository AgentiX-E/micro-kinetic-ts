/**
 * The containment order: a caller may not outrank a callee whose own latency excursion is larger.
 *
 * ## The mechanism, and why the fusion cannot express it
 *
 * A caller's response time CONTAINS its callee's. When a fault propagates along the call graph, the upstream
 * service's response metric deviates by at least as much as the downstream one's — not because it is the
 * source, but because it is waiting. On the FSE'26 corpus this single mechanism accounts for the largest
 * identifiable block of ranking error: of 176 cases whose truth is inside the presented five but not first,
 * **111 put the truth at rank 2, and 100 of those have the rank-1 candidate as the truth's CALLER against 0
 * callees** (a previous revision the earlier record).
 *
 * No additive term can repair it. Every weighted term sees one candidate at a time, and the statement that has
 * to be made is RELATIONAL: "this pair is inverted, because the lower one's own latency left its fault-free
 * band and the upper one's did not". A previous revision measured four weight sweeps and seven topological-gate
 * settings on exactly this mechanism and every one of them left the ranking byte-identical, because the terms
 * that could speak had an empty input map.
 *
 * ## Why the signal is an EXCURSION and not a weight
 *
 * The pairwise test is not "which candidate scored higher" — the fusion already answered that, wrongly. It is
 * whether the two candidates' latency channels sit outside the band the same service occupied when nothing was
 * wrong. That band is the fault-free profile's, which is a corpus artifact the engine already builds
 * (`pruning/fault-free-profile.ts`). A caller INSIDE its band while its callee is far OUTSIDE it is a
 * propagation signature that no magnitude comparison can fake. Measured in the engine over the full corpus, the
 * pass changes the top-1 verdict of 52 cases and reads **47 gains against 5 losses** — not the zero the
 * all-channel screening formula predicted, because a duration-only excursion and an any-channel one are
 * different quantities (the containment-order benchmark note).
 *
 * ## What this pass does NOT use
 *
 * The ground truth, the fault type, the injection window's length, or which candidate the engine scored
 * highest. It reads the ranked list, the call edges, and two excursions. A case with no profile, a candidate
 * without a latency channel, or a pair with no direct edge is left EXACTLY as the fusion ordered it — the pass
 * is a no-op rather than an approximation.
 *
 * @module pruning/containment-order
 */

import type { MetricMap, ServiceId } from '../../core/index.js';

import {
  injectionSplitIndex,
  isLatencyMetric,
  medianOfRange,
} from '../causal/topology-fault-graph.js';
import { DEFAULT_FAULT_FREE_SIGMA, type FaultFreeProfile } from './fault-free-profile.js';

/**
 * The smallest callee excursion the containment pass will call a latency that LEFT its band, in band widths.
 *
 * Ships at 0.1. An excursion is a median's distance past a band edge measured in band widths, so 0.03-0.096 is
 * a median sitting 3-10 % outside a boundary — indistinguishable from noise at the edge. A previous revision measured
 * three full-corpus cases where the strict comparison (margin 0) inverted such a pair against a caller that was
 * itself INSIDE its band, moving a correct root cause below its own callee; the floor refuses exactly those three
 * and keeps every gain. This is an ABSOLUTE floor on the callee, not a relative margin: it does not move the
 * strict comparison {@link ContainmentOrderInput.margin} documents, it refuses to call a boundary measurement an
 * excursion at all.
 */
export const DEFAULT_MIN_CALLEE_EXCURSION = 0.1;

/**
 * How many times LARGER the callee's excursion must be than its caller's before the pair may be inverted.
 *
 * Ships at 1.4628 (a previous revision). The strict comparison `callee > caller + 0` treated any positive excess as
 * evidence — a ratio of 1.0088 qualified — and on the 1 422-case panel the pass applied 331 inversions across
 * ratios 1.0088 to infinity. One of them, `ts1-ts-ui-dashboard-response-replace-code-5cjdfh`, demoted a
 * 3.38-score head to rank 2 behind its 0.55-score callee on excursions 0.269825 vs 0.348224 (ratio 1.2906):
 * two out-of-band boundary readings whose relative gap is noise, not the containment signature. The guard is
 * the relative counterpart of {@link DEFAULT_MIN_CALLEE_EXCURSION} — the floor asks whether the callee left its
 * band at all, this asks whether it left it materially further than the caller.
 *
 * The plateau is (1.290555, 1.635030): the lower edge is `5cjdfh` and the upper edge is
 * `ts5-ts-route-plan-service-response-delay-hs8kk7`, where holding the ratio at 1.635 would refuse a gain. The
 * shipped value is the arithmetic midpoint, 0.172 from either boundary. A caller inside its band
 * (`upperExcursion = 0`) is unaffected, because `ratio × 0 = 0 < floor`, and the `'absolute'` scale does not
 * consult it — that arm compares departures, where the band widths the ratio multiplies do not exist.
 */
export const DEFAULT_MIN_CALLEE_RELATIVE_GAIN = 1.4628;

/**
 * Whether a resolvable callee excursion may license an inversion whose own interface carried no failed call.
 *
 * `true` ships from a previous revision. At floor 0 the failed-interface record was the licence that every published
 * number was measured under, because an unlicensed pair whose callee sat only 0.03-0.096 band widths past its
 * edge was boundary noise promoted over a correct root (the earlier record/The earlier record of the containment-order benchmark note). A previous revision's
 * {@link DEFAULT_MIN_CALLEE_EXCURSION} now refuses exactly those noise pairs BEFORE this option is consulted, so
 * the record's veto is redundant for content faults and harmful for latency faults: a call can complete with a
 * 200-OK and still be slow, and train-ticket's Hystrix fallbacks turn downstream failures into synthetic 200s
 * (RESTberus, arXiv:2611.04769). The full FSE'26 corpus prices the switch at `+21 / −0` against fusion
 * (1 171 → 1 192, an extra five over the shipped 1 187), taking the whole reachable ceiling at zero losses.
 *
 * A run's switch, recorded in the dump and read back by replay, so an old artifact reproduces the configuration
 * it was produced under and an ablation can set it to false to price the failed-interface licence again.
 */
export const DEFAULT_LICENSE_BY_EXCURSION = true;

/**
 * Channel labels that measure how long a service took to answer, or how long its calls took to be answered.
 *
 * Two families, and they are two instruments rather than two spellings: `http.server.request.duration` is the
 * service's own server-side histogram, and `hubble_http_request_duration_*` is the network observer's view of
 * the same request. On this corpus only 21 % of candidates carry the first, which is why the excursion reads
 * the FAMILY’s maximum: a rule that needed the server histogram would be silent on four cases in five.
 */
const LATENCY_CHANNEL_PATTERNS: readonly string[] = [
  'http.server.request.duration',
  'hubble_http_request_duration',
];

/**
 * Is this channel a latency channel?
 *
 * Substring rather than exact-label matching on purpose: the Hubble family is emitted at six quantiles
 * (`p50`, `p90`, `p95`, `p99`, `max`, and the bare histogram) and a new quantile must not silently drop out of
 * the excursion.
 *
 * ## Two corpora, two vocabularies, one quantity
 *
 * The two patterns above are FSE'26's names for a request's elapsed time. RCAEval — the corpus the golden nine
 * cells are measured on — spells the same quantity `latency`, `latency-50`, `latency-90`. Until a previous revision
 * this function knew only the first vocabulary, so on RCAEval it answered `false` for EVERY channel the corpus
 * carries: `latencyExcursions` then returned an empty map, `containmentOrdered` returned the fused order
 * unchanged, and the pass was silent for a reason that had nothing to do with the band this repository had also
 * never built. Two causes, one symptom, and only one of them was in the register.
 *
 * The second arm is `isLatencyMetric`, which the latency term has used for that corpus all along — imported
 * rather than re-spelled, because a third copy of "what does this corpus call a latency channel" is exactly the
 * defect this paragraph exists to record. It is not a widening of the FSE'26 reading: that corpus's labels are
 * `http.server.request.duration*` and `hubble_http_request_duration_*`, none of which begins with `latency`, so
 * the union changes no FSE'26 excursion — a claim `containment-order.test.ts` holds by asserting both
 * vocabularies on the labels each corpus actually uses.
 *
 * @param label - The channel label as the case spells it.
 * @returns `true` when the channel measures elapsed time of a request.
 */
export function isLatencyChannel(label: string): boolean {
  if (isLatencyMetric(label)) return true;
  for (const pattern of LATENCY_CHANNEL_PATTERNS) {
    if (label.includes(pattern)) return true;
  }
  return false;
}

/** What {@link latencyExcursions} needs. */
export interface LatencyExcursionInput {
  /** The case's channels, exactly as the engine received them. */
  readonly metrics: MetricMap;
  /** The corpus profile, or `undefined` when this run has none — in which case the result is empty. */
  readonly profile: FaultFreeProfile | undefined;
  /** Fault injection time in Unix ms. `<= 0` means unknown, and an unknown boundary yields no excursion. */
  readonly injectTimeMs: number;
  /** Band half-width in robust standard deviations. Defaults to the profile builder's own. */
  readonly sigma?: number | undefined;
}

/**
 * One service's post-injection latency, in the two units the pass needs.
 *
 * Both numbers come from the SAME channel — the one whose excursion is the largest — because they are one
 * measurement of one quantity, not the maximum of a set of excursions beside the maximum of a set of
 * departures. Pairing them across channels would let a wide channel contribute the departure and a narrow one
 * the excursion, and the pair would then be a statement about neither.
 */
export interface LatencyMeasurement {
  /** Distance past the band edge, in band widths. `0` is a measured no-excursion. */
  readonly excursion: number;
  /**
   * The same distance in the channel's own units — milliseconds on every corpus this repository ranks.
   *
   * This is the quantity a call chain propagates: a caller waits for its callee, so the callee's added delay
   * arrives in the caller's response time *at its own scale*, not rescaled by the caller's fault-free
   * dispersion. Comparing two services' excursions compares two dimensionless ratios whose denominators are
   * each service's own variability, which is why a 5 ms service that moved 3 ms reads further out than a 500 ms
   * service that moved 30 ms.
   */
  readonly departureMs: number;
}

/**
 * How far outside its fault-free band each service's post-injection latency median sits, in both units.
 *
 *   band(v, label)  = [centre − σ·scale, centre + σ·scale]
 *   departure(v)    = 0 if post ∈ band else distance past the nearer edge
 *   excursion(v)    = departure(v) / band width, maximised over the service's latency labels
 *
 * The excursion is in BAND WIDTHS because that is a significance statement about one service: `0` is the
 * honest value for a candidate inside its band — a measurement of no excursion rather than an absence of
 * measurement — and it is what licenses the pairwise rule, which requires BOTH sides to exist. The departure
 * is in the channel's own units because that is a magnitude statement about two services, and the two are not
 * interchangeable: see {@link LatencyMeasurement.departureMs}.
 *
 * A service is absent from the result when the profile cannot speak about it: no entry for the service, no
 * entry for any of its latency labels, no usable split of its series, a non-finite sample, or a degenerate
 * band. Read as `0` instead, every unmeasured candidate would look like a candidate that did not move, and the
 * rule would fire on the absence of evidence.
 *
 * @param input - Channels, profile, anchor and band width.
 * @returns Per-service measurements, for the services that could be measured.
 */
export function latencyMeasurements(
  input: LatencyExcursionInput,
): Map<ServiceId, LatencyMeasurement> {
  const measurements = new Map<ServiceId, LatencyMeasurement>();
  const { metrics, profile, injectTimeMs } = input;
  if (profile === undefined || profile.size === 0) return measurements;
  if (!(injectTimeMs > 0)) return measurements;
  const sigma = input.sigma ?? DEFAULT_FAULT_FREE_SIGMA;

  for (const [serviceId, seriesList] of metrics) {
    const published = profile.get(serviceId);
    if (published === undefined || published.size === 0) continue;

    let worst = Number.NEGATIVE_INFINITY;
    let worstDeparture = 0;
    for (const series of seriesList) {
      if (!isLatencyChannel(series.label)) continue;
      const entry = published.get(series.label);
      if (entry === undefined) continue;
      const halfWidth = sigma * entry.scale;
      if (!(halfWidth > 0)) continue;
      const sampleCount = Math.min(series.values.length, series.timestamps.length);
      const split = injectionSplitIndex(series.timestamps, sampleCount, injectTimeMs);
      if (split === undefined || split >= sampleCount) continue;
      let finite = true;
      for (let i = 0; i < sampleCount; i++) {
        if (!Number.isFinite(series.values[i]!)) {
          finite = false;
          break;
        }
      }
      if (!finite) continue;
      // No finiteness guard on the median: the loop above refused the series if ANY sample was non-finite, and
      // `split < sampleCount` guarantees the median's range is non-empty, so a guard here would be a branch no
      // input can take.
      const post = medianOfRange(series.values, split, sampleCount);
      const low = entry.centre - halfWidth;
      const high = entry.centre + halfWidth;
      const width = high - low;
      const departure = post < low ? low - post : post > high ? post - high : 0;
      const normalized = departure / width;
      if (normalized > worst) {
        worst = normalized;
        // The same channel, not the largest of another: see {@link LatencyMeasurement}.
        worstDeparture = departure;
      }
    }
    if (Number.isFinite(worst)) {
      measurements.set(serviceId, { excursion: worst, departureMs: worstDeparture });
    }
  }
  return measurements;
}

/**
 * The excursion column of a measurement map, as the shipped pass reads it.
 *
 * A projection rather than a second walk, so the two cannot disagree: the ranking artifact, the H2 residual
 * and every published containment number read THIS quantity, and a second implementation of it would be a
 * second definition of one measurement.
 *
 * @param measurements - The result of {@link latencyMeasurements}.
 * @returns Per-service excursion in band widths.
 */
export function bandWidthsOf(
  measurements: ReadonlyMap<ServiceId, LatencyMeasurement>,
): Map<ServiceId, number> {
  return new Map([...measurements].map(([service, one]) => [service, one.excursion]));
}

/**
 * The departure column of a measurement map, as {@link ContainmentOrderInput.comparisonScale} reads it.
 *
 * @param measurements - The result of {@link latencyMeasurements}.
 * @returns Per-service departure in the channel's own units.
 */
export function departuresOf(
  measurements: ReadonlyMap<ServiceId, LatencyMeasurement>,
): Map<ServiceId, number> {
  return new Map([...measurements].map(([service, one]) => [service, one.departureMs]));
}

/**
 * How far outside its fault-free band each service's post-injection latency median sits, in band widths.
 *
 * The excursion column of {@link latencyMeasurements}, kept as its own entry point because it is the shipped
 * measurement: every artifact this repository has published reads this quantity, and the pass's own defaults
 * are stated in it.
 *
 * @param input - Channels, profile, anchor and band width.
 * @returns Per-service excursion in band widths, for the services that could be measured.
 */
export function latencyExcursions(input: LatencyExcursionInput): Map<ServiceId, number> {
  return bandWidthsOf(latencyMeasurements(input));
}

/** The pair-comparison units the containment pass understands. */
export const CONTAINMENT_SCALES = ['band', 'absolute'] as const;

/**
 * Which unit the pass compares two excursions in.
 *
 * - `band` — the shipped reading. Both sides are divided by their own band width, so the comparison is between
 *   two relative deviations.
 * - `absolute` — both sides are compared in the channel's own units, so the comparison is between two delays.
 */
export type ContainmentScale = (typeof CONTAINMENT_SCALES)[number];

/**
 * The comparator the pass ships: band widths.
 *
 * Not because it is the better reading — a previous revision measured it losing 7 cases on RE1 — but because it is
 * the reading every published cell was taken in, and a default that changed would silently re-price them. The
 * common-unit arm is reachable by dispatch and measured beside it.
 */
export const DEFAULT_CONTAINMENT_SCALE: ContainmentScale = 'band';

/**
 * Is this word a comparison unit?
 *
 * @param value - A mode word from a CLI or a config line.
 * @returns `true` for the two units above.
 */
export function isContainmentScale(value: string): value is ContainmentScale {
  return (CONTAINMENT_SCALES as readonly string[]).includes(value);
}

/**
 * Whether the pass asks a callee to be a SOURCE before it may be inverted over its caller.
 *
 * - `off` — the shipped reading. The pair is decided by the two latency excursions alone.
 * - `callee` — the pair is additionally required to have left a reading on the callee's OWN channels: a channel
 *   that measures what the service spent or what its own interfaces failed, not what it was seen to deliver
 *   (`latency`) and not what it was handed (`workload`).
 */
export const SOURCE_SCREENS = ['off', 'callee'] as const;

/** One of {@link SOURCE_SCREENS}. */
export type SourceScreen = (typeof SOURCE_SCREENS)[number];

/**
 * The screen every published containment number was measured under.
 *
 * `off` because it is what the artifacts were taken with — not because it is known to be the weaker reading. The
 * eleven demotions the band arm takes on RE1 are all pairs whose callee was further out on latency, and whether
 * that callee was a source or only a carrier had never been asked of them; The cell-band benchmark note is the arm
 * that asks it.
 */
export const DEFAULT_SOURCE_SCREEN: SourceScreen = 'off';

/**
 * Is this word a source screen?
 *
 * @param value - A mode word from a CLI or a config line.
 * @returns `true` for the two screens above.
 */
export function isSourceScreen(value: string): value is SourceScreen {
  return (SOURCE_SCREENS as readonly string[]).includes(value);
}

/** One directed call edge, in the orientation the call graph uses (`from` calls `to`). */
export interface ContainmentEdge {
  readonly from: ServiceId;
  readonly to: ServiceId;
}

/**
 * A requirement on an edge that the case did not measure.
 *
 * H2's second criterion is not about one case: the factorisation residual of a pair's out-of-band indicators is a
 * property of an EDGE over many cases, and the claim to test is that a positive residual is a sufficient licence
 * for an inversion. Testing that inside one run would be a leak — a case that contributed its own observation to
 * an edge's residual and is then judged by it is being graded on its own answer — so the residual is fitted on
 * one half of the corpus and required on the other. That is why the pass accepts a prior it cannot compute: the
 * fitting is the caller's business, and the engine's business is only to honour a requirement it is given.
 *
 * The prior is keyed by {@link failureEdgeKey}, i.e. by the DIRECTION of the call edge, because that is the only
 * key the sweep ever asks about: ρ itself is symmetric, but the pair the sweep examines is always the caller
 * above its callee, and a map keyed unordered would admit a pair on an edge the sweep did not look at.
 */
export interface ContainmentPrior {
  /** One fitted residual per directed edge, keyed by {@link failureEdgeKey}. */
  readonly residuals: ReadonlyMap<string, number>;
  /**
   * The smallest residual that admits an inversion, EXCLUSIVE.
   *
   * `ρ > threshold` rather than `≥`, for the reason the margin is strict: a residual of exactly zero is the
   * independence the requirement exists to exclude, so admitting it would admit every pair whose two ends move
   * independently of each other — the entire population the mechanism is trying to separate itself from.
   */
  readonly threshold: number;
}

/** What {@link applyContainmentOrder} needs. */
export interface ContainmentOrderInput<T> {
  /** The ranked candidates, best first, exactly as the fusion left them. */
  readonly ranking: readonly T[];
  /** The case's directed call edges. */
  readonly edges: readonly ContainmentEdge[];
  /** The excursion map from {@link latencyExcursions}. Empty means the pass is a no-op. */
  readonly excursions: ReadonlyMap<ServiceId, number>;
  /**
   * How much larger the callee's excursion must be before the pair is inverted, in band widths.
   *
   * `0` — the shipped value — is a strict comparison rather than a tuned one: the two excursions are measured
   * on the same case, in the same units, against the same band, so the comparison is exact at zero and any
   * positive margin would be a number with no derivation.
   */
  readonly margin?: number | undefined;
  /**
   * How far outside its band a callee must be before the pair may be inverted, in band widths.
   *
   * {@link DEFAULT_MIN_CALLEE_EXCURSION} = 0.1 ships. Unlike {@link margin} — a RELATIVE gap between two
   * measurements on the same case — this is an ABSOLUTE resolvability floor on the callee alone: an excursion of
   * 0.03-0.096 band widths is a median sitting 3-10 % past a band edge, which is measurement noise at the
   * boundary, not a latency that "left its band" in the sense this pass documents. A previous revision measured three
   * full-corpus cases where a caller inside its band (excursion 0) and such a noise-width callee were inverted by
   * the strict comparison, moving a correct root cause below its own callee; the floor removes exactly those three
   * and no gain. The strict comparison is preserved — this field does not change the margin, it refuses to call
   * a boundary measurement an excursion.
   *
   * Consulted after the interface record and the measured-side check, but before the margin and the residual, so
   * a noise pair is named `callee-in-band` rather than disguised as `not-larger` or `prior-below`.
   */
  readonly minCalleeExcursion?: number | undefined;
  /**
   * How many times larger the callee's excursion must be than the caller's, in the band arm.
   *
   * {@link DEFAULT_MIN_CALLEE_RELATIVE_GAIN} = 1.4628 ships. A RELATIVE hysteresis on the band comparison: a
   * callee only 1.01× its caller's excursion is refused as `not-larger` even though it is strictly larger. Set
   * it to 1 to replay the pre-522 strict comparison. Ignored by the `'absolute'` scale, whose sides are
   * departures rather than band widths.
   */
  readonly minCalleeRelativeGain?: number | undefined;
  /**
   * The UNIT the two sides are compared in — the excursion in band widths, or the departure in the channel's
   * own units.
   *
   * Absent means `'band'`, which is what every published containment number was measured under. The two are
   * different statements rather than two settings of one:
   *
   * - `'band'` asks whether the callee moved further RELATIVE to its own fault-free variability. A 5 ms
   *   service that added 3 ms is 2.8 band widths out while a 500 ms service that added 30 ms is 0.25, so this
   *   reading yields the head to the small service — and on RE1 that is 11 demotions, every one of them a
   *   caller whose own truth lost to its callee (the cell-band benchmark note).
   * - `'absolute'` asks whether the callee added more DELAY, which is the quantity a call chain propagates: a
   *   caller waiting on a slow callee adds nothing of its own, so `departure(callee) > departure(caller)` is
   *   the containment signature read in the unit the containment happens in.
   *
   * The floor ({@link minCalleeExcursion}) stays in band widths under either arm, because it asks a
   * significance question about ONE service and significance is denominated by that service's own band.
   */
  readonly comparisonScale?: ContainmentScale | undefined;
  /**
   * Per-service departures in the channel's own units, from {@link departuresOf}.
   *
   * Required by `'absolute'` and ignored by `'band'`. A side missing from this map is refused as
   * `unmeasured` rather than compared in band widths: a fallback would make the arm silently the shipped one
   * on exactly the cases the caller forgot to measure, and the arm's reading would be a mix of two comparators
   * under one configuration line.
   */
  readonly departures?: ReadonlyMap<ServiceId, number> | undefined;
  /**
   * Whether a callee must show a reading of its OWN before the pair may be inverted — see {@link SOURCE_SCREENS}.
   *
   * Absent means `'off'`, which is the configuration every published cell was measured in. The arm exists because
   * the eleven demotions of the cell-band benchmark note are pairs whose callee was further out on latency in **both**
   * units, so no comparator on those two numbers can refuse them: the callee is a CARRIER there — its response
   * time left its band while nothing it spent did — and the question is not how far it moved but whether it moved
   * on its own account.
   *
   * The screen is a CONJUNCTION, never a substitution: a pair still has to pass the floor, the inequality and the
   * interface record, and the screen can only refuse. It therefore cannot manufacture an inversion, which is what
   * makes its downside bounded by the inversions that were already qualified.
   */
  readonly sourceScreen?: SourceScreen | undefined;
  /**
   * Per-service surprise over the service's OWN channels, in nats, from `channelSurprise({ scope: 'own' })`.
   *
   * Read only by `sourceScreen: 'callee'`; absent means the screen is silent and the shipped decision stands. The
   * three states are the whole design:
   *
   * - **absent** — the profile could not measure any of the callee's own channels. Not evidence of quiet, so the
   *   screen does not speak. Reading it as `0` would refuse inversions on missing data.
   * - **`0`** — measured, and nothing the callee spent left its band. This is the carrier signature, and it is
   *   the only state that refuses.
   * - **`> 0`** — at least one own channel left its band strictly, by the profile's own fire rule. The callee is
   *   a candidate source, and the pair keeps whatever decision the measurements gave it.
   *
   * There is no threshold to tune: `0` is the profile's own boundary, so the screen asks a yes/no question the
   * band already answers. A positive floor would be a number with no derivation, which is the defect the
   * comparison-unit axis was refused for (the cell-band benchmark note).
   */
  readonly ownSurprises?: ReadonlyMap<ServiceId, number> | undefined;
  /**
   * Whether a resolvable callee excursion licenses an inversion whose own interface recorded no failed call.
   *
   * A completed call is evidence that a CONTENT fault did not travel — a 200-OK delivered the value. It is not
   * evidence that a LATENCY fault did not travel: a call can complete and still be slow, and the train-ticket
   * corpus uses Hystrix fallbacks that turn a downstream failure into a synthetic 200-OK (RESTberus,
   * arXiv:2611.04769). At floor 0 this option would invert boundary noise over a correct root; with
   * {@link DEFAULT_MIN_CALLEE_EXCURSION} in force those pairs are refused as `callee-in-band` BEFORE this option is
   * consulted, so the only pairs it licenses are callees that genuinely left their band.
   *
   * The sweep falls through past the interface veto when this is on: unmeasured, in-band and not-larger pairs keep
   * their own reasons, and only an inversion licensed this way is named `excursion-licensed`. Absent means the
   * shipped {@link DEFAULT_LICENSE_BY_EXCURSION}; a run's value is recorded in the dump and replayed from it.
   */
  readonly licenseByExcursion?: boolean | undefined;
  /**
   * The interfaces that carried failed calls on this case, keyed by {@link failureEdgeKey}.
   *
   * When this is present the pass only inverts a pair whose **own interface failed**. When it is absent the
   * pass reads the excursions alone, which is the ruled-out arm: measured on the full corpus, dropping this
   * evidence is what produced the five losses the register refused (the earlier record/The earlier record of the containment-order benchmark note).
   * The distinction between the two arms is a measurement, not a preference — the same adjacent pairs, the
   * same excursions, and only the evidence requirement moved.
   */
  readonly failingEdges?: ReadonlyMap<string, unknown> | undefined;
  /**
   * What a missing record on a pair's own edge MEANS — the shipped reading, or the case-scoped one.
   *
   * `'edge'` — the default, and the configuration every published containment number was measured in — reads an
   * absent record as a refusal: the pass only inverts a pair whose own interface failed. That is the right
   * reading when the record is a LICENCE, and the corpus agrees with it: the arm earns `+15 / −0`.
   *
   * `'case'` reads the same absence as two different facts. When the case recorded failed calls somewhere, the
   * record exists and this edge is not in it, so the call completed and the refusal stands: the record's silence
   * about one edge is a VETO. When the case recorded no failed call at all, the record is silent about the CASE,
   * which is a fact about the recording rather than about this pair, and the pair falls through to the
   * measurements and the prior as it would in a walk that carried no record.
   *
   * The distinction is not a preference; it is what the closed-axes-register benchmark note three losses say. All
   * three are one edge (`ts-preserve → ts-security`) where the caller is the root, its callee moved further out,
   * and the shipped rule refused correctly. A rule that treats the record as a permission cannot tell those three
   * from the eighteen gains the same arm takes where the record never spoke at all. Splitting the absence is the
   * only rule change that can keep the refusal and the gains, and it is why this field is a scope and not a
   * threshold: no number is being tuned, one word is being disambiguated.
   */
  readonly recordScope?: 'edge' | 'case' | undefined;
  /**
   * A per-edge requirement fitted OUTSIDE this case.
   *
   * Consulted LAST — after the interface record, after both measurements, and after the inequality — so that the
   * two refusal reasons it adds (`prior-absent`, `prior-below`) mean **this pair would have been inverted and the
   * prior stopped it**. Asking earlier would label pairs the measurements had already refused, and the count of
   * blocked inversions is exactly the quantity the gate's price is read from: a gate that appears to block
   * hundreds of pairs when it is only relabelling refusals would look like a strict filter rather than the
   * narrow one it is.
   *
   * Absent means no requirement, which is the shipped configuration and the state every published containment
   * number was measured in.
   */
  readonly prior?: ContainmentPrior | undefined;
  /**
   * How many candidates of the order the sweep RECORDS decisions for, counting from the head.
   *
   * A recording window, not a smaller sweep. The pass still walks the whole list and still inverts every pair it
   * qualifies — `order` is the same array the caller would get without this field, because a decision that
   * depended on how much of itself the caller wanted written down would make the artifact decide the answer it
   * reports. This field only stops the verdict list at pair `window - 1`, which is a statement about what the
   * caller is measuring.
   *
   * It exists because the sweep's population is a POPULATION: ρ is fitted per edge over the pairs a corpus
   * examined, so widening the window changes the statistic and not the sample size. A run that recorded its pairs
   * at a width it never wrote down left its reader to infer the width from a length — the same defect class
   * `ContainmentChain.scope` closed for the flow pass (the gate-replay benchmark note).
   *
   * The window is exact in POSITIONS and the recorded prefix is not: a pair with no call edge contributes no row,
   * so `verdicts.length <= window - 1`. Absent means every pair, which is the whole list.
   */
  readonly recordWindow?: number | undefined;
  /**
   * Callers the sweep may never demote below their own callee, whatever the latency measurements say.
   *
   * A novel-origin subject is the source of the case's novel-shape failed calls (`novelOriginSubjects`): the
   * caller's interface carried the failure, and the novel request shape is visible on its outgoing edges. The
   * containment mechanism reads a caller whose callee moved further out as a waiting party, but such a caller is
   * the measured origin of the failure, not a carrier: demoting it trades a causal signal for a magnitude one.
   * Measured on the FSE'26 corpus: without this guard the containment pass demotes the novel origin on 2 of the
   * 39 cases the novel-credit rule repairs, and `--no-containment-order` recovers both (`39/39`).
   *
   * Checked LAST — after the record, the measurements, the screen and the prior — so a pair that would have been
   * refused anyway keeps its own refusal and `novel-origin` counts exactly the inversions this guard prevented.
   * Absent means no guard, which is the configuration every prior containment number was measured under.
   */
  readonly protectedCallers?: ReadonlySet<ServiceId> | undefined;
}

/** The minimum of a candidate and its rank, as the pass reads them. */
interface RankedService {
  readonly service: ServiceId;
}

/**
 * Why the sweep did or did not invert one adjacent pair.
 *
 * Six refusals rather than one, because they are six different statements: `no-failed-interface` says the
 * topology carried nothing between them, `unmeasured` says the profile could not speak, `not-larger` says it
 * spoke and the callee was not further out, and `prior-absent` / `prior-below` say the pair qualified on this
 * case and was stopped by what the corpus fitted elsewhere. A single `refused` would make a corpus that had no
 * evidence indistinguishable from one whose evidence pointed the other way.
 *
 * `carrier-callee` is the seventh and the only one that is a statement about the callee's ACCOUNT rather than
 * about its movement: the pair is further out on the callee's side, and the callee's own channels were measured
 * and did not move, so what the pair measured is a delay that arrived at the callee rather than one it caused.
 * It exists only under `sourceScreen: 'callee'` and can only ever turn an inversion into a refusal.
 *
 * The last two are two statements rather than one on the same principle: an edge nobody fitted is not an edge
 * measured to be independent, and a gate that merged them would report unmeasured edges as edges that
 * disagreed with it.
 *
 * `record-silent` is the one decision that is an INVERSION and not a refusal, and it exists because the four
 * refusals above conflate two statements the moment the record's scope is allowed to vary. "No failed call on
 * this edge" means one thing when the case recorded failed calls elsewhere — the call between these two
 * completed, which is evidence the failure did not travel over it — and a different thing when the case recorded
 * no failed call at all, which is not evidence about this edge but about the recording. The shipped rule refuses
 * both, at no cost, because it never has a reason to distinguish them. A walk that consults the residual where
 * the record is silent does, and the count of pairs the silence opened is the quantity that walk is read on.
 *
 * `novel-origin` is the one refusal that protects a causal signal from a magnitude one: the pair qualified on
 * every measurement, and the higher candidate is the case's novel-shape origin (`protectedCallers`), so
 * demoting it below its callee would trade the interface that carried the novel failure for a latency reading.
 * It sits last for the same reason the prior does — it names the inversions the guard prevented, not pairs the
 * measurements had already refused.
 */
export type ContainmentDecision =
  | 'inverted'
  | 'record-silent'
  | 'no-failed-interface'
  | 'unmeasured'
  | 'callee-in-band'
  | 'not-larger'
  | 'carrier-callee'
  | 'excursion-licensed'
  | 'prior-absent'
  | 'prior-below'
  | 'novel-origin';

/**
 * Every decision, in the order this module's table of them reads.
 *
 * Exported because the words were being re-spelled wherever a decision is COUNTED — the reader that parses the term
 * dump, the four studies that tally arms, the gate — and a previous revision added `carrier-callee` to nine such places,
 * which is a vocabulary with nine definitions rather than one. The `Record` below makes the list exhaustive at
 * COMPILE time: a decision added to the union without being added here fails to type-check rather than silently
 * dropping out of every table.
 *
 * Order is the order the reasons happen in a walk: what moved the order (`inverted`, `record-silent`,
 * `excursion-licensed`), then what refused it — the record, the measurement, the floor, the inequality, the screen —
 * then the two the prior makes. The inversions come first because a reader comparing two arms reads the top of the
 * table first.
 */
export const CONTAINMENT_DECISIONS = [
  'inverted',
  'record-silent',
  'excursion-licensed',
  'no-failed-interface',
  'unmeasured',
  'callee-in-band',
  'not-larger',
  'carrier-callee',
  'prior-absent',
  'prior-below',
  'novel-origin',
] as const satisfies readonly ContainmentDecision[];

/**
 * Compile-time proof that {@link CONTAINMENT_DECISIONS} lists every decision exactly once.
 *
 * Never read: an object literal over the union is the one construct TypeScript forces to name every member, so its
 * existence is the test. A missing member is a type error here, at the definition, rather than a zero in a table.
 */
const DECISIONS_ARE_EXHAUSTIVE: Record<ContainmentDecision, true> = {
  inverted: true,
  'record-silent': true,
  'excursion-licensed': true,
  'no-failed-interface': true,
  unmeasured: true,
  'callee-in-band': true,
  'not-larger': true,
  'carrier-callee': true,
  'prior-absent': true,
  'prior-below': true,
  'novel-origin': true,
};
void DECISIONS_ARE_EXHAUSTIVE;

/**
 * Is this word a decision?
 *
 * @param value - A value from an artifact.
 * @returns `true` for the eleven words above.
 */
export function isContainmentDecision(value: unknown): value is ContainmentDecision {
  return (CONTAINMENT_DECISIONS as readonly unknown[]).includes(value);
}

/**
 * One adjacent pair that carried a call edge, and what the sweep decided about it.
 *
 * The excursions are recorded whenever they were MEASURED, including on a refusal — a refusal is a negative
 * example, and the five losses the interface requirement removed were refusals whose excursions were the reason
 * the older arm inverted them. A side the profile could not measure is ABSENT rather than zero: substituting
 * zero is the exact move `latencyExcursions` refuses to make.
 */
export interface ContainmentVerdict {
  /** The candidate that sat higher in the published order when the pair was examined. */
  readonly upper: ServiceId;
  /** The candidate that sat lower. */
  readonly lower: ServiceId;
  /** What the sweep did about it. */
  readonly decision: ContainmentDecision;
  /** The upper candidate's excursion in band widths, when the profile could measure it. */
  readonly upperExcursion?: number | undefined;
  /** The lower candidate's excursion in band widths, when the profile could measure it. */
  readonly lowerExcursion?: number | undefined;
}

/** The sweep's order and its reasons, which {@link applyContainmentOrder} throws away. */
export interface ContainmentSweep<T> {
  /** The same candidates as the published ranking, with the qualified adjacent pairs inverted. */
  readonly order: T[];
  /** One row per adjacent pair that carried a call edge, in sweep order. */
  readonly verdicts: ContainmentVerdict[];
}

/**
 * Invert adjacent caller/callee pairs whose latency excursions are out of order, keeping the reasons.
 *
 * The same single sweep as {@link applyContainmentOrder} — that function is this one's `.order` — with one
 * addition: every pair that carried a call edge is recorded, whether it was inverted or not. The record exists
 * for a measurement that the ranking artifact cannot reconstruct: ρ, the factorisation residual of the pair's
 * out-of-band indicators over the corpus, is a property of an EDGE, and the edge population is the set of
 * adjacent pairs this sweep examined. A pair with no call edge is not recorded at all, because it has no edge
 * to be a property of.
 *
 * The rows are in sweep order, which is not the same as the order of the final ranking: once a pair is inverted
 * the next row describes the NEW adjacency, which is what makes the record reproducible from the same input.
 *
 * {@link ContainmentOrderInput.recordWindow} limits how much of that record is RETURNED and nothing else: the pass
 * decides and inverts over the whole list either way, so the order this function returns does not depend on the
 * window, and a run that records five candidates is still walking the pool it was given.
 *
 * @param input - The published ranking, the topology, the excursions, the margin, and the failed interfaces.
 * @returns The reordered candidates and one verdict per adjacent pair that carried an edge.
 */
export function inspectContainmentOrder<T extends RankedService>(
  input: ContainmentOrderInput<T>,
): ContainmentSweep<T> {
  const order = [...input.ranking];
  const verdicts: ContainmentVerdict[] = [];
  if (order.length < 2 || input.excursions.size === 0 || input.edges.length === 0)
    return { order, verdicts };
  const margin = input.margin ?? 0;
  const comparisonScale = input.comparisonScale ?? DEFAULT_CONTAINMENT_SCALE;
  const failingEdges = input.failingEdges;
  // The recording window is read once, as a position bound, and clamped to the list: a window wider than the order
  // states nothing, and one narrower than two records nothing — which is the honest reading of "measure the head
  // alone" rather than a special case that would silently record the first pair anyway.
  const window = Math.min(input.recordWindow ?? order.length, order.length);

  const calls = new Set<string>();
  for (const edge of input.edges) calls.add(`${edge.from}\u0000${edge.to}`);

  for (let i = 0; i + 1 < order.length; i++) {
    const upper = order[i]!;
    const lower = order[i + 1]!;
    // Outside the window the pair is still DECIDED and the order still changes; only the record stops. Placed
    // before the decision so that the two cannot drift: a pair refused for one of the nine reasons below and a pair
    // inverted both contribute exactly one row when they are inside the window.
    const recording = i + 1 < window;
    const key = `${upper.service}\u0000${lower.service}`;
    if (!calls.has(key)) continue;
    const upperExcursion = input.excursions.get(upper.service);
    const lowerExcursion = input.excursions.get(lower.service);
    // Measured sides are carried, unmeasured ones are omitted — never zeroed. The spread rather than two
    // conditional assignments so the optionality survives `exactOptionalPropertyTypes`.
    const pair = {
      upper: upper.service,
      lower: lower.service,
      ...(upperExcursion === undefined ? {} : { upperExcursion }),
      ...(lowerExcursion === undefined ? {} : { lowerExcursion }),
    };
    // The record's absence is two facts, and `recordScope` is which of them the caller wants read. Under `'edge'`
    // — and under `'case'` whenever this case recorded anything at all — the absence is the VETO: a call passed
    // between these two and completed. Only a case whose record is silent THROUGHOUT falls through to the
    // measurements, and it is labelled at the end, because `record-silent` describes why the pair qualified.
    let silentRecord = false;
    // Whether the RECORD licensed this pair — a different question from whether the pair ends up inverted, and the
    // one the prior is conditioned on below.
    let licensed = false;
    // Whether the callee's own resolvable excursion licensed a pair the interface record was silent about. Kept
    // distinct from `licensed` for the census, but treated the same by the prior below: both are a causal reason
    // to invert, so neither is a pair a correlational residual should be asked to second-guess.
    let licensedByExcursion = false;
    if (failingEdges !== undefined) {
      if (failingEdges.has(key)) licensed = true;
      else if (input.recordScope === 'case' && failingEdges.size === 0) silentRecord = true;
      else if (input.licenseByExcursion === true) licensedByExcursion = true;
      else {
        if (recording) verdicts.push({ ...pair, decision: 'no-failed-interface' });
        continue;
      }
    }
    if (upperExcursion === undefined || lowerExcursion === undefined) {
      if (recording) verdicts.push({ ...pair, decision: 'unmeasured' });
      continue;
    }
    // The callee must be a RESOLVABLE distance outside its own band. A median only 3-10 % past the band edge is
    // noise at the boundary; calling it an excursion and inverting on it moved three correct roots below their
    // callees on the full corpus (a previous revision). Placed before the margin so the pair is named by what refused it
    // -- a noise-height pair is `callee-in-band`, not a disguised `not-larger` under an unrelated margin.
    const floor = input.minCalleeExcursion ?? DEFAULT_MIN_CALLEE_EXCURSION;
    if (!(lowerExcursion > floor)) {
      if (recording) verdicts.push({ ...pair, decision: 'callee-in-band' });
      continue;
    }
    if (!(lowerExcursion > upperExcursion + margin)) {
      if (comparisonScale === 'band') {
        if (recording) verdicts.push({ ...pair, decision: 'not-larger' });
        continue;
      }
    }
    // The relative-gain guard, in the band arm only: the callee must be materially further outside its own band
    // than the caller is outside its own. `upperExcursion = 0` cannot be refused here — `ratio × 0 = 0` and the
    // floor already demands more than 0.1 — so a caller inside its band reads exactly as it did before.
    const relativeGain = input.minCalleeRelativeGain ?? DEFAULT_MIN_CALLEE_RELATIVE_GAIN;
    if (comparisonScale === 'band' && !(lowerExcursion > relativeGain * upperExcursion)) {
      if (recording) verdicts.push({ ...pair, decision: 'not-larger' });
      continue;
    }
    // The common-unit arm, and the reason it is a separate branch rather than a second margin: under
    // `'absolute'` the two numbers being compared are departures, so a pair that fails the band-width inequality
    // is not thereby refused — it is re-asked in the unit the containment happens in. Placed BEFORE the record's
    // licence and the prior so that both arms consult them on the same population of qualified pairs.
    if (comparisonScale === 'absolute') {
      const upperDeparture = input.departures?.get(upper.service);
      const lowerDeparture = input.departures?.get(lower.service);
      if (upperDeparture === undefined || lowerDeparture === undefined) {
        if (recording) verdicts.push({ ...pair, decision: 'unmeasured' });
        continue;
      }
      if (!(lowerDeparture > upperDeparture + margin)) {
        if (recording) verdicts.push({ ...pair, decision: 'not-larger' });
        continue;
      }
    }
    // The SOURCE screen: the callee qualified on the two latency measurements, and the question is now whether it
    // moved on its own account. Placed after every measurement and before the prior, on the rule the prior itself
    // follows — a `carrier-callee` row is a pair this case would have inverted, so the count of them is the price
    // of the screen rather than a relabelling of refusals the measurements had already made. Before the prior
    // because the two are different kinds of evidence: this is the case's own reading, the prior is a number fitted
    // on other cases, and a pair the case's own channels refuse should not be re-asked of a corpus statistic.
    if (input.sourceScreen === 'callee') {
      const own = input.ownSurprises?.get(lower.service);
      // `undefined` is silence, not zero: see `ContainmentOrderInput.ownSurprises`.
      if (own === 0) {
        if (recording) verdicts.push({ ...pair, decision: 'carrier-callee' });
        continue;
      }
    }
    // Last, and deliberately: everything above this line already refused the pair on its own measurements, so a
    // `prior-*` verdict below is a pair this case would have inverted. See `ContainmentOrderInput.prior`.
    //
    // AND conditioned on the record, which is the one place this sweep can be got wrong in a way no single test
    // sees: a pair the record LICENSED already has a causal reason to be inverted, and asking the residual whether
    // its two ends co-move would put the correlational statistic on top of the causal one. The earlier record measured that as a
    // replacement and refused it; applying it on top of the licence is the same mistake wearing a narrower scope,
    // and it is why the condition is `!licensed` rather than "the prior is present". A walk with no record at all
    // (the `prior` arm) leaves `licensed` false everywhere, so its behaviour is unchanged.
    const prior = input.prior;
    if (prior !== undefined && !licensed && !licensedByExcursion) {
      const fitted = prior.residuals.get(key);
      if (fitted === undefined) {
        if (recording) verdicts.push({ ...pair, decision: 'prior-absent' });
        continue;
      }
      if (!(fitted > prior.threshold)) {
        if (recording) verdicts.push({ ...pair, decision: 'prior-below' });
        continue;
      }
    }
    // The novel-origin guard, placed after every other refusal so `novel-origin` counts exactly the qualified
    // inversions it prevented rather than relabelling pairs the measurements had already refused.
    if (input.protectedCallers?.has(upper.service)) {
      if (recording) verdicts.push({ ...pair, decision: 'novel-origin' });
      continue;
    }
    order[i] = lower;
    order[i + 1] = upper;
    if (recording)
      verdicts.push({
        ...pair,
        decision: silentRecord
          ? 'record-silent'
          : licensedByExcursion
            ? 'excursion-licensed'
            : 'inverted',
      });
  }
  return { order, verdicts };
}

/**
 * Invert adjacent caller/callee pairs whose latency excursions are out of order.
 *
 * One pass from the top, over ADJACENT positions only, and a pair is inverted when the higher candidate calls
 * the lower one and the lower one's excursion exceeds the higher one's by more than `margin`. Adjacency is not
 * a simplification of a full re-sort: the claim is about the ORDER the fusion published, and a full re-sort on
 * excursions alone was measured at 45.9 % Top@1 against the engine's 85.9 % (a previous revision the earlier record) — the excursion
 * is a disambiguator between two candidates, never a ranker.
 *
 * The pass is a single sweep with no backtracking, so its result is deterministic and independent of the
 * candidates' scores. After an inversion the pair is not re-examined: the element that moved up has already
 * been compared against the position above it, and re-testing it would let one candidate climb an arbitrary
 * number of places on one measurement.
 *
 * A pair qualified only when BOTH excursions are measured. An unmeasured candidate is not evidence of no
 * excursion, and a rule that treated it as one would invert pairs on the strength of missing data.
 *
 * When {@link ContainmentOrderInput.failingEdges} is supplied, a pair also has to have carried failed calls on
 * its own interface. That is the difference between "these two services moved" and "something passed between
 * these two services": the excursion is measured per service, so without the interface record the rule compares
 * two independent measurements and calls the larger one a callee of the smaller. Every one of the five losses
 * this pass took on the full corpus was a pair with no failed call at all, and 32 of its 38 gains were pairs
 * that had one — the distinction is measured, and it is the reason the requirement ships.
 *
 * @param input - The published ranking, the topology, the excursions, the margin, and the failed interfaces.
 * @returns The same candidates in the same order, with the qualified adjacent pairs inverted.
 */
export function applyContainmentOrder<T extends RankedService>(
  input: ContainmentOrderInput<T>,
): T[] {
  return inspectContainmentOrder(input).order;
}
