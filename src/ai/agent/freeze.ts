/**
 * The frozen backbone contract for a reproducible, model-agnostic RCA evaluation.
 *
 * The published "Sonnet 90%" is a BACKBONE label, not a mechanism: the DiagGuard two-stage wrapper (grounding
 * before localization, verification after) is answer-agnostic and was re-verified by its authors on a held-out
 * setting with a different LLM, benchmark and topology. What transfers is the mechanism; what does not transfer is
 * the absolute accuracy of one paid backbone. This module makes that distinction executable.
 *
 * Three layers are frozen so a run can be replayed byte for byte:
 *   1. model identity + decoding parameters (temperature, top-p, seed, max tokens);
 *   2. prompt protocol versions + prompt digests;
 *   3. the data window (corpus, query window, case count, label version).
 *
 * Mechanism switches are deliberately NOT part of the backbone key: an ablation holds the backbone fixed and
 * varies only those switches. `fingerprintOf` covers everything; `backboneKeyOf` covers only the three layers.
 *
 * The honesty boundary is {@link assertComparable}: two arms whose backbone keys differ are refused, because an
 * absolute Acc@1 from backbone A and one from backbone B describe different experiments. The only number that may
 * be reported across arms is {@link deltaOf}, measured inside ONE frozen backbone.
 *
 * Zero IO, no clock, no randomness: every function here is a pure function of its arguments, so the whole
 * contract can be recorded in an artifact and checked offline.
 *
 * @module ai/agent/freeze
 */

/** Model-layer identity and decoding parameters that affect reproducibility. */
export interface ModelLock {
  /** Provider name (e.g. `deepseek`, `openai`). Provider-agnostic: no SDK is bound here. */
  readonly provider: string;
  /** Model identifier we ASKED FOR (e.g. `deepseek-chat`). */
  readonly modelId: string;
  /**
   * Identity the endpoint actually SERVED, when it reports one. Some providers answer a request for
   * `deepseek-chat` with `model: "deepseek-flash"`; the served identity, not the requested one, defines the
   * backbone. Absent means the endpoint did not report a different name.
   */
  readonly servedModelId?: string;
  readonly temperature: number;
  readonly topP: number;
  readonly seed: number;
  readonly maxTokens: number;
}

/** Prompt-layer versions and digests. */
export interface PromptLock {
  readonly eliminatorProtocol: number;
  readonly synthesisRepairProtocol: number;
  /** Digest of the system prompt template (use `digestOf` from eliminator). */
  readonly systemDigest: string;
  /** Digest of the user prompt template. */
  readonly userDigest: string;
}

/** Data-layer definition of the evaluated slice. */
export interface DataLock {
  readonly corpus: string;
  readonly queryStartMs: number;
  readonly queryEndMs: number;
  readonly caseCount: number;
  readonly labelVersion: string;
}

/** The three ablative mechanisms. The ONLY fields an ablation may vary. */
export interface MechanismFlags {
  readonly grounder: boolean;
  readonly verifier: boolean;
  readonly evidenceGate: boolean;
}

/** A complete frozen contract: three backbone layers plus mechanism switches. */
export interface FreezeContract {
  /** Human-facing run label. Never hashed — a label is not part of the experiment. */
  readonly name: string;
  readonly model: ModelLock;
  readonly prompt: PromptLock;
  readonly data: DataLock;
  readonly mechanisms: MechanismFlags;
}

/**
 * Deterministic DeepSeek decoding: temperature zero, fixed seed. Provider-agnostic by name — the transport is
 * injected elsewhere; this is only the identity the runner records and asserts against.
 */
export const DEEPSEEK_FROZEN_MODEL: ModelLock = {
  provider: 'deepseek',
  modelId: 'deepseek-chat',
  temperature: 0,
  topP: 1,
  seed: 0,
  maxTokens: 1024,
};

/** All mechanisms off — the zero-token baseline every ablation is measured against. */
export const MECHANISMS_OFF: MechanismFlags = {
  grounder: false,
  verifier: false,
  evidenceGate: false,
};

/** The model identity actually used to key a backbone: the served name when present, else the requested one. */
function identityOf(model: ModelLock): string {
  return model.servedModelId ?? model.modelId;
}

/**
 * Validate every numeric field before it can be hashed or scored.
 *
 * A frozen contract with a NaN seed or an inverted query window is not a contract — it is a run that will produce
 * a fingerprint nobody can reproduce and an accuracy nobody can interpret. Refuse it here rather than in a report.
 */
