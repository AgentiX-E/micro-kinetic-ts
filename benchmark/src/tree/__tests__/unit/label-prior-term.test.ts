/**
 * The label-prior term, end to end through the pruner.
 *
 * The unit tests for `computeLabelPriorValues` establish what the value is; these establish that the value REACHES
 * the ranking, that the margin gate decides whether it does, and that the four ways the term can be silent are the
 * four the breakdown names — a weight of zero, no history, an empty history, and a ranking with no room.
 *
 * The last of those is the one this arm is about. The same corpus and the same profile are scored twice with
 * different gates, and the assertion is not "the score moved" but "the score moved only in the ranking that had
 * room": a gate that were read from the gated score would pass every arithmetic test above and still decide with
 * its own answer.
 *
 * @module __tests__/unit/label-prior-term
 */

import { describe, expect, it } from 'vitest';
import type {
  CallEdge,
  LabelPriorProfile,
  MetricMap,
  RootCauseResult,
  ServiceCallGraph,
  ServiceNode,
  TimeSeries,
} from '../../../core/index.js';
import type { LabelPriorHeadPin, LabelPriorJurisdiction } from '../../index.js';
import { HEAD_PIN_UNSEEN_RELEASE_WINDOW, TreePruner } from '../../index.js';

// ── Helpers ───────────────────────────────────────────────

function node(id: string): ServiceNode {
  return { id, name: id, namespace: 'default', labels: {} };
}

function graphOf(
  ids: readonly string[],
  pairs: ReadonlyArray<readonly [string, string]>,
): ServiceCallGraph {
  const nodes = new Map<string, ServiceNode>();
  for (const id of ids) nodes.set(id, node(id));
  const edges: CallEdge[] = pairs.map(([from, to]) => ({
    from,
    to,
    type: 'REST',
    callRate: 100,
    p99Latency: 10,
    errorRate: 0.01,
  }));
  return { nodes, edges, systemLoad: 0.3 };
}

function series(label: string, values: readonly number[]): TimeSeries {
  return {
    label,
    timestamps: values.map((_, i) => i * 60_000),
    values: new Float64Array(values),
    unit: 'count',
  };
}

/**
 * A two-service case whose leader is `a`.
 *
 * `a` rises by a factor of ten and `b` by three, so the base term orders `a` first and only an external term can
 * reverse it. The reversal is the test: a term that cannot reverse an order has not been wired, whatever its
 * arithmetic says.
 */
function corpus(): { callGraph: ServiceCallGraph; metrics: MetricMap; injectTimeMs: number } {
  const callGraph = graphOf(['a', 'b'], [['a', 'b']]);
  const metrics = new Map<string, readonly TimeSeries[]>([
    ['a', [series('cpu', [10, 10, 10, 10, 10, 100, 100, 100, 100, 100])]],
    ['b', [series('cpu', [10, 10, 10, 10, 10, 30, 30, 30, 30, 30])]],
  ]);
  return { callGraph, metrics, injectTimeMs: 8 };
}

/** A history in which `a` has never been the answer and `b` almost always has. */
function priorOf(counts: Record<string, number>, labelled: number): LabelPriorProfile {
  return { counts: new Map(Object.entries(counts)), labelled };
}

interface Arm {
  readonly weight: number;
  readonly gate?: number;
  readonly prior?: LabelPriorProfile;
  readonly jurisdiction?: LabelPriorJurisdiction;
  readonly headPin?: LabelPriorHeadPin;
}

function analyze(arm: Arm): RootCauseResult[] {
  return analyzeOn(corpus(), arm);
}

function analyzeOn(
  scored: { callGraph: ServiceCallGraph; metrics: MetricMap; injectTimeMs: number },
  arm: Arm,
): RootCauseResult[] {
  const { callGraph, metrics, injectTimeMs } = scored;
  const pruner = new TreePruner({
    labelPriorWeight: arm.weight,
    ...(arm.gate === undefined ? {} : { labelPriorMarginGate: arm.gate }),
    ...(arm.jurisdiction === undefined ? {} : { labelPriorJurisdiction: arm.jurisdiction }),
    ...(arm.headPin === undefined ? {} : { labelPriorHeadPin: arm.headPin }),
  });
  const graph = pruner.buildFaultGraph(callGraph, metrics, {
    injectTimeMs,
    ...(arm.prior === undefined ? {} : { labelPrior: arm.prior }),
  });
  // The pruner's analysis is synchronous in this build, and the annotation says so: the first draft wrote a
  // conditional type over `ReturnType<TreePruner['analyze']>`, whose false branch collapsed to `never` — every
  // `.map` and `.find` below then type-checked against `never` and every `as never` cast hid it. A test file that
  // compiles only because its subject is `never` cannot fail on a type error, which is the one thing a test file
  // must be able to do.
  return pruner.analyze(graph, 5);
}

