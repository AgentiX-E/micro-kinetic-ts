/**
 * The ablation battery's row table — which configuration each row measures.
 *
 * ## Why this table is its own module
 *
 * It lived in `run-ablation.ts`, which calls `main()` at import time and is therefore importable by nothing.
 * The flag MAPPING was moved out for exactly that reason (`ablation-engine-options.ts`, a previous revision): an
 * artifact has to be able to state the configuration it ran, and a mapping only the runner can see cannot be
 * asserted. The rows are the other half of that statement — a row's label is a CLAIM about a mechanism, and a
 * claim only a runner can read is a claim no test can falsify.
 *
 * ## What the fence found when the table became readable
 *
 * Five rows of the legacy cube — `+SelfLearn`, `+Collision+SelfLearn`, `+Trace+SelfLearn`, the eight-way
 * corner and the twelve-way corner — carry `selfLearning: true`. `buildAblationEngineOptions` maps twelve
 * flags onto thirty engine arguments and **does not read that one**: there is no `enableSelfLearning`, no
 * learning-rate, nothing downstream of it. So all five rows built the same two constructor arguments as the
 * row they are printed beneath, and a battery is read as *"the rows differ in one thing and the numbers
 * differ by what that thing is worth"*. A row whose configuration is identical to its neighbour can only
 * report the difference between a mechanism and itself, which is zero — and zero is not a measurement of the
 * mechanism, it is the absence of one.
 *
 * The mechanism was not merely unwired, it was **withdrawn on the record**: `signals/weight-calibrator.ts`
 * carried its own deprecation for three reasons — its weights were never consumed by the pruner's ranking,
 * its "gradient" was the sign of a correctness flag rather than a derivative, and training it inside the
 * evaluation loop optimises the benchmark's own cases, which is leakage. Both the flag and the loop are now
 * gone, and `benchmarks/__tests__/ablation-row-claims.test.ts` refuses the next one.
 *
 * `selfLearning` was the last of the three flags the ablation findings listed as unwired. The other two were
 * already reading something: `collisionAggregation` sets `enableCollisionAggregation`, and
 * `extraTraceValidation` (named `traceAugmentation` before a previous revision) selects a second trace-validation
 * pass in the runner. Their rows stay, and their numbers stand.
 *
 * @module benchmarks/ablation-rows
 */

import type { AblationEngineOverrides, AblationFeatureFlags } from './ablation-engine-options.js';
import {
  formatAblationConfigLine,
  PRODUCTION_ROWS,
  PRODUCTION_WEIGHT_CONFIGS,
} from './ablation-engine-options.js';
import type { LatencySource } from './rcaeval-corpus.js';

/** The study's feature flags — the ablation battery's own name for them. */
export type FeatureFlags = AblationFeatureFlags;

/**
 * One row of the battery: a configuration, the label that claims what it is, and the corpus axis it used.
 *
 * Named rather than inlined at the `CONFIGS` declaration so the fence can name it: a test that walks "every
 * row" has to be able to say what a row is.
 */
export interface AblationRow {
  /** The twelve feature flags this row ran. */
  readonly flags: FeatureFlags;
  /**
   * What the row claims to measure.
   *
   * The claim, not a description: `+SelfLearn` asserts that turning self-learning on is the difference
   * between this row and the row above it. That is the assertion the fence checks against the configuration.
   */
  readonly label: string;
  /** The engine arguments this row overrides directly, if it overrides any. */
  readonly overrides?: AblationEngineOverrides;
  /**
   * Which view of `edgeLatency` this row ranks on — a CORPUS axis, never a flag.
   *
   * Omitted means the published composition (`shipped`). It is stated as its own field rather than as an
   * `AblationEngineOverrides` member because it is not an engine knob at all: the value is selected on the
   * assembled case by the corpus owner, and the row's own line prints which corpus it ran, so a reader never
   * has to infer it. The flag that used to carry a corpus property (`traceAugmentation`) measured `+0.0` on
   * the only two suites that had traces, which is what a corpus step looks like when it is expressed as a
   * ranking flag.
   */
  readonly latencyView?: LatencySource;
}

