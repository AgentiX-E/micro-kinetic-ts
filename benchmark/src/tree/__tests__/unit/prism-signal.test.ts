/**
 * Unit tests for the PRISM ranking-fusion signal.
 *
 * The signal fuses PRISM's graph-free internal/external asymmetry into the
 * collision-tree engine: for every graph service it computes the PRISM
 * root-cause score M(C) (max-pooled internal/external deviation z-scores,
 * combined additively or conjunctively) and max-normalises the result to
 * [0, 1] so it is comparable to the other ranking priors in the log-space
 * fusion.
 *
 * @module pruning/prism-signal.test
 */

import { describe, expect, it } from 'vitest';
import type { ServiceId, TimeSeries } from '../../../core/index.js';
import {
  computeChannelExtremes,
  computeChannelSymmetry,
  computeDualFamilyServices,
  computePrismScores,
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  DEFAULT_PRISM_POOLING,
  DUAL_FAMILY_GATE_MODES,
  type DualFamilyGateMode,
  isDualFamilyGateMode,
  isPrismPooling,
  PRISM_POOLINGS,
} from '../../index.js';

// ── Helpers ───────────────────────────────────────────────

const INJECT_MS = 1000;

function makeSeries(label: string, baseline: number[], fault: number[]): TimeSeries {
  const timestamps: number[] = [];
  const values: number[] = [];
  baseline.forEach((v, i) => {
    timestamps.push(i);
    values.push(v);
  });
  fault.forEach((v, i) => {
    timestamps.push(INJECT_MS + i);
    values.push(v);
  });
  return { label, timestamps, values: new Float64Array(values), unit: '' };
}

function metricsOf(services: Record<string, TimeSeries[]>): Map<string, readonly TimeSeries[]> {
  return new Map(Object.entries(services));
}

function nodesOf(...ids: string[]): Set<ServiceId> {
  return new Set(ids);
}

// ── computePrismScores ────────────────────────────────────

