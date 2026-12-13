import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiEmbeddingConfigInput } from '../../src/providers/api-embedding-config.js';
import { ApiEmbeddingProvider } from '../../src/providers/api-embedding.js';

/**
 * Cost/robustness regression for the metered embedding transport.
 *
 * The provider used to call `clearTimeout(timeoutId)` immediately after
 * `fetch()` resolved — i.e. as soon as response HEADERS arrived, before the
 * body was read. A server that returns headers and then stalls the body left
 * `response.json()` waiting forever while the (already billed) batch stayed
 * open: no timeout, no retry, no error. The central chat wrapper already keeps
 * its abort timer alive through `finally`; this transport must match it.
 */
describe('ApiEmbeddingProvider stalled-body timeout', () => {
  let server: Server;
  let endpoint: string;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      // Send headers but deliberately never end the body: the socket stays open
      // and response.json() cannot settle until the abort signal fires.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.flushHeaders();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    endpoint = `http://127.0.0.1:${port}/v1/embeddings`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('aborts and throws a timeout when the body stalls after headers', async () => {
    const config: ApiEmbeddingConfigInput = {
      endpoint,
      model: 'loopback',
      dimension: 4,
      timeoutMs: 150,
      retry: {
        maxAttempts: 1,
        initialDelayMs: 10,
        backoffMultiplier: 1,
        retryableStatuses: [408, 429, 500, 502, 503, 504],
      },
    };
    const provider = new ApiEmbeddingProvider(config);
    provider._setFetch(fetch); // real fetch against the real loopback server

    await expect(provider.embed(['stalled-service'])).rejects.toThrow(/timeout/i);
  }, 5_000);
});
