/**
 * The identity-gated screen of the relaxed-rank base-anomaly proposal (a previous revision).
 *
 * ## The question
 *
 * A previous revision pre-registered one non-monotone shape of the base anomaly term in
 * `docs-repository:the pre-registration record:
 *
 *     g(s) = log1p(s) − max(0, s − 1/2)^2     (selfAnomalyShape = 'relaxed-rank')
 *
 * A previous revision replays it over the 1 422-case FSE'26 panel through the engine's own ordering path. The
 * pre-registered admissibility gates are:
 *
 * - **H2 (identity replay)** — an identity arm (`selfAnomalyShape = 'log1p'`) through the SAME replay pipeline
 *   must reproduce the published order **1 400 / 1 409 / 1 416** exactly — every one of the three counts AND
 *   every case's published five-wide order — before any proposal reading is admissible. If it does not, the
 *   replay is an instrument failure and the screen is REFUSED.
 * - **H3 (panel screen)** — the proposal clears iff ALL of: Top@1 ≥ 1 401; no fault-type cell loses Top@1
 *   against the identity arm; Top@3 ≥ 1 409; Top@5 ≥ 1 416.
 *
 * This module is the pure arithmetic over the two arms' per-case rows and the published artifact: no engine
 * call, no model call, no network. `benchmarks/src/run-base-anomaly-screen.ts` produces the rows.
 *
 * ## What is counted
 *
 * A row is a hit at `k` when any of its first `k` ranked services is in its accepted set (`accepted` is the
 * corpus's label set; network faults carry both endpoints). The per-fault-type cells are in first-seen order,
 * which is the corpus order both arms share, so no comparator is needed to line the two arms up.
 *
 * @module benchmarks/base-anomaly-screen
 */

/** The published order the identity arm must reproduce exactly (H2). */
export const PUBLISHED_IDENTITY = { top1: 1400, top3: 1409, top5: 1416 } as const;

/** The pre-registered bar the proposal must clear (H3). */
export const CLEAR_BAR = { top1: 1401, top3: 1409, top5: 1416 } as const;

/** The panel's case count the identity arm must carry (H2, on the population itself). */
export const SCREEN_CASES = 1422;

/**
 * The fields this screen reads from one case row: the corpus's own label set and the arm's five-wide answer.
 * Structural on purpose — a `PerCaseVerdict` from the replay runner, a `RecordedPerCase` parsed from a closing
 * artifact and a hand-built fixture all satisfy it.
 */
export interface ScreenRow {
  readonly datapack: string;
  readonly faultType: string;
  readonly accepted: readonly string[];
  readonly ranked: readonly string[];
}

/** Top-k accuracy counts for one arm. */
export interface ScreenTally {
  readonly top1: number;
  readonly top3: number;
  readonly top5: number;
}

/** One fault-type cell of one arm. */
export interface TopCell {
  readonly faultType: string;
  readonly total: number;
  readonly top1: number;
}

/** One fault-type cell's movement between the two arms. */
export interface FaultCellDelta {
  readonly faultType: string;
  readonly total: number;
  readonly identityTop1: number;
  readonly proposalTop1: number;
  readonly delta: number;
}

/** One case whose Top@1 answer flipped between the arms. */
export interface CaseFlip {
  readonly datapack: string;
  readonly faultType: string;
  readonly accepted: readonly string[];
  readonly identityHead: string | null;
  readonly proposalHead: string | null;
}

/** The pre-registered gates, named one by one so a refusal says which clause failed. */
export interface ScreenHypotheses {
  /** H2: the identity arm's three counts equal the published 1 400 / 1 409 / 1 416. */
  readonly H2IdentityTotals: boolean;
  /** H2: every case's published order and labels match the closing artifact case for case. */
  readonly H2IdentityCaseExact: boolean;
  /** H3.1: proposal Top@1 ≥ 1 401. */
  readonly H3Top1: boolean;
  /** H3.2: no fault-type cell loses Top@1. */
  readonly H3NoCellLoss: boolean;
  /** H3.3: proposal Top@3 ≥ 1 409. */
  readonly H3Top3: boolean;
  /** H3.4: proposal Top@5 ≥ 1 416. */
  readonly H3Top5: boolean;
  /** Every gate holds: the proposal clears. */
  readonly clears: boolean;
}

/** The whole screen reading. */
export interface BaseAnomalyReading {
  readonly cases: number;
  readonly identity: ScreenTally;
  readonly proposal: ScreenTally;
  readonly cells: readonly FaultCellDelta[];
  readonly gains: readonly CaseFlip[];
  readonly losses: readonly CaseFlip[];
  readonly identityMismatches: readonly string[];
  readonly hypotheses: ScreenHypotheses;
}

/** Whether a case's first `k` answers contain any accepted service. */
export function isHitAt(row: ScreenRow, k: number): boolean {
  return row.ranked.slice(0, k).some((service) => row.accepted.includes(service));
}

/** Top@1 / Top@3 / Top@5 counts over a list of rows. */
export function tallyTop(rows: readonly ScreenRow[]): ScreenTally {
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  for (const row of rows) {
    if (isHitAt(row, 1)) top1++;
    if (isHitAt(row, 3)) top3++;
    if (isHitAt(row, 5)) top5++;
  }
  return { top1, top3, top5 };
}

/** Per-fault-type Top@1 cells of one arm, in first-seen (corpus) order. */
export function faultCells(rows: readonly ScreenRow[]): readonly TopCell[] {
  const cells = new Map<string, { total: number; top1: number }>();
  for (const row of rows) {
    const cell = cells.get(row.faultType) ?? { total: 0, top1: 0 };
    cell.total++;
    if (isHitAt(row, 1)) cell.top1++;
    cells.set(row.faultType, cell);
  }
  return [...cells].map(([faultType, cell]) => ({ faultType, total: cell.total, top1: cell.top1 }));
}

