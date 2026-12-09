import {
  ChatCompletionError,
  type ChatClient,
  type ChatCompletion,
} from '@agentix-e/micro-kinetic-ai';
import type {
  FaultClassifierContext,
  FaultTypeHypothesis,
  TimeSeries,
} from '@agentix-e/micro-kinetic-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LLMFaultClassifier } from '../../../src/classifiers/llm-classifier.js';

// The LLM classifier now routes through a provider-agnostic ChatClient. Tests inject a client at that boundary:
// the transport itself is measured against a real loopback socket in `packages/ai`'s chat-completions test, so
// stubbing `fetch` here would test the stub, not the classifier (and would reintroduce a second, unmeasured path).

afterEach(() => {
  delete process.env['DEEPSEEK_API_KEY'];
});

function makeSeries(label: string, values: number[]): TimeSeries {
  return {
    label,
    values: new Float64Array(values),
    timestamps: values.map((_, i) => 1000 + i * 60),
    unit: 'count',
  };
}

function makeContext(serviceId = 'svc_a'): FaultClassifierContext {
  return {
    serviceId,
    metricNames: ['cpu_usage', 'memory_used'],
  };
}

function makePriorHypotheses(): FaultTypeHypothesis[] {
  return [
    {
      category: 'CPU',
      confidence: 0.4,
      evidence: ['cpu_usage elevated'],
      method: 'rule',
      severity: 'major',
    },
    {
      category: 'MEM',
      confidence: 0.5,
      evidence: ['monotonic heap growth'],
      method: 'statistical',
      severity: 'major',
    },
  ];
}

function completion(text: string): ChatCompletion {
  return {
    text,
    model: 'deepseek-chat',
    promptTokens: 10,
    completionTokens: 2,
    cacheHitTokens: 0,
    cacheMissTokens: 10,
    attempts: 1,
  };
}

/** A client that returns one canned reply and records the turn it was asked to send. */
function fakeClient(
  reply: string | ((user: string) => string),
  seen?: Array<{ system?: string; user: string }>,
): ChatClient {
  return {
    model: 'fake-provider',
    endpoint: 'https://example.invalid/v1/chat/completions',
    async complete(turn) {
      seen?.push({ system: turn.system, user: turn.user });
      return completion(typeof reply === 'function' ? reply(turn.user) : reply);
    },
  };
}

