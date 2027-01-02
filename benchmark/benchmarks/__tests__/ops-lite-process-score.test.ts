/**
 * Tests for the OPS-Lite causal-process re-scorer.
 *
 * OpenRCA 2.0 (arXiv:2606.27154) ships, beside the outcome label, a verified
 * causal propagation graph per case. Its published process-level reading of 11
 * frontier LLMs is a three-rung ladder: exact root-cause set 20.7 %, at least
 * one correct root-cause service 76.0 %, and a correct service GROUNDED in a
 * verified propagation path 61.5 %. This scorer recomputes those three rungs
 * for a deterministic engine's ranking against the same ground truth.
 *
 * The tests pin the three things a quiet implementation gets wrong:
 *   1. a `component` is projected to a SERVICE before comparison (a root may
 *      be a `service|` node or a `span|` node with a `component_to_service` map);
 *   2. a hit is not grounded unless the root service actually EMITS a verified
 *      edge — naming the right cause with no path is the ungrounded diagnosis;
 *   3. defective rows (no roots, no edges, no ranking) are COUNTED, not dropped.
 */

import { describe, expect, it } from 'vitest';

import {
  formatProcessScore,
  groundedRate,
  parseCausalGraph,
  pathReachability,
  projectComponentToService,
  rootExactMatch,
  rootHitRate,
  scoreProcess,
  verifiedServiceEdges,
  type ProcessCase,
} from '../src/ops-lite-process-score.js';

/** Build a minimal case; default = one root service `profile` with one out-edge to `frontend`. */
function graph(over: Partial<ProcessCase['gt']> = {}): ProcessCase['gt'] {
  return {
    rootComponents: ['service|profile'],
    componentToService: {
      'service|profile': 'profile',
      'span|profile::db': 'profile',
      'service|frontend': 'frontend',
      'span|frontend::http': 'frontend',
    },
    edges: [
      { source: 'service|profile', target: 'span|profile::db' },
      { source: 'span|profile::db', target: 'span|frontend::http' },
    ],
    ...over,
  };
}

function row(over: Partial<ProcessCase> = {}): ProcessCase {
  return {
    datapack: 'batch-AAA',
    ranked: ['profile', 'frontend', 'db'],
    gt: graph(),
    ...over,
  };
}

describe('parseCausalGraph (raw PAVE artifact -> scorer schema)', () => {
  it('reads root_causes, alarm_nodes and the component map from a raw graph', () => {
    const raw = {
      case_name: 'batch-X',
      root_causes: [{ component: 'service|profile', state: ['unavailable'] }],
      alarm_nodes: [{ component: 'span|frontend::http', state: ['erroring'] }],
      component_to_service: { 'span|frontend::http': 'frontend' },
      edges: [{ source: 'service|profile', target: 'span|frontend::http' }],
    };
    expect(parseCausalGraph(raw)).toEqual({
      rootComponents: ['service|profile'],
      alarmComponents: ['span|frontend::http'],
      componentToService: { 'span|frontend::http': 'frontend' },
      edges: [{ source: 'service|profile', target: 'span|frontend::http' }],
    });
  });

  it('tolerates a graph with no root_causes or alarm_nodes arrays', () => {
    const gt = parseCausalGraph({ case_name: 'batch-Y', edges: [], component_to_service: {} });
    expect(gt.rootComponents).toEqual([]);
    expect(gt.alarmComponents).toEqual([]);
  });

  it('defaults missing edges and component map to empty rather than throwing', () => {
    const gt = parseCausalGraph({ case_name: 'batch-Z' });
    expect(gt.edges).toEqual([]);
    expect(gt.componentToService).toEqual({});
  });

  it('skips non-string components and partial edges from a damaged artifact', () => {
    const gt = parseCausalGraph({
      root_causes: [{ component: 'service|profile' }, {}, { component: 42 as unknown as string }],
      alarm_nodes: [{ component: 'service|frontend' }, {}],
      edges: [
        { source: 'service|profile', target: 'service|frontend' },
        { source: 'service|profile' },
        { target: 'service|frontend' },
        {},
      ],
      component_to_service: {},
    });
    expect(gt.rootComponents).toEqual(['service|profile']);
    expect(gt.alarmComponents).toEqual(['service|frontend']);
    expect(gt.edges).toEqual([{ source: 'service|profile', target: 'service|frontend' }]);
  });
});

