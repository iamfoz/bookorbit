import { chapterMark, chapterRangeTitle, chapterTitles, numeralValue, type HeadingKind, type TitledSection } from './nonfiction-chapter-titles';

/** Lines as `[text, words]`, with the contents titles the text prints given by their line. */
function file(s: number, lines: [string, number][], more: Partial<TitledSection> & { kinds?: Record<string, HeadingKind> } = {}): TitledSection {
  const { kinds = {}, titles = [], ...rest } = more;
  const headings = titles.flatMap((title) => {
    const line = lines.findIndex(([text]) => text === title);
    return line < 0 ? [] : [{ line, title, kind: kinds[title] ?? ('chapter' as const) }];
  });
  return {
    s,
    role: 'chapter',
    titles,
    lines: lines.map(([text], at) => ({ at, text })),
    words: lines.map(([, words]) => words),
    headings,
    listed: () => false,
    own: titles[0] ?? null,
    ...rest,
  };
}
const titlesOf = (...files: TitledSection[]) => files.filter((item) => item.role === 'chapter').map((item) => chapterTitles(files).get(item.s));
const TEXT = 'It went on.';

describe('chapterMark', () => {
  it('reads a chapter word with its number, before or after it', () => {
    expect(['CHAPTER IV', 'Chapter One', 'IV. fejezet', 'Lecture 2.'].map(chapterMark)).toEqual(['bare', 'bare', 'bare', 'bare']);
    expect(['Chapter 2: Genes', 'CHAPTER II. OF THOUGHT', 'Cap\u00EDtulo 3. Las cosas'].map(chapterMark)).toEqual(['titled', 'titled', 'titled']);
    expect(chapterMark('Chapter 2 Genes')).toBe('loose');
    expect(['Chapter civil', 'Chapters of Accidents', 'In Chapter 3', '4. THE MILLER', 'IV'].map(chapterMark)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(['iv', '12', 'civil', 'mix'].map(numeralValue)).toEqual([4, 12, null, null]);
  });
});

describe('chapterRangeTitle', () => {
  const range = (...lines: [string, number][]) => chapterRangeTitle(lines.map(([text, words]) => ({ text, words })));

  it('names the first and the last of several chapters by their printed numbers, when none covers half', () => {
    expect(range(['TALK I.', 2], [TEXT, 400], ['TALK II.', 2], [TEXT, 400], ['TALK III.', 2], [TEXT, 400])).toBeNull();
    expect(range(['LECTURE I.', 2], [TEXT, 400], ['LECTURE II.', 2], [TEXT, 500], ['LECTURE III.', 2], [TEXT, 400])).toBe(
      'LECTURE I. \u2013 LECTURE III.',
    );
    expect(range(['Chapter Two: Salt', 3], [TEXT, 400], ['Chapter Three: Wool', 3], [TEXT, 400], ['Chapter Four', 2], [TEXT, 400])).toBe(
      'Chapter Two \u2013 Chapter Four',
    );
    expect(range(['IV. FEJEZET', 2], [TEXT, 400], ['V. FEJEZET', 2], [TEXT, 400], ['VI. FEJEZET', 2], [TEXT, 400])).toBe(
      'IV. FEJEZET \u2013 VI. FEJEZET',
    );
    expect(
      range(['Cap\u00EDtulo 1. La sal', 4], [TEXT, 400], ['Cap\u00EDtulo 2. La lana', 4], [TEXT, 400], ['Cap\u00EDtulo 3', 2], [TEXT, 400]),
    ).toBe('Cap\u00EDtulo 1. \u2013 Cap\u00EDtulo 3');
  });

  it('gives none where one chapter, or what stands before the first, covers half of the words', () => {
    expect(range(['CHAPTER I', 2], [TEXT, 98], ['CHAPTER II', 2], [TEXT, 48], ['CHAPTER III', 2], [TEXT, 48])).toBeNull();
    expect(range(['CHAPTER I', 2], [TEXT, 97], ['CHAPTER II', 2], [TEXT, 49], ['CHAPTER III', 2], [TEXT, 48])).toBe('CHAPTER I \u2013 CHAPTER III');
    expect(range([TEXT, 700], ['CHAPTER II', 2], [TEXT, 300], ['CHAPTER III', 2], [TEXT, 300])).toBeNull();
    expect(range([TEXT, 200], ['CHAPTER II', 2], [TEXT, 300], ['CHAPTER III', 2], [TEXT, 300])).toBe('CHAPTER II \u2013 CHAPTER III');
  });

  it('gives none for the end of one chapter and the start of the next', () => {
    expect(range([TEXT, 500], ['CHAPTER III', 2], [TEXT, 400])).toBeNull();
    expect(range([TEXT, 400], ['CHAPTER III', 2], [TEXT, 500])).toBeNull();
  });

  it('takes no list of contents, no part, no prose and no number that starts again for a chapter', () => {
    const list: [string, number][] = [
      ['CHAPTER I', 2],
      ['Salt', 1],
      ['CHAPTER II', 2],
      ['Wool', 1],
      ['CHAPTER III', 2],
    ];
    expect(range([TEXT, 400], ...list, [TEXT, 400], [TEXT, 100])).toBeNull();
    expect(range(...list, ['CHAPTER I', 2], [TEXT, 400], ['CHAPTER II', 2], [TEXT, 400], ['CHAPTER III', 2], [TEXT, 400])).toBe(
      'CHAPTER I \u2013 CHAPTER III',
    );
    expect(range(['I.', 1], [TEXT, 400], ['II.', 1], [TEXT, 400], ['III.', 1], [TEXT, 400])).toBeNull();
    expect(range(['Chapter 1 shows the cost.', 5], [TEXT, 400], ['Chapter 2 shows the gain.', 5], [TEXT, 400], [TEXT, 100])).toBeNull();
    expect(range(['CHAPTER I', 2], [TEXT, 400], ['CHAPTER II', 2], [TEXT, 400], ['CHAPTER I', 2], [TEXT, 400])).toBeNull();
    expect(range(['LECTURE I', 2], [TEXT, 400], ['CHAPTER II', 2], [TEXT, 400], ['LECTURE III', 2], [TEXT, 400])).toBeNull();
    expect(range()).toBeNull();
  });

  it('gives none where a chapter has no paragraph, whether it is the longest, the first or the last', () => {
    const short: [string, number][] = Array.from({ length: 30 }, () => [TEXT, 30]);
    const few = short.slice(0, 5);
    expect(range(['CHAPTER I', 2], [TEXT, 300], ['CHAPTER II', 2], ...short, ['CHAPTER III', 2], [TEXT, 300])).toBeNull();
    expect(range(['CHAPTER I', 2], ...few, ['CHAPTER II', 2], [TEXT, 300], ['CHAPTER III', 2], [TEXT, 300])).toBeNull();
    expect(range(['CHAPTER I', 2], [TEXT, 300], ['CHAPTER II', 2], [TEXT, 300], ['CHAPTER III', 2], ...few)).toBeNull();
  });

  it('gives none where a number is spelled in two words, which it cannot count', () => {
    for (const last of ['Chapter Twenty-One', 'Chapter Twenty One', 'CHAPTER TWENTY-ONE. Tin'])
      expect(range(['Chapter Eighteen', 2], [TEXT, 300], ['Chapter Nineteen', 2], [TEXT, 300], [last, 3], [TEXT, 300])).toBeNull();
    expect(range(['Chapter Eighteen', 2], [TEXT, 300], ['Chapter Nineteen', 2], [TEXT, 300], ['Chapter Twenty', 2], [TEXT, 300])).toBe(
      'Chapter Eighteen \u2013 Chapter Twenty',
    );
  });

  it('counts a heading printed twice as one chapter', () => {
    expect(range(['CHAPTER I', 2], [TEXT, 300], ['CHAPTER I', 2], [TEXT, 300], ['CHAPTER II', 2], [TEXT, 400])).toBeNull();
  });
});

describe('chapterTitles', () => {
  it('joins a bare number with the title line under it, from the contents or the text, and with no epigraph or prose', () => {
    const under = (line: string, titles: string[] = []) =>
      titlesOf(
        file(
          0,
          [
            ['CHAPTER I', 2],
            [line, 3],
            [TEXT, 900],
          ],
          { titles: ['CHAPTER I', ...titles] },
        ),
        file(
          1,
          [
            ['CHAPTER II', 2],
            [TEXT, 900],
          ],
          { titles: ['CHAPTER II'] },
        ),
      )[0];
    expect(under('The Mill')).toBe('CHAPTER I. The Mill');
    expect(under('THE MILL.')).toBe('CHAPTER I. THE MILL.');
    expect(under('The mill, they said,', ['The mill, they said,'])).toBe('CHAPTER I. The mill, they said,');
    for (const line of ["'Who goes there?'", '--A. POET', '1. A PART', 'He went home.']) expect(under(line)).toBe('CHAPTER I');
    expect(
      titlesOf(
        file(
          0,
          [
            ['II.', 1],
            ['The Mill', 2],
            [TEXT, 900],
          ],
          { titles: ['II.'], kinds: { 'II.': 'numeral' } },
        ),
      ),
    ).toEqual(['II. The Mill']);
  });

  it('takes the chapter that covers most of a file, the later of two equal ones, and carries the last on', () => {
    const first = file(
      0,
      [
        ['CHAPTER I', 2],
        [TEXT, 900],
      ],
      { titles: ['CHAPTER I'] },
    );
    const second = (before: number, after: number) =>
      file(
        1,
        [
          [TEXT, before],
          ['CHAPTER II', 0.5],
          [TEXT, after],
        ],
        { titles: ['CHAPTER II'] },
      );
    const bare = file(2, [[TEXT, 900]]);
    expect(titlesOf(first, second(500, 400), bare)).toEqual(['CHAPTER I', 'CHAPTER I', 'CHAPTER II']);
    expect(titlesOf(first, second(400, 500), bare)).toEqual(['CHAPTER I', 'CHAPTER II', 'CHAPTER II']);
    expect(titlesOf(first, second(400.5, 400), bare)[1]).toBe('CHAPTER II');
  });

  it('carries nothing past matter, and reads a heading that stands in a page of its own', () => {
    const first = file(
      0,
      [
        ['CHAPTER I', 2],
        [TEXT, 900],
      ],
      { titles: ['CHAPTER I'] },
    );
    const page = file(
      1,
      [
        ['CHAPTER II', 2],
        ['The Bridge', 2],
      ],
      { role: 'other', titles: ['CHAPTER II', 'The Bridge'], own: null },
    );
    const notes = file(2, [], { role: 'skipped' });
    const bare = file(3, [[TEXT, 900]]);
    expect(titlesOf(first, page, bare)).toEqual(['CHAPTER I', 'CHAPTER II. The Bridge']);
    expect(titlesOf(first, page, notes, bare)).toEqual(['CHAPTER I', null]);
  });

  it('reads a chapter heading the contents leave out, but not one in a list of contents', () => {
    const lines: [string, number][] = [
      ['Chapter 1', 2],
      [TEXT, 900],
    ];
    const second: [string, number][] = [
      ['Chapter 2: Genes', 3],
      [TEXT, 900],
    ];
    expect(titlesOf(file(0, lines), file(1, second))).toEqual(['Chapter 1', 'Chapter 2: Genes']);
    expect(titlesOf(file(0, lines), file(1, second, { listed: () => true }))).toEqual([null, null]);
  });

  it('takes an unnumbered heading for a chapter where it opens a file, and for a part of one elsewhere', () => {
    const first = file(
      0,
      [
        ['CHAPTER I', 2],
        [TEXT, 100],
        ['Conclusion', 1],
        [TEXT, 900],
      ],
      { titles: ['CHAPTER I', 'Conclusion'] },
    );
    const second = file(
      1,
      [
        ['CHAPTER II', 2],
        [TEXT, 900],
      ],
      { titles: ['CHAPTER II'] },
    );
    const last = file(
      2,
      [
        ['Epilogue', 1],
        [TEXT, 900],
      ],
      { titles: ['Epilogue'] },
    );
    const part = file(
      3,
      [
        ['3. Costs', 2],
        [TEXT, 900],
      ],
      { titles: ['3. Costs'] },
    );
    expect(titlesOf(first, second, last)).toEqual(['CHAPTER I', 'CHAPTER II', 'Epilogue']);
    expect(titlesOf(first, second, part)[2]).toBe('CHAPTER II');
  });

  it('keeps each file\u2019s own first title in a book that numbers no chapter by word', () => {
    const files = [
      file(
        0,
        [
          ['Germs', 1],
          [TEXT, 100],
          ['Koch', 1],
          [TEXT, 900],
        ],
        { titles: ['Germs', 'Koch'] },
      ),
      file(1, [[TEXT, 900]]),
      file(
        2,
        [
          ['3. Genes', 2],
          [TEXT, 900],
        ],
        { titles: ['3. Genes'] },
      ),
    ];
    expect(titlesOf(...files)).toEqual(['Germs', 'Germs', '3. Genes']);
  });
});
