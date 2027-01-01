import {
  STORY_GUIDE_ENTITY_KINDS,
  STORY_GUIDE_LINK_TYPES,
  STORY_GUIDE_NONFICTION_TIE_TYPES,
  STORY_GUIDE_SUBKIND_KINDS,
  type StoryGuideAnchor,
  type StoryGuidePayloadV1,
} from '@bookorbit/types';

import { AiUnitSkipped, type AiStep } from '../../ai-jobs/ai-feature';
import { readNonFictionReference } from '../eval/eval-inputs';
import { scoreGuide, type Measure, type ScoreCard } from '../eval/guide-eval';
import { createStoryGuidePipeline } from '../pipeline/create-pipeline';
import { askForJson } from '../pipeline/json-reply';
import { createNonFictionGuidePipeline } from '../pipeline/nonfiction/create-nonfiction-pipeline';
import type { NonFictionCastNamesResult } from '../pipeline/nonfiction/nonfiction-names-step';
import type { NonFictionProfilesResult } from '../pipeline/nonfiction/nonfiction-profile-sentences';
import type { NonFictionSummaryStepResult } from '../pipeline/nonfiction/nonfiction-summaries-step';
import type { NonFictionTextResult } from '../pipeline/nonfiction/nonfiction-text-step';
import type { NonFictionNamesResult, NonFictionTiesResult } from '../pipeline/nonfiction/nonfiction.types';
import type { StoryGuidePipeline } from '../pipeline/story-guide-pipeline';
import type { StoryGuideSubject } from '../pipeline/story-guide-subject';
import type { StoryLinesResult, StoryMergeResult, StoryReviewResult, StorySummaryResult } from '../pipeline/story-guide.types';
import { createVariantPipeline } from '../pipeline/variant-pipeline';
import type { BookText } from '../text/book-text.types';
import { sectionHash } from '../text/section-text';
import { storySections } from '../text/story-sections';
import { join } from 'path';
import { runNonFictionPipeline, safeAnswer, type FakeAnswerInput, type FakeAnswers, type NonFictionRun } from './nonfiction-fake-model.testing';
import { FIXTURES_DIR, nonFictionFixture } from './story-guide-fixtures';

/**
 * The non-fiction pipeline from the book's text to a payload, with answers written by hand in the
 * model's place. No model has answered these prompts: the tests show what the code does with an
 * answer, a wrong one included, not what a model will answer.
 */

const EMPTY_BOOK: BookText = { kind: 'epub', languages: ['en'], sections: [] };
const LIST_SCHEMA = { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } }, required: ['items'] };

function step(id: string, more: Partial<AiStep<StoryGuideSubject>>): AiStep<StoryGuideSubject> {
  return {
    id,
    version: 1,
    slot: 'fast',
    dependsOn: [],
    units: () => [{ id: 'one' }],
    fingerprint: () => id,
    run: () => Promise.resolve(null),
    ...more,
  };
}

function standIn(steps: AiStep<StoryGuideSubject>[]): () => StoryGuidePipeline {
  return () => ({
    steps,
    assembleVersion: 1,
    assemble: (ctx) => Promise.resolve({ format: ctx.format, variant: ctx.subject.variant, names: [...ctx.results('names').keys()] }),
    render: (payload) => payload,
  });
}

function run(steps: AiStep<StoryGuideSubject>[], answers: FakeAnswers = {}) {
  return runNonFictionPipeline({
    book: EMPTY_BOOK,
    sections: [],
    key: 'key',
    title: 'A Book',
    authors: ['An Author'],
    answers,
    pipeline: standIn(steps),
  });
}

const ask = (id: string, more: Partial<AiStep<StoryGuideSubject>> = {}) =>
  step(id, {
    run: async (ctx) => (await ctx.complete({ user: 'list them', schema: LIST_SCHEMA, maxOutputTokens: 100 })).text,
    ...more,
  });

describe('the fake model', () => {
  it('answers with the emptiest value a schema takes when it has no answer', () => {
    expect(safeAnswer(LIST_SCHEMA)).toEqual({ items: [] });
    expect(
      safeAnswer({
        type: 'object',
        properties: {
          claim: { type: 'string' },
          from: { type: 'integer' },
          who: { type: ['string', 'null'] },
          kind: { type: 'string', enum: ['a', 'b'] },
          extra: { type: 'string' },
        },
        required: ['claim', 'from', 'who', 'kind'],
      }),
    ).toEqual({ claim: '', from: 0, who: null, kind: 'a' });
    expect(safeAnswer(undefined)).toEqual({});
  });

  it('gives a unit its answer, a list in turn, then the safe answer, and a function the results so far', async () => {
    const twice = step('names', {
      units: () => [{ id: 'one' }, { id: 'two' }, { id: 'three' }, { id: 'four' }],
      run: async (ctx) => {
        const request = { user: 'list them', schema: LIST_SCHEMA, maxOutputTokens: 100 };
        return [(await ctx.complete(request)).text, (await ctx.complete(request)).text];
      },
    });
    const { results, requests } = await run([twice], {
      names: {
        one: { items: ['a'] },
        two: [{ items: ['b'] }],
        three: 'not json',
        four: ({ results: made }: { results: Record<string, Map<string, unknown>> }) => ({ items: [...made.names.keys()] }),
      },
    });
    expect(results.names.get('one')).toEqual(['{"items":["a"]}', '{"items":["a"]}']);
    expect(results.names.get('two')).toEqual(['{"items":["b"]}', '{"items":[]}']);
    expect(results.names.get('three')).toEqual(['not json', 'not json']);
    expect(results.names.get('four')).toEqual(['{"items":["one","two","three"]}', '{"items":["one","two","three"]}']);
    expect(requests.map((item) => `${item.step}/${item.unit}`)).toEqual([
      'names/one',
      'names/one',
      'names/two',
      'names/two',
      'names/three',
      'names/three',
      'names/four',
      'names/four',
    ]);
  });

  it('runs the steps in order and lets a step read only the steps it depends on', async () => {
    const reads = step('merge', { slot: null, dependsOn: ['names'], run: (ctx) => Promise.resolve([...ctx.results('names').values()]) });
    const { results, payload } = await run([ask('names'), reads], { names: { one: { items: ['x'] } } });
    expect(results.merge.get('one')).toEqual(['{"items":["x"]}']);
    expect(payload).toEqual({ format: 1, variant: 'nonfiction', names: ['one'] });

    const strays = step('lines', { dependsOn: ['merge'], run: (ctx) => Promise.resolve(ctx.results('names').size) });
    await expect(run([ask('names'), reads, strays])).rejects.toThrow('The lines step read the names step, which it does not depend on');
  });

  it('shows a sequential step its own earlier units, and any other step none of its own', async () => {
    const units = () => [{ id: 'a' }, { id: 'b' }];
    const seen = (id: string, sequential: boolean) => step(id, { units, sequential, run: (ctx) => Promise.resolve([...ctx.results(id).keys()]) });
    const { results } = await run([seen('lines', true), seen('names', false)]);
    expect(results.lines.get('b')).toEqual(['a']);
    expect(results.names.get('b')).toEqual([]);
  });

  it('leaves out a unit whose answer cannot be read twice, and fails on any other error', async () => {
    const read = (answer: Record<string, unknown>) => (Array.isArray(answer.items) ? answer.items : null);
    const careful = step('names', {
      units: () => [{ id: 'bad' }, { id: 'good' }],
      run: (ctx) => askForJson(ctx, { user: 'list them', schema: LIST_SCHEMA, maxOutputTokens: 100 }, read),
    });
    const skippedSeen = step('merge', { slot: null, dependsOn: ['names'], run: (ctx) => Promise.resolve([...ctx.skipped('names')]) });
    const { results, skipped, requests } = await run([careful, skippedSeen], {
      names: { bad: 'no json here', good: ['{"wrong": 1}', { items: ['kept'] }] },
    });
    expect(skipped).toEqual({ 'names/bad': 'invalid-json' });
    expect(results.names.get('good')).toEqual(['kept']);
    expect(results.names.has('bad')).toBe(false);
    expect(results.merge.get('one')).toEqual([['bad', 'invalid-json']]);
    expect(requests).toHaveLength(4);

    const broken = step('names', { run: () => Promise.reject(new Error('a bug')) });
    await expect(run([broken])).rejects.toThrow('a bug');
    const skipping = step('names', { run: () => Promise.reject(new AiUnitSkipped('refused')) });
    expect((await run([skipping])).skipped).toEqual({ 'names/one': 'refused' });
  });

  it('builds from the first chapters only when asked, as a non-fiction subject', async () => {
    const sections = [1, 2, 3].map((s) => ({ s, title: null, chars: 10, h: '00000000', start: 0, end: 10, words: 2 }));
    const subject = step('names', {
      run: (ctx) =>
        Promise.resolve({
          variant: ctx.subject.variant,
          sections: ctx.subject.text.sections.map((item) => item.s),
          ref: ctx.job.subjectRef,
          language: ctx.subject.text.language,
        }),
    });
    const { results } = await runNonFictionPipeline({
      book: EMPTY_BOOK,
      sections,
      key: 'key',
      title: 'A Book',
      authors: [],
      answers: {},
      chapters: 2,
      language: 'fr',
      pipeline: standIn([subject]),
    });
    expect(results.names.get('one')).toEqual({
      variant: 'nonfiction',
      sections: [1, 2],
      ref: { bookId: 1, fileId: 1, variant: 'nonfiction' },
      language: 'fr',
    });
  });
});