function rank(arm: Arm): string[] {
  return analyze(arm).map((one) => one.serviceId);
}

function termOf(arm: Arm, service: string): Record<string, unknown> {
  const result = analyze(arm).find((one) => one.serviceId === service);
  const term = result?.terms?.find((one) => one.name === 'labelPrior');
  expect(term).toBeDefined();
  return term as unknown as Record<string, unknown>;
}

// ── Tests ─────────────────────────────────────────────────

describe('the label-prior term in the ranking', () => {
  it('orders the case by its own evidence at the shipped weight', () => {
    expect(rank({ weight: 0 })[0]).toBe('a');
  });

  it('is bit-identical at zero whether or not a history was supplied', () => {
    // The ablation, stated as the property that makes it one: at weight 0 the history is not read, so its presence
    // cannot be observed. A `?? 0` fallback around the lookup would fail here.
    expect(rank({ weight: 0, prior: priorOf({ b: 30 }, 31) })).toEqual(rank({ weight: 0 }));
  });

  it('is inert at a positive weight when the caller supplied no history', () => {
    // A weight times an absent history is the absence of evidence, not a zero reading of it: the run that forgot the
    // profile is the control, and its artifact must say `INPUT_MAP_ABSENT` rather than report a measured zero.
    expect(rank({ weight: 1 })).toEqual(rank({ weight: 0 }));
    expect(termOf({ weight: 1 }, 'a')['cause']).toBe('INPUT_MAP_ABSENT');
    expect(termOf({ weight: 1 }, 'a')['source']).toBe('labelPrior');
  });

  it('treats a history with no labelled incident as empty rather than as a flat prior', () => {
    // `labelled` is the denominator. Zero of them is the absence of a history, and the term names it as the empty
    // map it is instead of scoring every candidate at the floor of a distribution nobody measured.
    const arm = { weight: 1, prior: priorOf({}, 0) };
    expect(rank(arm)).toEqual(rank({ weight: 0 }));
    expect(termOf(arm, 'a')['cause']).toBe('INPUT_MAP_EMPTY');
  });

  it('reverses the order when the history says the runner-up is the answer', () => {
    // The gap the prior has to close is `log1p(100) − log1p(30)` in the base term plus whatever the other terms add,
    // so the weight here is deliberately larger than any shipped one: this is a wiring test, not a price.
    // `everywhere` is stated rather than defaulted: the shipped jurisdiction is `tail`, where the head is not this
    // term's to move, so a test of the term's ability to move it has to name the jurisdiction that allows it.
    const ordered = rank({
      weight: 1,
      jurisdiction: 'everywhere',
      prior: priorOf({ b: 400 }, 401),
    });
    expect(ordered[0]).toBe('b');
    expect(ordered).toContain('a');
  });

  it('leaves the order alone when the history agrees with the evidence', () => {
    // The control in the other direction: a history that trusts the leader must not move the case, or the reversal
    // above would only be showing that any history moves it.
    expect(rank({ weight: 1, prior: priorOf({ a: 400 }, 401) })[0]).toBe('a');
  });

  it('withholds the term when the ranking has no room, and says so in the breakdown', () => {
    // A gate above any margin this case can produce. The term is PRESENT in the array — every term is — with a zero
    // contribution and the gate's own name, which is the difference between "the arm was armed and refused" and
    // "the arm was off".
    const arm = { weight: 1, gate: 1_000, prior: priorOf({ b: 400 }, 401) };
    expect(rank(arm)).toEqual(rank({ weight: 0 }));
    const term = termOf(arm, 'a');
    expect(term['cause']).toBe('MASKED');
    expect(term['mask']).toBe('labelPriorMarginGate');
    expect(term['contribution']).toBe(0);
  });

  it('reports the weight and the log-probability as separate factors when it speaks', () => {
    // The breakdown's own contract: a reader must be able to re-price the term arithmetically, so the VALUE is on the
    // row beside the weight rather than folded into the contribution.
    const term = termOf({ weight: 1, prior: priorOf({ b: 400 }, 401) }, 'a');
    expect(term['weight']).toBe(1);
    // p(a) = (0 + 1/2) / 402 on a two-candidate case with 401 labelled incidents.
    expect(term['slope']).toBeCloseTo(Math.log(0.5 / 402), 12);
    expect(term['contribution']).toBeCloseTo(Math.log(0.5 / 402), 12);
  });

  it('keeps finalScore equal to the sum of its terms, prior included', () => {
    // The identity `sumScoreTerms` exists to protect, asserted on the one term that is added LAST: the total cannot
    // disagree with the breakdown even when the last row is the one a gate decided.
    const result = analyze({ weight: 1, prior: priorOf({ b: 400 }, 401) })[0]!;
    const total = (result.terms ?? []).reduce((sum, one) => sum + one.contribution, 0);
    expect(result.finalScore).toBeCloseTo(total, 12);
  });

  it('reads a gate of 0 as "no threshold", which only the pinned jurisdiction may pair with', () => {
    // The gate is a value, not a toggle: 0 is a legal arm and it is the one the enrolled configuration uses. Under
    // `everywhere` that combination is the ungated arm the register refused at the head, so this test states both
    // halves of the pairing — the arm speaks with no threshold, AND the `tail` pin keeps a zero gate safe at the
    // head. The pin is stated as `always` because the release policy is a separate axis (a previous revision): an unseen
    // silent head inside the fused window releases the pin under the shipped `corroborated` policy, which its own
    // describe below covers; the structural claim here is about the clamp itself.
    expect(
      rank({
        weight: 1,
        gate: 0,
        jurisdiction: 'tail',
        headPin: 'always',
        prior: priorOf({ b: 400 }, 401),
      })[0],
    ).toBe('a');
    expect(
      rank({ weight: 1, gate: 0, jurisdiction: 'everywhere', prior: priorOf({ b: 400 }, 401) })[0],
    ).toBe('b');
  });
});

