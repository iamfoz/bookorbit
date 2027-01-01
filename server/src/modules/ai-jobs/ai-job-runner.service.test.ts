import { gunzipSync } from 'zlib';

import type { AiFeature } from './ai-feature';
import { allowedMissing, type AiRunOutcome } from './ai-job-runner.service';
import { AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS, AI_JOBS_STATE_CHECK_MS, AI_JOBS_STORAGE_RETRY_DELAYS_MS } from './ai-jobs.constants';
import { AiError, type AiRequest } from './ai-jobs.ports';
import { hoursAround } from './testing/allowed-hours';
import { defaultAnswer, hangUntilAborted, type FakeArtifact } from './testing/fake-ai-feature';
import { createRunnerHarness } from './testing/in-memory-ai-jobs';

describe('AiJobRunner', () => {
  it('runs every step and assembles a gzipped artifact in the newest format', async () => {
    const h = createRunnerHarness();
    const row = h.job(3);
    const outcome = await h.run(row);
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;
    const artifact = JSON.parse(gunzipSync(outcome.artifact.payload).toString()) as FakeArtifact;
    expect(artifact).toEqual({
      format: 2,
      names: ['Person0', 'Place0', 'Person1', 'Place1', 'Person2', 'Place2'],
      summary: expect.stringContaining('Person0'),
      coverage: 1,
    });
    expect(outcome.artifact).toMatchObject({
      format: 2,
      generation: 1,
      coverage: 1,
      pipeline: h.feature.pipeline,
      size: outcome.artifact.payload.length,
    });
    expect(outcome.artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(outcome.artifact.models).toEqual(h.portsState.models);
    expect(h.jobState.models).toEqual(h.portsState.models);
    expect(h.portsState.reserved.has(row.id)).toBe(true);
  });

  it("stores the artifact under the subject's pipeline for a feature that names one per subject", async () => {
    const h = createRunnerHarness();
    (h.feature as AiFeature).pipelineFor = (subject) => `own-${subject.key}`;
    const row = h.job(2);
    const outcome = await h.run(row);
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;
    expect(outcome.artifact.pipeline).toBe(`own-${row.subjectKey}`);
    expect(outcome.artifact.pipeline).not.toBe(h.feature.pipeline);
  });

  it('sends each request on the step slot for the job, and records its usage', async () => {
    const h = createRunnerHarness();
    const row = h.job(2);
    await h.run(row);
    expect(h.client.calls.map((call) => [call.slot, call.feature, call.jobId])).toEqual([
      ['fast', h.feature.id, row.id],
      ['fast', h.feature.id, row.id],
      ['careful', h.feature.id, row.id],
    ]);
    expect(h.client.calls.every((call) => call.signal instanceof AbortSignal)).toBe(true);
    expect(h.client.calls.map((call) => call.use?.model)).toEqual(['fast-model', 'fast-model', 'careful-model']);
    expect(h.portsState.reservations).toEqual([{ jobId: row.id, feature: h.feature.id, amount: 0.01 }]);
    expect(h.jobState.usage).toEqual({ tokens: 360, costMicros: 300 });
    expect(h.saves.find((save) => save.step === 'names')).toBeDefined();
  });

  it("sends a step on the slot it gives the subject, and times and caches its units under that slot's model", async () => {
    const h = createRunnerHarness();
    const step = h.feature.steps.find((item) => item.id === 'names')!;
    step.slotFor = (subject) => (subject.passages.length === 2 ? 'careful' : 'fast');
    h.client.handler = (request) =>
      defaultAnswer(
        request.jobId && request.schema && 'names' in (request.schema as { properties: object }).properties ? { ...request, slot: 'fast' } : request,
      );
    const row = h.job(2);
    const outcome = await h.run(row);
    expect(h.client.calls.map((call) => [call.slot, call.use?.model])).toEqual(Array(3).fill(['careful', 'careful-model']));
    expect(outcome.kind === 'completed' && outcome.timings.map(({ step: id, model }) => [id, model])).toEqual([
      ['names', 'careful-model'],
      ['summary', 'careful-model'],
    ]);

    h.client.calls.length = 0;
    step.slotFor = () => 'fast';
    await h.run(row);
    expect(h.client.calls.filter((call) => call.slot === 'fast')).toHaveLength(2);

    h.client.calls.length = 0;
    await h.run(h.job(3));
    expect(h.client.calls.map((call) => call.slot)).toEqual(['fast', 'fast', 'fast', 'careful']);
  });

  it('reports progress per step', async () => {
    const h = createRunnerHarness();
    await h.run(h.job(3));
    expect(h.jobState.progress.at(-1)).toEqual({ phase: 'summary', done: 1, total: 1 });
    expect(h.jobState.progress).toContainEqual({ phase: 'names', done: 3, total: 3 });
  });

  it('reuses every cached unit on a second run of the same job', async () => {
    const h = createRunnerHarness();
    const row = h.job(4);
    await h.run(row);
    const calls = h.client.calls.length;
    const runs = h.featureState.runs.length;
    const outcome = await h.run(row);
    expect(outcome.kind).toBe('completed');
    expect(h.client.calls).toHaveLength(calls);
    expect(h.featureState.runs).toHaveLength(runs);
    expect(h.events.filter((event) => event.code === 'step_finished').at(-1)?.data).toMatchObject({ reused: 1 });
  });

  it('times each model step on the units it sent itself, for the worker to save once the job completes', async () => {
    const h = createRunnerHarness();
    const row = h.job(3);
    const first = await h.run(row);
    if (first.kind !== 'completed') throw new Error(`expected completed, got ${first.kind}`);
    expect(first.timings).toEqual([
      {
        feature: h.feature.id,
        step: 'names',
        connectionId: 1,
        model: 'fast-model',
        effort: null,
        units: 3,
        lanes: 3,
        durationMs: expect.any(Number),
        jobId: row.id,
      },
      {
        feature: h.feature.id,
        step: 'summary',
        connectionId: 1,
        model: 'careful-model',
        effort: null,
        units: 1,
        lanes: 1,
        durationMs: expect.any(Number),
        jobId: row.id,
      },
    ]);
    // A second run reuses every unit, so it has nothing to time.
    const second = await h.run(row);
    expect(second.kind === 'completed' && second.timings).toEqual([]);
  });

  it('keeps the models a job recorded, even after a slot changes', async () => {
    const h = createRunnerHarness();
    const recorded = { fast: { connectionId: 9, model: 'old-fast' }, careful: { connectionId: 9, model: 'old-careful' } };
    const outcome = await h.run(h.job(2, { models: recorded }));
    expect(outcome.kind === 'completed' && outcome.artifact.models).toEqual(recorded);
    expect(h.jobState.models).toBeNull();
  });

  it('stops without an outcome once the job is no longer its to run', async () => {
    const h = createRunnerHarness();
    h.jobState.running = false;
    expect(await h.run(h.job(2))).toEqual({ kind: 'stopped' });
  });

  it('stops at once when its signal aborts mid-request', async () => {
    const h = createRunnerHarness();
    h.client.handler = (request) => hangUntilAborted(request);
    const controller = new AbortController();
    const pending = h.run(h.job(3), controller);
    await vi.waitFor(() => expect(h.client.calls.length).toBeGreaterThan(0));
    controller.abort();
    expect(await pending).toEqual({ kind: 'stopped' });
    expect(h.saves.filter((save) => save.step === 'names')).toHaveLength(0);
  });

  it('fails with error, naming the step, for an unexpected exception', async () => {
    const h = createRunnerHarness();
    h.client.handler = (request) => (request.slot === 'careful' ? Promise.reject(new Error('boom')) : defaultAnswer(request));
    expect(await h.run(h.job(2))).toEqual({ kind: 'failed', reason: 'error', detail: 'boom', step: 'summary' });
  });

  it('fails with error for an AiError code it does not know', async () => {
    const h = createRunnerHarness();
    h.client.handler = () => Promise.reject(new AiError('something-new'));
    expect(await h.run(h.job(2))).toMatchObject({ kind: 'failed', reason: 'error', step: 'names' });
  });

  it('fails when a step produces a unit id twice or one that is too long', async () => {
    const h = createRunnerHarness();
    const names = h.feature.steps[1]!;
    const original = names.units;
    names.units = () => [{ id: 'p0' }, { id: 'p0' }];
    expect(await h.run(h.job(2))).toMatchObject({ kind: 'failed', reason: 'error', step: 'names' });
    names.units = () => [{ id: 'x'.repeat(65) }];
    expect(await h.run(h.job(2))).toMatchObject({ kind: 'failed', reason: 'error', step: 'names' });
    names.units = original;
  });
});

describe('AiJobRunner with a used-up quota', () => {
  it('does not start while a model it needs waits on a quota, and sends nothing', async () => {
    const h = createRunnerHarness();
    h.portsState.health = 'quota';
    expect(await h.run(h.job(3))).toMatchObject({ kind: 'paused', reason: 'quota' });
    expect(h.client.calls).toHaveLength(0);
  });

  it('keeps the units that finished before the quota ran out, for the run after the reset', async () => {
    const h = createRunnerHarness();
    let calls = 0;
    const answer = h.client.handler;
    h.client.handler = (request) => (++calls > 2 ? Promise.reject(new AiError('quota')) : answer(request));
    expect(await h.run(h.job(6))).toMatchObject({ kind: 'paused', reason: 'quota' });
    expect(h.saves.filter((save) => save.value.outcome === 'ok').length).toBeGreaterThanOrEqual(2);
  });
});

describe('AiJobRunner when the allowed hours end', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('keeps what finished, sends no more, and picks up from there in the next hours', async () => {
    const h = createRunnerHarness();
    const row = h.job(4);
    h.portsState.settings.allowedHours = hoursAround(-60, 10);
    h.client.handler = (request) => {
      if (request.user.startsWith('Passage 3')) pass(11 * 60_000);
      return defaultAnswer(request);
    };
    expect(await h.run(row)).toEqual({ kind: 'outside-hours' });
    expect(h.client.callsFor('fast')).toHaveLength(4);
    expect(h.client.callsFor('careful')).toHaveLength(0);
    expect(h.saves.filter((save) => save.step === 'names')).toHaveLength(4);

    pass(23 * 60 * 60_000);
    expect((await h.run(row)).kind).toBe('completed');
    expect(h.client.callsFor('fast')).toHaveLength(4);
    expect(h.client.callsFor('careful')).toHaveLength(1);
  });

  it('lets a unit that has sent a request send the rest of them', async () => {
    const h = createRunnerHarness();
    const row = h.job(1);
    h.featureState.subjects.get(String(row.subjectRef.fileId))!.passages = ['Person0 met Place0. '.repeat(200)];
    h.portsState.settings.allowedHours = hoursAround(-60, 10);
    h.client.handler = (request) => {
      if (h.client.calls.length > 1) return defaultAnswer(request);
      pass(11 * 60_000);
      throw new AiError('too-long');
    };
    expect(await h.run(row)).toEqual({ kind: 'outside-hours' });
    expect(h.client.callsFor('fast')).toHaveLength(3);
    expect(h.saves.filter((save) => save.step === 'names')).toEqual([expect.objectContaining({ value: expect.objectContaining({ outcome: 'ok' }) })]);
  });

  it('hears hours that change while it runs', async () => {
    const h = createRunnerHarness();
    h.client.handler = (request) => {
      h.portsState.settings.allowedHours = hoursAround(60, 120);
      pass(AI_JOBS_STATE_CHECK_MS);
      return defaultAnswer(request);
    };
    expect(await h.run(h.job(2))).toEqual({ kind: 'outside-hours' });
    expect(h.client.callsFor('careful')).toHaveLength(0);
  });

  it('finishes a job that has no request left to send', async () => {
    const h = createRunnerHarness();
    h.portsState.settings.allowedHours = hoursAround(-60, 10);
    h.client.handler = (request) => {
      if (request.slot === 'careful') pass(11 * 60_000);
      return defaultAnswer(request);
    };
    expect((await h.run(h.job(2))).kind).toBe('completed');
  });
});

