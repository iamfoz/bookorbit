import type { AiJobModels } from '@bookorbit/types';

import type { AiStep } from '../ai-jobs/ai-feature';
import { validateFeature } from '../ai-jobs/ai-feature.registry';
import { createStoryGuidePipeline, storyGuidePipelineName } from './pipeline/create-pipeline';
import { createNonFictionGuidePipeline, nonFictionPipelineName } from './pipeline/nonfiction/create-nonfiction-pipeline';
import type { StoryGuidePipeline } from './pipeline/story-guide-pipeline';
import type { StoryGuideSubject } from './pipeline/story-guide-subject';
import { createVariantPipeline } from './pipeline/variant-pipeline';
import { StoryGuideFeature } from './story-guide.feature';

const fiction = createStoryGuidePipeline({ read: vi.fn() });
const MODELS: AiJobModels = { fast: { connectionId: 1, model: 'fast-model' }, careful: { connectionId: 1, model: 'careful-model' } };

/** The story pipeline's plan with other versions, standing in for the non-fiction steps. */
function standIn(versions: Record<string, number> = {}): StoryGuidePipeline {
  return {
    steps: fiction.steps.map((step): AiStep<StoryGuideSubject> => {
      const own: AiStep<StoryGuideSubject> = {
        id: step.id,
        version: versions[step.id] ?? 1,
        slot: step.slot,
        dependsOn: [...step.dependsOn],
        units: () => [],
        fingerprint: () => '',
        run: () => Promise.resolve(null),
      };
      if (step.sequential !== undefined) own.sequential = step.sequential;
      if (step.optional !== undefined) own.optional = step.optional;
      return own;
    }),
    assembleVersion: 1,
    assemble: () => Promise.resolve({ variant: 'nonfiction' }),
    render: (payload) => payload,
  };
}

function makeFeature(parts: StoryGuidePipeline) {
  const file = { id: 11, bookId: 3, format: 'epub' };
  const texts = { file: vi.fn().mockResolvedValue(file), current: vi.fn().mockResolvedValue({ textKey: 'k'.repeat(64), language: 'en' }) };
  const repository = { findBook: vi.fn().mockResolvedValue({ title: 'On Liberty' }), authorNames: vi.fn().mockResolvedValue(['J. S. Mill']) };
  const estimator = { estimate: vi.fn().mockResolvedValue({ words: 1, minutes: 1, cost: null }) };
  const feature = new StoryGuideFeature(texts as never, repository as never, {} as never, {} as never, estimator as never, parts);
  return { feature, estimator };
}

describe('StoryGuideFeature with both variants', () => {
  const own = standIn({ names: 2 });
  const { feature, estimator } = makeFeature(createVariantPipeline(fiction, own));
  const storyName = storyGuidePipelineName(fiction.steps, fiction.assembleVersion);
  const ownName = nonFictionPipelineName(own.steps, own.assembleVersion);

  it('keeps the story name, steps and plan it has with the story pipeline alone', () => {
    const alone = makeFeature(fiction).feature;
    expect(feature.pipeline).toBe(alone.pipeline);
    expect(feature.pipeline).toBe(storyName);
    expect(feature.plan).toEqual(alone.plan);
    expect(feature.steps.map(({ id, version, slot, dependsOn }) => ({ id, version, slot, dependsOn }))).toEqual(
      alone.steps.map(({ id, version, slot, dependsOn }) => ({ id, version, slot, dependsOn })),
    );
    expect(() => validateFeature(feature as never)).not.toThrow();
    expect(alone.buildsNonFiction).toBe(false);
    expect(feature.buildsNonFiction).toBe(true);
  });

  it('reads the variant from the job reference alone, and leaves a story subject as it was', async () => {
    const story = await feature.resolveSubject({ bookId: 3, fileId: 11 });
    expect(story).not.toHaveProperty('variant');
    expect(Object.keys(story)).toEqual(['key', 'bookId', 'file', 'text', 'title', 'authors']);
    expect(await feature.resolveSubject({ bookId: 3, fileId: 11, variant: 'fiction' })).not.toHaveProperty('variant');
    expect(await feature.resolveSubject({ bookId: 3, fileId: 11, variant: 'other' })).not.toHaveProperty('variant');
    expect((await feature.resolveSubject({ bookId: 3, fileId: 11, variant: 'nonfiction' })).variant).toBe('nonfiction');
  });

  it('names the pipeline of each subject, in a form no story name has', async () => {
    const story = await feature.resolveSubject({ bookId: 3, fileId: 11 });
    const nonFiction = await feature.resolveSubject({ bookId: 3, fileId: 11, variant: 'nonfiction' });
    expect(feature.pipelineFor(story)).toBe(storyName);
    expect(feature.pipelineFor(nonFiction)).toBe(ownName);
    expect(feature.pipelineOfVariant('fiction')).toBe(storyName);
    expect(feature.pipelineOfVariant('nonfiction')).toBe(ownName);
    expect(ownName.startsWith('nf.')).toBe(true);
    expect(storyName.startsWith('nf.')).toBe(false);
  });

  it('never makes a non-fiction subject where it was given the story pipeline alone', async () => {
    const alone = makeFeature(fiction).feature;
    const subject = await alone.resolveSubject({ bookId: 3, fileId: 11, variant: 'nonfiction' });
    expect(subject).not.toHaveProperty('variant');
    expect(alone.pipelineFor(subject)).toBe(alone.pipeline);
    expect(alone.pipelineOfVariant('nonfiction')).toBe(alone.pipeline);
  });

  it("reruns on an update the steps the variant's own versions say changed", () => {
    const all = fiction.steps.map((step) => step.id);
    const before = nonFictionPipelineName(standIn({ names: 1 }).steps, 1);
    const reuse = (pipeline: string) => ({ kind: 'update' as const, models: MODELS, artifact: { pipeline, generation: 1, models: MODELS } });
    expect(feature.stepsToRun(reuse(ownName), 'nonfiction')).toEqual([]);
    expect(feature.stepsToRun(reuse(before), 'nonfiction')).toEqual(all.filter((id) => id !== 'text'));
    expect(feature.stepsToRun(reuse(nonFictionPipelineName(standIn({ names: 2, summaries: 0 }).steps, 1)), 'nonfiction')).toEqual(['summaries']);
    expect(feature.stepsToRun(reuse(storyName), 'nonfiction')).toEqual(all);
    expect(feature.stepsToRun({ ...reuse(ownName), kind: 'rebuild' }, 'nonfiction')).toEqual(all);

    expect(feature.stepsToRun(reuse(storyName))).toEqual([]);
    expect(feature.stepsToRun(reuse(storyName), 'fiction')).toEqual([]);
    expect(feature.stepsToRun(reuse(ownName), 'fiction')).toEqual(all);
  });

  it('adds the steps on a changed model to a non-fiction update as to a story one', () => {
    const built = { ...MODELS, careful: { connectionId: 1, model: 'older' } };
    const reuse = { kind: 'update' as const, models: MODELS, artifact: { pipeline: ownName, generation: 1, models: built } };
    const story = { ...reuse, artifact: { ...reuse.artifact, pipeline: storyName } };
    expect(feature.stepsToRun(reuse, 'nonfiction')).toEqual(feature.stepsToRun(story));
    expect(feature.stepsToRun(reuse, 'nonfiction')).toContain('review');
    expect(feature.stepsToRun(reuse, 'nonfiction')).not.toContain('names');
  });

  it("estimates a subject by its own variant's steps", async () => {
    const artifact = { pipeline: nonFictionPipelineName(standIn({ names: 2, summaries: 0 }).steps, 1), generation: 1, models: MODELS };
    const reuse = { kind: 'update' as const, generation: 1, models: MODELS, artifact };
    await feature.estimate(await feature.resolveSubject({ bookId: 3, fileId: 11, variant: 'nonfiction' }), reuse);
    expect(estimator.estimate).toHaveBeenLastCalledWith(expect.anything(), ['summaries'], MODELS, feature.planOfVariant('nonfiction'));
    await feature.estimate(await feature.resolveSubject({ bookId: 3, fileId: 11 }), reuse);
    expect(estimator.estimate).toHaveBeenLastCalledWith(
      expect.anything(),
      fiction.steps.map((step) => step.id),
      MODELS,
      feature.plan,
    );
  });

  it('refuses to start with a non-fiction name a job row cannot hold', () => {
    const long = standIn(Object.fromEntries(fiction.steps.map((step) => [step.id, 1234])));
    expect(nonFictionPipelineName(long.steps, 1).length).toBeGreaterThan(40);
    expect(() => makeFeature(createVariantPipeline(fiction, long))).toThrow('longer than 40 characters');
  });
});

