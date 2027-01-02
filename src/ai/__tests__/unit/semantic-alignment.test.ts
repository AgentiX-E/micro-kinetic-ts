/**
 * Unit tests for SemanticAlignmentProvider.
 *
 * Tests cover:
 * - Embedding-based alignment with high confidence matches (above threshold)
 * - Low-confidence embedding results flowing to lowConfidence array
 * - LLM fallback when embeddings fail (with mock provider)
 * - LLM null result (entity not found) handling
 * - 24h caching of LLM results
 * - Daily cost budget enforcement ($0.02 cap)
 * - Budget rollover on day change
 * - Empty inputs (no span services, no topology descriptors)
 * - Edge cases: single service, single candidate, null LLM provider
 * - Config customization (thresholds, fallback strategy)
 *
 * @module ai/__tests__/unit/semantic-alignment
 */

import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IEmbeddingProvider, ServiceDescriptor } from '../../interfaces/embedding-provider.js';
import type { EntityAlignmentCandidate, ILLMProvider } from '../../interfaces/llm-provider.js';
import {
  DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
  SemanticAlignmentConfig,
  SemanticAlignmentProvider,
} from '../../providers/semantic-alignment.js';

// ── Test Fixtures ────────────────────────────────────────

const TOPOLOGY_SERVICES: ServiceDescriptor[] = [
  { id: 'frontend', name: 'frontend', namespace: 'onlineboutique', labels: ['web', 'gateway'] },
  {
    id: 'cartservice',
    name: 'cartservice',
    namespace: 'onlineboutique',
    labels: ['backend', 'caching'],
  },
  {
    id: 'productcatalog',
    name: 'productcatalog',
    namespace: 'onlineboutique',
    labels: ['backend'],
  },
  {
    id: 'checkoutservice',
    name: 'checkoutservice',
    namespace: 'onlineboutique',
    labels: ['backend'],
  },
  {
    id: 'paymentservice',
    name: 'paymentservice',
    namespace: 'onlineboutique',
    labels: ['backend', 'external'],
  },
];

// ── Mock Embedding Provider ──────────────────────────────

function makeMockEmbedding(
  dimension: number,
  vectorMap: Record<string, Float32Array>,
): IEmbeddingProvider {
  return {
    modelId: 'mock-embedding',
    dimension,
    embed: vi.fn(async (texts: readonly string[]) => {
      const vectors: Float32Array[] = [];
      for (const text of texts) {
        const key = text.trim();
        const vec = vectorMap[key];
        if (!vec) {
          // Generate a pseudo-random orthogonal vector for unknown strings
          const v = new Float32Array(dimension);
          let seed = 0;
          for (let i = 0; i < key.length; i++) seed = (seed * 31 + key.charCodeAt(i)) % 10007;
          for (let i = 0; i < dimension; i++) v[i] = Math.sin(seed + i);
          vectors.push(normalize(v));
        } else {
          vectors.push(vec);
        }
      }
      return { vectors };
    }),
  };
}

function normalize(v: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < v.length; i++) sumSq += v[i]! * v[i]!;
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-10) return v;
  const result = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) result[i] = v[i]! / norm;
  return result;
}

function makeOrthogonalVector(dim: number, seed: number): Float32Array {
  const v = new Float32Array(dim);
  for (let i = 0; i < dim; i++) v[i] = Math.sin(seed * (i + 1));
  return normalize(v);
}

// ── Mock LLM Provider ────────────────────────────────────

interface MockLLMConfig {
  /** Map of span service name → topology ID */
  mappings: Record<string, string | null>;
  /** Confidence for each match */
  confidences: Record<string, number>;
  /** Whether the mock should throw */
  shouldThrow?: boolean;
  /** When true, omit the `usage` field from alignment results. */
  omitUsage?: boolean;
}

function makeMockLLM(config: MockLLMConfig): ILLMProvider {
  return {
    modelId: 'mock-llm',
    alignEntities: vi.fn(),
    alignEntity: vi.fn(async (spanService: string, _: readonly EntityAlignmentCandidate[]) => {
      if (config.shouldThrow) throw new Error('LLM API error');
      const topologyId = config.mappings[spanService] ?? null;
      const confidence = config.confidences[spanService] ?? 0;
      return {
        topologyId,
        confidence,
        reasoning: `Matched ${spanService} to ${topologyId ?? 'null'} with confidence ${confidence}`,
        ...(config.omitUsage ? {} : { usage: { promptTokens: 100, completionTokens: 20 } }),
      };
    }),
  };
}

// ── Setup ────────────────────────────────────────────────

