import { ENGLISH_STORY_LEXICON } from '../story-lexicon';
import type { StoryNamesResult } from '../story-guide.types';
import type { StoryPassage } from '../text-step';
import { essayCast } from './nonfiction-book.testing';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { mergeNonFictionNames, type NonFictionCastMergeResult } from './nonfiction-merge-step';
import { closeSpelling, descriptionsAgree, kinIn, oneNameTwoSpellings, twoLetterSpelling } from './nonfiction-namesakes';

type Entry = { name: string; aliases?: string[]; subkind?: string; what?: string };

/** The people of a book, by the passages that list them; each inner list is a passage in a chapter of its own. */
function book(passages: readonly (readonly Entry[])[], texts?: readonly string[]) {
  const text = (entries: readonly Entry[]) =>
    entries.flatMap((entry) => [entry.name, ...(entry.aliases ?? [])].map((name) => `Then ${name} was there.`)).join(' ');
  const { merge } = essayCast(
    Object.fromEntries(passages.map((entries, index) => [`c${index + 1}p1`, entries.map((entry) => ({ subkind: 'person', ...entry }))])),
    undefined,
    passages.map((entries, index) => [texts?.[index] ?? text(entries)]),
  );
  const result = merge as NonFictionCastMergeResult;
  return { result, seen: result.entities.map((entity) => `${entity.name}: ${entity.passages.join(' ')}`) };
}

const HALE = { name: 'Bess Hale', what: 'a weaver' };
const DALE = { name: 'Bess Dale', what: 'a nun' };

/** The merge of chapters of several passages, each a list of entries. */
function chaptersOf(chapters: Entry[][][]) {
  const all = chapters.flatMap((passages, c) =>
    passages.map((listed, p) => {
      const [chapter, part, id] = [c + 1, p + 1, `c${c + 1}p${p + 1}`];
      const entries = listed.map((entry) => {
        const at = Object.fromEntries([entry.name, ...(entry.aliases ?? [])].map((name) => [name, { passage: id, offset: 5, text: name }]));
        return { kind: 'character', subkind: 'person', aliases: [], what: '', at, ...entry };
      });
      const text = `Then ${listed.map((entry) => entry.name).join(' and ')} came.`;
      return {
        passage: { id, chapter, part, s: chapter, start: part * 100, end: part * 100 + 99, text },
        names: { passage: id, chapter, part, narrator: null, entries },
      };
    }),
  );
  return mergeNonFictionNames(
    all.map((item) => item.passage) as unknown as StoryPassage[],
    new Map(all.map((item) => [item.passage.id, item.names as unknown as StoryNamesResult])),
  );
}

