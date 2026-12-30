/**
 * Run the base-order screen over the recorded FSE'26 terms dump and per-case artifact.
 *
 * Offline arithmetic only: the recorded score identity, the Pareto ledger of the 22 misses over the
 * 25 term contributions, the pairwise conflict certificate over the recorded values, and the 24
 * pre-registered quiet-truth reorder arms with both `hashId(datapack) % 2` halves. Nothing here
 * calls a model, an embedding or the engine.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-base-order-screen.ts \
 *     --terms <terms.ndjson> --per-case <per-case.ndjson> [--out <json>]
 *
 * @module benchmarks/run-base-order-screen
 */

import { readFileSync, writeFileSync } from 'node:fs';

import {
  CONFLICT_TOLERANCE,
  differenceVector,
  enumeratePairCertificates,
  evaluatePublished,
  findMisses,
  paretoLedger,
  parsePerCaseRecords,
  parseTermsRecords,
  prepareScreenCase,
  quietArmLabel,
  screenQuietGrid,
  splitHalves,
  TERM_NAMES,
  verifyAdditivity,
  witnessOf,
  type ConflictRow,
  type QuietReading,
  type RecordedPerCase,
  type RecordedTermsCase,
  type ScreenCase,
} from './base-order-screen.js';

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly perCase: string;
  readonly out: string;
}

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    map.set(key.slice(2), argv[index + 1] ?? '');
  }
  const allowed = new Set(['terms', 'per-case', 'out']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  const terms = map.get('terms') ?? '';
  const perCase = map.get('per-case') ?? '';
  const out = map.get('out') ?? '';
  if (terms === '' || perCase === '') throw new Error('--terms and --per-case are required');
  return { terms, perCase, out };
}

/** The published head of a per-case record. */
function headOf(one: RecordedPerCase): string {
  return one.ranked[0]!;
}

/** Join the two dumps into the case list the quiet arms read, refusing a broken join. */
function screenCasesOf(
  records: readonly RecordedTermsCase[],
  perCases: readonly RecordedPerCase[],
): readonly ScreenCase[] {
  const perByDatapack = new Map(perCases.map((one) => [one.datapack, one]));
  return records.map((record) => {
    const perCase = perByDatapack.get(record.datapack);
    if (perCase === undefined) throw new Error(`per-case artifact has no case ${record.datapack}`);
    const recordedHead = record.candidates[0]?.id;
    if (recordedHead !== headOf(perCase)) {
      throw new Error(
        `case ${record.datapack}: candidates[0]=${String(recordedHead)} but ranked[0]=${headOf(perCase)}`,
      );
    }
    const recordAccepted = [...record.accepted].sort().join('\n');
    const perAccepted = [...perCase.accepted].sort().join('\n');
    if (recordAccepted !== perAccepted) {
      throw new Error(`case ${record.datapack}: the two dumps disagree on the accepted answers`);
    }
    return prepareScreenCase(record, perCase.accepted);
  });
}

/** Format a reading's net Top@1 for a table cell. */
function netOf(reading: QuietReading): number {
  return reading.gains - reading.losses;
}

/** One formatted arm row. */
function formatArmRow(label: string, reading: QuietReading): string {
  const net = netOf(reading);
  return [
    label.padEnd(28),
    String(reading.reach).padStart(5),
    String(reading.top1).padStart(5),
    String(reading.top3).padStart(5),
    String(reading.top5).padStart(5),
    `${reading.gains >= 0 ? '+' : ''}${reading.gains}`.padStart(4),
    `-${reading.losses}`.padStart(5),
    String(reading.moved).padStart(5),
    `${net >= 0 ? '+' : ''}${net}`.padStart(5),
  ].join(' ');
}

