/**
 * Run the `logTransfer` reallocation screen over a recorded terms dump (a previous revision).
 *
 * For every case that records a non-zero `logTransfer` slope, the runner replays the case's log,
 * latency and transfer maps from its raw logs and raw edges through the engine functions
 * (`replayLogTransfer`, the earlier record replay), verifies the replayed slope against the recorded slope on
 * every candidate, and verifies that the replayed origins reproduce the recorded slopes. The screen
 * then re-scores the recorded candidates offline. Nothing here calls a model or the engine.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-log-transfer-reallocation-screen.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> [--cases-500 <list>]
 *
 * @module benchmarks/run-log-transfer-reallocation-screen
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildFSE26CallGraph } from '../../src/kinetic/benchmarks/index.js';

import { hashId } from './agentic-sampling.js';
import { admitsLatEdge, type RawLatCase } from './lat-carrier-census.js';
import { FSE26_BASELINE_SHRINK_MS } from './lat-credit-screen.js';
import {
  anomalyContextFromTerms,
  FSE26_LOG_TRANSFER_WEIGHT,
  replayLogTransfer,
  transferOrigins,
  type RawLogTransferCase,
} from './log-transfer-carrier-census.js';
import {
  measuredEdgeKey,
  screenReallocationGrid,
  screenReallocationResort,
  type ReallocationCandidate,
  type ReallocationCase,
  type ReallocationOrigin,
  type ReallocationReading,
} from './log-transfer-reallocation-screen.js';

/** One recorded term triple. */
type TermTriple = readonly [string, number | null, number | null];

/** One candidate line of the terms dump. */
interface TermsCandidate {
  readonly id: string;
  readonly score: number;
  readonly terms: readonly TermTriple[];
}

/** One line of the terms dump, as much of it as the screen reads. */
interface TermsLine {
  readonly datapack: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly TermsCandidate[];
}

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly dataDir: string;
  readonly cases500: string;
}

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    map.set(key.slice(2), argv[index + 1] ?? '');
  }
  const terms = map.get('terms') ?? '';
  const dataDir = map.get('data-dir') ?? '';
  const cases500 = map.get('cases-500') ?? '';
  const allowed = new Set(['terms', 'data-dir', 'cases-500']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  if (terms === '' || dataDir === '') throw new Error('--terms and --data-dir are required');
  return { terms, dataDir, cases500 };
}

/** The recorded SLOPE (`value`, not `weight × value`) of one term name over a candidate. */
function termSlope(terms: readonly TermTriple[], name: string): number {
  let total = 0;
  for (const [termName, weight, value] of terms) {
    if (termName !== name || weight === null || value === null) continue;
    total += value;
  }
  return total;
}

