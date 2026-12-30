import { existsSync } from 'fs';
import { join } from 'path';

import { StoryAnchors } from '../pipeline/anchors';
import { textStep } from '../pipeline/text-step';
import { FIXTURES_DIR } from '../testing/story-guide-fixtures';
import type { BookText, BookTextSection } from './book-text.types';
import { extractBookText } from './foliate-book-text';
import { nonFictionSections } from './nonfiction-sections';
import { sectionHash } from './section-text';
import { storySections } from './story-sections';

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

function book(...sections: BookTextSection[]): BookText {
  return { kind: 'epub', languages: ['en'], sections };
}

const prose = (seed: string) =>
  Array.from({ length: 30 }, (_, at) => `${seed} Paragraph ${at + 1} goes on at some length about the matter in hand, as prose does.\n`);
const indexLines = Array.from({ length: 60 }, (_, at) => `Liberty, of thought; of the press ${12 + at}, ${40 + at}\n`);
const bracketNotes = Array.from(
  { length: 40 },
  (_, at) => `[${at + 1}] See the Autobiography, where the point is made at greater length than here.\n`,
);
const plainNotes = Array.from({ length: 40 }, (_, at) => `${at + 1}. Ibid., and compare the remarks of the second essay on the same subject.\n`);
const entries = Array.from(
  { length: 30 },
  (_, at) => `Bentham, Jeremy. An Introduction to the Principles of Morals and Legislation, volume ${at + 1}. London: Payne, 17${60 + at}.\n`,
);

function plan(result: BookText) {
  const sections = storySections(result);
  return { sections, plan: nonFictionSections(result, sections) };
}

