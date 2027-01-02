/**
 * The FSE-072 full-order external reading (580).
 *
 * The 579 artifacts carry the engine's full order per datapack in the official `result.json`
 * schema; this module turns those files plus the five-wide verdict file into the 576 protocol's
 * `ExternalReading` and reads it through G1, G2 and G4. Fixed in
 * `docs-repository:the pre-registration record before the module existed.
 *
 * @module benchmarks/__tests__/external-reading-fse
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildFseReading,
  formatFseReadingReport,
  parseFseReadingArgs,
  parseFullRanking,
  parseResultsHead,
  type FseReadingSources,
} from '../src/external-reading-fse.js';
import { readingDigest } from '../src/external-reading.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'external-reading-fse-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

/** A two-case artifact tree: one hit at rank 1, one accepted service at rank 2. */
function fixture(): { sources: FseReadingSources; dir: string } {
  const dir = makeTempDir();
  const perCasePath = join(dir, 'fse26-per-case.ndjson');
  const rows = [
    {
      datapack: 'ts0-svc-a-cpu-aaa',
      faultType: 'ContainerKill',
      accepted: ['svc-a'],
      ranked: ['svc-a', 'svc-b'],
      truthRank: 1,
      pool: 3,
    },
    {
      datapack: 'ts1-svc-c-delay-bbb',
      faultType: 'NetworkDelay',
      accepted: ['svc-c'],
      ranked: ['svc-b', 'svc-c'],
      truthRank: 2,
      pool: 2,
    },
  ];
  writeFileSync(perCasePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  const resultsPath = join(dir, 'fse26-results.json');
  writeFileSync(
    resultsPath,
    JSON.stringify({ cases: 2, config: { weight: 1, nested: { b: 2, a: 1 } } }),
  );
  const leaderboardDir = join(dir, 'fse26-leaderboard');
  const writeCase = (
    id: string,
    answers: readonly { level: string; name: string; rank: number }[],
  ) => {
    mkdirSync(join(leaderboardDir, id), { recursive: true });
    writeFileSync(join(leaderboardDir, id, 'result.json'), JSON.stringify({ answers }));
  };
  // Answers are written out of rank order on purpose: the order is the ranks, not the array.
  writeCase('ts0-svc-a-cpu-aaa', [
    { level: 'service', name: 'svc-c', rank: 3 },
    { level: 'service', name: 'svc-a', rank: 1 },
    { level: 'service', name: 'svc-b', rank: 2 },
  ]);
  writeCase('ts1-svc-c-delay-bbb', [
    { level: 'service', name: 'svc-c', rank: 2 },
    { level: 'service', name: 'svc-b', rank: 1 },
  ]);
  return {
    dir,
    sources: {
      perCasePath,
      resultsPath,
      leaderboardDir,
      corpusId: 'fse-072',
      corpusDigest: 'a'.repeat(64),
      engineDigest: '95dee7f767b7',
      costYuan: 0,
    },
  };
}

describe('parseResultsHead', () => {
  it('reads cases and config from a well-formed head', () => {
    const head = parseResultsHead(JSON.stringify({ cases: 1422, config: { weight: 1 } }), 'r.json');
    expect(head).toEqual({ cases: 1422, config: { weight: 1 } });
  });

  it('refuses a non-JSON file, naming the source', () => {
    expect(() => parseResultsHead('not json', 'r.json')).toThrow(/r\.json: not JSON/);
  });

  it('refuses a head that is not an object', () => {
    expect(() => parseResultsHead('[1,2]', 'r.json')).toThrow(/r\.json: not an object/);
    expect(() => parseResultsHead('"x"', 'r.json')).toThrow(/r\.json: not an object/);
  });

  it('refuses a non-positive or fractional case count', () => {
    for (const bad of [0, -3, 1.5, '1422', null]) {
      expect(() => parseResultsHead(JSON.stringify({ cases: bad, config: {} }), 'r.json')).toThrow(
        /r\.json: cases must be a positive integer/,
      );
    }
  });

  it('refuses a config that is not an object', () => {
    for (const bad of [[], 'x', null, 4]) {
      expect(() => parseResultsHead(JSON.stringify({ cases: 2, config: bad }), 'r.json')).toThrow(
        /r\.json: config must be an object/,
      );
    }
  });
});

describe('parseFullRanking', () => {
  it('returns the names sorted by rank', () => {
    const text = JSON.stringify({
      answers: [
        { level: 'service', name: 'c', rank: 3 },
        { level: 'service', name: 'a', rank: 1 },
        { level: 'service', name: 'b', rank: 2 },
      ],
    });
    expect(parseFullRanking(text, 'k1')).toEqual(['a', 'b', 'c']);
  });

  it('refuses non-JSON and non-object payloads', () => {
    expect(() => parseFullRanking('{', 'k1')).toThrow(/k1: ranking is not JSON/);
    expect(() => parseFullRanking('[]', 'k1')).toThrow(/k1: ranking is not an object/);
  });

  it('refuses missing, empty or non-array answers', () => {
    expect(() => parseFullRanking('{}', 'k1')).toThrow(/k1: answers must be a non-empty array/);
    expect(() => parseFullRanking('{"answers":[]}', 'k1')).toThrow(/non-empty array/);
    expect(() => parseFullRanking('{"answers":{}}', 'k1')).toThrow(/non-empty array/);
  });

  it('refuses an answer that is not an object', () => {
    expect(() => parseFullRanking('{"answers":["x"]}', 'k1')).toThrow(
      /k1: answer 0 is not an object/,
    );
  });

  it('refuses an answer whose level is not service', () => {
    const text = JSON.stringify({ answers: [{ level: 'pod', name: 'a', rank: 1 }] });
    expect(() => parseFullRanking(text, 'k1')).toThrow(/k1: answer 0 has level "pod"/);
  });

  it('refuses an empty or non-string name', () => {
    for (const name of ['', '   ', 7]) {
      const text = JSON.stringify({ answers: [{ level: 'service', name, rank: 1 }] });
      expect(() => parseFullRanking(text, 'k1')).toThrow(/k1: answer 0 has an empty name/);
    }
  });

  it('refuses an invalid rank', () => {
    for (const rank of [0, -1, 1.5, '1', null]) {
      const text = JSON.stringify({ answers: [{ level: 'service', name: 'a', rank }] });
      expect(() => parseFullRanking(text, 'k1')).toThrow(/k1: answer 0 has invalid rank/);
    }
  });

  it('refuses a duplicate answer name', () => {
    const text = JSON.stringify({
      answers: [
        { level: 'service', name: 'a', rank: 1 },
        { level: 'service', name: 'a', rank: 2 },
      ],
    });
    expect(() => parseFullRanking(text, 'k1')).toThrow(/k1: duplicate answer name "a"/);
  });

  it('refuses a rank gap or duplicate rank', () => {
    const gap = JSON.stringify({
      answers: [
        { level: 'service', name: 'a', rank: 1 },
        { level: 'service', name: 'b', rank: 3 },
      ],
    });
    expect(() => parseFullRanking(gap, 'k1')).toThrow(/k1: ranks must be 1\.\.2 exactly/);
    const duplicate = JSON.stringify({
      answers: [
        { level: 'service', name: 'a', rank: 1 },
        { level: 'service', name: 'b', rank: 1 },
      ],
    });
    expect(() => parseFullRanking(duplicate, 'k1')).toThrow(/ranks must be 1\.\.2 exactly/);
  });
});

describe('buildFseReading', () => {
  it('assembles the reading, scores it through G2 and pins it with a G4 digest', () => {
    const { sources } = fixture();
    const built = buildFseReading(sources);
    expect(built.reading.protocolVersion).toBe(1);
    expect(built.reading.corpusId).toBe('fse-072');
    expect(built.reading.corpusDigest).toBe('a'.repeat(64));
    expect(built.reading.engineDigest).toBe('95dee7f767b7');
    expect(built.reading.expectedCases).toBe(2);
    expect(built.reading.costYuan).toBe(0);
    expect(built.reading.config).toEqual({ weight: 1, nested: { b: 2, a: 1 } });
    expect(built.reading.cases).toEqual([
      {
        caseId: 'ts0-svc-a-cpu-aaa',
        dataset: 'ContainerKill',
        accepted: ['svc-a'],
        ranked: ['svc-a', 'svc-b', 'svc-c'],
      },
      {
        caseId: 'ts1-svc-c-delay-bbb',
        dataset: 'NetworkDelay',
        accepted: ['svc-c'],
        ranked: ['svc-b', 'svc-c'],
      },
    ]);
    // Case 1 rank 1, case 2 rank 2: AC@1 0.5, AC@5 1, Avg@5 (1 + 0.8) / 2.
    expect(built.score.overall).toEqual({ cases: 2, absent: 0, acAt1: 0.5, acAt5: 1, avgAt5: 0.9 });
    expect(built.score.byDataset).toEqual([
      { dataset: 'ContainerKill', cases: 1, absent: 0, acAt1: 1, acAt5: 1, avgAt5: 1 },
      { dataset: 'NetworkDelay', cases: 1, absent: 0, acAt1: 0, acAt5: 1, avgAt5: 0.8 },
    ]);
    expect(built.digest).toBe(readingDigest(built.reading));
    expect(built.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic across two reads', () => {
    const { sources } = fixture();
    expect(buildFseReading(sources).digest).toBe(buildFseReading(sources).digest);
  });

  it('refuses a reading G1 rejects and names the problem', () => {
    const { dir, sources } = fixture();
    writeFileSync(sources.resultsPath, JSON.stringify({ cases: 3, config: {} }));
    expect(() => buildFseReading(sources)).toThrow(
      /invalid external reading: cases length 2 does not equal expectedCases 3/,
    );
    // A missing per-case directory would fail on read; the fixture stays otherwise intact.
    expect(dir.length).toBeGreaterThan(0);
  });
});

describe('formatFseReadingReport', () => {
  it('prints the gates, the overall row, the digest and one row per sorted dataset', () => {
    const report = formatFseReadingReport(buildFseReading(fixture().sources));
    expect(report).toContain('External reading — fse-072 (protocol 1)');
    expect(report).toContain(
      `G1 completeness: ok, 2 cases, corpusDigest ${'a'.repeat(64)}, engineDigest 95dee7f767b7`,
    );
    expect(report).toContain(
      'G2 overall: cases=2 absent=0 AC@1=0.500000 AC@5=1.000000 Avg@5=0.900000',
    );
    expect(report).toContain('G4 digest: ');
    expect(report).toContain('by dataset (2):');
    expect(report).toContain(
      '  ContainerKill cases=1 absent=0 AC@1=1.000000 AC@5=1.000000 Avg@5=1.000000',
    );
    expect(report).toContain(
      '  NetworkDelay cases=1 absent=0 AC@1=0.000000 AC@5=1.000000 Avg@5=0.800000',
    );
    expect(report.endsWith('\n')).toBe(true);
  });
});

describe('parseFseReadingArgs', () => {
  const required = [
    '--per-case',
    'pc.ndjson',
    '--results',
    'r.json',
    '--leaderboard-dir',
    'lb',
    '--corpus-id',
    'fse-072',
    '--corpus-digest',
    'a'.repeat(64),
    '--engine-digest',
    '95dee7f767b7',
  ];

  it('parses the required flags with cost 0 and empty out/compare', () => {
    expect(parseFseReadingArgs(required)).toEqual({
      perCasePath: 'pc.ndjson',
      resultsPath: 'r.json',
      leaderboardDir: 'lb',
      corpusId: 'fse-072',
      corpusDigest: 'a'.repeat(64),
      engineDigest: '95dee7f767b7',
      costYuan: 0,
      out: '',
      compare: '',
    });
  });

  it('parses the optional flags', () => {
    const parsed = parseFseReadingArgs([
      ...required,
      '--cost-yuan',
      '1.5',
      '--out',
      'o.json',
      '--compare',
      'c.json',
    ]);
    expect(parsed.costYuan).toBe(1.5);
    expect(parsed.out).toBe('o.json');
    expect(parsed.compare).toBe('c.json');
  });

  it('refuses a positional argument and an unknown flag', () => {
    expect(() => parseFseReadingArgs([...required, 'stray'])).toThrow(/unknown argument: stray/);
    expect(() => parseFseReadingArgs([...required, '--nope', 'x'])).toThrow(
      /unknown argument: --nope/,
    );
  });

  it('refuses a flag left without a value', () => {
    expect(() => parseFseReadingArgs(['--per-case'])).toThrow(/--per-case requires a value/);
  });

  it('refuses each missing required flag by name', () => {
    for (const [flag] of [
      ['--per-case'],
      ['--results'],
      ['--leaderboard-dir'],
      ['--corpus-id'],
      ['--corpus-digest'],
      ['--engine-digest'],
    ] as const) {
      const index = required.indexOf(flag);
      const without = [...required.slice(0, index), ...required.slice(index + 2)];
      expect(() => parseFseReadingArgs(without)).toThrow(
        new RegExp(`missing required flag ${flag}`),
      );
    }
    expect(() =>
      parseFseReadingArgs([...required.slice(0, 1), '   ', ...required.slice(2)]),
    ).toThrow(/missing required flag --per-case/);
  });

  it('refuses a negative, non-numeric or blank cost', () => {
    for (const bad of ['-1', 'abc', '', '  ']) {
      expect(() => parseFseReadingArgs([...required, '--cost-yuan', bad])).toThrow(
        /--cost-yuan must be a finite non-negative number/,
      );
    }
  });
});
