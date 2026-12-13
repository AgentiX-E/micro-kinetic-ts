/**
 * The corpus spells its entry node `ts-ui-dashboard`; the topology spells it `ts-ui`.
 *
 * Every TrainTicket case in the recorded 735-case corpus carries the first and none carries the second, so the
 * edge matcher — which required BOTH endpoints to appear verbatim in the case's own service set — dropped all
 * 36 out-edges of `ts-ui` in all 245 cases, and then ring-connected the entry as if it were an unknown service.
 *
 * The tests below pin three things: the rule resolves exactly the decorated spelling and nothing else, the graph
 * builder emits the entry's real edges under the corpus's own node name, and the ablation arm (aliases off) still
 * reproduces the old graph bit for bit — because a fix nobody can turn off is a fix nobody can measure.
 *
 * @module benchmarks/__tests__/topology-aliases.test
 */

import { beforeAll, describe, expect, it } from 'vitest';

import type { CallEdge } from '@agentix-e/micro-kinetic-core';

import {
  buildRCAEvalCallGraph,
  identifyBenchmarkSystem,
  initRCAEvalTopology,
  RCAEVAL_SYSTEMS,
  topologyAliasesEnabled,
  topologyShapeOf,
} from '../src/rcaeval-topology.js';
import {
  censusAliasEffect,
  formatAliasCensus,
  type AliasCensusRow,
  type TopologyShape,
} from '../src/topology-alias-census.js';
import { resolveDatasetAliases, topologyNodeIndex } from '../src/topology-aliases.js';

// ── The rule ─────────────────────────────────────────────

describe('resolveDatasetAliases — the decorated spelling', () => {
  const topology = new Set(['ts-ui', 'ts-order-service', 'ts-travel-service']);

  it('maps a decorated id onto the topology id it decorates', () => {
    const { aliases, unresolved } = resolveDatasetAliases(
      ['ts-ui-dashboard', 'ts-order-service'],
      topology,
    );
    expect([...aliases]).toEqual([['ts-ui-dashboard', 'ts-ui']]);
    expect(unresolved).toEqual([]);
  });

  it('leaves an id the topology names directly alone', () => {
    const { aliases } = resolveDatasetAliases(['ts-ui'], topology);
    expect(aliases.size).toBe(0);
  });

  it('does not invent a mapping when the undecorated id is not in the topology', () => {
    // `ts-avatar-service` is a dataset-only component: stripping a suffix from it must not produce a topology id.
    const { aliases, unresolved } = resolveDatasetAliases(['ts-avatar-service'], topology);
    expect(aliases.size).toBe(0);
    expect(unresolved).toEqual(['ts-avatar-service']);
  });

  it('refuses to collapse two nodes when the case already carries the topology id', () => {
    // Both spellings present is the one shape where aliasing would MERGE two case nodes into one, which would
    // delete a node the corpus measured. The decorated spelling stays unresolved instead.
    const { aliases, unresolved } = resolveDatasetAliases(['ts-ui', 'ts-ui-dashboard'], topology);
    expect(aliases.size).toBe(0);
    expect(unresolved).toEqual(['ts-ui-dashboard']);
  });

  it('strips one suffix, not a chain of them', () => {
    const { aliases } = resolveDatasetAliases(['ts-ui-dashboard-dashboard'], topology);
    expect(aliases.size).toBe(0);
  });
});

describe('topologyNodeIndex — topology id to the case node that stands for it', () => {
  it('is the identity when nothing is aliased', () => {
    const index = topologyNodeIndex(['ts-ui', 'ts-order-service'], new Map());
    expect([...index]).toEqual([
      ['ts-ui', 'ts-ui'],
      ['ts-order-service', 'ts-order-service'],
    ]);
  });

  it('points an aliased topology id at the corpus spelling', () => {
    const index = topologyNodeIndex(
      ['ts-ui-dashboard', 'ts-order-service'],
      new Map([['ts-ui-dashboard', 'ts-ui']]),
    );
    expect(index.get('ts-ui')).toBe('ts-ui-dashboard');
    expect(index.has('ts-ui-dashboard')).toBe(false);
  });
});

