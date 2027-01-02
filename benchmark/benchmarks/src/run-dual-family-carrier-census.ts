/**
 * Run the `dualFamily` carrier census over a recorded terms dump.
 *
 * Every case's `dualFamily` contribution is replayed from the case's own raw metrics through the
 * production engine pipeline under the FSE'26 published defaults and verified against the recorded term
 * on every candidate (same candidate set, contributions within 1e-6), and the replayed membership set is
 * checked against a fresh `computeDualFamilyServices` call, before anything is read. The census then
 * prints the carrier distribution over the panel's misses and the profile of every (miss, accepted
 * witness) row whose carrier term is `dualFamily`, with the gate diagnostics of both sides. Nothing here
 * calls a model or changes an option.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-dual-family-carrier-census.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> --per-case <per-case.ndjson> [--out <json>]
 *
 * @module benchmarks/run-dual-family-carrier-census
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { DEFAULT_DUAL_FAMILY_GATE } from '../../src/tree/index.js';
import {
  compareDualReplay,
  membershipMismatches,
  profileDualCarrier,
  recordedDualFamilyContribution,
  replayDualFamily,
  type DualCarrierProfile,
  type DualCensusCandidate,
  type DualReplay,
} from './dual-family-carrier-census.js';
import type { TermTriple } from './lat-carrier-census.js';
import { carrierTerm } from './lat-carrier-census.js';
import { compareIds } from './log-transfer-carrier-census.js';
import { createFse26Pruner } from './self-anomaly-carrier-census.js';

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

/** One line of the published per-case artifact. */
interface PublishedLine {
  readonly datapack: string;
  readonly ranked: readonly string[];
  readonly truthRank?: number;
}

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly dataDir: string;
  readonly perCase: string;
  readonly out: string;
}

/** One profiled (miss, witness) row with the fault type. */
interface ProfiledRow {
  readonly profile: DualCarrierProfile;
  readonly faultType: string;
}

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    map.set(key.slice(2), argv[index + 1] ?? '');
  }
  const allowed = new Set(['terms', 'data-dir', 'per-case', 'out']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  const terms = map.get('terms') ?? '';
  const dataDir = map.get('data-dir') ?? '';
  const perCase = map.get('per-case') ?? '';
  const out = map.get('out') ?? '';
  if (terms === '' || dataDir === '' || perCase === '') {
    throw new Error('--terms, --data-dir and --per-case are required');
  }
  return { terms, dataDir, perCase, out };
}

/** The candidate list of one row, with the recorded `dualFamily` contribution. */
function candidatesOf(row: TermsLine): DualCensusCandidate[] {
  return row.candidates.map((candidate) => ({
    service: candidate.id,
    score: candidate.score,
    dualFamily: recordedDualFamilyContribution(candidate.terms),
  }));
}

