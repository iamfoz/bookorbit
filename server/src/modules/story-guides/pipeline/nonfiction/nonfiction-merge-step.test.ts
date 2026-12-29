import { mergeNames } from '../merge-step';
import { fakeStepContext } from '../step-context.testing';
import { ESSAY_BLOCKS, ESSAY_NAMES, essayCast } from './nonfiction-book.testing';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import {
  headWord,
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
    expect(Object.keys(merge).sort()).toEqual(['definitions', 'dropped', 'entities', 'joined', 'placement', 'salience', 'subkinds']);
    expect(merge).toMatchObject({ dropped: [], joined: [] });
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

describe('wordingKey and headWord', () => {
  it('reads two wordings as one when they differ only by case, a hyphen, an article or "X of Y" for "Y X"', () => {
    expect(wordingKey('non-conformity', cast)).toBe(wordingKey('Nonconformity', cast));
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

  it('finds the word a term is a kind of', () => {
    expect(headWord('social tyranny', cast)).toBe('tyranny');
    expect(headWord('tyranny of the majority', cast)).toBe('tyranny');
    expect(headWord('self-regarding virtues', cast)).toBe('virtue');
    expect(headWord('the law', cast)).toBeNull();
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

  it('keeps an idea only when the book does more than use the words once, and says why', () => {
    const { merge, id } = tract();
    const why = (name: string) => merge.salience[id(name)];
    expect(why('Nonconformity')).toBe('recurs');
    expect(why('drift')).toBe('defined');
    expect(why('moral police')).toBe('marked');
    expect(why('tyranny of the majority')).toBe('discussed');
    expect(why('social tyranny')).toBe('family');
    expect(why('experiments in living')).toBe('recurs');
    expect(merge.dropped).toEqual([
      { name: 'property', subkind: 'concept', passages: ['c1p1'], reason: 'not-salient' },
      { name: 'equality', subkind: 'concept', passages: ['c1p1'], reason: 'not-salient' },
      { name: 'social', subkind: 'concept', passages: ['c1p1'], reason: 'bare-adjective' },
    ]);
    const names = merge.entities.map((entity) => entity.name);
    for (const gone of merge.dropped) expect(names).not.toContain(gone.name);
    expect(merge.placement.c1p1.property).toBeUndefined();
    expect(
      Object.values(merge.placement)
        .flatMap((placed) => Object.values(placed))
        .every((entity) => entity < merge.entities.length),
    ).toBe(true);
  });

  /** Why each of the ideas is kept, or why not, in a book of these passages where the first lists them. */
  const reasons = (ideas: readonly string[], passages: readonly string[]) => {
    const { merge } = essayCast(
      { c1p1: ideas.map((name) => ({ name, subkind: 'concept' })) },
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
      commerce: 'not-salient',
    });
  });

  it('keeps a plain word only when several passages are about it, not when they use it once', () => {
    const about = 'Of commerce: commerce grows, and commerce falls.';
    expect(reasons(['commerce'], [about.replace('Of', 'On'), about])).toEqual({ commerce: 'discussed' });
    expect(reasons(['commerce'], ['Of commerce.', about, about])).toEqual({ commerce: 'recurs' });
    expect(reasons(['commerce'], ['Of commerce.', about, 'No commerce.', 'More commerce.'])).toEqual({ commerce: 'not-salient' });
    const verb = 'He will go, and she will stay.';
    expect(reasons(['will'], ['Of the will.', verb, verb])).toEqual({ will: 'not-salient' });
  });

  it('asks more passages of a plain word the longer the book is', () => {
    const about = 'Commerce grows, and commerce falls.';
    const book = (times: number) => ['Of commerce.', ...Array.from({ length: 99 }, (_, index) => (index < times ? about : 'Nothing here.'))];
    expect(reasons(['commerce'], book(4))).toEqual({ commerce: 'not-salient' });
    expect(reasons(['commerce'], book(5))).toEqual({ commerce: 'recurs' });
  });

  it('keeps an idea its own sentence leads up to or gives the meaning of, and none that only stands in one', () => {
    const lead = 'The sole end for which mankind are warranted in using force, is';
    expect(reasons(['prudence'], [`${lead} prudence.`])).toEqual({ prudence: 'announced' });
    expect(reasons(['prudence'], [`${lead} the prudence of kings.`])).toEqual({ prudence: 'not-salient' });
    expect(reasons(['prudence'], ['What he lacked was prudence.'])).toEqual({ prudence: 'not-salient' });
    expect(reasons(['prudence'], ['By prudence is meant the habit of weighing costs.'])).toEqual({ prudence: 'announced' });
    expect(reasons(['prudence'], ['The want of prudence means ruin.'])).toEqual({ prudence: 'not-salient' });
  });

  it('keeps an idea set against a kept one, once and without a chain', () => {
    const kept = 'What is called living truth is rare.';
    expect(reasons(['living truth', 'dead dogma'], [`${kept} It is held as a dead dogma, not a living truth.`])).toEqual({
      'living truth': 'marked',
      'dead dogma': 'contrasted',
    });
    expect(reasons(['living truth', 'dead dogma'], [`${kept} It is not a dead dogma but a living truth.`])['dead dogma']).toBe('contrasted');
    expect(reasons(['living truth', 'dead dogma'], [`${kept} It is a dead dogma but a living truth.`])['dead dogma']).toBe('not-salient');
    expect(reasons(['living truth', 'dead dogma'], ['It is held as a dead dogma, not a living truth.'])).toEqual({
      'living truth': 'not-salient',
      'dead dogma': 'not-salient',
    });
    expect(
      reasons(['living truth', 'dead dogma', 'idle habit'], [`${kept} It is an idle habit, not a dead dogma, not a living truth.`])['idle habit'],
    ).toBe('not-salient');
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
      ['moral police', 'marked'],
      ['tyranny of the majority', 'discussed'],
    ]);
    expect(merged.dropped.map((item) => item.name)).toEqual(['property', 'social tyranny']);
  });
});

describe('nonFictionMergeAiStep', () => {
  it('is the merge step of the story pipeline in id, slot and what it reads, and runs the non-fiction merge', async () => {
    const step = nonFictionMergeAiStep();
    const { text, names, merge } = essayCast();
    expect(step).toMatchObject({ id: 'merge', version: 3, slot: null, dependsOn: ['text', 'names'] });
    const ctx = fakeStepContext({ text: { book: text }, names: Object.fromEntries(names) });
    expect(step.units(ctx)).toEqual([{ id: 'book' }]);
    expect(step.fingerprint(ctx, { id: 'book' })).toBe(step.fingerprint(ctx, { id: 'book' }));
    expect((await step.run(ctx, { id: 'book' })) as NonFictionMergeResult).toEqual(merge);
    expect(ctx.requests).toEqual([]);
  });
});
