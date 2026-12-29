import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  FOLLOW_TRACE_CASE_COUNT,
  FOLLOW_TRACE_LIST_SHA256,
  followTraceReading,
  parseFollowTraceCases,
  sha256Hex,
  verifyFollowTraceList,
  type VerdictRow,
} from '../src/follow-trace-subset.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIST_PATH = resolve(HERE, '..', '..', 'data/rcabench', 'cases_500.txt');

/** Build a 500-line list of distinct ids. */
function listOf(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `case-${String(index).padStart(3, '0')}`);
}

function row(datapack: string, accepted: readonly string[], ranked: readonly string[]): VerdictRow {
  return { datapack, accepted, ranked };
}

describe('follow-trace-subset', () => {
  describe('sha256Hex', () => {
    it('hashes the empty string to the known SHA-256', () => {
      expect(sha256Hex('')).toBe(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
    });
  });

  describe('parseFollowTraceCases', () => {
    it('reads 500 distinct lines, trims them, and tolerates CRLF and a trailing newline', () => {
      const cases = listOf(FOLLOW_TRACE_CASE_COUNT);
      const text = ` ${cases[0]} \r\n${cases.slice(1).join('\r\n')}\n`;
      expect(parseFollowTraceCases(text)).toEqual(cases);
    });

    it('refuses a list that is not 500 cases', () => {
      expect(() => parseFollowTraceCases(listOf(499).join('\n'))).toThrow(/has 499 cases/);
      expect(() => parseFollowTraceCases(listOf(501).join('\n'))).toThrow(/has 501 cases/);
      expect(() => parseFollowTraceCases('')).toThrow(/has 0 cases/);
    });

    it('refuses a repeated case id', () => {
      const cases = listOf(FOLLOW_TRACE_CASE_COUNT);
      cases[499] = cases[0]!;
      expect(() => parseFollowTraceCases(cases.join('\n'))).toThrow(/repeats case-000/);
    });
  });

  describe('verifyFollowTraceList', () => {
    it('reads and verifies the vendored list', () => {
      const text = readFileSync(LIST_PATH, 'utf8');
      expect(sha256Hex(text)).toBe(FOLLOW_TRACE_LIST_SHA256);
      const cases = verifyFollowTraceList(text);
      expect(cases).toHaveLength(FOLLOW_TRACE_CASE_COUNT);
      expect(new Set(cases).size).toBe(FOLLOW_TRACE_CASE_COUNT);
      expect(cases[0]).toBe('ts0-mysql-corrupt-kwx8n5');
      expect(cases[499]).toBe('ts9-ts-order-service-container-kill-bsh6lx');
    });

    it('refuses a list whose bytes differ from the pin', () => {
      const text = readFileSync(LIST_PATH, 'utf8');
      expect(() => verifyFollowTraceList(`${text}\n`)).toThrow(/hashes [0-9a-f]{64}, expected/);
    });
  });

  describe('followTraceReading', () => {
    it('counts each cut over the listed cases only and ignores rows outside the list', () => {
      const rows = [
        row('a', ['truth-a'], ['truth-a', 'x', 'y', 'z', 'w']),
        row('b', ['truth-b'], ['x', 'y', 'z', 'truth-b', 'w']),
        row('c', ['truth-c'], ['x', 'y', 'z', 'w', 'v']),
        row('outside', ['truth-outside'], ['truth-outside']),
      ];
      const reading = followTraceReading(rows, ['a', 'b', 'c']);
      expect(reading).toEqual({ cases: 3, scored: 3, top1: 1, top3: 1, top5: 2, missing: [] });
    });

    it('reports a listed case with no row as missing rather than skipping it silently', () => {
      const rows = [row('a', ['truth-a'], ['truth-a'])];
      const reading = followTraceReading(rows, ['a', 'absent']);
      expect(reading).toEqual({
        cases: 2,
        scored: 1,
        top1: 1,
        top3: 1,
        top5: 1,
        missing: ['absent'],
      });
    });

    it('reports a case with an empty ranking as scored and wrong at every cut', () => {
      const reading = followTraceReading([row('a', ['truth-a'], [])], ['a']);
      expect(reading).toEqual({ cases: 1, scored: 1, top1: 0, top3: 0, top5: 0, missing: [] });
    });
  });
});
