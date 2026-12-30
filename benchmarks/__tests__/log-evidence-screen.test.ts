import { describe, expect, it } from 'vitest';

import type { CandidateFingerprint } from '../../src/ai/agent/index.js';

import type { ReadbackCase } from '../src/claim-verifier-readback.js';
import {
  conjunctionRow,
  literalHolds,
  LOG_MECHANISM_KEYWORDS,
  LOG_WINDOW_MS,
  logLiteralGrid,
  logLiteralLabel,
  LOGS_MARKER,
  logScreen,
  parseLogsText,
  prepareLogCases,
  singleRow,
  summariseCaseLogs,
  type LogEntry,
  type LogFeatures,
  type LogLiteral,
  type PreparedLogCase,
} from '../src/log-evidence-screen.js';

function feat(partial: Partial<LogFeatures> = {}): LogFeatures {
  return {
    hasLogs: true,
    nPre: 10,
    nPost: 10,
    errPre: 0,
    errPost: 0,
    warnPre: 0,
    warnPost: 0,
    firstPost: 0,
    firstErr: null,
    firstWarn: null,
    keywordPost: 0,
    ...partial,
  };
}

function line(timestamp: number, service: string, level = 'INFO', message = 'steady'): LogEntry {
  return { timestamp, service, level, message };
}

function candidate(service: string, rank: number): CandidateFingerprint {
  return { service, rank, score: 1 - rank / 10, channels: [] };
}

function readbackCase(
  datapack: string,
  accepted: readonly string[],
  services: readonly string[],
): ReadbackCase {
  return {
    datapack,
    faultType: 'NetworkDelay',
    accepted,
    ranked: [...services],
    candidates: services.map((service, rank) => candidate(service, rank)),
  };
}

describe('parseLogsText', () => {
  it('parses the logs array from a complete case record', () => {
    const text = `{"datapack":"d","logs":[{"timestamp":10,"service":"a","level":"ERROR","message":"x"}]}`;
    expect(parseLogsText(text)).toEqual([
      { timestamp: 10, service: 'a', level: 'ERROR', message: 'x' },
    ]);
  });

  it('refuses a record without the logs key', () => {
    expect(() => parseLogsText('{"datapack":"d"}')).toThrow(/logs key not found/);
  });

  it('refuses a logs value that is not an array', () => {
    expect(() => parseLogsText('{"logs":{"a":1}}')).toThrow(/logs value is not an array/);
    expect(() => parseLogsText('{"logs":[1,2')).toThrow(/logs value is not an array/);
  });

  it('refuses malformed JSON inside the logs value', () => {
    expect(() => parseLogsText('{"logs":[{"timestamp":}]}')).toThrow(/invalid JSON/);
  });

  it('refuses a JSON array whose element is not an object', () => {
    expect(() => parseLogsText('{"logs":[1]}')).toThrow(/logs\[0\]: must be an object/);
  });

  it('refuses entries with each invalid field', () => {
    const wrap = (entry: string): string => `{"logs":[${entry}]}`;
    expect(() => parseLogsText(wrap('null'))).toThrow(/must be an object/);
    expect(() => parseLogsText(wrap('[]'))).toThrow(/must be an object/);
    expect(() => parseLogsText(wrap('{"service":"a","level":"INFO","message":"m"}'))).toThrow(
      /timestamp: must be a finite number/,
    );
    expect(() =>
      parseLogsText(wrap('{"timestamp":"10","service":"a","level":"INFO","message":"m"}')),
    ).toThrow(/timestamp: must be a finite number/);
    expect(() =>
      parseLogsText(wrap('{"timestamp":10,"service":1,"level":"INFO","message":"m"}')),
    ).toThrow(/service: must be a non-empty string/);
    expect(() =>
      parseLogsText(wrap('{"timestamp":10,"service":"","level":"INFO","message":"m"}')),
    ).toThrow(/service: must be a non-empty string/);
    expect(() =>
      parseLogsText(wrap('{"timestamp":10,"service":"a","level":2,"message":"m"}')),
    ).toThrow(/level: must be a non-empty string/);
    expect(() =>
      parseLogsText(wrap('{"timestamp":10,"service":"a","level":"","message":"m"}')),
    ).toThrow(/level: must be a non-empty string/);
    expect(() =>
      parseLogsText(wrap('{"timestamp":10,"service":"a","level":"INFO","message":7}')),
    ).toThrow(/message: must be a string/);
  });

  it('exposes the pre-registered constants', () => {
    expect(LOGS_MARKER).toBe('"logs":');
    expect(LOG_WINDOW_MS).toBe(60_000);
    expect(LOG_MECHANISM_KEYWORDS).toContain('refused');
  });
});

