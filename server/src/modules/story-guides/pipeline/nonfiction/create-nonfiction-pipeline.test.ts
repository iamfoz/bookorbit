import { STORY_GUIDE_NONFICTION_PIPELINE_PREFIX, storyGuideVariantOfPipeline, type StoryGuidePayloadV1 } from '@bookorbit/types';

import { AiJobFailure } from '../../../ai-jobs/ai-feature';
import { createStoryGuidePipeline, storyGuidePipelineName } from '../create-pipeline';
import { STORY_TEXT_EXTRACTION_VERSION } from '../../text/extraction-version';
import { NON_FICTION_ASSEMBLE_VERSION, createNonFictionGuidePipeline, nonFictionPipelineName } from './create-nonfiction-pipeline';
import { essayAssembleInput, essayCast, essayLinks } from './nonfiction-book.testing';

describe('nonFictionPipelineName', () => {
  it('is the prefix, the extraction version, each step in two letters with its version, and the assembly, with no dot inside', () => {
    const steps = [
      { id: 'text', version: 1 },
      { id: 'names', version: 12 },
      { id: 'summaries', version: 3 },
    ];
    expect(nonFictionPipelineName(steps, 4)).toBe(`nf.x${STORY_TEXT_EXTRACTION_VERSION}te1na12su3as4`);
  });

  it('changes with any step version and with the assembly version', () => {
    const steps = [{ id: 'names', version: 1 }];
    expect(nonFictionPipelineName([{ id: 'names', version: 2 }], 1)).not.toBe(nonFictionPipelineName(steps, 1));
    expect(nonFictionPipelineName(steps, 2)).not.toBe(nonFictionPipelineName(steps, 1));
  });
});

