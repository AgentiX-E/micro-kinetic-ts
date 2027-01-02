/**
 * A dependency-free CLI flag parser that refuses unknown keys.
 *
 * ## Why this is separate from the runner
 *
 * `run-query-agent.ts` imports the whole benchmark graph (loader, engine, chat client) and runs `main()` at
 * module load. A unit test that imported it, or spawned it under `tsx`, needed `@agentix-e/micro-kinetic-core`'s
 * built `dist/index.js` — which exists in a developer checkout but NOT in the CI `benchmark-tests` job, which
 * runs vitest without building packages. That is a local-pass/CI-fail drift, and the fix is not to build more in
 * the test but to put the REJECTING CODE in a module with no build-time dependency, so the guard is measured
 * directly rather than through a process that needs the rest of the system assembled.
 *
 * The guard it enforces is the runner's own promise: "refusing an unknown one rather than ignoring it". A typo
 * in a price knob like `--certainty-floor` otherwise silently falls back to 0 and bills the whole population,
 * while the dispatch declares a saving that never happened.
 *
 * @module benchmarks/src/cli-flag-map
 */

/**
 * Parse `argv` into a flag map, refusing a key outside `known`.
 *
 * Flags arrive as `--key value` pairs; a value-less trailing flag reads as ''. A key without the `--` prefix is
 * refused as unexpected, and a key the caller does not declare in `known` is refused as a typo. Exactly the two
 * refusals the runner's docstring promises, lifted out of the runner so they are testable without its imports.
 *
 * @param argv - The raw argument vector (without the node/script prefix).
 * @param known - Every flag the caller reads; a key outside this set is an error.
 * @returns The parsed flag map.
 * @throws When an argument lacks the `--` prefix or a key is not in `known`.
 */
export function parseFlagMap(
  argv: readonly string[],
  known: ReadonlySet<string>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]!;
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    const name = key.slice(2);
    if (!known.has(name)) throw new Error(`unknown flag: --${name}`);
    const value = argv[index + 1] ?? '';
    // A value that is itself a flag means the caller omitted this flag's value: `--model --gate` would
    // otherwise record model='--gate' and silently skip --gate entirely, so the run's declared parameters
    // disagree with what executed. parseEliminatorArgs already refuses this; the shared builder must too
    // so every caller inherits the guard. A trailing value-less flag reads as '' and stays legal. A previous revision.
    if (value.startsWith('--'))
      throw new Error(`flag --${name} expects a value, got another flag: ${value}`);
    map.set(name, value);
  }
  return map;
}

/**
 * Parse a budget field that must be a whole, non-negative number.
 *
 * `maxRounds` and `maxToolCalls` are loop counters: the agent's last-turn forcing check is
 * `round === budget.maxRounds`, which is true only at an integer boundary. A fractional value such as
 * `2.5` never reaches that boundary, so the loop runs `ceil(2.5) = 3` billed rounds and the last round
 * may still emit a tool call — an over-budget run whose final answer never fires. The generic `number()`
 * accepted such a value because it checks only finiteness and sign, so the guard lives here alongside
 * the parsing contract and is unit-testable without the runner's built-package imports.
 *
 * @param raw - The flag's value, or `undefined`/`''` when omitted.
 * @param name - Flag name, used in the error message.
 * @param fallback - Whole number returned when the field is omitted.
 * @returns The parsed whole number.
 * @throws When the value is negative, non-finite, or fractional.
 */
export function parseNonNegativeInteger(
  raw: string | undefined,
  name: string,
  fallback: number,
): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new Error(`--${name} must be a non-negative integer; got '${raw}'`);
  }
  return value;
}