describe('computePrismScores', () => {
  it('returns an empty map when the injection time is unknown', () => {
    const metrics = metricsOf({ a: [makeSeries('cpu', [10, 10], [50, 50])] });
    expect(computePrismScores(metrics, nodesOf('a'), 0)).toEqual(new Map());
  });

  it('returns an empty map for empty metrics', () => {
    expect(computePrismScores(new Map(), nodesOf('a'), INJECT_MS)).toEqual(new Map());
  });

  it('returns an empty map for empty node ids', () => {
    const metrics = metricsOf({ a: [makeSeries('cpu', [10, 10], [50, 50])] });
    expect(computePrismScores(metrics, new Set(), INJECT_MS)).toEqual(new Map());
  });

  it('returns an empty map when no service carries any deviation', () => {
    const metrics = metricsOf({ a: [makeSeries('cpu', [5, 5], [5, 5])] });
    expect(computePrismScores(metrics, nodesOf('a'), INJECT_MS)).toEqual(new Map());
  });

  it('max-normalises a root cause above an external-only victim', () => {
    const metrics = metricsOf({
      // root: S^I = 4, S^E = 4 → M = 8 − log1p(8).
      root: [makeSeries('cpu', [10, 10], [50, 50]), makeSeries('latency', [1, 1], [5, 5])],
      // victim: S^I = 0, S^E = 2 → M = 2 − log1p(2).
      victim: [makeSeries('cpu', [10, 10], [10, 10]), makeSeries('latency', [1, 1], [3, 3])],
    });
    const scores = computePrismScores(metrics, nodesOf('root', 'victim'), INJECT_MS);

    const rootM = 8 - Math.log1p(8);
    const victimM = 2 - Math.log1p(2);
    expect(scores.get('root')).toBeCloseTo(1, 10);
    expect(scores.get('victim')).toBeCloseTo(victimM / rootM, 10);
  });

  it('restricts scoring to graph members, ignoring extra metrics', () => {
    const metrics = metricsOf({
      a: [makeSeries('cpu', [10, 10], [30, 30])], // S^I = 2 → M = 2 − log1p(2)
      b: [makeSeries('cpu', [5, 5], [5, 5])], // flat → 0
      ghost: [makeSeries('cpu', [10, 10], [500, 500])], // not in nodeIds → ignored
    });
    const scores = computePrismScores(metrics, nodesOf('a', 'b'), INJECT_MS);

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
    expect(scores.has('ghost')).toBe(false);
  });

  it('gives a graph member with no metrics a zero score when others are anomalous', () => {
    const metrics = metricsOf({
      a: [makeSeries('cpu', [10, 10], [30, 30])],
      // b is a graph member but carries no metrics.
    });
    const scores = computePrismScores(metrics, nodesOf('a', 'b'), INJECT_MS);

    expect(scores.get('a')).toBe(1);
    expect(scores.get('b')).toBe(0);
  });

  it('conjunctive pooling gates an external-only symptom to 0', () => {
    const metrics = metricsOf({
      source: [makeSeries('cpu', [10, 10], [30, 30]), makeSeries('latency', [1, 1], [3, 3])],
      // S^I = 2, S^E = 2 → conj = 2.
      extOnly: [makeSeries('cpu', [10, 10], [10, 10]), makeSeries('latency', [1, 1], [5, 5])],
      // S^I = 0, S^E = 4 → conj = 0.
    });
    const scores = computePrismScores(
      metrics,
      nodesOf('source', 'extOnly'),
      INJECT_MS,
      'conjunctive',
    );

    expect(scores.get('source')).toBe(1);
    expect(scores.get('extOnly')).toBe(0);
  });

  it('defaults to additive pooling', () => {
    const metrics = metricsOf({
      svc: [makeSeries('cpu', [10, 10], [30, 30]), makeSeries('latency', [1, 1], [3, 3])],
    });
    const scores = computePrismScores(metrics, nodesOf('svc'), INJECT_MS);
    // Additive M = 2 + 2 − log1p(4); max-normalised to 1.
    expect(scores.get('svc')).toBe(1);
  });

  it('takes its default from the OWNER constant, so a moved default moves the signal', () => {
    // The default used to be a literal here. The value is quoted by the engine's
    // option surface and by the reported configuration line, and a literal is a
    // second owner of a shipped value that can only drift from the first silently —
    // the failure this repository has already paid for once.
    expect(isPrismPooling(DEFAULT_PRISM_POOLING)).toBe(true);
    const metrics = metricsOf({
      both: [makeSeries('cpu', [10, 10], [30, 30]), makeSeries('latency', [1, 1], [3, 3])],
      extOnly: [makeSeries('cpu', [10, 10], [10, 10]), makeSeries('latency', [1, 1], [5, 5])],
    });
    const omitted = computePrismScores(metrics, nodesOf('both', 'extOnly'), INJECT_MS);
    const explicit = computePrismScores(
      metrics,
      nodesOf('both', 'extOnly'),
      INJECT_MS,
      DEFAULT_PRISM_POOLING,
    );
    expect([...omitted.entries()]).toEqual([...explicit.entries()]);
    // And the default really is the ADDITIVE one rather than whichever happens to
    // be first: under conjunctive the external-only symptom is gated to 0 while the
    // both-channel service keeps the maximum, which is a different map.
    const conjunctive = computePrismScores(
      metrics,
      nodesOf('both', 'extOnly'),
      INJECT_MS,
      'conjunctive',
    );
    expect(conjunctive.get('both')).toBe(1);
    expect(conjunctive.get('extOnly')).toBe(0);
    expect(omitted.get('both')).toBe(1);
    expect(omitted.get('extOnly')).toBeGreaterThan(0);
  });

  it('re-exports the pooling vocabulary beside the signal that consumes it', () => {
    // A runner reads its own pooling vocabulary from the module it reads
    // `computePrismScores` from — the way `--onset-shape` and `--log-signal-mode`
    // are parsed, through the guard that owns the union rather than through a cast.
    // The re-export and the core census must be the SAME object, not a copy.
    expect(Object.keys(PRISM_POOLINGS).sort()).toEqual(['additive', 'conjunctive']);
    for (const member of Object.keys(PRISM_POOLINGS)) {
      expect(isPrismPooling(member)).toBe(true);
    }
    expect(isPrismPooling('nope')).toBe(false);
  });
});

// ── computeChannelSymmetry ────────────────────────────────

