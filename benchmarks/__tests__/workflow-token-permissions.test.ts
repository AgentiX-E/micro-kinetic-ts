/**
 * Every job's token is limited, and the limit is written down where a reviewer can read it.
 *
 * ## The alert this file answers, and the class behind it
 *
 * Code scanning, alert 16: `actions/missing-workflow-permissions`, medium, on
 * `probe-embedding-quota.yml`. Twenty-two of this repository's twenty-three workflows already state
 * a least-privilege block, so the alert is not a policy the project disagrees with — it is one
 * omission in a convention that had a year of precedent and **no test**.
 *
 * The omission is worth a file because the block is not decoration. A job with no stated scopes
 * inherits the repository's default, and the default is a *repository setting*: mutable, invisible
 * in a diff, and different between a repository created in 2019 and one created today.
 * `probe-embedding-quota` reads one secret into a header and makes one outbound HTTPS call. It needs
 * no repository scope at all. Under an inherited default it would hold `contents: write` on every
 * branch for the lifetime of a five-minute job whose purpose is to print a provider's error body —
 * and nothing in the file would say so, because nothing in the file said anything.
 *
 * The plugin was fixed in the same commit. What this file adds is the part that survives: a new
 * workflow cannot omit the block, and a job cannot quietly fall back to the default while its
 * neighbours are narrow.
 *
 * ## What is asserted, and the one thing that is asserted for a different reason
 *
 * 1. **every job is limited** — by the workflow-level block or by a block of its own. This is the
 *    security property, and it is what the scanner is actually checking;
 * 2. **every declaration names `contents`** — *not* a security property. Naming any scope already
 *    sets the unnamed ones to `none`, so `permissions: { issues: read }` denies contents twice over.
 *    It is asserted because the scope that decides whether a run can push should be readable in the
 *    diff rather than inferred from a default that lives in a settings page, and because 22 of 23
 *    files already do it: a convention with one exception is a convention that will erode;
 * 3. **no `write-all` / `read-all`** — a shortcut no reviewer can audit scope by scope;
 * 4. **the probe is read-only** — the specific sentence for the file the alert named, so the record
 *    holds the intent and not only the syntax.
 *
 * ## Why the parser is a module with its own tests
 *
 * A guard whose parser is wrong reports green and means nothing. `workflow-permissions.ts` therefore
 * lives in `src` where the coverage gate applies, and the cases below run it on **hand-written YAML**
 * as well as on the repository: a job-level block must count as coverage, a `permissions:` nested
 * inside `steps:` must not, a comment between the key and its first scope must not end the block.
 *
 * @module benchmarks/__tests__/workflow-token-permissions
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  formatVerdict,
  jobDeclarations,
  jobsWithoutPermissions,
  permissionDeclarations,
  workflowVerdict,
} from '../src/workflow-permissions.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = resolve(HERE, '../../.github/workflows');

interface Workflow {
  readonly name: string;
  readonly source: string;
}

const workflows: readonly Workflow[] = readdirSync(WORKFLOW_DIR)
  .filter((entry) => entry.endsWith('.yml') || entry.endsWith('.yaml'))
  .sort()
  .map((entry) => ({ name: entry, source: readFileSync(join(WORKFLOW_DIR, entry), 'utf8') }));

describe('the workflow token guard, on the repository', () => {
  it('reads a real set of workflows', () => {
    // A guard over an empty directory is green forever; this pins the population it is green about.
    expect(workflows.length).toBeGreaterThanOrEqual(20);
  });

  it('gives every job a stated token scope', () => {
    const unstated = workflows
      .map((workflow) => workflowVerdict(workflow.name, workflow.source))
      .filter((verdict) => !verdict.limited)
      .map(formatVerdict);
    expect(unstated).toEqual([]);
  });

  it('names contents in every permissions declaration', () => {
    const silent = workflows
      .map((workflow) => workflowVerdict(workflow.name, workflow.source))
      .filter((verdict) => !verdict.namesContents)
      .map(formatVerdict);
    expect(silent).toEqual([]);
  });

  it('never uses the write-all or read-all shortcuts', () => {
    const shortcuts = workflows
      .map((workflow) => workflowVerdict(workflow.name, workflow.source))
      .filter((verdict) => verdict.shortcuts.length > 0)
      .map(formatVerdict);
    expect(shortcuts).toEqual([]);
  });

  it('keeps the embedding probe read-only, because it only reads a secret and calls out', () => {
    const probe = workflows.find((workflow) => workflow.name === 'probe-embedding-quota.yml');
    expect(probe).toBeDefined();
    const declarations = permissionDeclarations(probe!.source);
    expect(declarations).toHaveLength(1);
    expect(declarations[0]!.indent).toBe(0);
    expect(declarations[0]!.keys).toEqual(['contents']);
    expect(probe!.source).toContain('contents: read');
  });
});

describe('the parser, on YAML written to break it', () => {
  it('reads a workflow-level block scopes in file order', () => {
    const source = [
      'permissions:',
      '  contents: read',
      '  issues: write',
      '',
      'jobs:',
      '  a:',
      '    runs-on: x',
    ].join('\n');
    const declarations = permissionDeclarations(source);
    expect(declarations).toEqual([{ indent: 0, keys: ['contents', 'issues'], scalar: null }]);
    expect(jobsWithoutPermissions(source)).toEqual([]);
  });

  it('keeps a comment between the key and its first scope inside the block', () => {
    const source = [
      'permissions:',
      '  # the only scope this job needs',
      '  contents: read',
      'jobs: {}',
    ].join('\n');
    expect(permissionDeclarations(source)[0]!.keys).toEqual(['contents']);
  });

  it('reads a scalar declaration as a scalar and names it', () => {
    const source = ['permissions: write-all', 'jobs:', '  a:', '    runs-on: x'].join('\n');
    const declarations = permissionDeclarations(source);
    expect(declarations).toEqual([{ indent: 0, keys: [], scalar: 'write-all' }]);
    expect(workflowVerdict('w.yml', source).shortcuts).toEqual(['write-all']);
    expect(formatVerdict(workflowVerdict('w.yml', source))).toBe('w.yml: uses write-all');
  });

  it('drops a trailing comment from a scalar rather than reading it as part of the value', () => {
    const source = ['permissions: read-all # temporary', 'jobs: {}'].join('\n');
    expect(permissionDeclarations(source)[0]!.scalar).toBe('read-all');
  });

  it('accepts a job-level block as the whole policy for that job', () => {
    // The case that made the first version of this guard wrong: release.yml states its scopes per
    // job, which GitHub treats as the complete policy for that job, not as a narrowing.
    const source = [
      'jobs:',
      '  publish:',
      '    runs-on: x',
      '    permissions:',
      '      contents: write',
      '    steps: []',
    ].join('\n');
    expect(jobDeclarations(source)).toEqual([{ id: 'publish', declaresPermissions: true }]);
    expect(jobsWithoutPermissions(source)).toEqual([]);
  });

  it('refuses a job whose only permissions key is nested inside its steps', () => {
    const source = [
      'jobs:',
      '  publish:',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          permissions: read',
    ].join('\n');
    expect(jobDeclarations(source)).toEqual([{ id: 'publish', declaresPermissions: false }]);
    expect(jobsWithoutPermissions(source)).toEqual(['publish']);
    expect(formatVerdict(workflowVerdict('w.yml', source))).toBe(
      'w.yml: unstated token scope on publish',
    );
  });

  it('stops the jobs mapping at the next column-zero key', () => {
    const source = ['jobs:', '  a:', '    steps: []', 'concurrency:', '  group: x'].join('\n');
    expect(jobDeclarations(source).map((job) => job.id)).toEqual(['a']);
  });

  it('reports a workflow with no jobs at all as limited, because there is nothing to inherit', () => {
    expect(jobsWithoutPermissions('on: workflow_dispatch')).toEqual([]);
    expect(jobDeclarations('on: workflow_dispatch')).toEqual([]);
  });

  it('treats an expression scope as unstated, because no reviewer can read it', () => {
    const source = ['permissions: ${{ inputs.scopes }}', 'jobs:', '  a:', '    runs-on: x'].join(
      '\n',
    );
    // A workflow-level declaration exists, so the jobs are covered by *something* — but the
    // declaration names no scope, which the second assertion refuses.
    expect(jobsWithoutPermissions(source)).toEqual([]);
    expect(workflowVerdict('w.yml', source).namesContents).toBe(false);
    expect(formatVerdict(workflowVerdict('w.yml', source))).toBe(
      'w.yml: a permissions block does not name contents',
    );
  });

  it('formats a green verdict as limited', () => {
    const source = ['permissions:', '  contents: read', 'jobs:', '  a:', '    runs-on: x'].join(
      '\n',
    );
    expect(formatVerdict(workflowVerdict('w.yml', source))).toBe('w.yml: limited');
  });
});
