/**
 * Collision-history-molecule reader of the OPS-Lite causal-process artifact.
 *
 * ## Why a third reader exists — and what defect it exposes
 *
 * Iterations 394/395 (`ops-lite-process-score.ts`, `ops-lite-root-set-score.ts`) project every PAVE
 * component onto a SERVICE id before scoring. That projection drops every intra-service component edge —
 * 9 549 of them across the real 455-case corpus — and it computes "grounded" from service-level emitters.
 * A diagnosis is credited grounded when a *sibling* component of the root service emits a verified edge,
 * even though the root component itself has no verified path. That is a FLAT reading.
 *
 * Yu Deng's Fields-medal machinery (Deng, Hani, Ma; Annals of Mathematics, 2024/2025) does the opposite:
 * a collision-history MOLECULE keeps each particle's identity through the whole history, and the cutting
 * algorithm fragments a long history into short admissible pieces while recollision cycles cancel in the
 * Boltzmann–Grad limit. This is a bounded analogy here, not a theorem about microservices, but it gives a
 * precise, falsifiable reading the flat scorer cannot express:
 *
 *   - `moleculeGrounded`      — the ranked ROOT COMPONENT itself emits a verified edge (identity kept);
 *   - `moleculeReachability`  — that component reaches a declared alarm along component edges (BFS);
 *   - `cycleEdges`            — back edges of the component graph = recollision cycles;
 *   - `acyclicMoleculeReachability` — cancel those cycles, then re-run reachability;
 *   - `admissibleSegments`    — cut the propagation into single-hop verified segments (the cutting view).
 *
 * This is a SECOND/THIRD reader of a frozen artifact: it never re-ranks, never calls a model, and is scored
 * at ¥0. Every defective row (no roots, no ranking, no graph) is COUNTED as a miss, never dropped. The
 * flat and molecule readings are published side by side; the molecule number is a STRICTER diagnostic
 * quality lens, NOT a claim that the engine regressed and NOT a replacement for the paper's service score.
 *
 * @module benchmarks/ops-lite-molecule-score
 */

import type { ProcessEdge, ProcessGroundTruth } from './ops-lite-process-score.js';

/** One case: the engine's ranked services beside the case's PAVE ground truth. */
export interface MoleculeCase {
  readonly datapack: string;
  readonly ranked: readonly string[];
  readonly gt: ProcessGroundTruth;
}

/**
 * Project a PAVE component id onto a service id (mirrors the process scorer's grammar exactly, so a
 * molecule case and a flat case are joined on the same service vocabulary).
 */
function toService(component: string, map: Readonly<Record<string, string>>): string {
  if (component.startsWith('service|')) return component.slice('service|'.length);
  if (component.startsWith('span|')) {
    const mapped = map[component];
    if (mapped !== undefined && mapped.length > 0) return mapped;
    const rest = component.slice('span|'.length);
    const sep = rest.indexOf('::');
    return sep >= 0 ? rest.slice(0, sep) : rest;
  }
  if (component.startsWith('container|')) {
    const mapped = map[component];
    return mapped !== undefined && mapped.length > 0 ? mapped : '';
  }
  return '';
}

/**
 * The component-level collision-history graph: every verified edge with both endpoints a non-empty
 * component id, minus identity self-loops (a collision needs two distinct molecules). Unlike the flat
 * scorer, intra-service component edges are KEPT — they are real collision history.
 */
export function componentEdges(gt: ProcessGroundTruth): ProcessEdge[] {
  const out: ProcessEdge[] = [];
  for (const edge of gt.edges) {
    if (edge.source.length === 0 || edge.target.length === 0) continue;
    if (edge.source === edge.target) continue;
    out.push({ source: edge.source, target: edge.target });
  }
  return out;
}

/**
 * Root components whose service the engine actually ranked. A root component only counts as a molecule
 * the engine surfaced if its projected service appears in `ranked`; an unplaceable root is excluded.
 */
