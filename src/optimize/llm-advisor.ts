/**
 * LLM Advisor: DeepSeek Chain-of-Thought ranking for uncertainty resolution.
 *
 * When the GP surrogate has high variance (σ² too large to converge),
 * the LLM advisor provides heuristic ranking of unexplored configurations
 * based on RCA domain knowledge and experiment history.
 *
 * Cost budget: ≤ 2 calls per optimization cycle, ~$0.05/call.
 * Fallback: on API error or rate limit, returns uniform ranking (no-op).
 * Cache: 24-hour in-memory cache to avoid redundant API calls.
 *
 * API key: read from process.env.DEEPSEEK_API_KEY at runtime.
 * Never hardcoded.  Never committed.  .env file is in .gitignore.
 */

import { ChatCompletionError, createChatClient, type ChatClient } from '../ai/index.js';

import type { RCAConfiguration } from './config-space.js';
import type { SystemContext } from './types.js';

// ── Types ──

export interface ExperimentRecord {
  readonly config: RCAConfiguration;
  readonly accuracy: number;
}

export interface RankResult {
  /** Indices into the candidates array, sorted best-first */
  readonly ranking: readonly number[];
  /** Human-readable reasoning from the LLM */
  readonly reasoning: string;
  /** LLM's self-reported confidence [0, 1] */
  readonly confidence: number;
  /** Was this result from cache? */
  readonly fromCache: boolean;
}

export interface LLMAdvisorOptions {
  /** DeepSeek API base URL */
  readonly apiBase: string;
  /** Model name */
  readonly model: string;
  /** Maximum API calls per optimization cycle */
  readonly maxCallsPerCycle: number;
  /** Cache TTL in milliseconds (default: 24 hours) */
  readonly cacheTTL: number;
  /** Callback for progress logging (injectable for testing) */
  readonly onProgress?: (msg: string) => void;
  /**
   * Optional provider-agnostic chat client. When omitted, one is built from `DEEPSEEK_API_KEY` on the first call,
   * pointing at `${apiBase}/chat/completions`. Injecting a client swaps the provider without changing this class.
   */
  readonly client?: ChatClient;
}

// ── Cache entry ──

interface CacheEntry {
  readonly ranking: readonly number[];
  readonly reasoning: string;
  readonly confidence: number;
  readonly timestamp: number;
}

// ── Defaults ──

const DEFAULTS: LLMAdvisorOptions = {
  apiBase: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  maxCallsPerCycle: 2,
  cacheTTL: 24 * 60 * 60 * 1000, // 24 hours
};

// ── Prompt template ──

const SYSTEM_PROMPT = `You are an RCA (Root Cause Analysis) optimization advisor for microservice fault diagnosis.

You analyze experiment results from a configurable pipeline with parameters:
- baselineStrategy: how anomaly baselines are computed (q25, sliding-window, auto)
- correlationMethod: statistical correlation for edge weights (pearson, spearman)
- propagationMode: how child contributions aggregate (additive, multiplicative)
- enableCollisionAggregation: use Boltzmann Q(f,f) collision energy
- useTemporalCausality: use timing signals for edge direction
- decayAlpha: propagation depth sensitivity (0.5=favor leaf, 0.95=favor root)
- pruneEpsilon: cycle pruning threshold (smaller=keep more cycles)
- temporalBonus: timing signal weight in edge computation
- defaultWeight: uncorrelated edge fallback weight
- childContributionCap: maximum child contribution per node

Given the experiment history and candidate configurations, rank the candidates
by predicted accuracy improvement.  Consider:
1. Graph structure: dense graphs need higher pruneEpsilon, hubs need multiplicative propagation
2. Metric profiles: high spike-dominance favors q25 baseline, CV measures favor sliding-window
3. Trace coverage: high coverage reduces need for temporal causality
4. Degradation patterns: gradual faults need lower decayAlpha (propagate to root)

Output ONLY a JSON object: {"ranking": [candidate_index_0, ...], "reasoning": "...", "confidence": 0.XX}`;

// ── Implementation ──

export class LLMAdvisor {
  private readonly options: LLMAdvisorOptions;
  private readonly cache = new Map<string, CacheEntry>();
  private callCount = 0;