describe('component -> service projection', () => {
  it('reads a service| node as its own service', () => {
    expect(projectComponentToService('service|profile', {})).toBe('profile');
  });

  it('uses the explicit map for a span| node', () => {
    expect(projectComponentToService('span|profile::db', { 'span|profile::db': 'profile' })).toBe(
      'profile',
    );
  });

  it('falls back to the prefix before :: when the map has no entry', () => {
    expect(projectComponentToService('span|geo::geo.Nearby', {})).toBe('geo');
  });

  it('resolves a container| root through the case map (PAVE container roots)', () => {
    // 149 PAVE root causes are container| nodes; the case's component_to_service maps them to a service.
    expect(
      projectComponentToService('container|hotel-reserv-geo', {
        'container|hotel-reserv-geo': 'geo',
      }),
    ).toBe('geo');
  });

  it('does not guess a service for an unmapped container| root', () => {
    // container names like hotel-reserv-geo cannot be sliced reliably; no map entry means unplaceable.
    expect(projectComponentToService('container|hotel-reserv-geo', {})).toBe('');
  });

  it('returns empty for an unparseable component rather than guessing', () => {
    expect(projectComponentToService('nonsense', {})).toBe('');
  });

  it('reads a span| node with no :: separator as its whole remainder', () => {
    expect(projectComponentToService('span|bare', {})).toBe('bare');
  });

  it('skips an unplaceable root component when collecting root services', () => {
    const score = scoreProcess([
      row({ gt: graph({ rootComponents: ['nonsense', 'service|profile'] }) }),
    ]);
    expect(score.missingRoots).toBe(0);
    expect(score.rootExactMatch).toBe(1);
  });
});

describe('verified service edges', () => {
  it('projects both endpoints and drops self-loops inside one service', () => {
    const edges = verifiedServiceEdges(graph());
    // service|profile -> span|profile::db is profile->profile (self-loop, dropped)
    // span|profile::db -> span|frontend::http is profile->frontend (kept)
    expect(edges).toEqual([{ source: 'profile', target: 'frontend' }]);
  });

  it('is empty for a graph with no edges (counted, not thrown)', () => {
    expect(verifiedServiceEdges(graph({ edges: [] }))).toEqual([]);
  });

  it('keeps distinct cross-service edges and preserves order', () => {
    const e = verifiedServiceEdges(
      graph({
        edges: [
          { source: 'service|profile', target: 'service|frontend' },
          { source: 'service|frontend', target: 'service|profile' },
        ],
      }),
    );
    expect(e).toEqual([
      { source: 'profile', target: 'frontend' },
      { source: 'frontend', target: 'profile' },
    ]);
  });
});

describe('the three OpenRCA 2.0 rungs', () => {
  it('root exact match requires the WHOLE root set, not just one', () => {
    expect(rootExactMatch(row())).toBe(true); // one root, ranked first
    expect(
      rootExactMatch(
        row({
          ranked: ['geo', 'profile', 'frontend'],
          gt: graph({ rootComponents: ['service|profile', 'service|geo'] }),
        }),
      ),
    ).toBe(false); // ranked 2 of 2 roots present but not as the top set
  });

  it('any-root is credited when ANY root service is ranked', () => {
    expect(rootHitRate(row({ ranked: ['frontend', 'profile'] }))).toBe(true);
    expect(rootHitRate(row({ ranked: ['frontend', 'geo', 'db'] }))).toBe(false);
  });

  it('grounding requires the hit root to EMIT a verified edge', () => {
    // root `profile` emits profile->frontend => grounded
    expect(groundedRate(row())).toBe(true);
    // root `frontend` is ranked but emits no verified edge (only receives) => ungrounded
    expect(
      groundedRate(
        row({
          ranked: ['frontend', 'profile'],
          gt: graph({ rootComponents: ['service|frontend'] }),
        }),
      ),
    ).toBe(false);
  });

  it('a hit root that is absent from the graph cannot be grounded', () => {
    expect(
      groundedRate(row({ ranked: ['ghost'], gt: graph({ rootComponents: ['service|ghost'] }) })),
    ).toBe(false);
  });
});