export function rankedRootComponents(row: MoleculeCase): string[] {
  const ranked = new Set(row.ranked);
  const out: string[] = [];
  for (const component of row.gt.rootComponents) {
    const service = toService(component, row.gt.componentToService);
    if (service.length === 0) continue;
    if (!ranked.has(service)) continue;
    out.push(component);
  }
  return out;
}

/**
 * Molecule-grounded: at least one ranked root COMPONENT emits a verified component edge. This is strict —
 * a sibling component emitting does not count — and is the identity-keeping analogue of OpenRCA 2.0's
 * grounded rung.
 */
export function moleculeGrounded(row: MoleculeCase): boolean {
  const roots = rankedRootComponents(row);
  if (roots.length === 0) return false;
  const emitters = new Set(componentEdges(row.gt).map((edge) => edge.source));
  return roots.some((component) => emitters.has(component));
}

/**
 * Build the component adjacency in insertion order (the order PAVE wrote the edges), so BFS and DFS are
 * deterministic regardless of hash-map iteration.
 */
function adjacency(gt: ProcessGroundTruth): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const edge of componentEdges(gt)) {
    const list = out.get(edge.source);
    if (list) list.push(edge.target);
    else out.set(edge.source, [edge.target]);
  }
  return out;
}

/** The distinct alarm components of a case. */
function alarmSet(gt: ProcessGroundTruth): Set<string> {
  const alarms = new Set<string>();
  for (const component of gt.alarmComponents ?? []) {
    if (component.length > 0) alarms.add(component);
  }
  return alarms;
}

/**
 * Molecule reachability: from a ranked root component, a declared alarm component is reachable along
 * verified component edges. The start itself is not an alarm — at least one edge must be traversed.
 */
