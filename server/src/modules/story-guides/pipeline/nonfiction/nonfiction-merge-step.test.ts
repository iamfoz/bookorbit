import { STORY_GUIDE_SUBKIND_KINDS, type StoryGuideSubkind } from '@bookorbit/types';

import { entityKind, mergeNames } from '../merge-step';
import { fakeStepContext } from '../step-context.testing';
import { ESSAY_BLOCKS, ESSAY_NAMES, essayCast } from './nonfiction-book.testing';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import {
  PASSAGE_IDEAS,
  mergeNonFictionNames,
  nonFictionMergeAiStep,
  plainVessel,
  wordBesidePhrase,
  wordingKey,
  writtenAloneIn,
  type NonFictionCastMergeResult,
} from './nonfiction-merge-step';
import type { NonFictionMergeResult } from './nonfiction.types';

describe('mergeNonFictionNames', () => {
  it('is the story merge with nothing changed, plus subkinds and definitions', () => {
    const { text, names, merge } = essayCast();
    const story = mergeNames(text.passages, names);
    expect({ entities: merge.entities, placement: merge.placement }).toEqual(story);
    expect(Object.keys(merge).sort()).toEqual([
      'apart',
      'definitions',
      'dropped',
      'entities',
      'joined',
      'placement',
      'plainNames',
      'renamed',
      'salience',
      'split',
      'subkinds',
    ]);
    expect(merge).toMatchObject({ dropped: [], joined: [], renamed: [], apart: [], split: [], plainNames: {} });
  });

  it('joins a term written with and without a capital, and a surname to the full name', () => {
    const { merge, id } = essayCast({
      c1p1: [
        { name: 'Willpower', subkind: 'concept' },
        { name: 'Clara Dunmore', aliases: ['Dunmore'], subkind: 'person' },
      ],
      c2p1: [
        { name: 'habit loop', subkind: 'term' },
        { name: 'Dunmore', subkind: 'person' },
      ],
    });
    expect(merge.entities.map((entity) => entity.name)).toEqual(['Willpower', 'Clara Dunmore', 'habit loop']);
    expect(merge.entities[id('Clara Dunmore')].passages).toEqual(['c1p1', 'c2p1']);
  });

  it('gives each entity the subkind most of its entries gave', () => {
    const { merge, id } = essayCast();
    expect(merge.subkinds[id('habit loop')]).toBe('term');
    expect(merge.subkinds[id('willpower')]).toBe('concept');
    expect(merge.subkinds[id('Stoics')]).toBe('school');
    expect(merge.subkinds[id('The Quiet Engine')]).toBe('work');
    expect(Object.keys(merge.subkinds)).toHaveLength(merge.entities.length);
  });

  it('prefers a subkind filed under the kind most entries gave', () => {
    const { merge, id } = essayCast({
      c1p1: [],
      c2p1: [{ name: 'Leeds', subkind: 'person' }],
    });
    expect(merge.subkinds[id('Leeds')]).toBe('person');
    const { text, names } = essayCast();
    const mixed = new Map(names);
    const two = mixed.get('c2p1')!;
    mixed.set('c2p1', {
      ...two,
      entries: two.entries.map((entry) => (entry.name === 'habit loop' ? { ...entry, kind: 'idea' as const, subkind: 'work' as const } : entry)),
    });
    const merged = mergeNonFictionNames(text.passages, mixed);
    expect(merged.subkinds[merged.entities.find((entity) => entity.name === 'habit loop')!.id]).toBe('term');
  });

  it('keeps where the book defines an entity, in reading order and once each', () => {
    const { merge, id, text } = essayCast(
      {
        c1p1: ESSAY_NAMES.c1p1,
        c2p1: [{ name: 'habit loop', subkind: 'term', definition: 'a chain of acts done without thought' }, ...ESSAY_NAMES.c2p1.slice(0, 1)],
      },
      undefined,
      [ESSAY_BLOCKS[0], [...ESSAY_BLOCKS[1], 'A habit loop is a chain of acts done without thought.']],
    );
    expect(merge.definitions[id('habit loop')].map((span) => [span.passage, span.text])).toEqual([
      ['c1p1', 'a cue, a routine and a reward that follow one another'],
      ['c2p1', 'a chain of acts done without thought'],
    ]);
    expect(merge.definitions[id('Clara Dunmore')]).toBeUndefined();
    for (const span of Object.values(merge.definitions).flat()) {
      const passage = text.passages.find((item) => item.id === span.passage)!;
      expect(passage.text.slice(span.offset, span.offset + span.text.length)).toBe(span.text);
    }
  });

  it('reads plain story entries as entities with no subkind or definition', () => {
    const { text, names } = essayCast();
    const plain = new Map(
      [...names].map(([passage, result]) => [
        passage,
        { ...result, entries: result.entries.map(({ name, aliases, kind, what, at }) => ({ name, aliases, kind, what, at })) },
      ]),
    );
    const merged = mergeNonFictionNames(text.passages, plain);
    expect(merged.subkinds).toEqual({});
    expect(merged.definitions).toEqual({});
  });
});

