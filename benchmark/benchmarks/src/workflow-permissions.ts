/**
 * The token-scope guard: which workflows limit the GITHUB_TOKEN, and which of them leave a job to
 * inherit whatever the repository's default happens to be.
 *
 * ## Why this is an instrument and not a linter flag
 *
 * Code-scanning answered this question once, for one file, on one commit. The property it was
 * checking is a property of the *text of the repository* and has to hold for every workflow that
 * will ever be added — including the twenty-fourth, which nobody has written yet. A scanner reports
 * on what exists; a guard refuses what is about to exist. Both are worth having, and they are not
 * the same instrument.
 *
 * ## What GitHub actually guarantees, stated precisely, because the rule depends on it
 *
 * - A **workflow-level** `permissions:` block sets the default for every job in the file.
 * - A **job-level** block *replaces* the workflow default for that job; scopes it does not name are
 *   `none`. So a job-level block is not a narrowing of a workflow default — it is the whole policy
 *   for that job, and it is therefore sufficient on its own.
 * - Naming *any* scope sets every unnamed scope to `none`. This is why "does the block name
 *   `contents`" is **not** a security property: `permissions: { issues: read }` already denies
 *   contents. The check exists for a different reason, spelled out at
 *   {@link PERMISSION_SCOPES_WORTH_NAMING}.
 *
 * ## The parse, and its two deliberate limits
 *
 * The parse is line-oriented and reads indentation, because that is the whole of YAML's structure
 * for this question: a `permissions:` key at column zero is the workflow default, and one indented
 * under a job id is that job's policy. Two limits are deliberate.
 *
 * 1. **No YAML library.** A real parse would make this guard fail on constructs that have nothing to
 *    do with permissions — an anchor, a multi-document file, a scalar that needs quoting. A guard
 *    that goes red for the wrong reason gets deleted.
 * 2. **No expansion.** `permissions: ${{ ... }}` cannot be evaluated statically. It is reported as
 *    a declaration with no keys, which the caller treats as "not stated", because a scope chosen by
 *    an expression is a scope no reviewer can read.
 *
 * @module benchmarks/src/workflow-permissions
 */

/** One `permissions:` declaration, wherever it sits in the file. */
export interface PermissionDeclaration {
  /** Column of the `permissions` key. `0` is the workflow default; deeper is a job's own policy. */
  readonly indent: number;
  /** Scope names in the block below the key, in file order. Empty for a scalar or an empty block. */
  readonly keys: readonly string[];
  /** The value written on the key's own line — `write-all`, an expression — or `null` for a block. */
  readonly scalar: string | null;
}

/** One job id, and whether the job states its own token scopes. */
export interface JobDeclaration {
  readonly id: string;
  /** Whether a `permissions:` key sits directly under this job id (four spaces deeper). */
  readonly declaresPermissions: boolean;
}

/**
 * The scope whose absence from a block makes a policy unreadable at a glance.
 *
 * `contents` is the scope that decides whether a run can push to the repository, and it is the one
 * every other workflow in this repository names — 22 of 23 at the time of writing. Naming it
 * `none`/`read` explicitly turns "this job cannot write" from an inference about GitHub's defaults
 * into a sentence in the diff. That matters because the defaults are a **repository setting**: a
 * repository whose default was once loosened keeps that default across workflow edits, so the same
 * file is read-only under one setting and read-write under another, and nothing in the file says
 * which.
 */
export const PERMISSION_SCOPES_WORTH_NAMING = 'contents' as const;

/** Indentation width of a line, or `-1` for a blank one. */
function indentOf(line: string): number {
  if (line.trim() === '') return -1;
  return line.length - line.trimStart().length;
}

/** Strip a trailing YAML comment that is not inside quotes, then trim. */
function valueOf(line: string): string {
  const hash = line.indexOf('#');
  return (hash === -1 ? line : line.slice(0, hash)).trim();
}

