/**
 * Run the residual carrier census over a recorded terms dump.
 *
 * Every case is replayed from its raw metrics and logs through the production engine pipeline under the
 * FSE'26 published defaults, with the case's leave-one-out label-prior profile attached, and the
 * recorded `log`, `failedEdge` and `labelPrior` contributions of every candidate are verified against
 * the replayed ones (1e-6, absence on either side a mismatch); the `labelPrior` slopes are also checked
 * against a fresh `computeLabelPriorValues` reading over the same scored candidates. Any mismatch
 * aborts before anything is read. The census then prints the carrier distribution over the panel's
 * misses, one profile per residual-carrier miss (the headline carrier against the highest-scoring
 * accepted candidate), and the term-off re-sort table for the three terms. Nothing here calls a model
 * or changes an option.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-residual-carrier-census.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> --per-case <per-case.ndjson> [--out <json>]
 *
 * @module benchmarks/run-residual-carrier-census
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { buildCorpusLabelHistory, priorForCase } from './fse26-label-history.js';
import { carrierTerm, termContribution, type TermTriple } from './lat-carrier-census.js';
import { compareIds } from './log-transfer-carrier-census.js';
import {
  compareNumberMaps,
  compareResidualReplay,
  highestScoringAccepted,
  profileResidualCarrier,
  rankCandidates,
  replayResidualTerms,
  RESIDUAL_TERMS,
  type ResidualCandidate,
  type ResidualCarrierProfile,
  type ResidualTerm,
} from './residual-carrier-census.js';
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
  readonly pool?: number;
}

/** The flags this runner accepts. */
interface Args {
  readonly terms: string;
  readonly dataDir: string;
  readonly perCase: string;
  readonly out: string;
}

/** One profiled residual-carrier row with the fault type. */
interface ProfiledRow {
  readonly profile: ResidualCarrierProfile;
  readonly faultType: string;
}