describe('mergeNamesakes', () => {
  it('keeps a first name two people have as one person each, when nothing shows whom a passage means', () => {
    const { result, seen } = book([[HALE], [DALE], [{ name: 'Bess', what: 'queen of the north' }], [{ name: 'Bess', what: 'baker in Leeds' }]]);
    expect(seen).toEqual(['Bess Hale: c1p1', 'Bess Dale: c2p1', 'Bess: c3p1', 'Bess (baker): c4p1']);
    expect(result.split.map((item) => [item.name, item.passages])).toEqual([
      ['Bess', ['c3p1']],
      ['Bess', ['c4p1']],
    ]);
    expect(result.apart).toContainEqual({ a: 2, b: 3, reason: 'no-evidence' });
    expect([result.placement.c3p1.bess, result.placement.c4p1.bess]).toEqual([2, 3]);
    expect(result.plainNames).toEqual({ 3: 'Bess' });
  });

  it('keeps someone known by one name whole, however many passages name them', () => {
    const one = [{ name: 'Osric', what: 'a ploughman' }];
    expect(book([one, [{ name: 'Osric', what: 'a serf at the fair' }], one, [HALE]]).seen).toEqual(['Osric: c1p1 c2p1 c3p1', 'Bess Hale: c4p1']);
  });

  it('joins on a longer name both have, on the surname in a description, and on descriptions that agree', () => {
    expect(book([[HALE], [DALE], [{ name: 'Bess', aliases: ['Bess Hale'] }]]).seen).toEqual(['Bess Hale: c1p1 c3p1', 'Bess Dale: c2p1']);
    expect(book([[HALE], [DALE], [{ name: 'Bess', what: 'of the Dale family' }]]).seen).toEqual(['Bess Hale: c1p1', 'Bess Dale: c2p1 c3p1']);
    const queen = { name: 'Bess', what: 'crowned queen of the northern islands' };
    expect(book([[HALE], [DALE], [queen], [{ name: 'Bess', what: 'queen who lost the islands' }]]).seen).toEqual([
      'Bess Hale: c1p1',
      'Bess Dale: c2p1',
      'Bess: c3p1 c4p1',
    ]);
  });

  it('keeps the main person of a book whole, whom most passages call by a first name another person also has', () => {
    const bess = (...whats: string[]) => whats.map((what) => [{ name: 'Bess', what }]);
    const main = [{ name: 'Bess Hale', aliases: ['Bess'], what: 'a weaver' }];
    expect(book([main, [DALE], ...bess('sails to Spain', "Edwin's sister", 'falls ill', 'reads')]).seen).toEqual([
      'Bess Hale: c1p1 c3p1 c4p1 c5p1 c6p1',
      'Bess Dale: c2p1',
    ]);
    expect(book([main, [DALE], ...bess('sails to Spain', "Hale's niece", 'falls ill', 'comes home')]).seen).toContain('Bess: c4p1');
    expect(book([[HALE], [DALE], ...bess('a maid', 'sails', 'falls ill', 'sings', 'weds', 'reads', 'rides', 'dies')]).seen).toHaveLength(3);
  });

  it('leaves a first name open in a chapter where someone else is called by it', () => {
    const main = [{ name: 'Bess Hale', aliases: ['Bess'], what: 'a weaver' }];
    const chapters: Parameters<typeof chaptersOf>[0] = [
      [main],
      [main],
      [main],
      ...['sails to Spain', 'falls ill', 'sings'].map((what) => [[{ name: 'Bess', what }]]),
      [[{ name: 'Bess Dale', aliases: ['Bess'], what: 'a nun' }], [{ name: 'Bess', what: 'prays' }]],
    ];
    const whole = chaptersOf(chapters).entities.find((entity) => entity.name === 'Bess Hale')!;
    expect(whole.passages).toEqual(['c1p1', 'c2p1', 'c3p1', 'c4p1', 'c5p1', 'c6p1']);
  });

  it('names no main person where few passages use the first name, or two people are called by it alike', () => {
    const called = (name: string) => [{ name, aliases: ['Bess'] }];
    const rest = ['sails to Spain', 'falls ill', 'sings', 'reads'].map((what) => [{ name: 'Bess', what }]);
    expect(book([called('Bess Hale'), [DALE], rest[0]]).seen).toHaveLength(3);
    expect(book([called('Bess Hale'), called('Bess Dale'), ...rest]).seen).toHaveLength(6);
  });

  it('reads one first name in several passages of a chapter as one person', () => {
    const merged = chaptersOf([[[HALE]], [[DALE]], ['sails to Spain', 'falls ill', 'sings'].map((what) => [{ name: 'Bess', what }])]);
    expect(merged.entities.map((entity) => entity.passages)).toEqual([['c1p1'], ['c2p1'], ['c3p1', 'c3p2', 'c3p3']]);
  });

  it('does not take a place someone is of for a surname', () => {
    const { seen } = book([
      [{ name: 'Warden of Leeds', what: 'who took the coast' }],
      [{ name: 'Warden Hugh Penn' }, { name: 'Warden Tom Wren' }],
      [{ name: 'Warden', what: 'ruler of Leeds who was brought gifts' }],
    ]);
    expect(seen.filter((item) => item.endsWith('c3p1'))).toHaveLength(1);
    expect(seen).toContain('Warden of Leeds: c1p1');
  });

  it('never joins two a passage lists together, or two different relatives of one person', () => {
    const { result } = book([[HALE, { name: 'Bess', what: "Hale's daughter" }]]);
    expect(result.entities).toHaveLength(2);
    expect(result.apart).toMatchObject([{ reason: 'listed-together' }]);
    const relatives = book([
      [HALE],
      [DALE],
      [{ name: 'Hugh', what: "Edwin Marsh's son" }],
      [{ name: 'Hugh', what: "Edwin Marsh's brother" }],
      [{ name: 'Hugh Penn' }],
      [{ name: 'Hugh Wren' }],
    ]);
    expect(relatives.result.apart).toContainEqual({ a: 2, b: 3, reason: 'other-relative' });
    expect(relatives.seen.slice(2, 4)).toEqual(['Hugh: c3p1', "Hugh (Edwin Marsh's brother): c4p1"]);
  });

  it('gives every entity a key of its own in a passage and distinct shown names', () => {
    const { result } = book([[HALE], [DALE], [{ name: 'Bess', what: 'queen of the north' }], [{ name: 'Bess', what: 'baker in Leeds' }]]);
    const names = result.entities.map((entity) => entity.name);
    expect(new Set(names).size).toBe(names.length);
    expect(result.entities[3].names[0].text).toBe('Bess');
  });
});

