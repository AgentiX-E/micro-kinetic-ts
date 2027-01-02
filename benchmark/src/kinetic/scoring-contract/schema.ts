/**
 * Versioned schema of the deterministic scoring contract (`scoring-contract/v1`).
 *
 * The contract is data, not code: a JSON document carrying fixed graph + metric-window inputs and the
 * invariants and ranking each probe must reproduce. Validating it here means a malformed probe is refused by
 * name before the engine runs, instead of failing as a generic input error from inside a scoring call.
 *
 * The version string is the compatibility promise: a reader that does not know the version refuses the
 * document rather than guessing which fields it understood.
 *
 * @module scoring-contract/schema
 */

import { KineticError } from '../../core/index.js';

/** The one schema version this build can read. */
export const SCORING_CONTRACT_SCHEMA_VERSION = 'scoring-contract/v1';

/** Invariants a probe can require of its returned ranking. */
export type ScoringInvariant = 'finite' | 'unique' | 'non-increasing' | 'within-top-k';

/** The closed set of invariant names, in evaluation order. */
export const SCORING_INVARIANTS: readonly ScoringInvariant[] = [
  'finite',
  'unique',
  'non-increasing',
  'within-top-k',
];

/** One scenario preset a probe can request; the contract evaluates through `analyzeDetailed`. */
export type ScoringScenario = 'acute' | 'chronic' | 'alert-storm' | 'full';

/** The four scenario presets, as a runtime list for schema validation. */
export const SCORING_SCENARIOS: readonly ScoringScenario[] = [
  'acute',
  'chronic',
  'alert-storm',
  'full',
];

/** The input half of a probe: the documented JSON graph and metric documents. */
export interface ScoringProbeInput {
  readonly graph: unknown;
  readonly metrics: unknown;
}

/** What a probe asserts about the returned ranking. */
export interface ScoringProbeExpected {
  /** The exact service-id order the engine must return, best first. */
  readonly order: readonly string[];
  /** Scores pinned within the contract's tolerance, keyed by service id. */
  readonly scores?: Readonly<Record<string, number>>;
  /** Invariants that must hold for the probe to be accepted. */
  readonly invariants: readonly ScoringInvariant[];
}

/** One fixed scoring input with its expected ranking. */
export interface ScoringProbe {
  readonly id: string;
  readonly description: string;
  readonly scenario: ScoringScenario;
  readonly topK: number;
  readonly input: ScoringProbeInput;
  readonly expected: ScoringProbeExpected;
}

/** A parsed `scoring-contract/v1` document. */
export interface ScoringContract {
  readonly schemaVersion: typeof SCORING_CONTRACT_SCHEMA_VERSION;
  readonly tolerance: { readonly scoreAbs: number };
  readonly probes: readonly ScoringProbe[];
}

/**
 * Raised when a document is not a valid scoring contract.
 *
 * Typed so a gate can classify "the contract file is malformed" separately from "the engine failed the
 * contract"; the message names the field path that failed.
 */
export class ScoringContractError extends KineticError {
  constructor(message: string) {
    super(`scoring contract: ${message}`, 'SCORING_CONTRACT_ERROR');
    this.name = 'ScoringContractError';
  }
}

/** Whether `value` is a plain object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Refuse a malformed value at a named path. */
function fail(path: string, expected: string): never {
  throw new ScoringContractError(`${path} must be ${expected}`);
}

/** Require a plain object at `path`. */
function recordAt(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail(path, 'an object');
  return value;
}

/** Require a non-empty string at `path`. */
function stringAt(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(path, 'a non-empty string');
  return value;
}

/** Validate one invariant name. */
function invariantAt(value: unknown, path: string): ScoringInvariant {
  if (!SCORING_INVARIANTS.includes(value as ScoringInvariant)) {
    fail(path, `one of ${SCORING_INVARIANTS.join(', ')}`);
  }
  return value as ScoringInvariant;
}