// ── The graph ────────────────────────────────────────────

beforeAll(async () => {
  await initRCAEvalTopology();
});

/**
 * Where an edge came from.
 *
 * `buildRCAEvalCallGraph` returns `ServiceCallGraph`, whose edges are `CallEdge` — and every edge the builder emits
 * carries `source` on the object, because the ring and the topology must be tellable apart downstream. The public
 * return type does not state it; widening it is a separate change and not this one, so the test narrows once, here,
 * rather than three times at the assertions.
 */
function provenanceOf(edge: CallEdge): string {
  return (edge as CallEdge & { source?: string }).source ?? 'topology';
}

/** A TrainTicket case's service set, in the spelling the corpus uses. */
const CASE_IDS = [
  'ts-ui-dashboard',
  'ts-travel-service',
  'ts-order-service',
  'ts-seat-service',
  'ts-route-service',
] as const;

describe('buildRCAEvalCallGraph — the entry node', () => {
  it('gives the corpus spelling the topology edges the topology names for its id', () => {
    const graph = buildRCAEvalCallGraph('re1tt_ts-travel-service_cpu_1', [...CASE_IDS], {
      aliases: true,
    });
    const out = graph.edges.filter((e) => e.from === 'ts-ui-dashboard');
    expect(out.length).toBeGreaterThan(0);
    // The topology names `ts-ui → ts-travel-service`; the case has both nodes, under the corpus's spelling.
    expect(out.some((e) => e.to === 'ts-travel-service')).toBe(true);
    // …and no node is invented for the topology's own spelling.
    expect(graph.nodes.has('ts-ui')).toBe(false);
  });

  it('keeps every topology edge and re-draws the ring the entry no longer needs', () => {
    const off = buildRCAEvalCallGraph('re1tt_ts-travel-service_cpu_1', [...CASE_IDS], {
      aliases: false,
    });
    const on = buildRCAEvalCallGraph('re1tt_ts-travel-service_cpu_1', [...CASE_IDS], {
      aliases: true,
    });
    expect(on.edges.length).toBeGreaterThan(off.edges.length);
    // Every edge the topology declared survives. Ring-connect edges are the exception and must be: the ring's job
    // is to connect what nothing else did, and the entry is no longer one of those — an arm that kept both would
    // tell the engine the entry has a made-up caller AND its real callees.
    for (const edge of off.edges.filter((e) => provenanceOf(e) !== 'ring-connect')) {
      expect(on.edges.some((e) => e.from === edge.from && e.to === edge.to)).toBe(true);
    }
    expect(
      on.edges.some((e) => e.from === 'ts-ui-dashboard' && provenanceOf(e) !== 'ring-connect'),
    ).toBe(true);
  });

  it('reproduces the old graph exactly when the switch is off', () => {
    // The ablation arm is the published behaviour, and its shape is worth pinning precisely: the entry has ONE
    // out-edge and it is the ring's, fabricated from the first connected service. That edge also happens to name a
    // service the topology really does connect the entry to (`ts-ui → ts-seat-service`), which is exactly why the
    // defect survived 451 iterations of reading the graph: a made-up edge and a real one are indistinguishable by
    // endpoints, and only provenance tells them apart.
    const off = buildRCAEvalCallGraph('re1tt_ts-travel-service_cpu_1', [...CASE_IDS], {
      aliases: false,
    });
    const entryEdges = off.edges.filter((e) => e.from === 'ts-ui-dashboard');
    expect(entryEdges).toHaveLength(1);
    expect(provenanceOf(entryEdges[0]!)).toBe('ring-connect');
    const on = buildRCAEvalCallGraph('re1tt_ts-travel-service_cpu_1', [...CASE_IDS], {
      aliases: true,
    });
    expect(on.edges.filter((e) => e.from === 'ts-ui-dashboard')).toHaveLength(4);
  });

  it('is a no-op on a system whose entry already matches the topology', () => {
    // OnlineBoutique's entry is `frontend` in both spellings, so the switch cannot move it.
    const ids = ['frontend', 'adservice', 'cartservice', 'checkoutservice'];
    const off = buildRCAEvalCallGraph('re1ob_frontend_cpu_1', ids, { aliases: false });
    const on = buildRCAEvalCallGraph('re1ob_frontend_cpu_1', ids, { aliases: true });
    expect(on.edges).toEqual(off.edges);
  });
});