describe('path reachability', () => {
  it('is true when the ranked root reaches an alarm via verified edges', () => {
    // profile -> frontend; frontend declared as an alarm node
    expect(pathReachability(row({ gt: graph({ alarmComponents: ['service|frontend'] }) }))).toBe(
      true,
    );
  });

  it('is false when no path from the ranked root reaches any alarm', () => {
    expect(pathReachability(row({ gt: graph({ alarmComponents: ['service|profile'] }) }))).toBe(
      false,
    );
  });

  it('is false with no alarms declared (counted, not vacuously true)', () => {
    expect(pathReachability(row({ gt: graph({ alarmComponents: [] }) }))).toBe(false);
  });

  it('treats an absent alarm field the same as an empty one', () => {
    expect(pathReachability(row({ gt: graph() }))).toBe(false);
  });

  it('handles a root with two outgoing edges and revisits a shared node once', () => {
    // profile -> frontend and profile -> geo; both then point at a shared `edge` alarm.
    // The second arrival must be skipped by the seen-set, not enqueued twice.
    const gt = graph({
      componentToService: {
        'service|profile': 'profile',
        'service|frontend': 'frontend',
        'service|geo': 'geo',
        'service|edge': 'edge',
      },
      edges: [
        { source: 'service|profile', target: 'service|frontend' },
        { source: 'service|profile', target: 'service|geo' },
        { source: 'service|frontend', target: 'service|edge' },
        { source: 'service|geo', target: 'service|edge' },
      ],
      alarmComponents: ['service|edge'],
    });
    expect(pathReachability(row({ gt }))).toBe(true);
  });

  it('ignores an unparseable alarm component rather than adding an empty service', () => {
    expect(pathReachability(row({ gt: graph({ alarmComponents: ['nonsense'] }) }))).toBe(false);
  });

  it('handles a ranked root that emits no edge at all', () => {
    // frontend is a root and receives edges but emits none, so its BFS expansion is empty.
    expect(
      pathReachability(
        row({
          ranked: ['frontend'],
          gt: graph({
            rootComponents: ['service|frontend'],
            alarmComponents: ['service|frontend'],
          }),
        }),
      ),
    ).toBe(false);
  });

  it('skips a shared node already seen when the alarm lies beyond it', () => {
    // profile -> frontend and profile -> geo; both reach `hub`; only hub -> `alarm` is the alarm path.
    // The second arrival at hub must be skipped by seen, then the alarm reached through the first.
    const gt = graph({
      componentToService: {
        'service|profile': 'profile',
        'service|frontend': 'frontend',
        'service|geo': 'geo',
        'service|hub': 'hub',
        'service|alarm': 'alarm',
      },
      edges: [
        { source: 'service|profile', target: 'service|frontend' },
        { source: 'service|profile', target: 'service|geo' },
        { source: 'service|frontend', target: 'service|hub' },
        { source: 'service|geo', target: 'service|hub' },
        { source: 'service|hub', target: 'service|alarm' },
      ],
      alarmComponents: ['service|alarm'],
    });
    expect(pathReachability(row({ gt }))).toBe(true);
  });
});

describe('aggregate score', () => {
  it('averages each rung over every row and counts defects', () => {
    const score = scoreProcess([
      row(), // root hit + grounded
      row({ ranked: ['frontend'] }), // root miss
      row({ ranked: [], gt: graph({ rootComponents: [], edges: [] }) }), // defective
    ]);
    expect(score.cases).toBe(3);
    expect(score.rootExactMatch).toBeCloseTo(1 / 3);
    expect(score.anyRoot).toBeCloseTo(1 / 3);
    expect(score.grounded).toBeCloseTo(1 / 3);
    expect(score.emptyRanking).toBe(1);
    expect(score.missingRoots).toBe(1);
  });

  it('counts a path-reaching case in the reachability rung', () => {
    const score = scoreProcess([row({ gt: graph({ alarmComponents: ['service|frontend'] }) })]);
    expect(score.pathReachability).toBe(1);
    expect(score.missingGraphs).toBe(0);
  });

  it('counts a case with neither edges nor roots as a missing graph', () => {
    const score = scoreProcess([row({ gt: graph({ edges: [], rootComponents: [] }) })]);
    expect(score.missingGraphs).toBe(1);
  });

  it('returns all zeros on an empty population (no vacuous success)', () => {
    const score = scoreProcess([]);
    expect(score.cases).toBe(0);
    expect(score.rootExactMatch).toBe(0);
    expect(score.grounded).toBe(0);
  });
});

describe('report formatting', () => {
  it('renders the three rung percentages beside the published band', () => {
    const text = formatProcessScore(scoreProcess([row()]));
    expect(text).toContain('Root EM');
    expect(text).toContain('AnyRoot');
    expect(text).toContain('Grounded');
    expect(text).toContain('100.0%');
    expect(text).toContain('published');
  });
});
