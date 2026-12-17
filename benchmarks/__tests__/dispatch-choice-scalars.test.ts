/**
 * A workflow_dispatch choice whose option is a bare YAML 1.1 boolean word is not the string it reads as.
 *
 * ## The failure that motivated this guard
 *
 * `openrca-llm-ablation.yml` offers `llm_head` choices `off`, `reason`, `full`. The product constant
 * `OPENRCA_LLM_MODES` is `off | reason | full`, and the workflow comment says the deterministic arm is `off`.
 * But YAML 1.1 parses the bare token `off` as boolean `false`, so the dispatch accepted only `false`,
 * `reason`, `full` — and every attempt to dispatch the zero-token control with `llm_head=off` was refused
 * with HTTP 422 "not in the list of allowed values". The arm existed in code, was documented in the file,
 * and could not be selected from the UI or the API. That is the exact "a knob nobody can turn" class this
 * repository guards against elsewhere (`arm-order`, `budget-surface`, `agentic-workflow-wiring`).
 *
 * ## What is asserted
 *
 * 1. every `workflow_dispatch` input of type `choice` has its options parsed as STRING scalars, never as the
 *    YAML booleans `true`/`false`;
 * 2. the specific `openrca-llm-ablation.yml` `llm_head` choice contains the literal string `off`;
 * 3. the product constant and the workflow choice remain in agreement (both declare `off`, `reason`, `full`).
 *
 * Read as TEXT, with a scalar classifier, because the repo deliberately has no YAML dependency
 * (`workflow-scalars.test.ts`). The classifier is a tiny pure function in `src` so the coverage gate sees it.
 *
 * @module __tests__/dispatch-choice-scalars
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  YAML_BOOLEAN_WORDS,
  classifyChoiceOption,
  extractChoiceOptions,
  foldOffenders,
  isWorkflowFile,
  unquotedBooleanOptionsInYaml,
} from '../src/dispatch-choice-scalars.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = resolve(HERE, '../../.github/workflows');

function workflow(name: string): string {
  return readFileSync(join(WORKFLOW_DIR, name), 'utf8');
}

describe('classifyChoiceOption', () => {
  it('classifies bare YAML 1.1 boolean words as booleans', () => {
    for (const word of YAML_BOOLEAN_WORDS) {
      expect(classifyChoiceOption(`- ${word}`)).toBe('boolean');
    }
  });

  it('classifies quoted boolean words as strings', () => {
    expect(classifyChoiceOption('- "off"')).toBe('string');
    expect(classifyChoiceOption("- 'on'")).toBe('string');
  });

  it('classifies ordinary words as strings', () => {
    expect(classifyChoiceOption('- reason')).toBe('string');
    expect(classifyChoiceOption('- full')).toBe('string');
  });
});

describe('extractChoiceOptions', () => {
  it('extracts the options under a choice input and stops at the next key', () => {
    const yaml = [
      '    llm_head:',
      "      description: 'mode'",
      '      type: choice',
      '      options:',
      '        - "off"',
      '        - reason',
      '        - full',
      '    other_input:',
      '      type: string',
    ].join('\n');
    expect(extractChoiceOptions(yaml, 'llm_head')).toEqual(['"off"', 'reason', 'full']);
  });

  it('returns an empty list for an input that is not a choice', () => {
    expect(extractChoiceOptions('    key:\n      type: string\n', 'key')).toEqual([]);
  });

  it('returns empty for an input name that does not exist at all', () => {
    expect(extractChoiceOptions('    key:\n      type: string\n', 'missing')).toEqual([]);
  });

  it('stops at a sibling key that appears before any options block', () => {
    const yaml = [
      '    first:',
      '      type: string',
      '    second:',
      '      type: choice',
      '      options:',
      '        - reason',
    ].join('\n');
    expect(extractChoiceOptions(yaml, 'first')).toEqual([]);
  });
});

describe('unquotedBooleanOptionsInYaml', () => {
  it('finds a bare boolean option and leaves quoted and ordinary ones alone', () => {
    const yaml = [
      'on:',
      '  workflow_dispatch:',
      '    inputs:',
      '      mode:',
      '        type: choice',
      '        options:',
      '          - off',
      '          - "on"',
      '          - reason',
      '',
      '          - no',
      '    next_key:',
      '      type: string',
    ].join('\n');
    expect(unquotedBooleanOptionsInYaml(yaml)).toEqual(['off', 'no']);
  });

  it('returns empty when the options are all strings', () => {
    const yaml = '  options:\n    - "off"\n    - reason\n    - full\n';
    expect(unquotedBooleanOptionsInYaml(yaml)).toEqual([]);
  });
});

describe('isWorkflowFile', () => {
  it('accepts yml and yaml and rejects everything else', () => {
    expect(isWorkflowFile('ci.yml')).toBe(true);
    expect(isWorkflowFile('ci.yaml')).toBe(true);
    expect(isWorkflowFile('README.md')).toBe(false);
  });
});

describe('foldOffenders', () => {
  it('tags each offender with its source file and skips clean files', () => {
    const result = foldOffenders([
      { file: 'broken.yml', yaml: '  options:\n    - off\n    - reason\n' },
      { file: 'clean.yml', yaml: '  options:\n    - "off"\n    - reason\n' },
      { file: 'empty.yml', yaml: '' },
    ]);
    expect(result).toEqual([{ file: 'broken.yml', option: 'off' }]);
  });
});

describe('repository workflows', () => {
  it('has NO unquoted YAML-boolean option in any dispatch choice', () => {
    const files = readdirSync(WORKFLOW_DIR)
      .filter(isWorkflowFile)
      .map((name) => ({ file: name, yaml: readFileSync(join(WORKFLOW_DIR, name), 'utf8') }));
    expect(foldOffenders(files)).toEqual([]);
  });

  it('the openrca llm ablation exposes the literal string off as a choice', () => {
    const yaml = workflow('openrca-llm-ablation.yml');
    const options = extractChoiceOptions(yaml, 'llm_head');
    const values = options.map((token) => token.replace(/^['"]|['"]$/g, ''));
    expect(values).toContain('off');
    expect(values).toContain('reason');
    expect(values).toContain('full');
    // The `off` option must be quoted so YAML 1.1 does not turn it into boolean false.
    const offToken = options.find((token) => token.replace(/^['"]|['"]$/g, '') === 'off');
    expect(classifyChoiceOption(`- ${offToken!}`)).toBe('string');
  });

  it('the workflow choice and the product mode constant agree', () => {
    const yaml = workflow('openrca-llm-ablation.yml');
    const options = extractChoiceOptions(yaml, 'llm_head').map((token) =>
      token.replace(/^['"]|['"]$/g, ''),
    );
    const source = readFileSync(resolve(HERE, '../../benchmarks/src/openrca-llm.ts'), 'utf8');
    const match = source.match(/OPENRCA_LLM_MODES[^=]*=\s*\[([^\]]+)\]/);
    expect(match).not.toBeNull();
    const modes = [...match![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect([...options].sort()).toEqual([...modes].sort());
  });
});
