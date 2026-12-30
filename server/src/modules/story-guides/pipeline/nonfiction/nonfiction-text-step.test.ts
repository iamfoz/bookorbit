import { existsSync } from 'fs';
import { join } from 'path';

import type { StoryGuideAnchor } from '@bookorbit/types';

import { AiJobFailure, type AiRunContext, type AiStepContext } from '../../../ai-jobs/ai-feature';
import { FIXTURES_DIR } from '../../testing/story-guide-fixtures';
import type { BookText, BookTextSection } from '../../text/book-text.types';
import { citationSpans, insideSpans, noteBlockSpans } from '../../text/citations';
import { STORY_TEXT_EXTRACTION_VERSION } from '../../text/extraction-version';
import { extractBookText } from '../../text/foliate-book-text';
import { sectionHash } from '../../text/section-text';
import { storySections, storyTextKey } from '../../text/story-sections';
import { StoryAnchors } from '../anchors';
import type { StoryGuideSubject } from '../story-guide-subject';
import { textAiStep, textStep, type StoryTextSource } from '../text-step';
import { linesUnits } from '../lines-step';
import {
  FRONT_LOOSE_WORDS,
  HEADING_UNIT_MIN_WORDS,
  nonFictionTextAiStep,
  nonFictionTextStep,
  type NonFictionTextResult,
} from './nonfiction-text-step';

function section(index: number, titles: string[], lines: string[]): BookTextSection {
  const blocks: number[] = [];
  let at = 0;
  for (const line of lines) {
    blocks.push(at);
    at += line.length;
  }
  const text = lines.join('');
  return { index, linear: true, titles, text, blocks, hash: sectionHash(text), error: null };
}

const prose = (seed: string, count = 30) =>
  Array.from({ length: count }, (_, at) => `${seed} Paragraph ${at + 1} goes on at some length about the matter in hand, as prose does.\n`);
const indexLines = Array.from({ length: 60 }, (_, at) => `Liberty, of thought; of the press ${12 + at}, ${40 + at}\n`);

function sample(): BookText {
  return {
    kind: 'epub',
    languages: ['en'],
    sections: [
      section(
        0,
        ['CHAPTER I.'],
        [
          'CHAPTER I.\n',
          ...prose('Liberty is the subject.[1]'),
          'FOOTNOTES:\n',
          '[1] Humboldt, The Sphere and Duties of Government, p. 11.\n',
          'A second paragraph of the same note, which names Sterling.\n',
          '[2] Ibid.\n',
          'The argument resumes with Socrates.\n',
          ...prose('Socrates was put to death.'),
        ],
      ),
      section(
        1,
        ['FOOTNOTES:', 'CHAPTER II.'],
        ['FOOTNOTES:\n', '[3] Autobiography, p. 190.\n', 'CHAPTER II.\n', ...prose('Trade is a social act.')],
      ),
      section(2, ['Glossary'], ['Glossary\n', 'Utility: the greatest happiness of the greatest number.\n', ...prose('Padding:')]),
      section(3, ['Index'], indexLines),
      section(4, ['CHAPTER III.'], prose('Authority is the subject.')),
    ],
  };
}

const EPIGRAPH = 'The grand, leading principle, towards which every argument unfolded in these pages directly converges, is human development.\n';

/**
 * A book whose first spine item holds a title page, an introduction, its notes, a contents block,
 * an epigraph and the first chapter, and whose last holds the tail of the second chapter, its
 * notes and the third chapter.
 */
function frontBook(options: { attribution?: string; introduction?: string; contents?: boolean; lead?: string[]; tailLines?: number } = {}): BookText {
  const introduction = options.introduction ?? 'INTRODUCTION. I.';
  const contents = [
    'CONTENTS.\n',
    'CHAPTER I.\n',
    'PAGE\n',
    'FIRST THINGS\n',
    '1\n',
    'CHAPTER II.\n',
    'SECOND THINGS\n',
    '28\n',
    'CHAPTER III.\n',
    'THIRD THINGS\n',
    '103\n',
  ];
  return {
    kind: 'epub',
    languages: ['en'],
    sections: [
      section(
        0,
        ['A Book of Things. By Ann Author.', introduction, 'II.', 'FOOTNOTES:', 'CHAPTER I. FIRST THINGS.'],
        [
          ...(options.lead ?? []),
          'A Book of Things. By Ann Author.\n',
          `${options.attribution ?? 'With an Introduction by B. Editor, LL.D.'}\n`,
          'The Pressmark Publishing Co., Ltd. London and New York\n',
          'To the beloved memory of her who inspired all that is best in these pages, I dedicate this volume.\n',
          `${introduction}\n`,
          ...prose('Ann Author was born in Leeds, as Editor recounts.', 20),
          'II.\n',
          ...prose('Her friend Mrs. Marginal shaped the book, Editor holds.', 20),
          'B. EDITOR.\n',
          'FOOTNOTES:\n',
          '[1] Life of Ann Author, chapter vi.\n',
          '[2] Ibid., p. 242.\n',
          ...(options.contents === false ? [] : contents),
          EPIGRAPH,
          'A BOOK OF THINGS.\n',
          'CHAPTER I. FIRST THINGS.\n',
          ...prose('First things come first.', 70),
        ],
      ),
      section(1, ['CHAPTER II. SECOND THINGS.'], ['CHAPTER II. SECOND THINGS.\n', ...prose('Second things follow.', 70)]),
      section(
        2,
        ['FOOTNOTES:', 'CHAPTER III. THIRD THINGS.'],
        [
          ...prose('Second things go on.', options.tailLines ?? 70),
          'FOOTNOTES:\n',
          '[3] A note to the second chapter.\n',
          'CHAPTER III. THIRD THINGS.\n',
          ...prose('Third things end it.', 70),
        ],
      ),
    ],
  };
}

function fronted(options: Parameters<typeof frontBook>[0] = {}, authors?: string[]) {
  const book = frontBook(options);
  const sections = storySections(book);
  const text = nonFictionTextStep(book, sections, 'key', { authors });
  return { book, sections, text, all: text.passages.map((passage) => passage.text).join('\n') };
}

function context(subject: Partial<StoryGuideSubject>): AiStepContext<StoryGuideSubject> {
  return { subject: subject as StoryGuideSubject } as AiStepContext<StoryGuideSubject>;
}

function offsetOf(anchor: StoryGuideAnchor | null): number {
  if (!anchor || !('o' in anchor)) throw new Error('no text anchor');
  return anchor.o;
}

