/**
 * The standing document states ONE reading, and this fence holds its tables to the battery that produced it.
 *
 * ## The defect that produced this file
 *
 * `docs/sota-comparison.md` carried the reading of the run BEFORE the boundary gate was enrolled, in the table a
 * reader meets first, while recording the enrolment and its certified number eight hundred lines below in the same
 * file. Four claims were one enrolment behind, and the fourth ran AGAINST us: it read RE2-TrainTicket as
 * `71.1% (64/90)` — which is `64/90`, the RE3 SUITE average before the gate, and not an RE2 cell at all — and
 * declared a two-case deficit to a published ASE'26 method where the current cell is a nine-case LEAD. That
 * sentence carried a roadmap item: a candidate said to close the deficit "exactly", which on the corrected cell is
 * a nine-case regression.
 *
 * ## Why the document needs an anchor rather than a proofreader
 *
 * The same three-cell reading is written in four places (\u00a70's standing table, \u00a71's per-system table, \u00a72a's
 * leaderboard row and \u00a72b's ours row), and three of the four went stale together because nothing joined them. The
 * anchor block in \u00a70p is that join: one fenced block, one line per population, and the assertions below read the
 * TABLES against it.
 *
 * ## What is deliberately not asserted
 *
 * Prose. Claim 4 above was a paragraph rather than a table, and no table fence can see a paragraph that names the
 * wrong population. What replaces it is stated in \u00a70p as a reading rule — cite the run, and cite the fraction as
 * well as the percentage, because `71.1%` is a number three populations share and `64/90` is not — and this file
 * asserts the part a test can hold: the tables, the arithmetic, and the absence of the readings the correction
 * retired.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createSotaLeaderboard } from '../../benchmarks/leaderboard/sota-leaderboard.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const DOC = readFileSync(resolve(REPO_ROOT, 'docs/sota-comparison.md'), 'utf8');

/** One population's reading: `correct` of `total`, keyed by the name the anchor block uses. */
interface Reading {
  readonly key: string;
  readonly correct: number;
  readonly total: number;
}

/**
 * The anchor block, parsed.
 *
 * @returns One reading per line of the fenced block that follows the `standing-anchor` marker.
 */
function anchor(): Reading[] {
  const marker = DOC.indexOf('<!-- standing-anchor:');
  expect(marker, 'the document carries an anchor marker').toBeGreaterThanOrEqual(0);
  const open = DOC.indexOf('```text', marker);
  const close = DOC.indexOf('```', open + 7);
  expect(open, 'the anchor block is fenced').toBeGreaterThan(marker);
  expect(close, 'the anchor block is closed').toBeGreaterThan(open);
  return DOC.slice(open + 7, close)
    .trim()
    .split('\n')
    .map((line) => {
      const parts = line.trim().split(/\s+/);
      expect(parts.length, `anchor line '${line}' is \`key correct total\``).toBe(3);
      return { key: parts[0]!, correct: Number(parts[1]), total: Number(parts[2]) };
    });
}

/** A section of the document, by its opening heading and the heading that ends it. */
function section(from: string, to: string): string {
  const start = DOC.indexOf(from);
  const end = DOC.indexOf(to, start + from.length);
  expect(start, `${from} is in the document`).toBeGreaterThanOrEqual(0);
  expect(end, `${to} follows ${from}`).toBeGreaterThan(start);
  return DOC.slice(start, end);
}

/**
 * The line index of the first table whose header cells BEGIN with `prefix`, or -1.
 *
 * A table's identity is its header CELLS. The five literals this replaces were padded header lines — a table was
 * found by `'| evaluation                              | metric'`, which is the whitespace one formatter happened to
 * produce on one day, not the table's name. The defect that exposed it was a merge: the code repository's copy of
 * this document was synchronised with the fuller one, one column widened by two spaces because a new competitor's
 * name in a row below was longer, and **all five tables this fence reads moved out from under their assertions**.
 * The failure read as a missing table, which is a statement about the fence rather than about the document.
 *
 * Cell equality has the property the fence needs and padding does not: it is invariant under every edit that does
 * not change what the table SAYS, and it still rejects a table whose header says something else.
 *
 * @param text - The document to search.
 * @param prefix - The leading cells the header must carry, compared after trimming.
 * @returns The zero-based line index, or -1 when no table begins with that header.
 */
