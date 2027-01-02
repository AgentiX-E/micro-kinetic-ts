import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { RCAConfiguration } from '../../config-space.js';
import { DEFAULT_CONFIG, RANKING_AXES } from '../../config-space.js';
import {
  HELD_AT_ENGINE_DEFAULT,
  UNPASSED_SECOND_ARGUMENT,
  configToPrunerOptions,
  configToTopologyConfig,
  createDefaultEngine,
  createEngineWithConfig,
  formatEngineConfigLine,
} from '../../integration.js';

describe('configToPrunerOptions', () => {
  it('should map decayAlpha', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      continuous: { ...DEFAULT_CONFIG.continuous, decayAlpha: 0.9 },
    };
    const opts = configToPrunerOptions(cfg);
    expect(opts.decayAlpha).toBe(0.9);
  });

  it('should map pruneEpsilon', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      continuous: { ...DEFAULT_CONFIG.continuous, pruneEpsilon: 0.005 },
    };
    const opts = configToPrunerOptions(cfg);
    expect(opts.pruneEpsilon).toBe(0.005);
  });

  it('should map enableCollisionAggregation', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      discrete: { ...DEFAULT_CONFIG.discrete, enableCollisionAggregation: false },
    };
    const opts = configToPrunerOptions(cfg);
    expect(opts.enableCollisionAggregation).toBe(false);
  });

  it('should set criticalLoadThreshold to 0.7', () => {
    const opts = configToPrunerOptions(DEFAULT_CONFIG);
    expect(opts.criticalLoadThreshold).toBe(0.7);
  });

  it('should default missing riseWeight, traceWeight and prismWeight to 0', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      ranking: {
        sourceWeight: 0,
        temporalWeight: 0,
        collisionWeight: 0,
        topoWeight: 0,
        logWeight: 1.0,
      },
    };
    const opts = configToPrunerOptions(cfg);
    expect(opts.riseWeight).toBe(0);
    expect(opts.traceWeight).toBe(0);
    expect(opts.prismWeight).toBe(0);
  });
});

describe('configToTopologyConfig', () => {
  it('should map temporalBonus', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      continuous: { ...DEFAULT_CONFIG.continuous, temporalBonus: 0.25 },
    };
    const tc = configToTopologyConfig(cfg);
    expect(tc.temporalBonus).toBe(0.25);
  });

  it('should map defaultWeight', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      continuous: { ...DEFAULT_CONFIG.continuous, defaultWeight: 0.1 },
    };
    const tc = configToTopologyConfig(cfg);
    expect(tc.defaultWeight).toBe(0.1);
  });

  it('should map baselineStrategy', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      discrete: { ...DEFAULT_CONFIG.discrete, baselineStrategy: 'q25' },
    };
    const tc = configToTopologyConfig(cfg);
    expect(tc.baselineStrategy).toBe('q25');
  });

  it('should map correlationMethod', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      discrete: { ...DEFAULT_CONFIG.discrete, correlationMethod: 'spearman' },
    };
    const tc = configToTopologyConfig(cfg);
    expect(tc.correlationMethod).toBe('spearman');
  });

  it('should map useTemporalCausality', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      discrete: { ...DEFAULT_CONFIG.discrete, useTemporalCausality: false },
    };
    const tc = configToTopologyConfig(cfg);
    expect(tc.useTemporalCausality).toBe(false);
  });

  it('should always set minDataPoints to 3', () => {
    const tc = configToTopologyConfig(DEFAULT_CONFIG);
    expect(tc.minDataPoints).toBe(3);
  });

  it('should always set adaptiveDecay to true', () => {
    const tc = configToTopologyConfig(DEFAULT_CONFIG);
    expect(tc.adaptiveDecay).toBe(true);
  });
});

describe('createEngineWithConfig', () => {
  it('should create a TreePruner with custom config', () => {
    const cfg: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      continuous: {
        ...DEFAULT_CONFIG.continuous,
        decayAlpha: 0.92,
        pruneEpsilon: 0.0001,
      },
    };
    const engine = createEngineWithConfig(cfg);
    expect(engine).toBeDefined();
    // Should not throw
    expect(() => engine).not.toThrow();
  });

  it('should create with DEFAULT_CONFIG', () => {
    const engine = createEngineWithConfig(DEFAULT_CONFIG);
    expect(engine).toBeDefined();
  });
});