describe('nonFictionTextStep', () => {
  const book = sample();
  const sections = storySections(book);
  const text = nonFictionTextStep(book, sections, 'key');

  it('makes chapters of the content sections only and reports the rest', () => {
    expect(sections.map((item) => item.s)).toEqual([0, 1, 2, 3, 4]);
    expect(text.key).toBe('key');
    expect(text.chapters.map((chapter) => [chapter.number, chapter.s, chapter.title])).toEqual([
      [1, 0, 'CHAPTER I.'],
      [2, 1, 'CHAPTER II.'],
      [3, 4, 'CHAPTER III.'],
    ]);
    expect(text.skipped).toEqual([
      { s: 2, title: 'Glossary', role: 'glossary' },
      { s: 3, title: 'Index', role: 'index' },
    ]);
    expect(text.glossary[0]).toEqual({ term: 'Utility', definition: 'the greatest happiness of the greatest number.', s: 2 });
    expect(text.passages.every((passage) => passage.s !== 2 && passage.s !== 3)).toBe(true);
    expect(text.passages.map((passage) => passage.id)).toEqual(
      text.chapters.flatMap((chapter) => text.passages.filter((p) => p.chapter === chapter.number).map((p) => p.id)),
    );
  });

  it('starts a chapter after the notes that open its section', () => {
    const second = text.passages.find((passage) => passage.chapter === 2)!;
    expect(second.text.startsWith('CHAPTER II.\nTrade is a social act.')).toBe(true);
    expect(text.passages.some((passage) => passage.text.includes('Autobiography, p. 190'))).toBe(false);
  });

  it('gives the note blocks inside a chapter as offsets into each passage text', () => {
    const ids = Object.keys(text.noteRanges);
    expect(ids).toHaveLength(1);
    const passage = text.passages.find((item) => item.id === ids[0])!;
    expect(passage.chapter).toBe(1);
    const ranges = text.noteRanges[passage.id];
    expect(ranges).toHaveLength(1);
    expect(passage.text.slice(ranges[0].start, ranges[0].end)).toBe(
      'FOOTNOTES:\n[1] Humboldt, The Sphere and Duties of Government, p. 11.\nA second paragraph of the same note, which names Sterling.\n[2] Ibid.',
    );
    const spans = noteBlockSpans(ranges);
    const inNote = (name: string) => {
      const at = passage.text.indexOf(name);
      return insideSpans(at, at + name.length, spans);
    };
    expect(inNote('Humboldt')).toBe(true);
    expect(inNote('Sterling')).toBe(true);
    expect(inNote('Socrates')).toBe(false);
  });

  it('splits a run of notes that crosses a passage boundary between the two passages', () => {
    const long: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(
          0,
          ['One'],
          [
            ...prose('Liberty is the subject.', 80),
            'FOOTNOTES:\n',
            ...Array.from(
              { length: 150 },
              (_, at) => `[${at + 1}] A note that runs on for a while, to fill a share of a passage with notes, number ${at + 1}.\n`,
            ),
            ...prose('The argument resumes.', 80),
          ],
        ),
      ],
    };
    const result = nonFictionTextStep(long, storySections(long), 'key');
    const noted = result.passages.filter((passage) => result.noteRanges[passage.id]);
    expect(noted.length).toBeGreaterThanOrEqual(2);
    const joined = noted.flatMap((passage) => result.noteRanges[passage.id].map((range) => passage.text.slice(range.start, range.end))).join('\n');
    expect(joined.startsWith('FOOTNOTES:\n[1] A note')).toBe(true);
    expect(joined.endsWith('number 150.')).toBe(true);
    expect(joined.split('\n')).toHaveLength(151);
    expect(joined).not.toContain('Liberty is the subject');
    expect(joined).not.toContain('The argument resumes');
  });

  it('keeps every line equal to its raw block, so anchors land in the raw text', () => {
    const raw = new Map(book.sections.map((item) => [item.index, item.text]));
    const anchors = new StoryAnchors(text, raw);
    for (const passage of text.passages) {
      const at = passage.text.indexOf('Paragraph 7');
      if (at < 0) continue;
      const anchor = anchors.span({ passage: passage.id, offset: at, text: 'Paragraph 7' });
      expect(anchor).toMatchObject({ s: passage.s, q: 'Paragraph 7' });
      expect(raw.get(passage.s)!.slice(offsetOf(anchor))).toMatch(/^Paragraph 7/);
    }
    for (const chapter of text.chapters) expect(anchors.through({ chapter: chapter.number, part: null })).toEqual({ s: chapter.s, end: true });
  });

  it('is the fiction text step for a book with no notes or matter', () => {
    const plain: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [section(0, ['One'], prose('Liberty.')), section(1, ['Two'], prose('Authority.'))],
    };
    const story = storySections(plain);
    expect(nonFictionTextStep(plain, story, 'key')).toEqual({
      ...textStep(plain, story, 'key'),
      skipped: [],
      glossary: [],
      noteRanges: {},
      frontMatter: [],
      backMatter: [],
    });
  });

  it.skipIf(!existsSync(join(FIXTURES_DIR, 'on-liberty.epub')))(
    'reads the non-fiction fixture: no footnote opens a chapter and every note range is notes',
    async () => {
      const fixture = await extractBookText(join(FIXTURES_DIR, 'on-liberty.epub'));
      const story = storySections(fixture);
      const result = nonFictionTextStep(fixture, story, storyTextKey(fixture, story, STORY_TEXT_EXTRACTION_VERSION));
      expect(result.chapters.map((chapter) => chapter.s)).toEqual(story.map((item) => item.s));
      expect(result.skipped).toEqual([]);
      for (const chapter of result.chapters) expect(chapter.lines[0].text).not.toMatch(/^(?:FOOTNOTES?:|\[\d+\])/);
      const ranges = Object.entries(result.noteRanges);
      expect(ranges.length).toBeGreaterThanOrEqual(1);
      for (const [id, found] of ranges) {
        const passage = result.passages.find((item) => item.id === id)!;
        for (const range of found) {
          expect(range.start).toBeGreaterThanOrEqual(0);
          expect(range.end).toBeLessThanOrEqual(passage.text.length);
          expect(range.start === 0 || passage.text[range.start - 1] === '\n').toBe(true);
          expect(range.end === passage.text.length || passage.text[range.end] === '\n').toBe(true);
          expect(passage.text.slice(range.start, range.end)).toMatch(/\[\d+\] /);
        }
      }
      const markers = result.passages.flatMap((passage) => citationSpans(passage.text).map((span) => passage.text.slice(span.start, span.end)));
      expect(markers.length).toBeGreaterThan(10);
      expect(markers.every((marker) => /^\[\d+\]$/.test(marker))).toBe(true);
      const raw = new Map(fixture.sections.map((item) => [item.index, item.text]));
      const anchors = new StoryAnchors(result, raw);
      for (const chapter of result.chapters) {
        const passage = result.passages.find((item) => item.chapter === chapter.number)!;
        const word = /\p{Lu}\p{Ll}{5,}/u.exec(passage.text)!;
        const at = offsetOf(anchors.span({ passage: passage.id, offset: word.index, text: word[0] }));
        expect(raw.get(chapter.s)!.slice(at, at + word[0].length)).toBe(word[0]);
        expect(at).toBeGreaterThanOrEqual(chapter.start);
      }
    },
  );
});

