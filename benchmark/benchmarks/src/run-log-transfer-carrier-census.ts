/**
 * Run the `logTransfer` carrier census over a recorded terms dump.
 *
 * Every case's `log`, `lat` and `logTransfer` maps are replayed from the case's own raw logs and raw
 * `traceEdgeLatency` through the engine's functions and verified against the recorded terms (same
 * service sets, slopes within 1e-6) before anything is read. The census then prints the carrier
 * distribution over the panel's misses and the credit profile of the `logTransfer`-carrier cases.
 * Nothing here calls a model or changes an option.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-log-transfer-carrier-census.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> [--per-case <per-case.ndjson>]
 *
 * With `--per-case`, a case is a miss when the recorded published head is not accepted (the 22-miss
 * population of register the earlier record); without it the head is read from the terms dump ordering.
 *
 * @module benchmarks/run-log-transfer-carrier-census
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  carrierTerm,
  graphRelation,
  termContribution,
  type TermTriple,
} from './lat-carrier-census.js';
import {
  anomalyContextFromTerms,
  callEdgesOf,
  compareIds,
  FSE26_LOG_TRANSFER_WEIGHT,
  replayLogTransfer,
  termSlope,
  transferOrigins,
  type RawLogTransferCase,
  type TransferOrigin,
} from './log-transfer-carrier-census.js';

/** One candidate line of the terms dump. */
interface TermsCandidate {
  readonly id: string;
  readonly score: number;
  readonly terms: readonly TermTriple[];
}

/** One case of the terms dump. */
interface TermsLine {
  readonly datapack: string;
  readonly faultType?: string;
  readonly accepted: readonly string[];
  readonly candidates: readonly TermsCandidate[];
}

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly dataDir: string;
  readonly perCase: string;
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
  const perCase = map.get('per-case') ?? '';
  const allowed = new Set(['terms', 'data-dir', 'per-case']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  if (terms === '' || dataDir === '') throw new Error('--terms and --data-dir are required');
  return { terms, dataDir, perCase };
}

/** The published head (when recorded) and the chosen truth of one case. */
function orderedCandidates(
  row: TermsLine,
  publishedHead?: string,
): { head: TermsCandidate; truth: TermsCandidate } {
  const sorted = [...row.candidates].sort((a, b) =>
    a.score !== b.score ? b.score - a.score : compareIds(a.id, b.id),
  );
  const accepted = new Set(row.accepted);
  const head =
    publishedHead === undefined ? sorted[0]! : sorted.find((one) => one.id === publishedHead);
  if (head === undefined) {
    throw new Error(`${row.datapack}: published head ${publishedHead} is not a candidate`);
  }
  const truth = sorted.find((candidate) => accepted.has(candidate.id)) ?? head;
  return { head, truth };
}

/** Format a replayed share or slope, or `absent` when the map has no entry. */
function describeValue(value: number | undefined): string {
  return value === undefined ? 'absent' : value.toFixed(4);
}

/** Format one transfer origin with the shares that admitted it. */
function describeOrigin(origin: TransferOrigin): string {
  return `${origin.caller} -> ${origin.callee} amount=${origin.amount.toFixed(4)} callerLat=${origin.callerLatencyShare.toFixed(4)} calleeLat=${origin.calleeLatencyShare.toFixed(4)}`;
}

