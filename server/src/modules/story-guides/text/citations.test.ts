import { blankSpans, citationSpans, insideSpans, isNotesHeading, noteBlockSpans, noteBlocks, noteOpening } from './citations';

const marked = (text: string) => citationSpans(text).map((span) => `${span.kind}:${text.slice(span.start, span.end)}`);

describe('citationSpans', () => {
  it('finds bracketed note numbers, alone, in a list and in a range', () => {
    expect(marked('He prized liberty.[3] Others did not [4, 5] and some wavered.[6-8]')).toEqual(['marker:[3]', 'marker:[4, 5]', 'marker:[6-8]']);
    expect(marked('[11] The Sphere and Duties of Government')).toEqual(['marker:[11]']);
    expect(marked('A dagger note[\u2020] and a star note.[*]')).toEqual(['marker:[\u2020]', 'marker:[*]']);
  });

  it('leaves bracketed words and years alone', () => {
    expect(marked('He wrote [sic] that in [1859] it was so, and th[e] rest.')).toEqual([]);
  });

  it('finds a number glued to a word or to closing punctuation', () => {
    expect(marked('As Hart argued.12 The harm principle3 was new, he said,4 and "true."5 So (it seems)6 it was.')).toEqual([
      'marker:12',
      'marker:3',
      'marker:4',
      'marker:5',
      'marker:6',
    ]);
  });

  it('does not take a page, a volume, a year, a formula or a decimal for a note number', () => {
    const text = 'See p.12 and vol.3, in 1859. Water is H2O; vitamin B12, an MP3, chapter 12, pi is 3.14, a rise of 50%, item.1859 and No.5.';
    expect(marked(text)).toEqual([]);
    expect(marked('The word2vec model and the ratio.3:1 stay.')).toEqual([]);
  });

  it('reads an abbreviation as a reference only when the number follows its full stop directly', () => {
    expect(marked('He said "no."12 Then they left.')).toEqual(['marker:12']);
    expect(marked('See no.12 of the series.')).toEqual([]);
  });

  it('finds a citation behind several small words', () => {
    expect(marked('As shown (see e.g. van der Berg et al. 2001: 15-17) before.')).toEqual(['author-year:(see e.g. van der Berg et al. 2001: 15-17)']);
  });

  it('finds superscript note numbers but not a unit raised to a power', () => {
    expect(marked('The truth\u00B9 is plain.\u00B2 Some Massanello \u00B9\u2070 may rise; a field of 40 km\u00B2 or 5\u00B3.')).toEqual([
      'marker:\u00B9',
      'marker:\u00B2',
      'marker:\u00B9\u2070',
    ]);
    expect(marked('He prized liberty\u00B2 above all.')).toEqual(['marker:\u00B2']);
  });

  it('finds author and year in round brackets', () => {
    const text =
      'Harm limits liberty (Mill 1859). Others agree (Mill, 1859, p. 12) or not (see Rawls 1971; Nozick 1974). ' +
      'Teams too (Smith and Jones 2001; 2003) and (Smith et al., 2010a), even (O\u2019Neill & de Waal 1999, pp. 3-5).';
    expect(marked(text)).toEqual([
      'author-year:(Mill 1859)',
      'author-year:(Mill, 1859, p. 12)',
      'author-year:(see Rawls 1971; Nozick 1974)',
      'author-year:(Smith and Jones 2001; 2003)',
      'author-year:(Smith et al., 2010a)',
      'author-year:(O\u2019Neill & de Waal 1999, pp. 3-5)',
    ]);
  });

  it('does not take a capitalised word before a year for an author when the text writes it in lower case', () => {
    expect(marked('He met Comte in Paris (In 1841) and wrote to him in the years after (Since 1843), since he admired him.')).toEqual([]);
    expect(marked('Later writers disagree (Brown 1999). The brown paper was lost.')).toEqual([]);
    expect(marked('Later writers disagree (Brown 1999), and in two words so does one more (Li 2005).')).toEqual([
      'author-year:(Brown 1999)',
      'author-year:(Li 2005)',
    ]);
    expect(marked('The mill was sold (Mill, 1859) and in time rebuilt (see Mill 1861, p. 4).')).toEqual([
      'author-year:(Mill, 1859)',
      'author-year:(see Mill 1861, p. 4)',
    ]);
  });

  it('does not take a named thing with its year for an author', () => {
    expect(marked('The franchise was widened (Reform Act 1832) and again later (Great Exhibition 1851).')).toEqual([]);
    expect(marked('Others followed (Van Berg 2001) and (De la Cruz 1999) and (Le Guin 1974).')).toEqual([
      'author-year:(Van Berg 2001)',
      'author-year:(De la Cruz 1999)',
      'author-year:(Le Guin 1974)',
    ]);
    expect(marked('It was debated (Reform Act 1832, s. 4) at length.')).toEqual(['author-year:(Reform Act 1832, s. 4)']);
  });

  it('leaves a month or a weekday with its year alone when told the words that name no author', () => {
    const text = 'Paris rose (May 1968) and Prague fell (August 1968), as others show (Mill 1970).';
    expect(marked(text)).toEqual(['author-year:(May 1968)', 'author-year:(August 1968)', 'author-year:(Mill 1970)']);
    const told = citationSpans(text, { notAuthors: new Set(['may', 'august']) });
    expect(told.map((span) => text.slice(span.start, span.end))).toEqual(['(Mill 1970)']);
  });

  it('leaves round brackets that only hold dates or prose', () => {
    expect(marked('Mill (1806-1873) wrote it (he met Comte in 1841) late (born 1806) in life (Mill was then old).')).toEqual([]);
  });

  it('returns spans in reading order that never overlap', () => {
    const text = 'Liberty matters (Mill 1859, p. 12)[4] to all.3';
    const spans = citationSpans(text);
    expect(spans.map((span) => text.slice(span.start, span.end))).toEqual(['(Mill 1859, p. 12)', '[4]', '3']);
    for (let index = 1; index < spans.length; index++) expect(spans[index].start).toBeGreaterThanOrEqual(spans[index - 1].end);
  });
});

