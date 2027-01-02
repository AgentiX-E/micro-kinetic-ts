/**
 * Run the identity-gated screen of the relaxed-rank base-anomaly proposal (a previous revision) over the FSE'26
 * corpus through the engine's own per-case path.
 *
 * ## What this runner does
 *
 * It is the replay instrument the pre-registration asks for (`docs-repository:the pre-registration record):
 * for every case it builds the fault graph ONCE with the shipped configuration (the CLI defaults plus the
 * published profile and `--failure-containment-scope global-measured`), then orders the candidates TWICE with
 * the same graph —
 *
 * - identity arm: `selfAnomalyShape = 'log1p'` (the shipped base term);
 * - proposal arm: `selfAnomalyShape = 'relaxed-rank'` (the 569 non-monotone shape).
 *
 * The identity arm must reproduce the published order (1 400 / 1 409 / 1 416, and every case's five-wide
 * order) before the proposal reading is admissible; `base-anomaly-screen.ts` evaluates both gates over the
 * two arms' per-case rows. No model, embedding or network call.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-base-anomaly-screen.ts \
 *     --data-dir <fse26 json dir> --fault-free-profile <profile.json> \
 *     --published <closing per-case.ndjson> [--out <screen.json>] \
 *     [--identity-rows <identity.ndjson>] [--proposal-rows <proposal.ndjson>]
 *
 * @module benchmarks/run-base-anomaly-screen
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

import type { FaultPropagationGraph, RootCauseResult } from '../../src/core/index.js';
import {
  FSE26Loader,
  toFaultGraphOptions,
  type FSE26RawCase,
} from '../../src/kinetic/benchmarks/index.js';
import { TreePruner } from '../../src/tree/pruning/pruner.js';

import { screenBaseAnomaly, type BaseAnomalyReading } from './base-anomaly-screen.js';
import { parsePerCaseRecords } from './base-order-screen.js';
import { discoverCaseDirs } from './case-discovery.js';
import { readFaultFreeProfileFile } from './fault-free-profile-file.js';
import { parseFSE26Args, PUBLISHED_TOP_K } from './fse26-cli.js';
import { buildFse26EngineOptions } from './fse26-engine-options.js';
import { buildCorpusLabelHistory, priorForCase } from './fse26-label-history.js';
import {
  marginColumns,
  PER_CASE_RANK_LIMIT,
  poolColumns,
  writePerCaseVerdicts,
  type PerCaseVerdict,
} from './fse26-per-case.js';
import { formatFSE26ConfigLine } from './fse26-report.js';
import { buildFse26RunConfig } from './fse26-run-config.js';

/** The flags this runner accepts. */
interface Args {
  readonly dataDir: string;
  readonly profile: string;
  readonly published: string;
  readonly out: string;
  readonly identityRows: string;
  readonly proposalRows: string;
}

const ALLOWED = new Set([
  'data-dir',
  'fault-free-profile',
  'published',
  'out',
  'identity-rows',
  'proposal-rows',
]);

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    const name = key.slice(2);
    if (!ALLOWED.has(name)) throw new Error(`unknown flag: --${name}`);
    map.set(name, argv[index + 1] ?? '');
  }
  const dataDir = map.get('data-dir') ?? '';
  const profile = map.get('fault-free-profile') ?? '';
  const published = map.get('published') ?? '';
  if (dataDir === '' || profile === '' || published === '') {
    throw new Error('--data-dir, --fault-free-profile and --published are required');
  }
  return {
    dataDir,
    profile,
    published,
    out: map.get('out') ?? '',
    identityRows: map.get('identity-rows') ?? '',
    proposalRows: map.get('proposal-rows') ?? '',
  };
}

/** One case's row for one arm, from the engine's full order. */
function buildRow(
  datapack: string,
  faultType: string,
  accepted: readonly string[],
  ranking: readonly RootCauseResult[],
  graph: FaultPropagationGraph | undefined,
): PerCaseVerdict {
  const columns = poolColumns(ranking, accepted, (serviceId) =>
    graph === undefined || !graph.callGraph.nodes.has(serviceId)
      ? undefined
      : (graph.anomalyScores.get(serviceId) ?? 0),
  );
  return {
    datapack,
    faultType,
    accepted,
    ranked: ranking.slice(0, PER_CASE_RANK_LIMIT).map((result) => result.serviceId),
    ...columns,
    ...marginColumns(ranking),
  };
}