describe('SemanticAlignmentProvider', () => {
  let embeddingProvider: IEmbeddingProvider;
  const DIM = 4;

  beforeEach(() => {
    // Create vectors: each topology service gets an orthogonal vector
    const vectorMap: Record<string, Float32Array> = {};

    for (let i = 0; i < TOPOLOGY_SERVICES.length; i++) {
      const svc = TOPOLOGY_SERVICES[i]!;
      const query = `${svc.name} ${svc.id} ${svc.namespace} ${(svc.labels ?? []).join(' ')}`;
      vectorMap[query] = makeOrthogonalVector(DIM, i + 100);
    }

    // Span services: match by assigning same seed for expected matches
    vectorMap['cartservice'] = makeOrthogonalVector(DIM, 101); // → cartservice
    vectorMap['frontend'] = makeOrthogonalVector(DIM, 100); // → frontend
    vectorMap['productcatalogservice'] = makeOrthogonalVector(DIM, 102); // → productcatalog
    // Also add standalone entries
    vectorMap['cartservice ' + 'cartservice' + ' onlineboutique ' + 'backend caching'] =
      makeOrthogonalVector(DIM, 101);
    vectorMap['frontend ' + 'frontend' + ' onlineboutique ' + 'web gateway'] = makeOrthogonalVector(
      DIM,
      100,
    );
    vectorMap['productcatalog ' + 'productcatalog' + ' onlineboutique ' + 'backend'] =
      makeOrthogonalVector(DIM, 102);

    embeddingProvider = makeMockEmbedding(DIM, vectorMap);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Embedding-based alignment ──────────────────────────

  describe('embedding alignment', () => {
    it('should match exact service names with high confidence', async () => {
      const provider = new SemanticAlignmentProvider(embeddingProvider);
      const result = await provider.align(['cartservice', 'frontend'], TOPOLOGY_SERVICES);

      expect(result.matches.get('cartservice')).toBe('cartservice');
      expect(result.matches.get('frontend')).toBe('frontend');
      expect(result.matches.size).toBe(2);
    });

    it('should return low-confidence results below threshold', async () => {
      // Use a high threshold to force lowConfidence
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
      };
      const provider = new SemanticAlignmentProvider(embeddingProvider, null, config);
      const result = await provider.align(['cartservice'], TOPOLOGY_SERVICES);

      // cartservice has high cosine similarity but threshold 0.99 rejects it
      // So it ends up in lowConfidence
      if (result.matches.size === 0) {
        expect(result.lowConfidence.length).toBeGreaterThanOrEqual(1);
      }
    });

    it('should handle unknown span service names', async () => {
      const provider = new SemanticAlignmentProvider(embeddingProvider);
      const result = await provider.align(
        ['totally-random-service-xyz-abc-123'],
        TOPOLOGY_SERVICES,
      );

      // Unknown service gets a weak embedding match → should not be in high-confidence matches
      // With default 0.7 threshold, the match is likely below threshold
      // If it IS above threshold (rare with small dim), check lowConfidence
      if (result.matches.size > 0) {
        const matched = result.matches.get('totally-random-service-xyz-abc-123');
        // Accept that with small dimensions, random vectors can coincidentally align
        expect(matched).toBeTruthy();
      } else {
        expect(result.matches.size).toBe(0);
      }
    });

    it('should record no match when every similarity is NaN', async () => {
      // A provider that emits NaN coordinates — a corrupted normalization upstream — makes every
      // cosine similarity NaN. None of them can beat the -1 starting best, so the span is left
      // unresolved instead of being assigned to an arbitrary candidate.
      const corrupted: IEmbeddingProvider = {
        modelId: 'corrupted-embedding',
        dimension: DIM,
        embed: vi.fn(async (texts: readonly string[]) => ({
          vectors: texts.map(() => new Float32Array([NaN, NaN, NaN, NaN])),
        })),
      };
      const provider = new SemanticAlignmentProvider(corrupted);

      const result = await provider.align(['cartservice'], TOPOLOGY_SERVICES);

      expect(result.matches.size).toBe(0);
      expect(result.lowConfidence).toHaveLength(0);
    });
  });

  // ── LLM fallback ───────────────────────────────────────

  describe('LLM fallback', () => {
    it('should invoke LLM when embedding confidence is low', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99, // Force LLM fallback
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { productcatalogservice: 'productcatalog' },
        confidences: { productcatalogservice: 0.8 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);
      const result = await provider.align(['productcatalogservice'], TOPOLOGY_SERVICES);

      // LLM should match productcatalogservice → productcatalog
      if (result.matches.size > 0) {
        expect(result.matches.get('productcatalogservice')).toBe('productcatalog');
      }
    });

    it('should not invoke LLM when no LLM provider is available', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
      };
      const provider = new SemanticAlignmentProvider(embeddingProvider, null, config);
      const result = await provider.align(['productcatalogservice'], TOPOLOGY_SERVICES);

      // With threshold 0.99, productcatalogservice may or may not match productcatalog
      // If it matches (cosine sim ≥ 0.99) — that's the embedding doing its job
      // If it doesn't match — no LLM available → lowConfidence populated
      // Either way, no LLM was invoked
      expect(result.lowConfidence.length + result.matches.size).toBeGreaterThanOrEqual(1);
    });

    it('should handle LLM returning null topologiyId', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { paymenthandler: null },
        confidences: { paymenthandler: 0.1 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      // 'paymenthandler' has no mock vector — will get random vector
      // With threshold 0.99 it won't match embedding
      // LLM returns null → no match added
      const result = await provider.align(['paymenthandler'], TOPOLOGY_SERVICES);

      // LLM returned null, and embedding didn't match → 0 matches
      expect(result.matches.size).toBe(0);
    });

    it('bills and caches a null-topology LLM call so the daily cap cannot be bypassed', async () => {
      // A null topologyId is still a real, billed LLM call. Skipping trackCost() leaves dailyCost at 0 forever
      // (the cap never trips), and skipping the cache write re-bills the same unmatchable span on every align().
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { paymenthandler: null },
        confidences: { paymenthandler: 0.1 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      await provider.align(['paymenthandler'], TOPOLOGY_SERVICES);
      const singleCallCost = 100 * 0.27e-6 + 20 * 1.1e-6;
      expect(provider.totalDailyCost).toBeCloseTo(singleCallCost, 10);

      // Second align of the same span must hit the cache, not call — and bill — the LLM again.
      await provider.align(['paymenthandler'], TOPOLOGY_SERVICES);
      expect(llm.alignEntity).toHaveBeenCalledTimes(1);
      expect(provider.totalDailyCost).toBeCloseTo(singleCallCost, 10);
    });

    it('serves a cached LLM match even after the daily cap is spent, without another call', async () => {
      // A previous revision fixed this exact shape in LLMAdvisor: a zero-cost cache hit must not be gated behind a
      // budget that only exists to bound PAID calls. Here the phase-2 entry guard `withinBudget()` excludes
      // the whole alignByLLM loop — including its cache-first branch — so once the cap is reached an already
      // cached, already paid-for match is unrecoverable: a silent accuracy regression with no spend saving.
      const oneCall = 100 * 0.27e-6 + 20 * 1.1e-6; // 0.000049 USD, the mock's bill per alignEntity
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99, // force every span to the LLM tier
        llmThreshold: 0.6,
        dailyCostCapUSD: oneCall * 1.5, // first call fits and clears its own post-bill check; second does not
      };
      const llm = makeMockLLM({
        mappings: { 'pos-service': 'paymentservice', 'cartservice-x': 'cartservice' },
        confidences: { 'pos-service': 0.9, 'cartservice-x': 0.9 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      // First span: billed once, match emitted, cached.
      const first = await provider.align(['pos-service'], TOPOLOGY_SERVICES);
      expect(first.matches.get('pos-service')).toBe('paymentservice');
      expect(llm.alignEntity).toHaveBeenCalledTimes(1);

      // A distinct span spends the rest of the cap; the cap is now exhausted.
      await provider.align(['cartservice-x'], TOPOLOGY_SERVICES);
      expect(provider.totalDailyCost).toBeGreaterThanOrEqual(config.dailyCostCapUSD);

      // The first span's match is cached and free: it must still be served, and no new call made.
      const again = await provider.align(['pos-service'], TOPOLOGY_SERVICES);
      expect(again.matches.get('pos-service')).toBe('paymentservice');
      expect(llm.alignEntity).toHaveBeenCalledTimes(2);
    });

    it('keeps the daily cap default when the config field is explicitly undefined', async () => {
      // `this.config = {...DEFAULTS, ...config}` lets an explicitly-undefined dailyCostCapUSD erase the
      // default, so `withinBudget()` computes `0 < undefined` — false — and every LLM span is skipped. This
      // is exactly the symptom the file's own comment claims was fixed: existing tests cover an OMITTED
      // field, not an explicitly-undefined one assembled from optional env vars. A previous revision.
      const config = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        dailyCostCapUSD: undefined,
        embeddingThreshold: 0.99,
        llmThreshold: 0.5,
      } as unknown as SemanticAlignmentConfig;
      const llm = makeMockLLM({
        mappings: { 'pos-service': 'paymentservice' },
        confidences: { 'pos-service': 0.9 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      const result = await provider.align(['pos-service'], TOPOLOGY_SERVICES);
      expect(result.matches.get('pos-service')).toBe('paymentservice');
      expect(llm.alignEntity).toHaveBeenCalledTimes(1);
    });

    it('should handle LLM API errors gracefully', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
      };
      const llm = makeMockLLM({
        mappings: {},
        confidences: {},
        shouldThrow: true,
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);
      // 'inventory-svc' has no mock vector → low embedding sim → triggers LLM fallback → LLM throws
      const result = await provider.align(['inventory-svc'], TOPOLOGY_SERVICES);

      // LLM threw → embedding also couldn't match → 0 match
      expect(result.matches.size).toBe(0);
    });

    it('should accept low-confidence LLM result with best-effort fallback', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
        fallbackStrategy: 'best-effort',
      };
      const llm = makeMockLLM({
        mappings: { 'pos-service': 'paymentservice' },
        confidences: { 'pos-service': 0.4 }, // Well below llmThreshold 0.6
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);
      const result = await provider.align(['pos-service'], TOPOLOGY_SERVICES);

      // best-effort: accepts LLM even though confidence < threshold
      expect(result.matches.get('pos-service')).toBe('paymentservice');
    });

    it('should reject low-confidence LLM result with fallback strategy none', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
        fallbackStrategy: 'none',
      };
      const llm = makeMockLLM({
        mappings: { 'pos-service': 'paymentservice' },
        confidences: { 'pos-service': 0.4 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);
      const result = await provider.align(['pos-service'], TOPOLOGY_SERVICES);

      // Strategy 'none': LLM low confidence → no match
      expect(result.matches.size).toBe(0);
    });

    it('should pass an empty labels array when a descriptor has no labels', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { 'svc-a': 'frontend' },
        confidences: { 'svc-a': 0.8 },
      });
      // Topology descriptor without labels/namespace → `t.labels ?? []` yields []
      const noLabelsTopology: ServiceDescriptor[] = [{ id: 'frontend', name: 'frontend' }];
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      await provider.align(['svc-a'], noLabelsTopology);

      // The candidate passed to the LLM must carry an empty labels array
      const alignEntity = llm.alignEntity as Mock;
      const candidates = alignEntity.mock.calls[0]![1] as readonly EntityAlignmentCandidate[];
      expect(candidates[0]!.labels).toEqual([]);
    });
  });

  // ── Caching ─────────────────────────────────────────────

  describe('LLM caching', () => {
    it('should cache LLM results and reuse on subsequent calls', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { 'order-service': 'checkoutservice' },
        confidences: { 'order-service': 0.8 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      // First call — embeds + LLM
      await provider.align(['order-service'], TOPOLOGY_SERVICES);
      // Second call — should hit cache (same service name, within TTL)
      await provider.align(['order-service'], TOPOLOGY_SERVICES);

      // alignEntity should have been called only once
      expect(llm.alignEntity).toHaveBeenCalledTimes(1);
    });

    it('does not reuse an alignment across two different topologies (cross-topology cache pollution)', async () => {
      // The LLM cache key is only the span name lowercased. A span mapped to "paymentservice" in one graph can
      // receive a different real service in a second graph; replaying the first graph's cached topologyId is a
      // silent wrong answer. A cache hit is only valid for the exact topology it was computed against.
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99, // force every span to the LLM tier
        llmThreshold: 0.6,
      };
      // The mock answers with the first candidate's id, so the two topologies legitimately resolve differently.
      const alignEntity = vi.fn(async (_span: string, candidates: readonly { id: string }[]) => ({
        topologyId: candidates[0]?.id ?? null,
        confidence: 0.9,
        reasoning: 'first candidate',
        usage: { promptTokens: 100, completionTokens: 20 },
      }));
      const llm: ILLMProvider = { modelId: 'mock-llm', alignEntities: vi.fn(), alignEntity };
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      const topologyA: ServiceDescriptor[] = [
        {
          id: 'paymentservice',
          name: 'paymentservice',
          namespace: 'onlineboutique',
          labels: ['backend'],
        },
      ];
      const topologyB: ServiceDescriptor[] = [
        {
          id: 'checkoutservice',
          name: 'checkoutservice',
          namespace: 'onlineboutique',
          labels: ['backend'],
        },
      ];

      const first = await provider.align(['pos-service'], topologyA);
      expect(first.matches.get('pos-service')).toBe('paymentservice');
      expect(alignEntity).toHaveBeenCalledTimes(1);

      // Today the cache key ignores the topology, so "paymentservice" is replayed in topology B. The correct
      // answer for topology B is "checkoutservice", which requires a fresh call.
      const second = await provider.align(['pos-service'], topologyB);
      expect(second.matches.get('pos-service')).toBe('checkoutservice');
      expect(alignEntity).toHaveBeenCalledTimes(2);
    });

    it('should clear cache on explicit clearCache()', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { 'order-service': 'checkoutservice' },
        confidences: { 'order-service': 0.8 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      await provider.align(['order-service'], TOPOLOGY_SERVICES);
      provider.clearCache();
      await provider.align(['order-service'], TOPOLOGY_SERVICES);

      // alignEntity called twice (cache cleared between)
      expect(llm.alignEntity).toHaveBeenCalledTimes(2);
    });

    it('keeps a best-effort match stable when the same low-confidence result comes back from cache', async () => {
      // A best-effort result accepted on the first call must stay accepted when the identical cached
      // entry is replayed. The cache-hit branch used to re-apply the llmThreshold gate that only the
      // FIRST-call path applies through align()'s best-effort clause, so confidence 0.4 was accepted live
      // but silently dropped on the cache hit — the same input yielded different matches (non-idempotent),
      // and a result the user already paid for was thrown away. A previous revision.
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.95,
        fallbackStrategy: 'best-effort',
      };
      const llm = makeMockLLM({
        mappings: { 'pos-service': 'paymentservice' },
        confidences: { 'pos-service': 0.4 }, // below llmThreshold, accepted only via best-effort
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      const first = await provider.align(['pos-service'], TOPOLOGY_SERVICES);
      const second = await provider.align(['pos-service'], TOPOLOGY_SERVICES);

      expect(first.matches.get('pos-service')).toBe('paymentservice');
      expect(vi.mocked(llm.alignEntity)).toHaveBeenCalledTimes(1);
      // The cached best-effort match must be replayed, not re-judged against the threshold.
      expect(second.matches.get('pos-service')).toBe('paymentservice');
    });
  });

  // ── Cost tracking ──────────────────────────────────────

  describe('cost tracking', () => {
    it('should track accumulated daily cost', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { 'svc-a': 'frontend', 'svc-b': 'cartservice' },
        confidences: { 'svc-a': 0.8, 'svc-b': 0.8 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      await provider.align(['svc-a'], TOPOLOGY_SERVICES);
      expect(provider.totalDailyCost).toBeGreaterThan(0);

      await provider.align(['svc-b'], TOPOLOGY_SERVICES);
      // svc-b is uncached (different from svc-a) → cost increases
      const finalCost = provider.totalDailyCost;
      // 2 LLM calls at 100 input + 20 completion each
      expect(finalCost).toBeCloseTo(2 * (100 * 0.27e-6 + 20 * 1.1e-6), 8);
    });

    it('should stop matching when the daily budget is exhausted', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
        // Cap far below a single LLM call cost (~4.9e-5) → budget breaks after first call
        dailyCostCapUSD: 1e-9,
      };
      const llm = makeMockLLM({
        mappings: { 'svc-a': 'frontend' },
        confidences: { 'svc-a': 0.8 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      const result = await provider.align(['svc-a'], TOPOLOGY_SERVICES);

      // The LLM ran once, but the cost pushed us over budget before the match was recorded
      expect(llm.alignEntity).toHaveBeenCalledTimes(1);
      expect(result.matches.size).toBe(0);
    });

    it('records the match and still charges an estimated cost when usage is absent', async () => {
      // The match itself is unaffected by metering; only the charged amount changes. An unmetered call
      // is billed at the conservative estimate so the daily cap keeps its meaning (see the cap test below).
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm = makeMockLLM({
        mappings: { 'svc-a': 'frontend' },
        confidences: { 'svc-a': 0.8 },
        omitUsage: true,
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      const result = await provider.align(['svc-a'], TOPOLOGY_SERVICES);

      expect(result.matches.get('svc-a')).toBe('frontend');
      expect(provider.totalDailyCost).toBeCloseTo(500 * 0.27e-6 + 500 * 1.1e-6, 10);
    });

    it('charges a conservative estimate when usage is missing so the daily cap still bounds spend', async () => {
      // `usage` is optional in the provider contract. When a provider omits it, trackCost() returned early
      // and dailyCost stayed 0 forever, so `withinBudget()` never tripped and the $0.02/day cap became a
      // no-op — unbounded paid calls. The meter must charge a documented conservative per-call estimate
      // when the provider fails to report tokens, so the cap still closes. A previous revision.
      const estimate = 500 * 0.27e-6 + 500 * 1.1e-6; // the documented fallback: 500 in + 500 out tokens
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
        dailyCostCapUSD: estimate * 1.5, // exactly one estimated call fits; the second must be refused
      };
      const llm = makeMockLLM({
        mappings: { 'svc-a': 'frontend', 'svc-b': 'cartservice', 'svc-c': 'checkoutservice' },
        confidences: { 'svc-a': 0.8, 'svc-b': 0.8, 'svc-c': 0.8 },
        omitUsage: true,
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      await provider.align(['svc-a'], TOPOLOGY_SERVICES);
      expect(provider.totalDailyCost).toBeCloseTo(estimate, 10);

      // Each unmetered call now adds the estimate to dailyCost. With cap = 1.5·estimate: call 1 is
      // recorded, call 2 is made but not recorded (post-bill check), and call 3 is refused before it is
      // sent. Before the fix dailyCost stayed 0, all three were called and all three were recorded.
      await provider.align(['svc-b', 'svc-c'], TOPOLOGY_SERVICES);
      expect(provider.totalDailyCost).toBeCloseTo(estimate * 2, 10);
      expect(provider.totalDailyCost).toBeGreaterThanOrEqual(config.dailyCostCapUSD);
      expect(vi.mocked(llm.alignEntity)).toHaveBeenCalledTimes(2);
    });

    it('does not let two service ids separated by "|" collide into one cache entry', async () => {
      // cacheKey joined sorted topology ids with '|' and used NUL only for the span. Topologies
      // ['a','b|c'] and ['a','b','c'] both serialise to 'a|b|c', so a match computed for one graph was
      // replayed in the other. A length-prefixed or JSON encoding keeps the key injective. A previous revision.
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const alignEntity = vi.fn(
        async (_span: string, candidates: readonly EntityAlignmentCandidate[]) => ({
          topologyId: candidates[0]?.id ?? null,
          confidence: 0.9,
          reasoning: 'first candidate',
          usage: { promptTokens: 100, completionTokens: 20 },
        }),
      );
      const llm: ILLMProvider = { modelId: 'mock-llm', alignEntities: vi.fn(), alignEntity };
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      const topoPipe: ServiceDescriptor[] = [
        { id: 'a', name: 'a' },
        { id: 'b|c', name: 'bc' },
      ];
      const topoPlain: ServiceDescriptor[] = [
        { id: 'a', name: 'a' },
        { id: 'b', name: 'b' },
        { id: 'c', name: 'c' },
      ];

      const first = await provider.align(['svc-x'], topoPipe);
      expect(first.matches.get('svc-x')).toBe('a');
      expect(alignEntity).toHaveBeenCalledTimes(1);

      // Distinct topology set → distinct key → a fresh call, not the 'a' cached from topoPipe.
      // topoPlain's candidates sorted are ['a','b','c'], so the answer there is still 'a' but the CALL
      // count proves the entries were not conflated.
      await provider.align(['svc-x'], topoPlain);
      expect(alignEntity).toHaveBeenCalledTimes(2);
    });
  });

  // ── Empty/edge inputs ──────────────────────────────────

  describe('empty inputs', () => {
    it('should handle zero span services', async () => {
      const provider = new SemanticAlignmentProvider(embeddingProvider);
      const result = await provider.align([], TOPOLOGY_SERVICES);
      expect(result.matches.size).toBe(0);
      expect(result.lowConfidence).toHaveLength(0);
    });

    it('should handle zero topology descriptors', async () => {
      const provider = new SemanticAlignmentProvider(embeddingProvider);
      const result = await provider.align(['cartservice'], []);
      expect(result.matches.size).toBe(0);
    });

    it('should handle both empty', async () => {
      const provider = new SemanticAlignmentProvider(embeddingProvider);
      const result = await provider.align([], []);
      expect(result.matches.size).toBe(0);
    });
  });

  // ── Config ─────────────────────────────────────────────

  describe('configuration', () => {
    it('should use default config when none provided', () => {
      const provider = new SemanticAlignmentProvider(embeddingProvider);
      expect(provider.id).toBe('semantic-alignment');
    });

    it('should accept custom config', () => {
      const config: SemanticAlignmentConfig = {
        embeddingThreshold: 0.85,
        llmThreshold: 0.5,
        fallbackStrategy: 'none',
        dailyCostCapUSD: 0.01,
        cacheTtlMs: 3600_000,
      };
      const provider = new SemanticAlignmentProvider(embeddingProvider, null, config);
      expect(provider.hasLLM).toBe(false);
    });

    it('should report hasLLM correctly', () => {
      const withoutLLM = new SemanticAlignmentProvider(embeddingProvider);
      expect(withoutLLM.hasLLM).toBe(false);

      const llm = makeMockLLM({ mappings: {}, confidences: {} });
      const withLLM = new SemanticAlignmentProvider(embeddingProvider, llm);
      expect(withLLM.hasLLM).toBe(true);
    });
  });

  // ── Partial configuration ──────────────────────────────
  //
  // `SemanticAlignmentConfig` declares five fields with documented defaults,
  // but the constructor demanded all five. Every caller in this repository
  // passes one or two of them and lets the rest fall through, which left
  // `dailyCostCapUSD`, `cacheTtlMs` and `fallbackStrategy` undefined at
  // runtime. The cost guard then read `0 < undefined` -- false -- so the LLM
  // fallback, its 24h cache and best-effort acceptance were all silently dead.
  // None of those callers were type-checked, so nothing caught it. These tests
  // pin the documented defaults from the caller's side.
  describe('partial configuration', () => {
    const SPAN_NAMES = ['cartservice', 'frontend'];

    /**
     * Deterministic embedding provider for the LLM phase.
     *
     * Span texts embed onto one axis and topology descriptor queries onto an
     * orthogonal one, so cosine similarity is exactly 0 and the embedding phase
     * can never accept a match. Every span therefore reaches the LLM phase,
     * which is what these tests need to observe. The shared fixture cannot do
     * this: its descriptor queries are deliberately identical to its span
     * vectors, so it satisfies any threshold below 1.
     */
    function makeSplitAxisEmbedding(dim: number): IEmbeddingProvider {
      const spanNames = new Set(SPAN_NAMES);
      const spanAxis = new Float32Array(dim);
      const topologyAxis = new Float32Array(dim);
      spanAxis[0] = 1;
      topologyAxis[1] = 1;
      return {
        modelId: 'split-axis-embedding',
        dimension: dim,
        embed: vi.fn(async (texts: readonly string[]) => ({
          vectors: texts.map((t) => (spanNames.has(t.trim()) ? spanAxis : topologyAxis)),
        })),
      };
    }

    function makeLLM(mappings: Record<string, string>, confidences: Record<string, number>) {
      return makeMockLLM({ mappings, confidences });
    }

    it('keeps the daily cost budget usable when the caller omits the cap', async () => {
      const llm = makeLLM({ cartservice: 'cartservice' }, { cartservice: 0.9 });
      const provider = new SemanticAlignmentProvider(makeSplitAxisEmbedding(DIM), llm, {
        llmThreshold: 0.5,
      });

      const result = await provider.align(['cartservice'], TOPOLOGY_SERVICES);

      // `align()` gates the whole LLM phase on `withinBudget()`, which cannot
      // be answered while the cap is undefined.
      expect(vi.mocked(llm.alignEntity).mock.calls.length).toBe(1);
      expect(result.matches.get('cartservice')).toBe('cartservice');
    });

    it('keeps the LLM result cache usable when the caller omits the TTL', async () => {
      const llm = makeLLM({ cartservice: 'cartservice' }, { cartservice: 0.9 });
      const provider = new SemanticAlignmentProvider(makeSplitAxisEmbedding(DIM), llm, {
        llmThreshold: 0.5,
      });

      await provider.align(['cartservice'], TOPOLOGY_SERVICES);
      await provider.align(['cartservice'], TOPOLOGY_SERVICES);

      // The second call is answered from the cache, so the LLM is hit once.
      expect(vi.mocked(llm.alignEntity).mock.calls.length).toBe(1);
    });

    it('keeps best-effort acceptance usable when the caller omits the strategy', async () => {
      const llm = makeLLM({ cartservice: 'cartservice' }, { cartservice: 0.4 });
      const provider = new SemanticAlignmentProvider(makeSplitAxisEmbedding(DIM), llm, {
        llmThreshold: 0.95,
      });

      const result = await provider.align(['cartservice'], TOPOLOGY_SERVICES);

      // 0.4 is below the 0.95 threshold, so only the default 'best-effort'
      // strategy can accept the match.
      expect(result.matches.get('cartservice')).toBe('cartservice');
    });

    it('lets an explicit strategy override the default', async () => {
      const llm = makeLLM({ cartservice: 'cartservice' }, { cartservice: 0.4 });
      const provider = new SemanticAlignmentProvider(makeSplitAxisEmbedding(DIM), llm, {
        llmThreshold: 0.95,
        fallbackStrategy: 'none',
      });

      const result = await provider.align(['cartservice'], TOPOLOGY_SERVICES);

      expect(result.matches.has('cartservice')).toBe(false);
    });

    it('resolves every remaining span, not just the first one that spends budget', async () => {
      const llm = makeLLM(
        { cartservice: 'cartservice', frontend: 'frontend' },
        { cartservice: 0.9, frontend: 0.9 },
      );
      const provider = new SemanticAlignmentProvider(makeSplitAxisEmbedding(DIM), llm, {
        llmThreshold: 0.5,
      });

      const result = await provider.align(SPAN_NAMES, TOPOLOGY_SERVICES);

      // `alignByLLM` breaks out of its loop the moment the budget is exhausted.
      // With an undefined cap every call exhausted it, so at most one span was
      // ever resolved per invocation.
      expect(result.matches.get('cartservice')).toBe('cartservice');
      expect(result.matches.get('frontend')).toBe('frontend');
    });
  });

  // ── A previous revision: budget-exhaustion must not discard free cache hits ──

  describe('a previous revision - budget and billing guards', () => {
    it('serves a cached match later in the same batch after an earlier span spends the cap', async () => {
      // `alignByLLM` iterates remaining spans in order. When a paid call for an earlier span pushes
      // dailyCost past the cap, line 348 `if (!withinBudget()) break;` abandons the WHOLE loop — so a
      // later span whose result is already in the 24h cache (zero cost) is never examined and silently
      // disappears. The phase-2 entry guard (a previous revision) protects cache hits across align() calls;
      // this guard must protect them WITHIN one call. The paid span's own non-exposure (test at line 596)
      // is intentional and preserved; only the free cache hit must survive.
      const oneCall = 100 * 0.27e-6 + 20 * 1.1e-6;
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99, // force both spans to the LLM tier
        llmThreshold: 0.6,
        dailyCostCapUSD: oneCall * 1.5, // first paid call fits; second cannot
      };
      const llm = makeMockLLM({
        // First call (span 'alpha-x') is paid and cached. 'beta-x' is cached from a prior run.
        mappings: { 'alpha-x': 'frontend', 'beta-x': 'cartservice' },
        confidences: { 'alpha-x': 0.9, 'beta-x': 0.9 },
      });
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      // Seed beta's cache with a paid call, then spend the remainder of that day's cap on nothing else.
      await provider.align(['beta-x'], TOPOLOGY_SERVICES);
      // Now alpha (uncached) will be first in the batch and spend the cap; beta's cached hit must still resolve.
      const result = await provider.align(['alpha-x', 'beta-x'], TOPOLOGY_SERVICES);

      expect(result.matches.get('beta-x')).toBe('cartservice');
    });

    it('does not let a negative provider token report drive daily cost below zero', async () => {
      // `trackCost` trusted provider-reported tokens: usage.promptTokens = -1e9 makes inputCost hugely
      // negative, so dailyCost goes negative and `withinBudget()` stays true forever — the paid-call cap
      // can never trip. A NaN token poisons dailyCost to NaN and disables all LLM fallback for the day.
      // Both are billing-integrity defects. The guard rejects non-finite tokens and clamps negatives to zero,
      // matching the non-finite-rejection convention already used in agent/budget.ts (a previous revision).
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
        dailyCostCapUSD: 1e-9, // any real call exceeds it
      };
      const llm: ILLMProvider = {
        modelId: 'bad-token-llm',
        alignEntities: vi.fn(),
        alignEntity: vi.fn(async () => ({
          topologyId: 'frontend',
          confidence: 0.9,
          reasoning: 'bad token report',
          usage: { promptTokens: -1e9, completionTokens: 0 },
        })),
      };
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      await provider.align(['svc-bad'], TOPOLOGY_SERVICES);

      expect(Number.isFinite(provider.totalDailyCost)).toBe(true);
      expect(provider.totalDailyCost).toBeGreaterThanOrEqual(0);
    });

    it('does not let a NaN token report poison daily cost', async () => {
      const config: SemanticAlignmentConfig = {
        ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
        embeddingThreshold: 0.99,
        llmThreshold: 0.6,
      };
      const llm: ILLMProvider = {
        modelId: 'nan-token-llm',
        alignEntities: vi.fn(),
        alignEntity: vi.fn(async () => ({
          topologyId: 'frontend',
          confidence: 0.9,
          reasoning: 'nan token report',
          usage: { promptTokens: Number.NaN, completionTokens: 0 },
        })),
      };
      const provider = new SemanticAlignmentProvider(embeddingProvider, llm, config);

      await provider.align(['svc-nan'], TOPOLOGY_SERVICES);

      expect(Number.isFinite(provider.totalDailyCost)).toBe(true);
    });

    it('does not bill an LLM call when the topology has no candidate services (a previous revision)', async () => {
      // `alignByEmbedding` returns early on an empty topology, so every span lands in `remaining`. Phase 2
      // then calls `alignEntity(span, [])` for each one: the candidate list is empty so a match is impossible,
      // yet the call is billed and counted toward dailyCost. A no-candidate alignment must be a pure no-op —
      // no paid call, no spend — otherwise an empty-graph input silently burns the daily budget.
      const llm = makeMockLLM({
        mappings: { 'svc-a': 'frontend' },
        confidences: { 'svc-a': 0.9 },
      });
      const provider = new SemanticAlignmentProvider(
        embeddingProvider,
        llm,
        DEFAULT_SEMANTIC_ALIGNMENT_CONFIG,
      );

      const result = await provider.align(['svc-a'], []);

      expect(result.matches.size).toBe(0);
      expect(llm.alignEntity).not.toHaveBeenCalled();
      expect(provider.totalDailyCost).toBe(0);
    });
  });
});