const cast = nonFictionCastLexicon('en');

const TRACT: readonly (readonly string[])[] = [
  [
    'Nonconformity was rare. The liberty of the individual is prized, said Mary Shaw. Property and equality were named beside luxury. ' +
      'He read the essay Government. Man is social, and social tyranny is feared. What is called "moral police" grows. ' +
      'Drift means a slow change of course. He praised experiments in living.',
  ],
  [
    'Non-conformity grew. Individual liberty matters. The government fell, and a government rose. The tyranny of the majority is feared; ' +
      'the tyranny of the majority is real. Social feelings, social ties, social rules and social life were weighed. Experiments of living are few.',
  ],
];

function tract(): { merge: NonFictionCastMergeResult; id(name: string): number } {
  const { merge, id } = essayCast(
    {
      c1p1: [
        { name: 'Nonconformity', subkind: 'concept' },
        { name: 'liberty of the individual', subkind: 'concept' },
        { name: 'Mary Shaw', subkind: 'person' },
        { name: 'property', subkind: 'concept' },
        { name: 'equality', subkind: 'term' },
        { name: 'Government', subkind: 'work' },
        { name: 'social', subkind: 'concept' },
        { name: 'social tyranny', subkind: 'concept' },
        { name: 'moral police', subkind: 'term' },
        { name: 'drift', subkind: 'term', definition: 'a slow change of course' },
        { name: 'experiments in living', subkind: 'concept' },
      ],
      c2p1: [
        { name: 'non-conformity', subkind: 'concept' },
        { name: 'individual liberty', subkind: 'concept' },
        { name: 'government', subkind: 'concept' },
        { name: 'tyranny of the majority', subkind: 'concept' },
      ],
    },
    undefined,
    TRACT,
  );
  return { merge: merge as NonFictionCastMergeResult, id };
}

describe('wordingKey', () => {
  it('reads two wordings as one when they differ only by case, a hyphen, an article or "X of Y" for "Y X"', () => {
    expect(wordingKey('non-conformity', cast)).toBe(wordingKey('Nonconformity', cast));
    expect(wordingKey('Marsh-at-the-Hale', cast)).toBe(wordingKey('Marsh at the Hale', cast));
    expect(wordingKey('A-level', cast)).not.toBe(wordingKey('level', cast));
    expect(wordingKey('the Reformation', cast)).toBe(wordingKey('Reformation', cast));
    expect(wordingKey('liberty of the individual', cast)).toBe(wordingKey('individual liberty', cast));
  });

  it('keeps distinct terms distinct', () => {
    expect(wordingKey('philosophy of history', cast)).not.toBe(wordingKey('history of philosophy', cast));
    expect(wordingKey('social tyranny', cast)).not.toBe(wordingKey('tyranny of the majority', cast));
    expect(wordingKey('liberty of thought', cast)).not.toBe(wordingKey('liberty', cast));
    expect(wordingKey('liberty of the individual', nonFictionCastLexicon('de'))).not.toBe(
      wordingKey('individual liberty', nonFictionCastLexicon('de')),
    );
  });
});

