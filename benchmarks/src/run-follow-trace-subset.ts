/**
 * Print the 500-case Follow-the-Trace subset reading over a recorded per-case verdict file.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-follow-trace-subset.ts \
 *     --list data/rcabench/cases_500.txt --per-case <fse26-per-case.ndjson>
 *
 * The list is verified against its pinned SHA-256 before a row is read. Nothing here calls a model
 * or the engine: it filters recorded verdict rows to the 500 listed cases and counts the three cuts.
 *
 * @module benchmarks/run-follow-trace-subset
 */

import { readFileSync } from 'node:fs';

import { isEntryPoint } from './cell-baseline.js';
import type { VerdictRow } from './follow-trace-subset.js';
import {
  FOLLOW_TRACE_CASE_COUNT,
  FOLLOW_TRACE_LIST_SHA256,
  followTraceReading,
  verifyFollowTraceList,
} from './follow-trace-subset.js';

/** The flags this runner accepts. */
interface Args {
  readonly list: string;
  readonly perCase: string;
}

/** Read the flags, refusing an unknown, repeated or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (key !== '--list' && key !== '--per-case') throw new Error(`unexpected argument: ${key}`);
    if (map.has(key)) throw new Error(`repeated flag: ${key}`);
    const value = argv[index + 1] ?? '';
    if (value === '') throw new Error(`${key} needs a value`);
    map.set(key, value);
  }
  const list = map.get('--list');
  const perCase = map.get('--per-case');
  if (list === undefined || perCase === undefined) {
    throw new Error('--list and --per-case are both required');
  }
  return { list, perCase };
}

/** Read a per-case verdict file: one JSON object per line, blank lines ignored. */
function readRows(path: string): VerdictRow[] {
  const rows: VerdictRow[] = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const parsed = JSON.parse(trimmed) as {
      datapack: string;
      accepted: string[];
      ranked: string[];
    };
    rows.push({ datapack: parsed.datapack, accepted: parsed.accepted, ranked: parsed.ranked });
  }
  return rows;
}

/** Percentage to two decimals. */
function pct(numerator: number, denominator: number): string {
  return denominator === 0 ? 'n/a' : ((numerator / denominator) * 100).toFixed(2);
}

/** Run the reading and print one line per cut beside the pinned identity. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const listText = readFileSync(args.list, 'utf8');
  const cases = verifyFollowTraceList(listText);
  const reading = followTraceReading(readRows(args.perCase), cases);
  process.stdout.write(
    `follow-trace-500 list sha256=${FOLLOW_TRACE_LIST_SHA256} cases=${reading.cases}/${FOLLOW_TRACE_CASE_COUNT} scored=${reading.scored} missing=${reading.missing.length}\n`,
  );
  for (const [cut, count] of [
    [1, reading.top1],
    [3, reading.top3],
    [5, reading.top5],
  ] as const) {
    process.stdout.write(
      `Top@${cut} ${count}/${reading.scored} (${pct(count, reading.scored)} %)\n`,
    );
  }
  if (reading.missing.length > 0) {
    process.stdout.write(`missing: ${reading.missing.slice(0, 10).join(', ')}\n`);
  }
}

if (isEntryPoint(process.argv[1], import.meta.url)) main();
