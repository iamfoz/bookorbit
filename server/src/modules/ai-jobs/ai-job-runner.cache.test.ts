import { Logger } from '@nestjs/common';

import type { AiFeature, AiStep } from './ai-feature';
import { AiError } from './ai-jobs.ports';
import { createFakeAiFeature, defaultAnswer, type FakeFeatureState, type FakeSubject } from './testing/fake-ai-feature';
import { createRunnerHarness } from './testing/in-memory-ai-jobs';

const stepEvents = (h: ReturnType<typeof createRunnerHarness>, code: string, step: string) =>
  h.events.filter((event) => event.code === code && event.step === step).map((event) => event.data);

describe('AiJobRunner requests', () => {
  it('names the step on every request, for the usage ledger', async () => {
    const h = createRunnerHarness();
    await h.run(h.job(2));
    expect(h.client.callsFor('fast').map((call) => call.step)).toEqual(['names', 'names']);
    expect(h.client.callsFor('careful').map((call) => call.step)).toEqual(['summary']);
  });
});

describe('AiJobRunner unit fingerprints', () => {
  it('asks again when the slot moves to another effort level, and reuses the units once it moves back', async () => {
    const h = createRunnerHarness();
    const row = h.job(3);
    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(3);

    h.portsState.models.fast = { connectionId: 1, model: 'fast-model', effort: 'high' };
    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(6);
    expect(h.client.calls.at(-2)?.use?.effort).toBe('high');

    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(6);

    h.portsState.models.fast = { connectionId: 1, model: 'fast-model' };
    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(6);
  });

  it('keeps the units of one effort level apart from those of another', async () => {
    const h = createRunnerHarness();
    const row = h.job(2);
    h.portsState.models.fast = { connectionId: 1, model: 'fast-model', effort: 'low' };
    await h.run(row);
    h.portsState.models.fast = { connectionId: 1, model: 'fast-model', effort: 'high' };
    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(4);
  });

  it('asks again when another provider serves a model of the same name', async () => {
    const h = createRunnerHarness();
    const served = { fast: 'openai-chat https://one.example/v1', careful: 'openai-chat https://one.example/v1' };
    h.ports.slots.providers = () => Promise.resolve({ ...served });
    const row = h.job(3);
    await h.run(row);
    await h.run(row);
    expect(h.client.calls).toHaveLength(4);

    served.fast = 'openai-chat https://two.example/v1';
    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(6);
    // The careful slot's provider did not change, and the names came back the same.
    expect(h.client.callsFor('careful')).toHaveLength(1);
  });

  it('does not let a provider change run a step that sends no requests', async () => {
    const h = createRunnerHarness();
    h.ports.slots.providers = () => Promise.resolve({ fast: 'a', careful: 'a' });
    const row = h.job(2);
    await h.run(row);
    h.ports.slots.providers = () => Promise.resolve({ fast: 'b', careful: 'b' });
    await h.run(row);
    expect(h.featureState.runs.filter((run) => run.step === 'text')).toHaveLength(1);
  });
});

/** The three-step fake, its text step also saving a note no other step needs. */
function withNote(shared: AiStep['shared'] | undefined, reads: { names: unknown[]; assembled: unknown[] }) {
  return (state: FakeFeatureState): AiFeature<FakeSubject, unknown> => {
    const feature = createFakeAiFeature(state);
    const [text, names, summary] = feature.steps as [AiStep<FakeSubject>, AiStep<FakeSubject>, AiStep<FakeSubject>];
    const noted: AiStep<FakeSubject> = {
      ...text,
      get version() {
        return state.versions.text;
      },
      run: async (ctx, unit) => ({ ...((await text.run(ctx, unit)) as object), note: `version ${state.versions.text}` }),
      ...(shared ? { shared } : {}),
    };
    const reading: AiStep<FakeSubject> = {
      ...names,
      run: (ctx, unit) => {
        reads.names.push((ctx.results('text').get('book') as { note?: string }).note);
        return names.run(ctx, unit);
      },
    };
    return {
      ...feature,
      steps: [noted, reading, summary],
      assemble: (ctx) => {
        reads.assembled.push((ctx.results('text').get('book') as { note?: string }).note);
        return feature.assemble(ctx);
      },
    };
  };
}

