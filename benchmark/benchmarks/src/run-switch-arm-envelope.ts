/**
 * Run the switch-arm admission envelope over the recorded FSE'26 terms dump and per-case artifact.
 *
 * Offline arithmetic only: the 16 pre-registered gates, each gate's opened population, repair
 * ceiling, exposure and break-even precision, the expected-net precision frontier, and the
 * proposal replay surface a hosted arm feeds in the next iteration. No model, embedding or network.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-switch-arm-envelope.ts \
 *     --terms <terms.ndjson> --per-case <per-case.ndjson> [--out <json>]
 *
 * @module benchmarks/run-switch-arm-envelope
 */

import { readFileSync, writeFileSync } from 'node:fs';

import { parsePerCaseRecords, parseTermsRecords } from './base-order-screen.js';
import {
  bestGateAt,
  buildSwitchCases,
  envelopeScreen,
  isMiss,
  isReachable,
  PRECISION_GRID,
  REFERENCE_ACCURACY,
  type EnvelopeRow,
} from './switch-arm-envelope.js';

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

/** Format a break-even precision cell. */
function breakEvenCell(row: EnvelopeRow): string {
  return row.breakEvenPrecision === null ? 'n/a' : row.breakEvenPrecision.toFixed(6);
}

/** The minimum break-even precision over gates that can repair at least one miss. */
function minimumBreakEven(rows: readonly EnvelopeRow[]): EnvelopeRow | null {
  let best: EnvelopeRow | null = null;
  for (const row of rows) {
    if (row.misses < 1 || row.breakEvenPrecision === null) continue;
    if (best === null || row.breakEvenPrecision < best.breakEvenPrecision!) best = row;
  }
  return best;
}

/** Run the envelope and print every table. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const terms = parseTermsRecords(readFileSync(args.terms, 'utf8'));
  const perCases = parsePerCaseRecords(readFileSync(args.perCase, 'utf8'));
  const cases = buildSwitchCases(terms, perCases);
  if (cases.length === 0) throw new Error('switch envelope: no cases in the dumps');
  const misses = cases.filter(isMiss).length;
  const hits = cases.length - misses;

  const rows = envelopeScreen(cases);
  const reachable = rows.filter(isReachable).map((row) => row.label);
  const floor = minimumBreakEven(rows);
  const frontier = PRECISION_GRID.map((precision) => {
    const best = bestGateAt(rows, precision);
    if (best === null) throw new Error('switch envelope: empty gate grid');
    return { precision, gate: best.label, expectedNet: best.expectedNet };
  });

  process.stdout.write(`cases ${cases.length} misses ${misses} hits ${hits}\n`);
  process.stdout.write(
    `reference accuracy ${REFERENCE_ACCURACY.toFixed(2)} (published LLM-agent frontier)\n`,
  );
  process.stdout.write('gate opened misses hits breakEven maxNet reachable\n');
  for (const row of rows) {
    process.stdout.write(
      [
        row.label.padEnd(22),
        String(row.opened).padStart(5),
        String(row.misses).padStart(3),
        String(row.hits).padStart(5),
        breakEvenCell(row).padStart(9),
        String(row.maxNet).padStart(3),
        isReachable(row) ? 'yes' : 'no',
      ].join(' ') + '\n',
    );
  }
  process.stdout.write(
    `minimum break-even over positive-ceiling gates: ${
      floor === null ? 'none' : `${floor.breakEvenPrecision!.toFixed(6)} at ${floor.label}`
    }\n`,
  );
  process.stdout.write(
    `reachable gates at ${REFERENCE_ACCURACY.toFixed(2)}: ${reachable.length === 0 ? 'none' : reachable.join(',')}\n`,
  );
  process.stdout.write('\nprecision bestGate expectedNet\n');
  for (const entry of frontier) {
    process.stdout.write(
      `${entry.precision.toFixed(2)} ${entry.gate.padEnd(20)} ${entry.expectedNet >= 0 ? '+' : ''}${entry.expectedNet.toFixed(2)}\n`,
    );
  }

  if (args.out !== '') {
    writeFileSync(
      args.out,
      JSON.stringify(
        {
          cases: cases.length,
          misses,
          hits,
          referenceAccuracy: REFERENCE_ACCURACY,
          gates: rows.map((row) => ({
            label: row.label,
            opened: row.opened,
            misses: row.misses,
            hits: row.hits,
            breakEvenPrecision: row.breakEvenPrecision,
            maxNet: row.maxNet,
            reachable: isReachable(row),
          })),
          minimumBreakEven:
            floor === null ? null : { label: floor.label, value: floor.breakEvenPrecision },
          reachable,
          frontier: frontier.map((entry) => ({
            precision: entry.precision,
            gate: entry.gate,
            expectedNet: entry.expectedNet,
          })),
        },
        null,
        2,
      ) + '\n',
    );
  }
}

main();
