/**
 * The `? -1 : 1` comparator POPULATION, derived from the sources and checked against a record.
 *
 * ## The defect this exists for
 *
 * The comparator-consistency-audit benchmark note (a previous revision) measured something real and expensive: a comparison
 * function is CONSISTENT iff `cmp(x, y) === -cmp(y, x)`, and a `key(a) - key(b) || (a.name < b.name ? -1 : 1)`
 * shape breaks that identity on exactly the pairs whose keys are EQUAL — it answers `1` in both directions. So
 * the audit patched `Array.prototype.sort`, asked every comparator BOTH ways without perturbing the sort, and
 * reported that all twenty sites were reached and none was ever handed such a pair.
 *
 * The measurement is sound. **Its population was not a measurement.** The twenty sites are a hand-written list
 * of `file:line` pairs in `.git/comparator_sites_40.py`, and the docstring says why that is the right shape for
 * a one-off join: "the census keys on the call site, the source keys on the tie-break, and the two differ by up
 * to five lines. Listing them once, in one place, is what makes the audit's table checkable against the code."
 *
 * That sentence was the design and also the failure. A list of LINE NUMBERS stops being checkable the moment
 * anything above it moves, and nothing was checking it:
 *
 * - **8 of the 20 line numbers are stale** in the tree this file was written against. The sites are still
 *   there; the coordinates are not. `fse26-diagnose-analyze.ts` lists 1201, 3479, 5812, 5828, 6946 while the
 *   tie-breaks sit at 1353, 3631, 5964, 5980, 7098; `fse26-separator.ts` lists 1124, 1156, 1355 against
 *   1126, 1158, 1357 — off by two, exactly the number of lines inserted above them.
 * - **A 21st comparator exists that the list has never held**: `rcaeval-loader.ts`, added in a previous revision, so
 *   it post-dates the census and nothing would ever have told the census.
 * - And it is the ONE site a per-line reading cannot see at all. The census's operand is the regex
 *   `/\?\s*-1\s*:\s*1/`, whose `\s` matches NEWLINES; the list was built by reading the pattern per LINE. The
 *   loader's comparator is wrapped by the formatter so that `? -1` and `: 1` sit on different lines, so it is
 *   invisible to the reading that produced the list and visible to the regex that the census runs. The operand
 *   and the population disagreed about what an occurrence IS.
 *
 * ## What this file asserts instead
 *
 * The population is DERIVED, and the record is keyed by something a line move cannot invalidate: the
 * tie-break's OWN comparison signature (`a.config < b.config`), which is what the audit actually reasons about
 * when it calls a key unique. Drift is then impossible by construction, and a new comparator fails this file
 * until it is enrolled with the population it sorts — in BOTH directions, so a record entry that no longer
 * exists also fails.
 *
 * @module __tests__/comparator-population
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

/**
 * The projects whose sources hold this shape — the three the audit's suite population covers, plus `packages/ai`.
 *
 * Named rather than discovered, because "every `.ts` in the repository" is a population that would silently
 * change with a new workspace, and the audit's suite run is scoped to exactly these three.
 *
 * `packages/ai` is the fourth because it acquired the shape: a previous revision gave the eliminator a channel order to
 * make the prompt digest stable, and a comparator that is not in the population is a comparator nobody measures.
 * Adding the root rather than exempting the site is the same rule the census applies everywhere else.
 */
const ROOTS: readonly string[] = ['./src/tree', './src/kinetic', './src/ai', 'benchmarks/src'];

/** The tie-break shape, written as the census writes it — with `\s`, which matches a newline. */
const TIE_BREAK = /\?\s*-1\s*:\s*1/g;

/**
 * The comparison a tie-break applies to: `a.<something> <|>|- b.<something>`.
 *
 * And the BARE form, `a <|> b` — the parameters themselves. It is a second alternative rather than a widening
 * of the first because it is a different shape with a different consequence: a comparator on field keys cannot
 * see that two keys are equal, while one on the parameters themselves can, which is why
 * `src/kinetic/benchmarks/case-order.ts`'s `compareCasePaths` is the one entry in this table whose
 * tie-break is unreachable. The `-` arm is deliberately absent from the bare form: `a - b` is a subtraction in
 * this codebase (it appears in `signatureOf`'s own docblock as an example), and matching arithmetic as a
 * comparison would put a site in the population with a signature nobody could check.
 */
