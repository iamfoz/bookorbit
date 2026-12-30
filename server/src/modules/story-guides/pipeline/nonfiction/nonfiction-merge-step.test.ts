import { mergeNames } from '../merge-step';
import { fakeStepContext } from '../step-context.testing';
import { ESSAY_BLOCKS, ESSAY_NAMES, essayCast } from './nonfiction-book.testing';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import {
  PASSAGE_IDEAS,
  mergeNonFictionNames,
  nonFictionMergeAiStep,
  wordBesidePhrase,
  wordingKey,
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
      'salience',
      'split',
      'subkinds',
    ]);
    expect(merge).toMatchObject({ dropped: [], joined: [], apart: [], split: [], plainNames: {} });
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

describe('nonFictionMergeAiStep', () => {
  it('is the merge step of the story pipeline in id, slot and what it reads, and runs the non-fiction merge', async () => {
    const step = nonFictionMergeAiStep();
    const { text, names, merge } = essayCast();
    expect(step).toMatchObject({ id: 'merge', version: 5, slot: null, dependsOn: ['text', 'names'] });
    const ctx = fakeStepContext({ text: { book: text }, names: Object.fromEntries(names) });
    expect(step.units(ctx)).toEqual([{ id: 'book' }]);
    expect(step.fingerprint(ctx, { id: 'book' })).toBe(step.fingerprint(ctx, { id: 'book' }));
    expect((await step.run(ctx, { id: 'book' })) as NonFictionMergeResult).toEqual(merge);
    expect(ctx.requests).toEqual([]);
  });
});