type Entry = [name: string, subkind: string, definition?: string, aliases?: string[]];

function entries(...list: Entry[]) {
  return {
    entries: list.map(([name, subkind, definition = '', aliases = []]) => ({
      name,
      aliases,
      subkind,
      what: `Known by the name ${name}.`,
      definition,
    })),
  };
}

function relations(...list: [a: string, type: string, b: string, quote: string][]) {
  return { relations: list.map(([a, type, b, quote]) => ({ a, type, b, quote })) };
}

function lines(...list: [name: string, line: string][]) {
  return { lines: list.map(([name, line]) => ({ name, line })) };
}

function profiles(...list: [name: string, ...sentences: [text: string, quote: string][]][]) {
  return {
    profiles: list.map(([name, ...sentences]) => ({ name, sentences: sentences.map(([text, quote]) => ({ text, quote, replaces: [] })) })),
  };
}

function words(count: number): string {
  return Array.from({ length: count }, (_, at) => `word${at}`).join(' ');
}

function idOf(merge: StoryMergeResult, name: string): number {
  const found = merge.entities.find((entity) => entity.names.some((own) => own.text === name));
  if (!found) throw new Error(`the merge has no ${name}`);
  return found.id;
}

function anchorsOf(payload: StoryGuidePayloadV1): { where: string; anchor: StoryGuideAnchor }[] {
  const found: { where: string; anchor: StoryGuideAnchor }[] = [];
  const add = (where: string, anchor: StoryGuideAnchor) => found.push({ where, anchor });
  for (const entity of payload.entities) {
    for (const holder of [entity, ...entity.joins]) {
      for (const name of holder.names) add(`name ${name.text}`, name.at);
      for (const line of holder.lines) add(`line of ${holder.key}`, line.through);
      for (const profile of holder.profiles ?? []) add(`profile of ${holder.key}`, profile.through);
      for (const seen of holder.seen ?? []) add(`count of ${holder.key}`, seen.through);
    }
    for (const joined of entity.joins) add(`join ${joined.key}`, joined.at);
    for (const anchor of entity.defined ?? []) add(`definition of ${entity.key}`, anchor);
  }
  for (const tie of [...payload.ties, ...(payload.links ?? [])]) for (const anchor of [tie.at, ...tie.quotes]) add(`quote of ${tie.key}`, anchor);
  for (const summary of payload.summaries ?? []) add('summary', summary.through);
  return found;
}

/** What every non-fiction payload must be, whatever the model answered: a format 1 guide today's readers take as it is. */
function expectValidGuide(payload: StoryGuidePayloadV1, book: BookText): void {
  expect(payload.format).toBe(1);
  expect(payload.variant).toBe('nonfiction');
  expect(payload.pipeline).toMatch(/^nf\.x\d+te\d+na\d+me\d+re\d+ti\d+li\d+pr\d+su\d+as\d+$/u);
  expect(payload.pipeline.length).toBeLessThanOrEqual(40);
  for (const field of ['textKey', 'builtAt', 'language', 'models', 'coverage', 'fixesRevision', 'sections', 'entities', 'ties'])
    expect(payload, field).toHaveProperty(field);

  const keys = payload.entities.flatMap((entity) => [entity.key, ...entity.joins.map((joined) => joined.key)]);
  expect(new Set(keys).size).toBe(keys.length);
  for (const entity of payload.entities) {
    expect(STORY_GUIDE_ENTITY_KINDS as readonly string[], entity.key).toContain(entity.kind);
    expect(entity.fixed, entity.key).toBe(false);
    if (entity.subkind !== undefined) expect((STORY_GUIDE_SUBKIND_KINDS as Record<string, string>)[entity.subkind], entity.key).toBe(entity.kind);
    expect(entity.defined?.length ?? 1, entity.key).toBeGreaterThan(0);
    expect(entity.defined?.length ?? 0, entity.key).toBeLessThanOrEqual(3);
  }
  for (const tie of payload.ties) {
    expect(STORY_GUIDE_NONFICTION_TIE_TYPES as readonly string[], tie.key).toContain(tie.type);
    expect(keys, tie.key).toContain(tie.a);
    expect(keys, tie.key).toContain(tie.b);
  }
  const linkTypes = STORY_GUIDE_LINK_TYPES.map((info) => info.type) as string[];
  for (const link of payload.links ?? []) {
    expect(linkTypes, link.key).toContain(link.type);
    expect(STORY_GUIDE_NONFICTION_TIE_TYPES as readonly string[], link.key).not.toContain(link.type);
    expect(keys, link.key).toContain(link.a);
    expect(keys, link.key).toContain(link.b);
    expect(link.a, link.key).not.toBe(link.b);
    expect(link, link.key).not.toHaveProperty('fixed');
    expect(link.quotes.length, link.key).toBeLessThanOrEqual(3);
    expect(link.count, link.key).toBeGreaterThanOrEqual(link.quotes.length);
  }
  const raw = new Map(book.sections.map((section) => [section.index, section.text]));
  for (const { where, anchor } of anchorsOf(payload)) {
    expect(raw.has(anchor.s), where).toBe(true);
    if ('q' in anchor) {
      expect(raw.get(anchor.s)?.slice(anchor.o, anchor.o + anchor.q.length), where).toBe(anchor.q);
      expect(anchor.q.trim().split(/\s+/u).length, where).toBeLessThanOrEqual(12);
    }
  }
  for (const summary of payload.summaries ?? []) {
    expect(summary.text.trim()).not.toBe('');
    expect(summary.claim?.trim() ?? '').not.toBe('');
    expect(summary.text).toContain(summary.claim);
  }
}

