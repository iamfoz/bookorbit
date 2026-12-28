import { normaliseUsage, parseModelList, refusesEffort, rejectedParameter, splitAtPrefix } from './ai-adapter-common';

const listOf = (...models: unknown[]) => parseModelList(JSON.stringify({ data: models })).models;

describe('parseModelList effort levels', () => {
  it("reads Anthropic's capability flags, in order, and a model that takes no effort", () => {
    const [opus, haiku] = listOf(
      {
        id: 'claude-opus-5-5',
        capabilities: {
          effort: {
            supported: true,
            max: { supported: true },
            low: { supported: true },
            medium: { supported: true },
            high: { supported: true },
            xhigh: { supported: false },
          },
        },
      },
      { id: 'claude-haiku-5-5', capabilities: { effort: { supported: false } } },
    );
    expect(opus.efforts).toEqual(['low', 'medium', 'high', 'max']);
    expect(haiku.efforts).toEqual([]);
  });

  it("reads OpenRouter's levels and default, and leaves none out for a model that always reasons", () => {
    const [optional, mandatory] = listOf(
      { id: 'openai/gpt-6-luna', reasoning: { supported_efforts: ['high', 'none', 'low', 'turbo'], default_effort: 'low' } },
      { id: 'deepseek/r3', reasoning: { supported_efforts: ['none', 'medium'], mandatory: true, default_effort: 'none' } },
    );
    expect(optional).toMatchObject({ efforts: ['none', 'low', 'high'], defaultEffort: 'low' });
    expect(mandatory.efforts).toEqual(['medium']);
    expect(mandatory.defaultEffort).toBeUndefined();
  });

  it('knows a listed model without reasoning takes no effort, and says nothing where the list does not', () => {
    const [plain, thinking, bare] = listOf(
      { id: 'mistral/small', supported_parameters: ['temperature', 'max_tokens'] },
      { id: 'qwen/qwen4', supported_parameters: ['reasoning', 'temperature'] },
      { id: 'gpt-6-luna' },
    );
    expect(plain.efforts).toEqual([]);
    expect(thinking.efforts).toBeUndefined();
    expect(bare.efforts).toBeUndefined();
    expect(bare.defaultEffort).toBeUndefined();
  });
});

describe('refusesEffort', () => {
  it.each([
    "Unsupported parameter: 'reasoning_effort' is not supported with this model.",
    'Invalid reasoning_effort: minimal. Valid values are low, medium, high.',
    'Model grok-5 does not support parameter reasoningEffort.',
    'Reasoning effort is not supported for this model',
    '"gemma4" does not support thinking',
    'invalid reasoning value: "max"',
    'unknown level "ultra", valid levels: low, medium, high',
  ])('%s', (message) => {
    expect(refusesEffort(message)).toBe(true);
  });

  it.each(['Invalid value for temperature', 'reasoning_effort was applied', 'messages: field required'])('not %s', (message) => {
    expect(refusesEffort(message)).toBe(false);
  });
});

describe('normaliseUsage and the prompt cache', () => {
  it('counts what Anthropic read from the cache and wrote to it in the input, and reports each', () => {
    const usage = { input_tokens: 300, cache_read_input_tokens: 400, cache_creation_input_tokens: 300, output_tokens: 20 };
    expect(normaliseUsage(usage)).toEqual({ input: 1000, output: 20, reasoning: 0, cached: 400, cacheWrite: 300 });
  });

  it("reads OpenAI's writes from the details of either API, where the input already counts them", () => {
    const chat = { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 400, cache_write_tokens: 300 } };
    const responses = { input_tokens: 1000, output_tokens: 20, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 1000 } };
    expect(normaliseUsage(chat)).toEqual({ input: 1000, output: 20, reasoning: 0, cached: 400, cacheWrite: 300 });
    expect(normaliseUsage(responses)).toEqual({ input: 1000, output: 20, reasoning: 0, cached: 0, cacheWrite: 1000 });
  });

  it("reads DeepSeek's own hit count, once where the OpenAI field is sent beside it", () => {
    const own = { prompt_tokens: 1000, completion_tokens: 20, prompt_cache_hit_tokens: 640, prompt_cache_miss_tokens: 360 };
    expect(normaliseUsage(own)).toEqual({ input: 1000, output: 20, reasoning: 0, cached: 640 });
    expect(normaliseUsage({ ...own, prompt_tokens_details: { cached_tokens: 640 } })?.cached).toBe(640);
  });

  it('reports no writes as 0 where the provider says so, and leaves the count out where it does not', () => {
    expect(normaliseUsage({ prompt_tokens: 10, completion_tokens: 2 })).toEqual({ input: 10, output: 2, reasoning: 0, cached: 0 });
    expect(normaliseUsage({ input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0 })?.cacheWrite).toBe(0);
    expect(normaliseUsage({ prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cache_write_tokens: 0 } })?.cacheWrite).toBe(0);
  });
});

describe('rejectedParameter and cache hints', () => {
  it.each([
    ['messages[0].content[0].cache_control', '', 'Unknown parameter', 'cache_control'],
    ['system.0.cache_control', '', 'Invalid value', 'cache_control'],
    [undefined, 'invalid_request_error', 'messages.0.content.0.cache_control: Extra inputs are not permitted', 'cache_control'],
    [undefined, 'invalid_request_error', 'system.0.cache_control: Extra inputs are not permitted', 'cache_control'],
    [undefined, '', 'Unrecognized request argument supplied: prompt_cache_key', 'prompt_cache_key'],
    [undefined, '', 'Invalid JSON payload received. Unknown name "prompt_cache_key": Cannot find field.', 'prompt_cache_key'],
    ['prompt_cache_key', 'unknown_parameter', 'Unknown parameter', 'prompt_cache_key'],
  ])('names the hint in %s / %s / %s', (param, code, message, expected) => {
    expect(rejectedParameter(param, code, message)).toBe(expected);
  });

  it('names no hint in a refusal of something else, or in an error that refuses nothing', () => {
    expect(rejectedParameter('messages[0].content', '', 'Unknown parameter')).toBeUndefined();
    expect(rejectedParameter(undefined, '', 'my_cache_control_setting is not supported')).toBeUndefined();
    expect(rejectedParameter(undefined, '', 'A maximum of 4 blocks with cache_control may be provided. Found 5.')).toBeUndefined();
  });
});

describe('splitAtPrefix', () => {
  it('cuts after the prefix, and gives one piece when the cut is at either end', () => {
    expect(splitAtPrefix('chapter rest', 7)).toEqual(['chapter', ' rest']);
    expect(splitAtPrefix('chapter', 7)).toEqual(['chapter']);
    expect(splitAtPrefix('chapter', 99)).toEqual(['chapter']);
    expect(splitAtPrefix('chapter', 0)).toEqual(['chapter']);
  });

  it('never cuts inside a character', () => {
    const [head, tail] = splitAtPrefix('ab\u{1F600}cd', 3);
    expect([head, tail]).toEqual(['ab', '\u{1F600}cd']);
  });
});