describe('AiJobRunner when its own requests keep ending provider-down', () => {
  it('counts a run whose model steps finished no unit as stalled, even when a code step did', async () => {
    const h = createRunnerHarness();
    h.client.handler = () => Promise.reject(new AiError('provider-down', 'The provider did not answer in time'));
    expect(await h.run(h.job(3))).toEqual({ kind: 'paused', reason: 'provider-down', detail: 'The provider did not answer in time', stalled: true });
  });

  it('fails provider-down, naming the step, on the last stalled run the limit allows', async () => {
    const h = createRunnerHarness();
    h.client.handler = () => Promise.reject(new AiError('provider-down', 'The provider did not answer in time'));
    expect(await h.run(h.job(3, { stalledRuns: AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS - 1 }))).toEqual({
      kind: 'failed',
      reason: 'provider-down',
      detail: `The provider failed this job's requests on ${AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS} runs in a row`,
      step: 'names',
    });
  });

  it('does not count a run that finished a unit first, and starts the count over once', async () => {
    const h = createRunnerHarness();
    let calls = 0;
    const answer = h.client.handler;
    h.client.handler = (request) => (++calls > 2 ? Promise.reject(new AiError('provider-down')) : answer(request));
    const outcome = await h.run(h.job(6, { stalledRuns: AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS - 1 }));
    expect(outcome).toMatchObject({ kind: 'paused', reason: 'provider-down' });
    expect(outcome).not.toHaveProperty('stalled');
    expect(h.jobState.stalledCleared).toBe(1);
  });

  it('leaves the count alone while the job has none', async () => {
    const h = createRunnerHarness();
    expect(await h.run(h.job(3))).toMatchObject({ kind: 'completed' });
    expect(h.jobState.stalledCleared).toBe(0);
  });

  it('does not count units reused from the cache as progress', async () => {
    const h = createRunnerHarness();
    const answer = h.client.handler;
    h.client.handler = (request) => (request.slot === 'careful' ? Promise.reject(new AiError('provider-down')) : answer(request));
    const row = h.job(3);
    expect(await h.run(row)).not.toHaveProperty('stalled');
    expect(await h.run(row)).toMatchObject({ kind: 'paused', reason: 'provider-down', stalled: true });
  });

  it('does not count a pause from the check before any request, even at the limit', async () => {
    const h = createRunnerHarness();
    h.portsState.health = 'provider-down';
    const outcome = await h.run(h.job(3, { stalledRuns: AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS - 1 }));
    expect(outcome).toMatchObject({ kind: 'paused', reason: 'provider-down' });
    expect(outcome).not.toHaveProperty('stalled');
    expect(h.client.calls).toHaveLength(0);
  });
});

