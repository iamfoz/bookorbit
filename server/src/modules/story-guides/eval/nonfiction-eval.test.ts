import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  STORY_GUIDE_LINK_TYPES,
  STORY_GUIDE_NONFICTION_TIE_TYPES,
  STORY_GUIDE_SUBKINDS,
  type StoryGuideAnchor,
  type StoryGuideEntity,
  type StoryGuideEntityKind,
  type StoryGuideLink,
  type StoryGuidePayloadV1,
  type StoryGuideTie,
} from '@bookorbit/types';

import { storyLines } from '../pipeline/text-step';
import { FIXTURES_DIR, nonFictionFixture } from '../testing/story-guide-fixtures';
import { noteBlocks } from '../text/citations';
import { readNonFictionReference, readReference, readReferences } from './eval-inputs';
import { EvalBook, GuideIndex, scoreGuide, type EvalSection, type Measure, type ScoreCard } from './guide-eval';
import { readJson } from './eval-inputs';
import {
  bookHeadings,
  castSalienceMeasures,
  citedOnlyMeasure,
  collectiveCharacterMeasure,
  definitionMeasures,
  definitionQualityMeasure,
  linkMeasures,
  literalTieMeasures,
  negatedLinkMeasure,
  nonFictionMeasures,
  nonFictionReferenceExtras,
  nonFictionReferenceMeasures,
  personJoinMeasures,
  readingUnits,
  sectionTitleMeasure,
  subkindMeasures,
  summaryCoverageMeasures,
  summaryMeasures,
  type NonFictionReference,
} from './nonfiction-eval';

/** An invented book: one chapter with a note under a notes heading, and a section that is nothing but notes. */
const CHAPTER = [
  'CHAPTER ONE',
  'By liberty the author means protection against the tyranny of rulers.[1] Smith argues against Jones in his Treatise.',
  'M. Comte wrote the System. Jones lived in Paris. Smith was a member of the Academy.',
  'Custom is another matter. The Academy met in spring.',
  'NOTES',
  '[1] See Robinson, History of Freedom, p. 3.',
];
const NOTES = ['NOTES', ...Array.from({ length: 8 }, (_, at) => `[${at + 2}] Robinson, History of Freedom, p. ${at + 10}.`)];

function section(index: number, blocks: readonly string[], titles: string[]): EvalSection {
  const starts: number[] = [];
  let text = '';
  for (const block of blocks) {
    starts.push(text.length);
    text += block;
  }
  return { index, text, blocks: starts, titles };
}

const SECTIONS = [section(0, CHAPTER, ['Chapter One']), section(1, NOTES, ['Notes'])];

function at(s: number, q: string): StoryGuideAnchor {
  const o = SECTIONS[s].text.indexOf(q);
  if (o < 0) throw new Error(`"${q}" is not in section ${s}`);
  return { s, o, q };
}

function entity(name: string, kind: StoryGuideEntityKind, more: Partial<StoryGuideEntity> = {}): StoryGuideEntity {
  const key = name.toLowerCase().replace(/[. ]+/gu, '-');
  return { key, name, kind, names: [{ text: name, at: at(0, name) }], joins: [], lines: [], fixed: false, ...more };
}

function tie(a: string, type: string, b: string, quote: string): StoryGuideTie {
  return { key: `${a}|${type}|${b}`, a, type, b, label: type, at: at(0, quote), quotes: [at(0, quote)], count: 1, fixed: false };
}

function link(a: string, type: string, b: string, quote: string): StoryGuideLink {
  return { key: `${a}|${type}|${b}`, a, type, b, label: type, at: at(0, quote), quotes: [at(0, quote)], count: 1 };
}

function guide(more: Partial<StoryGuidePayloadV1> = {}): StoryGuidePayloadV1 {
  return {
    format: 1,
    textKey: 'key',
    pipeline: 'nf.x1te1',
    builtAt: '2026-01-01T00:00:00.000Z',
    language: 'en',
    models: {},
    coverage: 1,
    fixesRevision: 0,
    sections: [{ s: 0, title: 'Chapter One', chars: SECTIONS[0].text.length, h: '00000000' }],
    entities: [
      entity('liberty', 'idea', {
        subkind: 'term',
        defined: [at(0, 'protection against the tyranny of rulers')],
        lines: [{ through: { s: 0, end: true }, text: 'Protection against the tyranny of rulers.' }],
      }),
      entity('Smith', 'character', { subkind: 'person' }),
      entity('Jones', 'character', { subkind: 'person' }),
      entity('M. Comte', 'character', { subkind: 'person' }),
      entity('System', 'object', { subkind: 'work' }),
      entity('Paris', 'place', { subkind: 'place' }),
      entity('Academy', 'group', { subkind: 'organisation' }),
    ],
    ties: [],
    summaries: [],
    variant: 'nonfiction',
    ...more,
  };
}

function index(payload: StoryGuidePayloadV1, sections: readonly EvalSection[] = SECTIONS): { index: GuideIndex; book: EvalBook } {
  const listed = new Set(payload.sections.map((item) => item.s));
  const book = new EvalBook(sections.filter((item) => listed.has(item.index)));
  return { index: new GuideIndex(payload, book), book };
}

function measure(from: readonly Measure[] | ScoreCard, id: string): Measure {
  const found = ('measures' in from ? from.measures : from).find((entry) => entry.id === id);
  if (!found) throw new Error(`no measure ${id}`);
  return found;
}

describe('subkinds', () => {
  it('passes a subkind filed under its own kind', () => {
    const measures = subkindMeasures(index(guide()).index);
    expect(measure(measures, 'cast.subkinds')).toMatchObject({ value: 7, of: 7 });
    expect(measure(measures, 'cast.subkinds').items[0]).toContain('person 3');
    expect(measure(measures, 'cast.subkind-off-kind-map').value).toBe(0);
  });

  it('lists an unknown subkind and one filed under another kind, and ignores an entry with none', () => {
    const payload = guide();
    payload.entities[1].subkind = 'gadget';
    payload.entities[5].subkind = 'person';
    delete payload.entities[6].subkind;
    const measures = subkindMeasures(index(payload).index);
    expect(measure(measures, 'cast.subkinds')).toMatchObject({ value: 6, of: 7 });
    const off = measure(measures, 'cast.subkind-off-kind-map');
    expect(off.value).toBe(2);
    expect(off.items.join('\n')).toContain('smith: unknown subkind "gadget"');
    expect(off.items.join('\n')).toContain('paris: subkind person is filed under character, the entry is a place');
  });

  it('knows a kind for every subkind of the vocabulary', () => {
    for (const subkind of STORY_GUIDE_SUBKINDS) {
      const payload = guide();
      payload.entities[0].subkind = subkind;
      const off = measure(subkindMeasures(index(payload).index), 'cast.subkind-off-kind-map');
      expect(off.items.join('\n')).not.toContain('unknown subkind');
    }
  });
});

describe('literal ties', () => {
  it('passes the five types between ends that fit', () => {
    const payload = guide({
      ties: [tie('jones', 'lives_at', 'paris', 'Jones lived in Paris'), tie('smith', 'member_of', 'academy', 'Smith was a member of the Academy')],
    });
    const measures = literalTieMeasures(index(payload).index);
    expect(measure(measures, 'ties.off-nonfiction-list')).toMatchObject({ value: 0, of: 2 });
    expect(measure(measures, 'ties.ends-off-nonfiction-list').value).toBe(0);
  });

  it('lists a tie of another type, saying when a fix made it', () => {
    const fixed = { ...tie('jones', 'owns', 'system', 'Jones lived in Paris'), fixed: true };
    const payload = guide({ ties: [tie('smith', 'enemy_of', 'jones', 'Smith argues against Jones'), fixed] });
    const off = measure(literalTieMeasures(index(payload).index), 'ties.off-nonfiction-list');
    expect(off.value).toBe(2);
    expect(off.items).toEqual(['smith enemy_of jones', 'jones owns system (made by a fix)']);
  });

  it('lists a literal tie whose ends the type does not take', () => {
    const payload = guide({
      ties: [tie('smith', 'teaches', 'liberty', 'Smith argues against Jones'), tie('academy', 'lives_at', 'paris', 'Jones lived in Paris')],
    });
    const off = measure(literalTieMeasures(index(payload).index), 'ties.ends-off-nonfiction-list');
    expect(off.items).toEqual(['smith teaches liberty: liberty is a term', 'academy lives_at paris: academy is a organisation']);
  });

  it('has an end rule for every type a non-fiction build may emit', () => {
    for (const type of STORY_GUIDE_NONFICTION_TIE_TYPES) {
      const payload = guide({ ties: [tie('liberty', type, 'liberty', 'Jones lived in Paris')] });
      expect(measure(literalTieMeasures(index(payload).index), 'ties.ends-off-nonfiction-list').value).toBe(1);
    }
  });
});

