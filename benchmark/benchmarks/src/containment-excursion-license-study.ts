/**
 * The excursion-licence arm: a resolvable callee excursion as the licence a completed call cannot give.
 *
 * ## The defect this arm is the only test of
 *
 * The shipped containment pass refuses to invert a pair whose own interface recorded no failed call: a call
 * passed between them and completed, so the failure did not travel over it. That inference is sound for a CONTENT
 * fault — a 200-OK delivered the value — and false for a LATENCY fault, which can complete and still be slow.
 * Train-ticket instruments its operations with Hystrix fallbacks that turn a downstream failure into a synthetic
 * `200 OK` (RESTberus, arXiv:2611.04769), so on this corpus "no failed call on the edge" is not evidence of
 * non-propagation.
 *
 * At floor 0 this arm is exactly the ruled-out `ungated` arm: it inverts boundary noise over a correct root and
 * costs the five losses a previous revision removed. A previous revision's {@link DEFAULT_MIN_CALLEE_EXCURSION} floor refuses
 * those noise pairs as `callee-in-band` BEFORE the licence is consulted, so on the fixed engine the only pairs
 * this arm newly licenses are callees that genuinely left their band. This module prices that difference on the
 * artifact the gate already trusts: three arms over one chain, the same excursions, and one rule moved.
 *
 * ## What is read, and what is not claimed
 *
 * The arm is a counterfactual over a dump: `off` is the fusion order, `shipped` is the run's own walk (the
 * configuration the artifact records), `record-only` is that walk with the switch forced off, and
 * `excursion-license` is the same chain with the switch on. A row that cannot be walked is not a lost case; a dump
 * that does not reproduce its own recorded top-1 is not a measurement. Both are named as `unmeasured` rather than
 * folded into an arm. The verdict uses the SAME bar as the gate, so a gain is read against fusion and a loss
 * against fusion, on the population every arm was scored on.
 *
 * ## Why there are four arms and not three (a previous revision)
 *
 * The engine ships `licenseByExcursion = true`, so on a healthy artifact `shipped` ALREADY licenses the silent
 * pair and the `excursion-license` walk is the same function evaluated twice. Measured on the 2026-11-29 dump the
 * two arms were identical to the unit — 1 192 top-1, 194 `excursion-licensed` pairs, 2 831 `callee-in-band` — and
 * the verdict printed FAIL because the arm's level clause is "exceed the baseline" and no walk exceeds itself.
 * `runsLicensed` makes the collapse visible in the reading, and `recordOnly` is the baseline the switch is
 * actually a change to. On that dump the switch is worth **+5** (1 187 → 1 192), not zero.
 *
 * @module benchmarks/containment-excursion-license-study
 */

import type { ContainmentDecision } from '../../src/tree/index.js';

import {
  gateBar,
  judgeArm,
  priorsFor,
  STANDING_CRITERION,
  type GateCriterion,
} from './containment-gate.js';
import { headOf, replayAgrees, replayCase } from './containment-replay.js';
import type { ContainmentCaseRow } from './containment-rows.js';

/** One arm's answer over the population it could be scored on. */
export interface LicenseArmScore {
  /** Cases whose first candidate is in the accepted set. */
  readonly top1: number;
  /** Cases this arm gets right and the fusion baseline does not. */
  readonly gains: number;
  /** Cases the fusion baseline gets right and this arm does not. */
  readonly losses: number;
}

