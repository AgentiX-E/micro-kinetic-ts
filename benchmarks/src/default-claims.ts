/**
 * The defaults the docblocks claim, checked against the constants they name.
 *
 * ## Why this is a module and not a one-line grep
 *
 * Thirty-three docblocks in this repository state their shipped value in a machine-readable form —
 * `Ships at {@link DEFAULT_X} = <literal>` — because a switch whose default lives only in code makes every
 * ablation record ambiguous about the configuration it was measured in. Nothing compared those literals with the
 * constants, and a previous revision found the first disagreement: `DEFAULT_LICENSE_BY_EXCURSION` is `true` while the
 * option's own docblock said `= false`. That one word cost two iterations — a study priced the licence against a
 * copy of itself, and every report repeated "the record-only rule" about a walk that had the licence on — so the
 * claim is now an instrument rather than prose.
 *
 * ## What a claim is allowed to say
 *
 * A number may be ROUNDED: `= 0.0679` is checked by rounding the constant to the decimals written, so a docblock
 * that quotes a weight to four places does not fail the day the weight is computed to seventeen. A string, a
 * boolean and `null` are compared exactly, because those have no rounding to disagree about. A name the package
 * does not export is a failure too: a claim a reader cannot check makes the guard optional by typo.
 *
 * @module benchmarks/default-claims
 */

/** One `{@link DEFAULT_X} = <literal>` sentence, as written. */
export interface Claim {
  /** The file the sentence is in. */
  readonly file: string;
  /** The line the sentence starts on, one-based. */
  readonly line: number;
  /** The constant named, e.g. `DEFAULT_LICENSE_BY_EXCURSION`. */
  readonly name: string;
  /** The literal as written, with the docblock's emphasis and quoting removed. */
  readonly literal: string;
  /** The sentence, for a failure message a reader can find. */
  readonly text: string;
}

/** One docblock that disagrees with the constant beside it. */
export interface ClaimProblem {
  /** The file the sentence is in. */
  readonly file: string;
  /** The line the sentence starts on. */
  readonly line: number;
  /** The constant named. */
  readonly name: string;
  /** What the docblock says. */
  readonly claimed: string;
  /** What the constant is, or the sentence saying it could not be read. */
  readonly actual: string;
}

/**
 * The literal a claim states.
 *
 * Markdown emphasis and backticks are removed first, then the leading token is read: a word, `true`/`false`/`null`,
 * or a decimal. `**0.25** in \`channel\` mode` therefore yields `0.25` — the sentence continues, and the literal
 * is the token before it does.
 *
 * @param text - Everything after `= ` on the claim's line.
 * @returns The literal, or `null` when the line states no literal at all.
 */
function literalOf(text: string): string | null {
  const bare = text.replace(/\*\*/g, '').replace(/`/g, '').trim();
  const match = /^(-?\d+(?:\.\d+)?|[A-Za-z][A-Za-z-]*)/.exec(bare);
  return match === null ? null : match[1]!;
}

/**
 * Read every default claim in one file's text.
 *
 * @param file - The path, recorded on each claim so a failure names it.
 * @param text - The file's contents.
 * @returns The claims, in file order.
 */
export function readClaims(file: string, text: string): readonly Claim[] {
  const claims: Claim[] = [];
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    const link = /@link (DEFAULT_[A-Z0-9_]+)\} = (.*)$/.exec(line);
    if (link === null) continue;
    // The pattern ends in `(.*)$`, so the capture is present even when the sentence states nothing after `=`.
    const literal = literalOf(link[2]!);
    if (literal === null) continue;
    claims.push({
      file,
      line: index + 1,
      name: link[1]!,
      literal,
      text: line.replace(/^\s*\*?\s?/, '').trim(),
    });
  }
  return claims;
}

/**
 * Whether a constant rounds to the literal the docblock states.
 *
 * @param literal - The literal as written.
 * @param value - The constant's value.
 * @returns `true` when they agree at the precision the docblock wrote.
 */
function agreesNumerically(literal: string, value: number): boolean {
  const decimals = literal.includes('.') ? literal.split('.')[1]!.length : 0;
  return Number(value.toFixed(decimals)) === Number(literal);
}

/**
 * Check one claim against its constant.
 *
 * @param claim - The claim as written.
 * @param resolve - A lookup from constant name to its exported value, or `undefined` when the name is unknown.
 * @returns `null` when the claim holds, or the disagreement, with the constant's value already rendered.
 */
export function checkClaim(claim: Claim, resolve: (name: string) => unknown): ClaimProblem | null {
  const value = resolve(claim.name);
  const agree =
    typeof value === 'number'
      ? agreesNumerically(claim.literal, value)
      : value !== undefined && claim.literal === (value === null ? 'null' : String(value));
  if (agree) return null;
  return {
    file: claim.file,
    line: claim.line,
    name: claim.name,
    claimed: claim.literal,
    actual: value === undefined ? 'unexported' : value === null ? 'null' : String(value),
  };
}

/**
 * Check every claim in a set of files.
 *
 * @param files - Each file's path and contents.
 * @param resolve - A lookup from constant name to its exported value.
 * @returns One problem per disagreeing claim, in path and line order.
 */
export function findProblems(
  files: readonly { readonly file: string; readonly text: string }[],
  resolve: (name: string) => unknown,
): readonly ClaimProblem[] {
  return files.flatMap(({ file, text }) =>
    readClaims(file, text).flatMap((claim) => {
      const problem = checkClaim(claim, resolve);
      return problem === null ? [] : [problem];
    }),
  );
}

/**
 * The guard's one-line answer.
 *
 * @param problems - What {@link findProblems} returned.
 * @returns A sentence, then one line per problem.
 */
export function formatProblems(problems: readonly ClaimProblem[]): string {
  if (problems.length === 0) return 'default claims: every docblock agrees with its constant';
  return [
    `default claims: ${problems.length} docblock(s) disagree with their constant`,
    ...problems.map(
      (problem) =>
        `  ${problem.file}:${problem.line} ${problem.name} claims ${problem.claimed}, the constant is ${problem.actual}`,
    ),
  ].join('\n');
}
