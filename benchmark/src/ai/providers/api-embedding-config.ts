/**
 * Vendor-agnostic API-based embedding provider configuration.
 *
 * Designed to be fully decoupled from any specific model vendor.
 * Users configure the endpoint, model name, authentication headers,
 * and request format — the provider handles the HTTP plumbing.
 *
 * Supported formats:
 *   - "openai-compatible":  POST { input, model } → { data: [{ embedding }] }
 *   - "custom":             Extensible via `mapRequest` / `mapResponse`
 *
 * @module ai/providers
 */

/**
 * HTTP request format for embedding API calls.
 */
export type EmbeddingApiFormat = 'openai-compatible' | 'custom';

/**
 * Retry configuration for transient failures.
 */
export interface EmbeddingRetryConfig {
  /** Maximum number of retry attempts (default: 3). */
  readonly maxAttempts: number;
  /** Initial backoff delay in milliseconds (default: 1000). */
  readonly initialDelayMs: number;
  /** Backoff multiplier (default: 2.0 — exponential). */
  readonly backoffMultiplier: number;
  /**
   * Upper bound on a server-supplied `Retry-After` wait, in milliseconds (default: 30_000).
   *
   * The central chat wrapper caps the same header (`maxRetryDelayMs`); the embedding provider
   * carries identical metered traffic and must not let a hostile `Retry-After: 86400` park a
   * batch for a day while holding the API key and the billing ledger. A previous revision.
   */
  readonly maxRetryDelayMs?: number;
  /**
   * HTTP status codes that trigger a retry.
   *
   * Default: [408, 429, 500, 502, 503, 504] — the same transient set as the central chat
   * wrapper (`chat-completions.ts:RETRYABLE`). Kept in sync on purpose: the two wrappers carry
   * the same traffic, and a status one treats as transient but the other treats as permanent is
   * a void case, not a policy choice. A previous revision; a previous revision's RE2:TrainTicket -1 was one
   * Zhipu 500 that this provider threw as permanent while the chat wrapper would have retried.
   */
  readonly retryableStatuses: readonly number[];
}

/**
 * Default retry configuration.
 */
export const DEFAULT_EMBEDDING_RETRY_CONFIG: EmbeddingRetryConfig = {
  maxAttempts: 3,
  initialDelayMs: 1000,
  backoffMultiplier: 2.0,
  maxRetryDelayMs: 30_000,
  retryableStatuses: [408, 429, 500, 502, 503, 504],
};

/** Default ceiling applied to a hostile `Retry-After` when a config omits the cap. */
export const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;

/**
 * Vendor-agnostic configuration for API-based embedding providers.
 *
 * No vendor-specific fields. Everything is driven by configuration:
 * - endpoint: Any HTTP(S) URL
 * - model: Model identifier sent in the request body
 * - headers: Arbitrary headers (auth tokens, content type, etc.)
 * - format: Request/response format (openai-compatible or custom mapping)
 *
 * Example (Zhipu GLM embedding-3):
 * ```typescript
 * const config: ApiEmbeddingConfigInput = {
 *   endpoint: 'https://open.bigmodel.cn/api/paas/v4/embeddings',
 *   model: 'embedding-3',
 *   dimension: 2048,
 *   headers: { Authorization: `Bearer ${process.env.ZHIPU_API_KEY}` },
 * };
 * ```
 *
 * Example (custom vendor):
 * ```typescript
 * const config: ApiEmbeddingConfigInput = {
 *   endpoint: 'https://api.example.com/v1/embed',
 *   model: 'example-model',
 *   dimension: 768,
 *   headers: { 'X-API-Key': process.env.EXAMPLE_KEY! },
 *   format: 'custom',
 *   mapRequest: (texts) => ({ texts, model: 'example-model' }),
 *   mapResponse: (data) => data.vectors.map((v: number[]) => new Float32Array(v)),
 * };
 * ```
 */