describe('LLMFaultClassifier', () => {
  it('should throw when DEEPSEEK_API_KEY is not set and no client is injected', () => {
    delete process.env['DEEPSEEK_API_KEY'];
    expect(() => new LLMFaultClassifier()).toThrow('DEEPSEEK_API_KEY');
  });

  it('should construct successfully when API key is set', () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-test-key';
    expect(new LLMFaultClassifier().method).toBe('llm');
  });

  it('should accept custom config', () => {
    process.env['DEEPSEEK_API_KEY'] = 'sk-test-key';
    const classifier = new LLMFaultClassifier({
      model: 'deepseek-reasoner',
      maxTokens: 1024,
      temperature: 0.3,
    });
    expect(classifier.method).toBe('llm');
  });

  it('constructs with an injected client and no API key (provider-agnostic)', () => {
    delete process.env['DEEPSEEK_API_KEY'];
    const classifier = new LLMFaultClassifier({ client: fakeClient('[]') });
    expect(classifier.method).toBe('llm');
  });

  describe('classify (sync)', () => {
    it('should return UNKNOWN placeholder for sync classify', () => {
      const classifier = new LLMFaultClassifier({ client: fakeClient('[]') });
      const result = classifier.classify([makeSeries('cpu', [0.9])], makeContext());
      expect(result[0]!.category).toBe('UNKNOWN');
      expect(result[0]!.method).toBe('llm');
    });
  });

  describe('classifyWithContext', () => {
    it('sends a single user message with no system instruction and no JSON constraint', async () => {
      const seen: Array<{ system?: string; user: string }> = [];
      const classifier = new LLMFaultClassifier({
        client: fakeClient(
          '[{"category":"MEM","confidence":0.85,"evidence":["heap growing"],"severity":"major"}]',
          seen,
        ),
      });
      const result = await classifier.classifyWithContext(
        [makeSeries('heap_used', [100, 120, 150, 200])],
        makeContext(),
        makePriorHypotheses(),
      );

      expect(result[0]!.category).toBe('MEM');
      expect(result[0]!.confidence).toBe(0.85);
      expect(result[0]!.method).toBe('llm');
      expect(seen).toHaveLength(1);
      expect(seen[0]!.system).toBeUndefined();
      expect(seen[0]!.user).toContain('heap_used');
    });

    it('should pass prior hypotheses in the prompt', async () => {
      const seen: Array<{ system?: string; user: string }> = [];
      const classifier = new LLMFaultClassifier({
        client: fakeClient(
          '[{"category":"CPU","confidence":0.7,"evidence":["prior aligned"],"severity":"major"}]',
          seen,
        ),
      });
      const result = await classifier.classifyWithContext(
        [makeSeries('cpu_usage', [0.9])],
        makeContext(),
        makePriorHypotheses(),
      );

      expect(result[0]!.category).toBe('CPU');
      expect(seen[0]!.user).toContain('Prior Analysis');
    });

    it('should surface a transport error from the client', async () => {
      const client: ChatClient = {
        model: 'fake',
        endpoint: 'https://example.invalid',
        complete: () => Promise.reject(new Error('Network error')),
      };
      const classifier = new LLMFaultClassifier({ client });
      await expect(
        classifier.classifyWithContext(
          [makeSeries('heap', [100, 150])],
          makeContext(),
          makePriorHypotheses(),
        ),
      ).rejects.toThrow('Network error');
    });

    it('should surface an HTTP status error from the client', async () => {
      const client: ChatClient = {
        model: 'fake',
        endpoint: 'https://example.invalid',
        complete: () =>
          Promise.reject(
            new ChatCompletionError('the endpoint answered 401', 401, 'Unauthorized', 1),
          ),
      };
      const classifier = new LLMFaultClassifier({ client });
      await expect(
        classifier.classifyWithContext(
          [makeSeries('heap', [100, 150])],
          makeContext(),
          makePriorHypotheses(),
        ),
      ).rejects.toThrow('DeepSeek API error 401');
    });

    it('should fall back to prior on JSON parse error', async () => {
      const classifier = new LLMFaultClassifier({ client: fakeClient('invalid json here') });
      const result = await classifier.classifyWithContext(
        [makeSeries('heap', [100, 150])],
        makeContext(),
        makePriorHypotheses(),
      );
      expect(result.some((h) => h.category === 'MEM')).toBe(true);
    });

    it('should handle LLM response with code fence', async () => {
      const classifier = new LLMFaultClassifier({
        client: fakeClient(
          '```json\n[{"category":"DISK","confidence":0.9,"evidence":["high I/O"],"severity":"critical"}]\n```',
        ),
      });
      const result = await classifier.classifyWithContext(
        [makeSeries('disk', [500, 100])],
        makeContext(),
        [],
      );
      expect(result[0]!.category).toBe('DISK');
      expect(result[0]!.confidence).toBe(0.9);
    });

    it('surfaces a timeout error from the client', async () => {
      const client: ChatClient = {
        model: 'fake',
        endpoint: 'https://example.invalid',
        complete: () =>
          Promise.reject(
            new ChatCompletionError(
              'the endpoint did not answer within 1 ms',
              null,
              'AbortError',
              1,
            ),
          ),
      };
      const classifier = new LLMFaultClassifier({ client });
      await expect(
        classifier.classifyWithContext([makeSeries('x', [1])], makeContext(), []),
      ).rejects.toThrow();
    });

    it('constructs a default client from the API key when none is injected', async () => {
      process.env['DEEPSEEK_API_KEY'] = 'sk-test-key';
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        text: () => Promise.resolve(JSON.stringify({ choices: [{ message: { content: '[]' } }] })),
      });
      vi.stubGlobal('fetch', fetchSpy);
      const classifier = new LLMFaultClassifier();
      await classifier.classifyWithContext([makeSeries('x', [1])], makeContext(), []);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const sent = JSON.parse((fetchSpy.mock.calls[0]![1] as { body: string }).body) as {
        messages: Array<{ role: string; content: string }>;
        response_format?: unknown;
      };
      expect(sent.messages).toHaveLength(1);
      expect(sent.messages[0]!.role).toBe('user');
      expect(sent).not.toHaveProperty('response_format');
      vi.unstubAllGlobals();
    });

    it('clamps a non-numeric confidence from the LLM to a finite value (iteration 428)', async () => {
      // `Number(h['confidence'] ?? 0)` with `??` only rejects null/undefined. A string like "abc"
      // becomes NaN; Math.min/max propagate NaN; the sort comparator `b.confidence - a.confidence`
      // then returns NaN (treated as equal) and a NaN-confidence hypothesis can rank first and be
      // reported downstream. The sibling llm-advisor uses `|| 0.5` precisely because NaN is falsy.
      const classifier = new LLMFaultClassifier({
        client: fakeClient(
          '[{"category":"CPU","confidence":"abc","evidence":["x"],"severity":"major"}]',
        ),
      });
      const result = await classifier.classifyWithContext(
        [makeSeries('cpu', [0.9])],
        makeContext(),
        [],
      );

      expect(result).toHaveLength(1);
      expect(Number.isFinite(result[0]!.confidence)).toBe(true);
      expect(result[0]!.confidence).toBeGreaterThanOrEqual(0);
      expect(result[0]!.confidence).toBeLessThanOrEqual(1);
    });
  });
});
