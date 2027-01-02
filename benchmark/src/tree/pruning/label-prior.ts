/**
 * The label prior as a score term, and the margin gate that decides when it may speak.
 *
 * ## What the term is
 *
 *   finalScore(v) += labelPriorWeight × log p(v),  p(v) = (count(v) + 1/V) / (labelled + 1)
 *
 * `count(v)` is how often `v` was the labelled root cause of the deployment's PAST incidents, `labelled` is how
 * many those incidents are, and `V` is the number of candidates THIS case carries. The term is therefore a
 * statement about the deployment applied to the case, not a measurement of the case — the one thing in the
 * ranking sum that is true before any telemetry has been read.
 *
 * ## Why the floor is `1/V` and not a constant
 *
 * `p` is a distribution over the case's own candidates, so its floor must be one pseudo-count SPREAD OVER them:
 * a service that has never been the answer should cost the same whether the case has fifteen candidates or fifty.
 * A constant floor would make the term's strength depend on the system's size, which is a property of the
 * deployment and not of the evidence.
 *
 * ## Why the gate exists at all, and why it reads the ENGINE's number
 *
 * The arm that measured this term was refused twice before it was gated, and both refusals had the same shape:
 * it lifted one cell and collapsed another. The difference between those cells is not their name — a deployment
 * does not know which cell it is in — it is **how far apart the engine's own first and second candidates are**.
 * Measured over 156 cases, the median `top1 − top2` is 0.5294 in one cell and 0.0102 in another: a ranking whose
 * head is separated by a hundredth has no room for an external term, and one separated by half a unit has plenty.
 *
 * So the gate is a threshold on the margin the engine already produced, read BEFORE the term is added. A gate
 * computed from the gated score would be the arm's own output deciding whether the arm runs.
 *
 * @module pruning/label-prior
 */

import type { LabelPriorProfile, ScoreTerm, ServiceId } from '../../core/index.js';

/**
 * The shipped weight of the label-prior term — **0.1**, the arm that cleared both halves of the kill criterion.
 *
 * It shipped at 0 (the ablation) until a previous revision, because that was the only honest default while the arm was
 * unmeasured on the second half. What changed is not the size of the arm but the number of readings:
 *
 * | half | reading at this weight |
 * | --- | --- |
 * | FSE'26 panel, 1 422 cases | `Top@1` 1 186 (83.40 %) — arm A to the case, 1 gained / 1 lost, p = 1.000; `Top@3` +24 and `Top@5` +27, both p < 0.001 |
 * | nine RCAEval cells, 735 cases | `AC@1` 666 of 666, cell for cell, no fault type down; nine-cell `Avg@5` mean 92.47 % → **94.48 %** |
 *
 * Both are pinned readings, so the head claim is a construction rather than a hope: see
 * {@link DEFAULT_LABEL_PRIOR_JURISDICTION}. 0 remains reachable as the ablation, which is what every dispatch that
 * names `label_prior_weight=0` measures.
 */
export const DEFAULT_LABEL_PRIOR_WEIGHT = 0.1;

/**
 * The smallest margin at which the label prior is allowed to speak — shipped at **0**, and that is only safe
 * because the jurisdiction pins the head.
 *
 * The three constants are ONE configuration. Under `tail` the gate protects nothing — the head is not the term's
 * to move — and it costs depth: at `τ = 0.02` under the pin the panel reads `+16 / +19` instead of `+24 / +27`,
 * with 89 cases withheld and 8–11 cases of depth paid for a head that could not have moved anyway. So the gate is
 * a SUBSTITUTE for the pin, not a complement, and shipping both would ship the shallower arm.
 *
 * The asymmetry is what makes the pair defensible rather than merely convenient: `0` with `everywhere` is the
 * refused ungated arm, `0.02` with `tail` is a weaker enrolled arm, and only `0` with `tail` is the arm that was
 * measured. A change to one of the three without the others is a configuration nobody ran.
 */
export const DEFAULT_LABEL_PRIOR_MARGIN_GATE = 0;

/**
 * Turn a deployment's history into this case's log-probabilities.
 *
 * @param profile - The history: past-incident counts and how many incidents they cover.
 * @param candidates - The services this case is scoring, in the engine's own candidate order. Its length is the
 *   `V` of the floor, so the map is a distribution over exactly what the ranking can choose between.
 * @returns Every candidate's `log p`, sparse in nothing: a candidate the history never saw carries the floor.
 */
