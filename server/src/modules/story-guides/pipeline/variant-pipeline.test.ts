import { slotOf, slotsOf, type AiStep, type AiUnit } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { createStoryGuidePipeline, storyGuidePipelineName } from './create-pipeline';
import { fakeStepContext, syntheticNames, syntheticText, type FakeStepContext } from './step-context.testing';
import type { StoryGuidePipeline } from './story-guide-pipeline';
import type { StoryGuideSubject } from './story-guide-subject';
import { createVariantPipeline, isVariantPipeline, variantStep } from './variant-pipeline';

const fiction = createStoryGuidePipeline({ read: vi.fn() });

/** A stand-in for the non-fiction pipeline: the story pipeline's plan, each step answering with its own mark. */
function standIn(change: (step: AiStep<StoryGuideSubject>) => Partial<AiStep<StoryGuideSubject>> = () => ({})): StoryGuidePipeline {
  return {
    steps: fiction.steps.map((step) => {
      const own: AiStep<StoryGuideSubject> = {
        id: step.id,
        version: 1,
        slot: step.slot,
        dependsOn: [...step.dependsOn],
        units: () => [{ id: `nf-${step.id}` }],
        fingerprint: (_ctx, unit) => hashOf('nf', step.id, unit.id),
        run: (_ctx, unit) => Promise.resolve({ nonFiction: step.id, unit: unit.id }),
      };
      if (step.sequential !== undefined) own.sequential = step.sequential;
      if (step.optional !== undefined) own.optional = step.optional;
      return { ...own, ...change(step) };
    }),
    assembleVersion: 1,
    assemble: () => Promise.resolve({ variant: 'nonfiction', made: 'nonfiction' }),
    render: (payload, format) => (format === 1 ? { ...(payload as object), rendered: 'nonfiction' } : null),
  };
}

const text = syntheticText([['Anna met Boris in Riga. ', 'Boris left Riga for good. '], ['Anna wrote to Boris from Riga. ']]);
const names = syntheticNames(text, {
  c1p1: [['Anna'], ['Boris'], ['Riga', [], 'place']],
  c1p2: [['Boris'], ['Riga', [], 'place']],
  c2p1: [['Anna'], ['Boris'], ['Riga', [], 'place']],
});

/** Every result a later step reads, made by the story pipeline's own code steps and empty model replies. */
async function storyResults(): Promise<Record<string, Record<string, unknown>>> {
  const results: Record<string, Record<string, unknown>> = { text: { book: text }, names: Object.fromEntries(names) };
  for (const id of ['merge', 'review']) {
    const step = fiction.steps.find((item) => item.id === id)!;
    const ctx = fakeStepContext(results);
    results[id] = {};
    for (const unit of step.units(ctx))
      results[id][unit.id] = await step.run(
        fakeStepContext(results, () => '{"groups":[]}'),
        unit,
      );
  }
  return results;
}

function context(results: Record<string, Record<string, unknown>>, variant?: 'fiction' | 'nonfiction'): FakeStepContext {
  return fakeStepContext(results, () => '{"groups":[]}', variant ? { variant } : {});
}

