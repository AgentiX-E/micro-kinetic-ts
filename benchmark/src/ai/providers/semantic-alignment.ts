/**
 * Semantic alignment provider — maps unknown span service names to known topology IDs.
 *
 * Uses embedding-based cosine similarity as the primary matching mechanism (zero cost).
 * When confidence is low, falls back to LLM inference with 24h caching and daily cost cap.
 *
 * Architecture:
 *   Primary: Embedding cosine similarity (covers ~95% of cases, zero API cost)
 *   Fallback: LLM semantic matching (covers ~5% of edge cases, $0.02/day budget)
 *
 * The provider is fully dataset-decoupled — it works with any service name pairs
 * without knowledge of any specific benchmark format.
 *
 * @module ai/providers/semantic-alignment
 */

import type {
  AlignmentFallbackStrategy,
  EntityAlignmentResult,
  IEmbeddingProvider,
  ServiceDescriptor,
} from '../interfaces/embedding-provider.js';
import type { ILLMProvider } from '../interfaces/llm-provider.js';
import { cosineSimilarity } from '../utils/similarity.js';

// ── Configuration ────────────────────────────────────────

/**
 * Configuration for the semantic alignment provider.
 */
export interface SemanticAlignmentConfig {
  /** Minimum cosine similarity to accept an embedding match (default: 0.7). */
  readonly embeddingThreshold: number;
  /** Minimum confidence for LLM matches (default: 0.6). */
  readonly llmThreshold: number;
  /** Fallback strategy when no match is found (default: 'best-effort'). */
  readonly fallbackStrategy: AlignmentFallbackStrategy;
  /** Maximum daily LLM cost in USD (default: 0.02). */
  readonly dailyCostCapUSD: number;
  /** Cache TTL for LLM results in milliseconds (default: 24h). */
  readonly cacheTtlMs: number;
}

export const DEFAULT_SEMANTIC_ALIGNMENT_CONFIG: SemanticAlignmentConfig = Object.freeze({
  embeddingThreshold: 0.7,
  llmThreshold: 0.6,
  fallbackStrategy: 'best-effort' as const,
  dailyCostCapUSD: 0.02,
  cacheTtlMs: 24 * 60 * 60 * 1000,
});

// ── Cache Entry ──────────────────────────────────────────

interface LlmCacheEntry {
  /** `null` records a billed call that found no topology match; it is cached to avoid re-billing it. */
  result: string | null;
  confidence: number;
  timestamp: number;
}

/**
 * Upper bound on cached embedding batches for one provider instance.
 *
 * A long-running service sees unbounded distinct span/topology combinations;
 * an unbounded `Map` keyed on their text is a memory leak. Beyond this cap the
 * oldest batch (Map insertion order) is evicted. A previous revision.
 */
const EMBEDDING_BATCH_CACHE_MAX = 256;

/**
 * Conservative per-call token estimate charged when a provider omits `usage`.
 *
 * `usage` is optional in the ILLMProvider contract. A provider that declines to report tokens must not
 * turn the daily cap into a no-op: charging 0 leaves `dailyCost` at 0 forever, so `withinBudget()` never
 * closes and paid calls run unbounded. We charge a deliberately pessimistic 500 input + 500 output tokens
 * so a missing meter fails CLOSED on spend. A previous revision.
 */
const MISSING_USAGE_ESTIMATE = { promptTokens: 500, completionTokens: 500 } as const;

// ── Provider Implementation ──────────────────────────────

/**
 * Semantic alignment provider for service name matching.
 *
 * Takes unknown span service names and maps them to known topology service IDs
 * using a two-tier strategy:
 *
 * 1. **Embedding primary** — compute cosine similarity between span service name
 *    and each topology service descriptor. Accept matches above embeddingThreshold.
 *    This handles ~95% of cases at zero cost.
 *
 * 2. **LLM fallback** — for low-confidence embedding matches, invoke LLM to resolve
 *    semantic aliases like "order-service" ↔ "purchase-handler". Results are cached
 *    for 24h to avoid duplicate calls.
 *
 * Usage:
 * ```typescript
 * const provider = new SemanticAlignmentProvider(tfidfEmbedding, llmProvider);
 * const result = await provider.align(spanServices, topologyDescriptors);
 * ```
 */
