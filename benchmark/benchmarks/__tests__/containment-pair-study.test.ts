/**
 * Tests for the pair census's reader.
 *
 * The properties that decide whether the four census files can be read as a measurement: a decision the engine
 * cannot emit is refused with the file and line that carried it; a case that recorded no pairs keeps its REASON
 * apart from the case that recorded pairs; the callee's own-channel number keeps its three states through the
 * tally, because the whole reading of a silent screen turns on which of them the corpus produced; and the two arms
 * that walk different paths are compared case by case rather than by total.
 *
 * @module benchmarks/__tests__/containment-pair-study
 */

import { describe, expect, it } from 'vitest';

import {
  formatPairCensus,
  pairCensusOf,
  pairDivergence,
  parsePairDump,
} from '../src/containment-pair-study.js';

/** One case's JSON line, with the fields the census writes. */
function line(
  datapack: string,
  pairs: readonly Record<string, unknown>[],
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({ datapack, scale: 'band', screen: 'off', pairs, ...extra });
}

/** One pair row, as `containment-pairs.ts` serialises it. */
function pair(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    upper: 'a',
    lower: 'b',
    decision: 'inverted',
    upperExcursion: 0,
    lowerExcursion: 2,
    ...overrides,
  };
}

describe('parsePairDump', () => {
  it('reads one case per line, keeping the callee own-channel number three-state', () => {
    const cases = parsePairDump(
      [
        line('case-1', [pair({ lowerOwn: 0 })]),
        line('case-2', [pair({ lowerOwn: 1.5, upperOwn: 0.7 })]),
        line('case-3', [pair()]),
      ].join('\n'),
      'x.ndjson',
    );
    expect(cases.map((one) => one.datapack)).toEqual(['case-1', 'case-2', 'case-3']);
    expect(cases[0]!.pairs[0]!.lowerOwn).toBe(0);
    expect(cases[1]!.pairs[0]!.lowerOwn).toBe(1.5);
    // Absent must stay ABSENT and not become `0`: the two are the two readings of a silent arm.
    expect(Object.hasOwn(cases[2]!.pairs[0]!, 'lowerOwn')).toBe(false);
    // The upper side travels too, because a pair whose caller also moved is a different reading of the inversion.
    expect(cases[1]!.pairs[0]!.upperOwn).toBe(0.7);
  });

  it('refuses a decision the engine cannot emit, naming the file and the line', () => {
    // A reader that accepted any string would tally a typo as its own decision and print a table of it.
    expect(() =>
      parsePairDump(line('case-1', [pair({ decision: 'refused' })]), 'srcband-pairs.jsonl'),
    ).toThrow(/srcband-pairs\.jsonl:1.*refused/s);
  });

  it('refuses a row with no case to join on, rather than filing it under undefined', () => {
    expect(() => parsePairDump(JSON.stringify({ pairs: [] }), 'x.ndjson')).toThrow(
      /x\.ndjson:1.*datapack/,
    );
  });

  it('reads an empty file as no cases, which is what an arm that wrote nothing did', () => {
    // Not an error: the dump truncates on construction, so an empty artifact is a run that recorded nothing. A
    // reader that threw here would make the census refuse to report the very silence it exists to measure.
    expect(parsePairDump('', 'x.ndjson')).toEqual([]);
  });

  it('refuses a line that is not JSON, and one that is not an object', () => {
    expect(() => parsePairDump('{"datapack":', 'x.ndjson')).toThrow(/x\.ndjson:1 is not JSON/);
    // A bare number is JSON and is not an object; `[]` is an object, so it is refused one check later, for the case
    // name it cannot supply.
    expect(() => parsePairDump('3', 'x.ndjson')).toThrow(/x\.ndjson:1 is not an object/);
    expect(() => parsePairDump('[]', 'x.ndjson')).toThrow(/x\.ndjson:1 carries no datapack/);
  });

  it('refuses a case with no pairs array, rather than reading it as a case that examined nothing', () => {
    // The two are different statements: `pairs: []` with an `empty` reason is a case the pass could not speak
    // about; a case with no field at all is a truncated row, and counting it as silence would inflate the reasons.
    expect(() => parsePairDump(JSON.stringify({ datapack: 'c1' }), 'x.ndjson')).toThrow(
      /x\.ndjson:1 carries no pairs array/,
    );
  });

  it('refuses an emptiness reason and a pair shape the census cannot write', () => {
    expect(() => parsePairDump(line('c1', [], { empty: 'no-profile' }), 'x.ndjson')).toThrow(
      /x\.ndjson:1 carries an unknown emptiness reason: no-profile/,
    );
    // A pair that is a string rather than an object: the reader's shape guard, reachable only from a hand-edited
    // artifact, which is why the value is cast past the helper's type rather than produced by it.
    expect(() =>
      parsePairDump(line('c1', ['not-a-pair'] as unknown as Record<string, unknown>[]), 'x.ndjson'),
    ).toThrow(/x\.ndjson:1 carries a pair that is not an object/);
    expect(() => parsePairDump(line('c1', [pair({ lower: '' })]), 'x.ndjson')).toThrow(
      /x\.ndjson:1 carries no lower/,
    );
  });

  it('refuses a non-finite own-channel number instead of tallying it as moved', () => {
    // `NaN` would pass an `=== undefined` check and land in the `moved` bucket, which is the one state that says the
    // callee spoke — the opposite of what an unreadable number means.
    expect(() => parsePairDump(line('c1', [pair({ lowerOwn: 'quiet' })]), 'x.ndjson')).toThrow(
      /x\.ndjson:1 carries a non-finite lowerOwn: quiet/,
    );
  });
});

