/**
 * Tests for the containment pass's pair census.
 *
 * The properties that decide whether the artifact is a measurement: every adjacent pair that carried a call edge
 * is recorded with the decision and the numbers it was decided on; a case the pass could not speak about says WHY
 * rather than carrying an empty list; the callee's own-channel surprise travels even on an arm whose screen is
 * `off`, because the question it answers is asked afterwards; and the three states of that number — absent, `0`,
 * positive — survive serialisation as three different rows.
 *
 * @module benchmarks/__tests__/containment-pairs
 */

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FaultPropagationGraph, ServiceCallGraph } from '@agentix-e/micro-kinetic-core';
import {
  DEFAULT_CONTAINMENT_MARGIN,
  DEFAULT_LICENSE_BY_EXCURSION,
  DEFAULT_MIN_CALLEE_EXCURSION,
  inspectContainmentOrder,
} from '@agentix-e/micro-kinetic-tree';
import { describe, expect, it } from 'vitest';

import {
  ContainmentPairDump,
  containmentPairCensus,
  formatContainmentPairLine,
} from '../src/containment-pairs.js';

/** A graph with two services, `a` calling `b`, and nothing measured unless the test says so. */
function graphOf(overrides: Partial<FaultPropagationGraph> = {}): FaultPropagationGraph {
  const callGraph = {
    nodes: new Map([
      ['a', { id: 'a' }],
      ['b', { id: 'b' }],
    ]),
    edges: [{ from: 'a', to: 'b', type: 'REST', callRate: 1, p99Latency: 1, errorRate: 0 }],
  } as unknown as ServiceCallGraph;
  return {
    callGraph,
    ...overrides,
  } as unknown as FaultPropagationGraph;
}

const RANKING = ['a', 'b'];

