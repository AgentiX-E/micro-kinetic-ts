/**
 * RED-first tests for the collision-history-molecule reader of the OPS-Lite causal-process artifact.
 *
 * The 394/395 scorers project every PAVE component onto a service id and DROP the component-level
 * collision history (9 549 intra-service edges on the real 455-case corpus). OpenRCA 2.0's grounded
 * rung is therefore credited when a *sibling* component of the root service emits a verified edge —
 * a flat reading, not Yu Deng's collision-history molecule, which keeps each particle's identity.
 * These tests pin the strict molecule reading, collision-cycle cancellation and admissible
 * fragmentation BEFORE the implementation exists, so the scorer cannot be shaped to fit its numbers.
 *
 * @module benchmarks/__tests__/ops-lite-molecule-score.test
 */

import { describe, expect, it } from 'vitest';

import {
  acyclicMoleculeReachability,
  admissibleSegments,
  componentEdges,
  cycleEdges,
  formatMoleculeScore,
  moleculeGrounded,
  moleculeReachability,
  rankedRootComponents,
  scoreMolecules,
  type MoleculeCase,
} from '../src/ops-lite-molecule-score.js';
import type { ProcessEdge, ProcessGroundTruth } from '../src/ops-lite-process-score.js';

function gt(overrides: Partial<ProcessGroundTruth> = {}): ProcessGroundTruth {
  return {
    rootComponents: [],
    alarmComponents: [],
    componentToService: {},
    edges: [],
    ...overrides,
  };
}

function row(overrides: Partial<MoleculeCase> = {}): MoleculeCase {
  return { datapack: 'case-1', ranked: [], gt: gt(), ...overrides };
}

function edge(source: string, target: string): ProcessEdge {
  return { source, target };
}

describe('componentEdges — the collision-history molecule keeps component identity', () => {
  it('keeps a valid directed component edge', () => {
    expect(componentEdges(gt({ edges: [edge('service|a', 'service|b')] }))).toEqual([
      edge('service|a', 'service|b'),
    ]);
  });

  it('drops an empty source (an unplaceable component cannot carry collision history)', () => {
    expect(componentEdges(gt({ edges: [edge('', 'service|b')] }))).toEqual([]);
  });

  it('drops an empty target', () => {
    expect(componentEdges(gt({ edges: [edge('service|a', '')] }))).toEqual([]);
  });

  it('drops an identity self-loop (a collision needs two distinct molecules)', () => {
    expect(componentEdges(gt({ edges: [edge('service|a', 'service|a')] }))).toEqual([]);
  });

  it('preserves input order and rejects nothing else', () => {
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('', 'x'), edge('c', 'a')];
    expect(componentEdges(gt({ edges }))).toEqual([edge('a', 'b'), edge('b', 'c'), edge('c', 'a')]);
  });
});

describe('rankedRootComponents — a root component counts only if its service was ranked', () => {
  it('matches a service| root directly', () => {
    const g = gt({ rootComponents: ['service|a'] });
    expect(rankedRootComponents(row({ ranked: ['a', 'b'], gt: g }))).toEqual(['service|a']);
  });

  it('matches a span| root through component_to_service', () => {
    const g = gt({
      rootComponents: ['span|a::db'],
      componentToService: { 'span|a::db': 'a' },
    });
    expect(rankedRootComponents(row({ ranked: ['a'], gt: g }))).toEqual(['span|a::db']);
  });

  it('matches a span| root by its prefix when no map entry exists', () => {
    const g = gt({ rootComponents: ['span|a::db'] });
    expect(rankedRootComponents(row({ ranked: ['a'], gt: g }))).toEqual(['span|a::db']);
  });

  it('falls back to the span prefix when the map entry is an empty string', () => {
    const g = gt({
      rootComponents: ['span|a::db'],
      componentToService: { 'span|a::db': '' },
    });
    expect(rankedRootComponents(row({ ranked: ['a'], gt: g }))).toEqual(['span|a::db']);
  });

  it('uses the whole span tail when there is no :: separator', () => {
    const g = gt({ rootComponents: ['span|solodb'] });
    expect(rankedRootComponents(row({ ranked: ['solodb'], gt: g }))).toEqual(['span|solodb']);
  });

  it('matches a container| root through component_to_service', () => {
    const g = gt({
      rootComponents: ['container|x'],
      componentToService: { 'container|x': 'a' },
    });
    expect(rankedRootComponents(row({ ranked: ['a'], gt: g }))).toEqual(['container|x']);
  });

  it('excludes a container| root whose map entry is empty', () => {
    const g = gt({
      rootComponents: ['container|x'],
      componentToService: { 'container|x': '' },
    });
    expect(rankedRootComponents(row({ ranked: ['a', 'x'], gt: g }))).toEqual([]);
  });

  it('excludes a root whose service is not ranked', () => {
    const g = gt({ rootComponents: ['service|z'] });
    expect(rankedRootComponents(row({ ranked: ['a'], gt: g }))).toEqual([]);
  });

  it('excludes an unplaceable root grammar', () => {
    const g = gt({ rootComponents: ['unknown|a'] });
    expect(rankedRootComponents(row({ ranked: ['a', 'unknown'], gt: g }))).toEqual([]);
  });
});

