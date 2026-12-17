/**
 * Pure reporting core for the frozen-backbone ablation CLI.
 *
 * The CLI (`run-deepseek-frozen.ts`) gathers two kinds of input: facts computed offline from deterministic
 * artifacts (the zero-token engine baseline), and facts that require a live model (the agentic arms). With no
 * credential injected, the second kind is NOT MEASURED — and this module makes that state explicit rather than
 * letting an empty column read as a zero. Every arm in the report is either `measured` with a number and a
 * fingerprint, or `gated` with the exact environment variable that would unlock it.
 *
 * Kept separate from the CLI so the honesty rules are unit-tested without running the runner or needing a key.
 *
 * @module benchmarks/src/frozen-report
 */

import type { FreezeContract } from '../../src/ai/agent/freeze.js';
import { fingerprintOf } from '../../src/ai/agent/freeze.js';

/** Why an arm was not measured. Each value names an action a reader can take. */
export type GateReason =
  | 'zero-token' // deterministic engine: no model needed, always measurable offline
  | 'credential' // needs a live LLM; the named env var is not set
  | 'unavailable'; // needs an artifact that is not present in this checkout

/** One row of the frozen ablation table. */
export interface FrozenArm {
  readonly label: string;
  /** Which mechanisms this arm turns on, in the contract's terms. */
  readonly mechanisms: Readonly<Record<'grounder' | 'verifier' | 'evidenceGate', boolean>>;
  readonly status: 'measured' | 'gated' | 'not-measured';
  readonly gateReason: GateReason;
  /** Env var to set for a gated arm; absent otherwise. */
  readonly requiresEnv?: string;
  /** Fingerprint of the full contract (backbone + mechanisms) for a measured arm. */
  readonly fingerprint?: string;
  /** Acc@1 for a measured arm. Never present for a gated arm. */
  readonly accAt1?: number;
  /** Cases scored. Never present for a gated arm. */
  readonly cases?: number;
}

/** The complete report, assembled without IO. */
export interface FrozenReport {
  readonly contractName: string;
  readonly backboneKey: string;
  readonly zeroTokenAccAt1: number;
  readonly zeroTokenCases: number;
  readonly arms: readonly FrozenArm[];
  /** The single number that may be quoted across arms: arm Acc@1 minus the zero-token baseline. */
  readonly deltas: Readonly<Record<string, number>>;
  /** True when at least one model-dependent arm is gated (no credential). */
  readonly hasGatedArms: boolean;
}

/** Inputs the CLI passes in after reading files and the environment. */
export interface ReportInputs {
  readonly contract: FreezeContract;
  /** Deterministic engine baseline, computed offline from the fingerprint/verdict artifacts. */
  readonly zeroToken: { readonly accAt1: number; readonly cases: number };
  /** True when DEEPSEEK_API_KEY is present in the environment. */
  readonly deepSeekKeySet: boolean;
  /** True when the fingerprint + per-case verdict artifacts were found and paired. */
  readonly artifactsAvailable: boolean;
}

/** The three agentic arms the frozen protocol measures against the zero-token baseline. */
const AGENTIC_ARMS: ReadonlyArray<{
  readonly label: string;
  readonly mechanisms: FrozenArm['mechanisms'];
}> = [
  { label: 'grounder-only', mechanisms: { grounder: true, verifier: false, evidenceGate: false } },
  { label: 'verifier-only', mechanisms: { grounder: false, verifier: true, evidenceGate: false } },
  { label: 'full-stack', mechanisms: { grounder: true, verifier: true, evidenceGate: true } },
];

/**
 * Build a report in which a gated arm carries NO number.
 *
 * A gated arm is recorded with `status: 'gated'`, `gateReason: 'credential'` and the env var to set — but with
 * `accAt1`, `cases` and `fingerprint` all absent. An empty cell must mean "not measured", never "zero"; a reader
 * comparing columns cannot mistake a missing credential for a failed method.
 */
