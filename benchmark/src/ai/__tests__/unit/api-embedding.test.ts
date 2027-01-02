/**
 * Unit tests for Vendor-Agnostic EmbeddingProvider implementations.
 *
 * Tests cover:
 * - ApiEmbeddingConfig resolution with defaults
 * - ApiEmbeddingProvider construction, meta, dimension
 * - ApiEmbeddingProvider: empty input, batch chunking, error handling
 * - createApiEmbeddingFromEnv factory
 * - Custom format request/response mappers
 * - Retry behavior (mocked)
 * - normalize toggle
 *
 * Uses vi.fn() for fetch mocking via _setFetch() injection.
 *
 * @module ai/__tests__/unit/api-embedding
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEmbeddingConfigInput } from '../../providers/api-embedding-config.js';
import {
  DEFAULT_EMBEDDING_RETRY_CONFIG,
  resolveApiEmbeddingConfig,
} from '../../providers/api-embedding-config.js';
import { ApiEmbeddingProvider } from '../../providers/api-embedding.js';
import { createApiEmbeddingFromEnv } from '../../providers/env-embedding.js';

// ── Helpers ───────────────────────────────────────────────

function mockEmbeddingResponse(vectors: number[][]): object {
  return {
    object: 'list',
    data: vectors.map((embedding, index) => ({ object: 'embedding', embedding, index })),
    model: 'test-model',
    usage: { prompt_tokens: 10, total_tokens: 10 },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * A response whose body stream fails, as happens when the connection drops between the headers
 * and the payload. `text()` rejects rather than resolving.
 */
function unreadableResponse(status: number): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error('body stream closed'));
      },
    }),
    { status },
  );
}

const DIM_4_CONFIG: ApiEmbeddingConfigInput = {
  endpoint: 'https://api.example.com/v1/embeddings',
  model: 'test-model',
  dimension: 4,
};

// ── ApiEmbeddingConfig ────────────────────────────────────

describe('ApiEmbeddingConfig', () => {
  it('should resolve partial config with defaults', () => {
    const resolved = resolveApiEmbeddingConfig(DIM_4_CONFIG);
    expect(resolved.endpoint).toBe('https://api.example.com/v1/embeddings');
    expect(resolved.model).toBe('test-model');
    expect(resolved.dimension).toBe(4);
    expect(resolved.format).toBe('openai-compatible');
    expect(resolved.timeoutMs).toBe(30000);
    expect(resolved.retry).toEqual(DEFAULT_EMBEDDING_RETRY_CONFIG);
    expect(resolved.normalize).toBe(true);
    expect(resolved.maxBatchSize).toBe(32);
  });

  it('should preserve explicit overrides', () => {
    const resolved = resolveApiEmbeddingConfig({
      ...DIM_4_CONFIG,
      format: 'custom',
      timeoutMs: 5000,
      normalize: false,
      maxBatchSize: 8,
    });
    expect(resolved.format).toBe('custom');
    expect(resolved.timeoutMs).toBe(5000);
    expect(resolved.normalize).toBe(false);
    expect(resolved.maxBatchSize).toBe(8);
  });

  it('should preserve custom headers', () => {
    const resolved = resolveApiEmbeddingConfig({
      ...DIM_4_CONFIG,
      headers: { 'X-Custom': 'value', Authorization: 'Bearer token' },
    });
    expect(resolved.headers).toEqual({
      'X-Custom': 'value',
      Authorization: 'Bearer token',
    });
  });

  it('rejects a zero or negative maxBatchSize instead of hanging the batch loop', () => {
    // `embed` advances with `i += maxBatchSize`. A batch size of 0 never advances, so a single embed call
    // pushes empty chunks forever until the process runs out of memory. A negative value does the same
    // backwards. The config resolver is the boundary that must refuse both.
    expect(() => resolveApiEmbeddingConfig({ ...DIM_4_CONFIG, maxBatchSize: 0 })).toThrow(
      /maxBatchSize/,
    );
    expect(() => resolveApiEmbeddingConfig({ ...DIM_4_CONFIG, maxBatchSize: -1 })).toThrow(
      /maxBatchSize/,
    );
  });

  it('keeps defaults when optional fields are explicitly undefined', () => {
    // A partial config assembled from optional variables (`normalize: maybeNormalize`) must still get the
    // documented defaults. A spread of `...input` alone lets an explicit `undefined` erase a default, which
    // then throws in `requestWithRetry` (retry === undefined) or silently disables L2 normalisation.
    const resolved = resolveApiEmbeddingConfig({
      ...DIM_4_CONFIG,
      timeoutMs: undefined,
      retry: undefined,
      normalize: undefined,
      maxBatchSize: undefined,
    });
    expect(resolved.timeoutMs).toBe(30000);
    expect(resolved.retry).toEqual(DEFAULT_EMBEDDING_RETRY_CONFIG);
    expect(resolved.normalize).toBe(true);
    expect(resolved.maxBatchSize).toBe(32);
  });
});