function measure(card: ScoreCard, id: string): Measure {
  const found = card.measures.find((entry) => entry.id === id);
  if (!found) throw new Error(`no measure ${id}`);
  return found;
}

function expectSoundCard(card: ScoreCard): void {
  for (const item of card.measures.filter((entry) => entry.id.startsWith('structure.'))) expect(`${item.id} ${item.value}`).toBe(`${item.id} 0`);
  for (const id of [
    'ties.off-nonfiction-list',
    'ties.ends-off-nonfiction-list',
    'ties.kinds-off-registry',
    'cast.subkind-off-kind-map',
    'cast.cited-only',
    'definitions.ungrounded',
    'links.dangling',
    'links.off-vocabulary',
    'links.anchors-lost',
    'links.duplicate-keys',
    'links.support.neither',
    'summaries.without-claim',
    'summaries.claim-outside-text',
    'summaries.on-matter',
  ])
    expect(`${id} ${measure(card, id).value}`).toBe(`${id} 0`);
}

const namesOf = (payload: StoryGuidePayloadV1) =>
  payload.entities.flatMap((entity) => [entity, ...entity.joins].flatMap((holder) => [holder.name, ...holder.names.map((name) => name.text)]));
const entityOf = (payload: StoryGuidePayloadV1, name: string) => {
  const found = payload.entities.find((entity) => entity.name === name);
  if (!found) throw new Error(`the guide has no ${name}`);
  return found;
};
const sectionsOf = (book: BookText) =>
  book.sections.map((section) => ({ index: section.index, text: section.text, blocks: section.blocks, titles: section.titles }));

