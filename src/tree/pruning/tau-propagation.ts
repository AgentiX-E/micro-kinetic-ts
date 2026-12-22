/**
 * τ propagation-support term — the scoring-path form of Deng Yu's source-plus-propagation shape.
 *
 * ## Why this exists
 *
 * Iterations 491–493 established that the `exp(-latency/τ)` channel lived only on `TreeRCAEngine`,
 * which no scoring path resolves; every published number is produced by `TreePruner`. This module
 * moves the shape onto the scoring engine, behind an opt-in weight (`tauWeight`, default 0) so the
 * shipped configuration stays byte-identical until a paired A/B earns the switch.
 *
 * ## The formula
 *
 * For a directed call edge `u → v` (caller → callee), the caller's anomaly is what a fault at the
 * callee propagates into. The propagation is attenuated by the collision time of the call:
 *
 *   decay(u → v) = exp(-delay(u → v) / τ)
 *
 *   tauRaw(v) = anomaly(v) × Σ_{u → v} anomaly(u) × w(u → v) × decay(u → v)
 *
 * where `w(u → v)` is the pruner's propagation weight for the edge and `delay` is the measured
 * post-injection mean span duration when the case carries an `edgeLatency` record for that pair,
 * otherwise the call graph's static `p99Latency`. The sum is max-normalised over the candidate set
 * into `[0, 1]`, matching every other scoring term.
 *
 * A candidate is therefore supported when BOTH its own deviation is high AND the callers that call
 * it are anomalous, discounted by how long the propagation took. A victim with anomalous callers
 * but no own deviation reads zero; a source whose callers are healthy reads zero; a source whose
 * callers are anomalous across a slow edge reads less than one across a fast edge.
 *
 * ## Guards
 *
 * - An invalid τ is refused rather than allowed to turn every decay into `NaN` and silently zero
 *   the whole ranking.
 * - A non-finite or negative measured record is ignored, falling back to the static latency — the
 *   same rule the latency-rise term uses for unusable baselines.
 * - A non-finite or non-positive static latency is read as zero delay (no attenuation) rather than
 *   poisoning the case maximum.
 * - A non-finite or non-positive edge weight contributes nothing; an edge naming a scored node it
 *   does not cover is skipped.
 *
 * @module pruning/tau-propagation
 */

import type { CallEdge, FaultEdgeLatency, ServiceId } from '../../core/index.js';

/**
 * Compute the τ propagation-support score per service.
 *
 * @param edges - The call graph's directed edges (caller `from` → callee `to`).
 * @param propagationWeights - Propagation weight aligned with `edges`; a missing or unusable
 *   entry skips that edge rather than being read as one.
 * @param anomalyScores - Per-service anomaly score (the candidate's own evidence).
 * @param edgeLatency - Measured per-edge latency records, or `undefined` when the case carried none.
 * @param tauMs - The propagation time constant τ in milliseconds; must be positive and finite.
 * @returns Max-normalised scores in `[0, 1]` for every scored service, or an empty map when no
 *   candidate has non-zero support.
 * @throws {RangeError} When `tauMs` is not a positive finite number.
 */
export function computeTauPropagationScores(
  edges: readonly CallEdge[],
  propagationWeights: ArrayLike<number>,
  anomalyScores: ReadonlyMap<ServiceId, number>,
  edgeLatency: readonly FaultEdgeLatency[] | undefined,
  tauMs: number,
): Map<ServiceId, number> {
  if (!Number.isFinite(tauMs) || tauMs <= 0) {
    throw new RangeError('tauMs must be a positive finite number');
  }
  const scores = new Map<ServiceId, number>();
  if (edges.length === 0) return scores;

  // Repeated records for one ordered pair keep the LARGEST post-injection delay, matching the
  // latency-rise term's "keep the strongest observation" aggregation rule.
  const measured = new Map<string, number>();
  for (const row of edgeLatency ?? []) {
    if (!Number.isFinite(row.postMeanMs) || row.postMeanMs < 0) continue;
    const key = `${row.caller}\u0000${row.callee}`;
    const previous = measured.get(key);
    if (previous === undefined || row.postMeanMs > previous) {
      measured.set(key, row.postMeanMs);
    }
  }

  const inflow = new Map<ServiceId, number>();
  for (const id of anomalyScores.keys()) inflow.set(id, 0);

  for (let index = 0; index < edges.length; index++) {
    const edge = edges[index]!;
    const callerAnomaly = anomalyScores.get(edge.from);
    const calleeAnomaly = anomalyScores.get(edge.to);
    if (callerAnomaly === undefined || calleeAnomaly === undefined) continue;
    const weight = propagationWeights[index];
    if (weight === undefined || !Number.isFinite(weight) || weight <= 0) continue;

    const key = `${edge.from}\u0000${edge.to}`;
    const recorded = measured.get(key);
    const rawDelay = recorded !== undefined ? recorded : edge.p99Latency;
    const delay = Number.isFinite(rawDelay) && rawDelay >= 0 ? rawDelay : 0;
    const decay = Math.exp(-delay / tauMs);
    inflow.set(edge.to, inflow.get(edge.to)! + Math.max(0, callerAnomaly) * weight * decay);
  }

  const rawScores = new Map<ServiceId, number>();
  let max = 0;
  for (const [id, anomaly] of anomalyScores) {
    const value = Math.max(0, anomaly) * inflow.get(id)!;
    rawScores.set(id, value);
    if (value > max) max = value;
  }
  if (max <= 0) return scores;

  for (const [id, value] of rawScores) scores.set(id, value / max);
  return scores;
}
