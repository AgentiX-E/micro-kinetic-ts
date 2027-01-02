import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';

import { createChatClient, type ChatClient } from '../src/chat-completions.js';
import {
  applyOpenRcaLlmHead,
  buildOpenRcaLlmPrompt,
  extractOpenRcaLlmJson,
  mergeOpenRcaLlmUsage,
  OPENRCA_LLM_MAX_CANDIDATES,
  OPENRCA_LLM_MAX_LABELS,
  OPENRCA_LLM_MODES,
  OPENRCA_LLM_REASON_SUPPORT_GATE,
  OPENRCA_LLM_ZERO_USAGE,
  OPENRCA_REASON_VOCABULARY,
  type OpenRcaLlmOptions,
  type OpenRcaLlmUsage,
} from '../src/openrca-llm.js';
import type { OpenRcaCase, OpenRcaFailure, OpenRcaSeries } from '../src/openrca-model.js';

const MIN = 60_000;
/** 2021-03-04 14:47:00 UTC+08:00, minute 47 clear of the clock-hour artifact band. */
const BASE = Date.UTC(2021, 2, 4, 6, 47, 0);
const WINDOW_START = BASE - 15 * MIN;
const WINDOW_END = BASE + 11 * MIN;

function makeSeries(
  values: readonly number[],
  label: string,
  startMs = BASE - 10 * MIN,
): OpenRcaSeries {
  return {
    label,
    timestamps: values.map((_, index) => startMs + index * MIN),
    values,
  };
}

const BASELINE = Array.from({ length: 21 }, () => 10);
const PULSE = BASELINE.map((value, index) => (index >= 12 && index <= 15 ? 30 : value));

function makeCase(overrides: Partial<OpenRcaCase> = {}): OpenRcaCase {
  return {
    rowId: 7,
    taskIndex: 7,
    failureCount: 1,
    windowStartMs: WINDOW_START,
    windowEndMs: WINDOW_END,
    queryStartMs: BASE,
    queryEndMs: BASE + 6 * MIN,
    injectTimeMs: BASE,
    traceEdges: [],
    logs: [],
    entities: {
      alpha: [
        makeSeries(PULSE, 'cpu'),
        makeSeries(PULSE, 'memory'),
        makeSeries(PULSE, `${'long-label-'.repeat(10)}x`),
      ],
      empty: [],
      flat: [makeSeries(BASELINE, 'cpu')],
    },
    ...overrides,
  };
}

function failure(overrides: Partial<OpenRcaFailure> = {}): OpenRcaFailure {
  return { timeMs: BASE + MIN, component: 'alpha', reason: 'CPU fault', ...overrides };
}

interface Reply {
  readonly content: string;
}

