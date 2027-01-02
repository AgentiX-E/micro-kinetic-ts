/**
 * Re-score OPS-Lite's CAUSAL PROCESS ground truth against a deterministic engine's ranking.
 *
 * ## Why this exists
 *
 * OpenRCA 2.0 (arXiv:2606.27154) ships, for each of its 500 cases, a PAVE-verified causal propagation graph
 * (`causal_graph.json`): the root-cause components, the verified source→target edges connecting the cause to
 * the observed alarms, and the component→service map. Its own reading of 11 frontier LLMs is a three-rung
 * ladder — exact root-cause set **20.7 %**, at least one correct root-cause service **76.0 %**, and a correct
 * service **grounded** in a verified propagation path **61.5 %**. Outcome-only scoring hides the gap between
 * the last two: a diagnosis can name the right service with no path to the symptom (an "ungrounded diagnosis").
 *
 * The engine under test is deterministic and emits a ranking, not a drawn graph, so the scorer reads what the
 * engine actually publishes — its `ranked` service order — and asks the three same questions against the same
 * ground truth. This is a SECOND reader of an artifact, never an engine: it does not re-rank, does not call a
 * model, and scores at ¥0. Every defective row is COUNTED, not dropped, so a missing graph or ranking lowers
 * the average instead of quietly raising it.
 *
 * @module benchmarks/ops-lite-process-score
 */

/** A verified causal edge, as PAVE writes it (`service|` or `span|` component ids). */
export interface ProcessEdge {
  readonly source: string;
  readonly target: string;
}

/** The subset of a raw PAVE `causal_graph.json` this scorer reads. */
export interface RawCausalGraph {
  readonly case_name?: string;
  readonly root_causes?: readonly { readonly component?: string }[];
  readonly alarm_nodes?: readonly { readonly component?: string }[];
  readonly component_to_service?: Readonly<Record<string, string>>;
  readonly edges?: readonly { readonly source?: string; readonly target?: string }[];
}

/**
 * Narrow a raw PAVE artifact to the scorer's schema.
 *
 * Missing arrays become empty (a case with no verified graph is a defect to COUNT downstream, not an exception
 * to throw here). Components that are not strings are skipped, so a partially written artifact degrades to a
 * smaller graph rather than crashing a whole 500-case run.
 */
export function parseCausalGraph(raw: RawCausalGraph): ProcessGroundTruth {
  const rootComponents = (raw.root_causes ?? [])
    .map((r) => r.component)
    .filter((c): c is string => typeof c === 'string');
  const alarmComponents = (raw.alarm_nodes ?? [])
    .map((a) => a.component)
    .filter((c): c is string => typeof c === 'string');
  const edges = (raw.edges ?? [])
    .filter(
      (e): e is { source: string; target: string } =>
        typeof e.source === 'string' && typeof e.target === 'string',
    )
    .map((e) => ({ source: e.source, target: e.target }));
  return {
    rootComponents,
    alarmComponents,
    componentToService: raw.component_to_service ?? {},
    edges,
  };
}

/** The PAVE ground truth this scorer consumes, already narrowed to the fields it reads. */
export interface ProcessGroundTruth {
  readonly rootComponents: readonly string[];
  readonly componentToService: Readonly<Record<string, string>>;
  readonly edges: readonly ProcessEdge[];
  /** Observed-alarm components; when absent, path reachability is undefined and scores false. */
  readonly alarmComponents?: readonly string[];
}

/** One case: the engine's ranking beside the case's PAVE ground truth. */
export interface ProcessCase {
  readonly datapack: string;
  readonly ranked: readonly string[];
  readonly gt: ProcessGroundTruth;
}

/** The three OpenRCA 2.0 rungs plus the integrity counters. */
export interface ProcessScore {
  readonly cases: number;
  /** Top-1 service set equals the WHOLE root-cause service set (OpenRCA 2.0 EM, published 20.7 %). */
  readonly rootExactMatch: number;
  /** Any ranked service is a root-cause service (published AnySvc 76.0 %). */
  readonly anyRoot: number;
  /** A hit root also EMITS a verified edge — the grounded rung (published 61.5 %). */
  readonly grounded: number;
  /** A hit root reaches a declared alarm along verified service edges. */
  readonly pathReachability: number;
  readonly emptyRanking: number;
  readonly missingRoots: number;
  readonly missingGraphs: number;
}

/**
 * Project a PAVE component id onto a service id.
 *
 * `service|profile` names the service directly; `span|profile::db` is resolved through the case's own
 * `component_to_service` map, falling back to the span prefix before `::`. An id in neither grammar returns
 * the empty string, which callers treat as "cannot place" rather than guessing a service.
 */
export function projectComponentToService(
  component: string,
  map: Readonly<Record<string, string>>,
): string {
  if (component.startsWith('service|')) return component.slice('service|'.length);
  if (component.startsWith('span|')) {
    const mapped = map[component];
    if (mapped !== undefined && mapped.length > 0) return mapped;
    const rest = component.slice('span|'.length);
    const sep = rest.indexOf('::');
    return sep >= 0 ? rest.slice(0, sep) : rest;
  }
  if (component.startsWith('container|')) {
    // PAVE roots a fault at a container ~149 times in OPS-Lite; the case's own component_to_service is the
    // authority that names its service. Without a map entry the container id cannot be sliced safely, so it
    // stays unplaceable rather than guessing `hotel-reserv-geo` -> `geo` by a fragile naming convention.
    const mapped = map[component];
    return mapped !== undefined && mapped.length > 0 ? mapped : '';
  }
  return '';
}

