/**
 * Text-level guard against YAML 1.1 boolean words in workflow_dispatch choice options.
 *
 * The repository deliberately has no YAML dependency, and its workflow guards read workflow files as text
 * (`workflow-permissions.ts`, `workflow-scalars.ts`). This module classifies the scalar of a single choice
 * option and scans a workflow directory for the one mistake a text read can still catch reliably: a bare
 * `off` / `on` / `yes` / `no` / `true` / `false` option, which a YAML 1.1 parser turns into a boolean and which
 * the GitHub dispatch validator then refuses when a caller sends the string.
 *
 * Pure IO-free classification lives here so the coverage gate measures it; directory scanning takes a path so
 * the test can point it at the real workflows without the module fetching anything itself.
 *
 * @module benchmarks/src/dispatch-choice-scalars
 */

/** YAML 1.1 boolean words that a bare scalar is parsed as. */
export const YAML_BOOLEAN_WORDS = ['true', 'false', 'yes', 'no', 'on', 'off'] as const;

/** How a choice option's scalar is typed after YAML parsing. */
export type ChoiceScalar = 'boolean' | 'string';

/**
 * Classify one `- <token>` option line by its scalar type.
 *
 * A token wrapped in matching single or double quotes is forced to a string; a bare token equal to a YAML 1.1
 * boolean word is a boolean; anything else is a string.
 */
export function classifyChoiceOption(line: string): ChoiceScalar {
  const token = line.trim().replace(/^-\s*/, '').trim();
  const quoted =
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"));
  if (quoted) return 'string';
  return (YAML_BOOLEAN_WORDS as readonly string[]).includes(token.toLowerCase())
    ? 'boolean'
    : 'string';
}

/**
 * Extract the raw token of each option under a named `workflow_dispatch` input of type `choice`.
 *
 * Reads text, not a YAML AST. The scan starts at the `options:` key nested under the named input and stops at
 * the first line whose indentation is less than or equal to the input's, so a sibling input is never included.
 * Returns tokens stripped of the leading `-` but with quotes preserved (the caller decides how to unquote).
 */
export function extractChoiceOptions(yaml: string, inputName: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const inputLine = lines.findIndex((line) => new RegExp(`^\\s{1,}${inputName}:\\s*$`).test(line));
  if (inputLine < 0) return [];
  const inputIndent = lines[inputLine]!.search(/\S/);
  let optionsLine = -1;
  for (let index = inputLine + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === '') continue;
    const indent = line.search(/\S/);
    if (indent <= inputIndent) break;
    if (/^\s*options:\s*$/.test(line)) {
      optionsLine = index;
      break;
    }
  }
  if (optionsLine < 0) return [];
  const optionsIndent = lines[optionsLine]!.search(/\S/);
  const options: string[] = [];
  for (let index = optionsLine + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === '') continue;
    const indent = line.search(/\S/);
    if (indent <= optionsIndent) break;
    if (/^\s*-\s/.test(line)) {
      options.push(line.trim().replace(/^-\s*/, ''));
    }
  }
  return options;
}

/**
 * Return the raw tokens of every unquoted YAML-boolean option in a workflow's `options:` blocks.
 *
 * Pure over its text argument so a caller can assert the push behaviour on hand-written YAML — including a
 * deliberately broken one — without mutating the real workflow tree. The directory scan below is the thin IO
 * wrapper that feeds it real files.
 */
export function unquotedBooleanOptionsInYaml(yaml: string): string[] {
  const offenders: string[] = [];
  const lines = yaml.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*options:\s*$/.test(lines[index]!)) continue;
    const optionsIndent = lines[index]!.search(/\S/);
    for (let inner = index + 1; inner < lines.length; inner += 1) {
      const line = lines[inner]!;
      if (line.trim() === '') continue;
      const indent = line.search(/\S/);
      if (indent <= optionsIndent) break;
      if (/^\s*-\s/.test(line) && classifyChoiceOption(line) === 'boolean') {
        offenders.push(line.trim().replace(/^-\s*/, ''));
      }
    }
  }
  return offenders;
}

/**
 * Fold a set of named workflow texts into offender records. Pure so the aggregation loop is coverable even
 * when the real tree is clean.
 */
export function foldOffenders(
  files: ReadonlyArray<{ readonly file: string; readonly yaml: string }>,
): ReadonlyArray<{ file: string; option: string }> {
  const offenders: Array<{ file: string; option: string }> = [];
  for (const { file, yaml } of files) {
    for (const option of unquotedBooleanOptionsInYaml(yaml)) {
      offenders.push({ file, option });
    }
  }
  return offenders;
}

/** True for a workflow file by extension. The caller uses this when feeding {@link foldOffenders}. */
export function isWorkflowFile(name: string): boolean {
  return name.endsWith('.yml') || name.endsWith('.yaml');
}
