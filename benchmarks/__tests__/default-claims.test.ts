/**
 * The default a docblock claims, checked against the constant it names.
 *
 * Every switch in this repository documents itself as `Ships at {@link DEFAULT_X} = <literal>`, and until
 * iteration 451 nothing compared the literal with the constant. `DEFAULT_LICENSE_BY_EXCURSION` shipped `true`
 * while its own `readonly licenseByExcursion` docblock said `= false`, and that one word is why a study spent two
 * iterations pricing a rule against a copy of itself: the artifact's `shipped` arm was read as "the record-only
 * rule" because the docblock said the engine was in that configuration.
 *
 * @module benchmarks/__tests__/default-claims
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as tree from '../../packages/tree/src/index.js';
import {
  checkClaim,
  findProblems,
  formatProblems,
  readClaims,
  type Claim,
} from '../src/default-claims.js';

const resolveFrom = (table: Readonly<Record<string, unknown>>) => (name: string) => table[name];

/** A source file holding one docblock, as the parser sees it. */
const fileOf = (sentence: string): string => `/**\n * ${sentence}\n */\nexport const x = 1;\n`;

describe('readClaims', () => {
  it('reads the name and the literal out of a docblock sentence', () => {
    const claims = readClaims(
      'a.ts',
      fileOf('Ships at {@link DEFAULT_X} = 0.25, the enrolled arm.'),
    );
    expect(claims).toEqual([
      {
        file: 'a.ts',
        line: 2,
        name: 'DEFAULT_X',
        literal: '0.25',
        text: 'Ships at {@link DEFAULT_X} = 0.25, the enrolled arm.',
      },
    ]);
  });

  it('strips the emphasis and the quoting a docblock is allowed to carry', () => {
    const bold = readClaims('a.ts', fileOf('Ships at {@link DEFAULT_X} = **off**.'));
    expect(bold[0]?.literal).toBe('off');
    const quoted = readClaims(
      'a.ts',
      fileOf('Ships at {@link DEFAULT_X} = `channel`, the enrolment.'),
    );
    expect(quoted[0]?.literal).toBe('channel');
    const numberBold = readClaims(
      'a.ts',
      fileOf('Ships at {@link DEFAULT_X} = **1**, bit-identical.'),
    );
    expect(numberBold[0]?.literal).toBe('1');
  });

  it('reads every claim in a file, and none from a file that makes none', () => {
    const two = readClaims(
      'a.ts',
      fileOf('Ships at {@link DEFAULT_A} = true.\n * Ships at {@link DEFAULT_B} = 3.'),
    );
    expect(two.map((claim) => claim.name)).toEqual(['DEFAULT_A', 'DEFAULT_B']);
    expect(readClaims('b.ts', 'export const y = 2;\n')).toEqual([]);
  });

  it('ignores a sentence that names a constant and states no value', () => {
    // `{@link DEFAULT_X} = ` with nothing after it is a typo, not a claim: there is no literal to compare, and
    // reading it as `undefined` would fail the build on a sentence that says nothing at all.
    expect(readClaims('a.ts', fileOf('Ships at {@link DEFAULT_X} ='))).toEqual([]);
  });

  it('ignores a name that is not a default constant, because a link to a type has no literal to check', () => {
    const claims = readClaims('a.ts', fileOf('Ships at {@link ContainmentPrior} = 0.'));
    expect(claims).toEqual([]);
  });
});