describe('containmentPairCensus', () => {
  it('says no-band when the graph carries no excursion map, rather than recording an empty examination', () => {
    const body = containmentPairCensus({
      graph: graphOf(),
      passInput: RANKING,
      scale: 'band',
      screen: 'callee',
    });
    expect(body.empty).toBe('no-band');
    expect(body.pairs).toEqual([]);
    expect(body.scale).toBe('band');
    expect(body.screen).toBe('callee');
  });

  it('says no-edge-pair when the profile spoke and no adjacent pair carried an edge', () => {
    const body = containmentPairCensus({
      graph: graphOf({
        containmentExcursions: new Map([
          ['a', 0],
          ['b', 2],
        ]),
        callGraph: { nodes: new Map(), edges: [] } as unknown as ServiceCallGraph,
      }),
      passInput: RANKING,
      scale: 'band',
      screen: 'off',
    });
    expect(body.empty).toBe('no-edge-pair');
    expect(body.pairs).toEqual([]);
  });

  it('records the inversion of a caller/callee pair the shipped rule qualifies', () => {
    const body = containmentPairCensus({
      graph: graphOf({
        containmentExcursions: new Map([
          ['a', 0],
          ['b', 2],
        ]),
        failedInterfaces: new Map([['a\u0000b', 5]]),
      }),
      passInput: RANKING,
      scale: 'band',
      screen: 'off',
    });
    expect(body.empty).toBeUndefined();
    expect(body.pairs).toHaveLength(1);
    expect(body.pairs[0]).toMatchObject({
      upper: 'a',
      lower: 'b',
      decision: 'inverted',
      upperExcursion: 0,
      lowerExcursion: 2,
    });
  });

  it('names the carrier refusal under the screen, and carries both own-channel numbers', () => {
    // The reading the arm was dispatched to produce: `b` is further out on latency and nothing it spent moved.
    const body = containmentPairCensus({
      graph: graphOf({
        containmentExcursions: new Map([
          ['a', 0],
          ['b', 2],
        ]),
        failedInterfaces: new Map([['a\u0000b', 5]]),
        containmentOwnSurprises: new Map([
          ['a', 1.2],
          ['b', 0],
        ]),
      }),
      passInput: RANKING,
      scale: 'band',
      screen: 'callee',
    });
    expect(body.pairs[0]).toMatchObject({
      decision: 'carrier-callee',
      upperOwn: 1.2,
      lowerOwn: 0,
    });
  });

  it('carries the own-channel numbers even with the screen OFF, so the question can be asked afterwards', () => {
    // A census is an observation of the case, not of the arm: the arm's own switch decides whether the pass CONSULTS
    // the map, and the artifact records what the map said either way.
    const body = containmentPairCensus({
      graph: graphOf({
        containmentExcursions: new Map([
          ['a', 0],
          ['b', 2],
        ]),
        failedInterfaces: new Map([['a\u0000b', 5]]),
        containmentOwnSurprises: new Map([
          ['a', 1.2],
          ['b', 0],
        ]),
      }),
      passInput: RANKING,
      scale: 'band',
      screen: 'off',
    });
    expect(body.pairs[0]?.decision).toBe('inverted');
    expect(body.pairs[0]?.lowerOwn).toBe(0);
  });

  it('carries the departures through, so an absolute-scale census decides in the unit it names', () => {
    // The `scale` field is a promise about the sweep that ran: a census that recorded `absolute` and then re-walked
    // in band widths would name a unit it did not use, and the departures are what make the two arms two. The pair
    // below is one only the common unit qualifies — `b` is further out on its own band width scale but ADDED less
    // delay — so `unmeasured` here would mean the departures never reached the sweep, and no other label could
    // distinguish "the arm ran" from "the arm rejected it".
    const body = containmentPairCensus({
      graph: graphOf({
        containmentExcursions: new Map([
          ['a', 3],
          ['b', 1],
        ]),
        containmentDepartures: new Map([
          ['a', 2],
          ['b', 100],
        ]),
      }),
      passInput: RANKING,
      scale: 'absolute',
      screen: 'off',
    });
    expect(body.scale).toBe('absolute');
    expect(body.pairs[0]?.decision).not.toBe('unmeasured');
    // `excursion-licensed` and not `inverted`, because this graph carries no failed-interface record and the shipped
    // licence is what lets a measured callee win a pair the record was silent about — see the test below.
    expect(body.pairs[0]?.decision).toBe('excursion-licensed');
  });

  it('supplies an ABSENT interface record rather than omitting it, which the label makes visible', () => {
    // The pruner passes `graph.failedInterfaces ?? EMPTY`, so a graph with no record is a case where the record
    // exists and this edge is not in it. The two walks are distinguishable on this corpus — the supplied-empty one
    // falls through to the licence and names the pair `excursion-licensed`, the omitted one never asks the question
    // and names it `inverted` — and a census that omitted the field would walk the ruled-out arm and report
    // inversions the engine never made. That difference is the whole reason the fallback is written down.
    const graph = graphOf({
      containmentExcursions: new Map([
        ['a', 0],
        ['b', 2],
      ]),
    });
    const body = containmentPairCensus({ graph, passInput: RANKING, scale: 'band', screen: 'off' });
    expect(body.pairs[0]?.decision).toBe('excursion-licensed');
    const withoutRecord = inspectContainmentOrder({
      ranking: RANKING.map((service) => ({ service })),
      edges: graph.callGraph.edges,
      excursions: graph.containmentExcursions!,
      comparisonScale: 'band',
      margin: DEFAULT_CONTAINMENT_MARGIN,
      minCalleeExcursion: DEFAULT_MIN_CALLEE_EXCURSION,
      licenseByExcursion: DEFAULT_LICENSE_BY_EXCURSION,
    });
    expect(withoutRecord.verdicts[0]?.decision).toBe('inverted');
  });

  it('says no-order when the engine could not report the list its passes were handed', () => {
    // Not a fallback to the published ranking: that list has already been permuted by the pass, and a census over it
    // examines the answer. An engine that cannot report its pass input leaves the sweep unexplained, and the honest
    // artifact says so in a word rather than in a zero.
    const body = containmentPairCensus({
      graph: graphOf({
        containmentExcursions: new Map([
          ['a', 0],
          ['b', 2],
        ]),
        failedInterfaces: new Map([['a\u0000b', 5]]),
      }),
      passInput: undefined,
      scale: 'band',
      screen: 'off',
    });
    expect(body.empty).toBe('no-order');
    expect(body.pairs).toEqual([]);
  });

  it('examines the list the pass was HANDED, which is the only order in which an inversion is visible', () => {
    // The corpus reading that produced this module's second correction: the pass inverted `a → b` (b's latency left
    // its band, a's did not), so the published order is `[b, a]`. Re-walking THAT list asks whether `b` calls `a` —
    // it does not — so the pair is not examined at all, and a census over the answer reports zero inversions on a
    // corpus where sixteen heads moved. Handed the pre-pass order it reports the inversion, with its two numbers.
    const graph = graphOf({
      containmentExcursions: new Map([
        ['a', 0],
        ['b', 2],
      ]),
      failedInterfaces: new Map([['a\u0000b', 5]]),
    });
    const handed = containmentPairCensus({
      graph,
      passInput: ['a', 'b'],
      scale: 'band',
      screen: 'off',
    });
    expect(handed.pairs).toHaveLength(1);
    expect(handed.pairs[0]).toMatchObject({
      upper: 'a',
      lower: 'b',
      decision: 'inverted',
      upperExcursion: 0,
      lowerExcursion: 2,
    });
    const overTheAnswer = containmentPairCensus({
      graph,
      passInput: ['b', 'a'],
      scale: 'band',
      screen: 'off',
    });
    expect(overTheAnswer.empty).toBe('no-edge-pair');
    expect(overTheAnswer.pairs).toEqual([]);
  });

  it('omits a side the profile could not price rather than writing a zero for it', () => {
    const body = containmentPairCensus({
      graph: graphOf({
        containmentExcursions: new Map([['b', 2]]),
        containmentOwnSurprises: new Map([['b', 0]]),
      }),
      passInput: RANKING,
      scale: 'band',
      screen: 'callee',
    });
    expect(body.pairs[0]?.decision).toBe('unmeasured');
    expect(body.pairs[0]).not.toHaveProperty('upperExcursion');
    expect(body.pairs[0]).not.toHaveProperty('upperOwn');
    expect(body.pairs[0]?.lowerOwn).toBe(0);
  });

  it('keeps the three states of the own-channel number apart on the wire', () => {
    // `absent` is not `0`: one says the corpus could not price the callee's own channels, the other says it did and
    // nothing moved — and the whole reading of a silent arm turns on which one it was.
    const quiet = formatContainmentPairLine({
      datapack: 'x',
      ...containmentPairCensus({
        graph: graphOf({
          containmentExcursions: new Map([
            ['a', 0],
            ['b', 2],
          ]),
          failedInterfaces: new Map([['a\u0000b', 5]]),
          containmentOwnSurprises: new Map([['b', 0]]),
        }),
        passInput: RANKING,
        scale: 'band',
        screen: 'callee',
      }),
    });
    const unmeasured = formatContainmentPairLine({
      datapack: 'x',
      ...containmentPairCensus({
        graph: graphOf({
          containmentExcursions: new Map([
            ['a', 0],
            ['b', 2],
          ]),
          failedInterfaces: new Map([['a\u0000b', 5]]),
        }),
        passInput: RANKING,
        scale: 'band',
        screen: 'callee',
      }),
    });
    const parsedQuiet = JSON.parse(quiet) as { pairs: Record<string, unknown>[] };
    const parsedUnmeasured = JSON.parse(unmeasured) as { pairs: Record<string, unknown>[] };
    expect(parsedQuiet.pairs[0]?.lowerOwn).toBe(0);
    expect(Object.hasOwn(parsedUnmeasured.pairs[0]!, 'lowerOwn')).toBe(false);
  });
});

