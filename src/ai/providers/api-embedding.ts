/**
 * Vendor-agnostic API-based embedding provider.
 *
 * Sends HTTP POST requests to any OpenAI-compatible embedding endpoint.
 * Fully decoupled from any specific model vendor — all behavior is driven
 * by ApiEmbeddingConfig.
 *
 * Features:
 * - Batch processing with configurable maxBatchSize
 * - Automatic L2 normalization (optional, on by default)
 * - Exponential backoff retry for transient failures (408, 429, 500, 502, 503, 504)
 * - Custom request/response mappers for non-standard APIs
 * - Timeout control
 * - Dimension validation on response
 *
 * Usage:
 * ```typescript
 * import { ApiEmbeddingProvider } from '@agentix-e/micro-kinetic';
 *
 * const provider = new ApiEmbeddingProvider({
 *   endpoint: 'https://open.bigmodel.cn/api/paas/v4/embeddings',
 *   model: 'embedding-3',
 *   dimension: 2048,
 *   headers: { Authorization: `Bearer ${process.env.ZHIPU_API_KEY}` },
 * });
 *
 * const { vectors } = await provider.embed(['service-a', 'service-b']);
 * ```
 *
 * @module ai/providers
 */

import type {
  EmbeddingProviderMeta,
  IEmbeddingProvider,
} from '../interfaces/embedding-provider.js';
import { normalizeL2 } from '../utils/similarity.js';
import type { ApiEmbeddingConfig, ApiEmbeddingConfigInput } from './api-embedding-config.js';
import { DEFAULT_MAX_RETRY_DELAY_MS, resolveApiEmbeddingConfig } from './api-embedding-config.js';

/**
 * OpenAI-compatible embedding response shape.
 *
 * Matches the OpenAI /v1/embeddings response format, which is also
 * used by Zhipu GLM, DeepSeek, and many other providers.
 */
interface OpenAIEmbeddingResponse {
  readonly data: ReadonlyArray<{
    readonly embedding: readonly number[];
    readonly index: number;
  }>;
  readonly model: string;
  readonly usage?: {
    readonly prompt_tokens: number;
    readonly total_tokens: number;
  };
}

export class ApiEmbeddingProvider implements IEmbeddingProvider {
  public readonly modelId: string;
  public readonly dimension: number;
  private readonly config: ApiEmbeddingConfig;

  /**
   * Injected fetch function for testability.
   *
   * Defaults to globalThis.fetch. Tests can replace via `setFetch()`.
   */
  private _fetch: typeof fetch = globalThis.fetch;

  /**
   * Injectable sleep for backoff/retry-after waits. Defaults to a real timer; tests replace it to
   * record delays without waiting (same seam pattern as `_fetch`, not a mock of this provider).
   */
  private _sleep: (ms: number) => Promise<void> = sleep;

  /**
   * @param input - Partial config with endpoint, model, and dimension required.
   */
  /**
   * Replace the fetch implementation (for testing).
   *
   * @internal
   */
  _setFetch(fetchFn: typeof fetch): void {
    this._fetch = fetchFn;
  }

  /**
   * Replace the sleep implementation (for testing retry delays).
   *
   * @internal
   */
  _setSleep(sleepFn: (ms: number) => Promise<void>): void {
    this._sleep = sleepFn;
  }

  constructor(input: ApiEmbeddingConfigInput) {
    this.config = resolveApiEmbeddingConfig(input);
    this.modelId = this.config.model;
    this.dimension = this.config.dimension;
  }

  /**
   * Provider metadata for logging and observability.
   */
  get meta(): EmbeddingProviderMeta {
    return {
      name: `api-embedding:${this.modelId}`,
      backend: 'api',
      requiresNetwork: true,
    };
  }