// ── Configurations to Test ────────────────────────────────
//
// Full factorial over the 3 remaining features (2^3 = 8 configs).
// PC Causal Discovery was removed — see the ablation findings in the
// docs repo: it reduced Top-1 accuracy by up to 4.0% on RE2.

/**
 * Every flag OFF, which is the configuration the three propagation-channel rows vary.
 *
 * Named because three rows spread the same twelve booleans, and a row that differed from its siblings in a
 * flag would attribute a difference to a weight that a flag caused. The channel rows are about the
 * NUMBERS, so the flags are held identical by construction rather than by transcription.
 */
export const ALL_OFF_FLAGS: FeatureFlags = {
  collisionAggregation: false,
  extraTraceValidation: false,
  logSignal: false,
  topoSignal: false,
  collisionSignal: false,
  collapseDiscount: false,
  riseSignal: false,
  traceSignal: false,
  rankNormalization: false,
  suppressIdleTransients: false,
  suppressDemandMetrics: true,
  prismSignal: false,
};

/**
 * The two PRISM slices' flags, named so that their POOLING siblings differ from them in one override.
 *
 * `PRISM_ONLY_FLAGS` is the isolated signal; `PRODUCTION_PRISM_FLAGS` is the shipped configuration's flags
 * (`logWeight = 1`, `traceWeight = 1`, `rankNormalization = true`) with the PRISM signal added.
 *
 * They exist because the pooling rows are defined as `{ ...X }` with one override: a row that retyped twelve
 * booleans would attribute a difference to the pooling that a flag caused, which is the one thing a
 * single-knob ablation must not do — and the same reason `ALL_OFF_FLAGS` is a constant rather than three
 * transcriptions.
 */
export const PRISM_ONLY_FLAGS: FeatureFlags = {
  ...ALL_OFF_FLAGS,
  prismSignal: true,
};

export const PRODUCTION_PRISM_FLAGS: FeatureFlags = {
  ...ALL_OFF_FLAGS,
  logSignal: true,
  traceSignal: true,
  rankNormalization: true,
  prismSignal: true,
};

/**
 * The battery, in the order it is measured and printed.
 *
 * Read by the runner, by the fences in `benchmarks/__tests__/`, and by {@link duplicateRows} — three readers
 * of one array, which is why the array lives in a module rather than in the runner.
 */
