/**
 * The ONE assembly point of an RCAEval case's benchmark inputs.
 *
 * ## Why this module exists
 *
 * The corpus an RCAEval case presents to the engine is not just its metrics: it is the metrics, a call graph
 * — **augmented from the case's own observed spans** — plus the two direction-carrying inputs and, on RE3, the
 * per-service span-activity counts. Three files assembled that corpus, and **the shipped path and the study's
 * path did not assemble it the same way**:
 *
 * - `run-rcaeval.ts` (the golden) calls `augmentTopologyWithTraces(callGraph, spans, { minCallFrequency: 1 })`
 *   for **every case that has traces**. Its own artifact records the size of that step: `50/50 cases with
 *   traces, 50 pruned, avg edges: 20 → 9` (RE2 OB), `218 → 39` (RE2 TT), `23 → 9` (RE3 OB), `218 → 41`
 *   (RE3 TT). RE1 carries no traces and records none.
 * - `run-ablation.ts` **never called it**. Its only route to an augmentation was the runner's
 *   `TraceValidationOptions`, gated on the `traceAugmentation` feature flag — and that arm passed
 *   `{ minCallFrequency: 0, discoverNewEdges: false, pruneUnobserved: true }`, which is **not the shipped
 *   augmentation** but a third, different one.
 * - `run-fse26.ts` **never called it either**, and reads no spans at all.
 *
 * So the study ranked on the **unpruned** graph, the FSE'26 half ranked on the unpruned graph, and the
 * published RCAEval cells ranked on the pruned one. The measured cost of that difference, taken from the two
 * artifacts rather than argued: **one cell of fourteen** — RE2 TrainTicket, +1.8pp in the unpruned direction —
 * with the other thirteen identical per fault type. It is small, and it is not the point. The point is that
 * *which graph a run ranks on was a property of which runner you invoked*, which is the same failure this
 * repository has now repaired twice for other quantities: **a property with no owner drifts.**
 *
 * ## The direction-carrying fields, and the cap
 *
 * `edgeLatency` comes from the case's own loaded span list, which is capped (`loadTraces`'s 10 000 spans and a
 * byte PREFIX), while `failedTraceEdges` comes from a separate streaming pass over `traces.csv` that reads the
 * whole file. `run-rcaeval.ts` composes them that way, the shipped `latWeight` multiplies the capped one, and
 * **a repair that unified them would move a published number**. So the owner reproduces the composition rather
 * than improving it, and this paragraph is the record of that choice.
 *
 * ## The latency channel: three views of one quantity, and two suppressors (a previous revision)
 *
 * `edgeLatency` is the input the shipped **`latWeight = 0.561495`** multiplies — one of the three terms that
 * dominate the ranking — and on **every** RCAEval cell it has been an **empty array**. Two independent
 * mechanisms can produce that, and until this iteration the artifact could not tell them apart:
 *
 * 1. **A unit defect.** `BenchmarkTraceSpan.startTime` is declared `// Unix milliseconds`;
 *    `normalizeTraceStartTime` divides microseconds by 1000 precisely so the value is comparable with
 *    `injectTimeMs`, and the loader's own duration docblock states that contract in as many words. The
 *    expression this repository shipped scaled it by 1000 a **second** time, so `after` is true for EVERY
 *    span, no edge can have a pre-injection mean, and `toEngineDirectionalInputs` returns `[]` — on **every**
 *    corpus, not on this one.
 * 2. **A truncating cap.** `tryLoadTraces` reads a byte PREFIX (`(10_000 + 1) * 256` bytes ≈ 2.6 MB), and
 *    `countTraceActivityByService`'s own docblock records that this "truncates before the post-injection
 *    window". With the unit repaired, the capped route may therefore STILL see no post-injection span.
 *
 * The third route is the one nobody takes: `countDirectionalInputs` derives `edgeLatency` over the WHOLE file
 * in the very streaming pass whose `failedTraceEdges` this owner keeps — and it was dropped one line later, at
 * zero saving. So the owner now derives all three views in one assembly and keeps them:
 *
 * | view | input | start-time unit | what it is |
 * | --- | --- | --- | --- |
 * | `shipped` | the capped span list | scaled twice | the composition that published the nine cells |
 * | `capped` | the capped span list | as the loader normalises it | the same cap, unit repaired |
 * | `whole-file` | the streaming pass | as the loader normalises it | the only view that can hold both sides |
 *
 * Which view a run ranks on is a **corpus** property, stated at every call site rather than defaulted — the
 * reason `prismPooling` exists: *an option a caller can name and a call site omits is an open axis.* The
 * published cells' view is `shipped`, because a repair that silently changed the input would move a published
 * number, and the honest order is to MEASURE the move before taking it.
 *
 * @module benchmarks/rcaeval-corpus
 */

