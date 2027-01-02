/**
 * Unit tests for the leaderboard result-file writer.
 *
 * The artifact under test is the one the official RCABench evaluator consumes
 * (`OperationsPAI/rcabench-leaderboard`, `src/rcabench_leaderboard/evaluation.py`): one
 * `result.json` per datapack whose `answers` are service-level entries with explicit integer ranks.
 * The writer is the bridge between the engine's full internal order and that file, so every test
 * here pins either the emitted shape or a refusal that keeps a malformed file off disk.
 *
 * @module benchmarks/__tests__/leaderboard-result
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { parseFSE26Args } from '../src/fse26-cli.js';
import {
  LEADERBOARD_SCHEMA_VERSION,
  leaderboardError,
  toLeaderboardResult,
  validateLeaderboardResult,
  writeLeaderboardResults,
  type LeaderboardResult,
} from '../src/leaderboard-result.js';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const RUNNER = readFileSync(resolve(repoRoot, 'benchmarks/src/run-fse26.ts'), 'utf8');
const CLI = readFileSync(resolve(repoRoot, 'benchmarks/src/fse26-cli.ts'), 'utf8');
const WORKFLOW = readFileSync(resolve(repoRoot, '.github/workflows/fse26-benchmark.yml'), 'utf8');

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'leaderboard-result-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

/** A result that passes every rule, mutated per test to isolate one problem at a time. */
function validResult(): LeaderboardResult {
  return toLeaderboardResult({
    datapack: 'ts0-mysql-container-kill-9t6n24',
    ranking: ['mysql', 'ts-order-service', 'ts-travel-service'],
    durationSeconds: 1.5,
  });
}

describe('toLeaderboardResult', () => {
  it('emits schema 1 with ranked service answers and the official null fields', () => {
    const result = validResult();
    expect(result.schema_version).toBe(LEADERBOARD_SCHEMA_VERSION);
    expect(result.algorithm).toBe('aioi-kinetic');
    expect(result.datapack).toBe('ts0-mysql-container-kill-9t6n24');
    expect(result.duration_seconds).toBe(1.5);
    expect(result.checkpoint_path).toBeNull();
    expect(result.status).toBe('ok');
    expect(result.error).toBeNull();
    expect(result.answers).toEqual([
      { level: 'service', name: 'mysql', rank: 1 },
      { level: 'service', name: 'ts-order-service', rank: 2 },
      { level: 'service', name: 'ts-travel-service', rank: 3 },
    ]);
  });

  it('accepts a caller-supplied algorithm label and a wider ranking', () => {
    const ranking = Array.from({ length: 49 }, (_, i) => `svc-${String(i).padStart(2, '0')}`);
    const result = toLeaderboardResult({
      datapack: 'case-a',
      ranking,
      durationSeconds: 0,
      algorithm: 'custom-engine',
    });
    expect(result.algorithm).toBe('custom-engine');
    expect(result.answers).toHaveLength(49);
    expect(result.answers[48]).toEqual({ level: 'service', name: 'svc-48', rank: 49 });
  });

  it('records an engine error as the official algorithm_error status with no answers', () => {
    const result = toLeaderboardResult({
      datapack: 'case-b',
      ranking: ['mysql'],
      durationSeconds: 0.25,
      error: { type: 'TypeError', message: 'boom' },
    });
    expect(result.status).toBe('algorithm_error');
    expect(result.error).toEqual({ type: 'TypeError', message: 'boom' });
    expect(result.answers).toEqual([]);
    expect(validateLeaderboardResult(result).ok).toBe(true);
  });

  it('keeps an empty ranking valid: a case the engine could not score is a miss, not a malformed file', () => {
    const result = toLeaderboardResult({
      datapack: 'case-c',
      ranking: [],
      durationSeconds: 0,
    });
    expect(result.answers).toEqual([]);
    expect(validateLeaderboardResult(result).ok).toBe(true);
  });
});

describe('leaderboardError', () => {
  it('keeps an Error instance name and message and stringifies anything else', () => {
    expect(leaderboardError(new TypeError('bad'))).toEqual({ type: 'TypeError', message: 'bad' });
    expect(leaderboardError('boom')).toEqual({ type: 'Error', message: 'boom' });
  });
});

