import { gunzipSync } from 'zlib';

import type { AiJobRow } from '../../db/schema';
import type { AiFeature, AiStep } from './ai-feature';
import { hashOf } from './ai-fingerprint';
import type { AiRunOutcome } from './ai-job-runner.service';
import {
  AI_JOBS_FANOUT_LANES_BESIDE_CHAIN,
  AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS,
  AI_JOBS_STATE_CHECK_MS,
  AI_JOBS_UNIT_CONCURRENCY,
} from './ai-jobs.constants';
import { AiError, type AiRequest, type AiResult } from './ai-jobs.ports';
import type { AiStepOrder } from './ai-step-plan';
import { hoursAround } from './testing/allowed-hours';
import { createFakeAiFeature, defaultAnswer, type FakeSubject } from './testing/fake-ai-feature';
import { createFakeFanFeature, FAN_STEPS, fanCall, type FanStep } from './testing/fake-fan-feature';
import { createRunnerHarness } from './testing/in-memory-ai-jobs';

type Harness = ReturnType<typeof createRunnerHarness>;

function fan(order: AiStepOrder = 'dependency', options: { dependsOn?: boolean } = {}): Harness {
  const h = createRunnerHarness((state) => createFakeFanFeature(state, options));
  h.runner.stepOrder = order;
  return h;
}

const CHAINS: readonly FanStep[] = ['lines', 'profiles', 'summaries'];
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function artifactOf(outcome: AiRunOutcome): unknown {
  if (outcome.kind !== 'completed') throw new Error(`expected completed, got ${JSON.stringify(outcome)}`);
  return JSON.parse(gunzipSync(outcome.artifact.payload).toString());
}

function finishedSteps(h: Harness): string[] {
  return h.events.filter((event) => event.code === 'step_finished').map((event) => event.step!);
}

function stepFinished(h: Harness): Record<string, unknown> {
  return Object.fromEntries(h.events.filter((event) => event.code === 'step_finished').map((event) => [event.step!, event.data]));
}

function savedUnits(h: Harness): string[] {
  return h.saves.map((save) => `${save.step}/${save.unit}/${save.fingerprint}/${JSON.stringify(save.value)}`).sort();
}

/** Answers every request after `ms`, and records which steps had requests in flight together. */
function observe(h: Harness, ms: (step: FanStep) => number = () => 2) {
  const answer = h.client.handler;
  const inFlight = new Map<FanStep, number>();
  const most = new Map<FanStep, number>();
  const together = new Set<string>();
  let mostAtOnce = 0;
  const started: { step: FanStep; unit: string; finished: string[]; besideChain: boolean }[] = [];
  h.client.handler = async (request) => {
    const call = fanCall(request);
    inFlight.set(call.step, (inFlight.get(call.step) ?? 0) + 1);
    most.set(call.step, Math.max(most.get(call.step) ?? 0, inFlight.get(call.step)!));
    const now = [...inFlight].filter(([, count]) => count > 0).map(([step]) => step);
    for (const step of now) if (step !== call.step) together.add([step, call.step].sort().join('+'));
    mostAtOnce = Math.max(
      mostAtOnce,
      [...inFlight.values()].reduce((total, count) => total + count, 0),
    );
    started.push({ ...call, finished: finishedSteps(h), besideChain: now.some((step) => CHAINS.includes(step)) });
    await tick(ms(call.step));
    inFlight.set(call.step, inFlight.get(call.step)! - 1);
    return await answer(request);
  };
  return { most, together, started, mostAtOnce: () => mostAtOnce };
}

interface Held {
  step: FanStep;
  unit: string;
  settle: (error?: Error) => void;
}

/** Holds the requests of the given steps until the test settles them, with an answer or an error. */
function hold(h: Harness, steps: readonly FanStep[]) {
  const answer = h.client.handler;
  const waiting: Held[] = [];
  let open = false;
  h.client.handler = (request) => {
    const call = fanCall(request);
    if (open || !steps.includes(call.step)) return answer(request);
    return new Promise<AiResult>((resolve, reject) => {
      const held: Held = {
        ...call,
        settle: (error) => {
          waiting.splice(waiting.indexOf(held), 1);
          if (error) reject(error);
          else resolve(answer(request));
        },
      };
      waiting.push(held);
    });
  };
  const inFlight = () => waiting.map((held) => `${held.step}/${held.unit}`).sort();
  return {
    inFlight,
    until: (...calls: string[]) => vi.waitFor(() => expect(inFlight()).toEqual([...calls].sort())),
    settle: (call: string, error?: Error) => {
      const held = waiting.find((each) => `${each.step}/${each.unit}` === call);
      if (!held) throw new Error(`${call} is not in flight: ${inFlight().join(', ')}`);
      held.settle(error);
    },
    /** Answers everything held, and holds nothing more. */
    release: () => {
      open = true;
      for (const held of [...waiting]) held.settle();
    },
  };
}

