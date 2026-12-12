/**
 * Bounded request concurrency for ApiEmbeddingProvider.
 *
 * The defect this suite pins down: `embed()` fans out EVERY chunk through
 * `Promise.all(chunks.map(...))`. With `maxBatchSize=32` and a large text set
 * (`semantic-alignment` passes span services + topology queries in one call)
 * that is N simultaneous POSTs to one endpoint — the client manufactures its
 * own 429 rate-limit even when the account has ample resource packages. The
 * fix is a bounded worker pool: at most `maxConcurrency` requests in flight,
 * results reassembled in input order.
 *
 * No mocks: a real node HTTP server counts in-flight requests and a real fetch
 * drives the provider. The config type is widened locally during the RED stage
 * so the suite compiles before the knob exists; GREEN adds the real config field.
 *
 * @module ai/__tests__/unit/api-embedding-concurrency
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiEmbeddingConfigInput } from '../../src/providers/api-embedding-config.js';
import { resolveApiEmbeddingConfig } from '../../src/providers/api-embedding-config.js';
import { ApiEmbeddingProvider } from '../../src/providers/api-embedding.js';

type WithConcurrency = ApiEmbeddingConfigInput & { readonly maxConcurrency?: number };

const BASE = { endpoint: 'http://127.0.0.1:1/embed', model: 'loopback', dimension: 4 } as const;

describe('ApiEmbeddingProvider bounded concurrency (real loopback server)', () => {
  let server: Server | undefined;
  let inFlight = 0;
  let peakInFlight = 0;
  let served = 0;

  const startServer = (
    firstIsRateLimited = false,
    retryAfterValue: string | undefined = undefined,
  ): Promise<number> =>
    new Promise((resolve) => {
      let requestCount = 0;
      const srv = createServer((req, res) => {
        inFlight += 1;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        let raw = '';
        req.on('data', (chunk: Buffer) => {
          raw += chunk.toString();
        });
        req.on('end', () => {
          const body = JSON.parse(raw) as { input: string[] };
          served += 1;
          const isFirst = requestCount++ === 0;
          // Hold the response briefly so overlapping requests are observable.
          setTimeout(() => {
            inFlight -= 1;
            res.setHeader('Connection', 'close');
            // First request only: an HTTP-date Retry-After, exercising the Date.parse path of the
            // local retryAfterMs helper (the numeric-seconds path is covered in api-embedding.test.ts).
            if (firstIsRateLimited && isFirst) {
              res.setHeader(
                'Retry-After',
                retryAfterValue ?? new Date(Date.now() + 2_000).toUTCString(),
              );
              res.writeHead(429, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { code: 'too_many_requests' } }));
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                data: body.input.map((_, index) => ({
                  index,
                  embedding: [index + 1, 0, 0, 0],
                })),
                model: 'loopback',
              }),
            );
          }, 15);
        });
      });
      srv.listen(0, '127.0.0.1', () => {
        server = srv;
        resolve((srv.address() as AddressInfo).port);
      });
    });

  afterEach(async () => {
    if (server !== undefined) {
      const s = server;
      server = undefined;
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections?.();
      });
    }
    inFlight = 0;
    peakInFlight = 0;
    served = 0;
  });

  it('caps in-flight POSTs at maxConcurrency instead of fanning out every chunk', async () => {
    const port = await startServer();
    const limit = 2;
    const provider = new ApiEmbeddingProvider({
      endpoint: `http://127.0.0.1:${port}/embed`,
      model: 'loopback',
      dimension: 4,
      maxBatchSize: 1,
      maxConcurrency: limit,
    } as WithConcurrency);
    const { vectors } = await provider.embed(Array.from({ length: 12 }, (_, i) => `text-${i}`));
    expect(vectors.length).toBe(12);
    expect(served).toBe(12);
    // The work really overlapped (else this is a serial regression), but never above the cap.
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(limit);
  });

  it('serialises every chunk when maxConcurrency is 1', async () => {
    const port = await startServer();
    const provider = new ApiEmbeddingProvider({
      endpoint: `http://127.0.0.1:${port}/embed`,
      model: 'loopback',
      dimension: 4,
      maxBatchSize: 1,
      maxConcurrency: 1,
    } as WithConcurrency);
    const { vectors } = await provider.embed(Array.from({ length: 6 }, (_, i) => `s-${i}`));
    expect(vectors.length).toBe(6);
    expect(peakInFlight).toBe(1);
  });

  it('starts no more workers than there are chunks', async () => {
    const port = await startServer();
    const provider = new ApiEmbeddingProvider({
      endpoint: `http://127.0.0.1:${port}/embed`,
      model: 'loopback',
      dimension: 4,
      maxBatchSize: 32,
      maxConcurrency: 8,
    } as WithConcurrency);
    const { vectors } = await provider.embed(['a', 'b', 'c']);
    expect(vectors.length).toBe(3);
    expect(served).toBe(1);
    expect(peakInFlight).toBe(1);
  });

  it('parses an HTTP-date Retry-After on 429 into a bounded wait', async () => {
    const port = await startServer(true);
    const waits: number[] = [];
    const provider = new ApiEmbeddingProvider({
      endpoint: `http://127.0.0.1:${port}/embed`,
      model: 'loopback',
      dimension: 4,
      normalize: false,
    });
    provider._setSleep(async (ms) => {
      waits.push(ms);
    });
    const { vectors } = await provider.embed(['retry-me']);
    expect(vectors.length).toBe(1);
    // The retry ran (first POST was 429, second 200) and the HTTP-date advice produced a >0 wait.
    expect(served).toBe(2);
    expect(waits.length).toBe(1);
    expect(waits[0]!).toBeGreaterThan(0);
    // Capped at the default 30 s ceiling, so a hostile/far date cannot park the batch.
    expect(waits[0]!).toBeLessThanOrEqual(30_000);
  });

  it.each([
    ['', 'empty'],
    ['not-a-date', 'unparseable'],
    ['-5', 'negative seconds'],
  ])('falls back to exponential backoff on a malformed Retry-After (%s)', async (value, label) => {
    const port = await startServer(true, value);
    const waits: number[] = [];
    const provider = new ApiEmbeddingProvider({
      endpoint: `http://127.0.0.1:${port}/embed`,
      model: 'loopback',
      dimension: 4,
      normalize: false,
    });
    provider._setSleep(async (ms) => {
      waits.push(ms);
    });
    const { vectors } = await provider.embed(['retry-' + label]);
    expect(vectors.length).toBe(1);
    expect(served).toBe(2);
    expect(waits.length).toBe(1);
    // No usable advice -> the client's own exponential backoff (1000 ms * 2^0) applies.
    expect(waits[0]).toBe(1000);
  });

  it('has a positive finite default and rejects invalid maxConcurrency overrides', () => {
    expect(resolveApiEmbeddingConfig(BASE).maxConcurrency).toBeGreaterThan(0);
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        resolveApiEmbeddingConfig({ ...BASE, maxConcurrency: bad } as WithConcurrency),
      ).toThrow(/maxConcurrency/);
    }
    expect(
      resolveApiEmbeddingConfig({ ...BASE, maxConcurrency: 3 } as WithConcurrency).maxConcurrency,
    ).toBe(3);
  });
});