describe('validateLeaderboardResult', () => {
  it('accepts the valid result with no problems', () => {
    expect(validateLeaderboardResult(validResult())).toEqual({ ok: true, problems: [] });
  });

  it('rejects a result whose answers are not an array, and stops there', () => {
    const broken = { ...validResult(), answers: null } as unknown as LeaderboardResult;
    expect(validateLeaderboardResult(broken)).toEqual({
      ok: false,
      problems: ['answers must be an array'],
    });
  });

  it('names each envelope problem', () => {
    const cases: Array<[string, Partial<LeaderboardResult>]> = [
      ['schema_version must be 1', { schema_version: 2 as 1 }],
      ['datapack must be a non-empty string', { datapack: '' }],
      ['datapack must not contain a path separator', { datapack: 'a/b' }],
      ['datapack must not be a relative path segment', { datapack: '..' }],
      ['algorithm must be a non-empty string', { algorithm: '' }],
      ['duration_seconds must be a finite non-negative number', { duration_seconds: -1 }],
      ['duration_seconds must be a finite non-negative number', { duration_seconds: Number.NaN }],
      ['status must be ok or algorithm_error', { status: 'error' as 'ok' }],
      ['an ok result must carry a null error', { error: { type: 'X', message: 'y' } }],
    ];
    for (const [needle, patch] of cases) {
      const problems = validateLeaderboardResult({ ...validResult(), ...patch }).problems;
      expect(problems, needle).toContain(needle);
    }
  });

  it('requires an error object on algorithm_error and a non-empty message inside it', () => {
    const base = { ...validResult(), status: 'algorithm_error' as const };
    expect(validateLeaderboardResult({ ...base, error: null }).problems).toContain(
      'an algorithm_error result must carry an error',
    );
    expect(
      validateLeaderboardResult({ ...base, error: { type: '', message: '' } }).problems,
    ).toEqual([
      'error.type must be a non-empty string',
      'error.message must be a non-empty string',
    ]);
  });

  it('names each answer problem', () => {
    const bad = (answers: LeaderboardResult['answers']): readonly string[] =>
      validateLeaderboardResult({ ...validResult(), answers }).problems;
    expect(bad([{ level: 'pod' as 'service', name: 'a', rank: 1 }])).toContain(
      'answer 1 level must be service',
    );
    expect(bad([{ level: 'service', name: '', rank: 1 }])).toContain(
      'answer 1 name must be a non-empty string',
    );
    expect(bad([{ level: 'service', name: 'a', rank: 0 }])).toContain(
      'answer 1 rank must be a positive integer',
    );
    expect(bad([{ level: 'service', name: 'a', rank: 1.5 }])).toContain(
      'answer 1 rank must be a positive integer',
    );
    expect(
      bad([
        { level: 'service', name: 'a', rank: 2 },
        { level: 'service', name: 'b', rank: 3 },
      ]),
    ).toContain('answers must be ranked 1..n without gaps, duplicates or reordering');
    expect(bad([{ level: 'service', name: 'a', rank: 1 }]).includes('answer 2')).toBe(false);
    expect(
      bad([
        { level: 'service', name: 'a', rank: 1 },
        { level: 'service', name: 'a', rank: 2 },
      ]),
    ).toContain('answer 2 name duplicates answer 1');
  });

  it('collects every problem rather than stopping at the first', () => {
    const result = { ...validResult(), datapack: '', algorithm: '' };
    expect(validateLeaderboardResult(result).problems).toHaveLength(2);
    expect(validateLeaderboardResult(result).ok).toBe(false);
  });
});

describe('writeLeaderboardResults', () => {
  it('writes one result.json per datapack under the requested directory and returns the count', () => {
    const dir = makeTempDir();
    const a = validResult();
    const b = { ...validResult(), datapack: 'case-two' };
    expect(writeLeaderboardResults(dir, [a, b])).toBe(2);
    const written = JSON.parse(readFileSync(join(dir, a.datapack, 'result.json'), 'utf8'));
    expect(written).toEqual(a);
    expect(existsSync(join(dir, 'case-two', 'result.json'))).toBe(true);
  });

  it('writes nothing and returns zero for an empty batch', () => {
    const dir = makeTempDir();
    expect(writeLeaderboardResults(dir, [])).toBe(0);
  });

  it('refuses a malformed result and writes nothing for it', () => {
    const dir = makeTempDir();
    const bad = { ...validResult(), datapack: 'case-bad', duration_seconds: -5 };
    expect(() => writeLeaderboardResults(dir, [bad])).toThrow(/case-bad/u);
    expect(existsSync(join(dir, 'case-bad'))).toBe(false);
  });

  it('rejects a datapack name that would escape the output directory', () => {
    const dir = makeTempDir();
    const bad = { ...validResult(), datapack: '../escape' };
    expect(() => writeLeaderboardResults(dir, [bad])).toThrow(
      /datapack must not contain a path separator/u,
    );
  });
});

describe('runner and workflow wiring', () => {
  it('exposes --leaderboard-out on the FSE26 CLI, empty by default, refusing a missing value', () => {
    expect(parseFSE26Args([]).leaderboardOut).toBe('');
    expect(parseFSE26Args(['--leaderboard-out', 'lb']).leaderboardOut).toBe('lb');
    expect(() => parseFSE26Args(['--leaderboard-out'])).toThrow();
  });

  it('the runner writes the leaderboard results, and only when the flag is set', () => {
    expect(CLI).toContain("arg === '--leaderboard-out'");
    expect(RUNNER).toContain('writeLeaderboardResults(');
    expect(RUNNER).toContain("if (opts.leaderboardOut !== '')");
  });

  it('the FSE26 workflow passes the flag and uploads the directory as an artifact', () => {
    expect(WORKFLOW).toContain('--leaderboard-out fse26-leaderboard');
    expect(WORKFLOW).toMatch(/Upload results[\s\S]*fse26-leaderboard/u);
  });
});