describe('moleculeGrounded — the root COMPONENT itself must emit a verified edge', () => {
  it('credits when the ranked root component emits', () => {
    const g = gt({
      rootComponents: ['service|a'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(moleculeGrounded(row({ ranked: ['a'], gt: g }))).toBe(true);
  });

  it('REFUTES a flat claim: a sibling emits but the root component does not', () => {
    // service-level would call this grounded (service 'a' emits); the molecule must not.
    const g = gt({
      rootComponents: ['service|a'],
      edges: [edge('span|a::db', 'service|b')],
      componentToService: { 'span|a::db': 'a' },
    });
    expect(moleculeGrounded(row({ ranked: ['a'], gt: g }))).toBe(false);
  });

  it('is false when no root component is ranked', () => {
    const g = gt({
      rootComponents: ['service|a'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(moleculeGrounded(row({ ranked: ['b'], gt: g }))).toBe(false);
  });

  it('is false with no verified edges', () => {
    const g = gt({ rootComponents: ['service|a'] });
    expect(moleculeGrounded(row({ ranked: ['a'], gt: g }))).toBe(false);
  });
});

describe('moleculeReachability — BFS from root components to alarm components', () => {
  it('credits a single-hop molecule path', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|b'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(true);
  });

  it('credits a multi-hop molecule path', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|c'],
      edges: [edge('service|a', 'service|b'), edge('service|b', 'service|c')],
    });
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(true);
  });

  it('does not count the root itself as an alarm without traversing an edge', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|a'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });

  it('is false when the alarm is unreachable', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|c'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });

  it('ignores an empty alarm component and deduplicates a diamond path', () => {
    // b is reached twice; the second sighting must be skipped by `seen`, not re-enqueued.
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['', 'service|z'],
      edges: [
        edge('service|a', 'service|b'),
        edge('service|a', 'service|c'),
        edge('service|b', 'service|d'),
        edge('service|c', 'service|d'),
      ],
    });
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });

  it('is false with no declared alarms', () => {
    const g = gt({
      rootComponents: ['service|a'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });

  it('handles an absent alarmComponents field (undefined, not just empty)', () => {
    const g: ProcessGroundTruth = {
      rootComponents: ['service|a'],
      componentToService: {},
      edges: [edge('service|a', 'service|b')],
    };
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });

  it('terminates on a cycle that does not reach an alarm', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|z'],
      edges: [edge('service|a', 'service|b'), edge('service|b', 'service|a')],
    });
    expect(moleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });
});

describe('cycleEdges — detect recollision cycles via DFS back edges', () => {
  it('returns nothing for an acyclic graph', () => {
    const g = gt({ edges: [edge('a', 'b'), edge('b', 'c')] });
    expect(cycleEdges(g)).toEqual([]);
  });

  it('finds a two-molecule recollision loop', () => {
    const g = gt({ edges: [edge('a', 'b'), edge('b', 'a')] });
    expect(cycleEdges(g)).toEqual([edge('b', 'a')]);
  });

  it('finds a three-molecule recollision loop', () => {
    const g = gt({ edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'a')] });
    expect(cycleEdges(g)).toEqual([edge('c', 'a')]);
  });

  it('ignores an edge to an already-finished (black) node', () => {
    const g = gt({ edges: [edge('a', 'b'), edge('a', 'c'), edge('c', 'b')] });
    expect(cycleEdges(g)).toEqual([]);
  });

  it('returns nothing with no edges', () => {
    expect(cycleEdges(gt())).toEqual([]);
  });
});

describe('acyclicMoleculeReachability — cancel recollision cycles before BFS', () => {
  it('keeps a path that does not use a cancelled edge', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|z'],
      edges: [
        edge('service|a', 'service|b'),
        edge('service|b', 'service|a'),
        edge('service|b', 'service|z'),
      ],
    });
    // the back edge service|b -> service|a is cancelled; a -> b -> z survives.
    expect(acyclicMoleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(true);
  });

  it('loses a path that exists only through a cancelled back edge', () => {
    const g = gt({
      rootComponents: ['service|b'],
      alarmComponents: ['service|z'],
      edges: [
        edge('service|a', 'service|b'),
        edge('service|b', 'service|a'),
        edge('service|a', 'service|z'),
      ],
    });
    // from root b, the only way onward is the back edge b -> a; cancelled, so unreachable.
    expect(acyclicMoleculeReachability(row({ ranked: ['b'], gt: g }))).toBe(false);
  });

  it('is false with no alarms', () => {
    const g = gt({
      rootComponents: ['service|a'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(acyclicMoleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });

  it('is false with no ranked root components', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|b'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(acyclicMoleculeReachability(row({ ranked: ['z'], gt: g }))).toBe(false);
  });

  it('deduplicates a diamond path with no cycles and an unreachable alarm', () => {
    // d is reached from both b and c; the second sighting must hit the `seen` continue.
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|z'],
      edges: [
        edge('service|a', 'service|b'),
        edge('service|a', 'service|c'),
        edge('service|b', 'service|d'),
        edge('service|c', 'service|d'),
      ],
    });
    expect(acyclicMoleculeReachability(row({ ranked: ['a'], gt: g }))).toBe(false);
  });
});