const COMPARISON = /(?:a[.[][\w$.[\]]*\s*(?:<|>|-)\s*b[.[]|\ba\s*(?:<|>)\s*b\b)/g;

/** One recorded comparator: the signature a line move cannot change, and why its sort list is unique. */
interface RecordedComparator {
  /** The tie-break's own comparison, whitespace-collapsed, exactly as {@link signatureOf} derives it. */
  readonly signature: string;
  /**
   * The list the comparator sorts, and the property that makes its key unique IN THAT LIST.
   *
   * This is the field the audit argues from — a tie-break that cannot answer `0` is safe exactly where its key
   * is unique in the list it is handed — so it is recorded per site rather than stated once for all twenty.
   */
  readonly population: string;
}

/**
 * Every comparator in the three roots, keyed by the file that holds it.
 *
 * NO LINE NUMBERS APPEAR IN THIS TABLE, deliberately: that is the field that drifted, and the guard against a
 * record that rots is to stop recording the thing that rots. A count per signature carries the multiplicity —
 * `fse26-diagnose-analyze.ts` holds `a.faultType < b.faultType` twice, at two different sorts over two
 * different Maps, and collapsing them would hide one of them.
 */
const RECORDED: Readonly<Record<string, readonly RecordedComparator[]>> = {
  'benchmarks/src/candidate-generation-audit.ts': [
    // The decisive-term histogram sorts distinct terms (a `Map` key, so two terms are never equal) by count, then
    // by name: the name arm reaches only a count tie, and two names in one tie are never equal.
    {
      signature: 'a.term < b.term',
      population: 'the distinct terms of `counts`, a Map keyed by term name',
    },
  ],
  'benchmarks/src/fse26-diagnose-analyze.ts': [
    { signature: 'a.faultType < b.faultType', population: '`byType.entries()`, a Map' },
    { signature: 'a.id < b.id', population: '`one.scores`, a Map by service id' },
    { signature: 'a.family < b.family', population: '`rows`, one per screened family' },
    { signature: 'a.key < b.key', population: '`counter.entries()`, a Map' },
    { signature: 'a.faultType < b.faultType', population: '`byType.values()`, a Map' },
  ],
  'benchmarks/src/containment-gate.ts': [
    // The ONE derived site whose tie-break answers `0`, and therefore the shape the audit is asking every other
    // site to have: `? -1 : 1` without an equality arm answers `1` in both directions for equal keys, and this
    // comparator returns `0` instead. The list is a `Map`'s entries, whose keys are unique by construction, so
    // the arm is also never taken — which is why the coverage of it is a direct test of the function rather than
    // a fixture that could not be built.
    {
      signature: 'a < b',
      population: '`prior.prior.residuals.entries()`, a Map keyed by edge, sorted so two runs diff',
    },
  ],
  'benchmarks/src/fse26-discriminator.ts': [
    { signature: 'a.config < b.config', population: '`configDeltas`, a `new Set` of names' },
  ],
  'benchmarks/src/fse26-report.ts': [
    { signature: 'a[0] < b[0]', population: '`perFaultType.entries()`, a Map' },
  ],
  'benchmarks/src/channel-label-census.ts': [
    // The census's row order, which has to be a function of the DATA rather than of the walk: two walks of one corpus
    // must write the same file byte for byte. The tie-break sorts labels, and a label is the KEY of the count map, so
    // two rows can never carry the same one — the `? -1 : 1` arm answers `1` for equal keys in both directions and
    // that state is unreachable here, which is what makes it safe rather than merely conventional.
    {
      signature: 'a.label < b.label',
      population: '`censusRows` of a label count Map, whose keys are unique by construction',
    },
  ],
  'benchmarks/src/channel-ancestry.ts': [
    // The rising set's order, and it is load-bearing rather than cosmetic: the RANDOMISED CONTROL draws its member by
    // indexing into this list, so an order that depended on insertion would make the control's draw depend on the
    // corpus walk rather than on the data. Service ids are unique within a case, so the two-way arm cannot meet equal
    // operands -- and the equality arm that WOULD meet them is exactly the branch no corpus can reach.
    {
      signature: 'a < b',
      population: '`risingUnder` of a case’s service Map, whose keys are unique by construction',
    },
  ],
  'benchmarks/src/run-channel-ancestry.ts': [
    // The per-family report's row order. A fault type is the KEY of the tally map, so the tie-break never meets two
    // equal families; what it does decide is that two runs print the same table in the same order.
    {
      signature: 'a[0] < b[0]',
      population: '`byFamily.entries()`, a Map keyed by fault type (unique)',
    },
  ],
  'benchmarks/src/causal-depth-slice.ts': [
    // The slice table's row order, which is the reading rather than a presentation choice: a depth is the KEY of the
    // tally map and depths are unique integers, so the two-way arm never meets equal operands — and the order it
    // imposes is what makes "depth 3 is the twelfth case" a statement a reader can check down the column.
    {
      signature: 'a < b',
      population: '`byDepth.entries()`, a Map keyed by an integer depth (unique)',
    },
  ],
  'benchmarks/src/run-depth-slice.ts': [
    // The `answered by` footer's arm order. The key is the arm's own name, unique by construction; the comparator
    // exists so two runs of the same artifact print the same footer, not to rank the arms.
    {
      signature: 'a < b',
      population: '`byAnswered.entries()`, a Map keyed by an arm name (unique)',
    },
  ],
  'benchmarks/src/term-gap-census.ts': [
    // The term-gap census's per-list ordering. Its keys are `Map` keys (term names), so they are distinct and the
    // two-arm tie-break never claims an order between equals — recorded rather than exempted, because the census's
    // own rule is that every `? -1 : 1` site states the list it sorts.
    {
      signature: 'a.name < b.name',
      population: '`census.gaps.entries()`, a Map keyed by term name',
    },
  ],
  'benchmarks/src/conditional-weight.ts': [
    // The ablation's per-family order: largest family first, then by name. The names are `Map` keys (fault types),
    // so they are distinct and the tie-break never claims an order between equals — recorded rather than exempted,
    // because the rule this census enforces is that every `? -1 : 1` site states the list it sorts.
    {
      signature: 'a.faultType < b.faultType',
      population: '`families.entries()`, a Map keyed by fault type',
    },
  ],
  'benchmarks/src/gate-rejector.ts': [
    // The rejector's frontier table: the families that lose a case, worst loss first, then by name. The names are
    // `Map` keys (fault types), so they are distinct and the tie-break never claims an order between equals —
    // recorded rather than exempted, because the rule this census enforces is that every `? -1 : 1` site states the
    // list it sorts, and this one sorts a table two runs must print identically.
    {
      signature: 'a.faultType < b.faultType',
      population: '`families`, a Map keyed by fault type, reduced to its losses',
    },
  ],
  'benchmarks/src/fault-census.ts': [
    // The fault-type ordering on the line. Its keys are `Map` keys (fault labels), so they are distinct and the
    // two-arm tie-break never claims an order between equals — recorded for the reason the censuses beside it are.
    {
      signature: 'a < b',
      population: '`census.byFault.entries()`, a Map keyed by fault label',
    },
    // The blame order inside one type's entry, reached only after the count arm has answered: it settles two terms
    // blamed on the same number of cases, never which term was blamed more.
    {
      signature: 'a < b',
      population: '`tally.blame.entries()`, a Map keyed by term name',
    },
  ],
  'benchmarks/src/latent-term-census.ts': [
    // The latent census's per-term ordering. Its keys are `Map` keys (term names), so they are distinct and the
    // two-arm tie-break never claims an order between equals — recorded for the reason the census beside it is.
    {
      signature: 'a.name < b.name',
      population: '`census.terms.entries()`, a Map keyed by term name',
    },
    // The closed segment's ordering, added with the segment. Its keys are the same Map's, and it is reached only
    // after the CAP arm has answered — so the name arm settles terms priced identically, never the price itself.
    {
      signature: 'a.name < b.name',
      population:
        'the `shut` slice of the same `census.terms.entries()` reading, after the cap arm',
    },
  ],
  'benchmarks/src/log-route.ts': [
    // The unclassified-class histogram's tie-break. Its keys ARE Map keys, so they are distinct and the two-arm
    // `? -1 : 1` never claims an order between equals here — recorded rather than exempted, because the census's
    // own rule is that every `? -1 : 1` site states the list it sorts.
    { signature: 'a[0] < b[0]', population: '`classCounts.entries()`, a Map keyed by class name' },
  ],
  'benchmarks/src/miss-ledger.ts': [
    // The ledger's cross-tab order. Two rows of one class can never share a channel, because the map that
    // produces them is keyed by the PAIR — so the tie-break's operands are never equal on any path, and the
    // equality arm the two-way `? -1 : 1` would answer wrongly does not exist here. Recorded rather than
    // exempted, because the census's rule is that every site states the list it sorts.
    {
      signature: 'a.channel < b.channel',
      population: '`channels.values()`, a Map keyed by `(class, channel)`',
    },
  ],
  'benchmarks/src/prior-floor.ts': [
    // The prior census's support ranking. Its first arm compares COUNTS, so the tie-break is reached on every
    // pair of services with equal support — the common case in these cells rather than the corner one, which
    // is why this one is recorded with its list rather than exempted. It is safe for the reason the audit
    // argues from and not for a stronger one: `a[0]` is the Map's KEY, so the operands of the tie-break are
    // never equal on the path that reaches it. The order is total by construction, which is what lets the
    // census turn support into a RANK (`rank.get(serviceId)! <= k`) and score the frequency baseline at all.
    {
      signature: 'a[0] < b[0]',
      population:
        '`census.support.entries()`, a Map keyed by service id (unique), after the count arm',
    },
  ],
  'benchmarks/src/fse26-separator.ts': [
    { signature: 'a.row.faultType < b.row.faultType', population: '`byType.entries()`, a Map' },
    { signature: 'a.name < b.name', population: '`candidates`, one per signal' },
    { signature: 'a.name < b.name', population: '`census.total.cells`, one per signal' },
  ],
  'benchmarks/src/fse26-term-oracle.ts': [
    { signature: 'a.key < b.key', population: '`keys`, a `new Set` of family names' },
    { signature: 'a.key < b.key', population: '`counter.entries()`, a Map' },
    { signature: 'a.key < b.key', population: '`perType.entries()`, a Map' },
  ],
  'benchmarks/src/openrca-llm.ts': [
    // The label order per component is built from summarizeSeriesTotals' Map keyed by metric label, so each
    // label appears once; the family order in the prompt is built from familyScoresForCase's Map keyed by
    // body, so each family appears once. Both tie-breaks sort unique keys and never compare equal operands.
    {
      signature: 'a[0] < b[0]',
      population: '`totals.entries()`, a Map keyed by metric label',
    },
    {
      signature: 'a[0] < b[0]',
      population: '`familyScoresForCase(...).entries()`, a Map keyed by metric family',
    },
  ],
  'benchmarks/src/openrca-rank.ts': [
    // The fused component order: score first, then peak, then entity name. The list is built from the
    // `candidates` Set, so entity names are unique by construction and the two-arm tie-break never sees
    // equal operands. The failure-tuple sort beside it carries a full equality arm and returns 0 on a
    // repeated component, so it is deliberately not a `? -1 : 1` site.
    {
      signature: 'a.entity < b.entity',
      population:
        '`scored`, one entry per entity name built from the `candidates` Set (unique by construction)',
    },
  ],
  'src/kinetic/benchmarks/case-order.ts': [
    // The ONE comparator here whose tie-break cannot be reached, and the reason it is the exception: its keys
    // ARE its parameters, and its first arm answers `0` for equal ones. Every other row in this table sorts on a
    // FIELD, so two entries can share a key and the two-arm `? -1 : 1` then claims an order between them — the
    // inconsistency this census exists to price. Here the sort's own comparison is the whole question, so the
    // `population` field records the opposite property rather than a list.
    {
      signature: 'a < b',
      population:
        'any two paths — the keys ARE the parameters, and `a === b` answers 0, so the tie-break is unreachable',
    },
  ],
  'benchmarks/src/loss-census.ts': [
    // The two inline sorts. Both sort a list built from a `Map` keyed by TERM NAME, so the tie-break's own key
    // is unique in the list it is handed — which is the property the audit argues from and the reason the shared
    // key (`count`) being equal, the case these sorts exist for, still cannot produce the inconsistent answer.
    {
      signature: 'a.term < b.term',
      population: '`deepLostOn`, one entry per term name (built from a Map, so the key is unique)',
    },
    {
      signature: 'a[0] < b[0]',
      population: '`lostOnTotal.entries()`, a Map keyed by term name (unique)',
    },
    // And `compareTermZeroRows`, which is the same comparison ONE STEP FURTHER OUT: the three sites below are
    // exported and named rather than left inline, and each sits behind an INEQUALITY GUARD (`if (a.term !==
    // b.term)`) rather than merely on a list with a unique key. That is a strictly stronger property, and it is
    // the one to record: on the path where the tie-break runs, the two operands are never equal, so the shape
    // CANNOT answer `1` in both directions — not because its list happens to be unique, but because the branch
    // that would need it to is not taken. The first of the three carries the same signature as the inline sort
    // above and is a DIFFERENT site; multiplicity is the point of a per-signature record.
    {
      signature: 'a.term < b.term',
      population:
        '`summarizeTermZeroes` rows, guarded by `a.term !== b.term` — never equal on that path',
    },
    {
      signature: 'a.cause < b.cause',
      population: 'the same rows, guarded by `a.cause !== b.cause` — never equal on that path',
    },
    {
      signature: 'a.detail < b.detail',
      population: 'the same rows, guarded by `a.detail !== b.detail` — never equal on that path',
    },
    // The per-fault-type tally's order, added when the loss census began carrying its own population: it sorts
    // `byType.entries()` — a Map keyed by fault type, so the keys are unique and the tie-break cannot be reached
    // with equal operands. The order is not cosmetic: it decides the per-type breakdown a reader diffs between
    // artifacts, so a list order that depended on insertion would make two identical runs print differently.
    {
      signature: 'a.faultType < b.faultType',
      population: '`byType.entries()`, a Map keyed by fault type (unique)',
    },
  ],
  'src/kinetic/benchmarks/fse26-diagnose.ts': [
    { signature: 'a.label < b.label', population: '`kept` outcomes, one per metric' },
    { signature: 'a.label < b.label', population: '`withBreakdown`, one per metric' },
    { signature: 'a.label < b.label', population: '`dropped`, one per metric' },
    { signature: 'a.serviceId < b.serviceId', population: "the case's `services`" },
  ],
  'src/kinetic/benchmarks/leaderboard/prism.ts': [
    { signature: 'a.serviceId < b.serviceId', population: '`scores`, one per service' },
  ],
  'src/kinetic/benchmarks/loaders/rcaeval-loader.ts': [
    {
      signature: 'a.caller < b.caller',
      population:
        '`byEdge.values()`, a Map keyed by `caller\\u0000callee` — so no pair is ever equal, which is why ' +
        'the tie-break answers `0` for neither operand and the census measures `zeros=0`',
    },
  ],
  'src/tree/pruning/pruner.ts': [
    { signature: 'a.serviceId < b.serviceId', population: '`scoredNodes`, one per `allNodes` key' },
    { signature: 'a.id < b.id', population: '`defined`, from `postInjectOnsetDelays`' },
  ],
  'benchmarks/src/agentic-sampling.ts': [
    // The stratum ordering. Its keys ARE `Map` keys (a flattened family/depth/correctness triple), so they are
    // distinct by construction and the two-arm form never claims an order between equals. Recorded rather than
    // exempted because the census's rule is that every `? -1 : 1` site states the list it sorts — and this one
    // states it twice, in the docstring and here.
    {
      signature: 'a[0] < b[0]',
      population: '`groups.entries()`, a Map keyed by the stratum triple',
    },
    // The within-stratum scatter. Its keys are case ids, which the function asserts unique before this runs —
    // the assertion is what lets the tie-break carry no equality arm, and it is a test (`refuses a corpus holding
    // the same case twice`) rather than a comment.
    {
      signature: 'a.caseId < b.caseId',
      population: '`stratum.members`, whose case ids are asserted unique on entry',
    },
  ],
  'benchmarks/src/agentic-eliminator-study.ts': [
    // The scope's canonical order, used only when `--limit` narrows the population. Its keys are datapacks, which
    // `joinHeadroom` makes unique — it consumes each verdict it pairs and reports the second fingerprint of a
    // duplicate as unpaired — so the two-arm form never claims an order between equals. Recorded rather than
    // exempted, because the census's rule is that every `? -1 : 1` site states the list it sorts, and this one is
    // the reason a `--limit` run and a full run score the SAME cases rather than the first ones in the file.
    {
      signature: 'a.datapack < b.datapack',
      population: '`cases`, whose datapacks the headroom join has already made unique',
    },
  ],
  'benchmarks/src/pass-ledger.ts': [
    // The ledger's row order among cells with equal net. Names are the KEYS of the bucket `Map`, so two names handed
    // to this comparator are never equal and the two-arm `1` is never a direction claimed between equals — the same
    // argument `channel-label-census.ts` makes for its own row order, and the reason `localeCompare` is refused here:
    // it consults the host's ICU data, so the same population could render in two orders on two machines and a
    // report that reorders itself is a report nobody can diff.
    {
      signature: 'a < b',
      population: 'the cell names of `byCell`, a Map whose keys are unique by construction',
    },
  ],
  'src/ai/agent/evidence.ts': [
    // The channel order that three modules used to answer three different ways. Every arm is reached only after the
    // arm above it has established an INEQUALITY, so none of them claims an order between values it cannot separate:
    // the first is the band's own membership, the second the profile's measured fault-free rate, the third the onset
    // and the fourth the departure in band widths. The last arm returns 0 for two identical labels rather than the
    // two-arm `1`, because a duplicate label is a malformed fingerprint and inventing a direction for it is the one
    // answer that would be wrong. The list it sorts is a candidate's channels, whose labels the builder has already
    // made unique by refusing a repeat as `shadowed` — so the zero arm is reached only by a caller's defect.
    {
      signature: 'a.channel.rate < b.channel.rate',
      population:
        "`channels`, one candidate's own, whose labels are unique by the builder's shadow check",
    },
    {
      signature: 'a.onset < b.onset',
      population:
        "`channels`, one candidate's own, whose labels are unique by the builder's shadow check",
    },
    {
      signature: 'a.departure > b.departure',
      population:
        "`channels`, one candidate's own, whose labels are unique by the builder's shadow check",
    },
  ],
};

/** Every `.ts` under a root, relative to the repository, sorted so two runs agree. */
function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      // Single-package layout co-locates tests under src/<domain>/__tests__; the
      // audit's population is production sources, as it was when roots were
      // packages/<domain>/src.
      if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist')
        continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) out.push(full);
    }
  };
  walk(join(repoRoot, root));
  return out.sort();
}

