/**
 * Run the candidate-generation audit over the FSE'26 recorded panel: per-case misses attributed to
 * their decisive term, coverage split, width ladder, selector integrity and — when `--data-dir` is
 * given — the measurement state of every coverage-out accepted service from its raw series.
 *
 * Offline only: parses the three recorded dumps, reads only the six logs-free raw prefixes the
 * coverage-out set needs, prints the readings and the audit verdict. No model, no embedding, no
 * network.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-candidate-generation-audit.ts \
 *     --per-case <per-case.ndjson> --terms <terms.ndjson> --depth <depth.ndjson> \
 *     [--data-dir <rcabench/json>] [--out <json>]
 *
 * @module benchmarks/run-candidate-generation-audit
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parsePerCaseRecords } from './base-order-screen.js';
import {
  attributionCount,
  caseKey,
  coverageOutServices,
  coverageSummary,
  decisiveHistogram,
  measurementCensus,
  missAuditRows,
  parseTermsAudit,
  selectorIntegrity,
  widthLadder,
  type MissAuditRow,
  type RawSupport,
} from './candidate-generation-audit.js';
import {
  parseRawCase,
  RAW_CHUNK_BYTES,
  rawServiceFeatures,
  readRawCasePrefix,
  type RawCase,
} from './causal-order-screen.js';
import { parseDepthDump } from './ranking-depth.js';

/** The flags this runner accepts. */
interface Args {
  readonly perCase: string;
  readonly terms: string;
  readonly depth: string;
  readonly dataDir: string;
  readonly out: string;
}

/** Read the flags, refusing an unknown or missing one rather than ignoring it. */
function parseArgs(argv: readonly string[]): Args {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index] as string;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    map.set(key.slice(2), argv[index + 1] ?? '');
  }
  const allowed = new Set(['per-case', 'terms', 'depth', 'data-dir', 'out']);
  for (const key of map.keys()) if (!allowed.has(key)) throw new Error(`unknown flag: --${key}`);
  const perCase = map.get('per-case') ?? '';
  const terms = map.get('terms') ?? '';
  const depth = map.get('depth') ?? '';
  const dataDir = map.get('data-dir') ?? '';
  const out = map.get('out') ?? '';
  if (perCase === '' || terms === '' || depth === '') {
    throw new Error('--per-case, --terms and --depth are required');
  }
  return { perCase, terms, depth, dataDir, out };
}

/** One miss row as a table line. */
function formatMiss(row: MissAuditRow): string {
  return [
    row.datapack.padEnd(52),
    row.faultType.padEnd(24),
    String(row.truthRank).padStart(3),
    row.coverage.padEnd(8),
    row.head.padEnd(26),
    row.truth.padEnd(26),
    row.gap.toFixed(3).padStart(7),
    `${row.decisive.term}:${row.decisive.delta.toFixed(4)}`,
  ].join(' ');
}

/** Read the raw-support rows for every coverage-out accepted service. */
function rawSupportRows(
  perCase: ReturnType<typeof parsePerCaseRecords>,
  dataDir: string,
): readonly RawSupport[] {
  const services = coverageOutServices(perCase);
  const byCase = new Map<string, RawCase>();
  const support: RawSupport[] = [];
  for (const entry of services) {
    const key = caseKey(entry.datapack, entry.faultType);
    let raw = byCase.get(key);
    if (raw === undefined) {
      const path = join(dataDir, entry.datapack, 'case.json');
      raw = parseRawCase(readRawCasePrefix(path, RAW_CHUNK_BYTES));
      byCase.set(key, raw);
    }
    const features = rawServiceFeatures(raw.metrics[entry.service] ?? [], raw.injectTimeMs);
    support.push({
      datapack: entry.datapack,
      faultType: entry.faultType,
      service: entry.service,
      nseries: features.nseries,
      rawMaxDep: features.rawMaxDep,
    });
  }
  return support;
}