interface StepSpec {
  id: string;
  after: string[];
  units?: number;
  sequential?: boolean;
}

/** The text step, then model steps as given, each unit one request named `step/unit`. Every request is held until released. */
function pipeline(specs: readonly StepSpec[]) {
  const h = createRunnerHarness((state) => {
    const base = createFakeAiFeature(state);
    const steps = specs.map((spec): AiStep<FakeSubject> => ({
      id: spec.id,
      version: 1,
      slot: 'fast',
      dependsOn: spec.after,
      ...(spec.sequential ? { sequential: true } : {}),
      units: () => Array.from({ length: spec.units ?? 1 }, (_, index) => ({ id: `u${index}` })),
      fingerprint: (_ctx, unit) => hashOf(spec.id, unit.id),
      run: async (ctx, unit) => (await ctx.complete({ system: spec.id, user: unit.id, maxOutputTokens: 50 })).text,
    }));
    return { ...base, steps: [base.steps[0]!, ...steps], assemble: () => Promise.resolve({ format: 2 }) } as unknown as AiFeature<
      FakeSubject,
      unknown
    >;
  });
  const waiting = new Map<string, () => void>();
  let open = false;
  h.client.handler = (request) => {
    if (open) return defaultAnswer(request);
    return new Promise((resolve) => {
      const call = `${request.system}/${request.user}`;
      waiting.set(call, () => {
        waiting.delete(call);
        resolve(defaultAnswer(request));
      });
    });
  };
  return {
    h,
    inFlight: () => [...waiting.keys()].sort(),
    answer: (call: string) => waiting.get(call)!(),
    release: () => {
      open = true;
      for (const settle of [...waiting.values()]) settle();
    },
  };
}

/** The requests in flight once the review has answered: two of the fan-out beside one of each chain. */
const AFTER_REVIEW = ['ties/p0', 'ties/p1', 'lines/p0', 'profiles/p0', 'summaries/p0'];