describe('computeChannelSymmetry', () => {
  // The mask form of PRISM's axiom. The measurement that motivates it is the six-arm
  // `prism_weight × prism_pooling` sweep (a previous revision): the conjunctive form lifts RE3-TrainTicket
  // from 15 to 24 of 30 cases — past PRISM's own 23 — while costing RE1 37 cases, because an ADDITIVE
  // score at a weight that can reorder everything trades one population for another. The axiom does not
  // need to reorder anything: it only says a component must not look like a root cause when it has no
  // internal anomaly at all, so the form built here is a bounded MULTIPLIER on a candidate's own
  // evidence rather than a new score added beside it.

  it('is 1 for a component whose two channels moved equally — nothing to discount', () => {
    const metrics = metricsOf({
      v: [makeSeries('cpu', [10, 10], [20, 20]), makeSeries('latency-90', [20, 20], [40, 40])],
    });
    // |20-10|/10 = 1 and |40-20|/20 = 1 → the harmonic-style ratio 2·min/(sum) = 1.
    expect(computeChannelSymmetry(metrics, nodesOf('v'), INJECT_MS).get('v')).toBeCloseTo(1, 12);
  });

  it('is 0 for an EXTERNAL-ONLY component — the victim signature PRISM names', () => {
    const metrics = metricsOf({
      v: [makeSeries('cpu', [10, 10], [10, 10]), makeSeries('latency-90', [10, 10], [30, 30])],
    });
    expect(computeChannelSymmetry(metrics, nodesOf('v'), INJECT_MS).get('v')).toBe(0);
  });

  it('is 1 when the component carries NO internal channel — unknown is not a measured zero', () => {
    // The rule the self-time term records one module over: a component with no internal telemetry
    // cannot be judged by an axiom about internal properties, and answering anyway is how a classifier
    // becomes a guess. Absence of the channel is therefore NEUTRAL, not a full discount.
    const metrics = metricsOf({ v: [makeSeries('latency-90', [10, 10], [30, 30])] });
    expect(computeChannelSymmetry(metrics, nodesOf('v'), INJECT_MS).get('v')).toBe(1);
  });

  it('is a RATIO, so the same shape at a different MAGNITUDE scores the same', () => {
    // Scale-freedom is the property the breadth and self-time terms were both re-derived to get: a
    // statistic whose value depends on the units of its inputs is a graph-density artefact waiting to
    // happen. Service `a` moves 1σ internal / 2σ external; service `b` is the SAME shape at 5× the
    // magnitude (5σ / 10σ). A statistic that read magnitudes would separate them; a ratio cannot.
    const metrics = metricsOf({
      a: [makeSeries('cpu', [10, 10], [20, 20]), makeSeries('latency-90', [20, 20], [60, 60])],
      b: [makeSeries('cpu', [10, 10], [60, 60]), makeSeries('latency-90', [20, 20], [220, 220])],
    });
    const sym = computeChannelSymmetry(metrics, nodesOf('a', 'b'), INJECT_MS);
    // |20-10|/10 = 1 against |60-20|/20 = 2 → 2·1/3; and |60-10|/10 = 5 against |220-20|/20 = 10
    // → 2·5/15, the same number.
    expect(sym.get('a')).toBeCloseTo(2 / 3, 12);
    expect(sym.get('b')).toBeCloseTo(sym.get('a')!, 12);
  });

  it('refuses to answer without an injection instant, like the score it is derived beside', () => {
    const metrics = metricsOf({ v: [makeSeries('cpu', [10, 10], [20, 20])] });
    expect(computeChannelSymmetry(metrics, nodesOf('v'), 0)).toEqual(new Map());
  });

  it('scores only the services in the graph', () => {
    const metrics = metricsOf({
      in: [makeSeries('cpu', [10, 10], [20, 20])],
      out: [makeSeries('cpu', [10, 10], [90, 90])],
    });
    expect([...computeChannelSymmetry(metrics, nodesOf('in'), INJECT_MS).keys()]).toEqual(['in']);
  });
});

// ── computeDualFamilyServices ─────────────────────────────