describe('createNonFictionGuidePipeline', () => {
  const pipeline = createNonFictionGuidePipeline({ read: vi.fn() });
  const fiction = createStoryGuidePipeline({ read: vi.fn() });
  const name = nonFictionPipelineName(pipeline.steps, pipeline.assembleVersion);

  it('has the pinned name: a change to a step version or the assembly changes it and marks built guides outdated', () => {
    expect(name).toBe(`nf.x${STORY_TEXT_EXTRACTION_VERSION}te4na6me8re9ti6li5pr7su8as7`);
    expect(pipeline.assembleVersion).toBe(NON_FICTION_ASSEMBLE_VERSION);
  });

  it('keeps the name within the 40 characters a job and an artifact row hold, with room for two-digit versions', () => {
    expect(name.length).toBeLessThanOrEqual(40);
    expect(name.startsWith(STORY_GUIDE_NONFICTION_PIPELINE_PREFIX)).toBe(true);
    expect(name.slice(STORY_GUIDE_NONFICTION_PIPELINE_PREFIX.length)).toMatch(/^x\d+(?:[a-z]{2}\d+){8}as\d+$/u);
    expect(storyGuideVariantOfPipeline(name)).toBe('nonfiction');
  });

  it('can never be the name of a story pipeline, nor a story name be read as non-fiction', () => {
    const story = storyGuidePipelineName(fiction.steps, fiction.assembleVersion);
    expect(story).toBe('x1.te2.na4.me7.re7.ti6.li2.pr5.su3.as4');
    expect(story).not.toBe(name);
    expect(storyGuideVariantOfPipeline(story)).toBe('fiction');
  });

  it('has the story pipeline step for step: the same ids, order, flags and what each reads, and the same slots but for the profiles', () => {
    const shape = (steps: typeof pipeline.steps) =>
      steps.map((step) => ({ id: step.id, slot: step.slot, dependsOn: step.dependsOn, sequential: !!step.sequential, optional: !!step.optional }));
    expect(shape(pipeline.steps)).toEqual(shape(fiction.steps).map((step) => (step.id === 'profiles' ? { ...step, slot: 'careful' } : step)));
    expect(fiction.steps.find((step) => step.id === 'profiles')!.slot).toBe('fast');
  });

  it('has each step and the assembly at the version of its last change', () => {
    expect(Object.fromEntries(pipeline.steps.map((step) => [step.id, step.version]))).toEqual({
      text: 4,
      names: 6,
      merge: 8,
      review: 9,
      ties: 6,
      lines: 5,
      profiles: 7,
      summaries: 8,
    });
    expect(pipeline.assembleVersion).toBe(7);
  });

  it('renders format 1 as it is and no other format', () => {
    const payload = { format: 1 } as StoryGuidePayloadV1;
    expect(pipeline.render(payload, 1)).toBe(payload);
    expect(pipeline.render(payload, 2)).toBeNull();
  });

  describe('assemble', () => {
    const cast = essayCast();
    const ties = essayLinks(cast, {
      c1p1: [{ a: 'Clara Dunmore', type: 'wrote', b: 'The Quiet Engine', quote: 'described by Clara Dunmore in her essay The Quiet Engine' }],
      c2p1: [{ a: 'Vance', type: 'member_of', b: 'Reform Society', quote: 'Vance was a member of the Reform Society' }],
    });
    const input = essayAssembleInput(cast);
    const results: Record<string, Map<string, unknown>> = {
      text: new Map([['book', cast.text]]),
      names: new Map(cast.names),
      merge: new Map([['book', cast.merge]]),
      review: new Map([['cast', cast.review]]),
      ties: new Map(ties.map((result) => [result.passage, result])),
      summaries: new Map([
        ['c1', { through: { chapter: 1, part: null }, text: 'Habits are loops.', dropped: null, rewritten: false, claim: 'Habits are loops.' }],
      ]),
    };
    const book = { sections: [...cast.raw].map(([index, text]) => ({ index, text })) };
    const context = (key = cast.text.key) =>
      ({
        job: { id: 7, models: { fast: { connectionId: 1, model: 'fast-model' } } },
        subject: { key, file: 'file', text: { language: 'en', sections: input.sections } },
        coverage: 1,
        results: (step: string) => results[step] ?? new Map(),
      }) as never;

    it('builds a non-fiction payload of format 1 under its own pipeline name from the step results', async () => {
      const source = { read: vi.fn().mockResolvedValue({ key: cast.text.key, book }) };
      const payload = (await createNonFictionGuidePipeline(source).assemble(context())) as StoryGuidePayloadV1;
      expect(source.read).toHaveBeenCalledWith('file');
      expect(payload).toMatchObject({ format: 1, variant: 'nonfiction', pipeline: name, textKey: cast.text.key, models: { fast: 'fast-model' } });
      expect(payload.entities).toHaveLength(10);
      expect(payload.ties.map((tie) => tie.key)).toEqual(['peter-vance|member_of|reform-society']);
      expect(payload.links!.map((link) => link.key)).toEqual(['clara-dunmore|wrote|the-quiet-engine']);
      expect(payload.summaries).toEqual([{ through: { s: 2, end: true }, text: 'Habits are loops.', claim: 'Habits are loops.' }]);
      expect(payload.entities[0].seen).toBeDefined();
    });

    it('hands the assembly the book title, whose print in the text is no first use of an idea', async () => {
      const at = cast.span('c1p1', 'Willpower');
      const willpower = cast.id('willpower');
      const late = {
        ...cast.merge,
        entities: cast.merge.entities.map((item) => (item.id === willpower ? { ...item, names: [{ ...item.names[0], at }] } : item)),
      };
      const source = { read: vi.fn().mockResolvedValue({ key: cast.text.key, book }) };
      const first = async (title: string) => {
        const base = context() as { subject: object };
        const payload = (await createNonFictionGuidePipeline(source).assemble({
          ...base,
          subject: { ...base.subject, title },
          results: (step: string) => (step === 'merge' ? new Map([['book', late]]) : (results[step] ?? new Map())),
        } as never)) as StoryGuidePayloadV1;
        const [name] = payload.entities.find((entity) => entity.key === 'willpower')!.names;
        return 'q' in name.at ? name.at.q : null;
      };
      expect(await first('On Habits')).toBe('willpower');
      expect(await first('the doctrine of willpower')).toBe('Willpower');
    });

    it('closes a profile with the checked links of its entry, and gives an entry with a profile and no line the profile’s first sentence', async () => {
      const profiles = new Map([
        [
          'c1',
          {
            through: { chapter: 1, part: null },
            profiles: [{ entity: cast.id('Clara Dunmore'), name: 'Clara Dunmore', text: 'An essayist of habit. She kept a diary.' }],
            dropped: [],
            rewritten: 0,
          },
        ],
      ]);
      const source = { read: vi.fn().mockResolvedValue({ key: cast.text.key, book }) };
      const withProfiles = (step: string) => (step === 'profiles' ? profiles : (results[step] ?? new Map()));
      const payload = (await createNonFictionGuidePipeline(source).assemble({
        ...(context() as object),
        results: withProfiles,
      } as never)) as StoryGuidePayloadV1;
      const clara = payload.entities.find((entity) => entity.key === 'clara-dunmore')!;
      expect(clara.profiles?.map((profile) => profile.text)).toEqual(['An essayist of habit. She kept a diary. Wrote The Quiet Engine.']);
      expect(clara.lines.map((line) => line.text)).toEqual(['An essayist of habit.']);
    });

    it('fails as the story assembly does when the file cannot be read or its text changed', async () => {
      const unreadable = createNonFictionGuidePipeline({ read: vi.fn().mockRejectedValue(new Error('gone')) });
      await expect(unreadable.assemble(context())).rejects.toMatchObject({ reason: 'unreadable' });
      const changed = createNonFictionGuidePipeline({ read: vi.fn().mockResolvedValue({ key: 'other', book }) });
      const failure = await changed.assemble(context()).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(AiJobFailure);
      expect(failure).toMatchObject({ reason: 'source-changed' });
    });
  });
});