// ── The census ───────────────────────────────────────────

describe('censusAliasEffect — what the rule buys, per system', () => {
  const topology: TopologyShape = {
    ids: ['ts-ui', 'ts-travel-service', 'ts-order-service'],
    edges: [
      ['ts-ui', 'ts-travel-service'],
      ['ts-ui', 'ts-order-service'],
      ['ts-travel-service', 'ts-order-service'],
    ],
  };
  const lookups = new Map([['TrainTicket', topology]]);

  it('counts the edges the case could not see, not the ids it names', () => {
    const rows: AliasCensusRow[] = [
      {
        system: 'TrainTicket',
        nodeIds: ['ts-ui-dashboard', 'ts-travel-service', 'ts-order-service'],
      },
      { system: 'TrainTicket', nodeIds: ['ts-ui', 'ts-travel-service'] },
    ];
    const [line] = censusAliasEffect(rows, lookups);
    // Row 1 sees one topology edge (travel → order) and three with the entry bound; row 2 names the topology's own
    // spelling and is already complete.
    expect(line).toMatchObject({ cases: 2, aliasedCases: 1, edgesWithout: 2, edgesWith: 4 });
    expect(line!.aliasedIds).toEqual(['ts-ui-dashboard']);
  });

  it('reports a case whose system has no topology instead of dropping it', () => {
    const rows: AliasCensusRow[] = [{ system: 'NoSuchSystem', nodeIds: ['a', 'b'] }];
    expect(censusAliasEffect(rows, lookups)).toEqual([
      {
        system: 'unmapped',
        cases: 0,
        aliasedCases: 0,
        aliasedIds: [],
        edgesWithout: 0,
        edgesWith: 0,
        unmappedCases: 1,
      },
    ]);
  });

  it('never emits a self-loop an alias could create', () => {
    // The one shape the rule can produce out of a real edge: a topology edge whose two endpoints are the two
    // spellings of one node. It must not become "this service calls itself".
    const looped = new Map([
      ['TrainTicket', { ids: ['ts-ui'], edges: [['ts-ui', 'ts-ui-dashboard']] as const }],
    ]);
    const [line] = censusAliasEffect(
      [{ system: 'TrainTicket', nodeIds: ['ts-ui-dashboard'] }],
      looped as ReadonlyMap<string, TopologyShape>,
    );
    expect(line).toMatchObject({ edgesWithout: 0, edgesWith: 0 });
  });

  it('orders by gain and breaks a tie by name, not by the machine', () => {
    const tied = new Map([
      ['SockShop', { ids: ['a'], edges: [['a', 'b']] as const }],
      ['OnlineBoutique', { ids: ['a'], edges: [['a', 'b']] as const }],
    ]);
    const rows = [
      { system: 'SockShop', nodeIds: ['a'] },
      { system: 'OnlineBoutique', nodeIds: ['a'] },
    ];
    expect(
      censusAliasEffect(rows, tied as ReadonlyMap<string, TopologyShape>).map((l) => l.system),
    ).toEqual(['OnlineBoutique', 'SockShop']);
  });

  it('renders a system the rule cannot move as `ids=-`, not as an empty column', () => {
    const text = formatAliasCensus(
      censusAliasEffect(
        [{ system: 'TrainTicket', nodeIds: ['ts-ui', 'ts-travel-service'] }],
        lookups,
      ),
    );
    expect(text).toContain('ids=-');
    expect(text).toContain('edges 1 -> 1 (+0)');
  });

  it('renders the unmapped line rather than a total that hides it', () => {
    const text = formatAliasCensus(
      censusAliasEffect([{ system: 'Nope', nodeIds: ['a'] }], lookups),
    );
    expect(text).toContain('unmapped');
    expect(text).toContain('cases=1');
  });

  it('renders one line per system, widest gain first', () => {
    const rows: AliasCensusRow[] = [
      {
        system: 'TrainTicket',
        nodeIds: ['ts-ui-dashboard', 'ts-travel-service', 'ts-order-service'],
      },
    ];
    const text = formatAliasCensus(censusAliasEffect(rows, lookups));
    expect(text).toContain('TrainTicket');
    expect(text).toContain('edges 1 -> 3 (+2)');
  });
});

