import type { AiHttpRequest, AiHttpResponse } from '../ai-network';
import type { AiAdapterRequest, AiAdapterTarget } from './ai-adapter.interface';
import { AnthropicMessagesAdapter } from './anthropic-messages.adapter';
import { loadFixture } from './fixtures/load-fixture';

const adapter = new AnthropicMessagesAdapter();
const fixture = (name: string) => loadFixture('anthropic-messages', name);

const target: AiAdapterTarget = { baseUrl: 'https://api.anthropic.com', key: 'sk-ant-api03-test-key-0000', headers: [] };
const schema = {
  type: 'object',
  properties: {
    names: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: { type: 'object', properties: { name: { type: 'string', maxLength: 80 } }, required: ['name'] },
    },
    count: { type: 'integer', minimum: 0 },
  },
  required: ['names'],
};
const request = (overrides: Partial<AiAdapterRequest> = {}): AiAdapterRequest => ({
  model: 'claude-sonnet-5-5',
  system: 'Find the names.',
  messages: [{ role: 'user', content: 'It is a truth universally acknowledged...' }],
  json: 'schema',
  schema,
  maxOutputTokens: 800,
  omit: new Set(),
  ...overrides,
});
const bodyOf = (built: AiHttpRequest) => JSON.parse(built.body ?? '{}') as Record<string, any>;

