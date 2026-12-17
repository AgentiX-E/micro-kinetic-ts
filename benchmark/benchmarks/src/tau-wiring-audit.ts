/**
 * Structural audit: does the τ switch reach the engine that produces published numbers?
 *
 * Iteration 491 added `useTauDecay` to `TreeRCAEngine` and measured a τ ablation on that engine.
 * Iteration 492 corrected the latency-scale premise of that ablation. Iteration 493 established the
 * deeper defect: every scoring path (the benchmark runner, the RCA pipeline, the OpenRCA agent)
 * resolves `DI_TOKENS.RCA_ENGINE`, which is bound to `TreePruner`. The τ-bearing `TreeRCAEngine` is
 * bound to `DI_TOKENS.ROOT_CAUSE_RANKER`, which no scoring path resolves — only DI unit tests do.
 *
 * Therefore the 491/492 τ ablation ran on an engine that is structurally outside the scoring path:
 * the switch is MECHANICALLY live on an isolated tree, but it cannot move any published accuracy
 * number. Crediting the benchmark with τ because the isolated engine reordered would manufacture a
 * SOTA claim from a knob the scoring path never reads.
 *
 * This module turns that structural fact into a testable, drift-resistant guard. It is pure: it takes
 * the wiring facts as data (the test reads the real source to pin them) and never performs IO itself.
 *
 * @module benchmarks/tau-wiring-audit
 */

/** The wiring facts, extracted from source by the test and fed in as data. */
export interface TauWiringFacts {
  /** DI token the scoring paths resolve for the engine. */
  readonly scoringEngineToken: string;
  /** Concrete class that token is bound to in the benchmark DI. */
  readonly scoringEngineClass: string;
  /** Class that declares the `useTauDecay` switch. */
  readonly tauOwnerClass: string;
  /** DI token that binds the τ-owning class. */
  readonly tauOwnerToken: string;
  /** Whether any scoring path resolves the τ-owner token. */
  readonly scoringResolvesTauOwner: boolean;
}

/** The audit verdict plus the two predicates it is derived from. */
export interface TauWiringAudit {
  /** True when the scoring engine class is itself the τ-owning class. */
  readonly scoringEngineIsTauOwner: boolean;
  /** True when τ can reach the engine that produces published numbers. */
  readonly reachesScoring: boolean;
  /** Human-readable, honest verdict. */
  readonly verdict: string;
}

/**
 * Decide whether the τ switch can reach scoring. Two independent routes would make it live:
 * the scoring engine class IS the τ owner, or a scoring path resolves the τ-owner token. Both are
 * false in the shipped configuration.
 */
export function auditTauWiring(facts: TauWiringFacts): TauWiringAudit {
  const scoringEngineIsTauOwner = facts.scoringEngineClass === facts.tauOwnerClass;
  const reachesScoring = scoringEngineIsTauOwner || facts.scoringResolvesTauOwner;
  const verdict = reachesScoring
    ? 'TAU REACHES SCORING: the switch-bearing engine produces published numbers; an ablation may move accuracy.'
    : 'TAU ABSENT FROM SCORING: the switch-bearing engine is never resolved by a scoring path; zero SOTA contribution.';
  return { scoringEngineIsTauOwner, reachesScoring, verdict };
}

/** Render a compact, auditable report from the verdict and the facts it was derived from. */
export function formatTauWiringAudit(audit: TauWiringAudit, facts: TauWiringFacts): string {
  return [
    'τ-wiring structural audit (is the τ switch on the scoring engine?)',
    `  scoring token ${facts.scoringEngineToken} -> class ${facts.scoringEngineClass}`,
    `  τ-owner token ${facts.tauOwnerToken} -> class ${facts.tauOwnerClass}`,
    `  scoring engine is τ owner: ${audit.scoringEngineIsTauOwner}`,
    `  scoring path resolves τ-owner token: ${facts.scoringResolvesTauOwner}`,
    `  VERDICT: ${audit.verdict}`,
  ].join('\n');
}
