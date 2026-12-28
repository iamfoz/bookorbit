import type { BookFileTextRow } from '../../../db/schema';
import { storyLexicon } from './story-lexicon';
import { labReplay } from './lab-replay.testing';
import { entityKind, mergeAiStep, mergeNames } from './merge-step';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from './step-context.testing';

function merge(passages: string[][], entries: Record<string, readonly SyntheticEntry[]>) {
  const text = syntheticText(passages);
  return mergeNames(text.passages, syntheticNames(text, entries));
}

const names = (entity: { names: { key: string }[] }) => entity.names.map((name) => name.key);

describe('mergeNames', () => {
  it('joins entries that share a name, in reading order', () => {
    const result = merge([['Sherlock Holmes came. Holmes sat.', 'Holmes left.', 'Sherlock Holmes ran.']], {
      c1p1: [['Sherlock Holmes', ['Holmes']]],
      c1p2: [['Holmes']],
      c1p3: [['Sherlock Holmes']],
    });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({ id: 0, name: 'Sherlock Holmes', first: 'c1p1', passages: ['c1p1', 'c1p2', 'c1p3'] });
    expect(names(result.entities[0])).toEqual(['sherlock holmes', 'holmes']);
    expect(result.placement).toEqual({ c1p1: { 'sherlock holmes': 0, holmes: 0 }, c1p2: { holmes: 0 }, c1p3: { 'sherlock holmes': 0 } });
  });

  it('joins an entry whose alias is an entity name', () => {
    const result = merge([['Holmes sat.', 'Mr. Sherlock Holmes rose.']], {
      c1p1: [['Holmes']],
      c1p2: [['Mr. Sherlock Holmes', ['Holmes']]],
    });
    expect(result.entities).toHaveLength(1);
    expect(names(result.entities[0])).toEqual(['holmes', 'mr sherlock holmes']);
  });

  it('never joins two entries that only share an alias', () => {
    const result = merge([['Harry Potter and Potter.', 'Lily Potter and Potter.']], {
      c1p1: [['Harry Potter', ['Potter']]],
      c1p2: [['Lily Potter', ['Potter']]],
    });
    expect(result.entities.map((entity) => entity.name)).toEqual(['Harry Potter', 'Lily Potter']);
  });

  it('joins "House X" and "X" (or "Xs") when both are groups', () => {
    const forward = merge([['The Starks rode.', 'House Stark held.']], {
      c1p1: [['Starks', [], 'group']],
      c1p2: [['House Stark', [], 'group']],
    });
    expect(forward.entities).toHaveLength(1);
    expect(names(forward.entities[0])).toEqual(['starks', 'house stark']);

    const backward = merge([['House Lannister paid.', 'Lannister gold.']], {
      c1p1: [['House Lannister', [], 'group']],
      c1p2: [['Lannister', [], 'group']],
    });
    expect(backward.entities).toHaveLength(1);
  });

  it('keeps "House X" apart from a person called X', () => {
    const result = merge([['Stark nodded.', 'House Stark held.']], {
      c1p1: [['Stark', [], 'character']],
      c1p2: [['House Stark', [], 'group']],
    });
    expect(result.entities.map((entity) => entity.name)).toEqual(['Stark', 'House Stark']);
  });

  it('never joins a full name to a person whose name conflicts, nor takes that name as an alias', () => {
    const result = merge([['Harry Potter waved.', 'James Potter, not Harry Potter, came.']], {
      c1p1: [['Harry Potter']],
      c1p2: [['James Potter', ['Harry Potter']]],
    });
    expect(result.entities.map((entity) => entity.name)).toEqual(['Harry Potter', 'James Potter']);
    expect(names(result.entities[1])).toEqual(['james potter']);
  });

  it('gives a bare first name to the one its entry names, else to the namesake seen last in the chapter', () => {
    const result = merge([['John Ferrier and John Rance met.', 'John Ferrier spoke.', 'John laughed.', 'John Rance, or John, left.']], {
      c1p1: [['John Ferrier'], ['John Rance']],
      c1p2: [['John Ferrier']],
      c1p3: [['John']],
      c1p4: [['John', ['John Rance']]],
    });
    expect(result.entities.map((entity) => entity.name)).toEqual(['John Ferrier', 'John Rance']);
    expect(result.placement.c1p3).toEqual({ john: 0 });
    expect(result.placement.c1p4).toEqual({ john: 1, 'john rance': 1 });
  });

  it('gives a full-named person no alias that marks another generation, as the recorded run did for Drebber', () => {
    const result = merge(
      [
        ['Enoch J. Drebber lay dead. Drebber was of Cleveland.'],
        ['This here is the son of Elder Drebber, said Drebber. Shall I tell Brother Drebber?', 'Smith Senior sat by Smith.'],
      ],
      {
        c1p1: [['Enoch J. Drebber', ['Drebber']]],
        c2p1: [['Drebber', ['Elder Drebber', 'Brother Drebber']]],
        c2p2: [['Smith', ['Smith Senior']]],
      },
    );
    expect(result.entities.map((entity) => entity.name)).toEqual(['Enoch J. Drebber', 'Smith']);
    expect(names(result.entities[0])).toEqual(['enoch j drebber', 'drebber', 'brother drebber']);
    expect(names(result.entities[1])).toEqual(['smith', 'smith senior']);
    expect(result.placement.c2p1).toEqual({ drebber: 0, 'elder drebber': 0, 'brother drebber': 0 });
  });

  it('keeps a name that marks a generation when the entry names the person in full', () => {
    const result = merge([['William Pitt, whom men called Pitt the Elder, spoke.', 'Kevin Price, now Elder Price, preached.']], {
      c1p1: [['William Pitt', ['Pitt the Elder']]],
      c1p2: [['Kevin Price', ['Elder Price']]],
    });
    expect(names(result.entities[0])).toEqual(['william pitt', 'pitt the elder']);
    expect(names(result.entities[1])).toEqual(['kevin price', 'elder price']);
  });

  describe('a bare surname the passage shows to be the elder namesake', () => {
    const chapters = [
      ['Enoch Drebber lay dead. Drebber had a secretary, Joseph Stangerson. Stangerson had fled.'],
      ['Elder Stangerson drove the waggon. The land went to Kemball and Drebber, who were the principal Elders.'],
      ['We must provide for our children. Stangerson has a son, and Drebber has a son.'],
      ['Young Drebber smirked. Drebber rose to go.'],
    ];
    const son: Record<string, readonly SyntheticEntry[]> = {
      c1p1: [
        ['Enoch Drebber', ['Drebber'], 'character', 'dead man'],
        ['Joseph Stangerson', ['Stangerson'], 'character', 'his secretary'],
      ],
    };

    it('goes to the person named as the elder, and without one tells nothing of the full-named son', () => {
      const result = merge(chapters, {
        ...son,
        c2p1: [
          ['Elder Stangerson', [], 'character', 'Mormon elder'],
          ['Drebber', [], 'character', 'one of the principal Elders'],
        ],
        c3p1: [
          ['Stangerson', [], 'character', 'Elder with a son'],
          ['Drebber', [], 'character', 'Elder with a son'],
        ],
        c4p1: [['Drebber', [], 'character', 'young suitor']],
      });
      expect(result.entities.map((entity) => entity.name)).toEqual(['Enoch Drebber', 'Joseph Stangerson', 'Elder Stangerson']);
      expect(result.entities[0].what).toEqual([
        { passage: 'c1p1', text: 'dead man' },
        { passage: 'c4p1', text: 'young suitor' },
      ]);
      expect(result.entities[0].passages).toEqual(['c1p1', 'c4p1']);
      expect(result.entities[1].passages).toEqual(['c1p1']);
      expect(result.entities[2].what.map((item) => item.text)).toEqual(['Mormon elder', 'Elder with a son']);
      expect(names(result.entities[2])).toEqual(['elder stangerson', 'stangerson']);
      // The name is still placed, so a tie that uses it finds an entity.
      expect(result.placement.c2p1.drebber).toBe(0);
      expect(result.placement.c3p1).toEqual({ stangerson: 2, drebber: 0 });
    });

    it('needs the text to show it: a description alone moves nothing', () => {
      const result = merge([chapters[0], ['Drebber rode out at dawn. Stangerson followed.']], {
        ...son,
        c2p1: [
          ['Drebber', [], 'character', 'Elder with a son'],
          ['Stangerson', [], 'character', 'the elder of the two'],
        ],
      });
      expect(result.entities[0].passages).toEqual(['c1p1', 'c2p1']);
      expect(result.entities[1].passages).toEqual(['c1p1', 'c2p1']);
    });

    it('needs the description to say it: a son the text speaks of beside his father stays himself', () => {
      const result = merge([chapters[0], ['Drebber has a son.', 'Drebber was the son of an Elder.']], {
        ...son,
        c2p1: [['Drebber', [], 'character', 'father of a boy']],
        c2p2: [['Drebber', [], 'character', 'son of an Elder']],
      });
      expect(result.entities[0].passages).toEqual(['c1p1', 'c2p1', 'c2p2']);
    });

    it('leaves a first name, an elder child or sibling, and a description of the younger one with the person', () => {
      const told = (passage: string, name: string, what: string) => {
        const result = merge([['Elinor Dashwood sat. Dashwood rose.'], [passage]], {
          c1p1: [['Elinor Dashwood', ['Elinor', 'Dashwood'], 'character', 'a guest']],
          c2p1: [[name, [], 'character', what]],
        });
        expect(result.entities).toHaveLength(1);
        return result.entities[0].what.map((item) => item.text);
      };
      expect(told('Elinor, the eldest daughter, advised her mother.', 'Elinor', 'Elder of the family')).toEqual(['a guest', 'Elder of the family']);
      expect(told('Dashwood, the elder son, was careless.', 'Dashwood', 'Elder son of the house')).toEqual(['a guest', 'Elder son of the house']);
      expect(told('Dashwood provided for the child.', 'Dashwood', 'Elder brother of the girls')).toEqual(['a guest', 'Elder brother of the girls']);
      expect(told('Dashwood provided for the child.', 'Dashwood', 'Elder of the two brothers')).toEqual(['a guest', 'Elder of the two brothers']);
      expect(told('Dashwood provided for the child.', 'Dashwood', 'Elder with a child')).toEqual(['a guest']);
    });

    it("keeps an Elder's son and a younger man from the person named as the elder", () => {
      const result = merge([chapters[0], [chapters[1][0]], ["Stangerson, the Elder's son, smiled.", 'Stangerson, the younger, defied the Elders.']], {
        ...son,
        c2p1: [['Elder Stangerson', [], 'character', 'Mormon elder']],
        c3p1: [['Stangerson', [], 'character', "Elder's son and suitor"]],
        c3p2: [['Stangerson', [], 'character', 'Younger man who defies the Elders']],
      });
      expect(result.entities[1].passages).toEqual(['c1p1', 'c3p1', 'c3p2']);
      expect(result.entities[2].passages).toEqual(['c2p1']);
    });

    it('withholds nothing from a full-named person already told as the elder', () => {
      const result = merge([['Paul Dombey sat. Dombey rose.'], ['Dombey exulted in his son.']], {
        c1p1: [['Paul Dombey', ['Dombey'], 'character', 'senior partner of the firm']],
        c2p1: [['Dombey', [], 'character', 'Senior partner with a newborn son']],
      });
      expect(result.entities[0].passages).toEqual(['c1p1', 'c2p1']);
    });
  });

  it('takes the kind most entries gave, ties to the first', () => {
    const result = merge([['Baker Street. Baker Street.', 'Baker Street!', 'Baker Street?']], {
      c1p1: [['Baker Street', [], 'place']],
      c1p2: [['Baker Street', [], 'object']],
      c1p3: [['Baker Street', [], 'object']],
    });
    expect(entityKind(result.entities[0])).toBe('object');
    expect(
      entityKind({
        kinds: [
          { passage: 'a', kind: 'place' },
          { passage: 'b', kind: 'group' },
        ],
      }),
    ).toBe('place');
  });
});

