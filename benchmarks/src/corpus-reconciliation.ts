/**
 * FSE-072 corpus reconciliation.
 *
 * ## Why this module exists (`docs-repository:the pre-registration record)
 *
 * The programme has scored 1 422 RCABench FSE'26 cases since 546. The FSE-072 record declares
 * 1 430 validated cases from the same archive. Two corpora that claim the same datapack identity
 * can only be compared by reconciling them id by id: what the archive has that the local set
 * does not (the residual), what the local set has that the archive does not, and whether every
 * shared case carries the same accepted-label set in both. A count difference (`1430 - 1422`)
 * is not evidence of anything until the difference is named.
 *
 * This module is a pure describer. It never repairs a label, never drops a case and never
 * declares a winner: it returns the two difference lists (sorted by id) and the label mismatches
 * (sorted by id, carrying both raw accepted arrays), plus a deterministic digest so a
 * reconciliation can be pinned like a reading.
 *
 * @module benchmarks/corpus-reconciliation
 */

import { createHash } from 'node:crypto';

/** One case of a corpus: its datapack identity and its accepted root-cause label(s). */
export interface CorpusCase {
  /** The datapack identifier, unique within one corpus. */
  readonly datapack: string;
  /** The accepted root-cause service(s) for the case, as declared by that corpus. */
  readonly accepted: readonly string[];
}

/** One shared case whose accepted-label sets differ between the two corpora. */
export interface LabelMismatch {
  /** The datapack identifier. */
  readonly datapack: string;
  /** The local accepted array as given. */
  readonly local: readonly string[];
  /** The archive accepted array as given. */
  readonly archive: readonly string[];
}

/** The outcome of `reconcileCorpus`. */
export interface CorpusReconciliation {
  /** Number of cases in the archive set. */
  readonly archiveCount: number;
  /** Number of cases in the local set. */
  readonly localCount: number;
  /** Number of cases present in both sets. */
  readonly commonCount: number;
  /** Archive-only datapack ids, sorted ascending. */
  readonly onlyArchive: readonly string[];
  /** Local-only datapack ids, sorted ascending. */
  readonly onlyLocal: readonly string[];
  /** Shared cases whose accepted-label sets differ, sorted by datapack. */
  readonly labelMismatches: readonly LabelMismatch[];
}

/** Normalise one accepted label: trim, lower-case. */
function normaliseLabel(label: string): string {
  return label.trim().toLowerCase();
}

/** The canonical accepted-label set: normalised, deduplicated, sorted. */
function labelSet(accepted: readonly string[]): string {
  const unique = new Set(accepted.map(normaliseLabel));
  return [...unique].sort().join('\u0000');
}

/** Index one corpus by datapack id, rejecting a duplicate id by name. */
function indexCorpus(
  cases: readonly CorpusCase[],
  side: 'local' | 'archive',
): Map<string, CorpusCase> {
  const index = new Map<string, CorpusCase>();
  for (const one of cases) {
    if (index.has(one.datapack)) {
      throw new Error(`Duplicate datapack id in ${side}: ${one.datapack}`);
    }
    index.set(one.datapack, one);
  }
  return index;
}

/**
 * Reconcile a local corpus against an archive corpus by datapack id.
 *
 * Throws `Duplicate datapack id in local: <id>` / `Duplicate datapack id in archive: <id>` on the
 * first duplicate of either side. Every difference is reported: archive-only ids, local-only ids
 * and shared cases whose accepted sets differ after normalisation (trim, lower-case, set).
 * Labels of one-sided cases are never compared; a case only on one side is a difference of
 * membership, not of label.
 */
export function reconcileCorpus(
  local: readonly CorpusCase[],
  archive: readonly CorpusCase[],
): CorpusReconciliation {
  const localIndex = indexCorpus(local, 'local');
  const archiveIndex = indexCorpus(archive, 'archive');

  const onlyArchive: string[] = [];
  const onlyLocal: string[] = [];
  const mismatches = new Map<string, LabelMismatch>();
  let commonCount = 0;

  for (const [datapack, localCase] of localIndex) {
    const archiveCase = archiveIndex.get(datapack);
    if (archiveCase === undefined) {
      onlyLocal.push(datapack);
      continue;
    }
    commonCount += 1;
    if (labelSet(localCase.accepted) !== labelSet(archiveCase.accepted)) {
      mismatches.set(datapack, {
        datapack,
        local: [...localCase.accepted],
        archive: [...archiveCase.accepted],
      });
    }
  }
  for (const datapack of archiveIndex.keys()) {
    if (!localIndex.has(datapack)) onlyArchive.push(datapack);
  }

  onlyArchive.sort();
  onlyLocal.sort();
  // A Map keyed by datapack has an insertion order, and default string sort is code-unit ordering,
  // so the mismatch list is sorted by datapack without a hand-written comparator.
  const labelMismatches = [...mismatches.keys()]
    .sort()
    .map((datapack) => mismatches.get(datapack)!);

  return {
    archiveCount: archiveIndex.size,
    localCount: localIndex.size,
    commonCount,
    onlyArchive,
    onlyLocal,
    labelMismatches,
  };
}

/**
 * A deterministic sha256 over the reconciliation's canonical JSON.
 *
 * The field order is fixed here (not taken from the object's key order) so equal reconciliations
 * built from different insertion orders share one digest, while any change to a count, a
 * difference id, a mismatch's raw arrays or their order changes it.
 */
export function reconciliationDigest(result: CorpusReconciliation): string {
  const canonical = JSON.stringify({
    archiveCount: result.archiveCount,
    localCount: result.localCount,
    commonCount: result.commonCount,
    onlyArchive: [...result.onlyArchive],
    onlyLocal: [...result.onlyLocal],
    labelMismatches: result.labelMismatches.map((one) => ({
      datapack: one.datapack,
      local: [...one.local],
      archive: [...one.archive],
    })),
  });
  return createHash('sha256').update(canonical).digest('hex');
}