describe('admissibleSegments — cut a propagation into single-hop verified segments', () => {
  it('returns one segment for a single-hop path', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|b'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(admissibleSegments(row({ ranked: ['a'], gt: g }))).toEqual([
      edge('service|a', 'service|b'),
    ]);
  });

  it('returns the shortest single-hop chain for a multi-hop path', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|c'],
      edges: [
        edge('service|a', 'service|b'),
        edge('service|b', 'service|c'),
        edge('service|a', 'service|c'),
      ],
    });
    // BFS finds the direct segment first; each returned element is one admissible hop.
    expect(admissibleSegments(row({ ranked: ['a'], gt: g }))).toEqual([
      edge('service|a', 'service|c'),
    ]);
  });

  it('returns undefined when unreachable', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|z'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(admissibleSegments(row({ ranked: ['a'], gt: g }))).toBeUndefined();
  });

  it('returns undefined with no alarms', () => {
    const g = gt({
      rootComponents: ['service|a'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(admissibleSegments(row({ ranked: ['a'], gt: g }))).toBeUndefined();
  });

  it('returns undefined with no ranked root components', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|b'],
      edges: [edge('service|a', 'service|b')],
    });
    expect(admissibleSegments(row({ ranked: ['z'], gt: g }))).toBeUndefined();
  });

  it('does not wander into a cycle that never reaches an alarm', () => {
    const g = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|z'],
      edges: [edge('service|a', 'service|b'), edge('service|b', 'service|a')],
    });
    expect(admissibleSegments(row({ ranked: ['a'], gt: g }))).toBeUndefined();
  });
});

describe('scoreMolecules — aggregate every reading, counting defective rows', () => {
  it('returns zeros for an empty corpus', () => {
    expect(scoreMolecules([])).toEqual({
      cases: 0,
      moleculeGrounded: 0,
      moleculeReachability: 0,
      acyclicReachability: 0,
      cycleCases: 0,
      fragmentedCases: 0,
      singleHopCases: 0,
      unreachableCases: 0,
    });
  });

  it('aggregates a mixed corpus, counting cycles and segment shapes', () => {
    const grounded = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|b'],
      edges: [edge('service|a', 'service|b')],
    });
    const multi = gt({
      rootComponents: ['service|a'],
      alarmComponents: ['service|c'],
      edges: [edge('service|a', 'service|b'), edge('service|b', 'service|c')],
    });
    const cyclic = gt({
      rootComponents: ['service|x'],
      alarmComponents: ['service|z'],
      edges: [edge('service|x', 'service|y'), edge('service|y', 'service|x')],
    });
    const empty = gt();
    const score = scoreMolecules([
      row({ datapack: 'g', ranked: ['a'], gt: grounded }),
      row({ datapack: 'm', ranked: ['a'], gt: multi }),
      row({ datapack: 'c', ranked: ['x'], gt: cyclic }),
      row({ datapack: 'e', ranked: [], gt: empty }),
    ]);
    expect(score.cases).toBe(4);
    // The cyclic root x emits x->y (a verified edge, even though it is a cycle edge), so it is
    // molecule-grounded too: g, m and c. Grounded is identity-of-emitter, not path-to-alarm.
    expect(score.moleculeGrounded).toBe(0.75); // g, m, c
    expect(score.moleculeReachability).toBe(0.5); // g and m only; c cannot reach z
    expect(score.acyclicReachability).toBe(0.5); // g and m; c's only onward edge is cancelled
    expect(score.cycleCases).toBe(1); // c
    expect(score.fragmentedCases).toBe(1); // m (two segments)
    expect(score.singleHopCases).toBe(1); // g (one segment)
    expect(score.unreachableCases).toBe(2); // c and e
  });
});

describe('formatMoleculeScore — a fixed-width console table', () => {
  it('renders every rung and the cycle/fragment census', () => {
    const text = formatMoleculeScore(
      scoreMolecules([
        row({
          ranked: ['a'],
          gt: gt({
            rootComponents: ['service|a'],
            alarmComponents: ['service|b'],
            edges: [edge('service|a', 'service|b')],
          }),
        }),
      ]),
    );
    expect(text).toContain('1 cases');
    expect(text).toContain('Molecule grounded');
    expect(text).toContain('100.0%');
    expect(text).toContain('cycle cases 0');
    expect(text).toContain('fragmented cases 0');
    expect(text).toContain('single-hop cases 1');
  });
});
