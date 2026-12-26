/**
 * Re-score the OPS-Lite board population from a per-case verdict artifact.
 *
 * ## Command
 *
 *   pnpm exec tsx benchmarks/src/run-ops-lite-score.ts \
 *     --rows <per-case.ndjson> [--out <report.json>]
 *
 * The runner is a second READER of a verdict file, not a second engine: it never re-ranks or re-judges. It calls
 * {@link scoreOpsLite} — the one scorer — and refuses a file whose lines are not verdict objects, so a truncated
 * artifact cannot silently report a higher average by having dropped its failures. The published board entry for
 * this population is ShapleyIQ 35.00 % Top@1; the runner prints the margin against it so the claim is checkable.
 *
 * @module benchmarks/run-ops-lite-score
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { formatOpsLiteScore, scoreOpsLite, type OpsLiteVerdict } from './ops-lite-score.js';

/** ShapleyIQ's published Top@1 on this exact 500-case population. */
const PUBLISHED_BEST_TOP1 = 0.35;

interface Args {
  readonly rows: string;
  readonly out: string | null;
}

function parseArgs(argv: readonly string[]): Args {
  let rows: string | null = null;
  let out: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--rows' && next !== undefined) {
      rows = next;
      i += 1;
    } else if (arg === '--out' && next !== undefined) {
      out = next;
      i += 1;
    } else if (arg === '--help') {
      process.stdout.write(
        'usage: run-ops-lite-score --rows <per-case.ndjson> [--out <report.json>]\n',
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg ?? '(missing)'}`);
    }
  }
  if (rows === null) throw new Error('--rows is required');
  return { rows, out };
}

/** Read verdict rows, refusing any line that is not an object with the three required fields. */
function readRows(path: string): readonly OpsLiteVerdict[] {
  const text = readFileSync(path, 'utf8');
  const rows: OpsLiteVerdict[] = [];
  let lineNo = 0;
  for (const line of text.split('\n')) {
    lineNo += 1;
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`${path}:${lineNo}: not valid JSON`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`${path}:${lineNo}: row is not an object`);
    }
    const row = parsed as Record<string, unknown>;
    if (
      !Array.isArray(row['accepted']) ||
      !Array.isArray(row['ranked']) ||
      typeof row['datapack'] !== 'string'
    ) {
      throw new Error(`${path}:${lineNo}: row lacks datapack/accepted/ranked`);
    }
    rows.push({
      datapack: row['datapack'],
      accepted: row['accepted'] as string[],
      ranked: row['ranked'] as string[],
    });
  }
  return rows;
}

function main(): void {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }

  const rows = readRows(args.rows);
  const score = scoreOpsLite(rows);
  const digest = createHash('sha256').update(readFileSync(args.rows)).digest('hex');

  process.stdout.write(`${formatOpsLiteScore(score)}\n`);
  process.stdout.write(
    `vs published best (ShapleyIQ ${(PUBLISHED_BEST_TOP1 * 100).toFixed(2)}%): ` +
      `${((score.top1 - PUBLISHED_BEST_TOP1) * 100).toFixed(1)} pp\n`,
  );
  process.stdout.write(`sha256 ${digest}\n`);

  if (args.out !== null) {
    writeFileSync(
      args.out,
      `${JSON.stringify({ schema: 1, source: args.rows, digest, score }, null, 2)}\n`,
    );
  }
}

main();