describe('definitions', () => {
  it('passes an anchor that resolves in a paragraph naming the entry, whatever the case', () => {
    const { index: read, book } = index(guide());
    const measures = definitionMeasures(read, book);
    expect(measure(measures, 'definitions.entries')).toMatchObject({ value: 1, of: 7 });
    expect(measure(measures, 'definitions.ungrounded')).toMatchObject({ value: 0, of: 1 });
  });

  it('lists an anchor at the wrong place, one in a paragraph that does not name the entry, and one that is no quote', () => {
    const payload = guide();
    const moved = at(0, 'protection against the tyranny of rulers') as { s: number; o: number; q: string };
    payload.entities[0].defined = [{ ...moved, o: moved.o + 3 }, at(0, 'Custom is another matter'), { s: 0, end: true }];
    const { index: read, book } = index(payload);
    const ungrounded = measure(definitionMeasures(read, book), 'definitions.ungrounded');
    expect(ungrounded).toMatchObject({ value: 3, of: 3 });
    expect(ungrounded.items[0]).toContain('the quote is not there');
    expect(ungrounded.items[1]).toContain('its paragraph does not name the entry');
    expect(ungrounded.items[2]).toContain('not a quote');
  });

  it('lists a definition anchor in a section the guide does not have', () => {
    const payload = guide();
    payload.entities[0].defined = [{ s: 9, o: 0, q: 'By liberty' }];
    const { index: read, book } = index(payload);
    expect(measure(definitionMeasures(read, book), 'definitions.ungrounded').value).toBe(1);
  });

  it('lists a term with no line, counting a joined entry’s line as one', () => {
    const payload = guide();
    payload.entities[0].lines = [];
    payload.entities.push(entity('Custom', 'idea', { subkind: 'concept' }));
    const { index: read, book } = index(payload);
    expect(measure(definitionMeasures(read, book), 'terms.without-line')).toMatchObject({ value: 2, of: 2, items: ['liberty', 'custom'] });
    payload.entities[0].joins = [
      { key: 'freedom', name: 'liberty', names: [], lines: [{ through: { s: 0, end: true }, text: 'Freedom.' }], at: { s: 0, end: true } },
    ];
    const again = index(payload);
    expect(measure(definitionMeasures(again.index, again.book), 'terms.without-line').items).toEqual(['custom']);
  });
});

describe('cited only', () => {
  it('lists an entry named only under a notes heading, and no entry the text names', () => {
    const payload = guide();
    payload.entities.push(entity('Robinson', 'character', { subkind: 'person' }), entity('History of Freedom', 'object', { subkind: 'work' }));
    const { index: read, book } = index(payload);
    const cited = citedOnlyMeasure(read, book);
    expect(cited.value).toBe(2);
    expect(cited.items[0]).toBe('robinson (1 mention, first at s0)');
    expect(cited.items.join('\n')).not.toContain('smith');
  });

  it('lists an entry named only in an author and year citation', () => {
    const sections = [section(0, ['Liberty is old (Robinson 1859, p. 4). Smith agrees with it entirely and says so twice.'], [])];
    const payload = guide({
      entities: [
        { key: 'robinson', name: 'Robinson', kind: 'character', names: [], joins: [], lines: [], fixed: false },
        { key: 'smith', name: 'Smith', kind: 'character', names: [], joins: [], lines: [], fixed: false },
      ],
    });
    const { index: read, book } = index(payload, sections);
    expect(citedOnlyMeasure(read, book).items).toEqual(['robinson (1 mention, first at s0)']);
  });

  it('does not list an entry the book never names', () => {
    const payload = guide();
    payload.entities.push({ key: 'nobody', name: 'Nobody', kind: 'character', names: [], joins: [], lines: [], fixed: false });
    const { index: read, book } = index(payload);
    expect(citedOnlyMeasure(read, book).value).toBe(0);
  });

  it('reads blocks from line breaks when the input has no block list', () => {
    const text = ['The chapter speaks of Smith at length and of nothing else.', 'NOTES', '[1] See Robinson, p. 3.'].join('\n');
    const payload = guide({
      sections: [{ s: 0, title: null, chars: text.length, h: '00000000' }],
      entities: [
        { key: 'robinson', name: 'Robinson', kind: 'character', names: [], joins: [], lines: [], fixed: false },
        { key: 'smith', name: 'Smith', kind: 'character', names: [], joins: [], lines: [], fixed: false },
      ],
    });
    const { index: read, book } = index(payload, [{ index: 0, text }]);
    expect(citedOnlyMeasure(read, book).items).toEqual(['robinson (1 mention, first at s0)']);
  });
});

describe('links', () => {
  it('sorts links by where both ends are named: the sentence, the paragraph, or neither', () => {
    const payload = guide({
      links: [
        link('smith', 'argues_against', 'jones', 'Smith argues against Jones'),
        link('m-comte', 'wrote', 'system', 'wrote the System'),
        link('m-comte', 'influenced', 'jones', 'Jones lived in Paris'),
        link('smith', 'influenced', 'm-comte', 'Custom is another matter'),
      ],
    });
    const { index: read, book } = index(payload);
    const measures = linkMeasures(read, book);
    expect(measure(measures, 'links.count').value).toBe(4);
    expect(measure(measures, 'links.support.sentence')).toMatchObject({ value: 2, of: 4 });
    expect(measure(measures, 'links.support.paragraph').items).toEqual(['m-comte influenced jones (s0: "Jones lived in Paris")']);
    expect(measure(measures, 'links.support.neither').items).toEqual(['smith influenced m-comte (s0: "Custom is another matter")']);
    for (const id of ['links.dangling', 'links.off-vocabulary', 'links.anchors-lost', 'links.duplicate-keys'])
      expect(measure(measures, id).value).toBe(0);
  });

  it('does not end a sentence at the full stop of a title, so "M. Comte" stays whole', () => {
    const payload = guide({ links: [link('m-comte', 'wrote', 'system', 'M. Comte wrote the System')] });
    const { index: read, book } = index(payload);
    expect(measure(linkMeasures(read, book), 'links.support.sentence').value).toBe(1);
  });

  it('takes the best of a link’s quotes', () => {
    const both = link('m-comte', 'influenced', 'jones', 'Jones lived in Paris');
    both.quotes.push(at(0, 'Custom is another matter'));
    const { index: read, book } = index(guide({ links: [both] }));
    expect(measure(linkMeasures(read, book), 'links.support.paragraph').value).toBe(1);
  });

  it('reads and shows the quotes of a link, not the word it holds from', () => {
    const later = link('m-comte', 'influenced', 'jones', 'Jones lived in Paris');
    later.at = at(0, 'Treatise');
    const { index: read, book } = index(guide({ links: [later] }));
    const measures = linkMeasures(read, book);
    expect(measure(measures, 'links.support.paragraph').items).toEqual(['m-comte influenced jones (s0: "Jones lived in Paris")']);
    expect(measure(measures, 'links.anchors-lost').value).toBe(0);
  });

  it('counts no names around the word a link holds from as its support', () => {
    const later = link('smith', 'influenced', 'jones', 'Custom is another matter');
    later.at = at(0, 'Treatise');
    const { index: read, book } = index(guide({ links: [later] }));
    expect(measure(linkMeasures(read, book), 'links.support.neither').value).toBe(1);
  });

  it('lists a link with a missing end, with both ends in one entry, and a repeated key', () => {
    const payload = guide({
      links: [
        link('smith', 'argues_against', 'nobody', 'Smith argues against Jones'),
        link('smith', 'builds_on', 'smith', 'Smith argues against Jones'),
        link('smith', 'argues_against', 'nobody', 'Smith argues against Jones'),
      ],
    });
    const { index: read, book } = index(payload);
    const measures = linkMeasures(read, book);
    expect(measure(measures, 'links.dangling').items).toEqual([
      'smith|argues_against|nobody: no entry "nobody"',
      'smith|builds_on|smith: both ends are smith',
      'smith|argues_against|nobody: no entry "nobody"',
    ]);
    expect(measure(measures, 'links.duplicate-keys').items).toEqual(['smith|argues_against|nobody x2']);
  });

  it('lists a link of an unknown type, a tie type among them, and ends the type does not take', () => {
    const payload = guide({
      links: [
        link('smith', 'enemy_of', 'jones', 'Smith argues against Jones'),
        link('paris', 'wrote', 'system', 'wrote the System'),
        link('smith', 'contrasts_with', 'liberty', 'Smith argues against Jones'),
      ],
    });
    const { index: read, book } = index(payload);
    const off = measure(linkMeasures(read, book), 'links.off-vocabulary');
    expect(off.value).toBe(3);
    expect(off.items[0]).toContain('no link type "enemy_of"');
    expect(off.items[1]).toContain('paris is a place');
    expect(off.items[2]).toContain('smith is a person');
  });

  it('lists a link quote that is not at its place', () => {
    const lost = link('smith', 'argues_against', 'jones', 'Smith argues against Jones');
    lost.at = { s: 0, o: 0, q: 'Smith argues against Jones' };
    lost.quotes = [{ s: 0, end: true }];
    const { index: read, book } = index(guide({ links: [lost] }));
    const measures = linkMeasures(read, book);
    expect(measure(measures, 'links.anchors-lost').value).toBe(2);
    expect(measure(measures, 'links.support.neither').value).toBe(1);
  });

  it('gives every link type of the vocabulary a label and ends', () => {
    for (const info of STORY_GUIDE_LINK_TYPES) {
      const payload = guide({ links: [link('smith', info.type, 'jones', 'Smith argues against Jones')] });
      const { index: read, book } = index(payload);
      expect(measure(linkMeasures(read, book), 'links.off-vocabulary').items.join('\n')).not.toContain('no link type');
    }
  });

  it('counts nothing for a guide with no links', () => {
    const { index: read, book } = index(guide());
    for (const item of linkMeasures(read, book)) expect(item.value).toBe(0);
  });
});