export class SemanticAlignmentProvider {
  /** Provider metadata for logging. */
  public readonly id = 'semantic-alignment';

  /**
   * Effective configuration: the caller's overrides merged over
   * `DEFAULT_SEMANTIC_ALIGNMENT_CONFIG`. Always complete, so no consumer has to
   * re-derive a default.
   */
  private readonly config: SemanticAlignmentConfig;

  /** Accumulated LLM cost for the current day (resets on next day). */
  private dailyCost = 0;
  private currentDay = '';

  /** LLM result cache (serviceName → cache entry). */
  private readonly llmCache = new Map<string, LlmCacheEntry>();

  /**
   * Embedding batch cache (canonical text-batch key → vectors).
   *
   * The primary embedding phase is billed on a metered provider and the exact
   * same `[...spans, ...topologyQueries]` batch recurs across align() calls (a
   * fixed topology, repeated span aliases). Keying on the full ordered text
   * batch is content-addressed: a hit returns precisely the vectors a fresh
   * embed would produce, so this is scoring-neutral. Unlike the LLM cache it
   * carries no TTL — identical text yields identical vectors for a fixed
   * provider, and the LRU-style cap below bounds memory. A previous revision.
   */
  private readonly embeddingBatchCache = new Map<string, readonly Float32Array[]>();

  /**
   * @param embeddingProvider - Primary embedding provider (e.g., TF-IDF).
   * @param llmProvider - Optional LLM provider for fallback matching.
   * @param config - Alignment configuration overrides. Omitted fields take the
   *   documented defaults from `DEFAULT_SEMANTIC_ALIGNMENT_CONFIG`.
   */
  constructor(
    private readonly embeddingProvider: IEmbeddingProvider,
    private readonly llmProvider: ILLMProvider | null = null,
    config: Partial<SemanticAlignmentConfig> = {},
  ) {
    // Merge over the defaults rather than requiring the caller to supply all
    // five fields. The parameter used to be a complete `SemanticAlignmentConfig`
    // that every caller passed partially, and the difference was invisible
    // because none of them were type-checked. At runtime it meant
    // `dailyCostCapUSD`, `cacheTtlMs` and `fallbackStrategy` were `undefined`,
    // so `withinBudget()` computed `0 < undefined` -- false -- and the LLM
    // fallback was refused, its cache never hit, and best-effort acceptance
    // never applied. Exhausting that phantom budget also broke out of
    // `alignByLLM`'s loop, so at most one span was resolved per invocation.
    // Strip explicitly-undefined fields before merging: a caller assembling config from optional env vars can
    // pass `dailyCostCapUSD: undefined`, which otherwise erases the default and makes `withinBudget()` compute
    // `0 < undefined` — false — disabling the entire LLM fallback. Only real overrides win. A previous revision.
    const overrides = Object.fromEntries(
      Object.entries(config ?? {}).filter(([, value]) => value !== undefined),
    ) as Partial<SemanticAlignmentConfig>;
    this.config = { ...DEFAULT_SEMANTIC_ALIGNMENT_CONFIG, ...overrides };
  }

  // ── Public API ─────────────────────────────────────────

