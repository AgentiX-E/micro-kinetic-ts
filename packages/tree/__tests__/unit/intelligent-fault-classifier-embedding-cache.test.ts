import type { TimeSeries } from '@agentix-e/micro-kinetic-core';
import { describe, expect, it } from 'vitest';
import { IntelligentFaultClassifier } from '../../src/rca/intelligent-fault-classifier.js';

/**
 * Cost regression for the Tier-2 embedding classifier.
 *
 * `classifyByEmbedding` used to re-embed the eleven static `FAULT_TYPE_PROTOTYPES`
 * descriptions on every single `classify()` call. With a metered API embedding
 * provider that is eleven billed texts per classification, even though the
 * prototype corpus and the provider are fixed for the classifier's lifetime.
 *
 * These tests inject a REAL deterministic embedder (token-hash vectors, no
 * stubs) that counts which batches it is asked to embed, so the assertion is
 * about observable metered work, not about a mocked return value.
 */

const CPU_PROTOTYPE_PROBE = 'Sustained high CPU utilization';
const PROTOTYPE_COUNT = 11;

interface CountingEmbedder {
  readonly embed: (texts: string[]) => Promise<Float64Array[]>;
  readonly prototypeBatchCount: () => number;
  readonly totalCalls: () => number;
}

function createCountingEmbedder(): CountingEmbedder {
  let total = 0;
  let prototypeBatches = 0;
  const embed = async (texts: string[]): Promise<Float64Array[]> => {
    total++;
    if (texts.length === PROTOTYPE_COUNT && texts.some((t) => t.includes(CPU_PROTOTYPE_PROBE))) {
      prototypeBatches++;
    }
    // A genuine deterministic embedder: hash tokens into a fixed-width,
    // L2-normalised vector. Real computation, stable across calls.
    return texts.map((text) => {
      const vec = new Float64Array(64);
      for (let i = 0; i < text.length; i++) {
        const slot = text.charCodeAt(i) % 64;
        vec[slot] = (vec[slot] ?? 0) + 1;
      }
      let norm = 0;
      for (let i = 0; i < vec.length; i++) norm += vec[i]! * vec[i]!;
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < vec.length; i++) vec[i] = vec[i]! / norm;
      return vec;
    });
  };
  return {
    embed,
    prototypeBatchCount: () => prototypeBatches,
    totalCalls: () => total,
  };
}

function makeSeries(label: string, from: number, to: number): TimeSeries {
  const count = 50;
  const values = new Float64Array(count);
  const timestamps = Array.from<number>({ length: count });
  for (let i = 0; i < count; i++) {
    values[i] = from + ((to - from) * i) / (count - 1);
    timestamps[i] = i * 6000;
  }
  return { label, timestamps, values, unit: 'ratio' };
}

/** Neutral metrics that do not strongly match any signature, so Tier 2 runs. */
function neutralMetrics(): TimeSeries[] {
  return [makeSeries('response_time', 10, 80), makeSeries('throughput', 100, 100)];
}

describe('IntelligentFaultClassifier prototype embedding cache', () => {
  it('embeds the eleven static prototypes only once across repeated classify() calls', async () => {
    const counting = createCountingEmbedder();
    const classifier = new IntelligentFaultClassifier({
      embeddingProvider: { embed: counting.embed },
    });
    const metrics = neutralMetrics();

    await classifier.classify(metrics, 0.2, 0, 0);
    await classifier.classify(metrics, 0.2, 0, 0);

    // Before the fix: the prototype batch is embedded on EVERY call (2 times).
    // After the fix: the query is embedded twice, the prototypes only once.
    expect(counting.prototypeBatchCount()).toBe(1);
    expect(counting.totalCalls()).toBe(3);
  });

  it('scopes the prototype cache to the provider instance', async () => {
    const first = createCountingEmbedder();
    const second = createCountingEmbedder();
    const classifierA = new IntelligentFaultClassifier({
      embeddingProvider: { embed: first.embed },
    });
    const classifierB = new IntelligentFaultClassifier({
      embeddingProvider: { embed: second.embed },
    });
    const metrics = neutralMetrics();

    await classifierA.classify(metrics, 0.2, 0, 0);
    await classifierB.classify(metrics, 0.2, 0, 0);

    // Two distinct provider objects must each embed their own prototype copy;
    // a single global cache keyed only on text would silently share vectors.
    expect(first.prototypeBatchCount()).toBe(1);
    expect(second.prototypeBatchCount()).toBe(1);
  });

  it('does not cache a failed prototype embedding', async () => {
    let attempts = 0;
    const provider: { embed(texts: string[]): Promise<Float64Array[]> } = {
      async embed(texts: string[]): Promise<Float64Array[]> {
        const isPrototypeBatch =
          texts.length === PROTOTYPE_COUNT && texts.some((t) => t.includes(CPU_PROTOTYPE_PROBE));
        if (isPrototypeBatch && attempts === 0) {
          attempts++;
          throw new Error('transient embedding failure');
        }
        return texts.map(() => new Float64Array(64));
      },
    };
    const classifier = new IntelligentFaultClassifier({ embeddingProvider: provider });
    const metrics = neutralMetrics();

    // First call: prototype embed throws and is swallowed -> heuristic fallback.
    await classifier.classify(metrics, 0.2, 0, 0);
    // Second call: must retry the prototype embed, not reuse a cached failure.
    await classifier.classify(metrics, 0.2, 0, 0);

    expect(attempts).toBe(1);
  });
});