export const CONFIGS: readonly AblationRow[] = [
  // Baseline: everything OFF
  {
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    // Was `BASELINE (all OFF)`, which asserted a configuration this run does not have: the four terms
    // that dominate the shipped ranking (`latWeight`, `latMinRise`, `poolMetricPenaltyWeight`,
    // `stabilityWeight`) are ON in it, inherited from the engine's defaults. The label now claims what it
    // can support — the FLAGS are off — and the configuration line below states the rest.
    label: 'BASELINE (flags OFF)',
  },
  // Individual features
  {
    flags: {
      collisionAggregation: true,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Collision Q(f,f)',
  },
  {
    flags: {
      collisionAggregation: false,
      extraTraceValidation: true,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Trace Topo',
  },
  // Pairs
  {
    flags: {
      collisionAggregation: true,
      extraTraceValidation: true,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Collision+Trace',
  },
  // ── New ranking signals (marginal over BASELINE, one at a time) ──
  // Each measures the marginal contribution of a single ranking signal.
  // They are NOT part of the full factorial above — 2^6 = 64 configs × 3 reps
  // would exceed CI budget — so they are added as 1-D slices: baseline + one
  // signal at full strength (weight 1.0).
  {
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: true,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Log Signal',
  },
  {
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: true,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Topo Signal',
  },
  {
    // The collision signal consumes `ratioContrib`, which is only populated
    // when Boltzmann aggregation is ON — so this config enables aggregation
    // (unlike +Log/+Topo). Its marginal over "+Collision Q(f,f)" isolates the
    // collisionWeight penalty from the aggregation itself.
    flags: {
      collisionAggregation: true,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: true,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Collision Signal',
  },
  {
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: true,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Collapse Discount',
  },
  {
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: true,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Rise Signal',
  },
  {
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: true,
      rankNormalization: false,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Trace Activity Signal',
  },
  // ── Two cube rows became the production-less arms ──
  // `+Log +Trace Activity` and `+Trace Activity +Rank` were deleted in a previous revision, because each is bit-for-bit
  // the configuration of a `PRODUCTION LESS …` row added later: the cube spread eleven booleans by hand and
  // `productionFlags` states the same vector one override at a time. Two labels over one configuration is two
  // numbers for one point, and the duplicate guard (`duplicateRows`) refuses it. The arms they priced survive
  // under the names that say what they are read against.
  // ── The published configuration, stated instead of implied ──
  // These two rows replaced a slice labelled `+Log +Trace Activity +Rank`, whose own comment claimed the main
  // benchmark "ships logWeight=1 + traceWeight=1 (production defaults)". Half true: the trace weight is 1 on
  // RE3, where the dispatch pins it, and 0 on RE1 and RE2, where it is the runner default. A row whose label is
  // a flag list can only be read by someone who already knows the pin, so the rows are now named for the claim
  // they carry and their flags come from `productionFlags` rather than from a second hand-written copy.
  ...PRODUCTION_ROWS.map((row) => ({ flags: row.flags, label: row.label })),
  // ── The shipped vector's NUMBERS, one removed at a time ──
  // The rows above price the four flags. The numbers the same configuration spends are not flags, and until
  // these rows existed no ablation could remove one: `RE1`'s score lives entirely in them, so the artifact could
  // describe `92.0` and not decompose it. Spread from the module that also states the shipped table, so a label
  // cannot outlive the constant it names.
  ...PRODUCTION_WEIGHT_CONFIGS.slice(1),
  {
    // The row the old `FULL STACK (all ON)` was believed to be. Every one of the ELEVEN flags on, which is a
    // configuration nobody ships and no record has ever measured: the old row turned on the LEGACY flags and
    // left all six ranking signals off, so it was bit-identical to `BASELINE (flags OFF)` in all thirty-six
    // printed column-cells of the RE1 and RE3 artifacts. Its value is that it bounds the cube — if the
    // eleven-way point is worse than production, no subset search over this battery's arms can be the whole
    // story.
    //
    // It read `twelve` until a previous revision, when `selfLearning` — the twelfth flag, which no engine argument
    // read — was removed. The row's numbers are unchanged by that removal for the same reason its label was
    // wrong: the flag never reached a constructor argument, so this corner was always the eleven-way point.
    flags: {
      collisionAggregation: true,
      extraTraceValidation: true,
      logSignal: true,
      topoSignal: true,
      collisionSignal: true,
      collapseDiscount: true,
      riseSignal: true,
      traceSignal: true,
      rankNormalization: true,
      suppressIdleTransients: true,
      suppressDemandMetrics: true,
      prismSignal: true,
    },
    label: 'ALL ELEVEN FLAGS ON (cube corner)',
  },
  {
    // Rank-based anomaly-score normalization (rankNormalization), the P1 fix
    // for the near-zero-baseline spike pathology. A symptom metric (latency-90
    // rising 41–764× over a ~0 baseline) sets the min-max range's max and
    // crushes the genuine source's modest deviation to ~0, so the symptom wins
    // the log-domain anomaly term by ~1.7. Rank normalization maps the outlier
    // and the second-ranked source to ≈1.0 vs ≈0.98 — semantic-agnostic — so
    // the deterministic trace/topo signals that already point at the silent
    // source can tip the ranking. Affects only large topologies (≥ 20 nodes).
    // NOTE: in isolation this slice is a no-op (monotonic transform, all
    // weights 0); `PRODUCTION LESS RANK (log + trace)` and both PRODUCTION
    // rows are where its effect is actually measured.
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: true,
      suppressIdleTransients: false,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Rank Normalization',
  },
  {
    // Idle-start transient suppression (suppressIdleTransients), the P2 fix for
    // the ts-route-service socket-drop failures. Unlike rank normalization
    // (monotonic, a no-op in isolation), this guard REMOVES metrics from
    // scoring, so its isolated slice IS meaningful: it suppresses the victim's
    // near-zero-baseline latency-90 spike (head ≈ 0 → pulse → non-zero tail),
    // whose relative rise is a measurement artifact, so the genuine permanent
    // socket drop (23 → 9) survives as the top anomaly. Semantic-agnostic: the
    // NON-zero-tail requirement keeps a zero→burst→zero event fault (#199).
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: false,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: false,
      rankNormalization: false,
      suppressIdleTransients: true,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Idle Transient Suppression',
  },
  {
    // Production configuration + the idle-transient suppression. The main
    // benchmark ships logWeight=1 + traceWeight=1 + rankNormalization=true;
    // this slice adds suppressIdleTransients on top to answer whether the P2
    // fix lifts the production TT RE3 (f3 target) without regressing
    // OB/SS/RE1/RE2.
    flags: {
      collisionAggregation: false,
      extraTraceValidation: false,
      logSignal: true,
      topoSignal: false,
      collisionSignal: false,
      collapseDiscount: false,
      riseSignal: false,
      traceSignal: true,
      rankNormalization: true,
      suppressIdleTransients: true,
      suppressDemandMetrics: true,
      prismSignal: false,
    },
    label: '+Log +Trace Activity +Rank +Idle Transient',
  },
  {
    // 1-D slice: the PRISM graph-free internal/external asymmetry signal in
    // isolation. PRISM scores a root cause as anomalous in BOTH internal
    // (cpu/mem/disk/socket) and external (latency/error/throughput) channels,
    // using a DIFFERENT anomaly scorer (a standardized mean shift over the
    // pre/post-inject windows) than the engine's own feature pipeline. The
    // fusion ceiling showed it is strongly complementary (union 87.5% vs
    // 76.1% engine / 76.7% PRISM separately), with the strongest complement in
    // RE2 resource faults and RE3. This slice measures PRISM's marginal effect
    // alone; `+Log +Trace +Rank +PRISM (conj)` measures whether the gain
    // survives on top of the published configuration for RE3.
    //
    // The flags are spread from a NAMED constant because the pooling rows below are its siblings: a
    // difference between this row and `PRISM Signal (conjunctive)` must be the pooling and nothing else.
    flags: { ...PRISM_ONLY_FLAGS },
    label: '+PRISM Signal',
  },
  {
    // Combination slice: the production configuration (logWeight=1 +
    // traceWeight=1 + rankNormalization=true) plus the PRISM signal. This is
    // the fusion answer the ceiling motivates: the engine and PRISM are
    // complementary, so PRISM should add cases the engine misses (RE2 resource
    // faults, some RE3) without regressing the cells the log/trace signals
    // already own. This slice is the one that decides whether prismWeight
    // ships enabled.
    flags: { ...PRODUCTION_PRISM_FLAGS },
    label: '+Log +Trace Activity +Rank +PRISM',
  },
  // ── PRISM's POOLING, as the second of its two knobs ─────────────────────
  //
  // `prismWeight` was the first PRISM knob this battery could pose a question about; the pooling is the
  // second, and it is the one the ENGINE could not pose at all. `combinePrismScore` takes both poolings and
  // the standalone evaluator dispatches them (`scripts/run-prism.ts --pooling conjunctive`), but the
  // engine's single call site omitted the argument — so the alternative was implemented, measured, and
  // unreachable from every ablation row and every dispatch. See the prism-pooling-axis benchmark note.
  //
  // Why it is worth a row rather than an assumption: the controlled head-to-head (the prism-head-to-head benchmark note,
  // the identical 735 cases) reads the two poolings side by side per cell, and the difference is not a
  // rounding on a corpus average — it is 78.9% against 69.8% overall in `additive`'s favour, and
  // **RE3 TrainTicket 76.7% against 33.3%** in `conjunctive`'s, on the weakest cell of the published nine.
  // Nothing above can see that, because nothing above varies the pooling.
  //
  // The two rows are the ADDITIVE rows' siblings with one override each, so each pair differs in the pooling
  // and in nothing else — which is the only way the delta is attributable to the pooling rather than to a
  // flag someone retyped.
  {
    flags: { ...PRISM_ONLY_FLAGS },
    overrides: { prismPooling: 'conjunctive' },
    label: 'PRISM Signal (conjunctive)',
  },
  {
    flags: { ...PRODUCTION_PRISM_FLAGS },
    overrides: { prismPooling: 'conjunctive' },
    label: '+Log +Trace +Rank +PRISM (conj)',
  },

  // ── The propagation-delay channel, as a 2x2 over its two knobs ──────────
  //
  // Every row above is a point in a binary cube, and the term this group varies is not: the SHIPPED
  // `latWeight = 0.561495` is neither 0 nor 1, and `latMinRise = 10.3` is a floor that MASKS out any rise
  // between 1 and 10.3 rather than compressing it. So the row that answers "what does the kinetic
  // propagation model contribute" cannot be built out of flags, which is why the ablation findings v2
  // listed the channel as UNMEASURED and why the loader had to be taught to carry its input first.
  //
  // The four cells of the 2x2 are: the shipped configuration (already the BASELINE row above), the channel
  // switched OFF, the floor REMOVED, and both. The floor's removal is spelled `1`, not `0`: `1` is the
  // value `computeEdgeLatencyScores` documents as identical to the pre-floor term ("a rise at or below 1 is
  // never dropped"), so it is the channel's own reference point rather than a number chosen here.
  {
    // The channel OFF, floor untouched. Reads the whole of `latWeight`'s contribution — the term that has
    // received nothing on every RCAEval run until this loader change.
    flags: { ...ALL_OFF_FLAGS },
    overrides: { latWeight: 0 },
    label: 'LAT OFF (latWeight=0)',
  },
  {
    // The floor REMOVED, weight shipped. The mask drops every rise in (1, 10.3); if the channel's input
    // turns out to be populated but inert, this row says whether the floor is what silences it.
    flags: { ...ALL_OFF_FLAGS },
    overrides: { latMinRise: 1 },
    label: 'LAT NO FLOOR (latMinRise=1)',
  },
  {
    // Both, so the two knobs' effects can be separated from their interaction. A term that is inert with a
    // floor AND inert without one is inert; a term whose effect appears only here is being read through the
    // floor rather than through the weight.
    flags: { ...ALL_OFF_FLAGS },
    overrides: { latWeight: 0, latMinRise: 1 },
    label: 'LAT OFF + NO FLOOR',
  },
  // ── The channel's input, which no row above can change ──
  //
  // The three rows above vary the WEIGHT and the FLOOR. If the array they multiply is empty, all three read
  // a zero and none of them says whether the term is worthless or unfed — which is the distinction
  // `input-coverage` draws and cannot explain, because on RCAEval the array has been empty by an artefact of
  // the derivation rather than by absence of evidence. These three rows move the INPUT instead:
  //
  // - `whole-file` is the derivation the one streaming pass already computes and the assembly used to drop;
  // - `capped` is the same derivation the published cells use, with the start-time unit repaired — so it
  //   isolates the CAP, which the loader's own docblock says truncates before the post-injection window;
  // - the third row is the control: the same corpus as the first with `latWeight` switched off, which must
  //   land back on the BASELINE row if the first row's movement belongs to `latWeight` and to nothing else.
  //
  // None of them changes what the engine IS — the same flags, the same weights, the same graph — so a
  // difference between them is a statement about the corpus, which is why they are corpus rows and not
  // ablation rows, and why the label names the corpus rather than the knob.
  {
    // The only view in which a pre/post pair exists at all. If this row is inert, the propagation channel
    // has no effect on this benchmark and the corner of the Deng-Yu mathematics that enters the ranking is
    // measured — for the first time on RCAEval.
    flags: { ...ALL_OFF_FLAGS },
    latencyView: 'whole-file',
    label: 'LAT WHOLE FILE (corpus edgeLatency=whole-file)',
  },
  {
    // THE FOURTH CELL OF THE 2x2, and the one the latency-channel-views benchmark note named as owed: the supplied
    // corpus read WITHOUT the floor.
    //
    // The two groups above never met. The weight/floor group varies its two knobs on the PUBLISHED corpus
    // (`LAT NO FLOOR`), and the corpus group changes only which derivation the array comes from (`LAT WHOLE
    // FILE`), so the cross product had three of its four cells — shipped x floor on, shipped x floor off,
    // whole-file x floor on — and the missing one is the only row that separates two readings of the same
    // zero. `LAT WHOLE FILE` returning `Δ+0.0` on RE3 is consistent with BOTH "the supplied channel is inert
    // there" and "the channel is supplied and the floor masks every rise it has"; the floor removes rises
    // STRICTLY between 1 and `latMinRise = 10.3`, which on a per-edge ratio is the whole of the interesting
    // range. `1` is the value `computeEdgeLatencyScores` documents as identical to the pre-floor term, so it
    // is the channel's own reference point rather than a number chosen here.
    //
    // It varies TWO axes, which is why the label names both: a label naming only the corpus would invite the
    // movement (or its absence) to be read as a statement about the corpus alone.
    flags: { ...ALL_OFF_FLAGS },
    latencyView: 'whole-file',
    overrides: { latMinRise: 1 },
    label: 'LAT WHOLE FILE + NO FLOOR (latMinRise=1)',
  },
  {
    // The published input with only the unit repaired: the cap kept. Separates "the cap starves the
    // channel" from "the unit defect emptied it" by holding everything else identical.
    flags: { ...ALL_OFF_FLAGS },
    latencyView: 'capped',
    label: 'LAT CAPPED (corpus edgeLatency=capped)',
  },
  {
    // The control. `latWeight = 0` on the whole-file corpus must return to the BASELINE row; if it does not,
    // the first row's movement came from something other than the term the label credits it to.
    flags: { ...ALL_OFF_FLAGS },
    overrides: { latWeight: 0 },
    latencyView: 'whole-file',
    label: 'LAT WHOLE FILE + LAT OFF',
  },
  // ── The two priors the battery had never varied ──
  //
  // the ablation findings v2 recorded its own residue as a candidate rather than a number: the ledger's
  // rows did not sum to the golden's cells, and **the never-ablated numeric terms were what was left** —
  // `poolMetricPenaltyWeight` (0.0679) and `stabilityWeight` (0.007352). Both ran at full shipped strength
  // in every configuration of every battery, so their contribution was not a zero, it was UNMEASURED.
  //
  // They are also the only levers left on RE1, which is the suite that blocks every global PRISM weight:
  // RE1 carries **no `logs.csv` and no `traces.csv` at all** (the golden's own artifact records
  // `[log] No log data available for 125 cases` three times), so a boolean signal there has no input to act
  // on and reads a zero that says nothing about the term. A numeric prior acts on the metric anomaly the
  // suite does have, which is why these two rows are the only ones in the battery that can move it.
  {
    // The pool-dominance penalty OFF. The term exists to stop a service that pools many metrics from
    // outranking the source on volume alone; if it is worth nothing, removing it removes a chance to be
    // wrong, and it is dispatchable on both benchmarks.
    flags: { ...ALL_OFF_FLAGS },
    overrides: { poolMetricPenaltyWeight: 0 },
    label: 'POOL PENALTY OFF (poolMetricPenaltyWeight=0)',
  },
  {
    // The decisive-stability prior OFF. `0` is the value where the term is absent; the shipped 0.007352 is
    // its owner constant, and the row's own config line states which of the two it ran.
    flags: { ...ALL_OFF_FLAGS },
    overrides: { stabilityWeight: 0 },
    label: 'STABILITY OFF (stabilityWeight=0)',
  },
  {
    // Both, so their interaction is separable from either alone.
    flags: { ...ALL_OFF_FLAGS },
    overrides: { poolMetricPenaltyWeight: 0, stabilityWeight: 0 },
    label: 'POOL PENALTY + STABILITY OFF',
  },
];

/**
 * Two rows that build the same engine arguments measure the same thing, whatever their labels say.
 *
 * ## Why this is a function here and not an assertion in a test
 *
 * The battery is read as *"these rows differ in one thing, and the difference between their numbers is what
 * that thing is worth"*. A row whose configuration is identical to another's can only report that difference
 * against itself, which is zero — and a zero in a results table is read as a measurement. Five rows of this
 * table were in that state until a previous revision (`+SelfLearn` and the three joint rows that carried it, all
 * setting a flag that no constructor argument read), and the artifact reported them beside rows that do move.
 *
 * A test would catch the next one **after** a run; this runs **before** it, so a battery that cannot answer a
 * question refuses to spend the runs.
 *
 * ## The key includes the corpus, and that is not a detail
 *
 * A row that ranks on another view of `edgeLatency` builds the same two constructor arguments as the shipped
 * one and would be a "duplicate" by the engine-arguments key alone — while it is a different INPUT, and the
 * whole point of those rows. The same is true of `extraTraceValidation`, which the runner applies to the corpus
 * before the engine sees it. The key is therefore the configuration the row builds **plus** the two axes it can
 * vary outside that configuration.
 *
 * @param rows - The battery's rows.
 * @returns The labels of every row whose (engine arguments, corpus) pair repeats one that came before it, in
 *   declaration order. Empty when the table is a set.
 */
export function duplicateRows(rows: readonly AblationRow[]): string[] {
  const seen = new Map<string, string>();
  const duplicates: string[] = [];
  for (const row of rows) {
    const key = [
      formatAblationConfigLine(row.flags, row.overrides),
      // The two axes a row can vary OUTSIDE the engine's constructor arguments. Both are real — the trace
      // pass changes what the runner feeds the engine, the corpus view changes the input — and neither is
      // printed on the configuration line, so a key built from that line alone would call the rows duplicates.
      `traceValidation=${row.flags.extraTraceValidation}`,
      `corpus=${row.latencyView ?? 'shipped'}`,
    ].join('|');
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, row.label);
      continue;
    }
    duplicates.push(`${row.label} (same configuration as ${first})`);
  }
  return duplicates;
}

/**
 * Refuse a battery that contains a row measuring nothing of its own.
 *
 * @param rows - The battery's rows.
 * @throws Error naming every duplicate and the row it repeats, when there is one.
 */
export function assertRowsAreDistinct(rows: readonly AblationRow[]): void {
  const duplicates = duplicateRows(rows);
  if (duplicates.length === 0) return;
  throw new Error(
    `ablation battery has ${duplicates.length} row(s) that build a configuration already present:\n  ` +
      duplicates.join('\n  ') +
      '\nA row whose configuration repeats another reports the difference between a thing and itself.',
  );
}