// ── ApiEmbeddingProvider ──────────────────────────────────

describe('ApiEmbeddingProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('construction and metadata', () => {
    it('should expose modelId and dimension from config', () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      expect(p.modelId).toBe('test-model');
      expect(p.dimension).toBe(4);
    });

    it('should expose meta information', () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      expect(p.meta.name).toBe('api-embedding:test-model');
      expect(p.meta.backend).toBe('api');
      expect(p.meta.requiresNetwork).toBe(true);
    });
  });

  describe('embed — empty input', () => {
    it('should return empty vectors for empty input', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      const result = await p.embed([]);
      expect(result.vectors).toHaveLength(0);
    });
  });

  describe('embed — basic response', () => {
    it('should parse embeddings and normalize by default', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      const mockFetch = vi.fn().mockResolvedValue(
        jsonResponse(
          mockEmbeddingResponse([
            [1, 0, 0, 0],
            [0, 1, 0, 0],
          ]),
        ),
      );
      p._setFetch(mockFetch);

      const result = await p.embed(['service-a', 'service-b']);
      expect(result.vectors).toHaveLength(2);
      expect(result.vectors[0]![0]).toBeCloseTo(1, 5);
      expect(result.vectors[0]![1]).toBeCloseTo(0, 5);
      expect(result.vectors[1]![0]).toBeCloseTo(0, 5);
      expect(result.vectors[1]![1]).toBeCloseTo(1, 5);
    });

    it('rejects a truncated response that returns fewer vectors than inputs', async () => {
      // A provider that returns only the first embedding (rate-limited truncation, a proxy cutting the body,
      // a buggy vendor) currently yields fewer vectors than inputs. `semantic-alignment` then reads
      // `vectors[i]!` as undefined and throws a TypeError far from the cause. The provider must refuse the
      // response itself, naming the expected and actual counts.
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0]]))));

      await expect(p.embed(['service-a', 'service-b'])).rejects.toThrow(/2.*1|1.*2|count|number/i);
    });

    it('should normalize non-unit vectors', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse(mockEmbeddingResponse([[3, 4, 0, 0]]))));

      const result = await p.embed(['service-a']);
      expect(result.vectors[0]![0]).toBeCloseTo(0.6, 5);
      expect(result.vectors[0]![1]).toBeCloseTo(0.8, 5);
    });

    it('should skip normalization when normalize=false', async () => {
      const p = new ApiEmbeddingProvider({ ...DIM_4_CONFIG, normalize: false });
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse(mockEmbeddingResponse([[3, 4, 0, 0]]))));

      const result = await p.embed(['service-a']);
      expect(result.vectors[0]![0]).toBeCloseTo(3, 5);
      expect(result.vectors[0]![1]).toBeCloseTo(4, 5);
    });
  });

  describe('batch chunking', () => {
    it('should split large batches by maxBatchSize', async () => {
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation((_url, init: RequestInit) => {
        callCount++;
        // Return embeddings matching the chunk size
        const reqBody = JSON.parse(init.body as string);
        const inputLen = Array.isArray(reqBody.input) ? reqBody.input.length : 1;
        return Promise.resolve(
          jsonResponse(mockEmbeddingResponse(Array.from({ length: inputLen }, () => [1, 0, 0, 0]))),
        );
      });

      const p = new ApiEmbeddingProvider({ ...DIM_4_CONFIG, maxBatchSize: 2 });
      p._setFetch(mockFetch);

      const result = await p.embed(['a', 'b', 'c', 'd']);
      expect(callCount).toBe(2);
      expect(result.vectors).toHaveLength(4);
    });

    it('should handle single chunk when input ≤ maxBatchSize', async () => {
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation(() => {
        callCount++;
        return Promise.resolve(
          jsonResponse(
            mockEmbeddingResponse([
              [1, 0, 0, 0],
              [0, 1, 0, 0],
            ]),
          ),
        );
      });

      const p = new ApiEmbeddingProvider({ ...DIM_4_CONFIG, maxBatchSize: 32 });
      p._setFetch(mockFetch);

      const result = await p.embed(['a', 'b']);
      expect(callCount).toBe(1);
      expect(result.vectors).toHaveLength(2);
    });
  });

  describe('error handling', () => {
    it('should throw on non-200 response', async () => {
      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 1,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 })));

      await expect(p.embed(['service-a'])).rejects.toThrow('Embedding API error 401');
    });

    it('does not retry a non-retryable HTTP status even when attempts remain (a previous revision)', async () => {
      // A 401 is not in retryableStatuses, so the source comment promises it "throws
      // immediately". The throw used to sit inside the try block and was swallowed by the
      // generic catch, which retried every error that was not an AbortError. A permanent
      // credential failure therefore billed three API calls instead of one. Injection is a
      // pure fetch function (no network, no mock of the code under test).
      const calls: string[] = [];
      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 3,
          initialDelayMs: 0,
          backoffMultiplier: 1.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(
        vi.fn().mockImplementation(async () => {
          calls.push('call');
          return new Response('Unauthorized', { status: 401 });
        }) as typeof fetch,
      );

      await expect(p.embed(['service-a'])).rejects.toThrow('Embedding API error 401');
      expect(calls).toHaveLength(1);
    });

    it('should throw on invalid response shape', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse({ error: 'something went wrong' })));

      await expect(p.embed(['service-a'])).rejects.toThrow('Invalid embedding API response');
    });

    it('does not retry a 200 whose body fails JSON parsing (a previous revision)', async () => {
      // A 200 with an unparseable body is permanent: the same request returns the same bad body, so
      // retrying only bills maxAttempts embedding calls. The generic catch used to treat the SyntaxError
      // thrown by response.json() as a transport error and retried it. Injection is a pure fetch function
      // (no network, no mock of the code under test).
      const calls: string[] = [];
      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 3,
          initialDelayMs: 0,
          backoffMultiplier: 1.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(
        vi.fn().mockImplementation(async () => {
          calls.push('call');
          return new Response('{ not valid json', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }) as typeof fetch,
      );

      await expect(p.embed(['service-a'])).rejects.toThrow();
      expect(calls).toHaveLength(1);
    });

    it('should throw on dimension mismatch', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      p._setFetch(
        vi.fn().mockResolvedValue(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0, 0, 0, 0, 0]]))),
      );

      await expect(p.embed(['service-a'])).rejects.toThrow('Embedding dimension mismatch');
    });

    // a previous revision: a provider that returns duplicate or out-of-range `index` fields passes the count and
    // dimension checks but yields vectors in the wrong input slots — semantic-alignment then maps a span to
    // the wrong service. The response is rejected unless `index` is exactly the permutation 0..n-1.
    it('should reject a duplicate embedding index instead of returning misordered vectors', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      const body = {
        object: 'list',
        data: [
          { object: 'embedding', embedding: [1, 0, 0, 0], index: 0 },
          { object: 'embedding', embedding: [0, 1, 0, 0], index: 0 }, // duplicate — both claim slot 0
        ],
        model: 'test-model',
        usage: { prompt_tokens: 10, total_tokens: 10 },
      };
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse(body)));

      await expect(p.embed(['a', 'b'])).rejects.toThrow(/index/i);
    });

    it('should accept a single embedding that omits index entirely (valid OpenAI-compatible shape)', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      const body = {
        object: 'list',
        data: [{ object: 'embedding', embedding: [1, 0, 0, 0] }], // no `index`
        model: 'test-model',
        usage: { prompt_tokens: 10, total_tokens: 10 },
      };
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse(body)));

      const result = await p.embed(['service-a']);
      expect(result.vectors).toHaveLength(1);
    });

    it('should reject an out-of-range embedding index', async () => {
      const p = new ApiEmbeddingProvider(DIM_4_CONFIG);
      const body = {
        object: 'list',
        data: [
          { object: 'embedding', embedding: [1, 0, 0, 0], index: 0 },
          { object: 'embedding', embedding: [0, 1, 0, 0], index: 5 }, // out of range for two inputs
        ],
        model: 'test-model',
        usage: { prompt_tokens: 10, total_tokens: 10 },
      };
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse(body)));

      await expect(p.embed(['a', 'b'])).rejects.toThrow(/index/i);
    });

    it('should report an unreadable error body as unknown', async () => {
      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 1,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(vi.fn().mockResolvedValue(unreadableResponse(401)));

      // The status is still reported even though the body cannot be read.
      await expect(p.embed(['service-a'])).rejects.toThrow('Embedding API error 401: (unknown)');
    });
  });

  describe('custom format', () => {
    it('should use custom request mapper', async () => {
      let capturedBody: unknown = null;
      const mockFetch = vi.fn().mockImplementation((_url, init: RequestInit) => {
        capturedBody = JSON.parse(init.body as string);
        return Promise.resolve(
          jsonResponse({
            vectors: [
              [1, 0, 0, 0],
              [0, 1, 0, 0],
            ],
          }),
        );
      });

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        format: 'custom',
        mapRequest: (texts) => ({ texts, model: 'custom-model', encoding: 'float' }),
        mapResponse: (data) => {
          const typed = data as { vectors: number[][] };
          return typed.vectors.map((v) => new Float32Array(v));
        },
      });
      p._setFetch(mockFetch);

      const result = await p.embed(['a', 'b']);
      expect(capturedBody).toEqual({
        texts: ['a', 'b'],
        model: 'custom-model',
        encoding: 'float',
      });
      expect(result.vectors).toHaveLength(2);
    });

    it('should throw without custom response mapper in custom format', async () => {
      const p = new ApiEmbeddingProvider({ ...DIM_4_CONFIG, format: 'custom' });
      p._setFetch(vi.fn().mockResolvedValue(jsonResponse({ vectors: [[1, 0, 0, 0]] })));

      await expect(p.embed(['a'])).rejects.toThrow('Invalid embedding API response');
    });
  });

  describe('retry behavior', () => {
    it('should retry on 429 with exponential backoff', async () => {
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount < 3) {
          return Promise.resolve(new Response('Rate limited', { status: 429 }));
        }
        return Promise.resolve(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0]])));
      });

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 5,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429],
        },
      });
      p._setFetch(mockFetch);

      const result = await p.embed(['service-a']);
      expect(callCount).toBe(3);
      expect(result.vectors).toHaveLength(1);
    });

    it('should honour Retry-After on a 429 instead of using only exponential backoff (a previous revision)', async () => {
      // A 429 with `Retry-After: 2` advises a 2 s wait. The old code slept only the exponential
      // backoff (initialDelayMs 10 -> 10 ms), so it retried three times in ~20 ms and hammered a
      // quota-limited endpoint — three billed attempts inside the window the server asked us to
      // wait. The central chat wrapper already honours the header; embedding must match it.
      const sleeps: number[] = [];
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            new Response('Rate limited', {
              status: 429,
              headers: { 'Retry-After': '2' },
            }),
          );
        }
        return Promise.resolve(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0]])));
      });

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 3,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429],
        },
      });
      p._setFetch(mockFetch);
      p._setSleep(async (ms: number) => {
        sleeps.push(ms);
      });

      const result = await p.embed(['service-a']);
      expect(callCount).toBe(2);
      expect(sleeps).toHaveLength(1);
      // The advised 2000 ms must dominate the 10 ms backoff.
      expect(sleeps[0]).toBeGreaterThanOrEqual(2000);
      expect(result.vectors).toHaveLength(1);
    });

    it('should use exponential backoff when a 429 carries no Retry-After', async () => {
      const sleeps: number[] = [];
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(new Response('Rate limited', { status: 429 }));
        }
        return Promise.resolve(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0]])));
      });
      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 3,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429],
        },
      });
      p._setFetch(mockFetch);
      p._setSleep(async (ms: number) => {
        sleeps.push(ms);
      });
      await p.embed(['service-a']);
      expect(sleeps).toEqual([10]);
    });

    it('should throw after exhausting retries', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('Server error', { status: 502 }));

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 2,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [502],
        },
      });
      p._setFetch(mockFetch);

      // Last retry attempt with retryable status → throws with "(retries exhausted)"
      await expect(p.embed(['service-a'])).rejects.toThrow(/Embedding API error 502/);
    });

    it('should report an unreadable body when retries are exhausted', async () => {
      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 1,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [502],
        },
      });
      p._setFetch(vi.fn().mockResolvedValue(unreadableResponse(502)));

      await expect(p.embed(['service-a'])).rejects.toThrow(
        'Embedding API error 502 (retries exhausted): (unknown)',
      );
    });

    it('should abort the request when it exceeds the configured timeout', async () => {
      // A fetch that honours the abort signal and otherwise never settles, like a server that
      // accepts the connection and then stops responding.
      const hangingFetch = vi.fn(
        (_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => {
              reject(
                Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }),
              );
            });
          }),
      );

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        timeoutMs: 10,
        retry: {
          maxAttempts: 3,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(hangingFetch);

      await expect(p.embed(['service-a'])).rejects.toThrow('Embedding API timeout after 10ms');
      expect(hangingFetch).toHaveBeenCalledTimes(1);
    });

    it('should retry on transient network errors before succeeding', async () => {
      let callCount = 0;
      const mockFetch = vi.fn().mockImplementation(() => {
        callCount++;
        if (callCount < 3) {
          // Reject with a network error (not an HTTP response)
          return Promise.reject(new Error('connection reset'));
        }
        return Promise.resolve(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0]])));
      });

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 5,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(mockFetch);

      const result = await p.embed(['service-a']);
      expect(callCount).toBe(3);
      expect(result.vectors).toHaveLength(1);
    });

    it('should throw the last network error after retries are exhausted', async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error('DNS lookup failed'));

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 2,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(mockFetch);

      // Both attempts reject → the final (non-abort) error is re-thrown on the last attempt
      await expect(p.embed(['service-a'])).rejects.toThrow('DNS lookup failed');
    });

    it('should throw immediately on abort (timeout) without retrying', async () => {
      const abortError = Object.assign(new Error('The operation was aborted.'), {
        name: 'AbortError',
      });
      const mockFetch = vi.fn().mockRejectedValue(abortError);

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        timeoutMs: 1234,
        retry: {
          maxAttempts: 5,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(mockFetch);

      // AbortError is detected and re-thrown as a timeout on the first attempt
      await expect(p.embed(['service-a'])).rejects.toThrow('Embedding API timeout after 1234ms');
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should normalize a non-Error rejection into an Error', async () => {
      // Fetch rejects with a plain string (not an Error instance)
      const mockFetch = vi.fn().mockRejectedValue('malformed response');

      const p = new ApiEmbeddingProvider({
        ...DIM_4_CONFIG,
        retry: {
          maxAttempts: 1,
          initialDelayMs: 10,
          backoffMultiplier: 2.0,
          retryableStatuses: [429, 502, 503],
        },
      });
      p._setFetch(mockFetch);

      // Non-Error rejection → wrapped via `new Error(String(err))` → re-thrown
      await expect(p.embed(['service-a'])).rejects.toThrow('malformed response');
    });
  });
});