import { join } from 'node:path';

import type { ServiceCallGraph, TraceSpan } from '../../src/core/index.js';
import type { FaultEdgeLatency } from '../../src/core/interfaces/rca-engine.js';
import {
  countDirectionalInputs,
  countTraceActivityByService,
  type InjectionAnchorProvenance,
  type RCAEvalLoader,
} from '../../src/kinetic/benchmarks/loaders/rcaeval-loader.js';
import type {
  BenchmarkCase,
  BenchmarkTraceSpan,
  RCAEvalCase,
} from '../../src/kinetic/benchmarks/loaders/types.js';
import { augmentTopologyWithTraces } from '../../src/kinetic/signals/trace-topology.js';
import { isRestartMarkerMessage } from '../../src/tree/pruning/restart-evidence.js';

import { toEngineDirectionalInputs, type LatencyRouteEntry } from './directional-evidence.js';

/** Which suite a case belongs to, as the engine's case type names it. */
export type RCAEvalSuiteName = 'rcaeval-re1' | 'rcaeval-re2' | 'rcaeval-re3';

/** Where every case in one population got its injection boundary, reduced to counts. */
export interface InjectionAnchorCensus {
  /** The population size. */
  readonly cases: number;
  /** Cases whose `inject_time.txt` was read and falls inside the case's own telemetry span. */
  readonly declared: number;
  /** Cases whose boundary was repaired from exactly one decimal slip. */
  readonly rescaled: number;
  /** Cases that declared nothing, and were given the midpoint of a full corpus window. */
  readonly centred: number;
  /** Cases no boundary could be established for: they split at zero, so their pre side is empty. */
  readonly unusable: number;
}

/**
 * Reduce per-case provenances to the counts a report prints.
 *
 * @param provenances - One provenance per assembled case.
 * @returns The counts, with `cases` = the population size.
 */
export function summarizeInjectionAnchors(
  provenances: readonly InjectionAnchorProvenance[],
): InjectionAnchorCensus {
  let declared = 0;
  let rescaled = 0;
  let centred = 0;
  let unusable = 0;
  for (const p of provenances) {
    if (p === 'declared') declared++;
    else if (p === 'rescaled') rescaled++;
    else if (p === 'centred') centred++;
    else unusable++;
  }
  return { cases: provenances.length, declared, rescaled, centred, unusable };
}

/**
 * Render the anchor census, with the one number that makes it actionable.
 *
 * **Why this line exists.** `latency-routes` already prints `no anchor N`, and that number was written when an
 * unusable boundary was also a ZERO one — the two were the same fact. They are not any more: the loader now
 * repairs a boundary the corpus failed to write, so a case that used to count as unanchored counts as anchored
 * again, and a census that printed only the repaired total would read exactly like a corpus that never had the
 * defect. The four classes are therefore printed separately, and the DERIVED total is named, because a cell whose
 * anchor was inferred is a cell whose split rests on an inference — true on 14 of the corpus's 735 cases, and
 * stated rather than absorbed.
 *
 * @param c - The counts.
 * @param label - The cell or population the counts describe.
 * @returns One line.
 */