/** A row's identity key: its directory name, which the corpus makes unique. */
function rowKey(row: ScreenRow): string {
  return `${row.datapack}\u0000${row.faultType}`;
}

/** Ordered equality of two string lists. */
function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Compare the identity arm with the published per-case artifact, case for case.
 *
 * @param identity - The identity arm's rows.
 * @param published - The closing artifact's rows.
 * @returns One description per mismatch; empty when every case's labels, fault type and published order
 *   agree and the two files carry the same cases.
 */
export function identityMismatches(
  identity: readonly ScreenRow[],
  published: readonly ScreenRow[],
): readonly string[] {
  const byKey = new Map(published.map((row) => [rowKey(row), row]));
  const seen = new Set<string>();
  const mismatches: string[] = [];
  for (const row of identity) {
    const key = rowKey(row);
    seen.add(key);
    const closed = byKey.get(key);
    if (closed === undefined) {
      mismatches.push(`${row.datapack}: absent from the closing artifact`);
      continue;
    }
    if (
      closed.faultType !== row.faultType ||
      !sameStrings(closed.accepted, row.accepted) ||
      !sameStrings(closed.ranked, row.ranked)
    ) {
      mismatches.push(row.datapack);
    }
  }
  for (const row of published) {
    if (!seen.has(rowKey(row))) mismatches.push(`${row.datapack}: absent from the identity arm`);
  }
  return mismatches;
}

/** Both arms must be the same population in the same order, or the comparison is of two corpora. */
function requireAligned(identity: readonly ScreenRow[], proposal: readonly ScreenRow[]): void {
  if (identity.length !== proposal.length) {
    throw new Error(
      `base-anomaly-screen: arms carry different case counts (${identity.length} vs ${proposal.length})`,
    );
  }
  for (let index = 0; index < identity.length; index++) {
    if (rowKey(identity[index]!) !== rowKey(proposal[index]!)) {
      throw new Error(
        `base-anomaly-screen: arms disagree on the case at index ${index} ` +
          `(${identity[index]!.datapack} vs ${proposal[index]!.datapack})`,
      );
    }
  }
}

/**
 * Build the screen reading from the identity arm, the proposal arm and the published artifact.
 *
 * @param identity - The identity arm's rows (`selfAnomalyShape = 'log1p'`).
 * @param proposal - The proposal arm's rows (`selfAnomalyShape = 'relaxed-rank'`).
 * @param published - The closing FSE'26 per-case artifact the identity arm must match.
 * @returns The tallies, cells, flips, identity mismatches and the named pre-registered gates.
 * @throws When the two arms carry different case counts or different cases at the same position.
 */
export function screenBaseAnomaly(
  identity: readonly ScreenRow[],
  proposal: readonly ScreenRow[],
  published: readonly ScreenRow[],
): BaseAnomalyReading {
  requireAligned(identity, proposal);
  const identityTally = tallyTop(identity);
  const proposalTally = tallyTop(proposal);

  // The two arms were just aligned on (datapack, faultType) per row, so the proposal arm's cell table holds
  // exactly the identity arm's fault types: a lookup that could miss would mean the alignment check above lied.
  const proposalTop1 = new Map(faultCells(proposal).map((cell) => [cell.faultType, cell.top1]));
  const cells: FaultCellDelta[] = faultCells(identity).map((cell) => {
    const relaxed = proposalTop1.get(cell.faultType)!;
    return {
      faultType: cell.faultType,
      total: cell.total,
      identityTop1: cell.top1,
      proposalTop1: relaxed,
      delta: relaxed - cell.top1,
    };
  });

  const gains: CaseFlip[] = [];
  const losses: CaseFlip[] = [];
  for (let index = 0; index < identity.length; index++) {
    const before = identity[index]!;
    const after = proposal[index]!;
    const was = isHitAt(before, 1);
    const now = isHitAt(after, 1);
    if (was === now) continue;
    const flip: CaseFlip = {
      datapack: before.datapack,
      faultType: before.faultType,
      accepted: before.accepted,
      identityHead: before.ranked[0] ?? null,
      proposalHead: after.ranked[0] ?? null,
    };
    if (now) gains.push(flip);
    else losses.push(flip);
  }

  const mismatches = identityMismatches(identity, published);
  const H2IdentityTotals =
    identity.length === SCREEN_CASES &&
    identityTally.top1 === PUBLISHED_IDENTITY.top1 &&
    identityTally.top3 === PUBLISHED_IDENTITY.top3 &&
    identityTally.top5 === PUBLISHED_IDENTITY.top5;
  const H2IdentityCaseExact = mismatches.length === 0;
  const H3Top1 = proposalTally.top1 >= CLEAR_BAR.top1;
  const H3NoCellLoss = cells.every((cell) => cell.delta >= 0);
  const H3Top3 = proposalTally.top3 >= CLEAR_BAR.top3;
  const H3Top5 = proposalTally.top5 >= CLEAR_BAR.top5;
  return {
    cases: identity.length,
    identity: identityTally,
    proposal: proposalTally,
    cells,
    gains,
    losses,
    identityMismatches: mismatches,
    hypotheses: {
      H2IdentityTotals,
      H2IdentityCaseExact,
      H3Top1,
      H3NoCellLoss,
      H3Top3,
      H3Top5,
      clears: H2IdentityTotals && H2IdentityCaseExact && H3Top1 && H3NoCellLoss && H3Top3 && H3Top5,
    },
  };
}