describe('computeDualFamilyServices', () => {
  // PRISM's shape test as PRESENCE: `dual(v) = hasInternal(v) && Sⁱ(v) > 0 && Sᵉ(v) > 0`. A previous revision
  // enrolled it at weight 0.25 on a sweep with no cell down (RE3 52 → 55 at RE1/RE2 byte-identical), and it
  // moved SockShop's RE3 cell (15 → 18) while leaving TrainTicket's at 15 of 30.
  //
  // The question this block pins is the one the enrolment could not answer: a membership is a CONSTANT bonus,
  // so it can only re-order a cell whose family is a strict subset of the fleet. Where nearly every candidate
  // carries a moving channel in both families the bonus is near-uniform and cannot re-order anything — which
  // is exactly what FSE'26 measured (Top@1 byte-identical at every weight). The `gate` parameter is the
  // membership's POPULATION: a component is a member only when its weaker channel reaches a share of the
  // fleet's strongest dual signal, so the family stays a subset as the fleet grows.

  // Constant baselines make `scale = |mean|`, so the PRISM z-score IS the relative change: 100 → 200 reads 1.
  const STRONG = 'strong'; // Sⁱ = 1.0,   Sᵉ = 1.0 → min 1.0
  const HALF = 'half'; //     Sⁱ = 0.5,   Sᵉ = 0.5 → min 0.5
  const WEAK = 'weak'; //     Sⁱ = 0.1,   Sᵉ = 0.1 → min 0.1
  const EXT_ONLY = 'ext-only'; // Sⁱ = 0, Sᵉ = 1.0 → min 0
  const NO_EXTERNAL = 'no-external'; // Sⁱ = 1.0, no external series at all → min 0
  const NO_INTERNAL = 'no-internal'; // no internal series at all, Sᵉ = 1.0 → min 0, hasInternal false

  const fleet = (): Map<string, readonly TimeSeries[]> =>
    metricsOf({
      [STRONG]: [
        makeSeries('cpu', [100, 100], [200, 200]),
        makeSeries('latency', [100, 100], [200, 200]),
      ],
      [HALF]: [
        makeSeries('cpu', [100, 100], [150, 150]),
        makeSeries('latency', [100, 100], [150, 150]),
      ],
      [WEAK]: [
        makeSeries('cpu', [100, 100], [110, 110]),
        makeSeries('latency', [100, 100], [110, 110]),
      ],
      [EXT_ONLY]: [
        makeSeries('cpu', [100, 100], [100, 100]),
        makeSeries('latency', [100, 100], [200, 200]),
      ],
      [NO_EXTERNAL]: [makeSeries('cpu', [100, 100], [200, 200])],
      // The other absence: telemetry that is external-only. It is not the same statement as "its internal
      // channel did not move", and the strength map records the difference rather than flattening it.
      [NO_INTERNAL]: [makeSeries('latency', [100, 100], [200, 200])],
    });

  const members = (...ids: string[]): Set<ServiceId> => nodesOf(...ids);
  const familyOf = (gate?: number): string[] =>
    [
      ...computeDualFamilyServices(
        fleet(),
        members(STRONG, HALF, WEAK, EXT_ONLY, NO_EXTERNAL, NO_INTERNAL),
        INJECT_MS,
        ...(gate === undefined ? [] : [gate]),
      ),
    ].sort();

  it("reads PRISM's own z-score, NOT the anomaly composition's log-ratio", () => {
    // The statistic fence. The re3-quiet-truth benchmark note asserted that this engine's `Sⁱ`/`Sᵉ` were
    // `log₁₀(1 + ratio)` over a max while PRISM's were z-scores of a mean shift, and made "the difference
    // between those two statistics" the next measurement. The code never had that difference:
    // `computeChannelExtremes` calls `deviationZScore`, which is PRISM's own scorer. This test is the VALUE
    // that falsifies the prose, so the claim cannot come back: a constant baseline of 100 moved to 200 is
    // z = 1 exactly, where `log₁₀(1 + 1)` would be 0.3010.
    const extremes = computeChannelExtremes(fleet(), members(STRONG), INJECT_MS).get(STRONG);
    expect(extremes).toEqual({ internal: 1, external: 1, hasInternal: true, internalRise: 1 });
  });

  it('carries the SIGNED internal extreme beside the magnitude — a fall is not a rise', () => {
    // The magnitude cannot distinguish a cpu/mem series that ROSE (pressure inside the root cause) from
    // one that COLLAPSED (memory released, cpu idle: a victim or an unrelated release). `internalRise`
    // is the positive part of the same signed reading, taken in the same walk.
    const rising = metricsOf({
      v: [makeSeries('cpu', [100, 100], [300, 300]), makeSeries('latency', [100, 100], [200, 200])],
    });
    expect(computeChannelExtremes(rising, members('v'), INJECT_MS).get('v')).toEqual({
      internal: 2,
      external: 1,
      hasInternal: true,
      internalRise: 2,
    });
    const falling = metricsOf({
      v: [makeSeries('mem', [100, 100], [50, 50]), makeSeries('latency', [100, 100], [200, 200])],
    });
    expect(computeChannelExtremes(falling, members('v'), INJECT_MS).get('v')).toEqual({
      internal: 0.5,
      external: 1,
      hasInternal: true,
      internalRise: 0,
    });
    // Both directions on one component: the positive extreme is the largest RISE, not the largest |z|.
    const mixed = metricsOf({
      v: [
        makeSeries('cpu', [100, 100], [200, 200]), // +1
        makeSeries('mem', [100, 100], [40, 40]), // −0.6
        makeSeries('memory_rss', [100, 100], [130, 130]), // +0.3
      ],
    });
    expect(computeChannelExtremes(mixed, members('v'), INJECT_MS).get('v')).toEqual({
      internal: 1,
      external: 0,
      hasInternal: true,
      internalRise: 1,
    });
  });

  it('admits every component with a moving channel in BOTH families, and nothing else', () => {
    expect(familyOf(0)).toEqual([HALF, STRONG, WEAK].sort());
  });

  it('defaults to the ENROLLED gate, and gate 0 is still the membership a previous revision enrolled', () => {
    // The function's default is the shipped constant rather than a literal, so a direct caller receives the
    // family the engine ships. `0` remains the 144 predicate — `min > 0` — and is what an ablation states.
    expect(familyOf()).toEqual(familyOf(DEFAULT_DUAL_FAMILY_GATE));
    expect(familyOf(0)).toEqual([HALF, STRONG, WEAK].sort());
  });

  it('holds only the components within a factor of the fleet maximum, boundary inclusive', () => {
    // min(Sⁱ,Sᵉ) = {1.0, 0.5, 0.1}, so the fleet maximum is 1.0 and the thresholds are the gates themselves.
    expect(familyOf(0.5)).toEqual([HALF, STRONG].sort());
    expect(familyOf(0.75)).toEqual([STRONG]);
    expect(familyOf(1)).toEqual([STRONG]);
  });

  it('never admits a component that fails the axiom, whatever the gate', () => {
    // The gate narrows the family; it cannot widen it past PRISM's own conjunction. An external-only victim
    // has min = 0 and an internal-only survivor has min = 0 — at gate 0 because the conjunction fails, at
    // gate > 0 because a zero can never clear a positive share of a positive maximum.
    for (const gate of [0, 0.01, 0.5, 1]) {
      expect(familyOf(gate)).not.toContain(EXT_ONLY);
      expect(familyOf(gate)).not.toContain(NO_EXTERNAL);
      expect(familyOf(gate)).not.toContain(NO_INTERNAL);
    }
  });

  it('is EMPTY when no component carries a moving channel in both families', () => {
    const metrics = metricsOf({
      [EXT_ONLY]: [
        makeSeries('cpu', [100, 100], [100, 100]),
        makeSeries('latency', [100, 100], [200, 200]),
      ],
    });
    for (const gate of [0, 0.5]) {
      expect(computeDualFamilyServices(metrics, members(EXT_ONLY), INJECT_MS, gate).size).toBe(0);
    }
  });

  it('refuses to answer without an injection instant, like the score it is read beside', () => {
    const ids = members(STRONG, HALF);
    expect(computeDualFamilyServices(fleet(), ids, 0).size).toBe(0);
    expect(computeDualFamilyServices(fleet(), ids, 0, 0.5).size).toBe(0);
  });
});