describe('checkClaim', () => {
  const claim = (literal: string, name = 'DEFAULT_X'): Claim => ({
    file: 'a.ts',
    line: 1,
    name,
    literal,
    text: `{@link ${name}} = ${literal}`,
  });
  const tree = resolveFrom({
    DEFAULT_X: true,
    DEFAULT_N: 0.067890123,
    DEFAULT_ENUM: 'tail',
    DEFAULT_NULL: null,
  });
  /** The disagreement's `actual`, or `null` when the claim holds. */
  const actual = (literal: string, name?: string): string | null =>
    checkClaim(claim(literal, name), tree)?.actual ?? null;

  it('accepts a boolean that matches, and refuses one that does not', () => {
    expect(actual('true')).toBeNull();
    expect(actual('false')).toBe('true');
  });

  it('accepts a decimal the constant rounds to, and refuses one it is not', () => {
    expect(actual('0.0679', 'DEFAULT_N')).toBeNull();
    expect(actual('0.06789', 'DEFAULT_N')).toBeNull();
    // A docblock may round, and may not be wrong: 0.068 is this constant to three places, 0.0678 is not it to
    // four. The distinction is the literal's own precision, which is why it is read off the text.
    expect(actual('0.068', 'DEFAULT_N')).toBeNull();
    expect(actual('0.0678', 'DEFAULT_N')).toBe('0.067890123');
  });

  it('compares an enum by name and null by word', () => {
    expect(actual('tail', 'DEFAULT_ENUM')).toBeNull();
    expect(actual('head', 'DEFAULT_ENUM')).toBe('tail');
    expect(actual('null', 'DEFAULT_NULL')).toBeNull();
    // `null` is the one value whose rendering is not `String(value)`, so a docblock that writes it for a constant
    // that is not null has to be refused on the rendering rather than on the coercion.
    expect(actual('null', 'DEFAULT_X')).toBe('true');
    // And the reverse: a constant that IS null renders as the word, so a docblock claiming `false` for it shows
    // what it actually says rather than `undefined`.
    expect(actual('false', 'DEFAULT_NULL')).toBe('null');
  });

  it('refuses a number claimed as a word, because a switch is not its own docblock', () => {
    expect(actual('true', 'DEFAULT_N')).toBe('0.067890123');
  });

  it('reports a constant that cannot be resolved, rather than passing it', () => {
    // A docblock naming a default the package does not export is a claim a reader cannot check either, and
    // silence would make the whole guard optional by typo.
    expect(actual('true', 'DEFAULT_MISSING')).toBe('unexported');
  });
});

describe('findProblems', () => {
  const tree = resolveFrom({ DEFAULT_X: true });

  it('collects one problem per disagreeing claim and none per agreeing one, across files', () => {
    const problems = findProblems(
      [
        { file: 'a.ts', text: fileOf('Ships at {@link DEFAULT_X} = true.') },
        { file: 'b.ts', text: fileOf('Ships at {@link DEFAULT_X} = false.') },
        { file: 'c.ts', text: 'export const y = 2;\n' },
      ],
      tree,
    );
    expect(problems).toEqual([
      { file: 'b.ts', line: 2, name: 'DEFAULT_X', claimed: 'false', actual: 'true' },
    ]);
  });
});

describe('formatProblems', () => {
  it('says so when every claim agrees with its constant', () => {
    expect(formatProblems([])).toBe('default claims: every docblock agrees with its constant');
  });

  it('names each disagreement on its own line', () => {
    const lines = formatProblems([
      { file: 'a.ts', line: 7, name: 'DEFAULT_X', claimed: 'false', actual: 'true' },
      { file: 'b.ts', line: 9, name: 'DEFAULT_Y', claimed: '0.068', actual: '0.0679' },
    ]).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('  a.ts:7 DEFAULT_X claims false, the constant is true');
  });
});

describe('the repository', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));

  /** Every `.ts` under a directory, recursively, skipping build output. */
  const sources = (dir: string): string[] => {
    const out: string[] = [];
    const walk = (path: string): void => {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (entry.name === 'dist' || entry.name === 'node_modules') continue;
        const child = join(path, entry.name);
        if (entry.isDirectory()) walk(child);
        else if (entry.name.endsWith('.ts')) out.push(child);
      }
    };
    walk(join(root, dir));
    return out.sort();
  };

  it('finds the claims it is supposed to guard, so an empty scan is a failure and not a pass', () => {
    const files = [...sources('packages'), ...sources('benchmarks/src')].map((file) => ({
      file: file.slice(root.length),
      text: readFileSync(file, 'utf8'),
    }));
    const claimed = files.flatMap(({ file, text }) => readClaims(file, text));
    // Thirty-three at the time of writing, and a floor rather than an equality: this number is a population count,
    // not a target, and a docblock added tomorrow must not fail the day it lands.
    expect(claimed.length).toBeGreaterThanOrEqual(33);
    expect(
      claimed.filter((claim) => claim.name === 'DEFAULT_LICENSE_BY_EXCURSION').length,
    ).toBeGreaterThan(0);
  });

  it('agrees with every constant it names', () => {
    const files = [...sources('packages'), ...sources('benchmarks/src')].map((file) => ({
      file: file.slice(root.length),
      text: readFileSync(file, 'utf8'),
    }));
    const constants = tree as unknown as Record<string, unknown>;
    expect(formatProblems(findProblems(files, (name) => constants[name]))).toBe(
      'default claims: every docblock agrees with its constant',
    );
  });
});