/** Run the census: verify every case's replay, then print carriers and the `logTransfer`-carrier details. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const lines = readFileSync(args.terms, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const publishedHeads = new Map<string, string>();
  if (args.perCase !== '') {
    for (const line of readFileSync(args.perCase, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      const entry = JSON.parse(line) as { datapack: string; ranked: readonly string[] };
      const first = entry.ranked[0];
      if (first !== undefined) publishedHeads.set(entry.datapack, first);
    }
  }

  type MissRow = {
    row: TermsLine;
    head: TermsCandidate;
    truth: TermsCandidate;
    carrier: string | undefined;
    raw: RawLogTransferCase;
    logScores: ReadonlyMap<string, number>;
    latencyScores: ReadonlyMap<string, number>;
    transfer: ReadonlyMap<string, number>;
    origins: readonly TransferOrigin[];
  };
  const misses: MissRow[] = [];
  let verified = 0;
  let logPositiveNodes = 0;
  let latCreditedCases = 0;
  let latCredits = 0;
  let transferCreditedCases = 0;
  let transferCredits = 0;

  for (const line of lines) {
    const row = JSON.parse(line) as TermsLine;
    const raw = JSON.parse(
      readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
    ) as RawLogTransferCase;
    const replay = replayLogTransfer(raw, anomalyContextFromTerms(row.candidates));
    const recordedTransfer = new Map<string, number>();
    for (const candidate of row.candidates) {
      const logSlope = termSlope(candidate.terms, 'log');
      const replayedLog = replay.logScores.get(candidate.id) ?? 0;
      if (Math.abs(replayedLog - logSlope) > 1e-6 * Math.max(1, Math.abs(logSlope))) {
        throw new Error(
          `${row.datapack}: log replay ${replayedLog} disagrees with recorded ${logSlope} on ${candidate.id}`,
        );
      }
      if (logSlope > 0) logPositiveNodes++;
      const latSlope = termSlope(candidate.terms, 'lat');
      const replayedLat = replay.latencyScores.get(candidate.id) ?? 0;
      if (Math.abs(replayedLat - latSlope) > 1e-6 * Math.max(1, Math.abs(latSlope))) {
        throw new Error(
          `${row.datapack}: lat replay ${replayedLat} disagrees with recorded ${latSlope} on ${candidate.id}`,
        );
      }
      if (candidate.terms.some(([n, w, v]) => n === 'lat' && w !== null && v !== null)) {
        latCredits++;
      }
      const recorded = termContribution(candidate.terms, 'logTransfer');
      const replayed = (replay.transfer.get(candidate.id) ?? 0) * FSE26_LOG_TRANSFER_WEIGHT;
      if (Math.abs(replayed - recorded) > 1e-6 * Math.max(1, Math.abs(recorded))) {
        throw new Error(
          `${row.datapack}: logTransfer replay ${replayed} disagrees with recorded ${recorded} on ${candidate.id}`,
        );
      }
      if (candidate.terms.some(([n, w, v]) => n === 'logTransfer' && w !== null && v !== null)) {
        recordedTransfer.set(candidate.id, recorded);
      }
    }
    if (recordedTransfer.size !== replay.transfer.size) {
      throw new Error(
        `${row.datapack}: logTransfer replay names ${replay.transfer.size} services, recording names ${recordedTransfer.size}`,
      );
    }
    for (const id of replay.transfer.keys()) {
      if (!recordedTransfer.has(id)) {
        throw new Error(`${row.datapack}: replayed logTransfer on ${id} has no recorded credit`);
      }
    }
    if (replay.transfer.size > 0) transferCreditedCases++;
    transferCredits += recordedTransfer.size;
    if ([...replay.latencyScores.values()].some((share) => share > 0)) latCreditedCases++;
    verified++;

    const { head, truth } = orderedCandidates(row, publishedHeads.get(row.datapack));
    if (!row.accepted.includes(head.id)) {
      const nodeIds = new Set(Object.keys(raw.metrics));
      const edges = callEdgesOf(raw);
      misses.push({
        row,
        head,
        truth,
        carrier: carrierTerm(head.terms, truth.terms),
        raw,
        logScores: replay.logScores,
        latencyScores: replay.latencyScores,
        transfer: replay.transfer,
        origins: transferOrigins(replay.logScores, replay.latencyScores, edges, nodeIds),
      });
    }
    if (verified % 100 === 0) {
      process.stderr.write(`verified ${verified} cases\n`);
    }
  }
  process.stderr.write(
    `log replay verified on ${verified} cases (${logPositiveNodes} positive service shares)\n`,
  );
  process.stderr.write(
    `lat replay verified on ${verified} cases (${latCreditedCases} credited cases, ${latCredits} credits)\n`,
  );
  process.stderr.write(
    `logTransfer replay verified on ${verified} cases (${transferCreditedCases} credited cases, ${transferCredits} credits)\n`,
  );

  const counts = new Map<string, number>();
  for (const miss of misses) {
    const name = miss.carrier ?? '(none)';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  process.stdout.write(`=== carriers over ${misses.length} misses ===\n`);
  const ordered = [...counts].sort((a, b) => b[1] - a[1] || compareIds(a[0], b[0]));
  for (const [name, count] of ordered) process.stdout.write(`${name.padEnd(20)} ${count}\n`);

  process.stdout.write('=== logTransfer-carrier misses ===\n');
  for (const miss of misses) {
    if (miss.carrier !== 'logTransfer') continue;
    const { row, head, truth, raw, logScores, latencyScores, transfer, origins } = miss;
    const edgePairs = callEdgesOf(raw).map((edge) => [edge.from, edge.to] as const);
    const headTransfer = transfer.get(head.id) ?? 0;
    const truthTransfer = transfer.get(truth.id) ?? 0;
    const margin = head.score - truth.score;
    const marginWithoutTransfer =
      margin - FSE26_LOG_TRANSFER_WEIGHT * (headTransfer - truthTransfer);
    process.stdout.write(
      `\n== ${row.datapack} ${row.faultType ?? ''} accepted=[${row.accepted.join(',')}]\n`,
    );
    process.stdout.write(
      `  head  ${head.id} score=${head.score.toFixed(4)} log=${describeValue(logScores.get(head.id))} lat=${describeValue(latencyScores.get(head.id))} transfer=${describeValue(transfer.get(head.id))}\n`,
    );
    for (const id of row.accepted) {
      const candidate = row.candidates.find((one) => one.id === id);
      const score = candidate === undefined ? 'n/a' : candidate.score.toFixed(4);
      const relation = graphRelation(edgePairs, head.id, id);
      process.stdout.write(
        `  truth ${id} score=${score} log=${describeValue(logScores.get(id))} lat=${describeValue(latencyScores.get(id))} transfer=${describeValue(transfer.get(id))} relation=${relation}\n`,
      );
    }
    process.stdout.write(
      `  margin=${margin.toFixed(4)} transferGap=${(FSE26_LOG_TRANSFER_WEIGHT * (headTransfer - truthTransfer)).toFixed(4)} marginWithoutTransfer=${marginWithoutTransfer.toFixed(4)}\n`,
    );
    for (const origin of origins) {
      process.stdout.write(`  origin ${describeOrigin(origin)}\n`);
    }
  }
}

main();
