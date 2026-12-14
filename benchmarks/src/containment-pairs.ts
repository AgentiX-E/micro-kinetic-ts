/**
 * The containment sweep's PAIR CENSUS for the golden half: what the pass decided about every adjacent pair, per case.
 *
 * ## The defect this closes, stated as the iteration that produced it
 *
 * The pass's third axis (`sourceScreen`) was dispatched on 2026-12-14 as a four-arm A/B and the screen arm read
 * **exactly** the control: 338 vs 338, nought gained, nought lost. That is two different findings wearing one
 * number — the screen refused nothing because every callee had left a reading of its own, or it refused nothing
 * because the corpus could not price any callee's own channels at all — and the artifact carried no row that could
 * tell them apart. A decision that leaves no trace is not a measurement, and an arm whose silence has two causes
 * cannot be read at all.
 *
 * ## Why a replay and not a second engine
 *
 * The runner's own record already carries the objects the engine produced: the case, the graph, the ranking and —
 * since this module's first reading — the list the relational passes were HANDED (`DiagnosedCaseRecord.passInput`).
 * The sweep is a PURE function of the graph's measurements and that order, so this module calls
 * `inspectContainmentOrder` on exactly those inputs and records what it returns. There is one implementation of the
 * rule and the artifact carries its arguments, which is the same construction `containment-replay.ts` uses on the
 * FSE'26 half.
 *
 * ## The order is the input, and reading the answer is the defect
 *
 * The first version of this module replayed over `DiagnosedCaseRecord.ranking`. That list is the pass's OUTPUT, and
 * the pass permutes it: an inverted pair sits in the correct order afterwards, and — when the inversion reversed the
 * direction of the call edge — `b → a` is not a call edge at all, so the pair is not even examined. Measured on the
 * four-arm dispatch of 2026-12-14: **zero inversions on all four arms, 159 of 375 cases reported `no-edge-pair`**,
 * on a corpus where the band arm moves **sixteen heads** against the no-band arm. A census of an answer is not a
 * census of an examination, and `no-order` is now a state of its own so that an engine which cannot report its pass
 * input cannot be mistaken for one whose pass examined nothing.
 *
 * ## What is here, and what is deliberately not
 *
 * One row per case: the configuration the sweep ran under (scale, screen, floor), whether the replay's order equals
 * the one the engine published, and one entry per adjacent pair that carried a call edge — the decision, the two
 * excursions, and the two own-channel surprises when the profile could price them. No accepted answer and no
 * fault label: a reader joins this to the run's per-case verdicts on `datapack`, so an arm cannot condition on the
 * answer it is being graded by.
 *
 * @module benchmarks/containment-pairs
 */

import { appendFileSync, writeFileSync } from 'node:fs';

/**
 * The record the pruner passes when a graph carries none, so the census walks the same rule the engine walked.
 *
 * Empty is not the same input as absent: absent means the pass never asks whether the interface failed, and every
 * measured pair it qualifies is `inverted`. Empty means the pass asks, finds no row for this edge, and — under the
 * shipped {@link DEFAULT_LICENSE_BY_EXCURSION} — falls through to the excursion licence, naming the pair
 * `excursion-licensed`. The two walks differ on the corpus, which is why the fallback is written down here rather
 * than left to the field's own optionality.
 *
 * The licence the census passes is the engine DEFAULT rather than a run's, and that is a fact about this half of
 * the corpus rather than a shortcut: `licenseByExcursion` has no golden-side dispatch field
 * (`dispatch-surface-census.test.ts`, `rcaeval: null`), so every artifact this instrument annotates was produced
 * under {@link DEFAULT_LICENSE_BY_EXCURSION}. A runner that gains the switch must thread it here in the same
 * change, or the census would describe a walk its own run never took.
 */
const NO_FAILED_INTERFACES: ReadonlyMap<string, unknown> = new Map();

import type { FaultPropagationGraph } from '../../packages/core/src/index.js';
import {
  DEFAULT_CONTAINMENT_MARGIN,
  DEFAULT_LICENSE_BY_EXCURSION,
  DEFAULT_MIN_CALLEE_EXCURSION,
  inspectContainmentOrder,
  type ContainmentDecision,
  type ContainmentScale,
  type SourceScreen,
} from '../../packages/tree/src/index.js';

