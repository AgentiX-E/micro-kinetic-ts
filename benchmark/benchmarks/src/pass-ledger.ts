/**
 * What the two relational passes are worth, per cell, on a recorded population.
 *
 * ## The question
 *
 * The engine's answer is not the arg-max of the scores. Two passes — `containmentOrder` and the failure flow —
 * permute a finished list, reading instruments no term scores, so a candidate can be published above one that
 * out-scores it (`benchmarks/src/terms-dump.ts` records the rule; the dump's array order is the answer and its
 * `score` field is not the order).
 *
 * That makes every published reading a JOINT claim: the terms plus the passes. When the joint number moves, the
 * two cannot be told apart — which is why the passes need their own ledger, and why the ledger is cheap: a dump
 * carries every candidate's terms as well as its score, so the order the TERMS produce can be rebuilt without a
 * second run, and subtracting the two answers prices the passes on the repository's own artifact.
 *
 * ## The control, and the correction that produced it
 *
 * The first version of this module called `sort(score)` "the engine without the passes". A previous revision refuted
 * that on the corpus: `RE1` publishes `paymentservice` at −0.322 above `checkoutservice` at +0.208 on
 * `re1ob_checkoutservice_loss_3`, while neither pass can act (no traces, no band). The order is
 * `pin(stratify(score))` — the emission term's jurisdiction and the label prior's `tail` pin, both of which move
 * candidates without touching a score — and `order-reconstruction.ts` rebuilds it from the dump's triples with
 * the engine's own two functions, exactly, on **1 470 of 1 470** recorded RCAEval cases.
 *
 * So the control here is that reconstruction whenever the dump carries terms for every candidate, and the score
 * order only as a PROXY when it does not. The two are counted apart (`proxied`, `jurisdictionMoves`) because a
 * row read against the proxy is a row whose control is not the engine: on RCAEval the proxy disagrees with the
 * reconstruction at the head on 56 of 735 cases, and every one of those would otherwise be filed as a pass effect.
 * With the reconstruction the passes' contribution on that corpus is **0 given / 0 cost**: the published order
 * and the terms' order are the same order on all 735 cases, so neither pass moved a single case there, and the
 * `−23` this module previously reported was the proxy's disagreement with two jurisdictions the run had ON.
 *
 * ## What this module refuses to say
 *
 * It does not name WHICH pass moved a case: the dump records the finished order, not the moves, and a ledger that
 * guessed would be attributing a joint effect to one of its two halves. It also does not call the difference a
 * defect. A pass that gains 91 and loses 20 is a pass doing its job on the corpus it was fitted to; the same pass
 * losing 23 net on another is a statement about the GRAPH that pass reads, and deciding which of the two halves
 * is wrong is the next experiment's job — not this instrument's.
 *
 * ## Why ties are counted rather than broken
 *
 * Re-sorting is only well defined if the head is not tied. A tie at the top would make the control a statement
 * about this module's tie-break rather than about the engine, so the count is reported beside every row: a cell
 * whose `tiedHeads` is not zero is a cell whose ledger cannot be read. Both recorded corpora answer zero, which is
 * why the table above is stated as a measurement.
 *
 * @module benchmarks/pass-ledger
 */

import { reconstructOrder } from './order-reconstruction.js';
import type { TermDumpTriple } from './terms-dump.js';

/** One row of a term dump, as far as this instrument reads it. */
export interface PassLedgerInput {
  /** The artifact's case id. Only used for the cell when {@link cellOf} is not supplied. */
  readonly datapack: string;
  /** Every acceptable answer. FSE'26 carries two on 254 of its 1 422 cases; RCAEval carries exactly one. */
  readonly accepted: readonly string[];
  /**
   * The published ranking. Element 0 IS the engine's answer; `score` does not determine the order.
   *
   * `terms` is what makes the control exact: without it the ledger can only re-sort, which is the engine minus
   * its two jurisdictions as well as minus its passes. A dump written by `terms-dump.ts` always carries it.
   */
  readonly candidates: ReadonlyArray<{
    readonly id: string;
    readonly score: number | null;
    readonly terms?: readonly TermDumpTriple[] | undefined;
  }>;
}