describe('summaries', () => {
  const through: StoryGuideAnchor = { s: 0, end: true };

  it('passes a summary whose text holds its claim', () => {
    const payload = guide({ summaries: [{ through, text: 'Liberty limits rulers. History shows it.', claim: 'Liberty limits rulers.' }] });
    const { index: read, book } = index(payload);
    for (const item of summaryMeasures(read, book)) expect(item.value).toBe(0);
  });

  it('lists a summary with no claim, a blank one, and one whose text does not hold it', () => {
    const payload = guide({
      summaries: [
        { through, text: 'Liberty limits rulers.' },
        { through, text: 'Liberty limits rulers.', claim: '  ' },
        { through, text: 'Liberty limits rulers.', claim: 'Rulers limit liberty.' },
      ],
    });
    const { index: read, book } = index(payload);
    const measures = summaryMeasures(read, book);
    expect(measure(measures, 'summaries.without-claim')).toMatchObject({ value: 2, of: 3 });
    expect(measure(measures, 'summaries.claim-outside-text').value).toBe(1);
  });

  it('lists a summary on a section that reads as notes, and none on a chapter that ends in notes', () => {
    const payload = guide({
      sections: [
        { s: 0, title: 'Chapter One', chars: SECTIONS[0].text.length, h: '00000000' },
        { s: 1, title: 'Notes', chars: SECTIONS[1].text.length, h: '00000000' },
      ],
      summaries: [
        { through, text: 'Liberty limits rulers.', claim: 'Liberty limits rulers.' },
        { through: { s: 1, end: true }, text: 'The notes cite Robinson.', claim: 'The notes cite Robinson.' },
      ],
    });
    const { index: read, book } = index(payload);
    const matter = measure(summaryMeasures(read, book), 'summaries.on-matter');
    expect(matter).toMatchObject({ value: 1, of: 2 });
    expect(matter.items[0]).toContain('summary at s1');
    expect(matter.items[0]).toContain('reads as notes');
  });
});

describe('reference', () => {
  const reference: NonFictionReference = {
    entities: [
      { name: 'Liberty', subkind: 'term' },
      { name: 'Smith', subkind: 'organisation' },
      { name: 'Brown', subkind: 'person' },
    ],
    definitions: [
      { term: 'liberty', quote: 'liberty the author means protection against the tyranny' },
      { term: 'Smith', quote: 'Smith argues against Jones' },
      { term: 'Brown', quote: 'Custom is another matter' },
      { term: 'liberty', quote: 'words the book does not have' },
    ],
    links: [
      { a: 'Smith', type: 'argues_against', b: 'Jones' },
      { a: 'System', type: 'wrote', b: 'M. Comte' },
      { a: 'Smith', type: 'influenced', b: 'Brown' },
    ],
    citedOnly: ['Robinson', 'Smith'],
  };

  it('counts the entries, subkinds, definitions and links the guide has', () => {
    const payload = guide({
      links: [
        link('smith', 'argues_against', 'jones', 'Smith argues against Jones'),
        link('m-comte', 'wrote', 'system', 'wrote the System'),
        link('jones', 'influenced', 'smith', 'Smith argues against Jones'),
      ],
    });
    const { index: read, book } = index(payload);
    const measures = nonFictionReferenceMeasures(read, book, reference);
    expect(measure(measures, 'reference.entries.found')).toMatchObject({ value: 2, of: 3, items: ['missing "Brown" (person)'] });
    expect(measure(measures, 'reference.entries.subkind')).toMatchObject({ value: 1, of: 2 });
    expect(measure(measures, 'reference.entries.subkind').items[0]).toContain('the reference says organisation, the guide person');
    const definitions = measure(measures, 'reference.definitions.found');
    expect(definitions).toMatchObject({ value: 1, of: 4 });
    expect(definitions.items).toEqual([
      'missing "Smith": the entry has no definition',
      'missing "Brown": no such entry',
      'missing "liberty": the quote is not in the book as read',
    ]);
    expect(measure(measures, 'reference.links.exact')).toMatchObject({ value: 1, of: 3, items: ['missing Smith influenced Brown'] });
    expect(measure(measures, 'reference.links.other-type-or-direction').items).toEqual(['System wrote M. Comte: the guide has m-comte wrote system']);
    expect(measure(measures, 'reference.links.unmatched')).toMatchObject({ value: 2, of: 3 });
    expect(measure(measures, 'reference.cited-only.listed')).toMatchObject({ value: 1, of: 2, items: ['"Smith": smith'] });
  });

  it('says a definition the guide anchors elsewhere is defined elsewhere', () => {
    const payload = guide();
    payload.entities[0].defined = [at(0, 'Custom is another matter')];
    const { index: read, book } = index(payload);
    const found = measure(nonFictionReferenceMeasures(read, book, { definitions: [reference.definitions![0]] }), 'reference.definitions.found');
    expect(found.items).toEqual(['missing "liberty": defined elsewhere']);
  });

  it('matches a symmetric link either way round', () => {
    const payload = guide({ links: [link('liberty', 'contrasts_with', 'system', 'wrote the System')] });
    const { index: read, book } = index(payload);
    const measures = nonFictionReferenceMeasures(read, book, { links: [{ a: 'System', type: 'contrasts_with', b: 'liberty' }] });
    expect(measure(measures, 'reference.links.exact').value).toBe(1);
  });

  it('adds only the measures the reference has lists for', () => {
    const { index: read, book } = index(guide());
    expect(nonFictionReferenceMeasures(read, book, {})).toEqual([]);
    expect(nonFictionReferenceMeasures(read, book, { citedOnly: [] }).map((item) => item.id)).toEqual(['reference.cited-only.listed']);
  });
});