describe('blankSpans and insideSpans', () => {
  it('blanks the spans and keeps every offset', () => {
    const text = 'Liberty.[3] Mill (Mill 1859)\nwrote it.4';
    const spans = citationSpans(text);
    const blanked = blankSpans(text, spans);
    expect(blanked).toHaveLength(text.length);
    expect(blanked).toBe('Liberty.    Mill            \nwrote it. ');
    expect(blanked.indexOf('wrote')).toBe(text.indexOf('wrote'));
  });

  it('keeps line breaks inside a blanked note block and ignores a span outside the text', () => {
    const text = 'One\n[1] Two\n[2] Three\nFour';
    const blanked = blankSpans(text, [...noteBlockSpans([{ start: 4, end: 21 }]), { start: 90, end: 99, kind: 'marker' }]);
    expect(blanked).toBe('One\n       \n         \nFour');
  });

  it('tells whether a range lies wholly inside one span', () => {
    const text = 'Liberty (Mill 1859) again Mill';
    const spans = citationSpans(text);
    expect(insideSpans(text.indexOf('Mill'), text.indexOf('Mill') + 4, spans)).toBe(true);
    expect(insideSpans(text.lastIndexOf('Mill'), text.length, spans)).toBe(false);
    expect(insideSpans(0, 12, spans)).toBe(false);
  });
});

describe('noteOpening and isNotesHeading', () => {
  it('reads how a block opens', () => {
    expect(noteOpening('[11] The Sphere and Duties of Government')).toBe('strong');
    expect(noteOpening('[Footnote 3: See the letters.]')).toBe('strong');
    expect(noteOpening('\u00B9 Thomas Anello, a fisherman.')).toBe('strong');
    expect(noteOpening('\u2020 Added in the second edition.')).toBe('strong');
    expect(noteOpening('12. Ibid., p. 4.')).toBe('plain');
    expect(noteOpening('3 See chapter two.')).toBe('plain');
    expect(noteOpening('1806 was the year of his birth.')).toBeNull();
    expect(noteOpening('[The editor adds a remark.]')).toBeNull();
    expect(noteOpening('The time, it is to be hoped, is gone by.')).toBeNull();
  });

  it('knows a notes heading in the languages of the story titles', () => {
    expect(['FOOTNOTES:', 'Footnote:', 'Notes', 'NOTAS', 'Jegyzetek'].every(isNotesHeading)).toBe(true);
    expect(['Notes on Nationalism', 'A note', 'Chapter 2'].some(isNotesHeading)).toBe(false);
  });
});

describe('noteBlocks', () => {
  it('takes a notes heading with the notes under it, and a note of two paragraphs', () => {
    const lines = [
      'Prose one.',
      'FOOTNOTES:',
      '[6] A note.',
      'Its second paragraph.',
      '[7] Another.',
      '[8] A third.',
      'CHAPTER III.',
      'Prose two.',
      'Prose three.',
      'Prose four.',
    ];
    expect(noteBlocks(lines)).toEqual([{ from: 1, to: 5 }]);
  });

  it('takes plain numbered notes only under a heading', () => {
    expect(noteBlocks(['Prose.', 'Notes', '1. Ibid.', '2. See above.', 'Chapter 2', 'More prose.'])).toEqual([{ from: 1, to: 3 }]);
    expect(noteBlocks(['Three rules follow.', '1. Be brief.', '2. Be clear.', 'So ends the list.'])).toEqual([]);
  });

  it('takes the one block under a heading that has no marked note', () => {
    expect(noteBlocks(['Prose.', 'FOOTNOTE:', 'The case is a curious one.', 'CHAPTER V.', 'Prose.'])).toEqual([{ from: 1, to: 2 }]);
    expect(noteBlocks(['Prose.', 'Notes'])).toEqual([{ from: 1, to: 1 }]);
  });

  it('takes marked note blocks that stand alone between paragraphs, and nothing between them', () => {
    const lines = ['Prose one.', '[Footnote 1: A note.]', 'Prose two.', 'Prose three.', '[2] A note.', '[3] A note.', 'Prose four.'];
    expect(noteBlocks(lines)).toEqual([
      { from: 1, to: 1 },
      { from: 4, to: 5 },
    ]);
  });

  it('finds nothing in plain prose', () => {
    expect(noteBlocks(['Prose one.', 'Prose two [3] with a marker inside.', 'He kept notes.'])).toEqual([]);
    expect(noteBlocks([])).toEqual([]);
  });
});