export function buildFrozenReport(inputs: ReportInputs): FrozenReport {
  const { contract, zeroToken, deepSeekKeySet, artifactsAvailable } = inputs;

  const baseline: FrozenArm = {
    label: 'zero-token-engine',
    mechanisms: { grounder: false, verifier: false, evidenceGate: false },
    status: artifactsAvailable ? 'measured' : 'gated',
    gateReason: artifactsAvailable ? 'zero-token' : 'unavailable',
    ...(artifactsAvailable
      ? {
          fingerprint: fingerprintOf(contract),
          accAt1: zeroToken.accAt1,
          cases: zeroToken.cases,
        }
      : { requiresEnv: undefined }),
  };

  const arms: FrozenArm[] = [baseline];
  for (const arm of AGENTIC_ARMS) {
    const ready = deepSeekKeySet && artifactsAvailable;
    arms.push({
      label: arm.label,
      mechanisms: arm.mechanisms,
      status: ready ? 'not-measured' : 'gated',
      gateReason: ready ? 'credential' : deepSeekKeySet ? 'unavailable' : 'credential',
      // A live arm is NEVER reported as measured from this offline runner, even with a key present: the key alone
      // does not run the model. Measured numbers come from the dedicated live runner and are joined in separately.
      ...(deepSeekKeySet ? {} : { requiresEnv: 'DEEPSEEK_API_KEY' }),
    });
  }

  const deltas: Record<string, number> = {};
  for (const arm of arms) {
    if (arm.status === 'measured' && arm.accAt1 !== undefined) {
      deltas[arm.label] = arm.accAt1 - zeroToken.accAt1;
    }
  }

  return {
    contractName: contract.name,
    backboneKey: fingerprintOf(contract),
    zeroTokenAccAt1: zeroToken.accAt1,
    zeroTokenCases: zeroToken.cases,
    arms,
    deltas,
    hasGatedArms: arms.some((arm) => arm.status === 'gated'),
  };
}

/** Render the report as a plain-text table suitable for stdout and for an artifact file. */
export function formatFrozenReport(report: FrozenReport): string {
  const lines: string[] = [];
  lines.push('Micro-Kinetic — frozen-backbone ablation');
  lines.push('═'.repeat(78));
  lines.push(`Contract:     ${report.contractName}`);
  lines.push(`Fingerprint:  ${report.backboneKey}`);
  lines.push(
    `Zero-token:   ${(report.zeroTokenAccAt1 * 100).toFixed(2)}% Acc@1 over ${report.zeroTokenCases} cases (deterministic engine)`,
  );
  lines.push('');
  lines.push('Arm                 grounder  verifier  evGate  status        Acc@1');
  lines.push('─'.repeat(78));
  for (const arm of report.arms) {
    const yes = (v: boolean): string => (v ? 'on' : 'off');
    const status = arm.status;
    const acc =
      arm.status === 'measured' && arm.accAt1 !== undefined
        ? `${(arm.accAt1 * 100).toFixed(2)}%`
        : arm.status === 'gated'
          ? `gated(${arm.gateReason}${arm.requiresEnv ? ':' + arm.requiresEnv : ''})`
          : 'not-measured(live runner only)';
    lines.push(
      `${arm.label.padEnd(20)}${yes(arm.mechanisms.grounder).padEnd(10)}${yes(arm.mechanisms.verifier).padEnd(10)}${yes(arm.mechanisms.evidenceGate).padEnd(8)}${status.padEnd(14)}${acc}`,
    );
  }
  lines.push('');
  if (report.hasGatedArms) {
    lines.push(
      'NOTE: absolute Acc@1 from a different backbone is NOT comparable with these numbers.',
    );
    lines.push(
      '      Export DEEPSEEK_API_KEY and use the live runner to measure the model-dependent arms.',
    );
    lines.push(
      '      Only within-backbone deltas (not absolute scores) may be quoted across arms.',
    );
  }
  return lines.join('\n');
}