describe('narrators', () => {
  const book = (narrators: Record<string, string>) => {
    const text = syntheticText([['Lenù spoke.', 'Lenuccia spoke.', 'Lenù spoke again.', 'Lila spoke.']]);
    const names = syntheticNames(text, { c1p1: [['Lenù']], c1p2: [['Lenuccia']], c1p3: [['Lenù']], c1p4: [['Lila']] }, narrators);
    return mergeNames(text.passages, names);
  };

  it('counts the passages that name an entity as the one telling them', () => {
    const { entities } = book({ c1p1: 'Lenù', c1p2: 'Lenuccia', c1p3: 'Lenù' });
    expect(entities.map((entity) => [entity.name, entity.narrated])).toEqual([
      ['Lenù', 2],
      ['Lenuccia', 1],
      ['Lila', undefined],
    ]);
  });

  it('marks nobody in a book told in the third person', () => {
    expect(book({}).entities.every((entity) => entity.narrated === undefined)).toBe(true);
  });
});

describe('mergeAiStep', () => {
  it('runs once for the book in code, after names', async () => {
    const text = syntheticText([['Mary sat.', 'Mary left.']]);
    const results = Object.fromEntries(syntheticNames(text, { c1p1: [['Mary']], c1p2: [['Mary']] }));
    const ctx = fakeStepContext({ text: { book: text }, names: results });
    const step = mergeAiStep();
    expect(step).toMatchObject({ id: 'merge', version: 7, slot: null, dependsOn: ['text', 'names'] });
    expect(step.units(ctx)).toEqual([{ id: 'book' }]);
    expect(await step.run(ctx, { id: 'book' })).toEqual(mergeNames(text.passages, new Map(Object.entries(results))));
    expect(ctx.requests).toHaveLength(0);
  });
});