// ── computeDualFamilyServices: the gate's MODE ────────────

describe('computeDualFamilyServices — gate mode', () => {
  // A previous revision priced the population axis: gate 0.25 buys RE2 +6, RE3 +3 and FSE'26 +3.1 pp for RE1 −5,
  // and the four arms showed the price is a property of the POPULATION while the benefit scales with the
  // weight. The question this block opens is the one two earlier refusals named as a PREREQUISITE — "a
  // per-family normalisation: compare a node's internal shift against the fleet's internal shifts"
  // (the prism-symmetry-mask benchmark note, the self-time-share benchmark note).
  //
  // `min` compares a component's weaker channel against the fleet's best JOINT candidate. That bar collapses
  // when the fleet's extremes live in DIFFERENT components: one service with a huge `cpu` z and another with a
  // huge `latency` z leaves `max min` near the balanced middle. `channel` gives each family its own champion,
  // so the statement becomes PRISM's own — strong in both families, measured against each family's scale.

  // Sⁱ / Sᵉ are set directly by the fixtures below through constant baselines, so `z = |Δmean| / |mean|`.
  const INT_CHAMP = 'internal-champion'; // 10 / 0.1
  const EXT_CHAMP = 'external-champion'; //  0.1 / 10
  const BALANCED = 'balanced'; //            3 / 3

  const split = (): Map<string, readonly TimeSeries[]> =>
    metricsOf({
      [INT_CHAMP]: [
        makeSeries('cpu', [100, 100], [1100, 1100]),
        makeSeries('latency', [100, 100], [110, 110]),
      ],
      [EXT_CHAMP]: [
        makeSeries('cpu', [100, 100], [110, 110]),
        makeSeries('latency', [100, 100], [1100, 1100]),
      ],
      [BALANCED]: [
        makeSeries('cpu', [100, 100], [400, 400]),
        makeSeries('latency', [100, 100], [400, 400]),
      ],
    });

  const ids = (): Set<ServiceId> => nodesOf(INT_CHAMP, EXT_CHAMP, BALANCED);
  const family = (mode: DualFamilyGateMode, gate: number): string[] =>
    [...computeDualFamilyServices(split(), ids(), INJECT_MS, gate, mode)].sort();

  it('is the SAME membership at gate 0 in every mode — the identity is mode-independent', () => {
    // `Sⁱ > 0 && Sᵉ > 0` is the shipped predicate; all three modes reduce to it at 0 because a zero can
    // never clear a non-negative share of a positive maximum (and the `channel-rise` floor is gate-scaled,
    // so it is zero too at gate 0).
    for (const mode of Object.keys(DUAL_FAMILY_GATE_MODES) as DualFamilyGateMode[]) {
      expect(family(mode, 0)).toEqual([BALANCED, EXT_CHAMP, INT_CHAMP].sort());
    }
  });

  it('min-mode sets its bar from the best JOINT candidate; channel-mode from each family’s champion', () => {
    // max min = 3 (the balanced component), so `min` at 0.5 admits it and nothing else. Channel thresholds are
    // 5 and 5 (the two champions' own values), which ADMIT NOTHING here: the balanced component moves 3 and 3.
    expect(family('min', 0.5)).toEqual([BALANCED]);
    expect(family('channel', 0.5)).toEqual([]);
    expect(family('channel', 0.25)).toEqual([BALANCED]);
  });

  it('channel-mode is never WIDER than min-mode at the same gate on a split fleet', () => {
    // The two bars are `gate · max min` and `(gate · max Sⁱ, gate · max Sᵉ)`; since `max min ≤ min(max Sⁱ,
    // max Sᵉ)` the second pair can only exclude more. This is the property the mode buys and its price: a
    // narrower family at the same number, so the two modes are swept on DIFFERENT gates rather than compared
    // at one.
    for (const gate of [0.1, 0.25, 0.5, 0.75]) {
      const min = family('min', gate);
      const channel = family('channel', gate);
      expect(channel.filter((id) => !min.includes(id))).toEqual([]);
    }
  });

  it('every mode keeps PRISM’s conjunction: an external-only or internal-only component is never a member', () => {
    const metrics = metricsOf({
      extOnly: [
        makeSeries('cpu', [100, 100], [100, 100]),
        makeSeries('latency', [100, 100], [1100, 1100]),
      ],
      intOnly: [makeSeries('cpu', [100, 100], [1100, 1100])],
      noInternalAtAll: [makeSeries('latency', [100, 100], [1100, 1100])],
    });
    const set = nodesOf('extOnly', 'intOnly', 'noInternalAtAll');
    for (const mode of Object.keys(DUAL_FAMILY_GATE_MODES) as DualFamilyGateMode[]) {
      for (const gate of [0, 0.1, 0.5]) {
        expect(computeDualFamilyServices(metrics, set, INJECT_MS, gate, mode).size).toBe(0);
      }
    }
  });

  it('exposes the vocabulary and its guard, so a runner cannot parse a typo into a mode', () => {
    expect(Object.keys(DUAL_FAMILY_GATE_MODES).sort()).toEqual(['channel', 'channel-rise', 'min']);
    expect(isDualFamilyGateMode('channel')).toBe(true);
    expect(isDualFamilyGateMode('channel-rise')).toBe(true);
    expect(isDualFamilyGateMode('min')).toBe(true);
    expect(isDualFamilyGateMode('rise')).toBe(false);
    expect(isDualFamilyGateMode('MIN')).toBe(false);
    expect(isDualFamilyGateMode('toString')).toBe(false);
  });
});