export function formatInjectionAnchors(c: InjectionAnchorCensus, label: string): string {
  const derived = c.rescaled + c.centred;
  return (
    `anchor[${label}]: ${c.cases} cases | declared ${c.declared} | derived ${derived} ` +
    `(rescaled ${c.rescaled}, centred ${c.centred}) | unusable ${c.unusable}`
  );
}

/**
 * The shipped augmentation's options, in the one place they are stated.
 *
 * `{ minCallFrequency: 1 }` is what `run-rcaeval.ts` passes and what `TraceTopologyConfig`'s own defaults
 * are, so naming the constant makes the shipped corpus a value rather than an accident of two omitted
 * arguments. A different threshold is a different corpus, not a tunable.
 */
export const SHIPPED_TRACE_AUGMENTATION = { minCallFrequency: 1 } as const;

/**
 * Which input `edgeLatency` was derived from, and how its start times were handled.
 *
 * A closed union rather than a runtime table: `views[source]` is total over it, so a member added here and not
 * derived is a compile error at the one place the views are built — the same guarantee a `Record` would give,
 * without a table whose only reader would be a test.
 */
export type LatencySource = 'shipped' | 'capped' | 'whole-file';

/**
 * The view a run ranks on when no input says otherwise — **`whole-file` since a previous revision**, the view that
 * carries no unit defect.
 *
 * ## What it replaced, and why the replacement is a bug fix rather than a knob
 *
 * `shipped` scales an already-millisecond start time by 1000 a second time, so every span lands after the
 * injection anchor and the derived `edgeLatency` is **empty on every cell** — `latency-routes` prints `rows:
 * shipped 0` for all nine. Two mechanisms were therefore inert on the whole golden half: the `lat` term, whose
 * `latWeight=0.561495` is the largest weight in the ranking, and the failed-edge direction gate, whose second
 * observable is the same array. Keeping a unit bug because it scored better on one cell was the wrong trade,
 * and the earlier record's note that `whole-file` moves RE2-OB −2.3 is the price of not making it.
 *
 * ## The measurement that enrolled it (run `40128592846`, the whole-file view on the current default)
 *
 * | cell | `shipped` | `whole-file` | Δ |
 * | --- | ---: | ---: | ---: |
 * | RE2-TrainTicket | 71.1 | **74.4** | **+3.3** (delay 73.3 → 86.7, mem 80.0 → 86.7) |
 * | RE2-OnlineBoutique | 86.7 | **84.4** | **−2.3** (delay 80.0 → 66.7, socket 93.3 → 86.7, loss 53.3 → 60.0) |
 * | the other seven | — | — | **0** |
 *
 * The gain lands on the only cell this project was behind on — **RE2-TrainTicket 74.4 against GALA+'s 73.3** —
 * and the cost lands on a cell it leads by 27.7 pp. Exchanging a second place for 2.3 pp of a first-place margin
 * is what "SOTA on every benchmark" means, and the residue is named rather than netted away: **two fault types
 * regress on RE2-OnlineBoutique**, worth one and a half cases each.
 *
 * ## What it did NOT do, said here so it is not read into the number
 *
 * The direction gate went from CANNOT FIRE to CAN at once, and **`loss` on RE2-TrainTicket did not move at all**
 * (33.3 before and after). The columns that moved are latency-shaped, so the live mechanism is the `lat` term,
 * not the direction one; The latency-channel-views benchmark note records the falsification and names the run that
 * separates the two. The gain is real, its attribution is not yet measured, and one dispatch apart is the
 * difference between the two sentences.
 */
export const DEFAULT_LATENCY_SOURCE: LatencySource = 'whole-file';

/**
 * The union's members, as the option surface's own guard reads them.
 *
 * A `Record` beside the union for the reason `PRISM_POOLINGS` is one: the union is a TYPE, so nothing at
 * runtime can enumerate it, and a parser that hard-codes the members it happens to test is how
 * `--log-signal-mode` came to accept two members of a six-member union while printing a confident number
 * for the other four. Nothing in this module reads this table — its reader is the CLI's guard — which is
 * the same relationship `LOGSIGNAL_MODES` has with the runner that consults it.
 */