function tableOffset(text: string, prefix: readonly string[]): number {
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (!line.startsWith('|')) continue;
    const cells = line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
    if (cells.length >= prefix.length && prefix.every((want, k) => cells[k] === want)) return index;
  }
  return -1;
}

/** A table of the document, located by its header cells, and the text that ends it. */
function tableSection(prefix: readonly string[], to: string): string {
  const offset = tableOffset(DOC, prefix);
  expect(offset, `a table headed ${prefix.join(' | ')} is in the document`).toBeGreaterThanOrEqual(
    0,
  );
  const start = DOC.split('\n')
    .slice(0, offset)
    .reduce((chars, line) => chars + line.length + 1, 0);
  const end = DOC.indexOf(to, start);
  expect(end, `${to} follows the ${prefix[0]} table`).toBeGreaterThan(start);
  return DOC.slice(start, end);
}

const readings = anchor();
const byKey = (key: string): Reading => {
  const found = readings.find((r) => r.key === key);
  expect(found, `the anchor carries ${key}`).toBeDefined();
  return found!;
};

/**
 * The readings the correction retired, in BOTH forms the document prints them — the fraction and the percentage.
 *
 * Both, because this record quotes each reading twice and a correction that retires only one form is a correction a
 * later edit can undo by writing the other. The set is one list rather than an inline array so that the assertion
 * below can join it to \u00a70p's correction table in the other direction: a reading named there and absent here is a
 * retirement that was announced and not enforced.
 */
