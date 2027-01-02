import { describe, expect, it } from 'vitest';

import {
  DEEPSEEK_FROZEN_MODEL,
  MECHANISMS_OFF,
  assertComparable,
  assertValidContract,
  backboneKeyOf,
  deltaOf,
  fingerprintOf,
  isZeroToken,
  type FreezeContract,
} from '../../agent/freeze.js';

/** A valid default contract. Every override is deep-merged so a test changes exactly one field. */
function contract(
  overrides: {
    model?: Partial<FreezeContract['model']>;
    prompt?: Partial<FreezeContract['prompt']>;
    data?: Partial<FreezeContract['data']>;
    mechanisms?: Partial<FreezeContract['mechanisms']>;
    name?: string;
  } = {},
): FreezeContract {
  return {
    name: overrides.name ?? 'deepseek-frozen',
    model: { ...DEEPSEEK_FROZEN_MODEL, ...overrides.model },
    prompt: {
      eliminatorProtocol: 3,
      synthesisRepairProtocol: 1,
      systemDigest: 'sys-abc',
      userDigest: 'usr-abc',
      ...overrides.prompt,
    },
    data: {
      corpus: 'rcaeval-re2',
      queryStartMs: 1_700_000_000_000,
      queryEndMs: 1_700_000_600_000,
      caseCount: 270,
      labelVersion: 'v2',
      ...overrides.data,
    },
    mechanisms: { ...MECHANISMS_OFF, ...overrides.mechanisms },
  };
}

describe('backboneKeyOf determinism', () => {
  it('is byte-identical for the same contract hashed twice', () => {
    expect(backboneKeyOf(contract())).toBe(backboneKeyOf(contract()));
  });

  it('does not depend on object key insertion order', () => {
    const a = contract();
    // Rebuild with a different property order at every level.
    const b: FreezeContract = {
      mechanisms: { ...a.mechanisms },
      data: { ...a.data },
      prompt: { ...a.prompt },
      model: { ...a.model },
      name: a.name,
    };
    expect(backboneKeyOf(a)).toBe(backboneKeyOf(b));
  });

  it('ignores the human-facing name (a label is not part of the backbone)', () => {
    expect(backboneKeyOf(contract({ name: 'run-a' }))).toBe(
      backboneKeyOf(contract({ name: 'run-b' })),
    );
  });

  it('excludes mechanism switches from the backbone key', () => {
    const off = contract();
    const allOn = contract({
      mechanisms: { grounder: true, verifier: true, evidenceGate: true },
    });
    expect(backboneKeyOf(off)).toBe(backboneKeyOf(allOn));
  });
});

describe('backboneKeyOf layer sensitivity', () => {
  const layers: ReadonlyArray<{
    readonly layer: 'model' | 'prompt' | 'data';
    readonly override: Parameters<typeof contract>[0];
  }> = [
    { layer: 'model', override: { model: { temperature: 0.7 } } },
    { layer: 'model', override: { model: { topP: 0.9 } } },
    { layer: 'model', override: { model: { seed: 42 } } },
    { layer: 'model', override: { model: { maxTokens: 2048 } } },
    { layer: 'model', override: { model: { provider: 'openai' } } },
    { layer: 'model', override: { model: { modelId: 'deepseek-reasoner' } } },
    { layer: 'prompt', override: { prompt: { eliminatorProtocol: 4 } } },
    { layer: 'prompt', override: { prompt: { synthesisRepairProtocol: 2 } } },
    { layer: 'prompt', override: { prompt: { systemDigest: 'sys-xyz' } } },
    { layer: 'prompt', override: { prompt: { userDigest: 'usr-xyz' } } },
    { layer: 'data', override: { data: { corpus: 'rcaeval-re3' } } },
    { layer: 'data', override: { data: { queryStartMs: 1_700_000_000_001 } } },
    { layer: 'data', override: { data: { queryEndMs: 1_700_000_600_001 } } },
    { layer: 'data', override: { data: { caseCount: 271 } } },
    { layer: 'data', override: { data: { labelVersion: 'v3' } } },
  ];

  for (const { layer, override } of layers) {
    it(`changes the backbone key when ${layer} changes: ${JSON.stringify(override)}`, () => {
      expect(backboneKeyOf(contract())).not.toBe(backboneKeyOf(contract(override)));
    });
  }

  it('uses the served model identity when the endpoint returned one (drift detection)', () => {
    const asked = contract({ model: { modelId: 'deepseek-chat' } });
    const served = contract({
      model: { modelId: 'deepseek-chat', servedModelId: 'deepseek-flash' },
    });
    const renamed = contract({ model: { modelId: 'deepseek-flash' } });
    // The served identity, not the asked-for one, is what defines the backbone.
    expect(backboneKeyOf(served)).toBe(backboneKeyOf(renamed));
    expect(backboneKeyOf(served)).not.toBe(backboneKeyOf(asked));
  });
});

