/**
 * Dependency-free argument parsing for the agentic-headroom CLI.
 *
 * ## Why this is separate from the runner
 *
 * `run-agentic-headroom.ts` calls `main()` at module load and imports the whole headroom graph. A unit test
 * that imported it to check the parser would execute the CLI — the same local-pass/CI-fail shape that
 * `cli-flag-map.ts` already lifted out of `run-query-agent.ts`. The rejecting code belongs in a module with
 * no build-time dependency so the guard is measured directly.
 *
 * ## What is guarded
 *
 * `--weight`, `--floor` and `--margin` feed `scoreArm`, whose score is a weighted sum. A non-finite value
 * (e.g. `NaN`) makes the score NaN, so the arm the dispatch declares and the arm that actually runs disagree
 * — a false-green configuration that prints a table without ever asserting a real cost/accuracy trade-off.
 * `parseEliminatorArgs` already validates its numeric knobs; these three get the same finite/range check.
 *
 * @module benchmarks/src/headroom-args
 */

/** Parsed agentic-headroom arguments. */
export interface HeadroomArgs {
  fingerprints: string;
  verdicts: string;
  weight: number;
  thresholds: { floor: number; margin: number } | undefined;
}

/**
 * Parse a finite, non-negative numeric flag value.
 *
 * @param value - The raw CLI token.
 * @param name - Flag name, used in the error message.
 * @returns The parsed number.
 * @throws When the value is not a finite, non-negative number.
 */
function numeric(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a finite non-negative number; got \`${value}\``);
  }
  return parsed;
}

/**
 * Parse the arguments.
 *
 * @param argv - Arguments after the script name.
 * @returns The parsed arguments.
 * @throws Error on an unknown flag, a missing value, a non-finite numeric value, or a missing required path.
 */
export function parseHeadroomArgs(argv: readonly string[]): HeadroomArgs {
  const args: HeadroomArgs = { fingerprints: '', verdicts: '', weight: 1, thresholds: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${arg} needs a value`);
    if (arg === '--fingerprints') args.fingerprints = value;
    else if (arg === '--verdicts') args.verdicts = value;
    else if (arg === '--weight') args.weight = numeric(value, 'weight');
    else if (arg === '--floor') {
      args.thresholds = { floor: numeric(value, 'floor'), margin: args.thresholds?.margin ?? 0 };
    } else if (arg === '--margin') {
      args.thresholds = { floor: args.thresholds?.floor ?? 0, margin: numeric(value, 'margin') };
    } else throw new Error(`unrecognised argument ${arg}`);
    index += 1;
  }
  if (args.fingerprints === '' || args.verdicts === '') {
    throw new Error('--fingerprints and --verdicts are both required');
  }
  return args;
}
