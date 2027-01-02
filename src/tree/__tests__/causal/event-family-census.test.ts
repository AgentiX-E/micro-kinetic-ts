/**
 * Every ERROR family a producer writes is DECLARED as an event channel.
 *
 * The idle guard measures an event channel over the window its evidence is claimed in, and a level channel over
 * the whole recording. Which side of that rule a channel falls on is a property of its MEANING, answered by
 * {@link EVENT_METRIC_LABELS} — an exact list of literal labels on the documented rule "a channel is not in the
 * family until somebody says it is".
 *
 * The list was written against the RCAEval converter, whose error family is `error`. The FSE'26 converter
 * derives the same quantity from the same spans and calls it `http.response.error_rate`, and it was never
 * declared — so on that corpus the guard kept the whole-recording denominator, whose pre-injection half is quiet
 * by construction, and refused the truth's OWN error channel on 1344 of 1347 judgeable datapacks. It was refused
 * on a channel that steps `0.00 → 16.7` while every decoy reads `0.00`.
 *
 * Both spellings are now declared. The earlier refusal (`1073 → 1082` with eight fault types moving, four down)
 * was re-measured on the current engine: admission alone reads Top@1 `1192 → 1202` (14 gained, 4 lost), and with
 * the FSE'26 spelling kept out of the topological-deduction channel scope (it is not a response channel for that
 * operator — see `isResponseChannel`) it reads **`1192 → 1207`, 15 gained and 0 lost, with no fault type down**.
 * The acceptance test this file's prior version pre-registered — `Top@1 >= 1082` with no fault type down — is
 * met. `micro-kinetic-ts-docs/duty-cycle-window.md` §5 and `micro-kinetic-ts-docs/topo-discount-scope.md` §9 carry the arms.
 *
 * A list of names cannot be checked against the producers that write names, so this file is that check: every
 * error-named family a producer emits is accounted for, and no level family may be declared an event channel.
 *
 * @module __tests__/causal/event-family-census
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  EVENT_METRIC_LABELS,
  isEventMetric,
  isResponseChannel,
} from '../../causal/topology-fault-graph.js';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../');
const FSE26_CONVERTER = resolve(repoRoot, 'scripts/fse26_convert.py');

/**
 * The error-named families a producer writes and the event family deliberately does NOT hold.
 *
 * Each entry is a decision with its number, not an oversight: the corpus reading that refused it, the fault
 * types that moved against it, and the acceptance test that would move it into the family. The next session
 * reads a falsifier rather than a preference.
 */
const REFUSED_EVENT_FAMILIES: Readonly<Record<string, string>> = {};

/**
 * Every metric family the FSE'26 converter writes, as the literals it writes them as.
 *
 * The JSON it emits carries each family name in a `"metric": "<name>"` pair, so the producer's own vocabulary
 * is readable without importing it — and reading it as TEXT is the point: the converter is Python, the list is
 * TypeScript, and nothing else in the build compares the two.
 */
function fse26Families(): string[] {
  const source = readFileSync(FSE26_CONVERTER, 'utf8');
  const names = new Set<string>();
  for (const m of source.matchAll(/"metric":\s*"([^"]+)"/g)) names.add(m[1]!);
  return [...names].sort();
}

describe("the FSE'26 converter's families", () => {
  it('are found by this census at all, so a green run means something', () => {
    // A census whose extractor silently stops matching is a census that passes. The converter writes one
    // family per derived channel plus the platform's own pass-through, so the floor is low and the failure is
    // loud rather than a quiet zero.
    const families = fse26Families();
    expect(families.length).toBeGreaterThanOrEqual(3);
    expect(families).toContain('http.response.error_rate');
    expect(families).toContain('http.server.request.duration');
  });

  it('leaves no ERROR family unaccounted for — declared, or refused with a reason and a number', () => {
    const families = fse26Families();
    const unaccounted = families.filter(
      (f) => /error/i.test(f) && !isEventMetric(f) && !(f in REFUSED_EVENT_FAMILIES),
    );
    expect(unaccounted).toEqual([]);
  });

  it("declares the FSE'26 spelling alongside RCAEval's, because both name the same quantity", () => {
    expect(isEventMetric('http.response.error_rate')).toBe(true);
    expect(isEventMetric('http.response.error_rate'.toUpperCase())).toBe(true);
  });

  it('declares no LEVEL family as an event channel, because then its window would move', () => {
    const levelDeclared = fse26Families().filter(
      (f) => /duration|latency|_total$|_bytes$|_rss$|_usage$/.test(f) && isEventMetric(f),
    );
    expect(levelDeclared).toEqual([]);
  });
});

describe('the refusal record', () => {
  it('holds no family the producers have stopped writing, so an exemption cannot outlive its family', () => {
    // The mirror image of a census that passes vacuously: an exemption for a family nobody emits is a sentence
    // about a corpus that no longer exists, and it would go on excusing nothing forever.
    const emitted = new Set(fse26Families());
    const orphans = Object.keys(REFUSED_EVENT_FAMILIES).filter((f) => !emitted.has(f));
    expect(orphans).toEqual([]);
  });

  it('never overlaps the declared family, because a channel cannot be both', () => {
    const both = Object.keys(REFUSED_EVENT_FAMILIES).filter((f) => isEventMetric(f));
    expect(both).toEqual([]);
  });

  it('carries a falsifier in every entry, not just a preference', () => {
    // Each refusal above was bought with a corpus measurement. A reason without a number and without the test
    // that would overturn it is how a decision becomes a habit.
    for (const [family, reason] of Object.entries(REFUSED_EVENT_FAMILIES)) {
      expect(reason, family).toMatch(/Top@1 >= \d+/);
      expect(reason, family).toMatch(/[−+]\d/);
      expect(reason.length, family).toBeGreaterThan(120);
    }
  });
});

describe('the event family itself', () => {
  it('is matched case-insensitively, so a producer that shouts is still understood', () => {
    expect(isEventMetric('ERROR')).toBe(true);
    expect(isEventMetric('Error')).toBe(true);
  });

  it('does not admit a name it merely CONTAINS, because the list is exact', () => {
    // `http.server.request.duration` is a level; `errors_total` is a counter of the same events but not the
    // rate the guard was written for. Admitting by substring would move the window of every one of them.
    expect(isEventMetric('http.server.request.duration')).toBe(false);
    expect(isEventMetric('errors_total')).toBe(false);
  });

  it('carries the RCAEval spelling, which is the one the repair was written for', () => {
    expect(isEventMetric('error')).toBe(true);
    expect(EVENT_METRIC_LABELS).toEqual(['error', 'http.response.error_rate']);
  });
});

describe('the admitted FSE26 spelling is NOT silently enrolled into the topological deduction', () => {
  it('keeps `http.response.error_rate` outside the response-channel predicate the deduction charges on', () => {
    // Measured on 1422 cases: with the spelling both in the event family and in `isResponseChannel`, the
    // topological deduction charges four truth services whose dominant channel is the error rate, three fault
    // types go down and the corpus reads 1202 (14 gained, 4 lost). Keeping it out of the deduction's channel
    // scope reads 1207 with no fault type down. See micro-kinetic-ts-docs/topo-discount-scope.md §9.6.
    expect(isResponseChannel('http.response.error_rate')).toBe(false);
  });
});
