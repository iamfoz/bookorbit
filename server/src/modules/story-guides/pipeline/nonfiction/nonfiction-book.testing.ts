import type { AiStepRequest } from '../../../ai-jobs/ai-feature';
import type { NamesBook } from '../names-step';
import { fakeStepContext, type FakeStepContext } from '../step-context.testing';
import type { PassageSpan, StoryReviewResult } from '../story-guide.types';
import { chapterPassages, storyLines, type StoryChapter } from '../text-step';
import { sectionHash } from '../../text/section-text';
import type { NonFictionAssembleInput } from './nonfiction-assemble';
import { nonFictionLexicon } from './nonfiction-lexicon';
import { checkNonFictionLinks, nonFictionLinksCast } from './nonfiction-links-step';
import { mergeNonFictionNames } from './nonfiction-merge-step';
import { checkNonFictionNames, readNonFictionNamesAnswer } from './nonfiction-names-step';
import { applyNonFictionReview } from './nonfiction-review-step';
import type { NonFictionTextResult } from './nonfiction-text-step';
import type { NonFictionMergeResult, NonFictionNamesResult, NonFictionTiesResult } from './nonfiction.types';

/**
 * An invented two-chapter essay for the non-fiction step tests: defined terms, people, a work, a
 * school, an organisation, a footnote block inside chapter one and an author-year citation in
 * chapter two. Every model answer in these tests is written by hand; no model produced any of it.
 */
export const ESSAY_BLOCKS: readonly (readonly string[])[] = [
  [
    'Chapter One',
    'By a "habit loop" I mean a cue, a routine and a reward that follow one another. The habit loop was first described by Clara Dunmore in her essay The Quiet Engine.[1]',
    '[1] See Tobias Kern, Notes on Routine, p. 4.',
    'Dunmore studied at Harrow College, where she was a pupil of Peter Vance. Vance rejected the doctrine of willpower, which the Stoics had taught.',
    'Willpower is called here the capacity to act against a present wish. A habit loop, unlike willpower, needs no effort.',
  ],
  [
    'Chapter Two',
    'Keystone habits are habits that change other habits. A keystone habit is an example of a habit loop, as Dunmore showed (Kern 1990).',
    'Vance was a member of the Reform Society, which Dunmore founded in Leeds. Dunmore lived in Leeds for ten years.',
  ],
];

export const ESSAY: NamesBook = { title: 'On Habits', authors: ['Ann Writer'] };

function chapter(number: number, s: number, blocks: readonly string[]): { chapter: StoryChapter; raw: string } {
  const raw = blocks.join('');
  const starts = blocks.map((_, index) => blocks.slice(0, index).join('').length);
  return {
    raw,
    chapter: {
      number,
      s,
      title: `Chapter ${number}`,
      start: 0,
      end: raw.length,
      lines: storyLines(raw, starts, 0, raw.length),
      parts: [{ part: 1, start: 0, end: raw.length }],
    },
  };
}

type RawEntry = { name: string; aliases?: string[]; subkind: string; what?: string; definition?: string };

export const ESSAY_NAMES: Record<string, RawEntry[]> = {
  c1p1: [
    {
      name: 'habit loop',
      subkind: 'term',
      what: 'cue, routine and reward in sequence',
      definition: 'a cue, a routine and a reward that follow one another',
    },
    { name: 'Clara Dunmore', aliases: ['Dunmore'], subkind: 'person', what: 'first described the habit loop' },
    { name: 'The Quiet Engine', subkind: 'work', what: 'essay by Dunmore' },
    { name: 'Harrow College', subkind: 'organisation', what: 'where Dunmore studied' },
    { name: 'Peter Vance', aliases: ['Vance'], subkind: 'person', what: 'teacher of Dunmore' },
    { name: 'willpower', subkind: 'concept', what: 'acting against a present wish', definition: 'the capacity to act against a present wish' },
    { name: 'Stoics', subkind: 'school', what: 'taught the doctrine of willpower' },
    { name: 'Tobias Kern', subkind: 'person', what: 'author of a source' },
  ],
  c2p1: [
    {
      name: 'keystone habit',
      aliases: ['Keystone habits'],
      subkind: 'term',
      what: 'a habit that changes others',
      definition: 'habits that change other habits',
    },
    { name: 'habit loop', subkind: 'term', what: 'what a keystone habit is a case of' },
    { name: 'Dunmore', subkind: 'person', what: 'showed keystone habits; founded a society' },
    { name: 'Vance', subkind: 'person', what: 'member of the Reform Society' },
    { name: 'Reform Society', subkind: 'organisation', what: 'society founded by Dunmore' },
    { name: 'Leeds', subkind: 'place', what: 'where the society was founded' },
    { name: 'Kern', subkind: 'person', what: 'cited source' },
  ],
};