describe('an invented book with notes, a notes section and a bibliography', () => {
  const blocks = (list: string[]) => {
    const starts: number[] = [];
    let text = '';
    for (const block of list) {
      starts.push(text.length);
      text += block;
    }
    return { text, blocks: starts };
  };
  const section = (index: number, titles: string[], list: string[]) => {
    const { text, blocks: starts } = blocks(list);
    return { index, linear: true, titles, text, blocks: starts, hash: sectionHash(text), error: null };
  };
  const book: BookText = {
    kind: 'epub',
    languages: ['en'],
    sections: [
      section(
        0,
        ['Chapter One. The Commons'],
        [
          'Chapter One. The Commons',
          'A commons is land that a village holds together and that no single household may fence.[1] Ada Marsh worked at the Hollin Institute for twenty years, and what she saw there shaped this book.',
          'Marsh lived in Port Ellery, where the fishing grounds were shared by custom. A resource that anyone may use without limit is said to be under open access.',
          'Open access contrasts with stewardship, which rests on rules the users make themselves.',
          'NOTES',
          '[1] See Tobias Wren, Village Lands, p. 14.',
          '[2] Wren, Village Lands, p. 30.',
        ],
      ),
      section(
        1,
        ['Notes'],
        [
          'Notes',
          ...Array.from({ length: 9 }, (_, at) => `[${at + 3}] Tobias Wren, Village Lands, p. ${at + 40}. Compare Halloran on the same point.`),
        ],
      ),
      section(
        2,
        ['Chapter Two. Stewardship'],
        [
          'Chapter Two. Stewardship',
          'Stewardship means the care of a commons by the people who use it. Ada Marsh joined the Field Club, whose members kept the meadow at Port Ellery.',
          'Garrett Pell argues against Marsh in The Fenced Field, the essay he wrote in 1931, where he holds that only an owner will protect land.',
        ],
      ),
      section(
        3,
        [],
        [
          'Pell, Garrett. The Fenced Field. London: Harbour Press, 1931.',
          'Wren, Tobias. Village Lands. Oxford: Tern Books, 1922.',
          'Halloran, Jude. Shared Waters. Dublin: Quay Press, 1940.',
          'Okafor, Chidi. The Meadow Courts. Lagos: Palm Press, 1951.',
          'Lindqvist, Maja. Forest Commons. Stockholm: Nord Press, 1947.',
          'Castellanos, Rui. Water Rights. Lisbon: Tagus Press, 1938.',
          'Brandt, Imke. The Dike Boards. Leiden: Polder Press, 1929.',
          'Soto, Elena. Pasture Law. Madrid: Sierra Press, 1933.',
        ],
      ),
      section(
        4,
        ['Chapter Three. Rules'],
        [
          'Chapter Three. Rules',
          'The Field Club wrote its rules down in 1904. Marsh studied at the Hollin Institute before she taught there, and the rules of the Field Club were the first she read.',
        ],
      ),
    ],
  };
  const answers: FakeAnswers = {
    names: {
      c1p1: entries(
        ['Ada Marsh', 'person', '', ['Marsh']],
        ['Hollin Institute', 'organization'],
        ['Port Ellery', 'place'],
        ['commons', 'term', 'A commons is land that a village holds together'],
        ['open access', 'term', 'A resource that anyone may use without limit is said to be under open access'],
        ['stewardship', 'concept'],
        ['Tobias Wren', 'person', '', ['Wren']],
        ['Village Lands', 'work'],
        ['Nora Vance', 'person'],
        ['Atlantis', 'place'],
      ),
      c2p1: entries(
        ['stewardship', 'concept', 'Stewardship means the care of a commons by the people who use it'],
        ['Ada Marsh', 'person', '', ['Marsh']],
        ['Field Club', 'organisation'],
        ['Port Ellery', 'place'],
        ['Garrett Pell', 'person'],
        ['The Fenced Field', 'work'],
        ['commons', 'term', 'a definition this chapter does not give'],
      ),
      c3p1: entries(['Field Club', 'organisation'], ['Marsh', 'person'], ['Hollin Institute', 'organisation']),
    },
    ties: {
      c1p1: relations(
        ['Ada Marsh', 'works_for', 'Hollin Institute', 'Ada Marsh worked at the Hollin Institute for twenty years'],
        ['Ada Marsh', 'lives_at', 'Port Ellery', 'Marsh lived in Port Ellery'],
        ['open access', 'contrasts_with', 'stewardship', 'Open access contrasts with stewardship'],
        ['Ada Marsh', 'works_for', 'Tobias Wren', 'See Tobias Wren, Village Lands, p. 14.'],
        ['Ada Marsh', 'owns', 'Hollin Institute', 'Ada Marsh worked at the Hollin Institute for twenty years'],
        ['Hollin Institute', 'lives_at', 'Port Ellery', 'Marsh lived in Port Ellery'],
        ['Ada Marsh', 'lives_at', 'Port Ellery', 'Marsh kept a cottage on the quay at Port Ellery'],
      ),
      c2p1: relations(
        ['Ada Marsh', 'member_of', 'Field Club', 'Ada Marsh joined the Field Club'],
        ['Garrett Pell', 'argues_against', 'Ada Marsh', 'Garrett Pell argues against Marsh in The Fenced Field'],
        ['Garrett Pell', 'wrote', 'The Fenced Field', 'The Fenced Field, the essay he wrote in 1931'],
        ['Garrett Pell', 'enemy_of', 'Ada Marsh', 'Garrett Pell argues against Marsh in The Fenced Field'],
        ['Garrett Pell', 'spouse_of', 'Ada Marsh', 'Garrett Pell argues against Marsh in The Fenced Field'],
        ['Garrett Pell', 'owns', 'The Fenced Field', 'The Fenced Field, the essay he wrote in 1931'],
        ['Ada Marsh', 'argues_against', 'Ada Marsh', 'Garrett Pell argues against Marsh in The Fenced Field'],
      ),
      c3p1: relations(
        ['Marsh', 'studies_at', 'Hollin Institute', 'Marsh studied at the Hollin Institute'],
        ['Marsh', 'teaches', 'Field Club', 'before she taught there'],
      ),
    },
    lines: {
      c1: lines(
        ['Ada Marsh', 'A researcher whose years at the Hollin Institute shaped the book.'],
        ['commons', 'Land a village holds together and no household may fence.'],
        ['open access', 'A resource anyone may use without limit.'],
        ['Port Ellery', 'The town of Garrett Pell, where Marsh lived.'],
      ),
      c2: lines(['stewardship', 'The care of a commons by the people who use it.'], ['Garrett Pell', `An essayist ${words(30)}`]),
    },
    profiles: {
      c2: profiles([
        'stewardship',
        ['The care of a commons by its users.', 'the care of a commons by the people who use it'],
        ['Stewardship stands against open access.', 'Open access contrasts with stewardship'],
      ]),
    },
    summaries: {
      c1: { claim: 'A commons is shared land that fails only under open access.', support: 'Marsh saw this at Port Ellery.', link: '' },
      c2: {
        claim: 'Stewardship by users protects a commons.',
        support: 'The Field Club kept its meadow.',
      },
      c3: { claim: '', support: 'The Field Club wrote rules.', link: '' },
    },
  };
  let run: NonFictionRun;

  beforeAll(async () => {
    const sections = storySections(book);
    run = await runNonFictionPipeline({ book, sections, key: 'invented', title: 'The Shared Field', authors: ['Nora Vance'], answers });
  });

  it('reads the chapters and leaves the notes section and the bibliography out, wherever they stand', () => {
    const text = run.results.text.get('book') as NonFictionTextResult;
    expect(text.chapters.map((chapter) => chapter.s)).toEqual([0, 2, 4]);
    expect(text.skipped.map((skipped) => `${skipped.s} ${skipped.role}`)).toEqual(['1 notes', '3 bibliography']);
    expect(text.passages.map((passage) => passage.id)).toEqual(['c1p1', 'c2p1', 'c3p1']);
    expect(text.passages[0].text).not.toContain('Tobias Wren');
  });

  it('asks the model nothing about a skipped section', () => {
    const units = (step: string) => [...new Set(run.requests.filter((item) => item.step === step).map((item) => item.unit))];
    for (const step of ['names', 'ties']) expect(units(step)).toEqual(['c1p1', 'c2p1', 'c3p1']);
    expect(units('summaries')).toEqual(['c1', 'c2', 'c3']);
    expect([...run.results.summaries.keys()]).toEqual(['c1', 'c2', 'c3']);
    for (const summary of run.payload.summaries ?? []) expect([0, 2, 4]).toContain(summary.through.s);
    for (const item of run.requests) expect(item.request.user).not.toContain('Halloran');
    expect(run.skipped).toEqual({});
  });

  it('assembles a guide today’s readers take as it is', () => {
    expectValidGuide(run.payload, book);
    expect(run.payload.models).toEqual({ fast: 'fake-fast', careful: 'fake-careful' });
  });

  it('files each entry under an existing kind and keeps what it is beside it', () => {
    const kinds = Object.fromEntries(run.payload.entities.map((entity) => [entity.name, `${entity.kind}/${entity.subkind}`]));
    expect(kinds).toEqual({
      'Ada Marsh': 'character/person',
      'Hollin Institute': 'group/organisation',
      'Port Ellery': 'place/place',
      commons: 'idea/term',
      'open access': 'idea/term',
      stewardship: 'idea/concept',
      'Field Club': 'group/organisation',
      'Garrett Pell': 'character/person',
      'The Fenced Field': 'object/work',
    });
  });

  it('makes no entry of a name that stands only in notes, of the author, or of a name the passage does not have', () => {
    const names = namesOf(run.payload);
    for (const name of ['Tobias Wren', 'Wren', 'Village Lands', 'Nora Vance', 'Atlantis', 'Halloran']) expect(names).not.toContain(name);
    const dropped = (run.results.names.get('c1p1') as NonFictionNamesResult).dropped;
    expect(dropped).toContainEqual({ name: 'Atlantis', reason: 'not-in-passage' });
    expect(dropped.map((item) => item.name)).not.toContain('Ada Marsh');
  });

  it('anchors a definition the book gives and drops one it does not', () => {
    expect(entityOf(run.payload, 'commons').defined?.map((anchor) => ('q' in anchor ? anchor.q : ''))).toEqual([
      'A commons is land that a village holds together',
    ]);
    expect(entityOf(run.payload, 'stewardship').defined).toHaveLength(1);
    expect(entityOf(run.payload, 'stewardship').defined?.[0].s).toBe(2);
    expect(entityOf(run.payload, 'Ada Marsh').defined).toBeUndefined();
  });

  it('keeps only literal ties of the listed types, each between ends that fit', () => {
    expect(run.payload.ties.map((tie) => tie.key).sort()).toEqual([
      'ada-marsh|lives_at|port-ellery',
      'ada-marsh|member_of|field-club',
      'ada-marsh|studies_at|hollin-institute',
      'ada-marsh|works_for|hollin-institute',
    ]);
    const dropped = ['c1p1', 'c2p1', 'c3p1'].flatMap((unit) => (run.results.ties.get(unit) as NonFictionTiesResult).dropped);
    const why = (type: string, b: string) => dropped.find((item) => item.type === type && item.b === b)?.reason;
    expect(why('owns', 'Hollin Institute')).toBe('type not on the list');
    expect(why('enemy_of', 'Ada Marsh')).toBe('type not on the list');
    expect(why('spouse_of', 'Ada Marsh')).toBe('type not shown by the quote');
    expect(why('works_for', 'Tobias Wren')).toBe('name not in the cast');
    expect(dropped.some((item) => item.quote.startsWith('Marsh kept a cottage') && item.reason === 'quote not in the passage')).toBe(true);
    expect(dropped.some((item) => item.a === 'Hollin Institute' && item.type === 'lives_at')).toBe(true);
    expect(dropped.some((item) => item.type === 'teaches' && item.b === 'Field Club')).toBe(true);
  });

  it('carries the relations of the argument as links, never as ties', () => {
    expect(run.payload.links?.map((link) => `${link.key} "${link.label}"`).sort()).toEqual([
      'garrett-pell|argues_against|ada-marsh "argues against"',
      'garrett-pell|wrote|the-fenced-field "wrote"',
      'open-access|contrasts_with|stewardship "contrasts with"',
    ]);
    const droppedLinks = (run.results.ties.get('c2p1') as NonFictionTiesResult).droppedLinks;
    expect(droppedLinks.some((item) => item.a === 'Ada Marsh' && item.b === 'Ada Marsh')).toBe(true);
  });

  it('keeps a line that passes, and gives an entry whose line is too long or names an entry not yet reached the note of its passage', () => {
    const linesOf = (name: string) => entityOf(run.payload, name).lines.map((line) => [line.through, line.text]);
    expect(entityOf(run.payload, 'commons').lines.map((line) => line.text)).toEqual(['Land a village holds together and no household may fence.']);
    expect(linesOf('stewardship')).toEqual([
      [{ s: 0, end: true }, 'Known by the name stewardship.'],
      [{ s: 2, end: true }, 'The care of a commons by the people who use it.'],
    ]);
    expect(linesOf('Port Ellery')).toEqual([[{ s: 0, end: true }, 'Known by the name Port Ellery.']]);
    expect(linesOf('Garrett Pell')).toEqual([[{ s: 2, end: true }, 'Known by the name Garrett Pell.']]);
    const first = run.results.lines.get('c1') as StoryLinesResult;
    expect(first.dropped.map((line) => `${line.name}: ${line.reason}`)).toEqual(['Port Ellery: names-later-entity']);
    expect((run.results.lines.get('c2') as StoryLinesResult).dropped.map((line) => `${line.name}: ${line.reason}`)).toEqual([
      'Garrett Pell: too-long',
    ]);
  });

  it('keeps the sentences of a profile whose quotes stand in their own chapter, and no other', () => {
    expect(entityOf(run.payload, 'stewardship').profiles?.map((profile) => [profile.through, profile.text])).toEqual([
      [{ s: 2, end: true }, 'The care of a commons by its users. Contrasted with open access.'],
    ]);
    const { droppedSentences } = run.results.profiles.get('c2') as NonFictionProfilesResult;
    expect(droppedSentences?.map((item) => `${item.text} ${item.reason}`)).toEqual(['Stewardship stands against open access. quote-not-found']);
  });

  it('summarises each chapter as a claim with its support, and writes none for an answer with no claim', () => {
    expect(run.payload.summaries).toEqual([
      {
        through: { s: 0, end: true },
        text: 'A commons is shared land that fails only under open access. Marsh saw this at Port Ellery.',
        claim: 'A commons is shared land that fails only under open access.',
      },
      {
        through: { s: 2, end: true },
        text: 'Stewardship by users protects a commons. The Field Club kept its meadow.',
        claim: 'Stewardship by users protects a commons.',
      },
    ]);
    expect((run.results.summaries.get('c3') as StorySummaryResult).text).toBeNull();
  });

  it('scores clean on every structure measure but the chapter whose answer had no claim, expecting no summary of the notes and the bibliography', () => {
    const card = scoreGuide({ guide: run.payload, sections: sectionsOf(book) });
    const perSection = measure(card, 'structure.summary-per-section');
    expect(perSection.items).toEqual(['s4 "Chapter Three. Rules" has no summary']);
    expect(run.payload.sections.map((item) => item.s)).toEqual([0, 1, 2, 3, 4]);
    for (const item of card.measures.filter((entry) => entry.id.startsWith('structure.') && entry.id !== 'structure.summary-per-section'))
      expect(`${item.id} ${item.value}`).toBe(`${item.id} 0`);
    expect(measure(card, 'links.support.sentence')).toMatchObject({ value: 3, of: 3 });
    expect(measure(card, 'ties.ends-apart').value).toBe(0);
    expect(measure(card, 'spoilers.statements').value).toBe(0);
    expect(measure(card, 'definitions.entries').value).toBe(3);
  });

  it('scores at zero on every structure measure and every non-fiction rule once each chapter has a claim', async () => {
    const summaries = {
      ...answers.summaries,
      c3: { claim: 'Written rules keep a commons.', support: 'The Field Club wrote its rules down.', link: '' },
    };
    const sound = await runNonFictionPipeline({
      book,
      sections: storySections(book),
      key: 'invented',
      title: 'The Shared Field',
      authors: ['Nora Vance'],
      answers: { ...answers, summaries },
    });
    expectValidGuide(sound.payload, book);
    expect(sound.payload.summaries?.map((summary) => summary.through.s)).toEqual([0, 2, 4]);
    expectSoundCard(scoreGuide({ guide: sound.payload, sections: sectionsOf(book) }));
  });

  it('gives the same guide through the story pipeline’s steps, where the subject says non-fiction', async () => {
    const sections = storySections(book);
    const both = await runNonFictionPipeline({
      book,
      sections,
      key: 'invented',
      title: 'The Shared Field',
      authors: ['Nora Vance'],
      answers,
      pipeline: (source) => createVariantPipeline(createStoryGuidePipeline(source), createNonFictionGuidePipeline(source)),
    });
    expect({ ...both.payload, builtAt: '' }).toEqual({ ...run.payload, builtAt: '' });
    expect(both.requests.map((item) => item.request)).toEqual(run.requests.map((item) => item.request));
  });

  it('builds a valid guide with nothing in it when the model answers nothing', async () => {
    const empty = await runNonFictionPipeline({
      book,
      sections: storySections(book),
      key: 'invented',
      title: 'The Shared Field',
      authors: ['Nora Vance'],
      answers: {},
    });
    expectValidGuide(empty.payload, book);
    expect(empty.payload.entities).toEqual([]);
    expect(empty.payload.ties).toEqual([]);
    expect(empty.payload.links ?? []).toEqual([]);
    expect(empty.payload.summaries ?? []).toEqual([]);
  });

  it('builds a valid guide when the names, ties, lines, profiles and summaries are all unreadable', async () => {
    const garbage = Object.fromEntries(['c1p1', 'c2p1', 'c3p1', 'c1', 'c2', 'c3'].map((unit) => [unit, 'I cannot help with that.']));
    const broken = await runNonFictionPipeline({
      book,
      sections: storySections(book),
      key: 'invented',
      title: 'The Shared Field',
      authors: ['Nora Vance'],
      answers: { names: garbage, ties: garbage, lines: garbage, profiles: garbage, summaries: garbage },
    });
    expectValidGuide(broken.payload, book);
    expect(broken.payload.entities).toEqual([]);
    expect(broken.payload.summaries ?? []).toEqual([]);
    expect(Object.keys(broken.skipped).sort()).toEqual(['names/c1p1', 'names/c2p1', 'names/c3p1', 'summaries/c1', 'summaries/c2', 'summaries/c3']);
  });

  it('drops every tie and link that needs a cue word in a language without cue words', async () => {
    const other = await runNonFictionPipeline({
      book,
      sections: storySections(book),
      key: 'invented',
      title: 'The Shared Field',
      authors: ['Nora Vance'],
      answers,
      language: 'hu',
    });
    expectValidGuide(other.payload, book);
    expect(other.payload.ties).toEqual([]);
    expect(other.payload.links ?? []).toEqual([]);
  });
});