describe('createDefaultEngine', () => {
  it('should create engine without throwing', () => {
    const engine = createDefaultEngine();
    expect(engine).toBeDefined();
  });
});

/**
 * The members of `TreePrunerOptions`, read from the engine's own source.
 *
 * LOCAL, and the duplication is named rather than hidden: the benchmark guards in this repository parse the
 * same interface to hold THEIR forwarded sets to it, and this one parses it to hold the OPTIMIZER's mapping
 * to it. Three readers of one declaration is a smell, and the durable answer is a shared test module — which
 * this monorepo has no home for, because the boundary it would cross is a package one. Until then the
 * alternative is worse: a hand-maintained list of the engine's options inside a test, which is exactly what
 * the shipped-declaration census was written to delete.
 *
 * @returns The engine's first-argument field names, own and inherited.
 */
function engineOptionMembers(): string[] {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const read = (path: string, name: string): { own: string[]; base?: string } => {
    const text = readFileSync(resolve(root, path), 'utf8');
    const m = new RegExp(
      `export interface ${name}\\s*(?:extends\\s+([A-Za-z]+))?\\s*\\{([\\s\\S]*?)\\n\\}`,
    ).exec(text);
    expect(m, `${name} is declared in ${path}`).not.toBeNull();
    return {
      own: [...m![2]!.matchAll(/^\s{2}(?:readonly\s+)?([A-Za-z][A-Za-z0-9]*)\??:\s*[^;]+;/gm)].map(
        (mm) => mm[1]!,
      ),
      base: m![1],
    };
  };
  const derived = read('./src/tree/pruning/pruner.ts', 'TreePrunerOptions');
  expect(derived.base, 'the engine option type extends the core one').toBe('RCAEngineOptions');
  const core = read('./src/core/types/faults.ts', derived.base!);
  const all = [...derived.own, ...core.own];
  expect(all.length, 'the option surface is populated').toBeGreaterThan(20);
  return all;
}

