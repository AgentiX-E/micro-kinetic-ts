/**
 * Tests for the topology-latency scale census.
 *
 * A previous revision reported that the τ switch was "live in mechanism, zero on the benchmark" on the premise
 * that "the benchmark topology builders emit p99Latency=1". That premise is falsifiable against the real
 * topology configs: topology-matched edges carry 10–100 ms latencies, and only ring-connect FALLBACK edges
 * are normalised to 1. This census reads the real configs and classifies every edge at the engine's own
 * REAL_SCALE_THRESHOLD, so the claim "the scored corpora never exercise τ" can be checked, not assumed.
 *
 * The module under test is pure (takes parsed edge latencies); this test performs the file IO so the product
 * module stays free of `readFileSync`, which the traversal census forbids in a measured module.
 *
 * @module benchmarks/__tests__/tau-topology-latency.test
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import {
  REAL_SCALE_THRESHOLD,
  classifyLatencyScale,
  summariseLatencyScales,
  type LatencyScaleSummary,
} from '../src/tau-topology-latency.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const TOPOLOGY_DIR = join(ROOT, 'configs', 'topology');

/** Every `p99Latency: N` literal in one YAML file, via the same inline-map spelling the configs use. */
function latenciesInFile(path: string): number[] {
  const source = readFileSync(path, 'utf8');
  return [...source.matchAll(/p99Latency:\s*(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
}

describe('classifyLatencyScale', () => {
  it('uses the engine threshold: at or above is real, below is normalised', () => {
    expect(classifyLatencyScale(REAL_SCALE_THRESHOLD)).toBe('real');
    expect(classifyLatencyScale(REAL_SCALE_THRESHOLD + 1)).toBe('real');
    expect(classifyLatencyScale(REAL_SCALE_THRESHOLD - 0.5)).toBe('normalised');
    expect(classifyLatencyScale(1)).toBe('normalised');
  });

  it('treats a non-finite latency as normalised rather than silently real', () => {
    expect(classifyLatencyScale(Number.NaN)).toBe('normalised');
    expect(classifyLatencyScale(Number.POSITIVE_INFINITY)).toBe('normalised');
  });
});

describe('summariseLatencyScales', () => {
  it('reports an empty population without dividing by zero', () => {
    const s = summariseLatencyScales([]);
    expect(s.total).toBe(0);
    expect(s.realScale).toBe(0);
    expect(s.normalised).toBe(0);
    expect(s.minMs).toBe(0);
    expect(s.maxMs).toBe(0);
    expect(s.realFraction).toBe(0);
  });

  it('counts both scales and reports the observed min/max', () => {
    const s = summariseLatencyScales([10, 100, 25, 1]);
    expect(s.total).toBe(4);
    expect(s.realScale).toBe(3);
    expect(s.normalised).toBe(1);
    expect(s.minMs).toBe(1);
    expect(s.maxMs).toBe(100);
    expect(s.realFraction).toBeCloseTo(0.75);
  });

  it('is pure: the same input yields the same summary and never mutates the caller', () => {
    const input = [20, 30, 5];
    const first = summariseLatencyScales(input);
    const second: LatencyScaleSummary = summariseLatencyScales(input);
    expect(second).toEqual(first);
    expect(input).toEqual([20, 30, 5]);
  });
});

describe('real topology configs falsify the all-normalised premise', () => {
  it('every topology-matched edge latency is a real ms scale (none is the normalised 1)', () => {
    const files = readdirSync(TOPOLOGY_DIR).filter((f) => f.endsWith('.yaml'));
    expect(files.sort()).toEqual(['onlineboutique.yaml', 'sockshop.yaml', 'trainticket.yaml']);

    let all: number[] = [];
    for (const file of files) {
      const latencies = latenciesInFile(join(TOPOLOGY_DIR, file));
      expect(latencies.length, `${file} must declare p99Latency edges`).toBeGreaterThan(0);
      const s = summariseLatencyScales(latencies);
      // The premise 491 used — that the scored corpora are normalised to 1 — must be false here.
      expect(s.normalised, `${file} still has normalised edges`).toBe(0);
      expect(s.realScale).toBe(s.total);
      all = all.concat(latencies);
    }

    const total = summariseLatencyScales(all);
    expect(total.total).toBeGreaterThan(0);
    expect(total.realFraction).toBe(1);
    expect(total.minMs).toBeGreaterThanOrEqual(REAL_SCALE_THRESHOLD);
  });
});