describe('summariseCaseLogs', () => {
  const inject = 100_000;
  const entries: readonly LogEntry[] = [
    line(39_999, 'a', 'ERROR', 'too early'),
    line(40_000, 'a', 'ERROR', 'connection refused'),
    line(99_999, 'a', 'WARN', 'warn pre'),
    line(100_000, 'a', 'ERROR', 'Connection refused'),
    line(100_500, 'a', 'WARN', 'TIMEOUT in call'),
    line(101_000, 'a', 'ERROR', 'plain failure'),
    line(102_000, 'a', 'INFO', 'error keyword but info'),
    line(160_000, 'a', 'INFO', 'at the edge'),
    line(160_001, 'a', 'ERROR', 'too late'),
    line(50_000, 'b', 'INFO', 'steady'),
    line(105_000, 'b', 'INFO', 'later first'),
    line(100_000, 'b', 'FATAL', 'fatal at injection'),
    line(120_000, 'unknown', 'ERROR', 'not a candidate'),
  ];

  it('summarises only the requested services over the symmetric windows', () => {
    const result = summariseCaseLogs(entries, ['a', 'b', 'c'], inject);
    expect(result.get('a')).toEqual({
      hasLogs: true,
      nPre: 2,
      nPost: 5,
      errPre: 1,
      errPost: 2,
      warnPre: 1,
      warnPost: 1,
      firstPost: 0,
      firstErr: 0,
      firstWarn: 500,
      keywordPost: 3,
    });
    expect(result.get('b')).toEqual({
      hasLogs: true,
      nPre: 1,
      nPost: 2,
      errPre: 0,
      errPost: 1,
      warnPre: 0,
      warnPost: 0,
      firstPost: 0,
      firstErr: 0,
      firstWarn: null,
      keywordPost: 0,
    });
    expect(result.get('c')).toEqual(feat({ hasLogs: false, nPre: 0, nPost: 0, firstPost: null }));
  });

  it('keeps the earliest post, error and warning times across unordered entries', () => {
    const unordered: readonly LogEntry[] = [
      line(110_000, 'a', 'WARN', 'later warn'),
      line(101_000, 'a', 'SEVERE', 'later error'),
      line(105_000, 'a', 'INFO', 'later any'),
      line(100_400, 'a', 'WARN', 'earlier warn'),
      line(100_200, 'a', 'FATAL', 'earlier error'),
      line(103_000, 'a', 'WARN', 'later after the first'),
    ];
    const result = summariseCaseLogs(unordered, ['a'], inject);
    expect(result.get('a')?.firstPost).toBe(200);
    expect(result.get('a')?.firstErr).toBe(200);
    expect(result.get('a')?.firstWarn).toBe(400);
  });
});

describe('prepareLogCases', () => {
  it('pairs every candidate with its features and carries the accepted set', () => {
    const one = readbackCase('d1', ['h'], ['h', 'x']);
    const features = new Map<string, LogFeatures>([
      ['h', feat({ errPost: 1 })],
      ['x', feat({ errPost: 0 })],
    ]);
    const prepared = prepareLogCases([one], new Map([['d1', features]]));
    expect(prepared).toHaveLength(1);
    const row = prepared[0] as PreparedLogCase;
    expect(row.datapack).toBe('d1');
    expect(row.head.service).toBe('h');
    expect(row.headAccepted).toBe(true);
    expect(row.headFeatures.errPost).toBe(1);
    expect(row.alternatives.map((alt) => alt.candidate.service)).toEqual(['x']);
    expect(row.alternatives[0]?.features.errPost).toBe(0);
  });

  it('refuses a case with no feature map', () => {
    expect(() => prepareLogCases([readbackCase('d1', [], ['h', 'x'])], new Map())).toThrow(
      /missing log features for d1/,
    );
  });

  it('refuses a head with no features', () => {
    const features = new Map<string, LogFeatures>([['x', feat()]]);
    expect(() =>
      prepareLogCases([readbackCase('d1', [], ['h', 'x'])], new Map([['d1', features]])),
    ).toThrow(/missing features for head h/);
  });

  it('refuses an alternative with no features', () => {
    const features = new Map<string, LogFeatures>([['h', feat()]]);
    expect(() =>
      prepareLogCases([readbackCase('d1', [], ['h', 'x'])], new Map([['d1', features]])),
    ).toThrow(/missing features for candidate x/);
  });
});

