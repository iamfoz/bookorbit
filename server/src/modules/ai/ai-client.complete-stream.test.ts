import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { AiApiType } from '@bookorbit/types';

import type { NewAiUsageRow } from '../../db/schema';
import type { AiBudgetService } from './ai-budget.service';
import { AiClient } from './ai-client.service';
import { AiError, type AiRequest } from './ai-client.types';
import type { AiConnectionService, ResolvedAiConnection } from './ai-connection.service';
import { AiEventsService } from './ai-events.service';
import { AiJobsBridge } from './ai-jobs-bridge.service';
import type { AiLedgerRepository } from './ai-ledger.repository';
import { AiLimiterService } from './ai-limiter';
import { AiHttpService } from './ai-network';
import { defaultFeatureSettings, emptySlot, type AiSettingsService, type AiSettingsSnapshot } from './ai-settings.service';
import { createInMemoryAiQuota } from './testing/in-memory-ai-quota';

const SCHEMA = {
  type: 'object',
  properties: { names: { type: 'array', items: { type: 'string' } } },
  required: ['names'],
  additionalProperties: false,
};
const JSON_TEXT = '{"names":["Elizabeth Bennet","Mr Darcy"]}';
const PIECES = ['{"names":["Elizabeth ', 'Bennet","Mr ', 'Darcy"]}'];

type Body = Record<string, unknown>;
type Finish = 'stop' | 'length' | 'refused';
interface Call {
  body: Body;
  res: ServerResponse;
  number: number;
}

