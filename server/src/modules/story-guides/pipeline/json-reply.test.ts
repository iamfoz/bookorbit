import { AiUnitSkipped } from '../../ai-jobs/ai-feature';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { askForJson, firstJsonObject, leadingJsonList, parseJsonReply } from './json-reply';
import { fakeStepContext } from './step-context.testing';

describe('firstJsonObject', () => {
  it('reads the first object, past prose and fences around it', () => {
    expect(firstJsonObject('Here it is:\n```json\n{"a": [1, {"b": "}"}]}\n```\nand {"c": 2}')).toEqual({ a: [1, { b: '}' }] });
  });

  it('keeps braces and escaped quotes inside strings', () => {
    expect(firstJsonObject('{"quote": "he said \\"{no}\\" twice"}')).toEqual({ quote: 'he said "{no}" twice' });
  });

  it('is null for no object, an unclosed one, or one that does not parse', () => {
    expect(firstJsonObject('no json here')).toBeNull();
    expect(firstJsonObject('{"a": 1')).toBeNull();
    expect(firstJsonObject('{a: 1}')).toBeNull();
  });
});

describe('parseJsonReply', () => {
  it('repairs trailing commas only when the reply does not parse as it is', () => {
    expect(parseJsonReply('{"groups": [{"ids": [9,], "from": 3,},]}')).toEqual({ groups: [{ ids: [9], from: 3 }] });
    expect(parseJsonReply('{"text": "a,]"}')).toEqual({ text: 'a,]' });
  });
});

describe('leadingJsonList', () => {
  it('reads a reply that is a list, past prose and a fence around it', () => {
    expect(leadingJsonList('[{"a": 1}, {"b": "]"}]')).toEqual([{ a: 1 }, { b: ']' }]);
    expect(leadingJsonList('Here it is:\n```json\n[1, 2]\n```')).toEqual([1, 2]);
    expect(leadingJsonList('[]')).toEqual([]);
  });

  it('repairs a trailing comma only when the list does not parse as it is', () => {
    expect(leadingJsonList('[{"a": 1,},]')).toEqual([{ a: 1 }]);
    expect(leadingJsonList('["a,]"]')).toEqual(['a,]']);
  });

  it('is null when an object comes first, or the list is unclosed, cut short or not JSON', () => {
    expect(leadingJsonList('{"items": [1]}')).toBeNull();
    expect(leadingJsonList('The object {"a": 1} and the list [2]')).toBeNull();
    expect(leadingJsonList('no list here')).toBeNull();
    expect(leadingJsonList('[{"a": 1}')).toBeNull();
    expect(leadingJsonList('The names are [Clara, Anatoly].')).toBeNull();
  });
});