/** An invented book in two files: a title page, an introduction and chapter I in the first; chapter I's footnotes and chapter II in the second. */
const FILLER_ONE = 'Men differ in their ways. '.repeat(80).trim();
const FILLER_TWO = 'Liberty grows by use. '.repeat(90).trim();
const ESSAY_ONE = [
  'The Essay. By A. Writer.',
  'INTRODUCTION',
  'The writer was born at Oxford. He admired an Akbar and read Socrates. The French and the heretics opposed him, and many a Quaker with them.',
  'CHAPTER I. OF CUSTOM',
  'Custom is strong. By custom is meant a second nature that rules men. It binds men in the maturity of faculties. Some say persecution is an ordeal through which truth ought to pass. There is a social tyranny also.',
  'In Christian ethics that department of duty is scarcely noticed. The Quakers knew it.',
  FILLER_ONE,
];
const ESSAY_TWO = [
  'FOOTNOTES:',
  '[1] See Robinson, History of Freedom, p. 3.',
  '[2] Robinson, History of Freedom, p. 10.',
  'CHAPTER II. OF TOLERATION',
  'Toleration is a part of liberty. Socrates taught as much.',
  FILLER_TWO,
];

function paragraphs(index: number, blocks: readonly string[], titles: string[]): EvalSection {
  const starts: number[] = [];
  let text = '';
  for (const block of blocks) {
    starts.push(text.length);
    text += `${block}\n\n`;
  }
  return { index, text, blocks: starts, titles };
}

const ESSAY = [
  paragraphs(0, ESSAY_ONE, ['The Essay. By A. Writer.', 'INTRODUCTION', 'CHAPTER I. OF CUSTOM']),
  paragraphs(1, ESSAY_TWO, ['FOOTNOTES:', 'CHAPTER II. OF TOLERATION']),
];

function spot(s: number, q: string): Extract<StoryGuideAnchor, { q: string }> {
  const o = ESSAY[s].text.indexOf(q);
  if (o < 0) throw new Error(`"${q}" is not in section ${s}`);
  return { s, o, q };
}

function entry(name: string, kind: StoryGuideEntityKind, s: number, more: Partial<StoryGuideEntity> = {}): StoryGuideEntity {
  const key = name.toLowerCase().replace(/[. ]+/gu, '-');
  return { key, name, kind, names: [{ text: name, at: spot(s, name) }], joins: [], lines: [], fixed: false, ...more };
}

function essay(more: Partial<StoryGuidePayloadV1> = {}): StoryGuidePayloadV1 {
  return guide({
    sections: [
      { s: 0, title: 'The Essay. By A. Writer.', chars: ESSAY[0].text.length, h: '00000000' },
      { s: 1, title: 'CHAPTER II. OF TOLERATION', chars: ESSAY[1].text.length, h: '00000000' },
    ],
    entities: [],
    ...more,
  });
}

function essayIndex(payload: StoryGuidePayloadV1, sections: readonly EvalSection[] = ESSAY): { index: GuideIndex; book: EvalBook } {
  return index(payload, sections);
}

/** An entry with a line through each of the given places, which is what cuts the book into stretches. */
function written(...through: StoryGuideAnchor[]): StoryGuideEntity {
  return entry('Custom', 'idea', 0, { lines: through.map((anchor) => ({ through: anchor, text: 'A second nature.' })) });
}

const summary = (through: StoryGuideAnchor) => ({ through, text: 'Custom rules men.', claim: 'Custom rules men.' });
const END_ONE: StoryGuideAnchor = { s: 0, end: true };
const END_TWO: StoryGuideAnchor = { s: 1, end: true };

describe('headings and stretches', () => {
  it('finds each contents title where it stands, leaves out the matter titles and knows a chapter heading', () => {
    const { index: built, book } = essayIndex(essay());
    expect(bookHeadings(built, book).map((heading) => [heading.s, heading.title, heading.chapter])).toEqual([
      [0, 'The Essay. By A. Writer.', false],
      [0, 'INTRODUCTION', false],
      [0, 'CHAPTER I. OF CUSTOM', true],
      [1, 'CHAPTER II. OF TOLERATION', true],
    ]);
    expect(bookHeadings(built, book)[2].position).toBe(ESSAY[0].text.indexOf('CHAPTER I.'));
  });

  it("finds a title written in another case, puts a file's first title it cannot find at the file's start, and leaves out a later one", () => {
    const sections = [
      paragraphs(0, ['ONE', 'Origins', FILLER_ONE], ['1. Origins']),
      paragraphs(1, ['CHAPTER II. OF TOLERATION', FILLER_TWO, 'A closing word.'], ['Chapter II. Of Toleration', 'Afterthoughts']),
    ];
    const payload = essay({ sections: sections.map((item) => ({ s: item.index, title: null, chars: item.text.length, h: '00000000' })) });
    const { index: built, book } = index(payload, sections);
    expect(bookHeadings(built, book).map((heading) => [heading.s, heading.position, heading.title, heading.chapter])).toEqual([
      [0, 0, '1. Origins', false],
      [1, sections[0].text.length, 'Chapter II. Of Toleration', true],
    ]);
  });

  const middle = spot(0, 'By custom is meant');
  const held = [{ through: middle, text: 'A second nature.' }];
  const unitsOf = (custom: Partial<StoryGuideEntity>) => {
    const { index: built, book } = essayIndex(essay({ entities: [entry('Custom', 'idea', 0, custom)], summaries: [summary(END_TWO)] }));
    return readingUnits(built, book);
  };
  const one = ESSAY[0].text.length;
  const two = one + ESSAY[1].text.length;

  it('cuts the book where profiles, mention counts and summaries hold through, and where lines do in a guide without counts', () => {
    const cut = [
      { from: 0, to: middle.o },
      { from: middle.o, to: one },
      { from: one, to: two },
    ];
    expect(unitsOf({ profiles: held, seen: [{ through: END_ONE, n: 2 }] })).toEqual(cut);
    expect(unitsOf({ lines: [...held, { through: END_ONE, text: 'What rules men.' }] })).toEqual(cut);
  });

  it('does not cut the book where the first line of an entry holds from inside a stretch', () => {
    expect(unitsOf({ lines: held, seen: [{ through: END_ONE, n: 2 }] })).toEqual([
      { from: 0, to: one },
      { from: one, to: two },
    ]);
  });
});