  /**
   * Align unknown span service names to known topology service IDs.
   *
   * @param spanServices - Unknown service names from spans/traces.
   * @param topologyServices - Known topology service descriptors.
   * @returns EntityAlignmentResult with matches and low-confidence entries.
   */
  async align(
    spanServices: readonly string[],
    topologyServices: readonly ServiceDescriptor[],
  ): Promise<EntityAlignmentResult> {
    // Phase 1: Embedding-based matching (primary, zero cost)
    const embeddingResults = await this.alignByEmbedding(spanServices, topologyServices);

    // Separate high-confidence matches from low-confidence ones
    const matches = new Map<string, string>();
    const lowConfidence: Array<{
      spanService: string;
      candidates: Array<{ topologyId: string; confidence: number }>;
    }> = [];
    const remaining: string[] = [];

    for (const spanSvc of spanServices) {
      const result = embeddingResults.get(spanSvc);
      if (result && result.confidence >= this.config.embeddingThreshold) {
        matches.set(spanSvc, result.topologyId);
      } else {
        if (result) {
          lowConfidence.push({
            spanService: spanSvc,
            candidates: [{ topologyId: result.topologyId, confidence: result.confidence }],
          });
        }
        remaining.push(spanSvc);
      }
    }

    // Phase 2: LLM fallback (secondary, cost-controlled). The budget gate lives INSIDE alignByLLM, after the
    // cache check: a cached match is free and must remain reachable even when today's paid-call cap is spent
    // (same shape as the LLMAdvisor fix in a previous revision). Gating the whole phase here would make a paid-for,
    // cached match unrecoverable — a silent accuracy regression that saves no spend.
    // A span can only be aligned to a candidate service. With an empty topology, `alignByEmbedding` already
    // returned early and every span landed in `remaining`; calling alignEntity(span, []) is a guaranteed-null
    // result that is still billed and counted toward dailyCost — an empty-graph input silently burns the budget.
    // Skip phase 2 entirely when there is no candidate to align against. A previous revision.
    if (this.llmProvider && remaining.length > 0 && topologyServices.length > 0) {
      const llmResults = await this.alignByLLM(remaining, topologyServices);

      for (const spanSvc of remaining) {
        const llmResult = llmResults.get(spanSvc);
        if (llmResult && llmResult.confidence >= this.config.llmThreshold) {
          matches.set(spanSvc, llmResult.topologyId);
        } else if (this.config.fallbackStrategy === 'best-effort' && llmResult) {
          // Best-effort: accept the top LLM candidate even if below threshold
          matches.set(spanSvc, llmResult.topologyId);
        }
      }
    }

    return { matches, lowConfidence };
  }

  /**
   * Total accumulated LLM cost for today.
   */
  get totalDailyCost(): number {
    this.rolloverDayCheck();
    return this.dailyCost;
  }

  /**
   * Reset the LLM result cache and the embedding batch cache.
   */
  clearCache(): void {
    this.llmCache.clear();
    this.embeddingBatchCache.clear();
  }

  /**
   * Check whether LLM provider is available.
   */
  get hasLLM(): boolean {
    return this.llmProvider !== null;
  }

  // ── Phase 1: Embedding Matching ────────────────────────

  /**
   * Match span service names against topology descriptors using cosine similarity.
   *
   * Strategy:
   * 1. Generate embeddings for all span names and topology descriptor names
   * 2. For each span name, find the topology descriptor with highest cosine similarity
   * 3. Return the best match with confidence = max cosine similarity
   */
  private async alignByEmbedding(
    spanServices: readonly string[],
    topologyServices: readonly ServiceDescriptor[],
  ): Promise<Map<string, { topologyId: string; confidence: number }>> {
    const result = new Map<string, { topologyId: string; confidence: number }>();

    if (spanServices.length === 0 || topologyServices.length === 0) {
      return result;
    }

    // Build enriched query strings for topology descriptors
    const topologyQueries = topologyServices.map((t) => this.buildDescriptorQuery(t));

    // Content-addressed batch key: the full ordered text list. JSON.stringify
    // preserves order and is unambiguous for service names/queries, so a hit
    // is exactly the batch that produced the cached vectors.
    const allTexts = [...spanServices, ...topologyQueries];
    const batchKey = JSON.stringify(allTexts);

    let vectors = this.embeddingBatchCache.get(batchKey);
    if (!vectors) {
      ({ vectors } = await this.embeddingProvider.embed(allTexts));
      this.embeddingBatchCache.set(batchKey, vectors);
      // Evict the oldest batch once the cap is exceeded (Map preserves insertion order).
      // With size > MAX >= 1 there is always at least one key to evict.
      if (this.embeddingBatchCache.size > EMBEDDING_BATCH_CACHE_MAX) {
        const oldest = this.embeddingBatchCache.keys().next().value!;
        this.embeddingBatchCache.delete(oldest);
      }
    }

    const spanVectors = vectors.slice(0, spanServices.length);
    const topoVectors = vectors.slice(spanServices.length);

    // For each span service, find the topology descriptor with highest similarity
    for (let i = 0; i < spanServices.length; i++) {
      let bestIdx = -1;
      let bestSim = -1;

      for (let j = 0; j < topologyServices.length; j++) {
        const sim = cosineSimilarity(spanVectors[i]!, topoVectors[j]!);
        if (sim > bestSim) {
          bestSim = sim;
          bestIdx = j;
        }
      }

      if (bestIdx >= 0) {
        result.set(spanServices[i]!, {
          topologyId: topologyServices[bestIdx]!.id,
          confidence: bestSim,
        });
      }
    }

    return result;
  }