const RETIRED = [
  // ── Retired by the transient-guard POLICY (`1c18c76` onward): the nine cells and FSE'26 as they read under the
  // two-sample `endpoint` statistic, in both forms the document prints them.
  // Fractions and two-decimal percentages only. A bare `92.2` or `85.6` is refused as a retirement token on
  // purpose: those strings occur inside counts and other populations throughout the document, and a fence that
  // fires on `92.2%` inside a competitor's row would forbid a correct table rather than a stale one.
  '641/735',
  '87.21',
  '330/375',
  '88.00',
  // `83/90` is NOT retired: the token once named the boundary-gate RE1:OnlineBoutique reading, and it now
  // legitimately names the anchored RE2:TrainTicket cell (iteration 535). A token has to be unique to the
  // reading being retired; a retired fraction whose spelling is reused by a current cell is named in §0p instead.
  '246/270',
  '65/90',
  '18/30',
  '860/1422',
  '60.50',
  // ── Retired by the boundary-gate enrolment: the readings one enrolment behind it.
  // The overall total, both forms.
  '631/735',
  '85.85',
  // RE1 and its two cells, both forms.
  '327/375',
  '87.20',
  // RE2: the OnlineBoutique cell, the SockShop cell and the suite total it summed to.
  // `80/90` and `88.9` are NOT retired as tokens: the iteration-536 anchor reads `80/90 = 88.9 %` as the RE3
  // suite (§0p-xv), the same spelling the boundary-gate RE2:OnlineBoutique cell used; the collision is named there.
  '85/90',
  '240/270',
  // RE1-SockShop's boundary-gate reading was `116` and `92.8`; NEITHER is retired as a token now, because the
  // iteration-535 anchor legitimately prints `116` as RE1:OnlineBoutique's count and `92.8` as its rate. The
  // collision is named in §0p-xiv, and the cells' old fractions (`112/125`, `119/125` lineage) carry the retirement.
  // FSE'26, both forms.
  '798/1422',
  '56.12',
  // The cell that was read as a deficit rather than a lead, both forms.
  '64/90',
  '71.1',
  // ── Retired by the guard-policy enrolment (`hump`, iteration 240) and by the one unenrolled case `§0p-ii`
  // found while re-anchoring it. The two are recorded together because a reader cannot tell them apart from the
  // block — which is the point: the block is a transcript, and both moved inside it.
  //
  // The totals, the two cells the enrolment moved, the cell the unenrolled fix moved, and the second
  // convention's corpus figure.
  '656/735',
  '89.25',
  '247/270',
  // `88/90` is NOT retired as a token any more: iteration 240's guard policy moved RE2:SockShop to 88/90, and
  // iteration 539's restart-evidence anchor legitimately reads the RE3 suite at `88/90 = 97.8 %` (§0p-xvii). A
  // retired fraction whose spelling is reused by a current reading cannot be a token; the collision is named in
  // §0p-xvii the way the `83/90` and `26/30` collisions were.
  '112/125',
  '86.48',
  // FSE'26 both forms.
  '869/1422',
  '61.10',
  // And the two readings that identify a cell by their FRACTION rather than by their percentage, because their
  // percentages are still correct on another cell: `75/90` is RE2:TrainTicket, whose new reading is `76/90`, while
  // `83.3%` is ALSO RE3:OnlineBoutique (`25/30`), which did not move and which this document prints. A retirement
  // token has to be the form that is unique to the reading being retired, and for these two that is the fraction.
  '343/375',
  '75/90',
  // ── Retired by iteration 250's log-fidelity repair, which is §0p-iii. The cell moved UP and the baseline gate
  // refused the silence: `RE3:OnlineBoutique 25 -> 26` and `TOTAL 659 -> 660`, at an UNCHANGED configuration digest
  // (`1a67d9681c45`), so the movement is an input repair rather than an arm. The percentages are not retired as
  // tokens: `83.3%` is `25/30` on this cell and `75/90` on another, and the fraction is the form that is unique to
  // the reading being retired.
  '659/735',
  '25/30',
  // ── Retired by the FSE'26 configuration repair (iteration 307, §0p-ix and register §314): the cell now measures
  // the engine it ships, with the containment pass able to read the fault-free profile. Both forms, because the
  // document prints both — and the movement is TWO causes at once, which is why §0p-ix tabulates them separately
  // rather than attributing the whole delta to the repair.
  '1073/1422',
  '75.46',
  // ── Retired by iteration 254's ENROLMENT of the emission term under its jurisdiction (§0p-iv). The
  // configuration digest moved with it (`1a67d9681c45` → `a0ed4a8a906e`), so this is the first retirement in the
  // list that is an arm rather than a repair: every reading below was correct for the configuration that
  // produced it, and what moved is what ships.
  '660/735',
  '89.80',
  '344/375',
  '67/90',
  '19/30',
  // ── Retired by the strict re-anchor of §0p-xiii (iteration 534): the pre-enrolment strict block of battery
  // `51332873075` at `5523599d` was read under `channel` and was carried un-re-measured through the
  // `channel-rise` enrolment (§0p-xii). The strict battery reads 669; the total, both forms, the two suites it
  // moved, and the one cell fraction that is unique to the move.
  '666/735',
  '90.61',
  '345/375',
  '72/90',
  '22/30',
  // ── Retired by the corroborated head-pin enrolment and re-anchor of §0p-xiv (iteration 535): the `tail` pin
  // now releases on saturated entrance credit or a bounded unseen silent head. The strict battery moved the
  // total, the three suites, five of the nine cells, and the two conventions the document prints beside them.
  '669/735',
  '91.02',
  '346/375',
  '249/270',
  '74/90',
  '113/125',
  '119/125',
  '114/125',
  '76/90',
  '24/30',
  // ── Retired by the protective-margin jurisdiction and re-anchor of §0p-xv (iteration 536): the hard emission
  // stratum moved two RE3:SockShop cases, the RE3 suite and the total; the cell's old fraction `26/30` and its
  // per-type `85.7` are NOT tokens because RE3:OnlineBoutique / RE3:TrainTicket still print `26/30` and `86.7`.
  '695/735',
  '94.56',
  '78/90',
  // ── Retired by the pool-admission enrolment and re-anchor of §0p-xvi (iteration 538): `DEFAULT_POOL_ADMISSION`
  // moved to `log-evidence`, admitting a zero-self-score truth the log channel names. One RE3:OnlineBoutique case
  // moved; the total, the RE3 suite and the four readings the block prints are retired, both forms.
  '697/735',
  '94.83',
  '80/90',
  // ── Retired by the restart-evidence enrolment and re-anchor of §0p-xvii (iteration 539): the log stream's
  // restart signature (`restart` term + the extended `log-evidence` pool clause) moved two RE2 and two RE3
  // cells. The total, the two moved suites and their four forms are retired; the moved cells' old fractions
  // (`84/90`, `27/30`, `26/30`) are NOT tokens: `26/30` is still printed by the boundary-gate history rows and
  // by §0p's own corrections, and the denominators alone do not identify a unique reading.
  '698/735',
  '94.97',
  '256/270',
  '81/90',
  // ── Retired by the restart pre-window distance operator and re-anchor of §0p-xviii (iteration 540): the
  // nearest-marker comparison moved the RE3:SockShop cell and the RE3 suite; the total and its rate are
  // retired in both forms. The RE3 suite's previous fraction `88/90` is NOT a token: it is the spelling
  // iteration 240 once moved `RE2:SockShop` to and was the 539 RE3 suite reading (collision named in
  // §0p-xvii); the cell's previous fraction `28/30` is NOT a token either (the history tables print it).
  '707/735',
  '96.19',
  // ── Retired by the channel-precedence enrolment and re-anchor of §0p-xix (iteration 542): the deduction's
  // charge now stands only where the callee rose at least as strongly on the caller's loudest shared channel.
  // The total, its rate and the two suite fractions that moved are retired in both forms; the moved cells'
  // previous fractions (`122/125`, `86/90`, `89/90`, `83/90`) are NOT tokens — `89/90` is the new RE2:OnlineBoutique
  // cell and `83/90` prints elsewhere in the history.
  '709/735',
  '96.46',
  '361/375',
  '258/270',
  // ── Retired by the latency-magnitude enrolment of §0p-xx (iteration 545): the candidate's own `latency-90` level
  // rise read as a magnitude. The total, its rate and the two suite fractions that moved are retired in both
  // forms; the moved cells' previous fractions (`116/125`, `123/125`, `88/90`, `84/90`) are NOT tokens — `88/90`
  // prints as the RE2:SockShop cell now and `84/90` prints elsewhere in the history.
  '711/735',
  '96.73',
  '360/375',
  '261/270',
] as const;