/** Read the terms dump into screen cases, verifying the transfer replay on every credited case. */
function readCases(args: Args): ReallocationCase[] {
  const lines = readFileSync(args.terms, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const cases: ReallocationCase[] = [];
  let credited = 0;
  for (const line of lines) {
    const row = JSON.parse(line) as TermsLine;
    const recordedTransfer = new Map<string, number>();
    const candidates: ReallocationCandidate[] = [];
    let anyTransfer = false;
    for (const candidate of row.candidates) {
      const logSlope = termSlope(candidate.terms, 'log');
      const latSlope = termSlope(candidate.terms, 'lat');
      const selfSlope = termSlope(candidate.terms, 'selfAnomalyLog1p');
      const transferSlope = termSlope(candidate.terms, 'logTransfer');
      if (transferSlope !== 0) anyTransfer = true;
      recordedTransfer.set(candidate.id, transferSlope);
      candidates.push({
        service: candidate.id,
        score: candidate.score,
        base: candidate.score - FSE26_LOG_TRANSFER_WEIGHT * transferSlope,
        logShare: Math.max(0, logSlope),
        selfSlope,
        latShare: Math.max(0, latSlope),
      });
    }
    if (!anyTransfer) {
      cases.push({
        datapack: row.datapack,
        accepted: row.accepted,
        candidates,
        origins: [],
        outbound: new Map(),
        measured: new Map(),
      });
      continue;
    }
    credited++;
    const raw = JSON.parse(
      readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
    ) as RawLogTransferCase & RawLatCase;
    const anomaly = anomalyContextFromTerms(row.candidates);
    const replay = replayLogTransfer(raw, anomaly);
    for (const candidate of row.candidates) {
      const expected = recordedTransfer.get(candidate.id) ?? 0;
      const got = replay.transfer.get(candidate.id) ?? 0;
      if (Math.abs(got - expected) > 1e-6) {
        throw new Error(
          `${row.datapack}: replayed transfer ${got} disagrees with recorded ${expected} on ${candidate.id}`,
        );
      }
    }
    const nodeIds = new Set(Object.keys(raw.metrics));
    const graph = buildFSE26CallGraph([...nodeIds], raw.traceEdges).edges;
    const outbound = new Map<string, string[]>();
    for (const edge of graph) {
      if (edge.from === edge.to || !nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue;
      const list = outbound.get(edge.from);
      if (list === undefined) outbound.set(edge.from, [edge.to]);
      else list.push(edge.to);
    }
    const origins: ReallocationOrigin[] = transferOrigins(
      replay.logScores,
      replay.latencyScores,
      graph,
      nodeIds,
    );
    const reconstructed = new Map<string, number>();
    for (const origin of origins) {
      reconstructed.set(origin.caller, (reconstructed.get(origin.caller) ?? 0) - origin.amount);
      reconstructed.set(origin.callee, (reconstructed.get(origin.callee) ?? 0) + origin.amount);
    }
    for (const candidate of row.candidates) {
      const expected = recordedTransfer.get(candidate.id) ?? 0;
      const got = reconstructed.get(candidate.id) ?? 0;
      if (Math.abs(got - expected) > 1e-6) {
        throw new Error(
          `${row.datapack}: origin reconstruction ${got} disagrees with recorded ${expected} on ${candidate.id}`,
        );
      }
    }
    const measured = new Map<string, number>();
    for (const edge of raw.traceEdgeLatency ?? []) {
      if (!admitsLatEdge(edge, nodeIds)) continue;
      const [caller, callee, preMeanMs, postMeanMs] = edge;
      const rise = (postMeanMs + FSE26_BASELINE_SHRINK_MS) / (preMeanMs + FSE26_BASELINE_SHRINK_MS);
      const key = measuredEdgeKey(caller, callee);
      if (rise > (measured.get(key) ?? -Infinity)) measured.set(key, rise);
    }
    cases.push({
      datapack: row.datapack,
      accepted: row.accepted,
      candidates,
      origins,
      outbound,
      measured,
    });
  }
  process.stderr.write(
    `logTransfer replay verified on ${credited} credited cases (${cases.length} total)\n`,
  );
  return cases;
}

/** Print one reading row. */
function printRow(label: string, reading: ReallocationReading): void {
  const net = reading.gains - reading.losses;
  const cells = [
    label.padEnd(26),
    String(reading.scored).padStart(4),
    String(reading.reach).padStart(5),
    String(reading.top1).padStart(5),
    String(reading.top3).padStart(5),
    String(reading.top5).padStart(5),
    `${reading.gains >= 0 ? '+' : ''}${reading.gains}`.padStart(4),
    `-${reading.losses}`.padStart(4),
    String(reading.moved).padStart(5),
    `${net >= 0 ? '+' : ''}${net}`.padStart(5),
  ];
  process.stdout.write(cells.join(' ').trimEnd() + '\n');
}

/** Print the published baseline, the weight-0 re-sort and every arm over one case list. */
function printGrid(title: string, cases: readonly ReallocationCase[]): void {
  const grid = screenReallocationGrid(cases);
  process.stdout.write(`=== ${title} (n=${cases.length}) ===\n`);
  process.stdout.write('label'.padEnd(26) + ' scrd reach  top1  top3  top5   gn  ls moved   net\n');
  printRow('published', grid.baseline);
  printRow('re-sort baseline', screenReallocationResort(cases));
  for (const row of grid.rows) printRow(row.label, row.reading);
}

/** Run the screen and print the panel, both hash halves and the optional 500-case subset. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const cases = readCases(args);
  printGrid('panel', cases);
  for (const remainder of [0, 1]) {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    const grid = screenReallocationGrid(half);
    process.stdout.write(`=== half=${remainder} (n=${half.length}) ===\n`);
    printRow('published', grid.baseline);
    printRow('re-sort baseline', screenReallocationResort(half));
    for (const row of grid.rows) printRow(row.label, row.reading);
  }
  if (args.cases500 !== '') {
    const ids = new Set(
      readFileSync(args.cases500, 'utf8')
        .split(/\s+/u)
        .filter((id) => id !== ''),
    );
    printGrid(
      '500-subset',
      cases.filter((one) => ids.has(one.datapack)),
    );
  }
  const grid = screenReallocationGrid(cases);
  const halfGrids = [0, 1].map((remainder) => {
    const half = cases.filter((one) => hashId(one.datapack) % 2 === remainder);
    return new Map(screenReallocationGrid(half).rows.map((row) => [row.label, row.reading]));
  });
  const passing = grid.rows.filter((row) => {
    const net = row.reading.gains - row.reading.losses;
    if (net <= 0) return false;
    if (row.reading.top3 < 1409 || row.reading.top5 < 1416) return false;
    return halfGrids.every((half) => {
      const reading = half.get(row.label);
      return reading !== undefined && reading.gains - reading.losses > 0;
    });
  });
  const bestNet = Math.max(...grid.rows.map((row) => row.reading.gains - row.reading.losses));
  process.stdout.write(
    `decision: ${passing.length > 0 ? 'proceed' : 'refused'} (passing arms=${passing.length}, max net=${bestNet >= 0 ? '+' : ''}${bestNet})\n`,
  );
}

main();