describe('summaries by stretch and by chapter', () => {
  const headingOne = spot(0, 'CHAPTER I. OF CUSTOM');
  const inOne = spot(0, 'By custom is meant');
  const startTwo = spot(1, 'Toleration is a part');

  it('passes a guide cut at its chapter headings with a summary for each chapter', () => {
    const payload = essay({ entities: [written(headingOne, END_ONE, END_TWO)], summaries: [summary(END_ONE), summary(END_TWO)] });
    const { index: built, book } = essayIndex(payload);
    const measures = summaryCoverageMeasures(built, book);
    expect(measure(measures, 'summaries.units-without')).toMatchObject({ value: 0, of: 2, items: [] });
    expect(measure(measures, 'summaries.text-without').value).toBe(0);
    expect(measure(measures, 'summaries.chapters-without')).toMatchObject({ value: 0, of: 2 });
    expect(measure(measures, 'summaries.across-chapters')).toMatchObject({ value: 0, of: 2 });
  });

  it('lists the stretches of the author’s text with no summary, which a count by section does not see', () => {
    const payload = essay({ entities: [written(inOne, startTwo, END_TWO)], summaries: [summary(startTwo)] });
    const { index: built, book } = essayIndex(payload);
    const measures = summaryCoverageMeasures(built, book);
    const bare = measure(measures, 'summaries.units-without');
    expect(bare).toMatchObject({ value: 2, of: 3 });
    expect(bare.items[0]).toMatch(/^s0@0 to s0@\d+: \d+ characters$/u);
    expect(bare.items[1]).toMatch(/^s1@\d+ to s1 end: \d+ characters$/u);
    const text = measure(measures, 'summaries.text-without');
    expect(text.value).toBeGreaterThan(FILLER_TWO.length);
    expect(text.value).toBeLessThan(text.of as number);
    const card = scoreGuide({ guide: payload, sections: ESSAY });
    expect(measure(card, 'summaries.units-without').value).toBe(2);
  });

  it('does not count a stretch that ends before the first chapter heading, nor the notes that open a file', () => {
    const payload = essay({ entities: [written(headingOne, END_ONE, startTwo)], summaries: [summary(END_ONE)] });
    const { index: built, book } = essayIndex(payload);
    const bare = measure(summaryCoverageMeasures(built, book), 'summaries.units-without');
    expect(bare).toMatchObject({ value: 1, of: 2 });
    expect(bare.items[0]).toMatch(/^s0 end to s1@\d+: 2\d characters$/u);
  });

  it('does not count a section of matter that is no note block', () => {
    const thanks = section(1, ['ACKNOWLEDGEMENTS', 'The author thanks the Academy for its long patience and for its help.'], ['Acknowledgements']);
    const sections = [
      { s: 0, title: 'Chapter One', chars: SECTIONS[0].text.length, h: '00000000' },
      { s: 1, title: 'Acknowledgements', chars: thanks.text.length, h: '00000000' },
    ];
    const lines = [
      { s: 0, end: true as const },
      { s: 1, end: true as const },
    ].map((through) => ({ through, text: 'Protection against rulers.' }));
    const { index: built, book } = index(guide({ sections, entities: [entity('liberty', 'idea', { lines })] }), [SECTIONS[0], thanks]);
    const bare = measure(summaryCoverageMeasures(built, book), 'summaries.units-without');
    expect(bare).toMatchObject({ value: 1, of: 1 });
    expect(bare.items[0]).toMatch(/^s0@0 to s0 end: /u);
  });

  it('lists a chapter heading whose text no summary mostly covers', () => {
    const payload = essay({ entities: [written(inOne, startTwo, END_TWO)], summaries: [summary(startTwo)] });
    const { index: built, book } = essayIndex(payload);
    const measures = summaryCoverageMeasures(built, book);
    expect(measure(measures, 'summaries.chapters-without')).toMatchObject({ value: 1, of: 2, items: ['s1 "CHAPTER II. OF TOLERATION"'] });
    expect(measure(measures, 'summaries.across-chapters').value).toBe(0);
  });

  it('lists a summary whose stretch holds text of two chapters, and gives it to the chapter with more', () => {
    const payload = essay({ entities: [written(inOne, END_TWO)], summaries: [summary(END_TWO)] });
    const { index: built, book } = essayIndex(payload);
    const measures = summaryCoverageMeasures(built, book);
    const across = measure(measures, 'summaries.across-chapters');
    expect(across).toMatchObject({ value: 1, of: 1 });
    expect(across.items[0]).toContain('"CHAPTER I. OF CUSTOM" and');
    expect(measure(measures, 'summaries.chapters-without').items).toEqual(['s1 "CHAPTER II. OF TOLERATION"']);
  });

  it('has no chapter to count when the input has no contents titles', () => {
    const bare = ESSAY.map(({ index: at, text, blocks }) => ({ index: at, text, blocks }));
    const { index: built, book } = essayIndex(essay({ entities: [written(END_ONE, END_TWO)] }), bare);
    const measures = summaryCoverageMeasures(built, book);
    expect(measure(measures, 'summaries.chapters-without')).toMatchObject({ value: 0, of: 0 });
    expect(measure(measures, 'summaries.units-without')).toMatchObject({ value: 2, of: 2 });
  });

  it('takes every heading as a chapter in a language with no chapter words', () => {
    const payload = essay({ language: 'hu', entities: [written(END_ONE, END_TWO)], summaries: [summary(END_ONE), summary(END_TWO)] });
    const { index: built, book } = essayIndex(payload);
    expect(measure(summaryCoverageMeasures(built, book), 'summaries.chapters-without').of).toBe(4);
  });
});

describe('section titles', () => {
  it('lists a chapter the guide titles with the notes that open its file', () => {
    const sections = [
      { s: 0, title: 'The Essay. By A. Writer.', chars: ESSAY[0].text.length, h: '00000000' },
      { s: 1, title: 'FOOTNOTES:', chars: ESSAY[1].text.length, h: '00000000' },
    ];
    const { index: built, book } = essayIndex(essay({ sections }));
    expect(sectionTitleMeasure(built, book)).toMatchObject({
      value: 1,
      of: 2,
      items: ['s1 "FOOTNOTES:": the section holds "CHAPTER II. OF TOLERATION"'],
    });
  });

  it('passes a chapter title, and does not count a section that is nothing but notes', () => {
    const { index: built, book } = essayIndex(essay());
    expect(sectionTitleMeasure(built, book)).toMatchObject({ value: 0, of: 2 });
    const sections = [
      { s: 0, title: 'Chapter One', chars: SECTIONS[0].text.length, h: '00000000' },
      { s: 1, title: 'Notes', chars: SECTIONS[1].text.length, h: '00000000' },
    ];
    const notes = index(guide({ sections }));
    expect(sectionTitleMeasure(notes.index, notes.book)).toMatchObject({ value: 0, of: 1 });
  });
});

describe('how much of the cast the book only touches', () => {
  const cast = () => [
    entry('Oxford', 'place', 0),
    entry('Socrates', 'character', 0),
    entry('custom', 'idea', 0),
    entry('social tyranny', 'idea', 0),
    entry('Toleration', 'idea', 1),
  ];

  it('lists the entries named only before the first chapter heading', () => {
    const { index: built, book } = essayIndex(essay({ entities: cast() }));
    const front = measure(castSalienceMeasures(built, book), 'cast.front-matter-only');
    expect(front).toMatchObject({ value: 1, of: 5 });
    expect(front.items).toEqual([
      `the text before "CHAPTER I. OF CUSTOM" is ${ESSAY[0].text.indexOf('CHAPTER I.')} of ${book.length} characters`,
      'oxford',
    ]);
  });

  it('counts the entries the book names once, a term without regard to case so a heading counts, and lists the ideas', () => {
    const { index: built, book } = essayIndex(essay({ entities: cast() }));
    const measures = castSalienceMeasures(built, book);
    expect(measure(measures, 'cast.single-mention')).toMatchObject({ value: 2, of: 5, items: ['place 1, idea 1'] });
    expect(measure(measures, 'cast.single-mention.idea')).toMatchObject({ value: 1, of: 3, items: ['social-tyranny'] });
    const stuff = cast().map((item) => (item.kind === 'idea' ? { ...item, kind: 'object' as const, subkind: 'substance' as const } : item));
    const again = essayIndex(essay({ entities: stuff }));
    expect(measure(castSalienceMeasures(again.index, again.book), 'cast.single-mention.idea')).toMatchObject({
      value: 1,
      of: 3,
      items: ['social-tyranny'],
    });
  });

  it('has no front matter to count without a heading that opens with a chapter word, and says when it has no words', () => {
    const untitled = ESSAY.map((item) => ({ ...item, titles: (item.titles ?? []).filter((title) => !title.startsWith('CHAPTER')) }));
    const plain = essayIndex(essay({ entities: cast() }), untitled);
    expect(measure(castSalienceMeasures(plain.index, plain.book), 'cast.front-matter-only')).toMatchObject({ value: 0, of: 0, items: [] });
    const other = essayIndex(essay({ language: 'hu', entities: cast() }));
    expect(measure(castSalienceMeasures(other.index, other.book), 'cast.front-matter-only').label).toContain('skipped: no word list for "hu"');
  });
});