export function assertValidContract(contract: FreezeContract): void {
  const numeric: ReadonlyArray<readonly [string, number]> = [
    ['temperature', contract.model.temperature],
    ['topP', contract.model.topP],
    ['seed', contract.model.seed],
    ['maxTokens', contract.model.maxTokens],
    ['queryStartMs', contract.data.queryStartMs],
    ['queryEndMs', contract.data.queryEndMs],
    ['caseCount', contract.data.caseCount],
  ];
  for (const [field, value] of numeric) {
    if (!Number.isFinite(value)) {
      throw new Error(`freeze: ${field} must be finite, got ${String(value)}`);
    }
  }
  if (contract.data.queryStartMs >= contract.data.queryEndMs) {
    throw new Error('freeze: query window must be non-empty (queryStartMs < queryEndMs)');
  }
  if (!Number.isInteger(contract.data.caseCount) || contract.data.caseCount < 0) {
    throw new Error(
      `freeze: caseCount must be a non-negative integer, got ${contract.data.caseCount}`,
    );
  }
}

/** Canonical backbone parts, built in fixed key order so insertion order of the input never affects the hash. */
function partsOf(contract: FreezeContract): {
  readonly model: object;
  readonly prompt: object;
  readonly data: object;
} {
  return {
    model: {
      provider: contract.model.provider,
      identity: identityOf(contract.model),
      temperature: contract.model.temperature,
      topP: contract.model.topP,
      seed: contract.model.seed,
      maxTokens: contract.model.maxTokens,
    },
    prompt: {
      eliminatorProtocol: contract.prompt.eliminatorProtocol,
      synthesisRepairProtocol: contract.prompt.synthesisRepairProtocol,
      systemDigest: contract.prompt.systemDigest,
      userDigest: contract.prompt.userDigest,
    },
    data: {
      corpus: contract.data.corpus,
      queryStartMs: contract.data.queryStartMs,
      queryEndMs: contract.data.queryEndMs,
      caseCount: contract.data.caseCount,
      labelVersion: contract.data.labelVersion,
    },
  };
}

/** FNV-1a over a canonical JSON string, doubled for a wide-enough fingerprint. */
function hash(text: string): string {
  let first = 0x811c9dc5;
  let second = 0x01000193;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return first.toString(16).padStart(8, '0') + second.toString(16).padStart(8, '0');
}

/**
 * Key of the three frozen layers. Two contracts with the same backbone key describe the same experiment and may
 * be compared; their mechanism switches are irrelevant to this key.
 */
export function backboneKeyOf(contract: FreezeContract): string {
  assertValidContract(contract);
  return hash(JSON.stringify(partsOf(contract)));
}

/** Full fingerprint including mechanism switches. Use this to identify a single arm of an ablation. */
export function fingerprintOf(contract: FreezeContract): string {
  assertValidContract(contract);
  const parts = partsOf(contract);
  return hash(
    JSON.stringify({
      ...parts,
      mechanisms: {
        grounder: contract.mechanisms.grounder,
        verifier: contract.mechanisms.verifier,
        evidenceGate: contract.mechanisms.evidenceGate,
      },
    }),
  );
}

/**
 * Refuse to compare two arms whose backbones differ.
 *
 * This is the executable form of the honesty boundary: an absolute Acc@1 from backbone A and one from backbone B
 * answer different questions, so no reader may place them in one column. Callers report {@link deltaOf} instead.
 *
 * @param baseline - The reference arm (mechanisms off).
 * @param arm - The arm under test.
 * @param label - Optional caller label carried into the error so a reader knows which cell pair failed.
 * @throws when any of the three layers differ, naming each divergent layer.
 */
export function assertComparable(
  baseline: FreezeContract,
  arm: FreezeContract,
  label?: string,
): void {
  const a = partsOf(baseline);
  const b = partsOf(arm);
  const divergent: string[] = [];
  if (JSON.stringify(a.model) !== JSON.stringify(b.model)) divergent.push('model');
  if (JSON.stringify(a.prompt) !== JSON.stringify(b.prompt)) divergent.push('prompt');
  if (JSON.stringify(a.data) !== JSON.stringify(b.data)) divergent.push('data');
  if (divergent.length > 0) {
    const where = label === undefined ? '' : ` (${label})`;
    throw new Error(
      `freeze: cannot compare arms${where}: divergent backbone layers: ${divergent.join(', ')}. ` +
        'Absolute scores from different backbones are not comparable; report a delta within one frozen backbone.',
    );
  }
}

/**
 * The only number that may be reported across arms of an ablation: the arm's Acc@1 minus the baseline's, both
 * measured inside one frozen backbone (guaranteed by {@link assertComparable} at the runner boundary).
 */
export function deltaOf(baselineAccAt1: number, armAccAt1: number): number {
  if (!Number.isFinite(baselineAccAt1) || !Number.isFinite(armAccAt1)) {
    throw new Error('freeze: delta requires finite accuracies');
  }
  return armAccAt1 - baselineAccAt1;
}

/** True when all three mechanisms are off — the zero-token contract. */
export function isZeroToken(contract: FreezeContract): boolean {
  const m = contract.mechanisms;
  return !m.grounder && !m.verifier && !m.evidenceGate;
}