/** Everything the reading records, so a later arm can be priced on the same bytes. */
export interface ExcursionLicenseReading {
  /** Rows in the dump. */
  readonly cases: number;
  /** Rows carrying a chain, i.e. rows that can be walked. */
  readonly replayable: number;
  /** Rows that entered every arm and carry an accepted answer. */
  readonly scored: number;
  /** Rows whose shipped replay did NOT reproduce the recorded top-1. Zero on a healthy artifact. */
  readonly disagreements: number;
  /**
   * Rows whose recorded `licenseByExcursion` is true — the count that says whether `shipped` and `licensed` are
   * the same walk. On a corpus produced by the shipped engine this equals `replayable`, and the only arm the
   * licence can be read against is `recordOnly`.
   */
  readonly runsLicensed: number;
  /** The no-pass baseline, the run's own walk, the record-only rule, and the excursion-licence arm. */
  readonly arms: {
    readonly fusion: LicenseArmScore;
    readonly shipped: LicenseArmScore;
    readonly recordOnly: LicenseArmScore;
    readonly licensed: LicenseArmScore;
  };
  /**
   * What the SWITCH adds, case by case, against the record-only rule on the same bytes.
   *
   * The arms' ± are read against fusion, which the record rule also moves — so `licensed.gains` credits the
   * switch with the record's gains too. This is the only number that isolates the switch, and it is the one a
   * regression check has to watch: a licence that inverts a pair the record had refused is allowed to be wrong
   * about a case the record rule was wrong about anyway, and not about one it had right.
   */
  readonly marginal: {
    readonly gains: number;
    readonly losses: number;
  };
  /** What the licensed walk decided about every pair it examined. */
  readonly decisions: Readonly<Record<ContainmentDecision, number>>;
  /**
   * What the RECORD-ONLY walk decided — the control's own census, over the same pairs as {@link decisions}.
   *
   * The two censuses are read side by side, so a pair this arm inverted appears here as `no-failed-interface`:
   * the record refused it and the excursion licensed it. On a dump the engine wrote, `run` is the licensed walk
   * too, and its census would be identical to {@link decisions} — which is why the control is the record-only
   * rule and not the run.
   */
  readonly control: Readonly<Record<ContainmentDecision, number>>;
}

/** The two ways the artifact cannot be read, and the two ways it can. */
export type LicenseVerdict = 'pass' | 'fail' | 'unmeasured';

/**
 * What a verdict reads, as opposed to what a report prints.
 *
 * The two counts that decide whether the arm can be walked on this artifact, and the two arms the bar is made of.
 */
export type LicenseJudgeInput = Pick<
  ExcursionLicenseReading,
  'cases' | 'replayable' | 'disagreements' | 'arms' | 'marginal'
>;

/** The empty census, as a value so a missing key is a compile error rather than a silent zero. */
function emptyCensus(): Record<ContainmentDecision, number> {
  return {
    inverted: 0,
    'record-silent': 0,
    'no-failed-interface': 0,
    unmeasured: 0,
    'callee-in-band': 0,
    'carrier-callee': 0,
    'not-larger': 0,
    'excursion-licensed': 0,
    'prior-absent': 0,
    'prior-below': 0,
    'novel-origin': 0,
  };
}

/** Whether a case's answer is correct: `null` when the arm had no answer. */
function correct(answer: string | null, accepted: readonly string[]): boolean | null {
  if (answer === null) return null;
  return accepted.includes(answer);
}

/**
 * Price the excursion licence over a whole corpus, beside the two walks it is a change to.
 *
 * @param rows - The corpus's dump rows.
 * @param accepted - The accepted answers, keyed by `datapack`.
 * @returns The arms, both censuses, and the health counters.
 */