describe('AiJobRunner outcomes for each client answer', () => {
  it.each(['off', 'slot-empty', 'budget', 'provider-auth', 'model-missing', 'provider-down', 'quota'] as const)(
    'pauses %s without leaving any unit out',
    async (code) => {
      const h = createRunnerHarness();
      h.client.handler = () => Promise.reject(new AiError(code));
      expect(await h.run(h.job(3))).toMatchObject({ kind: 'paused', reason: code });
      expect(h.saves.filter((save) => save.value.outcome === 'skipped')).toHaveLength(0);
    },
  );

  it.each([
    ['a refusal', 'refused', false, (request: AiRequest) => ({ ...defaultAnswer(request), finish: 'refused' as const, json: undefined })],
    ['a filter', 'filtered', false, (request: AiRequest) => ({ ...defaultAnswer(request), finish: 'filtered' as const, json: undefined })],
    ['invalid JSON after the repair retry', 'invalid-json', true, () => Promise.reject(new AiError('invalid-json'))],
    ['a reply cut short at the split floor', 'too-long', false, () => Promise.reject(new AiError('too-long'))],
  ])('leaves a unit out for %s, records why, and counts it against coverage', async (_label, reason, retry, answer) => {
    const h = createRunnerHarness();
    h.client.handler = (request) => (request.user.startsWith('Passage 0 ') ? answer(request) : defaultAnswer(request));
    const outcome = await h.run(h.job(10));
    expect(outcome).toMatchObject({ kind: 'completed', artifact: { coverage: 0.9 } });
    // A cause another try can fix is marked, so a job that starts afresh asks again.
    expect(h.saves.filter((save) => save.value.outcome === 'skipped')).toStrictEqual([
      expect.objectContaining({ step: 'names', unit: 'p0', value: { outcome: 'skipped', reason, ...(retry ? { retry: true } : {}) } }),
    ]);
    expect(h.events).toContainEqual({ code: 'unit_skipped', step: 'names', data: { unit: 'p0', reason } });
  });

  it('counts what a failed request was billed, so the over-estimate pause sees it', async () => {
    const h = createRunnerHarness();
    const billed = Object.assign(new AiError('too-long'), { spent: { input: 1000, output: 9000, cost: 0.05 } });
    h.client.handler = (request) => (request.user.startsWith('Passage 0 ') ? Promise.reject(billed) : defaultAnswer(request));
    expect(await h.run(h.job(10))).toMatchObject({ kind: 'paused', reason: 'over-estimate' });
    expect(h.jobState.usage).toEqual({ tokens: 10_000 + 9 * 120, costMicros: 50_000 + 9 * 100 });
  });

  it('fails low-coverage, naming the step, below 90% of its units', async () => {
    const h = createRunnerHarness();
    h.client.handler = (request) =>
      /^Passage [01] /.test(request.user) ? { ...defaultAnswer(request), finish: 'refused', json: undefined } : defaultAnswer(request);
    expect(await h.run(h.job(10))).toEqual({
      kind: 'failed',
      reason: 'low-coverage',
      detail: 'Step names finished 8 of 10 units',
      step: 'names',
    });
    expect(h.client.callsFor('careful')).toHaveLength(0);
  });

  it('neither fails nor lowers coverage for units an optional step could not finish', async () => {
    const h = createRunnerHarness();
    const names = h.feature.steps.find((step) => step.id === 'names');
    if (!names) throw new Error('expected a names step');
    names.optional = true;
    h.client.handler = (request) =>
      /^Passage [0-4] /.test(request.user) ? { ...defaultAnswer(request), finish: 'refused', json: undefined } : defaultAnswer(request);
    const outcome = await h.run(h.job(10));
    expect(outcome).toMatchObject({ kind: 'completed', artifact: { coverage: 1 } });
    expect(h.events).toContainEqual(
      expect.objectContaining({ code: 'step_finished', step: 'names', data: expect.objectContaining({ coverage: 0.5 }) }),
    );
  });

  it('stops for a cancelled request, and fails error for a bad request', async () => {
    const h = createRunnerHarness();
    h.client.handler = () => Promise.reject(new AiError('cancelled'));
    expect(await h.run(h.job(2))).toEqual({ kind: 'stopped' });
    h.client.handler = () => Promise.reject(new AiError('bad-request', 'unsupported parameter'));
    expect(await h.run(h.job(2))).toMatchObject({ kind: 'failed', reason: 'error', detail: 'unsupported parameter', step: 'names' });
  });

  it("carries the provider's words when a provider refused the request", async () => {
    const h = createRunnerHarness();
    const refusal = Object.assign(new Error('The provider refused the request: Invalid value'), {
      name: 'AiError',
      code: 'bad-request',
      details: { providerMessage: 'Invalid value' },
    });
    h.client.handler = () => Promise.reject(refusal);
    expect(await h.run(h.job(2))).toMatchObject({ kind: 'failed', reason: 'error', step: 'names', providerMessage: 'Invalid value' });
    h.client.handler = () => Promise.reject(new AiError('bad-request', 'unsupported parameter'));
    expect(await h.run(h.job(2))).not.toHaveProperty('providerMessage');
  });
});

