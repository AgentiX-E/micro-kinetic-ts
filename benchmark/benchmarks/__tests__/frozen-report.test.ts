import { describe, expect, it } from 'vitest';

import {
  DEEPSEEK_FROZEN_MODEL,
  MECHANISMS_OFF,
  type FreezeContract,
} from '../../src/ai/agent/freeze.js';
import { buildFrozenReport, formatFrozenReport, type ReportInputs } from '../src/frozen-report.js';

function contract(): FreezeContract {
  return {
    name: 'deepseek-frozen-re2',
    model: { ...DEEPSEEK_FROZEN_MODEL },
    prompt: {
      eliminatorProtocol: 3,
      synthesisRepairProtocol: 1,
      systemDigest: 'sys',
      userDigest: 'usr',
    },
    data: {
      corpus: 'rcabench',
      queryStartMs: 1,
      queryEndMs: 2,
      caseCount: 1422,
      labelVersion: 'v1',
    },
    mechanisms: { ...MECHANISMS_OFF },
  };
}

function inputs(overrides: Partial<ReportInputs> = {}): ReportInputs {
  return {
    contract: contract(),
    zeroToken: { accAt1: 0.21, cases: 1422 },
    deepSeekKeySet: false,
    artifactsAvailable: true,
    ...overrides,
  };
}

describe('buildFrozenReport honesty rules', () => {
  it('marks the zero-token arm measured when artifacts are available, with a fingerprint and accuracy', () => {
    const report = buildFrozenReport(inputs());
    const baseline = report.arms[0]!;
    expect(baseline.label).toBe('zero-token-engine');
    expect(baseline.status).toBe('measured');
    expect(baseline.accAt1).toBe(0.21);
    expect(baseline.cases).toBe(1422);
    expect(baseline.fingerprint).toBeDefined();
  });

  it('gates every agentic arm when the DeepSeek key is absent, with NO accuracy number', () => {
    const report = buildFrozenReport(inputs({ deepSeekKeySet: false }));
    const modelArms = report.arms.slice(1);
    expect(modelArms).toHaveLength(3);
    for (const arm of modelArms) {
      expect(arm.status).toBe('gated');
      expect(arm.gateReason).toBe('credential');
      expect(arm.requiresEnv).toBe('DEEPSEEK_API_KEY');
      expect(arm.accAt1).toBeUndefined();
      expect(arm.cases).toBeUndefined();
      expect(arm.fingerprint).toBeUndefined();
    }
    expect(report.hasGatedArms).toBe(true);
  });

  it('never reports a model arm as measured even when a key is present (live runner owns that)', () => {
    const report = buildFrozenReport(inputs({ deepSeekKeySet: true }));
    for (const arm of report.arms.slice(1)) {
      expect(arm.status).toBe('not-measured');
      expect(arm.accAt1).toBeUndefined();
    }
    expect(report.hasGatedArms).toBe(false);
  });

  it('gates the zero-token arm as unavailable when artifacts are missing', () => {
    const report = buildFrozenReport(inputs({ artifactsAvailable: false }));
    expect(report.arms[0]!.status).toBe('gated');
    expect(report.arms[0]!.gateReason).toBe('unavailable');
    expect(report.arms[0]!.accAt1).toBeUndefined();
  });

  it('reports unavailable as the reason for model arms when a key exists but artifacts do not', () => {
    const report = buildFrozenReport(inputs({ artifactsAvailable: false, deepSeekKeySet: true }));
    expect(report.arms[1]!.gateReason).toBe('unavailable');
    expect(report.arms[1]!.requiresEnv).toBeUndefined();
  });

  it('records zero-token delta only for measured arms', () => {
    const report = buildFrozenReport(inputs());
    // The baseline's own delta against itself is zero; no model arm has a delta because none is measured.
    expect(report.deltas['zero-token-engine']).toBe(0);
    expect(report.deltas['full-stack']).toBeUndefined();
  });

  it('exposes the full-contract fingerprint as the backbone key', () => {
    const report = buildFrozenReport(inputs());
    expect(report.backboneKey).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('formatFrozenReport', () => {
  it('names the backbone, the zero-token rate and each arm in the text', () => {
    const text = formatFrozenReport(buildFrozenReport(inputs()));
    expect(text).toContain('frozen-backbone ablation');
    expect(text).toContain('21.00%');
    expect(text).toContain('zero-token-engine');
    expect(text).toContain('grounder-only');
    expect(text).toContain('verifier-only');
    expect(text).toContain('full-stack');
  });

  it('warns that absolute scores are not comparable and only deltas may be quoted', () => {
    const text = formatFrozenReport(buildFrozenReport(inputs()));
    expect(text).toContain('NOT comparable');
    expect(text).toContain('DEEPSEEK_API_KEY');
    expect(text).toContain('Only within-backbone deltas');
  });

  it('shows a gated arm as gated(credential:DEEPSEEK_API_KEY), never as a number', () => {
    const text = formatFrozenReport(buildFrozenReport(inputs()));
    expect(text).toContain('gated(credential:DEEPSEEK_API_KEY)');
  });

  it('shows not-measured(live runner only) when a key is present', () => {
    const text = formatFrozenReport(buildFrozenReport(inputs({ deepSeekKeySet: true })));
    expect(text).toContain('not-measured(live runner only)');
    expect(text).not.toContain('NOT comparable');
  });

  it('shows gated(unavailable) for a missing baseline artifact', () => {
    const text = formatFrozenReport(buildFrozenReport(inputs({ artifactsAvailable: false })));
    expect(text).toContain('gated(unavailable)');
  });
});