describe('nonFictionTextStep front matter', () => {
  it('starts the book after a title page, an introduction by another hand, its notes and the contents block', () => {
    const { book, text, all } = fronted();
    expect(text.chapters.map((chapter) => chapter.s)).toEqual([0, 1, 2]);
    expect(text.passages[0].text.startsWith(`${EPIGRAPH.trim()}\nA BOOK OF THINGS.\nCHAPTER I. FIRST THINGS.\nFirst things come first.`)).toBe(true);
    for (const gone of ['Editor', 'Pressmark', 'Mrs. Marginal', 'beloved memory', 'CONTENTS', 'PAGE', 'Life of Ann Author', 'SECOND THINGS\n28']) {
      expect(all).not.toContain(gone);
    }
    expect(text.frontMatter!.map((item) => [item.reason, item.heading])).toEqual([
      ['before-front-matter', null],
      ['matter-line', 'With an Introduction by B. Editor, LL.D.'],
      ['before-front-matter', null],
      ['introduction-by-another', 'INTRODUCTION. I.'],
      ['introduction-by-another', 'II.'],
      ['notes', 'FOOTNOTES:'],
      ['matter-line', 'CONTENTS.'],
      ['contents', 'CHAPTER I.'],
    ]);
    const raw = book.sections[0].text;
    const ranges = text.frontMatter!;
    expect(ranges[0].start).toBe(0);
    ranges.forEach((range, index) => expect(range.end).toBe(ranges[index + 1]?.start ?? text.chapters[0].start));
    expect(raw.slice(text.chapters[0].start).startsWith(EPIGRAPH)).toBe(true);
    expect(ranges.find((item) => item.heading === 'II.')!.words).toBeGreaterThan(300);
  });

  it('keeps every anchor after the cut on its raw text and stamps nothing before it', () => {
    const { book, text } = fronted();
    const raw = new Map(book.sections.map((item) => [item.index, item.text]));
    const anchors = new StoryAnchors(text, raw);
    const first = text.passages[0];
    for (const word of ['grand', 'CHAPTER I. FIRST THINGS.', 'Paragraph 3 ']) {
      const at = offsetOf(anchors.span({ passage: first.id, offset: first.text.indexOf(word), text: word }));
      expect(raw.get(0)!.slice(at, at + word.length)).toBe(word);
      expect(at).toBeGreaterThanOrEqual(text.chapters[0].start);
    }
    expect(text.chapters[0].start).toBeGreaterThan(raw.get(0)!.indexOf('B. EDITOR.'));
  });

  it('reads an introduction as the author\u2019s own unless the text gives it to someone else', () => {
    expect(fronted({ attribution: 'Second edition, revised' }).all).toContain('Mrs. Marginal');
    expect(fronted({ attribution: 'With an Introduction by the Author' }).all).toContain('Mrs. Marginal');
    expect(fronted({ attribution: 'With an Introduction by Ann Author' }, ['Ann Author']).all).toContain('Mrs. Marginal');
    expect(fronted({ attribution: 'With an Introduction by Ann Author' }).all).not.toContain('Mrs. Marginal');
    expect(fronted({ attribution: 'With a Preface by B. Editor' }).all).toContain('Mrs. Marginal');
    const own = fronted({ attribution: 'With an Introduction by the Author' });
    expect(own.text.passages[0].text.startsWith('INTRODUCTION. I.\nAnn Author was born in Leeds')).toBe(true);
    expect(own.text.frontMatter!.map((item) => item.reason)).toEqual([
      'before-front-matter',
      'matter-line',
      'before-front-matter',
      'before-front-matter',
      'matter-line',
      'contents',
    ]);
  });

  it('gives an introduction to another hand by its own heading', () => {
    const titled = fronted({ attribution: 'Second edition, revised', introduction: "EDITOR'S PREFACE. I." });
    expect(titled.all).not.toContain('Mrs. Marginal');
    expect(titled.text.frontMatter!.some((item) => item.reason === 'introduction-by-another')).toBe(true);
    const named = fronted({ attribution: 'Second edition, revised', introduction: 'Foreword by B. Editor' });
    expect(named.all).not.toContain('Ann Author was born in Leeds');
    expect(named.all).toContain('Mrs. Marginal');
  });

  it('keeps an introduction whose language has no words here, with all that follows it', () => {
    const { all, text } = fronted({ attribution: 'B. Editor el\u0151szav\u00E1val', introduction: 'EL\u0150SZ\u00D3. I.' });
    expect(all).toContain('Mrs. Marginal');
    expect(text.frontMatter).toEqual([]);
    expect(text.chapters[0].start).toBe(0);
    expect(text.chapters[0].title).toBe('CHAPTER I. FIRST THINGS.');
  });

  it('does not read the author\u2019s own introduction by an attribution that an earlier one has answered', () => {
    const titlePage = ['A Book of Things\n', 'With an Introduction by B. Editor\n'];
    const own = ['INTRODUCTION\n', ...prose('I set out my plan here.', 20), 'CHAPTER I. FIRST THINGS.\n', ...prose('First things come first.', 70)];
    const build = (editor: BookTextSection[]) => {
      const book: BookText = {
        kind: 'epub',
        languages: ['en'],
        sections: [
          section(0, ['Title Page'], [...titlePage, ...titlePage]),
          ...editor,
          section(2, ['INTRODUCTION', 'CHAPTER I. FIRST THINGS.'], own),
          section(3, ['CHAPTER II. SECOND THINGS.'], ['CHAPTER II. SECOND THINGS.\n', ...prose('Second things follow.', 70)]),
        ],
      };
      const sections = storySections(book);
      expect(sections.map((item) => item.s)).toEqual([2, 3]);
      return nonFictionTextStep(book, sections, 'key');
    };
    const answered = build([section(1, ['Introduction by B. Editor'], ['INTRODUCTION\n', ...prose('Editor on Ann Author.', 30)])]);
    expect(answered.frontMatter).toEqual([]);
    expect(answered.passages[0].text.startsWith('INTRODUCTION\nI set out my plan here.')).toBe(true);
    expect(answered.chapters[0].title).toBe('CHAPTER I. FIRST THINGS.');
    const open = build([]);
    expect(open.frontMatter!.map((item) => item.reason)).toEqual(['introduction-by-another']);
    expect(open.passages[0].text.startsWith('CHAPTER I. FIRST THINGS.')).toBe(true);
  });

  it('reads the contents list of a book that is one file by the headings it finds again below', () => {
    const list = ['Contents\n', 'Preface\n', 'One. Germs\n', 'Two. Genes\n', 'Notes\n'];
    const body = ['Preface\n', ...prose('I wrote this for my students.', 70), 'One. Germs\n', ...prose('Germs are small.', 70), 'Two. Genes\n'];
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(
          0,
          ['Contents', 'Preface', 'One. Germs', 'Two. Genes'],
          ['THE BOOK OF SMALL THINGS\n', ...list, ...body, ...prose('Genes are smaller.', 70)],
        ),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key');
    expect(text.frontMatter!.map((item) => [item.reason, item.heading])).toEqual([
      ['before-front-matter', null],
      ['matter-heading', 'Contents'],
    ]);
    expect(text.passages[0].text.startsWith('Preface\nI wrote this for my students.')).toBe(true);
    expect(text.chapters[0].title).toBe('Preface');
    const raw = book.sections[0].text;
    expect(text.chapters[0].parts.map((part) => part.start)).toEqual([
      raw.indexOf('Preface\nI wrote'),
      raw.indexOf('One. Germs\nGerms'),
      raw.indexOf('Two. Genes\nGenes'),
    ]);
    expect(Object.keys(text.noteRanges)).toEqual([]);
  });

  it('takes the matter titles that end a contents list with it, and no line after them as their note', () => {
    const list = ['A BOOK OF THINGS\n', 'CONTENTS\n', 'CHAPTER I. FIRST THINGS\n', 'CHAPTER II. SECOND THINGS\n', 'NOTES\n', 'INDEX\n'];
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(0, ['CHAPTER I. FIRST THINGS'], [...list, EPIGRAPH, 'CHAPTER I. FIRST THINGS\n', ...prose('First things come first.', 70)]),
        section(1, ['CHAPTER II. SECOND THINGS'], ['CHAPTER II. SECOND THINGS\n', ...prose('Second things follow.', 70)]),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key');
    expect(text.frontMatter!.map((item) => item.reason)).toEqual(['before-front-matter', 'matter-line', 'contents']);
    expect(text.passages[0].text.startsWith(`${EPIGRAPH.trim()}\nCHAPTER I. FIRST THINGS\n`)).toBe(true);
    expect(text.noteRanges).toEqual({});
  });

  it('does not take two headings printed one under the other for a contents list', () => {
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(
          0,
          ['PART I. BEGINNINGS', 'CHAPTER I. FIRST THINGS'],
          ['PART I.\n', 'BEGINNINGS\n', 'CHAPTER I.\n', 'FIRST THINGS\n', ...prose('First.', 70)],
        ),
        section(1, ['CHAPTER II. SECOND THINGS'], ['CHAPTER II. SECOND THINGS\n', ...prose('Second things follow.', 70)]),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key');
    expect(text.frontMatter).toEqual([]);
    expect(text.chapters[0].start).toBe(0);
  });

  it('ends a numbered introduction where the numerals start again or a word only looks like one', () => {
    const editor = [
      'Essays\n',
      'With an Introduction by B. Editor\n',
      'INTRODUCTION. I.\n',
      ...prose('Editor one.', 20),
      'II.\n',
      ...prose('Editor two.', 20),
    ];
    const build = (first: string, second: string) => {
      const book: BookText = {
        kind: 'epub',
        languages: ['en'],
        sections: [
          section(
            0,
            ['INTRODUCTION. I.', 'II.', first, second],
            [...editor, `${first}\n`, ...prose('Author one.', 40), `${second}\n`, ...prose('Author two.', 40)],
          ),
          section(1, ['CHAPTER III.'], ['CHAPTER III.\n', ...prose('Author three.', 40)]),
        ],
      };
      return nonFictionTextStep(book, storySections(book), 'key');
    };
    for (const [first, second] of [
      ['I.', 'II.'],
      ['Civil', 'Mild'],
    ]) {
      const text = build(first, second);
      expect(text.frontMatter!.map((item) => item.heading)).toEqual([null, 'With an Introduction by B. Editor', 'INTRODUCTION. I.', 'II.']);
      expect(text.passages[0].text.startsWith(`${first}\nAuthor one.`)).toBe(true);
      expect(text.chapters[0].title).toBe(first);
    }
  });

  it('does not leave out the stretch under a heading when a contents title after it is not found', () => {
    const build = (first: string) => {
      const lines = [
        'Dedication\n',
        'For my mother.\n',
        `${first}\n`,
        ...prose('Germs are small.', 40),
        'Chapter 2: Genes\n',
        ...prose('Genes are smaller.', 90),
      ];
      const book: BookText = {
        kind: 'epub',
        languages: ['en'],
        sections: [
          section(0, ['Dedication', 'Chapter 1: Germs', 'Chapter 2: Genes'], lines),
          section(1, ['Chapter 3'], ['Chapter 3\n', ...prose('Cells.', 60)]),
        ],
      };
      return nonFictionTextStep(book, storySections(book), 'key');
    };
    const found = build('Chapter 1: Germs');
    expect(found.frontMatter!.map((item) => [item.reason, item.heading])).toEqual([['matter-heading', 'Dedication']]);
    expect(found.passages[0].text.startsWith('Chapter 1: Germs\nGerms are small.')).toBe(true);
    const unfound = build('ONE');
    expect(unfound.frontMatter!.map((item) => [item.reason, item.heading, item.words])).toEqual([['matter-line', 'Dedication', 1]]);
    expect(unfound.passages[0].text.startsWith('For my mother.\nONE\nGerms are small.')).toBe(true);
    expect(unfound.chapters[0].title).toBe('Chapter 2: Genes');
  });

  it('ends a contents list at the first chapter with text under it when no contents title follows the list', () => {
    const paragraph = `${'The kiln is lit at dusk and cools by the third morning, as every potter of the town knows. '.repeat(4)}\n`;
    const build = (lines: string[], titles = ['A Book of Pots', 'Table of Contents']) => {
      const book: BookText = {
        kind: 'epub',
        languages: ['en'],
        sections: [section(0, titles, lines), section(1, ['Talk III'], ['Talk III\n', ...prose('Glazes.', 90)])],
      };
      return nonFictionTextStep(book, storySections(book), 'key');
    };
    const list = ['A Book of Pots\n', 'Table of Contents\n', 'Chapter I    Clay and Water\n', 'Chapter II    The Kiln\n', 'Chapter III    Glazes\n'];
    const body = [
      'Week 1\n',
      'CHAPTER I\n',
      'CLAY AND WATER\n',
      ...Array<string>(6).fill(paragraph),
      'CHAPTER II\n',
      ...Array<string>(6).fill(paragraph),
    ];
    const text = build([...list, ...body]);
    expect(text.frontMatter!.map((item) => [item.reason, item.heading, item.words])).toEqual([
      ['before-front-matter', null, 4],
      ['matter-heading', 'Table of Contents', 17],
    ]);
    expect(text.passages[0].text.startsWith('CHAPTER I\nCLAY AND WATER\nThe kiln is lit')).toBe(true);
    // A list alone in its file goes whole, and so does a dedication with a paragraph of its own.
    expect(build(list).passages[0].text.startsWith('Talk III')).toBe(true);
    const dedication = build(['Dedication\n', paragraph, 'CHAPTER I\n', ...Array<string>(6).fill(paragraph)], ['Dedication', 'CHAPTER I']);
    expect(dedication.passages[0].text.startsWith('CHAPTER I\nThe kiln')).toBe(true);
  });

  it('knows the author by a surname written before a comma', () => {
    const attribution = 'With an Introduction by A. Author';
    expect(fronted({ attribution }, ['Author, Ann Beatrice']).all).toContain('Mrs. Marginal');
    expect(fronted({ attribution }, ['Ann Beatrice Author']).all).toContain('Mrs. Marginal');
    expect(fronted({ attribution }, ['Editor, Ann Author']).all).not.toContain('Mrs. Marginal');
  });

  it('does not read a title that opens with an introduction word as an attribution unless the authors are known', () => {
    const build = (authors?: string[]) => {
      const own = [
        'An Introduction to Logic by John Smith\n',
        'Introduction\n',
        ...prose('I set out my plan here.', 30),
        'Chapter 1\n',
        ...prose('One.', 60),
      ];
      const book: BookText = {
        kind: 'epub',
        languages: ['en'],
        sections: [section(0, ['Introduction', 'Chapter 1'], own), section(1, ['Chapter 2'], ['Chapter 2\n', ...prose('Two.', 60)])],
      };
      return nonFictionTextStep(book, storySections(book), 'key', { authors });
    };
    for (const authors of [undefined, ['John Smith']]) {
      const text = build(authors);
      expect(text.frontMatter).toEqual([]);
      expect(text.passages[0].text).toContain('I set out my plan here.');
    }
    expect(build(['Ann Author']).frontMatter!.map((item) => item.reason)).toEqual(['before-front-matter', 'introduction-by-another']);
  });

  it('takes an attribution for answered by an earlier section the contents call an introduction, whatever its text prints', () => {
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(0, ['Title Page'], ['A Book of Things\n', 'With an Introduction by B. Editor\n']),
        section(1, ['Introduction by B. Editor'], prose('Editor on Ann Author.', 30)),
        section(
          2,
          ['INTRODUCTION', 'CHAPTER I. FIRST THINGS.'],
          ['INTRODUCTION\n', ...prose('I set out my plan here.', 20), 'CHAPTER I. FIRST THINGS.\n', ...prose('First things come first.', 70)],
        ),
        section(3, ['CHAPTER II. SECOND THINGS.'], ['CHAPTER II. SECOND THINGS.\n', ...prose('Second things follow.', 70)]),
      ],
    };
    const sections = storySections(book);
    expect(sections.map((item) => item.s)).toEqual([2, 3]);
    const text = nonFictionTextStep(book, sections, 'key');
    expect(text.frontMatter).toEqual([]);
    expect(text.passages[0].text.startsWith('INTRODUCTION\nI set out my plan here.')).toBe(true);
  });

  it('leaves front matter alone once more than a few loose words stand before it', () => {
    const words = (text: string) => text.split(/\s+/u).filter(Boolean).length;
    const lead = prose('The author opens with a preface of her own.', 30);
    expect(lead.reduce((total, line) => total + words(line), 0)).toBeGreaterThan(FRONT_LOOSE_WORDS);
    const { all, text } = fronted({ lead });
    expect(text.frontMatter).toEqual([]);
    expect(all).toContain('The author opens with a preface of her own.');
    expect(all).toContain('Mrs. Marginal');
    expect(text.chapters[0].start).toBe(0);
  });

  it('cuts nothing when most of the book would go', () => {
    const book = frontBook();
    book.sections.splice(1);
    book.sections[0] = section(
      0,
      ['INTRODUCTION. I.', 'CHAPTER I. FIRST THINGS.'],
      [
        'With an Introduction by B. Editor\n',
        'INTRODUCTION. I.\n',
        ...prose('Editor goes on.', 200),
        'CHAPTER I. FIRST THINGS.\n',
        ...prose('Brief.', 10),
      ],
    );
    const text = nonFictionTextStep(book, storySections(book), 'key');
    expect(text.frontMatter).toEqual([]);
    expect(text.chapters[0].start).toBe(0);
  });
});