describe('the optimizer mapping states what it does NOT set', () => {
  it('maps only fields the engine declares, and accounts for every other one', () => {
    // The defect this guards: a field the mapping does not set is not absent from the run, it INHERITS the
    // engine's default — and the artifact that read this mapping's result named seven of the twenty-seven
    // options the engine was built with. The partition below is what makes that impossible to repeat
    // silently: a field is either mapped, or named here with a reason.
    const mapped = Object.keys(configToPrunerOptions(DEFAULT_CONFIG));
    const held = Object.keys(HELD_AT_ENGINE_DEFAULT);
    const all = engineOptionMembers();
    for (const key of mapped) {
      expect(all, `${key} is not a TreePrunerOptions member`).toContain(key);
    }
    for (const key of held) {
      expect(all, `${key} is not a TreePrunerOptions member`).toContain(key);
      expect(mapped, `${key} is both mapped and held`).not.toContain(key);
    }
    // The partition, both directions: nothing mapped is unaccounted for, and nothing the engine declares is
    // left neither mapped nor held.
    expect([...mapped, ...held].sort()).toEqual([...all].sort());
    // Non-vacuity on both sides, because a partition of one empty set against everything else passes while
    // classifying nothing.
    expect(mapped.length).toBeGreaterThan(8);
    expect(held.length).toBeGreaterThan(8);
  });

  it('gives every held field a reason, and asserts the exact set', () => {
    // The exact set is asserted so a field that starts being searched — or stops — has to be moved here on
    // purpose, and the reason floor keeps "held" from being a synonym for "forgotten".
    for (const [field, reason] of Object.entries(HELD_AT_ENGINE_DEFAULT)) {
      expect(reason.length, `${field}'s reason`).toBeGreaterThan(40);
    }
    expect(Object.keys(HELD_AT_ENGINE_DEFAULT).sort()).toEqual([
      // A previous revision: the corroborated-callee arm. Held at its shipped `off` for the containment pass's reason:
      // it reorders a pair rather than resizing a term, and its arm is declined (the resource-corroboration benchmark note).
      'calleeResourcePromotion',
      'containmentMargin',
      'containmentOrder',
      // A previous revision: the UNIT the containment pass compares a pair in. Held for the reason the two fields above
      // are — band widths and channel units are two claims about the same pair (a relative deviation against a
      // propagated delay), so a continuous search has nothing to interpolate and a dispatch has everything to say.
      'containmentScale',
      // A previous revision: the containment pass's SOURCE SCREEN. Held for the reason the unit is — whether the callee
      // moved on its own account is a yes/no the band already answers, so there is no coefficient in it.
      'containmentSourceScreen',
      'decayBeta',
      'defaultTopK',
      'dualFamilyGate',
      'dualFamilyGateMode',
      'dualFamilyWeight',
      'edgeLatency',
      // A previous revision: the emission term, held at the self-time term's reason — shipped OFF, and REFUSED at the
      // weight it was measured at (the emission-intensity benchmark note), so there is no coefficient here for a
      // continuous search to move and an arm for it to interpolate toward.
      'emissionWeight',
      // A previous revision: the error containment order, the error-channel mirror of the containment pass. Held for
      // the containment order's reason: it moves an adjacent pair rather than resizing a term, and its golden
      // RCAEval readback has not run, so the search holds the engine default.
      'errorContainment',
      // A previous revision: the direction term's BAR and the share it is made of. Held for the reason the dual-family
      // gate mode above is held — a search interpolates coefficients, and these two pick WHICH rise a fixed
      // weight may act on, so there is nothing between `absolute` and a share of a case's own champion.
      // A previous revision: the credit the bar scales. Held for the reason the bar is — it picks HOW MUCH of a
      // fixed weight the evidence buys rather than moving the weight, so there is nothing for a search to
      // interpolate between `constant` and `proportional`.
      'failedEdgeCredit',
      // A previous revision: the failed-edge PARTITION and its membership rule. Held for the emission weight's
      // reason — the partition ships OFF and is REFUSED at the reading it was measured at (−170 on the corpus,
      // The failed-edge-jurisdiction benchmark note), so there is no fusion coefficient for a search to move; and
      // `credited | unexplained` is a population of candidates rather than a magnitude, exactly like the
      // normalisation above.
      'failedEdgeFirst',
      'failedEdgeFirstScope',
      'failedEdgeGateMode',
      'failedEdgeGateShare',
      // A previous revision: the margin bar's OWN share. Held for the gate share's reason and separated from it
      // because the two are fractions of two different maxima; keeping them in one field made the margin
      // default unreachable and let a run compare against 0.5 while the file said 0.3.
      'failedEdgeMarginShare',
      'failedEdgeMinRecords',
      'failedEdgeMode',
      // A previous revision: the MUTUAL-PAIR rule. Held for the credit's reason — it decides whether both charges of
      // a pair exist, not how large one of them is, so a search has nothing to interpolate between `credit` and
      // `drop`.
      'failedEdgeMutualRule',
      // A previous revision: the OVERRIDE rule. Held for the mutual rule's reason — it removes a candidate rather than
      // resizing one, so there is nothing for the search to interpolate between `override` and `return-path`.
      'failedEdgeOverrideRule',
      'failedEdgeWeight',
      // A previous revision: the outlier baseline's weight, its aggregate and the profile both read. The weight is
      // held at 0 for the reason `emissionWeight` above is held at its arm — the record measured one case on
      // 130 and a dose-response that turns over past 0.3, so there is no coefficient here whose benefit is
      // established. The other two are held for the reasons every discrete axis here is: `rarest` and
      // `dominant` are different populations of evidence rather than two magnitudes, and the profile is a
      // corpus artifact a mapping cannot synthesise.
      // A previous revision: the SECOND relational pass — the failure-flow order. Held for the containment order's
      // reason: it moves a pair rather than resizing a term, and its measured arm carries one regression, so
      // there is no coefficient for a search to interpolate and no arm to interpolate toward.
      'failureAttribution',
      'failureContainment',
      // A previous revision: the REACH of the pass above. Held for the reading's reason one step out — the three states
      // are three populations of candidate pairs, not three magnitudes, so there is nothing for a search to
      // interpolate and a coefficient would report an average of three orderings.
      'failureContainmentScope',
      'fanoutLatencyWeight',
      'faultFreeProfile',
      'faultFreeSelection',
      'faultFreeWeight',
      'filesystemRiseWeight',
      'ingressAbortWeight',
      // A previous revision: the label prior's price and its margin, held rather than searched. The price is held
      // because the term's input is a per-CASE history — a weight is only meaningful against the profile it
      // prices, and this search space carries no profile at all. The gate is held for the reason every gate above
      // is: it picks WHERE the term is spent, which is a population of rankings rather than a coefficient.
      // The label-prior benchmark note is the owner of both.
      // A previous revision added the third name: the JURISDICTION, which picks a POSITION in the reported order rather
      // than a magnitude. Held for the gate's reason one step stronger — a search interpolating between
      // `everywhere` and `tail` would be averaging two orders rather than two coefficients.
      'labelPriorHeadPin',
      'labelPriorJurisdiction',
      'labelPriorMarginGate',
      'labelPriorWeight',
      // A previous revision: the baseline-shrink pseudocount. Held for the same reason as the shape below: a
      // calibration of the FSE26 runner's edge ratios, while the golden RCAEval search reads the engine default 0.
      'latBaselineShrinkMs',
      // A previous revision: the latency credit's SHAPE. Held for the jurisdiction's reason one level down — it is
      // a curve over the same share rather than a coefficient, so a search has nothing to interpolate.
      'latCreditShape',
      'latFloorJurisdiction',
      'latMinRise',
      'latWeight',
      // A previous revision/545: the latency-magnitude term, enrolled at 0.2 in 545 (719/735 = 97.82 %); held at the
      // shipped value rather than searched — a calibrated prior on a golden-channel amplitude.
      'latencyMagnitudeWeight',
      // A previous revision: the excursion LICENCE, held on the containment order's structural rule — it decides
      // whether a silent-interface pair may be inverted, not how much any term weighs, so there is nothing
      // for a coefficient search to interpolate.
      'licenseByExcursion',
      // A previous revision: the SCALE the log signal is measured on. Held for the mutual rule's reason, one step
      // further out — it does not resize a term either, it decides how strong the evidence a weight multiplies
      // is, so tuning the two together would report a coefficient against a moving unit.
      'logNormalisation',
      'logSignalMode',
      'logTransferWeight',
      'maxCycles',
      'maxPropagationDepth',
      // A previous revision: the callee's absolute noise floor on leaving its band. A dispatch constant on the same
      // structural rule as the containment pass, not a fusion coefficient, so the search cannot move it.
      'minCalleeExcursion',
      // A previous revision: the relative-gain guard on the same pairwise comparison. A dispatch constant selecting
      // which caller/callee pairs the band arm may invert, not a fusion coefficient.
      'minCalleeRelativeGain',
      'onsetShape',
      // A previous revision: the pod-state corroboration term. Held at the engine default for the reason every
      // dispatch axis here is held — the term reads a 0/1 STATE transition and pays the share of channels that
      // crossed the boundary, so what its weight buys is one number per arm (the pod-state-term benchmark note owns the
      // sweep) and not a coefficient a continuous search can interpolate.
      'podStateWeight',
      // A previous revision: the SET the ranking covers. Held for the reason every axis here is held — a search
      // interpolates over coefficients, and this field picks a POPULATION, so its two values have different
      // denominators and nothing to interpolate between them.
      'poolAdmission',
      'poolMetricPenaltyWeight',
      'prismPooling',
      // A previous revision: the restart-evidence weight. Held for the log-evidence term's reason — a binary share
      // over the log stream lifecycle channel, which the golden search does not assemble with the filter the
      // term was measured under.
      'restartWeight',
      // A previous revision: the base term's SHAPE. Held for the reason every dispatch axis here is held — it
      // selects which curve the base term reads, so a continuous search has nothing to interpolate; its
      // arm is decided by a paired identity-gated screen (the base-anomaly-screen benchmark note).
      'selfAnomalyShape',
      'selfAnomalyWeight',
      // The scale beside the weight, for the reason `logNormalisation` is held: it is a different question from
      // how much weight the term carries, and the two readings are different populations of evidence.
      'selfTimeScope',
      'selfTimeWeight',
      // The statistic beside the weight, held for `selfTimeScope`'s reason.
      'stabilityScope',
      'stabilityWeight',
      // A previous revision: the τ propagation-support term and its time constant, held at the shipped OFF
      // weight 0 and the TreeRCAEngine value 1000 ms until a paired A/B earns the term.
      'tauMs',
      'tauWeight',
      // The deduction's four fields, in code-unit order: `C` before `D`, so the closure heads the family.
      'topoClosure',
      'topoDiscount',
      // `sort()` is code-unit order, so `G` precedes `S` — the list is the sorted key set, not the order the
      // record declares them in.
      'topoDiscountGate',
      'topoDiscountScope',
      // A previous revision: the deduction's fifth question — on WHAT EVIDENCE an edge may carry a charge. Held for
      // the scope's reason one step further out: the field names a threshold AND the quantity it is divided by,
      // so `absolute` and `inbound` are two admission rules rather than two settings of one, and a search
      // interpolating between them would be averaging two populations of evidence. Both are measured and refused
      // (the topo-edge-explained benchmark note), so there is also no coefficient here whose benefit is established.
      'topoEdgeRise',
      // The deduction's FIFTH member and the second to sort before `topoDiscountScope`: `topoPrecedence` is a
      // relation in time between two nodes, held for the same reason the four above it are — it names an
      // operator, not a coefficient a continuous search can interpolate.
      'topoPrecedence',
      'traceSkipsLeader',
      'useTwoHopDecay',
      'victimWeight',
    ]);
  });

  it('records that the engine\u2019s second argument is never passed, and that the base is the shipped one', () => {
    // `TreePruner(options, topologyConfig)`: this mapping supplies ONE argument, so every topology option is
    // the engine's default. That used to be a MISMATCH — the engine defaulted `rankNormalization` to `false`
    // while the golden set `true` — and a previous revision made the engine's default the shipped value, so the
    // search now runs the configuration the published numbers were measured under.
    const text = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../integration.ts'),
      'utf8',
    );
    expect(UNPASSED_SECOND_ARGUMENT).toBe(true);
    expect(text, 'the engine is built with ONE argument').toMatch(/new TreePruner\(options\)/);
    expect(text, 'and not two').not.toMatch(/new TreePruner\(\s*options\s*,/);
    // The single owner, asserted where the consequence lives: the engine's topology default READS the named
    // constant rather than spelling the value, and that constant is the shipped one.
    const topology = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../../tree/causal/topology-fault-graph.ts',
      ),
      'utf8',
    );
    expect(topology).toMatch(/rankNormalization:\s*DEFAULT_RANK_NORMALIZATION/);
    expect(topology).toMatch(/export const DEFAULT_RANK_NORMALIZATION = true;/);
    expect(topology, 'the false default and its "shipped" claim are gone').not.toMatch(
      /rankNormalization:\s*false/,
    );
  });
});