export function readExcursionLicense(
  rows: readonly ContainmentCaseRow[],
  accepted: ReadonlyMap<string, readonly string[]>,
): ExcursionLicenseReading {
  const decisions = emptyCensus();
  const control = emptyCensus();
  const tally = { fusion: 0, shipped: 0, recordOnly: 0, licensed: 0 };
  const gains = { shipped: 0, recordOnly: 0, licensed: 0 };
  const losses = { shipped: 0, recordOnly: 0, licensed: 0 };
  let runsLicensed = 0;
  const marginal = { gains: 0, losses: 0 };
  // `priorsFor` is read only to keep the dump's fitted-edge population declared here, the same way the gate does:
  // no arm on this axis carries a residual, but a corpus whose edges cannot be fitted is a corpus worth naming.
  priorsFor(rows);
  let replayable = 0;
  let scored = 0;
  let disagreements = 0;

  for (const row of rows) {
    const base = replayCase(row, { kind: 'off' });
    const shipped = replayCase(row, { kind: 'shipped' });
    const recordOnly = replayCase(row, { kind: 'record-only' });
    const licensed = replayCase(row, { kind: 'excursion-license' });
    if (base !== null) replayable += 1;
    if (row.licenseByExcursion === true) runsLicensed += 1;
    if (licensed !== null) {
      for (const verdict of licensed.verdicts) decisions[verdict.decision] += 1;
    }
    if (recordOnly !== null) {
      for (const verdict of recordOnly.verdicts) control[verdict.decision] += 1;
    }
    if (base === null || shipped === null || recordOnly === null || licensed === null) continue;
    if (!replayAgrees(row, shipped)) disagreements += 1;
    const answers = accepted.get(row.datapack);
    if (answers === undefined) continue;
    const baseOk = correct(headOf(base.published), answers);
    const shippedOk = correct(headOf(shipped.published), answers);
    const recordOnlyOk = correct(headOf(recordOnly.published), answers);
    const licensedOk = correct(headOf(licensed.published), answers);
    if (baseOk === null || shippedOk === null || recordOnlyOk === null || licensedOk === null) {
      continue;
    }
    scored += 1;
    if (baseOk) tally.fusion += 1;
    if (shippedOk) tally.shipped += 1;
    if (recordOnlyOk) tally.recordOnly += 1;
    if (licensedOk) tally.licensed += 1;
    if (shippedOk && !baseOk) gains.shipped += 1;
    if (!shippedOk && baseOk) losses.shipped += 1;
    if (recordOnlyOk && !baseOk) gains.recordOnly += 1;
    if (!recordOnlyOk && baseOk) losses.recordOnly += 1;
    if (licensedOk && !baseOk) gains.licensed += 1;
    if (!licensedOk && baseOk) losses.licensed += 1;
    if (licensedOk && !recordOnlyOk) marginal.gains += 1;
    if (!licensedOk && recordOnlyOk) marginal.losses += 1;
  }

  return {
    cases: rows.length,
    replayable,
    scored,
    disagreements,
    runsLicensed,
    marginal,
    arms: {
      fusion: { top1: tally.fusion, gains: 0, losses: 0 },
      shipped: { top1: tally.shipped, gains: gains.shipped, losses: losses.shipped },
      recordOnly: { top1: tally.recordOnly, gains: gains.recordOnly, losses: losses.recordOnly },
      licensed: { top1: tally.licensed, gains: gains.licensed, losses: losses.licensed },
    },
    decisions,
    control,
  };
}

/**
 * The pre-registered verdict. The unmeasured branches fire in the same order as the gate's: a dump that cannot be
 * walked at all, one only partly walked, or one whose shipped replay does not reproduce its own recorded top-1 is
 * a statement about the artifact, not a pass or a failure of the arm. Only then does the arm meet the bar.
 */
export function licenseVerdict(
  reading: LicenseJudgeInput,
  criterion: GateCriterion = STANDING_CRITERION,
): { readonly verdict: LicenseVerdict; readonly reason: string } {
  if (reading.replayable === 0) {
    return {
      verdict: 'unmeasured',
      reason: 'no row carries the sweep input, so no arm can be walked',
    };
  }
  if (reading.replayable < reading.cases) {
    return {
      verdict: 'unmeasured',
      reason: `${reading.cases - reading.replayable} of ${reading.cases} rows carry no sweep input, so the arm would be read over a population the run did not declare`,
    };
  }
  if (reading.disagreements > 0) {
    return {
      verdict: 'unmeasured',
      reason: `${reading.disagreements} case(s) did not reproduce the recorded top-1, so the chain is incomplete`,
    };
  }
  // A switch that takes a case the record-only rule had right is a regression whatever its total says, and it is
  // the one failure the bar's ± cannot see: both arms are read against fusion, so a licence that trades two of the
  // record's gains for two of its own scores the same.
  if (reading.marginal.losses > 0) {
    return {
      verdict: 'fail',
      reason: `the switch costs ${reading.marginal.losses} case(s) the record-only rule answers correctly`,
    };
  }
  // The bar's level clause is read from the RECORD-ONLY arm, not from `shipped`: on a dump produced under the
  // licence the two walks are the same function, so a bar pinned at `shipped` asks the arm to exceed itself and
  // fails by construction. The narrow type is what makes the substitution legal — `gateBar` reads one number.
  return judgeArm(
    reading.arms.licensed,
    gateBar({ arms: { shipped: reading.arms.recordOnly } }, criterion),
  );
}