describe('AnthropicMessagesAdapter', () => {
  describe('buildRequest', () => {
    it('posts to /v1/messages with x-api-key and the API version', () => {
      const built = adapter.buildRequest(target, request());
      expect(built).toMatchObject({ method: 'POST', url: 'https://api.anthropic.com/v1/messages' });
      expect(built.headers).toMatchObject({ 'x-api-key': 'sk-ant-api03-test-key-0000', 'anthropic-version': '2023-06-01' });
      expect(built.headers.authorization).toBeUndefined();
    });

    it('also sends the key as a bearer token to proxies serving Messages', () => {
      const built = adapter.buildRequest({ ...target, baseUrl: 'http://localhost:8317', key: 'sk-client-1234567' }, request());
      expect(built.url).toBe('http://localhost:8317/v1/messages');
      expect(built.headers).toMatchObject({ 'x-api-key': 'sk-client-1234567', authorization: 'Bearer sk-client-1234567' });
    });

    it('never sends temperature or top_p, and enforces the schema stripped of constraints', () => {
      const body = bodyOf(adapter.buildRequest(target, request()));
      expect(body).toMatchObject({ model: 'claude-sonnet-5-5', max_tokens: 800, system: 'Find the names.' });
      expect(body.temperature).toBeUndefined();
      expect(body.top_p).toBeUndefined();
      expect(body.output_config).toEqual({
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: {
              names: {
                type: 'array',
                items: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
              },
              count: { type: 'integer' },
            },
            required: ['names'],
            additionalProperties: false,
          },
        },
      });
    });

    it('has no JSON mode of its own, so JSON mode and instructions put the schema in the prompt', () => {
      for (const json of ['json', 'instructions'] as const) {
        const body = bodyOf(adapter.buildRequest(target, request({ json })));
        expect(body.output_config).toBeUndefined();
        expect(body.system).toContain('JSON schema');
      }
    });

    it('falls back to instructions once output_config was rejected', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ omit: new Set(['output_config']) })));
      expect(body.output_config).toBeUndefined();
      expect(body.system).toContain('"maxItems":50');
    });

    it('sends effort in output_config beside the schema format', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ effort: 'medium' })));
      expect(body.output_config.effort).toBe('medium');
      expect(body.output_config.format).toMatchObject({ type: 'json_schema' });
      expect(body.effort).toBeUndefined();
    });

    it('sends effort alone in output_config when the reply is plain text', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ json: 'none', schema: undefined, effort: 'high' })));
      expect(body.output_config).toEqual({ effort: 'high' });
    });

    it('sends no effort when none is asked', () => {
      expect(bodyOf(adapter.buildRequest(target, request())).output_config.effort).toBeUndefined();
      expect(bodyOf(adapter.buildRequest(target, request({ json: 'none', schema: undefined }))).output_config).toBeUndefined();
    });

    it('drops only effort once it was rejected, keeping the schema format', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ effort: 'medium', omit: new Set(['output_config.effort']) })));
      expect(body.output_config).toEqual({ format: expect.objectContaining({ type: 'json_schema' }) });
      const plain = bodyOf(
        adapter.buildRequest(target, request({ json: 'none', schema: undefined, effort: 'medium', omit: new Set(['output_config.effort']) })),
      );
      expect(plain.output_config).toBeUndefined();
    });

    it('drops effort with the rest of output_config once output_config was rejected', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ effort: 'medium', omit: new Set(['output_config']) })));
      expect(body.output_config).toBeUndefined();
    });

    it('still sends an effort the slot chose after output_config was rejected, in instructions mode', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ effort: 'high', effortChosen: true, omit: new Set(['output_config']) })));
      expect(body.output_config).toEqual({ effort: 'high' });
      expect(body.system).toContain('JSON schema');
    });
  });

  describe('the cache breakpoint', () => {
    const marker = { type: 'ephemeral' };
    const count = (body: unknown) => JSON.stringify(body).split('"cache_control"').length - 1;

    it('sends none unless a prefix is declared', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ json: 'none' })));
      expect(body.system).toBe('Find the names.');
      expect(body.messages[0].content).toBe('It is a truth universally acknowledged...');
    });

    it('marks the system prompt as one block, with the JSON instructions that are part of it', () => {
      const plain = bodyOf(adapter.buildRequest(target, request({ json: 'none', cachePrefix: 'system' })));
      expect(plain.system).toEqual([{ type: 'text', text: 'Find the names.', cache_control: marker }]);
      expect(plain.messages[0].content).toBe('It is a truth universally acknowledged...');

      const instructed = bodyOf(adapter.buildRequest(target, request({ json: 'instructions', cachePrefix: 'system' })));
      expect(instructed.system).toHaveLength(1);
      expect(instructed.system[0].text).toContain('JSON schema');
      expect(count(instructed)).toBe(1);
    });

    it('cuts the first user text at the prefix, marks the part before it, and changes none of the text', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ cachePrefix: 10 })));
      expect(body.system).toBe('Find the names.');
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: 'It is a tr', cache_control: marker },
        { type: 'text', text: 'uth universally acknowledged...' },
      ]);
    });

    it('marks the whole text when the prefix reaches its end, and the text after any pictures', () => {
      const whole = bodyOf(adapter.buildRequest(target, request({ cachePrefix: 500 })));
      expect(whole.messages[0].content).toEqual([{ type: 'text', text: 'It is a truth universally acknowledged...', cache_control: marker }]);

      const content = [
        { type: 'image' as const, mediaType: 'image/png' as const, data: 'AAAA' },
        { type: 'text' as const, text: 'What is on this page?' },
      ];
      const pictured = bodyOf(adapter.buildRequest(target, request({ messages: [{ role: 'user', content }], cachePrefix: 4 })));
      expect(pictured.messages[0].content).toEqual([
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
        { type: 'text', text: 'What', cache_control: marker },
        { type: 'text', text: ' is on this page?' },
      ]);
    });

    it('never cuts off a block of nothing but white space, which the API refuses', () => {
      const text = 'It is a truth universally acknowledged...';
      const user = (content: string, cachePrefix: number) =>
        bodyOf(adapter.buildRequest(target, request({ messages: [{ role: 'user', content }], cachePrefix }))).messages[0].content;
      expect(user(`${text}\n\n`, text.length)).toEqual([{ type: 'text', text: `${text}\n\n`, cache_control: marker }]);
      expect(user(`\n\n${text}`, 2)).toBe(`\n\n${text}`);
      expect(user('', 4)).toBe('');
      expect(count(bodyOf(adapter.buildRequest(target, request({ system: ' \n', json: 'none', cachePrefix: 'system' }))))).toBe(0);
    });

    it('keeps to one breakpoint when a repair turn follows', () => {
      const messages = [
        { role: 'user' as const, content: 'It is a truth universally acknowledged...' },
        { role: 'assistant' as const, content: '{' },
        { role: 'user' as const, content: 'That was not JSON.' },
      ];
      const body = bodyOf(adapter.buildRequest(target, request({ messages, cachePrefix: 10 })));
      expect(count(body)).toBe(1);
      expect(body.messages[2].content).toBe('That was not JSON.');
    });

    it('sends none once the marker was rejected', () => {
      const omit = new Set(['cache_control']);
      expect(count(bodyOf(adapter.buildRequest(target, request({ cachePrefix: 'system', omit }))))).toBe(0);
      expect(bodyOf(adapter.buildRequest(target, request({ cachePrefix: 10, omit }))).messages[0].content).toBe(
        'It is a truth universally acknowledged...',
      );
    });

    it('knows the shortest prefix each model caches, however a gateway spells its name', () => {
      const minimum = (model: string) => adapter.cacheMinimumTokens(model);
      expect(['claude-opus-4-6', 'claude-opus-4-5-20251101', 'anthropic/claude-haiku-4.5'].map(minimum)).toEqual([4096, 4096, 4096]);
      expect(['claude-opus-4-7', 'claude-mythos-preview'].map(minimum)).toEqual([2048, 2048]);
      expect(['claude-3-5-haiku-20241022', 'claude-opus-4-20250514', 'claude-sonnet-4-5', 'claude-sonnet-4-20250514'].map(minimum)).toEqual([
        2048, 1024, 1024, 1024,
      ]);
      expect(['claude-opus-4-8', 'claude-opus-4-1', 'claude-sonnet-4-6', 'claude-sonnet-5', 'claude-sonnet-5-20260301'].map(minimum)).toEqual([
        1024, 1024, 1024, 1024, 1024,
      ]);
      expect(['claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-6', 'model-x'].map(minimum)).toEqual([
        512, 512, 512, 512, 512, 512,
      ]);
    });

    it('documents the marker on api.anthropic.com only', () => {
      expect(adapter.cacheHintsKnown(target)).toBe(true);
      expect(adapter.cacheHintsKnown({ ...target, baseUrl: 'https://gateway.example/anthropic' })).toBe(false);
    });

    it('reads a refused marker as a parameter to leave out', () => {
      const refused = {
        status: 400,
        headers: new Headers(),
        text: JSON.stringify({
          type: 'error',
          error: { type: 'invalid_request_error', message: 'messages.0.content.0.cache_control: Extra inputs are not permitted' },
        }),
        durationMs: 1,
      };
      expect(adapter.parseError(refused)).toMatchObject({ kind: 'bad-parameter', parameter: 'cache_control' });
    });

    it('reads cache writes and reads from the start of a stream', () => {
      const usage = { input_tokens: 300, cache_read_input_tokens: 400, cache_creation_input_tokens: 300, output_tokens: 1 };
      const piece = adapter.parseStreamEvent({
        event: 'message_start',
        data: JSON.stringify({ type: 'message_start', message: { model: 'm', usage } }),
      });
      expect(piece?.usage).toEqual({ input: 1000, output: 1, reasoning: 0, cached: 400, cacheWrite: 300 });
    });
  });

  describe('parseResponse', () => {
    it('reads text blocks and usage with cache reads counted as cached input', () => {
      expect(adapter.parseResponse(fixture('success'))).toEqual({
        text: 'Elizabeth Bennet is the second of five daughters.',
        finish: 'stop',
        usage: { input: 518, output: 44, reasoning: 0, cached: 120, cacheWrite: 0 },
        usageReported: true,
        model: 'claude-sonnet-5-5',
      });
      expect(adapter.parseResponse(fixture('schema'))?.text).toBe('{"names":[{"name":"Elizabeth Bennet","kind":"person"}]}');
      expect(adapter.parseResponse(fixture('json-mode'))?.text).toMatch(/^Here is the JSON/);
    });

    it('normalises max_tokens and refusal', () => {
      expect(adapter.parseResponse(fixture('length'))?.finish).toBe('length');
      expect(adapter.parseResponse(fixture('refusal'))).toMatchObject({ finish: 'refused', text: '' });
    });
  });

  describe('parseError', () => {
    it.each([
      ['rejected-parameter', { kind: 'bad-parameter', parameter: 'output_config', status: 400 }],
      ['rejected-temperature', { kind: 'bad-parameter', parameter: 'temperature' }],
      ['rejected-effort', { kind: 'bad-parameter', parameter: 'output_config.effort', status: 400 }],
      ['effort-unsupported', { kind: 'bad-parameter', parameter: 'output_config.effort', status: 400 }],
      ['unauthorized', { kind: 'auth', status: 401 }],
      ['model-missing', { kind: 'model-missing', status: 404 }],
      ['rate-limited', { kind: 'rate-limited', retryAfterSeconds: 40 }],
      ['spend-limit', { kind: 'spend-limit', status: 429 }],
      ['out-of-credit', { kind: 'credit' }],
      ['overloaded', { kind: 'server', status: 529 }],
      ['context-length', { kind: 'context-length' }],
    ])('%s', (name, expected) => {
      expect(adapter.parseError(fixture(name))).toMatchObject(expected);
    });

    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
      status,
      headers: new Headers({ 'content-type': 'application/json', ...headers }),
      text: JSON.stringify(body),
      durationMs: 1,
    });

    it("reads a Claude subscription's used-up window as a wait until its reset, even without retry-after", () => {
      const reset = String(Math.floor(Date.now() / 1000) + 3 * 3600);
      const error = adapter.parseError(
        answer(
          429,
          { type: 'error', error: { type: 'rate_limit_error', message: 'This request would exceed your rate limit' } },
          {
            'anthropic-ratelimit-unified-status': 'rejected',
            'anthropic-ratelimit-unified-reset': reset,
            'anthropic-ratelimit-unified-representative-claim': 'five_hour',
          },
        ),
      );
      expect(error).toMatchObject({ kind: 'rate-limited', status: 429, quota: true });
      expect(error.resetAfterSeconds).toBeGreaterThan(3 * 3600 - 5);
    });

    it('reads a spend limit that names when access returns as a wait, on a 429 or a 400', () => {
      const date = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
      const cases: Array<[number, string]> = [
        [429, `You have reached your usage tier's monthly spend limit. You will regain access on ${date} at 00:00 UTC.`],
        [400, `You have reached your specified API usage limits. You will regain access on ${date} at 00:00 UTC.`],
      ];
      for (const [status, message] of cases) {
        const error = adapter.parseError(answer(status, { type: 'error', error: { type: 'rate_limit_error', message } }));
        expect(error).toMatchObject({ kind: 'rate-limited', status });
        expect(error.resetAfterSeconds).toBeGreaterThan(4 * 86_400);
      }
    });

    it('reads a 429 that names no limit and no reset as a pace to slow to, with or without retry-after: 0', () => {
      const body = { type: 'error', error: { type: 'rate_limit_error', message: 'Too many requests' } };
      for (const headers of [{}, { 'retry-after': '0' }]) {
        const error = adapter.parseError(answer(429, body, headers));
        expect(error).toMatchObject({ kind: 'rate-limited', status: 429 });
        expect(error.resetAfterSeconds).toBeUndefined();
        expect(error.quota).toBeUndefined();
      }
      expect(adapter.parseError({ status: 429, headers: new Headers(), text: '', durationMs: 1 }).kind).toBe('rate-limited');
    });

    it('keeps a 429 that names a usage limit and no reset one for the admin', () => {
      const message = 'You have reached your specified API usage limits.';
      expect(adapter.parseError(answer(429, { type: 'error', error: { type: 'rate_limit_error', message } })).kind).toBe('spend-limit');
    });

    it.each([502, 504, 408])("reads a gateway's HTML error page on a %i as a server error that passes", (status) => {
      const page = { status, headers: new Headers({ 'content-type': 'text/html' }), text: '<html><body>Bad Gateway</body></html>', durationMs: 1 };
      expect(adapter.parseError(page)).toMatchObject({ kind: 'server', status });
      expect(adapter.parseError({ ...page, status: 403 }).kind).toBe('not-api');
    });

    it.each(['MAX_TOKENS', 'Max_Tokens', 'length'])('reads the stop reason %s as a cut reply', (reason) => {
      const body = JSON.parse(fixture('length').text) as { stop_reason: string };
      body.stop_reason = reason;
      expect(adapter.parseResponse({ ...fixture('length'), text: JSON.stringify(body) })?.finish).toBe('length');
    });

    it('keeps a spend limit with no date one for the admin', () => {
      const message = 'You have reached your specified API usage limits.';
      expect(adapter.parseError(answer(400, { type: 'error', error: { type: 'invalid_request_error', message } })).kind).toBe('spend-limit');
    });

    it('retries throttling a proxy answers with 400 instead of 429', () => {
      const response = {
        status: 400,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: '{"type":"error","error":{"type":"invalid_request_error","message":"Rate limit reached, please slow down"}}',
        durationMs: 1,
      };
      expect(adapter.parseError(response)).toMatchObject({ kind: 'rate-limited', status: 400 });
    });

    it('retries a request timeout', () => {
      const response = {
        status: 408,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: '{"type":"error","error":{"type":"timeout_error","message":"Request timed out"}}',
        durationMs: 1,
      };
      expect(adapter.parseError(response).kind).toBe('server');
    });
  });

  it('pages through the model list with capability data', async () => {
    const pages = [fixture('models-page-1'), fixture('models-page-2')];
    const send = vi.fn<(req: AiHttpRequest) => Promise<AiHttpResponse>>(() => Promise.resolve(pages.shift()!));
    await expect(adapter.listModels(target, send)).resolves.toEqual({
      listed: true,
      models: [
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', contextLength: 1000000, maxOutputTokens: 128000 },
        { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
      ],
    });
    expect(send.mock.calls.map((call) => call[0].url)).toEqual([
      'https://api.anthropic.com/v1/models?limit=1000',
      'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-sonnet-5-5',
    ]);
    expect(send.mock.calls[0][0].headers).toMatchObject({ 'x-api-key': 'sk-ant-api03-test-key-0000', 'anthropic-version': '2023-06-01' });
  });
});