/** One cell's ledger: what the passes gained, what they cost, and whether the reconstruction was well defined. */
export interface PassLedgerRow {
  readonly cell: string;
  readonly total: number;
  /** Cases the published order answers correctly. */
  readonly published: number;
  /** Cases the CONTROL order answers correctly — the engine without the passes. */
  readonly controlled: number;
  /** Correct under both readings. */
  readonly both: number;
  /** Correct only as published: what the passes GAVE this cell. */
  readonly gained: number;
  /** Correct only under the control: what the passes COST this cell. */
  readonly lost: number;
  /** Wrong under both readings: the term vector's own misses, which no pass can be blamed for. */
  readonly neither: number;
  /**
   * Cases whose control was the score-order PROXY rather than the reconstruction.
   *
   * A dump without terms cannot have its jurisdictions rebuilt, so its control is one transform away from the
   * engine. A non-zero count is the reader's warning that the row's `gained`/`lost` are upper bounds.
   */
  readonly proxied: number;
  /**
   * Cases where the proxy's head differs from the reconstruction's.
   *
   * This is the footprint of the two jurisdictions — and, on a run whose passes are inert, exactly the number of
   * cases a score-sorted reading would misreport as pass effects. It is printed on every row for that reason.
   */
  readonly jurisdictionMoves: number;
  /** Cases whose top two scores are equal, so the re-sort is ambiguous and this cell's row cannot be read. */
  readonly tiedHeads: number;
  /**
   * Cases whose acceptable answer is not among the candidates.
   *
   * No reading can answer one: the engine ranks the nodes its telemetry names, and a truth outside that set is
   * unreachable by construction. They are counted here rather than folded into `neither`, because `neither` is the
   * term vector's own miss and this is the ARTIFACT's floor — the ceiling a corpus imposes on every method, and the
   * number a reader needs before calling any delta small.
   */
  readonly truthAbsent: number;
  /** Cases the dump carries no acceptable answer for; excluded from every count above. */
  readonly unjudged: number;
}

/**
 * The order a dump would have if the passes had not run, as indices into the published array.
 *
 * The reconstruction is asked first, because it is the only reading that reproduces the engine: it rebuilds the
 * two jurisdictions from the triples with the engine's own functions. A row whose dump carries no terms — or whose
 * terms do not sum to its scores — falls back to the score order, which is the engine minus the passes AND minus
 * both jurisdictions. A caller can tell the two apart from {@link ControlOrder.proxy}.
 *
 * Descending score, ties broken by the RECORDED index so the proxy is stable and reproducible. A stable tie-break
 * is a choice, not a measurement, which is why {@link PassLedgerRow.tiedHeads} exists.
 *
 * @param candidates - The published ranking.
 * @returns Indices into `candidates`, best first, and whether they came from the proxy.
 */
export interface ControlOrder {
  readonly order: readonly number[];
  /** Whether the control is the score-order proxy rather than the reconstruction. */
  readonly proxy: boolean;
  /** Whether the proxy's head differs from the reconstruction's — only knowable when one was built. */
  readonly jurisdictionMoves: boolean;
}

/**
 * The control order for one case.
 *
 * @param candidates - The published ranking.
 * @returns The control, and what kind of control it is.
 */
export function controlOrder(candidates: PassLedgerInput['candidates']): ControlOrder {
  const reconstruction = reconstructOrder(
    candidates.map((candidate) => ({
      id: candidate.id,
      score: candidate.score,
      terms: candidate.terms,
    })),
  );
  const proxy = scoreOrder(candidates);
  if (!reconstruction.ok) return { order: proxy, proxy: true, jurisdictionMoves: false };
  const index = new Map(candidates.map((candidate, position) => [candidate.id, position]));
  return {
    order: reconstruction.value.order.map((id) => index.get(id)!),
    proxy: false,
    jurisdictionMoves: reconstruction.value.jurisdictionMoves,
  };
}

/**
 * The score order — the proxy, kept exported because it is the only control available for a dump without terms
 * and because a report over such a dump must be able to say which reading it used.
 *
 * @param candidates - The published ranking.
 * @returns Indices into `candidates`, best first.
 */
export function scoreOrder(candidates: PassLedgerInput['candidates']): number[] {
  return candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => (b.candidate.score ?? 0) - (a.candidate.score ?? 0) || a.index - b.index)
    .map((entry) => entry.index);
}

