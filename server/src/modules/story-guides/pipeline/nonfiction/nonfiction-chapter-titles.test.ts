import { chapterMark, chapterTitles, numeralValue, type HeadingKind, type TitledSection } from './nonfiction-chapter-titles';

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