describe('the saved public-domain run', () => {
  it('merges into the lab entities and places every name where the lab did', async () => {
    const replay = await labReplay();
    expect(replay.merge.entities).toHaveLength(263);
    const placement = Object.fromEntries(Object.entries(replay.lab.placement).map(([unit, placed]) => [replay.passageOf(Number(unit)).id, placed]));
    expect(replay.merge.placement).toEqual(placement);
  });

  it('marks the narrators: Watson under three names for the review to join, and Jefferson Hope apart', async () => {
    const { merge } = await labReplay();
    expect(merge.entities.filter((entity) => entity.narrated).map((entity) => [entity.name, entity.narrated])).toEqual([
      ['Watson', 1],
      ['Dr. Watson', 3],
      ['Doctor Watson', 1],
      ['Jefferson Hope', 1],
    ]);
  });
});

it('merges canonical French spellings while preserving their spans and keeping different accents distinct', async () => {
  const decomposed = 'E\u0301milie';
  const text = syntheticText([['Émilie prend la clef.'], [decomposed + ' sort. Jeanne Coté et Jeanne Côté attendent.']]);
  const cast = syntheticNames(text, { c1p1: [['Émilie']], c2p1: [[decomposed], ['Jeanne Coté'], ['Jeanne Côté']] });
  const result = mergeNames(text.passages, cast, storyLexicon('fr'));
  expect(result.entities.map((entity) => entity.name)).toEqual(['Émilie', 'Jeanne Coté', 'Jeanne Côté']);
  expect(result.entities[0].names.map(({ at }) => at.text)).toEqual(['Émilie']);
  expect(result.placement.c2p1[decomposed.toLowerCase()]).toBe(0);
  expect(cast.get('c2p1')!.entries[0].at[decomposed]).toEqual({ passage: 'c2p1', offset: 0, text: decomposed });

  const step = mergeAiStep();
  const inputs = { text: { book: text }, names: Object.fromEntries(cast) };
  const ctx = (language: string) => fakeStepContext(inputs, undefined, { text: { language } as BookFileTextRow });
  const unit = { id: 'book' };
  const english = ctx('en');
  const french = ctx('fr');
  expect(await step.run(english, unit)).toMatchObject({
    entities: [{ name: 'Émilie' }, { name: decomposed }, { name: 'Jeanne Coté' }, { name: 'Jeanne Côté' }],
  });
  expect(await step.run(french, unit)).toEqual(result);
  expect(step.fingerprint(french, unit)).not.toBe(step.fingerprint(english, unit));
  expect(step.fingerprint(ctx('es'), unit)).toBe(step.fingerprint(english, unit));
});

