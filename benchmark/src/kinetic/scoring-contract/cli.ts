/**
 * CLI for the deterministic scoring contract gate (`pnpm check:contract`).
 *
 * The gate exits 0 only when every threshold row passed and both passes were byte-identical; a threshold
 * violation exits 1 with a diagnostic naming the dimension, actual value, comparator and bound; a usage or
 * schema error exits 2. All logic lives here rather than in the `scripts/` entry so it is inside the measured
 * tree and testable without spawning a process.
 *
 * @module scoring-contract/cli
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { canonicalJson } from './digest.js';
import { SCORING_EVIDENCE_SCHEMA_VERSION } from './evaluate.js';
import { ScoringContractError } from './schema.js';
import { verifyScoringContract, type ScoringContractVerdict } from './verify.js';

/** Where the command writes its lines. */
export interface CliOutput {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const CONSOLE_OUTPUT: CliOutput = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

const USAGE = [
  'Usage: check-scoring-contract [options]',
  '  --contract <path>  Contract JSON (default: fixtures/scoring-contract.v1.json)',
  '  --root <dir>       Repository root scanned for host-boundary violations (default: cwd)',
  '  --evidence <path>  Write the replayable evidence JSON to this path',
  '  --help             Print this message',
].join('\n');

interface ParsedArgs {
  readonly contractPath: string;
  readonly root: string;
  readonly evidencePath?: string;
  readonly help: boolean;
}

/** Parse the flag set; a missing value or unknown flag is a usage error. */
function parseArgs(argv: readonly string[], cwd: string): ParsedArgs | string {
  let contractPath = 'fixtures/scoring-contract.v1.json';
  let root = cwd;
  let evidencePath: string | undefined;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    const value = argv[index + 1];
    if (flag === '--help') {
      help = true;
      continue;
    }
    if (flag === '--contract' || flag === '--root' || flag === '--evidence') {
      if (value === undefined || value.startsWith('--')) return `missing value for ${flag}`;
      index += 1;
      if (flag === '--contract') contractPath = value;
      else if (flag === '--root') root = value;
      else evidencePath = value;
      continue;
    }
    return `unknown argument '${flag}'`;
  }
  return { contractPath, root, evidencePath, help };
}

/** Render the human-readable verdict lines. */
function renderVerdict(verdict: ScoringContractVerdict, output: CliOutput): void {
  const probes = verdict.evidence.observations.probes;
  const acceptedProbes = probes.filter((probe) => probe.accepted).length;
  const boundary = verdict.evidence.observations.boundary;
  const acceptedBoundary = boundary.filter((row) => row.accepted).length;
  const report = verdict.accepted ? output.out : output.err;
  report(`scoring-contract: ${verdict.accepted ? 'ok' : 'FAILED'}`);
  output.out(`digest: ${verdict.digest} (byte-identical=${verdict.byteIdentical})`);
  output.out(`probes: ${acceptedProbes}/${probes.length}`);
  output.out(`boundary: ${acceptedBoundary}/${boundary.length}`);
  for (const threshold of verdict.thresholds) {
    output.out(
      `  ${threshold.dimension}: actual=${threshold.actual} ${threshold.comparator} ${threshold.threshold} -> ${threshold.accepted ? 'pass' : 'FAIL'}`,
    );
  }
  for (const failure of verdict.failures) output.err(failure);
}

/** Write the evidence JSON when a path was given. */
function writeEvidence(evidencePath: string, verdict: ScoringContractVerdict, cwd: string): void {
  const absolute = resolve(cwd, evidencePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, `${canonicalJson(verdict.evidence)}\n`, 'utf8');
}

/**
 * Run the gate.
 *
 * @param argv - Flags after the script name.
 * @param cwd - Working directory used to resolve relative paths.
 * @param output - Line sinks (injectable for tests).
 * @returns Process exit code: 0 pass, 1 measurement violation, 2 usage/schema/read error.
 */
export async function runScoringContractCli(
  argv: readonly string[],
  cwd: string = process.cwd(),
  output: CliOutput = CONSOLE_OUTPUT,
): Promise<number> {
  const parsed = parseArgs(argv, cwd);
  if (typeof parsed === 'string') {
    output.err(`scoring-contract: ${parsed}`);
    output.err(USAGE);
    return 2;
  }
  if (parsed.help) {
    output.out(USAGE);
    return 0;
  }
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(resolve(cwd, parsed.contractPath), 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.err(`scoring-contract: cannot read ${parsed.contractPath}: ${message}`);
    return 2;
  }
  let verdict: ScoringContractVerdict;
  try {
    verdict = await verifyScoringContract(document, { root: parsed.root });
  } catch (error) {
    if (error instanceof ScoringContractError) {
      output.err(error.message);
      return 2;
    }
    const message = error instanceof Error ? error.message : String(error);
    output.err(`scoring-contract: ${message}`);
    return 2;
  }
  if (parsed.evidencePath !== undefined) {
    writeEvidence(parsed.evidencePath, verdict, cwd);
  }
  renderVerdict(verdict, output);
  return verdict.accepted ? 0 : 1;
}

/** Re-export for the thin script and tests that pin the evidence schema version. */
export { SCORING_EVIDENCE_SCHEMA_VERSION };
