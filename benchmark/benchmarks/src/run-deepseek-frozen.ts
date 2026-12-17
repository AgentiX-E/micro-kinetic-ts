/**
 * `run-deepseek-frozen` — report a frozen-backbone ablation with an honest credential gate.
 *
 * This runner answers one question: "given the DeepSeek backbone we froze, what can we actually measure here?"
 * It reads the deterministic zero-token engine baseline from the pairing artifacts (no key, no network) and
 * reports the three agentic arms as GATED unless DEEPSEEK_API_KEY is present — and even then it does not invent
 * numbers: model-dependent arms are measured by the dedicated live runner and joined in separately.
 *
 * The point is the boundary, not the throughput. A published "Sonnet 90%" is a backbone-specific absolute; this
 * runner refuses to place an absolute from another backbone beside it. It publishes a zero-token baseline and a
 * set of within-backbone deltas, and it names the exact env var an operator must set to measure the rest.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-deepseek-frozen.ts \
 *     --fingerprints <ndjson> --verdicts <ndjson> [--out <path>]
 *
 * With no flags it uses the checked-in 1 422-case RCABench artifact pair under /workspace/.artifacts-392.
 *
 * @module benchmarks/run-deepseek-frozen
 */

import { existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEEPSEEK_FROZEN_MODEL,
  MECHANISMS_OFF,
  type FreezeContract,
} from '../../src/ai/agent/freeze.js';
import { readFingerprintFile } from './agentic-fingerprint-file.js';
import { joinHeadroom, scoreArm } from './agentic-headroom.js';
import { buildFrozenReport, formatFrozenReport } from './frozen-report.js';
import { readPerCaseVerdicts } from './fse26-per-case.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(__dirname, '..');
const DEFAULT_FINGERPRINTS = '/workspace/.artifacts-392/fingerprints.ndjson';
const DEFAULT_VERDICTS = '/workspace/.artifacts-392/per-case.ndjson';

/** The frozen contract reported by this CLI. Prompt digests are pinned to the current protocol versions. */
export const DEFAULT_FROZEN_CONTRACT: FreezeContract = {
  name: 'deepseek-chat@temp0/re2-1422',
  model: { ...DEEPSEEK_FROZEN_MODEL },
  prompt: {
    eliminatorProtocol: 3,
    synthesisRepairProtocol: 1,
    systemDigest: 'protocol-pinned',
    userDigest: 'protocol-pinned',
  },
  data: {
    corpus: 'rcabench',
    queryStartMs: 1,
    queryEndMs: 2,
    caseCount: 1422,
    labelVersion: 'v1',
  },
  mechanisms: { ...MECHANISMS_OFF },
};

/** Minimal flag parser for this runner. */
export function parseFrozenArgs(argv: readonly string[]): {
  fingerprints: string;
  verdicts: string;
  out?: string;
} {
  const result = {
    fingerprints: DEFAULT_FINGERPRINTS,
    verdicts: DEFAULT_VERDICTS,
    out: undefined as string | undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--fingerprints') result.fingerprints = value;
    else if (flag === '--verdicts') result.verdicts = value;
    else if (flag === '--out') result.out = value;
    else throw new Error(`unknown flag: ${flag}`);
    index += 1;
  }
  return result;
}

function main(): void {
  const args = parseFrozenArgs(process.argv.slice(2));
  const artifactsAvailable = existsSync(args.fingerprints) && existsSync(args.verdicts);

  let zeroToken = { accAt1: 0, cases: 0 };
  let paired = 0;
  if (artifactsAvailable) {
    const join = joinHeadroom(
      readFingerprintFile(args.fingerprints),
      readPerCaseVerdicts(args.verdicts),
    );
    const outcome = scoreArm(join.cases, { arm: 'engine', weight: 0, useSkipRule: false });
    zeroToken = { accAt1: outcome.top1, cases: outcome.cases };
    paired = join.cases.length;
  }

  const deepSeekKeySet =
    typeof process.env['DEEPSEEK_API_KEY'] === 'string' &&
    process.env['DEEPSEEK_API_KEY']!.trim().length > 0;

  const contract: FreezeContract = {
    ...DEFAULT_FROZEN_CONTRACT,
    data: {
      ...DEFAULT_FROZEN_CONTRACT.data,
      caseCount: paired || DEFAULT_FROZEN_CONTRACT.data.caseCount,
    },
  };

  const report = buildFrozenReport({ contract, zeroToken, deepSeekKeySet, artifactsAvailable });
  const text = formatFrozenReport(report);

  console.log(`Fingerprints: ${args.fingerprints}`);
  console.log(`Verdicts:     ${args.verdicts}`);
  console.log(`Paired cases: ${paired}`);
  console.log(`DeepSeek key: ${deepSeekKeySet ? 'set' : 'UNSET'}`);
  console.log('');
  console.log(text);

  if (args.out !== undefined) {
    writeFileSync(args.out, `${text}\n`, 'utf-8');
    console.log(`\nWrote report to ${args.out}`);
  }
}

main();