/** Every `permissions:` declaration in the file, in order. */
export function permissionDeclarations(source: string): readonly PermissionDeclaration[] {
  const lines = source.split('\n');
  const out: PermissionDeclaration[] = [];
  for (const [index, line] of lines.entries()) {
    const match = /^(\s*)permissions\s*:\s*(.*)$/.exec(line);
    if (match === null) continue;
    const indent = match[1]!.length;
    const scalar = valueOf(match[2]!);
    if (scalar !== '') {
      out.push({ indent, keys: [], scalar });
      continue;
    }
    const keys: string[] = [];
    for (const follower of lines.slice(index + 1)) {
      const indentation = indentOf(follower);
      if (indentation === -1) continue; // blank or comment-only
      if (indentation <= indent) break;
      const key = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*:/.exec(follower);
      if (key !== null) keys.push(key[1]!);
    }
    out.push({ indent, keys, scalar: null });
  }
  return out;
}

/** Every job declared under the top-level `jobs:` key, in file order. */
export function jobDeclarations(source: string): readonly JobDeclaration[] {
  const lines = source.split('\n');
  const jobsAt = lines.findIndex((line) => /^jobs\s*:/.test(line));
  if (jobsAt === -1) return [];

  const out: JobDeclaration[] = [];
  let current: { id: string; start: number } | null = null;
  const close = (end: number): void => {
    if (current === null) return;
    const body = lines.slice(current.start + 1, end);
    const declaresPermissions = body.some((line) => /^ {4}permissions\s*:/.test(line));
    out.push({ id: current.id, declaresPermissions });
    current = null;
  };

  for (const [index, line] of lines.entries()) {
    if (index <= jobsAt) continue;
    const job = /^ {2}([A-Za-z0-9_-]+)\s*:\s*(?:#.*)?$/.exec(line);
    if (job !== null) {
      close(index);
      current = { id: job[1]!, start: index };
      continue;
    }
    if (indentOf(line) === 0) close(index); // end of the jobs mapping
  }
  close(lines.length);
  return out;
}

/**
 * Jobs whose token scopes are not stated anywhere: no workflow-level block, and no block of their
 * own. An empty list is the only acceptable answer.
 */
export function jobsWithoutPermissions(source: string): readonly string[] {
  if (permissionDeclarations(source).some((declaration) => declaration.indent === 0)) return [];
  return jobDeclarations(source)
    .filter((job) => !job.declaresPermissions)
    .map((job) => job.id);
}

/** One workflow's verdict, for a caller that wants to print rather than assert. */
export interface WorkflowVerdict {
  readonly name: string;
  /** True when every job is covered by a workflow-level or job-level block. */
  readonly limited: boolean;
  /** Job ids with no stated scope; empty when `limited`. */
  readonly unstated: readonly string[];
  /** True when every declaration names {@link PERMISSION_SCOPES_WORTH_NAMING}. */
  readonly namesContents: boolean;
  /** `write-all` / `read-all` shortcuts, which cannot be audited scope by scope. */
  readonly shortcuts: readonly string[];
}

/** Read one workflow's text and answer the three questions the guard asks. */
export function workflowVerdict(name: string, source: string): WorkflowVerdict {
  const declarations = permissionDeclarations(source);
  const unstated = jobsWithoutPermissions(source);
  return {
    name,
    limited: unstated.length === 0,
    unstated,
    namesContents: declarations.every((declaration) =>
      declaration.keys.includes(PERMISSION_SCOPES_WORTH_NAMING),
    ),
    shortcuts: declarations
      .map((declaration) => declaration.scalar)
      .filter((scalar): scalar is string => scalar !== null && /^(write|read)-all$/.test(scalar)),
  };
}

/**
 * The guard's one-line answer, so a failure names the workflow and the job.
 *
 * The order is not arbitrary: an unstated scope is the alert's own finding, a `write-all` is a grant
 * that covers every scope at once, and a block that omits `contents` is a readability problem. The
 * first two are reported before the third so that a file with two problems is never described by its
 * milder one.
 */
export function formatVerdict(verdict: WorkflowVerdict): string {
  if (!verdict.limited)
    return `${verdict.name}: unstated token scope on ${verdict.unstated.join(', ')}`;
  if (verdict.shortcuts.length > 0) return `${verdict.name}: uses ${verdict.shortcuts.join(', ')}`;
  if (!verdict.namesContents) return `${verdict.name}: a permissions block does not name contents`;
  return `${verdict.name}: limited`;
}
