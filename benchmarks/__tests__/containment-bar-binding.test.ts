/**
 * No arm may be judged against a bar that its own corpus has already cleared.
 *
 * ## The defect this file was written for
 *
 * `STANDING_CRITERION` pins `shippedTop1: 1_156`, which is the shipped arm's Top@1 **on the archive the
 * pre-registration was written against**. A previous revision read the 2026-11-29 artifact: on that corpus the shipped
 * arm answers **1 192** of 1 422, the veto arm answers **1 192**, and the veto's `gains` column reads 21 because
 * that column counts cases the arm answers and the FUSION baseline does not — the same 21 the shipped walk earns.
 * `judgeArm` then read `gains 21 ≥ 15`, `losses 0 ≤ 0`, `top1 1 192 > 1 156` and printed
 *
 * ```
 *   H8-veto: PASS — Top@1 1192 > 1156 at +21 / −0
 * ```
 *
 * for an arm that changed nothing. Three separate reasons it is not a pass: the bar is 36 cases below the arm's
 * own control, the arm's delta against that control is zero, and the printed `+21 / −0` belongs to the shipped
 * walk. The gate arm had already been repaired (`gateBar`, a previous revision) and the other four had not, so the same
 * corpus was judged against two different bars depending on which arm asked.
 *
 * ## What the fence asserts
 *
 * Not "the bar is 1 192" — that is a number about one artifact. What is asserted is the **relation**:
 *
 * - an arm that reproduces the shipped walk FAILS, on any corpus whose shipped arm exceeds the record;
 * - the bar binds to the corpus, never below it, and the criterion line states which of the two it printed;
 * - the four verdicts read the shipped arm from the reading they are handed, so a corpus-bound bar cannot be
 *   forgotten by a fifth arm — the parameter type is the fence.
 *
 * @module benchmarks/__tests__/containment-bar-binding
 */

import { describe, expect, it } from 'vitest';

import { licenseVerdict } from '../src/containment-excursion-license-study.js';
import { STANDING_CRITERION, formatGateCriterion, gateBar } from '../src/containment-gate.js';
import { surpriseVerdict } from '../src/containment-surprise-study.js';
import { termVerdict } from '../src/containment-term-study.js';
import { vetoVerdict } from '../src/containment-veto-study.js';

/**
 * The 2026-11-29 artifact's arm scores, as the run printed them.
 *
 * `fusion` 1 171 is the no-pass baseline, `shipped` 1 192 is the engine, and every other arm in that run was
 * reported against `fusion` — which is why an arm identical to `shipped` carries `shipped`'s own `+21 / −0`.
 */
const ARTIFACT = {
  fusion: { top1: 1_171, gains: 0, losses: 0 },
  shipped: { top1: 1_192, gains: 21, losses: 0 },
} as const;

/** The shipped arm's answer count on that artifact, which is what every arm there must exceed. */
const CORPUS_SHIPPED = ARTIFACT.shipped.top1;

describe('the bar binds to the corpus, not to the archive', () => {
  it('leaves the criterion alone when the corpus is at or below the record', () => {
    expect(gateBar({ arms: { shipped: { top1: 1_156 } } })).toEqual(STANDING_CRITERION);
    expect(gateBar({ arms: { shipped: { top1: 1_100 } } })).toEqual(STANDING_CRITERION);
  });

  it('raises the level clause to the corpus’s own shipped arm when that is higher', () => {
    expect(gateBar({ arms: { shipped: { top1: CORPUS_SHIPPED } } })).toEqual({
      ...STANDING_CRITERION,
      shippedTop1: CORPUS_SHIPPED,
    });
  });

  it('keeps the movement clauses untouched, because only the level is a property of the corpus', () => {
    const bound = gateBar({ arms: { shipped: { top1: CORPUS_SHIPPED } } });
    expect(bound.gains).toBe(STANDING_CRITERION.gains);
    expect(bound.losses).toBe(STANDING_CRITERION.losses);
  });

  it('states in the printed criterion line which bar it printed', () => {
    // A line that prints 1 156 while the verdict used 1 192 is the shape this whole file exists for: the reader
    // and the judge would be looking at different numbers and neither could tell.
    expect(formatGateCriterion({ arms: { shipped: { top1: 1_156 } } })).toBe(
      '  criterion: gains>=15 losses<=0 top1>1156 (recorded)',
    );
    expect(formatGateCriterion({ arms: { shipped: { top1: CORPUS_SHIPPED } } })).toBe(
      `  criterion: gains>=15 losses<=0 top1>${CORPUS_SHIPPED} (raised from the recorded 1156 to this corpus's own arm)`,
    );
  });
});

