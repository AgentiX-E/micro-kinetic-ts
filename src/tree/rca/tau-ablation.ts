/**
 * Ranking delta for the tau-channel ablation — quantify what the propagation-time decay buys.
 *
 * `TreeRCAEngine` ships latency decay ON (`exp(-latency/tau)` attenuates child contributions). Whether
 * that Deng-Yu-shaped term actually moves the ranking is a measurement, not an assertion: run the engine
 * twice on the same tree, once with `useTauDecay: true` and once with `false`, and compare the two
 * rankings here. `rankDelta` is deliberately pure over its two inputs so an ablation CLI and a test
 * read the exact same definition of "changed".
 *
 * Comparison is by POSITION (the order the engine emitted), not by the `rank` field: a stale or
 * re-based rank label must not be mistaken for a reordering.
 *
 * @module rca/tau-ablation
 */

import type { RootCauseResult, ServiceId } from '../../core/index.js';

/** The positional difference between two rankings of the same case. */
export interface RankingDelta {
  /** Top-1 service with tau decay on; `undefined` when that ranking is empty. */
  readonly top1With: ServiceId | undefined;
  /** Top-1 service with tau decay off; `undefined` when that ranking is empty. */
  readonly top1Without: ServiceId | undefined;
  /** Whether the top-1 service changed. Two empty rankings agree (both `undefined`). */
  readonly top1Changed: boolean;
  /** Number of K positions whose occupying service differs (a shorter side counts as missing). */
  readonly changedPositions: number;
  /** Services present in the with-tau top K but absent from the without-tau top K. */
  readonly enteredTopK: readonly ServiceId[];
  /** Services present in the without-tau top K but absent from the with-tau top K. */
  readonly leftTopK: readonly ServiceId[];
}

/**
 * Compare a with-tau ranking against a without-tau ranking, position by position.
 *
 * @param withTau - Ranking from the engine with `useTauDecay: true`.
 * @param withoutTau - Ranking from the engine with `useTauDecay: false`.
 * @returns The delta, with `top1Changed` the single number an ablation table reports.
 */
export function rankDelta(
  withTau: readonly RootCauseResult[],
  withoutTau: readonly RootCauseResult[],
): RankingDelta {
  const top1With = withTau.length > 0 ? withTau[0]!.serviceId : undefined;
  const top1Without = withoutTau.length > 0 ? withoutTau[0]!.serviceId : undefined;

  const withIds = new Set(withTau.map((r) => r.serviceId));
  const withoutIds = new Set(withoutTau.map((r) => r.serviceId));

  let changedPositions = 0;
  const span = Math.max(withTau.length, withoutTau.length);
  for (let i = 0; i < span; i += 1) {
    const a = i < withTau.length ? withTau[i]!.serviceId : undefined;
    const b = i < withoutTau.length ? withoutTau[i]!.serviceId : undefined;
    if (a !== b) changedPositions += 1;
  }

  return {
    top1With,
    top1Without,
    top1Changed: top1With !== top1Without,
    changedPositions,
    enteredTopK: withTau.filter((r) => !withoutIds.has(r.serviceId)).map((r) => r.serviceId),
    leftTopK: withoutTau.filter((r) => !withIds.has(r.serviceId)).map((r) => r.serviceId),
  };
}
