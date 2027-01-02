/**
 * The CLI port refuses an unknown flag, so a typo in a cost knob cannot silently bill the full population.
 *
 * `run-query-agent.ts` promises in its own docstring that parseArgs refuses an unknown flag, but the original
 * parser only built a Map and never checked it for unconsumed keys. A dispatch that spelled `--certainty-floor`
 * as `--certainty-flooor` therefore ran with floor 0 — skipping no cases and paying for the whole corpus — while
 * the run's own parameters said nothing was wrong. The rejecting code lives in the dependency-free
 * `cli-flag-map.ts` so these tests import it directly: spawning the runner instead requires the built engine
 * package, which is absent from the CI unit job (a local-pass/CI-fail drift caught on the first push).
 *
 * @module benchmarks/__tests__/query-agent-args
 */

import { describe, expect, it } from 'vitest';

import { parseFlagMap, parseNonNegativeInteger } from '../src/cli-flag-map.js';

/** Every flag the shipped runner reads — kept in lockstep with `run-query-agent.ts` KNOWN_FLAGS. */
const KNOWN_FLAGS: ReadonlySet<string> = new Set([
  'data-dir',
  'verdicts',
  'out',
  'model',
  'seed',
  'fallback',
  'gate',
  'resolve',
  'schedule',
  'fleet-order',
  'evidence-order',
  'certainty-floor',
  'sample-misses',
  'sample-correct',
  'concurrency',
  'max-rounds',
  'max-tool-calls',
  'transcript-chars',
  'result-chars',
]);

describe('parseFlagMap — CLI argument refusal', () => {
  it('refuses an unknown flag instead of silently ignoring it (a previous revision)', () => {
    // The exact typo that bills the full population: with floor 0 the run skips nothing, yet the dispatch
    // declared a saving. The guard throws before any work begins.
    expect(() =>
      parseFlagMap(['--certainty-flooor', '0.9', '--data-dir', 'x'], KNOWN_FLAGS),
    ).toThrow(/unknown flag: --certainty-flooor/);
  });

  it('refuses a positional argument that is not a --flag', () => {
    expect(() => parseFlagMap(['data-dir', 'x'], KNOWN_FLAGS)).toThrow(
      /unexpected argument: data-dir/,
    );
  });

  it('accepts every flag the shipped workflow passes to run-query-agent', () => {
    // CI passes these directly and the rest through *_ARG arrays; all are in the known set, so the guard
    // cannot turn a real dispatch into a failure.
    const argv = [
      '--data-dir',
      'x',
      '--verdicts',
      'y',
      '--out',
      'z',
      '--model',
      'deepseek-chat',
      '--sample-misses',
      '100',
      '--sample-correct',
      '100',
      '--concurrency',
      '6',
      '--certainty-floor',
      '0.9',
      '--gate',
      'cited',
      '--resolve',
      'entry-prior',
      '--schedule',
      'engine',
      '--fleet-order',
      'engine',
      '--evidence-order',
      'onset',
      '--seed',
      'engine',
      '--fallback',
      'engine',
      '--max-rounds',
      '4',
      '--max-tool-calls',
      '8',
      '--result-chars',
      '200',
      '--transcript-chars',
      '4000',
    ];
    const map = parseFlagMap(argv, KNOWN_FLAGS);
    expect(map.get('certainty-floor')).toBe('0.9');
    expect(map.size).toBe(19);
  });

  it('passes through a trailing value-less flag as an empty string', () => {
    // A flag with no following value is accepted by the runner's own `--` prefix check; the per-flag validation
    // decides whether empty is legal. The map builder must not fabricate a value.
    const map = parseFlagMap(['--data-dir'], KNOWN_FLAGS);
    expect(map.get('data-dir')).toBe('');
  });
});

describe('parseNonNegativeInteger — budget fields that must be whole (a previous revision)', () => {
  it('accepts a whole number and an omitted field', () => {
    expect(parseNonNegativeInteger('4', 'max-rounds', 6)).toBe(4);
    expect(parseNonNegativeInteger(undefined, 'max-rounds', 6)).toBe(6);
    expect(parseNonNegativeInteger('', 'max-rounds', 6)).toBe(6);
  });

  it('refuses a fractional round budget', () => {
    // A fractional maxRounds makes the LAST-turn forcing check `rounds === budget.maxRounds` never true:
    // the loop runs ceil(maxRounds) billed calls, the final turn can still emit a tool, and the case is lost.
    expect(() => parseNonNegativeInteger('2.5', 'max-rounds', 6)).toThrow(/non-negative integer/);
  });

  it('refuses negatives and non-numeric text', () => {
    expect(() => parseNonNegativeInteger('-1', 'max-tool-calls', 8)).toThrow(
      /non-negative integer/,
    );
    expect(() => parseNonNegativeInteger('abc', 'max-tool-calls', 8)).toThrow(
      /non-negative integer/,
    );
  });

  it('refuses a flag-shaped value instead of swallowing the next flag (a previous revision)', () => {
    // `--model --gate` previously parsed model='--gate' and silently skipped --gate entirely: the run's
    // declared parameters then disagree with what actually executed. parseEliminatorArgs already rejects
    // `--`-prefixed values; the shared map builder must refuse them too so every caller inherits the guard.
    expect(() => parseFlagMap(['--model', '--gate'], KNOWN_FLAGS)).toThrow(/value/);
    expect(() => parseFlagMap(['--model', '--foo'], KNOWN_FLAGS)).toThrow(/value/);
  });

  it('still accepts a trailing value-less flag as an empty string', () => {
    expect(parseFlagMap(['--data-dir'], KNOWN_FLAGS).get('data-dir')).toBe('');
  });
});