describe('names that belong to another entry', () => {
  it('does not join a part and its whole by a name one passage gave, when another lists both', () => {
    const place = (name: string, ...aliases: string[]) => ({ name, aliases, subkind: 'place' });
    expect(book([[place('Marsh Gate', 'Marsh')], [place('Marsh Gate'), place('Marsh')]]).seen).toEqual(['Marsh Gate: c1p1 c2p1', 'Marsh: c2p1']);
  });

  it('keeps a name the passage itself gives as another for the same', () => {
    const place = (name: string, ...aliases: string[]) => ({ name, aliases, subkind: 'place' });
    const { result } = book(
      [[place('Aldmoor', 'Oldwick')], [place('Aldmoor'), place('Oldwick')]],
      ['They came to Aldmoor (Oldwick) at dawn.', 'From Aldmoor, or Oldwick, they rode.'],
    );
    expect(result.entities.map((entity) => entity.names.map((name) => name.text))).toEqual([['Aldmoor', 'Oldwick']]);
  });

  it('keeps a ship and a house apart from the person of the name', () => {
    const { result } = book([
      [{ name: 'Edwin Hartley', aliases: ['Hartley'] }],
      [{ name: 'Edwin Hartley' }, { name: 'Hartley', subkind: 'place' }],
      [{ name: 'Edwin Hartley', subkind: 'work' }],
    ]);
    expect(result.entities.map((entity) => [result.subkinds[entity.id], entity.passages])).toEqual([
      ['person', ['c1p1', 'c2p1']],
      ['place', ['c2p1']],
      ['work', ['c3p1']],
    ]);
  });
});

describe('spellings and kin', () => {
  it('reads one name in two spellings, but never two first names or two short words', () => {
    expect(closeSpelling('lonsdale', 'lonsdele')).toBe(true);
    expect(closeSpelling('hale', 'dale')).toBe(false);
    expect(oneNameTwoSpellings(['john', 'lonsdale'], ['john', 'lonsdele'], true)).toBe(true);
    expect(oneNameTwoSpellings(['francis', 'hale'], ['frances', 'hale'], true)).toBe(false);
    expect(oneNameTwoSpellings(['lonsdale'], ['lonsdele'], true)).toBe(false);
    expect(book([[{ name: 'John Lonsdale' }], [{ name: 'John Lonsdele' }]]).seen).toEqual(['John Lonsdale: c1p1 c2p1']);
    expect(book([[{ name: 'John Lonsdale' }, { name: 'John Lonsdele' }]]).seen).toHaveLength(2);
  });

  it('reads a name of several words with and without its hyphens as one, unless a passage lists both', () => {
    expect(book([[{ name: 'Mary-Ann Shaw' }], [{ name: 'Mary Ann Shaw' }]]).seen).toEqual(['Mary-Ann Shaw: c1p1 c2p1']);
    expect(book([[{ name: 'Mary-Ann Shaw' }, { name: 'Mary Ann Shaw' }]]).seen).toHaveLength(2);
    expect(book([[{ name: 'Marsh atte Hale', subkind: 'place' }], [{ name: 'Marsh-atte-Hale', subkind: 'place' }]]).seen).toEqual([
      'Marsh atte Hale: c1p1 c2p1',
    ]);
  });

  it('allows a long name two letters, never the first, and a shorter one a single letter', () => {
    expect([twoLetterSpelling('winefride', 'winifrede'), twoLetterSpelling('lonsdale', 'lonsdele')]).toEqual([true, true]);
    expect([twoLetterSpelling('jossen', 'jason'), twoLetterSpelling('georgiana', 'jeorgiana')]).toEqual([false, false]);
    expect(twoLetterSpelling('winefride', "winefride's")).toBe(false);
  });

  it('reads two descriptions that share two words of content as agreeing, but no relative with a stranger', () => {
    const [one, two, three, four] = book([
      [{ name: 'Hugh Penn', what: 'a lawyer who was named in the will' }],
      [{ name: 'Edwin Hale', what: 'lawyer named by the king' }],
      [{ name: 'Tom Wren', what: "Marsh's son, a lawyer named in the will" }],
      [{ name: 'Osric Dale', what: 'a ploughman' }],
    ]).result.entities;
    const agree = (a: typeof one, b: typeof one, language = 'en') => descriptionsAgree(a, b, ENGLISH_STORY_LEXICON, nonFictionCastLexicon(language));
    expect([agree(one, two), agree(one, three), agree(one, four), agree(one, two, 'de')]).toEqual([true, false, false, false]);
  });

  it('records a relative known by a first name as apart from a titled person of that name, but not from one also called by it', () => {
    const daughter = { name: 'Bess', what: "Marsh's daughter" };
    expect(book([[{ name: 'Dame Bess', what: 'a housekeeper' }], [daughter]]).result.apart).toEqual([{ a: 0, b: 1, reason: 'no-evidence' }]);
    expect(book([[{ name: 'Dame Bess', aliases: ['Bess'] }], [daughter]]).result.apart).toEqual([]);
    expect(book([[{ name: 'Bess Marsh' }], [daughter]]).result.apart).toEqual([]);
  });

  it('reads whose relative a description says someone is, and nothing without the words of the language', () => {
    const cast = nonFictionCastLexicon('en');
    expect(kinIn("Marsh's little daughter", cast)).toEqual([{ holder: ['marsh'], relation: 'daughter' }]);
    expect(kinIn('Widow of Martin Hale', cast)).toEqual([{ holder: ['martin', 'hale'], relation: 'wife' }]);
    expect(kinIn('a friend of Martin Hale', cast)).toEqual([]);
    expect(kinIn("Marsh's little daughter", nonFictionCastLexicon('de'))).toEqual([]);
  });
});