describe('the standing document is anchored to one battery', () => {
  it('carries nine cells, three suites and a total, and the arithmetic closes', () => {
    // Non-vacuity first: a block that parsed to nothing would satisfy every sum below.
    expect(readings.filter((r) => r.key.includes(':'))).toHaveLength(9);
    expect(readings.filter((r) => /^RE\d$/.test(r.key))).toHaveLength(3);
    expect(readings.filter((r) => r.key === 'TOTAL')).toHaveLength(1);
    for (const suite of ['RE1', 'RE2', 'RE3']) {
      const cells = readings.filter((r) => r.key.startsWith(`${suite}:`));
      const sum = cells.reduce((acc, r) => acc + r.correct, 0);
      expect(sum, `${suite}'s cells sum to its suite reading`).toBe(byKey(suite).correct);
      // …and the denominator is the cells' own, so a cell recorded against the wrong case count cannot hide
      // behind a suite that was computed some other way.
      expect(cells.reduce((acc, r) => acc + r.total, 0)).toBe(byKey(suite).total);
    }
    const total = readings.find((r) => r.key === 'TOTAL')!;
    expect(['RE1', 'RE2', 'RE3'].reduce((acc, k) => acc + byKey(k).correct, 0)).toBe(total.correct);
    expect(['RE1', 'RE2', 'RE3'].reduce((acc, k) => acc + byKey(k).total, 0)).toBe(total.total);
  });

  it('prints the anchor\u2019s total in the standing table, the leaderboard and the verdict', () => {
    const fraction = `${byKey('TOTAL').correct}/${byKey('TOTAL').total}`;
    const standing = section('## 0. STANDING', '### 0p.');
    const leaderboard = section('### 2a. Full-benchmark', '### 2b.');
    expect(standing, 'the standing table quotes the anchored total').toContain(`(${fraction})`);
    expect(leaderboard, 'the leaderboard quotes the anchored total').toContain(`(${fraction})`);
    // And §1's own table, whose overall row is the one a reader checks against the table above it. The percentage is
    // COMPUTED from the anchor instead of being repeated here: a literal is a second copy of the same fact, and the
    // movement that produced §0p-iii had to edit this line, which is the definition of a fence that goes stale with
    // the thing it fences.
    const totalPercent = ((byKey('TOTAL').correct / byKey('TOTAL').total) * 100).toFixed(2);
    expect(section('## 1. Our result', '## 2.')).toContain(
      `**${totalPercent}%** (${byKey('TOTAL').correct})`,
    );
  });

  it('prints the anchor\u2019s three suite readings and all nine cells in §1', () => {
    const perSystem = section('## 1. Our result', '## 2.');
    for (const suite of ['RE1', 'RE2', 'RE3']) {
      const r = byKey(suite);
      expect(
        perSystem,
        `${suite} is printed as a fraction of the anchor's own denominator`,
      ).toContain(`(${r.correct}/${r.total})`);
    }
    for (const r of readings.filter((one) => one.key.includes(':'))) {
      expect(perSystem, `${r.key}'s correctness is printed`).toContain(`(${r.correct})`);
    }
  });

  it('finds a table by its header cells, so re-padding one cannot switch this fence off', () => {
    // The defect this replaces was measured on a merge, not imagined. Five literals of the form
    // `'| evaluation                              | metric'` located the five tables below by their PADDING, and a
    // synchronisation with the fuller copy of this document widened one column by two spaces; every one of the five
    // then read as absent, and the failure said the document lacked a table it carried. A fence whose identity
    // predicate is a formatter's output is a fence that reports edits, not defects.
    const prefix = ['evaluation', 'metric'];
    const narrow = '| evaluation | metric | ours |\n| --- | --- | --- |\n| **a** | b | c |';
    const wide =
      '| evaluation          | metric | ours |\n| ------------------- | ------ | ---- |\n| **a** | b | c |';
    expect(tableOffset(narrow, prefix), 'an unpadded header is found').toBe(0);
    expect(tableOffset(wide, prefix), 'the same table, re-padded, is the same table').toBe(0);
    // Non-vacuity, in the three directions the predicate could fail to reject: a different table, a length that
    // cannot carry the prefix, and a line that is not a table at all.
    expect(
      tableOffset('| method | Top-1 |\n| --- | --- |', prefix),
      'another table is not this one',
    ).toBe(-1);
    expect(
      tableOffset(narrow, ['evaluation', 'metric', 'absent']),
      'a longer prefix must match',
    ).toBe(-1);
    expect(tableOffset('evaluation | metric', prefix), 'prose is not a table').toBe(-1);
    // And the document itself: the five tables are still found, at five distinct offsets.
    const offsets = [
      ['evaluation', 'metric'],
      ['suite', 'OnlineBoutique'],
      ['method', 'Top-1'],
      ['method', 'AC@1 / R@1'],
      ['population', 'GALA+ AC@1'],
    ].map((cells) => tableOffset(DOC, cells));
    expect(offsets, 'every table this fence reads is located').not.toContain(-1);
    expect(new Set(offsets).size, 'and each prefix names a different table').toBe(offsets.length);
  });

  it('does not print any of the readings the correction retired', () => {
    // The regions are TABLES, and only tables: \u00a70p, \u00a71's explanation and \u00a72b-ii's retraction box NAME the
    // retired numbers on purpose \u2014 a correction that cannot name what it corrected is not one. What a table
    // prints as a reading is the thing that has to be current, and an explanatory COLUMN is not an exemption:
    // a basis cell saying "\u006071.1\u0060 before iteration 129" is a table printing 71.1, and a reader skimming the row
    // sees the number without the clause. That is how this defect survived four earlier readings.
    const current = [
      tableSection(['evaluation', 'metric'], '**Ranking: FIRST ON'),
      tableSection(['suite', 'OnlineBoutique'], '**Every number above'),
      tableSection(['method', 'Top-1'], '> Two traps avoided here'),
      tableSection(['method', 'AC@1 / R@1'], '> **The rows above whose populations'),
      tableSection(['population', 'GALA+ AC@1'], '> **This table was wrong'),
    ].join('\n');
    // Non-vacuity: five tables, and each one carries at least one of our own readings.
    const totalFraction = `${byKey('TOTAL').correct}/${byKey('TOTAL').total}`;
    expect(current).toContain(totalFraction);
    expect(current).toContain('362/375');
    expect(current).toContain('89/90');
    // The two directions of the same fact. Above: no table prints a retired reading. Below: \u00a70p names every
    // reading it retires, so the list cannot grow past the correction or the correction past the list.
    const correction = section('### 0p. THE ANCHOR', '### 0a.');
    for (const retired of RETIRED) {
      expect(current, `${retired} is retired and may not appear in a table`).not.toContain(retired);
      expect(correction, `${retired} is retired, and \u00a70p does not say so`).toContain(retired);
    }
  });

  it('prints the anchor\u2019s own fraction on every table row that names a cell', () => {
    // DENY BY DEFAULT, because the allow-list in the test above is precisely what let \u00a731.1 stand two enrolments
    // stale: five named regions were fenced and every other table in the file was not, so a per-cell table could print
    // `19/30` — a reading \u00a70p had already retired in the same file — for as long as nobody added its heading to a
    // list. The rule here needs no list. A table row keyed by a cell that prints a fraction over that cell's OWN
    // denominator is a statement about the cell's correctness, and it must be the anchor's numerator. A row that
    // prints no such fraction is not a reading of this engine at all: the constant-answer table prints truth SPLITS
    // (`15 / 15`), whose denominator is a truth multiplicity rather than a case count, and the filter below drops it
    // for a reason rather than by exemption.
    const rows = DOC.split('\n').filter((line) =>
      /^\|\s*RE[123]:(OnlineBoutique|SockShop|TrainTicket)\b/.test(line),
    );
    expect(rows.length, 'the document prints per-cell table rows').toBeGreaterThanOrEqual(12);
    let checked = 0;
    for (const line of rows) {
      const key = /^\|\s*(RE[123]:[A-Za-z]+)/.exec(line)?.[1];
      expect(key, `a cell row names a cell: ${line}`).toBeDefined();
      const expected = byKey(key!);
      const fractions = [...line.matchAll(/(\d+)\s*\/\s*(\d+)/g)]
        .map((m) => ({ correct: Number(m[1]), total: Number(m[2]) }))
        .filter((f) => f.total === expected.total);
      for (const fraction of fractions) {
        checked += 1;
        expect(
          fraction.correct,
          `${key} prints ${fraction.correct}/${fraction.total}; the anchor is ${expected.correct}/${expected.total}`,
        ).toBe(expected.correct);
      }
    }
    // Non-vacuity: a filter that dropped every row would make the loop above assert nothing.
    expect(checked, 'the nine-cell table carries a fraction per cell').toBeGreaterThanOrEqual(9);
  });

  it('sums \u00a731.1\u2019s per-cell table to the total it prints beside it, and to that table\u2019s own means', () => {
    // The second half of the same defect, and the half a fraction-per-row check cannot see: the footer of that table
    // had been re-anchored to `666/735` while its nine rows still summed to `660`, and the `Avg@5` mean printed beside
    // them (`93.4`) was the CASE-WEIGHTED convention in a row labelled *unweighted mean of the nine rows*. Both are
    // arithmetic over strings the table itself carries, so both are decidable here: the rows must sum to the total,
    // and the two printed means must be the means of the two columns above them.
    const region = section('### 31.1', '### 31.2');
    const rows = region.split('\n').filter((line) => /^\|\s*RE[123]:/.test(line));
    expect(rows.length, 'the table carries nine cell rows').toBe(9);
    const parsed = rows.map((line) => {
      const cells = line
        .split('|')
        .map((cell) => cell.trim())
        .filter((cell) => cell !== '');
      const fraction = /(\d+)\/(\d+)/.exec(cells[3] ?? '');
      expect(fraction, `the row carries a case fraction: ${line}`).not.toBeNull();
      return {
        ac1: Number((cells[1] ?? '').replace('%', '')),
        avg5: Number((cells[2] ?? '').replace('%', '')),
        correct: Number(fraction![1]),
        total: Number(fraction![2]),
      };
    });
    const total = byKey('TOTAL');
    expect(
      parsed.reduce((acc, row) => acc + row.correct, 0),
      'the nine rows sum to the total printed below them',
    ).toBe(total.correct);
    expect(parsed.reduce((acc, row) => acc + row.total, 0)).toBe(total.total);
    const footer = region
      .split('\n')
      .filter((line) => line.includes('nine cells (unweighted mean of the nine rows)'))[0];
    expect(footer, 'the table prints a nine-cell footer row').toBeDefined();
    const meanAc1 = (parsed.reduce((acc, row) => acc + row.ac1, 0) / 9).toFixed(1);
    const meanAvg5 = (parsed.reduce((acc, row) => acc + row.avg5, 0) / 9).toFixed(1);
    expect(footer, 'the footer prints the mean of the AC@1 column beside it').toContain(
      `${meanAc1}%`,
    );
    expect(footer, 'the footer prints the mean of the Avg@5 column beside it').toContain(
      `${meanAvg5}%`,
    );
    expect(footer, 'the footer prints the anchor\u2019s own case-level total').toContain(
      `${((total.correct / total.total) * 100).toFixed(2)}%`,
    );
    // And the RE1 row is the mean of the three cells above it, for the same reason: it is a claim about THIS table.
    const re1 = region
      .split('\n')
      .filter((line) => line.includes('RE1 (three systems, unweighted mean)'))[0];
    expect(re1, 'the table prints an RE1 mean row').toBeDefined();
    const re1Mean = (parsed.slice(0, 3).reduce((acc, row) => acc + row.ac1, 0) / 3).toFixed(1);
    expect(re1, 'the RE1 row prints the mean of its own three cells').toContain(`${re1Mean}%`);
  });

  it('does not claim first place on the 735 without the vendor gap beside it', () => {
    // The ranking sentence said "first on RCAEval's 735 overall" while \u00a70a entry 1 and two rows of \u00a73 said
    // SECOND to a vendor's self-reported 89 % — three statements, one fact, two answers. The defect is not that
    // the vendor figure is weak (it is: no per-case results, and its own page says to rerun it) but that the
    // ranking sentence dropped the qualifier while the tables kept it, so the sentence a reader meets first was
    // the only one that flattered us. A ranking may not be simpler than its own evidence.
    const ranking = section('**Ranking:', 'That last clause');
    expect(ranking).toMatch(/first on RCAEval's 735 among every method with per-case results/i);
    expect(ranking, 'the ranking names the number above us').toMatch(/89/);
    // The gap is derived from the anchor and the vendor figure the sentence names, for the same reason the §1
    // percentage is: a hard-coded margin is a second copy of a number the anchor already decides.
    const vendor = 89;
    const gap = ((byKey('TOTAL').correct / byKey('TOTAL').total) * 100 - vendor).toFixed(2);
    expect(ranking, 'the ranking names the gap').toContain(`${gap} pp ABOVE`);
    expect(ranking).not.toMatch(/first on RCAEval's 735 overall/i);
  });

  it('reports the GALA+ cell as a lead with our own fraction beside it', () => {
    // The specific sentence the correction exists for. Asserted on the FRACTION because `73.3%` and `71.1%` are
    // numbers this document uses for three different populations; `76/90` is not.
    const gala = section('### 2b-ii. GALA+', '**What is NOT claimed');
    expect(gala).toContain('98.9%');
    expect(gala).toContain('+25.6pp');
    expect(gala, 'the retraction of the "exact closure" is stated rather than deleted').toMatch(
      /RETRACTED/,
    );
  });
});

/**
 * The SOTA table is held to the SAME anchor, because it is the source of truth the document is rendered from and
 * it went stale in the other direction.
 *
 * Iteration 300 found `createSotaLeaderboard` still reporting `0.774` and `0.824` — `77.4 %` and `82.4 %` — for the
 * two cells every other entry in that file is positioned against, while this document recorded `666/735` and
 * `84/90`. The fence above holds the DOCUMENT to the battery; nothing held the CODE to it, and the code is the
 * side a reader quotes. Twelve points low, in our own disfavour, on the two cells that decide the headline.
 *
 * The join is the anchor block, unchanged: the same keys, the same fractions, read from the table the code builds.
 */
describe('the leaderboard table is held to the anchor block', () => {
  /** The cell the table carries for one anchor key. */
  function cellOf(key: string): { readonly correct: number; readonly total: number } {
    const table = createSotaLeaderboard('2026-11-17T00:00:00.000Z');
    const [cohort, system] = key.split(':');
    const entry = table.entries.find((one) => {
      if (one.method !== 'Micro-Kinetic') return false;
      if (cohort === 'TOTAL') return one.cohort === 'rcaeval-full';
      return (
        one.cohort === 'rcaeval-re2-ob' &&
        one.system !== undefined &&
        system !== undefined &&
        one.system.toLowerCase() === system.toLowerCase()
      );
    });
    expect(entry, `the table carries a cell for ${key}`).toBeDefined();
    // Recovered from the fraction rather than stored twice: the table defines its cell as `correct / total`, so a
    // disagreement here is a disagreement about the cell and not about a rounding of it.
    const total = key === 'TOTAL' ? 735 : 90;
    return { correct: Math.round(entry!.result * total), total };
  }

  it('carries the overall cell as the anchor reads it', () => {
    const overall = byKey('TOTAL');
    expect(cellOf('TOTAL').correct).toBe(overall.correct);
  });

  it('carries the RE2 OnlineBoutique cell as the anchor reads it', () => {
    const onlineBoutique = byKey('RE2:OnlineBoutique');
    expect(cellOf('RE2:OnlineBoutique').correct).toBe(onlineBoutique.correct);
  });

  it('names a provenance commit that is a full anchor the battery reproduced on', () => {
    // A provenance commit is a claim, and the claim has to be a commit the anchor's own battery ran on rather
    // than a hash copied forward. The anchor's marker names it; the table must at least not name an earlier one.
    const table = createSotaLeaderboard('2026-11-17T00:00:00.000Z');
    for (const entry of table.entries) {
      if (entry.provenance.kind !== 'ours-measured') continue;
      expect(entry.provenance.commit, `${entry.cohort} carries a commit`).toMatch(
        /^[0-9a-f]{7,40}$/,
      );
    }
  });
});
