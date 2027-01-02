/**
 * Run the `lat` carrier census over a recorded terms dump.
 *
 * Every case's `lat` share map is replayed from the case's own raw `traceEdgeLatency` through the
 * engine's functions and verified against the recorded `lat` terms (same service set, credit within
 * 1e-6) before anything is read. The census then prints the carrier distribution over the panel's
 * misses and the edge profiles of the five `lat`-carrier cases. Nothing here calls a model or changes
 * an option.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-lat-carrier-census.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> [--per-case <per-case.ndjson>]
 *
 * With `--per-case`, a case is a miss when the recorded published head is not accepted (the 22-miss
 * population of register the earlier record); without it the head is read from the terms dump ordering.
 *
 * @module benchmarks/run-lat-carrier-census
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  carrierTerm,
  FSE26_LAT_WEIGHT,
  graphRelation,
  latEdgeProfiles,
  replayLatScores,
  termContribution,
  type LatEdgeProfile,
  type RawLatCase,
  type TermTriple,
} from './lat-carrier-census.js';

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

/** The raw case fields the census reads, including the call graph for the relation line. */
interface RawFseCase extends RawLatCase {
  readonly traceEdges?: readonly (readonly [string, string])[];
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

/** Deterministic code-unit order of two service ids; the machine locale must not decide an order. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The published head (when recorded) and the chosen truth of one case. */
function orderedCandidates(
  row: TermsLine,
  publishedHead?: string,
): {
  head: TermsCandidate;
  truth: TermsCandidate;
} {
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

/** Format one edge profile, or `absent` when the callee has no admitted edge. */
function describeProfile(profile: LatEdgeProfile | undefined): string {
  if (profile === undefined) return 'absent';
  return `raw=${profile.rawRise.toFixed(2)} shr=${profile.shrunkRise.toFixed(2)} via ${profile.caller} ${profile.preMeanMs.toFixed(2)}->${profile.postMeanMs.toFixed(2)}`;
}

/** Run the census: verify every case's replay, then print carriers and the `lat`-carrier details. */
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
    raw: RawFseCase;
    replay: ReturnType<typeof replayLatScores>;
  };
  const misses: MissRow[] = [];
  let verified = 0;
  let credited = 0;
  let credits = 0;

  for (const line of lines) {
    const row = JSON.parse(line) as TermsLine;
    const raw = JSON.parse(
      readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
    ) as RawFseCase;
    const replay = replayLatScores(raw);
    const recorded = new Map<string, number>();
    for (const candidate of row.candidates) {
      const credit = termContribution(candidate.terms, 'lat');
      if (
        credit !== 0 ||
        candidate.terms.some(([n, w, v]) => n === 'lat' && w !== null && v !== null)
      ) {
        recorded.set(candidate.id, credit);
      }
    }
    const replayedIds = new Set(replay.scores.keys());
    if (recorded.size !== replayedIds.size) {
      throw new Error(
        `${row.datapack}: replay names ${replayedIds.size} services, recording names ${recorded.size}`,
      );
    }
    for (const [id, credit] of recorded) {
      if (!replayedIds.has(id)) {
        throw new Error(`${row.datapack}: recorded lat on ${id} has no replay score`);
      }
      const share = replay.scores.get(id)!;
      const replayed = share * FSE26_LAT_WEIGHT;
      if (Math.abs(replayed - credit) > 1e-6 * Math.max(1, Math.abs(credit))) {
        throw new Error(
          `${row.datapack}: ${id} replay ${replayed} disagrees with recorded ${credit}`,
        );
      }
      credits++;
    }
    verified++;
    if (recorded.size > 0) credited++;
    const { head, truth } = orderedCandidates(row, publishedHeads.get(row.datapack));
    if (!row.accepted.includes(head.id)) {
      misses.push({
        row,
        head,
        truth,
        carrier: carrierTerm(head.terms, truth.terms),
        raw,
        replay,
      });
    }
  }
  process.stderr.write(
    `lat replay verified on ${verified} cases (${credited} credited, ${credits} credits)\n`,
  );

  const counts = new Map<string, number>();
  for (const miss of misses) {
    const name = miss.carrier ?? '(none)';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  process.stdout.write(`=== carriers over ${misses.length} misses ===\n`);
  const ordered = [...counts].sort((a, b) => b[1] - a[1] || compareIds(a[0], b[0]));
  for (const [name, count] of ordered) process.stdout.write(`${name.padEnd(20)} ${count}\n`);

  process.stdout.write('=== lat-carrier misses ===\n');
  for (const miss of misses) {
    if (miss.carrier !== 'lat') continue;
    const { row, head, truth, raw, replay } = miss;
    const profiles = latEdgeProfiles(raw);
    const edge = (profile: LatEdgeProfile | undefined, id: string): string => {
      const score = replay.scores.get(id);
      const credit = score === undefined ? 'lat=absent' : `lat=${score.toFixed(4)}`;
      return `${credit} ${describeProfile(profile)}`;
    };
    process.stdout.write(
      `\n== ${row.datapack} ${row.faultType ?? ''} accepted=[${row.accepted.join(',')}]\n`,
    );
    process.stdout.write(
      `  floor=${replay.floor.toFixed(4)} championRise=${replay.championRise.toFixed(2)} services=${replay.scores.size}\n`,
    );
    process.stdout.write(
      `  head  ${head.id} score=${head.score.toFixed(4)} ${edge(profiles.get(head.id), head.id)}\n`,
    );
    for (const id of row.accepted) {
      const candidate = row.candidates.find((one) => one.id === id);
      const score = candidate?.score;
      const relation = graphRelation(raw.traceEdges ?? [], head.id, id);
      process.stdout.write(
        `  truth ${id} score=${score === undefined ? 'n/a' : score.toFixed(4)} ${edge(profiles.get(id), id)} relation=${relation}\n`,
      );
    }
    process.stdout.write(
      `  chosen truth=${truth.id} margin=${(head.score - truth.score).toFixed(4)}\n`,
    );
  }
}

main();