/** The essay as a non-fiction `text` result, with its raw sections and the note range of chapter one. */
export function essayText(blocks: readonly (readonly string[])[] = ESSAY_BLOCKS) {
  const built = blocks.map((lines, index) => chapter(index + 1, index + 2, lines));
  const chapters = built.map((item) => item.chapter);
  const passages = chapters.flatMap(chapterPassages);
  const noteRanges: NonFictionTextResult['noteRanges'] = {};
  for (const passage of passages) {
    const ranges = passage.text.split('\n').flatMap((line, at, lines) => {
      if (!/^\[\d+\] /u.test(line)) return [];
      const start = lines.slice(0, at).join('\n').length + (at > 0 ? 1 : 0);
      return [{ start, end: start + line.length }];
    });
    if (ranges.length > 0) noteRanges[passage.id] = ranges;
  }
  const text: NonFictionTextResult = { key: 'k'.repeat(64), chapters, passages, skipped: [], glossary: [], noteRanges };
  const raw = new Map(built.map((item) => [item.chapter.s, item.raw]));
  const span = (passage: string, words: string, from = 0): PassageSpan => {
    const source = passages.find((item) => item.id === passage)!.text;
    const offset = source.indexOf(words, from);
    if (offset < 0) throw new Error(`"${words}" is not in ${passage}`);
    return { passage, offset, text: words };
  };
  return { text, raw, span };
}

export interface EssayCast {
  text: NonFictionTextResult;
  raw: Map<number, string>;
  span: ReturnType<typeof essayText>['span'];
  names: Map<string, NonFictionNamesResult>;
  merge: NonFictionMergeResult;
  review: StoryReviewResult;
  id(name: string): number;
}

/** The essay through `names`, `merge` and `review`, from hand-written answers. */
export function essayCast(
  answers: Record<string, RawEntry[]> = ESSAY_NAMES,
  groups: (id: (name: string) => number) => unknown[] = () => [],
  blocks: readonly (readonly string[])[] = ESSAY_BLOCKS,
): EssayCast {
  const { text, raw, span } = essayText(blocks);
  const lexicon = nonFictionLexicon('en');
  const names = new Map<string, NonFictionNamesResult>();
  for (const passage of text.passages) {
    const answer = readNonFictionNamesAnswer({ entries: answers[passage.id] ?? [] })!;
    names.set(passage.id, checkNonFictionNames(answer, passage, ESSAY, lexicon, text.noteRanges[passage.id] ?? []));
  }
  const merge = mergeNonFictionNames(text.passages, names, lexicon.story);
  const id = (name: string) => {
    const found = merge.entities.find((entity) => entity.name === name);
    if (!found) throw new Error(`No entity ${name}`);
    return found.id;
  };
  const review = applyNonFictionReview(groups(id), merge, text, lexicon.story);
  return { text, raw, span, names, merge, review, id };
}

/** A step context over the essay's results with scripted replies. */
export function essayContext(
  results: Record<string, Record<string, unknown>>,
  reply: (request: AiStepRequest, index: number) => string | Error = () => '{}',
): FakeStepContext {
  return fakeStepContext(results, reply, { ...ESSAY, authors: [...ESSAY.authors] });
}

/** The checked ties and links of the essay, from hand-written relations per passage. */
export function essayLinks(cast: EssayCast, relations: Record<string, unknown[]>): NonFictionTiesResult[] {
  const lexicon = nonFictionLexicon('en');
  return cast.text.passages.map((passage) =>
    checkNonFictionLinks(
      relations[passage.id] ?? [],
      passage,
      nonFictionLinksCast(cast.names.get(passage.id)!),
      cast.merge.placement[passage.id],
      lexicon,
      cast.text.noteRanges[passage.id] ?? [],
    ),
  );
}

/** What the assembly of the essay takes, with nothing written yet beyond what is passed. */
export function essayAssembleInput(cast: EssayCast, more: Partial<NonFictionAssembleInput> = {}): NonFictionAssembleInput {
  return {
    textKey: cast.text.key,
    pipeline: 'nf.x1te1na1me1re1ti1li1pr1su1as1',
    builtAt: '2026-12-29T10:00:00.000Z',
    language: 'en',
    models: { fast: 'fast-model', careful: 'careful-model' },
    coverage: 1,
    sections: cast.text.chapters.map((item) => {
      const raw = cast.raw.get(item.s)!;
      return { s: item.s, title: item.title, chars: raw.length, h: sectionHash(raw), start: 0, end: raw.length, words: raw.split(/\s+/u).length };
    }) as NonFictionAssembleInput['sections'],
    text: cast.text,
    raw: cast.raw,
    names: cast.names,
    merge: cast.merge,
    review: cast.review,
    ties: [],
    lines: [],
    profiles: [],
    summaries: [],
    ...more,
  };
}
