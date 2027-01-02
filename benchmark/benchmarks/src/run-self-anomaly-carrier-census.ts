/**
 * Run the `selfAnomalyLog1p` carrier census over a recorded terms dump.
 *
 * Every case's `selfAnomalyLog1p` slopes are replayed from the case's own raw metrics through the
 * production engine pipeline under the FSE'26 published defaults and verified against the recorded
 * slopes on every candidate (same candidate set, slopes within 1e-6) before anything is read. The
 * census then prints the carrier distribution over the panel's misses and the profile of every
 * (miss, accepted witness) row whose carrier term is `selfAnomalyLog1p`, with the graph diagnostics of
 * both sides. Nothing here calls a model or changes an option.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-self-anomaly-carrier-census.ts \
 *     --terms <terms.ndjson> --data-dir <fse26 json dir> --per-case <per-case.ndjson> [--out <json>]
 *
 * @module benchmarks/run-self-anomaly-carrier-census
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FaultPropagationGraph } from '../../src/core/index.js';
import type { FSE26RawCase } from '../../src/kinetic/benchmarks/index.js';
import { FSE26Loader, toFaultGraphOptions } from '../../src/kinetic/benchmarks/index.js';
import type { TreePruner } from '../../src/tree/index.js';
import type { TermTriple } from './lat-carrier-census.js';
import { carrierTerm } from './lat-carrier-census.js';
import { compareIds } from './log-transfer-carrier-census.js';
import {
  compareSelfReplay,
  createFse26Pruner,
  profileSelfCarrier,
  recordedSelfSlope,
  replaySelfAnomalySlopes,
  SELF_ANOMALY_TERM,
  type SelfCarrierProfile,
  type SelfCensusCandidate,
} from './self-anomaly-carrier-census.js';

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

/** One side's graph diagnostics from the replay. */
interface SideDiagnostics {
  readonly service: string;
  readonly anomaly: number;
  readonly rawAnomaly: number;
  readonly dominant: string | null;
  readonly keptTop: readonly { readonly label: string; readonly score: number }[];
  readonly transientReturn: number;
}

