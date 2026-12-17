/**
 * The fault-family census: accuracy read per injection family, and per band of the truth's own movement.
 *
 * The point of these tests is not that a `Record` counts. It is that the two axes are SEPARATE:
 * a family's accuracy and a band's accuracy answer different questions, and a census that folded
 * them into one number would be unable to say whether `loss` is weak because of WHAT was injected or
 * because of HOW MUCH the injection moved the truth's own series. The band edges are asserted at
 * their boundaries because a band is a claim about a threshold, and a threshold that is off by an
 * epsilon silently reclassifies cases across the whole corpus.
 */
import { describe, expect, it } from 'vitest';
import {
  RISE_BAND_MILD,
  RISE_BAND_STRONG,
  formatFaultFamilies,
  riseBand,
  summarizeFaultFamilies,
  type FamilyRow,
} from '../src/fault-family.js';

/** A census row as this module needs it: three fields, named rather than inherited. */
function row(faultType: string | undefined, correct: boolean, rise: number | undefined) {
  return {
    faultType,
    correct,
    truthLevelRise: rise,
  };
}

describe('riseBand — the truth’s own movement, in three measurable bands', () => {
  it('places a rise below the mild edge in `flat`', () => {
    expect(riseBand(0)).toBe('flat');
    expect(riseBand(1)).toBe('flat');
    expect(riseBand(RISE_BAND_MILD - 1e-9)).toBe('flat');
  });

  it('places the mild edge itself in `mild`, not in `flat` — the edge is inclusive', () => {
    expect(riseBand(RISE_BAND_MILD)).toBe('mild');
    expect(riseBand(RISE_BAND_STRONG - 1e-9)).toBe('mild');
  });

  it('places the strong edge itself in `strong`', () => {
    expect(riseBand(RISE_BAND_STRONG)).toBe('strong');
    expect(riseBand(35.17)).toBe('strong');
  });

  it('reports an absent rise as `unmeasured` rather than as `flat`', () => {
    // A flat band would read as "the truth did not move", which is a measurement. An absent one is
    // the loader not having had the samples, and the two have different owners.
    expect(riseBand(undefined)).toBe('unmeasured');
  });

  it('refuses a non-finite rise rather than inventing a band for it', () => {
    expect(riseBand(Number.NaN)).toBe('unmeasured');
    expect(riseBand(Number.POSITIVE_INFINITY)).toBe('unmeasured');
  });
});

describe('summarizeFaultFamilies', () => {
  it('counts a family’s cases and its correct ones', () => {
    const rows = summarizeFaultFamilies([
      row('loss', false, 1.2),
      row('loss', true, 3),
      row('loss', false, 1.5),
      row('cpu', true, 8),
    ]);
    const loss = rows.find((r) => r.family === 'loss')!;
    expect(loss.cases).toBe(3);
    expect(loss.correct).toBe(1);
    expect(loss.accuracy).toBeCloseTo(1 / 3, 10);
  });

  it('breaks each family into the three bands plus the unmeasured one', () => {
    const rows = summarizeFaultFamilies([
      row('loss', false, 1.2),
      row('loss', false, 1.5),
      row('loss', true, 3),
      row('loss', false, undefined),
    ]);
    const loss = rows.find((r) => r.family === 'loss')!;
    expect(loss.bands.flat).toEqual({ cases: 1, correct: 0 });
    expect(loss.bands.mild).toEqual({ cases: 1, correct: 0 });
    expect(loss.bands.strong).toEqual({ cases: 1, correct: 1 });
    expect(loss.bands.unmeasured).toEqual({ cases: 1, correct: 0 });
  });

  it('names an absent fault type `untyped` rather than dropping the row', () => {
    // RE3's five fault families are `f1`–`f5` and carry no name; a row that vanished here would
    // make the corpus total disagree with the artifact it was read from.
    const rows = summarizeFaultFamilies([row(undefined, true, 4)]);
    expect(rows.map((r) => r.family)).toEqual(['untyped']);
    expect(rows[0]!.cases).toBe(1);
  });

  it('orders families by size, then by name — the order a reader can reproduce', () => {
    const rows = summarizeFaultFamilies([
      row('mem', true, 5),
      row('loss', false, 1),
      row('loss', true, 5),
      row('cpu', true, 9),
      row('cpu', true, 9),
      row('delay', true, 4),
    ]);
    // `cpu` and `loss` tie at two cases; the tie is broken by the name, not by insertion order.
    expect(rows.map((r) => `${r.family}:${r.cases}`)).toEqual([
      'cpu:2',
      'loss:2',
      'delay:1',
      'mem:1',
    ]);
  });

  it('sums to the artifact’s case count, which is the census’ own control', () => {
    const raw = [row('loss', false, 1.2), row('cpu', true, 3), row(undefined, false, 1.4)];
    const rows = summarizeFaultFamilies(raw);
    expect(rows.reduce((n, r) => n + r.cases, 0)).toBe(raw.length);
  });

  it('returns no rows for no cases, rather than a zero row', () => {
    expect(summarizeFaultFamilies([])).toEqual([]);
  });
});

describe('formatFaultFamilies', () => {
  function twoFamilies(): readonly FamilyRow[] {
    return summarizeFaultFamilies([
      row('loss', false, 1.2),
      row('loss', false, 1.5),
      row('loss', true, 3),
      row('cpu', true, 8),
    ]);
  }

  it('prints one line per family and an ALL line that sums them', () => {
    const lines = formatFaultFamilies(twoFamilies()).join('\n');
    expect(lines).toContain('loss');
    expect(lines).toContain('ALL');
    // 4 cases, 2 correct.
    expect(lines.split('\n').find((l) => l.startsWith('  ALL'))).toMatch(/4\s+2\s+50\.0%/);
  });

  it('prints the band counts so the two axes are readable apart', () => {
    // The COLUMN header is the block's last header line: the prose above it explains the bands, and the
    // tokens have to be on the line a reader pairs with the cells.
    const lines = formatFaultFamilies(twoFamilies());
    const header = lines.find((l) => l.trimStart().startsWith('family'))!;
    for (const token of ['flat', 'mild', 'strong', 'n/a']) expect(header).toContain(token);
    // loss: one flat (missed), one mild (missed), one strong (correct), none unmeasured — and the cell is
    // `correct/cases`, so a band that held cases and got none right cannot print as a bare number.
    const lossLine = formatFaultFamilies(twoFamilies()).find((l) =>
      l.trimStart().startsWith('loss'),
    )!;
    expect(lossLine).toMatch(/0\/1\s+0\/1\s+1\/1\s+0\/0/);
  });

  it('states the band edges in the header rather than in a footnote', () => {
    // In the block, above the first family row — so the edges are read before the numbers they qualify.
    const lines = formatFaultFamilies(twoFamilies());
    const block = lines
      .slice(0, lines.findIndex((l) => l.trimStart().startsWith('family')) + 1)
      .join('\n');
    expect(block).toContain(`<${RISE_BAND_MILD}`);
    expect(block).toContain(`>=${RISE_BAND_STRONG}`);
  });

  it('prints nothing but the header when there are no families', () => {
    // No family row and no ALL row: a total over nothing would read as a measured zero.
    const lines = formatFaultFamilies([]);
    expect(lines.some((l) => l.trimStart().startsWith('ALL'))).toBe(false);
    expect(lines[lines.length - 1]).toContain('family');
    expect(lines.join('\n')).toContain('fault family');
  });
});
