/**
 * Tests for the τ-wiring structural audit.
 *
 * Iteration 491 added `useTauDecay` to `TreeRCAEngine` and reported a τ ablation. Iteration 492
 * corrected the latency-scale premise. Iteration 493 found the deeper defect: the scoring paths
 * resolve `DI_TOKENS.RCA_ENGINE`, which is bound to `TreePruner`; the τ-bearing `TreeRCAEngine` is
 * bound to `ROOT_CAUSE_RANKER` and is NEVER resolved by a scoring path. So the τ switch is
 * structurally absent from the engine that produces every published number.
 *
 * These tests read the real source to pin the premises against drift, then assert the pure audit
 * reaches the honest verdict. A future change that actually wires τ into scoring must update these
 * premises — that is the guard's purpose.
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

  expect(runner).toContain('resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE)');
  expect(pipeline).toContain('resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE)');
  expect(runner + pipeline).not.toMatch(/resolve<[^>]*>\(DI_TOKENS\.ROOT_CAUSE_RANKER\)/);
  expect(rcaeval).toContain('new TreePruner');
  expect(rcaeval).toContain('new TreeRCAEngine()');
  expect(engine).toContain('useTauDecay');

  return {
    scoringEngineToken: 'RCA_ENGINE',
    scoringEngineClass: 'TreePruner',
    tauOwnerClass: 'TreeRCAEngine',
    tauOwnerToken: 'ROOT_CAUSE_RANKER',
    scoringResolvesTauOwner: false,
  };
}

describe('auditTauWiring', () => {
  it('reports τ structurally absent when the scoring engine is not the τ owner', () => {
    const a = auditTauWiring(realFacts());
    expect(a.scoringEngineIsTauOwner).toBe(false);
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
  });
});

describe('formatTauWiringAudit', () => {
  const facts = realFacts();

  it('prints the bound classes, tokens and the honest absent verdict', () => {
    const text = formatTauWiringAudit(auditTauWiring(facts), facts);
    expect(text).toContain('RCA_ENGINE');
    expect(text).toContain('TreePruner');
    expect(text).toContain('TreeRCAEngine');
    expect(text).toContain('ROOT_CAUSE_RANKER');
    expect(text).toContain('ABSENT');
    expect(text).toContain('zero SOTA contribution');
  });

  it('prints a reaching verdict when τ is wired into scoring', () => {
    const wired: TauWiringFacts = { ...facts, scoringEngineClass: 'TreeRCAEngine' };
    const text = formatTauWiringAudit(auditTauWiring(wired), wired);
    expect(text).toContain('REACHES');
  });
});
