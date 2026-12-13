/**
 * The fault-free band a cell's containment pass reads, estimated FROM that cell.
 *
 * ## Why a cell, and not a file
 *
 * `cell-band` exists because the band the relational pass needs is a property of the CORPUS, and the one
 * corpus that decides the goal — RCAEval's nine cells — has never had one. The pass was measured on FSE'26
 * (+2.95 pp, 1 073 → 1 115) with a profile built by `build-fault-free-profile`; on the golden corpus every
 * artifact printed `containmentExcursions=absent`, so the pass was ASKED FOR and could not speak, and the
 * published 666/735 was a pure term-vector reading. `docs/arm-diff.md` §6 named the missing artifact as the
 * next experiment; this module builds it.
 *
 * The corpus supplies the windows without a new download: every RCAEval case injects its fault midway
 * through its own telemetry window (701 of 701 readable anchors sit at the span's midpoint), so each case's
 * PRE segment is fault-free by construction, and a cell of 125 cases is 125 windows of the same deployment.
 * That is the same estimator `fault-free-profile-build.ts` applies to FSE'26, one corpus over.
 *
 * ## Why per CELL rather than per system
 *
 * The suite decides the window's LENGTH: 720 s on RE1's OnlineBoutique and SockShop, 960 s on RE1's
 * TrainTicket, 1 440 s on RE2/RE3, 1 800 s on RE3's TrainTicket. A band's scale is a WITHIN-window
 * dispersion, so pooling windows of two resolutions would average two different statistics and call the
 * result one. It would also make the band depend on which suites a dispatch happened to request, so the
 * same case scored in `--suite re1` and in `--suite all` would be scored against different bands. Per cell,
 * the band is a function of the cell and of nothing the dispatch can vary.
 *
 * ## What a cell's band is NOT
 *
 * It is not a leak of the label: the estimator reads only `timestamps < anchor`, never the post segment and
 * never the ground truth. A case's own pre-segment does contribute to the band it is later scored against,
 * which moves the band's centre toward that case's resting level and therefore makes the case LESS likely
 * to fire — an error in the direction that cannot manufacture the gain the experiment is looking for.
 *
 * ## The refusal
 *
 * A cell whose band carries no channel is REFUSED, not returned empty. An empty profile is not a small
 * profile: `latencyExcursions` answers an empty map for it, `containmentOrdered` then returns the fused
 * order unchanged, and the run publishes the control's numbers under a configuration line that says the
 * pass was measured. That is the same silent-zero the profile's own floor was added to prevent, one level
 * up, so the floor here is a throw that names the cell, its case count and its anchor count.
 *
 * @module benchmarks/cell-band
 */

import type { MetricMap } from '@agentix-e/micro-kinetic-core';
import type { FaultFreeProfile, FaultFreeProfileOptions } from '../../packages/tree/src/index.js';
import { buildFaultFreeProfile } from '../../packages/tree/src/index.js';

/** Where a run's band comes from. */
export const BAND_MODES = ['off', 'corpus'] as const;

/**
 * `off` — no band, the pass is inert (every artifact published before this module).
 * `corpus` — the band is estimated from the corpus the run is ranking, per cell.
 */
export type BandMode = (typeof BAND_MODES)[number];

/**
 * Whether a word names a band mode.
 *
 * A predicate rather than a cast, and the parser refuses an unknown word rather than defaulting to `off`:
 * a dispatch that asked for a band and silently ran without one would publish the control's numbers under
 * the experiment's name, which is the exact confusion the flag exists to end.
 *
 * @param value - The word from the command line.
 * @returns Whether it names a mode this runner implements.
 */
export function isBandMode(value: string): value is BandMode {
  return (BAND_MODES as readonly string[]).includes(value);
}

/** What one case contributes to a band — the loader's `loadMetricSnapshot` answers exactly this. */
export interface BandSource {
  /** Per service, the channel series. */
  readonly metrics: MetricMap;
  /** The injection anchor in Unix milliseconds; `<= 0` means the case has no usable boundary. */
  readonly injectTimeMs: number;
}

/** Reads one case directory. Injected so a test can hand the builder a fixture instead of a corpus. */
export type BandSourceLoader = (dirPath: string) => BandSource;

