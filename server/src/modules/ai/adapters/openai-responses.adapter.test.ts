import type { AiHttpRequest, AiHttpResponse } from '../ai-network';
import type { AiAdapterRequest, AiAdapterTarget } from './ai-adapter.interface';
import { loadFixture } from './fixtures/load-fixture';
import { OpenAiResponsesAdapter } from './openai-responses.adapter';

const adapter = new OpenAiResponsesAdapter();
const fixture = (name: string) => loadFixture('openai-responses', name);

const target: AiAdapterTarget = { baseUrl: 'https://api.openai.com/v1', key: 'sk-proj-test-key-3f9a', headers: [] };
const schema = {
  type: 'object',
  properties: { names: { type: 'array', items: { type: 'string' } } },
  required: ['names'],
  additionalProperties: false,
};
const request = (overrides: Partial<AiAdapterRequest> = {}): AiAdapterRequest => ({
  model: 'gpt-6-luna',
  system: 'Find the names.',
  messages: [{ role: 'user', content: 'It is a truth universally acknowledged...' }],
  json: 'schema',
  schema,
  maxOutputTokens: 800,
  omit: new Set(),
  ...overrides,
});
const bodyOf = (built: AiHttpRequest) => JSON.parse(built.body ?? '{}') as Record<string, any>;

