/**
 * One file holding every arm the label prior was measured at, on every corpus, with the metric's own name.
 *
 * ## Why this exists
 *
 * The prior is the only term in the engine whose reading depends on the CORPUS rather than on the term: on RCAEval
 * the flip between its two jurisdictions moves the head by twenty cases, on Cloud-OpsBench by ten, and on FSE'26 it
 * moves it by minus two. Those three numbers were measured in three iterations, written into three documents, and
 * never put side by side — and a sentence written from memory of them was published with one of the three carrying
 * the wrong sign. A reading that lives in prose can be misremembered; a reading that lives in a table beside the
 * artifact that produced it can only be edited.
 *
 * ## The unit, which is the whole discipline of this module
 *
 * `head` is a COUNT of cases whose first published answer is right. On RCAEval and on FSE'26 that count is `Top@1`;
 * on Cloud-OpsBench it is `CA@1`, candidate accuracy, a different question over a different denominator (156 cases
 * carrying a candidate set). The two are not interchangeable and they are not summable, so:
 *
 * - each corpus DECLARES its metric, and the formatter prints it beside the heading;
 * - {@link headDelta} refuses a comparison whose two arms sit in different corpora;
 * - the table has no grand total, because a total would be the sum of two different quantities.
 *
 * `at3` and `at5` are the same count at a depth of three and five, and they are nested by construction: every case
 * answered at rank one is answered at rank three. A row that violates nesting was transcribed from two runs, so it
 * is refused rather than printed. They are **absent** where the runner never measured a depth — RCAEval's golden
 * runner reports `Top@1` and nothing deeper — and absent prints as a dash, never as a zero, because a zero is the
 * reading "no case was answered" and a dash is the reading "nobody asked".
 *
 * ## What is NOT here
 *
 * No weights are applied and no case is re-scored. This module reads measurements taken elsewhere; the scoring
 * lives in `weight-replay.ts` (an artifact's arithmetic) and in the runners (a corpus walk). A ledger that could
 * compute would be a second owner of the numbers it exists to check.
 *
 * @module benchmarks/label-prior-ledger
 */

/** The corpora the prior has been measured on. Closed: a fourth name is a new measurement, not a new row. */
export const PRIOR_CORPORA = ['rcaeval', 'fse26', 'cloud-opsbench'] as const;

/** One of {@link PRIOR_CORPORA}. */
export type PriorCorpus = (typeof PRIOR_CORPORA)[number];

/** The metrics a head count can be. Closed for the same reason: `Acc@1` would be a third question. */
export const PRIOR_METRICS = ['Top@1', 'CA@1'] as const;

/** One of {@link PRIOR_METRICS}. */
export type PriorMetric = (typeof PRIOR_METRICS)[number];

/** The metric each corpus reports its head count in. Cloud-OpsBench ranks candidates; the other two rank services. */
const DEFAULT_METRICS: Readonly<Record<PriorCorpus, PriorMetric>> = {
  rcaeval: 'Top@1',
  fse26: 'Top@1',
  'cloud-opsbench': 'CA@1',
};

/** The engine's two jurisdictions, restated here because a ledger row states one. */
export const PRIOR_JURISDICTIONS = ['tail', 'everywhere'] as const;

/**
 * The fields one row may carry. Closed: `source` is the only free text, and it says which artifact the numbers came
 * from — a row that cannot say where it was measured is a row a reader has to trust.
 */
const ARM_FIELDS = new Set([
  'corpus',
  'arm',
  'weight',
  'gate',
  'jurisdiction',
  'cases',
  'head',
  'at3',
  'at5',
  'shipped',
  'source',
]);

/** One measured arm. */
export interface PriorArm {
  readonly corpus: PriorCorpus;
  readonly arm: string;
  readonly weight: number;
  readonly gate: number;
  readonly jurisdiction: (typeof PRIOR_JURISDICTIONS)[number];
  readonly cases: number;
  readonly head: number;
  readonly at3: number | undefined;
  readonly at5: number | undefined;
  /** Whether this is the row the engine ships, i.e. what every delta in its block is read against. */
  readonly shipped: boolean;
}

/** The whole ledger. */
export interface PriorLedger {
  readonly corpora: readonly PriorCorpus[];
  /** One metric per declared corpus. Partial because a ledger may declare a corpus and carry no row for it yet. */
  readonly metrics: Readonly<Partial<Record<PriorCorpus, PriorMetric>>>;
  readonly arms: readonly PriorArm[];
}

