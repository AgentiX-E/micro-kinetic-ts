/**
 * The CLI port refuses an unknown flag, so a typo in a cost knob cannot silently bill the full population.
 *
 * `run-query-agent.ts` promises in its own docstring that parseArgs refuses an unknown flag, but the original
 * parser only built a Map and never checked it for unconsumed keys. A dispatch that spelled `--certainty-floor`
 * as `--certainty-flooor` therefore ran with floor 0 — skipping no cases and paying for the whole corpus — while
 * the run's own parameters said nothing was wrong. These tests drive the real CLI through a child process: the
 * refusal happens in parseArgs before the API key is read, so no network, key or artifact is involved.
 *
 * @module benchmarks/__tests__/query-agent-args
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const RUNNER = fileURLToPath(new URL('../src/run-query-agent.ts', import.meta.url));
const TSX = fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url));

/** Run the CLI and capture stderr (the thrown parseArgs error). */
function invoke(...args: readonly string[]): { status: number | null; output: string } {
  const result = spawnSync(
    TSX,
    [RUNNER, '--data-dir', 'x', '--verdicts', 'y', '--out', 'z', ...args],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
  );
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

describe('run-query-agent CLI argument refusal', () => {
  it('refuses an unknown flag instead of silently ignoring it (iteration 418)', () => {
    const result = invoke('--certainty-flooor', '0.9');
    expect(result.status).not.toBe(0);
    expect(result.output).toMatch(/unknown flag/i);
    expect(result.output).toContain('certainty-flooor');
  });

  it('still accepts every flag the shipped workflow passes', () => {
    // The refusal must not break a real dispatch: CI passes exactly these to the runner.
    const result = invoke('--model', 'deepseek-chat', '--sample-misses', '0', '--concurrency', '1');
    // These reach the key check (no key in the test env) rather than the unknown-flag refusal. Either way the
    // process fails, but it must NOT fail on "unknown flag".
    expect(result.output).not.toMatch(/unknown flag/i);
  });
});