describe('AiJobRunner and units left out for a cause another try can fix', () => {
  const sentFor = (h: ReturnType<typeof createRunnerHarness>, passage: number) =>
    h.client.calls.filter((call) => call.user.startsWith(`Passage ${passage} `)).length;

  it.each([
    ['a reply it could not read', 'invalid-json'],
    ['a request that timed out with the larger allowance', 'too-long'],
  ])('asks again on the next run after %s failed a one-unit step, and completes', async (_label, code) => {
    const h = createRunnerHarness();
    const row = h.job(3);
    h.client.handler = (request) => (request.slot === 'careful' ? Promise.reject(new AiError(code)) : defaultAnswer(request));
    expect(await h.run(row)).toMatchObject({ kind: 'failed', reason: 'low-coverage', step: 'summary' });

    h.client.handler = defaultAnswer;
    expect(await h.run(row)).toMatchObject({ kind: 'completed', artifact: { coverage: 1 } });
    expect(h.client.callsFor('careful')).toHaveLength(2);
    expect(h.client.callsFor('fast')).toHaveLength(3);
  });

  it('sends a unit of a parallel step again on the next run, and the answer raises the coverage', async () => {
    const h = createRunnerHarness();
    const row = h.job(10);
    h.client.handler = (request) => (request.user.startsWith('Passage 0 ') ? Promise.reject(new AiError('invalid-json')) : defaultAnswer(request));
    expect(await h.run(row)).toMatchObject({ kind: 'completed', artifact: { coverage: 0.9 } });

    h.client.handler = defaultAnswer;
    expect(await h.run(row)).toMatchObject({ kind: 'completed', artifact: { coverage: 1 } });
    expect(sentFor(h, 0)).toBe(2);
    expect(sentFor(h, 1)).toBe(1);
  });

  it.each([
    ['a reply it could not read', () => Promise.reject(new AiError('invalid-json'))],
    ['a bad request', () => Promise.reject(Object.assign(new Error('The provider refused the request'), { name: 'AiError', code: 'bad-request' }))],
  ])('keeps a unit left out for %s when the same job goes on after a pause, so later steps keep their saved units', async (_label, answer) => {
    const h = createRunnerHarness();
    const row = h.job(10);
    h.client.handler = (request) => {
      if (request.slot === 'careful') return Promise.reject(new AiError('provider-down'));
      return request.user.startsWith('Passage 0 ') ? answer() : defaultAnswer(request);
    };
    expect(await h.run(row)).toMatchObject({ kind: 'paused', reason: 'provider-down' });

    h.client.handler = defaultAnswer;
    expect(await h.run({ ...row, phase: 'summary' })).toMatchObject({ kind: 'completed', artifact: { coverage: 0.9 } });
    expect(sentFor(h, 0)).toBe(1);
    expect(h.client.callsFor('fast')).toHaveLength(10);

    expect(await h.run(row)).toMatchObject({ kind: 'completed', artifact: { coverage: 1 } });
    expect(sentFor(h, 0)).toBe(2);
  });

  it('replaces a skip an earlier version cached with the answer a later run gets', async () => {
    const h = createRunnerHarness();
    const row = h.job(10);
    await h.run(row);
    const key = [...h.cache.keys()].find((entry) => entry.includes('|names|p0|'));
    if (!key) throw new Error('expected a cached names unit');
    h.cache.set(key, { outcome: 'skipped', reason: 'invalid-json', generation: 1 });

    expect(await h.run(row)).toMatchObject({ kind: 'completed', artifact: { coverage: 1 } });
    expect(sentFor(h, 0)).toBe(2);
    expect(h.cache.get(key)).toMatchObject({ outcome: 'ok' });
  });

  it('keeps a unit the provider refused cached, and does not send it again', async () => {
    const h = createRunnerHarness();
    const row = h.job(10);
    h.client.handler = (request) =>
      request.user.startsWith('Passage 0 ') ? { ...defaultAnswer(request), finish: 'refused', json: undefined } : defaultAnswer(request);
    await h.run(row);
    h.client.handler = defaultAnswer;
    expect(await h.run(row)).toMatchObject({ kind: 'completed', artifact: { coverage: 0.9 } });
    expect(sentFor(h, 0)).toBe(1);
  });
});