  // ── Phase 2: LLM Fallback ──────────────────────────────

  /**
   * Cache key for one span in one topology.
   *
   * The same span name can resolve to different real services in different graphs (or across a graph
   * change between runs). Keying only on the span name let a cached topologyId from graph A be replayed in
   * graph B — a match that names a service which does not exist there. The topology is identified by its
   * sorted service ids so the key is stable regardless of descriptor order. A previous revision.
   */
  private cacheKey(spanService: string, topologyServices: readonly ServiceDescriptor[]): string {
    // Join with NUL, not '|': a service id may itself contain '|' (e.g. 'b|c'), so joining ids with
    // '|' made ['a','b|c'] and ['a','b','c'] collide into one key and replay a match across graphs.
    // JSON.stringify is injective over string arrays and keeps the sorted order stable. A previous revision.
    const topology = JSON.stringify(topologyServices.map((t) => t.id).sort());
    return `${topology}\u0000${spanService.toLowerCase()}`;
  }

  /**
   * Match remaining span services using LLM semantic inference.
   *
   * Uses ILLMProvider's alignEntities method with 24h caching
   * to avoid duplicate LLM calls for the same service name.
   */
  private async alignByLLM(
    spanServices: readonly string[],
    topologyServices: readonly ServiceDescriptor[],
  ): Promise<Map<string, { topologyId: string; confidence: number }>> {
    const result = new Map<string, { topologyId: string; confidence: number }>();

    // Invariant: `alignByLLM` is only invoked from `align()` after the guard
    // `this.llmProvider && remaining.length > 0`, so the provider is non-null here.
    const llm = this.llmProvider!;

    for (const spanSvc of spanServices) {
      // Check cache first — scoped to this topology, so a match from another graph cannot be replayed.
      const cacheKey = this.cacheKey(spanSvc, topologyServices);
      const cached = this.llmCache.get(cacheKey);
      const now = Date.now();
      if (cached && now - cached.timestamp < this.config.cacheTtlMs) {
        // A cached non-null result must be replayed to align() verbatim, with the SAME confidence the
        // live path returned. Do not re-apply the llmThreshold gate here: the first-call path (below)
        // puts every non-null topologyId into `result`, and align() alone decides whether a low score is
        // accepted (best-effort) or dropped (none). Re-judging on cache hit made the identical input
        // resolve on the first call but vanish from the cache — a paid result silently lost and a
        // non-idempotent provider. A previous revision.
        if (cached.result !== null) {
          result.set(spanSvc, {
            topologyId: cached.result,
            confidence: cached.confidence,
          });
        }
        continue;
      }

      // Uncached and over budget: this span needs a PAID call, so skip it. A cache hit above already returned,
      // so no free result is lost and no billed request is issued past the cap.
      if (!this.withinBudget()) continue;

      // Invoke LLM
      try {
        const llmResult = await llm.alignEntity(
          spanSvc,
          topologyServices.map((t) => ({
            id: t.id,
            name: t.name,
            namespace: t.namespace,
            labels: t.labels ?? [],
          })),
        );

        // A null topologyId is still a REAL, billed LLM call. Counting it only on a match left `dailyCost` at
        // zero for every unmatchable span — the daily-cap guard below never tripped — and skipping the cache
        // write re-billed the same span on every align(). Bill first, cache the outcome (including a null),
        // then decide whether to expose a match. A previous revision.
        this.trackCost(llmResult.usage);
        this.llmCache.set(cacheKey, {
          result: llmResult.topologyId,
          confidence: llmResult.confidence,
          timestamp: now,
        });

        if (llmResult.topologyId === null) {
          // No match found — the call is billed and cached, but nothing is emitted.
          continue;
        }

        // Budget was checked BEFORE the paid call (line 317). This post-bill check only decides whether to
        // EXPOSE this span's paid result, preserving the "over-budget result is not recorded" contract (see the
        // cost-tracking test). It must `continue`, not `break`: a LATER span in this same batch may be a free
        // 24h cache hit (checked at the top of the loop), and abandoning the whole loop silently drops that
        // already-paid-for match. A previous revision.
        if (!this.withinBudget()) continue;

        result.set(spanSvc, {
          topologyId: llmResult.topologyId,
          confidence: llmResult.confidence,
        });
      } catch {
        // LLM call failed — skip this service and continue
      }
    }

    return result;
  }