// ── createApiEmbeddingFromEnv ─────────────────────────────

describe('createApiEmbeddingFromEnv', () => {
  afterEach(() => {
    delete process.env.TEST_VENDOR_API_KEY;
  });

  it('should create provider from env variables', () => {
    process.env.TEST_VENDOR_API_KEY = 'test-key-123';
    const provider = createApiEmbeddingFromEnv({
      vendorPrefix: 'TEST_VENDOR',
      endpoint: 'https://api.test.com/v1/embeddings',
      model: 'test-embedding',
      dimension: 128,
    });
    expect(provider?.modelId).toBe('test-embedding');
    expect(provider?.dimension).toBe(128);
  });

  it('should return null without API key (no auth header)', () => {
    const provider = createApiEmbeddingFromEnv({
      vendorPrefix: 'MISSING_VENDOR',
      endpoint: 'https://api.test.com/v1/embeddings',
      model: 'test-embedding',
      dimension: 128,
    });
    expect(provider).toBeNull();
  });

  it('should merge extra headers', () => {
    process.env.TEST_VENDOR_API_KEY = 'test-key';
    const provider = createApiEmbeddingFromEnv({
      vendorPrefix: 'TEST_VENDOR',
      endpoint: 'https://api.test.com/v1/embeddings',
      model: 'test-embedding',
      dimension: 128,
      extraHeaders: { 'X-App': 'micro-kinetic' },
    });
    expect(provider?.modelId).toBe('test-embedding');
  });
});