describe('the pipelines the module puts together', () => {
  const source = { read: vi.fn() };
  const nonFiction = createNonFictionGuidePipeline(source);

  it('fits the non-fiction steps behind the story plan, and both names in a job row', () => {
    const { feature } = makeFeature(createVariantPipeline(createStoryGuidePipeline(source), nonFiction));
    expect(feature.pipeline).toBe(storyGuidePipelineName(fiction.steps, fiction.assembleVersion));
    expect(feature.pipelineOfVariant('nonfiction')).toBe(nonFictionPipelineName(nonFiction.steps, nonFiction.assembleVersion));
    expect(feature.pipelineOfVariant('nonfiction').length).toBeLessThanOrEqual(40);
    expect(() => validateFeature(feature as never)).not.toThrow();
  });

  it("writes non-fiction profiles on the careful slot, in the plan, an update's steps and the estimate, and a story's on the fast one", async () => {
    const { feature, estimator } = makeFeature(createVariantPipeline(createStoryGuidePipeline(source), nonFiction));
    const slots = (variant: 'fiction' | 'nonfiction') => Object.fromEntries(feature.planOfVariant(variant).map(({ id, slot }) => [id, slot]));
    expect(slots('fiction')).toMatchObject({ names: 'fast', review: 'careful', profiles: 'fast', summaries: 'fast' });
    expect(slots('nonfiction')).toEqual({ ...slots('fiction'), profiles: 'careful' });

    const changed = (variant: 'fiction' | 'nonfiction', slot: 'fast' | 'careful') => {
      const built = { ...MODELS, [slot]: { connectionId: 1, model: 'older' } };
      const artifact = { pipeline: feature.pipelineOfVariant(variant), generation: 1, models: built };
      return feature.stepsToRun({ kind: 'update', models: MODELS, artifact }, variant);
    };
    expect(changed('nonfiction', 'careful')).toEqual(['review', 'ties', 'lines', 'profiles']);
    expect(changed('fiction', 'careful')).toEqual(changed('nonfiction', 'careful'));

    const reuse = { kind: 'build' as const, generation: 1, models: MODELS, artifact: null };
    await feature.estimate(await feature.resolveSubject({ bookId: 3, fileId: 11, variant: 'nonfiction' }), reuse);
    expect(estimator.estimate.mock.lastCall![3]).toEqual(feature.planOfVariant('nonfiction'));
    await feature.estimate(await feature.resolveSubject({ bookId: 3, fileId: 11 }), reuse);
    expect(estimator.estimate.mock.lastCall![3]).toEqual(feature.plan);
  });
});