export function computeLabelPriorValues(
  profile: LabelPriorProfile,
  candidates: readonly ServiceId[],
): ReadonlyMap<ServiceId, number> {
  // `1/V` per candidate. `max(1, ...)` rather than a bare division because a case with no candidates is a case the
  // term is never asked about, and a `NaN` floor would be a number the ranking sorts by rather than a refusal.
  const floor = 1 / Math.max(1, candidates.length);
  // Laplace's denominator: the history's own size plus the one pseudo-count the floors add up to. Written from the
  // profile rather than from `counts`' sum, because the history counts services this case cannot blame — see
  // `LabelPriorProfile.labelled`.
  const denominator = profile.labelled + 1;
  const values = new Map<ServiceId, number>();
  for (const id of candidates) {
    values.set(id, Math.log(((profile.counts.get(id) ?? 0) + floor) / denominator));
  }
  return values;
}

/**
 * The gap between the best and the second-best value.
 *
 * @param scores - The values, in any order. Duplicates are not collapsed: two candidates at the same score have a
 *   margin of 0, which is the statement that the head is undecided.
 * @returns The gap, or `Infinity` when there are fewer than two values — a single candidate is not in competition
 *   with anything, so no external term can displace it and every gate should let one through.
 */
export function topTwoGap(scores: Iterable<number>): number {
  let best = Number.NEGATIVE_INFINITY;
  let second = Number.NEGATIVE_INFINITY;
  for (const score of scores) {
    if (score > best) {
      second = best;
      best = score;
    } else if (score > second) {
      second = score;
    }
  }
  return second === Number.NEGATIVE_INFINITY ? Number.POSITIVE_INFINITY : best - second;
}

/**
 * Where in a ranking the label prior is allowed to act.
 *
 * `'everywhere'` is the term as a score: it is summed with the rest and the sort decides. `'tail'` clamps the head
 * of the ranking the engine produces WITHOUT it and lets the prior reorder positions 2..n, so position 1 is not
 * this term's to move.
 *
 * ## Why this is a field rather than a weight
 *
 * The two corpora disagree about the head and agree about the depth, and no single weight reproduces both. On the
 * 156-case Cloud-OpsBench panel the term **wins** at the head — +6.41 pp on `CA@1`, 11 cases gained against 1 lost
 * — because that corpus's median `top1 − top2` is 0.0102 and a frequency is better than a coin flip there. On the
 * 1 422-case FSE'26 panel the same term loses the head at every price and gate (−2 ungated, −10 at the plateau)
 * while gaining **24 cases at `Top@3` and 24 at `Top@5` in every armed arm**. The difference is not the corpus's
 * labels, it is which position the term is asked about.
 *
 * A weight small enough to protect the head is also too small to move the tail — measured, not argued: at
 * `β = 0.05` the FSE'26 depth gain falls from +24 to +12 — so the choice is structural. `'tail'` makes the head
 * invariant BY CONSTRUCTION at any weight, which turns "the prior is safe at the head" from a tuning claim into a
 * property of the order.
 */
export type LabelPriorJurisdiction = 'everywhere' | 'tail';

/**
 * The jurisdiction vocabulary, spelled once so a parser, an artifact field and a dispatch key cannot disagree about
 * which words the engine accepts.
 */
export const LABEL_PRIOR_JURISDICTIONS: Readonly<Record<LabelPriorJurisdiction, true>> = {
  everywhere: true,
  tail: true,
};

/**
 * Whether a string names a jurisdiction the engine accepts.
 *
 * @param value - The candidate word, typically straight off a command line.
 * @returns `true` when it is a member of {@link LABEL_PRIOR_JURISDICTIONS}.
 */
export function isLabelPriorJurisdiction(value: string): value is LabelPriorJurisdiction {
  return Object.hasOwn(LABEL_PRIOR_JURISDICTIONS, value);
}

/**
 * The shipped jurisdiction: the head of the order computed with the term SILENT is clamped at position 1, and the
 * term reorders 2..n. This is the enrolled arm, and the reason it is the default is narrower than "it scored
 * better": it is the only arm whose head cost is **zero by construction**, for every weight and every corpus.
 *
 * `'everywhere'` is still reachable and still measured — it is the configuration every pre-369 published number was
 * taken with — but its record is a head that moves: `−2` cases on the panel, 20 gained against 22 lost, p = 0.878.
 * Shipping it would ship the arm the criterion refused.
 *
 * What the pin does NOT do, stated because a reader will otherwise assume it does: position 1 can still be moved by
 * a pass that runs AFTER the ranking. The containment pass moves it in 43 of 1 422 panel cases and is the whole of
 * this arm's `1/1` head residue — which is why the residue is attributed to that module and not to the term.
 */