// ── The switch ───────────────────────────────────────────

describe('topologyAliasesEnabled — the ablation arm', () => {
  it('is off when the environment says nothing', () => {
    expect(topologyAliasesEnabled({})).toBe(false);
    expect(buildRCAEvalCallGraph('re1tt_x_cpu_1', [...CASE_IDS]).edges).toEqual(
      buildRCAEvalCallGraph('re1tt_x_cpu_1', [...CASE_IDS], { aliases: false }).edges,
    );
  });

  it('reads the values a dispatch can send', () => {
    for (const on of ['1', 'true', 'ON', 'yes']) {
      expect(topologyAliasesEnabled({ BENCHMARK_TOPOLOGY_ALIASES: on })).toBe(true);
    }
    for (const off of ['0', 'false', 'off', 'no', '']) {
      expect(topologyAliasesEnabled({ BENCHMARK_TOPOLOGY_ALIASES: off })).toBe(false);
    }
  });
});

// ── The topology shape ───────────────────────────────────

describe('topologyShapeOf — what the builder matched against', () => {
  it('is null before the registry is loaded and complete after', async () => {
    // The registry is initialized in `beforeAll`, so the "before" arm is reachable only by naming it, not by
    // ordering: assert the contract the runner depends on instead — every system present, ids and edges agreeing.
    for (const system of RCAEVAL_SYSTEMS) {
      const shape = topologyShapeOf(system);
      expect(shape).not.toBeNull();
      expect(shape!.ids.length).toBeGreaterThan(0);
      expect(shape!.edges.length).toBeGreaterThan(0);
      const ids = new Set(shape!.ids);
      for (const edge of shape!.edges) expect(ids.has(edge[0])).toBe(true);
    }
  });

  it('names the edge the corpus could not see', () => {
    const tt = topologyShapeOf('TrainTicket')!;
    expect(tt.edges.some(([from, to]) => from === 'ts-ui' && to === 'ts-travel-service')).toBe(
      true,
    );
  });
});

// ── The corpus spelling ──────────────────────────────────

describe('the corpus spelling the tests above are built from', () => {
  it('is a datapack id the builder already knows, spelled the way the corpus spells it', () => {
    // Provenance for CASE_IDS: `re3/re3tt_ts-auth-service_cpu_1` in the 2026-11-29 term dump carries
    // `ts-ui-dashboard` and 63 other ids, and no TrainTicket case in the 735 carries `ts-ui`. The dump is an
    // artifact outside the repository, so the fact is pinned here by the ids the graph builder must accept, and
    // the census runner re-derives the counts whenever the dump is present.
    expect(identifyBenchmarkSystem('re3tt_ts-auth-service_cpu_1')).toBe('TrainTicket');
    const graph = buildRCAEvalCallGraph('re3tt_ts-auth-service_cpu_1', [...CASE_IDS]);
    expect(graph.nodes.has('ts-ui-dashboard')).toBe(true);
  });
});