  /**
   * Batch-generate embedding vectors.
   *
   * Splits large batches into chunks (respecting maxBatchSize),
   * sends concurrent HTTP requests, and reassembles results
   * in original order.
   */
  async embed(texts: readonly string[]): Promise<{
    readonly vectors: readonly Float32Array[];
  }> {
    if (texts.length === 0) {
      return { vectors: [] };
    }

    const maxBatch = this.config.maxBatchSize;
    const chunks: Array<readonly string[]> = [];

    for (let i = 0; i < texts.length; i += maxBatch) {
      chunks.push(texts.slice(i, i + maxBatch));
    }

    // Bounded-concurrency worker pool. A plain `Promise.all(chunks.map(...))` fires every chunk at
    // once: one alignment call with a large text set becomes N simultaneous POSTs to a single shared
    // endpoint, which triggers the provider's QPS limiter (a 429) even with ample resource packages.
    // Retry/backoff cannot fix a self-inflicted fan-out; the cap can. Each worker pulls the next
    // chunk index from a shared cursor, so at most `maxConcurrency` chunks are in flight, and results
    // land in a pre-sized slot so the output order still matches the input order. A previous revision.
    const results = Array.from<Float32Array[]>({ length: chunks.length });
    const workerCount = Math.min(this.config.maxConcurrency, chunks.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < chunks.length) {
        const index = next++;
        results[index] = await this.embedChunk(chunks[index]!);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    // Reassemble in order
    const vectors: Float32Array[] = [];
    for (const result of results) {
      vectors.push(...result);
    }

    return { vectors };
  }

  /**
   * Embed a single chunk (≤ maxBatchSize texts).
   */
  private async embedChunk(texts: readonly string[]): Promise<Float32Array[]> {
    const results = await this.requestWithRetry(texts);
    const parsed = this.parseResponse(results);

    // A provider can return fewer vectors than inputs (a truncated body, a rate-limit partial response, a
    // proxy cutting the payload). Downstream `semantic-alignment` indexes `vectors[i]!` by input position, so
    // a short result surfaced as an undefined TypeError far from the cause. Refuse it here with the counts.
    if (parsed.length !== texts.length) {
      throw new Error(
        `Embedding count mismatch: expected ${String(texts.length)}, got ${String(parsed.length)}`,
      );
    }

    if (this.config.normalize) {
      return parsed.map((v) => normalizeL2(v));
    }
    return parsed;
  }

  /**
   * Send API request with exponential backoff retry.
   *
   * Only transport/parse failures and statuses in `retryableStatuses` are retried. A status
   * outside that set is permanent (bad credentials, malformed request, missing model), so it is
   * thrown as {@link PermanentApiError} and the catch below rethrows it without spending the
   * remaining attempts — a 401 must bill one call, not `maxAttempts` calls.
   */
  private async requestWithRetry(texts: readonly string[]): Promise<unknown> {
    const retry = this.config.retry;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < retry.maxAttempts; attempt++) {
      const controller = new AbortController();
      // The abort timer must stay alive until the body has been fully read, not merely until
      // fetch() resolves with headers. A stalled body used to wait forever after the timer was
      // cleared on header arrival, holding an already-billed batch open. chat-completions.ts keeps
      // the same timer through a finally block; this metered transport matches it. A previous revision.
      const timeoutId = setTimeout(() => controller.abort(), this.config.timeoutMs);
      try {
        const response = await this._fetch(this.config.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.config.headers,
          },
          body: JSON.stringify(this.buildRequestBody(texts)),
          signal: controller.signal,
        });

        if (this.isRetryableStatus(response.status)) {
          // On last attempt, treat as error
          if (attempt === retry.maxAttempts - 1) {
            const body = await response.text().catch(() => '(unknown)');
            throw new Error(
              `Embedding API error ${response.status} (retries exhausted): ${body.slice(0, 200)}`,
            );
          }
          const backoffMs = retry.initialDelayMs * Math.pow(retry.backoffMultiplier, attempt);
          const maxRetryDelayMs = retry.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
          // A hostile or misconfigured `Retry-After: 86400` used to sleep 86,400,000 ms while
          // holding the metered batch. Cap the advice to a validated ceiling; the endpoint's own
          // exponential backoff is still honoured below it. A previous revision.
          const advisedMs = Math.min(
            retryAfterMs(response.headers.get('retry-after'), Date.now()),
            maxRetryDelayMs,
          );
          await this._sleep(Math.max(backoffMs, advisedMs));
          continue;
        }

        if (!response.ok) {
          const body = await response.text().catch(() => '(unknown)');
          throw new PermanentApiError(
            `Embedding API error ${response.status}: ${body.slice(0, 200)}`,
          );
        }

        // A 200 with a body that is not valid JSON is permanent: the same request produces the same
        // body, so retrying only bills `maxAttempts` embedding calls. chat-completions.ts already refuses
        // to retry an unparseable successful body for exactly this reason. Wrap the parse failure as a
        // PermanentApiError so the catch below rethrows it without spending the remaining attempts.
        try {
          return await response.json();
        } catch (parseError) {
          // An abort while reading the body is a timeout, not a malformed body. The abort timer now
          // stays alive through body reads, so `response.json()` can reject with AbortError; wrapping
          // it as "invalid JSON" would mislabel a timeout as a permanent provider fault. Rethrow so
          // the outer catch maps it to the timeout error (and never bills a retry). A previous revision.
          if (
            parseError instanceof Error &&
            (parseError as { readonly name?: string }).name === 'AbortError'
          ) {
            throw parseError;
          }
          const detail = parseError instanceof Error ? parseError.message : String(parseError);
          throw new PermanentApiError(
            `Embedding API error ${response.status}: invalid JSON body: ${detail}`,
          );
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        // A non-retryable HTTP status is permanent: rethrow without consuming more attempts.
        if (lastError instanceof PermanentApiError) {
          throw lastError;
        }
        // Don't retry on abort (timeout)
        if (lastError.name === 'AbortError') {
          throw new Error(`Embedding API timeout after ${this.config.timeoutMs}ms`);
        }
        // Last attempt — throw immediately
        if (attempt === retry.maxAttempts - 1) {
          throw lastError;
        }
        const backoffMs = retry.initialDelayMs * Math.pow(retry.backoffMultiplier, attempt);
        await this._sleep(backoffMs);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    // Unreachable — the loop always returns or throws before exhausting:
    //   * retryable status on the last attempt throws
    //   * non-retryable status throws immediately
    //   * success returns
    //   * network/parse errors throw on the last attempt
    // This statement exists only to satisfy TypeScript's exhaustiveness check.
    throw new Error('Embedding API request failed');
  }

  /**
   * Build the request body for the embedding API.
   */
  private buildRequestBody(texts: readonly string[]): unknown {
    const format = this.config.format;

    if (format === 'custom' && this.config.mapRequest) {
      return this.config.mapRequest(texts);
    }

    // Default: OpenAI-compatible format
    return {
      model: this.config.model,
      input: texts,
    };
  }

  /**
   * Parse the API response into Float32Array vectors.
   */
  private parseResponse(data: unknown): Float32Array[] {
    const format = this.config.format;

    if (format === 'custom' && this.config.mapResponse) {
      return this.config.mapResponse(data);
    }

    // Default: OpenAI-compatible format
    const typed = data as OpenAIEmbeddingResponse;
    if (!typed?.data || !Array.isArray(typed.data)) {
      throw new Error('Invalid embedding API response: expected { data: [{ embedding: [...] }] }');
    }

    // `embedChunk` checks the vector COUNT, but a provider can still return a duplicate or out-of-range `index`.
    // Sorting alone then places a vector in the wrong input slot: semantic-alignment indexes by input position and
    // would map a span to the wrong service. When the provider DOES supply indices they must be exactly the
    // permutation 0..n-1 (a previous revision). A single-input response commonly omits `index` altogether — that is a
    // valid OpenAI-compatible shape and is read in the order returned; only a PRESENT index is validated.
    const indices = typed.data.map((item) => item.index);
    const anyProvided = indices.some((index) => index !== undefined && index !== null);
    if (anyProvided) {
      const seen = new Set<number>();
      for (const index of indices) {
        if (
          typeof index !== 'number' ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= typed.data.length ||
          seen.has(index)
        ) {
          throw new Error(
            `Embedding index mismatch: expected a permutation of 0..${String(typed.data.length - 1)}, got ${JSON.stringify(indices)}`,
          );
        }
        seen.add(index);
      }
    }

    // Sort by index to preserve input order; with no indices supplied the returned order already is input order.
    const sorted = anyProvided
      ? [...typed.data].sort((a, b) => a.index - b.index)
      : [...typed.data];

    return sorted.map((item) => {
      const vec = new Float32Array(item.embedding);
      if (vec.length !== this.dimension) {
        throw new Error(
          `Embedding dimension mismatch: expected ${this.dimension}, got ${vec.length}`,
        );
      }
      return vec;
    });
  }

  /**
   * Check if an HTTP status is retryable.
   */
  private isRetryableStatus(status: number): boolean {
    const retryable = this.config.retry.retryableStatuses;
    return retryable.includes(status);
  }
}

// ── Helpers ───────────────────────────────────────────────

/**
 * An HTTP status that the retry policy does not cover. It is marked with a distinct type so the
 * generic catch in `requestWithRetry` can rethrow it immediately instead of sleeping and resending
 * a request whose answer cannot change (bad credentials, malformed input, unknown model).
 * The message keeps the existing "Embedding API error <status>" prefix for callers and tests.
 */
class PermanentApiError extends Error {
  override readonly name = 'PermanentApiError';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read a `Retry-After` header, which the standard allows as seconds or as an HTTP date.
 *
 * The central chat wrapper honours this header; an embedding endpoint that returns 429 with
 * `Retry-After` must be treated the same way, or three billed attempts land inside the window the
 * server asked us to wait. A missing, empty or unparseable value reads as zero — "no advice", so
 * the caller's own exponential backoff applies. Kept local (not imported from the benchmarks
 * package) because this package must not depend on a benchmark runner; the two are held to the same
 * behaviour by their respective tests.
 *
 * @param header - The header value, or `null`.
 * @param now - Current epoch milliseconds (passed in so the parsing stays deterministic).
 * @returns Milliseconds to wait, or 0 when the header carries no usable advice.
 */
function retryAfterMs(header: string | null, now: number): number {
  if (header === null) return 0;
  const trimmed = header.trim();
  if (trimmed === '') return 0;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return 0;
  return Math.max(0, at - now);
}
