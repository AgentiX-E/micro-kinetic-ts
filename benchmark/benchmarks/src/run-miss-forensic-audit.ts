/**
 * Runner for the 573 miss-level forensic audit.
 *
 * Reads the recorded verdict rows, the fresh replay's rows and term dump, re-derives the miss
 * verdicts and arithmetic independently (`miss-forensic-audit.ts`), classifies each miss against
 * the FSE'26 fault-propagation taxonomy (`miss-taxonomy.ts`) from the raw cases, prints the audit
 * tables and writes one JSON artifact. Read-only: it never writes to the corpus or the engine.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-miss-forensic-audit.ts \
 *     --recorded <recorded-per-case.ndjson> --fresh <fresh-per-case.ndjson> \
 *     --fresh-dump <fresh-terms.ndjson> --data-dir <rcabench-json-root> --out <json>
 *
 * @module benchmarks/run-miss-forensic-audit
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { FSE26Loader, expandMetricTimestamps } from '../../src/kinetic/benchmarks/index.js';

import { readPerCaseVerdicts } from './fse26-per-case.js';
import { auditMisses, findMissRows, type MissAuditRow } from './miss-forensic-audit.js';
import {
  classifyTaxonomy,
  classifyTaxonomyBounded,
  classifyTaxonomyPerMetric,
  type MetricSeriesRow,
  type SymptomCaseInput,
  type TaxonomyResult,
} from './miss-taxonomy.js';
import {
  assertResultConfigsMatch,
  readResultConfig,
  type ConfigProvenance,
} from './result-config-guard.js';
import { readTermsDump } from './terms-dump.js';

/** Parsed runner arguments. */
interface AuditArgs {
  readonly recorded: string;
  readonly fresh: string;
  readonly freshDump: string;
  readonly recordedResults: string;
  readonly freshResults: string;
  readonly dataDir: string;
  readonly out: string;
}