export const LATENCY_SOURCES: Readonly<Record<LatencySource, true>> = {
  shipped: true,
  capped: true,
  'whole-file': true,
};

/**
 * Whether a raw argument names a view.
 *
 * `hasOwnProperty.call` rather than `in`: a `Record` is an object, so the prototype chain makes
 * `toString`, `constructor` and `__proto__` reachable and `in` would accept all three — and `toString`
 * is a token a dispatch can really send. Mirrors `isPrismPooling`, the guard this union's option is
 * spelled after.
 */
export function isLatencySource(value: string): value is LatencySource {
  return Object.prototype.hasOwnProperty.call(LATENCY_SOURCES, value);
}

/**
 * The corpus line: which view the run ranked on, as the artifact states it.
 *
 * A SEPARATE line from the signals line, and on the other side of the engine's boundary: that line's
 * membership is held in both directions to the options the engine's constructor receives, and this is not one
 * of them — it changes the INPUT rather than a weight. Rendering it here, in the module that owns the three
 * views, is what stops it being a second spelling: the values it can print are exactly the union's members.
 *
 * It exists because the alternative is an artifact that cannot be attributed. Two runs whose `signals:` lines
 * are byte-identical would have ranked on two different corpora, and the nine cells they printed would be
 * two different measurements filed under one configuration — which is the failure the signals line itself was
 * created to prevent, at the level the signals line cannot see.
 *
 * @param latencyFrom - The view the assembled cases carry.
 * @returns The line, without indentation.
 */
export function formatCorpusLine(latencyFrom: LatencySource): string {
  return `corpus: latencyView=${latencyFrom}`;
}

/** The three views, as arrays, for one case. Every view is `[]` when the case carried no spans. */
export interface LatencyViews {
  readonly shipped: readonly FaultEdgeLatency[];
  readonly capped: readonly FaultEdgeLatency[];
  readonly 'whole-file': readonly FaultEdgeLatency[];
}

/** How a case's capped span list is distributed across the injection boundary. */
export interface CapSides {
  /** Spans in the capped list, on both sides. */
  readonly spans: number;
  readonly pre: number;
  readonly post: number;
}

/**
 * Count a capped span list's spans on each side of the injection.
 *
 * The counts are what turns "the channel is empty" into a statement about a MECHANISM: a list with
 * `pre === 0` cannot yield a pre-injection mean however correct the rest of the derivation is, and a list with
 * `post === 0` says the cap landed before the window. Without them the two are one number.
 *
 * @param spans - The case's capped span list, with `startTime` in the unit the loader normalises it to.
 * @param injectTimeMs - The fault injection time in Unix milliseconds, the same anchor the engine receives.
 * @returns The three counts. An empty list is `{spans: 0, pre: 0, post: 0}`.
 */
export function countCapSides(
  spans: ReadonlyArray<{ readonly startTime: number }>,
  injectTimeMs: number,
): CapSides {
  let pre = 0;
  for (const span of spans) if (span.startTime < injectTimeMs) pre += 1;
  return { spans: spans.length, pre, post: spans.length - pre };
}

/** What the caller wants the corpus to contain. */
export interface CorpusAssemblyOptions {
  /**
   * Whether to augment the call graph from the case's own observed spans.
   *
   * A CORPUS property, not a ranking feature: the shipped RCAEval path passes `true` for every case, and a
   * run that passes `false` ranks on a graph the published cells do not. Its only honest use is a study that
   * measures the corpus itself.
   */
  readonly augmentFromTraces: boolean;
  /**
   * Whether to attach the per-service span-activity counts.
   *
   * Gated by the caller rather than decided here, because it is expensive (a streaming pass over a file that
   * reaches ~27 MB) and it is only meaningful on RE3: the "more spans ⇒ source" mechanism holds for RE3's
   * code-level faults and not for RE1/RE2's resource and route faults, where a span rise is not a source
   * signature.
   */
  readonly traceActivity: boolean;
  /**
   * Which view of `edgeLatency` the assembled case carries — i.e. which corpus the engine ranks on.
   *
   * REQUIRED, unlike the two above, because this one has a non-trivial default with a consequence: the
   * published cells are the `shipped` view, whose array is empty by the unit defect, so a caller that omitted
   * the field would rank on a corpus no artifact names. See `LatencySource`.
   */
  readonly latencyFrom: LatencySource;
}

