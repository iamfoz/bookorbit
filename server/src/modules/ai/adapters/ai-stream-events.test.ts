import type { AiAdapterRequest } from './ai-adapter.interface';
import { AnthropicMessagesAdapter } from './anthropic-messages.adapter';
import { OpenAiChatAdapter } from './openai-chat.adapter';
import { OpenAiResponsesAdapter } from './openai-responses.adapter';

const target = { baseUrl: 'http://localhost:8317/v1', key: 'sk-stream-test-key-0001', headers: [] };
const request = (overrides: Partial<AiAdapterRequest> = {}): AiAdapterRequest => ({
  model: 'model-x',
  system: 'Answer briefly.',
  messages: [{ role: 'user', content: 'Who is Mr Darcy?' }],
  json: 'none',
  maxOutputTokens: 2_000,
  omit: new Set(),
  stream: true,
  ...overrides,
});
const bodyOf = (built: { body?: string }) => JSON.parse(built.body ?? '{}') as Record<string, unknown>;
const data = (value: unknown) => ({ data: JSON.stringify(value) });

describe('OpenAI Chat streaming', () => {
  const adapter = new OpenAiChatAdapter();

  it('asks for a stream with usage at the end, unless the server refused stream_options', () => {
    expect(bodyOf(adapter.buildRequest(target, request()))).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    const omitted = bodyOf(adapter.buildRequest(target, request({ omit: new Set(['stream_options']) })));
    expect(omitted.stream).toBe(true);
    expect(omitted).not.toHaveProperty('stream_options');
    expect(bodyOf(adapter.buildRequest(target, request({ stream: undefined })))).toMatchObject({ stream: false });
  });

  it('reads text, the finish, the model, usage and the end', () => {
    expect(adapter.parseStreamEvent(data({ model: 'model-x-2026', choices: [{ delta: { role: 'assistant', content: 'Mr ' } }] }))).toEqual({
      model: 'model-x-2026',
      delta: 'Mr ',
    });
    expect(adapter.parseStreamEvent(data({ choices: [{ delta: {}, finish_reason: 'length' }] }))).toEqual({ finish: 'length' });
    expect(adapter.parseStreamEvent(data({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 40 } }))?.usage).toMatchObject({
      input: 900,
      output: 40,
    });
    expect(adapter.parseStreamEvent({ data: '[DONE]' })).toEqual({ end: true });
  });

  it('marks a refusal and maps a mid-stream error', () => {
    expect(adapter.parseStreamEvent(data({ choices: [{ delta: { refusal: 'I cannot help with that.' } }] }))).toEqual({ finish: 'refused' });
    expect(adapter.parseStreamEvent(data({ error: { message: 'Rate limit reached', code: 429 } }))?.error).toMatchObject({
      kind: 'rate-limited',
      status: 429,
    });
    expect(adapter.parseStreamEvent({ data: 'not json' })).toBeNull();
  });
});

describe('Anthropic Messages streaming', () => {
  const adapter = new AnthropicMessagesAdapter();

  it('asks for a stream only when streaming', () => {
    expect(bodyOf(adapter.buildRequest(target, request()))).toMatchObject({ stream: true });
    expect(bodyOf(adapter.buildRequest(target, request({ stream: undefined })))).not.toHaveProperty('stream');
  });

  it('reads the model and input usage at the start, text deltas, the stop reason and the end', () => {
    expect(
      adapter.parseStreamEvent(data({ type: 'message_start', message: { model: 'claude-model', usage: { input_tokens: 1200, output_tokens: 1 } } })),
    ).toMatchObject({ model: 'claude-model', usage: { input: 1200, output: 1 } });
    expect(adapter.parseStreamEvent(data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Darcy' } }))).toEqual({
      delta: 'Darcy',
    });
    expect(adapter.parseStreamEvent(data({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '...' } }))).toBeNull();
    expect(
      adapter.parseStreamEvent(data({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 80 } })),
    ).toMatchObject({
      finish: 'length',
      usage: { output: 80 },
    });
    expect(adapter.parseStreamEvent(data({ type: 'message_stop' }))).toEqual({ end: true });
    expect(adapter.parseStreamEvent(data({ type: 'ping' }))).toBeNull();
  });

  it('maps an error event', () => {
    expect(adapter.parseStreamEvent(data({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }))?.error).toMatchObject({
      kind: 'server',
    });
  });
});

describe('OpenAI Responses streaming', () => {
  const adapter = new OpenAiResponsesAdapter();

  it('asks for a stream only when streaming', () => {
    expect(bodyOf(adapter.buildRequest(target, request()))).toMatchObject({ stream: true });
    expect(bodyOf(adapter.buildRequest(target, request({ stream: undefined })))).not.toHaveProperty('stream');
  });

  it('reads text deltas, the model and the completed response', () => {
    expect(adapter.parseStreamEvent(data({ type: 'response.created', response: { model: 'gpt-model' } }))).toEqual({ model: 'gpt-model' });
    expect(adapter.parseStreamEvent(data({ type: 'response.output_text.delta', delta: 'Elizabeth' }))).toEqual({ delta: 'Elizabeth' });
    const completed = adapter.parseStreamEvent(
      data({ type: 'response.completed', response: { model: 'gpt-model', status: 'completed', usage: { input_tokens: 500, output_tokens: 30 } } }),
    );
    expect(completed).toMatchObject({ model: 'gpt-model', finish: 'stop', end: true, usage: { input: 500, output: 30 } });
  });

  it('marks a refusal and maps a failed response', () => {
    expect(adapter.parseStreamEvent(data({ type: 'response.refusal.delta', delta: 'No.' }))).toEqual({ finish: 'refused' });
    expect(
      adapter.parseStreamEvent(
        data({ type: 'response.failed', response: { error: { message: 'Your input exceeds the context window of this model' } } }),
      )?.error,
    ).toMatchObject({ kind: 'context-length' });
  });
});