/**
 * Whether a ranking answers a case.
 *
 * @param candidates - The ranking, in the order being judged.
 * @param accepted - Every acceptable answer.
 * @returns Whether the head is one of them.
 */
function answers(
  candidates: ReadonlyArray<{ readonly id: string }>,
  accepted: readonly string[],
): boolean {
  const head = candidates[0];
  return head !== undefined && accepted.includes(head.id);
}

/**
 * Build the ledger for a population.
 *
 * @param rows - The dump's rows.
 * @param cellOf - Which cell a row belongs to. Required rather than derived: the two corpora spell their ids
 *   differently and a default here would be a guess that silently lumps 1 422 cases into one row.
 * @returns One row per cell, ordered by net gain descending then by name, so the cells the passes help are read
 *   before the cells they cost.
 */
export function buildPassLedger(
  rows: readonly PassLedgerInput[],
  cellOf: (row: PassLedgerInput) => string,
): PassLedgerRow[] {
  const byCell = new Map<string, PassLedgerRow>();

  for (const row of rows) {
    const cell = cellOf(row);
    const current = byCell.get(cell) ?? {
      cell,
      total: 0,
      published: 0,
      controlled: 0,
      both: 0,
      gained: 0,
      lost: 0,
      neither: 0,
      proxied: 0,
      jurisdictionMoves: 0,
      tiedHeads: 0,
      truthAbsent: 0,
      unjudged: 0,
    };

    // A dump with no acceptable answer cannot be scored either way. It is counted and excluded rather than
    // treated as a miss: an unjudged case is a gap in the ARTIFACT, and folding it into `neither` would report a
    // term vector's failure where nothing was asked.
    if (row.accepted.length === 0) {
      byCell.set(cell, { ...current, total: current.total + 1, unjudged: current.unjudged + 1 });
      continue;
    }

    // Unreachable truth: the acceptable answer is not a node of this case. Scored by nothing, so counted apart.
    if (!row.candidates.some((candidate) => row.accepted.includes(candidate.id))) {
      byCell.set(cell, {
        ...current,
        total: current.total + 1,
        truthAbsent: current.truthAbsent + 1,
      });
      continue;
    }

    const control = controlOrder(row.candidates);
    const controlled = control.order.map((index) => row.candidates[index]!);
    const published = answers(row.candidates, row.accepted);
    const asControlled = answers(controlled, row.accepted);

    const tied =
      row.candidates.length > 1 &&
      (row.candidates[control.order[0]!]!.score ?? 0) ===
        (row.candidates[control.order[1]!]!.score ?? 0);

    const next: PassLedgerRow = {
      ...current,
      total: current.total + 1,
      published: current.published + (published ? 1 : 0),
      controlled: current.controlled + (asControlled ? 1 : 0),
      both: current.both + (published && asControlled ? 1 : 0),
      gained: current.gained + (published && !asControlled ? 1 : 0),
      lost: current.lost + (!published && asControlled ? 1 : 0),
      neither: current.neither + (published || asControlled ? 0 : 1),
      proxied: current.proxied + (control.proxy ? 1 : 0),
      jurisdictionMoves: current.jurisdictionMoves + (control.jurisdictionMoves ? 1 : 0),
      tiedHeads: current.tiedHeads + (tied ? 1 : 0),
      truthAbsent: current.truthAbsent,
    };
    byCell.set(cell, next);
  }

  return [...byCell.values()].sort(
    (a, b) => b.gained - b.lost - (a.gained - a.lost) || compareNames(a.cell, b.cell),
  );
}

/**
 * Order two cell names the way a reader expects, not the way a machine would.
 *
 * `localeCompare` is deliberately not used: it consults the host's ICU data, so the same population can render in
 * two orders on two machines, and a report that reorders itself is a report nobody can diff.
 *
 * The comparator returns no `0`, and that is not an omission: cell names are the keys of a `Map`, so two names
 * handed to this function are never equal, and a `0` arm would be a branch no input can take — the shape this
 * repository removes from the engine and does not accept in an instrument.
 *
 * @param a - First name.
 * @param b - Second name.
 * @returns Negative when `a` sorts first, positive otherwise.
 */