describe('collective characters', () => {
  const people = () => [
    entry('heretics', 'character', 0),
    entry('Quakers', 'character', 0),
    entry('French', 'character', 0),
    entry('Akbar', 'character', 0),
    entry('Socrates', 'character', 0),
  ];

  it('lists a name in lower case, a plural of a word the book has, and a name after a determiner', () => {
    const { index: built, book } = essayIndex(essay({ entities: people() }));
    expect(collectiveCharacterMeasure(built, book)).toMatchObject({
      value: 3,
      of: 5,
      items: [
        'heretics: "heretics" is written in lower case',
        'quakers: "Quakers" is a plural, the book has "a Quaker"',
        'french: a determiner stands before "French" at 1 of 1 mentions',
      ],
    });
  });

  it('passes a person named after an indefinite article, a name that only ends in s, a titled name and an entry of another kind', () => {
    const entities = [entry('Akbar', 'character', 0), entry('Socrates', 'character', 0), entry('Quakers', 'group', 0)];
    entities.push({
      ...entry('French', 'character', 0),
      key: 'the-french',
      name: 'The French',
      names: [{ text: 'The French', at: spot(0, 'The French') }],
    });
    const { index: built, book } = essayIndex(essay({ entities }));
    expect(collectiveCharacterMeasure(built, book)).toMatchObject({ value: 0, of: 3 });
  });

  it('passes a surname that is also a common word or ends like a plural, and still lists the plural of a sort of person', () => {
    const colony = [
      paragraphs(
        0,
        [
          'CHAPTER I. THE COLONY',
          'John Brown met Roger Williams and Mr. Wells. Brown wore a brown coat. Williams wrote to William Penn. Wells dug a well.',
          'The elders opposed them, and a Puritan judged them. Puritans kept the court, and Dutchmen wrote in Dutch.',
          'General Grant asked for a grant from the general fund. Grant had it.',
        ],
        ['CHAPTER I. THE COLONY'],
      ),
    ];
    const named = (name: string, ...also: string[]): StoryGuideEntity => ({
      key: name.toLowerCase(),
      name,
      kind: 'character',
      names: [name, ...also].map((text) => ({ text, at: { s: 0, o: colony[0].text.indexOf(text), q: text } })),
      joins: [],
      lines: [],
      fixed: false,
    });
    const payload = guide({
      sections: [{ s: 0, title: 'CHAPTER I. THE COLONY', chars: colony[0].text.length, h: '00000000' }],
      entities: [
        named('Brown', 'John Brown'),
        named('Williams'),
        named('Wells'),
        named('Grant', 'General Grant'),
        named('Puritans'),
        named('Dutchmen'),
      ],
    });
    const { index: built, book } = index(payload, colony);
    expect(collectiveCharacterMeasure(built, book)).toMatchObject({
      value: 2,
      of: 6,
      items: ['puritans: "Puritans" is a plural, the book has "a Puritan"', 'dutchmen: "Dutchmen" is a plural, the book has "Dutch"'],
    });
  });

  it('is skipped for a language with no word list', () => {
    const { index: built, book } = essayIndex(essay({ language: 'hu', entities: people() }));
    expect(collectiveCharacterMeasure(built, book)).toMatchObject({ value: 0, of: 0 });
    expect(collectiveCharacterMeasure(built, book).label).toContain('skipped');
  });
});

describe('joined people', () => {
  const person = (name: string, s: number, joined: [string, number][] = []): StoryGuideEntity => {
    const key = (text: string) => text.toLowerCase().replace(/[. ]+/gu, '-');
    const names = (text: string, section: number) => [{ text, at: { s: section, o: 0, q: text } }];
    return {
      key: key(name),
      name,
      kind: 'character',
      names: names(name, s),
      lines: [],
      fixed: false,
      joins: joined.map(([text, section]) => ({
        key: key(text),
        name: text,
        names: names(text, section),
        lines: [],
        profiles: [],
        seen: [],
        at: { s: section, o: 0, q: text },
      })),
    };
  };
  const joinsOf = (...entities: StoryGuideEntity[]) => personJoinMeasures(index(guide({ entities })).index);

  it('lists a join of two honorifics and a join of two first names', () => {
    const measures = joinsOf(person('Mrs. Taylor', 0, [['Mr. Taylor', 0]]), person('Samuel Bentham', 0, [['Jeremy Bentham', 0]]));
    expect(measure(measures, 'joins.honorific-or-forename-clash')).toMatchObject({
      value: 2,
      of: 2,
      items: [
        'mrs-taylor and mr-taylor: honorifics mrs and mr',
        'samuel-bentham and jeremy-bentham: first names in "Samuel Bentham" and "Jeremy Bentham"',
      ],
    });
  });

  it('passes one honorific, an initial or a shortening of the first name, and a particle of the surname', () => {
    const measures = joinsOf(
      person('Dr. Johnson', 0, [['Dr. Samuel Johnson', 0]]),
      person('John Knox', 0, [['J. Knox', 0]]),
      person('Saint Paul', 0, [['St. Paul', 0]]),
      person('Wilhelm Von Humboldt', 0, [['Von Humboldt', 0]]),
      person('Mr. Brown', 0, [['Brown', 0]]),
    );
    expect(measure(measures, 'joins.honorific-or-forename-clash')).toMatchObject({ value: 0, of: 5 });
    expect(measure(measures, 'joins.lone-surname-apart').value).toBe(0);
  });

  it('lists a lone surname joined to a full name that no section names beside it, either way round', () => {
    const measures = joinsOf(
      person('General Sir Samuel Bentham', 0, [['Bentham', 1]]),
      person('Knox', 0, [['John Knox', 1]]),
      person('Calvin', 0, [['John Calvin', 0]]),
    );
    expect(measure(measures, 'joins.lone-surname-apart')).toMatchObject({
      value: 2,
      of: 3,
      items: [
        'general-sir-samuel-bentham and bentham: "Bentham" (s1) and "General Sir Samuel Bentham" (s0)',
        'knox and john-knox: "Knox" (s0) and "John Knox" (s1)',
      ],
    });
  });

  it('reads only joined characters', () => {
    const place = { ...person('Mrs. Taylor', 0, [['Mr. Taylor', 0]]), kind: 'place' as const };
    expect(measure(joinsOf(place, person('Socrates', 0)), 'joins.honorific-or-forename-clash')).toMatchObject({ value: 0, of: 0 });
  });
});

describe('definition quotes that cannot define', () => {
  const defined = (name: string, quote: string) => entry(name, 'idea', 0, { defined: [spot(0, quote)] });

  it('passes a quote that says what the entry is', () => {
    const { index: built, book } = essayIndex(essay({ entities: [defined('custom', 'a second nature that rules men')] }));
    expect(definitionQualityMeasure(built, book)).toMatchObject({ value: 0, of: 1 });
  });

  it('lists a quote that is the name or within it, one with no predicate beside the name, and a name that is a clause', () => {
    const entities = [
      defined('social tyranny', 'social tyranny'),
      defined('maturity of faculties', 'men in the maturity of faculties'),
      defined('persecution is an ordeal', 'persecution is an ordeal through which truth ought to pass'),
    ];
    const { index: built, book } = essayIndex(essay({ entities }));
    expect(definitionQualityMeasure(built, book)).toMatchObject({
      value: 3,
      of: 3,
      items: [
        'social-tyranny at s0 "social tyranny": the quote is the entry’s name or within it',
        'maturity-of-faculties at s0 "men in the maturity of faculties": no predicate, only "men in the" beside the name',
        'persecution-is-an-ordeal at s0 "persecution is an ordeal through which truth ough…": the name "persecution is an ordeal" is a clause of the quote, with its own verb',
      ],
    });
  });

  it('does not count an anchor that does not resolve, which the grounding measure lists', () => {
    const lost = entry('custom', 'idea', 0, { defined: [{ s: 0, o: 3, q: 'a second nature' }] });
    const { index: built, book } = essayIndex(essay({ entities: [lost] }));
    expect(definitionQualityMeasure(built, book)).toMatchObject({ value: 0, of: 0 });
  });
});