/**
 * The tie-break's own comparison, read from the text immediately before it.
 *
 * The LAST comparison in the preceding window rather than everything back to a delimiter, and that is a
 * measured choice: a delimiter walk swallows the statement or the comment above — on this population it
 * produced `d !== 0) return d; return a.serviceId < b.serviceId` for a site whose tie-break applies to
 * `a.serviceId < b.serviceId`. A signature that changes when a comment above it is reworded is not a
 * signature.
 *
 * @param text - The whole file.
 * @param at - The index of the `?` the tie-break starts at.
 * @returns The comparison, whitespace-collapsed, or the window's tail when no comparison precedes it.
 */
function signatureOf(text: string, at: number): string {
  const head = text.slice(Math.max(0, at - 220), at);
  const hits = [...head.matchAll(COMPARISON)];
  const last = hits.at(-1);
  const tail = last === undefined ? head : head.slice(last.index);
  return tail.replace(/\s+/g, ' ').trim();
}

/** The derived population: `file -> signatures`, with multiplicity, in file order. */
function derivedPopulation(files: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of files) {
    const text = readFileSync(join(repoRoot, file), 'utf8');
    const lines = text.split('\n');
    for (const match of text.matchAll(TIE_BREAK)) {
      const line = text.slice(0, match.index).split('\n').length;
      // A mention in prose is not a comparator. The audit's own census counted a COMMENT as one occurrence
      // and a previous revision's arithmetic paid for it; the exclusion is the first line of defence and the
      // signature is the second (a comment has no `a.<key> <|>|- b.<key>` before it).
      if (/^\s*(?:\/\/|\*)/.test(lines[line - 1] ?? '')) continue;
      const key = file.replace(`${repoRoot}/`, '');
      out.set(key, [...(out.get(key) ?? []), signatureOf(text, match.index)]);
    }
  }
  return out;
}