describe('the cast of ideas', () => {
  it('joins entries whose names are one wording, the earlier name first, and records it', () => {
    const { merge, id } = tract();
    expect(merge.joined).toEqual([
      { name: 'non-conformity', into: 'Nonconformity' },
      { name: 'individual liberty', into: 'liberty of the individual' },
    ]);
    expect(merge.entities[id('Nonconformity')].names.map((name) => name.text)).toEqual(['Nonconformity', 'non-conformity']);
    expect(merge.entities[id('liberty of the individual')].passages).toEqual(['c1p1', 'c2p1']);
    expect(merge.placement.c2p1['non-conformity']).toBe(id('Nonconformity'));
    expect(merge.entities.map((entity) => entity.id)).toEqual(merge.entities.map((_, index) => index));
  });

  it('joins no two entries of different kinds on their wording', () => {
    const { merge } = essayCast(
      {
        c1p1: [{ name: 'Society of Reform', subkind: 'organisation' }],
        c2p1: [{ name: 'reform society', subkind: 'concept' }],
      },
      undefined,
      [['The Society of Reform met in Leeds.'], ['A reform society is a club, and a reform society needs members.']],
    );
    expect(wordingKey('Society of Reform', cast)).toBe(wordingKey('reform society', cast));
    expect((merge as NonFictionCastMergeResult).joined).toEqual([]);
    expect(merge.entities.map((entity) => entity.name)).toEqual(['Society of Reform', 'reform society']);
  });

  it('joins no two people on their wording', () => {
    const { merge } = essayCast(
      {
        c1p1: [{ name: 'Mary-Ann Shaw', subkind: 'person' }],
        c2p1: [{ name: 'Maryann Shaw', subkind: 'person' }],
      },
      undefined,
      [['Mary-Ann Shaw spoke first.'], ['Maryann Shaw answered her.']],
    );
    expect(wordingKey('Mary-Ann Shaw', cast)).toBe(wordingKey('Maryann Shaw', cast));
    expect((merge as NonFictionCastMergeResult).joined).toEqual([]);
    expect(merge.entities.map((entity) => entity.name)).toEqual(['Mary-Ann Shaw', 'Maryann Shaw']);
  });

  it('keeps a work apart from an idea of its name', () => {
    const { merge } = tract();
    const named = merge.entities.filter((entity) => entity.name.toLowerCase() === 'government');
    expect(named.map((entity) => [entity.name, merge.subkinds[entity.id], entity.passages])).toEqual([
      ['Government', 'work', ['c1p1']],
      ['government', 'concept', ['c2p1']],
    ]);
  });

  it('keeps an idea a passage lists, says why, and drops a bare adjective', () => {
    const { merge, id } = tract();
    const why = (name: string) => merge.salience[id(name)];
    expect(why('Nonconformity')).toBe('recurs');
    expect(why('drift')).toBe('defined');
    expect(why('moral police')).toBe('marked');
    expect(why('tyranny of the majority')).toBe('discussed');
    expect(why('social tyranny')).toBe('proposed');
    expect(why('property')).toBe('proposed');
    expect(why('experiments in living')).toBe('recurs');
    expect(merge.dropped).toEqual([{ name: 'social', subkind: 'concept', passages: ['c1p1'], reason: 'bare-adjective' }]);
    expect(merge.entities.map((entity) => entity.name)).not.toContain('social');
    expect(merge.placement.c1p1.social).toBeUndefined();
    expect(
      Object.values(merge.placement)
        .flatMap((placed) => Object.values(placed))
        .every((entity) => entity < merge.entities.length),
    ).toBe(true);
  });

  /** Why each of the ideas is kept, or why not, in a book of these passages where the first lists them. */
  const reasons = (ideas: readonly (string | { name: string; what?: string; definition?: string })[], passages: readonly string[]) => {
    const { merge } = essayCast(
      { c1p1: ideas.map((idea) => ({ ...(typeof idea === 'string' ? { name: idea } : idea), subkind: 'concept' })) },
      undefined,
      passages.map((passage) => [passage]),
    );
    const { entities, salience, dropped } = merge as NonFictionCastMergeResult;
    const kept = entities.map((entity) => [entity.name, salience[entity.id]]);
    return Object.fromEntries([...kept, ...dropped.map((item) => [item.name, item.reason])]);
  };

  it('counts a hyphenated word like a term of several words, with or without its hyphen', () => {
    expect(reasons(['half-truths', 'commerce'], ['Of half-truths and commerce.', 'Half truths again, and commerce.'])).toEqual({
      'half-truths': 'recurs',
      commerce: 'proposed',
    });
  });

  it('drops a plain word many passages write in passing, and keeps one the book is about or that is its own', () => {
    const about = 'Of commerce: commerce grows, and commerce falls.';
    expect(reasons(['commerce'], [about, about])).toEqual({ commerce: 'discussed' });
    expect(reasons(['commerce'], ['Of commerce.', about, about])).toEqual({ commerce: 'recurs' });
    expect(reasons(['commerce'], ['Of commerce.', 'No commerce.', 'More commerce.', 'Less commerce.'])).toEqual({ commerce: 'common-word' });
    expect(reasons(['glebeland'], ['The glebeland was his.', 'Nothing here.', 'Nothing there.'])).toEqual({ glebeland: 'proposed' });
  });

  it('asks more passages of a plain word the longer the book is', () => {
    const about = 'Commerce grows, and commerce falls.';
    const book = (times: number, word = about) => [
      'Of commerce.',
      ...Array.from({ length: 99 }, (_, index) => (index < times ? word : 'Nothing here.')),
    ];
    expect(reasons(['commerce'], book(4))).toEqual({ commerce: 'proposed' });
    expect(reasons(['commerce'], book(5))).toEqual({ commerce: 'recurs' });
    expect(reasons(['commerce'], book(8, 'Some commerce.'))).toEqual({ commerce: 'proposed' });
    expect(reasons(['commerce'], book(9, 'Some commerce.'))).toEqual({ commerce: 'common-word' });
  });

  it('drops a name of one letter, whatever marks it', () => {
    expect(reasons(['K', 'day work'], ["Fells were marked 'K' and 'K' again. Day work was owed."])).toEqual({
      K: 'one-letter',
      'day work': 'proposed',
    });
  });

  it('marks a term in straight single quotes opened after a space, and not one after an apostrophe', () => {
    expect(reasons(['day work'], ["He owed what they called, he says, a 'day work' each week."])).toEqual({ 'day work': 'marked' });
    expect(reasons(['day work'], ["The tenants' day work was long."])).toEqual({ 'day work': 'proposed' });
  });

  it('drops the members of a long list, unless the book defines or uses them elsewhere', () => {
    const months = ['Frostmonth', 'Mudmonth', 'Springmonth', 'Grassmonth', 'Joymonth', 'Ploughmonth', 'Haymonth', 'Reapmonth'];
    const list = `He named the months ${months.join(', ')}.`;
    expect(new Set(Object.values(reasons(months, [list])))).toEqual(new Set(['list-member']));
    expect(new Set(Object.values(reasons(months.slice(1), [list])))).toEqual(new Set(['marked']));
    expect(reasons(months, [`${list} In Haymonth they mowed.`])).toMatchObject({ Haymonth: 'marked', Mudmonth: 'list-member' });
    const defined = [{ name: 'Frostmonth', definition: 'the month of the long nights' }, ...months.slice(1)];
    expect(reasons(defined, [`${list} Frostmonth means the month of the long nights.`])).toMatchObject({ Frostmonth: 'defined' });
  });

  it('drops a thing described as one of a sort a book only lists, and keeps what is only near one', () => {
    const text = ['He paid a grey groat, rode Bramble and kept a tally board.'];
    expect(
      reasons(
        [
          { name: 'grey groat', what: 'Coin of Leeds' },
          { name: 'Bramble', what: "Name of a farmer's horse" },
          { name: 'tally board', what: 'Board on which coins were counted' },
        ],
        text,
      ),
    ).toEqual({ 'grey groat': 'named-thing', Bramble: 'named-thing', 'tally board': 'proposed' });
  });

  it('drops what nothing speaks for from a passage that lists far more ideas than asked for', () => {
    const ideas = Array.from({ length: PASSAGE_IDEAS + 1 }, (_, index) => `craft ${'abcdefghijklmnopqrst'[index]}rule`);
    const text = (count: number) =>
      ideas
        .slice(0, count)
        .map((idea) => `Of ${idea} he wrote.`)
        .join(' ');
    expect(new Set(Object.values(reasons(ideas.slice(1), [text(ideas.length)])))).toEqual(new Set(['proposed']));
    const over = reasons(ideas, [`${text(ideas.length)} The "${ideas[0]}" was old.`]);
    expect(over[ideas[0]]).toBe('marked');
    expect(ideas.filter((idea) => over[idea] === 'over-quota')).toEqual([ideas.at(-1)]);
  });

  it('keeps an entry whose definition was refused', () => {
    expect(reasons([{ name: 'day work', definition: 'a duty of labour' }], ['Day work was owed.'])).toEqual({ 'day work': 'proposed' });
  });

  it('keeps an idea of one word apart from a phrase that has it, though a passage gave the word as its other name', () => {
    expect(wordBesidePhrase('Individual liberty', 'the liberty', cast)).toBe('part');
    expect(wordBesidePhrase('individual liberty', 'freedom', cast)).toBe('other');
    expect(wordBesidePhrase('individual liberty', 'liberty of action', cast)).toBeNull();
    const phrase = { name: 'individual liberty', aliases: ['liberty'], subkind: 'concept' };
    const blocks = [
      ['Liberty lasts. Liberty wins, and liberty is won.'],
      ['Individual liberty lasts. Individual liberty wins. Such liberty is dear.'],
    ];
    const listed = (first: typeof phrase | { name: string; subkind: string }) =>
      essayCast({ c1p1: [first], c2p1: [phrase] }, undefined, blocks).merge;
    expect(listed({ name: 'liberty', subkind: 'concept' }).entities.map((entity) => entity.names.map((name) => name.text))).toEqual([
      ['liberty'],
      ['individual liberty'],
    ]);
    const alone = essayCast({ c2p1: [phrase] }, undefined, blocks).merge;
    expect(alone.entities.map((entity) => entity.names.map((name) => name.text))).toEqual([['individual liberty', 'liberty']]);
  });

  it('keeps every person, body, place and work, however rarely named', () => {
    const { merge, id } = tract();
    expect(merge.entities[id('Mary Shaw')].passages).toEqual(['c1p1']);
    expect(merge.salience[id('Mary Shaw')]).toBeUndefined();
    expect(merge.salience[id('Government')]).toBeUndefined();
  });

  it('gates by what needs no words in a language without them', () => {
    const { text, names } = essayCast(
      {
        c1p1: [
          { name: 'property', subkind: 'concept' },
          { name: 'moral police', subkind: 'term' },
          { name: 'social tyranny', subkind: 'concept' },
        ],
        c2p1: [{ name: 'tyranny of the majority', subkind: 'concept' }],
      },
      undefined,
      TRACT,
    );
    const merged = mergeNonFictionNames(text.passages, names, undefined, 'de');
    expect(merged.entities.map((entity) => [entity.name, merged.salience[entity.id]])).toEqual([
      ['property', 'proposed'],
      ['moral police', 'marked'],
      ['social tyranny', 'proposed'],
      ['tyranny of the majority', 'discussed'],
    ]);
    expect(merged.dropped).toEqual([]);
  });
});