const frame = (data: unknown, event?: string) =>
  `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

/** One reply in each API type's two shapes: the events of a stream, and the body of a whole answer. */
interface Wire {
  apiType: AiApiType;
  model: string;
  stream(finish?: Finish, pieces?: string[]): string[];
  whole(finish?: Finish): unknown;
  maxTokens(body: Body): unknown;
  carriesSchemaAndEffort(body: Body): void;
}

const chat: Wire = {
  apiType: 'openai-chat',
  model: 'gpt-6-luna-2026',
  stream: (finish = 'stop', pieces = PIECES) => [
    ...(finish === 'refused'
      ? [frame({ model: 'gpt-6-luna-2026', choices: [{ delta: { refusal: 'I cannot help with that.' } }] })]
      : pieces.map((content) => frame({ model: 'gpt-6-luna-2026', choices: [{ delta: { content } }] }))),
    frame({ choices: [{ delta: {}, finish_reason: finish === 'length' ? 'length' : 'stop' }] }),
    frame({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } } }),
    frame('[DONE]'),
  ],
  whole: (finish = 'stop') => ({
    model: 'gpt-6-luna-2026',
    choices: [
      {
        message: finish === 'refused' ? { content: null, refusal: 'I cannot help with that.' } : { content: JSON_TEXT },
        finish_reason: finish === 'length' ? 'length' : 'stop',
      },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } },
  }),
  maxTokens: (body) => body.max_tokens,
  carriesSchemaAndEffort: (body) => {
    expect(body).toMatchObject({ response_format: { type: 'json_schema', json_schema: { schema: SCHEMA } }, reasoning_effort: 'low' });
    expect(body.stream_options).toEqual({ include_usage: true });
  },
};

const responsesUsage = { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 400 } };
const responsesBody = (finish: Finish) => ({
  model: 'gpt-6-sol-2026',
  status: finish === 'length' ? 'incomplete' : 'completed',
  ...(finish === 'length' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
  output: [{ type: 'message', content: [finish === 'refused' ? { type: 'refusal', refusal: 'No.' } : { type: 'output_text', text: JSON_TEXT }] }],
  usage: responsesUsage,
});
const responses: Wire = {
  apiType: 'openai-responses',
  model: 'gpt-6-sol-2026',
  stream: (finish = 'stop', pieces = PIECES) => [
    frame({ type: 'response.created', response: { model: 'gpt-6-sol-2026', status: 'in_progress' } }, 'response.created'),
    ...(finish === 'refused'
      ? [frame({ type: 'response.refusal.delta', delta: 'No.' }, 'response.refusal.delta')]
      : pieces.map((delta) => frame({ type: 'response.output_text.delta', delta }, 'response.output_text.delta'))),
    frame({ type: 'response.output_text.done', text: JSON_TEXT }, 'response.output_text.done'),
    finish === 'length'
      ? frame({ type: 'response.incomplete', response: responsesBody(finish) }, 'response.incomplete')
      : frame({ type: 'response.completed', response: responsesBody(finish) }, 'response.completed'),
  ],
  whole: (finish = 'stop') => responsesBody(finish),
  maxTokens: (body) => body.max_output_tokens,
  carriesSchemaAndEffort: (body) => {
    expect(body).toMatchObject({ text: { format: { type: 'json_schema', schema: SCHEMA } }, reasoning: { effort: 'low' } });
  },
};

const stopReason = (finish: Finish) => (finish === 'length' ? 'max_tokens' : finish === 'refused' ? 'refusal' : 'end_turn');
const messages: Wire = {
  apiType: 'anthropic-messages',
  model: 'claude-test-2026',
  stream: (finish = 'stop', pieces = PIECES) => [
    frame(
      { type: 'message_start', message: { model: 'claude-test-2026', usage: { input_tokens: 600, cache_read_input_tokens: 400, output_tokens: 1 } } },
      'message_start',
    ),
    frame({ type: 'ping' }, 'ping'),
    ...(finish === 'refused'
      ? []
      : pieces.map((text) => frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, 'content_block_delta'))),
    frame({ type: 'message_delta', delta: { stop_reason: stopReason(finish) }, usage: { output_tokens: 200 } }, 'message_delta'),
    frame({ type: 'message_stop' }, 'message_stop'),
  ],
  whole: (finish = 'stop') => ({
    model: 'claude-test-2026',
    content: finish === 'refused' ? [] : [{ type: 'text', text: JSON_TEXT }],
    stop_reason: stopReason(finish),
    usage: { input_tokens: 600, cache_read_input_tokens: 400, output_tokens: 200 },
  }),
  maxTokens: (body) => body.max_tokens,
  carriesSchemaAndEffort: (body) => {
    expect(body).toMatchObject({ output_config: { format: { type: 'json_schema' }, effort: 'low' } });
  },
};

const WIRES = [chat, responses, messages];

function sendStream(res: ServerResponse, frames: string[], type = 'text/event-stream'): void {
  res.writeHead(200, { 'content-type': type });
  res.end(frames.join(''));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Streams to a request that asked for a stream, and answers any other in one piece. */
const answer =
  (wire: Wire, finish: Finish = 'stop') =>
  (call: Call) =>
    call.body.stream === true ? sendStream(call.res, wire.stream(finish)) : sendJson(call.res, 200, wire.whole(finish));

describe('AiClient.complete, streamed for builds', () => {
  let server: Server;
  let base: string;
  let calls: Call[];
  let handler: (call: Call) => void;

  beforeAll(async () => {
    server = createServer((req, res) => {
      // No connection is reused, so one a test left open cannot fail the next test's request.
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

  afterEach(() => server.closeAllConnections());

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function setup(wire: Wire = chat, overrides: Partial<ResolvedAiConnection> = {}) {
    const conn = {
      id: 1,
      name: 'Provider',
      apiType: wire.apiType,
      baseUrl: `${base}/v1`,
      key: 'sk-complete-stream-key-0000a1',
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
    return { client, rows, connections, conn, outcomes: () => rows.map((row) => row.outcome) };
  }

  const request = (overrides: Partial<AiRequest> = {}): AiRequest => ({
    feature: 'story-guides',
    slot: 'fast',
    system: 'Find the names.',
    user: 'It is a truth universally acknowledged...',
    schema: SCHEMA,
    maxOutputTokens: 800,
    effort: 'low',
    jobId: 'job-1',
    ...overrides,
  });

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected the request to fail');
      },
      (err: unknown) => err as AiError,
    );

  describe.each(WIRES)('$apiType', (wire) => {
    it('streams a build request with its schema, effort and output cap, and returns what the unstreamed request returns', async () => {
      handler = answer(wire);
      const streamed = setup(wire);
      const fromStream = await streamed.client.complete(request());
      const whole = setup(wire);
      const fromWhole = await whole.client.complete(request({ jobId: undefined }));

      expect(calls.map((call) => call.body.stream === true)).toEqual([true, false]);
      wire.carriesSchemaAndEffort(calls[0].body);
      expect(wire.maxTokens(calls[0].body)).toBe(800);
      expect(calls[1].body).not.toHaveProperty('stream_options');

      expect(fromStream).toEqual(fromWhole);
      expect(fromStream).toMatchObject({
        text: JSON_TEXT,
        json: { names: ['Elizabeth Bennet', 'Mr Darcy'] },
        finish: 'stop',
        model: wire.model,
        usage: { input: 1000, output: 200, cached: 400 },
      });
      const tokens = (row: NewAiUsageRow) => [row.outcome, row.inputTokens, row.outputTokens, row.cachedTokens, row.costMicros];
      expect(tokens(streamed.rows[0])).toEqual(tokens(whole.rows[0]));
      expect(tokens(streamed.rows[0])).toEqual(['ok', 1000, 200, 400, 1800]);
    });

    it('sees a reply cut at the output cap, and asks again with twice the allowance', async () => {
      handler = (call) => answer(wire, call.number === 1 ? 'length' : 'stop')(call);
      const t = setup(wire);
      const result = await t.client.complete(request());
      expect(result.finish).toBe('stop');
      expect(calls.map((call) => wire.maxTokens(call.body))).toEqual([800, 1600]);
      expect(t.outcomes()).toEqual(['length', 'ok']);
      expect(t.rows[0]).toMatchObject({ inputTokens: 1000, outputTokens: 200 });
    });

    it('reports a refusal with no text, as the unstreamed request does', async () => {
      handler = answer(wire, 'refused');
      const streamed = setup(wire);
      const fromStream = await streamed.client.complete(request());
      const fromWhole = await setup(wire).client.complete(request({ jobId: undefined }));
      expect(fromStream).toMatchObject({ text: '', finish: 'refused' });
      expect(fromStream).toEqual(fromWhole);
      expect(streamed.outcomes()).toEqual(['refused']);
    });

    it('asks again for a stream that ends before its finish, and never returns the part that came', async () => {
      handler = (call) => {
        if (call.number > 1) return answer(wire)(call);
        sendStream(call.res, wire.stream().slice(0, 3));
      };
      const t = setup(wire);
      const result = await t.client.complete(request());
      expect(result.text).toBe(JSON_TEXT);
      expect(calls).toHaveLength(2);
      expect(calls[1].body.stream).toBe(true);
      expect(t.outcomes()).toEqual(['error:provider-down', 'ok']);
    });
  });

  it('lets a reply go on arriving for longer than the timeout, as long as it keeps arriving', async () => {
    const pieces = Array.from({ length: 12 }, (_, index) => (index === 0 ? '{"names":["a' : index === 11 ? '"]}' : 'a'));
    handler = ({ res }) => {
      const frames = chat.stream('stop', pieces);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const timer = setInterval(() => {
        res.write(frames.shift());
        if (frames.length === 0) {
          clearInterval(timer);
          res.end();
        }
      }, 80);
    };
    const t = setup(chat, { timeoutMs: 400 });
    const started = Date.now();
    const result = await t.client.complete(request());
    expect(Date.now() - started).toBeGreaterThan(800);
    expect(result.json).toEqual({ names: ['aaaaaaaaaaa'] });
    expect(calls).toHaveLength(1);
    expect(t.outcomes()).toEqual(['ok']);
  });

  it('times out a stream that goes quiet for the timeout, and asks again', async () => {
    handler = (call) => {
      if (call.number > 1) return answer(chat)(call);
      call.res.writeHead(200, { 'content-type': 'text/event-stream' });
      call.res.write(chat.stream()[0]);
    };
    const t = setup(chat, { timeoutMs: 250 });
    const result = await t.client.complete(request());
    expect(result.text).toBe(JSON_TEXT);
    expect(t.outcomes()).toEqual(['timeout', 'ok']);
  });

  it('asks again when the connection is reset mid-answer or an event cannot be read', async () => {
    handler = (call) => {
      if (call.number === 1) {
        call.res.writeHead(200, { 'content-type': 'text/event-stream' });
        call.res.write(chat.stream()[0]);
        setTimeout(() => call.res.destroy(), 30);
      } else if (call.number === 2) {
        sendStream(call.res, [chat.stream()[0], 'data: {"choices":[{"delta":{"content":"Benn\n\n', ...chat.stream().slice(1)]);
      } else {
        answer(chat)(call);
      }
    };
    const t = setup();
    const result = await t.client.complete(request());
    expect(result.text).toBe(JSON_TEXT);
    expect(t.outcomes()).toEqual(['error:provider-down', 'error:provider-down', 'ok']);
    expect(calls.map((call) => call.body.stream)).toEqual([true, true, true]);
  });

  it('gives up as a provider that is down when every stream is cut short', async () => {
    handler = ({ res }) => sendStream(res, chat.stream().slice(0, 2));
    const t = setup();
    const error = await failure(t.client.complete(request()));
    expect(error).toMatchObject({ code: 'provider-down', details: { failure: 'provider-error' } });
    expect(calls).toHaveLength(5);
  });

  it.each([
    ['streaming', { error: { message: 'Streaming is not supported with structured outputs', type: 'invalid_request_error' } }],
    ['the usage option', { error: { message: 'Extra inputs are not permitted', type: 'invalid_request_error', param: 'stream_options' } }],
    ['the stream parameter', { error: { message: "Unsupported parameter: 'stream'" } }],
  ])('falls back to an unstreamed request when the provider refuses %s, and keeps the connection unstreamed', async (_name, refusal) => {
    handler = (call) => (call.body.stream === true ? sendJson(call.res, 400, refusal) : sendJson(call.res, 200, chat.whole()));
    const t = setup();
    const first = await t.client.complete(request());
    expect(first.json).toEqual({ names: ['Elizabeth Bennet', 'Mr Darcy'] });
    expect(calls.map((call) => call.body.stream)).toEqual([true, false]);
    expect(calls[1].body).not.toHaveProperty('stream_options');
    expect(calls[1].body).toMatchObject({ response_format: { type: 'json_schema' } });

    await t.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, false]);
    expect(t.outcomes()).toEqual(['error:bad-request', 'ok', 'ok']);
  });

  it('does not take an unrelated refusal for one of streaming', async () => {
    handler = (call) =>
      call.number === 1 ? sendJson(call.res, 400, { error: { message: 'The upstream model rejected the messages' } }) : answer(chat)(call);
    const t = setup();
    const error = await failure(t.client.complete(request()));
    expect(error.code).toBe('bad-request');
    expect(calls).toHaveLength(1);
    await t.client.complete(request());
    expect(calls[1].body.stream).toBe(true);
  });

  it('takes a plain JSON answer to a streamed request as the whole answer, and stops asking that connection to stream', async () => {
    handler = ({ res }) => sendJson(res, 200, chat.whole());
    const t = setup();
    const result = await t.client.complete(request());
    expect(result).toMatchObject({ text: JSON_TEXT, finish: 'stop', usage: { input: 1000, output: 200 } });
    expect(calls).toHaveLength(1);
    await t.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false]);
    expect(t.outcomes()).toEqual(['ok', 'ok']);
  });

  it('reads a stream a gateway sent in one piece under another content type', async () => {
    handler = ({ res }) => sendStream(res, [': keep-alive\n\n', ...messages.stream()], 'text/plain');
    const t = setup(messages);
    const result = await t.client.complete(request());
    expect(result).toMatchObject({ text: JSON_TEXT, usage: { input: 1000, output: 200, cached: 400 } });
    expect(calls).toHaveLength(1);
  });

  it('sends the next try unstreamed when the stream held nothing it could read', async () => {
    handler = (call) => (call.body.stream === true ? sendStream(call.res, ['data: hello\n\n']) : sendJson(call.res, 200, chat.whole()));
    const t = setup();
    const result = await t.client.complete(request());
    expect(result.text).toBe(JSON_TEXT);
    expect(calls.map((call) => call.body.stream)).toEqual([true, false]);
    expect(t.outcomes()).toEqual(['error:provider-down', 'ok']);
  });

  it('retries an overloaded error sent inside the stream, like a 529', async () => {
    handler = (call) =>
      call.number === 1
        ? sendStream(call.res, [
            ...messages.stream().slice(0, 3),
            frame({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 'error'),
          ])
        : answer(messages)(call);
    const t = setup(messages);
    const result = await t.client.complete(request());
    expect(result.text).toBe(JSON_TEXT);
    expect(t.outcomes()).toEqual(['error:provider-down', 'ok']);
    expect(t.rows[0]).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });

  it('slows down for a rate limit sent inside the stream, like a 429', async () => {
    handler = (call) =>
      call.number === 1
        ? sendStream(call.res, [frame({ type: 'error', error: { type: 'rate_limit_error', message: 'Too many requests' } }, 'error')])
        : answer(messages)(call);
    const t = setup(messages);
    await t.client.complete(request());
    expect(t.outcomes()).toEqual(['rate-limited', 'ok']);
  });

  it('stops for the admin on a rejected key or used-up credit sent inside the stream', async () => {
    handler = ({ res }) =>
      sendStream(res, [frame({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'error')]);
    const auth = setup(messages);
    expect(await failure(auth.client.complete(request()))).toMatchObject({ code: 'provider-auth', details: { failure: 'key-rejected' } });
    expect(auth.connections.markFailing).toHaveBeenCalledWith(1, 'key-rejected', expect.any(String));
    expect(calls).toHaveLength(1);

    handler = ({ res }) => sendStream(res, [frame({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } })]);
    const credit = setup(chat);
    expect(await failure(credit.client.complete(request()))).toMatchObject({ code: 'provider-auth', details: { failure: 'out-of-credit' } });
  });

  it('maps a failed response and a reply that ended in error to a provider that is down for now', async () => {
    handler = (call) =>
      call.number === 1
        ? sendStream(call.res, [
            frame({ type: 'response.failed', response: { error: { code: 'server_error', message: 'The model failed' } } }, 'response.failed'),
          ])
        : answer(responses)(call);
    const failed = setup(responses);
    await failed.client.complete(request());
    expect(failed.outcomes()).toEqual(['error:provider-down', 'ok']);

    calls = [];
    handler = (call) =>
      call.number === 1
        ? sendStream(call.res, [chat.stream()[0], frame({ choices: [{ delta: {}, finish_reason: 'error' }] }), frame('[DONE]')])
        : answer(chat)(call);
    const ended = setup(chat);
    const result = await ended.client.complete(request());
    expect(result.text).toBe(JSON_TEXT);
    expect(ended.outcomes()).toEqual(['error:provider-down', 'ok']);
  });

  it('stops reading and records a cancelled attempt when the job is cancelled mid-answer', async () => {
    let closed = false;
    handler = ({ res }) => {
      res.on('close', () => (closed = true));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(chat.stream()[0]);
    };
    const t = setup();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    const error = await failure(t.client.complete(request({ signal: controller.signal })));
    expect(error.code).toBe('cancelled');
    expect(t.outcomes()).toEqual(['error:cancelled']);
    expect(calls).toHaveLength(1);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it('reads usage wherever the stream carries it, and estimates it when the stream carries none', async () => {
    const text = chat.stream().slice(0, 1);
    const finished = { choices: [{ delta: {}, finish_reason: 'stop' }] };
    handler = ({ res }) =>
      sendStream(res, [
        ...chat.stream().slice(0, 3),
        frame({ ...finished, usage: { prompt_tokens: 1000, completion_tokens: 200 } }),
        frame({ ...finished, usage: { prompt_tokens: 1000, completion_tokens: 200 } }),
        frame('[DONE]'),
      ]);
    const repeated = setup();
    expect(await repeated.client.complete(request())).toMatchObject({ text: JSON_TEXT, usage: { input: 1000, output: 200 } });

    handler = ({ res }) => sendStream(res, [...text, ...chat.stream().slice(1, 3), frame(finished)]);
    const none = setup();
    const result = await none.client.complete(request());
    expect(result.text).toBe(JSON_TEXT);
    expect(none.rows[0].outcome).toBe('ok');
    expect(none.rows[0].inputTokens).toBeGreaterThan(0);
    expect(none.rows[0].outputTokens).toBe(Math.ceil(JSON_TEXT.length / 3));
  });

  it('holds the connection slot until the stream has ended', async () => {
    let open = 0;
    let most = 0;
    handler = ({ res }) => {
      most = Math.max(most, ++open);
      res.on('close', () => open--);
      const frames = chat.stream();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const timer = setInterval(() => {
        res.write(frames.shift());
        if (frames.length === 0) {
          clearInterval(timer);
          res.end();
        }
      }, 20);
    };
    const t = setup(chat, { maxParallel: 1 });
    await Promise.all([t.client.complete(request()), t.client.complete(request()), t.client.complete(request())]);
    expect(most).toBe(1);
    expect(calls).toHaveLength(3);
  });

  it('tells the job before each send, and leaves requests outside a build unstreamed', async () => {
    handler = (call) =>
      call.number === 1 && call.body.stream === true ? sendJson(call.res, 503, { error: { message: 'Busy' } }) : answer(chat)(call);
    const t = setup();
    const beforeSend = vi.fn(() => Promise.resolve());
    await t.client.complete(request({ beforeSend }));
    expect(beforeSend).toHaveBeenCalledTimes(2);
    expect(t.outcomes()).toEqual(['error:provider-down', 'ok']);

    await t.client.complete(request({ jobId: undefined }), { ignoreFeatureSwitch: true });
    expect(calls.map((call) => call.body.stream)).toEqual([true, true, false]);
  });

  it('does not take an empty finish reason for the finish, so a stream cut after it is asked for again', async () => {
    handler = (call) => {
      if (call.number > 1) return answer(chat)(call);
      call.res.writeHead(200, { 'content-type': 'text/event-stream' });
      call.res.write(frame({ choices: [{ delta: { content: '{"names":["Eliz' }, finish_reason: '' }] }));
      setTimeout(() => call.res.destroy(), 30);
    };
    const t = setup();
    const result = await t.client.complete(request({ schema: undefined }));
    expect(result.text).toBe(JSON_TEXT);
    expect(t.outcomes()).toEqual(['error:provider-down', 'ok']);
  });

  it('asks again, unstreamed, when the end marker comes with no finish reason', async () => {
    const partial = [frame({ choices: [{ delta: { content: '{"names":["Eliz' } }] }), frame('[DONE]')];
    handler = (call) => (call.body.stream === true ? sendStream(call.res, partial) : sendJson(call.res, 200, chat.whole()));
    const plain = setup();
    const result = await plain.client.complete(request({ schema: undefined }));
    expect(result.text).toBe(JSON_TEXT);
    expect(calls.map((call) => call.body.stream)).toEqual([true, false]);
    expect(plain.outcomes()).toEqual(['error:provider-down', 'ok']);

    calls = [];
    const withSchema = setup();
    expect((await withSchema.client.complete(request())).json).toEqual({ names: ['Elizabeth Bennet', 'Mr Darcy'] });
    expect(withSchema.outcomes()).toEqual(['error:provider-down', 'ok']);

    calls = [];
    await plain.client.complete(request({ schema: undefined }));
    expect(calls[0].body.stream).toBe(true);
  });

  it('takes whole JSON before an end marker as finished where the server names no finish', async () => {
    handler = ({ res }) => sendStream(res, [...chat.stream().slice(0, 3), frame('[DONE]')]);
    const t = setup();
    const result = await t.client.complete(request());
    expect(result).toMatchObject({ text: JSON_TEXT, finish: 'stop' });
    expect(calls).toHaveLength(1);
  });

  it('reads a Responses reply that arrives only in the last event, and a refusal found there', async () => {
    const only = (finish: Finish) => [
      frame({ type: 'response.created', response: { model: 'gpt-6-sol-2026' } }, 'response.created'),
      frame({ type: 'response.completed', response: responsesBody(finish) }, 'response.completed'),
    ];
    handler = ({ res }) => sendStream(res, only('stop'));
    const t = setup(responses);
    const result = await t.client.complete(request());
    expect(result).toMatchObject({ text: JSON_TEXT, json: { names: ['Elizabeth Bennet', 'Mr Darcy'] }, usage: { input: 1000, output: 200 } });
    expect(calls).toHaveLength(1);
    expect(t.outcomes()).toEqual(['ok']);

    handler = ({ res }) => sendStream(res, only('refused'));
    const refused = setup(responses);
    expect(await refused.client.complete(request())).toMatchObject({ text: '', finish: 'refused' });
  });

  it('goes unstreamed for the token counts once a stream carried none', async () => {
    const uncounted = chat.stream().slice(0, 4);
    handler = (call) => (call.body.stream === true ? sendStream(call.res, [...uncounted, frame('[DONE]')]) : sendJson(call.res, 200, chat.whole()));
    const t = setup();
    await t.client.complete(request());
    await t.client.complete(request());
    await t.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, false]);
    expect(t.rows[1]).toMatchObject({ outcome: 'ok', inputTokens: 1000, outputTokens: 200, cachedTokens: 400 });
  });

  it('streams again where the unstreamed reply counts no tokens either', async () => {
    const uncounted = chat.stream().slice(0, 4);
    const whole = { ...(chat.whole() as Body), usage: undefined };
    handler = (call) => (call.body.stream === true ? sendStream(call.res, [...uncounted, frame('[DONE]')]) : sendJson(call.res, 200, whole));
    const t = setup();
    for (let index = 0; index < 4; index++) await t.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, true, true]);
    expect(t.outcomes()).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('remembers a stream it could not read once the unstreamed request is answered, but not an empty one', async () => {
    handler = (call) => (call.body.stream === true ? sendStream(call.res, ['data: hello\n\n']) : sendJson(call.res, 200, chat.whole()));
    const dialect = setup();
    await dialect.client.complete(request());
    await dialect.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, false]);

    calls = [];
    handler = (call) => (call.body.stream === true ? sendStream(call.res, []) : sendJson(call.res, 200, chat.whole()));
    const empty = setup();
    await empty.client.complete(request());
    await empty.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, true, false]);
  });

  it('keeps the memory to the model and the address that would not stream', async () => {
    handler = ({ res }) => sendJson(res, 200, chat.whole());
    const t = setup();
    await t.client.complete(request());
    await t.client.complete(request());
    const other = { slot: 'fast' as const, connectionId: 1, model: 'model-y', prices: null, jsonMode: 'auto' as const, maxOutputTokens: null };
    await t.client.complete(request({ use: other }));
    t.conn.baseUrl = `${base}/moved/v1`;
    await t.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, true, true]);
  });

  it('streams the next request when the unstreamed one was refused as well', async () => {
    handler = (call) => {
      if (call.body.stream === true) return sendJson(call.res, 400, { error: { message: 'Bad request in stream handler' } });
      if (call.body.temperature !== undefined) {
        return sendJson(call.res, 400, { error: { message: 'Unsupported parameter: temperature', param: 'temperature' } });
      }
      sendJson(call.res, 200, chat.whole());
    };
    const t = setup();
    await t.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, false]);
    await t.client.complete(request());
    expect(calls[3].body.stream).toBe(true);
  });

  it('falls back to an unstreamed request when streaming is answered with 501', async () => {
    handler = (call) =>
      call.body.stream === true ? sendJson(call.res, 501, { error: { message: 'Not implemented' } }) : sendJson(call.res, 200, chat.whole());
    const t = setup();
    expect((await t.client.complete(request())).text).toBe(JSON_TEXT);
    await t.client.complete(request());
    expect(calls.map((call) => call.body.stream)).toEqual([true, false, false]);
    expect(t.outcomes()).toEqual(['error:provider-down', 'ok', 'ok']);
  });

  it('records what a stream had used when it broke', async () => {
    handler = (call) => {
      if (call.number > 1) return answer(messages)(call);
      call.res.writeHead(200, { 'content-type': 'text/event-stream' });
      call.res.write(messages.stream().slice(0, 4).join(''));
      setTimeout(() => call.res.destroy(), 30);
    };
    const t = setup(messages);
    const result = await t.client.complete(request());
    expect(t.outcomes()).toEqual(['error:provider-down', 'ok']);
    const written = Math.ceil((PIECES[0].length + PIECES[1].length) / 3);
    expect(t.rows[0]).toMatchObject({ inputTokens: 1000, cachedTokens: 400, outputTokens: written, costMicros: 1000 + written * 4 });
    expect(result.usage).toMatchObject({ input: 2000, output: 200 + written });
  });
});