describe('pairCensusOf', () => {
  it('tallies decisions in the engine order and keeps the two silent reasons apart', () => {
    const census = pairCensusOf(
      parsePairDump(
        [
          line('c1', [pair({ decision: 'inverted' }), pair({ decision: 'not-larger' })]),
          line('c2', [pair({ decision: 'carrier-callee' })]),
          line('c3', [], { empty: 'no-band' }),
          line('c4', [], { empty: 'no-edge-pair' }),
        ].join('\n'),
        'x.ndjson',
      ),
    );
    expect(census.cases).toBe(4);
    expect(census.pairs).toBe(3);
    expect(census.noBand).toBe(1);
    expect(census.noEdgePair).toBe(1);
    expect(census.byDecision.inverted).toBe(1);
    expect(census.byDecision['not-larger']).toBe(1);
    expect(census.byDecision['carrier-callee']).toBe(1);
    expect(census.byDecision['prior-below']).toBe(0);
  });

  it('counts a quiet callee only where an inversion happened, which is what the screen can refuse', () => {
    const census = pairCensusOf(
      parsePairDump(
        [
          line('c1', [
            // An inversion whose callee spent nothing: the carrier signature, and the pair the screen refuses.
            pair({ decision: 'inverted', lowerOwn: 0 }),
            // A refusal whose callee was quiet: the measurements refused it first, so the screen never saw it.
            pair({ decision: 'not-larger', lowerOwn: 0 }),
            // An inversion whose callee moved on its own account.
            pair({ decision: 'inverted', lowerOwn: 0.4 }),
            // An inversion the corpus could not price at all.
            pair({ decision: 'inverted' }),
          ]),
        ].join('\n'),
        'x.ndjson',
      ),
    );
    expect(census.inversions).toBe(3);
    expect(census.quietInversions).toBe(1);
    expect(census.ownStates).toEqual({ moved: 1, quiet: 2, absent: 1 });
  });

  it('counts a licence-licensed pair as an inversion, because it moved the order', () => {
    const census = pairCensusOf(
      parsePairDump(
        line('c1', [pair({ decision: 'excursion-licensed', lowerOwn: 0 })]),
        'x.ndjson',
      ),
    );
    expect(census.inversions).toBe(1);
    expect(census.quietInversions).toBe(1);
  });
});

describe('pairDivergence', () => {
  it('compares the two arms case by case, because a refusal changes the pairs that follow it', () => {
    // The band arm inverts a quiet-callee pair and moves on; the screen arm refuses it and then compares a
    // different pair at the next position. The two totals therefore need not agree, and the cases where they do
    // not are the measure of how far the walk left the control's path — not an error.
    const band = parsePairDump(
      [
        line('c1', [pair({ decision: 'inverted', lowerOwn: 0 })]),
        line('c2', [pair({ decision: 'inverted', lowerOwn: 0 })]),
      ].join('\n'),
      'band.ndjson',
    );
    const screen = parsePairDump(
      [
        line('c1', [pair({ decision: 'carrier-callee', lowerOwn: 0 })]),
        // The refusal changed the next pair, which this arm inverted on a callee that had moved.
        line('c2', [pair({ decision: 'inverted', lowerOwn: 0.3 })]),
      ].join('\n'),
      'screen.ndjson',
    );
    expect(pairDivergence(band, screen)).toEqual({
      bandQuiet: 2,
      screenRefused: 1,
      divergedCases: 1,
      onlyInBand: 0,
      onlyInScreen: 0,
    });
  });

  it('names a case one arm examined and the other did not, rather than answering zero divergence', () => {
    const band = parsePairDump(
      [line('c1', [pair()]), line('c2', [pair()])].join('\n'),
      'band.ndjson',
    );
    const screen = parsePairDump(line('c1', [pair()]), 'screen.ndjson');
    // Both directions: a case the control examined and the screened arm did not is as much a corpus mismatch as the
    // other way round, and a comparison that only counted one direction would report a clean pair of files.
    expect(pairDivergence(band, screen).onlyInBand).toBe(1);
    expect(pairDivergence(band, screen).onlyInScreen).toBe(0);
    // The same mismatch read the other way, so neither direction can be the one the loop forgot.
    expect(pairDivergence(screen, band).onlyInScreen).toBe(1);
    expect(pairDivergence(screen, band).onlyInBand).toBe(0);
  });
});

describe('formatPairCensus', () => {
  it('prints only the decisions that occurred, in the engine order, with the own-channel states', () => {
    const census = pairCensusOf(
      parsePairDump(
        [
          line('c1', [
            pair({ decision: 'inverted', lowerOwn: 0 }),
            pair({ decision: 'carrier-callee', lowerOwn: 0 }),
          ]),
          line('c2', [], { empty: 'no-band' }),
        ].join('\n'),
        'x.ndjson',
      ),
    );
    const text = formatPairCensus('screen', census);
    expect(text).toContain('### pair census — screen');
    expect(text).toContain('cases 2 (no band 1 · no edge pair 0) · pairs 2');
    expect(text).toContain('inverted 1');
    expect(text).toContain('carrier-callee 1');
    // A decision with no rows is not printed, so a table cannot be read as if the arm had produced it.
    expect(text).not.toContain('prior-below 0');
    expect(text).toContain('quiet 2 · moved 0 · absent 0');
    expect(text).toContain('inversions 1 · quiet-callee inversions 1');
  });

  it('says `none` for an arm that examined no pair, rather than printing an empty list', () => {
    // A blank after `decisions` would read as a formatting fault; the word is a statement about the arm.
    const text = formatPairCensus(
      'noband',
      pairCensusOf(parsePairDump(line('c1', [], { empty: 'no-band' }), 'x.ndjson')),
    );
    expect(text).toContain('decisions     none');
    expect(text).toContain('pairs 0');
  });
});