/** One cell's band and the evidence it was estimated from. */
export interface CellBand {
  /** The profile the engine reads. Never empty — see the module doc's refusal. */
  readonly profile: FaultFreeProfile;
  /** What the band was counted from, printed on the run's console and quoted by its artifacts. */
  readonly coverage: CellBandCoverage;
}

/** How much evidence a cell's band rests on. */
export interface CellBandCoverage {
  /** The cell's key, `System:SUITE`, as the runner spells it. */
  readonly cell: string;
  /** Case directories read. */
  readonly cases: number;
  /**
   * Cases whose anchor placed a pre-segment inside their own telemetry, i.e. the windows that could
   * contribute. A case whose anchor is absent (`<= 0`) contributes nothing and is counted here rather than
   * silently dropped: `windows - anchored` is the cell's unusable population.
   */
  readonly anchored: number;
  /** Services the band carries at least one channel for. */
  readonly services: number;
  /** Channels published, summed over services. */
  readonly channels: number;
  /** The most windows any one channel was counted over — the band's resolution. */
  readonly resolution: number;
}

/**
 * Estimate one band per cell from the cells' own pre-segments.
 *
 * The cases are consumed through a GENERATOR, one directory at a time, because a cell's parsed metrics are
 * gigabytes while the band they produce is a few hundred numbers: the builder holds one case, not a cell.
 *
 * @param cells - Cell key → the case directories of that cell, in the order the corpus walk gave them.
 * @param load - Reads one case directory.
 * @param options - The profile's floor and band width, forwarded to the estimator unchanged.
 * @returns One band per cell, keyed as the input was.
 * @throws When there is no cell, when a cell names no case, or when a cell's band carries no channel.
 */
export function buildCellBands(
  cells: ReadonlyMap<string, readonly string[]>,
  load: BandSourceLoader,
  options: FaultFreeProfileOptions = {},
): Map<string, CellBand> {
  if (cells.size === 0) {
    throw new Error('fault-free band: no cell to estimate a band for');
  }

  const bands = new Map<string, CellBand>();
  for (const [cell, dirs] of cells) {
    if (dirs.length === 0) {
      throw new Error(`fault-free band: cell ${cell} names no case directory`);
    }
    let anchored = 0;
    const observations = (function* (): Generator<{
      readonly metrics: MetricMap;
      readonly injectTimeMs: number;
    }> {
      for (const dir of dirs) {
        const source = load(dir);
        // Counted BEFORE the estimator's own filter, because the two populations differ: an anchored case
        // can still fall below the sample floor, and a reader who saw only the profile's window counts
        // could not tell a cell of short pre-segments from a cell of unusable anchors.
        if (source.injectTimeMs > 0) anchored += 1;
        yield { metrics: source.metrics, injectTimeMs: source.injectTimeMs };
      }
    })();

    const profile = buildFaultFreeProfile(observations, options);
    let services = 0;
    let channels = 0;
    let resolution = 0;
    for (const byLabel of profile.values()) {
      services += 1;
      channels += byLabel.size;
      for (const channel of byLabel.values()) {
        if (channel.windows > resolution) resolution = channel.windows;
      }
    }
    if (channels === 0) {
      throw new Error(
        `fault-free band: cell ${cell} published no channel from ${dirs.length} cases ` +
          `(${anchored} anchored) — the pass would run against an empty map and publish the ` +
          `control's order under a line that says it was measured`,
      );
    }
    bands.set(cell, {
      profile,
      coverage: { cell, cases: dirs.length, anchored, services, channels, resolution },
    });
  }
  return bands;
}

/**
 * The coverage line a run prints, one row per cell.
 *
 * One line rather than one per cell, because the artifact's reader compares cells: a band whose resolution
 * is 3 windows on one cell and 125 on another is two different qualities of evidence, and only a table
 * beside itself makes that visible.
 *
 * @param bands - The bands a run built, in cell order.
 * @returns The line, or the empty string when there are no bands.
 */
export function formatBandCoverage(bands: ReadonlyMap<string, CellBand>): string {
  if (bands.size === 0) return '';
  const rows = [...bands.values()].map(
    ({ coverage }) =>
      `${coverage.cell} ${coverage.cases}c/${coverage.anchored}a ` +
      `${coverage.services}svc/${coverage.channels}ch/${coverage.resolution}w`,
  );
  return `Fault-free band (per cell): ${rows.join(', ')}`;
}