describe('a streamed request for JSON', () => {
  const schema = { type: 'object', properties: { names: { type: 'array', items: { type: 'string' } } }, required: ['names'] };
  const asked = request({ json: 'schema', schema, effort: 'high', maxOutputTokens: 6_000 });

  it('carries the schema, the effort and the output cap beside the stream flag, in each API type', () => {
    expect(bodyOf(new OpenAiChatAdapter().buildRequest(target, asked))).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      response_format: { type: 'json_schema', json_schema: { schema } },
      reasoning_effort: 'high',
      max_tokens: 6_000,
    });
    expect(bodyOf(new OpenAiResponsesAdapter().buildRequest(target, asked))).toMatchObject({
      stream: true,
      text: { format: { type: 'json_schema', schema } },
      reasoning: { effort: 'high' },
      max_output_tokens: 6_000,
    });
    expect(bodyOf(new AnthropicMessagesAdapter().buildRequest(target, asked))).toMatchObject({
      stream: true,
      output_config: { format: { type: 'json_schema' }, effort: 'high' },
      max_tokens: 6_000,
    });
  });
});

describe('an error sent inside a stream', () => {
  it.each([
    ['overloaded_error', 'server', 529],
    ['api_error', 'server', 500],
    ['rate_limit_error', 'rate-limited', 429],
    ['authentication_error', 'auth', 401],
    ['permission_error', 'auth', 403],
    ['invalid_request_error', 'bad-request', 400],
  ])('reads Anthropic %s as its HTTP status would be read', (type, kind, status) => {
    const event = data({ type: 'error', error: { type, message: 'The request could not be completed' } });
    expect(new AnthropicMessagesAdapter().parseStreamEvent(event)?.error).toMatchObject({ kind, status });
  });

  it.each([
    ['insufficient_quota', 'credit'],
    ['rate_limit_exceeded', 'rate-limited'],
    ['context_length_exceeded', 'context-length'],
    ['model_not_found', 'model-missing'],
    ['invalid_api_key', 'auth'],
    ['server_error', 'server'],
    ['something_new', 'server'],
  ])('reads the OpenAI code %s as its HTTP answer would be read', (code, kind) => {
    const error = { code, message: 'The request could not be completed' };
    expect(new OpenAiChatAdapter().parseStreamEvent(data({ error }))?.error?.kind).toBe(kind);
    const responses = new OpenAiResponsesAdapter();
    expect(responses.parseStreamEvent(data({ type: 'response.failed', response: { error } }))?.error?.kind).toBe(kind);
    expect(responses.parseStreamEvent(data({ type: 'error', ...error }))?.error?.kind).toBe(kind);
  });

  it('reads an error object in any event, and a reply that finished in error', () => {
    const error = { message: 'Upstream failed', code: 502 };
    expect(new OpenAiResponsesAdapter().parseStreamEvent(data({ error }))?.error).toMatchObject({ kind: 'server', status: 502 });
    expect(new AnthropicMessagesAdapter().parseStreamEvent(data({ error }))?.error).toMatchObject({ kind: 'server', status: 502 });
    expect(new OpenAiChatAdapter().parseStreamEvent(data({ choices: [{ delta: {}, finish_reason: 'error' }] }))?.error).toMatchObject({
      kind: 'server',
    });
  });
});

describe('OpenAI Chat stream details', () => {
  const adapter = new OpenAiChatAdapter();

  it('reads text sent as parts, and the end marker with spaces around it', () => {
    expect(
      adapter.parseStreamEvent(
        data({
          choices: [
            {
              delta: {
                content: [
                  { type: 'text', text: 'Mr ' },
                  { type: 'text', text: 'Darcy' },
                ],
              },
            },
          ],
        }),
      ),
    ).toEqual({
      delta: 'Mr Darcy',
    });
    expect(adapter.parseStreamEvent({ data: ' [DONE] ' })).toEqual({ end: true });
  });

  it('reads usage sent on the chunk that finishes the reply', () => {
    const piece = adapter.parseStreamEvent(
      data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 40 } }),
    );
    expect(piece).toMatchObject({ finish: 'stop', usage: { input: 900, output: 40 } });
  });

  it('does not read an empty finish reason as the finish', () => {
    expect(adapter.parseStreamEvent(data({ choices: [{ delta: { content: 'Mr ' }, finish_reason: '' }] }))).toEqual({ delta: 'Mr ' });
    expect(adapter.parseStreamEvent(data({ choices: [{ delta: { content: 'Mr ' }, finish_reason: ' ' }] }))).toEqual({ delta: 'Mr ' });
  });
});

describe('OpenAI Responses stream end', () => {
  const adapter = new OpenAiResponsesAdapter();
  const completed = (content: unknown[]) =>
    data({ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content }] } });

  it('carries the whole text of the last event', () => {
    expect(adapter.parseStreamEvent(completed([{ type: 'output_text', text: 'Mr Darcy' }]))).toEqual({ text: 'Mr Darcy', finish: 'stop', end: true });
  });

  it('reads a refusal that only the last event holds', () => {
    expect(adapter.parseStreamEvent(completed([{ type: 'refusal', refusal: 'No.' }]))).toEqual({ finish: 'refused', end: true });
  });
});