/** Top@k counts of a re-sort over the panel. */
interface DepthCounts {
  top1: number;
  top3: number;
  top5: number;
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

/** The candidate list of one row as the residual module reads it. */
function candidatesOf(row: TermsLine): ResidualCandidate[] {
  return row.candidates.map((candidate) => ({
    service: candidate.id,
    score: candidate.score,
    terms: candidate.terms,
  }));
}

/** Format a nullable number for a census line. */
function fmt(value: number | null, digits = 4): string {
  return value === null ? 'null' : value.toFixed(digits);
}

/** Tally one re-sorted order against the case's accepted answers. */
function tally(order: readonly string[], accepted: ReadonlySet<string>): DepthCounts {
  return {
    top1: accepted.has(order[0] ?? '') ? 1 : 0,
    top3: order.slice(0, 3).some((id) => accepted.has(id)) ? 1 : 0,
    top5: order.slice(0, 5).some((id) => accepted.has(id)) ? 1 : 0,
  };
}

/** Add one case's counts into a running total. */
function addCounts(total: DepthCounts, one: DepthCounts): void {
  total.top1 += one.top1;
  total.top3 += one.top3;
  total.top5 += one.top5;
}

/** Print a formatted depth row. */
function formatDepth(name: string, counts: DepthCounts): string {
  return `${name.padEnd(11)} ${String(counts.top1).padStart(5)} / ${String(counts.top3).padStart(5)} / ${String(counts.top5).padStart(5)}`;
}

/** Print one residual-carrier profile line. */
function formatProfile(row: ProfiledRow): string {
  const p = row.profile;
  const lines = [
    `\n== ${p.datapack} ${row.faultType} carrier=${p.carrier} head=${p.head} witness=${p.witness} truthRank=${String(p.truthRank)} pool=${p.pool}`,
    `  head    score=${fmt(p.headScore)} ${p.carrier}=${fmt(p.headContribution)} weight=${fmt(p.headWeight)} value=${fmt(p.headValue)}`,
    `  witness score=${fmt(p.witnessScore)} ${p.carrier}=${fmt(p.witnessContribution)} weight=${fmt(p.witnessWeight)} value=${fmt(p.witnessValue)}`,
    `  margin=${fmt(p.margin)} carrierGap=${fmt(p.carrierGap)} marginWithoutCarrier=${fmt(p.marginWithoutCarrier)}`,
  ];
  if (p.detail.kind === 'log') {
    lines.push(
      `  detail logMapSize=${fmt(p.detail.logMapSize, 0)} headLog=${fmt(p.detail.headLogScore)} witnessLog=${fmt(p.detail.witnessLogScore)}`,
    );
  } else if (p.detail.kind === 'failedEdge') {
    lines.push(
      `  detail failedEdgeMapSize=${fmt(p.detail.failedEdgeMapSize, 0)} headFailedEdge=${fmt(p.detail.headFailedEdgeScore)} witnessFailedEdge=${fmt(p.detail.witnessFailedEdgeScore)}`,
    );
  } else {
    lines.push(
      `  detail labelled=${p.detail.labelled} vocabulary=${p.detail.vocabulary} headCount=${p.detail.headCount} witnessCount=${p.detail.witnessCount} headLogP=${fmt(p.detail.headLogP)} witnessLogP=${fmt(p.detail.witnessLogP)}`,
    );
  }
  return lines.join('\n');
}

/** Run the census: verify every case's replay, then print carriers, profiles and term-off counts. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const rows = readFileSync(args.terms, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as TermsLine)
    .sort((left, right) => compareIds(left.datapack, right.datapack));
  const published = new Map<string, PublishedLine>();
  for (const line of readFileSync(args.perCase, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const entry = JSON.parse(line) as PublishedLine;
    published.set(entry.datapack, entry);
  }
  const dirs = readdirSync(args.dataDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(args.dataDir, entry.name))
    .sort(compareIds);
  const history = buildCorpusLabelHistory(dirs);
  process.stderr.write(
    `label history: ${history.history.labelled} labelled incidents over ${history.history.counts.size} services; unreadable=${history.unreadable}\n`,
  );

  const pruner = createFse26Pruner();
  let verified = 0;
  let contributionsChecked = 0;
  let priorSlopesChecked = 0;
  const mismatches: string[] = [];
  const priorMismatches: string[] = [];
  for (const row of rows) {
    const raw = JSON.parse(
      readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
    ) as FSE26RawCase;
    const recorded: Record<ResidualTerm, Map<string, number>> = {
      log: new Map(),
      failedEdge: new Map(),
      labelPrior: new Map(),
    };
    for (const candidate of row.candidates) {
      for (const term of RESIDUAL_TERMS) {
        recorded[term].set(candidate.id, termContribution(candidate.terms, term));
      }
    }
    const replay = replayResidualTerms(raw, priorForCase(history, raw.groundTruthServices), pruner);
    const check = compareResidualReplay(recorded, replay.contributions);
    contributionsChecked += check.checked;
    for (const mismatch of check.mismatches) {
      mismatches.push(
        `${row.datapack} ${mismatch.term} ${mismatch.service}: recorded=${String(mismatch.recorded)} replayed=${String(mismatch.replayed)}`,
      );
    }
    if (replay.labelPriorValues !== undefined) {
      const priorCheck = compareNumberMaps(replay.labelPriorSlopes, replay.labelPriorValues);
      priorSlopesChecked += priorCheck.checked;
      for (const mismatch of priorCheck.mismatches) {
        priorMismatches.push(
          `${row.datapack} ${mismatch.service}: slope=${String(mismatch.recorded)} values=${String(mismatch.replayed)}`,
        );
      }
    }
    verified++;
    if (verified % 100 === 0) process.stderr.write(`replayed ${verified}/${rows.length}\n`);
  }
  if (mismatches.length > 0) {
    for (const line of mismatches.slice(0, 20)) process.stderr.write(`MISMATCH ${line}\n`);
    throw new Error(`${mismatches.length} residual contributions disagree with the replay`);
  }
  if (priorMismatches.length > 0) {
    for (const line of priorMismatches.slice(0, 20)) process.stderr.write(`PRIOR ${line}\n`);
    throw new Error(
      `${priorMismatches.length} labelPrior slopes disagree with the independent values`,
    );
  }
  process.stderr.write(
    `residual replay verified on ${verified} cases (${rows.length} total); ${contributionsChecked} candidate contributions match to 1e-6; ${priorSlopesChecked} labelPrior slopes match the independent reading\n`,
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
    const candidates = candidatesOf(row);
    const head = candidates.find((candidate) => candidate.service === headId);
    if (head === undefined) throw new Error(`${row.datapack}: head ${headId} is not a candidate`);
    const witness = highestScoringAccepted(candidates, row.accepted);
    if (witness === undefined) continue;
    const carrier = carrierTerm(head.terms, witness.terms) ?? '(none)';
    carriers.set(carrier, (carriers.get(carrier) ?? 0) + 1);
    if (!(RESIDUAL_TERMS as readonly string[]).includes(carrier)) continue;
    const raw = JSON.parse(
      readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
    ) as FSE26RawCase;
    const replay = replayResidualTerms(raw, priorForCase(history, raw.groundTruthServices), pruner);
    profiles.push({
      profile: profileResidualCarrier({
        datapack: row.datapack,
        faultType: row.faultType ?? '',
        carrier: carrier as ResidualTerm,
        head: headId,
        witness: witness.service,
        truthRank: entry.truthRank ?? null,
        pool: entry.pool ?? candidates.length,
        candidates,
        evidence: {
          logScores: replay.logScores,
          failedEdgeScores: replay.failedEdgeScores,
          labelPrior: replay.labelPrior,
        },
      }),
      faultType: row.faultType ?? '',
    });
  }

  process.stdout.write(`=== carriers over ${misses.length} misses ===\n`);
  const ordered = [...carriers].sort(
    (left, right) => right[1] - left[1] || compareIds(left[0], right[0]),
  );
  for (const [name, count] of ordered) process.stdout.write(`${name.padEnd(20)} ${count}\n`);

  process.stdout.write(`=== residual-carrier rows (${profiles.length}) ===\n`);
  for (const profile of profiles) {
    process.stdout.write(`${formatProfile(profile)}\n`);
  }

  const baseline: DepthCounts = { top1: 0, top3: 0, top5: 0 };
  const termOff: Record<ResidualTerm, DepthCounts> = {
    log: { top1: 0, top3: 0, top5: 0 },
    failedEdge: { top1: 0, top3: 0, top5: 0 },
    labelPrior: { top1: 0, top3: 0, top5: 0 },
  };
  for (const row of rows) {
    const candidates = candidatesOf(row);
    const accepted = new Set(row.accepted);
    addCounts(baseline, tally(rankCandidates(candidates), accepted));
    for (const term of RESIDUAL_TERMS) {
      addCounts(termOff[term], tally(rankCandidates(candidates, term), accepted));
    }
  }
  process.stdout.write('=== term-off re-sort Top@1 / Top@3 / Top@5 (post hoc, not an arm) ===\n');
  process.stdout.write(`${formatDepth('baseline', baseline)}\n`);
  for (const term of RESIDUAL_TERMS) {
    process.stdout.write(`${formatDepth(term, termOff[term])}\n`);
  }

  if (args.out !== '') {
    writeFileSync(
      args.out,
      JSON.stringify(
        {
          cases: verified,
          contributionsChecked,
          priorSlopesChecked,
          misses: misses.length,
          carriers: Object.fromEntries(ordered),
          profiles,
          termOff: { baseline, ...termOff },
        },
        null,
        2,
      ),
    );
    process.stderr.write(`wrote ${args.out}\n`);
  }
}

main();