describe('AiJobRunner coverage on short books', () => {
  const refuse = (pattern: RegExp) => (request: AiRequest) =>
    pattern.test(request.user) ? { ...defaultAnswer(request), finish: 'refused' as const, json: undefined } : defaultAnswer(request);

  it('completes a step of a few units that missed one, reporting the real coverage', async () => {
    const h = createRunnerHarness();
    h.client.handler = refuse(/^Passage 0 /);
    expect(await h.run(h.job(5))).toMatchObject({ kind: 'completed', artifact: { coverage: 0.8 } });
  });

  it('still fails a short step that missed two units', async () => {
    const h = createRunnerHarness();
    h.client.handler = refuse(/^Passage [01] /);
    expect(await h.run(h.job(5))).toMatchObject({ kind: 'failed', reason: 'low-coverage', detail: 'Step names finished 3 of 5 units' });
  });

  it('gives a step too small to spare a unit no allowance', async () => {
    const h = createRunnerHarness();
    h.client.handler = refuse(/^Passage 0 /);
    expect(await h.run(h.job(2))).toMatchObject({ kind: 'failed', reason: 'low-coverage', step: 'names' });
  });

  it.each([
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 1],
    [9, 1],
    [10, 1],
    [19, 1],
    [20, 2],
    [70, 7],
    [1000, 100],
  ])('lets a step of %s units miss %s', (units, missing) => {
    expect(allowedMissing(units)).toBe(missing);
  });
});