/** A real loopback OpenAI-compatible endpoint that answers with queued contents. */
async function listen(
  replies: readonly Reply[],
): Promise<{ endpoint: string; bodies: Record<string, unknown>[]; close: () => Promise<void> }> {
  const bodies: Record<string, unknown>[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += String(chunk);
    });
    request.on('end', () => {
      const index = bodies.length;
      bodies.push(JSON.parse(body) as Record<string, unknown>);
      const reply = replies[Math.min(index, replies.length - 1)]!;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          model: 'deepseek-chat',
          choices: [{ message: { content: reply.content } }],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 5,
            prompt_cache_hit_tokens: 2,
            prompt_cache_miss_tokens: 10,
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
    bodies,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

function clientFor(endpoint: string): ChatClient {
  return createChatClient({
    apiKey: 'test-key',
    model: 'deepseek-chat',
    endpoint,
    maxAttempts: 1,
    timeoutMs: 5_000,
  });
}

describe('OpenRCA LLM constants and vocabulary', () => {
  it('lists the three modes and the exact closed vocabularies', () => {
    expect(OPENRCA_LLM_MODES).toEqual(['off', 'reason', 'full']);
    expect(OPENRCA_LLM_MAX_CANDIDATES).toBe(5);
    expect(OPENRCA_LLM_MAX_LABELS).toBe(8);
    expect(OPENRCA_LLM_REASON_SUPPORT_GATE).toBe(0.5);
    expect(OPENRCA_REASON_VOCABULARY.Bank).toHaveLength(8);
    expect(OPENRCA_REASON_VOCABULARY.Market).toHaveLength(15);
    expect(OPENRCA_REASON_VOCABULARY.Telecom).toEqual([
      'CPU fault',
      'network delay',
      'network loss',
      'db connection limit',
      'db close',
    ]);
    expect(OPENRCA_REASON_VOCABULARY.Bank).toContain('network packet loss');
    expect(OPENRCA_REASON_VOCABULARY.Telecom).toContain('db close');
    expect(OPENRCA_REASON_VOCABULARY.Market).toContain('container network packet retransmission');
  });

  it('merges usage ledgers field by field', () => {
    const left: OpenRcaLlmUsage = {
      calls: 1,
      promptTokens: 10,
      completionTokens: 2,
      cacheHitTokens: 1,
      cacheMissTokens: 9,
      acceptedFields: 1,
      rejectedFields: 1,
      errors: 0,
    };
    const right: OpenRcaLlmUsage = {
      calls: 2,
      promptTokens: 20,
      completionTokens: 3,
      cacheHitTokens: 4,
      cacheMissTokens: 16,
      acceptedFields: 2,
      rejectedFields: 0,
      errors: 1,
    };
    expect(mergeOpenRcaLlmUsage(left, right)).toEqual({
      calls: 3,
      promptTokens: 30,
      completionTokens: 5,
      cacheHitTokens: 5,
      cacheMissTokens: 25,
      acceptedFields: 3,
      rejectedFields: 1,
      errors: 1,
    });
    expect(mergeOpenRcaLlmUsage(OPENRCA_LLM_ZERO_USAGE, left)).toEqual(left);
  });
});

describe('extractOpenRcaLlmJson', () => {
  it('reads plain, fenced, and surrounded objects', () => {
    expect(extractOpenRcaLlmJson('{"reasons":["CPU fault"]}')).toEqual({
      reasons: ['CPU fault'],
    });
    expect(extractOpenRcaLlmJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractOpenRcaLlmJson('```\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractOpenRcaLlmJson('prefix {"a":1} suffix')).toEqual({ a: 1 });
  });

  it('returns null for anything that is not one JSON object', () => {
    expect(extractOpenRcaLlmJson('no braces here')).toBeNull();
    expect(extractOpenRcaLlmJson('}{')).toBeNull();
    expect(extractOpenRcaLlmJson('{broken')).toBeNull();
    expect(extractOpenRcaLlmJson('{bad}')).toBeNull();
    expect(extractOpenRcaLlmJson('[]')).toBeNull();
    expect(extractOpenRcaLlmJson('null')).toBeNull();
    expect(extractOpenRcaLlmJson('"text"')).toBeNull();
    expect(extractOpenRcaLlmJson('123')).toBeNull();
  });
});

describe('buildOpenRcaLlmPrompt', () => {
  it('builds a bounded reason prompt with the closed vocabulary', () => {
    const data = makeCase({ taskIndex: 2, failureCount: 1 });
    const turn = buildOpenRcaLlmPrompt('Telecom', data, [failure()], ['alpha', 'beta'], {
      mode: 'reason',
    });
    expect(turn.system).toContain('JSON');
    expect(turn.user).toContain('system: Telecom');
    expect(turn.user).toContain('requested fields: reason');
    expect(turn.user).toContain('closed reason vocabulary: ["CPU fault","network delay"');
    expect(turn.user).toContain('1. alpha:');
    expect(turn.user).toContain('long-label-');
    expect(turn.user).toContain('...=');
    expect(turn.user).toContain('2. beta: (no telemetry)');
    expect(turn.user).toContain('{"reasons":["<reason>", ...]}');
    expect(turn.user).toContain('case semantic family totals:');
  });

  it('builds a full prompt with time/component/reason fields and caps candidates and labels', () => {
    const data = makeCase({ taskIndex: 7, failureCount: 1 });
    const options: OpenRcaLlmOptions = { mode: 'full', maxCandidates: 3, maxLabels: 1 };
    const turn = buildOpenRcaLlmPrompt('Bank', data, [failure()], ['empty', 'flat'], options);
    expect(turn.user).toContain('requested fields: datetime, component, reason');
    expect(turn.user).toContain('{"failures":[{"datetime"');
    expect(turn.user).toContain('1. alpha:');
    expect(turn.user).toContain('2. empty: (no telemetry)');
    expect(turn.user).toContain('3. flat: (no sustained change)');
    // One label per candidate: the alphabetical tie-break picks `cpu` only.
    expect(turn.user).toContain('1. alpha: cpu=');
    expect(turn.user).not.toContain('memory=');
    const capped = buildOpenRcaLlmPrompt('Bank', data, [failure()], ['empty', 'flat'], {
      mode: 'full',
      maxCandidates: 2,
    });
    expect(capped.user).not.toContain('flat:');
  });

  it('shows empty family evidence when no series changes and handles time-only tasks', () => {
    const data = makeCase({
      taskIndex: 1,
      entities: { alpha: [makeSeries(BASELINE, 'cpu')] },
    });
    const turn = buildOpenRcaLlmPrompt('Telecom', data, [failure()], [], { mode: 'full' });
    expect(turn.user).toContain('requested fields: datetime');
    expect(turn.user).toContain('case semantic family totals: (none)');
    expect(turn.user).toContain('1. alpha: (no sustained change)');
  });

  it('orders case semantic family totals deterministically', () => {
    const data = makeCase({
      taskIndex: 2,
      entities: {
        alpha: [
          makeSeries(PULSE, 'cpu'),
          makeSeries(PULSE, 'memory'),
          makeSeries(PULSE, 'ping'),
          makeSeries(
            PULSE.map((value) => value * 2),
            'disk_read',
          ),
        ],
      },
    });
    const turn = buildOpenRcaLlmPrompt('Telecom', data, [failure()], ['alpha'], {
      mode: 'reason',
    });
    expect(turn.user).toContain('case semantic family totals:');
    expect(turn.user).toMatch(/case semantic family totals: \w+=\d/);
  });

  it('handles missing candidate entities and duplicate candidates', () => {
    const data = makeCase({ taskIndex: 3, entities: { alpha: [makeSeries(PULSE, 'cpu')] } });
    const turn = buildOpenRcaLlmPrompt(
      'Market',
      data,
      [failure({ component: 'ghost' }), failure({ component: 'ghost' })],
      ['ghost', 'alpha'],
      { mode: 'full', maxCandidates: 3, maxLabels: 2 },
    );
    expect(turn.user).toContain('1. ghost: (no telemetry)');
    expect(turn.user).toContain('2. alpha:');
    expect(turn.user).toContain('requested fields: component');
  });
});

describe('applyOpenRcaLlmHead', () => {
  it('does not call the endpoint in off mode', async () => {
    const server = await listen([{ content: '{}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase(),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'off' },
      );
      expect(outcome.called).toBe(false);
      expect(outcome.record).toBeNull();
      expect(outcome.usage).toEqual(OPENRCA_LLM_ZERO_USAGE);
      expect(outcome.failures).toEqual([failure()]);
      expect(server.bodies).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('skips the call for tasks without a reason field in reason mode', async () => {
    const server = await listen([{ content: '{"reasons":["CPU fault"]}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 1 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.called).toBe(false);
      expect(outcome.usage).toEqual(OPENRCA_LLM_ZERO_USAGE);
      expect(server.bodies).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('applies valid reasons and rejects values outside the closed vocabulary', async () => {
    const server = await listen([
      { content: '```json\n{"reasons":["network delay","not a reason"]}\n```' },
    ]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({
          taskIndex: 7,
          failureCount: 2,
          entities: {
            alpha: [makeSeries(PULSE, 'ping')],
            flat: [makeSeries(BASELINE, 'cpu')],
          },
        }),
        [
          failure({ reason: 'network delay' }),
          failure({ component: 'flat', reason: 'network loss' }),
        ],
        ['alpha', 'flat'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.called).toBe(true);
      expect(outcome.failures[0]!.reason).toBe('network delay');
      expect(outcome.failures[1]!.reason).toBe('network loss');
      expect(outcome.usage).toEqual({
        calls: 1,
        promptTokens: 12,
        completionTokens: 5,
        cacheHitTokens: 2,
        cacheMissTokens: 10,
        acceptedFields: 1,
        rejectedFields: 1,
        errors: 0,
      });
      expect(outcome.record).toEqual({
        rowId: 7,
        mode: 'reason',
        raw: '```json\n{"reasons":["network delay","not a reason"]}\n```',
        error: null,
        accepted: ['reason'],
        rejected: ['reason'],
        promptTokens: 12,
        completionTokens: 5,
      });
      const request = server.bodies[0]!;
      expect(request['model']).toBe('deepseek-chat');
      expect(request['response_format']).toEqual({ type: 'json_object' });
      const messages = request['messages'] as { role: string; content: string }[];
      expect(messages[0]!.role).toBe('system');
      expect(messages[1]!.content).toContain('closed reason vocabulary');
    } finally {
      await server.close();
    }
  });

  it('rejects cross-family overrides when the deterministic family has evidence', async () => {
    const server = await listen([{ content: '{"reasons":["network delay","network delay"]}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({
          taskIndex: 2,
          failureCount: 2,
          entities: { alpha: [makeSeries(PULSE, 'cpu'), makeSeries(PULSE, 'ping')] },
        }),
        [failure({ reason: 'CPU fault' }), failure({ reason: 'UNKNOWN', component: 'alpha' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.failures[0]!.reason).toBe('CPU fault');
      expect(outcome.failures[1]!.reason).toBe('network delay');
      expect(outcome.usage.acceptedFields).toBe(1);
      expect(outcome.usage.rejectedFields).toBe(1);
      expect(outcome.record!.accepted).toEqual(['reason']);
      expect(outcome.record!.rejected).toEqual(['reason']);
    } finally {
      await server.close();
    }
  });

  it('falls back on transport errors and records the failure', async () => {
    const server = await listen([{ content: '{}' }]);
    try {
      const failing: ChatClient = {
        model: 'deepseek-chat',
        endpoint: server.endpoint,
        complete: () => Promise.reject(new Error('socket closed')),
      };
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 2 }),
        [failure()],
        ['alpha'],
        failing,
        { mode: 'reason' },
      );
      expect(outcome.failures).toEqual([failure()]);
      expect(outcome.usage).toEqual({ ...OPENRCA_LLM_ZERO_USAGE, calls: 1, errors: 1 });
      expect(outcome.record!.error).toBe('socket closed');
      expect(outcome.record!.raw).toBeNull();
    } finally {
      await server.close();
    }
  });

  it('stringifies a non-Error rejection', async () => {
    const failing = {
      model: 'deepseek-chat',
      endpoint: 'http://127.0.0.1:1',
      complete: () => Promise.reject('plain rejection'),
    } as unknown as ChatClient;
    const outcome = await applyOpenRcaLlmHead(
      'Telecom',
      makeCase({ taskIndex: 2 }),
      [failure()],
      ['alpha'],
      failing,
      { mode: 'reason' },
    );
    expect(outcome.record!.error).toBe('plain rejection');
  });

  it('records a non-JSON reply as an error without changing fields', async () => {
    const server = await listen([{ content: 'no json here' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 2 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.failures).toEqual([failure()]);
      expect(outcome.usage.errors).toBe(1);
      expect(outcome.record!.error).toBe('reply is not a JSON object');
    } finally {
      await server.close();
    }
  });

  it('rejects a reason reply without a reasons array', async () => {
    const server = await listen([{ content: '{"reasons":"CPU fault"}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 2 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.failures[0]!.reason).toBe('CPU fault');
      expect(outcome.usage.errors).toBe(1);
      expect(outcome.record!.error).toBe('reply lacks a reasons array');
    } finally {
      await server.close();
    }
  });

  it('rejects a full reply whose failures array has the wrong length', async () => {
    const server = await listen([{ content: '{"failures":[]}' }, { content: '{}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 7 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(outcome.failures).toEqual([failure()]);
      expect(outcome.usage.errors).toBe(1);
      expect(outcome.record!.error).toBe('reply failures array does not match the failure count');

      const outcome2 = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 7 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(outcome2.usage.errors).toBe(1);
      expect(outcome2.record!.error).toBe('reply failures array does not match the failure count');
    } finally {
      await server.close();
    }
  });

  it('applies verified full fields', async () => {
    const server = await listen([
      {
        content: JSON.stringify({
          failures: [
            {
              datetime: '2021-03-04 14:48:00',
              component: 'flat',
              reason: 'network delay',
            },
          ],
        }),
      },
    ]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({
          taskIndex: 7,
          entities: {
            alpha: [makeSeries(PULSE, 'cpu')],
            flat: [makeSeries(PULSE, 'ping')],
          },
        }),
        [failure({ reason: 'network delay' })],
        ['alpha', 'flat'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(outcome.failures[0]).toEqual({
        timeMs: Date.UTC(2021, 2, 4, 6, 48, 0),
        component: 'flat',
        reason: 'network delay',
      });
      expect(outcome.usage.acceptedFields).toBe(3);
      expect(outcome.record!.accepted).toEqual(['time', 'component', 'reason']);
    } finally {
      await server.close();
    }
  });

  it('rejects a datetime inside the telemetry window but outside the query window', async () => {
    // The prompt instructs the model to "keep every datetime inside the query window" (14:47..14:53),
    // but the validator compared against the wider telemetry window (14:32..14:58). A reply of 14:55:00
    // therefore passed validation and overwrote the deterministic onset with a time the prompt explicitly
    // forbade. The validator must use the same query window the prompt declares. A previous revision.
    const server = await listen([
      {
        content: JSON.stringify({
          failures: [{ datetime: '2021-03-04 14:55:00', component: 'alpha', reason: 'CPU fault' }],
        }),
      },
    ]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 7, failureCount: 1 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      // 14:55 is out of query window → the field is rejected and the deterministic time (BASE+1min) stands.
      expect(outcome.failures[0]!.timeMs).toBe(failure().timeMs);
      expect(outcome.record!.rejected).toContain('time');
      expect(outcome.usage.rejectedFields).toBeGreaterThanOrEqual(1);
    } finally {
      await server.close();
    }
  });

  it('rejects invalid full fields per field and keeps deterministic values', async () => {
    const server = await listen([
      {
        content: JSON.stringify({
          failures: [
            { datetime: '2021-02-31 14:48:00', component: 'ghost', reason: 'fault' },
            { datetime: '2021-03-04 14:48:00', component: 7, reason: 9 },
            'not an object',
          ],
        }),
      },
    ]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 7, failureCount: 3 }),
        [failure(), failure(), failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(outcome.failures[0]).toEqual(failure());
      expect(outcome.failures[1]!.timeMs).toBe(Date.UTC(2021, 2, 4, 6, 48, 0));
      expect(outcome.failures[1]!.component).toBe('alpha');
      expect(outcome.failures[1]!.reason).toBe('CPU fault');
      expect(outcome.failures[2]).toEqual(failure());
      expect(outcome.record!.rejected).toEqual([
        'time',
        'component',
        'reason',
        'component',
        'reason',
        'time',
        'component',
        'reason',
      ]);
      expect(outcome.usage.acceptedFields).toBe(1);
      expect(outcome.usage.rejectedFields).toBe(8);
    } finally {
      await server.close();
    }
  });

  it('rejects malformed, non-string, and out-of-window timestamps', async () => {
    const server = await listen([
      {
        content: JSON.stringify({
          failures: [{ datetime: '2021-03-04T14:48:00', component: 'alpha', reason: 'CPU fault' }],
        }),
      },
      {
        content: JSON.stringify({
          failures: [{ datetime: '2021-03-04 12:00:00', component: 'alpha', reason: 'CPU fault' }],
        }),
      },
      {
        content: JSON.stringify({
          failures: [{ datetime: '2021-03-04 15:00:00', component: 'alpha', reason: 'CPU fault' }],
        }),
      },
      {
        content: JSON.stringify({
          failures: [{ datetime: 123, component: 'alpha', reason: 'CPU fault' }],
        }),
      },
    ]);
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const outcome = await applyOpenRcaLlmHead(
          'Telecom',
          makeCase({ taskIndex: 1 }),
          [failure()],
          ['alpha'],
          clientFor(server.endpoint),
          { mode: 'full' },
        );
        expect(outcome.failures).toEqual([failure()]);
        expect(outcome.record!.rejected).toEqual(['time']);
        expect(outcome.usage.rejectedFields).toBe(1);
      }
    } finally {
      await server.close();
    }
  });

  it('honors task field projection for invalid full fields', async () => {
    const server = await listen([
      {
        content: JSON.stringify({
          failures: [{ datetime: '2021-03-04 12:00:00', component: 'ghost', reason: 'fault' }],
        }),
      },
      {
        content: JSON.stringify({
          failures: [{ datetime: '2021-03-04 12:00:00', component: 'ghost', reason: 'fault' }],
        }),
      },
      {
        content: JSON.stringify({
          failures: [{ datetime: '2021-03-04 12:00:00', component: 'ghost', reason: 'fault' }],
        }),
      },
    ]);
    try {
      const timeOnly = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 1 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(timeOnly.record!.rejected).toEqual(['time']);

      const componentOnly = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 3 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(componentOnly.record!.rejected).toEqual(['component']);

      const reasonOnly = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 2 }),
        [failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(reasonOnly.record!.rejected).toEqual(['reason']);
    } finally {
      await server.close();
    }
  });

  it('rejects non-object full items for each projected field combination', async () => {
    const server = await listen([
      { content: JSON.stringify({ failures: ['bad'] }) },
      { content: JSON.stringify({ failures: ['bad'] }) },
      { content: JSON.stringify({ failures: ['bad'] }) },
      { content: JSON.stringify({ failures: ['bad', null, []] }) },
    ]);
    try {
      for (const taskIndex of [1, 2, 3]) {
        const outcome = await applyOpenRcaLlmHead(
          'Telecom',
          makeCase({ taskIndex }),
          [failure()],
          ['alpha'],
          clientFor(server.endpoint),
          { mode: 'full' },
        );
        expect(outcome.failures).toEqual([failure()]);
        expect(outcome.usage.rejectedFields).toBe(1);
      }
      const multiple = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 7, failureCount: 3 }),
        [failure(), failure(), failure()],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(multiple.usage.rejectedFields).toBe(9);
    } finally {
      await server.close();
    }
  });

  it('records missing entities and empty series as no-telemetry evidence', async () => {
    const server = await listen([{ content: '{"reasons":["CPU fault"]}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 2, entities: { alpha: [] } }),
        [failure({ reason: 'network loss' })],
        ['ghost', 'alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.failures[0]!.reason).toBe('network loss');
      expect(outcome.usage.rejectedFields).toBe(1);
      expect(outcome.record!.rejected).toEqual(['reason']);
      const request = server.bodies[0]!;
      const messages = request['messages'] as { role: string; content: string }[];
      expect(messages[1]!.content).toContain('ghost: (no telemetry)');
      expect(messages[1]!.content).toContain('alpha: (no telemetry)');
    } finally {
      await server.close();
    }
  });

  it('rejects evidence-free reason overrides below the support gate', async () => {
    const server = await listen([{ content: '{"reasons":["network delay"]}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 2 }),
        [failure({ reason: 'CPU fault' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.failures[0]!.reason).toBe('CPU fault');
      expect(outcome.usage.acceptedFields).toBe(0);
      expect(outcome.usage.rejectedFields).toBe(1);
      expect(outcome.record!.accepted).toEqual([]);
      expect(outcome.record!.rejected).toEqual(['reason']);
    } finally {
      await server.close();
    }
  });

  it('treats the support threshold as inclusive and honors a custom gate', async () => {
    const server = await listen([
      { content: '{"reasons":["CPU fault"]}' },
      { content: '{"reasons":["CPU fault"]}' },
      { content: '{"reasons":["CPU fault"]}' },
    ]);
    try {
      // alpha has one CPU pulse and one memory pulse, so CPU support is exactly 0.5.
      const mixed = makeCase({
        taskIndex: 2,
        entities: { alpha: [makeSeries(PULSE, 'cpu'), makeSeries(PULSE, 'memory')] },
      });
      const atDefault = await applyOpenRcaLlmHead(
        'Telecom',
        mixed,
        [failure({ reason: 'network loss' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(atDefault.failures[0]!.reason).toBe('CPU fault');
      expect(atDefault.usage.acceptedFields).toBe(1);

      const strict = await applyOpenRcaLlmHead(
        'Telecom',
        mixed,
        [failure({ reason: 'network loss' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason', reasonSupportGate: 0.6 },
      );
      expect(strict.failures[0]!.reason).toBe('network loss');
      expect(strict.usage.rejectedFields).toBe(1);

      const lenient = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({ taskIndex: 2, entities: { alpha: [makeSeries(PULSE, 'cpu')] } }),
        [failure({ reason: 'network loss' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason', reasonSupportGate: 0 },
      );
      expect(lenient.failures[0]!.reason).toBe('CPU fault');
    } finally {
      await server.close();
    }
  });

  it('gates reasons with the Bank and Market family classifiers', async () => {
    const server = await listen([
      { content: '{"reasons":["high CPU usage"]}' },
      { content: '{"reasons":["container CPU load"]}' },
    ]);
    try {
      const bank = await applyOpenRcaLlmHead(
        'Bank',
        makeCase({
          taskIndex: 2,
          entities: { alpha: [makeSeries(PULSE, 'container-cpu')] },
        }),
        [failure({ reason: 'high memory usage' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(bank.failures[0]!.reason).toBe('high CPU usage');
      expect(bank.usage.acceptedFields).toBe(1);

      const market = await applyOpenRcaLlmHead(
        'Market',
        makeCase({
          taskIndex: 2,
          entities: { alpha: [makeSeries(PULSE, 'container_cpu_usage')] },
        }),
        [failure({ reason: 'container memory load' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(market.failures[0]!.reason).toBe('container CPU load');
      expect(market.usage.acceptedFields).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('excludes noise families and rejects reasons with no supporting evidence', async () => {
    const server = await listen([{ content: '{"reasons":["CPU fault"]}' }]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({
          taskIndex: 2,
          entities: { alpha: [makeSeries(PULSE, 'db_tps')] },
        }),
        [failure({ reason: 'network loss' })],
        ['alpha'],
        clientFor(server.endpoint),
        { mode: 'reason' },
      );
      expect(outcome.failures[0]!.reason).toBe('network loss');
      expect(outcome.usage.rejectedFields).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('gates the reason field in full mode against the final component evidence', async () => {
    const server = await listen([
      {
        content: JSON.stringify({
          failures: [
            { datetime: '2021-03-04 14:48:00', component: 'flat', reason: 'network delay' },
          ],
        }),
      },
    ]);
    try {
      const outcome = await applyOpenRcaLlmHead(
        'Telecom',
        makeCase({
          taskIndex: 7,
          entities: {
            alpha: [makeSeries(PULSE, 'cpu')],
            flat: [makeSeries(PULSE, 'cpu')],
          },
        }),
        [failure()],
        ['alpha', 'flat'],
        clientFor(server.endpoint),
        { mode: 'full' },
      );
      expect(outcome.failures[0]).toEqual({
        timeMs: Date.UTC(2021, 2, 4, 6, 48, 0),
        component: 'flat',
        reason: 'CPU fault',
      });
      expect(outcome.record!.accepted).toEqual(['time', 'component']);
      expect(outcome.record!.rejected).toEqual(['reason']);
    } finally {
      await server.close();
    }
  });
});