describe('the engine configuration line the search artifact carries', () => {
  it('names what the search sets, what it holds, and the argument it never passes', () => {
    // The three parts, each of which the artifact lacked. The held part is the point: four terms that
    // dominate the shipped ranking are ON in every candidate this search evaluates.
    const line = formatEngineConfigLine(DEFAULT_CONFIG);
    expect(line).toContain('sourceWeight=0');
    expect(line).toContain('logWeight=1');
    expect(line).toContain('held at the engine default:');
    expect(line).toContain('latWeight=0.561495');
    expect(line).toContain('latMinRise=10.3');
    expect(line).toContain('poolMetricPenaltyWeight=0.0679');
    expect(line).toContain('stabilityWeight=0.007352');
    expect(line).toContain('second constructor argument NOT PASSED');
    expect(line).toContain('IS the shipped configuration');
    // The held part is a RECORD, and the line says so rather than claiming to be exhaustive: a reader who
    // needs the rest has a place to look, and the count beside it is derived so it cannot go stale.
    expect(line).toContain('see HELD_AT_ENGINE_DEFAULT');
  });

  it('is a pure function of the configuration, so the artifact and the engine cannot diverge', () => {
    // A line that read ambient state would describe a configuration nobody ran; a line that ignored its
    // argument would describe the default one whatever was searched.
    expect(formatEngineConfigLine(DEFAULT_CONFIG)).toBe(
      formatEngineConfigLine({ ...DEFAULT_CONFIG }),
    );
    const tuned: RCAConfiguration = {
      ...DEFAULT_CONFIG,
      ranking: { ...DEFAULT_CONFIG.ranking, collisionWeight: 2.5 },
    };
    expect(formatEngineConfigLine(tuned)).toContain('collisionWeight=2.5');
    expect(formatEngineConfigLine(tuned)).not.toBe(formatEngineConfigLine(DEFAULT_CONFIG));
  });

  it('names the search space with the same count the space itself has', () => {
    // The space is seven axes and the engine runs twenty-seven options; stating the first without the second
    // is what made "tuned weights" read as a claim about the whole configuration.
    expect(RANKING_AXES.length).toBe(7);
    for (const axis of RANKING_AXES) {
      expect(Object.keys(configToPrunerOptions(DEFAULT_CONFIG))).toContain(axis);
    }
    expect(Object.keys(HELD_AT_ENGINE_DEFAULT).length).toBeGreaterThan(RANKING_AXES.length);
  });
});
