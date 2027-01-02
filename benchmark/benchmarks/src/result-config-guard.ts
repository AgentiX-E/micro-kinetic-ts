/**
 * Result-config provenance guard for the FSE'26 forensic audit.
 *
 * ## Why this module exists (`docs-repository:the pre-registration record)
 *
 * A previous revision replayed the published FSE'26 benchmark and audited the recorded rows against the
 * fresh ones. The replay command written into the 573 pre-registration omitted
 * `--fault-free-profile`; the published benchmark surface always supplies one, so the fresh result
 * config differed from the recorded one in exactly two of 82 fields (`containmentExcursions` and
 * `faultFreeProfileDigest`). Because the audit did not compare the two result configs, it reported a
 * verdict (D3) on an instrument that was never the same instrument. The mismatch was found from the
 * config diff afterwards and the matched replay reproduced the recorded file byte-for-byte.
 *
 * The guard closes that hole structurally: the audit runner reads both result configs, compares
 * every key of their union, and refuses to audit — before any arithmetic — when a single field
 * differs, naming the fields and both values. A missing or non-object `config` is refused too,
 * because an absent config is not an identical one.
 *
 * @module benchmarks/result-config-guard
 */

import { readFileSync } from 'node:fs';

/** One field whose recorded and fresh values are not deeply equal. */
export interface ConfigDifference {
  readonly field: string;
  readonly recorded: unknown;
  readonly fresh: unknown;
}

/** The outcome of comparing two result configs over the union of their keys. */
export interface ConfigProvenance {
  /** Number of keys in the union of both config objects. */
  readonly comparedFields: number;
  /** True when every key of the union is deeply equal. */
  readonly match: boolean;
  /** Differing keys, sorted by field name. */
  readonly differing: readonly ConfigDifference[];
}

/** Deep equality for config values: arrays element-wise, plain objects recursively, else `Object.is`. */
function configValuesEqual(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!configValuesEqual(left[i], right[i])) return false;
    }
    return true;
  }
  if (isPlainRecord(left) || isPlainRecord(right)) {
    if (!isPlainRecord(left) || !isPlainRecord(right)) return false;
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
      if (!configValuesEqual(left[key], right[key])) return false;
    }
    return true;
  }
  return Object.is(left, right);
}

/** Whether a value is a non-null, non-array object. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Render a config value for the refusal message: JSON, with `undefined` spelled out. */
function renderValue(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}

/**
 * Compare the result configurations of the recorded run and the fresh replay.
 *
 * @param recorded - The recorded results file's `config` object.
 * @param fresh - The fresh results file's `config` object.
 * @returns Every union key counted, the key names sorted, and the differing fields with both values.
 */
export function compareResultConfigs(
  recorded: Readonly<Record<string, unknown>>,
  fresh: Readonly<Record<string, unknown>>,
): ConfigProvenance {
  const fields = [...new Set([...Object.keys(recorded), ...Object.keys(fresh)])].sort();
  const differing: ConfigDifference[] = [];
  for (const field of fields) {
    const left = recorded[field];
    const right = fresh[field];
    if (!configValuesEqual(left, right)) differing.push({ field, recorded: left, fresh: right });
  }
  return { comparedFields: fields.length, match: differing.length === 0, differing };
}

/**
 * Assert that both result configs are identical, throwing on the first mismatch set.
 *
 * @param recorded - The recorded results file's `config` object.
 * @param fresh - The fresh results file's `config` object.
 * @returns The provenance on a match.
 * @throws Error naming every differing field with both values when any field differs.
 */
export function assertResultConfigsMatch(
  recorded: Readonly<Record<string, unknown>>,
  fresh: Readonly<Record<string, unknown>>,
): ConfigProvenance {
  const provenance = compareResultConfigs(recorded, fresh);
  if (provenance.match) return provenance;
  const parts = provenance.differing.map(
    (one) => `${one.field} recorded=${renderValue(one.recorded)} fresh=${renderValue(one.fresh)}`,
  );
  throw new Error(`Result-config provenance mismatch: ${parts.join('; ')}`);
}

/**
 * Read the `config` object of a results JSON file, refusing a missing or non-object config.
 *
 * @param path - Path of a results file written by the FSE'26 runner.
 * @returns The file's `config` object.
 * @throws Error when the parsed file has no plain-object `config`.
 */
export function readResultConfig(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed['config'])) {
    throw new Error(`results file ${path} lacks a config object`);
  }
  return parsed['config'];
}