describe('On Liberty, the first three sections, with hand-written answers', () => {
  let book: BookText;
  let run: NonFictionRun;
  let card: ScoreCard;
  const reference = readNonFictionReference(join(FIXTURES_DIR, 'public-domain', 'on-liberty.hand.json'));

  const answers: FakeAnswers = {
    names: {
      c1p1: entries(
        ['John Stuart Mill', 'person', '', ['Mill']],
        ['India House', 'organisation', '', ['India Office']],
        ['W. L. Courtney', 'person'],
        ['Wilhelm Von Humboldt', 'person'],
        ['Sphere and Duties of Government', 'work'],
        [
          'Civil, or Social Liberty',
          'concept',
          'Civil, or Social Liberty: the nature and limits of the power which can be legitimately exercised by society over the individual',
        ],
        ['Liberty of the Will', 'concept'],
        ['Philosophical Necessity', 'concept'],
        ['political liberties', 'gizmo', 'a definition the book does not give'],
        ['Greece', 'place'],
        ['Rome', 'place'],
        ['England', 'place'],
        ['it', 'term'],
        ['Zanzibar', 'place'],
        [
          'tyranny of the majority',
          'term',
          '"the tyranny of the majority" is now generally included among the evils against which society requires to be on its guard',
        ],
        ['self-government', 'term', 'the "self-government" spoken of is not the government of each by himself, but of each by all the rest'],
        ['French Revolution', 'event'],
      ),
      c1p2: entries(['social tyranny', 'term', 'it practises a social tyranny more formidable than many kinds of political oppression']),
      c1p3: entries([
        'self-protection',
        'concept',
        'the sole end for which mankind are warranted, individually or collectively, in interfering with the liberty of action of any of their number, is self-protection',
      ]),
      c1p4: entries(
        ['M. Comte', 'person'],
        ['Traité de Politique Positive', 'work'],
        ['utility', 'concept', 'utility in the largest sense, grounded on the permanent interests of man as a progressive being'],
        ['Akbar', 'person'],
        ['Charlemagne', 'person'],
      ),
      c2p3: entries(['Socrates', 'person'], ['Plato', 'person'], ['Aristotle', 'person'], ['Apologia', 'work']),
      c2p4: entries(
        ['Marcus Aurelius', 'person', '', ['Marcus Antoninus']],
        ['Dr. Johnson', 'person'],
        ['Constantine', 'person'],
        ['Saint Paul', 'person'],
      ),
      c3p1: entries(['Rousseau', 'person']),
      c3p2: entries(['St. Paul', 'person']),
      c3p3: entries(['Thomas Pooley', 'person'], ['George Jacob Holyoake', 'person'], ['Edward Truelove', 'person'], ['Baron de Gleichen', 'person']),
    },
    review: {
      cast: ({ results }: FakeAnswerInput) => {
        const merge = results.merge.get('book') as StoryMergeResult;
        return {
          groups: [
            { ids: [idOf(merge, 'Saint Paul'), idOf(merge, 'St. Paul')], from: 1 },
            { ids: [idOf(merge, 'Socrates'), idOf(merge, 'Plato')], from: 1 },
            { ids: [idOf(merge, 'Akbar'), 9999], from: 1 },
          ],
        };
      },
    },
    ties: {
      c1p1: relations(
        ['Mill', 'works_for', 'India House', 'a year before he entered the India House'],
        ['Greece', 'enemy_of', 'Rome', 'particularly in that of Greece, Rome, and England'],
        ['Wilhelm Von Humboldt', 'lives_at', 'Greece', 'particularly in that of Greece, Rome, and England'],
        ['Wilhelm Von Humboldt', 'works_for', 'England', 'particularly in that of Greece, Rome, and England'],
        [
          'Civil, or Social Liberty',
          'contrasts_with',
          'Liberty of the Will',
          'not the so-called Liberty of the Will, so unfortunately opposed to the misnamed doctrine of Philosophical Necessity; but Civil, or Social Liberty',
        ],
        ['Liberty of the Will', 'contrasts_with', 'Civil, or Social Liberty', 'the pleasant little house at Avignon'],
        ['Civil, or Social Liberty', 'part_of', 'political liberties', 'social liberty is one part of the political liberties'],
        [
          'Liberty of the Will',
          'sibling_of',
          'Philosophical Necessity',
          'so unfortunately opposed to the misnamed doctrine of Philosophical Necessity',
        ],
        ['Wilhelm Von Humboldt', 'wrote', 'Sphere and Duties of Government', 'Wilhelm Von Humboldt: Sphere and Duties of Government'],
      ),
      c2p3: relations(['Socrates', 'influenced', 'Plato', 'the source equally of the lofty inspiration of Plato']),
    },
    lines: {
      c1: lines(
        ['Greece', 'An ancient land, named long before Socrates is discussed.'],
        ['Rome', `A city ${words(30)}`],
        ['Civil, or Social Liberty', 'The nature and limits of the power society may exercise over the individual.'],
        ['tyranny of the majority', 'An evil society must guard against: the many oppressing a part.'],
        ['self-protection', 'The sole end that warrants interfering with anyone’s liberty of action.'],
      ),
    },
    profiles: {
      c1: profiles(
        [
          'Civil, or Social Liberty',
          [
            'The limits of the power society may rightly hold over the individual.',
            'the nature and limits of the power which can be legitimately exercised by society over the individual',
          ],
          ['The essay takes it as its subject and sets it apart from the freedom of the will.', 'not the so-called Liberty of the Will'],
        ],
        ['self-protection', [words(200), 'the sole end for which mankind are warranted']],
      ),
    },
    summaries: {
      c1: {
        claim: 'Society may interfere with a person only to prevent harm to others.',
        support: 'The tyranny of the majority is the new danger.',
      },
      c2p1: {
        claim: 'Silencing an opinion assumes infallibility.',
        support: 'Socrates was condemned by an honest tribunal.',
      },
      c2p2: [
        { claim: 'Truth does not always survive persecution, as Rousseau would later show.', support: '', link: '' },
        { claim: 'Truth does not always survive persecution.', support: 'The Reformation broke out many times before Luther.', link: '' },
        {
          statements: [
            {
              clause: 'The Reformation broke out many times before Luther',
              statement: 'The Reformation broke out many times before Luther.',
              quote: 'The Reformation broke out at least twenty times before Luther',
              verdict: 'supported',
              correction: '',
            },
          ],
        },
      ],
      c3p1: { claim: '', support: 'Opposing parties each hold part of the truth.', link: '' },
      c3p2: [
        {
          claim: 'Individuality is one of the elements of well-being.',
          support: `${words(100)}. ${words(70)}.`,
          link: 'It follows the second chapter.',
        },
        {
          claim: 'Individuality is one of the elements of well-being.',
          support: `${words(100)}. ${words(70)}.`,
          link: 'It follows the second chapter.',
        },
      ],
    },
  };

  beforeAll(async () => {
    const fixture = await nonFictionFixture();
    book = fixture.book;
    run = await runNonFictionPipeline({ ...fixture, title: 'On Liberty', authors: ['John Stuart Mill'], chapters: 3, answers });
    card = scoreGuide({ guide: run.payload, sections: sectionsOf(book), nonFiction: reference });
  }, 120_000);

  it('reads three chapters under their own titles, leaves the introduction by another hand out, and marks the footnotes as notes', () => {
    const text = run.results.text.get('book') as NonFictionTextResult;
    expect(text.chapters.map((chapter) => [chapter.s, chapter.title])).toEqual([
      [1, 'CHAPTER I. INTRODUCTORY.'],
      [2, 'CHAPTER II. OF THE LIBERTY OF THOUGHT AND DISCUSSION.'],
      [3, 'CHAPTER III. OF INDIVIDUALITY, AS ONE OF THE ELEMENTS OF WELL-BEING.'],
    ]);
    expect(text.skipped).toEqual([]);
    const front = text.frontMatter ?? [];
    expect(new Set(front.map((item) => item.reason))).toEqual(
      new Set(['before-front-matter', 'matter-line', 'introduction-by-another', 'notes', 'contents']),
    );
    expect(front.every((item) => item.s === 1 && item.end <= text.passages[0].start)).toBe(true);
    expect(text.passages[0].text.startsWith('The grand, leading principle')).toBe(true);
    expect(Object.keys(text.noteRanges).sort()).toEqual(['c3p3']);
    expect([...run.results.lines.keys()]).toEqual(['c1', 'c2p1', 'c2p2', 'c2p3', 'c3p1', 'c3p2']);
    expect(run.skipped).toEqual({});
  });

  it('assembles a guide today’s readers take as it is, each section under its chapter’s title', () => {
    expectValidGuide(run.payload, book);
    expect(run.payload.textKey).toHaveLength(64);
    expect(run.payload.sections.map((section) => [section.s, section.title])).toEqual([
      [1, 'CHAPTER I. INTRODUCTORY.'],
      [2, 'CHAPTER II. OF THE LIBERTY OF THOUGHT AND DISCUSSION.'],
      [3, 'CHAPTER III. OF INDIVIDUALITY, AS ONE OF THE ELEMENTS OF WELL-BEING.'],
    ]);
  });

  it('makes no entry of a name that stands only in footnotes', () => {
    const names = namesOf(run.payload);
    for (const name of reference?.citedOnly ?? []) expect(names, name).not.toContain(name);
    expect((run.results.names.get('c3p3') as NonFictionNamesResult).dropped).toEqual(
      ['Thomas Pooley', 'George Jacob Holyoake', 'Edward Truelove', 'Baron de Gleichen'].map((name) => ({ name, reason: 'cited-only' })),
    );
    expect(measure(card, 'reference.cited-only.listed')).toMatchObject({ value: 0, of: 4 });
  });

  it('leaves out what the model made up, and files an unknown subkind as a term', () => {
    const names = namesOf(run.payload);
    expect(names).not.toContain('Zanzibar');
    expect(names).not.toContain('it');
    const liberties = entityOf(run.payload, 'political liberties');
    expect(`${liberties.kind}/${liberties.subkind}`).toBe('idea/term');
    expect(liberties.defined).toBeUndefined();
  });

  it('never lists the book’s author or a name of the introduction, so a tie the introduction states has no end to hold it', () => {
    const names = namesOf(run.payload);
    for (const name of ['John Stuart Mill', 'Mill', 'India House', 'W. L. Courtney']) expect(names, name).not.toContain(name);
    const dropped = (run.results.names.get('c1p1') as NonFictionNamesResult).dropped;
    for (const name of ['John Stuart Mill', 'India House', 'W. L. Courtney']) expect(dropped).toContainEqual({ name, reason: 'not-in-passage' });
    expect(run.payload.ties).toEqual([]);
    expect(measure(card, 'reference.ties.unexpected')).toMatchObject({ value: 0 });
    expect(measure(card, 'reference.author-ties.found')).toMatchObject({ value: 0, of: 3 });
  });

  it('drops every wrong tie: an unknown type, a family type of no people, ends the quote does not name, a quote the passage does not hold', () => {
    const result = run.results.ties.get('c1p1') as NonFictionTiesResult;
    const dropped = [...result.dropped, ...result.droppedLinks];
    const why = (a: string, type: string) => dropped.find((item) => item.a === a && item.type === type)?.reason;
    expect(why('Mill', 'works_for')).toBe('name not in the cast');
    expect(why('Greece', 'enemy_of')).toBe('type not on the list');
    expect(why('Liberty of the Will', 'sibling_of')).toBe('type not shown by the quote');
    expect(why('Wilhelm Von Humboldt', 'lives_at')).toBe('a side is not named near the quote');
    expect(why('Wilhelm Von Humboldt', 'works_for')).toBe('a side is not named near the quote');
    expect(why('Civil, or Social Liberty', 'part_of')).toBe('quote not in the passage');
    expect(dropped.find((item) => item.quote.startsWith('the pleasant little house'))?.reason).toBe('quote not in the passage');
  });

  it('keeps the links the text supports, anchored in the book', () => {
    expect(run.payload.links?.map((link) => link.key).sort()).toEqual([
      'civil-or-social-liberty|contrasts_with|liberty-of-the-will',
      'socrates|influenced|plato',
      'wilhelm-von-humboldt|wrote|sphere-and-duties-of-government',
    ]);
    expect(measure(card, 'links.support.sentence').value + measure(card, 'links.support.paragraph').value).toBe(3);
    expect(measure(card, 'reference.links.exact')).toMatchObject({ value: 3, of: 11 });
  });

  it('joins two entries only on their names', () => {
    expect(entityOf(run.payload, 'Saint Paul').joins.map((joined) => joined.name)).toEqual(['St. Paul']);
    expect(entityOf(run.payload, 'Socrates').joins).toEqual([]);
    expect(entityOf(run.payload, 'Plato').joins).toEqual([]);
    const review = run.results.review.get('cast') as StoryReviewResult;
    expect(review.joins.every((joined) => !joined.reveal)).toBe(true);
  });

  it('anchors a definition where the book gives one, and none where the quote only uses the word', () => {
    const defined = Object.fromEntries(
      run.payload.entities.filter((entity) => entity.defined).map((entity) => [entity.name, entity.defined?.length]),
    );
    expect(defined).toEqual({
      'Civil, or Social Liberty': 1,
      'self-government': 1,
      'self-protection': 1,
    });
    const left = ['c1p2', 'c1p4'].flatMap((unit) => (run.results.names.get(unit) as NonFictionCastNamesResult).droppedDefinitions);
    expect(left.map((item) => `${item.name}: ${item.reason}`)).toEqual(['social tyranny: no-defining-predicate', 'utility: no-defining-predicate']);
    expect(measure(card, 'definitions.ungrounded')).toMatchObject({ value: 0, of: 3 });
    expect(measure(card, 'reference.definitions.found')).toMatchObject({ value: 3, of: 9 });
  });

  it('keeps the lines and profiles that pass, gives each entry the note of its first passage from there on, and closes a profile with its entry’s link', () => {
    const linesOf = (name: string) => entityOf(run.payload, name).lines.map((line) => [line.through, line.text]);
    const { passages } = run.results.text.get('book') as NonFictionTextResult;
    const raw = book.sections.find((section) => section.index === 1)!.text;
    const [first] = entityOf(run.payload, 'Greece').lines;
    const at = first.through as Extract<StoryGuideAnchor, { q: string }>;
    expect(raw.slice(0, at.o + at.q.length).trim()).toBe(raw.slice(0, passages[0].end).trim());
    expect(linesOf('Civil, or Social Liberty')).toEqual([
      [at, 'Known by the name Civil, or Social Liberty.'],
      [{ s: 1, end: true }, 'The nature and limits of the power society may exercise over the individual.'],
    ]);
    expect(linesOf('Greece')).toEqual([[at, 'Known by the name Greece.']]);
    expect(linesOf('Rome')).toEqual([[at, 'Known by the name Rome.']]);
    expect(entityOf(run.payload, 'Civil, or Social Liberty').profiles?.map((profile) => profile.text)).toEqual([
      'The limits of the power society may rightly hold over the individual. The essay takes it as its subject and sets it apart from the freedom of the will. Contrasted with Liberty of the Will.',
    ]);
    expect(entityOf(run.payload, 'self-protection').profiles ?? []).toEqual([]);
    const { droppedSentences } = run.results.profiles.get('c1') as NonFictionProfilesResult;
    expect(droppedSentences?.map((item) => `${item.name}: ${item.reason}`)).toEqual(['self-protection: too-long']);
    const dropped = (run.results.lines.get('c1') as StoryLinesResult).dropped.map((line) => `${line.name}: ${line.reason}`);
    expect(dropped).toEqual(['Greece: names-later-entity', 'Rome: too-long']);
  });

  it('keeps a summary rewritten without the later name, cuts an over-long one to its claim, and writes none for an empty claim', () => {
    const summaries = run.payload.summaries ?? [];
    expect(summaries.map((summary) => summary.claim)).toEqual([
      'Society may interfere with a person only to prevent harm to others.',
      'Silencing an opinion assumes infallibility.',
      'Truth does not always survive persecution.',
      'Individuality is one of the elements of well-being.',
    ]);
    expect(summaries.map((summary) => summary.through.s)).toEqual([1, 2, 2, 3]);
    const asked = (unit: string) => run.requests.filter((item) => item.step === 'summaries' && item.unit === unit).length;
    // The summary, its rewrite and the check of what is stored.
    expect(asked('c2p2')).toBe(3);
    expect((run.results.summaries.get('c2p2') as NonFictionSummaryStepResult).check?.outcome).toBe('unchanged');
    const last = run.results.summaries.get('c3p2') as StorySummaryResult;
    expect(last.text).toBe('Individuality is one of the elements of well-being.');
    expect(last.dropped?.reason).toBe('too-long');
    const empty = run.results.summaries.get('c3p1') as NonFictionSummaryStepResult;
    expect(empty.text).toBeNull();
    expect(empty.dropped?.reason).toBe('no-claim');
    expect(asked('c3p1')).toBe(2);
  });

  it('scores clean on every structure measure, and counts the stretches that got no summary', () => {
    for (const item of card.measures.filter((entry) => entry.id.startsWith('structure.'))) expect(`${item.id} ${item.value}`).toBe(`${item.id} 0`);
    expect(measure(card, 'summaries.units-without')).toMatchObject({ value: 1, of: 5 });
    for (const id of [
      'ties.off-nonfiction-list',
      'cast.subkind-off-kind-map',
      'cast.cited-only',
      'sections.titled-as-matter',
      'links.dangling',
      'links.off-vocabulary',
      'links.anchors-lost',
      'summaries.without-claim',
      'summaries.on-matter',
      'spoilers.statements',
    ])
      expect(`${id} ${measure(card, id).value}`).toBe(`${id} 0`);
    expect(card.title).toMatch(/^Non-fiction guide score card: pipeline nf\./u);
  });

  it('finds the reference’s entries the answers named, each with its subkind but the term the passage does not mark', () => {
    const found = measure(card, 'reference.entries.found');
    expect(found.of).toBe(reference?.entities?.length);
    expect(found.value).toBe(27);
    expect(measure(card, 'reference.entries.subkind')).toMatchObject({
      value: 26,
      of: 27,
      items: ['"social tyranny": the reference says term, the guide concept'],
    });
  });
});
