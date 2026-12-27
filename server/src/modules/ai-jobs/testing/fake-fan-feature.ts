import type { AiFeature, AiRunContext, AiStep, AiStepContext } from '../ai-feature';
import { hashOf } from '../ai-fingerprint';
import type { AiRequest } from '../ai-jobs.ports';
import { createFakeAiFeature, type FakeFeatureState, type FakeSubject } from './fake-ai-feature';

export interface FakeFanArtifact {
  format: number;
  coverage: number;
  cast: unknown;
  ties: unknown[];
  lines: unknown[];
  profiles: unknown[];
  summaries: unknown[];
}

export const FAN_STEPS = ['text', 'names', 'merge', 'review', 'ties', 'lines', 'profiles', 'summaries'] as const;
export type FanStep = (typeof FAN_STEPS)[number];

/** The step a request of the fan pipeline belongs to, and its unit. */
export function fanCall(request: Pick<AiRequest, 'system' | 'user'>): { step: FanStep; unit: string } {
  const step = FAN_STEPS.find((id) => request.system?.startsWith(`${id}:`));
  if (step) return { step, unit: request.user.split('|')[0]! };
  return { step: 'names', unit: `p${/^Passage (\d+)/.exec(request.user)?.[1] ?? ''}` };
}

type Passage = { id: string; text: string };

function passages(ctx: AiRunContext<FakeSubject>): Passage[] {
  return (ctx.results('text').get('book') as { passages: Passage[] } | undefined)?.passages ?? [];
}

function sorted(results: ReadonlyMap<string, unknown>): unknown[] {
  return [...results.entries()].sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1))).map(([, value]) => value);
}

/**
 * Eight steps shaped like the story guide's: text, a fan-out, a merge in code, one careful review,
 * a second fan-out, and three chains whose units each read the one before, the last of them optional.
 * The review and the `summaries` chain can run side by side, then the second fan-out and the other
 * two chains. `dependsOn: false` declares no dependency on any step.
 */
export function createFakeFanFeature(state: FakeFeatureState, options: { dependsOn?: boolean } = {}): AiFeature<FakeSubject, FakeFanArtifact> {
  const base = createFakeAiFeature(state);
  const [text, names] = base.steps as [AiStep<FakeSubject>, AiStep<FakeSubject>];
  const after = (...steps: FanStep[]) => (options.dependsOn === false ? [] : steps);
  const ask = async (ctx: AiStepContext<FakeSubject>, unit: string, input: unknown) => {
    state.runs.push({ jobId: ctx.job.id, step: ctx.step, unit });
    const user = `${unit}|${JSON.stringify(input)}`;
    const result = await ctx.complete({ system: `${ctx.step}: answer for the unit.`, user, maxOutputTokens: 200 });
    return { said: result.text, about: hashOf(user) };
  };

  const merge: AiStep<FakeSubject> = {
    id: 'merge',
    version: 1,
    slot: null,
    dependsOn: after('text', 'names'),
    units: () => [{ id: 'book' }],
    fingerprint: () => hashOf('merge-1'),
    run: (ctx) => {
      state.runs.push({ jobId: ctx.job.id, step: 'merge', unit: 'book' });
      const found = sorted(ctx.results('names')).flatMap((value) => (value as { names: string[] }).names);
      return Promise.resolve({ cast: [...new Set(found)].sort(), passages: passages(ctx).length });
    },
  };

  const review: AiStep<FakeSubject> = {
    id: 'review',
    version: 1,
    slot: 'careful',
    dependsOn: after('text', 'merge'),
    units: () => [{ id: 'cast' }],
    fingerprint: () => hashOf('review-1'),
    run: (ctx, unit) => ask(ctx, unit.id, ctx.results('merge').get('book')),
  };

  const ties: AiStep<FakeSubject> = {
    id: 'ties',
    version: 1,
    slot: 'fast',
    dependsOn: after('text', 'names', 'merge', 'review'),
    units: (ctx) => passages(ctx).map((passage) => ({ id: passage.id })),
    fingerprint: (ctx, unit) => hashOf('ties-1', passages(ctx).find((passage) => passage.id === unit.id)?.text),
    run: (ctx, unit) => ask(ctx, unit.id, { names: ctx.results('names').get(unit.id), cast: ctx.results('review').get('cast') }),
  };

  const chain = (id: 'lines' | 'profiles' | 'summaries', reads: FanStep[], optional: boolean): AiStep<FakeSubject> => {
    const before = (ctx: AiRunContext<FakeSubject>, unit: string) => {
      const at = Number(unit.slice(1));
      return at === 0 ? null : (ctx.results(id).get(`p${at - 1}`) ?? null);
    };
    const input = (ctx: AiRunContext<FakeSubject>, unit: string) => ({
      before: before(ctx, unit),
      read: reads.filter((step) => step !== 'text').map((step) => sorted(ctx.results(step))),
    });
    return {
      id,
      version: 1,
      slot: 'fast',
      dependsOn: after(...reads),
      sequential: true,
      ...(optional ? { optional: true } : {}),
      units: (ctx) => passages(ctx).map((passage) => ({ id: passage.id })),
      fingerprint: (ctx, unit) => hashOf(`${id}-1`, input(ctx, unit.id)),
      run: (ctx, unit) => ask(ctx, unit.id, input(ctx, unit.id)),
    };
  };

  return {
    ...base,
    get pipeline() {
      return state.pipeline;
    },
    steps: [
      text,
      names,
      merge,
      review,
      ties,
      chain('lines', ['text', 'merge', 'review'], false),
      chain('profiles', ['text', 'merge', 'review'], false),
      chain('summaries', ['text', 'merge'], true),
    ],
    assemble: (ctx) =>
      Promise.resolve({
        format: ctx.format,
        coverage: ctx.coverage,
        cast: ctx.results('review').get('cast'),
        ties: sorted(ctx.results('ties')),
        lines: sorted(ctx.results('lines')),
        profiles: sorted(ctx.results('profiles')),
        summaries: sorted(ctx.results('summaries')),
      }),
    render: (artifact) => artifact,
  } as AiFeature<FakeSubject, FakeFanArtifact>;
}
