/**
 * Aggregation and rendering for the tau-channel ablation.
 *
 * Two claims are kept strictly apart, because a mechanism can be live in principle and inert on a
 * particular fixture: `MECHANISM` = the switch reorders a ranking on a tree with a real latency scale;
 * `BENCHMARK` = the switch reorders on the synthetic NORMALISED lower-bound probe (p99Latency 1, where
 * exp(-1/1000) ≈ 0.999). A previous revision measured the real topology configs and found all 121 matched
 * edges are 10–100 ms (real-scale), so this probe is NOT a stand-in for the scored corpora; see
 * `tau-topology-latency.ts`. A dormant probe earns NO accuracy credit, however sound the mechanism is.
 *
 * @module benchmarks/tau-ablation-report
 */

/** One case's on/off comparison, with the edge latency scale it was run at. */
export interface TauCaseRow {
  readonly name: string;
  /** Whether Top-1 changed between tau on and tau off. */
  readonly top1Changed: boolean;
  /** Number of K positions that changed. */
  readonly changedPositions: number;
  /** Representative edge p99Latency for the case, in the engine's latency units. */
  readonly latencyScale: number;
}

/** Population-level result. */
export interface TauAblationAggregate {
  readonly cases: number;
  readonly top1Changed: number;
  readonly changedPositionsTotal: number;
  /** True when at least one case reorders — the switch reaches the ranking. */
  readonly mechanicallyLive: boolean;
  readonly realScaleCases: number;
  readonly normalisedCases: number;
  readonly realScaleTop1Changed: number;
  readonly normalisedTop1Changed: number;
}

/** A latency at or above this is a real ms scale; below it is the benchmark's normalised scale. */
export const REAL_SCALE_THRESHOLD = 10;

/**
 * Aggregate per-case rows into the mechanism/benchmark split.
 *
 * @param rows - Per-case on/off results.
 * @returns The aggregate, with mechanism liveness and per-scale Top-1 counts.
 */
export function aggregateTauAblation(rows: readonly TauCaseRow[]): TauAblationAggregate {
  let top1Changed = 0;
  let changedPositionsTotal = 0;
  let realScaleCases = 0;
  let normalisedCases = 0;
  let realScaleTop1Changed = 0;
  let normalisedTop1Changed = 0;
  for (const r of rows) {
    if (r.top1Changed) top1Changed += 1;
    changedPositionsTotal += r.changedPositions;
    if (r.latencyScale >= REAL_SCALE_THRESHOLD) {
      realScaleCases += 1;
      if (r.top1Changed) realScaleTop1Changed += 1;
    } else {
      normalisedCases += 1;
      if (r.top1Changed) normalisedTop1Changed += 1;
    }
  }
  return {
    cases: rows.length,
    top1Changed,
    changedPositionsTotal,
    mechanicallyLive: top1Changed > 0,
    realScaleCases,
    normalisedCases,
    realScaleTop1Changed,
    normalisedTop1Changed,
  };
}

/**
 * Render the report, refusing any accuracy claim when the benchmark-scale switch is dormant.
 *
 * @param agg - The aggregate.
 * @returns The block, with MECHANISM and BENCHMARK stated separately.
 */
export function formatTauAblationReport(agg: TauAblationAggregate): string {
  const mechanism = agg.mechanicallyLive
    ? `LIVE (${agg.top1Changed}/${agg.cases} cases reorder with the switch)`
    : 'DORMANT (no case reordered)';
  const benchmarkChange =
    agg.realScaleCases > 0 ? `${agg.realScaleTop1Changed}/${agg.realScaleCases}` : 'n/a';
  const normalisedChange =
    agg.normalisedCases > 0 ? `${agg.normalisedTop1Changed}/${agg.normalisedCases}` : 'n/a';
  const claim =
    agg.normalisedTop1Changed > 0
      ? `BENCHMARK: ${normalisedChange} normalised-latency cases reorder — τ contributes on this corpus.`
      : 'BENCHMARK: NO accuracy contribution measured on normalised-latency cases.';
  return [
    'τ-channel ablation (Deng-Yu source + propagation term)',
    `  MECHANISM: ${mechanism}`,
    `  real-scale Top-1 change: ${benchmarkChange}; normalised-latency Top-1 change: ${normalisedChange}`,
    `  ${claim}`,
    '  Caveat: the normalised column is a synthetic p99Latency=1 probe (exp(-1/1000)≈0.999), not the corpus;',
    '  real topology edges are 10–100ms (see tau-topology-latency.ts). No dormant probe earns accuracy credit.',
    `  ${agg.top1Changed}/${agg.cases} total cases reordered; ${agg.changedPositionsTotal} K-positions moved.`,
  ].join('\n');
}