describe('askForJson', () => {
  const request = { user: 'u', maxOutputTokens: 10, effort: 'medium' as const };
  const read = (answer: Record<string, unknown>) => (Array.isArray(answer.items) ? answer.items : null);

  it('asks once more after an answer it cannot read', async () => {
    const ctx = fakeStepContext({}, (_, index) => (index === 0 ? 'not json' : '{"items": [1]}'));
    await expect(askForJson(ctx, request, read)).resolves.toEqual([1]);
    expect(ctx.requests).toHaveLength(2);
  });

  it('leaves the unit out as invalid-json after two', async () => {
    const ctx = fakeStepContext({}, () => '{"other": true}');
    const error = await askForJson(ctx, request, read).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiUnitSkipped);
    expect(error).toMatchObject({ reason: 'invalid-json' });
    expect(ctx.requests).toHaveLength(2);
  });

  it('tells the model what was wrong with its reply when it asks again', async () => {
    const prose = fakeStepContext({}, (_, index) => (index === 0 ? 'not json' : '{"items": [1]}'));
    await askForJson(prose, request, read);
    expect(prose.requests[0]).toEqual(request);
    expect(prose.requests[1]).toEqual({
      ...request,
      user: 'u\n\nYour last reply to this request could not be used: it was not one complete JSON object. Answer again with only the JSON object, in exactly the shape asked for.',
    });

    const fields = fakeStepContext({}, (_, index) => (index === 0 ? '{"other": true}' : '{"items": [1]}'));
    await askForJson(fields, request, read);
    expect(fields.requests[1].user).toContain('could not be used: its JSON object did not have the fields asked for.');
  });

  describe('with a schema', () => {
    const schema = { type: 'object', properties: { items: { type: 'array' } }, required: ['items'], additionalProperties: false };
    const strict = { ...request, schema };
    const refused = () => Object.assign(new AiError('invalid-json'), { details: { validation: '$.items is missing' } });

    it('asks once more without the schema when the client gives up on it, saying what did not fit', async () => {
      const ctx = fakeStepContext({}, (_, index) => (index === 0 ? refused() : 'Here you go: {"items": [1,],}'));
      await expect(askForJson(ctx, strict, read)).resolves.toEqual([1]);
      expect(ctx.requests).toHaveLength(2);
      expect(ctx.requests[0]).toEqual(strict);
      expect(ctx.requests[1]).not.toHaveProperty('schema');
      expect(ctx.requests[1].user).toContain('could not be used: it did not match the JSON asked for ($.items is missing).');
    });

    it('keeps the schema when the reply fits it and the reader still cannot use it', async () => {
      const picky = (answer: Record<string, unknown>) => (Array.isArray(answer.items) && answer.items.length > 0 ? answer.items : null);
      const ctx = fakeStepContext({}, (_, index) => (index === 0 ? '{"items": []}' : '{"items": [2]}'));
      await expect(askForJson(ctx, strict, picky)).resolves.toEqual([2]);
      expect(ctx.requests[1].schema).toBe(schema);
    });

    it('leaves the unit out when the looser request fails too', async () => {
      const unreadable = fakeStepContext({}, (_, index) => (index === 0 ? refused() : 'no json'));
      await expect(askForJson(unreadable, strict, read)).rejects.toMatchObject({ reason: 'invalid-json' });
      expect(unreadable.requests).toHaveLength(2);
    });

    it('passes on an error that is not about the JSON, and one for a request with no schema', async () => {
      const cut = fakeStepContext({}, () => new AiError('too-long'));
      await expect(askForJson(cut, strict, read)).rejects.toMatchObject({ code: 'too-long' });
      expect(cut.requests).toHaveLength(1);
      const loose = fakeStepContext({}, () => new AiError('invalid-json'));
      await expect(askForJson(loose, request, read)).rejects.toMatchObject({ code: 'invalid-json' });
      expect(loose.requests).toHaveLength(1);
    });
  });

  it('passes a client error on without asking again', async () => {
    const ctx = fakeStepContext({}, () => new Error('network'));
    await expect(askForJson(ctx, request, read)).rejects.toThrow('network');
    expect(ctx.requests).toHaveLength(1);
  });

  describe('with a list key', () => {
    it('reads a bare list as if it were wrapped, without asking again', async () => {
      const ctx = fakeStepContext({}, () => '[1, 2]');
      await expect(askForJson(ctx, request, read, 'items')).resolves.toEqual([1, 2]);
      expect(ctx.requests).toHaveLength(1);
    });

    it('reads a bare empty list, which has no object in it', async () => {
      const ctx = fakeStepContext({}, () => '```json\n[]\n```');
      await expect(askForJson(ctx, request, read, 'items')).resolves.toEqual([]);
    });

    it('leaves an answer the reader already takes alone', async () => {
      const ctx = fakeStepContext({}, () => '{"items": [1]} [2]');
      await expect(askForJson(ctx, request, read, 'items')).resolves.toEqual([1]);
    });

    it('still leaves the unit out when the reply is not a list or is wrapped under another key', async () => {
      for (const reply of ['{"other": [1]}', 'no json', '[1', 'Names: [a, b]']) {
        const ctx = fakeStepContext({}, () => reply);
        await expect(askForJson(ctx, request, read, 'items')).rejects.toMatchObject({ reason: 'invalid-json' });
        expect(ctx.requests).toHaveLength(2);
      }
    });

    it('does not read a bare list unless the step names its key', async () => {
      const ctx = fakeStepContext({}, () => '[1, 2]');
      await expect(askForJson(ctx, request, read)).rejects.toMatchObject({ reason: 'invalid-json' });
    });
  });
});
