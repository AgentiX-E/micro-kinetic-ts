/**
 * Dataset-node aliases — the one place a corpus spelling is reconciled with a topology id.
 *
 * ## Why this exists
 *
 * The graph builder matched a topology edge only when BOTH endpoints appeared **verbatim** in the case's own
 * service set. That is the right rule for a corpus that spells its nodes the way the topology does, and RCAEval
 * does for OnlineBoutique (`frontend`) and SockShop (`front-end`). It does not for TrainTicket: every one of the
 * 245 TrainTicket cases in the 735-case corpus names the entry `ts-ui-dashboard`, and none names `ts-ui`. So the
 * 36 out-edges the topology declares for `ts-ui` were dropped in every case, and the entry — the node the corpus
 * says is the root in 1 421 of its 1 422 cases — was ring-connected as if it were an unknown service.
 *
 * ## The rule, stated so it cannot grow
 *
 * An alias exists when a dataset id is **absent** from the topology, ends in one of {@link DECORATED_SUFFIXES},
 * and the id left after stripping that one suffix **is** a topology id. Nothing else is an alias:
 *
 * - No fuzzy matching, no normalisation of case, separators or word order. A rule loose enough to map
 *   `ts-notification-service` onto `ts-verification-code-service` would connect nodes the corpus does not.
 * - One suffix, not a chain: `ts-ui-dashboard-dashboard` strips to `ts-ui-dashboard`, which is not a topology id,
 *   so it stays unresolved rather than collapsing twice.
 * - No merge: when the case carries BOTH spellings, the decorated one stays unresolved. Aliasing it would fold
 *   two measured nodes into one and delete a row from every per-node census.
 *
 * With one declared suffix two dataset ids cannot reach the same topology id (they would have to be equal), which
 * is why this module has no ambiguity branch — and why adding a second suffix is a decision that must add one.
 *
 * @module benchmarks/topology-aliases
 */

/**
 * Decorated suffixes a corpus may append to a topology id.
 *
 * `dashboard` is the only one with evidence: `ts-ui-dashboard` in 245 of 245 TrainTicket cases, against `ts-ui` in
 * the topology and in none of them. The FSE'26 loader states the same identity independently (`'ts-ui-dashboard':
 * [...]` in `packages/kinetic/src/benchmarks/loaders/fse26-loader.ts`), which is the second source that makes this
 * a fact about the corpus rather than a guess about it.
 */
const DECORATED_SUFFIXES = ['dashboard'] as const;

/** The result of reconciling one case's service set with one topology. */
export interface DatasetAliases {
  /** Dataset id → the topology id it decorates, for ids the topology does not name directly. */
  readonly aliases: ReadonlyMap<string, string>;
  /** Dataset ids the topology cannot name, after aliasing. These keep the ring-connect fallback. */
  readonly unresolved: readonly string[];
}

/**
 * Resolve the aliases a case's service set needs against a topology.
 *
 * @param datasetIds - The service ids the case's own telemetry names.
 * @param topologyIds - The ids the static topology declares.
 * @returns The alias map and the ids that remain unknown, in the order the case listed them.
 */
export function resolveDatasetAliases(
  datasetIds: readonly string[],
  topologyIds: ReadonlySet<string>,
): DatasetAliases {
  // Duplicates would otherwise be reported twice in `unresolved`; a service set is unique in practice, and a
  // public function should not depend on that.
  const present = new Set(datasetIds);
  const aliases = new Map<string, string>();
  const unresolved: string[] = [];

  for (const id of present) {
    if (topologyIds.has(id)) continue;
    const target = undecorate(id, topologyIds, present);
    if (target === null) unresolved.push(id);
    else aliases.set(id, target);
  }

  return { aliases, unresolved };
}

/**
 * Index a case's nodes by topology id, so an edge written in topology spelling can be emitted in corpus spelling.
 *
 * Unaliased ids index themselves, which is what makes this a drop-in for the membership test it replaces: with an
 * empty alias map the index is the identity and the emitted edges are byte-identical.
 *
 * @param datasetIds - The case's service ids.
 * @param aliases - The map {@link resolveDatasetAliases} produced for the same pair.
 * @returns Topology id → the case node id that stands for it.
 */
export function topologyNodeIndex(
  datasetIds: readonly string[],
  aliases: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const id of datasetIds) index.set(aliases.get(id) ?? id, id);
  return index;
}

/**
 * Strip one declared suffix, if doing so lands on a topology id the case does not already carry.
 *
 * @returns The topology id, or `null` when this id is not a decorated spelling of one.
 */
function undecorate(
  id: string,
  topologyIds: ReadonlySet<string>,
  present: ReadonlySet<string>,
): string | null {
  for (const suffix of DECORATED_SUFFIXES) {
    const tail = `-${suffix}`;
    if (!id.endsWith(tail)) continue;
    const candidate = id.slice(0, -tail.length);
    // `present.has(candidate)` is the no-merge rule: both spellings in one case means the canonical node is
    // already there, and aliasing would delete the other one.
    if (topologyIds.has(candidate) && !present.has(candidate)) return candidate;
  }
  return null;
}