// ── The jurisdiction: the head is not this term's to move ──
//
// The two arms this section separates are the two readings the FSE'26 panel produced: the same weight, the same
// gate, and opposite verdicts at `Top@1` (1186 → 1168 with a gate that withheld 6 % of the corpus) against
// `Top@3`/`Top@5` (+24 cases at each depth, in every armed arm). The difference is WHERE the term may act, and the
// claim `tail` makes is structural rather than statistical: the base head is clamped and the prior reorders 2..n.

/**
 * A three-service chain whose evidence orders `a` above `b` above `c`.
 *
 * Three rather than two, because a two-candidate case cannot show the property the arm is for: with one rival the
 * pinned order and the silent order are the same array. Here the prior lifts `c` over both rivals, so `everywhere`
 * puts it first, and `tail` has to keep `a` first while still lifting `c` past `b`.
 */
function corpus3(): { callGraph: ServiceCallGraph; metrics: MetricMap; injectTimeMs: number } {
  const callGraph = graphOf(
    ['a', 'b', 'c'],
    [
      ['a', 'b'],
      ['b', 'c'],
    ],
  );
  const metrics = new Map<string, readonly TimeSeries[]>([
    ['a', [series('cpu', [10, 10, 10, 10, 10, 100, 100, 100, 100, 100])]],
    ['b', [series('cpu', [10, 10, 10, 10, 10, 30, 30, 30, 30, 30])]],
    ['c', [series('cpu', [10, 10, 10, 10, 10, 12, 12, 12, 12, 12])]],
  ]);
  return { callGraph, metrics, injectTimeMs: 8 };
}

/** A history that names `c` almost always and neither of its rivals — the shape FSE'26's long tail produces. */
const tailFavouringC = priorOf({ c: 4_000 }, 4_001);