/** Reads a JSON value as an object, refusing anything else rather than coercing it. */
function objectOf(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what}: expected an object`);
  }
  return value as Record<string, unknown>;
}

/** Reads a finite number, refusing a string that would silently become one. */
function numberOf(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${what}: expected a finite number, got ${String(value)}`);
  }
  return value;
}

/** Reads one of a closed vocabulary. */
function memberOf<T extends string>(value: unknown, vocabulary: readonly T[], what: string): T {
  if (typeof value !== 'string' || !(vocabulary as readonly string[]).includes(value)) {
    throw new Error(`${what}: expected one of ${vocabulary.join(', ')}, got ${String(value)}`);
  }
  return value as T;
}

/**
 * Parses the ledger, refusing every row a reader could not check.
 *
 * @param raw - The parsed JSON value.
 * @returns The ledger, with each corpus's declared metric and shipped arm resolved.
 */
export function parsePriorLedger(raw: unknown): PriorLedger {
  const root = objectOf(raw, 'label-prior ledger');
  const declaredCorpora = root['corpora'];
  if (!Array.isArray(declaredCorpora) || declaredCorpora.length === 0) {
    throw new Error('label-prior ledger: no corpora declared');
  }
  const corpora = declaredCorpora.map((name) => memberOf(name, PRIOR_CORPORA, 'corpus'));

  const declaredMetrics = root['metrics'];
  const metrics: Record<string, PriorMetric> = {};
  for (const corpus of corpora) {
    const named =
      declaredMetrics === undefined ? undefined : objectOf(declaredMetrics, 'metrics')[corpus];
    metrics[corpus] =
      named === undefined
        ? DEFAULT_METRICS[corpus]
        : memberOf(named, PRIOR_METRICS, `metrics.${corpus}`);
  }

  const rows = root['arms'];
  if (!Array.isArray(rows)) throw new Error('label-prior ledger: expected an `arms` array');

  const seen = new Set<string>();
  const shippedIn = new Map<PriorCorpus, string>();
  const arms: PriorArm[] = [];
  for (const row of rows) {
    const entry = objectOf(row, 'arm');
    for (const key of Object.keys(entry)) {
      // A misspelt field (`gat` for `gate`) would otherwise be dropped and the row would declare the shipped
      // configuration while reading as a treatment — the exact defect the dispatch surface's own knob parser
      // refuses a typo for.
      if (!ARM_FIELDS.has(key)) throw new Error(`${key}: not a field this ledger reads`);
    }
    const corpus = memberOf(entry['corpus'], corpora, 'corpus');
    const arm = entry['arm'];
    if (typeof arm !== 'string' || arm.length === 0) throw new Error('arm: expected a name');
    const key = `${corpus}:${arm}`;
    if (seen.has(key)) throw new Error(`${key} appears twice in one corpus`);
    seen.add(key);

    const cases = numberOf(entry['cases'], `${key}.cases`);
    const head = numberOf(entry['head'], `${key}.head`);
    if (head > cases) throw new Error(`${key}: head ${head} exceeds its ${cases} cases`);
    const at3 =
      entry['at3'] === undefined || entry['at3'] === null
        ? undefined
        : numberOf(entry['at3'], `${key}.at3`);
    const at5 =
      entry['at5'] === undefined || entry['at5'] === null
        ? undefined
        : numberOf(entry['at5'], `${key}.at5`);
    if (at3 !== undefined && at3 < head)
      throw new Error(`${key}: at3 ${at3} is below head ${head}, and accuracy is nested`);
    if (at5 !== undefined && at3 !== undefined && at5 < at3) {
      throw new Error(`${key}: at5 ${at5} is below at3 ${at3}, and accuracy is nested`);
    }

    const shipped = entry['shipped'] === true;
    if (shipped) {
      const already = shippedIn.get(corpus);
      // A corpus with two shipped arms has no zero for its deltas, and the formatter would print whichever came
      // first — a table whose sign depends on row order.
      if (already !== undefined)
        throw new Error(`${corpus}: both ${already} and ${arm} are marked shipped`);
      shippedIn.set(corpus, arm);
    }

    arms.push({
      corpus,
      arm,
      weight: numberOf(entry['weight'], `${key}.weight`),
      gate: numberOf(entry['gate'], `${key}.gate`),
      jurisdiction: memberOf(entry['jurisdiction'], PRIOR_JURISDICTIONS, `${key}.jurisdiction`),
      cases,
      head,
      at3,
      at5,
      shipped,
    });
  }

  return { corpora, metrics, arms };
}