describe('OpenAiResponsesAdapter', () => {
  describe('buildRequest', () => {
    it('posts to /responses with instructions, input, max_output_tokens and text.format', () => {
      const built = adapter.buildRequest(target, request());
      expect(built).toMatchObject({
        method: 'POST',
        url: 'https://api.openai.com/v1/responses',
        headers: { authorization: 'Bearer sk-proj-test-key-3f9a' },
      });
      expect(bodyOf(built)).toEqual({
        model: 'gpt-6-luna',
        instructions: 'Find the names.',
        input: [{ role: 'user', content: 'It is a truth universally acknowledged...' }],
        max_output_tokens: 800,
        store: false,
        text: { format: { type: 'json_schema', name: 'reply', schema, strict: true } },
      });
    });

    it('sends no temperature, which reasoning models reject', () => {
      expect(bodyOf(adapter.buildRequest(target, request())).temperature).toBeUndefined();
    });

    it('uses JSON mode with the schema in the instructions', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ json: 'json' })));
      expect(body.text).toEqual({ format: { type: 'json_object' } });
      expect(body.instructions).toContain('JSON schema');
    });

    it('falls back to instructions once text.format was rejected, and drops rejected parameters', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ omit: new Set(['text', 'max_output_tokens', 'store']) })));
      expect(body.text).toBeUndefined();
      expect(body.max_output_tokens).toBeUndefined();
      expect(body.store).toBeUndefined();
      expect(body.instructions).toContain('JSON schema');
    });

    it('sends reasoning.effort only when effort is asked', () => {
      expect(bodyOf(adapter.buildRequest(target, request({ effort: 'medium' }))).reasoning).toEqual({ effort: 'medium' });
      expect(bodyOf(adapter.buildRequest(target, request())).reasoning).toBeUndefined();
    });

    it('drops reasoning once it was rejected', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ effort: 'medium', omit: new Set(['reasoning']) })));
      expect(body.reasoning).toBeUndefined();
      expect(body.text).toMatchObject({ format: { type: 'json_schema' } });
    });
  });

  describe('the cache key', () => {
    it('is sent only when given, and not once it was rejected', () => {
      expect('prompt_cache_key' in bodyOf(adapter.buildRequest(target, request()))).toBe(false);
      expect(bodyOf(adapter.buildRequest(target, request({ cacheKey: 'k1', cachePrefix: 40 }))).prompt_cache_key).toBe('k1');
      const omit = new Set(['prompt_cache_key']);
      expect('prompt_cache_key' in bodyOf(adapter.buildRequest(target, request({ cacheKey: 'k1', omit })))).toBe(false);
    });

    it('is documented on api.openai.com only', () => {
      expect(adapter.cacheHintsKnown(target)).toBe(true);
      expect(adapter.cacheHintsKnown({ ...target, baseUrl: 'http://localhost:8000/v1' })).toBe(false);
    });

    it('is read as a parameter to leave out when a server refuses it', () => {
      const text = JSON.stringify({ error: { message: 'Unknown parameter', code: 'unknown_parameter', param: 'prompt_cache_key' } });
      const error = adapter.parseError({ status: 400, headers: new Headers(), text, durationMs: 1 });
      expect(error).toMatchObject({ kind: 'bad-parameter', parameter: 'prompt_cache_key' });
    });

    it('comes back as cache reads and writes in the usage, whole or at the end of a stream', () => {
      const usage = { input_tokens: 1000, output_tokens: 20, input_tokens_details: { cached_tokens: 400, cache_write_tokens: 300 } };
      const response = { model: 'm', status: 'completed', output: [], usage };
      const expected = { input: 1000, output: 20, reasoning: 0, cached: 400, cacheWrite: 300 };
      expect(adapter.parseResponse({ status: 200, headers: new Headers(), text: JSON.stringify(response), durationMs: 1 })?.usage).toEqual(expected);
      const event = { event: 'response.completed', data: JSON.stringify({ type: 'response.completed', response }) };
      expect(adapter.parseStreamEvent(event)?.usage).toEqual(expected);
    });
  });

  describe('parseResponse', () => {
    it('reads the output text from the message items, skipping reasoning items', () => {
      expect(adapter.parseResponse(fixture('success'))).toEqual({
        text: 'Elizabeth Bennet is the second of five daughters.',
        finish: 'stop',
        usage: { input: 430, output: 96, reasoning: 58, cached: 0 },
        usageReported: true,
        model: 'gpt-6-luna-2026-10-01',
      });
      expect(adapter.parseResponse(fixture('schema'))?.text).toBe('{"names":[{"name":"Elizabeth Bennet","kind":"person"}]}');
      expect(adapter.parseResponse(fixture('json-mode'))?.finish).toBe('stop');
    });

    it('normalises an incomplete reply, a refusal and a filter', () => {
      expect(adapter.parseResponse(fixture('length'))?.finish).toBe('length');
      expect(adapter.parseResponse(fixture('refusal'))).toMatchObject({ finish: 'refused', text: '' });
      expect(adapter.parseResponse(fixture('filtered'))?.finish).toBe('filtered');
    });
  });

  it('reads an incomplete status and its reason in any case', () => {
    const withStatus = (status: string, reason: string) => {
      const body = JSON.parse(fixture('length').text) as { status: string; incomplete_details: { reason: string } };
      body.status = status;
      body.incomplete_details = { reason };
      return adapter.parseResponse({ ...fixture('length'), text: JSON.stringify(body) })?.finish;
    };
    expect(withStatus('INCOMPLETE', 'MAX_OUTPUT_TOKENS')).toBe('length');
    expect(withStatus('Incomplete', 'CONTENT_FILTER')).toBe('filtered');
  });

  describe('parseError', () => {
    it.each([
      ['rejected-parameter', { kind: 'bad-parameter', parameter: 'temperature', status: 400 }],
      ['rejected-effort', { kind: 'bad-parameter', parameter: 'reasoning', status: 400 }],
      ['reasoning-unsupported', { kind: 'bad-parameter', parameter: 'reasoning', status: 400 }],
      ['unauthorized', { kind: 'auth', status: 401 }],
      ['model-missing', { kind: 'model-missing', status: 404 }],
      ['rate-limited', { kind: 'rate-limited', retryAfterSeconds: 40 }],
      ['out-of-credit', { kind: 'credit', status: 429 }],
    ])('%s', (name, expected) => {
      expect(adapter.parseError(fixture(name))).toMatchObject(expected);
    });
  });

  it('lists models', async () => {
    const send = vi.fn<(req: AiHttpRequest) => Promise<AiHttpResponse>>(() => Promise.resolve(fixture('models')));
    await expect(adapter.listModels(target, send)).resolves.toEqual({ listed: true, models: [{ id: 'gpt-6-luna' }, { id: 'gpt-6.1-terra' }] });
    expect(send.mock.calls[0][0]).toMatchObject({
      url: 'https://api.openai.com/v1/models',
      headers: { authorization: 'Bearer sk-proj-test-key-3f9a' },
    });
  });
});
