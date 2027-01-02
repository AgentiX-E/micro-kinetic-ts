/**
 * Restart evidence: the restart closest to the fault-injection time is the one after it.
 *
 * ## The observable
 *
 * The fault-injection corpora and production platforms both log a service's **lifecycle**: Spring Boot prints
 * `Starting <App> v1.0` / `Started <App> in 49.3 seconds` and `Tomcat started on port(s)`, Node/gRPC prints
 * `Starting gRPC server on port 7000` / `<Name> gRPC server started`, Python prints `Listening at:` / `Booting
 * worker`, .NET prints `Now listening on:` / `Application started`. Those lines are not errors, so the log signal
 * (`computeLogScores`, which reads ERROR/FATAL rows) never sees them — and in the RCAEval corpus assembly they
 * are dropped before the engine is called because the corpus keeps only ERROR/FATAL rows for memory reasons
 * (`benchmarks/src/rcaeval-corpus.ts`). A service that restarted right after the incident began is exactly the
 * kind of change-point an analyst reads from the logs, and it is the only evidence in a case whose metric anomaly
 * is zero (the injected code-level fault left no metric imprint).
 *
 * ## The operator
 *
 * A service scores `1` when it is in the call graph and **the restart closest to the injection time is a post
 * one**: a marker exists at or after the injection time, and the nearest such marker is nearer to the injection
 * than the nearest marker before it (`min_post(t − t₀) < min_pre(t₀ − t)`, with `min_pre = +∞` when no marker
 * precedes the injection). Every other service scores `0`; a tie abstains.
 *
 * The distance comparison is the τ-free form of comparing the two sides' evidence under a relaxation kernel —
 * `exp(−Δ_post/τ) > exp(−Δ_pre/τ)` is `Δ_post < Δ_pre` for every `τ > 0` — so the rule needs no scale to
 * choose. The binary veto "no marker before it" is its special case (no pre marker at all ⇒ `min_pre = +∞`).
 * A restart during the clean baseline **close** to the injection still vetoes the term: then the service was
 * already restarting around the fault, and the post marker is not new. A restart long before the injection does
 * not: the post marker is the fresh change-point, and a service that restarted once eleven minutes earlier is
 * not "restarting repeatedly" — that reading dropped `re3ss_carts_f4_1/3`, where the truth restarted at
 * −653 s / −657 s and again at +71 s / +57 s (`micro-kinetic-ts-docs/restart-evidence.md` §4). With no injection anchor
 * (`injectTimeMs <= 0`) the map is empty — there is no before/after to compare, and the operator is the identity.
 *
 * ## The limits, stated with the operator
 *
 * A restart can be a **symptom** (a crash loop) as well as a deployment change, and in the fault corpora the
 * restart sometimes accompanies how the fault was deployed or killed. The score is therefore a weighted, switchable
 * ranking term (`restartWeight`), never a hard override; its enrolment is measured against every panel including
 * the ones where the channel is absent. See `micro-kinetic-ts-docs/restart-evidence.md`.
 *
 * @module tree/pruning/restart-evidence
 */

import type { FaultLogEntry, ServiceId } from '../../core/index.js';

/**
 * Startup / restart signatures the engine recognises in a log stream, matched case-insensitively.
 *
 * Written to cover the stacks the engine already classifies (`Node` gRPC services, Spring Boot / Tomcat Java
 * services, gunicorn Python services, .NET Kestrel services) without matching request-level lines: the generic
 * word "started" alone is deliberately absent, so "request started" or "Request starting HTTP/1.1" is not
 * evidence. Each entry names a phrase that only a process boot emits.
 */
const RESTART_MARKER_PATTERNS: readonly RegExp[] = [
  // Node / gRPC services.
  /\bstarting\s+grpc\s+server\b/i,
  /\bgrpc\s+server\s+started\b/i,
  /\bserver started\b/i,
  // Java / Spring Boot / Tomcat.
  /\bstarting\s+[\w.$-]+\s+v[\d.]+\b/i,
  /\bstarted\s+[\w.$-]+\s+in\s+[\d.]+\s+(?:seconds?|secs?|s)\b/i,
  /\btomcat\s+started\s+on\s+port\b/i,
  /\bstarting\s+service\s+(?:tomcat\b|\[)/i,
  // Python / gunicorn.
  /\blistening\s+at:\s*https?:/i,
  /\bbooting\s+worker\b/i,
  // .NET / Kestrel.
  /\bnow\s+listening\s+on\b/i,
  /\bapplication\s+started\b/i,
  // Generic service boot banners ("Ad Service started, listening on 9555", "starting the email service").
  /\b[\w.-]*\s*service\s+started\b/i,
  /\bstarting\s+the\s+[\w.-]+\s+service\b/i,
];

/**
 * Whether a log message carries a restart / startup signature.
 *
 * The single owner of the phrase list: the corpus-assembly filter that decides which non-error rows to keep and
 * {@link computeRestartScores} both call this, so the row a runner keeps and the row the engine reads cannot be
 * two different populations.
 *
 * @param message - Raw log message text.
 * @returns `true` when the message is a startup / restart marker.
 */
export function isRestartMarkerMessage(message: string): boolean {
  if (message.length === 0) return false;
  return RESTART_MARKER_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Per-service restart evidence in `{0, 1}` for one case.
 *
 * A service is flagged when it emitted a restart marker at or after the injection time and the **nearest**
 * post marker is nearer to the injection than the nearest pre marker is (no pre marker at all ⇒ the pre
 * distance is unbounded and the post marker stands). The score is binary on purpose: the number of startup
 * lines depends on the logging framework (Spring emits four to six, gRPC two) and is not a magnitude.
 *
 * @param logs - The case's log rows, or `undefined` when the case carries none.
 * @param nodeIds - The call-graph members; a service outside the graph cannot be ranked.
 * @param injectTimeMs - Fault-injection time in Unix milliseconds (`<= 0` = unknown anchor → empty).
 * @returns A map from flagged service id to `1`; empty when nothing qualifies.
 */
export function computeRestartScores(
  logs: readonly FaultLogEntry[] | undefined,
  nodeIds: ReadonlySet<ServiceId>,
  injectTimeMs: number,
): Map<ServiceId, number> {
  const scores = new Map<ServiceId, number>();
  if (!logs || logs.length === 0 || nodeIds.size === 0 || injectTimeMs <= 0) return scores;
  // The distance from the injection to the NEAREST marker on each side. Both are kept as distances rather
  // than as times because the comparison the operator makes is between the two distances.
  const nearestPre = new Map<ServiceId, number>();
  const nearestPost = new Map<ServiceId, number>();
  for (const log of logs) {
    if (log.message === undefined || !isRestartMarkerMessage(log.message)) continue;
    const service = log.service as ServiceId;
    if (!nodeIds.has(service)) continue;
    if (log.timestamp < injectTimeMs) {
      const distance = injectTimeMs - log.timestamp;
      const seen = nearestPre.get(service);
      if (seen === undefined || distance < seen) nearestPre.set(service, distance);
    } else {
      const distance = log.timestamp - injectTimeMs;
      const seen = nearestPost.get(service);
      if (seen === undefined || distance < seen) nearestPost.set(service, distance);
    }
  }
  for (const [service, postDistance] of nearestPost) {
    const preDistance = nearestPre.get(service);
    // Strict: a marker exactly as far before the injection as after it is not evidence for the post side.
    if (preDistance === undefined || postDistance < preDistance) scores.set(service, 1);
  }
  return scores;
}