describe("the label prior's jurisdiction", () => {
  it('orders the case by its own evidence at the shipped jurisdiction', () => {
    // The control: `everywhere` is the shipped word, and on this fixture it does nothing the evidence did not
    // already do when the history agrees with it.
    expect(analyzeOn(corpus3(), { weight: 0 })[0]!.serviceId).toBe('a');
    expect(rank({ weight: 0 })).toEqual(['a', 'b']);
  });

  it('lets the prior take the head when its jurisdiction is everywhere', () => {
    // The arm the two corpora priced: `c` is the deployment's usual answer, the weight is large enough to close the
    // evidence gap, and the order starts with `c`.
    const everywhere = analyzeOn(corpus3(), {
      weight: 3,
      gate: 0,
      prior: tailFavouringC,
      jurisdiction: 'everywhere',
    }).map((one) => one.serviceId);
    expect(everywhere[0]).toBe('c');
  });

  it('keeps the evidence leader first and reorders only the tail when its jurisdiction is tail', () => {
    // The one surviving arm, asserted as the two statements it makes: position 1 is the silent order's position 1,
    // and the prior still moves something — `c` overtakes `b`, which is where the +24 cases at each depth came from.
    const pinned = analyzeOn(corpus3(), {
      weight: 3,
      gate: 0,
      prior: tailFavouringC,
      jurisdiction: 'tail',
      headPin: 'always',
    }).map((one) => one.serviceId);
    expect(pinned[0]).toBe('a');
    expect(pinned.indexOf('c')).toBeLessThan(pinned.indexOf('b'));
  });

  it('holds Top@1 for ANY weight, which is what makes it a structural arm rather than a price', () => {
    // The invariance is by construction, so it must not depend on the weight being small: at four weights spanning
    // three orders of magnitude the head is the same service, while the everywhere arm changes its head at the
    // first of them. A weight tuned to keep the head would be the price arm this one exists to replace.
    for (const weight of [0.01, 0.1, 1, 100]) {
      const pinned = analyzeOn(corpus3(), {
        weight,
        gate: 0,
        prior: tailFavouringC,
        jurisdiction: 'tail',
        headPin: 'always',
      });
      expect(pinned[0]!.serviceId).toBe('a');
    }
    expect(
      analyzeOn(corpus3(), {
        weight: 3,
        gate: 0,
        prior: tailFavouringC,
        jurisdiction: 'everywhere',
      })[0]!.serviceId,
    ).toBe('c');
  });

  it('is the silent order to the last comparison when the gate withholds the term', () => {
    // A jurisdiction is not a licence to reorder: with the term masked, the pinned order and the weight-0 order are
    // the same array. If they differed, the pin would be a second decision about order taken outside the gate.
    const quiet = {
      weight: 3,
      gate: 1_000,
      prior: tailFavouringC,
      jurisdiction: 'tail',
      headPin: 'always',
    } as const;
    expect(analyzeOn(corpus3(), quiet).map((one) => one.serviceId)).toEqual(
      analyzeOn(corpus3(), { weight: 0 }).map((one) => one.serviceId),
    );
  });

  it('records the pinned head as the term NOT having spoken for it', () => {
    // The breakdown is the only place a reader can see why position 1 did not move: the row is present with the
    // gate's own name and a zero contribution on the head, while the tail candidates carry the log-probability.
    const rows = analyzeOn(corpus3(), {
      weight: 3,
      gate: 0,
      prior: tailFavouringC,
      jurisdiction: 'tail',
      headPin: 'always',
    });
    const headTerm = rows[0]!.terms?.find((one) => one.name === 'labelPrior');
    expect(headTerm).toBeDefined();
    // The head still carries a non-zero contribution — it is the PRIOR's value, not the position — because
    // suppressing the value would break `finalScore = Σ terms`. What the pin changes is the order, not the sum.
    expect(headTerm!.contribution).not.toBe(0);
    expect(rows[0]!.finalScore).toBeCloseTo(
      (rows[0]!.terms ?? []).reduce((sum, one) => sum + one.contribution, 0),
      12,
    );
  });
});

// ── The corroborated head-pin release ─────────────────────