/** Print one arm's tally and the named gates. */
function printReading(reading: BaseAnomalyReading): void {
  const pct = (count: number): string => `${((count / reading.cases) * 100).toFixed(2)} %`;
  console.log('═'.repeat(65));
  console.log(
    `Identity (log1p):        Top@1 ${reading.identity.top1} (${pct(reading.identity.top1)})  ` +
      `Top@3 ${reading.identity.top3}  Top@5 ${reading.identity.top5}`,
  );
  console.log(
    `Proposal (relaxed-rank): Top@1 ${reading.proposal.top1} (${pct(reading.proposal.top1)})  ` +
      `Top@3 ${reading.proposal.top3}  Top@5 ${reading.proposal.top5}`,
  );
  console.log('Per-fault-type Top@1 (identity -> proposal):');
  for (const cell of reading.cells) {
    const sign = cell.delta > 0 ? '+' : '';
    console.log(
      `  ${cell.faultType.padEnd(28)} ${cell.total.toString().padStart(4)}  ` +
        `${cell.identityTop1.toString().padStart(4)} -> ${cell.proposalTop1.toString().padStart(4)} ` +
        `(${sign}${cell.delta})`,
    );
  }
  console.log(`Gains (identity miss -> proposal hit): ${reading.gains.length}`);
  for (const flip of reading.gains) {
    console.log(
      `  + ${flip.datapack} [${flip.faultType}] ${String(flip.identityHead)} -> ` +
        `${String(flip.proposalHead)} (accepted ${flip.accepted.join(', ')})`,
    );
  }
  console.log(`Losses (identity hit -> proposal miss): ${reading.losses.length}`);
  for (const flip of reading.losses) {
    console.log(
      `  - ${flip.datapack} [${flip.faultType}] ${String(flip.identityHead)} -> ` +
        `${String(flip.proposalHead)} (accepted ${flip.accepted.join(', ')})`,
    );
  }
  console.log(
    `Identity mismatches against the published artifact: ${reading.identityMismatches.length}`,
  );
  for (const mismatch of reading.identityMismatches.slice(0, 20)) console.log(`  ${mismatch}`);
  const h = reading.hypotheses;
  console.log(
    `Hypotheses: H2IdentityTotals=${String(h.H2IdentityTotals)} ` +
      `H2IdentityCaseExact=${String(h.H2IdentityCaseExact)} H3Top1=${String(h.H3Top1)} ` +
      `H3NoCellLoss=${String(h.H3NoCellLoss)} H3Top3=${String(h.H3Top3)} ` +
      `H3Top5=${String(h.H3Top5)} clears=${String(h.clears)}`,
  );
  console.log(`Verdict: ${h.clears ? 'CLEARS' : 'REFUSED'}`);
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  // The published configuration, built from the runner's defaults plus the three statements the closing run
  // made: corpus path, profile path, and the failure-flow reach. `parseFSE26Args` is the same parser the
  // runner uses, so the configuration line printed here is the published line.
  const opts = parseFSE26Args([
    '--data-dir',
    args.dataDir,
    '--fault-free-profile',
    args.profile,
    '--failure-containment-scope',
    'global-measured',
  ]);
  const profileRead = readFaultFreeProfileFile(args.profile);
  const runConfig = buildFse26RunConfig(opts, { digest: profileRead?.digest ?? null });
  const engineOptions = buildFse26EngineOptions(opts, profileRead?.profile);
  // One construction site for both arms, in the derived shape the census admits: each arm still derives
  // both arguments from the same FSE'26 options call, and only the proposal arm overrides the shape.
  const armBuilders = [
    { name: 'identity', signals: engineOptions.signals },
    {
      name: 'proposal',
      signals: { ...engineOptions.signals, selfAnomalyShape: 'relaxed-rank' as const },
    },
  ] as const;
  const prunerByArm = Object.fromEntries(
    armBuilders.map((arm) => {
      const armOptions = { signals: arm.signals, topology: engineOptions.topology };
      return [arm.name, new TreePruner(armOptions.signals, armOptions.topology)] as const;
    }),
  ) as Record<'identity' | 'proposal', TreePruner>;
  const identityPruner = prunerByArm.identity;
  const proposalPruner = prunerByArm.proposal;
  const dirs = discoverCaseDirs(opts.dataDir);
  const labelHistory = opts.labelPriorWeight === 0 ? undefined : buildCorpusLabelHistory(dirs);
  const loader = new FSE26Loader();

  console.log("Micro-Kinetic — FSE'26 relaxed-rank base-anomaly screen (570)");
  console.log('═'.repeat(65));
  console.log(`Data:   ${opts.dataDir}`);
  console.log(formatFSE26ConfigLine(runConfig));
  console.log('Arms: identity selfAnomalyShape=log1p; proposal selfAnomalyShape=relaxed-rank');

  const identityRows: PerCaseVerdict[] = [];
  const proposalRows: PerCaseVerdict[] = [];
  let loadErrors = 0;
  let engineErrors = 0;
  let emptyGraphs = 0;

  for (const dir of dirs) {
    let raw: FSE26RawCase;
    try {
      raw = loader.loadCase(dir);
    } catch (err) {
      loadErrors++;
      if (loadErrors <= 3) {
        console.error(`[loadError] ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      }
      continue;
    }
    const benchCase = loader.toBenchmarkCase(raw);
    const accepted =
      raw.groundTruthServices.length > 0
        ? [...raw.groundTruthServices]
        : [benchCase.groundTruth.serviceId];
    const faultType = benchCase.groundTruth.faultType ?? 'unknown';
    const scoredCase =
      labelHistory === undefined
        ? benchCase
        : { ...benchCase, labelPrior: priorForCase(labelHistory, accepted) };
    const datapack = basename(dir);

    let identityOrder: RootCauseResult[] = [];
    let proposalOrder: RootCauseResult[] = [];
    let faultGraph: FaultPropagationGraph | undefined;
    try {
      if (benchCase.callGraph.edges.length === 0) {
        emptyGraphs++;
      } else {
        faultGraph = identityPruner.buildFaultGraph(
          benchCase.callGraph,
          benchCase.metrics,
          toFaultGraphOptions(scoredCase, scoredCase.injectTime),
        );
        const width = Math.max(PUBLISHED_TOP_K, benchCase.callGraph.nodes.size);
        identityOrder = identityPruner.analyzeWithFusion(faultGraph, width).results;
        proposalOrder = proposalPruner.analyzeWithFusion(faultGraph, width).results;
      }
    } catch (err) {
      engineErrors++;
      if (engineErrors <= 3) {
        console.error(`[engineError] ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    identityRows.push(buildRow(datapack, faultType, accepted, identityOrder, faultGraph));
    proposalRows.push(buildRow(datapack, faultType, accepted, proposalOrder, faultGraph));
  }

  if (args.identityRows !== '') writePerCaseVerdicts(args.identityRows, identityRows);
  if (args.proposalRows !== '') writePerCaseVerdicts(args.proposalRows, proposalRows);
  const published = parsePerCaseRecords(readFileSync(args.published, 'utf8'));
  const reading = screenBaseAnomaly(identityRows, proposalRows, published);

  console.log(
    `Cases: ${dirs.length} evaluated=${identityRows.length} loadErrors=${loadErrors} ` +
      `engineErrors=${engineErrors} emptyGraphs=${emptyGraphs}`,
  );
  printReading(reading);

  if (args.out !== '') {
    writeFileSync(
      args.out,
      `${JSON.stringify(
        {
          config: runConfig,
          arms: { identity: 'log1p', proposal: 'relaxed-rank' },
          evaluated: identityRows.length,
          loadErrors,
          engineErrors,
          emptyGraphs,
          reading,
        },
        null,
        1,
      )}\n`,
    );
  }
}

main();