/** A case's assembled inputs, plus what the assembly did to the graph and to the latency channel. */
export interface AssembledRCAEvalCase {
  /** The case the engine will rank on: metrics, the (possibly augmented) graph, and every derived input. */
  readonly benchCase: BenchmarkCase;
  /** The graph after augmentation — what the engine actually receives. */
  readonly callGraph: ServiceCallGraph;
  /** Whether the case carried traces at all. */
  readonly traceUsed: boolean;
  /** Whether augmentation removed at least one edge from the caller's graph. */
  readonly pruned: boolean;
  /** Edge count before / after augmentation, so a run can report the size of the step it took. */
  readonly edgesBefore: number;
  readonly edgesAfter: number;
  /**
   * Log rows the loader READ, before the retention filter below.
   *
   * Kept because the filter changes what `benchCase.logs` holds and a diagnostic that said "N cases with
   * logs" from the filtered array would be reporting "N cases with ERROR/FATAL logs" — a different, and
   * less useful, fact about the corpus. The pre-filter count keeps that line's meaning.
   */
  readonly logRowsRead: number;
  /**
   * All three views, kept so a study can measure the channel under each WITHOUT paying for a second
   * assembly: the whole-file view comes out of the streaming pass this function already runs, and the capped
   * views out of a pure in-memory reduction of a list it already holds.
   */
  readonly latencyViews: LatencyViews;
  /** This case's contribution to the latency-route census: one row-count per view, plus the cap's sides. */
  readonly latencyRoute: LatencyRouteEntry;
  /**
   * What the span-name join did: spans read, spans bound to an id, spans dropped.
   *
   * Reported because the alternative is the silence this join was written for: a case whose spans use
   * another vocabulary assembles a graph with a phantom callee, and every edge-walking term then reports
   * "no evidence" — a number a reader cannot distinguish from a quiet corpus.
   */
  readonly spanServices: SpanServiceCensus;
}

/**
 * The case the engine sees when its latency input comes from `source`.
 *
 * The selection lives here rather than in a runner because the views are this module's and a runner that
 * indexed them itself would be the second implementation of "which corpus is this" — the defect this module
 * exists to have repaired.
 *
 * @param benchCase - The assembled case, in any view.
 * @param views - The case's three views.
 * @param source - Which one to install.
 * @returns A case whose `edgeLatency` is that view. Nothing else differs.
 */
export function selectLatencyView(
  benchCase: BenchmarkCase,
  views: LatencyViews,
  source: LatencySource,
): BenchmarkCase {
  return { ...benchCase, edgeLatency: views[source] };
}

/**
 * Re-state a whole population under one latency view.
 *
 * @param cases - The assembled cases.
 * @param views - Case id → its three views, as `assembleRCAEvalCase` returned them.
 * @param source - Which view every case should carry.
 * @returns New case objects; the originals are untouched, so one assembly serves every row.
 */
export function applyLatencyView(
  cases: readonly BenchmarkCase[],
  views: ReadonlyMap<string, LatencyViews>,
  source: LatencySource,
): BenchmarkCase[] {
  return cases.map((c) => {
    const v = views.get(c.id);
    return v === undefined ? c : selectLatencyView(c, v, source);
  });
}

/**
 * Derive every latency view, and the cap's sides, from one case's spans.
 *
 * @param traces - The case's capped span list, `startTime` in the unit the loader normalises it to.
 * @param injectTimeMs - The injection anchor, in milliseconds.
 * @param wholeFile - The streaming pass's `edgeLatency`, which reads the whole file.
 * @returns The three views and the cap counts. All empty for an empty list.
 */
