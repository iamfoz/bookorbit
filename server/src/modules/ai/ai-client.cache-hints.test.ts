import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { AiApiType } from '@bookorbit/types';

import type { NewAiUsageRow } from '../../db/schema';
import { AI_ADAPTERS } from './adapters';
import type { AiBudgetService } from './ai-budget.service';
import { AiClient } from './ai-client.service';
import { AiError, type AiRequest, type AiUsage } from './ai-client.types';
import type { AiConnectionService, ResolvedAiConnection } from './ai-connection.service';
import { AiEventsService } from './ai-events.service';
import { AiJobsBridge } from './ai-jobs-bridge.service';
import type { AiLedgerRepository } from './ai-ledger.repository';
import { AiLimiterService } from './ai-limiter';
import { AiHttpService } from './ai-network';
import { defaultFeatureSettings, emptySlot, type AiSettingsService, type AiSettingsSnapshot } from './ai-settings.service';
import { createInMemoryAiQuota } from './testing/in-memory-ai-quota';

type Body = Record<string, any>;
interface Call {
  body: Body;
  res: ServerResponse;
  number: number;
}

const TEXT = 'Elizabeth Bennet and Mr Darcy.';
/** Longer than any minimum a provider caches from: about 1,700 tokens at three bytes a token. */
const SYSTEM = `Find the names in the chapter. ${'Keep to the people the chapter names. '.repeat(130)}`;
const CHAPTER = `<chapter>${'It is a truth universally acknowledged. '.repeat(130)}</chapter>`;
const MARKER = { type: 'ephemeral' };

