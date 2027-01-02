/**
 * Census of the DISPATCH SURFACE: every ranking knob, its three names, and its owner.
 *
 * ## Why this exists
 *
 * A knob has **three names** and nothing owned the mapping between them:
 *
 *   workflow input      `fleet_baseline`
 *   CLI flag            `--fleet-baseline`
 *   engine option       `metricFleetBaseline`      <- NOT derivable from the other two
 *
 * The first two differ by a mechanical transform, so they can be checked against each
 * other. The third cannot, and the documents quote the THIRD: the fse26-metric-competition-verdict benchmark note
 * measures `metricFleetBaseline=true` at +0.49pp with six regressed fault types and
 * rejects it, while a search for the input name `fleet_baseline` finds **zero** mentions
 * anywhere in `docs/`. The same holds for `rise_ceiling` / `metricRiseCeiling`.
 *
 * That is not hypothetical: while writing this file, a careful hand search of the register
 * and every document concluded both knobs were **unmeasured**, and a candidate was drafted
 * around one of them. They had both been measured and rejected. The error was in the join,
 * not in the data — and the join had no owner.
 *
 * ## What the census asserts
 *
 * 1. The accepted flag set of each runner is read from its parser CHAIN, and every accepted
 *    flag must be bound to an engine option name (`opts.<name>`), so a flag that reaches no
 *    option cannot hide in the population by being silently dropped.
 * 2. Every workflow input maps to `--<input with underscores as hyphens>` in the runner it
 *    feeds, unless it is explicitly operational (it feeds a script, not the runner). This is
 *    the check that would have caught the historical `--log-mode count` defect, where a
 *    dispatch asked for one mode and silently ran another.
 * 3. Every ranking KNOB (by engine option name, the name the documents use) has an owner:
 *    a document that exists on disk, or one of three sentinels that are themselves asserted
 *    to be exact sets — so a knob cannot become ownerless by omission.
 * 4. The two structural facts the census found are recorded as exact sets rather than
 *    prose: the knobs whose option name is NOT derivable from their flag (which is what
 *    makes a document search miss them), and the knobs whose golden half is dispatchable.
 *
 * @module __tests__/unit/dispatch-surface-census
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../');
const FSE26_CLI = resolve(repoRoot, 'benchmarks/src/fse26-cli.ts');
/**
 * The RCAEval parser, which moved out of `run-rcaeval.ts` for the reason the FSE'26 one already
 * records about itself: a module that calls `main()` at import time cannot be imported by a test,
 * so its parser was unreachable to every guard and its chain could not be driven directly. This
 * guard noticed the move by finding **zero** accepted flags, which is the vacuity floor below
 * doing its job rather than a coincidence.
 */
const RCAEVAL_CLI = resolve(repoRoot, 'benchmarks/src/rcaeval-cli.ts');
/**
 * The runner's own declaration of which parsed options never reach the engine.
 *
 * Read rather than imported, because the kinetic package cannot depend on `benchmarks/`: the two live in
 * separate projects and the dependency runs the other way. It is read for the one thing this file cannot
 * derive — the source's half of the NON-KNOB partition — and the test below holds the two halves together.
 */
const RCAEVAL_ENGINE_OPTIONS = resolve(repoRoot, 'benchmarks/src/rcaeval-engine-options.ts');
const FSE26_WORKFLOW = resolve(repoRoot, '.github/workflows/fse26-benchmark.yml');
const RCAEVAL_WORKFLOW = resolve(repoRoot, '.github/workflows/benchmark-rcaeval.yml');
/**
 * The whole workflow directory, because GitHub's input budget is a property of the EVENT rather than of a
 * file: the count guard below has to be able to see every workflow, including the ones this census has no
 * other reason to open.
 */
const WORKFLOW_DIR = resolve(repoRoot, '.github/workflows');

/** The sentinel owners, each asserted to be an exact set below rather than a habit. */
const COMMENT_ONLY = 'comment-only';
const NOT_A_RANKING_KNOB = 'not-a-ranking-knob';

/**
 * `flag -> option`, read out of a runner's argument chain.
 *
 * The chain is the accepted set: a flag the parser does not test is a flag the runner
 * rejects, so reading it from the chain means the population cannot come from a usage
 * string or a comment (a usage string lists flags that may not be handled, and a comment
 * lists flags that may not exist).
 *
 * @param source - The runner's text.
 * @returns One entry per accepted flag, with the `opts.<name>` its branch assigns.
 */
function flagToOption(source: string): Map<string, string> {
  const branch = /(?:arg|args\[i\])\s*===\s*'(--[a-z-]+)'/g;
  const starts: { flag: string; at: number }[] = [];
  for (const m of source.matchAll(branch)) starts.push({ flag: m[1]!, at: m.index });
  const bound = new Map<string, string>();
  for (let i = 0; i < starts.length; i++) {
    const span = source.slice(starts[i]!.at, starts[i + 1]?.at ?? source.length);
    const option = /opts\.([A-Za-z][A-Za-z0-9]*)/.exec(span);
    if (option !== null) bound.set(starts[i]!.flag, option[1]!);
  }
  return bound;
}

/** The `workflow_dispatch` input names, in declaration order. */
function inputNames(yml: string): string[] {
  const start = yml.indexOf('workflow_dispatch');
  const end = yml.indexOf('\njobs:');
  expect(start, 'the workflow has no workflow_dispatch block').toBeGreaterThanOrEqual(0);
  expect(end, 'the workflow has no jobs block').toBeGreaterThan(start);
  return [...yml.slice(start, end).matchAll(/^ {6}([a-z_][a-z0-9_]*):\s*$/gm)].map((m) => m[1]!);
}

/** The flag an input is wired to, by the transform every workflow here uses. */
function flagOfInput(name: string): string {
  return '--' + name.replace(/_/g, '-');
}

/**
 * Every `run:` script in a workflow, decoded the way YAML decodes it.
 *
 * This exists because a step's script is a BUDGET, not just code. GitHub validates each `run` value
 * against **21 000 characters** and refuses the whole FILE past it, so the failure mode is not a red
 * step: it is a workflow that will not load, which un-dispatches every input on it at once. Iteration
 * 369 added one allow-list branch and reached 21 566 (commit `7b1d3e4f`); the census, the CLI tests
 * and `actionlint` all passed over the file, because none of them counts characters.
 *
 * Inline `run:` values are measured too — they are short by convention and a convention is not a
 * limit. Block scalars are dedented by their least-indented non-empty line, which is the indent YAML
 * auto-detects; the chomping indicator moves the length by at most one and the budget has hundreds
 * to spare on the margin that matters.
 */
function runScripts(yml: string): string[] {
  const lines = yml.split('\n');
  const scripts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = /^(\s*)(?:-\s+)?run:[ \t]*(.*)$/.exec(lines[i]!);
    if (header === null) continue;
    const inline = header[2]!.trim();
    if (!/^[|>][-+]?$/.test(inline)) {
      if (inline !== '') scripts.push(inline);
      continue;
    }
    const baseIndent = header[1]!.length;
    const body: string[] = [];
    let cursor = i + 1;
    for (; cursor < lines.length; cursor++) {
      const line = lines[cursor]!;
      if (line.trim() === '') {
        body.push('');
        continue;
      }
      if (line.length - line.trimStart().length <= baseIndent) break;
      body.push(line);
    }
    const indents = body
      .filter((line) => line.trim() !== '')
      .map((line) => line.length - line.trimStart().length);
    const cut = indents.length === 0 ? 0 : Math.min(...indents);
    scripts.push(body.map((line) => (line.trim() === '' ? '' : line.slice(cut))).join('\n'));
    i = cursor - 1;
  }
  return scripts;
}

/**
 * Whether a workflow's text can reach a flag — in CODE, not in prose.
 *
 * Two rules, both measured rather than assumed:
 *
 * The flag's own spelling at a TOKEN boundary, not a substring, so `--diagnose` is not "reached" by
 * `--diagnose-decimals` — the prefix trap.
 *
 * And COMMENT text does not count. These workflows document their flags in `#` blocks right above
 * the code that passes them, so a plain text search reports a flag as REACHED when its only mention
 * is the sentence describing it. Measured: with `--diagnose-decimals` renamed at the one place it is
 * passed, this guard still passed — on a comment four lines above. A usage string lists flags that
 * may not be handled; a comment lists flags that may not exist.
 *
 * The stripping is deliberately crude, and the crudeness is ONE-WAY: removing text can only make a
 * flag look UNREACHED, which fails the guard loudly, never silently passes it.
 */