  // ── Helpers ────────────────────────────────────────────

  /**
   * Build an enriched query string for a topology descriptor.
   *
   * Combines id, name, namespace, and labels into a single string
   * for better embedding matching (e.g., "order-service" matches
   * "orderhandler" via shared "order" token).
   */
  private buildDescriptorQuery(desc: ServiceDescriptor): string {
    const parts: string[] = [desc.name, desc.id];
    if (desc.namespace) parts.push(desc.namespace);
    if (desc.labels?.length) parts.push(...desc.labels);
    return parts.join(' ');
  }

  // ── Budget Management ──────────────────────────────────

  /**
   * Check whether we're still within the daily cost budget.
   */
  private withinBudget(): boolean {
    this.rolloverDayCheck();
    return this.dailyCost < this.config.dailyCostCapUSD;
  }

  /**
   * Track LLM usage cost and rollover to new day if needed.
   */
  private trackCost(usage?: { promptTokens: number; completionTokens: number }): void {
    // A provider that omits `usage` must still be billed conservatively. Returning early here left
    // `dailyCost` at 0 for every such call, so the cap never tripped — an unbounded-spend hole for any
    // provider (or proxy) that does not report tokens. Charge the documented estimate instead. The
    // FINITE/NON-NEGATIVE guards below apply equally to the estimate and to reported usage. A previous revision.
    const metered = usage ?? MISSING_USAGE_ESTIMATE;

    // A provider-reported token count is an input we do not control. Two failure modes both break the daily
    // cap: a negative count makes dailyCost negative so `withinBudget()` stays true forever (unbounded paid
    // calls), and a NaN/Infinity count makes dailyCost NaN so every subsequent LLM call is refused. Clamp
    // negatives to zero (a negative token report is a defective meter, not a refund) and refuse non-finite
    // reports outright — the same finite/non-negative convention used by agent/budget.ts (a previous revision).
    // A previous revision.
    if (!Number.isFinite(metered.promptTokens) || !Number.isFinite(metered.completionTokens))
      return;
    const promptTokens = Math.max(0, metered.promptTokens);
    const completionTokens = Math.max(0, metered.completionTokens);

    // DeepSeek pricing: ~$0.27/1M input, ~$1.10/1M output
    const inputCost = promptTokens * (0.27 / 1_000_000);
    const outputCost = completionTokens * (1.1 / 1_000_000);

    this.rolloverDayCheck();
    this.dailyCost += inputCost + outputCost;
  }

  /**
   * Reset cost counter if the day has changed.
   */
  private rolloverDayCheck(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.currentDay) {
      this.dailyCost = 0;
      this.currentDay = today;
    }
  }
}