/** Finds a corpus's arm by name, or says which name was missing. */
function armIn(ledger: PriorLedger, corpus: PriorCorpus, name: string): PriorArm {
  const found = ledger.arms.find((row) => row.corpus === corpus && row.arm === name);
  if (found === undefined) throw new Error(`${corpus}: no arm named ${name}`);
  return found;
}

/**
 * Splits an arm reference into its corpus and name, so a qualified reference is a thing a caller can write.
 *
 * @param reference - `arm` (this corpus) or `corpus:arm` (an explicit one).
 * @param fallback - The corpus to read when the reference does not name one.
 */
function referenceOf(
  reference: string,
  fallback: PriorCorpus,
): { corpus: PriorCorpus; name: string } {
  const at = reference.indexOf(':');
  if (at < 0) return { corpus: fallback, name: reference };
  return {
    corpus: memberOf(reference.slice(0, at), PRIOR_CORPORA, 'reference corpus'),
    name: reference.slice(at + 1),
  };
}

/**
 * The head-count difference between two arms of ONE corpus, in cases.
 *
 * @param ledger - The ledger to read.
 * @param corpus - The corpus both arms must belong to.
 * @param to - The arm being read, optionally corpus-qualified.
 * @param from - The baseline, optionally corpus-qualified.
 * @returns `to − from`, signed, so a loss reads as one.
 */
export function headDelta(
  ledger: PriorLedger,
  corpus: PriorCorpus,
  to: string,
  from: string,
): number {
  const treated = referenceOf(to, corpus);
  const control = referenceOf(from, corpus);
  for (const side of [treated, control]) {
    if (side.corpus !== corpus) {
      // A delta across corpora would subtract a `CA@1` from a `Top@1`, which is the unit error this file exists to
      // make impossible rather than merely discouraged.
      throw new Error(
        `headDelta: a reference names corpus ${side.corpus} but the delta was asked within ${corpus}; ` +
          'a difference taken across corpora has no unit',
      );
    }
  }
  return armIn(ledger, corpus, treated.name).head - armIn(ledger, corpus, control.name).head;
}

/**
 * The configuration the engine ships, which is the zero every delta in a block is read against.
 *
 * @param ledger - The ledger to read.
 * @param corpus - The corpus whose shipped arm is wanted.
 */
export function shippedArmOf(ledger: PriorLedger, corpus: PriorCorpus): PriorArm {
  const found = ledger.arms.find((row) => row.corpus === corpus && row.shipped);
  if (found === undefined)
    throw new Error(`${corpus}: no arm marked shipped, so no delta has a zero`);
  return found;
}

/** Formats a signed case count the way a delta reads: `+23`, `−4`, `+0`. */
function signed(value: number): string {
  if (value > 0) return `+${value}`;
  if (value < 0) return `\u2212${Math.abs(value)}`;
  return '+0';
}

/** Formats a count that may not have been measured. A dash is not a zero. */
function maybe(value: number | undefined): string {
  return value === undefined ? '\u2014' : String(value);
}

/**
 * Renders the ledger, one block per corpus, each block headed by the metric its head count is.
 *
 * @param ledger - The ledger to render.
 * @returns The lines, ready to print.
 */
export function formatPriorLedger(ledger: PriorLedger): readonly string[] {
  if (ledger.arms.length === 0) throw new Error('label-prior ledger: no arms, so no table');
  const lines: string[] = [];
  for (const corpus of ledger.corpora) {
    const rows = ledger.arms.filter((row) => row.corpus === corpus);
    if (rows.length === 0) continue;
    const metric = ledger.metrics[corpus];
    // A block whose head count has no unit is the table this file exists to prevent, so it is refused rather than
    // printed with `undefined` beside the numbers.
    if (metric === undefined)
      throw new Error(`${corpus}: no metric declared, so its head count has no unit`);
    const shipped = rows.find((row) => row.shipped);
    lines.push(`${corpus} — head = ${metric}, ${rows[0]!.cases} cases`);
    lines.push(
      '  arm                         weight   gate  jurisdiction    head     at3     at5  vs shipped',
    );
    for (const row of rows) {
      const delta = shipped === undefined ? undefined : signed(row.head - shipped.head);
      lines.push(
        [
          `  ${row.arm.padEnd(26)}`,
          row.weight.toFixed(2).padStart(6),
          row.gate.toFixed(2).padStart(6),
          `  ${row.jurisdiction.padEnd(13)}`,
          String(row.head).padStart(6),
          maybe(row.at3).padStart(7),
          maybe(row.at5).padStart(7),
          delta === undefined ? '' : `  ${delta.padStart(10)}`,
        ].join(''),
      );
    }
  }
  return lines;
}