function reaches(flag: string, text: string): boolean {
  const code = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .map((line) => line.replace(/\s#.*$/, ''))
    .join('\n');
  return new RegExp(flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9-])').test(code);
}

/**
 * Inputs that bind something other than a runner flag.
 *
 * `shard_tag` selects the dataset release and `categories` filters the converter's output,
 * so neither reaches the engine — and the guard needs them named rather than exempted by a
 * pattern, because "not a runner flag" and "a runner flag that was typoed" look identical
 * to a matcher.
 */
const OPERATIONAL_INPUTS: Readonly<Record<string, string>> = {
  shard_tag: 'selects the rcabench-data release; consumed by the download step',
  // The eight knobs of a previous revision, carried as ONE input. It binds no flag by NAME - its value is a
  // `name=value` list that a `case` block in the workflow maps onto the eight flags - so the derivation
  // that reads an input's name cannot see the binding, and the reach is asserted the other way instead:
  // `reaches()` reads each of the eight flags out of that block's CODE. It is one input rather than eight
  // because **a `workflow_dispatch` accepts at most 25 inputs**: naming them individually took this
  // workflow to 30, which made the WORKFLOW FILE INVALID - the push-triggered validation run failed and the
  // dispatch was refused `HTTP 422: you may only define up to 25 inputs`. The count is now fenced below,
  // because the failure this records is that NOTHING COUNTED THEM until GitHub refused them.
  ranking_knobs:
    'carries the eight iteration-96 knobs as a name=value list; the flags it can emit are spelled in the ' +
    "step's own case block, which is where the reach is read from",
  categories: 'filters the converter output; consumed by the shard step',
  // Not a knob at all: it names which JOBS run. It reaches no runner because the jobs' own `if:`
  // conditions read it, and it exists so that a dispatch asking one question does not pay for the
  // optimiser and the 34-config ablation — run `40133507548` had all nine cells uploaded and was still
  // reported `cancelled` because the optimiser hit its 60-minute bound afterwards.
  scopes: "selects job sets; read by the jobs' `if:` conditions, never by a runner",
};

/**
 * Options that are not ranking knobs at all.
 *
 * `fusionCeiling` sounds like one — it is named after a ceiling — but its argument is an
 * OUTPUT PATH: the runner joins the engine's top-1 with PRISM's and writes a JSON report
 * there. Classified rather than exempted, because the expensive misreading is the other
 * direction: treating a report path as an unmeasured opportunity.
 */
const NOT_KNOBS: readonly string[] = ['fusionCeiling'];

/**
 * Knobs whose only record is a code comment.
 *
 * `collapseDiscount` is a real ranking knob — it discounts the DROP half of a metric's
 * direction-aware deviation — and its measurement lives in the doc comment on
 * `computeMetricDirection` in `src/tree/pruning/ranking-signals.ts`, citing
 * "benchmark #226/227". No document states it, so the register's fence (which reads
 * `docs/*.md`) cannot see it and a proposer cannot find it. Recorded here as the finding it
 * is; promoting it needs the measurement re-stated in a document, which is a different
 * iteration from a census.
 */
const COMMENT_ONLY_KNOBS: readonly string[] = ['collapseDiscount'];

/**
 * Every operational (non-ranking) option, with the reason it is not a knob.
 *
 * A `Record` rather than a list so that each exemption carries its reason: "not a ranking
 * knob" and "a ranking knob nobody has measured" are the same shape in a set, and the whole
 * point of this census is that those two must never be confused.
 */
const OPERATIONAL_OPTIONS: Readonly<Record<string, string>> = {
  dataDir: 'the case corpus root',
  maxCases: 'caps the population; a scope, not a term',
  output: 'the report path',
  system: 'selects one microservice system',
  suite: 'selects the RCAEval suite',
  noInjectTime: 'disables the injection anchor, which is an ablation of the SETUP',
  routingProbe: 'writes a routing-feasibility probe; an output path',
  diagnose: 'selects which cases render a diagnostic block',
  diagnoseLimit: 'caps how many blocks are rendered',
  diagnoseDump: 'writes the diagnostic dump; an output path',
  diagnoseDecimals: 'sets the dump render precision; a property of the ARTIFACT',
  lossCensus: 'writes the per-case loss census; an output path',
  perCaseOut:
    'writes one verdict line per case (datapack, label set, top-5) for a judgement chosen after the run; an ' +
    'output path, and the engine never reads it back — the ranking it exports is the one `top1` already counts',
  leaderboardOut:
    'writes one official leaderboard `result.json` per datapack (the FULL order, in the schema ' +
    "`OperationsPAI/rcabench-leaderboard` scores) for a reading taken through the producer's own " +
    'evaluator; an OUTPUT PATH, and the engine never reads it back',
  dropMetrics: 'load-time ablation of the INPUT, applied before the engine runs',
  eventExtraLabels:
    'the COMPLEMENT of dropMetrics: labels ADMITTED to the event family rather than removed from a case. A ' +
    'membership rather than a coefficient — it decides which channels the idle guard may measure at all, and ' +
    'the run-wide arm it exists to re-measure is REFUSED (Top@1 1073 → 1082 with four fault types down, ' +
    'The duty-cycle-window benchmark note). Not a knob because a knob is multiplied by a magnitude this one decides ' +
    'whether to compute',
  caseChunk:
    'bounds how many cases one memory slice holds; a property of the LOADER, not of the ranking — two chunk ' +
    'sizes are two ways of walking the same corpus, and the rcaeval-memory-bound benchmark note pins the invariance ' +
    'by comparing the two outputs line by line',
  latencyView:
    'selects which view of `edgeLatency` the CORPUS carries; a property of the INPUT rather than a term ' +
    'in the ranking — the knob it feeds is `latWeight`, which has a row of its own. It is the axis of the ' +
    'floor interaction (the latency-channel-views benchmark note): the floor and the corpus move no published ' +
    'cell alone and two of them together, so an instrument able to vary one of the two measures neither',
  termsOut:
    'writes the per-candidate TERM dump (--terms-dump); an OUTPUT PATH, and the engine never reads it back. It is not a ' +
    'knob because it multiplies nothing: it serialises the breakdown the engine already produced, together ' +
    'with the weight and slope of each term, so a weight vector can be re-scored offline instead of ' +
    'dispatched — 1.7 s for the whole corpus against a dispatch per point. Required on BOTH halves because a ' +
    'screen that reads one corpus cannot subtract it from the other otherwise, and measured: the dispatch ' +
    "that produced the FSE'26 dump reproduced that run's own reading exactly (1073/1227/1249 of 1422). " +
    'The architecture-audit-262 benchmark note owns what it made measurable',
  containmentPairs:
    'writes the containment sweep PAIR CENSUS (--containment-pairs); an OUTPUT PATH, and the engine never reads ' +
    'it back. It is not a knob because it multiplies nothing: it re-walks the sweep over the graph the engine ' +
    'already built and records every adjacent decision with the two excursions and the two own-channel ' +
    'surprises. It exists because the pass discards its verdicts — an arm that reads the same number as its ' +
    'control then cannot say whether it refused nothing or had no evidence — and it is present on every arm of ' +
    'the source-screen A/B for that reason. The cell-band benchmark note owns the arm it was built for',
  faultFreeProfilePath:
    'reads the fault-free profile the weighting term scores against; a property of the CORPUS rather than a ' +
    'term in the ranking. It is the one option here that is neither an output path nor a selector of the ' +
    'population: the profile is built FROM the corpus by `build-fault-free-profile` and then read back, so ' +
    'the file IS the measurement the term consumes. A runner cannot invent it either — a non-zero weight ' +
    'without a profile is refused rather than silently read as zero — which is why it travels beside ' +
    '`faultFreeWeight` instead of being defaultable. The architecture-audit-265 benchmark note owns the profile it names',
  faultFreeBand:
    'selects WHERE the band comes from — `off`, or `corpus` (this run’s own cells, one band each, from their ' +
    'pre-injection segments). A selector of the estimator’s population and not a term: the pass it feeds is ' +
    '`containmentOrder`, which has its own row and its own constant. It exists as a MODE rather than as a ' +
    'path because the refusal the row above records is about a dispatch naming a FILE that could be stale — ' +
    'a word that can only mean "the corpus this run is about to read" cannot name anything stale, so the ' +
    'pass becomes measurable on the golden corpus without weakening the census. The artifact renders which ' +
    'of the three states produced its order (`containmentExcursions=absent|measured(file)|measured(corpus)`)',
  fingerprintOut:
    'writes the per-case elimination FINGERPRINT; an OUTPUT PATH, and the engine never reads it back. It is not ' +
    'a knob because it multiplies nothing: it serialises the bounded view of the ranking a layer that runs AFTER ' +
    'the ranking is allowed to see — five candidates, eight channels, five numbers each, no label — so a ' +
    'threshold, a weight or a skip rule can be scored offline against one run instead of dispatched per point. ' +
    'It is the same trade `termsOut` above makes for weight screens, and it requires the same corpus artifact ' +
    '(`--fault-free-profile`), because the band in a fingerprint comes from the profile rather than from the case',
  depthOut:
    'writes the per-case RANKING DEPTH (--depth-out); an OUTPUT PATH, and the engine never reads it back. It is ' +
    "not a knob because it multiplies nothing: it records where the corpus's own answer sits in the order the " +
    'engine already sorted, which is what separates a case ranked too low from a case the order never held. ' +
    'That split is a property of a configuration, not a degree of freedom — a depth at a second weight is a ' +
    'second reading of the same run, so it travels beside the fingerprint as an artifact rather than as an ' +
    'input. The agentic-headroom benchmark note owns the reading it made possible',
  containmentOut:
    'writes the per-case CONTAINMENT SWEEP rows (--containment-out); an OUTPUT PATH, and the engine never reads it ' +
    'back. It is not a knob because it multiplies nothing: it records the adjacent pairs the sweep examined with ' +
    'a call edge between them — both arms’ decisions and both sides’ excursions — which is the only ' +
    'population a factorisation residual can be computed over, since a pair that was never inverted leaves no ' +
    'trace in the published answer. The pass it observes is the knob (`containmentOrder`, which has a row of its ' +
    'own); The containment-order benchmark note owns the reading it made possible',
  containmentDepth:
    'how many candidates the containment dump’s input order carries (--containment-depth); a property of the ' +
    'ARTIFACT rather than of the ranking. The sweep’s input is the FUSION order, so two depths are two ' +
    'populations of one run rather than two configurations of it: the default is 5 because that is the depth ' +
    'every containment number in the containment-order benchmark note was measured at, and a depth of 1 is refused by ' +
    'name because it carries no adjacent pair at all',
  fingerprintTopK:
    'how many candidates the elimination FINGERPRINT carries (--fingerprint-top-k); a property of the ARTIFACT ' +
    'rather than of the ranking, on the same rule as the depth above. The published ranking is computed at the ' +
    'width the run reports — five — before this field is read, so a run at twenty writes the same `per-case` ' +
    'rows, the same terms dump and the same `Top@1`: verified by running both and comparing the three artifacts ' +
    'byte for byte, not argued. It is not a knob because it multiplies nothing; it is the input a ' +
    "PRESENTATION-WIDTH arm needs, because that arm's question is what a model does with a wider table and the " +
    'only honest way to ask it is to hand the arm an artifact that holds one. The agentic-presentation-width benchmark note ' +
    'owns the reading it made possible',
  topologyBriefOut:
    'writes the corpus TOPOLOGY BRIEF (--topology-brief-out): the union of every case’s call graph, rendered as ' +
    'the section a nomination prompt can carry. An OUTPUT PATH, and the engine never reads it back — it ' +
    'multiplies nothing, because the ranking is computed before the path is opened. It is not a knob and it is ' +
    'not a presentation: it is the one input an OFFLINE arm needs that only a corpus pass can produce, since the ' +
    'call graph is built per case and released with it. The reason it is one string per corpus rather than one ' +
    'per case is the guard, not the budget — a text that differed by case would be a per-case input, and a ' +
    'per-case input can carry the answer without printing it. The agentic-topology-brief benchmark note owns the reading ' +
    'it exists for',
  presentationOut:
    'writes the second elimination FINGERPRINT, at the width `--fingerprint-top-k` asks for; an OUTPUT PATH, and ' +
    'the engine never reads it back. It exists as a SEPARATE file because the two dumps carry two contracts: ' +
    '`--fingerprint-out` is the published order, and three offline readers (`headroom`, `ceiling`, `elimination`) ' +
    'join it case by case against the token dumps, so a widened published dump makes that join disagree on exactly ' +
    'the cases a structural pass permutes — the study job refused 17 disagreeing cases before this split existed. ' +
    'A rendering may hold a different order; the artifact the join reads may not',
};

/**
 * Every ranking knob: its flag, its owner, and which workflow can dispatch it.
 *
 * Keyed by ENGINE OPTION, because that is the name the documents and the run's own config
 * line use. `fse26`/`rcaeval` hold the workflow input that exposes the knob, or `null` when
 * that benchmark cannot dispatch it at all — which is a fact about the criterion, not
 * bookkeeping: the kill criterion is an AND over the two benchmarks, so a knob that only
 * one side can dispatch has an undecidable other half.
 */
/**
 * Inputs that carry MORE THAN ONE flag, and the flags each is able to emit.
 *
 * `ranking_knobs` is the first, and it exists because of a HARD GITHUB LIMIT rather than a preference: a
 * `workflow_dispatch` accepts at most 25 `inputs`, naming the eight knobs one per input took the FSE'26
 * workflow to 30, and past 25 the file is not large but INVALID - the push-triggered validation run failed
 * and `POST .../dispatches` was refused with `HTTP 422`. The count is fenced in the block at the end of this
 * file; this table is the other half, because a shared input is the one shape that could hide a dispatch
 * from the table above.
 *
 * **The flags listed here are CLAIMS, and the guard checks each against the workflow's own code** with
 * `reaches()` before crediting it - so a `case` arm deleted from the workflow fails the guard rather than
 * quietly shrinking the dispatch set, which is the failure mode
 * `records every dispatch a workflow actually has` was written for.
 */
const SHARED_INPUTS: Readonly<Record<string, readonly string[]>> = {
  ranking_knobs: [
    '--trace-weight',
    '--topo-weight',
    '--collision-weight',
    '--prism-weight',
    '--prism-pooling',
    '--collapse-discount',
    '--suppress-idle-transients',
    '--suppress-near-zero-baseline-rise',
    // The anomaly composition reached this block in a previous revision, after the golden half had measured it.
    '--anomaly-trend-weight',
    '--anomaly-burst-weight',
    '--anomaly-cv-weight',
    '--anomaly-breadth-weight',
    '--anomaly-breadth-gate',
    // A previous revision: the self-time term, and it travels here for a reason that is not the composition's.
    // The RCAEval workflow is at GitHub's 25-input ceiling, so a term added after that ceiling has no
    // input of its own on the golden half — and a term measurable on one half only has an undecidable
    // other half, which is what `topo_discount`'s retirement record is about.
    '--self-time-weight',
    // A previous revision: the SCALE that weight reads, packed beside it because the two are one configuration — a
    // weight without its scope is a number that means two different statistics.
    '--self-time-scope',
    // A previous revision: the decisive-stability statistic, packed on the same rule and the same reason.
    '--stability-scope',
    // A previous revision: the tau propagation weight. Packed here because the workflow declares its 25 inputs
    // already, and it is the arm that makes the tau term measurable on the full corpus.
    '--tau-weight',
    // A previous revision: the latency floor's jurisdiction. Packed for the same ceiling reason; the FSE'26 half
    // is the one that carries per-edge latency records, so the golden half leaves it null.
    '--lat-floor-jurisdiction',
    // A previous revision: the credit SHAPE, packed for the same ceiling reason on the FSE'26 half.
    '--lat-credit-shape',
    // A previous revision: the baseline-shrink pseudocount, packed for the same ceiling reason.
    '--lat-baseline-shrink',
    // A previous revision: the entry fan-out-excess latency weight, packed for the same ceiling reason.
    '--fanout-latency-weight',
    '--ingress-abort-weight',
    // A previous revision: the log callee-transfer weight, packed for the same 25-input ceiling reason.
    '--log-transfer-weight',
    // A previous revision: the container filesystem-rise weight, packed for the same 25-input ceiling reason.
    '--filesystem-rise-weight',
    // A previous revision: the error containment order, on the failure-containment precedent — no profile needed, so
    // it can be dispatched and ablated on the same cache.
    '--error-containment',
    // A previous revision: a GUARD rather than a weight, and it travels in the packed block for the same reason —
    // the golden half has no input of its own to spend (25/25 used).
    '--suppress-zero-baseline-latency',
    // A previous revision: the log signal's SCALE, packed here for the ceiling's reason above — the golden half has no
    // input left to spend, and a scale measurable on one half only has an undecidable other half.
    '--log-normalisation',
    // A previous revision: the SECOND relational pass. Packed for the ceiling's reason, and it is the only one of the
    // two passes that can be dispatched at all — the containment order needs a corpus profile no dispatch may
    // name, and this one needs nothing but the case.
    '--failure-containment',
    // A previous revision: the READING that pass applies. Packed with it, because the two together are one experiment:
    // an ablation of the shape channel on a single cache is what separates it from the counts it re-attributes.
    '--failure-attribution',
    // A previous revision: the BAR that lets the direction term speak at all. It reaches FSE'26 for a reason the four
    // bars before it did not need one: they read numbers in the corpus's units, and `boundary` reads the
    // channel's own account of a case — one measured interface, fed from outside the graph — so it is
    // measurable on the corpus it was measured on rather than only on the golden half.
    '--failed-edge-gate-mode',
    // A previous revision: the trend-bonus ceiling. A shape flag rather than a weight, and packed for the same
    // reason — the golden half has no input left to spend.
    '--cap-trend-bonus-at-deviation',
    '--trace-skips-leader',
    // A previous revision: the internal/external symmetry mask. A ranking WEIGHT rather than a composition
    // coefficient, packed here for the reason the self-time term is: the golden half's input budget is full.
    '--victim-weight',
    // A previous revision: the BASE term's coefficient. Packed for the reason every post-ceiling knob is — the golden
    // half's 25-input budget is full — and it is the one weight in the sum that the formula used to carry as a
    // literal, so before this arm existed the term could not be ablated at all.
    '--self-anomaly-weight',
    // A previous revision: the DROP-deviation pair. Both travel in the packed block because the golden half's input
    // budget is full, and both are needed together — `log` without a ceiling is the #193 explosion.
    '--drop-deviation-mode',
    '--rise-ceiling',
    // A previous revision: PRISM's shape test imported as PRESENCE rather than as a score.
    '--dual-family-weight',
    // A previous revision: the membership's POPULATION. A membership is a constant, so it can only re-order a cell
    // whose family is a strict subset of the fleet — 144 measured that split (SockShop 15 → 18 on 14
    // candidates, TrainTicket unchanged on 68, FSE'26 byte-identical at every weight). The gate is the term
    // that makes the family selective at any fleet size, and it travels here for the reason every other
    // post-ceiling knob does: the golden half's 25-input budget is full.
    '--dual-family-gate',
    // A previous revision: the gate's OTHER axis — which fleet-relative comparison it applies. A MODE, not a number,
    // so it is parsed by its union's own guard and travels beside the gate it qualifies.
    '--dual-family-gate-mode',
    // A previous revision: the deduction's CLOSURE — the fourth field of a family that reached this block one member
    // per iteration. Packed for the reason the family's first three are: the golden half's 25-input budget is
    // full. A WORD rather than a number, so it travels through the block's own `case` guard.
    '--topo-closure',
    // A previous revision: the SET the ranking covers — packed for the reason every post-ceiling knob is here — and
    // the only entry in this block that is not a term of the score: it changes which nodes a rank can index into.
    '--pool-admission',
    // A previous revision: the deviation window's ANCHOR. Packed for the reason every post-ceiling knob is: the
    // golden half's 25-input budget is full. It is a WINDOW rather than a weight, and it belongs to the
    // composition because it re-defines the `max`, `min` and baseline every coefficient in that object is
    // computed from — a run that re-anchored the window without saying so would print an unattributable score.
    '--baseline-anchor',
    // A previous revision: the topological deduction and the channels it may act on. Packed for the reason every
    // post-ceiling knob is — the golden half's 25-input budget is full — and it returns here after its
    // predecessor was retired from the same budget: the ratio form was refused at every weight, the
    // deduction-of-response-channels form is the successor that made the same weight admissible.
    '--topo-discount',
    '--topo-discount-scope',
    // A previous revision: the deduction's GATE, which the topo-discount-scope benchmark note named and did not run. Packed on
    // the same rule as every post-ceiling knob — the golden half's 25-input budget is full — and it is the
    // third and last field of the deduction: the weight says HOW MUCH, the scope says WHICH CHANNELS, and the
    // gate says WHICH NODES, which is the only one of the three that can separate a symptom from a source.
    '--topo-discount-gate',
    // A previous revision: the guard's QUESTION reached this half after the census recorded it as unreachable —
    // see the `transientGuardTest` row's comment. Its `fse26` column read `null` on the strength of a
    // corpus fact that had never been measured, so this entry is not a new knob but a corrected reach.
    '--transient-guard-test',
    // A previous revision: the pod's LIFECYCLE. FSE'26-only, and packed for the reason every post-ceiling knob is —
    // this workflow is at its input budget. It is the first term whose evidence exists on one corpus only: the
    // RCAEval populations carry no pod-lifecycle channel, which is why this flag is absent from the RCAEval
    // half's block rather than merely unreached there.
    '--pod-state-weight',
    // A previous revision: the deduction's FIFTH question — on WHAT EVIDENCE an edge may carry an explanation. Packed
    // for the reason every post-ceiling knob is, and it is the member of this family whose measurement is the
    // reason the family exists: the channel the deduction reads is absent from RCABench's metric names
    // and the per-edge latency rise is the one measurement that encodes the same physical fact. The arm was
    // measured on THIS corpus (the topo-edge-explained benchmark note) and refused.
    '--edge-explained',
    // A previous revision: the label prior's PAIR, on THIS side. The same two flags also close the golden half's
    // `anomaly_knobs` block, and the pair appears in both for the reason the whole table exists: each list is the
    // dispatch surface of ONE workflow, and `declared()` reads them separately. Before this entry existed the
    // census recorded `fse26: null` beside both rows — the arm was unmeasurable on one half of a kill criterion
    // that is an AND over two benchmarks — and `run-fse26.ts` derives the history from the corpus it scores, so
    // the omission is closed rather than merely documented.
    '--label-prior-weight',
    '--label-prior-margin-gate',
    // A previous revision: the third name of that configuration. It joins THIS block rather than a new one because the
    // three are one arm — a price, the margin at which it may be spent, and the position it may spend it in — and
    // because the arm this flag exists to state is on this half: `tail` is the only word on the axis that keeps
    // `Top@1` by construction.
    '--label-prior-jurisdiction',
    // A previous revision: the pin's release policy. A previous revision made it the shipped engine default (`corroborated`)
    // and reachable on BOTH halves: FSE'26 names it as this input, the golden half packs it (`labelpriorheadpin=`).
    '--label-prior-head-pin',
  ],
  // The anomaly composition. One input for three knobs because the RCAEval workflow is AT the 25-input
  // budget and these three are one object — `deviation + w·trend + w·deviation·burst + w·cv`. The list is
  // checked flag by flag by `reaches()`, so a key dropped from the workflow's `case` block fails here.
  anomaly_knobs: [
    '--anomaly-trend-weight',
    '--anomaly-burst-weight',
    '--anomaly-cv-weight',
    '--anomaly-breadth-weight',
    '--anomaly-breadth-gate',
    '--self-time-weight',
    '--stability-scope',
    // A previous revision: the scale beside the weight, on the rule every entry here follows — a knob the golden half
    // cannot dispatch is an arm with an undecidable other side.
    '--self-time-scope',
    '--suppress-zero-baseline-latency',
    '--cap-trend-bonus-at-deviation',
    '--trace-skips-leader',
    '--victim-weight',
    // The base term's coefficient. It belongs to this block rather than to an input of its own for the reason
    // every entry here does — the golden half's input budget is full — and `reaches()` checks it against the
    // workflow's own `case` arm, so a key dropped from the block fails here rather than at dispatch time.
    '--self-anomaly-weight',
    '--drop-deviation-mode',
    '--rise-ceiling',
    '--dual-family-weight',
    '--dual-family-gate',
    // A previous revision: the gate's OTHER axis — which fleet-relative comparison it applies. A MODE, not a number,
    // so it is parsed by its union's own guard and travels beside the gate it qualifies.
    '--dual-family-gate-mode',
    // A previous revision: WHERE the deviation window is anchored — the whole series, or the segment before the
    // injection. It belongs to the anomaly composition because it re-defines the same `max`, `min` and
    // `baselineMean` the composition is computed from; it is a WINDOW, not a weight.
    '--baseline-anchor',
    // A previous revision: the topological deduction and its channel scope, packed into the GOLDEN half's input for
    // the reason every post-ceiling knob is here — this workflow is at 25/25.
    '--topo-discount',
    '--topo-discount-scope',
    // A previous revision: the gate, for the reason the two above are here.
    '--topo-discount-gate',
    // A previous revision: the deduction's CLOSURE, the family's fourth and last field. It travels in THIS block for
    // the reason the three above do — the golden half is at 25/25 — and it is the one member of the family that
    // is a WORD rather than a number, so the block's `case` arm guards it against a third name.
    '--topo-closure',
    // A previous revision: the pool, for the reason the four above are here.
    '--pool-admission',
    // A previous revision: the direction term's BAR, beside the weight it qualifies. The weight has had a top-level
    // input since a previous revision and was still unmeasurable on this half: the bar it is read against is an absolute
    // 300 fitted on FSE'26's millisecond injections, the goldens' latencies are seconds, so every case was refused
    // and the term read `WEIGHT_ZERO` on 734 of 735. Packed for the reason every post-ceiling knob is — 25/25.
    '--failed-edge-gate-mode',
    '--failed-edge-gate-share',
    // A previous revision: the deduction's FOURTH question — which way the movement travelled. Packed on the same
    // rule as every post-ceiling knob, and it is the first member of this family that is a RELATION between
    // two nodes rather than a property of one.
    '--topo-precedence',
    // A previous revision: the deduction's FIFTH question — on WHAT EVIDENCE an edge may carry an explanation. Packed
    // on the same rule as every post-ceiling knob, and it is the only member of the family this half can state
    // and the corpus cannot answer: the golden datapacks carry no span duration, so the edge array is absent and
    // the arm is inert here BY CONSTRUCTION rather than by weight. That is exactly why it must be dispatchable —
    // the golden half is the control that proves the FSE'26 reading is about the edge channel and not about the
    // deduction moving for a reason of its own.
    '--edge-explained',
    // A previous revision: the transient guard's QUESTION, packed on the same rule and for one further reason — the
    // guard consumes the injection boundary this half's cases carry and FSE'26's do not, so the knob has no
    // meaningful FSE'26 state to expose.
    '--transient-guard-test',
    // A previous revision: the label prior's PAIR — its price and the margin at which it may speak. Packed on the rule
    // every post-ceiling knob here follows (25/25), and the pair travels together for a reason the block has not
    // carried before: the weight alone is the arm that was REFUSED. A dispatch that could state one and not the
    // other would publish the ungated reading under the gated one's name, which is the exact defect this census's
    // `SHARED_INPUTS` comment calls "an arm with an undecidable other side".
    '--label-prior-weight',
    '--label-prior-margin-gate',
    // A previous revision: the same third name on the golden half. The block is at the 25-INPUT ceiling, which is the
    // rule every post-ceiling knob here follows — it is packed, and it is packed beside the pair it belongs to.
    '--label-prior-jurisdiction',
    // A previous revision: the `tail` head pin's release policy, packed for the same 25-input ceiling reason — the
    // shipped engine default moved to `corroborated` and the golden half's default has to be nameable so the arm
    // can be ablated here (`labelpriorheadpin=`).
    '--label-prior-head-pin',
  ],
};

const KNOBS: Readonly<
  Record<string, { flag: string; owner: string; fse26: string | null; rcaeval: string | null }>
> = {
  logWeight: {
    flag: '--log-weight',
    owner: 'the fse26-shipped-config-verdict benchmark note',
    fse26: 'log_weight',
    rcaeval: 'log_weight',
  },
  logMode: {
    flag: '--log-mode',
    owner: 'the fse26-metric-gap-verdict benchmark note',
    fse26: 'log_mode',
    rcaeval: null,
  },
  logSignalMode: {
    flag: '--log-signal-mode',
    owner: 'the fse26-result-attribution benchmark note',
    fse26: null,
    rcaeval: 'log_signal_mode',
  },
  logNormalisation: {
    // The SCALE the log signal is measured on, one axis out from which lines it admits (`logSignalMode`) and
    // how much weight they carry (`logWeight`). FSE'26-only on the dispatch surface: the golden workflow is at
    // GitHub's 25-input ceiling, so a scale enumerated after it has no input of its own there — `rcaeval: null`
    // is a statement about the surface, not about the field, which the golden CLI accepts all the same.
    // The log-volume-scale benchmark note owns the measurement.
    flag: '--log-normalisation',
    owner: 'the log-volume-scale benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  restartWeight: {
    // The restart-evidence term's weight: a service that logged a startup / restart signature after the
    // injection and none before it. Accepted by both parsers and reachable from neither workflow — the FSE'26
    // surface is at the 25-input ceiling and the golden surface at its own — so both halves are null and the
    // flag is listed in UNDISPATCHABLE_ON_RCAEVAL. The restart-evidence benchmark note owns the measurement.
    flag: '--restart-weight',
    owner: 'the restart-evidence benchmark note',
    fse26: null,
    rcaeval: null,
  },
  rankNormalization: {
    flag: '--no-rank-normalization',
    owner: 'the fse26-shipped-config-verdict benchmark note',
    fse26: 'no_rank_normalization',
    rcaeval: 'no_rank_normalization',
  },
  anomalyNormalizeNodeThreshold: {
    // The axis's POPULATION, one row down from its flag. Its owner is the audit that already registered
    // it as an un-covered separate axis ("below it, NEITHER rescale runs"), which is exactly the sentence
    // this row turns into a dispatchable value.
    flag: '--anomaly-normalize-threshold',
    owner: 'the rank-normalization-default-audit benchmark note',
    fse26: 'anomaly_normalize_threshold',
    rcaeval: 'anomaly_normalize_threshold',
  },
  metricRiseCeiling: {
    flag: '--rise-ceiling',
    // Two owners, because the axis was opened on one half and closed on the other: the fse26-metric-competition-verdict benchmark note
    // measured the ceiling there, and the drop-deviation-symmetry benchmark note is where the PAIR it belongs to (a symmetric drop
    // plus a ceiling) is measured on the golden half. The row is one because the knob is one.
    owner: 'the drop-deviation-symmetry benchmark note',
    fse26: 'rise_ceiling',
    rcaeval: 'anomaly_knobs',
  },
  metricFleetBaseline: {
    flag: '--fleet-baseline',
    owner: 'the fse26-metric-competition-verdict benchmark note',
    fse26: 'fleet_baseline',
    rcaeval: null,
  },
  failedEdgeWeight: {
    flag: '--failed-edge-weight',
    owner: 'the fse26-failed-edge-verdict benchmark note',
    fse26: 'failed_edge_weight',
    rcaeval: 'failed_edge_weight',
  },
  failedEdgeMode: {
    flag: '--failed-edge-mode',
    owner: 'the fse26-failed-edge-verdict benchmark note',
    fse26: 'failed_edge_mode',
    rcaeval: null,
  },
  failedEdgeMinRecords: {
    flag: '--failed-edge-min-records',
    owner: 'the fse26-failed-edge-verdict benchmark note',
    fse26: 'failed_edge_min_records',
    rcaeval: null,
  },
  failureContainmentScope: {
    // A previous revision: the REACH of the failure-flow order — `adjacent` (the engine's default, the neighbour-only
    // traversal), `global` (any caller/callee pair on a failing edge) and `global-measured` (`global`, with a
    // candidate the channel never measured refused). `fse26: null` is about the INPUT, not about the flag: the
    // packed `ranking_knobs` block is at its budget, so no dispatch can SELECT a scope, and the FSE'26 workflow
    // instead STATES `--failure-containment-scope global-measured` on the one invocation it runs. That is why the
    // row is here rather than nowhere: the flag is on the shipped command line, the artifact prints it, and the
    // ablation pole is dispatched by running the runner locally with `adjacent`. It is a row of its own because
    // the three states are three POPULATIONS of pairs rather than three magnitudes — a dispatch that could name a
    // weight here would be naming something the pass does not have.
    flag: '--failure-containment-scope',
    owner: 'the failure-containment-reach benchmark note',
    fse26: null,
    rcaeval: null,
  },
  failedEdgeFirst: {
    // A previous revision: the PARTITION of the ranking into the nodes the failed edge charged and the rest. A ranking
    // knob the FSE'26 runner accepts, and one no dispatch can state — the packed block that carries the direction
    // term's configuration is at its input budget, the same statement the credit below makes. Unlike every row in
    // this family it is not a weight but an ORDER, which is exactly why it is a row: the arm is refused at the
    // reading it was measured at (the failed-edge-jurisdiction benchmark note), and the only way to re-measure a refused
    // order is to be able to ask for it.
    flag: '--failed-edge-first',
    owner: 'the failed-edge-jurisdiction benchmark note',
    fse26: null,
    rcaeval: null,
  },
  failedEdgeFirstScope: {
    // The MEMBERSHIP rule that partition ranks first — `credited` (the nodes whose own outbound call failed) or
    // `unexplained` (the nodes whose inbound failures outnumber their outbound, i.e. the sources rather than the
    // relays). Same surface as the switch above; a separate row because it is a separate axis, and the record
    // measured the two poles disagreeing on 12 of 12 synthetic relay cases — one row would have let a dispatch
    // name a switch whose meaning it never chose.
    flag: '--failed-edge-first-scope',
    owner: 'the failed-edge-jurisdiction benchmark note',
    fse26: null,
    rcaeval: null,
  },
  failedEdgeCredit: {
    // The CREDIT the bar scales, appended in a previous revision beside the bar it multiplies. Named on every
    // artifact and accepted by the runner, but the packed `anomaly_knobs` block is at its input budget, so no
    // dispatch can state it yet — the row is `rcaeval`-null for the same reason `failedEdgeMinRecords` above is,
    // which is a statement about the surface and not about the field.
    flag: '--failed-edge-credit',
    owner: 'the failed-edge-evidence-gate benchmark note',
    fse26: null,
    rcaeval: null,
  },
  failedEdgeMutualRule: {
    // The MUTUAL-PAIR rule of the direction channel, appended in a previous revision beside the credit. Accepted by
    // the runner and named unconditionally on every artifact, but the packed `anomaly_knobs` block is at its
    // input budget, so no dispatch can state it yet — `rcaeval`-null for the same reason the credit above is.
    flag: '--failed-edge-mutual-rule',
    owner: 'the failed-edge-evidence-gate benchmark note',
    fse26: null,
    rcaeval: null,
  },
  failedEdgeOverrideRule: {
    // The OVERRIDE rule of the direction channel, appended in a previous revision beside the mutual-pair rule. Accepted
    // by the runner and named unconditionally on every artifact, but the packed `anomaly_knobs` block is at its
    // input budget, so no dispatch can state it yet — `rcaeval`-null for the same reason the two above are.
    flag: '--failed-edge-override-rule',
    owner: 'the failed-edge-evidence-gate benchmark note',
    fse26: null,
    rcaeval: null,
  },
  failedEdgeGateMode: {
    // The weight's OTHER axis, and the one that decided whether the term could act on the golden half at all:
    // `absolute` is the 300 fitted on FSE'26's injection strength, `fleet` a share of each case's own champion.
    //
    // This row was `fse26`-null until the `boundary` mode existed, and the reason it recorded was sound for the
    // four bars it had: each of them reads a number in the corpus's units, so FSE'26 — which IS those units —
    // needed no input. `boundary` reads no number at all: it reads how many interfaces the channel measured and
    // whether their traffic entered from outside the graph, which are properties of any case, so the mode has to
    // be dispatchable on the corpus it was measured on (1 136 against 1 073, 64 repairs, one regression —
    // The failed-edge-gate benchmark note).
    flag: '--failed-edge-gate-mode',
    owner: 'the failed-edge-gate benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  failedEdgeGateShare: {
    // The share the FLEET and EVIDENCE bars are made of — a fraction of the case's champion rise at one and of
    // a failure fraction at the other. Read only at those two, which is why it can ship at 0.5 without moving
    // anything: the shipped bar is the constant. `margin` used to read it too, which made its own default
    // (`DEFAULT_FAILED_EDGE_MARGIN_SHARE`, 0.3) unreachable — the field is always populated at construction —
    // and that is why `failedEdgeMarginShare` exists as a separate option (a previous revision).
    flag: '--failed-edge-gate-share',
    owner: 'the failed-edge-gate benchmark note',
    fse26: null,
    rcaeval: 'anomaly_knobs',
  },
  latWeight: {
    flag: '--lat-weight',
    owner: 'the fse26-latency-term-verdict benchmark note',
    fse26: 'lat_weight',
    rcaeval: 'lat_weight',
  },
  latencyMagnitudeWeight: {
    // A previous revision/545: the candidate's own latency-90 level rise read as a magnitude rather than a share;
    // enrolled at 0.2 in 545 (719/735 = 97.82 %). Accepted by both parsers, reachable from neither workflow (the
    // golden surface is at the 25-input ceiling and the FSE'26 packed block has no spare input), so both
    // dispatch fields are null and the flag is listed in UNDISPATCHABLE_ON_RCAEVAL.
    // The latency-magnitude benchmark note owns the measurement.
    flag: '--latency-magnitude-weight',
    owner: 'the latency-magnitude benchmark note',
    fse26: null,
    rcaeval: null,
  },
  tauWeight: {
    // A previous revision: the Deng-Yu tau propagation-support weight, wired on the scoring engine in iteration
    // 495 behind an opt-in weight that ships at 0. Packed into the FSE'26 ranking_knobs block because the
    // FSE'26 workflow declares 25/25 inputs; no RCAEval half yet, the golden corpus lacks traceEdgeLatency.
    flag: '--tau-weight',
    owner: 'the tau-scoring-term benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  latMinRise: {
    flag: '--lat-min-rise',
    owner: 'the fse26-latency-term-verdict benchmark note',
    fse26: 'lat_min_rise',
    rcaeval: 'lat_min_rise',
  },
  latFloorJurisdiction: {
    // A previous revision: where the calibrated latency floor applies. Dispatched on the FSE'26 half only —
    // the golden RCAEval view carries edgeLatency as an empty array on every cell, so the term is inert
    // there (exempted in `reported-config.ts`).
    flag: '--lat-floor-jurisdiction',
    owner: 'the latency-floor-jurisdiction benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  latCreditShape: {
    // A previous revision: the shape of the latency credit (linear | convex). Dispatched on the FSE'26 half
    // only — the golden RCAEval runner reads the engine default (linear), the shape every published cell
    // was measured under.
    flag: '--lat-credit-shape',
    owner: 'the latency-credit-shape benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  latBaselineShrinkMs: {
    // A previous revision: the latency credit's baseline-shrink pseudocount in ms. Dispatched on the FSE'26 half
    // only — the golden RCAEval runner reads the engine default 0 (off).
    flag: '--lat-baseline-shrink',
    owner: 'the latency-baseline-shrink benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  fanoutLatencyWeight: {
    // A previous revision: the entry fan-out-excess latency weight. Dispatched on the FSE'26 half only — the
    // golden RCAEval loader emits no traceEdgeLatency rows, so the golden runner reads the engine default 0.
    flag: '--fanout-latency-weight',
    owner: 'the fanout-latency-excess benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  ingressAbortWeight: {
    // A previous revision: the ingress-abort evidence weight. Dispatched on the FSE'26 half only — the golden
    // RCAEval runner reads the engine default 0 and the term is calibrated on FSE'26 caller metrics.
    flag: '--ingress-abort-weight',
    owner: 'the ingress-abort-evidence benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  logTransferWeight: {
    // A previous revision: the log callee-transfer weight. Dispatched on the FSE'26 half only — it reads the
    // per-edge latency channel, which the golden RCAEval loader emits empty and the engine default leaves off.
    flag: '--log-transfer-weight',
    owner: 'the log-callee-transfer benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  filesystemRiseWeight: {
    // A previous revision: the container filesystem-rise weight. Dispatched on the FSE'26 half only — it reads the
    // container usage channel and its measured locality, which the engine default leaves off.
    flag: '--filesystem-rise-weight',
    owner: 'the filesystem-rise benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  licenseByExcursion: {
    // A previous revision: the excursion LICENCE on the containment pass — a silent-interface pair may be inverted
    // when the callee resolves above the noise floor. Like the pass itself it needs the fault-free band to
    // speak, so no workflow input maps onto it and both dispatch fields are null: an arm that flips it is built
    // on the elimination study, not published as a workflow cell. The containment-order benchmark note owns the reading.
    flag: '--license-by-excursion',
    owner: 'the containment-order benchmark note',
    fse26: null,
    rcaeval: null,
  },
  poolMetricPenaltyWeight: {
    flag: '--pool-penalty',
    owner: 'the fse26-pool-penalty-verdict benchmark note',
    fse26: 'pool_penalty',
    rcaeval: 'pool_penalty',
  },
  stabilityWeight: {
    flag: '--stability-weight',
    owner: 'the fse26-cv-screen benchmark note',
    fse26: 'stability_weight',
    rcaeval: 'stability_weight',
  },
  suppressZeroBaselineLatency: {
    flag: '--suppress-zero-baseline-latency',
    owner: 'the fault-type-identification benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  capTrendBonusAtDeviation: {
    flag: '--cap-trend-bonus-at-deviation',
    owner: 'the zero-baseline-transport benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  traceSkipsLeader: {
    // The trace vote's leader mask. A PRECONDITION on one binary term rather than a value: it decides whether the
    // unit is paid to a candidate that is already the cell's largest anomaly, measured on the blocking cell
    // (`[trace-vote] votes=20 hits=15 ... wrong=5 decisive=5`) and opt-in until the nine cells price it.
    flag: '--trace-skips-leader',
    owner: 'the trace-vote benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  dropDeviationMode: {
    flag: '--drop-deviation-mode',
    owner: 'the drop-deviation-symmetry benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  baselineAnchor: {
    // The WINDOW the deviation is measured between, one depth below the drop mode's own axis: the mode
    // decides how a direction becomes a number, this decides which samples that number is measured on.
    flag: '--baseline-anchor',
    owner: 'the baseline-anchor benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  transientGuardTest: {
    // The guard's QUESTION, one level above the anchor: the anchor decides which samples a deviation is
    // measured on, this decides whether a channel is evidence at all.
    //
    // This row read `fse26: null` and its justification was a CORPUS FACT asserted in a comment — *"that
    // corpus carries no injection boundary in the units this test splits on, so the fallback would be the
    // shipped statistic on every case"* — and nobody had measured it. The loader rebuilds every series'
    // timestamps from the bridge's compact `{start, step, values}` form and forwards the case's own
    // `injectTimeMs`; those are the two inputs `levelPermanence` reads, so the boundary may well be
    // placeable there and the "unreachable" row may have been hiding an unmeasured axis behind a plausible
    // sentence. Mirrored now so a dispatch can settle it; the value is unchanged either way, because the
    // row is about REACH and not about a shipped default.
    flag: '--transient-guard-test',
    owner: 'the transient-guard-test benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  selfAnomalyWeight: {
    // The BASE term's coefficient — the one weight the formula used to carry as a literal, and therefore the
    // only term in the sum no arm could state. A dispatch can now ask for its ablation (0) or for any other
    // share of the score the anomaly itself should carry, on both halves, because the base-term-price benchmark note's
    // reading is an AND over them.
    flag: '--self-anomaly-weight',
    owner: 'the base-term-price benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  dualFamilyWeight: {
    flag: '--dual-family-weight',
    owner: 'the re3-quiet-truth benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  dualFamilyGate: {
    // The term's second axis, and the one its own enrolment exposed: WHO is paid the bonus, not how much.
    // Owner is the audit the term came from, because the gate's numbers are that audit's the earlier record.
    flag: '--dual-family-gate',
    owner: 'the re3-quiet-truth benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  dualFamilyGateMode: {
    // The gate's own DENOMINATOR: the fleet's best joint candidate (`min`) or each family's champion
    // (`channel`). Two statements about a fleet, so two values rather than a number.
    flag: '--dual-family-gate-mode',
    owner: 'the dual-family-gate benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  podStateWeight: {
    // The pod's LIFECYCLE, which is the one evidence class the level guards cannot read: a counter that is
    // zero until the kill, a readiness flag that returns to 1, a categorical phase. FSE'26-only, and
    // `rcaeval: null` says why — the RCAEval corpora carry no pod-lifecycle channel, so a row claiming that
    // half would describe a knob the golden runner has nothing to pass it to.
    flag: '--pod-state-weight',
    owner: 'the pod-state-term benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  labelPriorWeight: {
    // The only term whose input is not the case's telemetry: a frequency over the deployment's LABELLED past
    // incidents, estimated leave-one-out over the case's own candidate set. BOTH halves, since a previous revision:
    // `run-fse26.ts` derives the history from the corpus it scores (`fse26-label-history.ts`), so the row carries
    // `ranking_knobs` rather than the `fse26: null` that recorded the gap and was the second of the two items
    // The label-prior benchmark note left open.
    flag: '--label-prior-weight',
    owner: 'the label-prior benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  labelPriorMarginGate: {
    // The term's second axis: the engine's own `top1 − top2`, read BEFORE the term is added. A margin rather than a
    // share, because a score gap is not bounded above across terms — so the flag's domain is "non-negative" and not
    // [0, 1], and a negative gate would admit the prior precisely where the head is undecided.
    flag: '--label-prior-margin-gate',
    owner: 'the label-prior benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  labelPriorJurisdiction: {
    // The term's THIRD axis, and the first on this surface whose values differ by POSITION rather than by price:
    // `everywhere` sums the prior with the rest of the ranking, `tail` clamps the head of the order the engine would
    // report without it. Both halves, because the arm it exists to state is the one that survives the kill
    // criterion's FSE'26 half (`Top@1` invariant by construction) and the golden half is the AND's other side.
    flag: '--label-prior-jurisdiction',
    owner: 'the label-prior benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  labelPriorHeadPin: {
    // A previous revision: the `tail` pin's release policy — `always` (the pre-520 pin) or `corroborated` (released when
    // the fused head carries a saturated entrance-scope term, OR since a previous revision when the pinned silent head
    // is unseen and still inside the fused top-10 window). The engine default moved to `corroborated` in 535:
    // FSE'26 dispatches it as its own input, the golden half through the packed `anomaly_knobs` block
    // (`labelpriorheadpin=<word>`), because that workflow's 25-input ceiling is full.
    flag: '--label-prior-head-pin',
    owner: 'the label-prior benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  victimWeight: {
    flag: '--victim-weight',
    owner: 'the prism-symmetry-mask benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  emissionWeight: {
    // The collision source's own emission, in errors per REQUEST — the one quantity in the fusion that is a rate
    // rather than a ratio. OFF at 0, and the arm that measured it is the emission-intensity benchmark note, which is
    // also where the refusal is: +9 on RE3:SockShop against −3, −2, −1 and −1 on four other cells.
    flag: '--emission-weight',
    owner: 'the emission-intensity benchmark note',
    fse26: null,
    rcaeval: null,
  },
  selfTimeWeight: {
    flag: '--self-time-weight',
    owner: 'the transient-guard-window benchmark note',
    // BOTH halves through a PACKED block, and each spells the key its own block's style: the FSE'26 parser
    // is a `name=value` map (`self_time_weight`), the RCAEval one a short-key map (`selftime`, beside
    // `trend`/`burst`/`cv`/`breadth`/`gate`) because its input budget is full.
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  selfTimeScope: {
    flag: '--self-time-scope',
    owner: 'the self-time-share benchmark note',
    // The same two packed blocks as the weight it belongs to, and for the same reason: the pair has to be
    // dispatchable on BOTH halves or the arm has an undecidable side. The self-time-share benchmark note refused the
    // `absolute` share on the golden half; a scope the FSE'26 half alone could state would leave that refusal
    // untestable where it was made.
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  stabilityScope: {
    flag: '--stability-scope',
    owner: 'the stability-dispersion benchmark note',
    // Both packed blocks, on `selfTimeScope`'s rule and for its reason: the weight and the statistic it
    // multiplies are a pair, and an arm whose scope only one half could state has an undecidable other half.
    // The two fleet words are separate members rather than a boolean because the mechanism control — peers
    // with no family binning — has to be dispatchable or it is not a control.
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  temporalWeight: {
    flag: '--temporal-weight',
    owner: 'the fse26-onset-verdict benchmark note',
    fse26: 'temporal_weight',
    rcaeval: 'temporal_weight',
  },
  onsetShape: {
    flag: '--onset-shape',
    owner: 'the fse26-onset-verdict benchmark note',
    fse26: 'onset_shape',
    rcaeval: 'onset_shape',
  },
  collisionWeight: {
    flag: '--collision-weight',
    owner: 'the re3-fault-ceiling benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'collision_weight',
  },
  topoWeight: {
    flag: '--topo-weight',
    owner: 'the fse26-metric-competition-verdict benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'topo_weight',
  },
  topoDiscount: {
    flag: '--topo-discount',
    // The owner changed with the FORM. The ratio form was refused (RE1 83.47 → 68.53 at ρ = 0.25, three of
    // TrainTicket's five injected services to exactly zero) and its input was retired to the 25-input budget;
    // the successor is a DEDUCTION of the anomaly a callee can account for, restricted to the response
    // channels a call boundary carries. That restriction is what makes the same weight admissible, so the
    // document that owns the value is the one that owns the restriction.
    owner: 'the topo-discount-scope benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'topodiscount',
  },
  topoDiscountScope: {
    flag: '--topo-discount-scope',
    owner: 'the topo-discount-scope benchmark note',
    // A knob of its own rather than a second meaning for the weight: the weight says HOW MUCH of an explained
    // anomaly is deducted, the scope says WHICH anomalies a callee may explain, and `all` exists so the
    // scope's contribution can be measured against the form that was refused.
    fse26: 'ranking_knobs',
    rcaeval: 'toposcope',
  },
  topoDiscountGate: {
    flag: '--topo-discount-gate',
    // Its own document, because the question moved: the topo-discount-scope benchmark note named the arm, and
    // the anomaly-space benchmark note supplied the number that made it the remaining one — at rho = 1 the ungated
    // operator reads 635/735 with three cells down a case or two each, and a weight cannot separate the gains
    // from the losses because it moves both in the same direction. Neither of those owns the operator, its
    // inertness proof, or the three predictions the arm will be read against.
    owner: 'the topo-discount-gate benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'topodiscountgate',
  },
  topoClosure: {
    flag: '--topo-closure',
    // Its own document, because the question is not the deduction's weight, gate or scope: those ask HOW MUCH,
    // WHETHER and THROUGH WHICH CHANNEL, and this asks HOW the explanations are added up. The topo-share benchmark note
    // The earlier record named the population that makes it a question — a node that calls everything and is called by
    // nothing, whose anomaly is an aggregate of its fan-out — and the topo-closure benchmark note owns the operator, its
    // relation to the influx balance, and the ablation the two closures are measured on.
    owner: 'the topo-closure benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'topoclosure',
  },
  topoEdgeRise: {
    flag: '--edge-explained',
    // The deduction's FIFTH question, and the fifth document, for the reason the closure and the precedence
    // have their own: the four fields above ask HOW MUCH, WHETHER, THROUGH WHICH CHANNEL and WHEN; the closure
    // asks HOW the explanations add up; this asks on WHAT EVIDENCE an edge is allowed to carry one at all —
    // specifically whether the per-edge latency rise the corpus DOES measure can stand in for the response
    // channel it does not. The topo-edge-explained benchmark note owns the two forms, the admission census over 71 560
    // measured edges, and the refusal.
    //
    // BOTH halves, unlike `topoPrecedence`, and the asymmetry is the point: the axis FIRES on FSE'26 (10 227
    // admitted edges at theta = 2) and is INERT on the golden corpus, whose datapacks carry no span duration
    // and therefore no edge array. An axis only the firing half could name would leave the other half's
    // zero as an assumption, and inertness is the one thing an ablation has to MEASURE on this operator —
    // four refusals have already been mistaken for one.
    owner: 'the topo-edge-explained benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  topoPrecedence: {
    flag: '--topo-precedence',
    // The deduction's FOURTH question, and its own document for the reason the closure has one: the three
    // fields above ask HOW MUCH, WHETHER and THROUGH WHICH CHANNEL, the closure asks HOW the explanations add
    // up, and this asks WHEN. The topo-precedence benchmark note owns the operator, the six-case population it is for,
    // and the monotonicity proposition that bounds what an arm can cost.
    //
    // FSE'26 is deliberately `null`: the deduction is measured INERT on that corpus (two dispatches, 25 of 25
    // fault types identical), so a knob there would be a second place to keep in sync with no question it can
    // answer. That is a scope decision resting on an observed zero rather than on an omission, and the
    // document says so in its own the earlier record.
    owner: 'the topo-precedence benchmark note',
    fse26: null,
    rcaeval: 'anomaly_knobs',
  },
  calleeResourcePromotion: {
    // A previous revision: the callee-promotion arm (a corroborated callee ahead of an uncorroborated head). Accepted
    // by the runner and named unconditionally on every artifact, but the packed `anomaly_knobs` block is at its
    // input budget, so no dispatch can state it yet — `rcaeval`-null for the same reason the failed-edge rules
    // above are. The resource-corroboration benchmark note owns the statistic and the arm.
    flag: '--callee-resource-promotion',
    owner: 'the resource-corroboration benchmark note',
    fse26: null,
    rcaeval: null,
  },
  poolAdmission: {
    flag: '--pool-admission',
    // Its own document, and the first knob on this surface that is not a coefficient of the ranking at all: it
    // decides which SET the ranking is a ranking OF. The pool-admission benchmark note owns the filter's history, the
    // twelve published misses that made it visible, and the two readings it names.
    owner: 'the pool-admission benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'pooladmission',
  },
  traceWeight: {
    flag: '--trace-weight',
    owner: 'the rank-collapse-falsified benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'trace_weight',
  },
  prismWeight: {
    flag: '--prism-weight',
    owner: 'the fusion-routing-verdict benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'prism_weight',
  },
  prismPooling: {
    flag: '--prism-pooling',
    owner: 'the prism-pooling-axis benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'prism_pooling',
  },
  collapseDiscount: {
    flag: '--collapse-discount',
    owner: COMMENT_ONLY,
    fse26: 'ranking_knobs',
    rcaeval: 'collapse_discount',
  },
  suppressIdleTransients: {
    flag: '--suppress-idle-transients',
    owner: 'the near-zero-rise-suppression-falsified benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'suppress_idle_transients',
  },
  suppressNearZeroBaselineRise: {
    flag: '--suppress-near-zero-baseline-rise',
    owner: 'the near-zero-rise-suppression-falsified benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'suppress_near_zero_baseline_rise',
  },
  // The demand guard. `fse26: null` and it is a MEASURED null rather than an unbuilt mirror: this corpus
  // carries no member of the family at all — `grep -c 'workload='` over run 34928980425's dump is **0** across
  // 7781 service lines — so an input there would be a knob no case could vary, which is the shape
  // the dispatch-surface-audit benchmark note calls a knob only a commit can turn, inverted. The FLAG exists on that runner
  // (and is exercised by its parser test), so a future corpus that does carry the family is ablatable
  // without a second change; what is absent is a dispatch input that could never change a number.
  suppressDemandMetrics: {
    // The NEGATED pole, on `rankNormalization`'s rule: the guard ships ON, so the reachable state is the one an
    // ablation asks for, and the positive spelling restates the default. Registering the positive form would
    // have recorded a flag the workflow cannot emit as the knob's own name.
    flag: '--no-suppress-demand-metrics',
    owner: 'the rcaeval-local-harness benchmark note',
    fse26: null,
    rcaeval: 'suppress_demand_metrics',
  },
  anomalyTrendWeight: {
    flag: '--anomaly-trend-weight',
    owner: 'the anomaly-composition benchmark note',
    // Both halves, because the kill criterion is an AND: a candidate measured only where its evidence is
    // newest would leave the other half undecidable — the defect `topoDiscount`'s table entry records.
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  anomalyBurstWeight: {
    flag: '--anomaly-burst-weight',
    owner: 'the anomaly-composition benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  anomalyCvWeight: {
    flag: '--anomaly-cv-weight',
    owner: 'the anomaly-composition benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  anomalyBreadthWeight: {
    // The channels-moved term: `(Σd)²/Σd² − 1` times its weight, added to a service's `max`. OFF at 0.
    flag: '--anomaly-breadth-weight',
    owner: 'the anomaly-composition benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  anomalyBreadthGate: {
    // The contender gate: the bonus is paid only to nodes within this fraction of the fleet's best. 0 = no
    // gate, which is what the ungated nine-cell reading and the ungated FSE'26 pair were taken under.
    flag: '--anomaly-breadth-gate',
    owner: 'the anomaly-composition benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: 'anomaly_knobs',
  },
  // A previous revision: the outlier baseline. A weight and the SELECTION of which of two aggregates it reads, and
  // the pair is the whole axis: the term scores a service by how rarely its pre-injection windows depart from
  // their own centre, and `rarest` (the paper's `min` over channels) and `dominant` (the reading this engine's
  // fused candidate implies) are different rules rather than two spellings of one.
  //
  // `fse26: null` and `rcaeval: null` are facts about the dispatch surfaces, not about the field: both runners
  // accept the flags and both carry them on the configuration line, so a run that sets them is attributable.
  // Neither workflow can ask for them — the golden half is at GitHub's 25-input ceiling and the FSE'26 half's
  // packed block is the one its own census caps — which is what puts the two flags in
  // `UNDISPATCHABLE_ON_RCAEVAL` rather than in a dispatch nobody can issue.
  faultFreeWeight: {
    flag: '--fault-free-weight',
    owner: 'the architecture-audit-265 benchmark note',
    fse26: null,
    rcaeval: null,
  },
  faultFreeSelection: {
    flag: '--fault-free-selection',
    owner: 'the architecture-audit-265 benchmark note',
    fse26: null,
    rcaeval: null,
  },
  containmentOrder: {
    // The containment pass. Unreachable from BOTH benchmark workflows for the reason the profile it reads is:
    // the excursion is measured against the fault-free band, so the switch without the band is a no-op and a
    // dispatch that could set it could believe it had measured something. The arm is stated on the elimination
    // study's workflow, which builds the profile itself, and the corpus measurement is the containment-order benchmark note.
    flag: '--containment-order',
    owner: 'the containment-order benchmark note',
    fse26: null,
    rcaeval: null,
  },
  containmentMargin: {
    flag: '--containment-margin',
    owner: 'the containment-order benchmark note',
    fse26: null,
    rcaeval: null,
  },
  containmentScale: {
    // The UNIT the containment pass compares a pair in. A knob rather than an operational option because it is
    // FORWARDED to the engine (the partition this file shares with `NON_ENGINE_OPTION_KEYS` is about forwarding,
    // not about arithmetic), and unreachable from any dispatch INPUT for the reason the band it needs is: the
    // `rcaeval-re1-band` job passes it as a literal in one step, beside the band flag, so the arm exists in the
    // workflow text and in no input a user can set. The cell-band benchmark note owns the measurement.
    flag: '--containment-scale',
    owner: 'the cell-band benchmark note',
    fse26: null,
    rcaeval: null,
  },
  containmentSourceScreen: {
    // Whether the containment pass asks its CALLEE to be a source. A knob on the containmentScale rule: it is
    // FORWARDED to the engine, and unreachable from any dispatch INPUT because the dedicated `rcaeval-re1-source`
    // job passes it as a literal in one step, beside the band flag. The cell-band benchmark note owns the measurement.
    flag: '--containment-source-screen',
    owner: 'the cell-band benchmark note',
    fse26: null,
    rcaeval: null,
  },
  errorContainment: {
    // A previous revision: the error-channel mirror of the containment order. It needs no corpus profile (the failing
    // edges and both error-rate channels are case-local), so a dispatch can state it inside the packed
    // `ranking_knobs` block. Ships ON for the FSE'26 runner, OFF in the engine; The error-containment-order benchmark note.
    flag: '--error-containment',
    owner: 'the error-containment-order benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  failureContainment: {
    // The SECOND relational pass, and unlike the containment order it needs no corpus artifact — so it is the one
    // of the two a dispatch can state, and it travels in the packed `ranking_knobs` block on the FSE'26 half. The
    // golden half cannot name it (no input left under GitHub's 25-input ceiling, the reason every late knob is
    // packed rather than given an input), so the axis is FSE'26-only until that surface changes.
    flag: '--failure-containment',
    owner: 'the containment-order benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  failureAttribution: {
    // The reading that pass applies: `shape` charges a rise that arrived on a request shape the edge never
    // carried to the CALLER, `counts` charges every counted rise where the count says it lands. It rides in the
    // same packed block as its parent, because the pair IS the experiment -- the attribution is only measurable
    // against the counts it re-attributes, on one cache.
    flag: '--failure-attribution',
    owner: 'the containment-order benchmark note',
    fse26: 'ranking_knobs',
    rcaeval: null,
  },
  fusionCeiling: {
    flag: '--fusion-ceiling',
    owner: NOT_A_RANKING_KNOB,
    fse26: null,
    rcaeval: null,
  },
};

/**
 * The knobs whose option name is NOT derivable from their flag.
 *
 * Five, by three different mechanisms, and only the first two were found by hand — the
 * guard found the rest:
 *
 * 1. a `metric` prefix: `--rise-ceiling` -> `metricRiseCeiling`,
 *    `--fleet-baseline` -> `metricFleetBaseline`;
 * 2. an abbreviation: `--pool-penalty` -> `poolMetricPenaltyWeight`;
 * 3. a NEGATED pole: `rankNormalization` is reached by `--no-rank-normalization`, because
 *    the FSE'26 parser exposes only the negated switch (the RCAEval runner has both poles).
 *
 * The fifth is a fourth mechanism and the smallest of them: the flag says what the value
 * does (`--anomaly-normalize-threshold`) while the field says what it counts
 * (`anomalyNormalizeNodeThreshold`), so one word separates them. The engine's field is the
 * one that survives, because a reader meeting the value in `TopologyFaultGraphConfig` needs
 * to know it is a NODE count rather than a score, and the flag is the shorter spelling a
 * dispatcher types. Recorded rather than renamed for the reason every other entry is: the
 * rename would move a shipped field to satisfy a matcher.
 *
 * All four mechanisms are measured and rejected, and all of them are invisible to a search for
 * their input name — the trap this census exists to close. Recorded as an exact set, so a
 * NEW non-derivable name fails here and has to be added deliberately.
 */
const NON_DERIVABLE_OPTIONS: readonly string[] = [
  'anomalyNormalizeNodeThreshold',
  // A previous revision: the flag names the pseudocount's unit (`--lat-baseline-shrink`), the field carries it
  // (`latBaselineShrinkMs`), so the camel case of one does not reach the other.
  'latBaselineShrinkMs',
  // A previous revision, and a FIFTH mechanism: an abbreviation of the axis rather than of the flag. The flag names
  // the question (`--edge-explained`) and the field names the quantity that answers it (`topoEdgeRise`), so no
  // camel-casing of one reaches the other. Recorded rather than renamed for the reason every other entry is —
  // the flag is what a dispatcher types and the field is what a reader meets in `TopoDeductionInput`.
  'topoEdgeRise',
  // The third `no-` prefix: a guard that ships ON is spelled by its NEGATION, so the flag's own camel case
  // (`noSuppressDemandMetrics`) is not the option's name. `rankNormalization` was the first, and the shape is
  // now common enough that a reader meets it rather than deriving it.
  'suppressDemandMetrics',
  'metricFleetBaseline',
  'metricRiseCeiling',
  'poolMetricPenaltyWeight',
  'rankNormalization',
];

/**
 * The ranking knobs BOTH benchmarks can dispatch.
 *
 * The kill criterion's two halves live on two benchmarks, so this set is the set of axes
 * whose criterion is decidable by dispatch at all. It was one element long when it was
 * first written — the knob added for the stability candidate — and grew to five when the
 * four knobs both runners accepted were exposed on the RCAEval side.
 *
 * `logSignalMode` is the sixth, and it arrived by a different route than a workflow input:
 * the RCAEval RUNNER accepted `--log-signal-mode` all along but parsed it against a
 * hand-written two-member list, so four of the six members of `LogSignalMode` — including
 * `all` — were silently replaced by `count`. The input could not be added until the
 * vocabulary was the engine's, which is why the two changes travel together: a dispatch
 * that names a mode the runner would discard is worse than no dispatch at all.
 *
 * It is also the member that exposes a second join this table was missing, which
 * {@link AXIS_OF_OPTION} records: the two runners spell one engine axis twice.
 *
 * ## The latency trio, and what their arrival changed (a previous revision)
 *
 * `latWeight`, `latMinRise` and `poolMetricPenaltyWeight` were the three rows whose `rcaeval` was
 * `null` while the artifact PRINTED all three — the runner declared them, defaulted them from the
 * engine's own constants, forwarded them and named them on every configuration line, and no branch
 * of its parser wrote any of them. So the golden half of the kill criterion could not move the
 * largest weight in the ranking, and the line asserted a configuration no dispatch could state.
 *
 * They are the members whose `rcaeval` became non-null together, and the reason they had to is the
 * INTERACTION the earlier record of the latency-channel-views benchmark note measures: the floor and the corpus move no
 * published cell on their own and two of them together, so a half that can vary one of the two
 * cannot measure the effect either has. The axis itself (`latencyView`) is operational rather than
 * a knob, so it has a reason in {@link OPERATIONAL_OPTIONS} instead of a row here.
 *
 * ## `anomalyNormalizeNodeThreshold`, and why the flag alone was not the axis (a previous revision)
 *
 * `rankNormalization` was already dispatchable on both halves, and that turned out to describe the
 * axis without deciding it: the engine reads the flag only at or above
 * `ANOMALY_NORMALIZE_NODE_THRESHOLD` nodes, and on the golden corpus those two sides are exactly the
 * small systems (487 of 735 cases, all ≤ 15 nodes) and the large one (248, 63–69). So a reader of the
 * register's `rankNormalization ON — never revert` verdict had one boolean and no way to say which
 * cases it had acted on, and the half it could not vary was the larger one. The count became a field
 * on `TopologyFaultGraphConfig` and an input on both workflows, which is what puts it in this list:
 * **a flag whose population is fixed is a flag measurable on the population somebody else chose.**
 *
 * ## And the mirror, which took it from ten to eighteen (a previous revision)
 *
 * The dispatch-surface-audit benchmark note's Finding 6 found eight knobs the GOLDEN parser accepted, the runner
 * carried, `formatSignalLine` named on every artifact — and no dispatch could state. It closed them on the
 * golden side and registered the mirror as a task, because its own boundary argument was that *adding an
 * RCAEval-only knob grows the surface without growing the set of answerable questions, because the FSE'26
 * half would still be unreachable*. **This table is that argument's instrument**: the eight rows above all
 * carried `fse26: null`, so they were absent from this list BY CONSTRUCTION — the intersection is computed
 * over rows, so a knob one half cannot dispatch cannot appear however many inputs the other half adds.
 *
 * The eight arrived by the same route as the latency trio did: a measured golden-side effect that could not
 * ship because its other half was unstatable. `suppressIdleTransients` was dispatched as the iteration-95
 * candidate and came back at **+3 net cases across two cells**, with three DISK cases lost on TrainTicket —
 * a net gain with one regressed fault type, which is exactly the shape the criterion's second half exists
 * to catch. Its FSE'26 half was undecidable, and this is what made it decidable.
 */
const DISPATCHABLE_ON_BOTH: readonly string[] = [
  // A previous revision: the anomaly composition. All four are dispatchable on both halves, which is what the
  // kill criterion's AND needs — a candidate that moves one benchmark and cannot be asked on the other is
  // undecidable, and the breadth term is the first candidate in four iterations to move the golden half
  // without losing a cell, so its other half is the next question rather than a later one.
  'anomalyBreadthGate',
  'anomalyBreadthWeight',
  'anomalyBurstWeight',
  'anomalyCvWeight',
  'anomalyTrendWeight',
  'anomalyNormalizeNodeThreshold',
  // The deviation's WINDOW. Stated on both halves because the kill criterion is an AND: an anchor only the
  // golden half could name would leave the FSE'26 side of that AND undecidable, which is the defect this
  // list was created to make impossible.
  'baselineAnchor',
  'collapseDiscount',
  'collisionWeight',
  // A previous revision: the direction term's weight became a golden input, so the arm the FSE'26 half has been able
  // to ask for since a previous revision finally has BOTH halves dispatchable. Before this the criterion's AND had one
  // side it could not be asked on, which is why the flip was undecidable rather than refused.
  'failedEdgeGateMode',
  'failedEdgeWeight',
  // A previous revision: the label prior's PAIR, and the first entry in this list whose FSE'26 reach was itself the
  // open work rather than a workflow edit — `run-fse26.ts` built no history, so the term could not be priced on
  // that half at all. With the history derived from the corpus the arm has both halves, which is what an
  // enrolment needs: the golden half's nine cells and the FSE'26 panel are the AND, and a term that could only be
  // asked on one of them was the reason the weight stayed 0.
  // A previous revision: the head pin's release policy, an input of its own on FSE'26 and packed on the golden half
  // (`labelpriorheadpin=`) — the axis decides which cases move position 1, and it ships as the engine default.
  'labelPriorHeadPin',
  'labelPriorJurisdiction',
  'labelPriorMarginGate',
  'labelPriorWeight',
  'latMinRise',
  'latWeight',
  'logSignalMode',
  'logWeight',
  'onsetShape',
  // A previous revision: the SET the ranking covers. On both halves for the criterion's AND, and the third entry in
  // this list that is not a coefficient at all (`baselineAnchor` and `topoClosure` are the other two) — the
  // pool changes the denominator, so an arm only one half could name would make a rate comparison undecidable.
  'poolAdmission',
  'poolMetricPenaltyWeight',
  'prismPooling',
  'prismWeight',
  'rankNormalization',
  'capTrendBonusAtDeviation',
  'selfAnomalyWeight',
  'selfTimeWeight',
  // A previous revision: the SCALE that weight reads. It joins the intersection for the criterion's reason, and the
  // refusal is what makes it load-bearing here: the self-time-share benchmark note refused `absolute` on the golden
  // half, so an axis the FSE'26 half alone could state would leave the repair's deciding half unreachable.
  'selfTimeScope',
  // A previous revision: the STATISTIC the stability weight reads. Both halves, on `selfTimeScope`'s rule: the
  // criterion is an AND across the two populations, so a scope one half alone could state would make the
  // golden half's refusal unreachable.
  'stabilityScope',
  'stabilityWeight',
  'victimWeight',
  'dualFamilyWeight',
  'dualFamilyGate',
  'dualFamilyGateMode',
  'dropDeviationMode',
  'metricRiseCeiling',
  'suppressZeroBaselineLatency',
  'suppressIdleTransients',
  'suppressNearZeroBaselineRise',
  'temporalWeight',
  'topoDiscount',
  'topoDiscountScope',
  'topoDiscountGate',
  'topoClosure',
  // A previous revision: the deduction's FIFTH question — on WHAT EVIDENCE an edge may carry an explanation. On both
  // halves for the criterion's reason and for one of its own: the axis FIRES on the FSE'26 corpus, where the
  // missing response channel was diagnosed, and it is INERT on the golden corpus because the datapacks
  // carry no span duration. An axis only one half could name would leave the other half's inertness an assumption
  // — and inertness is the one thing an ablation must MEASURE, since it is exactly what four refusals on this
  // operator have been mistaken for.
  'topoEdgeRise',
  'topoWeight',
  'traceWeight',
  'traceSkipsLeader',
  // A previous revision: the guard's STATISTIC. It joins this list only because the FSE'26 half's reach was
  // restored — the row had said `null` on an unmeasured corpus claim — and the criterion's AND is the reason
  // that restoration was worth making: the arm that buys 13 cases on the golden half had one side it could
  // not be asked on, so a flip would have been undecidable rather than refused.
  'transientGuardTest',
];

/**
 * The CLI option names that are two spellings of ONE engine axis.
 *
 * Rows here are keyed by `opts.<name>` — the name a runner ASSIGNS, which is the only name its
 * own parser can be read for. Two runners may therefore spell one axis twice, and nothing joined
 * them: `fse26-cli.ts` assigns `opts.logMode` for its `--log-mode` while `rcaeval-cli.ts` assigns
 * `opts.logSignalMode` for its `--log-signal-mode`, and BOTH become the engine's single
 * `logSignalMode` field (`fse26-engine-options.ts`: `logSignalMode: opts.logMode`).
 *
 * The consequence was structural rather than cosmetic. The intersection "knobs BOTH benchmarks can
 * dispatch" is computed over ROWS, so an axis spelled twice could never appear in it: adding the
 * golden input for the log mode would have left the intersection at five while the axis had in
 * fact become decidable. That is the same defect this whole file exists for — a JOIN with no
 * owner — one level up from the flag↔option join it was written to close.
 *
 * The alias is not invented here: `benchmarks/__tests__/fse26-engine-options.test.ts` records
 * `{ logMode: 'logSignalMode' }` to explain why `opts.logMode` is accounted for, and both places
 * now name the same pair. Recorded as an exact map, so a THIRD spelling has to be deliberate.
 */
const AXIS_OF_OPTION: Readonly<Record<string, string>> = {
  logMode: 'logSignalMode',
};

/** The engine axis an option belongs to — itself, unless it is a second spelling of one. */
function axisOf(option: string): string {
  return AXIS_OF_OPTION[option] ?? option;
}

/**
 * The accepted ranking flags RCAEval cannot dispatch, as an exact set.
 *
 * 12 of the runner's 18 ranking flags are unreachable through the workflow, so a candidate
 * on any of them has an undecidable golden half unless an input is added first. That is not
 * a hypothetical consequence either: the temporal rejection carries `golden: 'unmeasured'`
 * for exactly this reason.
 *
 * `--log-signal-mode` LEFT this set when its workflow input was added. It is recorded rather
 * than silently dropped, because the members of the set are the register's inventory of open
 * axes and a set that shrinks without a note is a set nobody can audit.
 *
 * `--prism-pooling` is the newest member and the reason the set is not merely an inheritance:
 * the pooling it names was implemented in the primitive and selectable by the standalone
 * evaluator, while **no engine configuration could select it at all** — the call site omitted
 * the argument. An option the runner accepts and the engine could not act on is the same
 * shape as an option the workflow cannot reach, and both are open axes.
 *
 * ## The set emptied from 12 to 4, and every departure is named (a previous revision)
 *
 * Eight members left it — `--trace-weight`, `--topo-weight`, `--collision-weight`, `--prism-weight`,
 * `--prism-pooling`, `--collapse-discount` and the two suppression switches — and each had the SAME
 * shape, which is the one this set exists to expose: **an engine option the golden CLI accepted, the
 * runner carried into `RCAEvalSignalOptions` or `RCAEvalTopologyOptions`, the configuration line NAMED
 * on every artifact, and no dispatch could state.** The line asserted a configuration nobody could ask
 * for, and because the kill criterion is an AND over two benchmarks, a knob only the FSE'26 half could
 * vary had an undecidable golden half — the same hole `latWeight`, `latMinRise` and `poolMetricPenaltyWeight`
 * were repaired for one iteration earlier, found by the same census.
 *
 * The five that remain are NOT of that shape, and their reasons are beside them: an output path that is
 * not a ranking knob, a positive pole whose axis is reachable through its negation, and two negated poles
 * that can only restate a default of false. **A set that shrinks without a note is a set nobody can audit**,
 * so the departures are listed here rather than dropped.
 */
const UNDISPATCHABLE_ON_RCAEVAL: readonly string[] = [
  // A previous revision: the containment pass's comparison UNIT. On this list because no dispatch INPUT names it — the
  // golden workflow is at the 25-input ceiling and this axis needs no input at all: it is passed as a literal by
  // the dedicated `rcaeval-re1-scale` job, which is the only place the arm exists, so no user-set input can reach
  // it. It travels as `containmentScale=<value>` on the configuration line, so a run that sets it is attributable.
  '--containment-scale',
  // A previous revision: the restart-evidence weight, on this list for the credit's reason — the golden workflow is
  // at GitHub's 25-input ceiling, so no dispatch input can ask for it. It travels as `restartWeight=<value>`
  // on the configuration line, so a run that sets it is attributable even though no dispatch can ask for it.
  '--restart-weight',
  // A previous revision: the latency-magnitude weight, on the same list and for the same reason — accepted by
  // both parsers, the golden workflow is at its 25-input ceiling, and the FSE'26 workflow's packed block has
  // no spare input. It travels as `latencyMagnitudeWeight=<value>` on the configuration line when armed, so
  // a run that sets it is attributable even though no dispatch can ask for it.
  '--latency-magnitude-weight',
  // A previous revision: the containment pass's SOURCE SCREEN, on this list for the unit's reason — the golden workflow
  // is at the 25-input ceiling and the arm is passed as a literal by the dedicated `rcaeval-re1-source` job, so no
  // user-set input can reach it. It travels as `containmentSourceScreen=<value>` on the configuration line.
  '--containment-source-screen',
  // A previous revision: the emission term, on this list for the credit's reason — the golden workflow is at GitHub's
  // 25-input ceiling, so the packed block has no spare input. It travels as `emissionWeight=<value>` on the
  // configuration line, so a run that sets it is attributable even though no dispatch can ask for it.
  '--emission-weight',
  // A previous revision: the outlier baseline's weight and the aggregate it reads, on this list for the emission
  // credit's reason exactly — the golden workflow is at GitHub's 25-input ceiling, so the packed block has no
  // spare input. Both travel on the configuration line (`faultFreeWeight=… faultFreeSelection=…`), so a run
  // that sets them is attributable even though no dispatch can ask for it.
  '--fault-free-weight',
  '--fault-free-selection',
  '--fusion-ceiling',
  // A previous revision: the credit the direction term's bar scales. Unlike the two poles below this is a real axis —
  // `constant` and `proportional` are different credit rules, not two spellings of one — and it is on this list
  // only because the packed block that carries the direction term's configuration has no spare input. It travels
  // as `failedEdgeCredit=<value>` on the configuration line, so a run that sets it is attributable; it simply
  // cannot be asked for from a dispatch yet.
  '--failed-edge-credit',
  // A previous revision: the mutual-pair rule, for the credit's reason exactly — a real axis whose two members are
  // different rules rather than two spellings of one, on this list only because the direction term's packed block
  // has no spare input. It travels as `failedEdgeMutualRule=<value>`, so a run that sets it is attributable.
  '--failed-edge-mutual-rule',
  // A previous revision: the override rule, for the same reason one step further down the same axis. It travels as
  // `failedEdgeOverrideRule=<value>`, so a run that sets it is attributable even though no dispatch can.
  '--failed-edge-override-rule',
  // A previous revision: the log signal's scale, on this list for the credit's reason — `max`, `saturating` and `share`
  // are three different rules for turning a count into a score, and the golden workflow is at GitHub's 25-input
  // ceiling, so the packed block has no spare input. It travels as `logNormalisation=<value>` on the configuration
  // line, so a run that sets it is attributable even though no dispatch can ask for it.
  '--log-normalisation',
  // A previous revision: the callee-promotion arm's switch. It is accepted by the runner and printed unconditionally on
  // every configuration line, so a run that sets it is attributable even though no dispatch can ask for it; the
  // packed `anomaly_knobs` block is at its 25-input budget.
  '--callee-resource-promotion',
  // The POSITIVE pole. The axis itself IS dispatchable — through `no_rank_normalization`, the negated switch —
  // and exposing only that pole is what the FSE'26 parser does too, so one value means one thing in both
  // workflows. This member therefore records a flag the runner accepts and the workflow cannot spell, not an
  // axis a dispatch cannot reach.
  '--rank-normalization',
  // The NEGATED poles of two switches whose shipped default IS false, so each restates the default and opens no
  // state the positive pole does not. Both positive poles are inputs as of this iteration, so the switches are
  // reachable in the only state that differs from the shipped one.
  '--no-suppress-idle-transients',
  '--no-suppress-near-zero-baseline-rise',
  // A previous revision's zero-baseline transport guard is the same shape: the KNOB row names the positive pole,
  // and both polls travel through the packed block's `1`/`0` branches. This member is therefore the
  // NEGATIVE pole of a guard whose positive pole IS an input — reachable, and not a KNOBS row of its own.
  '--no-suppress-zero-baseline-latency',
  // A previous revision: the NEGATIVE pole of the trend-bonus ceiling, same shape as the guard above.
  '--no-cap-trend-bonus-at-deviation',
  // A previous revision: the NEGATIVE pole of the trace vote's leader mask. `traceskipsleader=1|0` reaches both poles
  // through the packed block, so the negated flag opens no state the input does not.
  '--no-trace-skips-leader',
  // The POSITIVE pole of the demand guard, whose shipped default is `true`: it restates the default and opens no
  // state the negated input does not, exactly as `--rank-normalization` does three lines up.
  '--suppress-demand-metrics',
  // `--case-chunk` is NOT here: this list is for RANKING knobs a dispatch cannot reach, and the chunk size is
  // not a axis of the ranking at all — it is how many cases the loader holds at once. Its row lives in
  // `OPERATIONAL_FLAGS_UNREACHABLE`, where the reason a workflow must not ask for it is stated. Filing it here
  // would have passed the exact-set assertion and stated something false: that the cell depends on the chunk.
  // `--topo-discount` USED TO BE HERE and is not any more: it was retired to the 25-input budget after being
  // refused at two weights in the ratio form, and the successor measure — a deduction of the response
  // channels a callee can actually explain — is dispatchable on both halves as `topodiscount`/`topo_scope`.
  // Removing it is the direction the list may move in without a new flag, and the non-vacuity floor below is
  // what keeps that removal from emptying the section.
];

/**
 * Artifact-shaping flags a runner ACCEPTS and its own workflow cannot reach, as an exact set.
 *
 * The dispatchability assertions above are written for RANKING knobs, and they exempt
 * {@link OPERATIONAL_OPTIONS} by design — which is precisely where a false claim came to live.
 * the fse26-cv-screen benchmark note states that the dump precision "is now an input to all seven dump steps
 * (`--diagnose-decimals`), so the same dispatch that renders FSE'26 at four decimals also settles
 * whether the window is admitted", and the register records the ONE `needs 1` window — FSE'26's
 * stability `flip` — as a prediction **one dispatch away**. The seven steps are the RCAEval suites.
 * On the FSE'26 side the flag was accepted by no parser, threaded by no runner and declared by no
 * workflow, so the prediction was not one dispatch away; it was unreachable.
 *
 * A ranking knob's absence is caught by the tables above. An OPERATIONAL option's absence was
 * caught by nothing, because "not a ranking knob" and "a knob nobody wired" are the same shape in a
 * set — the same reason {@link OPERATIONAL_OPTIONS} carries its reasons. So this check runs in the
 * direction that finds it: what a runner accepts must be REACHABLE from the workflow that drives
 * it, or be named here WITH its reason.
 *
 * The reachability test is the flag's own spelling at a token boundary, not a substring: a
 * substring search would let `--diagnose` be "reached" by `--diagnose-decimals`, which is the
 * prefix trap, and would make the check pass on a workflow that never passes the flag.
 */
const OPERATIONAL_FLAGS_UNREACHABLE: Readonly<Record<string, string>> = {
  '--routing-probe':
    'writes a routing-feasibility probe; an output path the workflow does not read back',
  // `--per-case-out` USED TO BE HERE, with the reason "an output path the workflow does not read back,
  // and the FSE'26 dispatch needs no second file because the ranking it exports is the one the run
  // already counted". Both halves of that reason were wrong and the second one was expensive: a fault
  // type's count cannot distinguish "+2 gained, 0 lost" from "+2 gained, 2 lost", and a previous revision's
  // joint arm was the second shape while its aggregate read `+2 − 2 = 0`. The workflow now passes the
  // flag and publishes the verdict file, so the entry is REMOVED rather than reworded — this list only
  // moves by removal when a flag becomes reachable, which is the direction it is allowed to move.
  '--system':
    'narrows one suite to a single microservice system; the workflow dispatches whole suites',
  '--max-cases':
    'the RCAEval benchmark ranks its WHOLE corpus, so this workflow must not be able to cap it: a 50-case ' +
    'RE2 cap made the nine cells a 615-of-735 measurement folded as 735 (see ' +
    'The benchmark-corpus-completeness benchmark note). The option stays accepted by the parser and reachable from ' +
    "the FSE'26 dispatch, which caps a DIFFERENT benchmark whose sampling decision is its own — so this is " +
    'a directed decision, not an unwired knob',
  '--containment-pairs':
    'writes the containment pass pair census. The workflow never passes it because the PATH is derived inside the ' +
    "A/B instrument (`containment-source-ab.ts` builds one file per arm from the arm's own stem), which " +
    '`reaches()` cannot see: it scans workflow TEXT. The flag is reachable in the only sense that matters — every ' +
    'arm of `rcaeval-re1-source` carries it — and it must not become a dispatch input, because a path a dispatch ' +
    "could name is a path that could point at a previous run's census",
  '--case-chunk':
    'bounds how many cases one memory slice holds. The workflow does not pass it, and must not: the default IS ' +
    'the bound the corpus needs (sixty-four 8-GiB-safe slices for the whole 723-case grid), so a dispatch that ' +
    'could lower it would only buy wall-clock with nothing to show for it, and a dispatch that could raise it ' +
    'could OOM the job. The published cell is independent of the value — ' +
    'The rcaeval-memory-bound benchmark note runs one cell at two chunk sizes and diffs the outputs line by line — ' +
    'which is exactly why it belongs on this list rather than as a workflow input',
  // A previous revision: the fault-free profile a weighting term scores against. A dispatch must not ask for it for
  // a reason no other member of this list has: the file is an ARTIFACT of the corpus rather than a choice,
  // fifty-three kilobytes built once by `build-fault-free-profile` from the very datapacks a run is about to
  // rank. A dispatch that could name a path could name a STALE one, and a profile fitted on a different
  // corpus reads as a measurement of this one. The reproducibility rule the whole register keeps — a run is
  // recomputable from its dispatch — would then be false in the one direction nobody would think to check.
  //
  // A previous revision: the reason above is about a dispatch INPUT, and the check this table feeds can only read
  // CODE. `reaches()` asks whether a flag's token appears outside comments, which is the right question for
  // "can this workflow pass it" and the wrong one for "did a dispatch NAME it": a workflow that DERIVES the
  // path — the corpus digest times a digest of the builder, which is what
  // `.github/workflows/benchmark-agentic.yml` does, correctly, and cannot name anything — reaches the flag
  // exactly as a dispatched path would. So the reason is restated as the claim the check enforces, and the
  // distinction is stated here rather than left to be rediscovered: what this entry forbids is a path a
  // HUMAN types, and a derivation satisfying the table's text was the one shape the table could not see.
  // The consequence is a maintenance rule, not a preference — see the assertion's own message.
  '--fault-free-profile':
    'the fault-free profile is built FROM the corpus by `build-fault-free-profile` and read back, so it is an ' +
    'ARTIFACT rather than a knob or an output path: no benchmark dispatch ENTERS a path, because a dispatch ' +
    'that could name one could name one fitted on another corpus, and nothing downstream could tell that ' +
    'reading from this one. What this check enforces is the weaker, code-level claim that no scanned ' +
    'workflow passes the flag at all — a workflow that DERIVES the path from the corpus digest satisfies the ' +
    'reason above and would still fail this table, so that landing it means REMOVING the entry, not ' +
    're-explaining it. The architecture-audit-265 benchmark note pins the file it produced',
  // A previous revision: the fingerprint dump. Unreachable for the reason the profile above is, and one more: a
  // fingerprint is only interpretable next to the profile it was built against, so a dispatch that could name
  // the output path would be describing a file whose meaning depends on a second file the dispatch cannot name
  // at all. The dump is produced by the arm that reads it, in one local invocation.
  '--fingerprint-out':
    'writes the per-case elimination fingerprint an offline arm reads; an output path whose meaning depends on ' +
    'the profile it was built against, which a dispatch cannot name either — so the dump and the arm that reads ' +
    'it are produced by one local invocation rather than by two dispatches that could disagree',
  // A previous revision: the ranking-depth rows. It belongs here for the reason the two entries above do, and with a
  // note their rationales predate: `.github/workflows/benchmark-agentic.yml` now DOES pass
  // `--fingerprint-out`, `--fault-free-profile` and this flag, because the elimination study needs artifacts the
  // 25-input benchmark surface has no room for. That workflow is deliberately outside this census's scan set —
  // the censuses here are about the RANKING surface (which knob a benchmark can vary, and what the dispatch
  // budget is spent on), and a study workflow that dispatches a measurement is not a knob's owner. So the
  // entries above and this one mean "no BENCHMARK dispatch can reach it", which is the direction that stays
  // true: it can understate reachability, and understating is the safe error for a census whose purpose is to
  // stop a document claiming a dispatch that does not exist.
  '--depth-out':
    'writes the per-case ranking depth — where the corpus answer sits in the full order — which is a reading of ' +
    'a configuration rather than a knob: a second weight is a second reading of the same run, not a second ' +
    'dispatch. The agentic-headroom benchmark note owns the split it made measurable',
  // A previous revision: the containment sweep rows, on the same rule as the three dumps above and with the same
  // caveat: `.github/workflows/benchmark-agentic.yml` DOES pass it, because a residual is computed over an edge
  // population the published ranking cannot reconstruct, and that workflow is outside this census's scan set. So
  // the entry means "no BENCHMARK dispatch reaches it", which is the direction that stays true.
  '--containment-out':
    "writes the adjacent pairs the containment sweep examined, with both arms' decisions and both sides' " +
    'excursions — the only population a factorisation residual can be computed over, since a pair that was never ' +
    'inverted leaves no trace in the answer the run publishes. An OUTPUT PATH rather than a knob: it serialises ' +
    'a sweep the engine already ran. The containment-order benchmark note owns the reading it made possible',
  // And its depth, which is a property of that artifact: the sweep\'s input is the FUSION order, so two depths
  // are two populations of one run rather than two configurations of it. A dispatch that could lower it to 1
  // would publish an empty population per case, which reads as "the sweep examined nothing".
  '--containment-depth':
    "how many candidates the containment dump's input order carries. The default (5) is the depth every " +
    'containment number in the containment-order benchmark note was measured at, so a dispatch must not be able to move ' +
    'it and then quote those numbers against a different population; a reader who needs a wider population ' +
    're-runs the local arm, which is also where the profile it needs can be named',
  // And the fingerprint's WIDTH, under the same caveat as the three dumps above: `benchmark-agentic.yml` DOES
  // pass it, because the presentation-width arm needs an artifact wider than the ranking the run publishes, and
  // that workflow is outside this census's scan set. The entry therefore means "no BENCHMARK dispatch reaches
  // it" — the safe direction, since a benchmark surface that could widen the artifact would be a surface on
  // which a reader could mistake the arm's window for the run's published width.
  '--fingerprint-top-k':
    'how many candidates the elimination fingerprint carries. A property of the ARTIFACT and not of the ranking: ' +
    "the published answer is computed at the run's own width before this field is read, so the run reports the " +
    'same `Top@1`, `Top@3` and `Top@5` at any value — verified by running two widths and comparing the `per-case` ' +
    'rows, the terms dump and the results file byte for byte. A benchmark dispatch must not reach it, because ' +
    "the arm that needs a wider artifact reads a study workflow's dump and not a benchmark cell",
  // And the topology brief, under exactly the caveat the width records: `benchmark-agentic.yml` DOES pass it,
  // because a topology brief is an input to an OFFLINE arm and only a corpus pass holds the call graphs, and that
  // workflow is outside this census's scan set. The entry therefore means "no BENCHMARK dispatch reaches it" —
  // the safe direction, since a benchmark cell whose prompt could be given a system description would be a cell
  // whose published `Top@1` no longer describes the configuration the standing table quotes.
  '--topology-brief-out':
    "writes the corpus topology brief: the union of every case's call graph, rendered as the one section a " +
    'nomination prompt can carry. A property of the CORPUS and of an offline arm, never of the ranking — it is ' +
    'written after the answer is computed, so a run reports the same `Top@1` with it and without it. A benchmark ' +
    "dispatch must not reach it, because the arm that needs a graph reads the study workflow's dump and because a " +
    "brief inside a benchmark cell would be a prompt input inside a number that claims to be the engine's",
  // And the SECOND dump the width writes into, which exists because one file could not carry two contracts.
  // `benchmark-agentic.yml` passes it beside `--fingerprint-top-k` for the reason recorded on that entry. The
  // claim this entry makes is the sharper one: no BENCHMARK dispatch should be able to produce a second
  // fingerprint, because a benchmark cell is compared to another cell by `per-case`, and a rendering of the same
  // run sitting next to it is an artifact a reader could mistake for a second measurement.
  '--presentation-out':
    'writes the elimination fingerprint AT THE REQUESTED WIDTH, as a separate file from `--fingerprint-out` ' +
    'because the two carry two contracts: the published dump is joined case by case against the token dumps by ' +
    '`headroom`, `ceiling` and `elimination`, and a structural pass permutes any list it is given, so widening ' +
    'the PUBLISHED dump made that join disagree on 17 of 1 422 cases (run `44284042634`, study step 14, ' +
    '`DISAGREEMENTS: 17`). A rendering may hold an order the run did not publish; the artifact the join reads ' +
    'may not, and a benchmark dispatch must not be able to write either one of them beside a cell',
};

/**
 * Operational options BOTH parsers accept, where only ONE workflow may reach them — with the reason.
 *
 * The rule above requires an option both runners accept to be reachable from both workflows, and that
 * rule earned its place: it is what caught the FSE'26 dump precision. But a blanket requirement would
 * also forbid a DIRECTED decision, and one now exists. `maxCases` caps the population a benchmark is
 * scored on; for FSE'26 it is a sampling input over a benchmark whose size is its own decision, and for
 * RCAEval it is the defect that made the nine cells a 615-of-735 measurement folded as 735
 * (the benchmark-corpus-completeness benchmark note). So the option is reachable from exactly one workflow and
 * **required not to be reachable from the other** — which is a stronger statement than an exemption,
 * because a future commit that re-adds a cap to the RCAEval side fails this table rather than passing it.
 */
const OPERATIONAL_OPTIONS_REACHABLE_FROM_ONE: Readonly<Record<string, string>> = {
  maxCases:
    "caps the population a benchmark is scored on: required reachable from the FSE'26 dispatch, whose " +
    'corpus size is its own sampling decision, and required UNREACHABLE from the RCAEval benchmark, ' +
    'whose whole corpus is the population every one of its claims is weighted by',
};

/**
 * Options both parsers accept and NEITHER workflow may pass, with the reason.
 *
 * The third direction, and it is EMPTY — emptied by a repair rather than by convenience. Its only member was
 * `faultFreeProfilePath`, filed here because a dispatch that could name a profile could name one fitted on
 * another corpus. That claim survives and is now enforced one table below, where the flag is reachable but no
 * input maps onto it: the FSE'26 surface had to start passing it, because a cell measured without it reports the
 * shipped containment pass as "no change" (80.24 % against 81.29 % on one corpus, register the earlier record). An entry
 * leaves this table only when the requirement it states is enforced somewhere stronger, which is why the
 * emptiness is asserted rather than assumed.
 */
const OPERATIONAL_OPTIONS_REACHABLE_FROM_NEITHER: Readonly<Record<string, string>> = {};

/**
 * Options both parsers accept that a workflow passes, but that NO dispatch input can name — because the value
 * is derived by an action from the run's own corpus.
 *
 * This is the fourth direction, and it exists because the third one (reachable from neither) stopped being true
 * for a reason that is a REPAIR rather than a regression. `faultFreeProfilePath` was filed there with the
 * argument: a dispatch that could name a profile could name one fitted on another corpus, and a profile from
 * another corpus is indistinguishable downstream from a measurement of this one.
 *
 * That argument is about the DISPATCH, and it still holds — it is now enforced by the input set rather than by
 * unreachability. The FSE'26 benchmark surface had to start passing the flag, because its published cell was
 * measured with the containment pass inert: the pass ships ON and reads the corpus's per-channel excursions, and
 * without a profile it has nothing to read. On one corpus manifest and one set of engine defaults the two cells
 * read **80.24 % (1 141)** without a profile and **81.29 % (1 156)** with one (register the earlier record) — a 15-case
 * difference that is a property of a MISSING FILE, not of the engine. (The first draft of this docblock said
 * 78.20 % and 44 cases: it quoted an ARM's reading as the control, which `register the earlier record` records.)
 *
 * So the direction is stated as the stronger pair of claims instead: every workflow that reaches the flag calls
 * the action that derives it, and NO input in any workflow maps onto it. A dispatch therefore still cannot name a
 * profile, and the artifact it carries is always fitted on the corpus the run is about to rank.
 */
const OPERATIONAL_OPTIONS_REACHABLE_BY_DERIVATION: Readonly<
  Record<string, { readonly action: string; readonly reason: string }>
> = {
  faultFreeProfilePath: {
    action: '.github/actions/rcabench-profile',
    reason:
      'the fault-free profile is built from the corpus a job just downloaded and read back by the run in that ' +
      'same job. A dispatch that could name the path could name one fitted on a different corpus, which no ' +
      'reader downstream could tell apart from a measurement of this one — so no workflow input maps onto this ' +
      'option and every workflow that passes the flag calls the one action that derives it',
  },
};

const fse26Flags = flagToOption(readFileSync(FSE26_CLI, 'utf8'));
const rcaevalFlags = flagToOption(readFileSync(RCAEVAL_CLI, 'utf8'));
const fse26Inputs = inputNames(readFileSync(FSE26_WORKFLOW, 'utf8'));
/**
 * Every step of a workflow whose RUN LINE can name a flag, with the flags it can name.
 *
 * A step's command line is not only the literal tokens written on it: it also expands shell arrays,
 * and those arrays are built a few lines above, inside the same `run:` block. So the set of flags a
 * step can name is the literals PLUS whatever the arrays it expands add — and a flag in BOTH is a
 * step that states one knob twice, whose meaning then depends on the parser's tie-break.
 *
 * That is not hypothetical here: `benchmark-rcaeval.yml`'s RE3 job pins its mode with
 * `--log-signal-mode novelty` and then expands `RANKING_ARG`, which carries the same flag from a
 * `workflow_dispatch` input. Measured, the parser honours the LAST occurrence, so a dispatch asking
 * for `all` ran `all` in the step whose entire purpose is the `novelty` reference — and the artifact
 * is still uploaded as `rcaeval-re3-novelty-results.txt`.
 *
 * @param yml - A workflow's text.
 * @returns One entry per step that invokes a runner.
 */
function runBlocks(yml: string): {
  readonly label: string;
  readonly literals: ReadonlySet<string>;
  readonly arrays: ReadonlyMap<string, ReadonlySet<string>>;
  readonly expanded: readonly string[];
}[] {
  const out: ReturnType<typeof runBlocks> = [];
  const starts = [...yml.matchAll(/^ {6}- name: (.+)$/gm)];
  for (let i = 0; i < starts.length; i++) {
    const span = yml.slice(starts[i]!.index, starts[i + 1]?.index ?? yml.length);
    // The body runs to the end of the STEP, which the slice already bounded, and the anchor is a
    // NEWLINE rather than `^` for a reason this took two corrections to find: `^` without `/m`
    // anchors at the start of the whole string, so it matched no step at all — and `$` WITH `/m`
    // matches end-of-LINE, which would have captured a single line. Both failures were silent; the
    // non-vacuity guard below is the only reason either was seen instead of the check passing over
    // an empty population.
    const run = /\n *run: \|\n([\s\S]*)$/.exec(span);
    if (run === null) continue;
    const body = run[1]!;
    const command = body
      .split('\n')
      .filter((line) => /benchmarks\/src\/run-[a-z0-9-]+\.ts/.test(line))
      .join('\n');
    if (command === '') continue;
    const literals = new Set(
      [...command.matchAll(/(?<![A-Za-z0-9_-])(--[a-z][a-z0-9-]*)/g)].map((m) => m[1]!),
    );
    const arrays = new Map<string, Set<string>>();
    for (const m of body.matchAll(/^\s+([A-Z_][A-Z0-9_]*)\+=\s*\((--[a-z][a-z0-9-]*)/gm)) {
      const set = arrays.get(m[1]!) ?? new Set<string>();
      set.add(m[2]!);
      arrays.set(m[1]!, set);
    }
    const expanded = [...command.matchAll(/\$\{([A-Z_][A-Z0-9_]*)\[@\]\}/g)].map((m) => m[1]!);
    out.push({ label: starts[i]![1]!.trim(), literals, arrays, expanded });
  }
  return out;
}

const rcaevalInputs = inputNames(readFileSync(RCAEVAL_WORKFLOW, 'utf8'));

describe('the dispatch surface has one owner per knob', () => {
  it('reads a non-empty accepted set out of each runner, with every flag bound to an option', () => {
    // A floor rather than an equality, so adding a flag is allowed; but a flag that reaches
    // no `opts.` assignment would be silently DROPPED from the population, and a population
    // that shrinks to fit the table is the failure this whole family of guards keeps finding.
    expect(fse26Flags.size).toBeGreaterThanOrEqual(20);
    expect(rcaevalFlags.size).toBeGreaterThanOrEqual(25);
    for (const [flag, option] of fse26Flags) expect(option, flag).not.toBe('');
    for (const [flag, option] of rcaevalFlags) expect(option, flag).not.toBe('');
  });

  it('binds every workflow input to a flag its runner ACCEPTS', () => {
    // The `--log-mode count` defect in miniature: an input wired to a name the runner does
    // not test is a dispatch that runs something else and prints a confident number. It is
    // checked here rather than at dispatch time because a wrong configuration is only
    // visible in the artifact afterwards.
    const check = (inputs: readonly string[], accepted: Map<string, string>, which: string) => {
      for (const name of inputs) {
        if (name in OPERATIONAL_INPUTS) continue;
        // A SHARED input carries a LIST and names no flag of its own, so the derivation that reads an
        // input's name has nothing to read; its members are checked flag by flag where the table is
        // declared, and the workflow's own code is checked by `reaches()` in two other tests.
        if (name in SHARED_INPUTS) continue;
        expect(accepted.has(flagOfInput(name)), `${which} input ${name}`).toBe(true);
      }
    };
    check(fse26Inputs, fse26Flags, 'fse26');
    check(rcaevalInputs, rcaevalFlags, 'rcaeval');
  });

  it('classifies every input, so a NEW knob cannot arrive unowned', () => {
    // "Classified" is DERIVED rather than hand-listed: an input is accounted for when it is
    // a knob's input, when its flag binds an option recorded as operational (the reason
    // table above), or when it is one of the two that never reach the runner. A hand list
    // would be a fourth place to forget something.
    const knobInputs = new Set<string>();
    for (const knob of Object.values(KNOBS)) {
      if (knob.fse26 !== null) knobInputs.add(knob.fse26);
      if (knob.rcaeval !== null) knobInputs.add(knob.rcaeval);
    }
    const bindsOperational = (name: string, accepted: Map<string, string>): boolean => {
      const option = accepted.get(flagOfInput(name));
      return option !== undefined && option in OPERATIONAL_OPTIONS;
    };
    const unclassified = [
      ...fse26Inputs.filter((n) => !bindsOperational(n, fse26Flags)),
      ...rcaevalInputs.filter((n) => !bindsOperational(n, rcaevalFlags)),
    ].filter((name) => !knobInputs.has(name) && !(name in OPERATIONAL_INPUTS));
    expect(unclassified).toEqual([]);
    // And the exemptions for the two non-runner inputs are named, not pattern-matched.
    for (const name of Object.keys(OPERATIONAL_INPUTS)) {
      expect(fse26Inputs.includes(name) || rcaevalInputs.includes(name), name).toBe(true);
    }
    // Non-vacuity: the derived classification must be doing work, i.e. some inputs ARE
    // operational options rather than knobs.
    const operationalInputs = fse26Inputs.filter((n) => bindsOperational(n, fse26Flags));
    expect(operationalInputs.length).toBeGreaterThan(3);
  });

  it('covers every accepted ranking flag, keyed by the option name the documents use', () => {
    const acceptedOptions = new Set<string>();
    for (const option of [...fse26Flags.values(), ...rcaevalFlags.values()]) {
      if (!(option in OPERATIONAL_OPTIONS)) acceptedOptions.add(option);
    }
    // The table is keyed by option, so a knob added to a runner with no row here fails --
    // which is the only way an unmeasured knob can be caught before someone dispatches it.
    expect(new Set(Object.keys(KNOBS))).toEqual(acceptedOptions);
    // And each row's flag is the one the runner actually binds to that option.
    for (const [option, knob] of Object.entries(KNOBS)) {
      const bound = fse26Flags.get(knob.flag) ?? rcaevalFlags.get(knob.flag);
      expect(bound, `${knob.flag} must be accepted by a runner`).toBeDefined();
      expect(bound, `${knob.flag} -> ${option}`).toBe(option);
    }
  });

  it('agrees with the runner about which parsed options are NOT ranking knobs', () => {
    // TWO OWNERS, ONE PARTITION, and until this test nothing held them together. The census declares an
    // operational option HERE, with its reason; `NON_ENGINE_OPTION_KEYS` in
    // `benchmarks/src/rcaeval-engine-options.ts` names the same set as bare keys, for the partition the
    // benchmarks side asserts. Adding `--loss-census` updated the source and not this file, so the flag was
    // read as a RANKING KNOB with no row -- caught, loudly, by the two assertions above, and repaired by
    // adding the row. The row is the instance; THIS test is the class, because a census that exempts options
    // through a list it owns cannot see that list drift from the one the runner actually applies.
    //
    // Both directions are asserted because each has its own failure. Source-only means an operational option
    // is read as an unmeasured knob (what just happened). Census-only means this file exempts a key the
    // runner DOES forward to the engine -- a ranking term removed from the census by being called operational.
    const source = readFileSync(RCAEVAL_ENGINE_OPTIONS, 'utf8');
    const declaration = /export const NON_ENGINE_OPTION_KEYS[^=]*=\s*\[([\s\S]*?)\]/.exec(source);
    expect(declaration, 'NON_ENGINE_OPTION_KEYS must be a literal array').not.toBeNull();
    const declaredByRunner = [...declaration![1]!.matchAll(/'([A-Za-z][A-Za-z0-9]*)'/g)].map(
      (m) => m[1]!,
    );
    // No comment stripping, and the omission is deliberate rather than forgotten. Every other fence in this
    // repository strips first because a comment containing the ASSERTED text satisfies it; here the assertion
    // is an exact set equality, so a comment can only ADD a member and fail the test loudly. The direction
    // that would need stripping is not available to a comment in this assertion's shape.
    expect(declaredByRunner.length).toBeGreaterThan(5);

    // The census's own declaration, restricted to the options the RCAEval parser accepts. `OPERATIONAL_OPTIONS`
    // is shared with the FSE'26 parser -- which has output paths this runner does not -- so an unrestricted
    // comparison would be an assertion about a different population wearing the name of this one.
    const acceptedByRCAEval = new Set(rcaevalFlags.values());
    const declaredHere = [...Object.keys(OPERATIONAL_OPTIONS), ...NOT_KNOBS].filter((k) =>
      acceptedByRCAEval.has(k),
    );
    expect(declaredHere.length).toBeGreaterThan(5);

    expect(new Set(declaredByRunner)).toEqual(new Set(declaredHere));

    // And the source's list is a PARTITION of its parser rather than a subset of it: whatever it does not
    // name must be a knob with a row, which is the shape `rcaeval-reported-config.test.ts` asserts on the
    // other side. Asserted here as well so the two owners agree about the shape and not only the membership.
    const unclassified = [...acceptedByRCAEval].filter(
      (option) => !declaredByRunner.includes(option) && !(option in KNOBS),
    );
    expect(unclassified).toEqual([]);
  });

  it('records the TWO sentinel classifications as exact sets, and the unmeasured set as EMPTY', () => {
    // No ranking knob is merely unmeasured: every one has a document, except the single knob
    // whose only record is a comment. That is a strong claim, and it is only true once the
    // owner lookup is keyed by the OPTION name -- the search that keyed on the input name
    // reported two measured knobs as unmeasured.
    const comment = Object.entries(KNOBS)
      .filter(([, knob]) => knob.owner === COMMENT_ONLY)
      .map(([option]) => option);
    const notKnobs = Object.entries(KNOBS)
      .filter(([, knob]) => knob.owner === NOT_A_RANKING_KNOB)
      .map(([option]) => option);
    expect(comment).toEqual([...COMMENT_ONLY_KNOBS]);
    expect(notKnobs).toEqual([...NOT_KNOBS]);
    // Non-vacuity: the tables that would be satisfied by an empty population.
    expect(Object.keys(KNOBS).length).toBeGreaterThan(20);
    expect(comment.length + notKnobs.length).toBeLessThan(5);
  });

  it('records which option names are NOT derivable from their flag', () => {
    // The trap, as data: these two are measured and rejected, and a search for their INPUT
    // name finds nothing anywhere. Adding a third has to be deliberate.
    const nonDerivable = Object.entries(KNOBS)
      .filter(([option, knob]) => {
        const camel = knob.flag.slice(2).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        return camel !== option;
      })
      .map(([option]) => option)
      .sort();
    expect(nonDerivable).toEqual([...NON_DERIVABLE_OPTIONS].sort());
  });

  it('records exactly which knobs BOTH benchmarks can dispatch', () => {
    // Asked of AXES, not of rows. A row is a spelling a runner assigns; an axis is the engine
    // option it reaches. The log mode is the case that proves the difference: `logMode` and
    // `logSignalMode` are two rows and one axis, and a row-wise intersection reported the axis as
    // undispatchable on the golden half even once its input existed.
    const rowsOn = (side: 'fse26' | 'rcaeval'): string[] =>
      Object.entries(KNOBS)
        .filter(([, knob]) => knob[side] !== null)
        .map(([option]) => axisOf(option));
    const both = [...new Set(Object.keys(KNOBS).map(axisOf))]
      .filter((axis) => rowsOn('fse26').includes(axis) && rowsOn('rcaeval').includes(axis))
      .sort();
    expect(both).toEqual([...DISPATCHABLE_ON_BOTH].sort());
    // The criterion is an AND over two benchmarks, so this set is the statement of which axes
    // have both halves. FSE'26 still reaches more axes than the golden half does, and the golden
    // half reaches exactly the intersection — a golden side that could dispatch an axis the
    // FSE'26 side could not would be a knob added without an owner.
    const fse26Axes = new Set(rowsOn('fse26'));
    const rcaevalAxes = new Set(rowsOn('rcaeval'));
    expect(fse26Axes.size).toBeGreaterThan(both.length);
    // Each half REACHES the intersection, and it may reach more — so the assertion is a SUBSET in both
    // directions rather than an equality with either side. **The equality this used to assert stopped being
    // true in a previous revision and the change is recorded rather than asserted away**: the golden half now reaches
    // EIGHT axes the FSE'26 half cannot (`traceWeight`, `topoWeight`, `collisionWeight`, `prismWeight`,
    // `prismPooling`, `collapseDiscount` and the two suppression switches) because **the FSE'26 CLI does not
    // accept those flags at all** — they are golden-only surfaces, not knobs added without an owner. The
    // property the old equality was protecting is OWNERSHIP, which the loop below checks directly.
    for (const axis of both) {
      expect(fse26Axes.has(axis), `${axis} must be FSE'26-reachable`).toBe(true);
      expect(rcaevalAxes.has(axis), `${axis} must be golden-reachable`).toBe(true);
    }
    const allAxes = Object.keys(KNOBS).map(axisOf);
    for (const axis of rcaevalAxes) {
      expect(allAxes.includes(axis), `${axis} is golden-reachable with no row`).toBe(true);
    }
    // Non-vacuity for the join itself: the map must name a pair that BOTH tables actually hold,
    // or it would be a comment wearing a data structure's clothes. Without this, an alias that
    // named nothing would leave the intersection computed over rows and still pass.
    expect(Object.keys(AXIS_OF_OPTION).length).toBeGreaterThan(0);
    for (const [option, axis] of Object.entries(AXIS_OF_OPTION)) {
      expect(option in KNOBS, `${option} must be a row`).toBe(true);
      expect(axis in KNOBS, `${axis} must be a row`).toBe(true);
      expect(option).not.toBe(axis);
    }
  });

  it('reads the shipped weight from its OWNER, so a moved constant cannot leave a copy behind', () => {
    // A parser that falls back to a literal agrees with the engine today and diverges the moment the
    // constant moves — the failure mode that once published a headline 24.2pp below the best-measured
    // one. It cannot be caught behaviourally, because the two agree NOW, so it is caught in the
    // SOURCE: a term with an exported default must name it, and only `0` — the unambiguous "off"
    // value of an opt-in term that has no constant of its own — may be a literal fallback.
    //
    // `prismPooling` is the first entry here that is not a NUMBER. It belongs for the same reason: the
    // shipped pooling is an exported constant, and a parser spelling the string `'additive'` by hand
    // would agree with the engine today and be a copy of it tomorrow.
    const owned = [
      'logWeight',
      'latencyMagnitudeWeight',
      'latWeight',
      'poolMetricPenaltyWeight',
      'prismPooling',
      'selfTimeWeight',
      'stabilityWeight',
      'temporalWeight',
      'tauWeight',
    ];
    const sources = [
      { name: 'fse26-cli', text: readFileSync(FSE26_CLI, 'utf8'), accepted: fse26Flags },
      { name: 'rcaeval-cli', text: readFileSync(RCAEVAL_CLI, 'utf8'), accepted: rcaevalFlags },
    ];
    for (const { name, text, accepted } of sources) {
      // Non-vacuity DERIVED rather than listed: the owned knobs a parser must name are the owned
      // knobs whose flag that parser accepts, which the extraction above already knows.
      const expected = Object.entries(KNOBS)
        .filter(([, knob]) => accepted.has(knob.flag))
        .map(([option]) => option)
        .filter((option) => owned.includes(option));
      expect(expected.length, `${name} must own at least one of them`).toBeGreaterThan(0);
      for (const knob of expected) {
        expect(text, `${name}: ${knob} must read its constant`).not.toMatch(
          new RegExp(`${knob}: (?!DEFAULT_)\\d`),
        );
        expect(text, `${name} names ${knob}`).toContain(knob);
        // … AND BY NAME, which the digit pattern cannot do for a value that has no digit in it. The
        // pattern above is `(?!DEFAULT_)\d`, so a literal spelled `prismPooling: 'additive'` satisfies
        // it — measured, not hypothesised: that exact mutation SURVIVED the first version of this
        // loop, because every other owned value here is a NUMBER and the pooling is the first that is
        // not. `DEFAULT_` by name is the uniform rule the numeric arm was approximating, and it
        // subsumes it: a numeric literal cannot be `DEFAULT_<NAME>`.
        expect(text, `${name}: ${knob} must name DEFAULT_<CONSTANT>`).toMatch(
          new RegExp(`${knob}:\\s*DEFAULT_[A-Z0-9_]+`),
        );
      }
      expect(text, `${name}: no non-zero literal fallback`).not.toMatch(
        /parseWeight\([^)]*!, (?!0\b)(?!DEFAULT_)\d/,
      );
    }
    // And the extraction really does cover both parsers, so the loop is not asserting over one.
    expect(sources.map((s) => s.accepted.size).every((n) => n > 10)).toBe(true);
  });

  it('records every dispatch a workflow actually has, not merely the ones it claims', () => {
    // The direction that was missing, and it was missing in the expensive way: every other assertion
    // reads the table and asks whether the workflow agrees, so a table that UNDER-REPORTS a dispatch
    // passes all of them. Measured, not hypothesised: four inputs were added to the RCAEval workflow
    // and the guard stayed green, because the intersection it checks is computed from this table
    // rather than from the workflows.
    const declared = (
      inputs: readonly string[],
      accepted: Map<string, string>,
      yml: string,
    ): string[] =>
      inputs
        .flatMap((name) => {
          // A SHARED input emits several flags, and each one it claims is checked against the workflow's own
          // code before it is credited - otherwise this table would be a third place to assert a reach that
          // does not exist, which is what the block above it exists to prevent.
          const shared = SHARED_INPUTS[name];
          if (shared !== undefined) {
            return shared.map((flag) => {
              expect(
                reaches(flag, yml),
                `${name} claims ${flag} but the workflow cannot reach it`,
              ).toBe(true);
              return accepted.get(flag);
            });
          }
          if (name in OPERATIONAL_INPUTS) return [];
          return [accepted.get(flagOfInput(name))];
        })
        .filter(
          (option): option is string => option !== undefined && !(option in OPERATIONAL_OPTIONS),
        );
    const recorded = (side: 'fse26' | 'rcaeval'): string[] =>
      Object.entries(KNOBS)
        .filter(([, knob]) => knob[side] !== null)
        .map(([option]) => option);
    const fse26Yml = readFileSync(FSE26_WORKFLOW, 'utf8');
    const rcaevalYml = readFileSync(RCAEVAL_WORKFLOW, 'utf8');
    expect(new Set(declared(rcaevalInputs, rcaevalFlags, rcaevalYml))).toEqual(
      new Set(recorded('rcaeval')),
    );
    expect(new Set(declared(fse26Inputs, fse26Flags, fse26Yml))).toEqual(
      new Set(recorded('fse26')),
    );
    // Non-vacuity both ways: each workflow must declare something, and the two are NOT interchangeable.
    expect(declared(rcaevalInputs, rcaevalFlags, rcaevalYml).length).toBeGreaterThan(1);
    expect(declared(fse26Inputs, fse26Flags, fse26Yml).length).toBeGreaterThan(1);
    // **The direction of that inequality reversed in a previous revision, and it is stated with its reason rather
    // than left as a floor that happened to hold.** It used to read "RCAEval still exposes fewer knobs than
    // FSE'26 does"; the golden half now exposes MORE (18 against 15) because the eight axes above were given
    // inputs here and the FSE'26 CLI has no matching flags. Neither ordering is the invariant — what matters
    // is that the two sides are different surfaces, and that the difference is the one the tables record.
    // **The SIZE stopped being the proxy in a previous revision and the set is what the claim always was.**
    // The count comparison read "the two surfaces differ", and it passed for two iterations because they
    // differed in both content and length (20 against 15, later 22 against 23). This iteration brought
    // them to 23 and 23 by adding three knobs to one side and retiring one — a COINCIDENCE of arithmetic
    // that a count assertion reports as a regression. What the section is for is that the two dispatch
    // surfaces are not interchangeable, which is a statement about their members.
    expect(new Set(declared(fse26Inputs, fse26Flags, fse26Yml))).not.toEqual(
      new Set(declared(rcaevalInputs, rcaevalFlags, rcaevalYml)),
    );
  });

  it('emits a packed input’s key from EVERY copy of the block, not from one of them', () => {
    // Measured, in a previous revision, on a real dispatch: the packed `anomaly_knobs` block is COPY-PASTED once
    // per job — seven times, because the golden half runs RE1/RE2/RE3 each with three log-mode variants — and
    // a key added to the first copy alone passes every assertion above, because `reaches()` asks whether the
    // file contains the flag somewhere. The dispatch then fails at run time with
    // `anomaly_knobs: unknown key 'anchor=pre-injection'` on exactly the jobs whose copy was missed, which is
    // the worst shape of failure available: a green suite and a red run.
    //
    // So the unit of the claim is the COPY. Every loop that expands the input must name every flag the input
    // can emit, and the count of loops is asserted non-trivially so a workflow that lost its blocks entirely
    // cannot pass by having none to check.
    const loopHeader = (input: string): string =>
      `for kv in $(echo "\${{ inputs.${input} }}" | tr ',' ' ')`;
    const bodies = (yml: string, input: string): string[] => {
      const header = loopHeader(input);
      const spans: string[] = [];
      let at = yml.indexOf(header);
      while (at !== -1) {
        // The loop's own terminator, at the indentation the step uses. Search from the header so a nested
        // `case … esac` inside the body cannot end the span early.
        const rest = yml.slice(at);
        const end = rest.search(/\n\s{10}done\b/);
        if (end === -1) throw new Error(`unterminated ${input} loop at byte ${at}`);
        spans.push(rest.slice(0, end));
        at = yml.indexOf(header, at + header.length);
      }
      return spans;
    };
    const rcaevalYmlForLoops = readFileSync(RCAEVAL_WORKFLOW, 'utf8');
    const loops = bodies(rcaevalYmlForLoops, 'anomaly_knobs');
    // Seven today. The number is not the invariant; that every copy agrees with the register is.
    expect(loops.length).toBeGreaterThanOrEqual(2);
    for (const [index, body] of loops.entries()) {
      for (const flag of SHARED_INPUTS['anomaly_knobs']!) {
        expect(body.includes(flag), `anomaly_knobs copy ${index + 1} cannot emit ${flag}`).toBe(
          true,
        );
      }
    }
    // The FSE'26 half has ONE block and its own input name; asserted the same way so a second copy added
    // there later fails here rather than at dispatch.
    const fse26Loops = bodies(readFileSync(FSE26_WORKFLOW, 'utf8'), 'ranking_knobs');
    for (const [index, body] of fse26Loops.entries()) {
      for (const flag of SHARED_INPUTS['ranking_knobs']!) {
        expect(body.includes(flag), `ranking_knobs copy ${index + 1} cannot emit ${flag}`).toBe(
          true,
        );
      }
    }
  });

  it('records the flags RCAEval accepts but cannot dispatch, as an exact set', () => {
    const unreachable = [...rcaevalFlags.keys()]
      .filter((flag) => {
        const option = rcaevalFlags.get(flag)!;
        if (option in OPERATIONAL_OPTIONS) return false;
        return !Object.values(KNOBS).some((k) => k.rcaeval !== null && k.flag === flag);
      })
      .sort();
    expect(unreachable).toEqual([...UNDISPATCHABLE_ON_RCAEVAL].sort());
    // A non-vacuity floor that no longer measures what it did. It read `> 10` because the set held twelve
    // members; a previous revision emptied it to four by giving eight of them workflow inputs, and a floor pinned to
    // the old count would have made the emptying look like a REGRESSION. What still has to hold is that the
    // set is a strict subset of the accepted flags — i.e. that some axis is genuinely still unreachable, so
    // this section is not asserting over an empty question — and that is what is checked now.
    expect(unreachable.length).toBeLessThan([...rcaevalFlags.keys()].length);
    expect(unreachable.length).toBeGreaterThan(0);
  });

  it('reaches every artifact-shaping flag a runner accepts, or names the exception', () => {
    // The direction the ranking tables cannot cover, and the one that would have caught the FSE'26
    // dump precision: an OPERATIONAL flag a runner accepts and no workflow ever passes. Ranked
    // flags have a table each; operational options had an exemption, and the exemption is where a
    // document could assert a dispatch that did not exist.
    const unreached = (accepted: Map<string, string>, text: string): string[] =>
      [...accepted.keys()]
        .filter((flag) => accepted.get(flag)! in OPERATIONAL_OPTIONS)
        .filter((flag) => !reaches(flag, text))
        .sort();
    const found = [
      ...new Set([
        ...unreached(fse26Flags, readFileSync(FSE26_WORKFLOW, 'utf8')),
        ...unreached(rcaevalFlags, readFileSync(RCAEVAL_WORKFLOW, 'utf8')),
      ]),
    ].sort();
    // Deduplicated through a Set, because the claim is about FLAGS and not about runner-flag pairs: an
    // operational flag that BOTH runners accept and NEITHER workflow passes was unreached twice, and the
    // concatenation counted it twice against a keyed table that can only name it once. The first such
    // member is `--fault-free-profile` (a previous revision), and the failure it produced was in this
    // assertion rather than in the state it describes.
    expect(
      found,
      'a flag a runner accepts and no SCANNED workflow passes must be named here with its reason. If a ' +
        'workflow has started passing one of these — including by DERIVING a path instead of taking it as ' +
        'an input, which `reaches()` cannot tell apart — the entry is REMOVED rather than reworded: ' +
        'removal is the only direction this list moves when a flag becomes reachable.',
    ).toEqual(Object.keys(OPERATIONAL_FLAGS_UNREACHABLE).sort());
    // Non-vacuity: the check must have a population to walk on BOTH sides, or it is asserting over
    // one runner and reporting the other as clean.
    for (const [which, accepted] of [
      ['fse26', fse26Flags],
      ['rcaeval', rcaevalFlags],
    ] as const) {
      const population = [...accepted.keys()].filter(
        (flag) => accepted.get(flag)! in OPERATIONAL_OPTIONS,
      );
      expect(population.length, `${which} operational population`).toBeGreaterThan(3);
    }
    // And the two traps the boundary-and-comment rules exist for, asserted directly rather than
    // trusted: the flags share a prefix, and this workflow names the flag in a comment above the
    // single line that passes it. A text search that ignores either reports a rehearsal as a
    // dispatch.
    expect('${DIAGNOSE_ARG[@]}'.includes('--diagnose')).toBe(false);
    expect(reaches('--diagnose-decimals', '#   `--diagnose-decimals` parses to the default')).toBe(
      false,
    );
    expect(reaches('--diagnose-decimals', '  --diagnose-decimals "${{ inputs.x }}" \\')).toBe(true);
    expect(reaches('--diagnose-decimals', '--diagnose-decimals-typo')).toBe(false);
  });

  it('reaches from BOTH workflows every artifact-shaping option BOTH runners accept', () => {
    // The sharper form of the rule above, and the one the FSE'26 dump precision failed. The kill
    // criterion's two halves live on two benchmarks, and the dump is the artifact BOTH screens read
    // — so an artifact-shaping option both runners accept but only one workflow passes makes the
    // two dumps incomparable in a way no reader can see: each still parses, and each still declares
    // a precision. `diagnoseDecimals` was in exactly that state, and the prediction that depended on
    // it — FSE'26's one `needs 1` window — was recorded as one dispatch away.
    //
    // The population is derived, not listed: an option here is one that BOTH parsers accept AND
    // that the reason table classifies as operational. `output` is absent because only the FSE'26
    // parser has it in this sense; `diagnose` and `diagnoseLimit` because only the FSE'26 one does.
    const both = Object.keys(OPERATIONAL_OPTIONS)
      .filter((option) => {
        const inFse26 = [...fse26Flags.values()].includes(option);
        const inRcaeval = [...rcaevalFlags.values()].includes(option);
        return inFse26 && inRcaeval;
      })
      .sort();
    expect(both).toEqual([
      'dataDir',
      'diagnoseDecimals',
      'faultFreeProfilePath',
      'maxCases',
      'termsOut',
    ]);
    // Non-vacuity: the derived population must not be empty, and it must be a strict subset of
    // what one runner accepts — otherwise "both" would be measuring a single runner twice.
    expect(both.length).toBeGreaterThan(1);
    expect(both.length).toBeLessThan(
      [...fse26Flags.values()].filter((o) => o in OPERATIONAL_OPTIONS).length,
    );
    // Each runner's OWN flag is the one looked for, because the two spellings can differ even for
    // a shared option; and each workflow must reach it.
    const texts = {
      fse26: readFileSync(FSE26_WORKFLOW, 'utf8'),
      rcaeval: readFileSync(RCAEVAL_WORKFLOW, 'utf8'),
    };
    const accepted = { fse26: fse26Flags, rcaeval: rcaevalFlags };
    for (const option of both) {
      if (option in OPERATIONAL_OPTIONS_REACHABLE_FROM_ONE) continue;
      if (option in OPERATIONAL_OPTIONS_REACHABLE_FROM_NEITHER) continue;
      if (option in OPERATIONAL_OPTIONS_REACHABLE_BY_DERIVATION) continue;
      for (const which of ['fse26', 'rcaeval'] as const) {
        const flag = [...accepted[which].entries()].find(([, o]) => o === option)?.[0];
        expect(flag, `${which} accepts ${option}`).toBeDefined();
        expect(reaches(flag!, texts[which]), `${which} must reach ${flag}`).toBe(true);
      }
    }
    // …and the options that are NOT required on both are named WITH a direction: reachable from exactly
    // one workflow, and required NOT to be reachable from the other. An exclusion without a direction
    // would be indistinguishable from the hole this test exists to close.
    const bothRequired = both.filter(
      (o) =>
        !(o in OPERATIONAL_OPTIONS_REACHABLE_FROM_ONE) &&
        !(o in OPERATIONAL_OPTIONS_REACHABLE_FROM_NEITHER) &&
        !(o in OPERATIONAL_OPTIONS_REACHABLE_BY_DERIVATION),
    );
    expect(bothRequired).toEqual(['dataDir', 'diagnoseDecimals', 'termsOut']);
    for (const [option, reason] of Object.entries(OPERATIONAL_OPTIONS_REACHABLE_FROM_ONE)) {
      expect(both, `${option} must still be accepted by BOTH parsers`).toContain(option);
      expect(reason.length, `${option} needs a reason`).toBeGreaterThan(60);
      const flagOf = (which: 'fse26' | 'rcaeval'): string => {
        const flag = [...accepted[which].entries()].find(([, o]) => o === option)?.[0];
        expect(flag, `${which} accepts ${option}`).toBeDefined();
        return flag!;
      };
      expect(reaches(flagOf('fse26'), texts.fse26), "reachable from the FSE'26 dispatch").toBe(
        true,
      );
      expect(reaches(flagOf('rcaeval'), texts.rcaeval), 'must NOT be reachable from RCAEval').toBe(
        false,
      );
    }
    // The NEGATIVE direction, asserted rather than assumed: an option in the third table must be
    // accepted by both parsers and reachable from NEITHER workflow. Without this the table would be a
    // place to park a hole — the object would silence `bothRequired` while nothing checked the claim
    // that made the exclusion legitimate.
    // The third table is empty and the emptiness is the assertion: an option parked here is an option nobody
    // reaches, and the only member this table ever had left for the stronger state one table below.
    expect(Object.keys(OPERATIONAL_OPTIONS_REACHABLE_FROM_NEITHER)).toEqual([]);
    for (const [option, reason] of Object.entries(OPERATIONAL_OPTIONS_REACHABLE_FROM_NEITHER)) {
      expect(both, `${option} must still be accepted by BOTH parsers`).toContain(option);
      expect(reason.length, `${option} needs a reason`).toBeGreaterThan(60);
      for (const which of ['fse26', 'rcaeval'] as const) {
        const flag = [...accepted[which].entries()].find(([, o]) => o === option)?.[0];
        expect(flag, `${which} accepts ${option}`).toBeDefined();
        expect(reaches(flag!, texts[which]), `${which} must NOT reach ${flag}`).toBe(false);
      }
    }
    // The FOURTH direction: reachable from a workflow, and nameable by no input, because the value is derived by
    // an action from the corpus that job just downloaded. Both halves are asserted — a flag that reached a
    // workflow without its deriving action would be a path the workflow typed, which is the state the third table
    // used to forbid and the reason this one has to be stronger.
    for (const [option, derivation] of Object.entries(
      OPERATIONAL_OPTIONS_REACHABLE_BY_DERIVATION,
    )) {
      expect(both, `${option} must still be accepted by BOTH parsers`).toContain(option);
      expect(derivation.reason.length, `${option} needs a reason`).toBeGreaterThan(80);
      // No input in EITHER workflow may derive onto this option: `flagOfInput` is the same derivation the
      // classification test uses, so an input named after the knob would be caught here rather than at dispatch.
      for (const which of ['fse26', 'rcaeval'] as const) {
        const inputs = which === 'fse26' ? fse26Inputs : rcaevalInputs;
        for (const name of inputs) {
          const bound = accepted[which].get(flagOfInput(name));
          expect(bound, `input ${name} in ${which} must not name ${option}`).not.toBe(option);
        }
      }
      // And every workflow that reaches the flag consults the action that owns the value.
      for (const which of ['fse26', 'rcaeval'] as const) {
        const flag = [...accepted[which].entries()].find(([, o]) => o === option)?.[0];
        if (flag === undefined) continue;
        if (!reaches(flag, texts[which])) continue;
        expect(texts[which], `${which} reaches ${flag}`).toContain(`uses: ./${derivation.action}`);
      }
    }
  });

  it('forwards every declared knob input, so an input nobody passes cannot exist', () => {
    // The third direction, and it cost a dispatch to find. Every other assertion here reads a NAME: the
    // table says which input exposes a knob, the input's name derives a flag, and the runner's parser is
    // asked whether it accepts that flag. None of them asks whether the WORKFLOW passes it. Measured:
    // `topo_discount` was declared as a `workflow_dispatch` input, registered in this table, accepted by the
    // runner's parser, and forwarded by nothing — so dispatching `topo_discount=0.25` produced a nine-cell
    // run whose own `signals:` line read `topoDiscount=0`, and the reading was interpreted as a measured
    // refutation before the config line was compared with the request. An input declared and never
    // forwarded is a knob only a commit can turn, which is the failure the dispatch-surface-audit benchmark note names.
    //
    // A SHARED input is skipped here because its reach is asserted flag by flag in the test above.
    const texts = {
      fse26: readFileSync(FSE26_WORKFLOW, 'utf8'),
      rcaeval: readFileSync(RCAEVAL_WORKFLOW, 'utf8'),
    };
    const unforwarded: string[] = [];
    for (const [option, knob] of Object.entries(KNOBS)) {
      for (const which of ['fse26', 'rcaeval'] as const) {
        const input = knob[which];
        if (input === null || input in SHARED_INPUTS) continue;
        if (!reaches(knob.flag, texts[which])) {
          unforwarded.push(`${which}: ${input} declares ${option} but never passes ${knob.flag}`);
        }
      }
    }
    expect(unforwarded).toEqual([]);
    // …and "somewhere" is not enough. `reaches()` answers whether ANY step can spell a flag, and a knob
    // forwarded by six of the seven golden invocations passes it while producing a run that mixes two
    // configurations — measured: deleting one of `topo_discount`'s seven blocks left this test green.
    // The yardstick is the knob's own SIBLING, `--topo-weight`, which is this discount's additive form and
    // is wired at every invocation: wherever a step expands the ranking array with the weight it must
    // expand it with the discount, so the two counts are equal and so are the STEP SETS that carry them.
    const steps = (yml: string): string[] => yml.split(/^ {6}- /m).slice(1);
    const carrying = (yml: string, flag: string): number =>
      steps(yml).filter((step) => reaches(flag, step)).length;
    const weightSites = carrying(texts.rcaeval, '--topo-weight');
    expect(weightSites, "the sibling knob's own wiring is the yardstick").toBeGreaterThan(5);
    // The per-step group: every invocation that expands the ranking array with ONE of these expands it
    // with all of them. `--topo-discount` left the group when its input was retired, which is why the
    // group is a named list rather than "every flag in the table".
    for (const flag of [
      '--anomaly-trend-weight',
      '--anomaly-burst-weight',
      '--anomaly-cv-weight',
    ]) {
      expect(carrying(texts.rcaeval, flag), `${flag} is forwarded at every invocation`).toBe(
        weightSites,
      );
    }
    // Non-vacuity: the population walked must be the knobs that declare an input, not an empty set.
    const walked = Object.values(KNOBS).filter(
      (knob) =>
        (knob.rcaeval !== null && !(knob.rcaeval in SHARED_INPUTS)) ||
        (knob.fse26 !== null && !(knob.fse26 in SHARED_INPUTS)),
    );
    expect(walked.length).toBeGreaterThan(10);
  });

  it('parses every packed block as SHELL, so a missing `;;` cannot reach a dispatch', () => {
    // Measured, in a previous revision, on a real dispatch: a key was added to the `anomaly_knobs` block and its
    // `case` arm was inserted between the neighbour's `esac` and that neighbour's `;;`. The seven copies all
    // FAILED the same way and every assertion above passed, because they ask whether a flag's TEXT appears in
    // the file — and it did. The run died in `bash` with `syntax error near unexpected token ')'` at the
    // generated script's line 120, i.e. in the `case` statement of a step that had already passed
    // `reaches()`: the worst shape of failure available, one level below the one the copy census closed.
    //
    // So the unit of this claim is the SHELL, not the text. `bash -n` parses without executing, so a fragment
    // needs nothing but the loop header to be a complete program, and no array the body appends to has to
    // exist for the parse to succeed.
    // Two loop SHAPES, because the two workflows read their blocks differently: the golden half splits the
    // string with `tr` inside the loop header, and the FSE'26 half reads it into an array first. A single
    // extraction would have found one of them and reported the other as clean.
    const spans = (yml: string, header: string, terminator: RegExp): string[] => {
      const found: string[] = [];
      let at = yml.indexOf(header);
      while (at !== -1) {
        const end = yml.slice(at).search(terminator);
        if (end === -1) throw new Error(`unterminated loop at byte ${at}`);
        found.push(yml.slice(at, at + end));
        at = yml.indexOf(header, at + header.length);
      }
      return found;
    };
    const shapes = [
      {
        file: RCAEVAL_WORKFLOW,
        input: 'anomaly_knobs',
        header: `for kv in $(echo "\${{ inputs.anomaly_knobs }}" | tr ',' ' ')`,
        terminator: /\n\s{10}done\b/,
      },
      {
        file: FSE26_WORKFLOW,
        input: 'ranking_knobs',
        header: 'for pair in "${KNOB_PAIRS[@]}"; do',
        terminator: /\n\s{12}done\b/,
      },
    ] as const;
    const checked: string[] = [];
    for (const shape of shapes) {
      const yml = readFileSync(shape.file, 'utf8');
      const copies = spans(yml, shape.header, shape.terminator);
      expect(copies.length, `${shape.input} has no copies to check`).toBeGreaterThanOrEqual(1);
      for (const [index, span] of copies.entries()) {
        const parsed = spawnSync('bash', ['-n'], { input: `${span}\ndone\n`, encoding: 'utf8' });
        expect(
          parsed.stderr,
          `${shape.input} copy ${index + 1} of ${shape.file.split('/').pop()} is not valid shell`,
        ).toBe('');
        expect(parsed.status, `${shape.input} copy ${index + 1} did not parse`).toBe(0);
        checked.push(`${shape.file.split('/').pop()}:${shape.input}#${index + 1}`);
      }
    }
    // Non-vacuity on the POPULATION: the seven golden copies plus the one FSE'26 block are what this test
    // exists for, and an extraction that found none would satisfy every assertion above while parsing nothing.
    expect(checked.length).toBeGreaterThanOrEqual(2);
  });

  it('never lets a step PIN a flag that an array it expands also sets', () => {
    // The direction no other assertion here reads. Every check above asks whether a KNOB is
    // reachable; none asked what a single command line means when it names the same knob twice, and
    // the answer is not a property of the knob but of the parser's tie-break — which is exactly why
    // it went unseen through the change that created it. A previous revision made the log mode dispatchable
    // on the golden half and passed the new flag at all seven ranking sites, including the RE3 job's
    // novelty reference, whose mode is pinned by hand on the same command line. Measured: the parser
    // honours the LAST occurrence, so the reference silently ran a candidate's mode and filed it
    // under the reference's name.
    //
    // The invariant is stated over POPULATIONS rather than over this one flag, because the flag will
    // change and the shape will not: a step may pin a flag, or it may expand an array that sets one,
    // never both.
    // BOTH workflows, because the shape is not RCAEval-specific: FSE'26 has one runner step and
    // could grow the same defect, and a fence over one workflow is half a fence. The counts below
    // are what makes the difference between "clean" and "unread" visible.
    const counts: Record<string, number> = {};
    for (const [which, path] of [
      ['rcaeval', RCAEVAL_WORKFLOW],
      ['fse26', FSE26_WORKFLOW],
    ] as const) {
      const blocks = runBlocks(readFileSync(path, 'utf8'));
      counts[which] = blocks.length;
      const offenders: string[] = [];
      for (const block of blocks) {
        const viaArray = new Set<string>();
        for (const name of block.expanded) {
          for (const flag of block.arrays.get(name) ?? []) viaArray.add(flag);
        }
        const twice = [...block.literals].filter((flag) => viaArray.has(flag)).sort();
        if (twice.length > 0)
          offenders.push(`${which}: ${block.label} states ${twice.join(', ')} twice`);
      }
      expect(offenders, `${which} must not pin a flag its own arrays set`).toEqual([]);
    }
    // Non-vacuity: the population has to be real. Steps that expand an array which adds at least one
    // flag are the only ones the invariant can be violated by, and there must be several, or the
    // loop above would be asserting over an empty set of interesting shapes. The second count is the
    // one that failed when the helper was broken, so it is kept as the guard on the guard.
    expect(counts.rcaeval).toBeGreaterThan(5);
    expect(counts.fse26).toBeGreaterThan(0);
    const withArrayFlags = [
      ...runBlocks(readFileSync(RCAEVAL_WORKFLOW, 'utf8')),
      ...runBlocks(readFileSync(FSE26_WORKFLOW, 'utf8')),
    ].filter((block) => block.expanded.some((n) => (block.arrays.get(n)?.size ?? 0) > 0));
    expect(withArrayFlags.length).toBeGreaterThan(4);
  });

  describe('every workflow respects the dispatch surface GitHub actually allows', () => {
    /**
     * GitHub's own limit, and the number this suite exists to keep in view.
     *
     * A `workflow_dispatch` accepts **at most 25 `inputs`**. Past that the workflow file is not merely large,
     * it is INVALID: the push-triggered validation run fails and `POST .../dispatches` is refused with
     * `HTTP 422: you may only define up to 25 inputs for a workflow_dispatch event`.
     *
     * **Nothing counted them until GitHub refused them.** A previous revision added eight named inputs to
     * `fse26-benchmark.yml` - every one of them a real knob the surface was missing - and took it from 22 to
     * 30. The eight were correct and the count was fatal, which is the class of defect this file is for: not a
     * wrong value, a missing BUDGET. The fix was to carry the eight through one input, and this is the guard
     * that makes the budget a fact rather than a memory.
     *
     * It is asserted over every workflow rather than the one that broke, because the limit is a property of
     * the event and not of a file, and because the RCAEval half is already at 21 - five under.
     */
    const GITHUB_DISPATCH_INPUT_LIMIT = 25;

    const workflows = readdirSync(WORKFLOW_DIR)
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .sort();

    it('declares at most the 25 inputs a workflow_dispatch accepts, and declares them on EVERY file', () => {
      expect(
        workflows.length,
        'no workflows found; the directory constant is wrong',
      ).toBeGreaterThan(10);
      for (const name of workflows) {
        const yml = readFileSync(resolve(WORKFLOW_DIR, name), 'utf8');
        if (!yml.includes('workflow_dispatch')) continue;
        const count = inputNames(yml).length;
        expect(
          count,
          `${name} declares ${count} inputs; GitHub allows ${GITHUB_DISPATCH_INPUT_LIMIT}`,
        ).toBeLessThanOrEqual(GITHUB_DISPATCH_INPUT_LIMIT);
      }
    });

    /**
     * The second budget on the same surface, and the one nothing counted.
     *
     * The 25-input limit above is a budget on how many NAMES a dispatch may declare. This is a budget on
     * how much TEXT one step may carry, and it fails differently: 25 inputs is refused at dispatch time
     * with a 422 that names the count, while 21 000 characters is refused at PUSH time by the validator,
     * which reports the file as invalid and never runs it. A previous revision's one-branch addition to the
     * allow-list reached 21 566 and took the FSE'26 half's dispatch surface offline without a single red
     * test — the census parsed the file happily, because a parser does not have a size opinion.
     *
     * The budget is asserted over every workflow for the reason the input limit is: it is a property of
     * the event, and the file most likely to grow is not the file that just grew.
     */
    const GITHUB_STEP_SCRIPT_LIMIT = 21_000;

    it('keeps every step script inside the 21 000-character limit the platform validates', () => {
      let largest = 0;
      let carrier = '';
      for (const name of workflows) {
        for (const script of runScripts(readFileSync(resolve(WORKFLOW_DIR, name), 'utf8'))) {
          if (script.length > largest) {
            largest = script.length;
            carrier = name;
          }
          expect(
            script.length,
            `${name}: a step script is ${script.length} characters; GitHub validates each run value against ${GITHUB_STEP_SCRIPT_LIMIT} and refuses the FILE past it, so this step must be trimmed rather than extended`,
          ).toBeLessThanOrEqual(GITHUB_STEP_SCRIPT_LIMIT);
        }
      }
      // Non-vacuity, because a decoder that finds nothing would satisfy the loop above trivially, so finding a
      // large script is the proof that block scalars are being read rather than skipped.
      expect(
        largest,
        'no large step script was decoded; the extractor is not reading block scalars',
      ).toBeGreaterThan(15_000);
      // The carrier moved in a previous revision, back in 514, back again in 515, and back to FSE'26 in 535:
      // `labelpriorheadpin=` took RCAEval's largest script to 21 098 — past the 21 000 platform limit — and
      // trimming duplicated comments in the `RANKING_ARG` block brought it to 20 428, handing the title back
      // to FSE'26 at 20 693. A pin that said "some file" would have recorded that as nothing. A trim that
      // hands the title back fails here, and that failure is the signal to update this sentence rather than
      // to delete the assertion.
      expect(carrier).toBe('fse26-benchmark.yml');
    });

    it('has the two benchmark workflows sized so the budget is visible, not merely satisfied', () => {
      // A report rather than an assertion, pinned as exact counts so a change to either is a deliberate edit
      // and not a drift. `benchmark-rcaeval` is the one to watch: it is the larger surface and it is the half
      // a new knob is most likely to be added to first.
      // 25 = the hard limit itself. `event_extra_labels` (it.261) took the surface to 24 and
      // `terms_dump` (it.262) takes the last slot, so the NEXT axis cannot be a new input: it has to be packed
      // into an existing one the way `ranking_knobs` already packs sixteen weights. That is not a nuisance —
      // the count is the measured size of the knob surface, and a surface that needs 25 dispatch inputs to
      // describe one ranking is the symptom the architecture-audit-262 benchmark note prices.
      expect(inputNames(readFileSync(FSE26_WORKFLOW, 'utf8'))).toHaveLength(25);
      expect(inputNames(readFileSync(RCAEVAL_WORKFLOW, 'utf8')).length).toBeLessThanOrEqual(
        GITHUB_DISPATCH_INPUT_LIMIT,
      );
    });
  });
});