describe('ContainmentPairDump', () => {
  function dumpPath(): string {
    return join(mkdtempSync(join(tmpdir(), 'containment-pairs-')), 'pairs.ndjson');
  }

  it('writes one line per case, with the case id first', () => {
    const path = dumpPath();
    const dump = new ContainmentPairDump(path);
    dump.record('case-1', {
      graph: graphOf({ containmentExcursions: new Map([['a', 0]]) }),
      passInput: RANKING,
      scale: 'band',
      screen: 'off',
    });
    dump.record('case-2', {
      graph: graphOf(),
      passInput: RANKING,
      scale: 'band',
      screen: 'off',
    });
    expect(dump.rows).toBe(2);
    expect(dump.path).toBe(path);
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect((JSON.parse(lines[0]!) as { datapack: string }).datapack).toBe('case-1');
    expect((JSON.parse(lines[1]!) as { empty: string }).empty).toBe('no-band');
  });

  it('truncates on construction, so a second run cannot read as one run with twice the cases', () => {
    const path = dumpPath();
    const first = new ContainmentPairDump(path);
    first.record('stale', {
      graph: graphOf(),
      passInput: RANKING,
      scale: 'band',
      screen: 'off',
    });
    const second = new ContainmentPairDump(path);
    expect(second.rows).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe('');
  });
});
