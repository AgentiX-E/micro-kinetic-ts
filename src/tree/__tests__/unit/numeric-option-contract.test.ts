/**
 * Numeric option contract — every number the engine is handed is finite.
 *
 * The constructor already range-checks the four fields whose domain was written down (`pruneEpsilon`,
 * `criticalLoadThreshold`, `defaultTopK`, `tauMs`) and `tauMs` is checked for finiteness explicitly. The rest
 * of the numeric surface — weights, decay factors, cycle cap — was copied into the options object as-is. A
 * `NaN` option is not an extreme setting: it is a configuration that poisons every score it touches and turns
 * "no anomaly" into "no result", so it belongs at the boundary as a typed validation error like every other
 * out-of-domain setting.
 *
 * @module __tests__/unit/numeric-option-contract
 */

import { describe, expect, it } from 'vitest';

import { KineticValidationError } from '../../../core/index.js';
import { TreePruner } from '../../pruning/pruner.js';

describe('TreePruner numeric options', () => {
  it.each([
    ['topoDiscount', Number.NaN],
    ['tauWeight', -Infinity],
    ['decayAlpha', Number.POSITIVE_INFINITY],
    ['maxCycles', Number.NaN],
  ] as const)('refuses a non-finite %s instead of letting it poison the scores', (field, value) => {
    let thrown: unknown;
    try {
      new TreePruner({ [field]: value });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(KineticValidationError);
    expect((thrown as KineticValidationError).errorCode).toBe('VALIDATION_ERROR');
    expect((thrown as KineticValidationError).message).toContain(field);
  });

  it('still accepts every shipped default untouched', () => {
    expect(() => new TreePruner({})).not.toThrow();
  });
});