describe('nonFictionSections', () => {
  it('skips notes, a bibliography and an index in the middle of a book, by their shape', () => {
    const result = book(
      section(0, ['Part One'], prose('Liberty is the subject.')),
      section(1, ['Commentary'], bracketNotes),
      section(2, ['Works'], entries),
      section(3, ['Names'], indexLines),
      section(4, ['Part Two'], prose('Authority is the subject.')),
    );
    const { sections, plan: found } = plan(result);
    expect(sections.map((item) => item.s)).toEqual([0, 1, 2, 3, 4]);
    expect(found.content.map((item) => item.s)).toEqual([0, 4]);
    expect(found.skipped).toEqual([
      { s: 1, title: 'Commentary', role: 'notes' },
      { s: 2, title: 'Works', role: 'bibliography' },
      { s: 3, title: 'Names', role: 'index' },
    ]);
    expect(found.titles).toEqual({ 0: 'Part One', 4: 'Part Two' });
  });

  it('keeps chapters whose paragraphs end in a note number or a year: an index entry is short or mostly page numbers', () => {
    const cited = Array.from(
      { length: 30 },
      (_, at) => `The treaty was signed after a long negotiation between the powers, and its results were felt for a generation.${at + 1}\n`,
    );
    const dated = Array.from(
      { length: 30 },
      (_, at) => `The congress met again in the spring, and the ministers argued over the frontier until the autumn of ${1800 + at}.\n`,
    );
    const longIndex = Array.from(
      { length: 30 },
      (_, at) =>
        `Liberty, of thought and discussion ${at + 3}, ${at + 9}, ${at + 14}; of the press ${at + 21}, ${at + 30}; of tastes and pursuits ${at + 41}, ${at + 52}\n`,
    );
    const result = book(
      section(0, ['Chapter 1'], cited),
      section(1, ['Chapter 2'], dated),
      section(2, ['Names'], longIndex),
      section(3, ['Chapter 3'], prose('Authority is the subject.')),
    );
    const { plan: found } = plan(result);
    expect(found.content.map((item) => item.s)).toEqual([0, 1, 3]);
    expect(found.skipped).toEqual([{ s: 2, title: 'Names', role: 'index' }]);
  });

  it('keeps the contents title of a chapter when no other title is there to name it', () => {
    const result = book(
      section(0, ['Chapter 1'], prose('Liberty is the subject.')),
      section(1, ['Appendix A'], prose('The method is set out.')),
      section(2, ['Chapter 2'], prose('Authority is the subject.')),
    );
    const { plan: found } = plan(result);
    expect(found.content.map((item) => [item.s, item.title])).toEqual([
      [0, 'Chapter 1'],
      [1, 'Appendix A'],
      [2, 'Chapter 2'],
    ]);
  });

  it('does not take a paragraph that opens with the words of the chapter title for its heading', () => {
    const lines = [
      '[1] A note that belongs to the chapter before this one.\n',
      'An epigraph stands here.\n',
      'Liberty of thought and discussion is the subject of this long opening paragraph, which is prose and no heading.\n',
      ...prose('The argument goes on.'),
    ];
    const result = book(section(0, ['Chapter 1'], prose('Authority is the subject.')), section(1, ['Liberty'], lines));
    const { plan: found } = plan(result);
    const source = result.sections[1];
    expect(source.text.slice(found.content[1].start).startsWith('An epigraph')).toBe(true);
  });

  it('skips a section by title only when every contents title names matter', () => {
    const result = book(
      section(0, ['Chapter 1'], prose('Liberty is the subject.')),
      section(1, ['Acknowledgements'], prose('I thank my editor.')),
      section(2, ['Notes', 'Chapter 2'], prose('Notes were kept by the author.')),
      section(3, ['Bibliografía'], prose('Las fuentes se citan en el texto.')),
      section(4, ['Chapter 3'], prose('Authority is the subject.')),
    );
    const { plan: found } = plan(result);
    expect(found.content.map((item) => [item.s, item.title])).toEqual([
      [0, 'Chapter 1'],
      [2, 'Chapter 2'],
      [4, 'Chapter 3'],
    ]);
    expect(found.skipped).toEqual([
      { s: 1, title: 'Acknowledgements', role: 'acknowledgements' },
      { s: 3, title: 'Bibliografía', role: 'bibliography' },
    ]);
  });

  it('reads plain numbered notes as notes only under a notes heading', () => {
    const result = book(
      section(0, ['Chapter 1'], prose('Liberty is the subject.')),
      section(1, [], ['Notes\n', ...plainNotes]),
      section(2, ['Ninety Theses'], plainNotes),
      section(3, ['Chapter 3'], prose('Authority is the subject.')),
    );
    const { plan: found } = plan(result);
    expect(found.content.map((item) => item.s)).toEqual([0, 2, 3]);
    expect(found.skipped).toEqual([{ s: 1, title: null, role: 'notes' }]);
  });

  it('keeps a section titled FOOTNOTES that holds a chapter, and cuts the notes that open it', () => {
    const chapter = ['CHAPTER II. OF TRADE.\n', ...prose('Trade is a social act, said Cobden.')];
    const result = book(
      section(0, ['CHAPTER I. INTRODUCTORY.'], prose('Liberty is the subject.')),
      section(1, ['FOOTNOTES:', 'CHAPTER II. OF TRADE.'], ['FOOTNOTES:\n', '[1] Autobiography, p. 190.\n', '[2] Ibid., p. 242.\n', ...chapter]),
    );
    const { sections, plan: found } = plan(result);
    expect(found.skipped).toEqual([]);
    const kept = found.content[1];
    expect(kept.title).toBe('CHAPTER II. OF TRADE.');
    expect(result.sections[1].text.slice(kept.start)).toBe(chapter.join(''));
    expect(result.sections[1].blocks).toContain(kept.start);
    expect(kept.end).toBe(sections[1].end);
    expect(kept.words).toBeLessThan(sections[1].words);
    expect({ s: kept.s, chars: kept.chars, h: kept.h }).toEqual({ s: sections[1].s, chars: sections[1].chars, h: sections[1].h });
  });

  it('cuts through a last note of several paragraphs up to the chapter heading the contents name', () => {
    const chapter = ['CHAPTER II. OF TRADE.\n', ...prose('Trade is a social act.')];
    const lines = ['FOOTNOTES:\n', '[1] Autobiography, p. 190.\n', '[2] A long note.\n', 'Its second paragraph.\n', ...chapter];
    const result = book(section(0, ['CHAPTER I.'], prose('Liberty.')), section(1, ['FOOTNOTES:', 'CHAPTER II. OF TRADE.'], lines));
    const { plan: found } = plan(result);
    expect(result.sections[1].text.slice(found.content[1].start)).toBe(chapter.join(''));
  });

  it('cuts the notes that close a section, and leaves notes inside it', () => {
    const body = [...prose('Liberty is the subject.[1]'), 'FOOTNOTES:\n', '[1] A note in the middle.\n', ...prose('The argument resumes.[2]')];
    const result = book(
      section(0, ['Chapter 1'], [...body, 'FOOTNOTES:\n', '[2] Autobiography, p. 190.\n', '[3] Ibid.\n']),
      section(1, ['Chapter 2'], prose('Authority is the subject.')),
    );
    const { plan: found } = plan(result);
    const kept = found.content[0];
    expect(kept.start).toBe(0);
    expect(result.sections[0].text.slice(kept.start, kept.end)).toBe(body.join(''));
  });

  it('skips a section that is nothing but notes under a heading', () => {
    const result = book(
      section(0, ['Chapter 1'], prose('Liberty is the subject.')),
      section(1, ['Afterthoughts'], ['FOOTNOTES:\n', '[1] ' + 'A long note. '.repeat(90) + '\n', '[2] ' + 'Another long note. '.repeat(90) + '\n']),
      section(2, ['Chapter 2'], prose('Authority is the subject.')),
    );
    const { plan: found } = plan(result);
    expect(found.content.map((item) => item.s)).toEqual([0, 2]);
    expect(found.skipped).toEqual([{ s: 1, title: 'Afterthoughts', role: 'notes' }]);
  });

  it('skips what the text step would leave out at the end, so both agree on the chapters', () => {
    const result = book(
      section(0, ['Chapter 1'], prose('Liberty is the subject.')),
      section(1, ['Chapter 2'], prose('Authority is the subject.')),
      section(2, [], ['Notes to Chapter 1\n', ...prose('The letters bear this out.')]),
      section(3, [], ['Photographs\n', ...prose('A portrait of the author.')]),
    );
    const { sections, plan: found } = plan(result);
    expect(found.content.map((item) => item.s)).toEqual([0, 1]);
    expect(found.skipped).toEqual([
      { s: 2, title: null, role: 'notes' },
      { s: 3, title: null, role: 'acknowledgements' },
    ]);
    expect(textStep(result, found.content, 'key').chapters.map((chapter) => chapter.s)).toEqual(found.content.map((item) => item.s));
    expect(textStep(result, sections, 'key').chapters.map((chapter) => chapter.s)).toEqual([0, 1]);
  });

  it('keeps one section of a book that is all matter, and of a short book', () => {
    const notes = book(section(0, ['Notes'], ['Notes\n', ...plainNotes]), section(1, ['Index'], indexLines));
    const { plan: found } = plan(notes);
    expect(found.content.map((item) => item.s)).toEqual([0]);
    expect(found.skipped.map((item) => item.s)).toEqual([1]);

    const short = book(section(0, [], ['A short essay on liberty.\n']));
    const { sections, plan: kept } = plan(short);
    expect(kept.content).toEqual([{ ...sections[0], title: null }]);
    expect(kept.skipped).toEqual([]);
    expect(nonFictionSections(short, [])).toEqual({ content: [], skipped: [], glossary: [], cut: [], titles: {} });
  });

  it('gives every chapter the index, length and hash of a story section, with its range inside it', () => {
    const result = book(
      section(0, ['Preface'], prose('This preface states the aim.')),
      section(1, ['FOOTNOTE:', 'Chapter 1'], ['FOOTNOTE:\n', '[1] A note.\n', 'Chapter 1\n', ...prose('Liberty.'), '[2] A closing note.\n']),
      section(2, ['Index'], indexLines),
    );
    const { sections, plan: found } = plan(result);
    expect(found.content.map((item) => item.title)).toEqual(['Preface', 'Chapter 1']);
    for (const chapter of found.content) {
      const source = sections.find((item) => item.s === chapter.s)!;
      expect({ chars: chapter.chars, h: chapter.h }).toEqual({ chars: source.chars, h: source.h });
      expect(chapter.start).toBeGreaterThanOrEqual(source.start);
      expect(chapter.end).toBeLessThanOrEqual(source.end);
    }
  });

  it('anchors a name and a chapter end in a chapter whose opening notes were cut', () => {
    const result = book(
      section(0, ['CHAPTER I.'], prose('Liberty is the subject.')),
      section(
        1,
        ['FOOTNOTES:', 'CHAPTER II.'],
        ['FOOTNOTES:\n', '[1] Cobden is not meant here.\n', 'CHAPTER II.\n', ...prose('Trade is a social act,  said Cobden.')],
      ),
    );
    const { plan: found } = plan(result);
    const text = textStep(result, found.content, 'key');
    const anchors = new StoryAnchors(text, new Map(result.sections.map((item) => [item.index, item.text])));
    const passage = text.passages.find((item) => item.chapter === 2)!;
    expect(passage.text.startsWith('CHAPTER II.\nTrade is a social act, said Cobden.')).toBe(true);
    const offset = passage.text.indexOf('Cobden');
    const anchor = anchors.span({ passage: passage.id, offset, text: 'Cobden' });
    const raw = result.sections[1].text;
    expect(anchor).toMatchObject({ s: 1, q: 'Cobden' });
    const at = anchor && 'o' in anchor ? anchor.o : -1;
    expect(raw.slice(at, at + 6)).toBe('Cobden');
    expect(at).toBeGreaterThan(raw.indexOf('CHAPTER II.'));
    expect(anchors.through({ chapter: 2, part: null })).toEqual({ s: 1, end: true });
  });

  it('reads a glossary into terms and definitions, inside the story and after it', () => {
    const glossary = [
      'Glossary\n',
      'Utility: the greatest happiness of the greatest number.\n',
      'Harm principle \u2014 power may be used over a person only to prevent harm to others.\n',
      'I\n',
      'Individuality\n',
      'The free development of a person in his own way, which Mill holds to be an element of well-being.\n',
      'Liberty\nof thought and of action, so far as it harms no one else, in the sense the essay gives it.\n',
      'T\n',
      'Tyranny of the majority: the rule of prevailing opinion over the individual.\n',
      'This closing remark is a sentence and defines nothing.\n',
    ];
    const result = book(
      section(0, ['Chapter 1'], prose('Liberty is the subject.')),
      section(1, ['Glossary'], [...glossary, ...prose('Padding:')]),
      section(2, ['Chapter 2'], prose('Authority is the subject.')),
      section(3, ['Glossary of Terms'], ['Glossary of Terms\n', 'Paternalism - interference with a person for his own good.\n']),
    );
    const { sections, plan: found } = plan(result);
    expect(sections.map((item) => item.s)).toEqual([0, 1, 2]);
    expect(found.skipped).toEqual([{ s: 1, title: 'Glossary', role: 'glossary' }]);
    expect(found.content.map((item) => item.s)).toEqual([0, 2]);
    expect(found.glossary.filter((entry) => entry.term !== 'Padding')).toEqual([
      { term: 'Utility', definition: 'the greatest happiness of the greatest number.', s: 1 },
      { term: 'Harm principle', definition: 'power may be used over a person only to prevent harm to others.', s: 1 },
      {
        term: 'Individuality',
        definition: 'The free development of a person in his own way, which Mill holds to be an element of well-being.',
        s: 1,
      },
      { term: 'Liberty', definition: 'of thought and of action, so far as it harms no one else, in the sense the essay gives it.', s: 1 },
      { term: 'Tyranny of the majority', definition: 'the rule of prevailing opinion over the individual.', s: 1 },
      { term: 'Paternalism', definition: 'interference with a person for his own good.', s: 3 },
    ]);
  });

  it.skipIf(!existsSync(join(FIXTURES_DIR, 'on-liberty.epub')))(
    'keeps the five sections of the non-fiction fixture and cuts the footnotes that open two of them',
    async () => {
      const fixture = await extractBookText(join(FIXTURES_DIR, 'on-liberty.epub'));
      const sections = storySections(fixture);
      const found = nonFictionSections(fixture, sections);
      expect(found.skipped).toEqual([]);
      expect(found.content.map((item) => item.s)).toEqual(sections.map((item) => item.s));
      for (const chapter of found.content) {
        const text = fixture.sections[chapter.s].text.slice(chapter.start, chapter.end).trimStart();
        expect(text).not.toMatch(/^FOOTNOTES?:/);
        expect(text).not.toMatch(/^\[\d+\]/);
      }
      const cut = found.content.filter((item, at) => item.start > sections[at].start);
      expect(cut.length).toBeGreaterThanOrEqual(2);
      for (const chapter of cut) {
        expect(fixture.sections[chapter.s].text.slice(chapter.start).trimStart().startsWith(chapter.title!.slice(0, 10))).toBe(true);
      }
    },
  );
});