it.each(['NFC', 'NFD'] as const)('merges through a French alias across canonical spellings with %s first', (form) => {
  const other = form === 'NFC' ? 'NFD' : 'NFC';
  const first = 'Étoile'.normalize(form);
  const alias = 'Étoile'.normalize(other);
  const text = syntheticText([[`🌟 ${first} sort.`], [`Le Guet, alias ${alias}, salue Etoile.`]]);
  const names = syntheticNames(text, {
    c1p1: [[first, [], 'group']],
    c2p1: [
      ['Le Guet', [alias], 'group'],
      ['Etoile', [], 'group'],
    ],
  });
  const result = mergeNames(text.passages, names, storyLexicon('fr'));
  expect(result.entities.map(({ name, passages }) => [name, passages])).toEqual([
    [first, ['c1p1', 'c2p1']],
    ['Etoile', ['c2p1']],
  ]);
  expect(result.entities[0].names.map(({ at }) => at)).toEqual([
    { passage: 'c1p1', offset: text.passages[0].text.indexOf(first), text: first },
    { passage: 'c2p1', offset: 0, text: 'Le Guet' },
  ]);
  expect(result.placement.c2p1[alias.toLowerCase()]).toBe(0);
  expect(names.get('c2p1')!.entries[0].at[alias]).toEqual({
    passage: 'c2p1',
    offset: text.passages[1].text.indexOf(alias),
    text: alias,
  });
});

it('does not join through a canonically shared French alias with two owners', () => {
  const alternate = 'E\u0301toile';
  const text = syntheticText([['La Ronde, alias Étoile, arrive.'], [`Le Guet, alias ${alternate}, sort.`], ['Étoile attend.']]);
  const names = syntheticNames(text, {
    c1p1: [['La Ronde', ['Étoile'], 'group']],
    c2p1: [['Le Guet', [alternate], 'group']],
    c3p1: [['Étoile', [], 'group']],
  });
  expect(mergeNames(text.passages, names, storyLexicon('fr')).entities.map(({ name, passages }) => [name, passages])).toEqual([
    ['La Ronde', ['c1p1']],
    ['Le Guet', ['c2p1']],
    ['Étoile', ['c3p1']],
  ]);
});