const passagesOnly = (result: unknown) => ({ passages: (result as { passages: unknown }).passages });

describe('AiJobRunner with a step that shares part of its result', () => {
  it('runs the steps after it again when anything in a whole result changes', async () => {
    const h = createRunnerHarness(withNote(undefined, { names: [], assembled: [] }));
    const row = h.job(3);
    await h.run(row);
    h.featureState.versions.text = 2;
    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(6);
  });

  it('keeps the steps after it when only what it does not share changed', async () => {
    const reads = { names: [] as unknown[], assembled: [] as unknown[] };
    const h = createRunnerHarness(withNote(passagesOnly, reads));
    const row = h.job(3);
    await h.run(row);
    h.featureState.versions.text = 2;
    expect((await h.run(row)).kind).toBe('completed');
    expect(h.featureState.runs.filter((run) => run.step === 'text')).toHaveLength(2);
    expect(h.client.calls).toHaveLength(4);
    expect(stepEvents(h, 'step_finished', 'names').at(-1)).toMatchObject({ units: 3, reused: 3 });
    expect(reads.assembled).toEqual(['version 1', 'version 2']);
  });

  it('gives the steps after it the shared part only, so none can read what would not run it again', async () => {
    const reads = { names: [] as unknown[], assembled: [] as unknown[] };
    const h = createRunnerHarness(withNote(passagesOnly, reads));
    await h.run(h.job(2));
    expect(reads.names).toEqual([undefined, undefined]);
    expect(reads.assembled).toEqual(['version 1']);
  });

  it('still runs them again when the shared part changes', async () => {
    const h = createRunnerHarness(withNote(passagesOnly, { names: [], assembled: [] }));
    const row = h.job(3);
    await h.run(row);
    h.featureState.subjects.get(String(row.subjectRef.fileId))!.passages[1] = 'Passage 1 names Person9 and Place9.';
    await h.run(row);
    expect(h.client.callsFor('fast')).toHaveLength(6);
  });

  it('hands a step the same shared objects on every read', async () => {
    const seen: unknown[] = [];
    const h = createRunnerHarness((state) => {
      const feature = withNote(passagesOnly, { names: [], assembled: [] })(state);
      const names = feature.steps[1]!;
      feature.steps[1] = {
        ...names,
        fingerprint: (ctx, unit) => {
          seen.push(ctx.results('text').get('book'));
          return names.fingerprint(ctx, unit);
        },
      };
      return feature;
    });
    await h.run(h.job(3));
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(1);
  });
});

describe('AiJobRunner with a subject whose key changed', () => {
  /** The fake with a text step like a real one: its fingerprint is the subject's key, which its result also carries. */
  const keyed = (state: FakeFeatureState): AiFeature<FakeSubject, unknown> => {
    const feature = createFakeAiFeature(state);
    const text = feature.steps[0]!;
    feature.steps[0] = {
      ...text,
      fingerprint: (ctx) => ctx.subject.key,
      run: async (ctx, unit) => ({ ...((await text.run(ctx, unit)) as object), key: ctx.subject.key }),
      shared: passagesOnly,
    };
    return feature;
  };

  it('reuses every unit moved to the new key when the text reads the same under it', async () => {
    const h = createRunnerHarness(keyed);
    const before = h.job(3);
    await h.run(before);
    const after = h.job(3);
    for (const [key, value] of [...h.cache]) h.cache.set(key.replace(`${before.subjectKey}|`, `${after.subjectKey}|`), value);

    expect((await h.run(after)).kind).toBe('completed');
    expect(h.featureState.runs.filter((run) => run.step === 'text')).toHaveLength(2);
    expect(h.client.calls).toHaveLength(4);
    expect(stepEvents(h, 'step_finished', 'names').at(-1)).toMatchObject({ units: 3, reused: 3, calls: 0 });
  });
});