describe('AiJobRunner when only skipped units end before the provider goes down', () => {
  const skipThenDown = (request: AiRequest) =>
    request.user.startsWith('Passage 0 ')
      ? { ...defaultAnswer(request), finish: 'refused' as const, json: undefined }
      : Promise.reject(new AiError('provider-down', 'The provider did not answer in time'));

  it('counts the run as stalled, and leaves the stalled-run count alone', async () => {
    const h = createRunnerHarness();
    h.client.handler = skipThenDown;
    expect(await h.run(h.job(10, { stalledRuns: 1 }))).toMatchObject({ kind: 'paused', reason: 'provider-down', stalled: true });
    expect(h.saves.filter((save) => save.value.outcome === 'skipped')).toHaveLength(1);
    expect(h.jobState.stalledCleared).toBe(0);
  });

  it('fails provider-down on the last stalled run the limit allows', async () => {
    const h = createRunnerHarness();
    h.client.handler = skipThenDown;
    expect(await h.run(h.job(10, { stalledRuns: AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS - 1 }))).toMatchObject({
      kind: 'failed',
      reason: 'provider-down',
    });
  });
});

describe('AiJobRunner when the provider refuses one unit as a bad request', () => {
  const refusal = () =>
    Object.assign(new Error('The provider refused the request: Content rejected'), {
      name: 'AiError',
      code: 'bad-request',
      details: { providerMessage: 'Content rejected' },
    });
  const badFor = (pattern: RegExp) => (request: AiRequest) => (pattern.test(request.user) ? Promise.reject(refusal()) : defaultAnswer(request));

  it('leaves that unit out, logs the provider words, and completes on the others', async () => {
    const h = createRunnerHarness();
    h.client.handler = badFor(/^Passage 0 /);
    expect(await h.run(h.job(10))).toMatchObject({ kind: 'completed', artifact: { coverage: 0.9 } });
    expect(h.events).toContainEqual({
      code: 'unit_skipped',
      step: 'names',
      data: { unit: 'p0', reason: 'bad-request', providerMessage: 'Content rejected' },
    });
    expect(h.client.callsFor('fast')).toHaveLength(10);
  });

  it('sends the unit again on the next run', async () => {
    const h = createRunnerHarness();
    const row = h.job(10);
    h.client.handler = badFor(/^Passage 0 /);
    await h.run(row);
    h.client.handler = defaultAnswer;
    expect(await h.run(row)).toMatchObject({ kind: 'completed', artifact: { coverage: 1 } });
  });

  it('fails the job with the provider words once more units hit it than the step may miss', async () => {
    const h = createRunnerHarness();
    h.client.handler = badFor(/^Passage [01] /);
    expect(await h.run(h.job(10))).toMatchObject({ kind: 'failed', reason: 'error', step: 'names', providerMessage: 'Content rejected' });
    expect(h.client.callsFor('careful')).toHaveLength(0);
  });
});