describe('nonFictionTextStep units and titles', () => {
  it('titles each chapter by the first chapter heading its text prints', () => {
    const { text, sections } = fronted();
    expect(sections.map((item) => item.title)).toEqual(['A Book of Things. By Ann Author.', 'CHAPTER II. SECOND THINGS.', 'FOOTNOTES:']);
    expect(text.chapters.map((chapter) => chapter.title)).toEqual([
      'CHAPTER I. FIRST THINGS.',
      'CHAPTER II. SECOND THINGS.',
      'CHAPTER III. THIRD THINGS.',
    ]);
  });

  it('keeps a section title the text prints nowhere, and takes no part heading further down for it', () => {
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(
          0,
          ['Chapter 1: Germs', 'Koch and Pasteur'],
          ['1\n', ...prose('Germs are small.', 40), 'Koch and Pasteur\n', ...prose('Koch saw them.', 40)],
        ),
        section(1, ['Chapter 2'], ['Chapter 2\n', ...prose('Two.', 60)]),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key');
    expect(text.chapters.map((chapter) => chapter.title)).toEqual(['Chapter 1: Germs', 'Chapter 2']);
  });

  it('cuts units and passages at a chapter heading inside a section', () => {
    const { book, text } = fronted();
    const raw = book.sections[2].text;
    const heading = raw.indexOf('CHAPTER III. THIRD THINGS.');
    const chapter = text.chapters[2];
    expect(chapter.parts).toEqual([
      { part: 1, start: 0, end: heading },
      { part: 2, start: heading, end: raw.length },
    ]);
    const passages = text.passages.filter((passage) => passage.chapter === 3);
    expect(passages.map((passage) => passage.id)).toEqual(passages.map((_, index) => `c3p${index + 1}`));
    expect(passages.every((passage) => passage.end <= heading || passage.start >= heading)).toBe(true);
    expect(passages.find((passage) => passage.start === heading)!.text.startsWith('CHAPTER III. THIRD THINGS.\nThird things end it.')).toBe(true);
    expect(passages.map((passage) => passage.text).join('\n')).toBe(chapter.lines.map((line) => line.text).join('\n'));

    const { units, unitOf } = linesUnits(text);
    expect(units.map((unit) => unit.id)).toEqual(['c1', 'c2', 'c3p1', 'c3p2']);
    for (const passage of passages) expect(units[unitOf.get(passage.id)!].id).toBe(passage.start < heading ? 'c3p1' : 'c3p2');
    const anchors = new StoryAnchors(text, new Map(book.sections.map((item) => [item.index, item.text])));
    const through = anchors.through({ chapter: 3, part: 1 });
    expect(offsetOf(through)).toBeLessThan(heading);
    expect(through).toMatchObject({ s: 2, q: '[3] A note to the second chapter.' });
    expect(anchors.through({ chapter: 3, part: 2 })).toEqual({ s: 2, end: true });
    const noted = Object.keys(text.noteRanges);
    expect(noted).toHaveLength(1);
    expect(unitOf.get(noted[0])).toBe(units.findIndex((unit) => unit.id === 'c3p1'));
  });

  it('makes no unit of a few lines before or after a heading', () => {
    const { text } = fronted({ tailLines: 20 });
    const words = prose('Second things go on.', 20).reduce((total, line) => total + line.split(/\s+/u).filter(Boolean).length, 0);
    expect(words).toBeLessThan(HEADING_UNIT_MIN_WORDS);
    expect(text.chapters[2].parts).toHaveLength(1);
    expect(text.chapters[0].parts).toHaveLength(1);
    expect(text.chapters[2].title).toBe('CHAPTER III. THIRD THINGS.');
  });

  it.skipIf(!existsSync(join(FIXTURES_DIR, 'on-liberty.epub')))(
    'reads the non-fiction fixture from its first chapter, by its real chapters',
    async () => {
      const fixture = await extractBookText(join(FIXTURES_DIR, 'on-liberty.epub'));
      const story = storySections(fixture);
      const result = nonFictionTextStep(fixture, story, 'key', { authors: ['John Stuart Mill'] });
      expect(result.chapters.map((chapter) => chapter.title)).toEqual([
        'CHAPTER I. INTRODUCTORY.',
        'CHAPTER II. OF THE LIBERTY OF THOUGHT AND DISCUSSION.',
        'CHAPTER III. OF INDIVIDUALITY, AS ONE OF THE ELEMENTS OF WELL-BEING.',
        'CHAPTER IV. OF THE LIMITS TO THE AUTHORITY OF SOCIETY OVER THE INDIVIDUAL.',
        'CHAPTER V. APPLICATIONS.',
      ]);
      expect(result.passages[0].text.startsWith('The grand, leading principle')).toBe(true);
      const all = result.passages.map((passage) => passage.text).join('\n');
      for (const gone of ['Courtney', 'Mrs. Taylor', 'CONTENTS', 'Walter Scott', 'To the beloved and deplored memory'])
        expect(all).not.toContain(gone);
      expect(all).toContain('Wilhelm von Humboldt');
      const reasons = new Set(result.frontMatter!.map((item) => item.reason));
      expect([...reasons].sort()).toEqual(['before-front-matter', 'contents', 'introduction-by-another', 'matter-line', 'notes']);
      const cutWords = result.frontMatter!.reduce((total, item) => total + item.words, 0);
      expect(cutWords).toBeGreaterThan(4000);
      expect(cutWords).toBeLessThan(4500);
      const third = result.chapters[2];
      const heading = third.lines.find((line) => line.text.startsWith('CHAPTER III.'))!.at;
      expect(third.parts.map((part) => part.start)).toEqual([third.start, heading]);
      expect(result.passages.filter((passage) => passage.chapter === 3).every((passage) => passage.end <= heading || passage.start >= heading)).toBe(
        true,
      );
      expect(linesUnits(result).units.map((unit) => unit.id)).toEqual(['c1', 'c2p1', 'c2p2', 'c2p3', 'c3p1', 'c3p2', 'c4', 'c5p1', 'c5p2']);
    },
  );
});

