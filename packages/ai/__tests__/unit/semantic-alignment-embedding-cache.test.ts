import { describe, expect, it } from 'vitest';
import type {
  IEmbeddingProvider,
  ServiceDescriptor,
} from '../../src/interfaces/embedding-provider.js';
import { SemanticAlignmentProvider } from '../../src/providers/semantic-alignment.js';

/**
 * Cost regression for the semantic-alignment embedding phase.
 *
 * `alignByEmbedding` used to call `embed([...spans, ...topologyQueries])` on every
 * `align()` invocation. With a metered API embedding provider the identical batch
 * is re-billed on each call, although `buildDescriptorQuery` and the topology are
 * stable across a run. The fix is a content-addressed cache keyed on the exact
 * ordered text batch (no TTL, no manual invalidation — the key IS the content),
 * which returns precisely the vectors a fresh `embed` would have produced and is
 * therefore scoring-neutral.
 *
 * A REAL deterministic provider counts the batches it is asked to embed; no
 * stubs, no `vi.fn` returning canned vectors.
 */

interface CountingProvider extends IEmbeddingProvider {
  readonly callCount: () => number;
  readonly batches: () => readonly (readonly string[])[];
}

function createCountingEmbedder(dimension = 16): CountingProvider {
  let calls = 0;
  const seen: string[][] = [];
  const modelId = 'deterministic-hash-embedder';
  return {
    modelId,
    dimension,
    meta: { name: modelId, backend: 'test', requiresNetwork: false },
    callCount: () => calls,
    batches: () => seen,
    async embed(texts: readonly string[]) {
      calls++;
      seen.push([...texts]);
      const vectors = texts.map((text) => {
        const vec = new Float32Array(dimension);
        for (let i = 0; i < text.length; i++) {
          const slot = text.charCodeAt(i) % dimension;
          vec[slot] = (vec[slot] ?? 0) + 1;
        }
        let norm = 0;
        for (let i = 0; i < dimension; i++) norm += vec[i]! * vec[i]!;
        norm = Math.sqrt(norm) || 1;
        for (let i = 0; i < dimension; i++) vec[i] = vec[i]! / norm;
        return vec;
      });
      return { vectors };
    },
  };
}

const TOPOLOGY: ServiceDescriptor[] = [
  { id: 'frontend', name: 'frontend', namespace: 'ob', labels: ['web'] },
  { id: 'cart', name: 'cartservice', namespace: 'ob', labels: ['cache'] },
];

describe('SemanticAlignmentProvider embedding batch cache', () => {
  it('reuses the exact embedding batch across repeated identical align() calls', async () => {
    const embedder = createCountingEmbedder();
    const provider = new SemanticAlignmentProvider(embedder);

    await provider.align(['frontend-v2', 'cart-v2'], TOPOLOGY);
    await provider.align(['frontend-v2', 'cart-v2'], TOPOLOGY);

    expect(embedder.callCount()).toBe(1);
  });

  it('embeds again when the span set changes', async () => {
    const embedder = createCountingEmbedder();
    const provider = new SemanticAlignmentProvider(embedder);

    await provider.align(['frontend-v2'], TOPOLOGY);
    await provider.align(['checkout-v2'], TOPOLOGY);

    expect(embedder.callCount()).toBe(2);
  });

  it('clearCache() also drops the embedding cache', async () => {
    const embedder = createCountingEmbedder();
    const provider = new SemanticAlignmentProvider(embedder);

    await provider.align(['frontend-v2'], TOPOLOGY);
    provider.clearCache();
    await provider.align(['frontend-v2'], TOPOLOGY);

    expect(embedder.callCount()).toBe(2);
  });

  it('bounds the cache so unbounded span traffic cannot grow it without limit', async () => {
    const embedder = createCountingEmbedder();
    const provider = new SemanticAlignmentProvider(embedder);

    // 258 distinct batches exceed the 256-entry cap; eviction must run.
    for (let i = 0; i < 258; i++) {
      await provider.align([`svc-${i}`], TOPOLOGY);
    }
    expect(embedder.callCount()).toBe(258);

    // Re-requesting the very first batch after eviction re-embeds it.
    await provider.align(['svc-0'], TOPOLOGY);
    expect(embedder.callCount()).toBe(259);
  });
});