export function deriveLatencyViews(
  traces: readonly BenchmarkTraceSpan[],
  injectTimeMs: number,
  wholeFile: readonly FaultEdgeLatency[],
): { views: LatencyViews; capSides: CapSides } {
  const spans = traces.map((t) => ({
    spanId: t.spanId,
    parentSpanId: t.parentSpanId,
    service: t.service,
    startTime: t.startTime,
    duration: t.duration,
    status: t.status,
  }));
  return {
    views: {
      // The PUBLISHED composition, reproduced exactly — over-scale included — because the nine cells were
      // measured with it and a number that moves has to move on purpose.
      shipped: toEngineDirectionalInputs(
        spans.map((s) => ({ ...s, startTime: s.startTime * 1000 })),
        injectTimeMs,
      ).edgeLatency,
      capped: toEngineDirectionalInputs(spans, injectTimeMs).edgeLatency,
      'whole-file': wholeFile,
    },
    capSides: countCapSides(spans, injectTimeMs),
  };
}

/**
 * Bind a trace's service name to the case's own service id, or refuse to.
 *
 * ## The defect this exists for
 *
 * A trace file and a `metrics.json` are two artefacts of the same deployment, and they do not always spell a
 * service the same way. `RE2:OnlineBoutique` is the measured case: its spans name the front end
 * `frontendservice` while its metrics name it `frontend`. Nothing joined the two spellings, so
 * `augmentTopologyWithTraces` — which keeps only the edges a span confirms — dropped all seven YAML edges
 * that start at `frontend` and installed four edges from `frontendservice`, a node with no metrics at all.
 * On that cell the graph the engine ranked on was a phantom callee and an isolated front end, and every
 * edge-walking term read the absence as "no evidence" rather than as a naming problem. The streaming passes
 * key their rows on the same raw names, so the direction channel inherited the same defect.
 *
 * The join lives HERE rather than in the loader because it is a join: the loader reads one artefact, and this
 * module is the single owner of what is applied when several are combined. Keeping it there would also have
 * rewritten a loader contract its own suite pins — a `traces.csv` with no service column is attributed to
 * `unknown`, and that is a statement about the FILE, not about this case's ranking.
 *
 * ## The three rules, in order, and why only three
 *
 * 1. **Identity.** A name that is already an id is that id, and nothing reshapes it.
 * 2. **Spelling.** Lower-case and drop everything that is not alphanumeric, so `front-end`, `front_end` and
 *    `FrontEnd` are one key. This is the actual difference between the two artefacts, and it is mechanical.
 * 3. **The `service` token.** Re-try (2) after removing a trailing `service`/`services`, because the two
 *    vocabularies disagree by exactly that suffix (`frontend` / `frontendservice`).
 *
 * Anything else stays unresolved, and a NORMALISED key two ids both claim is refused rather than decided by
 * order: attributing one node's spans to another is the one error this join cannot repair downstream.
 *
 * @param serviceIds - The case's own service ids, which are the ids the ranking can express.
 * @returns A resolver: id for a resolvable name, `undefined` for a name that belongs to nothing measured.
 */
export function traceServiceResolver(
  serviceIds: readonly string[],
): (name: string) => string | undefined {
  const exact = new Set(serviceIds);
  const normalise = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const bySpelling = new Map<string, string | undefined>();
  for (const id of serviceIds) {
    const key = normalise(id);
    // Two ids sharing a spelling make that spelling undecidable, and `undefined` carries that fact.
    bySpelling.set(key, bySpelling.has(key) ? undefined : id);
  }

  return (name: string): string | undefined => {
    if (exact.has(name)) return name;
    const key = normalise(name);
    // `has` before `get`: a key that is present but maps to `undefined` is the ambiguous spelling, and
    // `get` alone cannot tell that apart from an absent key.
    if (bySpelling.has(key)) return bySpelling.get(key);
    const stripped = key.replace(/services?$/, '');
    return stripped === '' ? undefined : bySpelling.get(stripped);
  };
}

