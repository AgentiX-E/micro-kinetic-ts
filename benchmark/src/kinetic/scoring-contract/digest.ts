/**
 * Canonical JSON and SHA-256 digests for the scoring contract.
 *
 * Deterministic evidence is only useful if two runs that measured the same thing produce the same bytes.
 * `JSON.stringify` preserves insertion order, so an object built in a different order hashes differently even
 * when it is equal; this canonicaliser sorts object keys, keeps array order, omits `undefined` properties (as
 * JSON does), and leaves numbers to JavaScript's shortest-round-trip formatting — the one rule both Node and
 * the ECMAScript spec share.
 *
 * @module scoring-contract/digest
 */

import { createHash } from 'node:crypto';

/**
 * Serialise a JSON value with recursively sorted object keys.
 *
 * @param value - JSON-compatible value (plain objects, arrays, strings, finite numbers, booleans, null).
 * @returns The canonical JSON text.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const members = Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${members.join(',')}}`;
}

/**
 * Hex-encoded SHA-256 of a UTF-8 string.
 *
 * @param text - Text to hash.
 * @returns Lower-case 64-character hex digest.
 */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