export const DEFAULT_LABEL_PRIOR_JURISDICTION: LabelPriorJurisdiction = 'tail';

/**
 * Move one candidate to the front of an order, leaving every other position in its own relative order.
 *
 * The whole of `'tail'`'s mechanism: the pruner computes the order it would report with the term SILENT, passes
 * that order's head here, and the prior's own ordering survives everywhere below it. Because the pinned id is read
 * from the silent order rather than guessed from the scores, `Top@1` is invariant to the last comparison — not
 * approximately, and not only for small weights.
 *
 * @param order - The order the scores produced, best first.
 * @param head - The candidate to clamp first, normally the head of the order computed with the term silent.
 * @returns A new array with `head` first. A `head` the order does not contain is the identity: a pin is a
 *   preference about ORDER, not an assertion about membership, so a caller whose pool narrowed must not crash here.
 */
export function pinHeadFirst<T extends { readonly serviceId: ServiceId }>(
  order: readonly T[],
  head: ServiceId,
): T[] {
  const at = order.findIndex((row) => row.serviceId === head);
  if (at <= 0) return [...order];
  return [order[at]!, ...order.slice(0, at), ...order.slice(at + 1)];
}

// ── The head pin's release: corroboration by the case's own evidence ─────────────────────────────────

/**
 * Whether the `tail` jurisdiction's head pin is unconditional or released by corroboration.
 *
 * `'always'` is the pin as a previous revision built it: position 1 is the head of the order the engine would report
 * with the prior silent, for every case. `'corroborated'` keeps that pin and releases it on either of TWO
 * witnesses the case itself can present — both say the fusion's own order, not the prior's preference, is the
 * one to report:
 *
 * 1. **Entrance credit (a previous revision).** The fused head's own ledger carries a saturated entrance-scope term
 *    ({@link HEAD_PIN_CORROBORATION_TERMS} at share 1): the case's evidence has named the entrance the prior
 *    promoted, and the promotion is not the prior's alone. On the FSE'26 panel seven rank-2 residuals were the
 *    pin holding down a `ts-ui-dashboard` that the saturated `ingressAbort` / `fanout` credit had put first
 *    (the label-prior-corroborated-pin benchmark note).
 *
 * 2. **Bounded promotion (a previous revision).** The pinned silent head is a service the deployment's labelled
 *    history has never named (`count === 0`, the prior's floor), AND the fused order still ranks it inside the
 *    top-{@link HEAD_PIN_UNSEEN_RELEASE_WINDOW} head window. The prior has no observation about that head
 *    (every unseen candidate reads the same floor) while the head it promoted is a seen service, so the
 *    clamp is the only thing keeping it first — and the fused order itself still ranks it as a head contender,
 *    so the prior's promotion is a BOUNDED displacement of the kind a ranking can absorb.
 *
 * The window is what a previous revision's symmetric release lacked. It released every unseen silent head, including
 * one the fused order buried at rank 18 — on Cloud-OpsBench `trainticket_performance_17`, whose truth IS that
 * unseen silent head, the release dropped it 1 → 18 and cost Top@5. On the 735-case panel every one of the 44
 * unseen triggers sits at fused rank 2..7, so any window ≥ 8 reproduces the full release (695/715/728) while
 * protecting the deep head; the plateau is W ∈ [8, 12] and the shipped 10 is the Benchmark's Top@10 depth.
 *
 * Removing the pin outright (`everywhere`) re-priced at +7 / −6 on the 519-reconstructed terms and stays
 * refused; these two corroborated routes are the release that measured safe.
 */
export type LabelPriorHeadPin = 'always' | 'corroborated';

/**
 * The head-pin vocabulary, spelled once so a parser, an artifact field and a dispatch key cannot disagree.
 */
export const LABEL_PRIOR_HEAD_PINS: Readonly<Record<LabelPriorHeadPin, true>> = {
  always: true,
  corroborated: true,
};

/**
 * Whether a string names a head-pin policy the engine accepts.
 *
 * @param value - The candidate word, typically straight off a command line.
 * @returns `true` when it is a member of {@link LABEL_PRIOR_HEAD_PINS}.
 */
