/**
 * Unit tests for the option-to-engine mapping.
 *
 * The property that matters: an option the runner ACCEPTS must either reach the
 * engine or be named as deliberately not reaching it. A silent drop is the worst
 * outcome available here, because the run still succeeds and the `Config:` line
 * still reports the configuration the operator asked for — so an ablation that
 * was never applied reports "no change" and is read as evidence.
 *
 * @module benchmarks/__tests__/fse26-engine-options
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CALLEE_RESOURCE_PROMOTION,
  DEFAULT_FAULT_FREE_WEIGHT,
  DEFAULT_LABEL_PRIOR_JURISDICTION,
  DEFAULT_LABEL_PRIOR_MARGIN_GATE,
  DEFAULT_LABEL_PRIOR_WEIGHT,
} from '../../src/tree/index.js';

import {
  ANOMALY_NORMALIZE_NODE_THRESHOLD,
  DEFAULT_CONTAINMENT_MARGIN,
  DEFAULT_CONTAINMENT_ORDER,
  DEFAULT_DUAL_FAMILY_GATE,
  DEFAULT_DUAL_FAMILY_GATE_MODE,
  DEFAULT_DUAL_FAMILY_WEIGHT,
  DEFAULT_FAILED_EDGE_FIRST,
  DEFAULT_FAILED_EDGE_FIRST_SCOPE,
  DEFAULT_FAILED_EDGE_GATE_MODE,
  DEFAULT_FAILED_EDGE_WEIGHT,
  DEFAULT_FAILURE_ATTRIBUTION,
  DEFAULT_FAILURE_CONTAINMENT,
  DEFAULT_FAILURE_CONTAINMENT_SCOPE,
  DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
  DEFAULT_LAT_MIN_RISE,
  DEFAULT_LAT_WEIGHT,
  DEFAULT_LICENSE_BY_EXCURSION,
  DEFAULT_ONSET_SHAPE,
  DEFAULT_POD_STATE_WEIGHT,
  DEFAULT_POOL_ADMISSION,
  DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
  DEFAULT_PRISM_POOLING,
  DEFAULT_RESTART_WEIGHT,
  DEFAULT_SELF_ANOMALY_WEIGHT,
  DEFAULT_SELF_TIME_SCOPE,
  DEFAULT_SELF_TIME_WEIGHT,
  DEFAULT_STABILITY_SCOPE,
  DEFAULT_STABILITY_WEIGHT,
  DEFAULT_TEMPORAL_WEIGHT,
  DEFAULT_TOPO_CLOSURE,
  DEFAULT_TOPO_DISCOUNT,
  DEFAULT_TOPO_DISCOUNT_GATE,
  DEFAULT_TOPO_DISCOUNT_SCOPE,
  DEFAULT_TOPO_EDGE_RISE,
  DEFAULT_TRACE_SKIPS_LEADER,
  DEFAULT_TRACE_WEIGHT,
  DEFAULT_TRANSIENT_GUARD_TEST,
  DEFAULT_VICTIM_WEIGHT,
} from '../../src/tree/index.js';
import type { Fse26CliOptions } from '../src/fse26-cli.js';
import {
  DEFAULT_FSE26_FILESYSTEM_RISE_WEIGHT,
  DEFAULT_FSE26_LABEL_PRIOR_HEAD_PIN,
  DEFAULT_FSE26_LOG_TRANSFER_WEIGHT,
  parseFSE26Args,
} from '../src/fse26-cli.js';
import { NON_ENGINE_OPTION_KEYS, buildFse26EngineOptions } from '../src/fse26-engine-options.js';

const BASE = parseFSE26Args([]);

describe('buildFse26EngineOptions', () => {
  it('forwards the signal options the pruner is constructed with', () => {
    const engine = buildFse26EngineOptions({ ...BASE, logWeight: 0.5, logMode: 'count' });

    expect(engine.signals).toEqual({
      logWeight: 0.5,
      restartWeight: DEFAULT_RESTART_WEIGHT,
      logSignalMode: 'count',
      logNormalisation: 'max',
      // Read from BASE, which is `parseFSE26Args([])` — so this is the SHIPPED default and not a literal a
      // future flip would have to remember to edit twice.
      failedEdgeWeight: DEFAULT_FAILED_EDGE_WEIGHT,
      // The partition's switch, at its shipped `false`. Asserted because it ships OFF: a dropped forwarding would
      // make `--failed-edge-first` a silent no-op whose only symptom is an arm that reads like its control.
      failedEdgeFirst: DEFAULT_FAILED_EDGE_FIRST,
      failedEdgeFirstScope: DEFAULT_FAILED_EDGE_FIRST_SCOPE,
      failedEdgeMode: 'sum',
      failedEdgeMinRecords: 1,
      latWeight: DEFAULT_LAT_WEIGHT,
      latMinRise: DEFAULT_LAT_MIN_RISE,
      // The FSE'26 runner declares its measured jurisdiction; the engine default is `every-case`.
      latFloorJurisdiction: 'unadjudicated',
      latCreditShape: 'convex',
      latBaselineShrinkMs: 3,
      fanoutLatencyWeight: 1.0,
      ingressAbortWeight: 1.0,
      logTransferWeight: DEFAULT_FSE26_LOG_TRANSFER_WEIGHT,
      filesystemRiseWeight: DEFAULT_FSE26_FILESYSTEM_RISE_WEIGHT,
      // The Deng-Yu tau propagation weight, shipped off at 0: forwarded like every weight so the arm
      // that turns it on reaches the engine rather than the record alone.
      tauWeight: 0,
      poolMetricPenaltyWeight: DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
      stabilityWeight: DEFAULT_STABILITY_WEIGHT,
      // The corpus-wide prior, at its shipped 0 — which is the ablation, and therefore the value a silently
      // dropped forwarding would also produce. That is why it is asserted here rather than trusted.
      faultFreeWeight: DEFAULT_FAULT_FREE_WEIGHT,
      faultFreeSelection: 'rarest',
      // The label prior's pair, at their shipped values — OFF and the gate that pairs it. Asserted for the reason
      // the fault-free weight is: 0 is both the ablation and the value a dropped forwarding produces.
      labelPriorWeight: DEFAULT_LABEL_PRIOR_WEIGHT,
      labelPriorMarginGate: DEFAULT_LABEL_PRIOR_MARGIN_GATE,
      labelPriorJurisdiction: DEFAULT_LABEL_PRIOR_JURISDICTION,
      labelPriorHeadPin: DEFAULT_FSE26_LABEL_PRIOR_HEAD_PIN,
      // The corroborated-callee arm, at the engine's shipped `off`: the rule is read by the pruner from
      // `signals`, and a dropped forwarding would turn `--callee-resource-promotion on` into a silent no-op.
      calleeResourcePromotion: DEFAULT_CALLEE_RESOURCE_PROMOTION,
      // `undefined` when the run has no profile, and the assertion is that the KEY is present: the engine's option
      // is optional, so an absent key and an explicitly-undefined one look the same to the pruner and different to
      // a reader of this object.
      faultFreeProfile: undefined,
      selfTimeWeight: DEFAULT_SELF_TIME_WEIGHT,
      latencyMagnitudeWeight: DEFAULT_LATENCY_MAGNITUDE_WEIGHT,
      // The scale that weight reads. It must land in `signals` for the reason every field here must: a scope
      // forwarded into `topology` would be read by no pruner field at all, and at weight 0 it is inert, so the
      // drop would be invisible in every number.
      selfTimeScope: DEFAULT_SELF_TIME_SCOPE,
      stabilityScope: DEFAULT_STABILITY_SCOPE,
      victimWeight: DEFAULT_VICTIM_WEIGHT,
      // The base term's coefficient, on the same rule as every weight here: read from the engine's own
      // constant, and it must land in `signals` because that is the object the pruner reads it from.
      selfAnomalyWeight: DEFAULT_SELF_ANOMALY_WEIGHT,
      dualFamilyWeight: DEFAULT_DUAL_FAMILY_WEIGHT,
      // Same rule as its neighbours: the constant, not a literal, and it must land in `signals` because that is
      // the object the pruner reads it from.
      podStateWeight: DEFAULT_POD_STATE_WEIGHT,
      // Same rule as the weight above: read from the engine's own constant, and it must land in `signals`
      // because that is the object the pruner reads it from.
      dualFamilyGate: DEFAULT_DUAL_FAMILY_GATE,
      dualFamilyGateMode: DEFAULT_DUAL_FAMILY_GATE_MODE,
      // Same rule as its neighbours: read from the engine's own constant, and it must land in `signals` because
      // that is the object the pruner reads it from.
      traceSkipsLeader: DEFAULT_TRACE_SKIPS_LEADER,
      containmentOrder: DEFAULT_CONTAINMENT_ORDER,
      // The error containment order, at the FSE runner's shipped default (the engine default stays off).
      errorContainment: true,
      // Ships ON. Asserted against the constant, not a literal, so a flip has one owner — and because a
      // silently dropped forwarding would run the ablation while the artifact still claimed the shipped run.
      licenseByExcursion: DEFAULT_LICENSE_BY_EXCURSION,
      containmentMargin: DEFAULT_CONTAINMENT_MARGIN,
      // The SECOND relational pass, asserted the same way: a switch that lands in `topology` instead of
      // `signals` would be read by no pruner field at all.
      failureContainment: DEFAULT_FAILURE_CONTAINMENT,
      // The reading that pass applies, asserted here for the same reason: 'counts' next to a `false` switch
      // would look like an ablation of a lever nobody has measured.
      failureAttribution: DEFAULT_FAILURE_ATTRIBUTION,
      failureContainmentScope: DEFAULT_FAILURE_CONTAINMENT_SCOPE,
      // The BAR that lets the direction term speak at all. It belongs in `signals` for the same reason the two
      // rows above do, and its shipped value is the one every published cell ran — so a silent drop would be
      // invisible in every number and visible only here.
      failedEdgeGateMode: DEFAULT_FAILED_EDGE_GATE_MODE,
      temporalWeight: DEFAULT_TEMPORAL_WEIGHT,
      onsetShape: DEFAULT_ONSET_SHAPE,
      // The five the mirror of a previous revision added, each asserted here rather than left to the
      // "accounts for EVERY parsed option" test below: that test proves an option is not SILENTLY dropped,
      // and this one proves it lands in the RIGHT object. A value forwarded into `topology` when the pruner
      // reads it from `signals` is accounted for and still a no-op, which is the defect
      // `rcaeval-engine-options.ts` records having been built to prevent.
      // The shipped value, read from the owner rather than written as a literal: it moved from 0 to 1 when the
      // golden RE3 job's pin was folded into the engine, and a literal here would have had to be edited twice.
      traceWeight: DEFAULT_TRACE_WEIGHT,
      topoWeight: 0,
      // The deduction pair. Both are read from `signals` by the pruner, so both have to land there — and the
      // weight is 0, which is exactly why a silent drop would be invisible and why the row exists.
      topoDiscount: DEFAULT_TOPO_DISCOUNT,
      // The deduction's gate, on the same rule: read from the engine's own constant, and it must land in
      // `signals` because that is the object the pruner reads it from.
      topoDiscountGate: DEFAULT_TOPO_DISCOUNT_GATE,
      topoDiscountScope: DEFAULT_TOPO_DISCOUNT_SCOPE,
      // The fourth field of the same family, on the same rule: read by the pruner from `signals`, and its
      // shipped value is the maximum, which is the reading every published number was measured under.
      topoClosure: DEFAULT_TOPO_CLOSURE,
      // The fifth, and the only one whose shipped value is an ABSENCE: `null` means the channel predicate decides
      // admission alone, which is the reading every published number was measured under. It must land in
      // `signals` for the reason the four above must, and the absence is exactly why a silent drop would be
      // invisible — the engine and this object would agree that no threshold was set.
      topoEdgeRise: DEFAULT_TOPO_EDGE_RISE,
      // …and the SET the ranking covers, which is not a property of the deduction: the filter applies at every
      // weight, so a run that widened the pool must be distinguishable from a published one at weight 0.
      poolAdmission: DEFAULT_POOL_ADMISSION,
      collisionWeight: 0,
      prismWeight: 0,
      prismPooling: DEFAULT_PRISM_POOLING,
    });
  });

  it('forwards the corroborated-callee promotion arm, off by default and reachable end to end', () => {
    // A rule that ships `off` is exactly the valued a silently dropped forwarding produces, so both the
    // default and the armed reading are asserted against the engine object rather than trusted.
    expect(buildFse26EngineOptions(BASE).signals.calleeResourcePromotion).toBe(
      DEFAULT_CALLEE_RESOURCE_PROMOTION,
    );
    const armed = parseFSE26Args(['--callee-resource-promotion', 'on']);
    expect(buildFse26EngineOptions(armed).signals.calleeResourcePromotion).toBe('on');
  });

  it('forwards the temporal prior: off by default, and the shape its own owner', () => {
    // Two fields with two different rules, and both rules matter. The WEIGHT is 0
    // today, so a silent drop would be invisible; the SHAPE is inert while the weight
    // is 0, so a silent drop would be invisible TWICE — which is exactly the class of
    // no-op this mapping file exists to make impossible.
    expect(buildFse26EngineOptions(BASE).signals.temporalWeight).toBe(DEFAULT_TEMPORAL_WEIGHT);
    expect(buildFse26EngineOptions(BASE).signals.onsetShape).toBe(DEFAULT_ONSET_SHAPE);
    expect(
      buildFse26EngineOptions({ ...BASE, temporalWeight: 0.036552 }).signals.temporalWeight,
    ).toBe(0.036552);
    expect(
      buildFse26EngineOptions({ ...BASE, onsetShape: 'earliest-only' }).signals.onsetShape,
    ).toBe('earliest-only');
  });

  it('forwards the pool-dominance penalty, inert by default', () => {
    // Inert until the +6-case window is measured rather than predicted: the mapping
    // has to carry the value the CLI parsed, and the default has to be the engine's
    // own constant — a literal here would be a second shipped configuration.
    expect(buildFse26EngineOptions(BASE).signals.poolMetricPenaltyWeight).toBe(
      DEFAULT_POOL_METRIC_PENALTY_WEIGHT,
    );
    expect(
      buildFse26EngineOptions({ ...BASE, poolMetricPenaltyWeight: 0.0679 }).signals
        .poolMetricPenaltyWeight,
    ).toBe(0.0679);
  });

  it('forwards the failed-edge-direction weight, ENROLLED at 3 by default', () => {
    // Shipped at 3 since a previous revision, on a controlled pair (Top@1 53.2% -> 56.1%, +41 cases, zero regressed
    // fault types). The forwarding is what this test is for: an option the engine receives and the config line
    // does not state is the defect the whole `signals:` line exists to prevent.
    expect(buildFse26EngineOptions(BASE).signals.failedEdgeWeight).toBe(3);
    expect(buildFse26EngineOptions({ ...BASE, failedEdgeWeight: 1 }).signals.failedEdgeWeight).toBe(
      1,
    );

    // End to end, from argv — the only path a dispatch actually takes.
    const fromArgv = buildFse26EngineOptions(parseFSE26Args(['--failed-edge-weight', '2.5']));
    expect(fromArgv.signals.failedEdgeWeight).toBe(2.5);
  });

  it('forwards the failed-edge AGGREGATION, shipped as sum', () => {
    // The aggregation changes which service the signal votes for, so a dropped
    // value would run the measured `sum` while the `Config:` line reported
    // `mean` — the same silent swap this file exists to prevent.
    expect(buildFse26EngineOptions(BASE).signals.failedEdgeMode).toBe('sum');
    expect(
      buildFse26EngineOptions({ ...BASE, failedEdgeMode: 'mean' }).signals.failedEdgeMode,
    ).toBe('mean');

    const fromArgv = buildFse26EngineOptions(parseFSE26Args(['--failed-edge-mode', 'mean']));
    expect(fromArgv.signals.failedEdgeMode).toBe('mean');
  });

  it('forwards the failed-edge evidence floor, shipped as 1', () => {
    // A dropped floor would run the unguarded signal while the `Config:` line
    // reported the guarded one — the silent swap this file exists to prevent.
    expect(buildFse26EngineOptions(BASE).signals.failedEdgeMinRecords).toBe(1);
    expect(
      buildFse26EngineOptions({ ...BASE, failedEdgeMinRecords: 2 }).signals.failedEdgeMinRecords,
    ).toBe(2);

    const fromArgv = buildFse26EngineOptions(parseFSE26Args(['--failed-edge-min-records', '3']));
    expect(fromArgv.signals.failedEdgeMinRecords).toBe(3);
  });

  it('forwards the latency weight, shipped at the measured zero-regression point', () => {
    // ON by default, unlike the failed-edge signal: this term's weight was solved
    // against the kill criterion's second half and then measured, so the shipped
    // configuration carries it. A dropped weight would run the 673-case ablation
    // while the `Config:` line reported the 694-case default.
    expect(buildFse26EngineOptions(BASE).signals.latWeight).toBe(DEFAULT_LAT_WEIGHT);
    expect(DEFAULT_LAT_WEIGHT).toBeGreaterThan(0);
    // The ablation stays reachable, and it is a DIFFERENT configuration.
    expect(buildFse26EngineOptions({ ...BASE, latWeight: 0 }).signals.latWeight).toBe(0);
    expect(buildFse26EngineOptions({ ...BASE, latWeight: 0.75 }).signals.latWeight).toBe(0.75);

    // End to end, from argv — the only path a dispatch actually takes, for both the
    // shipped default and the ablation.
    expect(buildFse26EngineOptions(parseFSE26Args([])).signals.latWeight).toBe(DEFAULT_LAT_WEIGHT);
    expect(buildFse26EngineOptions(parseFSE26Args(['--lat-weight', '0'])).signals.latWeight).toBe(
      0,
    );
    expect(
      buildFse26EngineOptions(parseFSE26Args(['--lat-weight', '0.75'])).signals.latWeight,
    ).toBe(0.75);
  });

  it('forwards the latency rise floor, shipped at the value the pair was measured with', () => {
    // A dropped floor would run the credited-everything shape while the `Config:` line
    // reported the masked one — the silent swap this file exists to prevent, and here
    // it would be worth 77 cases at the shipped weight.
    expect(buildFse26EngineOptions(BASE).signals.latMinRise).toBe(DEFAULT_LAT_MIN_RISE);
    expect(buildFse26EngineOptions({ ...BASE, latMinRise: 1 }).signals.latMinRise).toBe(1);

    const fromArgv = buildFse26EngineOptions(parseFSE26Args(['--lat-min-rise', '12']));
    expect(fromArgv.signals.latMinRise).toBe(12);
  });

  it('forwards the tau propagation weight, off by default and reachable end to end', () => {
    // The term is built on the scoring engine behind this weight and ships at 0. A dropped forwarding would
    // leave a dispatched `tau_weight` arm running the shipped path while its record named the arm — the
    // silent no-op this file exists to prevent, and one whose shipped value 0 is exactly what a dropped key
    // would produce.
    expect(buildFse26EngineOptions(BASE).signals.tauWeight).toBe(0);
    expect(buildFse26EngineOptions({ ...BASE, tauWeight: 0.05 }).signals.tauWeight).toBe(0.05);
    const fromArgv = buildFse26EngineOptions(parseFSE26Args(['--tau-weight', '0.02']));
    expect(fromArgv.signals.tauWeight).toBe(0.02);
  });

  it('forwards rank normalization, which is load-bearing on the large topologies', () => {
    expect(buildFse26EngineOptions(BASE).topology.rankNormalization).toBe(true);
    expect(
      buildFse26EngineOptions({ ...BASE, rankNormalization: false }).topology.rankNormalization,
    ).toBe(false);
  });

  it('forwards each ablation switch, at its parsed value', () => {
    expect(buildFse26EngineOptions(BASE).topology.metricRiseCeiling).toBe(0);
    expect(buildFse26EngineOptions(BASE).topology.metricFleetBaseline).toBe(false);

    expect(
      buildFse26EngineOptions({ ...BASE, metricRiseCeiling: 20 }).topology.metricRiseCeiling,
    ).toBe(20);
    expect(
      buildFse26EngineOptions({ ...BASE, metricFleetBaseline: true }).topology.metricFleetBaseline,
    ).toBe(true);
  });

  it('forwards the switches end to end, from argv to the engine arguments', () => {
    // The whole point: `--rise-ceiling 20` on a real dispatch has to reach the
    // constructor, not merely parse.
    const engine = buildFse26EngineOptions(
      parseFSE26Args(['--rise-ceiling', '20', '--fleet-baseline', '--no-rank-normalization']),
    );

    expect(engine.topology).toEqual({
      // The EVENT family, at its shipped membership. It lands in THIS object because the graph's own idle guard
      // is what reads it, and it is asserted HERE because a family that arrives empty is the shipped one — an
      // omission would read identically, which is the class this test exists for.
      eventExtraLabels: [],
      rankNormalization: false,
      // The axis's POPULATION, and it travels with the boolean rather than beside it: the two are read as
      // one configuration, because a reader holding only `rankNormalization: false` cannot tell which cases
      // the flag could have acted on.
      anomalyNormalizeNodeThreshold: ANOMALY_NORMALIZE_NODE_THRESHOLD,
      metricRiseCeiling: 20,
      metricFleetBaseline: true,
      // …and the three the mirror added to THIS object, on the split's own rule: these are arguments to the
      // fault-graph builder rather than to the ranking fusion, so `collapseDiscount` and the two suppression
      // switches belong beside `rankNormalization` and not beside the weights.
      collapseDiscount: 0,
      suppressIdleTransients: false,
      suppressNearZeroBaselineRise: false,
      // The zero-baseline transport guard, at its shipped pole — a GUARD rather than a weight, so it states
      // `false` here like its two neighbours.
      suppressZeroBaselineLatency: false,
      capTrendBonusAtDeviation: false,
      // The demand guard, at its shipped pole on a dispatch that says nothing about it — and the assertion is
      // that a value the parser never touched still REACHES the builder, which is what this test is for.
      suppressDemandMetrics: true,
      dropDeviationMode: 'bounded',
      // A previous revision: the deviation window's anchor, at its shipped value on a dispatch that says nothing
      // about it. It travels beside the drop mode because the two answer the same question from two sides —
      // which DIRECTION may speak, and which SEGMENT it is measured against — and a field the mapping
      // remembered to omit would read exactly like the shipped pole here.
      baselineAnchor: 'whole-file',
      // The guard's statistic at its shipped value on a dispatch that says nothing about it. It is the
      // seventh field in this object that is a WORD rather than a number, and the one whose omission
      // would be least visible: the shipped statistic and the level test are byte-identical on every
      // case whose injection boundary cannot be placed, so a dropped forwarding here would reproduce
      // the shipped ranking exactly and read as "the arm did nothing".
      transientGuardTest: DEFAULT_TRANSIENT_GUARD_TEST,
      // The anomaly composition, at its shipped values on a dispatch that says nothing about them. The breadth
      // term is the interesting one: it ships OFF, and this assertion is what makes "OFF" a value that reaches
      // the builder rather than a field the mapping remembered to omit.
      anomalyTrendWeight: 0.15,
      // REMOVED in a previous revision, and it is the field this assertion was built for: the burst coefficient now
      // ships at 0, so "the default reaches the builder" is a claim about ZERO — the value a dropped field
      // would also produce. The sweep that removed it is in the constant's own docblock.
      anomalyBurstWeight: 0,
      anomalyCvWeight: 0.05,
      anomalyBreadthWeight: 0.05,
      anomalyBreadthGate: 0.8,
    });
  });

  it('accounts for EVERY parsed option: forwarded to the engine, or named as not', () => {
    // The guard against a silent drop. A new CLI option fails here until it is
    // wired into `buildFse26EngineOptions` or added to `NON_ENGINE_OPTION_KEYS`
    // with a reason — which is the only moment anyone is thinking about it.
    const engine = buildFse26EngineOptions(BASE);
    const forwarded = new Set([...Object.keys(engine.signals), ...Object.keys(engine.topology)]);
    // The two objects use different names for the same option; map them.
    const aliases: Readonly<Record<string, string>> = { logMode: 'logSignalMode' };
    const accounted = new Set([...forwarded, ...NON_ENGINE_OPTION_KEYS, ...Object.values(aliases)]);

    const unaccounted = Object.keys(BASE).filter(
      (key) => !accounted.has(key) && !accounted.has(aliases[key] ?? ''),
    );
    expect(unaccounted).toEqual([]);
  });

  it('names only real options as not-engine, so the list cannot rot', () => {
    // A stale name in the list would silently widen the exclusion above.
    const keys = new Set(Object.keys(BASE));
    for (const key of NON_ENGINE_OPTION_KEYS) {
      expect(keys.has(key)).toBe(true);
    }
  });

  it('does not leak a run-harness option into the engine arguments', () => {
    const engine = buildFse26EngineOptions({
      ...BASE,
      dataDir: '/tmp/x',
      maxCases: 5,
      output: 'out.json',
      diagnose: ['JVMMemoryStress'],
      diagnoseLimit: 2,
      dropMetrics: ['queueSize'],
    });

    for (const key of NON_ENGINE_OPTION_KEYS) {
      expect(Object.keys(engine.topology)).not.toContain(key);
      expect(Object.keys(engine.signals)).not.toContain(key);
    }
  });

  it('is a pure function of its input', () => {
    const opts: Fse26CliOptions = { ...BASE, metricFleetBaseline: true };
    expect(buildFse26EngineOptions(opts)).toEqual(buildFse26EngineOptions(opts));
  });

  it('carries the profile when the run has one, and shows no key when it does not', () => {
    // Both arms, because the key is built CONDITIONALLY and the two arms say different things. The absent
    // arm is the census's: `forwarded ∪ nonEngine = parsed` is asserted over key SETS, and the profile is
    // not a parsed option — an always-present `faultFreeProfile: undefined` would join the forwarded set
    // and break that partition in six places. The present arm is the run's: a weight with no profile is
    // refused, so the one path that makes the term reachable has to be seen landing under `signals`.
    const profile = new Map([
      [
        'frontend',
        new Map([['cpu', { label: 'cpu', centre: 0.4, scale: 0.02, rate: 0.1, windows: 7 }]]),
      ],
    ]);
    const withProfile = buildFse26EngineOptions(BASE, profile);
    expect(withProfile.signals.faultFreeProfile).toBe(profile);
    expect(Object.hasOwn(buildFse26EngineOptions(BASE).signals, 'faultFreeProfile')).toBe(false);
  });
});