describe('the literal grid and its labels', () => {
  it('holds the pre-registered 19 literals in the pre-registered labels', () => {
    const grid = logLiteralGrid();
    expect(grid).toHaveLength(19);
    expect(grid.map((literal) => logLiteralLabel(literal))).toEqual([
      'error-present',
      'error-absent',
      'error-more',
      'error-2x-head',
      'error-earlier',
      'error-earlier-250',
      'error-earlier-1000',
      'warn-more',
      'warn-earlier',
      'first-log-earlier',
      'post-lower',
      'post-more',
      'pre-lower',
      'rate-drop-2',
      'rate-rise-2',
      'keyword-present',
      'keyword-more',
      'silent-post',
      'absent',
    ]);
  });
});

describe('literalHolds', () => {
  const h = feat({
    nPre: 10,
    nPost: 10,
    errPost: 2,
    warnPost: 2,
    firstPost: 500,
    firstErr: 600,
    firstWarn: 700,
    keywordPost: 2,
  });

  const cases: readonly [LogLiteral, LogFeatures, boolean][] = [
    [{ kind: 'error-present' }, feat({ errPost: 1 }), true],
    [{ kind: 'error-present' }, feat({ errPost: 0 }), false],
    [{ kind: 'error-absent' }, feat({ errPost: 0 }), true],
    [{ kind: 'error-absent' }, feat({ errPost: 1 }), false],
    [{ kind: 'error-more' }, feat({ errPost: 3 }), true],
    [{ kind: 'error-more' }, feat({ errPost: 2 }), false],
    [{ kind: 'error-2x-head' }, feat({ errPost: 4 }), true],
    [{ kind: 'error-2x-head' }, feat({ errPost: 0 }), false],
    [{ kind: 'error-2x-head' }, feat({ errPost: 3 }), false],
    [{ kind: 'error-earlier' }, feat({ firstErr: 599 }), true],
    [{ kind: 'error-earlier' }, feat({ firstErr: 600 }), false],
    [{ kind: 'error-earlier' }, feat({ firstErr: null }), false],
    [{ kind: 'error-earlier' }, feat(), false],
    [{ kind: 'error-earlier-by', delta: 250 }, feat({ firstErr: 350 }), true],
    [{ kind: 'error-earlier-by', delta: 250 }, feat({ firstErr: 351 }), false],
    [{ kind: 'error-earlier-by', delta: 250 }, feat({ firstErr: null }), false],
    [{ kind: 'error-earlier-by', delta: 1000 }, feat({ firstErr: 0 }), false],
    [{ kind: 'warn-more' }, feat({ warnPost: 3 }), true],
    [{ kind: 'warn-more' }, feat({ warnPost: 2 }), false],
    [{ kind: 'warn-earlier' }, feat({ firstWarn: 699 }), true],
    [{ kind: 'warn-earlier' }, feat({ firstWarn: 700 }), false],
    [{ kind: 'warn-earlier' }, feat({ firstWarn: null }), false],
    [{ kind: 'first-log-earlier' }, feat({ firstPost: 499 }), true],
    [{ kind: 'first-log-earlier' }, feat({ firstPost: 500 }), false],
    [{ kind: 'first-log-earlier' }, feat({ firstPost: null }), false],
    [{ kind: 'post-lower' }, feat({ nPost: 9 }), true],
    [{ kind: 'post-lower' }, feat({ nPost: 10 }), false],
    [{ kind: 'post-more' }, feat({ nPost: 11 }), true],
    [{ kind: 'post-more' }, feat({ nPost: 10 }), false],
    [{ kind: 'pre-lower' }, feat({ nPre: 9 }), true],
    [{ kind: 'pre-lower' }, feat({ nPre: 10 }), false],
    // rate = (nPost + 1) / (nPre + 1): head 11/11 = 1.
    [{ kind: 'rate-drop-2' }, feat({ nPre: 10, nPost: 0 }), true],
    [{ kind: 'rate-drop-2' }, feat({ nPre: 10, nPost: 10 }), false],
    [{ kind: 'rate-rise-2' }, feat({ nPre: 0, nPost: 21 }), true],
    [{ kind: 'rate-rise-2' }, feat({ nPre: 10, nPost: 10 }), false],
    [{ kind: 'keyword-present' }, feat({ keywordPost: 1 }), true],
    [{ kind: 'keyword-present' }, feat({ keywordPost: 0 }), false],
    [{ kind: 'keyword-more' }, feat({ keywordPost: 3 }), true],
    [{ kind: 'keyword-more' }, feat({ keywordPost: 2 }), false],
    [{ kind: 'silent-post' }, feat({ nPost: 0 }), true],
    [{ kind: 'silent-post' }, feat({ nPost: 1 }), false],
    [{ kind: 'absent' }, feat({ hasLogs: false }), true],
    [{ kind: 'absent' }, feat({ hasLogs: true }), false],
  ];

  it('evaluates every literal on the switch in both directions', () => {
    for (const [spec, x, expected] of cases) {
      expect(literalHolds(spec, h, x), logLiteralLabel(spec)).toBe(expected);
    }
  });

  it('returns false when the head is the side that misses an onset', () => {
    const headWithout = feat({ firstErr: null, firstWarn: null, firstPost: null });
    expect(literalHolds({ kind: 'error-earlier' }, headWithout, feat({ firstErr: 1 }))).toBe(false);
    expect(literalHolds({ kind: 'warn-earlier' }, headWithout, feat({ firstWarn: 1 }))).toBe(false);
    expect(literalHolds({ kind: 'first-log-earlier' }, headWithout, feat({ firstPost: 1 }))).toBe(
      false,
    );
  });
});