const frame = (data: unknown, event?: string) =>
  `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

/** One reply per API type that read 400 tokens from the cache and wrote 300, as a stream and whole. */
interface Wire {
  apiType: AiApiType;
  stream: string[];
  whole: unknown;
}

const chatUsage = { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 400, cache_write_tokens: 300 } };
const chat: Wire = {
  apiType: 'openai-chat',
  stream: [
    frame({ model: 'm', choices: [{ delta: { content: TEXT } }] }),
    frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    frame({ choices: [], usage: chatUsage }),
    frame('[DONE]'),
  ],
  whole: { model: 'm', choices: [{ message: { content: TEXT }, finish_reason: 'stop' }], usage: chatUsage },
};

const responsesBody = {
  model: 'm',
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: TEXT }] }],
  usage: { input_tokens: 1000, output_tokens: 20, input_tokens_details: { cached_tokens: 400, cache_write_tokens: 300 } },
};
const responses: Wire = {
  apiType: 'openai-responses',
  stream: [
    frame({ type: 'response.created', response: { model: 'm', status: 'in_progress' } }, 'response.created'),
    frame({ type: 'response.output_text.delta', delta: TEXT }, 'response.output_text.delta'),
    frame({ type: 'response.completed', response: responsesBody }, 'response.completed'),
  ],
  whole: responsesBody,
};

const messagesUsage = { input_tokens: 300, cache_read_input_tokens: 400, cache_creation_input_tokens: 300 };
const messagesStart = frame({ type: 'message_start', message: { model: 'm', usage: { ...messagesUsage, output_tokens: 1 } } }, 'message_start');
const messages: Wire = {
  apiType: 'anthropic-messages',
  stream: [
    messagesStart,
    frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: TEXT } }, 'content_block_delta'),
    frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } }, 'message_delta'),
    frame({ type: 'message_stop' }, 'message_stop'),
  ],
  whole: { model: 'm', content: [{ type: 'text', text: TEXT }], stop_reason: 'end_turn', usage: { ...messagesUsage, output_tokens: 20 } },
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const answer = (wire: Wire) => (call: Call) => {
  if (call.body.stream !== true) return sendJson(call.res, 200, wire.whole);
  call.res.writeHead(200, { 'content-type': 'text/event-stream' });
  call.res.end(wire.stream.join(''));
};

const markers = (body: Body) => JSON.stringify(body).split('"cache_control"').length - 1;

describe('AiClient, prompt cache hints', () => {
  let server: Server;
  let base: string;
  let calls: Call[];
  let handler: (call: Call) => void;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader('connection', 'close');
      let text = '';
      req.on('data', (part: Buffer) => (text += part.toString('utf8')));
      req.on('end', () => {
        const call = { body: JSON.parse(text || '{}') as Body, res, number: calls.length + 1 };
        calls.push(call);
        handler(call);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    calls = [];
  });

  afterEach(() => {
    server.closeAllConnections();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function setup(wire: Wire, overrides: Partial<ResolvedAiConnection> = {}) {
    const conn = {
      id: 1,
      name: 'Provider',
      apiType: wire.apiType,
      baseUrl: `${base}/v1`,
      key: 'sk-cache-hints-key-0000a1',
      headers: [],
      networkProfile: null,
      timeoutMs: 5_000,
      maxParallel: 8,
      requestsPerMinute: null,
      jsonSupport: 'schema',
      ...overrides,
    } as ResolvedAiConnection & { id: number };
    const slot = { ...emptySlot(), connectionId: conn.id, model: 'model-x', prices: { input: 1, output: 4 }, maxOutputTokens: null };
    const snapshot: AiSettingsSnapshot = {
      slots: { fast: slot, careful: { ...slot }, vision: { ...slot } },
      slotHealth: {},
      features: {
        'story-guides': { ...defaultFeatureSettings('story-guides'), enabled: true },
        'vision-scan': { ...defaultFeatureSettings('vision-scan'), enabled: true },
        'reading-help': { ...defaultFeatureSettings('reading-help'), enabled: true },
      },
      budget: { monthlyBudget: null, buildsPerMonth: null },
      privacy: {},
    };
    const settings = {
      snapshot: vi.fn(() => Promise.resolve(structuredClone(snapshot))),
      slots: vi.fn(() => Promise.resolve(structuredClone(snapshot.slots))),
      setSlotHealth: vi.fn(() => Promise.resolve()),
    };
    const connections = {
      resolve: vi.fn(() => Promise.resolve(conn)),
      markFailing: vi.fn(() => Promise.resolve()),
      markHealthy: vi.fn(() => Promise.resolve()),
    };
    const rows: NewAiUsageRow[] = [];
    const ledger = { insert: vi.fn((row: NewAiUsageRow) => Promise.resolve(void rows.push(row))) };
    const budget = { checkRequest: vi.fn(() => Promise.resolve()) };
    const events = new AiEventsService();
    const { quota } = createInMemoryAiQuota(events);
    const client = new AiClient(
      connections as unknown as AiConnectionService,
      settings as unknown as AiSettingsService,
      budget as unknown as AiBudgetService,
      ledger as unknown as AiLedgerRepository,
      new AiLimiterService(),
      new AiHttpService(),
      new AiJobsBridge(),
      events,
      quota,
    );
    client.retryDelaysMs = [1, 1, 1, 1];
    return { client, rows, outcomes: () => rows.map((row) => row.outcome) };
  }

  const request = (overrides: Partial<AiRequest> = {}): AiRequest => ({
    feature: 'story-guides',
    slot: 'fast',
    system: SYSTEM,
    user: `${CHAPTER}\n\nCharacters: Elizabeth`,
    maxOutputTokens: 800,
    jobId: 'job-7f3a',
    ...overrides,
  });

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected the request to fail');
      },
      (err: unknown) => err as AiError,
    );

  describe('the cache breakpoint on Anthropic Messages', () => {
    it('marks the end of a declared system prefix, and sends the request as it always was without a declaration', async () => {
      handler = answer(messages);
      const t = setup(messages);
      await t.client.complete(request({ cache: { prefix: 'system' } }));
      await t.client.complete(request());

      expect(calls[0].body.system).toEqual([{ type: 'text', text: SYSTEM, cache_control: MARKER }]);
      expect(calls[0].body.messages[0].content).toBe(request().user);
      expect(markers(calls[0].body)).toBe(1);
      expect(calls[1].body.system).toBe(SYSTEM);
      expect(markers(calls[1].body)).toBe(0);
    });

    it('cuts the user text where a declared prefix ends and marks the part before the cut', async () => {
      handler = answer(messages);
      const t = setup(messages);
      await t.client.complete(request({ cache: { prefix: CHAPTER.length } }));

      const { body } = calls[0];
      expect(body.system).toBe(SYSTEM);
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: CHAPTER, cache_control: MARKER },
        { type: 'text', text: '\n\nCharacters: Elizabeth' },
      ]);
      expect(body.messages[0].content.map((block: Body) => block.text).join('')).toBe(request().user);
    });

    it('sends no marker for a prefix shorter than the model caches', async () => {
      handler = answer(messages);
      const t = setup(messages);
      await t.client.complete(request({ system: 'Find the names.', cache: { prefix: 'system' } }));
      await t.client.complete(request({ system: 'Find the names.', cache: { prefix: 40 } }));

      expect(calls.map((call) => markers(call.body))).toEqual([0, 0]);
      expect(calls[1].body.messages[0].content).toBe(request().user);
    });

    it('sends other API types no marker, whatever is declared', async () => {
      for (const wire of [chat, responses]) {
        handler = answer(wire);
        await setup(wire).client.complete(request({ cache: { prefix: CHAPTER.length } }));
      }
      expect(calls.map((call) => markers(call.body))).toEqual([0, 0]);
    });

    it('leaves the marker out after a server refuses it by name, and remembers that for the connection and model', async () => {
      handler = (call) =>
        markers(call.body) > 0
          ? sendJson(call.res, 400, {
              type: 'error',
              error: { type: 'invalid_request_error', message: 'system.0.cache_control: Extra inputs are not permitted' },
            })
          : answer(messages)(call);
      const t = setup(messages);
      const first = await t.client.complete(request({ cache: { prefix: 'system' } }));
      await t.client.complete(request({ cache: { prefix: 'system' } }));

      expect(first.text).toBe(TEXT);
      expect(calls.map((call) => markers(call.body))).toEqual([1, 0, 0]);
      expect(calls[1].body.system).toBe(SYSTEM);
      expect(t.outcomes()).toEqual(['error:bad-request', 'ok', 'ok']);
    });

    it('asks again without the marker when a refusal names nothing, and keeps it out once that is answered', async () => {
      handler = (call) => (markers(call.body) > 0 ? sendJson(call.res, 400, { error: { message: 'Bad request' } }) : answer(messages)(call));
      const t = setup(messages);
      const first = await t.client.complete(request({ cache: { prefix: 'system' } }));
      await t.client.complete(request({ cache: { prefix: 'system' } }));

      expect(first.text).toBe(TEXT);
      expect(calls.map((call) => markers(call.body))).toEqual([1, 0, 0]);
      expect(t.outcomes()).toEqual(['error:bad-request', 'ok', 'ok']);
    });

    it('does not blame the marker for a request refused without it as well', async () => {
      handler = (call) => (call.number <= 2 ? sendJson(call.res, 400, { error: { message: 'Bad request' } }) : answer(messages)(call));
      const t = setup(messages);
      const error = await failure(t.client.complete(request({ cache: { prefix: 'system' } })));
      await t.client.complete(request({ cache: { prefix: 'system' } }));

      expect(error.code).toBe('bad-request');
      expect(calls.map((call) => markers(call.body))).toEqual([1, 0, 1]);
    });

    it("does not put a refusal down to the marker where the provider's own API documents it", async () => {
      vi.spyOn(AI_ADAPTERS['anthropic-messages'], 'cacheHintsKnown').mockReturnValue(true);
      handler = (call) => sendJson(call.res, 400, { error: { message: 'Bad request' } });
      const t = setup(messages);
      const error = await failure(t.client.complete(request({ cache: { prefix: 'system' } })));

      expect(error.code).toBe('bad-request');
      expect(calls).toHaveLength(1);
    });
  });

  describe('the cache key on the OpenAI API types', () => {
    const documented = (wire: Wire) => vi.spyOn(AI_ADAPTERS[wire.apiType], 'cacheHintsKnown').mockReturnValue(true);

    it.each([chat, responses])('names a declared prefix by a hash of the job and the key, on $apiType', async (wire) => {
      documented(wire);
      handler = answer(wire);
      const t = setup(wire);
      await t.client.complete(request({ cache: { key: 'profiles' } }));
      await t.client.complete(request({ cache: { key: 'profiles' }, user: 'Another chapter.' }));
      await t.client.complete(request({ cache: { key: 'summaries' } }));
      await t.client.complete(request({ cache: { key: 'profiles' }, jobId: 'job-other' }));

      const keys = calls.map((call) => call.body.prompt_cache_key as string);
      expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
      expect(keys[1]).toBe(keys[0]);
      expect(new Set(keys).size).toBe(3);
      expect(JSON.stringify(keys)).not.toMatch(/job-7f3a|profiles/);
    });

    it('names a step by its system prompt when the hint has no key', async () => {
      documented(chat);
      handler = answer(chat);
      const t = setup(chat);
      await t.client.complete(request({ cache: { prefix: 'system' } }));
      await t.client.complete(request({ cache: { prefix: 'system' }, user: 'Another chapter.' }));
      await t.client.complete(request({ cache: { prefix: 'system' }, system: `${SYSTEM} And the places.` }));

      const keys = calls.map((call) => call.body.prompt_cache_key as string);
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
    });

    it.each([chat, responses])('sends $apiType no key on a server that does not document one, declared or not', async (wire) => {
      handler = answer(wire);
      const t = setup(wire);
      await t.client.complete(request());
      await t.client.complete(request({ cache: { prefix: 'system', key: 'profiles' } }));
      await t.client.complete(request({ cache: { prefix: 'system', key: 'profiles' } }));

      expect(calls.map((call) => 'prompt_cache_key' in call.body)).toEqual([false, false, false]);
      expect(t.outcomes()).toEqual(['ok', 'ok', 'ok']);
    });

    it('sends Anthropic Messages no key', async () => {
      handler = answer(messages);
      await setup(messages).client.complete(request({ cache: { key: 'profiles' } }));

      expect('prompt_cache_key' in calls[0].body).toBe(false);
    });

    it("names a build's requests unasked where the provider documents the key, and never a request outside a build", async () => {
      vi.spyOn(AI_ADAPTERS['openai-chat'], 'cacheHintsKnown').mockReturnValue(true);
      handler = answer(chat);
      const t = setup(chat);
      await t.client.complete(request());
      await t.client.complete(request({ jobId: undefined }));

      expect(calls[0].body.prompt_cache_key).toMatch(/^[0-9a-f]{32}$/);
      expect('prompt_cache_key' in calls[1].body).toBe(false);
    });

    it('leaves the key out after a server refuses it, named in a field, bare or in a path', async () => {
      documented(chat);
      const refusals: unknown[] = [
        { error: { message: 'Unknown parameter', code: 'unknown_parameter', param: 'prompt_cache_key' } },
        { error: { message: 'Unrecognized request argument supplied: prompt_cache_key', type: 'invalid_request_error' } },
        { detail: [{ type: 'extra_forbidden', loc: ['body', 'prompt_cache_key'], msg: 'Extra inputs are not permitted' }] },
      ];
      for (const refusal of refusals) {
        calls = [];
        handler = (call) => ('prompt_cache_key' in call.body ? sendJson(call.res, 400, refusal) : answer(chat)(call));
        const t = setup(chat);
        await t.client.complete(request({ cache: { key: 'profiles' } }));
        await t.client.complete(request({ cache: { key: 'profiles' } }));

        expect(calls.map((call) => 'prompt_cache_key' in call.body)).toEqual([true, false, false]);
        expect(t.outcomes()).toEqual(['error:bad-request', 'ok', 'ok']);
      }
    });
  });

  it('keeps a refused hint out of an answer streamed to a reader as well', async () => {
    vi.spyOn(AI_ADAPTERS['openai-chat'], 'cacheHintsKnown').mockReturnValue(true);
    const refusal = { error: { message: 'Unknown parameter', code: 'unknown_parameter', param: 'prompt_cache_key' } };
    handler = (call) => ('prompt_cache_key' in call.body ? sendJson(call.res, 400, refusal) : answer(chat)(call));
    const t = setup(chat);
    const read = async () => {
      let text = '';
      for await (const event of t.client.stream(request({ jobId: undefined, cache: { key: 'ask' } }))) if ('delta' in event) text += event.delta;
      return text;
    };

    expect(await read()).toBe(TEXT);
    expect(await read()).toBe(TEXT);
    expect(calls.map((call) => 'prompt_cache_key' in call.body)).toEqual([true, false, false]);
  });

  describe('cache reads and writes in the usage', () => {
    describe.each([chat, responses, messages])('$apiType', (wire) => {
      it.each([
        ['streamed', 'job-1'],
        ['unstreamed', undefined],
      ])('reports tokens read from the cache and written to it, %s', async (_, jobId) => {
        handler = answer(wire);
        const t = setup(wire);
        const result = await t.client.complete(request({ jobId }));

        expect(calls[0].body.stream === true).toBe(jobId !== undefined);
        const usage: AiUsage = result.usage;
        expect(usage).toMatchObject({ input: 1000, output: 20, cached: 400, cacheWrite: 300 });
        expect(t.rows[0]).toMatchObject({ inputTokens: 1000, cachedTokens: 400, cacheWriteTokens: 300, outcome: 'ok' });
      });
    });

    it('adds up the cache writes of every attempt, and leaves the field out where none is reported', async () => {
      handler = (call) =>
        call.number === 1
          ? sendJson(call.res, 200, { ...(chat.whole as Body), choices: [{ message: { content: '' }, finish_reason: 'length' }] })
          : sendJson(call.res, 200, chat.whole);
      const t = setup(chat);
      const twice = await t.client.complete(request({ jobId: undefined }));
      expect(twice.usage).toMatchObject({ cached: 800, cacheWrite: 600 });

      handler = (call) => sendJson(call.res, 200, { ...(chat.whole as Body), usage: { prompt_tokens: 10, completion_tokens: 2 } });
      const none = await setup(chat).client.complete(request({ jobId: undefined }));
      expect(none.usage).toEqual({ input: 10, output: 2, cost: expect.any(Number) });
    });

    it('records the step a request was made for and the cache writes in the ledger, and neither where there is none', async () => {
      handler = answer(chat);
      const t = setup(chat);
      await t.client.complete(request({ step: 'names' }));
      handler = (call) => sendJson(call.res, 200, { ...(chat.whole as Body), usage: { prompt_tokens: 10, completion_tokens: 2 } });
      await t.client.complete(request({ jobId: undefined }));

      expect(t.rows[0]).toMatchObject({ jobId: 'job-7f3a', step: 'names', cacheWriteTokens: 300 });
      expect(t.rows[1]).toMatchObject({ step: null, cacheWriteTokens: null });
    });
  });

  describe('requests that share a declared prefix', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
    const shared = (user: string) => request({ user: `${CHAPTER}\n\n${user}`, cache: { prefix: CHAPTER.length } });

    it('sends the first alone until its reply starts, then the rest together', async () => {
      handler = (call) => {
        if (call.number > 1) return answer(messages)(call);
        call.res.writeHead(200, { 'content-type': 'text/event-stream' });
        call.res.flushHeaders();
      };
      const t = setup(messages);
      const all = Promise.all(['one', 'two', 'three', 'four'].map((user) => t.client.complete(shared(user))));
      await settle();
      expect(calls).toHaveLength(1);

      calls[0].res.write(messagesStart);
      await vi.waitFor(() => expect(calls).toHaveLength(4));
      calls[0].res.end(messages.stream.slice(1).join(''));
      expect((await all).map((result) => result.text)).toEqual([TEXT, TEXT, TEXT, TEXT]);

      // Warm now, so later requests on the prefix go side by side.
      handler = () => undefined;
      const later = Promise.all(['five', 'six'].map((user) => t.client.complete(shared(user))));
      await vi.waitFor(() => expect(calls).toHaveLength(6));
      for (const call of calls.slice(4)) answer(messages)(call);
      await later;
    });

    it('waits for the whole reply of a first request that is not streamed', async () => {
      handler = (call) => (call.number > 1 ? answer(chat)(call) : undefined);
      const t = setup(chat);
      const all = Promise.all(['one', 'two', 'three'].map((user) => t.client.complete({ ...shared(user), jobId: undefined })));
      await settle();
      expect(calls).toHaveLength(1);

      sendJson(calls[0].res, 200, chat.whole);
      await all;
      expect(calls).toHaveLength(3);
    });

    it('stops waiting on a first request that is slow to answer', async () => {
      handler = () => undefined;
      const t = setup(chat);
      t.client.cacheLeadMs = 150;
      const all = Promise.all(['one', 'two', 'three'].map((user) => t.client.complete({ ...shared(user), jobId: undefined })));
      await settle();
      expect(calls).toHaveLength(1);

      await vi.waitFor(() => expect(calls).toHaveLength(3));
      for (const call of calls) answer(chat)(call);
      await all;
    });

    it('holds nothing back when no prefix is declared, the prefix is short, or the prefixes differ', async () => {
      handler = () => undefined;
      const t = setup(messages);
      const sent = [
        t.client.complete(request({ user: 'one' })),
        t.client.complete(request({ user: 'two' })),
        t.client.complete(request({ system: 'Short.', user: 'three', cache: { prefix: 'system' } })),
        t.client.complete(request({ system: 'Short.', user: 'four', cache: { prefix: 'system' } })),
        t.client.complete(request({ system: `${SYSTEM} a`, cache: { prefix: 'system' } })),
        t.client.complete(request({ system: `${SYSTEM} b`, cache: { prefix: 'system' } })),
      ];
      await vi.waitFor(() => expect(calls).toHaveLength(6));
      for (const call of calls) answer(messages)(call);
      await Promise.all(sent);
    });

    it('lets the rest go when the first fails, and makes the next to come the first again', async () => {
      handler = (call) => (call.number === 1 ? undefined : answer(messages)(call));
      const t = setup(messages);
      const first = failure(t.client.complete(shared('one')));
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      const rest = Promise.all(['two', 'three'].map((user) => t.client.complete(shared(user))));
      await settle();
      expect(calls).toHaveLength(1);

      sendJson(calls[0].res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      expect((await first).code).toBe('provider-auth');
      await rest;
      expect(calls).toHaveLength(3);

      handler = (call) => (call.number === 4 ? undefined : answer(messages)(call));
      const later = Promise.all(['four', 'five'].map((user) => t.client.complete(shared(user))));
      await settle();
      expect(calls).toHaveLength(4);
      answer(messages)(calls[3]);
      await later;
      expect(calls).toHaveLength(5);
    });

    it('ends a waiting request at once when it is cancelled', async () => {
      handler = (call) => (call.number === 1 ? undefined : answer(messages)(call));
      const t = setup(messages);
      const first = t.client.complete(shared('one'));
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      const controller = new AbortController();
      const waiting = failure(t.client.complete({ ...shared('two'), signal: controller.signal }));
      await settle();
      controller.abort();

      expect((await waiting).code).toBe('cancelled');
      expect(calls).toHaveLength(1);
      answer(messages)(calls[0]);
      await first;
    });
  });
});
