/**
 * Build the FSE-072 full-order external reading from a run's artifacts and read it through the
 * 576 gates (G1/G2/G4), optionally comparing it with a recorded reading through G3.
 *
 * ## Command
 *
 *   pnpm exec tsx benchmarks/src/run-external-reading-fse.ts \
 *     --per-case <fse26-per-case.ndjson> --results <fse26-results.json> \
 *     --leaderboard-dir <fse26-leaderboard> --corpus-id fse-072 \
 *     --corpus-digest <manifest sha256> --engine-digest <engine digest> \
 *     [--cost-yuan 0] [--out <reading.json>] [--compare <reading.json>]
 *
 * Read-only over the run artifacts: it never ranks, never labels and never calls a model. It
 * refuses a reading G1 rejects; a `--compare` mismatch is printed rather than thrown, because an
 * inadmissible comparison is a result about the two readings, not a failed read of one.
 *
 * @module benchmarks/run-external-reading-fse
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import {
  buildFseReading,
  formatFseReadingReport,
  parseFseReadingArgs,
} from './external-reading-fse.js';
import { assertExternalReadingsComparable, type ExternalReading } from './external-reading.js';

const USAGE =
  'usage: run-external-reading-fse --per-case <ndjson> --results <fse26-results.json> ' +
  '--leaderboard-dir <dir> --corpus-id <id> --corpus-digest <sha256> --engine-digest <digest> ' +
  '[--cost-yuan <n>] [--out <json>] [--compare <reading.json>]\n';

const argv = process.argv.slice(2);
if (argv.includes('--help')) {
  process.stdout.write(USAGE);
  process.exit(0);
}

const args = parseFseReadingArgs(argv);
const built = buildFseReading({
  perCasePath: args.perCasePath,
  resultsPath: args.resultsPath,
  leaderboardDir: args.leaderboardDir,
  corpusId: args.corpusId,
  corpusDigest: args.corpusDigest,
  engineDigest: args.engineDigest,
  costYuan: args.costYuan,
});

process.stdout.write(formatFseReadingReport(built));

if (args.out !== '') {
  mkdirSync(dirname(args.out), { recursive: true });
  const payload = { reading: built.reading, score: built.score, digest: built.digest };
  writeFileSync(args.out, `${JSON.stringify(payload, null, 2)}\n`);
  process.stdout.write(`written ${args.out}\n`);
}

if (args.compare !== '') {
  const raw = JSON.parse(readFileSync(args.compare, 'utf8')) as Record<string, unknown>;
  const recorded = (raw.reading ?? raw) as ExternalReading;
  try {
    const comparison = assertExternalReadingsComparable(recorded, built.reading);
    const moves = comparison.moves!;
    process.stdout.write(
      `G3 comparison: admissible=true improved=${String(moves.improved)} regressed=${String(moves.regressed)} unchanged=${String(moves.unchanged)}\n`,
    );
  } catch (error) {
    process.stdout.write(`G3 comparison: not admissible — ${(error as Error).message}\n`);
  }
}