  constructor(options?: Partial<LLMAdvisorOptions>) {
    // An explicitly-undefined field from a caller assembling options from optional env vars must not erase a
    // default: `maxCallsPerCycle: undefined` otherwise disables the paid-call ceiling entirely and `cacheTTL:
    // undefined` makes cached answers immortal. Strip undefined keys so only real overrides win. A previous revision.
    const overrides = Object.fromEntries(
      Object.entries(options ?? {}).filter(([, value]) => value !== undefined),
    ) as Partial<LLMAdvisorOptions>;
    this.options = { ...DEFAULTS, ...overrides };
  }

  /** Require the key only on the path that actually builds the default DeepSeek client. */
  private requireApiKey(): string {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error('DEEPSEEK_API_KEY not set in environment');
    }
    return apiKey;
  }

  /** Current call count for this cycle */
  get callsThisCycle(): number {
    return this.callCount;
  }

  /** Reset cycle counter */
  resetCycle(): void {
    this.callCount = 0;
  }

  /**
   * Rank candidate configurations using CoT reasoning.
   * Falls back to uniform ranking when API is unavailable or budget exhausted.
   */
  async rank(
    history: readonly ExperimentRecord[],
    candidates: readonly RCAConfiguration[],
    context: SystemContext,
  ): Promise<RankResult> {
    // Cache check first: a cache hit costs nothing, so it must remain reachable even after the paid-call
    // budget is spent. A previous revision — checking the budget first swallowed fresh cache entries and turned a
    // free repeat into a uniform rank (a silent accuracy regression on repeated identical requests).
    const cacheKey = this.computeCacheKey(history, candidates, context);
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < this.options.cacheTTL) {
      return {
        ranking: cached.ranking,
        reasoning: cached.reasoning,
        confidence: cached.confidence,
        fromCache: true,
      };
    }

    // Budget check — only reached when the answer is not already cached.
    if (this.callCount >= this.options.maxCallsPerCycle) {
      return this.uniformRank(candidates, 'Budget exhausted');
    }

    // API call
    this.callCount++;
    try {
      const result = await this.callLLM(history, candidates, context);
      this.cache.set(cacheKey, {
        ranking: result.ranking,
        reasoning: result.reasoning,
        confidence: result.confidence,
        timestamp: Date.now(),
      });
      return { ...result, fromCache: false };
    } catch (err: unknown) {
      // Keep the HTTP status and the response detail in the message the old bare-fetch path produced, so callers
      // and the progress callback see the same information after routing through the shared transport.
      const msg =
        err instanceof ChatCompletionError
          ? err.status !== null
            ? `HTTP ${err.status}: ${err.detail}`
            : `${err.message}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : String(err);
      this.options.onProgress?.(`LLM advisor error: ${msg}`);
      return this.uniformRank(candidates, `API error: ${msg}`);
    }
  }

  /** Call the DeepSeek API through the provider-agnostic shared chat transport. */
  private async callLLM(
    history: readonly ExperimentRecord[],
    candidates: readonly RCAConfiguration[],
    context: SystemContext,
  ): Promise<Omit<RankResult, 'fromCache'>> {
    // The key is needed only to BUILD the default client. When a provider-agnostic client is injected it already
    // carries its own credentials, so requiring `DEEPSEEK_API_KEY` unconditionally turns a valid provider swap
    // into a uniform-rank fallback (and hard-couples this class to DeepSeek). A previous revision.
    const userPrompt = this.buildPrompt(history, candidates, context);
    const client =
      this.options.client ??
      createChatClient({
        apiKey: this.requireApiKey(),
        model: this.options.model,
        endpoint: `${this.options.apiBase}/chat/completions`,
        temperature: 0.3,
        maxTokens: 1024,
        responseFormat: 'json',
        // One billed attempt, matching the advisor's prior single-shot behaviour: an optimizer that is already
        // over its call budget must not quietly multiply its spend through transport retries.
        maxAttempts: 1,
      });

    const completion = await client.complete({ system: SYSTEM_PROMPT, user: userPrompt });
    return this.parseResponse(completion.text, candidates.length);
  }

  /** Build the user prompt from experiment history and context */
  private buildPrompt(
    history: readonly ExperimentRecord[],
    candidates: readonly RCAConfiguration[],
    context: SystemContext,
  ): string {
    const lines: string[] = [];
    lines.push(
      `System context: ${context.serviceCount} services, density=${context.graphDensity.toFixed(3)}, CV=${context.metricCV.toFixed(3)}, traceCoverage=${context.traceCoverage.toFixed(2)}, maxDepth=${context.maxDepth}`,
    );

    if (history.length > 0) {
      lines.push('\nExperiment history (config → accuracy):');
      for (let i = 0; i < history.length; i++) {
        const h = history[i]!;
        const c = h.config;
        lines.push(
          `  [${i}] ${c.discrete.baselineStrategy}/${c.discrete.correlationMethod}/` +
            `${c.discrete.propagationMode}/coll=${c.discrete.enableCollisionAggregation}/` +
            `temp=${c.discrete.useTemporalCausality}/α=${c.continuous.decayAlpha.toFixed(2)}/` +
            `ε=${c.continuous.pruneEpsilon.toExponential(1)} → ${(h.accuracy * 100).toFixed(1)}%`,
        );
      }
    } else {
      lines.push('\nNo experiment history yet — first iteration.');
    }

    lines.push('\nCandidates to rank:');
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      lines.push(
        `  [${i}] ${c.discrete.baselineStrategy}/${c.discrete.correlationMethod}/` +
          `${c.discrete.propagationMode}/coll=${c.discrete.enableCollisionAggregation}/` +
          `temp=${c.discrete.useTemporalCausality}/α=${c.continuous.decayAlpha.toFixed(2)}`,
      );
    }

    lines.push('\nRank these candidates. Output JSON only.');
    return lines.join('\n');
  }

  /** Parse LLM JSON response */
  private parseResponse(content: string, numCandidates: number): Omit<RankResult, 'fromCache'> {
    try {
      const json = JSON.parse(content) as {
        ranking: number[];
        reasoning: string;
        confidence: number;
      };

      // Validate ranking: must contain exactly all indices 0..n-1
      const sorted = [...json.ranking].sort((a, b) => a - b);
      const expected = Array.from({ length: numCandidates }, (_, i) => i);
      if (sorted.length !== numCandidates || !sorted.every((v, i) => v === expected[i])) {
        throw new Error(
          `Invalid ranking: expected [0..${numCandidates - 1}], got ${JSON.stringify(json.ranking)}`,
        );
      }

      return {
        ranking: json.ranking,
        reasoning: json.reasoning || 'No reasoning provided',
        confidence: Math.min(1, Math.max(0, json.confidence || 0.5)),
      };
    } catch (err: unknown) {
      // Every throw inside the try block is an Error (SyntaxError from
      // JSON.parse, TypeError from spreading a non-array ranking, or the
      // explicit ranking-validation Error), so the non-Error fallback branch
      // is unreachable here.
      throw new Error(`Failed to parse LLM response: ${(err as Error).message}`);
    }
  }

  /** Uniform fallback ranking */
  private uniformRank(candidates: readonly RCAConfiguration[], reason: string): RankResult {
    const ranking = Array.from({ length: candidates.length }, (_, i) => i);
    return {
      ranking,
      reasoning: reason,
      confidence: 0.0,
      fromCache: false,
    };
  }

  /**
   * Cache key derived from the FULL rendered prompt.
   *
   * The previous key covered only serviceCount, graphDensity, traceCoverage, counts and a couple of
   * history fields — but `buildPrompt` also renders `metricCV`, `maxDepth`, the candidate configurations
   * and several history fields. Two different questions could share a key: the second `rank()` returned the
   * first question's ranking as a cache hit, and the optimizer then discarded it as out of range, silently
   * skipping the LLM. Keying on the exact string sent as the user message makes the cache a function of what
   * the model actually sees, so a hit is only served for a byte-identical question.
   */
  private computeCacheKey(
    history: readonly ExperimentRecord[],
    candidates: readonly RCAConfiguration[],
    context: SystemContext,
  ): string {
    // The rendered prompt is necessary but not sufficient: its candidate lines intentionally abbreviate the
    // configuration to the discrete fields and decayAlpha, so two candidate sets that differ only in
    // pruneEpsilon, temporalBonus, defaultWeight, childContributionCap or a ranking weight render the same
    // string but are different questions. Append the exact configuration actually being ranked so a cache
    // hit is only served for a byte-identical candidate set. A previous revision.
    const configFingerprint = JSON.stringify(
      candidates.map((c) => ({
        continuous: c.continuous,
        ranking: c.ranking,
        discrete: c.discrete,
      })),
    );
    return `${this.buildPrompt(history, candidates, context)}\u0000${configFingerprint}`;
  }
}