export function isLabelPriorHeadPin(value: string): value is LabelPriorHeadPin {
  return Object.hasOwn(LABEL_PRIOR_HEAD_PINS, value);
}

/**
 * The engine's shipped head-pin policy: `'corroborated'` since a previous revision.
 *
 * The two routes together are the arm measured across the three corpora: RCAEval's strict semantic battery
 * reads **669 → 695 / 735** (91.02 % → 94.56 %) with every cell up or level at every depth, the 735 local
 * readback 670 → 695, the FSE'26 panel stays 1 395 / 1 409 / 1 416 (its 7 triggers are all entrance-credit
 * releases, the unseen route fires 0 times there), and Cloud-OpsBench's three `tail` arms gain one Top@1 each
 * with no loss at Top@3 / Top@5 (weight-0 and `everywhere` arms inert by construction). `'always'` stays
 * reachable and is the pre-535 order, byte-identical to the 519 ship.
 */
export const DEFAULT_LABEL_PRIOR_HEAD_PIN: LabelPriorHeadPin = 'corroborated';

/**
 * How deep into the fused order an unseen silent head may sit before the `corroborated` release steps aside.
 *
 * One-based depth: a silent head at fused rank ≤ 10 is inside the head window and its pin is released; deeper
 * than 10 the pin stands. The value is the Benchmark's Top@10 depth and the midpoint of the measured plateau
 * (8..12 give identical readings on both RCAEval corpora; at 5 the 735 loses twenty of its twenty-five gains;
 * at 18 the window stops protecting the Cloud-OpsBench head that is the truth at fused rank 18). Measured
 * 2026-12-27 on the strict semantic battery's 735 terms and the shipped Cloud-OpsBench arms.
 */
export const HEAD_PIN_UNSEEN_RELEASE_WINDOW = 10;

/**
 * The terms whose FULL share corroborates the prior's promotion of the head.
 *
 * Both are entrance-scope credits: `fanout` only ever lands on a node with a source inbound edge, and
 * `ingressAbort` fires on the ingress's own abort evidence. A saturated share of either is the case's own
 * statement that the fault sits at the entrance — the statement that makes a prior promotion of that entrance
 * more than a substitution.
 */
export const HEAD_PIN_CORROBORATION_TERMS: readonly string[] = ['ingressAbort', 'fanout'];

/**
 * Whether a candidate's own score ledger corroborates the head the prior promoted.
 *
 * A term corroborates when it is named in {@link HEAD_PIN_CORROBORATION_TERMS}, carries a POSITIVE weight
 * (a switched-off term has no voice), and reads `slope >= 1` — the term's share at its ceiling. A term whose
 * measurement is absent (`weight`/`slope` undefined) is an absence, not a zero, and does not corroborate.
 *
 * @param terms - The candidate's score ledger, as `ScoreTerm`s.
 * @returns `true` when an entrance-scope term is saturated with a live weight.
 */
export function corroboratesHeadPin(
  terms: readonly Pick<ScoreTerm, 'name' | 'weight' | 'slope'>[],
): boolean {
  for (const term of terms) {
    if (!HEAD_PIN_CORROBORATION_TERMS.includes(term.name)) continue;
    if ((term.weight ?? 0) > 0 && (term.slope ?? 0) >= 1) return true;
  }
  return false;
}

// ── The head pin's second release witness: the pinned head is unseen and still in the fused head window ──

/**
 * Whether the candidate a `tail` head pin protects is UNSEEN by the deployment's labelled history.
 *
 * `count(v)` is how often `v` was the labelled root cause of the deployment's PAST incidents (the case in hand
 * excluded). `count === 0` means the prior has no observation about `v`: its value is the floor
 * `log((1/V) / (labelled + 1))`, identical for every unseen candidate, so the term cannot prefer `v` to another
 * unseen candidate — the only candidates it can lift above the floor are the ones the history named. The
 * `corroborated` policy's second release witness ({@link LabelPriorHeadPin}) reads exactly this predicate,
 * paired with the fused-rank window in the pruner: an unseen head still inside the fused top-10 is a bounded
 * promotion the fused order can absorb; one buried deeper is the case the pin exists to protect.
 *
 * @param profile - The deployment's leave-one-out history for this case.
 * @param serviceId - The candidate the pin would clamp to position 1.
 * @returns `true` when the history never named that service as a root cause (`count === 0`).
 */
export function isUnseenHead(profile: LabelPriorProfile, serviceId: ServiceId): boolean {
  return (profile.counts.get(serviceId) ?? 0) === 0;
}