/** One adjacent pair the sweep examined, with every number it decided on. */
export interface ContainmentPairCensusRow {
  readonly upper: string;
  readonly lower: string;
  readonly decision: ContainmentDecision;
  readonly upperExcursion?: number | undefined;
  readonly lowerExcursion?: number | undefined;
  /**
   * The callee's own-channel surprise, in nats — `0` is measured-and-quiet, absent is not-measured.
   *
   * The single number that separates the two readings of a silent screen arm, which is why the census carries it
   * even on arms whose screen is `off`: a reading taken afterwards must not need a third dispatch.
   */
  readonly lowerOwn?: number | undefined;
  readonly upperOwn?: number | undefined;
}

/** One case's row, apart from the key it is filed under. */
export interface ContainmentPairCensusBody {
  /** The unit and the screen the sweep ran under, recorded rather than inferred. */
  readonly scale: ContainmentScale;
  readonly screen: SourceScreen;
  /**
   * Why this case carries no pairs, when it carries none.
   *
   * `no-band` — the run had no fault-free profile, so the pass was silent for the reason every published artifact
   * is; `no-order` — the profile spoke and the engine could not report the list its passes were handed, so what the
   * pass examined is unknown; `no-edge-pair` — the profile spoke and no adjacent pair carried a call edge; absent —
   * the case has rows. Three reasons rather than one, because a reader who took them for the same silence would
   * count an unexamined case as an examination that found nothing.
   */
  readonly empty?: 'no-band' | 'no-order' | 'no-edge-pair' | undefined;
  /** One entry per adjacent pair that carried a call edge, in sweep order. */
  readonly pairs: readonly ContainmentPairCensusRow[];
}

/** One case's row. */
export interface ContainmentPairCensusCase extends ContainmentPairCensusBody {
  /** The case directory's name — the key the per-case verdict file joins on. */
  readonly datapack: string;
  /** The unit and the screen the sweep ran under, recorded rather than inferred. */
  readonly scale: ContainmentScale;
  readonly screen: SourceScreen;
  /**
   * Why this case carries no pairs, when it carries none.
   *
   * `no-band` — the run had no fault-free profile, so the pass was silent for the reason every published artifact
   * is; `no-order` — the profile spoke and the engine could not report the list its passes were handed, so what the
   * pass examined is unknown; `no-edge-pair` — the profile spoke and no adjacent pair carried a call edge; absent —
   * the case has rows. Three reasons rather than one, because a reader who took them for the same silence would
   * count an unexamined case as an examination that found nothing.
   */
  readonly empty?: 'no-band' | 'no-order' | 'no-edge-pair' | undefined;
  /** One entry per adjacent pair that carried a call edge, in sweep order. */
  readonly pairs: readonly ContainmentPairCensusRow[];
}

/** What the sweep needs from the case, beyond the graph. */
export interface ContainmentPairCensusInput {
  readonly graph: FaultPropagationGraph;
  /**
   * The order the containment pass RECEIVED — `DiagnosedCaseRecord.passInput`.
   *
   * Not the published ranking. The pass permutes the list it is handed, so a replay over `ranking` examines its own
   * answer: the inverted pair now sits in the correct order (and, when the inversion reversed the direction of the
   * call edge, is not an adjacent caller/callee pair at all, so it vanishes from the examination). The first version
   * of this module passed `ranking` and read **zero inversions on all four arms of a corpus where the pass had moved
   * sixteen heads** — which is why the field is required and its absence is a named state rather than a fallback.
   */
  readonly passInput: readonly string[] | undefined;
  readonly scale: ContainmentScale;
  readonly screen: SourceScreen;
}

/**
 * Re-walk the containment sweep over one case's graph and record every pair it examined.
 *
 * The graph is the ONLY source of the five inputs, so a census cannot disagree with the pass that ran: the
 * excursions, the departures, the own-channel surprises and the failed interfaces were all measured when the graph
 * was built, and the ranking is what `analyze` published.
 *
 * @param input - The case's graph, the published ranking, and the configuration the sweep ran under.
 * @returns The case's row, with `empty` set when there were no pairs to record.
 */