export function moleculeReachability(row: MoleculeCase): boolean {
  const roots = rankedRootComponents(row);
  const alarms = alarmSet(row.gt);
  if (roots.length === 0 || alarms.size === 0) return false;
  const adj = adjacency(row.gt);
  const seen = new Set<string>(roots);
  const queue: string[] = [...roots];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of adj.get(current) ?? []) {
      if (alarms.has(next)) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

/**
 * Back edges of the component graph, found by a deterministic three-colour DFS. A back edge closes a
 * recollision cycle; Deng's machinery shows such cycles cancel in the Boltzmann–Grad limit, so the
 * acyclic reader removes them before judging reachability.
 */
export function cycleEdges(gt: ProcessGroundTruth): ProcessEdge[] {
  const back: ProcessEdge[] = [];
  const colour = new Map<string, 0 | 1 | 2>(); // 0 = white, 1 = grey (on stack), 2 = black (finished)
  const visit = (node: string): void => {
    colour.set(node, 1);
    for (const next of adjacency(gt).get(node) ?? []) {
      const state = colour.get(next) ?? 0;
      if (state === 1) back.push({ source: node, target: next });
      else if (state === 0) visit(next);
    }
    colour.set(node, 2);
  };
  for (const node of adjacency(gt).keys()) {
    if ((colour.get(node) ?? 0) === 0) visit(node);
  }
  return back;
}

/**
 * Reachability after recollision cancellation: drop every back edge, then run molecule BFS. Keeps a
 * legitimate forward path while refusing a path that exists only through a cycle.
 */
export function acyclicMoleculeReachability(row: MoleculeCase): boolean {
  const roots = rankedRootComponents(row);
  const alarms = alarmSet(row.gt);
  if (roots.length === 0 || alarms.size === 0) return false;
  const cancelled = new Set(cycleEdges(row.gt).map((edge) => `${edge.source}\u0000${edge.target}`));
  const adj = new Map<string, string[]>();
  for (const edge of componentEdges(row.gt)) {
    if (cancelled.has(`${edge.source}\u0000${edge.target}`)) continue;
    const list = adj.get(edge.source);
    if (list) list.push(edge.target);
    else adj.set(edge.source, [edge.target]);
  }
  const seen = new Set<string>(roots);
  const queue: string[] = [...roots];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of adj.get(current) ?? []) {
      if (alarms.has(next)) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

/**
 * Cutting view: split the propagation into the shortest chain of single-hop verified segments from a
 * ranked root component to a declared alarm. Each returned edge is one admissible piece; undefined means
 * no admissible chain exists (unreachable, no alarms, or no ranked root). BFS deduplicates, so a cycle
 * cannot grow an infinite chain.
 */
export function admissibleSegments(row: MoleculeCase): ProcessEdge[] | undefined {
  const roots = rankedRootComponents(row);
  const alarms = alarmSet(row.gt);
  if (roots.length === 0 || alarms.size === 0) return undefined;
  const seen = new Set<string>(roots);
  const queue: { node: string; path: ProcessEdge[] }[] = roots.map((node) => ({ node, path: [] }));
  while (queue.length > 0) {
    const { node, path } = queue.shift()!;
    for (const edge of componentEdges(row.gt)) {
      if (edge.source !== node) continue;
      const next = edge.target;
      const extended = [...path, edge];
      if (alarms.has(next)) return extended;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push({ node: next, path: extended });
    }
  }
  return undefined;
}

/** Aggregate every molecule reading over a corpus, counting defective rows instead of dropping them. */
export interface MoleculeScore {
  readonly cases: number;
  readonly moleculeGrounded: number;
  readonly moleculeReachability: number;
  readonly acyclicReachability: number;
  readonly cycleCases: number;
  readonly fragmentedCases: number;
  readonly singleHopCases: number;
  readonly unreachableCases: number;
}

/** Aggregate the strict molecule rungs and the cycle/fragment census. */
export function scoreMolecules(rows: readonly MoleculeCase[]): MoleculeScore {
  const count = rows.length;
  if (count === 0) {
    return {
      cases: 0,
      moleculeGrounded: 0,
      moleculeReachability: 0,
      acyclicReachability: 0,
      cycleCases: 0,
      fragmentedCases: 0,
      singleHopCases: 0,
      unreachableCases: 0,
    };
  }
  let grounded = 0;
  let reach = 0;
  let acyclic = 0;
  let cycleCases = 0;
  let fragmented = 0;
  let singleHop = 0;
  let unreachable = 0;
  for (const row of rows) {
    if (moleculeGrounded(row)) grounded += 1;
    if (moleculeReachability(row)) reach += 1;
    if (acyclicMoleculeReachability(row)) acyclic += 1;
    if (cycleEdges(row.gt).length > 0) cycleCases += 1;
    const segments = admissibleSegments(row);
    if (segments === undefined) unreachable += 1;
    else if (segments.length >= 2) fragmented += 1;
    else singleHop += 1;
  }
  return {
    cases: count,
    moleculeGrounded: grounded / count,
    moleculeReachability: reach / count,
    acyclicReachability: acyclic / count,
    cycleCases,
    fragmentedCases: fragmented,
    singleHopCases: singleHop,
    unreachableCases: unreachable,
  };
}

/** A fixed-width percentage for the console table. */
export function formatMoleculePct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Render the molecule table beside the flat readings it is meant to be compared with. */
export function formatMoleculeScore(score: MoleculeScore): string {
  return [
    `OPS-Lite collision-history-molecule re-score: ${score.cases} cases`,
    `  Molecule grounded     ${formatMoleculePct(score.moleculeGrounded)}`,
    `  Molecule reach        ${formatMoleculePct(score.moleculeReachability)}`,
    `  Acyclic reach         ${formatMoleculePct(score.acyclicReachability)}`,
    `  cycle cases ${score.cycleCases}  fragmented cases ${score.fragmentedCases}  single-hop cases ${score.singleHopCases}  unreachable cases ${score.unreachableCases}`,
  ].join('\n');
}