describe('links with a negated cue', () => {
  const essayLink = (a: string, type: string, b: string, quote: string): StoryGuideLink => ({
    key: `${a}|${type}|${b}`,
    a,
    type,
    b,
    label: type,
    at: spot(quote.startsWith('Toleration') ? 1 : 0, quote),
    quotes: [spot(quote.startsWith('Toleration') ? 1 : 0, quote)],
    count: 1,
  });
  const entities = () => [
    entry('duty', 'idea', 0),
    entry('Christian ethics', 'idea', 0),
    entry('Toleration', 'idea', 1),
    entry('liberty', 'idea', 1),
  ];

  it('lists a link whose cue word stands by a negation, and passes one stated outright', () => {
    const links = [
      essayLink('duty', 'part_of', 'christian-ethics', 'that department of duty is scarcely noticed'),
      essayLink('toleration', 'part_of', 'liberty', 'Toleration is a part of liberty'),
    ];
    const { index: built, book } = essayIndex(essay({ entities: entities(), links }));
    const negated = negatedLinkMeasure(built, book);
    expect(negated).toMatchObject({ value: 1, of: 2 });
    expect(negated.items[0]).toMatch(/^duty part_of christian-ethics .*: "scarcely" by "department"$/u);
  });

  it('reads a denial beside a word that says what a thing is made of, for no other type of link', () => {
    const [text] = ['Pewter does not contain resin. Pewter contains tin.'];
    const at = (q: string) => ({ s: 0, o: text.indexOf(q), q });
    const link = (type: string, b: string, q: string): StoryGuideLink => ({
      key: `pewter|${type}|${b}`,
      a: 'pewter',
      type,
      b,
      label: type,
      at: at(q),
      quotes: [at(q)],
      count: 1,
    });
    const value = (...links: StoryGuideLink[]) => {
      const built = essayIndex(essay({ links }), [{ ...ESSAY[0], text, blocks: undefined }]);
      return negatedLinkMeasure(built.index, built.book).value;
    };
    expect(value(link('part_of', 'resin', 'Pewter does not contain resin'))).toBe(1);
    expect(value(link('part_of', 'tin', 'Pewter contains tin'))).toBe(0);
    expect(value(link('example_of', 'resin', 'Pewter does not contain resin'))).toBe(0);
  });

  it('does not read the sentence of the word a link holds from', () => {
    const later = essayLink('toleration', 'part_of', 'liberty', 'Toleration is a part of liberty');
    later.at = essayLink('duty', 'part_of', 'christian-ethics', 'scarcely').at;
    const { index: built, book } = essayIndex(essay({ entities: entities(), links: [later] }));
    expect(negatedLinkMeasure(built, book).value).toBe(0);
  });

  it('reads the whole sentence when the quote holds no cue word', () => {
    const links = [essayLink('duty', 'part_of', 'christian-ethics', 'In Christian ethics')];
    const { index: built, book } = essayIndex(essay({ entities: entities(), links }));
    expect(negatedLinkMeasure(built, book).value).toBe(1);
  });

  it('is skipped for a language with no word list', () => {
    const links = [essayLink('duty', 'part_of', 'christian-ethics', 'that department of duty is scarcely noticed')];
    const { index: built, book } = essayIndex(essay({ language: 'hu', entities: entities(), links }));
    expect(negatedLinkMeasure(built, book)).toMatchObject({ value: 0, of: 0 });
  });
});

describe('must-have entries and the ties of a book that states none', () => {
  const line = { through: { s: 0, end: true as const }, text: 'Protection against rulers.' };

  it('counts the must-have entries the guide names, under any of their names, and those with a line', () => {
    const payload = guide({
      entities: [
        entity('liberty', 'idea', { lines: [line] }),
        entity('Smith', 'character'),
        entity('Jones', 'character', {
          joins: [{ key: 'academy', name: 'Academy', names: [], lines: [line], profiles: [], seen: [], at: at(0, 'Academy') }],
        }),
      ],
    });
    const { index: built, book } = index(payload);
    const reference: NonFictionReference = {
      mustHave: [{ name: 'Liberty' }, { name: 'freedom', also: ['smith'] }, { name: 'Academy' }, { name: 'custom' }],
    };
    const measures = nonFictionReferenceMeasures(built, book, reference);
    expect(measure(measures, 'reference.must-have.found')).toMatchObject({ value: 3, of: 4, items: ['missing "custom"'] });
    expect(measure(measures, 'reference.must-have.with-line')).toMatchObject({
      value: 2,
      of: 4,
      items: ['missing "custom"', '"freedom" has no line: smith'],
    });
  });

  it('lists every guide tie as unexpected where the reference holds an empty list of ties', () => {
    const payload = guide({ ties: [tie('jones', 'lives_at', 'paris', 'Jones lived in Paris')] });
    const { index: built, book } = index(payload);
    const measures = nonFictionReferenceMeasures(built, book, { ties: [] });
    expect(measure(measures, 'reference.ties.unexpected')).toMatchObject({ value: 1, of: 1, items: ['jones lives_at paris'] });
    expect(measures.map((item) => item.id)).not.toContain('reference.author-ties.found');
    expect(nonFictionReferenceMeasures(built, book, {}).map((item) => item.id)).not.toContain('reference.ties.unexpected');
  });

  it('counts the ties about the author apart, saying which end is no entry, and does not call them unexpected', () => {
    const authorTies = [
      { a: 'Jones', type: 'lives_at', b: 'Paris' },
      { a: 'Mill', type: 'works_for', b: 'Academy' },
    ];
    const payload = guide({ ties: [tie('jones', 'lives_at', 'paris', 'Jones lived in Paris')] });
    const { index: built, book } = index(payload);
    const measures = nonFictionReferenceMeasures(built, book, { ties: [], authorTies });
    expect(measure(measures, 'reference.author-ties.found')).toMatchObject({ value: 1, of: 2, items: ['Mill works_for Academy: no entry "Mill"'] });
    expect(measure(measures, 'reference.ties.unexpected')).toMatchObject({ value: 0, of: 1 });
  });
});