describe('substances and apparatus', () => {
  type Listed = { name: string; aliases?: string[]; subkind: string; what?: string; definition?: string };
  /** The merge of a book of these passages, each with its own list. */
  const book = (passages: readonly (readonly [text: string, entries: Listed[]])[], language = 'en') => {
    const { text, names } = essayCast(
      Object.fromEntries(passages.map(([, entries], index) => [`c${index + 1}p1`, entries])),
      undefined,
      passages.map(([body]) => [body]),
    );
    return mergeNonFictionNames(text.passages, names, undefined, language);
  };
  const shown = (merge: NonFictionCastMergeResult) =>
    merge.entities.map((entity) => [entity.name, merge.subkinds[entity.id], entityKind(entity), entity.passages.length]);
  const madder = (subkind: string): readonly [string, Listed[]] => ['Madder is dear, and madder is red.', [{ name: 'madder', subkind }]];

  it('joins one wording across the four subkinds under the one most passages gave, a tie going to the finer, with its kind', () => {
    expect(shown(book([madder('concept'), madder('term'), madder('substance'), madder('substance')]))).toEqual([
      ['madder', 'substance', 'object', 4],
    ]);
    expect(shown(book([madder('concept'), madder('substance')]))).toEqual([['madder', 'substance', 'object', 2]]);
    expect(shown(book([madder('concept'), madder('concept'), madder('apparatus')]))).toEqual([['madder', 'concept', 'idea', 3]]);
    // A marked "term" makes "idea" the kind of most passages, though the subkind of most is an object.
    const marked: readonly [string, Listed[]] = ['What is called madder is red.', [{ name: 'madder', subkind: 'term' }]];
    expect(shown(book([madder('concept'), madder('apparatus'), madder('apparatus'), marked, madder('concept')]))).toEqual([
      ['madder', 'apparatus', 'object', 5],
    ]);
    const wordings = book([
      ['The dye-vat steams.', [{ name: 'dye-vat', subkind: 'apparatus' }]],
      ['A dye vat cools.', [{ name: 'dye vat', subkind: 'concept' }]],
    ]);
    expect(shown(wordings)).toEqual([['dye-vat', 'apparatus', 'object', 2]]);
    expect(wordings.joined).toEqual([{ name: 'dye vat', into: 'dye-vat' }]);
  });

  it('files every entity under the kind of its subkind, whatever mix of subkinds the passages gave', () => {
    const given = ['substance', 'event', 'work', 'concept', 'law', 'place'];
    const mixes = given.flatMap((a) => given.flatMap((b) => given.flatMap((c) => given.map((d) => [a, b, c, d]))));
    const mill = (subkind: string): readonly [string, Listed[]] => ['The Old Mill stands. We saw the Old Mill.', [{ name: 'Old Mill', subkind }]];
    for (const mix of mixes) {
      for (const [, subkind, kind] of shown(book(mix.map(mill)))) {
        expect([mix, kind]).toEqual([mix, STORY_GUIDE_SUBKIND_KINDS[subkind as StoryGuideSubkind]]);
      }
    }
  });

  it('joins no two substances whose names differ by a letter', () => {
    const merge = book([
      ['The nitrite of tin dries.', [{ name: 'nitrite of tin', subkind: 'substance' }]],
      ['The nitrate of tin burns.', [{ name: 'nitrate of tin', subkind: 'substance' }]],
    ]);
    expect(merge.entities).toHaveLength(2);
  });

  it('never joins a substance with a person, place or body of its name, and still joins the ideas of that name', () => {
    for (const subkind of ['person', 'place', 'organisation']) {
      const merge = book([
        ['Then Woad spoke, and Woad left.', [{ name: 'Woad', subkind }]],
        ['A pot of woad stinks, for woad rots.', [{ name: 'woad', subkind: 'substance' }]],
        ['Of woad they said that woad fades.', [{ name: 'woad', subkind: 'concept' }]],
      ]);
      expect(shown(merge).map(([name, found, , count]) => [name, found, count])).toEqual([
        ['Woad', subkind, 1],
        ['woad', 'substance', 2],
      ]);
    }
  });

  it('joins a work with an idea or apparatus of its name only where nothing marks it as a title', () => {
    const loom = (text: string, what = 'Used to weave cloth') =>
      shown(
        book([
          [text, [{ name: 'draw loom', subkind: 'work', what }]],
          ['The draw loom stands, and a draw loom creaks.', [{ name: 'draw loom', subkind: 'apparatus' }]],
        ]),
      );
    expect(loom('He bought a draw loom there.')).toEqual([['draw loom', 'apparatus', 'object', 2]]);
    for (const text of ['He read the Draw Loom there.', 'He read "draw loom" there.', 'He read draw loom, by Mary Shaw, there.'])
      expect(loom(text), text).toHaveLength(2);
    for (const what of ['Essay on weaving', "Shaw's account of weaving", 'Verses by Shaw'])
      expect(loom('He had a draw loom there.', what), what).toHaveLength(2);
    // Only ever at the start of a sentence, a capital tells nothing.
    const start = book([
      ['Weaving tires.', [{ name: 'Weaving', subkind: 'work' }]],
      ['Weaving pays.', [{ name: 'Weaving', subkind: 'concept' }]],
    ]);
    expect(start.entities).toHaveLength(2);
    const german = book(
      [
        ['He bought a draw loom there.', [{ name: 'draw loom', subkind: 'work' }]],
        ['The draw loom stands.', [{ name: 'draw loom', subkind: 'concept' }]],
      ],
      'de',
    );
    expect(german.entities).toHaveLength(2);
  });

  it('asks the same evidence of them as of ideas, and counts them apart from ideas', () => {
    const rare = book([
      ['Some thatch lay there.', [{ name: 'thatch', subkind: 'substance' }]],
      ...Array.from({ length: 4 }, (): readonly [string, Listed[]] => ['They sold thatch.', []]),
    ]);
    expect(rare.dropped).toEqual([{ name: 'thatch', subkind: 'substance', passages: ['c1p1'], reason: 'common-word' }]);
    const many = (subkinds: readonly string[], count: number) => {
      const names = Array.from({ length: count }, (_, index) => `craft ${String.fromCharCode(97 + index)}rule`);
      const listed = names.map((name, index) => ({ name, subkind: subkinds[index % subkinds.length] }));
      return book([[names.map((name) => `Of ${name} he wrote.`).join(' '), listed]]);
    };
    expect(many(['concept', 'substance'], PASSAGE_IDEAS * 2).dropped).toEqual([]);
    const over = many(['substance', 'apparatus'], PASSAGE_IDEAS + 2);
    expect(over.entities).toHaveLength(PASSAGE_IDEAS);
    expect(over.dropped.map((item) => item.reason)).toEqual(['over-quota', 'over-quota']);
  });

  /** Why a thing one passage lists, and names twice, is left out, or null. */
  const leftOut = (name: string, more: Partial<Listed> = {}, text = `The ${name} is full. The ${name} is old.`, language = 'en') =>
    book([[text, [{ name, subkind: 'apparatus', what: 'Holds the brine', ...more }]]], language).dropped[0]?.reason ?? null;

  it('drops a plain vessel or fitting, alone or with what it is made of, however often a passage writes it', () => {
    for (const name of ['jug', 'pails', 'wooden box', 'copper pan', 'card-board box', 'earthen-ware jug', 'shelves'])
      expect(leftOut(name), name).toBe('plain-vessel');
    expect(leftOut('jug', {}, 'The jug is full. '.repeat(40))).toBe('plain-vessel');
    expect(leftOut('jug', { subkind: 'substance' })).toBe('plain-vessel');
  });

  it('keeps a vessel with a word of its own, a bare material, and a word that is as often something to explain', () => {
    for (const name of ['Marsh jug', 'brine pan', 'bell-jug', 'copper', 'glass', 'cylinder', 'copper plate', 'cup', 'large jug'])
      expect(leftOut(name), name).toBeNull();
  });

  it('keeps a plain vessel the book defines or marks as a term, or that a passage calls an idea or by another name of its own', () => {
    expect(leftOut('basket', { definition: 'a measure of forty herrings' }, 'A basket is a measure of forty herrings.')).toBeNull();
    expect(leftOut('basket', {}, 'It is what is called a basket. The basket is full.')).toBeNull();
    expect(leftOut('basket', { subkind: 'concept' })).toBeNull();
    const called = (alias: string) => leftOut('jug', { aliases: [alias] }, `The jug is full, and the ${alias} is old.`);
    expect(called('Marsh jug')).toBeNull();
    expect(called('large glass jug')).toBe('plain-vessel');
  });

  it('keeps a plain vessel a quarter of the passages list, three at least: the book is about it', () => {
    const pots = (listed: number, count: number) =>
      book([
        ...Array.from({ length: listed }, (): readonly [string, Listed[]] => ['The pot is old.', [{ name: 'pot', subkind: 'apparatus' }]]),
        ...Array.from({ length: count - listed }, (): readonly [string, Listed[]] => ['The pot is old.', []]),
      ]).dropped.map((item) => item.reason);
    expect(pots(3, 12)).toEqual([]);
    expect(pots(3, 13)).toEqual(['plain-vessel']);
    expect(pots(2, 4)).toEqual(['plain-vessel']);
  });

  it('takes the name of a dropped plain vessel off the entries that also go by it', () => {
    const one = (name: string): Listed => ({ name, aliases: ['jug'], subkind: 'apparatus' });
    const { entities, dropped } = book([
      ['The Marsh ware is old. One jug leaks.', [one('Marsh ware')]],
      ['The Fen urn is old. One jug leaks.', [one('Fen urn')]],
      ['The jug is full.', [{ name: 'jug', subkind: 'apparatus' }]],
    ]);
    expect(dropped.map((item) => [item.name, item.reason])).toEqual([['jug', 'plain-vessel']]);
    expect(entities.map((entity) => entity.names.map((name) => name.text))).toEqual([['Marsh ware'], ['Fen urn']]);
  });

  it('drops no vessel from a book in another language, whose words it does not know', () => {
    expect(leftOut('jug', {}, undefined, 'de')).toBeNull();
    expect(plainVessel('jug', nonFictionCastLexicon('de'))).toBe(false);
  });

  it('gives the place of a plain vessel in a crowded passage to a word less used', () => {
    const rare = Array.from({ length: PASSAGE_IDEAS }, (_, index) => `${'abcdefghijkl'[index]}orrel salt`);
    const merge = book([
      [
        ['jug', 'jug', ...rare].map((name) => `The ${name} is old.`).join(' '),
        ['jug', ...rare].map((name): Listed => ({ name, subkind: name === 'jug' ? 'apparatus' : 'substance' })),
      ],
    ]);
    expect(merge.dropped.map((item) => [item.name, item.reason])).toEqual([['jug', 'plain-vessel']]);
    expect(merge.entities.map((entity) => entity.name)).toEqual(rare);
  });

  it('counts a name outside the longer names that have it', () => {
    const passages = essayCast({}, undefined, [['Slate and slate-dust. Slate!'], ['Grey slate, slate.']]).text.passages;
    expect(writtenAloneIn(passages, ['slate', 'slate-dust', 'grey slate'])('slate')).toBe(3);
    expect(writtenAloneIn(passages, ['slate'])('slate')).toBe(5);
  });

  it('drops a vessel with a name of its own as a ship, and keeps one that is a pot', () => {
    const vessel = (name: string, subkind = 'concept') => {
      const { entities, dropped } = book([[`Then ${name} was filled.`, [{ name, subkind, what: 'Vessel of the brewers' }]]]);
      return entities.length > 0 ? 'kept' : dropped[0].reason;
    };
    expect(vessel('Grey Goose')).toBe('named-thing');
    expect(vessel('mash tun')).toBe('kept');
    expect(vessel('Marsh jar')).toBe('kept');
    expect(vessel('Marsh Jar', 'apparatus')).toBe('kept');
  });

  const slate = (short: number, long = 1, listed = 2): NonFictionCastMergeResult =>
    book([
      [
        `${'The slate-dust settles. '.repeat(long)}Then slate is cut.`,
        [{ name: 'slate-dust', aliases: ['slate'], subkind: 'substance', what: 'Dust of the quarry' }],
      ],
      ...Array.from({ length: listed }, (): readonly [string, Listed[]] => ['Here slate splits.', [{ name: 'slate', subkind: 'substance' }]]),
      ['The slate shines. '.repeat(short - listed - 1), []],
    ]);

  it('names an entry by the plain part of its first name when passages list it so and the book mostly writes that', () => {
    const merge = slate(6, 2);
    expect(shown(merge)).toEqual([['slate', 'substance', 'object', 3]]);
    expect(merge.renamed).toEqual([{ from: 'slate-dust', to: 'slate' }]);
    expect(merge.entities[0].names.map((name) => [name.text, name.at.passage])).toEqual([
      ['slate-dust', 'c1p1'],
      ['slate', 'c1p1'],
    ]);
    expect(merge.placement.c1p1['slate-dust']).toBe(0);
    expect(slate(5, 2).entities[0].name).toBe('slate-dust');
  });

  it('keeps the first name where no passage lists the part, which may be a wider thing, and for people, places and works', () => {
    expect(slate(9, 1, 0).entities[0].name).toBe('slate-dust');
    const proper = (subkind: string) =>
      book([
        ['Then Marsh-Hale was seen, and Marsh too.', [{ name: 'Marsh-Hale', aliases: ['Marsh'], subkind }]],
        ...Array.from({ length: 3 }, (): readonly [string, Listed[]] => ['Then Marsh was seen. Then Marsh was gone.', [{ name: 'Marsh', subkind }]]),
      ]);
    for (const subkind of ['person', 'place', 'organisation', 'work']) {
      expect(proper(subkind).renamed, subkind).toEqual([]);
      expect(proper(subkind).entities[0].name, subkind).toBe('Marsh-Hale');
    }
  });

  it('joins an entry with the one its own description says it is also called', () => {
    const two = (what: string, other = 'substance') =>
      book([
        ['The dyer dried the litmoss. The litmoss is old.', [{ name: 'litmoss', subkind: 'substance', what }]],
        ['He ground the orchil. The orchil is dear.', [{ name: 'orchil', subkind: other }]],
      ]);
    expect(two('Lichen dye, also called orchil').joined).toEqual([{ name: 'orchil', into: 'litmoss' }]);
    expect(two('Another name for the orchil, a dye').entities[0].passages).toEqual(['c1p1', 'c2p1']);
    for (const what of ['Lichen dye like orchil', 'Not orchil', 'Also called orchil water', 'Also used for orchil'])
      expect(two(what).entities, what).toHaveLength(2);
    expect(two('Lichen dye, also called orchil', 'place').entities).toHaveLength(2);
  });
});

describe('nonFictionMergeAiStep', () => {
  it('is the merge step of the story pipeline in id, slot and what it reads, and runs the non-fiction merge', async () => {
    const step = nonFictionMergeAiStep();
    const { text, names, merge } = essayCast();
    expect(step).toMatchObject({ id: 'merge', version: 7, slot: null, dependsOn: ['text', 'names'] });
    const ctx = fakeStepContext({ text: { book: text }, names: Object.fromEntries(names) });
    expect(step.units(ctx)).toEqual([{ id: 'book' }]);
    expect(step.fingerprint(ctx, { id: 'book' })).toBe(step.fingerprint(ctx, { id: 'book' }));
    expect((await step.run(ctx, { id: 'book' })) as NonFictionMergeResult).toEqual(merge);
    expect(ctx.requests).toEqual([]);
  });
});
