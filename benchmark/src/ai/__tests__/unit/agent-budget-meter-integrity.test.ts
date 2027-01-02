import { describe, expect, it } from 'vitest';

import { AgentBudget, DEEPSEEK_PRICE, roundCost, tokenCost } from '../../agent/budget.js';

// A provider-reported token count is untrusted input. The sibling defences in
// providers/semantic-alignment.ts (a previous revision) and chat-completions.ts clamp negative meters to
// zero and reject non-finite ones, and their comments state the same convention is used here in
// agent/budget.ts. The ledger arithmetic, however, never validated its token inputs: a negative
// report credited money back into the budget (unbounded paid calls) and a NaN report poisoned the
// integral ledger so every later gate compared false. These tests pin that contract at the source
// (`roundCost`/`tokenCost`) and at the ledger entrance (`AgentBudget.admits`/`record`).

describe('tokenCost meter integrity', () => {
  it('clamps a negative token report to zero rather than crediting a refund', () => {
    // A negative token count is a defective meter, not a refund. Without the clamp, -1000 tokens at
    // $0.27/M is -270 microUsd, which would reduce accumulated spend and release budget.
    expect(tokenCost(-1_000, 0.27)).toBe(0);
  });

  it('refuses a non-finite token report instead of writing NaN into the ledger', () => {
    // NaN × price is NaN; Math.round(NaN) is NaN; a NaN in the ledger makes every `>` gate false, so
    // the budget silently allows unbounded spend. Fail loud at the source.
    expect(() => tokenCost(Number.NaN, 0.27)).toThrow(/finite/i);
    expect(() => tokenCost(Number.POSITIVE_INFINITY, 0.27)).toThrow(/finite/i);
  });
});

describe('roundCost meter integrity', () => {
  it('clamps negative input/output token reports to zero', () => {
    const cost = roundCost({ input: -1_000, output: -400 }, DEEPSEEK_PRICE);
    expect(cost).toEqual({ tokens: 0, microUsd: 0 });
  });

  it('refuses a non-finite token count in either direction', () => {
    expect(() => roundCost({ input: Number.NaN, output: 0 }, DEEPSEEK_PRICE)).toThrow(/finite/i);
    expect(() => roundCost({ input: 0, output: Number.POSITIVE_INFINITY }, DEEPSEEK_PRICE)).toThrow(
      /finite/i,
    );
  });
});

describe('AgentBudget rejects a malformed cost at the ledger entrance', () => {
  const budget = (): AgentBudget =>
    new AgentBudget({ rounds: 10, tokens: 10_000, microUsd: 10_000 });

  it('does not let a negative cost reduce spend in admits()', () => {
    // Even if a caller bypasses roundCost, the ledger must not accept a cost that would credit money.
    expect(() => budget().admits({ tokens: -100, microUsd: -50 })).toThrow(/finite|negative/i);
  });

  it('does not let a negative cost refund spend in record()', () => {
    const b = budget();
    b.record({ tokens: 100, microUsd: 100 });
    expect(() => b.record({ tokens: -100, microUsd: -100 })).toThrow(/finite|negative/i);
    // The ledger is unchanged by the refusal — a rejected malformed cost must not half-apply.
    expect(b.spend).toEqual({ rounds: 1, tokens: 100, microUsd: 100 });
  });

  it('does not let a non-finite cost poison the ledger', () => {
    expect(() => budget().admits({ tokens: Number.NaN, microUsd: 0 })).toThrow(/finite/i);
    expect(() => budget().record({ tokens: 0, microUsd: Number.POSITIVE_INFINITY })).toThrow(
      /finite/i,
    );
  });
});