/** Run the screen and print every table. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const records = parseTermsRecords(readFileSync(args.terms, 'utf8'));
  const perCases = parsePerCaseRecords(readFileSync(args.perCase, 'utf8'));
  const additivity = verifyAdditivity(records);
  if (additivity.mismatches.length > 0) {
    throw new Error(
      `additivity identity failed on ${additivity.mismatches.length} candidate(s): ${additivity.mismatches.slice(0, 5).join(', ')}`,
    );
  }
  const cases = screenCasesOf(records, perCases);
  const baseline = evaluatePublished(cases);
  const misses = findMisses(perCases);
  const ledger = paretoLedger(records, perCases);

  process.stdout.write(
    `cases ${records.length} candidates ${additivity.candidates} additivity mismatches 0\n`,
  );
  process.stdout.write(
    `published top1=${baseline.top1} top3=${baseline.top3} top5=${baseline.top5} misses=${misses.length}\n`,
  );
  process.stdout.write(
    `pareto: misses=${ledger.misses} dominated=${ledger.dominated} reachable=${ledger.reachable}\n`,
  );
  process.stdout.write('term headLeads truthLeads\n');
  for (const name of TERM_NAMES) {
    process.stdout.write(
      `${name.padEnd(16)} ${String(ledger.channelHeadLeads[name]).padStart(5)} ${String(ledger.channelTruthLeads[name]).padStart(5)}\n`,
    );
  }
  for (const row of ledger.rows) {
    process.stdout.write(
      `\n${row.datapack} ${row.faultType} head=${row.head} witness=${row.witness} truthRank=${row.truthRank}\n` +
        `  headLeads=${row.comparison.headLeads.join(',') || 'none'}\n` +
        `  truthLeads=${row.comparison.truthLeads.join(',') || 'none'}\n`,
    );
  }

  const recordByDatapack = new Map(records.map((record) => [record.datapack, record]));
  const conflictRows: ConflictRow[] = misses.map((one) => {
    const record = recordByDatapack.get(one.datapack);
    if (record === undefined) throw new Error(`terms dump has no case ${one.datapack}`);
    const head = record.candidates.find((candidate) => candidate.id === headOf(one));
    if (head === undefined) throw new Error(`head ${headOf(one)} of ${one.datapack} not found`);
    const witness = witnessOf(record, one.accepted);
    if (witness === undefined) throw new Error(`case ${one.datapack} has no accepted candidate`);
    return { datapack: one.datapack, difference: differenceVector(witness, head) };
  });
  const certificates = enumeratePairCertificates(conflictRows).filter(
    (certificate) => certificate.residual <= CONFLICT_TOLERANCE,
  );
  process.stdout.write(
    `\nconflict certificates: ${certificates.length} of ${(conflictRows.length * (conflictRows.length - 1)) / 2}\n`,
  );
  for (const certificate of certificates) {
    process.stdout.write(
      `  [${certificate.first},${certificate.second}] ${certificate.datapackFirst} x ${certificate.datapackSecond} ` +
        `lambda=${certificate.lambda.toFixed(6)} lo=${certificate.lo.toFixed(6)} hi=${certificate.hi.toFixed(6)} residual=${certificate.residual.toFixed(12)}\n`,
    );
  }
  const grid = screenQuietGrid(cases);
  process.stdout.write('\nlabel reach top1 top3 top5 gains losses moved net\n');
  process.stdout.write(formatArmRow('published', grid.baseline) + '\n');
  for (const row of grid.rows) process.stdout.write(formatArmRow(row.label, row.reading) + '\n');

  const halves = splitHalves(cases);
  const halfSummaries = halves.map((half, index) => {
    const halfGrid = screenQuietGrid(half);
    process.stdout.write(
      `\nhalf=${String(index)} n=${half.length} baseline top1=${halfGrid.baseline.top1}\n`,
    );
    for (const row of halfGrid.rows) {
      process.stdout.write(
        `${quietArmLabel(row.arm).padEnd(28)} top1=${row.reading.top1} net=${netOf(row.reading) >= 0 ? '+' : ''}${netOf(row.reading)}\n`,
      );
    }
    return {
      half: index,
      n: half.length,
      baseline: halfGrid.baseline,
      rows: halfGrid.rows,
    };
  });

  if (args.out !== '') {
    writeFileSync(
      args.out,
      JSON.stringify(
        {
          cases: records.length,
          candidates: additivity.candidates,
          published: baseline,
          misses: misses.length,
          ledger,
          certificates,
          arms: {
            baseline: grid.baseline,
            rows: grid.rows.map((row) => ({ label: row.label, reading: row.reading })),
          },
          halves: halfSummaries,
        },
        null,
        2,
      ) + '\n',
    );
  }
}

main();