describe('row arithmetic and the screen', () => {
  function prepared(): readonly PreparedLogCase[] {
    const mk = (
      datapack: string,
      head: string,
      headFeatures: LogFeatures,
      headAccepted: boolean,
      alternatives: readonly (readonly [string, LogFeatures, boolean])[],
    ): PreparedLogCase => ({
      datapack,
      head: candidate(head, 0),
      headFeatures,
      headAccepted,
      accepted: new Set([
        headAccepted ? head : 'truth',
        ...alternatives.filter((a) => a[2]).map((a) => a[0]),
      ]),
      alternatives: alternatives.map(([service, features]) => ({
        candidate: candidate(service, 1),
        features,
      })),
    });
    return [
      mk('c1', 'h1', feat({ errPost: 5, keywordPost: 4 }), true, [
        ['a1', feat({ errPost: 0, keywordPost: 0 }), false],
      ]),
      mk('c2', 'h2', feat({ errPost: 0, keywordPost: 0 }), false, [
        ['b1', feat({ errPost: 1, keywordPost: 1 }), true],
        ['b2', feat({ errPost: 3, keywordPost: 2 }), false],
      ]),
      mk('c3', 'h3', feat({ errPost: 2, keywordPost: 1 }), true, [
        ['c1', feat({ errPost: 3, keywordPost: 2 }), false],
      ]),
    ];
  }

  it('counts admissions, ceilings, repairs and breaks as the switch definition states', () => {
    const row = singleRow(prepared(), { kind: 'error-present' });
    expect(row.label).toBe('error-present');
    expect(row.admitted).toBe(2);
    expect(row.admittedHits).toBe(1);
    expect(row.admittedMisses).toBe(1);
    expect(row.ceiling).toBe(1);
    expect(row.repairs).toBe(1);
    expect(row.breaks).toBe(1);
    expect(row.breakEvenPrecision).toBe(0.5);
    expect(row.ceilingPrecision).toBe(0.5);
    expect(row.ceilingNet).toBe(0);
  });

  it('reports null precisions for a literal that admits nothing', () => {
    const row = singleRow(prepared(), { kind: 'absent' });
    expect(row.admitted).toBe(0);
    expect(row.breakEvenPrecision).toBeNull();
    expect(row.ceilingPrecision).toBeNull();
    expect(row.ceilingNet).toBe(0);
  });

  it('evaluates a conjunction on both literals', () => {
    const row = conjunctionRow(prepared(), { kind: 'error-present' }, { kind: 'keyword-present' });
    expect(row.label).toBe('error-present && keyword-present');
    expect(row.first).toBe('error-present && keyword-present');
    expect(row.second).toBe('error-present && keyword-present');
    expect(row.admitted).toBe(2);
    expect(row.repairs).toBe(1);
    expect(row.breaks).toBe(1);
  });

  it('screens a small grid with every unordered pair', () => {
    const literals: readonly LogLiteral[] = [
      { kind: 'error-present' },
      { kind: 'keyword-present' },
      { kind: 'absent' },
    ];
    const rows = logScreen(prepared(), literals);
    expect(rows.map((row) => row.label)).toEqual([
      'error-present && keyword-present',
      'error-present && absent',
      'keyword-present && absent',
    ]);
  });

  it('screens the default grid to 171 conjunctions', () => {
    const rows = logScreen(prepared());
    expect(rows).toHaveLength(171);
    expect(new Set(rows.map((row) => row.label)).size).toBe(171);
  });
});
