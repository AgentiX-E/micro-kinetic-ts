/**
 * Re-score the OPS-Lite board population from a per-case verdict artifact.
 *
 * ## Why this exists
 *
 * OPS-Lite (`ops-lite-fault-service-seed42`, 500 cases) is the RCABench board's SECOND population and the one
 * whose ranking INVERTS relative to the FSE'26 TrainTicket half (ShapleyIQ leads at 35.00 %, MicroRCA sits at
 * 9.40 %). A number quoted in a report is not a measurement a reader can check: this module turns the run's
 * per-case verdict file into the Top@k table, the four system subsets and the integrity counters, so the claim
 * is re-scorable from the artifact at zero model cost — the same discipline the FSE'26 half earned with
 * `fse26-per-case.ts`.
 *
 * The scorer is a SECOND reader of a verdict file, not a second engine: it never re-ranks and never re-judges.
 * It uses the repository's own `computeAvgAtKMultiLabel` over each row's `accepted` set, so a hybrid case with
 * two root services is credited when either is named first — the exact rule `run-fse26.ts` scored with.
 * The one thing it ADDS is the population split: `batch-*` (the native OpenRCA 2.0 batches), `hs*` (HotelSearch),
 * `ts*` (TrainTicket) and `otel*` (OTel Demo) are four different systems, and an average that hid a system with
 * no signal would be an average nobody could localise.
 *
 * @module benchmarks/ops-lite-score
 */

import { computeAvgAtKMultiLabel } from '../../packages/kinetic/src/benchmarks/runners/metrics.js';

/** The four system families OPS-Lite mixes, in report order. */
export const OPS_LITE_POPULATIONS = ['batch', 'hs', 'ts', 'otel'] as const;
export type OpsLitePopulation = (typeof OPS_LITE_POPULATIONS)[number];

/** The minimal verdict shape this scorer consumes. */
export interface OpsLiteVerdict {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly ranked: readonly string[];
}

/** One system subset's contribution. */
export interface OpsLiteSubset {
  readonly population: OpsLitePopulation | 'other';
  readonly cases: number;
  readonly top1: number;
  readonly top3: number;
  readonly top5: number;
}

/** The re-scored table. */
export interface OpsLiteScore {
  readonly cases: number;
  readonly top1: number;
  readonly top3: number;
  readonly top5: number;
  /** Rows with no accepted label — a corpus defect, counted rather than dropped. */
  readonly emptyAccepted: number;
  /** Rows with no ranking — an engine defect, counted rather than dropped. */
  readonly emptyRanking: number;
  readonly subsets: readonly OpsLiteSubset[];
}

/**
 * Classify a datapack by its system family.
 *
 * Prefix rather than substring: `hs0-*` and `batch-*` are distinct shapes in
 * the corpus, and a name that matched on containment would file the wrong
 * system under another's number.
 */
export function opsLitePopulation(datapack: string): OpsLitePopulation | 'other' {
  if (datapack.startsWith('batch-')) return 'batch';
  if (/^hs\d*-/.test(datapack)) return 'hs';
  if (/^ts\d*-/.test(datapack)) return 'ts';
  if (datapack.startsWith('otel')) return 'otel';
  return 'other';
}

/**
 * Re-score an OPS-Lite verdict artifact.
 *
 * Empty accepted sets and empty rankings are COUNTED, not dropped: dropping a
 * row would raise the average by removing a failure, which is how an artifact
 * with a defect comes to report a better engine than it ran.
 */
export function scoreOpsLite(rows: readonly OpsLiteVerdict[]): OpsLiteScore {
  const predictions = rows.map((row) => row.ranked);
  const accepted = rows.map((row) => row.accepted);
  const emptyAccepted = rows.filter((row) => row.accepted.length === 0).length;
  const emptyRanking = rows.filter((row) => row.ranked.length === 0).length;

  const subsets: OpsLiteSubset[] = [];
  const groups = new Map<OpsLitePopulation | 'other', OpsLiteVerdict[]>();
  for (const row of rows) {
    const key = opsLitePopulation(row.datapack);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const order: readonly (OpsLitePopulation | 'other')[] = [...OPS_LITE_POPULATIONS, 'other'];
  for (const key of order) {
    const group = groups.get(key);
    if (!group || group.length === 0) continue;
    subsets.push({
      population: key,
      cases: group.length,
      top1: computeAvgAtKMultiLabel(
        group.map((r) => r.ranked),
        group.map((r) => r.accepted),
        1,
      ),
      top3: computeAvgAtKMultiLabel(
        group.map((r) => r.ranked),
        group.map((r) => r.accepted),
        3,
      ),
      top5: computeAvgAtKMultiLabel(
        group.map((r) => r.ranked),
        group.map((r) => r.accepted),
        5,
      ),
    });
  }

  return {
    cases: rows.length,
    top1: computeAvgAtKMultiLabel(predictions, accepted, 1),
    top3: computeAvgAtKMultiLabel(predictions, accepted, 3),
    top5: computeAvgAtKMultiLabel(predictions, accepted, 5),
    emptyAccepted,
    emptyRanking,
    subsets,
  };
}

/** A fixed-width percentage, used by the runner's console table. */
export function formatOpsLitePct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Render the re-scored table as text. */
export function formatOpsLiteScore(score: OpsLiteScore): string {
  const lines: string[] = [
    `OPS-Lite re-score: ${score.cases} cases`,
    `  Top@1 ${formatOpsLitePct(score.top1)}  Top@3 ${formatOpsLitePct(score.top3)}  Top@5 ${formatOpsLitePct(score.top5)}`,
    `  empty accepted ${score.emptyAccepted}  empty ranking ${score.emptyRanking}`,
  ];
  for (const subset of score.subsets) {
    lines.push(
      `  ${subset.population.padEnd(6)} ${String(subset.cases).padStart(3)} cases  ` +
        `Top@1 ${formatOpsLitePct(subset.top1)}  Top@3 ${formatOpsLitePct(subset.top3)}  Top@5 ${formatOpsLitePct(subset.top5)}`,
    );
  }
  return lines.join('\n');
}
