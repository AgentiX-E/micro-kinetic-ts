import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CHAT_KEY_VARIABLE,
  ChatCompletionError,
  createChatClient,
  createChatClientFromEnv,
  retryAfterMs,
} from '../../chat-completions.js';

/** One request the server saw, decoded. */
interface Seen {
  readonly method: string;
  readonly path: string;
  readonly authorization: string;
  readonly body: Record<string, unknown>;
}

/**
 * A real loopback endpoint.
 *
 * Not a stub of `fetch`: the module's failure modes are status codes, headers and a socket that does not answer,
 * and all three live in the transport. Handing the module a function would test the function.
 */
async function listen(
  handler: (
    request: IncomingMessage,
    body: string,
    index: number,
  ) => Promise<{
    status: number;
    headers?: Record<string, string>;
    body: string;
  }>,
): Promise<{ endpoint: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += String(chunk);
    });
    request.on('end', () => {
      const index = seen.length;
      seen.push({
        method: request.method ?? '',
        path: request.url ?? '',
        authorization: String(request.headers.authorization ?? ''),
        body: JSON.parse(body) as Record<string, unknown>,
      });
      void handler(request, body, index).then((answer) => {
        try {
          response.writeHead(answer.status, {
            'content-type': 'application/json',
            ...answer.headers,
          });
          response.end(answer.body);
        } catch {
          // The client abandoned the request (the timeout test): the socket is already gone.
        }
      });
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

const completion = JSON.stringify({
  id: 'x',
  model: 'deepseek-chat',
  choices: [{ index: 0, message: { role: 'assistant', content: '{"eliminate":[]}' } }],
  usage: { prompt_tokens: 812, completion_tokens: 9 },
});

const open: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

async function endpointWith(
  handler: Parameters<typeof listen>[0],
): Promise<Awaited<ReturnType<typeof listen>>> {
  const started = await listen(handler);
  open.push(started.close);
  return started;
}

const KEY = 'sk-test-key-that-must-not-be-printed';

describe('createChatClient', () => {
  it('rejects a non-finite maxAttempts at construction instead of retrying forever', () => {
    // Math.max(1, NaN) is NaN, and the two `attempt >= maxAttempts` checks are then always false, so a 429 or
    // transport error retries without end — each attempt a billed request. A non-finite retry budget must be
    // refused where the client is built, not discovered as a hung dispatch.
    expect(() =>
      createChatClient({ apiKey: KEY, model: 'm', endpoint: 'http://localhost', maxAttempts: NaN }),
    ).toThrow(/maxAttempts/);
    expect(() =>
      createChatClient({
        apiKey: KEY,
        model: 'm',
        endpoint: 'http://localhost',
        maxAttempts: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(/maxAttempts/);
    // A finite value is still clamped up to 1, as before.
    expect(() =>
      createChatClient({ apiKey: KEY, model: 'm', endpoint: 'http://localhost', maxAttempts: 0 }),
    ).not.toThrow();
  });

  it('posts one turn and reports what the endpoint said it used', async () => {
    const endpoint = await endpointWith(async () => ({ status: 200, body: completion }));
    const client = createChatClient({
      apiKey: KEY,
      model: 'deepseek-chat',
      endpoint: endpoint.endpoint,
    });
    const answer = await client.complete({ system: 'sys', user: 'usr' });

    expect(answer).toEqual({
      text: '{"eliminate":[]}',
      model: 'deepseek-chat',
      promptTokens: 812,
      completionTokens: 9,
      // An endpoint whose usage block carries no cache split is reported as zero hits, which is the same fact the
      // whole-corpus run was read as: every prompt token charged at the miss rate.
      cacheHitTokens: 0,
      cacheMissTokens: 0,
      attempts: 1,
    });
    expect(endpoint.seen).toHaveLength(1);
    const request = endpoint.seen[0]!;
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/v1/chat/completions');
    expect(request.authorization).toBe(`Bearer ${KEY}`);
    expect(request.body['model']).toBe('deepseek-chat');
    expect(request.body['temperature']).toBe(0);
    expect(request.body['max_tokens']).toBe(512);
    expect(request.body['response_format']).toEqual({ type: 'json_object' });
    expect(request.body['messages']).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ]);
  });

  it('omits the JSON constraint when the arm parses something that is not JSON', async () => {
    // DeepSeek answers 400 to `json_object` on a prompt that never says "json", so an arm with a line-oriented
    // grammar cannot use the default. Omitting the field is the fix; adding the word to the prompt would be
    // measuring a model that had been asked for JSON.
    const endpoint = await endpointWith(async () => ({ status: 200, body: completion }));
    const client = createChatClient({
      apiKey: KEY,
      model: 'deepseek-chat',
      endpoint: endpoint.endpoint,
      responseFormat: 'text',
    });
    await client.complete({ system: 'sys', user: 'usr' });
    expect(endpoint.seen[0]!.body).not.toHaveProperty('response_format');
  });

  it('retries a busy endpoint and counts the attempts', async () => {
    const endpoint = await endpointWith(async (_request, _body, index) =>
      index === 0
        ? { status: 429, headers: { 'retry-after': '0' }, body: '{"error":"slow down"}' }
        : { status: 200, body: completion },
    );
    // `Retry-After: 0` is the endpoint saying "immediately", which is read as no advice and falls back to the
    // client's own backoff — set to zero here so the assertion is about the retry, not about the wait.
    const slept: number[] = [];
    const client = createChatClient({
      apiKey: KEY,
      model: 'deepseek-chat',
      endpoint: endpoint.endpoint,
      backoffMs: 0,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    const answer = await client.complete({ system: 's', user: 'u' });
    expect(answer.attempts).toBe(2);
    expect(slept).toEqual([0]);
    expect(endpoint.seen).toHaveLength(2);
  });

  it('waits as long as the endpoint advised, then falls back to its own backoff', async () => {
    const endpoint = await endpointWith(async (_request, _body, index) =>
      index === 0
        ? { status: 503, headers: { 'retry-after': '2' }, body: '' }
        : index === 1
          ? { status: 503, body: '' }
          : { status: 200, body: completion },
    );
    const slept: number[] = [];
    const client = createChatClient({
      apiKey: KEY,
      model: 'm',
      endpoint: endpoint.endpoint,
      backoffMs: 10,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect((await client.complete({ system: 's', user: 'u' })).attempts).toBe(3);
    expect(slept).toEqual([2000, 20]);
  });

  // Iteration 432: retryAfterMs honoured the full finite value, so a 429 with
  // `Retry-After: 3600` slept 3,600,000 ms — parking a metered dispatch for an hour
  // while holding the key and the billing ledger. A named, validated cap bounds the
  // wait without changing ordinary advice (0 s and 2 s) that existing tests assert.
  it('caps a hostile Retry-After so a metered dispatch cannot be parked', async () => {
    const endpoint = await endpointWith(async (_request, _body, index) =>
      index === 0
        ? { status: 429, headers: { 'retry-after': '3600' }, body: '{"error":"slow down"}' }
        : { status: 200, body: completion },
    );
    const slept: number[] = [];
    const client = createChatClient({
      apiKey: KEY,
      model: 'm',
      endpoint: endpoint.endpoint,
      maxRetryDelayMs: 30_000,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect((await client.complete({ system: 's', user: 'u' })).attempts).toBe(2);
    expect(slept).toHaveLength(1);
    expect(slept[0]!).toBeLessThanOrEqual(30_000);
  });

  it('refuses a non-finite Retry-After cap at construction', () => {
    expect(() =>
      createChatClient({
        apiKey: KEY,
        model: 'm',
        endpoint: 'http://localhost',
        maxRetryDelayMs: Number.NaN,
      }),
    ).toThrow(/maxRetryDelayMs/);
  });

  it('does not retry an answer that will not change', async () => {
    const endpoint = await endpointWith(async () => ({
      status: 401,
      body: '{"error":"invalid api key"}',
    }));
    const client = createChatClient({ apiKey: KEY, model: 'm', endpoint: endpoint.endpoint });
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toMatchObject({
      status: 401,
      attempts: 1,
    });
    expect(endpoint.seen).toHaveLength(1);
  });

  it('gives up after the attempt bound and says how many it spent', async () => {
    const endpoint = await endpointWith(async () => ({ status: 500, body: 'upstream exploded' }));
    const client = createChatClient({
      apiKey: KEY,
      model: 'm',
      endpoint: endpoint.endpoint,
      maxAttempts: 2,
      backoffMs: 0,
      sleep: async () => undefined,
    });
    const failure = await client
      .complete({ system: 's', user: 'u' })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ChatCompletionError);
    expect(failure).toMatchObject({ status: 500, detail: 'upstream exploded', attempts: 2 });
    expect((failure as ChatCompletionError).message).toBe('the endpoint answered 500');
    expect(endpoint.seen).toHaveLength(2);
  });

  it('truncates a long error body instead of carrying an HTML page', async () => {
    const endpoint = await endpointWith(async () => ({ status: 400, body: 'x'.repeat(900) }));
    const client = createChatClient({ apiKey: KEY, model: 'm', endpoint: endpoint.endpoint });
    const failure = await client
      .complete({ system: 's', user: 'u' })
      .catch((error: unknown) => error);
    const detail = (failure as ChatCompletionError).detail;
    expect(detail).toHaveLength(401);
    expect(detail.endsWith('…')).toBe(true);
  });

  it('fails a case whose socket never answers, rather than the job', async () => {
    const endpoint = await endpointWith(() => new Promise<never>(() => undefined));
    const client = createChatClient({
      apiKey: KEY,
      model: 'm',
      endpoint: endpoint.endpoint,
      timeoutMs: 60,
      maxAttempts: 1,
    });
    const failure = await client
      .complete({ system: 's', user: 'u' })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ChatCompletionError);
    expect((failure as ChatCompletionError).message).toBe(
      'the endpoint did not answer within 60 ms',
    );
    expect((failure as ChatCompletionError).status).toBeNull();
  });

  it('fails a transport error that is not a timeout, and retries it', async () => {
    // Port 1 on loopback refuses the connection: a real transport failure, not a simulated one.
    const client = createChatClient({
      apiKey: KEY,
      model: 'm',
      endpoint: 'http://127.0.0.1:1/v1/chat/completions',
      maxAttempts: 2,
      backoffMs: 0,
      sleep: async () => undefined,
    });
    const failure = await client
      .complete({ system: 's', user: 'u' })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ChatCompletionError);
    expect((failure as ChatCompletionError).message).toBe('the request failed in transport');
    expect((failure as ChatCompletionError).attempts).toBe(2);
  });

  it('refuses a 200 whose body is not a completion, and does not retry it', async () => {
    const bodies = [
      'not json',
      '[]',
      '{"choices":[]}',
      '{"choices":[null]}',
      '{"choices":[{"index":0}]}',
      '{"choices":[{"message":{}}]}',
    ];
    const whys = [
      'the endpoint answered with a body that is not JSON',
      'the endpoint answered with a non-object body',
      'the endpoint answered with no choices',
      'the first choice is not an object',
      'the first choice carries no message',
      'the first choice message carries no text content',
    ];
    for (let index = 0; index < bodies.length; index++) {
      const endpoint = await endpointWith(async () => ({ status: 200, body: bodies[index]! }));
      const client = createChatClient({ apiKey: KEY, model: 'm', endpoint: endpoint.endpoint });
      const failure = await client
        .complete({ system: 's', user: 'u' })
        .catch((error: unknown) => error);
      expect((failure as ChatCompletionError).message).toBe(whys[index]);
      expect(endpoint.seen).toHaveLength(1);
    }
  });

  it('reads a usage block that is missing or malformed as zero rather than as an estimate', async () => {
    for (const body of [
      '{"model":"m","choices":[{"message":{"content":"{}"}}]}',
      '{"model":"m","choices":[{"message":{"content":"{}"}}],"usage":{"prompt_tokens":-4,"completion_tokens":"9"}}',
    ]) {
      const endpoint = await endpointWith(async () => ({ status: 200, body }));
      const client = createChatClient({ apiKey: KEY, model: 'm', endpoint: endpoint.endpoint });
      const answer = await client.complete({ system: 's', user: 'u' });
      expect(answer.promptTokens).toBe(0);
      expect(answer.completionTokens).toBe(0);
      expect(answer.model).toBe('m');
    }
    // An endpoint that does not name the model it served is reported as naming nothing, never as the model asked for.
    const unnamed = await endpointWith(async () => ({
      status: 200,
      body: '{"choices":[{"message":{"content":"{}"}}],"usage":{}}',
    }));
    const client = createChatClient({
      apiKey: KEY,
      model: 'asked-for',
      endpoint: unnamed.endpoint,
    });
    expect((await client.complete({ system: 's', user: 'u' })).model).toBe('');
  });

  it('waits on a real clock when no delay was injected', async () => {
    // The one production path a fully injected test suite would never touch: `realSleep`, at 1 ms so the
    // assertion costs a millisecond and still proves the timer arms and fires.
    const endpoint = await endpointWith(async (_request, _body, index) =>
      index === 0 ? { status: 503, body: '' } : { status: 200, body: completion },
    );
    const started = Date.now();
    const client = createChatClient({
      apiKey: KEY,
      model: 'm',
      endpoint: endpoint.endpoint,
      backoffMs: 1,
    });
    expect((await client.complete({ system: 's', user: 'u' })).attempts).toBe(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1);
  });

  it('refuses to build a client with no key, naming the variable rather than the value', () => {
    expect(() => createChatClient({ apiKey: '   ', model: 'm' })).toThrow(
      `${CHAT_KEY_VARIABLE} is empty`,
    );
  });
});

describe('createChatClientFromEnv', () => {
  it('reports a missing key as a reason the caller prints, not as a crash', () => {
    expect(createChatClientFromEnv('deepseek-chat', {})).toEqual({
      client: null,
      reason: `${CHAT_KEY_VARIABLE} is not set, so the model arm was not measured`,
    });
    expect(createChatClientFromEnv('deepseek-chat', { [CHAT_KEY_VARIABLE]: '  ' })).toEqual({
      client: null,
      reason: `${CHAT_KEY_VARIABLE} is not set, so the model arm was not measured`,
    });
  });

  it('builds a client when the key is present', () => {
    const built = createChatClientFromEnv('deepseek-chat', { [CHAT_KEY_VARIABLE]: KEY });
    expect(built.client?.model).toBe('deepseek-chat');
    expect(built.reason).toBe('');
    expect(built.client?.endpoint).toBe('https://api.deepseek.com/v1/chat/completions');
  });
});

describe('retryAfterMs', () => {
  it('reads seconds, an HTTP date, and nothing at all', () => {
    const now = Date.parse('2026-11-14T00:00:00Z');
    expect(retryAfterMs(null, now)).toBe(0);
    expect(retryAfterMs('  ', now)).toBe(0);
    expect(retryAfterMs('2', now)).toBe(2000);
    expect(retryAfterMs('0.5', now)).toBe(500);
    expect(retryAfterMs('-3', now)).toBe(0);
    expect(retryAfterMs('Sat, 14 Nov 2026 00:00:05 GMT', now)).toBe(5000);
    expect(retryAfterMs('Sat, 14 Nov 2026 00:00:00 GMT', now)).toBe(0);
    expect(retryAfterMs('soon', now)).toBe(0);
    expect(retryAfterMs(new Date(now - 1000).toUTCString(), now)).toBe(0);
  });
});

/**
 * The two usage fields the runner never read, and why they are the difference between a claim and a measurement.
 *
 * `micro-kinetic-ts-docs/cost-structure-348.md` reports that run `45531140696` paid for **10 221 261 prompt tokens with no cache hit**
 * — and it says so on the strength of 20.81 CNY against a published price, which is an INFERENCE. A probe of the
 * endpoint on 2026-11-25 sent the same body twice and read `prompt_cache_hit_tokens: 0` both times, so the inference
 * was right and unprovable-in-advance. These cases make it provable in the artifact: a hit and a miss are recorded
 * per call, and a run that claims a saving has to show them.
 *
 * The model field is here for a sharper reason. The endpoint answers `deepseek-chat` with **`model:
 * "deepseek-flash"`** — the requested name is gone and the served name is not. Every artifact this programme has
 * written says `deepseek-chat` because that is what was ASKED FOR, so the record has been naming a model that no
 * longer exists. `servedModel` is what the endpoint says it ran.
 */
describe('the usage fields that make a cost claim a measurement', () => {
  it('reports the cache split the endpoint sends, in both directions', async () => {
    const endpoint = await endpointWith(async () => ({
      status: 200,
      body: JSON.stringify({
        model: 'deepseek-flash',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ANSWER db' } }],
        usage: {
          prompt_tokens: 1_000,
          completion_tokens: 12,
          prompt_cache_hit_tokens: 768,
          prompt_cache_miss_tokens: 232,
        },
      }),
    }));
    const client = createChatClient({
      apiKey: KEY,
      model: 'deepseek-chat',
      endpoint: endpoint.endpoint,
    });
    const answer = await client.complete({ system: 's', user: 'u' });
    expect(answer.cacheHitTokens).toBe(768);
    expect(answer.cacheMissTokens).toBe(232);
    // And the served name is the endpoint's, not the caller's: the two differ today and the difference is the point.
    expect(answer.model).toBe('deepseek-flash');
  });

  it('reads an absent cache block as zero hits rather than as an unmeasured field', async () => {
    const endpoint = await endpointWith(async () => ({
      status: 200,
      body: JSON.stringify({
        model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'x' } }],
        usage: { prompt_tokens: 10, completion_tokens: 1 },
      }),
    }));
    const client = createChatClient({ apiKey: KEY, model: 'm', endpoint: endpoint.endpoint });
    const answer = await client.complete({ system: 's', user: 'u' });
    expect(answer.cacheHitTokens).toBe(0);
    expect(answer.cacheMissTokens).toBe(0);
  });

  it('keeps the hit count out of the prompt count, so a bill cannot be double-counted', async () => {
    const endpoint = await endpointWith(async () => ({
      status: 200,
      body: JSON.stringify({
        model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: 'x' } }],
        usage: {
          prompt_tokens: 900,
          completion_tokens: 3,
          prompt_cache_hit_tokens: 900,
          prompt_cache_miss_tokens: 0,
        },
      }),
    }));
    const client = createChatClient({ apiKey: KEY, model: 'm', endpoint: endpoint.endpoint });
    const answer = await client.complete({ system: 's', user: 'u' });
    // `promptTokens` stays the endpoint's total: it is what the endpoint bills and what every artifact already holds.
    // The split is carried BESIDE it, because a reader who only had the split would have to add it back.
    expect(answer.promptTokens).toBe(900);
    expect(answer.cacheHitTokens + answer.cacheMissTokens).toBe(900);
  });
});

/**
 * The fault classifier (kinetic) sends ONE user message with no system instruction and no JSON constraint. Routing
 * a caller like that through the shared transport must not invent an empty system message: the request body is what
 * the endpoint bills and answers, and a field that was not there before is a different question.
 */
describe('a user-only turn', () => {
  it('sends only the user message when no system instruction is supplied', async () => {
    const endpoint = await endpointWith(async () => ({ status: 200, body: completion }));
    const client = createChatClient({
      apiKey: KEY,
      model: 'deepseek-chat',
      endpoint: endpoint.endpoint,
      responseFormat: 'text',
    });
    await client.complete({ user: 'classify this' });
    expect(endpoint.seen[0]!.body['messages']).toEqual([
      { role: 'user', content: 'classify this' },
    ]);
    expect(endpoint.seen[0]!.body).not.toHaveProperty('response_format');
  });
});