export interface ApiEmbeddingConfig {
  /** HTTP(S) endpoint for the embedding API. */
  readonly endpoint: string;
  /** Model identifier sent in the request body. */
  readonly model: string;
  /** Fixed embedding output dimension. */
  readonly dimension: number;
  /** Arbitrary HTTP headers (auth tokens, content type, etc.). */
  readonly headers?: Readonly<Record<string, string>>;
  /** Request/response format. Filled by `resolveApiEmbeddingConfig`. */
  readonly format: EmbeddingApiFormat;
  /** Request timeout in milliseconds. Filled by `resolveApiEmbeddingConfig`. */
  readonly timeoutMs: number;
  /** Retry configuration for transient failures. Filled by `resolveApiEmbeddingConfig`. */
  readonly retry: EmbeddingRetryConfig;
  /** Whether to L2-normalize output vectors. Filled by `resolveApiEmbeddingConfig`. */
  readonly normalize: boolean;
  /** Maximum batch size (texts per API call). Filled by `resolveApiEmbeddingConfig`. */
  readonly maxBatchSize: number;
  /**
   * Maximum number of API requests in flight at once. Filled by `resolveApiEmbeddingConfig`.
   *
   * `embed()` splits a large text set into chunks of `maxBatchSize`. Without a bound it dispatches
   * every chunk concurrently, so a single alignment call fires N POSTs at one endpoint and manufactures
   * its own 429 rate-limit even with ample quota — a client-side cause that retry/backoff cannot cure.
   * Default 4 keeps throughput while staying under typical shared-endpoint concurrency limits.
   * A previous revision.
   */
  readonly maxConcurrency: number;
  /**
   * Custom request body mapper.
   *
   * Only used when format = "custom". Takes an array of input texts
   * and returns the request body to POST to the endpoint.
   */
  readonly mapRequest?: (texts: readonly string[]) => unknown;
  /**
   * Custom response mapper.
   *
   * Only used when format = "custom". Takes the parsed JSON response
   * and returns an array of Float32Array vectors (one per input text).
   */
  readonly mapResponse?: (responseData: unknown) => Float32Array[];
}

/**
 * Partial config with required fields for programmatic use.
 *
 * All other fields have sensible defaults:
 * - format: "openai-compatible"
 * - timeoutMs: 30000
 * - retry: DEFAULT_EMBEDDING_RETRY_CONFIG
 * - normalize: true
 * - maxBatchSize: 32
 */
export type ApiEmbeddingConfigInput = Pick<ApiEmbeddingConfig, 'endpoint' | 'model' | 'dimension'> &
  Partial<
    Pick<
      ApiEmbeddingConfig,
      | 'headers'
      | 'format'
      | 'timeoutMs'
      | 'retry'
      | 'normalize'
      | 'maxBatchSize'
      | 'maxConcurrency'
      | 'mapRequest'
      | 'mapResponse'
    >
  >;

/**
 * Resolve a partial config to a full config with defaults applied.
 */
export function resolveApiEmbeddingConfig(input: ApiEmbeddingConfigInput): ApiEmbeddingConfig {
  // An omitted field and an explicitly-`undefined` field are the same thing to a caller assembling a partial
  // config from optional variables (`normalize: maybeNormalize`). Spreading `...input` verbatim would let the
  // latter erase the defaults below — `retry: undefined` then throws in `requestWithRetry`, and
  // `normalize: undefined` silently drops the L2 normalisation `cosineSimilarity` assumes. Strip undefined
  // keys so only real overrides win. A previous revision.
  const overrides = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as ApiEmbeddingConfigInput;
  // `embed` advances its batch loop with `i += maxBatchSize`. A zero or negative size never advances (or walks
  // backwards), pushing empty chunks until the process exhausts memory. Refuse it at the config boundary.
  // A previous revision.
  if (
    overrides.maxBatchSize !== undefined &&
    (!Number.isInteger(overrides.maxBatchSize) || overrides.maxBatchSize < 1)
  ) {
    throw new Error(
      `maxBatchSize must be a positive integer, got ${String(overrides.maxBatchSize)}`,
    );
  }
  // The concurrency bound gates how many chunks hit the endpoint at once. A non-positive or
  // fractional value would either dispatch nothing (permanent hang) or make the worker count
  // nonsensical; refuse it at the boundary like maxBatchSize. A previous revision.
  if (
    overrides.maxConcurrency !== undefined &&
    (!Number.isInteger(overrides.maxConcurrency) || overrides.maxConcurrency < 1)
  ) {
    throw new Error(
      `maxConcurrency must be a positive integer, got ${String(overrides.maxConcurrency)}`,
    );
  }
  return {
    format: 'openai-compatible',
    timeoutMs: 30000,
    retry: DEFAULT_EMBEDDING_RETRY_CONFIG,
    normalize: true,
    maxBatchSize: 32,
    maxConcurrency: 4,
    headers: input.headers,
    ...overrides,
  };
}