/** One profiled (miss, witness) row with both sides' diagnostics. */
interface ProfiledRow {
  readonly profile: SelfCarrierProfile;
  readonly faultType: string;
  readonly headDiagnostics: SideDiagnostics;
  readonly witnessDiagnostics: SideDiagnostics;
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

/** The graph diagnostics of one service from the replayed graph. */
function diagnose(graph: FaultPropagationGraph, service: string): SideDiagnostics {
  const diagnostics = graph.metricDiagnostics?.get(service) ?? [];
  const keptTop = diagnostics
    .filter((entry) => entry.outcome === 'kept')
    .sort((left, right) =>
      left.score !== right.score ? right.score - left.score : compareIds(left.label, right.label),
    )
    .slice(0, 4)
    .map((entry) => ({ label: entry.label, score: entry.score }));
  return {
    service,
    anomaly: graph.anomalyScores.get(service) ?? 0,
    rawAnomaly: graph.rawAnomalyScores.get(service) ?? 0,
    dominant: graph.dominantMetrics?.get(service)?.label ?? null,
    keptTop,
    transientReturn: diagnostics.filter((entry) => entry.outcome === 'transient-return').length,
  };
}

/** Replay one raw case into its graph, for the diagnostics of the profiled rows. */
function buildGraph(pruner: TreePruner, raw: FSE26RawCase): FaultPropagationGraph {
  const benchCase = new FSE26Loader().toBenchmarkCase(raw);
  return pruner.buildFaultGraph(
    benchCase.callGraph,
    benchCase.metrics,
    toFaultGraphOptions(benchCase, raw.injectTimeMs),
  );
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
  let slopesChecked = 0;
  const mismatches: string[] = [];
  for (const row of rows) {
    const raw = JSON.parse(
      readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
    ) as FSE26RawCase;
    const recorded = new Map<string, number>();
    for (const candidate of row.candidates) {
      recorded.set(candidate.id, recordedSelfSlope(candidate.terms));
    }
    const replayed = replaySelfAnomalySlopes(raw, pruner);
    const check = compareSelfReplay(recorded, replayed);
    slopesChecked += check.checked;
    for (const mismatch of check.mismatches) {
      mismatches.push(
        `${row.datapack} ${mismatch.service}: recorded=${String(mismatch.recorded)} replayed=${String(mismatch.replayed)}`,
      );
    }
    verified++;
    if (verified % 100 === 0) process.stderr.write(`replayed ${verified}/${rows.length}\n`);
  }
  if (mismatches.length > 0) {
    for (const line of mismatches.slice(0, 20)) process.stderr.write(`MISMATCH ${line}\n`);
    throw new Error(`${mismatches.length} selfAnomalyLog1p slopes disagree with the replay`);
  }
  process.stderr.write(
    `selfAnomalyLog1p replay verified on ${verified} cases (${rows.length} total); ${slopesChecked} candidate slopes match to 1e-6\n`,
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
    // Every accepted witness is tried for the profile: a row is profiled when its carrier is the term.
    const candidates: SelfCensusCandidate[] = row.candidates.map((candidate) => ({
      service: candidate.id,
      score: candidate.score,
      selfSlope: recordedSelfSlope(candidate.terms),
    }));
    for (const witness of acceptedByScore) {
      const name = carrierTerm(head.terms, byId.get(witness)!.terms) ?? '(none)';
      if (name !== SELF_ANOMALY_TERM) continue;
      const profile = profileSelfCarrier({
        datapack: row.datapack,
        head: headId,
        witness,
        candidates,
        truthRank: entry.truthRank ?? null,
      });
      if (profile === undefined) throw new Error(`${row.datapack}: profile failed for ${witness}`);
      const raw = JSON.parse(
        readFileSync(join(args.dataDir, row.datapack, 'case.json'), 'utf8'),
      ) as FSE26RawCase;
      const graph = buildGraph(pruner, raw);
      profiles.push({
        profile,
        faultType: row.faultType ?? '',
        headDiagnostics: diagnose(graph, headId),
        witnessDiagnostics: diagnose(graph, witness),
      });
    }
  }

  process.stdout.write(`=== carriers over ${misses.length} misses ===\n`);
  const ordered = [...carriers].sort(
    (left, right) => right[1] - left[1] || compareIds(left[0], right[0]),
  );
  for (const [name, count] of ordered) process.stdout.write(`${name.padEnd(20)} ${count}\n`);

  process.stdout.write(`=== ${SELF_ANOMALY_TERM}-carrier rows (${profiles.length}) ===\n`);
  for (const row of profiles) {
    const p = row.profile;
    process.stdout.write(
      `\n== ${p.datapack} ${row.faultType} head=${p.head} witness=${p.witness} truthRank=${String(p.truthRank)} pool=${p.pool}\n`,
    );
    process.stdout.write(
      `  head    score=${p.headScore.toFixed(4)} self=${p.headSelf.toFixed(4)} anomaly=${p.headAnomaly.toFixed(4)} selfRank=${p.headSelfRank} raw=${row.headDiagnostics.rawAnomaly.toFixed(4)} dominant=${String(row.headDiagnostics.dominant)} transient=${row.headDiagnostics.transientReturn}\n`,
    );
    process.stdout.write(
      `  witness score=${p.witnessScore.toFixed(4)} self=${p.witnessSelf.toFixed(4)} anomaly=${p.witnessAnomaly.toFixed(4)} selfRank=${p.witnessSelfRank} raw=${row.witnessDiagnostics.rawAnomaly.toFixed(4)} dominant=${String(row.witnessDiagnostics.dominant)} transient=${row.witnessDiagnostics.transientReturn}\n`,
    );
    process.stdout.write(
      `  margin=${p.margin.toFixed(4)} selfGap=${p.selfGap.toFixed(4)} marginWithoutSelf=${p.marginWithoutSelf.toFixed(4)}\n`,
    );
  }

  if (args.out !== '') {
    writeFileSync(
      args.out,
      JSON.stringify(
        {
          cases: verified,
          slopesChecked,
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