// ── computeDualFamilyServices: the internal family RISE ───

describe('computeDualFamilyServices — the internal family rise (channel-rise)', () => {
  // A previous revision. `channel` reads Sⁱ as a MAGNITUDE (`|mean_fault − mean_base| / scale`), so a component
  // whose cpu/mem COLLAPSED after injection (memory released, cpu idle) was paid the dual-family bonus
  // exactly like one whose resource pressure ROSE. PRISM's axiom is about pressure rising INSIDE a root
  // cause; `channel-rise` keeps the `channel` family bars and adds a floor on the member's OWN internal
  // direction — `internalRise ≥ gate · internal`, the positive internal extreme must reach the gate's
  // share of the internal magnitude — while the external family stays two-sided (a boundary metric may
  // legitimately FALL at a root cause, e.g. throughput). Because the floor is added to the membership
  // predicate rather than replacing the champion, `channel-rise` is a strict subset of `channel` at any
  // positive gate, and all modes are the same predicate at gate 0.

  // Constant baselines: z = |Δmean| / |mean|; the sign follows whether the fault window is above or below.
  const RISER = 'riser'; //           cpu 100 → 300 (+2 rise), latency 100 → 200 (1)
  const COLLAPSER = 'collapser'; //   cpu 100 → 20  (−0.8 fall), latency 100 → 300 (2)
  const LOW_RISER = 'low-riser'; //   cpu 100 → 110 (+0.1 rise), latency 100 → 110 (0.1)
  const EXT_FALLER = 'ext-faller'; // cpu 100 → 300 (+2 rise), latency 100 → 20 (−0.8 fall)

  const fleet = (): Map<string, readonly TimeSeries[]> =>
    metricsOf({
      [RISER]: [
        makeSeries('cpu', [100, 100], [300, 300]),
        makeSeries('latency', [100, 100], [200, 200]),
      ],
      [COLLAPSER]: [
        makeSeries('cpu', [100, 100], [20, 20]),
        makeSeries('latency', [100, 100], [300, 300]),
      ],
      [LOW_RISER]: [
        makeSeries('cpu', [100, 100], [110, 110]),
        makeSeries('latency', [100, 100], [110, 110]),
      ],
      [EXT_FALLER]: [
        makeSeries('cpu', [100, 100], [300, 300]),
        makeSeries('latency', [100, 100], [20, 20]),
      ],
    });

  const ids = (): Set<ServiceId> => nodesOf(RISER, COLLAPSER, LOW_RISER, EXT_FALLER);
  const family = (mode: DualFamilyGateMode, gate: number): string[] =>
    [...computeDualFamilyServices(fleet(), ids(), INJECT_MS, gate, mode)].sort();

  it('drops a member whose internal excursion is dominated by a FALL, while the external family stays two-sided', () => {
    // channel, gate 0.25: internal bar 0.25 × 2 = 0.5, external bar 0.25 × 2 = 0.5.
    // COLLAPSER: i = 0.8, ip = 0 → 0 < 0.25 × 0.8 = 0.2 → the rise floor refuses it.
    // RISER and EXT_FALLER have ip = i = 2 ≥ 0.5 → kept. EXT_FALLER's latency FELL with |z| 0.8 ≥ 0.5:
    // the external channel is still read two-sided.
    expect(family('channel', 0.25)).toEqual([COLLAPSER, EXT_FALLER, RISER].sort());
    expect(family('channel-rise', 0.25)).toEqual([EXT_FALLER, RISER].sort());
    expect(family('channel-rise', 0.25)).toContain(EXT_FALLER);
  });

  it('at gate 0 is the SAME membership as channel — the rise floor is gate-scaled', () => {
    // The floor is `gate · internal`: at gate 0 it is zero, so `channel-rise` cannot differ from the 144
    // predicate `Sⁱ > 0 && Sᵉ > 0`, and a collapse is not refused at gate 0 by either mode.
    expect(family('channel', 0)).toEqual([COLLAPSER, EXT_FALLER, LOW_RISER, RISER].sort());
    expect(family('channel-rise', 0)).toEqual(family('channel', 0));
  });

  it('is a STRICT SUBSET of channel at every positive gate (it can only retract the bonus)', () => {
    for (const gate of [0.1, 0.25, 0.5]) {
      const channel = family('channel', gate);
      const rise = family('channel-rise', gate);
      expect(rise.filter((id) => !channel.includes(id))).toEqual([]);
    }
  });

  it('keeps the channel bars, so a huge internal FALL cannot shrink the bar and admit a riser', () => {
    // A noisy baseline makes a collapse read as a huge negative z: mem mean 100.5, std 0.5, fault 0
    // → z = −201. `channel` takes its internal bar from that magnitude (0.25 × 201 = 50.25) and excludes
    // the riser (cpu +2); the rise floor refuses the collapser itself (ip = 0 < 0.25 × 201), and the
    // riser still faces the same bar — so `channel-rise` is EMPTY here. A variant that let the internal
    // champion be the strongest RISE would lower the bar to 0.5 and admit the riser; that variant was
    // measured and refused (the dual-family-gate benchmark note).
    const metrics = metricsOf({
      fall: [
        makeSeries('mem', [100, 101], [0, 0]), // z = −201
        makeSeries('latency', [100, 100], [150, 150]), // 0.5
      ],
      riser: [
        makeSeries('cpu', [100, 100], [300, 300]), // +2
        makeSeries('latency', [100, 100], [200, 200]), // 1
      ],
    });
    const set = nodesOf('fall', 'riser');
    expect([...computeDualFamilyServices(metrics, set, INJECT_MS, 0.25, 'channel')]).toEqual([
      'fall',
    ]);
    expect([...computeDualFamilyServices(metrics, set, INJECT_MS, 0.25, 'channel-rise')]).toEqual(
      [],
    );
  });

  it('holds the rise floor on the member’s own boundary, inclusive at exactly gate × internal', () => {
    // Champion bars: internal 0.25 × 4 = 1, external 0.25 × 4 = 1 (constant baselines, z = Δ/100).
    // All three members clear `channel` (i = 1, e = 2); only the two whose positive internal extreme
    // reaches 0.25 × 1 = 0.25 clear `channel-rise`: `exact` has ip = 0.25 (boundary, inclusive),
    // `below` has ip = 0.2, `pure-fall` has ip = 0.
    const metrics = metricsOf({
      champ: [
        makeSeries('cpu', [100, 100], [500, 500]), // +4
        makeSeries('latency', [100, 100], [500, 500]), // 4
      ],
      exact: [
        makeSeries('cpu', [100, 100], [125, 125]), // +0.25
        makeSeries('mem', [100, 100], [0, 0]), // −1.0
        makeSeries('latency', [100, 100], [300, 300]), // 2
      ],
      below: [
        makeSeries('cpu', [100, 100], [120, 120]), // +0.2
        makeSeries('mem', [100, 100], [0, 0]), // −1.0
        makeSeries('latency', [100, 100], [300, 300]), // 2
      ],
      'pure-fall': [
        makeSeries('mem', [100, 100], [0, 0]), // −1.0
        makeSeries('latency', [100, 100], [300, 300]), // 2
      ],
    });
    const set = nodesOf('champ', 'exact', 'below', 'pure-fall');
    expect([...computeDualFamilyServices(metrics, set, INJECT_MS, 0.25, 'channel')].sort()).toEqual(
      ['below', 'champ', 'exact', 'pure-fall'],
    );
    expect(
      [...computeDualFamilyServices(metrics, set, INJECT_MS, 0.25, 'channel-rise')].sort(),
    ).toEqual(['champ', 'exact']);
  });

  it('keeps PRISM’s conjunction for the rise family: an external-only or internal-only component is never a member', () => {
    const metrics = metricsOf({
      extOnly: [
        makeSeries('cpu', [100, 100], [100, 100]),
        makeSeries('latency', [100, 100], [300, 300]),
      ],
      intOnly: [makeSeries('cpu', [100, 100], [300, 300])],
      noInternalAtAll: [makeSeries('latency', [100, 100], [300, 300])],
    });
    const set = nodesOf('extOnly', 'intOnly', 'noInternalAtAll');
    for (const gate of [0, 0.1, 0.5]) {
      expect(computeDualFamilyServices(metrics, set, INJECT_MS, gate, 'channel-rise').size).toBe(0);
    }
  });

  it('defaults to the ENROLLED mode, which is channel-rise', () => {
    // Behavioural as well as nominal: omitting the mode is the same call as naming channel-rise, and is
    // NOT the same call as the channel ablation.
    const omitted = [...computeDualFamilyServices(fleet(), ids(), INJECT_MS, 0.25)].sort();
    expect(omitted).toEqual(family('channel-rise', 0.25));
    expect(omitted).not.toEqual(family('channel', 0.25));
    expect(omitted).toEqual(family(DEFAULT_DUAL_FAMILY_GATE_MODE, 0.25));
  });
});