describe('variantStep', () => {
  const combined = createVariantPipeline(fiction, standIn());

  it('keeps the story pipeline plan: ids, versions, slots, dependencies and flags', () => {
    expect(
      combined.steps.map(({ id, version, slot, dependsOn, sequential, optional }) => ({ id, version, slot, dependsOn, sequential, optional })),
    ).toEqual(
      fiction.steps.map(({ id, version, slot, dependsOn, sequential, optional }) => ({ id, version, slot, dependsOn, sequential, optional })),
    );
    expect(combined.steps.every((step, index) => 'sequential' in step === 'sequential' in fiction.steps[index])).toBe(true);
    expect(combined.steps.every((step, index) => 'optional' in step === 'optional' in fiction.steps[index])).toBe(true);
    expect(storyGuidePipelineName(combined.steps, combined.assembleVersion)).toBe(storyGuidePipelineName(fiction.steps, fiction.assembleVersion));
  });

  it("gives a story subject every story step's units and fingerprints, with or without the word fiction", async () => {
    const results = await storyResults();
    let units = 0;
    for (const variant of [undefined, 'fiction'] as const) {
      for (const [index, step] of combined.steps.entries()) {
        const own = fiction.steps[index];
        const expected = own.units(context(results));
        expect(step.units(context(results, variant))).toEqual(expected);
        for (const unit of expected) {
          expect(step.fingerprint(context(results, variant), unit)).toBe(own.fingerprint(context(results), unit));
          units += 1;
        }
      }
    }
    expect(units).toBeGreaterThanOrEqual(2 * fiction.steps.length);
  });

  it('runs the story step for a story subject, and hands back its result as it is', async () => {
    const results = await storyResults();
    for (const id of ['merge', 'review']) {
      const index = fiction.steps.findIndex((step) => step.id === id);
      const unit = fiction.steps[index].units(context(results))[0];
      expect(await combined.steps[index].run(context(results), unit)).toEqual(results[id][unit.id]);
    }
  });

  it("gives a non-fiction subject the other step's units and result, under a fingerprint no story unit has", async () => {
    const results = await storyResults();
    const story = new Set<string>();
    for (const step of fiction.steps) for (const unit of step.units(context(results))) story.add(step.fingerprint(context(results), unit));
    for (const step of combined.steps) {
      const ctx = context(results, 'nonfiction');
      const units = step.units(ctx);
      expect(units).toEqual([{ id: `nf-${step.id}` }]);
      const print = step.fingerprint(ctx, units[0]);
      expect(print).toBe(hashOf('nonfiction', 1, hashOf('nf', step.id, units[0].id)));
      expect(story.has(print)).toBe(false);
      expect(await step.run(ctx, units[0])).toEqual({ nonFiction: step.id, unit: units[0].id });
    }
  });

  it("salts a non-fiction fingerprint even when both steps hash alike, and changes it with the step's version", () => {
    const base: AiStep<StoryGuideSubject> = {
      id: 'names',
      version: 3,
      slot: 'fast',
      dependsOn: ['text'],
      units: () => [{ id: 'u' }],
      fingerprint: () => 'same',
      run: () => Promise.resolve('story'),
    };
    const unit: AiUnit = { id: 'u' };
    const one = variantStep(base, { ...base, version: 1 });
    const two = variantStep(base, { ...base, version: 2 });
    expect(one.fingerprint(context({}), unit)).toBe('same');
    expect(one.fingerprint(context({}, 'nonfiction'), unit)).not.toBe('same');
    expect(one.fingerprint(context({}, 'nonfiction'), unit)).not.toBe(two.fingerprint(context({}, 'nonfiction'), unit));
    expect(one.version).toBe(3);
  });

  it.each([
    ['id', { id: 'other' }],
    ['slot', { slot: null }],
    ['dependsOn', { dependsOn: ['text', 'merge', 'review'] }],
    ['sequential', { sequential: true }],
    ['optional', { optional: true }],
  ])('refuses a non-fiction step that differs in %s', (what, change) => {
    const names = fiction.steps.find((step) => step.id === 'names')!;
    const other = standIn().steps.find((step) => step.id === 'names')!;
    expect(() => variantStep(names, { ...other, ...change })).toThrow(`differs from the story step names in ${what}`);
  });

  it("sends each variant on its own step's slot, and leaves a step on one slot without a choice", () => {
    const own = standIn((step) => (step.id === 'profiles' ? { slot: 'careful' } : {}));
    const mixed = createVariantPipeline(fiction, own);
    const subject = (variant?: 'fiction' | 'nonfiction') => context({}, variant).subject;
    for (const [index, step] of mixed.steps.entries()) {
      expect(step.slot).toBe(fiction.steps[index].slot);
      expect(slotOf(step, subject())).toBe(fiction.steps[index].slot);
      expect(slotOf(step, subject('fiction'))).toBe(fiction.steps[index].slot);
      expect(slotOf(step, subject('nonfiction'))).toBe(own.steps[index].slot);
      expect('slotFor' in step).toBe(step.id === 'profiles');
      if (own.steps[index].slot) expect(slotsOf(mixed)).toContain(own.steps[index].slot);
    }
    expect(storyGuidePipelineName(mixed.steps, mixed.assembleVersion)).toBe(storyGuidePipelineName(fiction.steps, fiction.assembleVersion));
  });

  it('refuses a non-fiction pipeline with another number of steps, or a step out of place', () => {
    const short = standIn();
    short.steps = short.steps.slice(0, -1);
    expect(() => createVariantPipeline(fiction, short)).toThrow('7 steps');
    const swapped = standIn();
    swapped.steps = [swapped.steps[0], swapped.steps[2], swapped.steps[1], ...swapped.steps.slice(3)];
    expect(() => createVariantPipeline(fiction, swapped)).toThrow('differs from the story step names in id');
  });
});

describe('createVariantPipeline', () => {
  const own = standIn();
  const combined = createVariantPipeline(fiction, own);

  it('assembles by the subject and renders by the payload', async () => {
    const story = vi.spyOn(fiction, 'assemble').mockResolvedValue({ made: 'story' });
    expect(await combined.assemble({ subject: {} } as never)).toEqual({ made: 'story' });
    expect(await combined.assemble({ subject: { variant: 'fiction' } } as never)).toEqual({ made: 'story' });
    expect(await combined.assemble({ subject: { variant: 'nonfiction' } } as never)).toEqual({ variant: 'nonfiction', made: 'nonfiction' });
    expect(story).toHaveBeenCalledTimes(2);
    story.mockRestore();

    const payload = { format: 1, entities: [] };
    expect(combined.render(payload, 1)).toBe(payload);
    expect(combined.render(payload, 2)).toBeNull();
    expect(combined.render(null, 1)).toBeNull();
    expect(combined.render({ ...payload, variant: 'nonfiction' }, 1)).toEqual({ ...payload, variant: 'nonfiction', rendered: 'nonfiction' });
  });

  it("hands out each variant's own pipeline, and says which pipelines have variants", () => {
    expect(combined.of('fiction')).toBe(fiction);
    expect(combined.of('nonfiction')).toBe(own);
    expect(combined.assembleVersion).toBe(fiction.assembleVersion);
    expect(isVariantPipeline(combined)).toBe(true);
    expect(isVariantPipeline(fiction)).toBe(false);
  });
});