describe('AiJobRunner steps by dependency', () => {
  it('runs steps that do not depend on one another side by side', async () => {
    const h = fan();
    const seen = observe(h);
    expect((await h.run(h.job(6))).kind).toBe('completed');
    for (const pair of ['review+summaries', 'lines+ties', 'profiles+ties', 'lines+profiles', 'profiles+summaries']) {
      expect([...seen.together]).toContain(pair);
    }
  });

  it('runs the same steps one at a time when the order is serial', async () => {
    const h = fan('serial');
    const seen = observe(h);
    expect((await h.run(h.job(6))).kind).toBe('completed');
    expect([...seen.together]).toEqual([]);
    const order = h.featureState.runs.map((run) => run.step);
    expect(order).toEqual([...order].sort((a, b) => FAN_STEPS.indexOf(a as FanStep) - FAN_STEPS.indexOf(b as FanStep)));
    expect(finishedSteps(h)).toEqual([...FAN_STEPS]);
  });

  it('starts no step before every step it depends on has finished', async () => {
    const h = fan();
    const seen = observe(h, (step) => (step === 'review' ? 20 : 2));
    expect((await h.run(h.job(5))).kind).toBe('completed');
    for (const call of seen.started) {
      const needs = h.feature.steps.find((step) => step.id === call.step)!.dependsOn;
      expect(call.finished, `${call.step}/${call.unit}`).toEqual(expect.arrayContaining(needs));
    }
    const summaries = seen.started.findIndex((call) => call.step === 'summaries');
    expect(seen.started[summaries]!.finished).not.toContain('review');
    expect(finishedSteps(h).sort()).toEqual([...FAN_STEPS].sort());
  });

  it('does not start a step whose dependency ended with too little coverage', async () => {
    const h = fan();
    const answer = h.client.handler;
    h.client.handler = (request) => (fanCall(request).step === 'review' ? Promise.reject(new AiError('invalid-json')) : answer(request));
    expect(await h.run(h.job(4))).toMatchObject({ kind: 'failed', reason: 'low-coverage', step: 'review' });
    expect(h.featureState.runs.some((run) => ['ties', 'lines', 'profiles'].includes(run.step))).toBe(false);
  });

  it('keeps a chain to one unit at a time, in order', async () => {
    const h = fan();
    const seen = observe(h);
    await h.run(h.job(6));
    for (const chain of CHAINS) {
      expect(seen.most.get(chain)).toBe(1);
      expect(h.featureState.runs.filter((run) => run.step === chain).map((run) => run.unit)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
    }
  });

  it('shares the unit lanes between the steps: all of them for a step alone, a few for a fan-out beside a chain', async () => {
    const h = fan();
    const seen = observe(h, (step) => (step === 'ties' ? 15 : 1));
    await h.run(h.job(AI_JOBS_UNIT_CONCURRENCY + 6));
    expect(seen.together.size).toBeGreaterThan(0);
    expect(seen.most.get('names')).toBe(AI_JOBS_UNIT_CONCURRENCY);
    expect(seen.mostAtOnce()).toBe(AI_JOBS_UNIT_CONCURRENCY);
    const ties = seen.started.filter((call) => call.step === 'ties');
    expect(ties.some((call) => call.besideChain)).toBe(true);
    expect(ties.some((call) => !call.besideChain)).toBe(true);
    expect(seen.most.get('ties')).toBeGreaterThan(AI_JOBS_FANOUT_LANES_BESIDE_CHAIN);
  });

  it('does not make a chain wait for the fan-out beside it', async () => {
    const h = fan();
    const held = hold(h, ['ties', 'lines', 'profiles', 'summaries']);
    const pending = h.run(h.job(8));
    await held.until(...AFTER_REVIEW);
    held.settle('lines/p0');
    await held.until('ties/p0', 'ties/p1', 'lines/p1', 'profiles/p0', 'summaries/p0');
    for (const unit of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) {
      held.settle(`lines/${unit}`);
      await vi.waitFor(() => expect(held.inFlight()).toContain(`lines/p${Number(unit.slice(1)) + 1}`));
    }
    expect(held.inFlight().filter((call) => call.startsWith('ties/'))).toEqual(['ties/p0', 'ties/p1']);
    held.release();
    expect((await pending).kind).toBe('completed');
  });

  it('starts a step that became ready during the check between rounds, without waiting for another step', async () => {
    const { h, inFlight, answer, release } = pipeline([
      { id: 'a', after: ['text'] },
      { id: 'b', after: ['text'] },
      { id: 'c', after: ['a'] },
      { id: 'd', after: ['b'] },
    ]);
    const settings = h.ports.settings;
    const get = settings.get.bind(settings);
    settings.get = async (feature) => {
      if (finishedSteps(h).includes('a') && inFlight().includes('b/u0')) {
        answer('b/u0');
        await vi.waitFor(() => expect(finishedSteps(h)).toContain('b'));
      }
      return await get(feature);
    };
    const pending = h.run(h.job(1));
    await vi.waitFor(() => expect(inFlight()).toEqual(['a/u0', 'b/u0']));
    answer('a/u0');
    await vi.waitFor(() => expect(inFlight()).toEqual(['c/u0', 'd/u0']));
    release();
    expect((await pending).kind).toBe('completed');
  });

  it('holds a fan-out to its share from its first unit when the chain beside it is declared first', async () => {
    const { h, inFlight, release } = pipeline([
      { id: 'chain', after: ['text'], units: 4, sequential: true },
      { id: 'fan', after: ['text'], units: 30 },
    ]);
    const jobs = h.jobs;
    const setProgress = jobs.setProgress.bind(jobs);
    jobs.setProgress = async (...args) => {
      await tick(5);
      return await setProgress(...args);
    };
    const pending = h.run(h.job(1));
    await vi.waitFor(() => expect(inFlight()).toContain('chain/u0'));
    await tick(20);
    expect(inFlight().filter((call) => call.startsWith('fan/'))).toHaveLength(AI_JOBS_FANOUT_LANES_BESIDE_CHAIN);
    release();
    expect((await pending).kind).toBe('completed');
  });
});

describe('AiJobRunner results by dependency and in serial order', () => {
  async function both(passages: number, change: (h: Harness) => void = () => undefined) {
    const runs: { h: Harness; outcome: AiRunOutcome }[] = [];
    for (const order of ['serial', 'dependency'] as const) {
      const h = fan(order);
      change(h);
      observe(h, (step) => (step === 'ties' ? 3 : 1));
      const outcome = await h.run(h.job(passages));
      runs.push({ h, outcome });
    }
    return runs as [{ h: Harness; outcome: AiRunOutcome }, { h: Harness; outcome: AiRunOutcome }];
  }

  it('saves the same units under the same fingerprints and assembles the same artifact', async () => {
    const [serial, byDependency] = await both(7);
    expect(savedUnits(byDependency.h)).toEqual(savedUnits(serial.h));
    expect(savedUnits(serial.h)).toHaveLength(1 + 7 + 1 + 1 + 7 * 4);
    expect(artifactOf(byDependency.outcome)).toEqual(artifactOf(serial.outcome));
    expect(stepFinished(byDependency.h)).toEqual(stepFinished(serial.h));
    expect(byDependency.outcome.kind === 'completed' && byDependency.outcome.artifact.coverage).toBe(1);
  });

  it('does so with units left out along the way, and keeps each step to its own coverage', async () => {
    const [serial, byDependency] = await both(12, (h) => {
      const answer = h.client.handler;
      h.client.handler = (request) => {
        const { step, unit } = fanCall(request);
        if (step === 'names' && unit === 'p3') return Promise.reject(new AiError('invalid-json'));
        if (step === 'ties' && unit === 'p5') return Promise.reject(new AiError('bad-request'));
        if (step === 'summaries' && unit !== 'p0') return Promise.reject(new AiError('too-long'));
        return answer(request);
      };
    });
    expect(savedUnits(byDependency.h)).toEqual(savedUnits(serial.h));
    expect(artifactOf(byDependency.outcome)).toEqual(artifactOf(serial.outcome));
    expect(stepFinished(byDependency.h)).toEqual(stepFinished(serial.h));
    expect(stepFinished(byDependency.h)).toMatchObject({
      names: { units: 12, skipped: 1, coverage: 0.917 },
      ties: { units: 12, skipped: 1, coverage: 0.917 },
      lines: { units: 12, skipped: 0, coverage: 1 },
      summaries: { units: 12, skipped: 11, coverage: 0.083 },
    });
    expect(byDependency.outcome.kind === 'completed' && byDependency.outcome.artifact.coverage).toBeCloseTo(11 / 12);
  });

  it('fails a step that misses more units than it may, as the serial order does', async () => {
    const [serial, byDependency] = await both(12, (h) => {
      const answer = h.client.handler;
      h.client.handler = (request) => {
        const { step, unit } = fanCall(request);
        return step === 'profiles' && ['p2', 'p6', 'p9'].includes(unit) ? Promise.reject(new AiError('invalid-json')) : answer(request);
      };
    });
    const failed = { kind: 'failed', reason: 'low-coverage', detail: 'Step profiles finished 9 of 12 units', step: 'profiles' };
    expect(serial.outcome).toEqual(failed);
    expect(byDependency.outcome).toEqual(failed);
  });

  it('times every model step once, with the lanes a step of its size is given', async () => {
    const [serial, byDependency] = await both(5);
    const timed = (outcome: AiRunOutcome) =>
      outcome.kind === 'completed' ? outcome.timings.map(({ step, units, lanes }) => ({ step, units, lanes })) : null;
    const byStep = (a: { step: string }, b: { step: string }) => a.step.localeCompare(b.step);
    expect(timed(byDependency.outcome)!.sort(byStep)).toEqual(timed(serial.outcome)!.sort(byStep));
    expect(timed(serial.outcome)).toContainEqual({ step: 'ties', units: 5, lanes: 5 });
    expect(timed(serial.outcome)).toContainEqual({ step: 'profiles', units: 5, lanes: 1 });
  });

  it('runs a pipeline that declares no dependency in its declared order, whatever the switch', async () => {
    const orders: { runs: string[]; saved: string[]; artifact: unknown; h: Harness }[] = [];
    for (const order of ['serial', 'dependency'] as const) {
      const h = fan(order, { dependsOn: false });
      const seen = observe(h);
      const outcome = await h.run(h.job(4));
      expect([...seen.together]).toEqual([]);
      orders.push({ runs: h.featureState.runs.map((run) => `${run.step}/${run.unit}`), saved: savedUnits(h), artifact: artifactOf(outcome), h });
    }
    expect(orders[1]!.runs).toEqual(orders[0]!.runs);
    expect(orders[1]!.saved).toEqual(orders[0]!.saved);
    expect(orders[1]!.artifact).toEqual(orders[0]!.artifact);
    expect(orders[1]!.h.jobState.progress).toEqual(orders[0]!.h.jobState.progress);
    expect(finishedSteps(orders[1]!.h)).toEqual([...FAN_STEPS]);
  });

  it('writes the same progress and events for a pipeline that is one chain of steps', async () => {
    const lists: unknown[] = [];
    for (const order of ['serial', 'dependency'] as const) {
      const h = createRunnerHarness();
      h.runner.stepOrder = order;
      await h.run(h.job(5));
      lists.push({ progress: h.jobState.progress, events: h.events, runs: h.featureState.runs.map((run) => `${run.step}/${run.unit}`) });
    }
    expect(lists[1]).toEqual(lists[0]);
  });

  it('refuses a step the results of a step it does not depend on, which the serial order lets it read', async () => {
    const outcomes: AiRunOutcome[] = [];
    for (const order of ['serial', 'dependency'] as const) {
      const h = fan(order);
      const ties = h.feature.steps.find((step) => step.id === 'ties')!;
      const run = ties.run.bind(ties);
      ties.run = (ctx, unit) => {
        ctx.results('summaries');
        return run(ctx, unit);
      };
      outcomes.push(await h.run(h.job(3)));
    }
    expect(outcomes[0]!.kind).toBe('completed');
    expect(outcomes[1]).toEqual({
      kind: 'failed',
      reason: 'error',
      detail: 'Step ties reads step summaries, which it does not depend on',
      step: 'ties',
    });
  });
});

describe('AiJobRunner when a step ends the run beside others', () => {
  const error = (code: string) => new AiError(code, `${code} happened`);

  async function underWay(passages = 4, change: Partial<AiJobRow> = {}) {
    const h = fan();
    const held = hold(h, ['ties', 'lines', 'profiles', 'summaries']);
    const row = h.job(passages, change);
    const pending = h.run(row);
    await held.until(...AFTER_REVIEW);
    return { h, held, row, pending };
  }

  it('lets the units in flight finish and saves them, starts no other, and ends once', async () => {
    const { h, held, pending } = await underWay();
    held.settle('profiles/p0', error('quota'));
    await tick(5);
    expect(held.inFlight()).toEqual(['lines/p0', 'summaries/p0', 'ties/p0', 'ties/p1']);
    let settled = false;
    void pending.then(() => (settled = true));
    for (const call of ['ties/p0', 'lines/p0', 'summaries/p0']) held.settle(call);
    await tick(5);
    expect(settled).toBe(false);
    held.settle('ties/p1');
    expect(await pending).toEqual({ kind: 'paused', reason: 'quota', detail: 'quota happened' });
    expect(held.inFlight()).toEqual([]);
    const saved = (step: string) => h.saves.filter((save) => save.step === step).map((save) => save.unit);
    expect(saved('ties').sort()).toEqual(['p0', 'p1']);
    expect(saved('lines')).toEqual(['p0']);
    expect(saved('summaries')).toEqual(['p0']);
    expect(saved('profiles')).toEqual([]);
    expect(h.featureState.runs.filter((run) => run.step === 'ties')).toHaveLength(2);
    expect(finishedSteps(h)).toEqual(['text', 'names', 'merge', 'review']);
  });

  it('picks up after the pause without asking again for a unit it saved', async () => {
    const { h, held, row, pending } = await underWay(5);
    held.settle('lines/p0');
    await held.until('ties/p0', 'ties/p1', 'lines/p1', 'profiles/p0', 'summaries/p0');
    held.settle('ties/p1', error('quota'));
    await tick(5);
    held.release();
    expect(await pending).toMatchObject({ kind: 'paused', reason: 'quota' });
    const saved = h.saves.map((save) => `${save.step}/${save.unit}`);
    expect(saved).toEqual(expect.arrayContaining(['ties/p0', 'lines/p0', 'lines/p1', 'profiles/p0', 'summaries/p0']));
    const callsBefore = h.client.calls.length;
    const runsBefore = h.featureState.runs.length;

    const resumed = await h.run({ ...row, phase: h.jobState.progress.at(-1)!.phase });
    const again = h.featureState.runs.slice(runsBefore).map((run) => `${run.step}/${run.unit}`);
    expect(again.filter((unit) => saved.includes(unit))).toEqual([]);
    expect(again).toHaveLength(4 * 5 - 5);
    expect(h.client.calls.length - callsBefore).toBe(4 * 5 - 5);
    expect(stepFinished(h)).toMatchObject({
      names: { reused: 5 },
      review: { reused: 1 },
      ties: { reused: 1 },
      lines: { reused: 2 },
      profiles: { reused: 1 },
    });

    const fresh = fan();
    expect(artifactOf(resumed)).toEqual(artifactOf(await fresh.run(fresh.job(5))));
    expect(savedUnits(h)).toEqual(savedUnits(fresh));
  });

  it.each([
    ['a failure over a pause and an outage', { lines: 'something-new', ties: 'quota', profiles: 'provider-down' }, { kind: 'failed', step: 'lines' }],
    ['the earlier declared of two steps that fail alike', { profiles: 'something-new', lines: 'something-new' }, { kind: 'failed', step: 'lines' }],
    ['a used-up quota over an outage', { ties: 'provider-down', profiles: 'quota' }, { kind: 'paused', reason: 'quota' }],
    ['a refused key over a used-up quota', { ties: 'quota', lines: 'provider-auth' }, { kind: 'paused', reason: 'provider-auth' }],
    ['a stop over everything', { ties: 'quota', lines: 'something-new', profiles: 'cancelled' }, { kind: 'stopped' }],
  ] as const)('ends as %s, whichever came first', async (_name, errors: Partial<Record<FanStep, string>>, expected) => {
    const outcomes: AiRunOutcome[] = [];
    for (const reverse of [false, true]) {
      const { held, pending } = await underWay();
      const failing = held.inFlight().filter((call) => errors[call.split('/')[0] as FanStep]);
      for (const call of reverse ? failing.reverse() : failing) {
        held.settle(call, error(errors[call.split('/')[0] as FanStep]!));
        await tick(1);
      }
      held.release();
      outcomes.push(await pending);
    }
    expect(outcomes[0]).toMatchObject(expected);
    expect(outcomes[1]).toEqual(outcomes[0]);
  });

  it('ends as the switch turned off between steps, over what a step beside it ends as', async () => {
    for (const code of ['quota', undefined]) {
      const h = fan();
      const held = hold(h, ['review', 'summaries']);
      const pending = h.run(h.job(4));
      await held.until('review/cast', 'summaries/p0');
      h.portsState.settings.enabled = false;
      held.settle('review/cast');
      await tick(5);
      if (code) held.settle('summaries/p0', error(code));
      held.release();
      expect(await pending).toEqual({ kind: 'paused', reason: 'off', detail: 'off' });
      expect(h.featureState.runs.some((run) => run.step === 'ties')).toBe(false);
      expect(h.saves.filter((save) => save.step === 'summaries')).toHaveLength(code ? 0 : 1);
    }
  });

  it('stops every step when the job is cancelled, keeping what was saved', async () => {
    const { h, held, pending } = await underWay();
    held.settle('lines/p0');
    await held.until('ties/p0', 'ties/p1', 'lines/p1', 'profiles/p0', 'summaries/p0');
    h.jobState.running = false;
    await tick(AI_JOBS_STATE_CHECK_MS);
    const calls = h.client.calls.length;
    held.settle('profiles/p0');
    await tick(5);
    held.release();
    expect(await pending).toEqual({ kind: 'stopped' });
    expect(h.client.calls).toHaveLength(calls);
    expect(h.saves.filter((save) => save.step === 'lines').map((save) => save.unit)).toEqual(['p0', 'p1']);
    expect(h.saves.filter((save) => save.step === 'profiles').map((save) => save.unit)).toEqual(['p0']);
  });

  it('stops every step at once when its signal aborts, as on shutdown or a lost lease', async () => {
    const h = fan();
    const answer = h.client.handler;
    const inFlight = new Set<string>();
    h.client.handler = (request) => {
      const call = fanCall(request);
      if (!['ties', 'lines', 'profiles', 'summaries'].includes(call.step)) return answer(request);
      inFlight.add(call.step);
      return new Promise((_resolve, reject) => request.signal?.addEventListener('abort', () => reject(new AiError('cancelled')), { once: true }));
    };
    const controller = new AbortController();
    const pending = h.run(h.job(4), controller);
    await vi.waitFor(() => expect([...inFlight].sort()).toEqual(['lines', 'profiles', 'summaries', 'ties']));
    const calls = h.client.calls.length;
    controller.abort();
    expect(await pending).toEqual({ kind: 'stopped' });
    expect(h.client.calls).toHaveLength(calls);
    expect(finishedSteps(h)).toEqual(['text', 'names', 'merge', 'review']);
  });

  it('does not call an outage a stalled run when a step answered a unit in the same run', async () => {
    const { held, pending } = await underWay();
    held.settle('ties/p0');
    await held.until('ties/p1', 'ties/p2', 'lines/p0', 'profiles/p0', 'summaries/p0');
    for (const call of held.inFlight()) held.settle(call, error('provider-down'));
    held.release();
    expect(await pending).toEqual({ kind: 'paused', reason: 'provider-down', detail: 'provider-down happened' });
  });

  it('counts a run stalled when no step answered a unit, and gives up naming the earliest step that failed', async () => {
    const first = fan();
    const row = first.job(4);
    const seed = hold(first, ['ties', 'lines', 'profiles']);
    const seeded = first.run(row);
    await vi.waitFor(() => expect(finishedSteps(first)).toContain('summaries'));
    for (const call of seed.inFlight()) seed.settle(call, error('provider-down'));
    seed.release();
    expect(await seeded).toEqual({ kind: 'paused', reason: 'provider-down', detail: 'provider-down happened' });
    expect(first.jobState.stalledCleared).toBe(0);

    for (const [stalledRuns, expected] of [
      [0, { kind: 'paused', reason: 'provider-down', detail: 'provider-down happened', stalled: true }],
      [
        AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS - 1,
        {
          kind: 'failed',
          reason: 'provider-down',
          detail: `The provider failed this job's requests on ${AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS} runs in a row`,
          step: 'ties',
        },
      ],
    ] as const) {
      for (const reverse of [false, true]) {
        const held = hold(first, ['ties', 'lines', 'profiles']);
        const pending = first.run({ ...row, phase: 'ties', stalledRuns });
        await held.until('ties/p0', 'ties/p1', 'lines/p0', 'profiles/p0');
        const order = held.inFlight();
        for (const call of reverse ? order.reverse() : order) held.settle(call, error('provider-down'));
        held.release();
        expect(await pending).toEqual(expected);
      }
    }
    expect(first.jobState.stalledCleared).toBe(0);
  });

  it('gives up on a step that fails every run as soon as the serial order would, whatever the steps beside it answer', async () => {
    const h = fan();
    const answer = h.client.handler;
    h.client.handler = async (request) => {
      if (fanCall(request).step === 'profiles') throw error('provider-down');
      await tick(1);
      return await answer(request);
    };
    let row = h.job(20);
    const ended: string[] = [];
    let last: AiRunOutcome | undefined;
    while (ended.length < 12) {
      const cleared = h.jobState.stalledCleared;
      last = await h.run(row);
      ended.push(last.kind === 'paused' && last.stalled ? 'stalled' : last.kind);
      if (last.kind !== 'paused') break;
      const kept = h.jobState.stalledCleared > cleared ? 0 : row.stalledRuns;
      row = { ...row, phase: h.jobState.progress.at(-1)!.phase, stalledRuns: kept + (last.stalled ? 1 : 0) };
    }
    expect(ended).toEqual(['paused', ...Array.from({ length: AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS - 1 }, () => 'stalled'), 'failed']);
    expect(last).toMatchObject({ kind: 'failed', reason: 'provider-down', step: 'profiles' });
    expect(h.jobState.stalledCleared).toBe(0);
    expect(h.saves.filter((save) => save.step === 'lines').length).toBeLessThan(20);
  });

  it('starts the stalled-run count over after a run that answered a unit and did not stall', async () => {
    const { h, held, pending } = await underWay(4, { stalledRuns: 1 });
    held.settle('ties/p0', error('quota'));
    held.release();
    expect(await pending).toEqual({ kind: 'paused', reason: 'quota', detail: 'quota happened' });
    expect(h.jobState.stalledCleared).toBe(1);
  });

  it('waits for a used-up quota on the run that would give up on an outage, whichever came first', async () => {
    const h = fan();
    const row = h.job(4);
    const seed = hold(h, ['ties', 'lines', 'profiles']);
    const seeded = h.run(row);
    await vi.waitFor(() => expect(finishedSteps(h)).toContain('summaries'));
    for (const call of seed.inFlight()) seed.settle(call, error('provider-down'));
    seed.release();
    await seeded;

    for (const reverse of [false, true]) {
      const held = hold(h, ['ties', 'lines', 'profiles']);
      const pending = h.run({ ...row, phase: 'ties', stalledRuns: AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS - 1 });
      await held.until('ties/p0', 'ties/p1', 'lines/p0', 'profiles/p0');
      const order = held.inFlight();
      for (const call of reverse ? order.reverse() : order) {
        held.settle(call, error(call.startsWith('profiles/') ? 'quota' : 'provider-down'));
        await tick(1);
      }
      held.release();
      expect(await pending).toEqual({ kind: 'paused', reason: 'quota', detail: 'quota happened' });
    }
  });

  describe('and the allowed hours end', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => vi.useRealTimers());

    it('ends as the pause of one step over the closed hours another met', async () => {
      const { h, held, pending } = await underWay();
      h.portsState.settings.allowedHours = hoursAround(60, 120);
      vi.setSystemTime(Date.now() + AI_JOBS_STATE_CHECK_MS);
      held.settle('lines/p0');
      await tick(5);
      expect(held.inFlight()).not.toContain('lines/p1');
      held.settle('profiles/p0', error('quota'));
      held.release();
      expect(await pending).toEqual({ kind: 'paused', reason: 'quota', detail: 'quota happened' });
    });

    it('goes back to the queue when the closed hours are all that ended it', async () => {
      const { h, held, pending } = await underWay();
      h.portsState.settings.allowedHours = hoursAround(60, 120);
      vi.setSystemTime(Date.now() + AI_JOBS_STATE_CHECK_MS);
      held.release();
      expect(await pending).toEqual({ kind: 'outside-hours' });
      expect(h.saves.filter((save) => ['ties', 'lines', 'profiles', 'summaries'].includes(save.step))).toHaveLength(5);
    });
  });
});