/** Project verified PAVE edges onto service-level edges, dropping self-loops inside one service. */
export function verifiedServiceEdges(gt: ProcessGroundTruth): ProcessEdge[] {
  const out: ProcessEdge[] = [];
  for (const edge of gt.edges) {
    const source = projectComponentToService(edge.source, gt.componentToService);
    const target = projectComponentToService(edge.target, gt.componentToService);
    if (source.length === 0 || target.length === 0 || source === target) continue;
    out.push({ source, target });
  }
  return out;
}

/** The distinct root-cause SERVICE ids of a case. */
function rootServices(gt: ProcessGroundTruth): Set<string> {
  const roots = new Set<string>();
  for (const component of gt.rootComponents) {
    const service = projectComponentToService(component, gt.componentToService);
    if (service.length > 0) roots.add(service);
  }
  return roots;
}

/**
 * OpenRCA 2.0 exact match. The engine publishes a single Top-1 service; the rung is credited only when that
 * one service IS the whole root set — i.e. exactly one root, named first. A hybrid case with two roots cannot
 * be an exact match from a single Top-1, which is the honest reading of an engine that emits one answer.
 */
export function rootExactMatch(row: ProcessCase): boolean {
  const roots = rootServices(row.gt);
  const top1 = row.ranked[0];
  if (roots.size === 0 || top1 === undefined) return false;
  return roots.size === 1 && roots.has(top1);
}

/** The 76.0 % rung: any ranked service is one of the root-cause services. */
export function rootHitRate(row: ProcessCase): boolean {
  const roots = rootServices(row.gt);
  if (roots.size === 0) return false;
  return row.ranked.some((service) => roots.has(service));
}

/**
 * The 61.5 % rung: a hit root is GROUNDED — it emits at least one verified edge. A root that is merely named,
 * or that only RECEIVES propagation, has no verified path from itself to a symptom and is not grounded.
 */
export function groundedRate(row: ProcessCase): boolean {
  const roots = rootServices(row.gt);
  if (roots.size === 0) return false;
  const emitters = new Set(verifiedServiceEdges(row.gt).map((edge) => edge.source));
  return row.ranked.some((service) => roots.has(service) && emitters.has(service));
}

/**
 * Path reachability: starting from a ranked root service, a declared alarm is reachable along verified
 * service edges. The start node itself is NOT an alarm — at least one edge must be traversed, so a root that
 * is also the only alarm does not count. No declared alarms means undefined reachability, scored false.
 */
export function pathReachability(row: ProcessCase): boolean {
  const roots = rootServices(row.gt);
  const alarms = new Set<string>();
  for (const component of row.gt.alarmComponents ?? []) {
    const service = projectComponentToService(component, row.gt.componentToService);
    if (service.length > 0) alarms.add(service);
  }
  if (roots.size === 0 || alarms.size === 0) return false;

  const adjacency = new Map<string, string[]>();
  for (const edge of verifiedServiceEdges(row.gt)) {
    const list = adjacency.get(edge.source);
    if (list) list.push(edge.target);
    else adjacency.set(edge.source, [edge.target]);
  }
  const starts = row.ranked.filter((service) => roots.has(service));
  const seen = new Set<string>();
  const queue = [...starts];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of adjacency.get(current) ?? []) {
      if (seen.has(next)) continue;
      if (alarms.has(next)) return true;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

/** Aggregate the three rungs over every row, counting defective rows instead of dropping them. */
export function scoreProcess(rows: readonly ProcessCase[]): ProcessScore {
  const count = rows.length;
  if (count === 0) {
    return {
      cases: 0,
      rootExactMatch: 0,
      anyRoot: 0,
      grounded: 0,
      pathReachability: 0,
      emptyRanking: 0,
      missingRoots: 0,
      missingGraphs: 0,
    };
  }
  let em = 0;
  let any = 0;
  let grounded = 0;
  let reach = 0;
  let emptyRanking = 0;
  let missingRoots = 0;
  let missingGraphs = 0;
  for (const row of rows) {
    if (row.ranked.length === 0) emptyRanking += 1;
    if (rootServices(row.gt).size === 0) missingRoots += 1;
    if (row.gt.edges.length === 0 && row.gt.rootComponents.length === 0) missingGraphs += 1;
    if (rootExactMatch(row)) em += 1;
    if (rootHitRate(row)) any += 1;
    if (groundedRate(row)) grounded += 1;
    if (pathReachability(row)) reach += 1;
  }
  return {
    cases: count,
    rootExactMatch: em / count,
    anyRoot: any / count,
    grounded: grounded / count,
    pathReachability: reach / count,
    emptyRanking,
    missingRoots,
    missingGraphs,
  };
}

/** A fixed-width percentage for the console table. */
export function formatProcessPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Render the rung table with the published 11-LLM band beside it. */
export function formatProcessScore(score: ProcessScore): string {
  return [
    `OPS-Lite causal process re-score: ${score.cases} cases`,
    `  Root EM     ${formatProcessPct(score.rootExactMatch)}`,
    `  AnyRoot     ${formatProcessPct(score.anyRoot)}`,
    `  Grounded    ${formatProcessPct(score.grounded)}`,
    `  Path reach  ${formatProcessPct(score.pathReachability)}`,
    `  empty ranking ${score.emptyRanking}  missing roots ${score.missingRoots}  missing graphs ${score.missingGraphs}`,
    `  published band (11 LLMs): Root EM 20.7%  AnyRoot 76.0%  Grounded 61.5%`,
  ].join('\n');
}