describe('an arm that reproduces the shipped walk cannot pass', () => {
  /** A reading whose arm is the shipped walk under a second name: same answers, same fusion-relative delta. */
  const sameAsShipped = { ...ARTIFACT.shipped };

  it('fails the veto arm, naming the corpus’s own top-1', () => {
    // The 2026-11-29 artifact exactly: veto 1 192, shipped 1 192, and a `+21 / −0` that is the shipped walk's.
    const verdict = vetoVerdict({
      cases: 1_422,
      replayable: 1_422,
      disagreements: 0,
      arms: { ...ARTIFACT, veto: sameAsShipped },
    });
    expect(verdict.verdict).toBe('fail');
    expect(verdict.reason).toContain(String(CORPUS_SHIPPED));
  });

  it('fails the surprise arm on the same corpus', () => {
    const verdict = surpriseVerdict({
      cases: 1_422,
      replayable: 1_422,
      unmeasurable: 0,
      disagreements: 0,
      arms: { ...ARTIFACT, surprise: sameAsShipped },
    });
    expect(verdict.verdict).toBe('fail');
    expect(verdict.reason).toContain(String(CORPUS_SHIPPED));
  });

  it('fails the graded term on the same corpus', () => {
    const verdict = termVerdict({
      cases: 1_422,
      replayable: 1_422,
      disagreements: 0,
      unordered: 0,
      arms: { ...ARTIFACT, prior: { top1: 1_185, gains: 14, losses: 0 }, graded: sameAsShipped },
    });
    expect(verdict.verdict).toBe('fail');
    expect(verdict.reason).toContain(String(CORPUS_SHIPPED));
  });

  it('fails the excursion-licence arm when it reproduces its OWN baseline', () => {
    // A previous revision: this arm's baseline is the record-only rule, not the shipped walk — the engine ships the
    // licence ON, so on a healthy artifact the arm and the run are the same walk and a bar pinned at the run is
    // unsatisfiable by construction. The fence survives the change and gets stronger: the arm must exceed the
    // rule it is a change to, and a walk that reproduces it still fails.
    const verdict = licenseVerdict({
      cases: 1_422,
      replayable: 1_422,
      disagreements: 0,
      marginal: { gains: 0, losses: 0 },
      arms: { ...ARTIFACT, recordOnly: sameAsShipped, licensed: sameAsShipped },
    });
    expect(verdict.verdict).toBe('fail');
    expect(verdict.reason).toContain(String(CORPUS_SHIPPED));
  });
});

describe('an arm that genuinely exceeds the shipped walk still passes', () => {
  it('passes at shipped + 1 with the pre-registered movement', () => {
    // The other direction, so the fence above is not satisfied by a verdict that refuses everything: the bar
    // moved, it did not close.
    const verdict = vetoVerdict({
      cases: 1_422,
      replayable: 1_422,
      disagreements: 0,
      arms: {
        ...ARTIFACT,
        veto: { top1: CORPUS_SHIPPED + 1, gains: 21, losses: 0 },
      },
    });
    expect(verdict.verdict).toBe('pass');
    expect(verdict.reason).toContain(String(CORPUS_SHIPPED + 1));
  });

  it('fails an arm that gains the movement but loses a case elsewhere', () => {
    const verdict = vetoVerdict({
      cases: 1_422,
      replayable: 1_422,
      disagreements: 0,
      arms: {
        ...ARTIFACT,
        veto: { top1: CORPUS_SHIPPED + 5, gains: 21, losses: 1 },
      },
    });
    expect(verdict.verdict).toBe('fail');
    expect(verdict.reason).toContain('loss');
  });
});