/** Run the audit and print the readings. */
function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const perCase = parsePerCaseRecords(readFileSync(args.perCase, 'utf8'));
  const terms = parseTermsAudit(readFileSync(args.terms, 'utf8'));
  const depth = parseDepthDump(readFileSync(args.depth, 'utf8'));

  const rows = missAuditRows(perCase, terms);
  const coverage = coverageSummary(rows);
  const histogram = decisiveHistogram(rows);
  const ladder = widthLadder(depth);
  const selector = selectorIntegrity(perCase, depth);

  console.log('candidate-generation audit');
  console.log(
    `panel cases=${perCase.length} misses=${coverage.total} coverage recorded=${coverage.recorded} outside=${coverage.outside}`,
  );
  console.log(
    `selector truthAbsent=${selector.truthAbsent} rankedMatchesPrefix=${selector.rankedMatchesPrefix}/${selector.cases} ` +
      `poolSizes=${selector.poolSizes.map((entry) => `${entry.pool}x${entry.count}`).join(' ')}`,
  );
  console.log(
    `width ladder: ${ladder.map((rung) => `k=${rung.k} ${rung.hits}/${rung.population}`).join('  ')}`,
  );
  console.log(
    `decisive terms: ${histogram.map((entry) => `${entry.term} ${entry.count}`).join('  ')}`,
  );
  console.log(
    `attribution-led misses: ${attributionCount(rows)}/${rows.length} (coverage-out ${attributionCount(rows.filter((row) => row.coverage === 'outside'))}/${coverage.outside})`,
  );
  for (const row of rows) console.log(`  ${formatMiss(row)}`);

  let support: readonly RawSupport[] = [];
  if (args.dataDir !== '') {
    support = rawSupportRows(perCase, args.dataDir);
    const census = measurementCensus(support);
    console.log(
      `measurement (coverage-out services, raw series): ${census.map((entry) => `${entry.state} ${entry.count}`).join('  ')}`,
    );
    for (const entry of support) {
      console.log(
        `  ${entry.datapack} ${entry.service} nseries=${entry.nseries} rawMaxDep=${entry.rawMaxDep === null ? 'null' : entry.rawMaxDep.toFixed(2)}`,
      );
    }
  } else {
    console.log('measurement: skipped (no --data-dir)');
  }

  const at = (k: number): number => ladder.find((rung) => rung.k === k)?.hits ?? 0;
  const hold = {
    H1PoolRecall: selector.truthAbsent === 0,
    H2Measured: support.every((entry) => entry.nseries > 0 && entry.rawMaxDep !== null),
    H3Profiled: support.every((entry) => entry.rawMaxDep !== null && entry.rawMaxDep >= 1),
    H4CreditDominates:
      attributionCount(rows.filter((row) => row.coverage === 'outside')) >=
      Math.ceil(coverage.outside / 2),
    H5Ladder: at(1) === 1400 && at(5) === 1416 && at(23) === 1422,
    H6SelectorIntegrity:
      selector.truthAbsent === 0 && selector.rankedMatchesPrefix === selector.cases,
  };
  console.log(
    `hypotheses: ${Object.entries(hold)
      .map(([name, value]) => `${name}=${value ? 'hold' : 'REFUTED'}`)
      .join('  ')}`,
  );
  console.log(
    'verdict: audit only — no engine change, no arm, no threshold fitted; measurement defects open a 569 pre-registration, otherwise the coverage-out misses stay on the closed ranking axes.',
  );

  if (args.out !== '') {
    writeFileSync(
      args.out,
      JSON.stringify(
        {
          panel: {
            cases: perCase.length,
            misses: coverage.total,
            coverage,
            selector,
            ladder,
            decisive: histogram,
            attributionLed: {
              misses: attributionCount(rows),
              outside: attributionCount(rows.filter((row) => row.coverage === 'outside')),
            },
          },
          misses: rows,
          support,
          hypotheses: hold,
        },
        null,
        2,
      ),
    );
  }
}

main();