describe('the `? -1 : 1` comparator population is derived, not remembered', () => {
  const files: string[] = ROOTS.flatMap((root) =>
    sourceFiles(root).map((f) => f.replace(`${repoRoot}/`, '')),
  );
  const derived = derivedPopulation(files);

  // The explicit timeouts below are COST, not slack: this test re-reads every source under the three
  // roots to find which matches span a newline, and this sandbox charges ~34 ms per file read — measured
  // locally at 5.0 s, i.e. exactly the 5 s default. A census that reported its own I/O as a failure would
  // be reporting the wrong thing, which is the mistake the audit's suite run already made once.
  it('finds the population by a reading that can see a WRAPPED tie-break', () => {
    // The control, and it is the defect this file was written for. The census's operand is newline-tolerant
    // while the site list was built from a per-line reading, so the two disagreed about a site that exists.
    // A synthetic file is not needed: the assertion is that the derived total is the RECORDED total plus
    // nothing, and that at least one derived signature came from a match spanning a newline — which is
    // exactly the reading the old list could not perform.
    const all = [...derived.values()].flat();
    expect(all.length).toBeGreaterThan(15);
    const wrapped = files.filter((file) => {
      const text = readFileSync(join(repoRoot, file), 'utf8');
      return [...text.matchAll(TIE_BREAK)].some((m) => m[0].includes('\n'));
    });
    // Not decoration: if this ever reads zero the derivation has been rewritten into the per-line reading
    // that lost the site, and the count below would still pass while the instrument had gone blind.
    expect(wrapped.length).toBeGreaterThan(0);
  }, 120_000);

  it('records every derived comparator, and every recorded comparator is derived', () => {
    const missing: string[] = [];
    const extra: string[] = [];
    for (const [file, signatures] of derived) {
      const recorded = [...(RECORDED[file] ?? [])].map((r) => r.signature);
      for (const signature of signatures) {
        const at = recorded.indexOf(signature);
        if (at === -1) missing.push(`${file}  ${signature}`);
        else recorded.splice(at, 1);
      }
      // Whatever is left in `recorded` is a row the file no longer holds — the other direction, so a deleted
      // comparator cannot keep a record entry alive.
      for (const stale of recorded) extra.push(`${file}  ${stale}`);
    }
    for (const file of Object.keys(RECORDED)) {
      if (!derived.has(file)) extra.push(`${file}  (the file holds no comparator any more)`);
    }
    expect(missing, 'derived but NOT recorded').toEqual([]);
    expect(extra, 'recorded but NOT derived').toEqual([]);
  });

  it('states a population for every recorded comparator, so the uniqueness argument has a subject', () => {
    // The audit's argument is conditional — "safe exactly where its key is unique IN THE LIST" — so a row
    // without a list is a row whose condition cannot be checked. Non-vacuity for the whole record.
    for (const [file, rows] of Object.entries(RECORDED)) {
      expect(rows.length, `${file} must hold at least one comparator`).toBeGreaterThan(0);
      for (const row of rows) {
        // `a.` / `a[` for a comparator on a FIELD key, or `a ` for one on the parameters themselves — the two
        // shapes `COMPARISON` derives, so this assertion and the reader agree about what a signature IS.
        expect(row.signature, `${file} signature`).toMatch(/^a(?:[.[]|\s)/);
        expect(row.population.length, `${file} / ${row.signature} population`).toBeGreaterThan(8);
      }
    }
  });
});