describe('the score card of a non-fiction guide', () => {
  const FICTION_ONLY = [
    'cast.parent-child-fusion',
    'cast.noise.character',
    'ties.end-by-pronoun',
    'ties.place-or-thing-as-employer-or-relative',
    'ties.owns-a-person',
    'ties.clashing-pair',
    'ties.with-noise-end',
    'ties.direction-against-possessive',
    'structure.characters-without-profile',
  ];

  it('leaves out the story-only measures and adds the non-fiction ones', () => {
    const card = scoreGuide({ guide: guide(), sections: SECTIONS });
    const ids = card.measures.map((item) => item.id);
    for (const id of FICTION_ONLY) expect(ids).not.toContain(id);
    for (const id of ['cast.entities', 'cast.duplicates.other', 'joins.count', 'ties.ends-apart', 'ties.kinds-off-registry', 'spoilers.statements'])
      expect(ids).toContain(id);
    for (const item of nonFictionMeasures(index(guide()).index, index(guide()).book)) expect(ids).toContain(item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(card.title).toMatch(/^Non-fiction guide score card: pipeline nf\.x1te1/u);
  });

  it('scores the same guide without the marker as a story, with no non-fiction measure', () => {
    const story = guide();
    delete story.variant;
    const card = scoreGuide({ guide: story, sections: SECTIONS, nonFiction: { citedOnly: ['Robinson'] } });
    const ids = card.measures.map((item) => item.id);
    for (const id of FICTION_ONLY) expect(ids).toContain(id);
    for (const id of ['cast.subkinds', 'links.count', 'summaries.without-claim', 'reference.cited-only.listed']) expect(ids).not.toContain(id);
    expect(card.title).toMatch(/^Story guide score card/u);
  });

  it('reads the reference’s ties for the tie measures and its other lists for its own', () => {
    const payload = guide({ ties: [tie('jones', 'lives_at', 'paris', 'Jones lived in Paris')] });
    const nonFiction: NonFictionReference = {
      ties: [{ a: 'Jones', type: 'lives_at', b: 'Paris', quote: 'Jones lived in Paris' }],
      citedOnly: ['Robinson'],
    };
    const card = scoreGuide({ guide: payload, sections: SECTIONS, nonFiction });
    expect(measure(card, 'reference.ties.exact')).toMatchObject({ value: 1, of: 1 });
    expect(measure(card, 'reference.cited-only.listed').value).toBe(0);
    const without = scoreGuide({ guide: payload, sections: SECTIONS, nonFiction: { citedOnly: [] } });
    expect(without.measures.map((item) => item.id)).not.toContain('reference.ties.exact');
  });

  it('expects no summary of a listed section that reads as notes', () => {
    const sections = [
      { s: 0, title: 'Chapter One', chars: SECTIONS[0].text.length, h: '00000000' },
      { s: 1, title: 'Notes', chars: SECTIONS[1].text.length, h: '00000000' },
    ];
    const summaries = [{ through: { s: 0, end: true as const }, text: 'Liberty limits rulers.', claim: 'Liberty limits rulers.' }];
    const card = scoreGuide({ guide: guide({ sections, summaries }), sections: SECTIONS });
    expect(measure(card, 'structure.summary-per-section')).toMatchObject({ value: 0, of: 2 });
    const none = scoreGuide({ guide: guide({ sections, summaries: [] }), sections: SECTIONS });
    expect(measure(none, 'structure.summary-per-section').items).toEqual(['s0 "Chapter One" has no summary']);
    const story = guide({ sections, summaries });
    delete story.variant;
    expect(measure(scoreGuide({ guide: story, sections: SECTIONS }), 'structure.summary-per-section').items).toEqual(['s1 "Notes" has no summary']);
  });

  it('has every structure measure at zero for a sound guide', () => {
    const payload = guide({ summaries: [{ through: { s: 0, end: true }, text: 'Liberty limits rulers.', claim: 'Liberty limits rulers.' }] });
    const card = scoreGuide({ guide: payload, sections: SECTIONS });
    for (const item of card.measures.filter((entry) => entry.id.startsWith('structure.'))) expect(`${item.id} ${item.value}`).toBe(`${item.id} 0`);
  });
});

describe('reading a reference', () => {
  const hand = join(FIXTURES_DIR, 'public-domain', 'on-liberty.hand.json');
  const list = join(FIXTURES_DIR, 'public-domain', 'a-study-in-scarlet.hand.json');

  it('reads the ties of a non-fiction reference and of a plain list', () => {
    expect(readReference(hand)).toEqual([]);
    expect(readReference(list).length).toBeGreaterThan(10);
  });

  it('reads the richer lists, and nothing from a plain list', () => {
    const reference = readNonFictionReference(hand);
    expect(reference?.entities?.length).toBeGreaterThan(30);
    expect(reference?.definitions?.length).toBeGreaterThan(5);
    expect(reference?.links?.length).toBeGreaterThan(4);
    expect(reference?.citedOnly).toContain('Thomas Pooley');
    expect(Object.keys(reference ?? {}).sort()).toEqual(['authorTies', 'citedOnly', 'definitions', 'entities', 'links', 'mustHave', 'ties']);
    expect(reference?.mustHave).toHaveLength(25);
    expect(reference?.authorTies).toHaveLength(3);
    expect(readNonFictionReference(list)).toBeUndefined();
  });

  it('reads both for the score card, and takes a non-fiction reference that holds no ties', () => {
    expect(readReferences(hand).reference).toEqual([]);
    expect(readReferences(hand).nonFiction?.citedOnly).toContain('Thomas Pooley');
    expect(readReferences(list).nonFiction).toBeUndefined();
    expect(readReferences(list).reference).toEqual(readReference(list));
    const folder = mkdtempSync(join(tmpdir(), 'reference-'));
    try {
      const bare = join(folder, 'bare.json');
      writeFileSync(bare, JSON.stringify({ citedOnly: ['Smith'] }));
      expect(() => readReference(bare)).toThrow(TypeError);
      expect(readReferences(bare)).toEqual({ nonFiction: { citedOnly: ['Smith'] } });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('reads the must-have entries and the ties about the author, leaving out entries of another shape', () => {
    const extras = nonFictionReferenceExtras(readJson(hand));
    expect(extras.mustHave).toHaveLength(25);
    expect(extras.mustHave).toContainEqual({ name: 'originality', also: ['genius'] });
    expect(extras.authorTies?.map((item) => item.type)).toEqual(['works_for', 'member_of', 'lives_at']);
    expect(nonFictionReferenceExtras(readJson(list))).toEqual({});
    expect(
      nonFictionReferenceExtras({ mustHave: [{ name: 'liberty', also: ['freedom', 3] }, { also: ['x'] }, null], authorTies: [{ a: 'Mill' }] }),
    ).toEqual({
      mustHave: [{ name: 'liberty', also: ['freedom'] }],
      authorTies: [],
    });
  });
});

describe('the hand reference for On Liberty', () => {
  let reference: NonFictionReference;
  let blocks: { s: number; text: string; note: boolean }[];

  beforeAll(async () => {
    const path = join(FIXTURES_DIR, 'public-domain', 'on-liberty.hand.json');
    reference = readNonFictionReference(path) as NonFictionReference;
    const { book, sections } = await nonFictionFixture();
    blocks = sections.flatMap((item) => {
      const source = book.sections.find((entry) => entry.index === item.s);
      const lines = storyLines(source?.text ?? '', source?.blocks ?? [], item.start, item.end);
      const notes = noteBlocks(lines.map((line) => line.text));
      return lines.map((line, position) => ({ s: item.s, text: line.text, note: notes.some((run) => run.from <= position && position <= run.to) }));
    });
  }, 60_000);

  const holding = (quote: string) => blocks.filter((block) => block.text.includes(quote));
  const names = (block: { text: string }, name: string) => block.text.toLowerCase().includes(name.toLowerCase());

  it('names only entries the book has outside its notes, each with a subkind of the vocabulary', () => {
    expect(new Set(reference.entities?.map((item) => item.name)).size).toBe(reference.entities?.length);
    for (const item of reference.entities ?? []) {
      expect(STORY_GUIDE_SUBKINDS as readonly string[], item.name).toContain(item.subkind);
      expect(
        blocks.some((block) => !block.note && block.text.includes(item.name)),
        item.name,
      ).toBe(true);
    }
  });

  it('quotes each definition exactly, once, from a paragraph that has the term', () => {
    for (const item of reference.definitions ?? []) {
      const found = holding(item.quote);
      expect(found.length, item.quote).toBe(1);
      expect(found[0].note, item.quote).toBe(false);
      expect(names(found[0], item.term), item.term).toBe(true);
    }
  });

  it('quotes each tie and link exactly, once, from a paragraph that names both ends', () => {
    expect(reference.authorTies).toHaveLength(3);
    for (const item of [...(reference.ties ?? []), ...(reference.authorTies ?? []), ...(reference.links ?? [])]) {
      const found = holding(item.quote ?? '');
      expect(found.length, item.quote).toBe(1);
      expect(found[0].note, item.quote).toBe(false);
      expect(names(found[0], item.a), `${item.a} near "${item.quote}"`).toBe(true);
      expect(names(found[0], item.b), `${item.b} near "${item.quote}"`).toBe(true);
    }
  });

  it('holds no tie of the author’s own text, and keeps the ties about the author apart, each with the author as its first end', () => {
    expect(reference.ties).toEqual([]);
    for (const item of reference.authorTies ?? []) expect(item.a).toBe('Mill');
  });

  it('names as must-have only entries the book has outside its notes, under each of their names', () => {
    expect(new Set(reference.mustHave?.map((item) => item.name.toLowerCase())).size).toBe(25);
    for (const item of reference.mustHave ?? []) {
      for (const name of [item.name, ...(item.also ?? [])]) {
        expect(
          blocks.some((block) => !block.note && names(block, name)),
          name,
        ).toBe(true);
      }
    }
  });

  it('keeps ties to the five literal types and links to the link vocabulary', () => {
    for (const item of [...(reference.ties ?? []), ...(reference.authorTies ?? [])])
      expect(STORY_GUIDE_NONFICTION_TIE_TYPES as readonly string[]).toContain(item.type);
    const linkTypes = STORY_GUIDE_LINK_TYPES.map((info) => info.type) as string[];
    for (const item of reference.links ?? []) expect(linkTypes).toContain(item.type);
  });

  it('lists as cited only names the book has in note blocks and nowhere else', () => {
    for (const name of reference.citedOnly ?? []) {
      const found = holding(name);
      expect(found.length, name).toBeGreaterThan(0);
      for (const block of found) {
        expect(block.note, name).toBe(true);
        expect(block.text, name).toMatch(/^\[\d+\]/u);
      }
    }
  });
});
