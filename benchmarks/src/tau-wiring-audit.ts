/**
 * Structural audit: does the τ channel reach the engine that produces published numbers?
 *
 * A previous revision added `useTauDecay` to `TreeRCAEngine` and measured a τ ablation on that engine.
 * A previous revision corrected the latency-scale premise. A previous revision established the deeper defect:
 * every scoring path resolves `DI_TOKENS.RCA_ENGINE`, bound to `TreePruner`; the τ-bearing
 * `TreeRCAEngine` is bound to `ROOT_CAUSE_RANKER`, which no scoring path resolves.
 *
 * A previous revision closes the wiring gap: `TreePruner` now declares `tauWeight` / `tauMs` and builds a
 * `tau` score term from `computeTauPropagationScores`. The shipped weight is 0, so the structural
 * path exists while the shipped contribution remains zero until a paired A/B moves a published cell.
 * This module keeps BOTH facts first-class: a term on the scoring path but shipped off is not the
 * same claim as an absent mechanism, and only the second claim may say "structurally never read".
 *
 * The module is pure: it takes wiring facts as data (the test reads the real source to pin them)
 * and never performs IO itself.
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
  /** Whether the scoring engine declares a τ scoring-term weight option. */
  readonly scoringEngineDeclaresTauTerm?: boolean;
  /** Whether the scoring engine's term assembly actually builds the `tau` term. */
  readonly scoringBuildsTauTerm?: boolean;
  /** The shipped value of the τ scoring-term weight (0 = off by default). */
  readonly scoringTauWeight?: number;
}

/** The audit verdict plus the predicates it is derived from. */
export interface TauWiringAudit {
  /** True when the scoring engine class is itself the τ-owning class. */
  readonly scoringEngineIsTauOwner: boolean;
  /** True when the τ term is declared AND built on the scoring path. */
  readonly tauTermOnScoringPath: boolean;
  /** True when τ can reach the engine that produces published numbers. */
  readonly reachesScoring: boolean;
  /** Human-readable, honest verdict. */
  readonly verdict: string;
}

/**
 * Decide whether τ can reach scoring. Three independent routes make it live:
 * the scoring engine class IS the τ owner; a scoring path resolves the τ-owner token; or the
 * scoring engine itself declares and builds a τ scoring term. The third route now exists, but
 * with its shipped weight at 0 it contributes zero until a paired A/B turns it on — a distinction
 * the verdict spells out rather than collapsing into "credit".
 */
export function auditTauWiring(facts: TauWiringFacts): TauWiringAudit {
  const scoringEngineIsTauOwner = facts.scoringEngineClass === facts.tauOwnerClass;
  const tauTermOnScoringPath =
    facts.scoringEngineDeclaresTauTerm === true && facts.scoringBuildsTauTerm === true;
  const reachesScoring =
    scoringEngineIsTauOwner || facts.scoringResolvesTauOwner || tauTermOnScoringPath;
  let verdict: string;
  if (tauTermOnScoringPath) {
    const weight = facts.scoringTauWeight ?? 0;
    verdict =
      weight === 0
        ? 'TAU TERM WIRED ON SCORING PATH AT SHIPPED WEIGHT 0: the scoring engine builds the term, but it contributes zero to every published score until a paired A/B moves a Top@1.'
        : `TAU ACTIVE ON SCORING PATH: the scoring engine builds the term at weight ${weight}; a paired A/B can now price it on published numbers.`;
  } else if (scoringEngineIsTauOwner || facts.scoringResolvesTauOwner) {
    verdict =
      'TAU REACHES SCORING: the switch-bearing engine produces published numbers; an ablation may move accuracy.';
  } else {
    verdict =
      'TAU ABSENT FROM SCORING: the switch-bearing engine is never resolved by a scoring path; zero SOTA contribution.';
  }
  return { scoringEngineIsTauOwner, tauTermOnScoringPath, reachesScoring, verdict };
}

/** Render a compact, auditable report from the verdict and the facts it was derived from. */
export function formatTauWiringAudit(audit: TauWiringAudit, facts: TauWiringFacts): string {
  return [
    'τ-wiring structural audit (is the τ switch on the scoring engine?)',
    `  scoring token ${facts.scoringEngineToken} -> class ${facts.scoringEngineClass}`,
    `  τ-owner token ${facts.tauOwnerToken} -> class ${facts.tauOwnerClass}`,
    `  scoring engine is τ owner: ${audit.scoringEngineIsTauOwner}`,
    `  scoring path resolves τ-owner token: ${facts.scoringResolvesTauOwner}`,
    `  scoring path builds τ term: ${audit.tauTermOnScoringPath}`,
    `  shipped τ term weight: ${facts.scoringTauWeight ?? 0}`,
    `  VERDICT: ${audit.verdict}`,
  ].join('\n');
}