describe('nonFictionSections at the end of a chapter', () => {
  const tail = prose('The mill stood empty all that winter.').slice(0, 4);
  const numbered = plainNotes.slice(0, 12);

  it('keeps the end of a chapter before the notes heading, and none of the notes, the bibliography or the index', () => {
    const text = book(
      section(0, ['CHAPTER I'], ['CHAPTER I\n', ...prose('Mills need water.')]),
      section(1, ['Notes and Sources'], [...tail, 'Notes and Sources\n', 'CHAPTER I\n', ...plainNotes]),
      section(2, [], [...plainNotes, ...indexLines]),
      section(
        3,
        ['Notes on the Plates', 'Index'],
        [...numbered.slice(0, 3), ...prose('A plate.').slice(0, 1), 'Notes on the Plates\n', ...plainNotes],
      ),
    );
    const { sections, plan: found } = plan(text);
    expect(sections.map((item) => item.s)).toEqual([0, 1, 2, 3]);
    expect(found.content.map((item) => item.s)).toEqual([0, 1]);
    const raw = text.sections[1].text;
    expect(raw.slice(found.content[1].start, found.content[1].end)).toBe(tail.join(''));
    expect(found.content[1]).toMatchObject({ title: null, words: tail.join(' ').split(/\s+/u).filter(Boolean).length });
    expect(found.cut).toEqual([{ s: 1, start: tail.join('').length, end: raw.length, role: 'notes', heading: 'Notes and Sources' }]);
    expect(found.skipped.map((item) => item.s)).toEqual([2, 3]);
    expect(textStep(text, found.content, 'key').chapters).toHaveLength(2);
  });

  it('skips a section whole when what opens it goes on with earlier notes, or is notes itself', () => {
    const lead = (lines: string[], before: BookTextSection[]) =>
      plan(
        book(
          section(0, ['CHAPTER I'], ['CHAPTER I\n', ...prose('Mills need water.')]),
          ...before,
          section(2, ['Index of Names'], [...lines, 'Index of Names\n', ...indexLines]),
        ),
      ).plan;
    expect(lead(tail, []).content.map((item) => item.s)).toEqual([0, 2]);
    expect(lead(tail, [section(1, ['Bibliography'], ['Bibliography\n', ...entries])]).content.map((item) => item.s)).toEqual([0]);
    expect(lead(numbered, []).content.map((item) => item.s)).toEqual([0]);
    expect(lead([...numbered, ...tail.slice(0, 2)], []).content.map((item) => item.s)).toEqual([0]);
    const titled = section(1, ['Notes on the Mills'], ['Notes on the Mills\n', ...prose('A long note.')]);
    expect(lead(tail, [titled]).content.map((item) => item.s)).toEqual([0]);
    const cut = section(1, ['Bibliography of Mills'], [...tail, 'Bibliography of Mills\n', ...entries]);
    expect(lead(tail, [cut]).content.map((item) => item.s)).toEqual([0, 1]);
    expect(lead(tail, [section(1, [], [...prose('A long note.').slice(0, 20), ...indexLines.slice(0, 24)])]).content.map((item) => item.s)).toEqual([
      0,
    ]);
  });

  it('cuts the bibliography and the index out of the last chapter\u2019s own section, and reads its glossary', () => {
    const last = plan(
      book(
        section(0, ['One'], prose('Mills need water.')),
        section(1, ['Two', 'Sources and Papers'], ['Two\n', ...prose('Mills need wind when there is no water.'), 'Sources and Papers\n', ...entries]),
      ),
    ).plan;
    expect(last.content[1].title).toBe('Two');
    expect(last.cut.map((item) => [item.s, item.role])).toEqual([[1, 'bibliography']]);
    const papers = Array.from({ length: 30 }, (_, at) => `Bentham, Jeremy. Panopticon Letters. 17${60 + at}. London: Payne.\n`);
    const printed = section(
      1,
      ['Two', 'Sources and Papers'],
      ['Two\n', ...prose('Mills need wind when there is no water.'), 'Sources and Papers\n', ...papers],
    );
    expect(plan(book(section(0, ['One'], prose('Mills need water.')), printed)).plan.cut.map((item) => item.role)).toEqual(['bibliography']);
    const glossary = plan(
      book(
        section(0, ['One'], prose('Mills need water.')),
        section(1, ['Glossary of Terms'], [...tail, 'Glossary of Terms\n', 'Leat: the channel that brings water to a mill.\n', ...prose('Padding:')]),
      ),
    ).plan;
    expect(glossary.content.map((item) => item.s)).toEqual([0, 1]);
    expect(glossary.glossary[0]).toEqual({ term: 'Leat', definition: 'the channel that brings water to a mill.', s: 1 });
  });

  it('cuts the bibliography at the end of every chapter, not of every other one', () => {
    const chapter = (index: number, name: string) =>
      section(index, [name], [`${name}\n`, ...prose(`${name} needs water all the year.`), 'Bibliography\n', ...entries.slice(0, 12)]);
    const { plan: found } = plan(book(chapter(0, 'The Mill'), chapter(1, 'The Barn'), chapter(2, 'The Forge')));
    expect(found.cut.map((item) => [item.s, item.role])).toEqual([
      [0, 'bibliography'],
      [1, 'bibliography'],
      [2, 'bibliography'],
    ]);
  });

  it('keeps a part of a chapter whose title only opens with a matter word, and notes a chapter heading follows', () => {
    const { plan: found } = plan(
      book(
        section(0, ['One'], prose('Mills need water.')),
        section(
          1,
          ['Two', 'Sources of Power'],
          ['Two\n', ...prose('Mills need wind when there is no water.'), 'Sources of Power\n', ...prose('Wind and water.')],
        ),
      ),
    );
    expect(found.cut).toEqual([]);
    expect(found.content[1].end).toBe(found.content[1].chars);
    const middle = plan(
      book(
        section(
          0,
          ['Notes', 'CHAPTER II'],
          [...tail, 'Notes\n', ...bracketNotes.slice(0, 5), 'CHAPTER II\n', ...prose('Mills need wind when there is no water.')],
        ),
        section(1, ['CHAPTER III'], ['CHAPTER III\n', ...prose('Mills need men.')]),
      ),
    ).plan;
    expect(middle.cut).toEqual([]);
    for (const titles of [['CHAPTER I', 'FOOTNOTES:'], ['CHAPTER I']]) {
      const lines = ['CHAPTER I\n', ...prose('The mills of the valley need water.'), 'FOOTNOTES:\n', ...bracketNotes.slice(0, 20)];
      const file = (more: string[]) => plan(book(section(0, titles, [...lines, ...more]), section(1, ['CHAPTER II'], prose('Mills need men.')))).plan;
      const resumed = file(prose('Then the mill was sold to a man from the town.').slice(0, 5));
      expect(resumed.cut).toEqual([]);
      expect(resumed.content[0].end).toBe(resumed.content[0].chars);
      expect(file([]).content[0].end).toBe(lines.slice(0, 31).join('').length);
    }
    expect(middle.content[0].end).toBe(middle.content[0].chars);
  });
});