/** Validate one scenario preset. */
function scenarioAt(value: unknown, path: string): ScoringScenario {
  if (!SCORING_SCENARIOS.includes(value as ScoringScenario)) {
    fail(path, `one of ${SCORING_SCENARIOS.join(', ')}`);
  }
  return value as ScoringScenario;
}

/** Validate one probe. */
function probeAt(raw: unknown, index: number, seenIds: Set<string>): ScoringProbe {
  const where = `probes[${index}]`;
  const probe = recordAt(raw, where);
  const id = stringAt(probe['id'], `${where}.id`);
  if (seenIds.has(id)) fail(`${where}.id`, `unique (duplicate '${id}')`);
  seenIds.add(id);
  const topK = probe['topK'];
  if (typeof topK !== 'number' || !Number.isInteger(topK) || topK <= 0) {
    fail(`${where}.topK`, 'a positive integer');
  }
  const input = recordAt(probe['input'], `${where}.input`);
  if (!('graph' in input) || !('metrics' in input)) {
    fail(`${where}.input`, 'an object with graph and metrics');
  }
  const expected = recordAt(probe['expected'], `${where}.expected`);
  if (!Array.isArray(expected['order'])) fail(`${where}.expected.order`, 'an array of service ids');
  const order = (expected['order'] as unknown[]).map((serviceId, position) =>
    stringAt(serviceId, `${where}.expected.order[${position}]`),
  );
  let scores: Record<string, number> | undefined;
  if (expected['scores'] !== undefined) {
    const rawScores = recordAt(expected['scores'], `${where}.expected.scores`);
    scores = {};
    for (const [serviceId, score] of Object.entries(rawScores)) {
      if (typeof score !== 'number' || !Number.isFinite(score)) {
        fail(`${where}.expected.scores.${serviceId}`, 'a finite number');
      }
      scores[serviceId] = score;
    }
  }
  const rawInvariants = expected['invariants'] ?? [...SCORING_INVARIANTS];
  if (!Array.isArray(rawInvariants) || rawInvariants.length === 0) {
    fail(`${where}.expected.invariants`, 'a non-empty array');
  }
  const invariants = (rawInvariants as unknown[]).map((name, position) =>
    invariantAt(name, `${where}.expected.invariants[${position}]`),
  );
  return {
    id,
    description: stringAt(probe['description'], `${where}.description`),
    scenario: scenarioAt(probe['scenario'] ?? 'acute', `${where}.scenario`),
    topK,
    input: { graph: input['graph'], metrics: input['metrics'] },
    expected: { order, ...(scores === undefined ? {} : { scores }), invariants },
  };
}

/**
 * Parse and validate a `scoring-contract/v1` document.
 *
 * @param value - Parsed JSON value.
 * @returns The validated contract with every default applied.
 * @throws {ScoringContractError} Naming the first path that is not valid.
 */
export function parseScoringContract(value: unknown): ScoringContract {
  const document = recordAt(value, 'document');
  if (document['schemaVersion'] !== SCORING_CONTRACT_SCHEMA_VERSION) {
    fail(
      'schemaVersion',
      `'${SCORING_CONTRACT_SCHEMA_VERSION}', received ${JSON.stringify(document['schemaVersion'])}`,
    );
  }
  const toleranceRaw = recordAt(document['tolerance'], 'tolerance');
  const scoreAbs = toleranceRaw['scoreAbs'];
  if (typeof scoreAbs !== 'number' || !Number.isFinite(scoreAbs) || scoreAbs < 0) {
    fail('tolerance.scoreAbs', 'a finite non-negative number');
  }
  if (!Array.isArray(document['probes']) || document['probes'].length === 0) {
    fail('probes', 'a non-empty array');
  }
  const seenIds = new Set<string>();
  const probes = document['probes'].map((probe, index) => probeAt(probe, index, seenIds));
  return {
    schemaVersion: SCORING_CONTRACT_SCHEMA_VERSION,
    tolerance: { scoreAbs },
    probes,
  };
}