describe('AiJobRunner progress with steps side by side', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the first unfinished step with its own counts, and never goes back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const h = fan();
    const answer = h.client.handler;
    // Progress is saved at most once a second, so each answer takes the clock past that.
    h.client.handler = (request) => {
      vi.setSystemTime(Date.now() + 1_000);
      return answer(request);
    };
    observe(h, (step) => (step === 'ties' ? 12 : 1));
    expect((await h.run(h.job(9))).kind).toBe('completed');
    const progress = h.jobState.progress;
    const totals: Record<string, number> = { text: 1, names: 9, merge: 1, review: 1, ties: 9, lines: 9, profiles: 9, summaries: 9 };
    let last = { phase: 'text', done: 0 };
    for (const write of progress) {
      expect(write.total, write.phase).toBe(totals[write.phase]);
      expect(write.done).toBeLessThanOrEqual(write.total);
      const moved = FAN_STEPS.indexOf(write.phase as FanStep) - FAN_STEPS.indexOf(last.phase as FanStep);
      expect(moved).toBeGreaterThanOrEqual(0);
      if (moved === 0) expect(write.done).toBeGreaterThanOrEqual(last.done);
      last = write;
    }
    expect(progress[0]).toEqual({ phase: 'text', done: 0, total: 1 });
    expect(progress.at(-1)).toEqual({ phase: 'summaries', done: 9, total: 9 });
    for (const step of ['text', 'names', 'merge', 'review', 'ties']) {
      expect(progress).toContainEqual({ phase: step, done: totals[step], total: totals[step] });
    }
    expect(progress.some((write) => write.phase === 'ties' && write.done > 0 && write.done < 9)).toBe(true);
  });

  it('keeps showing the step a slower sibling is on while a later step moves ahead', async () => {
    const h = fan();
    const held = hold(h, ['ties', 'lines', 'profiles', 'summaries']);
    const pending = h.run(h.job(3));
    await held.until(...AFTER_REVIEW);
    for (const unit of ['p0', 'p1', 'p2']) {
      await vi.waitFor(() => expect(held.inFlight()).toContain(`lines/${unit}`));
      held.settle(`lines/${unit}`);
    }
    await vi.waitFor(() => expect(finishedSteps(h)).toContain('lines'));
    expect(h.jobState.progress.at(-1)).toEqual({ phase: 'ties', done: 0, total: 3 });
    held.settle('ties/p0');
    held.settle('ties/p1');
    await held.until('ties/p2', 'profiles/p0', 'summaries/p0');
    held.settle('ties/p2');
    await vi.waitFor(() => expect(h.jobState.progress.at(-1)).toEqual({ phase: 'profiles', done: 0, total: 3 }));
    held.release();
    expect((await pending).kind).toBe('completed');
    expect(h.jobState.progress.at(-1)).toEqual({ phase: 'summaries', done: 3, total: 3 });
    expect(h.jobState.progress.some((write) => write.phase === 'lines')).toBe(false);
  });
});