/** Run the census: verify every case's replay, then print carriers and the carrier-row profiles. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const lines = readFileSync(args.terms, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const published = new Map<string, PublishedLine>();
  for (const line of readFileSync(args.perCase, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const entry = JSON.parse(line) as PublishedLine;
    published.set(entry.datapack, entry);
  }
  const rows = lines
    .map((line) => JSON.parse(line) as TermsLine)
    .sort((left, right) => compareIds(left.datapack, right.datapack));

  const pruner = createFse26Pruner();
  let verified = 0;
  let contributionsChecked = 0;
  let members = 0;
  const mismatches: string[] = [];
  const membershipDiffs: string[] = [];
  for (const row of rows) {
    const raw = JSON.parse(
      readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
    ) as FSE26RawCase;
    const recorded = new Map<string, number>();
    for (const candidate of row.candidates) {
      recorded.set(candidate.id, recordedDualFamilyContribution(candidate.terms));
    }
    const replay = replayDualFamily(raw, pruner);
    const check = compareDualReplay(recorded, replay.contributions);
    contributionsChecked += check.checked;
    for (const mismatch of check.mismatches) {
      mismatches.push(
        `${row.datapack} ${mismatch.service}: recorded=${String(mismatch.recorded)} replayed=${String(mismatch.replayed)}`,
      );
    }
    const differing = membershipMismatches(replay.membership, replay.independent);
    for (const service of differing) {
      membershipDiffs.push(`${row.datapack} ${service}`);
    }
    members += replay.membership.size;
    verified++;
    if (verified % 100 === 0) process.stderr.write(`replayed ${verified}/${rows.length}\n`);
  }
  if (mismatches.length > 0) {
    for (const line of mismatches.slice(0, 20)) process.stderr.write(`MISMATCH ${line}\n`);
    throw new Error(`${mismatches.length} dualFamily contributions disagree with the replay`);
  }
  if (membershipDiffs.length > 0) {
    for (const line of membershipDiffs.slice(0, 20)) process.stderr.write(`MEMBERSHIP ${line}\n`);
    throw new Error(`${membershipDiffs.length} membership rows disagree between the two readings`);
  }
  process.stderr.write(
    `dualFamily replay verified on ${verified} cases (${rows.length} total); ${contributionsChecked} candidate contributions match to 1e-6; membership sets agree on ${verified} cases (${members} members)\n`,
  );

  const carriers = new Map<string, number>();
  const misses: TermsLine[] = [];
  const profiles: ProfiledRow[] = [];
  for (const row of rows) {
    const entry = published.get(row.datapack);
    if (entry === undefined) throw new Error(`${row.datapack}: no published row`);
    const headId = entry.ranked[0];
    if (headId === undefined) throw new Error(`${row.datapack}: no published head`);
    if (row.accepted.includes(headId)) continue;
    misses.push(row);
    const byId = new Map(row.candidates.map((candidate) => [candidate.id, candidate]));
    const head = byId.get(headId);
    if (head === undefined) throw new Error(`${row.datapack}: head ${headId} is not a candidate`);
    // The carrier population (554 definition): the highest-scoring accepted candidate is the witness.
    const acceptedByScore = row.accepted
      .filter((id) => byId.has(id))
      .sort((left, right) => {
        const leftScore = byId.get(left)!.score;
        const rightScore = byId.get(right)!.score;
        return leftScore !== rightScore ? rightScore - leftScore : compareIds(left, right);
      });
    const firstWitness = acceptedByScore[0];
    if (firstWitness !== undefined) {
      const name = carrierTerm(head.terms, byId.get(firstWitness)!.terms) ?? '(none)';
      carriers.set(name, (carriers.get(name) ?? 0) + 1);
    }
    let replay: DualReplay | undefined;
    for (const witness of acceptedByScore) {
      const name = carrierTerm(head.terms, byId.get(witness)!.terms) ?? '(none)';
      if (name !== 'dualFamily') continue;
      if (replay === undefined) {
        const raw = JSON.parse(
          readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
        ) as FSE26RawCase;
        replay = replayDualFamily(raw, pruner);
      }
      const profile = profileDualCarrier({
        datapack: row.datapack,
        head: headId,
        witness,
        candidates: candidatesOf(row),
        truthRank: entry.truthRank ?? null,
        gate: DEFAULT_DUAL_FAMILY_GATE,
        maxInternal: replay.maxInternal,
        maxExternal: replay.maxExternal,
        extremes: replay.extremes,
      });
      if (profile === undefined) throw new Error(`${row.datapack}: profile failed for ${witness}`);
      profiles.push({ profile, faultType: row.faultType ?? '' });
    }
  }

  process.stdout.write(`=== carriers over ${misses.length} misses ===\n`);
  const ordered = [...carriers].sort(
    (left, right) => right[1] - left[1] || compareIds(left[0], right[0]),
  );
  for (const [name, count] of ordered) process.stdout.write(`${name.padEnd(20)} ${count}\n`);

  process.stdout.write(`=== dualFamily-carrier rows (${profiles.length}) ===\n`);
  for (const row of profiles) {
    const p = row.profile;
    const head = p.headExtremes;
    const witness = p.witnessExtremes;
    process.stdout.write(
      `\n== ${p.datapack} ${row.faultType} head=${p.head} witness=${p.witness} truthRank=${String(p.truthRank)} pool=${p.pool} members=${p.members}\n`,
    );
    process.stdout.write(
      `  head    score=${p.headScore.toFixed(4)} dual=${p.headDual.toFixed(2)} gateShare=${p.headGateShare.toFixed(4)}` +
        (head === null
          ? ' extremes=absent\n'
          : ` internal=${head.internal.toFixed(3)} external=${head.external.toFixed(3)} rise=${head.internalRise.toFixed(3)} hasInternal=${String(head.hasInternal)}\n`),
    );
    process.stdout.write(
      `  witness score=${p.witnessScore.toFixed(4)} dual=${p.witnessDual.toFixed(2)} gateShare=${p.witnessGateShare.toFixed(4)}` +
        (witness === null
          ? ' extremes=absent\n'
          : ` internal=${witness.internal.toFixed(3)} external=${witness.external.toFixed(3)} rise=${witness.internalRise.toFixed(3)} hasInternal=${String(witness.hasInternal)}\n`),
    );
    process.stdout.write(
      `  margin=${p.margin.toFixed(4)} dualGap=${p.dualGap.toFixed(4)} marginWithoutDual=${p.marginWithoutDual.toFixed(4)} ` +
        `thresholds=${p.thresholdInternal.toFixed(3)}/${p.thresholdExternal.toFixed(3)} ` +
        `max=${p.maxInternal.toFixed(3)}/${p.maxExternal.toFixed(3)} witnessAdmissibleAlone=${String(p.witnessAdmissibleAlone)}\n`,
    );
  }

  if (args.out !== '') {
    writeFileSync(
      args.out,
      JSON.stringify(
        {
          cases: verified,
          contributionsChecked,
          members,
          misses: misses.length,
          carriers: Object.fromEntries(ordered),
          profiles,
        },
        null,
        2,
      ),
    );
    process.stderr.write(`wrote ${args.out}\n`);
  }
}

main();
