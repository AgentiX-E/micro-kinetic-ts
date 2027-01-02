/**
 * Tests for the τ-wiring structural audit.
 *
 * A previous revision added `useTauDecay` to `TreeRCAEngine`; a previous revision established that engine was
 * off the scoring path. A previous revision wired `tauWeight` / `tauMs` and a `tau` term into
 * `TreePruner` behind a weight that ships at 0. These tests read the real source to pin the
 * current premises against drift, then assert the pure audit distinguishes all three states:
 * absent, wired-but-shipped-off, and active.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  auditTauWiring,
  formatTauWiringAudit,
  type TauWiringFacts,
} from '../src/tau-wiring-audit.js';

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

/** Build facts from the REAL source, asserting each premise so drift cannot hide. */
function realFacts(): TauWiringFacts {
  const runner = read('src/kinetic/benchmarks/runners/benchmark-runner.ts');
  const pipeline = read('src/kinetic/pipeline/rca-pipeline.ts');
  const rcaeval = read('benchmarks/src/run-rcaeval.ts');
  const engine = read('src/tree/rca/tree-rca.ts');
  const pruner = read('src/tree/pruning/pruner.ts');

  expect(runner).toContain('resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE)');
  expect(pipeline).toContain('resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE)');
  expect(runner + pipeline).not.toMatch(/resolve<[^>]*>\(DI_TOKENS\.ROOT_CAUSE_RANKER\)/);
  expect(rcaeval).toContain('new TreePruner');
  expect(rcaeval).toContain('new TreeRCAEngine()');
  expect(engine).toContain('useTauDecay');
  // The scoring engine now declares the option, builds the term, and ships its weight at 0.
  expect(pruner).toContain('readonly tauWeight: number;');
  expect(pruner).toContain("buildTerm('tau'");
  expect(pruner).toMatch(/tauWeight:\s*DEFAULT_TAU_WEIGHT,/);
  expect(pruner).toMatch(/export const DEFAULT_TAU_WEIGHT = 0;/);
  expect(pruner).toMatch(/tauMs:\s*1000,/);

  return {
    scoringEngineToken: 'RCA_ENGINE',
    scoringEngineClass: 'TreePruner',
    tauOwnerClass: 'TreeRCAEngine',
    tauOwnerToken: 'ROOT_CAUSE_RANKER',
    scoringResolvesTauOwner: false,
    scoringEngineDeclaresTauTerm: true,
    scoringBuildsTauTerm: true,
    scoringTauWeight: 0,
  };
}

describe('auditTauWiring', () => {
  it('reports τ wired on the scoring path at shipped weight 0 for the real source', () => {
    const a = auditTauWiring(realFacts());
    expect(a.scoringEngineIsTauOwner).toBe(false);
    expect(a.tauTermOnScoringPath).toBe(true);
    expect(a.reachesScoring).toBe(true);
    expect(a.verdict).toContain('SHIPPED WEIGHT 0');
    expect(a.verdict).toContain('zero to every published score');
  });

  it('reports τ absent when no route reaches scoring', () => {
    const a = auditTauWiring({
      scoringEngineToken: 'RCA_ENGINE',
      scoringEngineClass: 'TreePruner',
      tauOwnerClass: 'TreeRCAEngine',
      tauOwnerToken: 'ROOT_CAUSE_RANKER',
      scoringResolvesTauOwner: false,
    });
    expect(a.scoringEngineIsTauOwner).toBe(false);
    expect(a.tauTermOnScoringPath).toBe(false);
    expect(a.reachesScoring).toBe(false);
    expect(a.verdict).toContain('ABSENT');
  });

  it('reports τ reaching scoring when the scoring engine IS the τ owner', () => {
    const a = auditTauWiring({
      scoringEngineToken: 'RCA_ENGINE',
      scoringEngineClass: 'TreeRCAEngine',
      tauOwnerClass: 'TreeRCAEngine',
      tauOwnerToken: 'ROOT_CAUSE_RANKER',
      scoringResolvesTauOwner: false,
    });
    expect(a.scoringEngineIsTauOwner).toBe(true);
    expect(a.reachesScoring).toBe(true);
    expect(a.verdict).toContain('REACHES');
  });

  it('reports τ reaching scoring when a scoring path resolves the τ-owner token', () => {
    const a = auditTauWiring({
      scoringEngineToken: 'RCA_ENGINE',
      scoringEngineClass: 'TreePruner',
      tauOwnerClass: 'TreeRCAEngine',
      tauOwnerToken: 'ROOT_CAUSE_RANKER',
      scoringResolvesTauOwner: true,
    });
    expect(a.scoringEngineIsTauOwner).toBe(false);
    expect(a.reachesScoring).toBe(true);
    expect(a.verdict).toContain('REACHES');
  });

  it('reports a non-zero scoring weight as active', () => {
    const a = auditTauWiring({ ...realFacts(), scoringTauWeight: 0.5 });
    expect(a.reachesScoring).toBe(true);
    expect(a.verdict).toContain('ACTIVE');
    expect(a.verdict).toContain('0.5');
  });

  it('does not call the term wired when only one of declaration or build holds', () => {
    const declaredOnly = auditTauWiring({ ...realFacts(), scoringBuildsTauTerm: false });
    expect(declaredOnly.tauTermOnScoringPath).toBe(false);
    expect(declaredOnly.reachesScoring).toBe(false);
    const builtOnly = auditTauWiring({ ...realFacts(), scoringEngineDeclaresTauTerm: false });
    expect(builtOnly.tauTermOnScoringPath).toBe(false);
  });
});

describe('formatTauWiringAudit', () => {
  const facts = realFacts();

  it('prints the bound classes, tokens, the built-term flag and the honest verdict', () => {
    const text = formatTauWiringAudit(auditTauWiring(facts), facts);
    expect(text).toContain('RCA_ENGINE');
    expect(text).toContain('TreePruner');
    expect(text).toContain('TreeRCAEngine');
    expect(text).toContain('ROOT_CAUSE_RANKER');
    expect(text).toContain('scoring path builds τ term: true');
    expect(text).toContain('shipped τ term weight: 0');
  });

  it('prints an absent verdict with default weight 0 when the optional fields are omitted', () => {
    const absent: TauWiringFacts = {
      scoringEngineToken: 'RCA_ENGINE',
      scoringEngineClass: 'TreePruner',
      tauOwnerClass: 'TreeRCAEngine',
      tauOwnerToken: 'ROOT_CAUSE_RANKER',
      scoringResolvesTauOwner: false,
    };
    const text = formatTauWiringAudit(auditTauWiring(absent), absent);
    expect(text).toContain('ABSENT');
    expect(text).toContain('shipped τ term weight: 0');
  });

  it('prints a reaching verdict when the class itself is the τ owner without a scoring term', () => {
    const wired: TauWiringFacts = {
      scoringEngineToken: 'RCA_ENGINE',
      scoringEngineClass: 'TreeRCAEngine',
      tauOwnerClass: 'TreeRCAEngine',
      tauOwnerToken: 'ROOT_CAUSE_RANKER',
      scoringResolvesTauOwner: false,
    };
    const text = formatTauWiringAudit(auditTauWiring(wired), wired);
    expect(text).toContain('REACHES');
  });
});