/** Parse the required `--flag value` pairs, refusing unknown flags and missing arguments. */
export function parseAuditArgs(argv: readonly string[]): AuditArgs {
  const values = new Map<string, string>();
  const known = new Set([
    '--recorded',
    '--fresh',
    '--fresh-dump',
    '--recorded-results',
    '--fresh-results',
    '--data-dir',
    '--out',
  ]);
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    if (!known.has(flag)) throw new Error(`unknown flag: ${flag}`);
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${flag}`);
    values.set(flag, value);
  }
  for (const flag of known) {
    if (!values.has(flag)) {
      throw new Error(
        '--recorded, --fresh, --fresh-dump, --recorded-results, --fresh-results, --data-dir and --out are required',
      );
    }
  }
  return {
    recorded: values.get('--recorded')!,
    fresh: values.get('--fresh')!,
    freshDump: values.get('--fresh-dump')!,
    recordedResults: values.get('--recorded-results')!,
    freshResults: values.get('--fresh-results')!,
    dataDir: values.get('--data-dir')!,
    out: values.get('--out')!,
  };
}

/** Build the taxonomy input of one raw case: metrics as aligned rows, ERROR log timestamps per service. */
export function symptomInputOf(raw: {
  readonly injectTimeMs: number;
  readonly groundTruthServices: readonly string[];
  readonly metrics: Readonly<
    Record<
      string,
      readonly {
        readonly timestamps?: readonly number[];
        readonly start?: number;
        readonly step?: number;
        readonly values: readonly number[];
        readonly metric: string;
      }[]
    >
  >;
  readonly logs?: readonly {
    readonly timestamp: number;
    readonly service: string;
    readonly level: string;
  }[];
}): SymptomCaseInput {
  const metrics: Record<string, readonly MetricSeriesRow[]> = {};
  for (const [service, seriesList] of Object.entries(raw.metrics)) {
    metrics[service] = seriesList.map((series) => ({
      metric: series.metric,
      timestamps: expandMetricTimestamps(series),
      values: series.values,
    }));
  }
  const errorLogTimesByService: Record<string, number[]> = {};
  for (const entry of raw.logs ?? []) {
    if (entry.level.toUpperCase() !== 'ERROR') continue;
    const list = errorLogTimesByService[entry.service] ?? [];
    list.push(entry.timestamp);
    errorLogTimesByService[entry.service] = list;
  }
  return {
    injectTimeMs: raw.injectTimeMs,
    accepted: raw.groundTruthServices,
    metrics,
    errorLogTimesByService,
  };
}

/** Print the audit tables. */
function printReport(
  audit: ReturnType<typeof auditMisses>,
  taxonomy: readonly { readonly datapack: string; readonly result: TaxonomyResult }[],
  bounded: readonly { readonly datapack: string; readonly result: TaxonomyResult }[],
  perMetric: readonly { readonly datapack: string; readonly result: TaxonomyResult }[],
  provenance: ConfigProvenance,
): void {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log("  575 miss-level forensic audit — 22 FSE'26 misses");
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`config: ${provenance.comparedFields} fields identical (recorded vs fresh)`);
  console.log(
    `replay: recorded=${audit.replay.recorded} fresh=${audit.replay.fresh} matched=${audit.replay.matched} ` +
      `orderMatches=${audit.replay.orderMatches} missing=${audit.replay.missingInFresh.length} ` +
      `extra=${audit.replay.extraInFresh.length} mismatches=${audit.replay.mismatches.length}`,
  );
  console.log('');
  console.log(
    'miss                              head                      sorted-head               F1  margin     truth rank pool tied-win D',
  );
  for (const row of audit.rows) {
    const margin = row.margin === null ? 'null' : row.margin.toFixed(6);
    console.log(
      `${row.datapack.padEnd(33)} ${String(row.publishedHead).padEnd(25)} ${String(row.scoreSortedHead).padEnd(25)} ` +
        `${row.findingF1 ? 'Y' : 'n'}  ${margin.padEnd(10)} ${String(row.truthRank).padEnd(5)} ${String(row.pool).padEnd(4)} ` +
        `${row.acceptedWinsTieBreak ? 'Y' : 'n'}        ${row.defectReasons.join(',') || '-'}`,
    );
  }
  const arithMax = Math.max(0, ...audit.rows.map((row) => row.arithmetic.maxAbs));
  const arithRel = Math.max(0, ...audit.rows.map((row) => row.arithmetic.maxRel));
  console.log('');
  console.log(
    `arithmetic: max|sum-score|=${arithMax.toExponential(3)} maxRel=${arithRel.toExponential(3)} ` +
      `mismatchedCandidates=${audit.rows.reduce((sum, row) => sum + row.arithmetic.mismatches.length, 0)} ` +
      `nullScores=${audit.rows.reduce((sum, row) => sum + row.arithmetic.nullScores, 0)}`,
  );
  console.log(
    `defects: D1=${audit.defects.D1} D2=${audit.defects.D2} D3=${audit.defects.D3} ` +
      `D4=${audit.defects.D4} D5=${audit.defects.D5} defectCases=${audit.defectCases.length} ` +
      `findingsF1=${audit.findingsF1.length}`,
  );
  const counts = { I: 0, II: 0, III: 0 };
  for (const one of taxonomy) counts[one.result.type] += 1;
  console.log(`taxonomy: Type I=${counts.I} Type II=${counts.II} Type III=${counts.III}`);
  for (const one of taxonomy) {
    console.log(
      `  ${one.datapack.padEnd(33)} Type ${one.result.type.padEnd(3)} insideMax=${one.result.insideMax} ` +
        `outsideMax=${one.result.outsideMax} pronouncedIn=${one.result.pronouncedInside.length} ` +
        `pronouncedOut=${one.result.pronouncedOutside.length}`,
    );
  }
  const boundedCounts = { I: 0, II: 0, III: 0 };
  for (const one of bounded) boundedCounts[one.result.type] += 1;
  const finiteUnbounded = taxonomy.every(
    (one) => Number.isFinite(one.result.insideMax) && Number.isFinite(one.result.outsideMax),
  );
  const boundedFinite = bounded.every(
    (one) =>
      Number.isFinite(one.result.insideMax) &&
      Number.isFinite(one.result.outsideMax) &&
      one.result.services.every((s) => Number.isFinite(s.score)),
  );
  console.log(
    `taxonomy bounded: Type I=${boundedCounts.I} Type II=${boundedCounts.II} Type III=${boundedCounts.III} ` +
      `boundedFinite=${boundedFinite} unboundedFinite=${finiteUnbounded}`,
  );
  for (const one of bounded) {
    console.log(
      `  ${one.datapack.padEnd(33)} bounded Type ${one.result.type.padEnd(3)} ` +
        `insideMax=${one.result.insideMax.toFixed(4)} outsideMax=${one.result.outsideMax.toFixed(4)} ` +
        `pronouncedIn=${one.result.pronouncedInside.length} pronouncedOut=${one.result.pronouncedOutside.length}`,
    );
  }
  const perMetricCounts = { I: 0, II: 0, III: 0 };
  for (const one of perMetric) perMetricCounts[one.result.type] += 1;
  const perMetricFinite = perMetric.every(
    (one) =>
      Number.isFinite(one.result.insideMax) &&
      Number.isFinite(one.result.outsideMax) &&
      one.result.services.every((s) => Number.isFinite(s.score)),
  );
  const perMetricCasesPronounced = perMetric.filter(
    (one) => one.result.pronouncedInside.length > 0 || one.result.pronouncedOutside.length > 0,
  ).length;
  console.log(
    `taxonomy per-metric: Type I=${perMetricCounts.I} Type II=${perMetricCounts.II} Type III=${perMetricCounts.III} ` +
      `allFinite=${perMetricFinite} casesWithPronounced=${perMetricCasesPronounced}`,
  );
  for (const one of perMetric) {
    console.log(
      `  ${one.datapack.padEnd(33)} per-metric Type ${one.result.type.padEnd(3)} ` +
        `insideMax=${one.result.insideMax.toFixed(4)} outsideMax=${one.result.outsideMax.toFixed(4)} ` +
        `pronouncedIn=${one.result.pronouncedInside.length} pronouncedOut=${one.result.pronouncedOutside.length}`,
    );
  }
  console.log(`verdict: ${audit.verdict}`);
}

/** Entry point. */
function main(): void {
  const args = parseAuditArgs(process.argv.slice(2));
  const provenance = assertResultConfigsMatch(
    readResultConfig(args.recordedResults),
    readResultConfig(args.freshResults),
  );
  const recordedRows = readPerCaseVerdicts(args.recorded);
  const freshRows = readPerCaseVerdicts(args.fresh);
  const dumpCases = readTermsDump(args.freshDump);
  const missIds = findMissRows(recordedRows).map((row) => row.datapack);

  const audit = auditMisses({ recordedRows, freshRows, dumpCases, missIds });

  const loader = new FSE26Loader();
  const taxonomy = missIds.map((id) => {
    const raw = loader.loadCase(join(args.dataDir, id));
    const input = symptomInputOf(raw);
    return {
      datapack: id,
      result: classifyTaxonomy(input),
      bounded: classifyTaxonomyBounded(input),
      perMetric: classifyTaxonomyPerMetric(input),
    };
  });

  printReport(
    audit,
    taxonomy,
    taxonomy.map((one) => ({ datapack: one.datapack, result: one.bounded })),
    taxonomy.map((one) => ({ datapack: one.datapack, result: one.perMetric })),
    provenance,
  );

  const artifact = {
    configProvenance: { comparedFields: provenance.comparedFields, match: provenance.match },
    misses: audit.misses,
    verdict: audit.verdict,
    defects: audit.defects,
    defectCases: audit.defectCases,
    findingsF1: audit.findingsF1,
    replay: {
      recorded: audit.replay.recorded,
      fresh: audit.replay.fresh,
      matched: audit.replay.matched,
      orderMatches: audit.replay.orderMatches,
      missingInFresh: audit.replay.missingInFresh,
      extraInFresh: audit.replay.extraInFresh,
      mismatches: audit.replay.mismatches,
    },
    rows: audit.rows.map((row: MissAuditRow) => ({
      datapack: row.datapack,
      faultType: row.faultType,
      publishedHead: row.publishedHead,
      scoreSortedHead: row.scoreSortedHead,
      publishedIsHit: row.publishedIsHit,
      scoreSortedIsHit: row.scoreSortedIsHit,
      truthRank: row.truthRank,
      pool: row.pool,
      bestAcceptedId: row.bestAcceptedId,
      bestAcceptedScore: row.bestAcceptedScore,
      margin: row.margin,
      roundingRisk: row.roundingRisk,
      tiedAccepted: row.tiedAccepted,
      acceptedWinsTieBreak: row.acceptedWinsTieBreak,
      findingF1: row.findingF1,
      acceptedInPool: row.acceptedInPool,
      arithmetic: {
        maxAbs: row.arithmetic.maxAbs,
        maxRel: row.arithmetic.maxRel,
        mismatches: row.arithmetic.mismatches,
        nullScores: row.arithmetic.nullScores,
      },
      mismatchFresh: row.mismatchFresh,
      mismatchRecorded: row.mismatchRecorded,
      defectReasons: row.defectReasons,
    })),
    taxonomy: taxonomy.map((one) => ({
      datapack: one.datapack,
      type: one.result.type,
      insideMax: one.result.insideMax,
      outsideMax: one.result.outsideMax,
      pronouncedInside: one.result.pronouncedInside,
      pronouncedOutside: one.result.pronouncedOutside,
    })),
    taxonomyBounded: taxonomy.map((one) => ({
      datapack: one.datapack,
      type: one.bounded.type,
      insideMax: one.bounded.insideMax,
      outsideMax: one.bounded.outsideMax,
      pronouncedInside: one.bounded.pronouncedInside,
      pronouncedOutside: one.bounded.pronouncedOutside,
    })),
    taxonomyPerMetric: taxonomy.map((one) => ({
      datapack: one.datapack,
      type: one.perMetric.type,
      insideMax: one.perMetric.insideMax,
      outsideMax: one.perMetric.outsideMax,
      pronouncedInside: one.perMetric.pronouncedInside,
      pronouncedOutside: one.perMetric.pronouncedOutside,
    })),
  };
  writeFileSync(args.out, `${JSON.stringify(artifact, null, 2)}\n`);
  console.log(`artifact written: ${args.out}`);
}

// Only run when invoked as a script, so the helpers stay importable by the unit test.
if (process.argv[1]?.endsWith('run-miss-forensic-audit.ts') === true) {
  main();
}