describe('assertValidContract', () => {
  it('accepts a valid contract without throwing', () => {
    expect(() => assertValidContract(contract())).not.toThrow();
  });

  it('rejects a non-finite decoding parameter', () => {
    expect(() => assertValidContract(contract({ model: { temperature: Number.NaN } }))).toThrow(
      /finite/i,
    );
    expect(() =>
      assertValidContract(contract({ data: { queryEndMs: Number.POSITIVE_INFINITY } })),
    ).toThrow(/finite/i);
  });

  it('rejects an inverted or empty query window', () => {
    expect(() =>
      assertValidContract(contract({ data: { queryStartMs: 1_700_000_600_000 } })),
    ).toThrow(/window/i);
  });

  it('rejects a case count that is not a non-negative integer', () => {
    expect(() => assertValidContract(contract({ data: { caseCount: -1 } }))).toThrow(/caseCount/i);
    expect(() => assertValidContract(contract({ data: { caseCount: 2.5 } }))).toThrow(/caseCount/i);
  });

  it('is invoked by both key functions so a bad contract never gets a fingerprint', () => {
    const bad = contract({ model: { seed: Number.NaN } });
    expect(() => backboneKeyOf(bad)).toThrow(/finite/i);
    expect(() => fingerprintOf(bad)).toThrow(/finite/i);
  });
});

describe('fingerprintOf', () => {
  it('is byte-identical for the same contract', () => {
    expect(fingerprintOf(contract())).toBe(fingerprintOf(contract()));
  });

  it('changes when ANY one mechanism switch flips', () => {
    const base = fingerprintOf(contract());
    for (const flip of ['grounder', 'verifier', 'evidenceGate'] as const) {
      expect(fingerprintOf(contract({ mechanisms: { [flip]: true } }))).not.toBe(base);
    }
  });

  it('assigns a distinct fingerprint to each of the 8 mechanism combinations', () => {
    const seen = new Set<string>();
    for (const grounder of [false, true]) {
      for (const verifier of [false, true]) {
        for (const evidenceGate of [false, true]) {
          seen.add(fingerprintOf(contract({ mechanisms: { grounder, verifier, evidenceGate } })));
        }
      }
    }
    expect(seen.size).toBe(8);
  });

  it('keeps the backbone constant across all mechanism combinations', () => {
    const backbone = backboneKeyOf(contract());
    for (const grounder of [false, true]) {
      for (const verifier of [false, true]) {
        for (const evidenceGate of [false, true]) {
          expect(
            backboneKeyOf(contract({ mechanisms: { grounder, verifier, evidenceGate } })),
          ).toBe(backbone);
        }
      }
    }
  });
});

describe('assertComparable — the cross-backbone integrity boundary', () => {
  it('permits two arms that share a backbone and differ only in mechanisms', () => {
    const baseline = contract();
    const arm = contract({ mechanisms: { verifier: true } });
    expect(() => assertComparable(baseline, arm)).not.toThrow();
  });

  it('refuses a different model layer and names it', () => {
    expect(() => assertComparable(contract(), contract({ model: { modelId: 'gpt-4o' } }))).toThrow(
      /model/,
    );
  });

  it('refuses a different prompt layer and names it', () => {
    expect(() =>
      assertComparable(contract(), contract({ prompt: { systemDigest: 'other' } })),
    ).toThrow(/prompt/);
  });

  it('refuses a different data layer and names it', () => {
    expect(() => assertComparable(contract(), contract({ data: { caseCount: 1 } }))).toThrow(
      /data/,
    );
  });

  it('reports which layers diverged when more than one did', () => {
    expect(() =>
      assertComparable(contract(), contract({ model: { seed: 1 }, data: { corpus: 'other' } })),
    ).toThrow(/model.*data|data.*model/);
  });

  it('carries a caller label into the error so a reader knows which cell pair failed', () => {
    expect(() =>
      assertComparable(contract(), contract({ model: { seed: 1 } }), 'TT-RE3 baseline vs arm'),
    ).toThrow(/TT-RE3 baseline vs arm/);
  });
});

describe('deltaOf — the only number that may be reported across an ablation', () => {
  it('subtracts the baseline Acc@1 from the arm Acc@1', () => {
    expect(deltaOf(0.4, 0.49)).toBeCloseTo(0.09, 10);
  });

  it('is signed — a regression stays a regression', () => {
    expect(deltaOf(0.49, 0.4)).toBeCloseTo(-0.09, 10);
  });

  it('is zero for an unchanged arm', () => {
    expect(deltaOf(0.49, 0.49)).toBe(0);
  });

  it('rejects non-finite readings rather than reporting a NaN delta', () => {
    expect(() => deltaOf(Number.NaN, 0.5)).toThrow(/finite/i);
    expect(() => deltaOf(0.5, Number.POSITIVE_INFINITY)).toThrow(/finite/i);
  });
});

describe('isZeroToken', () => {
  it('is true when every mechanism is off (the default)', () => {
    expect(isZeroToken(contract())).toBe(true);
  });

  it('is false as soon as any one mechanism is on', () => {
    for (const flip of ['grounder', 'verifier', 'evidenceGate'] as const) {
      expect(isZeroToken(contract({ mechanisms: { [flip]: true } }))).toBe(false);
    }
  });
});

describe('DEEPSEEK_FROZEN_MODEL', () => {
  it('is a deterministic decode: temperature zero, fixed seed, provider-agnostic naming', () => {
    expect(DEEPSEEK_FROZEN_MODEL.temperature).toBe(0);
    expect(DEEPSEEK_FROZEN_MODEL.seed).toBe(0);
    expect(DEEPSEEK_FROZEN_MODEL.provider).toBe('deepseek');
    expect(DEEPSEEK_FROZEN_MODEL.modelId).toBe('deepseek-chat');
  });
});