describe('AiJobRunner build time with steps side by side', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  /** Seconds a request took in the measured build, by step. */
  const SECONDS: Record<FanStep, number> = { text: 0, names: 21, merge: 0, review: 22, ties: 21.5, lines: 22.5, profiles: 26.5, summaries: 23 };

  /** A connection that sends three requests at a time, first come first served, each taking what its step took. */
  function connection(h: Harness, parallel = 3) {
    const answer = h.client.handler;
    const queue: (() => void)[] = [];
    const ended = new Map<FanStep, number>();
    let busy = 0;
    h.client.handler = async (request: AiRequest) => {
      const { step } = fanCall(request);
      if (busy >= parallel) await new Promise<void>((resolve) => queue.push(resolve));
      else busy++;
      await tick(SECONDS[step] * 1000);
      ended.set(step, Date.now());
      const next = queue.shift();
      if (next) next();
      else busy--;
      return answer(request);
    };
    return ended;
  }

  async function build(order: AiStepOrder) {
    const h = fan(order);
    const ended = connection(h);
    const startedAt = Date.now();
    const pending = h.run(h.job(16));
    await vi.runAllTimersAsync();
    const outcome = await pending;
    expect(outcome.kind).toBe('completed');
    return { seconds: (Date.now() - startedAt) / 1000, ended: (step: FanStep) => (ended.get(step)! - startedAt) / 1000, saved: savedUnits(h) };
  }

  it('finishes a build with the measured request times well before the serial order does', async () => {
    const serial = await build('serial');
    const byDependency = await build('dependency');
    expect(byDependency.saved).toEqual(serial.saved);
    expect(serial.seconds).toBeGreaterThan(1300);
    expect(byDependency.seconds).toBeLessThan(serial.seconds * 0.6);
    const alone = 16 * SECONDS.profiles;
    expect(byDependency.ended('profiles') - byDependency.ended('review')).toBeLessThan(alone * 1.6);
  });
});