describe('AiJobRunner step usage', () => {
  it('reports what each model step was billed, with what the provider cache read and wrote', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const h = createRunnerHarness();
    h.client.handler = (request) =>
      request.slot === 'fast'
        ? defaultAnswer(request, { input: 1000, output: 50, reasoning: 5, cached: 600, cacheWrite: 300 })
        : defaultAnswer(request, { input: 400, output: 80 });
    const row = h.job(3);
    await h.run(row);

    expect(stepEvents(h, 'step_finished', 'names')).toEqual([
      {
        units: 3,
        reused: 0,
        skipped: 0,
        coverage: 1,
        calls: 3,
        inputTokens: 3000,
        cachedTokens: 1800,
        cacheWriteTokens: 900,
        outputTokens: 150,
        reasoningTokens: 15,
      },
    ]);
    // A provider that reports no cache writes leaves them unknown, not zero.
    expect(stepEvents(h, 'step_finished', 'summary')).toEqual([
      expect.objectContaining({ calls: 1, inputTokens: 400, cachedTokens: 0, cacheWriteTokens: null, outputTokens: 80 }),
    ]);
    // A step that runs code only has no usage to report.
    expect(stepEvents(h, 'step_finished', 'text')).toEqual([{ units: 1, reused: 0, skipped: 0, coverage: 1 }]);

    const lines = log.mock.calls.map(([message]) => String(message)).filter((message) => message.startsWith('[ai_jobs.step] [end]'));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(
      new RegExp(
        `^\\[ai_jobs\\.step\\] \\[end\\] jobId=${row.id} step=names durationMs=\\d+ units=3 reused=0 skipped=0 calls=3 inputTokens=3000 cachedTokens=1800 cacheWriteTokens=900 outputTokens=150 reasoningTokens=15 - step finished$`,
      ),
    );
    expect(lines[2]).toContain('step=summary');
    expect(lines[2]).toContain('cacheWriteTokens=unreported');
    expect(lines[0]).toMatch(/step=text durationMs=\d+ units=1 reused=0 skipped=0 - step finished$/);
    log.mockRestore();
  });

  it('reports no calls for a step whose units all came from the step cache', async () => {
    const h = createRunnerHarness();
    const row = h.job(2);
    await h.run(row);
    await h.run(row);
    expect(stepEvents(h, 'step_finished', 'names').at(-1)).toMatchObject({ reused: 2, calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
  });

  it('counts what a request was billed before it failed', async () => {
    const h = createRunnerHarness();
    h.client.handler = (request) => {
      if (request.slot === 'careful') return defaultAnswer(request);
      const error = new AiError('invalid-json');
      error.spent = { input: 700, output: 30, cached: 200 };
      throw error;
    };
    await h.run(h.job(1));
    expect(stepEvents(h, 'step_finished', 'names')).toEqual([
      expect.objectContaining({ skipped: 1, calls: 1, inputTokens: 700, cachedTokens: 200, outputTokens: 30 }),
    ]);
  });

  it('puts on record what a step was billed when it stops before its last unit', async () => {
    const h = createRunnerHarness();
    let calls = 0;
    h.client.handler = (request) =>
      ++calls > 2 ? Promise.reject(new AiError('quota')) : defaultAnswer(request, { input: 500, output: 10, cached: 100 });
    expect(await h.run(h.job(6))).toMatchObject({ kind: 'paused', reason: 'quota' });
    expect(stepEvents(h, 'step_finished', 'names')).toEqual([]);
    expect(stepEvents(h, 'step_stopped', 'names')).toEqual([
      { calls: 2, inputTokens: 1000, cachedTokens: 200, cacheWriteTokens: null, outputTokens: 20, reasoningTokens: 0 },
    ]);
  });

  it('puts it on record as well when a person stops the job while the step runs', async () => {
    const h = createRunnerHarness();
    const controller = new AbortController();
    let calls = 0;
    h.client.handler = (request) => {
      if (++calls === 2) controller.abort();
      return defaultAnswer(request, { input: 500, output: 10, cached: 100 });
    };
    expect(await h.run(h.job(6), controller)).toMatchObject({ kind: 'stopped' });
    const stopped = stepEvents(h, 'step_stopped', 'names');
    expect(stopped).toHaveLength(1);
    const sent = (stopped[0] as { calls: number }).calls;
    expect(stopped[0]).toMatchObject({ cachedTokens: 100 * sent });
    expect(sent).toBeGreaterThanOrEqual(1);
  });

  it('records nothing for a stopped step that sent no request', async () => {
    const h = createRunnerHarness();
    h.client.handler = () => Promise.reject(new AiError('quota'));
    await h.run(h.job(2));
    expect(h.events.filter((event) => event.code === 'step_stopped')).toEqual([]);
  });
});