describe('nonFictionTextStep around a preface', () => {
  const OWN_CLOSE = ['May 1931\n', 'EDITH MARLOW\n', 'Harrow College\n'];
  const LIST = ['Contents\n', 'I.\n', 'THE MILL\n', 'II.\n', 'THE BRIDGE\n', 'INDEX\n'];
  const thanks = 'My thanks are due to Messrs. Hale and Co. for leave to print two maps, and to Miss R. Thorne for the index.\n';

  function prefaced(second: { heading: string; lines: string[] } | null, authors: string[] = ['Edith Marlow']) {
    const titles = [
      'River Lives',
      "Author's Preface",
      ...(second ? [second.heading] : []),
      'Contents',
      'List of Illustrations',
      'CHAPTER I',
      'The Mill',
    ];
    const lines = [
      'River Lives\n',
      'EDITH MARLOW\n',
      'First published, 1931\n',
      "Author's Preface\n",
      ...prose('I went to the river for its people.', 24),
      thanks,
      ...OWN_CLOSE,
      ...(second ? [`${second.heading}\n`, ...second.lines] : []),
      ...LIST,
      'List of Illustrations\n',
      'THE MILL FROM THE SOUTH\n',
      'CHAPTER I\n',
      'The Mill\n',
      ...prose('The mill turned all night.', 60),
    ];
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(0, titles, lines),
        section(1, ['CHAPTER II', 'The Bridge'], ['CHAPTER II\n', 'The Bridge\n', ...prose('The bridge fell in spring.', 60)]),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key', { authors });
    return { book, text, all: text.passages.map((passage) => passage.text).join('\n') };
  }
  const about = prose('She left it unfinished.', 6);
  const signed = { heading: 'Preface to the Third Edition', lines: [...about, 'April, 1958\n', 'B.R. HOLLIS\n', 'Harrow, London.\n'] };

  it('keeps the author\u2019s preface and leaves out the title page, a later preface signed by another, the contents and the list of plates', () => {
    const { text, all } = prefaced(signed);
    expect(text.passages[0].text.startsWith("Author's Preface\nI went to the river")).toBe(true);
    for (const gone of ['River Lives', 'First published', 'HOLLIS', 'She left it unfinished', 'Contents', 'FROM THE SOUTH'])
      expect(all).not.toContain(gone);
    expect(all).toContain('Harrow College\nCHAPTER I\nThe Mill\n');
    expect(text.frontMatter!.map((item) => [item.reason, item.heading])).toEqual([
      ['before-front-matter', null],
      ['introduction-by-another', 'Preface to the Third Edition'],
      ['matter-heading', 'Contents'],
      ['matter-heading', 'List of Illustrations'],
    ]);
    expect(text.chapters[0].title).toBe('CHAPTER I. The Mill');
  });

  it('makes no passage or unit across what was left out, and anchors the last words before it', () => {
    const { book, text } = prefaced(signed);
    const raw = book.sections[0].text;
    const gap = raw.indexOf('Preface to the Third Edition');
    const chapter = raw.indexOf('CHAPTER I\n');
    expect(text.chapters[0].parts.map((part) => [part.start, part.end])).toEqual([
      [raw.indexOf("Author's Preface"), gap],
      [chapter, raw.length],
    ]);
    expect(text.passages.every((passage) => passage.s !== 0 || passage.end <= gap || passage.start >= chapter)).toBe(true);
    const anchors = new StoryAnchors(text, new Map(book.sections.map((item) => [item.index, item.text])));
    expect(anchors.through({ chapter: 1, part: 1 })).toEqual({ s: 0, o: raw.indexOf('Harrow College'), q: 'Harrow College' });
    for (const passage of text.passages) {
      let offset = 0;
      for (const line of passage.text.split('\n')) {
        const word = line.split(' ')[0];
        const at = offsetOf(anchors.span({ passage: passage.id, offset, text: word }));
        expect(book.sections[passage.s].text.slice(at, at + word.length)).toBe(word);
        offset += line.length + 1;
      }
    }
  });

  it('gives a few lines before what was left out to the unit after them', () => {
    const lines = ['Preface\n', ...prose('I wrote this.', 3), ...LIST, 'CHAPTER I\n', 'The Mill\n', ...prose('The mill turned.', 60)];
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(0, ['Preface', 'Contents', 'CHAPTER I', 'The Mill'], lines),
        section(1, ['CHAPTER II', 'The Bridge'], ['CHAPTER II\n', 'The Bridge\n', ...prose('The bridge fell.', 60)]),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key');
    expect(text.chapters[0].parts).toEqual([{ part: 1, start: 0, end: book.sections[0].text.length }]);
    expect(text.passages.filter((passage) => passage.chapter === 1).map((passage) => passage.text.split('\n')[0])).toEqual(['Preface', 'CHAPTER I']);
  });

  it('takes an unsigned preface for another\u2019s only when it names the author in full more than once', () => {
    const heading = 'Preface to the Second Edition';
    const named = prose('Edith Marlow began this book in Leeds.', 6);
    expect(prefaced({ heading, lines: named }).all).not.toContain('began this book');
    expect(prefaced({ heading, lines: named }, ['Marlow, Edith']).all).not.toContain('began this book');
    expect(prefaced({ heading, lines: about }).all).toContain('She left it unfinished');
    expect(prefaced({ heading, lines: [...named, 'E. MARLOW\n'] }).all).toContain('began this book');
    expect(prefaced({ heading, lines: [...about, 'NEW YORK, 1958\n'] }).all).toContain('She left it unfinished');
    expect(prefaced({ heading, lines: named }, []).all).toContain('began this book');
  });

  it('reads a signature that ends in a full stop, and no place, degree or date line as one', () => {
    const heading = 'Preface to the Third Edition';
    const closed = (lines: string[], authors?: string[]) => {
      const { all, text } = prefaced({ heading, lines: [...about, ...lines.map((line) => `${line}\n`)] }, authors);
      const gone = !all.includes('She left it unfinished');
      expect((text.frontMatter ?? []).some((item) => item.reason === 'introduction-by-another')).toBe(gone);
      return gone;
    };
    for (const name of ['B. HOLLIS.', 'B.R. Hollis.', 'B. R. HOLLIS.', 'Bertram R. Hollis.', 'B. HOLLIS, Harrow.', 'B. Hollis', 'B. Hollis, Harrow'])
      expect([name, closed([name])]).toEqual([name, true]);
    for (const line of [
      'N. York.',
      'N. York, May 1958.',
      'N. York, 3 May 1958',
      'M. Phil.',
      'B. Sc.',
      'St. Albans.',
      'Harrow, London.',
      'B. R. Hist. Soc.',
      'The End.',
      'April, 1958.',
    ])
      expect([line, closed([line])]).toEqual([line, false]);
    expect(closed(['E. MARLOW.'])).toBe(false);
    expect(closed(['J. S. HALE.'], ['John Hale'])).toBe(false);
    expect(closed(['J. S. HALE.'], ['Edith Marlow', 'Hale, John S.'])).toBe(false);
    expect(closed(['J. S. HALE.'])).toBe(true);
    expect(closed(['J. S. HALE.'], [])).toBe(false);
  });

  it('marks the lines of thanks in the author\u2019s preface, so a name found only there makes no entry', () => {
    const { text } = prefaced(signed);
    const [[id, ranges], ...rest] = Object.entries(text.noteRanges);
    expect(rest).toEqual([]);
    const passage = text.passages.find((item) => item.id === id)!;
    expect(ranges.map((range) => passage.text.slice(range.start, range.end))).toEqual([thanks.trim()]);
  });

  it('leaves a prologue before the author\u2019s introduction where it is', () => {
    const prologue = `${'The river rose in the night and took the lower bridge with it. '.repeat(5).trim()}\n`;
    const build = (opening: string[]) => {
      const lines = [
        ...opening,
        'Introduction\n',
        ...prose('I went to the river.', 40),
        'Contents\n',
        'I.\n',
        'CHAPTER I\n',
        ...prose('The mill turned.', 60),
      ];
      const book: BookText = {
        kind: 'epub',
        languages: ['en'],
        sections: [
          section(0, ['Before the Flood', 'Introduction', 'Contents', 'CHAPTER I'], lines),
          section(1, ['CHAPTER II'], ['CHAPTER II\n', ...prose('The bridge fell.', 60)]),
        ],
      };
      return nonFictionTextStep(book, storySections(book), 'key');
    };
    expect(build(['Before the Flood\n', prologue]).passages[0].text.startsWith('Before the Flood\nThe river rose')).toBe(true);
    expect(build(['Before the Flood\n', 'For my father.\n']).passages[0].text.startsWith('Introduction\nI went')).toBe(true);
  });

  it('cuts nothing before an introduction that is a part of the first chapter', () => {
    for (const [heading, more] of [
      ['1. Germs', ['Contents\n', 'I.\n']],
      ['1. Germs', []],
      ['Germs', []],
    ] as [string, string[]][]) {
      const lines = [`${heading}\n`, 'Introduction\n', ...prose('Germs are small.', 20), ...more, 'History\n', ...prose('Koch saw them.', 60)];
      const book: BookText = {
        kind: 'epub',
        languages: ['en'],
        sections: [
          section(0, [heading, 'Introduction', ...(more.length > 0 ? ['Contents'] : []), 'History'], lines),
          section(1, ['2. Genes'], ['2. Genes\n', ...prose('Genes are smaller.', 60)]),
        ],
      };
      const text = nonFictionTextStep(book, storySections(book), 'key');
      expect(text.frontMatter).toEqual([]);
      expect(text.chapters.map((chapter) => chapter.title)).toEqual([heading, '2. Genes']);
      expect(text.passages[0].text.startsWith(`${heading}\nIntroduction\n`)).toBe(true);
    }
  });

  it('goes on past a file that is the author\u2019s preface alone', () => {
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(0, ["Author's Preface"], ["Author's Preface\n", ...prose('I went to the river.', 40)]),
        section(1, [signed.heading], [`${signed.heading}\n`, ...prose('She left it unfinished.', 40), 'B.R. HOLLIS\n']),
        section(2, ['CHAPTER I'], ['CHAPTER I\n', ...prose('The mill turned.', 60)]),
        section(3, ['CHAPTER II'], ['CHAPTER II\n', ...prose('The bridge fell.', 60)]),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key', { authors: ['Edith Marlow'] });
    expect(text.chapters.map((chapter) => [chapter.s, chapter.title])).toEqual([
      [0, "Author's Preface"],
      [2, 'CHAPTER I'],
      [3, 'CHAPTER II'],
    ]);
  });
});