function compareNames(a: string, b: string): number {
  return a < b ? -1 : 1;
}

/**
 * Render the ledger as a fixed-width report.
 *
 * The `net` column is signed and the `tied`/`unjudged` columns are always printed, because a row whose head was
 * tied or whose population carried unjudged cases is a row the reader must discount — and a column that appears
 * only when it is non-zero is a column nobody learns to look for.
 *
 * @param rows - The ledger.
 * @returns A report ending with the corpus total.
 */
export function formatPassLedger(rows: readonly PassLedgerRow[]): string {
  const header =
    `${'cell'.padEnd(22)} ${'n'.padStart(5)} ${'pub'.padStart(5)} ${'ctrl'.padStart(5)}` +
    ` ${'both'.padStart(5)} ${'gave'.padStart(5)} ${'cost'.padStart(5)} ${'net'.padStart(5)}` +
    ` ${'jur'.padStart(4)} ${'px'.padStart(4)} ${'tied'.padStart(5)} ${'abs'.padStart(4)} ${'unj'.padStart(4)}`;
  const lines = rows.map((row) => {
    const net = row.gained - row.lost;
    return (
      `${row.cell.padEnd(22)} ${String(row.total).padStart(5)} ${String(row.published).padStart(5)}` +
      ` ${String(row.controlled).padStart(5)} ${String(row.both).padStart(5)}` +
      ` ${String(row.gained).padStart(5)} ${String(row.lost).padStart(5)} ${`${net >= 0 ? '+' : ''}${net}`.padStart(5)}` +
      ` ${String(row.jurisdictionMoves).padStart(4)} ${String(row.proxied).padStart(4)}` +
      ` ${String(row.tiedHeads).padStart(5)} ${String(row.truthAbsent).padStart(4)}` +
      ` ${String(row.unjudged).padStart(4)}`
    );
  });

  const sum = (pick: (row: PassLedgerRow) => number): number =>
    rows.reduce((total, row) => total + pick(row), 0);
  const net = sum((r) => r.gained) - sum((r) => r.lost);
  const total =
    `${'— total'.padEnd(22)} ${String(sum((r) => r.total)).padStart(5)}` +
    ` ${String(sum((r) => r.published)).padStart(5)} ${String(sum((r) => r.controlled)).padStart(5)}` +
    ` ${String(sum((r) => r.both)).padStart(5)} ${String(sum((r) => r.gained)).padStart(5)}` +
    ` ${String(sum((r) => r.lost)).padStart(5)} ${`${net >= 0 ? '+' : ''}${net}`.padStart(5)}` +
    ` ${String(sum((r) => r.jurisdictionMoves)).padStart(4)} ${String(sum((r) => r.proxied)).padStart(4)}` +
    ` ${String(sum((r) => r.tiedHeads)).padStart(5)} ${String(sum((r) => r.truthAbsent)).padStart(4)}` +
    ` ${String(sum((r) => r.unjudged)).padStart(4)}`;

  return [header, ...lines, total].join('\n');
}

/**
 * The cell a RCAEval dump row belongs to, spelled the way the published tables spell it.
 *
 * `rcaeval-re1_re1ob_adservice_cpu_1` → `RE1:OnlineBoutique`. A row that names no suite is labelled `FSE26` rather
 * than refused: this module's job is to price the passes, and a run of the other corpus through the same
 * instrument is the control that proves the instrument reads the passes rather than the corpus.
 *
 * @param row - The dump row.
 * @returns The cell name.
 */
export function corpusCellOf(row: PassLedgerInput): string {
  // The suite is the `re1`/`re2`/`re3` token the artifact carries twice (`rcaeval-re1_re1ob_…`); the system is
  // the `ob`/`ss`/`tt` inside the case id, which is the only place it appears — so the two are read separately and
  // a row that has one without the other is not a RCAEval row.
  const suite = /(?:^|[-_])(re[123])[-_]/i.exec(row.datapack);
  const system = /_(?:re[123])?(ob|ss|tt)_/i.exec(row.datapack);
  if (suite === null || system === null) return 'FSE26';
  const name = { ob: 'OnlineBoutique', ss: 'SockShop', tt: 'TrainTicket' }[system[1]!];
  return `${suite[1]!.toUpperCase()}:${name}`;
}