export function containmentPairCensus(
  input: ContainmentPairCensusInput,
): ContainmentPairCensusBody {
  const { graph, scale, screen } = input;
  const base = { scale, screen };
  const excursions = graph.containmentExcursions;
  if (excursions === undefined) return { ...base, pairs: [], empty: 'no-band' };
  // The list the pass was HANDED. Absent is its own state: an engine that cannot report it leaves the sweep
  // unexplained, and substituting the published ranking would examine the answer instead of the examination.
  if (input.passInput === undefined) return { ...base, pairs: [], empty: 'no-order' };
  const sweep = inspectContainmentOrder({
    ranking: input.passInput.map((service) => ({ service })),
    edges: graph.callGraph.edges,
    excursions,
    ...(graph.containmentDepartures === undefined
      ? {}
      : { departures: graph.containmentDepartures }),
    comparisonScale: scale,
    margin: DEFAULT_CONTAINMENT_MARGIN,
    minCalleeExcursion: DEFAULT_MIN_CALLEE_EXCURSION,
    licenseByExcursion: DEFAULT_LICENSE_BY_EXCURSION,
    // The record is SUPPLIED even when it is empty, which is the difference between "the record exists and this
    // edge is not in it" — a pair the record did not license, which the shipped licence then asks about — and
    // "there is no record" (the ruled-out arm). The pruner passes the same `?? NO_FAILED_INTERFACES` fallback, so
    // a census that omitted it would walk a different rule from the pass it is a census of, and would report
    // `inverted` where the engine published `excursion-licensed`.
    failingEdges: graph.failedInterfaces ?? NO_FAILED_INTERFACES,
    ...(screen === 'off' || graph.containmentOwnSurprises === undefined
      ? {}
      : { sourceScreen: screen, ownSurprises: graph.containmentOwnSurprises }),
  });
  const pairs = sweep.verdicts.map((verdict) => {
    const lowerOwn = graph.containmentOwnSurprises?.get(verdict.lower);
    const upperOwn = graph.containmentOwnSurprises?.get(verdict.upper);
    return {
      upper: verdict.upper,
      lower: verdict.lower,
      decision: verdict.decision,
      ...(verdict.upperExcursion === undefined ? {} : { upperExcursion: verdict.upperExcursion }),
      ...(verdict.lowerExcursion === undefined ? {} : { lowerExcursion: verdict.lowerExcursion }),
      ...(upperOwn === undefined ? {} : { upperOwn }),
      ...(lowerOwn === undefined ? {} : { lowerOwn }),
    };
  });
  return { ...base, ...(pairs.length === 0 ? { empty: 'no-edge-pair' as const } : {}), pairs };
}

/** One JSON line, in a stable key order so two runs of one corpus diff cleanly. */
export function formatContainmentPairLine(row: ContainmentPairCensusCase): string {
  return JSON.stringify(row);
}

/**
 * The sink: one line per case, appended as the walk proceeds.
 *
 * Appended rather than accumulated, for the reason the term dump appends: a corpus walk can be cut short by a
 * runner, and a census that only wrote at the end would lose the cases that had already been read.
 */
export class ContainmentPairDump {
  readonly #path: string;
  #rows = 0;

  /**
   * @param path - Where the ndjson is written. Truncated at construction, so a stale file cannot be mistaken for
   *   this run's.
   */
  constructor(path: string) {
    this.#path = path;
    // Truncate rather than touch: `appendFileSync(path, '')` writes nothing, so a stale artifact of the same name
    // would survive and a reader would take a previous run's cases for this one's.
    writeFileSync(path, '');
  }

  /**
   * Record one case.
   *
   * @param datapack - The case's directory name.
   * @param input - Its graph, the published ranking, and the sweep's configuration.
   */
  record(datapack: string, input: ContainmentPairCensusInput): void {
    const row: ContainmentPairCensusCase = { datapack, ...containmentPairCensus(input) };
    appendFileSync(this.#path, `${formatContainmentPairLine(row)}\n`);
    this.#rows += 1;
  }

  /** How many cases have been written, for the banner. */
  get rows(): number {
    return this.#rows;
  }

  /** The path written to. */
  get path(): string {
    return this.#path;
  }
}