describe('nonFictionTextStep chapters across files', () => {
  it('carries a chapter over file breaks, up to the notes that end the book', () => {
    const notes = Array.from({ length: 30 }, (_, at) => `${at + 1}. Ibid., and compare the second essay on the same subject.\n`);
    const book: BookText = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        section(0, ['CHAPTER I', 'The Mill'], ['CHAPTER I\n', 'The Mill\n', ...prose('The mill turned.', 40)]),
        section(
          1,
          ['4. THE MILLER', 'CONCLUSION', 'CHAPTER II', 'THE BRIDGE'],
          [
            '4. THE MILLER\n',
            ...prose('The miller slept.', 15),
            'CONCLUSION\n',
            ...prose('So the mill ends.', 15),
            'CHAPTER II\n',
            'THE BRIDGE\n',
            ...prose('The bridge fell.', 60),
          ],
        ),
        section(2, [], prose('The bridge was built again.', 40)),
        section(3, ['CHAPTER III', 'The Weir'], [...prose('The bridge stood.', 60), 'CHAPTER III\n', 'The Weir\n', ...prose('The weir held.', 30)]),
        section(
          4,
          ['Notes and Sources'],
          [...prose('The weir broke in the second winter.', 10), 'Notes and Sources\n', 'CHAPTER I\n', 'THE MILL\n', ...notes],
        ),
      ],
    };
    const text = nonFictionTextStep(book, storySections(book), 'key');
    expect(text.chapters.map((chapter) => chapter.title)).toEqual([
      'CHAPTER I. The Mill',
      'CHAPTER II. THE BRIDGE',
      'CHAPTER II. THE BRIDGE',
      'CHAPTER II. THE BRIDGE',
      'CHAPTER III. The Weir',
    ]);
    expect(text.passages[text.passages.length - 1].text).toContain('The weir broke in the second winter.');
    expect(text.passages.map((passage) => passage.text).join('\n')).not.toContain('Ibid.');
    expect(text.backMatter).toMatchObject([{ s: 4, role: 'notes', heading: 'Notes and Sources' }]);
  });
});