describe('AiJobRunner when a database write fails', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const dropped = () =>
    Object.assign(new Error('Failed query: insert into "ai_job_steps" values ($1)'), {
      cause: Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' }),
    });

  async function settle(pending: Promise<AiRunOutcome>): Promise<AiRunOutcome> {
    let outcome: AiRunOutcome | undefined;
    void pending.then((value) => (outcome = value));
    for (let round = 0; round < 200 && !outcome; round++) await vi.advanceTimersByTimeAsync(1_000);
    if (!outcome) throw new Error('the run did not end');
    return outcome;
  }

  it.each(['save', 'lookup'] as const)('tries a failed step cache %s again and completes', async (method) => {
    const h = createRunnerHarness();
    const spy = vi.spyOn(h.steps, method).mockRejectedValueOnce(dropped());
    expect(await settle(h.run(h.job(3)))).toMatchObject({ kind: 'completed', artifact: { coverage: 1 } });
    expect(spy.mock.calls.length).toBeGreaterThan(1);
    expect(h.saves.filter((save) => save.step === 'names')).toHaveLength(3);
  });

  it.each(['addUsage', 'setProgress', 'isRunningFor'] as const)('tries a failed %s again and completes', async (method) => {
    const h = createRunnerHarness();
    vi.spyOn(h.jobs, method).mockRejectedValueOnce(dropped());
    expect(await settle(h.run(h.job(3)))).toMatchObject({ kind: 'completed' });
  });

  it('fails once the write keeps failing, with a detail fit for the job log beside the raw message', async () => {
    const h = createRunnerHarness();
    const save = vi.spyOn(h.steps, 'save').mockRejectedValue(dropped());
    const outcome = await settle(h.run(h.job(3)));
    const tries = AI_JOBS_STORAGE_RETRY_DELAYS_MS.length + 1;
    expect(outcome).toEqual({
      kind: 'failed',
      reason: 'error',
      detail: 'Failed query: insert into "ai_job_steps" values ($1)',
      step: 'text',
      safeDetail: `The database failed ${tries} times in a row while saving a finished unit (ECONNRESET)`,
    });
    expect(save).toHaveBeenCalledTimes(tries);
  });

  it('stops waiting to try again once the run is aborted', async () => {
    const h = createRunnerHarness();
    vi.spyOn(h.steps, 'save').mockRejectedValue(dropped());
    const controller = new AbortController();
    const pending = h.run(h.job(3), controller);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    expect(await settle(pending)).toEqual({ kind: 'stopped' });
  });
});