// ── DEFAULT_EMBEDDING_RETRY_CONFIG ──────────────────────────────────

describe('DEFAULT_EMBEDDING_RETRY_CONFIG', () => {
  it('should have expected default values', () => {
    expect(DEFAULT_EMBEDDING_RETRY_CONFIG.maxAttempts).toBe(3);
    expect(DEFAULT_EMBEDDING_RETRY_CONFIG.initialDelayMs).toBe(1000);
    expect(DEFAULT_EMBEDDING_RETRY_CONFIG.backoffMultiplier).toBe(2.0);
    expect(DEFAULT_EMBEDDING_RETRY_CONFIG.retryableStatuses).toContain(429);
    expect(DEFAULT_EMBEDDING_RETRY_CONFIG.retryableStatuses).toContain(502);
    expect(DEFAULT_EMBEDDING_RETRY_CONFIG.retryableStatuses).toContain(503);
  });

  // A previous revision. The two central wrappers must treat the same transient statuses as retryable.
  // The chat wrapper (chat-completions.ts) retries [408, 429, 500, 502, 503, 504]; the embedding
  // wrapper previously retried only [429, 502, 503], so a single Zhipu 500 was thrown as permanent.
  // In a previous revision that voided a whole case, moved RE2:TrainTicket 76 -> 75, and forced a full
  // 80-minute benchmark re-dispatch to prove the move was an external transient. Unify the sets.
  it('retries the same transient 4xx/5xx statuses as the central chat wrapper (a previous revision)', () => {
    const chatRetryable = [408, 429, 500, 502, 503, 504];
    for (const status of chatRetryable) {
      expect(DEFAULT_EMBEDDING_RETRY_CONFIG.retryableStatuses).toContain(status);
    }
  });

  it('retries a 500 and succeeds on the next attempt (a previous revision)', async () => {
    let callCount = 0;
    const mockFetch = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1)
        return Promise.resolve(new Response('Internal service error', { status: 500 }));
      return Promise.resolve(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0]])));
    });
    const p = new ApiEmbeddingProvider({
      ...DIM_4_CONFIG,
      retry: {
        maxAttempts: 3,
        initialDelayMs: 10,
        backoffMultiplier: 2.0,
        retryableStatuses: DEFAULT_EMBEDDING_RETRY_CONFIG.retryableStatuses,
      },
    });
    p._setFetch(mockFetch);

    const { vectors } = await p.embed(['service-a']);
    expect(vectors).toHaveLength(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('caps a hostile Retry-After instead of sleeping for a day (a previous revision)', async () => {
    // A 429 carrying `Retry-After: 86400` used to sleep 86,400,000 ms while holding a
    // metered embedding batch and its billing ledger. The chat wrapper was capped in
    // a previous revision; the embedding provider carries the same traffic and must match it.
    const sleeps: number[] = [];
    let callCount = 0;
    const mockFetch = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          new Response('Rate limited', {
            status: 429,
            headers: { 'Retry-After': '86400' },
          }),
        );
      }
      return Promise.resolve(jsonResponse(mockEmbeddingResponse([[1, 0, 0, 0]])));
    });
    const p = new ApiEmbeddingProvider({
      ...DIM_4_CONFIG,
      retry: {
        maxAttempts: 3,
        initialDelayMs: 10,
        backoffMultiplier: 2.0,
        retryableStatuses: [429],
        maxRetryDelayMs: 30_000,
      },
    });
    p._setFetch(mockFetch);
    p._setSleep(async (ms: number) => {
      sleeps.push(ms);
    });

    const result = await p.embed(['service-a']);
    expect(callCount).toBe(2);
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeLessThanOrEqual(30_000);
    expect(result.vectors).toHaveLength(1);
  });
});