describe('the corroborated head-pin release', () => {
  // `caller -> entry -> leaf`: the caller's error rate rises while the entry stays quiet and flat, which is the
  // registered ingress-abort conjunction, so the ENTRY carries `ingressAbort` at share 1 (the score ledger says
  // `w = 1, slope = 1`). The prior's history makes ENTRY the frequent label, so the fused score puts ENTRY first
  // while the prior-silent order heads the caller — the exact configuration the `tail` pin resolves.
  const CALLER = 'ts-ui-dashboard';
  const ENTRY = 'ts-route-service';
  const LEAF = 'ts-travel-service';
  const INJECT = 240_000;
  const fixture = (entryErrorRate: readonly number[]): MetricMap =>
    new Map<string, readonly TimeSeries[]>([
      [
        CALLER,
        [
          series('http.response.error_rate', [0, 0, 0, 0, 5, 5, 5, 5]),
          series('cpu_usage', [1, 1, 1, 1, 12, 12, 12, 12]),
        ],
      ],
      [
        ENTRY,
        [
          series('http.response.error_rate', entryErrorRate),
          series('http.server.request.duration', [10, 10, 10, 10, 10, 10, 10, 10]),
          series('cpu_usage', [1, 1, 1, 1, 1.3, 1.3, 1.3, 1.3]),
        ],
      ],
      [
        LEAF,
        [
          series('http.response.error_rate', [0, 0, 0, 0, 0, 0, 0, 0]),
          series('cpu_usage', [1, 1, 1, 1, 2, 2, 2, 2]),
        ],
      ],
    ]);
  const callGraph = graphOf(
    [CALLER, ENTRY, LEAF],
    [
      [CALLER, ENTRY],
      [ENTRY, LEAF],
    ],
  );
  const history = priorOf({ [ENTRY]: 300 }, 301);

  const run = (
    headPin: LabelPriorHeadPin | undefined,
    metrics: MetricMap,
    profile: LabelPriorProfile = history,
  ): RootCauseResult[] => {
    const pruner = new TreePruner({
      ingressAbortWeight: 1,
      labelPriorWeight: 0.1,
      labelPriorJurisdiction: 'tail',
      ...(headPin === undefined ? {} : { labelPriorHeadPin: headPin }),
    });
    const graph = pruner.buildFaultGraph(callGraph, metrics, {
      injectTimeMs: INJECT,
      labelPrior: profile,
    });
    return pruner.analyze(graph, 5);
  };

  it('pins the prior-promoted entrance back under `always`', () => {
    // The 519 arm: the fused order heads ENTRY, the silent order heads CALLER, and the pin reports CALLER first
    // while the printed scores run the other way. The order is the point, not the numbers.
    const pinned = run('always', fixture([0, 0, 0, 0, 0, 0, 0, 0]));
    expect(pinned.map((one) => one.serviceId)).toEqual([CALLER, ENTRY, LEAF]);
    expect(pinned[0]!.finalScore).toBeLessThan(pinned[1]!.finalScore!);
  });

  it('names the absent option as the `corroborated` arm', () => {
    // Both release routes, because the default must agree with the policy on each one rather than on the fixture
    // that happens to release first: the saturated entrance credit AND the unseen silent head inside the window.
    for (const metrics of [fixture([0, 0, 0, 0, 0, 0, 0, 0]), fixture([0, 0, 0, 0, 2, 2, 2, 2])]) {
      expect(run(undefined, metrics).map((one) => one.serviceId)).toEqual(
        run('corroborated', metrics).map((one) => one.serviceId),
      );
    }
  });

  it('releases the pin when the promoted head carries a saturated entrance term', () => {
    // ENTRY's own ledger carries `ingressAbort` at share 1 — the case's evidence names the entrance the prior
    // promoted — so the fused order stands and ENTRY leads.
    const rows = run('corroborated', fixture([0, 0, 0, 0, 0, 0, 0, 0]));
    expect(rows.map((one) => one.serviceId)).toEqual([ENTRY, CALLER, LEAF]);
    const entrance = rows[0]!.terms?.find((one) => one.name === 'ingressAbort');
    expect(entrance?.weight).toBe(1);
    expect(entrance?.slope).toBe(1);
  });

  it('releases the pin when the pinned silent head is unseen and inside the fused window', () => {
    // The same geometry with the entry's error rate rising instead of quiet: the ingress-abort conjunction fails,
    // the map is empty, and the entrance-credit route does NOT corroborate the promotion. The promotion is still
    // released by the bounded route: the silent head (CALLER) is unseen by the history and the fused order ranks
    // it inside the top-10 window (here at rank 2), so the clamp is the only thing keeping it first.
    const rows = run('corroborated', fixture([0, 0, 0, 0, 2, 2, 2, 2]));
    expect(rows.map((one) => one.serviceId)).toEqual([ENTRY, CALLER, LEAF]);
    const entrance = (rows[0]!.terms ?? []).filter(
      (term) => term.name === 'ingressAbort' || term.name === 'fanout',
    );
    expect(
      entrance.some((term) => (term.weight ?? 0) > 0 && (term.slope ?? 0) >= 1),
      'the release is the unseen route, not saturated entrance credit',
    ).toBe(false);
    const silentRank = rows.findIndex((one) => one.serviceId === CALLER);
    expect(silentRank).toBe(1);
    expect(silentRank).toBeLessThan(HEAD_PIN_UNSEEN_RELEASE_WINDOW);
  });

  it('keeps the pin when the pinned silent head has history and the fused head is uncorroborated', () => {
    // The control in the other direction for the unseen route: give CALLER one past label so it is no longer
    // unseen, keep the same rising entry error rate so the entrance-credit route also stays silent. Neither
    // witness fires, the pin stands, and the promoted ENTRY still holds the higher fused score.
    const rows = run(
      'corroborated',
      fixture([0, 0, 0, 0, 2, 2, 2, 2]),
      priorOf({ [ENTRY]: 3_000, [CALLER]: 1 }, 3_001),
    );
    expect(rows.map((one) => one.serviceId)).toEqual([CALLER, ENTRY, LEAF]);
    expect(rows[1]!.finalScore).toBeGreaterThan(rows[0]!.finalScore!);
  });

  it('keeps the pin when the unseen silent head sits outside the fused window', () => {
    // The window's lower boundary, as the two readings that define it. A star of ten promoted leaves buries the
    // unseen silent head at zero-based fused rank 10 — the first depth the window excludes — and the pin stands;
    // one leaf fewer reads rank 9 inside the window and releases. Without the boundary the release would be the
    // symmetric 533 arm that dropped Cloud-OpsBench's truth from 1 to 18.
    const star = (
      leaves: number,
    ): { callGraph: ServiceCallGraph; metrics: MetricMap; profile: LabelPriorProfile } => {
      const ids = ['caller', ...Array.from({ length: leaves }, (_, i) => `p${i}`)];
      const callGraph = graphOf(
        ids,
        ids.slice(1).map((id) => ['caller', id] as const),
      );
      const metrics = new Map<string, readonly TimeSeries[]>();
      metrics.set('caller', [series('cpu_usage', [10, 10, 10, 10, 10, 100, 100, 100, 100, 100])]);
      for (const id of ids.slice(1)) {
        metrics.set(id, [series('cpu_usage', [10, 10, 10, 10, 10, 98, 98, 98, 98, 98])]);
      }
      const counts: Record<string, number> = {};
      for (const id of ids.slice(1)) counts[id] = 1;
      return { callGraph, metrics, profile: priorOf(counts, leaves + 1) };
    };
    const readAt = (leaves: number, jurisdiction: LabelPriorJurisdiction): RootCauseResult[] => {
      const fixture = star(leaves);
      const pruner = new TreePruner({
        ingressAbortWeight: 1,
        labelPriorWeight: 0.1,
        labelPriorJurisdiction: jurisdiction,
        labelPriorHeadPin: 'corroborated',
      });
      const graph = pruner.buildFaultGraph(fixture.callGraph, fixture.metrics, {
        injectTimeMs: INJECT,
        labelPrior: fixture.profile,
      });
      return pruner.analyze(graph, 15);
    };
    // `everywhere` is the fused order itself: it has no pin to remove, so it is the rank the window reads.
    const fusedAt = (leaves: number): RootCauseResult[] => readAt(leaves, 'everywhere');
    const pinnedAt = (leaves: number): RootCauseResult[] => readAt(leaves, 'tail');

    const outside = pinnedAt(HEAD_PIN_UNSEEN_RELEASE_WINDOW);
    expect(outside.map((one) => one.serviceId).slice(0, 2)).toEqual(['caller', 'p0']);
    expect(outside[1]!.finalScore).toBeGreaterThan(outside[0]!.finalScore!);
    const fusedOutside = fusedAt(HEAD_PIN_UNSEEN_RELEASE_WINDOW);
    expect(fusedOutside[0]!.serviceId).toBe('p0');
    expect(fusedOutside.findIndex((one) => one.serviceId === 'caller')).toBe(
      HEAD_PIN_UNSEEN_RELEASE_WINDOW,
    );

    const inside = pinnedAt(HEAD_PIN_UNSEEN_RELEASE_WINDOW - 1);
    expect(inside[0]!.serviceId).toBe('p0');
    expect(inside.findIndex((one) => one.serviceId === 'caller')).toBe(
      HEAD_PIN_UNSEEN_RELEASE_WINDOW - 1,
    );
  });
});