/**
 * What the reconciliation above did to one case's spans.
 *
 * `renamed` counts spans bound to an id, `dropped` those naming nothing the case measures — reported
 * separately because "the spans were in another vocabulary" and "the spans named unknown services" are two
 * different facts about a corpus, and folding them into one number would hide the first behind the second.
 */
export interface SpanServiceCensus {
  readonly total: number;
  readonly renamed: number;
  readonly dropped: number;
}

/**
 * Assemble one case's benchmark inputs, the way the published RCAEval cells are assembled.
 *
 * @param loader - The loader, for the traces file and the span-cap rule.
 * @param rawCase - The case as `loader.loadCase` returned it. Its `traces` are read, not consumed: the caller
 *   owns them and releases them after this returns.
 * @param meta - The suite and the case directory (the directory, not the loaded case, is what the streaming
 *   passes read).
 * @param callGraph - The caller's graph. Graph CONSTRUCTION (exact / embedding / semantic) is the caller's,
 *   because the two runners configure it differently; what is owned here is everything applied *to* it.
 * @param suiteName - The engine's name for this case's suite.
 * @param options - Whether to augment, whether to attach span activity, and which latency view to install.
 * @returns The assembled case, the size of the augmentation, and the latency channel's own census row.
 */
export async function assembleRCAEvalCase(
  loader: RCAEvalLoader,
  rawCase: RCAEvalCase,
  meta: { readonly suite: string; readonly dirPath: string },
  callGraph: ServiceCallGraph,
  suiteName: RCAEvalSuiteName,
  options: CorpusAssemblyOptions,
): Promise<AssembledRCAEvalCase> {
  const edgesBefore = callGraph.edges.length;
  let graph = callGraph;
  let traceUsed = false;
  let pruned = false;

  // ONE reconciliation, before anything reads a span: the augmenter, the latency views and the two
  // streaming passes must describe one service space, and the file's spelling is not it whenever the two
  // artefacts disagree (see `traceServiceResolver`).
  const resolveSpanService = traceServiceResolver(Object.keys(rawCase.metrics));
  const spansByCase: BenchmarkTraceSpan[] = [];
  let renamedSpans = 0;
  let droppedSpans = 0;
  for (const span of rawCase.traces ?? []) {
    const id = resolveSpanService(span.service);
    if (id === undefined) {
      droppedSpans += 1;
      continue;
    }
    if (id !== span.service) renamedSpans += 1;
    spansByCase.push(id === span.service ? span : { ...span, service: id });
  }
  const spanServices: SpanServiceCensus = {
    total: rawCase.traces?.length ?? 0,
    renamed: renamedSpans,
    dropped: droppedSpans,
  };
  const traces = spansByCase;

  if (traces.length > 0) {
    traceUsed = true;

    if (options.augmentFromTraces) {
      const spans: TraceSpan[] = traces.map((t) => ({
        traceId: t.traceId,
        spanId: t.spanId,
        parentSpanId: t.parentSpanId ?? '',
        service: t.service,
        operation: t.operationName,
        duration: t.duration,
        statusCode: t.status === 'ERROR' ? 500 : 200,
        isError: t.status === 'ERROR',
        startTime: t.startTime,
      }));
      graph = augmentTopologyWithTraces(graph, spans, SHIPPED_TRACE_AUGMENTATION);
      pruned = graph.edges.length < edgesBefore;
    }
  }
  const edgesAfter = graph.edges.length;

  // The case the engine will rank on, built ONCE — `toBenchmarkCase` reduces every metric series of the case,
  // so calling it a second time to read its anchor would double the cost of the commonest step in the run for
  // no statement the first call does not already make.
  let benchCase: BenchmarkCase = {
    ...loader.toBenchmarkCase(rawCase, graph, suiteName),
    failedTraceEdges: [],
    failedEdgeCalls: new Map<string, number>(),
    edgeLatency: [],
  };

  // The anchor every derivation below is split on, read from the case the ENGINE receives rather than
  // recomputed from `rawCase.injectTime` — one conversion, in the one owner of it, so the boundary the ranking
  // filters on and the boundary the channels split on cannot drift apart.
  const injectTimeMs = benchCase.injectTime;

  // Unconditional, and deliberately so: gating the streaming pass on a weight would re-create the defect it
  // repairs, because the shipped failed-edge weight is 0 and the artifact would go on reporting a starved
  // channel as a measured zero. It costs one streaming pass over a file the case already owns — and it is the
  // ONLY route that sees the post-injection window, so its two outputs are the ones the census reads.
  //
  // The resolver is the SAME one `loadCase` applied to the in-memory spans, and passing it here is not
  // symmetry for its own sake: the two paths key their rows on the file's raw service names, so a name that
  // resolves for the topology must resolve for the direction channel too, or the two halves of one case
  // describe two different service spaces. On `RE2:OnlineBoutique` the spans say `frontendservice` and every
  // edge it appears in was keyed on a service no ranking can express.
  const streaming = await countDirectionalInputs(
    join(meta.dirPath, 'traces.csv'),
    injectTimeMs,
    resolveSpanService,
  );

  const { views, capSides } = deriveLatencyViews(traces, injectTimeMs, streaming.edgeLatency);

  benchCase = {
    ...benchCase,
    failedTraceEdges: streaming.failedTraceEdges,
    failedEdgeCalls: streaming.calleeCalls,
    edgeLatency: views[options.latencyFrom],
  };

  if (options.traceActivity && meta.suite === 'RE3') {
    benchCase = {
      ...benchCase,
      traceActivity: await countTraceActivityByService(
        join(meta.dirPath, 'traces.csv'),
        injectTimeMs,
        resolveSpanService,
      ),
    };
  }

  // ── Retain only the log rows a consumer can read ──
  //
  // Every consumer of a case's logs discards a row whose level is not ERROR/FATAL before doing anything with
  // it: the five ranking loops in `src/tree/pruning/ranking-signals.ts` each open with that guard,
  // and this repository's own log diagnostics do the same. So the rows dropped here cannot reach a score or
  // a count — what they reached was the HEAP. RCAEval's `logs.csv` files run to millions of lines per case
  // and TrainTicket's are the largest, so retaining every row costs on the order of 240 MB per case and
  // ninety of them do not fit the runner's 12 GB. **That cost is why this benchmark was being ranked 50
  // cases per system**, i.e. it is the resource pressure that a silent cap turned into a claim.
  //
  // The LOADER is untouched: parsing every row, deriving severity and normalising the timestamp units is its
  // contract, asserted by its own suite, and it is what this filter READS. What changes is what a run holds
  // for the life of a group. See the benchmark-corpus-completeness benchmark note.
  const logRowsRead = benchCase.logs?.length ?? 0;

  return {
    benchCase:
      benchCase.logs === undefined
        ? benchCase
        : {
            ...benchCase,
            logs: benchCase.logs.filter(
              (l) =>
                l.level === 'ERROR' || l.level === 'FATAL' || isRestartMarkerMessage(l.message),
            ),
            // **The count this function already measured, put on the case instead of only in its result.** It was
            // returned as `logRowsRead` and the ablation loop dropped it, so the census could not tell a file that
            // held nothing from one whose rows were all filtered out. Law 40's holder is right here.
            logsReadRows: logRowsRead,
          },
    callGraph: graph,
    traceUsed,
    pruned,
    edgesBefore,
    edgesAfter,
    logRowsRead,
    spanServices,
    latencyViews: views,
    latencyRoute: {
      anchorPresent: injectTimeMs > 0,
      capSpans: capSides.spans,
      capPre: capSides.pre,
      capPost: capSides.post,
      shippedRows: views.shipped.length,
      cappedRows: views.capped.length,
      wholeFileRows: views['whole-file'].length,
    },
  };
}