describe('nonFictionTextAiStep', () => {
  const book = sample();
  const sections = storySections(book);
  const source = (key: string): StoryTextSource => ({ read: () => Promise.resolve({ book, sections, key }) });

  it('has the shape of the fiction text step', () => {
    const fiction = textAiStep(source('key'));
    const step = nonFictionTextAiStep(source('key'));
    expect({ id: step.id, slot: step.slot, dependsOn: step.dependsOn, sequential: step.sequential, optional: step.optional }).toEqual({
      id: fiction.id,
      slot: fiction.slot,
      dependsOn: fiction.dependsOn,
      sequential: fiction.sequential,
      optional: fiction.optional,
    });
    expect(step.version).toBe(4);
    const ctx = context({ key: 'key' }) as AiRunContext<StoryGuideSubject>;
    expect(step.units(ctx)).toEqual([{ id: 'book' }]);
    expect(step.fingerprint(ctx, { id: 'book' })).toBe('key');
  });

  it('reads the book again when its authors change, since they decide whose an introduction is', () => {
    const step = nonFictionTextAiStep(source('key'));
    const named = context({ key: 'key', authors: ['Ann Author'] }) as AiRunContext<StoryGuideSubject>;
    expect(step.fingerprint(named, { id: 'book' })).not.toBe('key');
  });

  it('hands the authors to the text step', async () => {
    const fronted = frontBook({ attribution: 'With an Introduction by Ann Author' });
    const story = storySections(fronted);
    const read: StoryTextSource = { read: () => Promise.resolve({ book: fronted, sections: story, key: 'key' }) };
    const result = await nonFictionTextAiStep(read).run(context({ key: 'key', authors: ['Ann Author'] }), { id: 'book' });
    expect(result).toEqual(nonFictionTextStep(fronted, story, 'key', { authors: ['Ann Author'] }));
    expect((result as NonFictionTextResult).frontMatter!.some((item) => item.reason === 'introduction-by-another')).toBe(false);
  });

  it('returns the non-fiction text result', async () => {
    const result = await nonFictionTextAiStep(source('key')).run(context({ key: 'key' }), { id: 'book' });
    expect(result).toEqual(nonFictionTextStep(book, sections, 'key'));
  });

  it('fails as the fiction step does when the file cannot be read or its text changed', async () => {
    const broken: StoryTextSource = { read: () => Promise.reject(new Error('no such file')) };
    const unreadable = await nonFictionTextAiStep(broken)
      .run(context({ key: 'key' }), { id: 'book' })
      .catch((error: unknown) => error);
    expect(unreadable).toBeInstanceOf(AiJobFailure);
    expect(unreadable).toMatchObject({ reason: 'unreadable', message: 'no such file' });
    const changed = await nonFictionTextAiStep(source('other'))
      .run(context({ key: 'key' }), { id: 'book' })
      .catch((error: unknown) => error);
    expect(changed).toBeInstanceOf(AiJobFailure);
    expect(changed).toMatchObject({ reason: 'source-changed' });
  });
});
