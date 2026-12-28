import type { BookFileTextRow } from '../../../db/schema';
import { createHash } from 'crypto';

import { AiJobPause, AiUnitSkipped } from '../../ai-jobs/ai-feature';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { isStrictCompatible } from '../../ai/adapters/ai-adapter-common';
import { validateJson } from '../../ai/ai-json';
import { parseJsonReply } from './json-reply';
import { labReplay } from './lab-replay.testing';
import { mergeNames } from './merge-step';
import {
  REVIEW_SCHEMA,
  REVIEW_SYSTEM,
  applyReview,
  firstSighting,
  readReviewAnswer,
  reviewAiStep,
  reviewBatches,
  reviewGroups,
  reviewLine,
  reviewRequests,
} from './review-step';
import { passageOrder } from './step-context';
import { storyLexicon } from './story-lexicon';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from './step-context.testing';
import type { StoryMergedEntity } from './story-guide.types';

function book(chapters: string[][], entries: Record<string, readonly SyntheticEntry[]>) {
  const text = syntheticText(chapters);
  const merge = mergeNames(text.passages, syntheticNames(text, entries));
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  const review = (answered: unknown[]) => applyReview(reviewGroups(answered, merge, text), merge, text);
  return { text, merge, id, review };
}

/** The cabman is Jeff until chapter 3 shows he is Jefferson Hope. */
const cabman = (chapter3: string) =>
  book([['Jeff drove the cab while Holmes watched.'], ['Jefferson Hope sat in the cell.'], [chapter3]], {
    c1p1: [['Jeff'], ['Holmes']],
    c2p1: [['Jefferson Hope']],
    c3p1: chapter3.includes('Jefferson Hope') ? [['Jefferson Hope']] : [['Holmes']],
  });

describe('review prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(createHash('sha256').update(REVIEW_SYSTEM).digest('hex').slice(0, 16)).toBe('0cf894a7cc2b1774');
  });

  it('asks to join the marked lines of one narrator under several names', () => {
    expect(REVIEW_SYSTEM).toContain('A line that ends with "narrator"');
    expect(REVIEW_SYSTEM).toContain('The mark alone never joins two lines.');
  });

  it('lists each entity on one line', () => {
    const entity: StoryMergedEntity = {
      id: 4,
      name: 'Sherlock Holmes',
      first: 'c1p1',
      names: ['Sherlock Holmes', 'Holmes', 'Mr. Holmes'].map((text) => ({
        key: text.toLowerCase().replace('.', ''),
        text,
        at: { passage: 'c1p1', offset: 0, text },
      })),
      kinds: [{ passage: 'c1p1', kind: 'character' }],
      what: [{ passage: 'c1p1', text: 'A detective' }],
      passages: ['c2p1', 'c1p1', 'c2p2'],
    };
    expect(
      reviewLine(
        entity,
        new Map([
          ['c1p1', 1],
          ['c2p1', 2],
          ['c2p2', 2],
        ]),
      ),
    ).toBe('4 | Sherlock Holmes | Holmes, Mr. Holmes | character | 1,2 | A detective');
  });

  it('ends the line of an entity that tells passages as "I" with "narrator", and no other', () => {
    const entity = (id: number, name: string, narrated?: number): StoryMergedEntity => ({
      id,
      name,
      first: 'c1p1',
      names: [{ key: name.toLowerCase(), text: name, at: { passage: 'c1p1', offset: 0, text: name } }],
      kinds: [{ passage: 'c1p1', kind: 'character' }],
      what: [{ passage: 'c1p1', text: 'A schoolgirl' }],
      passages: ['c1p1'],
      ...(narrated ? { narrated } : {}),
    });
    const chapters = new Map([['c1p1', 1]]);
    expect(reviewLine(entity(0, 'Lenuccia', 3), chapters)).toBe('0 | Lenuccia |  | character | 1 | A schoolgirl | narrator');
    expect(reviewLine(entity(1, 'Lila'), chapters)).toBe('1 | Lila |  | character | 1 | A schoolgirl');
  });

  it('asks at medium effort with the whole cast when it fits', () => {
    const { text, merge } = cabman('Holmes laughed.');
    const requests = reviewRequests(merge, text);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ system: REVIEW_SYSTEM, schema: REVIEW_SCHEMA, maxOutputTokens: 16000, effort: 'medium' });
    expect(requests[0].user.split('\n')).toHaveLength(merge.entities.length);
  });

  it('sends a schema that fits the shape asked for, and that a strict provider enforces', () => {
    expect(validateJson({ groups: [] }, REVIEW_SCHEMA)).toBeNull();
    expect(validateJson({ groups: [{ ids: [1, 2], from: 3 }] }, REVIEW_SCHEMA)).toBeNull();
    expect(validateJson({ answer: 'none' }, REVIEW_SCHEMA)).toContain('$.groups is missing');
    expect(validateJson({ groups: [{ ids: ['1', '2'], from: 3 }] }, REVIEW_SCHEMA)).toContain('must be integer');
    expect(isStrictCompatible(REVIEW_SCHEMA)).toBe(true);
  });
});

describe('reviewBatches', () => {
  const entity = (id: number, name: string): StoryMergedEntity => ({
    id,
    name,
    first: 'c1p1',
    names: [{ key: name.toLowerCase(), text: name, at: { passage: 'c1p1', offset: 0, text: name } }],
    kinds: [],
    what: [],
    passages: [],
  });

  it('keeps entities that share a name word together, and cuts a large word with an overlap', () => {
    const entities = [
      entity(0, 'Anna Grey'),
      entity(1, 'Tom Grey'),
      entity(2, 'Ben Smith'),
      entity(3, 'Cara Smith'),
      entity(4, 'Dan Smith'),
      entity(5, 'Eve Smith'),
      entity(6, 'Fay Smith'),
      entity(7, 'Gus Smith'),
      entity(8, 'Lone'),
    ];
    const lines = entities.map(() => 'x'.repeat(9));
    expect(reviewBatches(entities, lines, 1000)).toEqual([[0, 1, 2, 3, 4, 5, 6, 7, 8]]);
    const batches = reviewBatches(entities, lines, 40);
    expect(batches).toEqual([
      [2, 3, 4, 5],
      [5, 6, 7],
      [0, 1, 8],
    ]);
    expect(batches.every((batch) => batch.length * 10 <= 40)).toBe(true);
  });
});

describe('reviewGroups', () => {
  it('keeps real ids, needs two, and never dates a join before the later member appears', () => {
    const { text, merge, id } = cabman('Holmes laughed.');
    const groups = reviewGroups(
      [
        { ids: [id('Jeff'), id('Jefferson Hope'), 99, -1, 'x', id('Jeff')], from: 1 },
        { ids: [id('Jeff'), id('Jefferson Hope')], from: '3' },
        { ids: [id('Jeff'), id('Jefferson Hope')] },
        { ids: [id('Holmes')] },
        'junk',
      ],
      merge,
      text,
    );
    expect(groups).toEqual([
      { ids: [id('Jeff'), id('Jefferson Hope')], from: 2, modelFrom: 1 },
      { ids: [id('Jeff'), id('Jefferson Hope')], from: 3, modelFrom: 3 },
      { ids: [id('Jeff'), id('Jefferson Hope')], from: 2, modelFrom: null },
    ]);
  });
});

describe('applyReview', () => {
  it('joins an ordinary group at the later member’s first appearance', () => {
    const { id, review, merge, text } = cabman('Holmes laughed.');
    const result = review([{ ids: [id('Jefferson Hope'), id('Jeff')], from: 1 }]);
    expect(result.joins).toEqual([
      { member: id('Jefferson Hope'), into: id('Jeff'), chapter: 2, at: { passage: 'c2p1', offset: 0, text: 'Jefferson Hope' }, reveal: false },
    ]);
    expect(result.joins[0].at).toEqual(firstSighting(merge.entities[id('Jefferson Hope')], passageOrder(text)));
    expect(result.cast).toHaveLength(2);
    expect(result.cast[0]).toEqual({ id: id('Jeff'), name: 'Jeff', kind: 'character', members: [id('Jeff'), id('Jefferson Hope')] });
  });

  it('joins a reveal at a short quote naming both, from the chapter given', () => {
    const { id, review } = cabman('Holmes said the cabman Jeff was Jefferson Hope all along.');
    const result = review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }]);
    expect(result.joins).toEqual([
      {
        member: id('Jeff'),
        into: id('Jefferson Hope'),
        chapter: 3,
        at: { passage: 'c3p1', offset: 23, text: 'Jeff was Jefferson Hope' },
        reveal: true,
      },
    ]);
    expect(result.blocked).toEqual([]);
  });

  it('keeps a reveal without a quote as two entries', () => {
    const { id, review } = cabman('Holmes laughed.');
    const result = review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }]);
    expect(result.joins).toEqual([]);
    expect(result.cast).toHaveLength(3);
    expect(result.blocked).toEqual([
      { id: id('Jeff'), reason: 'reveal-without-quote' },
      { id: id('Jefferson Hope'), reason: 'reveal-without-quote' },
    ]);
  });

  it('takes no reveal from two names that are only near each other', () => {
    for (const near of ['Holmes asked Jeff about Jefferson Hope.', 'Jeff was Jefferson Hope’s driver.', 'Jeff was not Jefferson Hope.']) {
      const { id, review } = cabman(near);
      const result = review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }]);
      expect(result.joins).toEqual([]);
      expect(result.blocked.map((item) => item.reason)).toEqual(['reveal-without-quote', 'reveal-without-quote']);
    }
  });

  it('dates a reveal where the text says it, not at the chapter the review guessed', () => {
    const { id, review } = book(
      [
        ['Jeff drove the cab. Jefferson Hope sat in the cell.'],
        ['Holmes asked Jeff about Jefferson Hope.'],
        ['Jeff, better known as Jefferson Hope, confessed.'],
      ],
      { c1p1: [['Jeff'], ['Jefferson Hope']], c2p1: [['Jeff'], ['Jefferson Hope']], c3p1: [['Jeff'], ['Jefferson Hope']] },
    );
    const result = review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 2 }]);
    expect(result.joins).toMatchObject([
      { chapter: 3, reveal: true, at: { passage: 'c3p1', offset: 0, text: 'Jeff, better known as Jefferson Hope' } },
    ]);
  });

  it('keeps a reveal whose only quote is too long as two entries', () => {
    const { id, review } = cabman(`Jeff ${'and then the long road went on '.repeat(3)}to Jefferson Hope.`);
    expect(review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }]).joins).toEqual([]);
  });

  it('keeps out honorifics, a surname two people share, other kinds and a person with a conflicting name', () => {
    const { id, review } = book(
      [
        ['Enoch Drebber and Joseph Drebber met Sir and Holmes on Baker Street.'],
        ['Drebber sat. Sherlock Holmes of Baker Street laughed. Harry Potter and James Potter waved.'],
      ],
      {
        c1p1: [['Enoch Drebber'], ['Joseph Drebber'], ['Sir'], ['Holmes'], ['Baker Street', [], 'place']],
        c2p1: [['Drebber'], ['Sherlock Holmes'], ['Baker Street', [], 'place'], ['Harry Potter'], ['James Potter']],
      },
    );
    const result = review([
      { ids: [id('Holmes'), id('Sir')] },
      { ids: [id('Enoch Drebber'), id('Drebber')] },
      { ids: [id('Holmes'), id('Sherlock Holmes'), id('Baker Street')] },
      { ids: [id('Harry Potter'), id('James Potter')] },
    ]);
    expect(result.blocked).toEqual([
      { id: id('Sir'), reason: 'honorific' },
      { id: id('Drebber'), reason: 'shared-surname' },
      { id: id('Baker Street'), reason: 'other-kind' },
      { id: id('James Potter'), reason: 'another-person' },
    ]);
    expect(result.joins.map((join) => [join.member, join.into])).toEqual([[id('Sherlock Holmes'), id('Holmes')]]);
  });

  it('names a cast entity after the member with the most passages, which the others join', () => {
    const { id, review } = book([['Jeff ran.'], ['Jeff Hope ran.'], ['Jeff Hope sat.']], {
      c1p1: [['Jeff']],
      c2p1: [['Jeff Hope']],
      c3p1: [['Jeff Hope']],
    });
    const result = review([{ ids: [id('Jeff'), id('Jeff Hope')] }]);
    expect(result.cast).toEqual([{ id: id('Jeff Hope'), name: 'Jeff Hope', kind: 'character', members: [id('Jeff Hope'), id('Jeff')] }]);
    expect(result.joins).toMatchObject([{ member: id('Jeff'), into: id('Jeff Hope'), chapter: 2, reveal: false }]);
  });
});

describe('applyReview dating', () => {
  const gregson = () =>
    book([['Tobias Gregson wrote.'], ['Mr. Gregson came in.'], ['Gregson laughed.']], {
      c1p1: [['Tobias Gregson']],
      c2p1: [['Mr. Gregson']],
      c3p1: [['Gregson']],
    });

  it('joins each member of a group where it first appears, not where the last one does', () => {
    const { id, review } = gregson();
    const result = review([{ ids: [id('Tobias Gregson'), id('Mr. Gregson'), id('Gregson')], from: 1 }]);
    expect(result.joins).toMatchObject([
      { member: id('Mr. Gregson'), into: id('Tobias Gregson'), chapter: 2, at: { passage: 'c2p1', text: 'Mr. Gregson' } },
      { member: id('Gregson'), into: id('Tobias Gregson'), chapter: 3, at: { passage: 'c3p1', text: 'Gregson' } },
    ]);
  });

  it('joins no member before the chapter the review gave', () => {
    const { id, review } = gregson();
    const result = review([{ ids: [id('Tobias Gregson'), id('Mr. Gregson'), id('Gregson')], from: 3 }]);
    expect(result.joins).toMatchObject([
      { member: id('Mr. Gregson'), chapter: 3, at: { passage: 'c3p1', text: 'Gregson' } },
      { member: id('Gregson'), chapter: 3, at: { passage: 'c3p1', text: 'Gregson' } },
    ]);
  });
});

describe('applyReview generations', () => {
  // The recorded run's entries for the Stangersons, with the book's sentences.
  const stangersons = () =>
    book(
      [
        ['Joseph Stangerson was named on the letters. Stangerson had sailed.'],
        ['Mr. Joseph Stangerson was the private secretary. Stangerson was sought.'],
        ['Nay, nay, Brother Stangerson, said the Elder who led them to his waggon. Stangerson nodded.'],
        [
          'She lay in the waggon of Elder Stangerson, with his son, a headstrong forward boy of twelve. Stangerson was one of the four principal Elders.',
        ],
        ['Stangerson has a son, and Drebber has a son, said Young. Stangerson, the Secretary, came later.'],
      ],
      {
        c1p1: [['Joseph Stangerson', ['Stangerson']]],
        c2p1: [['Mr. Joseph Stangerson', ['Stangerson']]],
        c3p1: [['Brother Stangerson', ['Stangerson', 'Elder']]],
        c4p1: [['Elder Stangerson', ['Stangerson']]],
        c5p1: [['Stangerson', ['Secretary']]],
      },
    );
  const members = (result: ReturnType<ReturnType<typeof book>['review']>) => result.cast.map((entity) => [...entity.members].sort((a, b) => a - b));

  it('keeps a father apart from the son the review grouped him with', () => {
    const { id, review } = stangersons();
    const ids = ['Joseph Stangerson', 'Mr. Joseph Stangerson', 'Brother Stangerson', 'Elder Stangerson', 'Stangerson'].map(id);
    const result = review([{ ids, from: 5 }]);
    expect(members(result)).toEqual([
      [id('Joseph Stangerson'), id('Mr. Joseph Stangerson'), id('Stangerson')],
      [id('Brother Stangerson'), id('Elder Stangerson')],
    ]);
    expect(result.joins).toMatchObject([
      { member: id('Mr. Joseph Stangerson'), into: id('Joseph Stangerson'), chapter: 2 },
      { member: id('Elder Stangerson'), into: id('Brother Stangerson'), chapter: 4, at: { text: 'Elder Stangerson' } },
      { member: id('Stangerson'), into: id('Joseph Stangerson'), chapter: 5 },
    ]);
  });

  it('gives the elders no bare surname that a full-named person also carries', () => {
    const { id, review } = stangersons();
    const result = review([
      { ids: [id('Joseph Stangerson'), id('Mr. Joseph Stangerson')], from: 2 },
      { ids: [id('Brother Stangerson'), id('Elder Stangerson'), id('Stangerson')], from: 5 },
    ]);
    expect(members(result)).toEqual([
      [id('Joseph Stangerson'), id('Mr. Joseph Stangerson')],
      [id('Brother Stangerson'), id('Elder Stangerson')],
      [id('Stangerson')],
    ]);
    expect(result.blocked).toContainEqual({ id: id('Stangerson'), reason: 'another-person' });
  });

  it('joins the two names of the elder without the review, and nothing else of the family', () => {
    const { id, review } = stangersons();
    expect(members(review([]))).toEqual([
      [id('Joseph Stangerson'), id('Mr. Joseph Stangerson')],
      [id('Brother Stangerson'), id('Elder Stangerson')],
      [id('Stangerson')],
    ]);
  });

  it('still joins an elder with a bare surname when nobody else carries it', () => {
    const { id, review } = book([['Elder Kemball preached.'], ['Kemball sat.']], { c1p1: [['Elder Kemball']], c2p1: [['Kemball']] });
    expect(review([{ ids: [id('Elder Kemball'), id('Kemball')], from: 2 }]).joins).toHaveLength(1);
  });
});

describe('applyReview joins the names show without the review', () => {
  const pairs = (result: ReturnType<ReturnType<typeof book>['review']>, merge: ReturnType<typeof book>['merge']) =>
    result.joins.map((join) => `${merge.entities[join.member].name} > ${merge.entities[join.into].name} @ ${join.at.passage} ${join.at.text}`);

  it('joins a name with and without its title where the later one first appears, as for Watson', () => {
    const { review, merge } = book(
      [['Watson was wounded.', 'This is Dr. Watson, said Stamford.'], ['Dr. Watson read.'], ['Doctor Watson read the papers.']],
      {
        c1p1: [['Watson']],
        c1p2: [['Dr. Watson'], ['Stamford']],
        c2p1: [['Dr. Watson']],
        c3p1: [['Doctor Watson']],
      },
    );
    expect(pairs(review([]), merge)).toEqual(['Watson > Dr. Watson @ c1p2 Dr. Watson', 'Doctor Watson > Dr. Watson @ c3p1 Doctor Watson']);
    const late = review([{ ids: [0, 1, 3], from: 3 }]);
    expect(pairs(late, merge)).toEqual(['Watson > Dr. Watson @ c1p2 Dr. Watson', 'Doctor Watson > Dr. Watson @ c3p1 Doctor Watson']);
  });

  it('joins a bare first name or surname to the one full name in the cast that has it', () => {
    const { review, merge } = book(
      [
        ['Mr. Jefferson Hope was the cabman.'],
        ['Wait till Jefferson comes.', 'Hope rode. Brigham Young spoke the terms.'],
        ['Young himself came. Lucy Ferrier and John Ferrier sat. Ferrier rose.'],
      ],
      {
        c1p1: [['Mr. Jefferson Hope']],
        c2p1: [['Jefferson']],
        c2p2: [['Hope'], ['Brigham Young']],
        c3p1: [['Young'], ['Lucy Ferrier'], ['John Ferrier'], ['Ferrier']],
      },
    );
    const result = review([]);
    expect(pairs(result, merge)).toEqual([
      'Jefferson > Mr. Jefferson Hope @ c2p1 Jefferson',
      'Hope > Mr. Jefferson Hope @ c2p2 Hope',
      'Young > Brigham Young @ c3p1 Young',
    ]);
    expect(result.blocked).toEqual([]);
  });

  it('leaves a bare name apart when two people could own it, or the chapters list it beside the full name', () => {
    const { review } = book(
      [
        ['Mr. Bennet read to Mrs. Bennet. Bennet sighed.'],
        ['Her name is Dennis, which Tom Dennis married her.'],
        ['Mr. Gregson and Mrs. Gregson met Tobias Gregson.'],
      ],
      {
        c1p1: [['Mr. Bennet'], ['Mrs. Bennet'], ['Bennet']],
        c2p1: [['Dennis'], ['Tom Dennis']],
        c3p1: [['Mr. Gregson'], ['Mrs. Gregson'], ['Tobias Gregson']],
      },
    );
    expect(review([]).joins).toEqual([]);
  });

  it('joins an entry named by what the chapters call one other entry, in a chapter both are in', () => {
    const { review, merge, id } = book(
      [
        ['He went to the City.'],
        ['Our Prophet leads us. Brigham Young spoke.', 'Young came. The Prophet had spoken.'],
        ['After his interview with the Mormon Prophet, Young waited. Salt Lake City, the City, slept.'],
      ],
      {
        c1p1: [['City', [], 'place']],
        c2p1: [['Prophet'], ['Brigham Young']],
        c2p2: [['Young'], ['Prophet']],
        c3p1: [
          ['Young', ['Prophet', 'Mormon Prophet']],
          ['Salt Lake City', ['City'], 'place'],
        ],
      },
    );
    const result = review([]);
    // "Young" is tied to "Brigham Young" in chapter 2, and both to the entry with the most passages where chapter 3 calls Young the Prophet.
    expect(pairs(result, merge)).toEqual(['Brigham Young > Prophet @ c3p1 Prophet', 'Young > Prophet @ c3p1 Prophet']);
    expect(result.cast.find((entity) => entity.id === id('Prophet'))!.members).toEqual([id('Prophet'), id('Brigham Young'), id('Young')]);
    expect(result.cast.find((entity) => entity.id === id('City'))!.members).toEqual([id('City')]);
  });

  it('does none of it outside English: not where names come in either order, are matched canonically or have two surnames', () => {
    const { merge, text } = book([['Watson was wounded.', 'This is Dr. Watson.']], { c1p1: [['Watson']], c1p2: [['Dr. Watson']] });
    for (const language of ['hu', 'fr', 'es']) expect(applyReview([], merge, text, storyLexicon(language)).joins).toEqual([]);
    const spanish = book([['Juan García López llegó.'], ['López se fue.']], { c1p1: [['Juan García López']], c2p1: [['López']] });
    expect(applyReview([], spanish.merge, spanish.text, storyLexicon('es')).joins).toEqual([]);
  });

  it('keeps a title word a title when the cast also puts it before a name', () => {
    const texts = [['Edward King wrote.'], ['The King slept.']];
    const plain = book(texts, { c1p1: [['Edward King']], c2p1: [['King']] });
    expect(pairs(plain.review([]), plain.merge)).toEqual(['King > Edward King @ c2p1 King']);
    const royal = book([...texts, ['King Henry woke.']], { c1p1: [['Edward King']], c2p1: [['King']], c3p1: [['King Henry']] });
    expect(royal.review([]).joins).toEqual([]);
    expect(royal.review([{ ids: [royal.id('King'), royal.id('Edward King')], from: 2 }]).blocked).toEqual([
      { id: royal.id('King'), reason: 'honorific' },
    ]);
  });

  it('reads a generation word that is all of a name as the name', () => {
    const nickname = book([['Corrado Soprano sat.'], ['Corrado Soprano, known as Junior, laughed.']], {
      c1p1: [['Corrado Soprano']],
      c2p1: [['Corrado Soprano'], ['Junior']],
    });
    expect(pairs(nickname.review([{ ids: [nickname.id('Corrado Soprano'), nickname.id('Junior')], from: 2 }]), nickname.merge)).toEqual([
      'Junior > Corrado Soprano @ c2p1 Junior',
    ]);
    const surname = book([['Elder drew.'], ['Mr. Elder smiled.']], { c1p1: [['Elder']], c2p1: [['Mr. Elder']] });
    expect(pairs(surname.review([]), surname.merge)).toEqual(['Mr. Elder > Elder @ c2p1 Mr. Elder']);
  });
});

describe('applyReview evidence for a group that is not a reveal', () => {
  const bennets = (texts: string[][], entries: Record<string, SyntheticEntry[]>) => book(texts, entries);

  it('keeps a title and surname apart from a full name when several people carry the surname and the chapters list both', () => {
    const { id, review } = bennets([['Mr. Bennet read. Jane Bennet and Lydia Bennet sat.']], {
      c1p1: [['Mr. Bennet'], ['Jane Bennet'], ['Lydia Bennet']],
    });
    const result = review([{ ids: [id('Jane Bennet'), id('Mr. Bennet')], from: 1 }]);
    expect(result.joins).toEqual([]);
    expect(result.blocked).toEqual([{ id: id('Mr. Bennet'), reason: 'another-person' }]);
  });

  it('still joins them when the surname is carried by one person, or the chapters never list both together', () => {
    const one = bennets([['Mr. Bennet read. Thomas Bennet sat.']], { c1p1: [['Mr. Bennet'], ['Thomas Bennet']] });
    expect(one.review([{ ids: [one.id('Thomas Bennet'), one.id('Mr. Bennet')], from: 1 }]).joins).toHaveLength(1);
    const apart = bennets([['Mr. Bennet read.'], ['Thomas Bennet and Lydia Bennet sat.']], {
      c1p1: [['Mr. Bennet']],
      c2p1: [['Thomas Bennet'], ['Lydia Bennet']],
    });
    expect(apart.review([{ ids: [apart.id('Thomas Bennet'), apart.id('Mr. Bennet')], from: 2 }]).joins).toHaveLength(1);
  });

  it('keeps two full names with the same first name and different family names apart', () => {
    const { id, review } = bennets([['George Wickham spoke.'], ['George Darcy rode.']], {
      c1p1: [['George Wickham']],
      c2p1: [['George Darcy']],
    });
    const result = review([{ ids: [id('George Wickham'), id('George Darcy')], from: 2 }]);
    expect(result.joins).toEqual([]);
    expect(result.blocked.map((item) => item.reason)).toEqual(['another-person']);
  });

  it('keeps names that share no word apart, unless the text says one is the other', () => {
    const entries = { c1p1: [['Colonel Fitzwilliam'] as SyntheticEntry], c2p1: [['Charlotte Lucas'] as SyntheticEntry] };
    const plain = bennets([['Colonel Fitzwilliam rode.'], ['Charlotte Lucas sat.']], entries);
    const result = plain.review([{ ids: [plain.id('Colonel Fitzwilliam'), plain.id('Charlotte Lucas')], from: 2 }]);
    expect(result.joins).toEqual([]);
    expect(result.blocked.map((item) => item.reason).sort()).toEqual(['no-name-link', 'no-name-link']);

    const near = bennets([['Colonel Fitzwilliam rode.'], ['Charlotte Lucas, known as Colonel Fitzwilliam, sat.']], entries);
    const cued = near.review([{ ids: [near.id('Colonel Fitzwilliam'), near.id('Charlotte Lucas')], from: 2 }]);
    expect(cued.joins).toHaveLength(1);
    expect(cued.blocked).toEqual([]);
  });

  it('leaves a reveal to its quote, whatever the names', () => {
    const { id, review } = bennets([['Strider sat.'], ['Aragorn rose.'], ['Strider was Aragorn all along.']], {
      c1p1: [['Strider']],
      c2p1: [['Aragorn']],
      c3p1: [['Strider'], ['Aragorn']],
    });
    expect(review([{ ids: [id('Strider'), id('Aragorn')], from: 3 }]).joins).toHaveLength(1);
  });
});

describe('applyReview on a review that grouped what appears together', () => {
  // Groups of the review a real build of A Study in Scarlet got back, by name; two of the non-character ones are from an earlier build.
  const named = (result: ReturnType<ReturnType<typeof book>['review']>, merge: ReturnType<typeof book>['merge']) =>
    result.joins.map((join) => `${merge.entities[join.member].name} > ${merge.entities[join.into].name}`);
  const grouped = (id: (name: string) => number, lists: string[][]) => lists.map((names) => ({ ids: names.map(id) }));

  it('joins places and groups only by name, never for standing in one group', () => {
    const place = (name: string, aliases: string[] = []): SyntheticEntry => [name, aliases, 'place'];
    const group = (name: string, aliases: string[] = []): SyntheticEntry => [name, aliases, 'group'];
    const { id, review, merge } = book(
      [
        ['Watson came from Afghanistan by Netley, Peshawar and Portsmouth to England and London, to the Strand and the City.'],
        ['Baker Street, Brixton Road and Camberwell. The Daily Telegraph, The Standard and The Daily News. The street Arabs ran.'],
        ['They took 221B, Baker Street.', 'Back at 221B, Baker Street, which is to say Baker Street.'],
        ['The Mormons reached Utah and built Salt Lake City. The Latter Day Saints of the City of the Elect, as the City was called.'],
        ['Salt Lake City again. From the Nevada Mountains to Nevada, by the Eagle Ravine and the Eagle Cañon.'],
        ['The Church, the Danite Band, the Sacred Council of Four, the Council of Four and the Council. The Saints, the Chosen People.'],
        ['The Gentiles, the New Yorkers and the Londoners of the Metropolis. A Street Arab came.'],
      ],
      {
        c1p1: [['Watson'], ...['Afghanistan', 'Netley', 'Peshawar', 'Portsmouth', 'England', 'London', 'Strand', 'City'].map((name) => place(name))],
        c2p1: [
          ...['Baker Street', 'Brixton Road', 'Camberwell'].map((name) => place(name)),
          ...['The Daily Telegraph', 'The Standard', 'The Daily News', 'street Arabs'].map((name) => group(name)),
        ],
        c3p1: [place('221B, Baker Street')],
        c3p2: [place('221B, Baker Street', ['Baker Street'])],
        c4p1: [
          group('Mormons'),
          place('Utah'),
          place('Salt Lake City'),
          group('Latter Day Saints'),
          place('City of the Elect', ['City', 'Salt Lake City']),
        ],
        c5p1: [place('Salt Lake City'), ...['Nevada Mountains', 'Nevada', 'Eagle Ravine', 'Eagle Cañon'].map((name) => place(name))],
        c6p1: ['Church', 'Danite Band', 'Sacred Council of Four', 'Council of Four', 'Council', 'Saints', 'Chosen People'].map((name) => group(name)),
        c7p1: [group('Gentiles'), group('New Yorkers'), group('Londoners'), place('Metropolis'), group('Street Arab')],
      },
    );
    const result = review(
      grouped(id, [
        ['Watson', 'Netley', 'Peshawar', 'England', 'Portsmouth', 'Afghanistan'],
        ['London', 'Strand', 'Baker Street', 'City', 'Brixton Road', '221B, Baker Street', 'Camberwell', 'Metropolis'],
        ['Mormons', 'Utah', 'Salt Lake City', 'Latter Day Saints', 'City of the Elect', 'Nevada'],
        ['Utah', 'Salt Lake City'],
        ['Salt Lake City', 'City of the Elect'],
        ['Nevada Mountains', 'Nevada'],
        ['Church', 'Danite Band', 'Sacred Council of Four', 'Council of Four', 'Council'],
        ['Eagle Ravine', 'Eagle Cañon'],
        ['Saints', 'Chosen People', 'Gentiles'],
        ['New Yorkers', 'Londoners', 'Metropolis'],
        ['The Daily Telegraph', 'The Standard', 'The Daily News'],
        ['street Arabs', 'Street Arab'],
      ]),
    );
    expect(named(result, merge)).toEqual(['City of the Elect > Salt Lake City', 'Street Arab > street Arabs']);
    expect(new Set(result.blocked.map((item) => item.reason))).toEqual(new Set(['no-name-link', 'other-kind']));
  });

  it('joins a place with the entry the chapters gave as its other name, and not with a part of its own name', () => {
    const { id, review, merge } = book(
      [
        ['London, and the City.'],
        ['Salt Lake City, the City of the Elect.', 'Salt Lake City grew. In the City of the Elect, or Salt Lake City, the City slept.'],
      ],
      {
        c1p1: [
          ['London', [], 'place'],
          ['City', [], 'place'],
        ],
        c2p1: [
          ['Salt Lake City', [], 'place'],
          ['City of the Elect', [], 'place'],
        ],
        c2p2: [
          ['Salt Lake City', [], 'place'],
          ['City of the Elect', ['City', 'Salt Lake City'], 'place'],
        ],
      },
    );
    const result = review(grouped(id, [['London', 'City', 'City of the Elect', 'Salt Lake City']]));
    expect(named(result, merge)).toEqual(['City of the Elect > Salt Lake City']);
  });

  it('joins a short name with the one entry the chapters also call by it, in a chapter both are in', () => {
    const yard = (later: string) =>
      book([['Scotland Yard sent a man.', 'The Yard was slow.'], [later]], {
        c1p1: [['Scotland Yard', [], 'group']],
        c1p2: [['Yard', [], 'group']],
        c2p1: [['Scotland Yard', later.includes('the Yard') ? ['Yard'] : [], 'group']],
      });
    const called = yard('Scotland Yard, the Yard to its men, again.');
    expect(named(called.review([]), called.merge)).toEqual(['Yard > Scotland Yard']);
    expect(named(called.review(grouped(called.id, [['Scotland Yard', 'Yard']])), called.merge)).toEqual(['Yard > Scotland Yard']);
    const uncalled = yard('Scotland Yard again.');
    expect(uncalled.review(grouped(uncalled.id, [['Scotland Yard', 'Yard']])).joins).toEqual([]);
  });

  it('reads a group over several people as the sets its names link', () => {
    const { id, review, merge } = book(
      [
        ['Sherlock Holmes read the card of Enoch J. Drebber. Joseph Stangerson, or Stangerson, was on the letters. Tobias Gregson came.'],
        ['Mr. Joseph Stangerson, whom they called Stangerson, was sought. Enoch Drebber was dead, said Sherlock Holmes.'],
        ['Elder Stangerson, or Stangerson, had a son. Brother Stangerson spoke.', 'Jefferson Hope loved Lucy Ferrier.'],
        ['Stangerson, the Secretary, was stabbed.'],
      ],
      {
        c1p1: [['Sherlock Holmes'], ['Enoch J. Drebber'], ['Joseph Stangerson', ['Stangerson']], ['Tobias Gregson']],
        c2p1: [['Mr. Joseph Stangerson', ['Stangerson']], ['Enoch Drebber'], ['Sherlock Holmes']],
        c3p1: [['Elder Stangerson', ['Stangerson']], ['Brother Stangerson']],
        c3p2: [['Jefferson Hope'], ['Lucy Ferrier']],
        c4p1: [['Stangerson', ['Secretary']]],
      },
    );
    const result = review([
      { ids: ['Sherlock Holmes', 'Mr. Joseph Stangerson', 'Elder Stangerson', 'Stangerson'].map(id), from: 2 },
      { ids: ['Sherlock Holmes', 'Enoch J. Drebber', 'Enoch Drebber'].map(id), from: 2 },
      ...grouped(id, [
        ['Tobias Gregson', 'Joseph Stangerson'],
        ['Enoch J. Drebber', 'Joseph Stangerson'],
        ['Sherlock Holmes', 'Jefferson Hope'],
        ['Brother Stangerson', 'Elder Stangerson', 'Stangerson'],
      ]),
    ]);
    // The bare surname is in two groups: it joins by the first that links it, and is no bridge from the son to "Brother Stangerson".
    expect(named(result, merge)).toEqual([
      'Mr. Joseph Stangerson > Joseph Stangerson',
      'Enoch Drebber > Enoch J. Drebber',
      'Stangerson > Joseph Stangerson',
    ]);
    expect(result.cast.find((entity) => entity.id === id('Brother Stangerson'))!.members).toEqual([id('Brother Stangerson')]);
    expect(result.blocked.filter((item) => item.id === id('Sherlock Holmes'))).toEqual([{ id: id('Sherlock Holmes'), reason: 'no-name-link' }]);
    expect(
      result.blocked.filter((item) => [id('Enoch J. Drebber'), id('Enoch Drebber')].includes(item.id) && item.reason === 'another-person'),
    ).toEqual([]);
  });

  it('joins a full name with and without its middle name whatever the review answered', () => {
    const drebber = book([['Enoch J. Drebber lay dead.'], ['Enoch Drebber was the man, said Holmes.']], {
      c1p1: [['Enoch J. Drebber']],
      c2p1: [['Enoch Drebber'], ['Holmes']],
    });
    expect(drebber.review([]).joins).toEqual([
      { member: 1, into: 0, chapter: 2, at: { passage: 'c2p1', offset: 0, text: 'Enoch Drebber' }, reveal: false },
    ]);
    const answered = drebber.review([{ ids: [drebber.id('Holmes'), 0, 1], from: 2 }]);
    expect(named(answered, drebber.merge)).toEqual(['Enoch Drebber > Enoch J. Drebber']);

    const initial = book([['Mary Ann Lee sang.'], ['Mary A. Lee wrote.']], { c1p1: [['Mary Ann Lee']], c2p1: [['Mary A. Lee']] });
    expect(initial.review([]).joins).toHaveLength(1);
    const others = book([['John A. Smith came.'], ['John B. Smith went.'], ['John Smith stayed.']], {
      c1p1: [['John A. Smith']],
      c2p1: [['John B. Smith']],
      c3p1: [['John Smith']],
    });
    expect(others.review([]).joins).toEqual([]);
    const listed = book([['Enoch J. Drebber met Enoch Drebber.']], { c1p1: [['Enoch J. Drebber'], ['Enoch Drebber']] });
    expect(listed.review([]).joins).toEqual([]);
    const pair = book([['Mr. Enoch Drebber came.'], ['Mrs. Enoch J. Drebber wept.']], {
      c1p1: [['Mr. Enoch Drebber']],
      c2p1: [['Mrs. Enoch J. Drebber']],
    });
    expect(pair.review([]).joins).toEqual([]);
  });

  it('leaves a full name and its longer form apart when the text names them side by side, even if no chapter lists both', () => {
    const adams = (chapter1: string) => book([[chapter1], ['John Adams read it.']], { c1p1: [['John Quincy Adams']], c2p1: [['John Adams']] });
    expect(adams('John Quincy Adams wrote to John Adams.').review([]).joins).toEqual([]);
    expect(adams('Mr. John Quincy Adams and his father, Mr. John Adams, dined.').review([]).joins).toEqual([]);
    expect(adams('John Quincy Adams wrote a letter.').review([]).joins).toHaveLength(1);
    expect(adams('John Quincy Adams, better known as John Adams, wrote.').review([]).joins).toHaveLength(1);
    const far = 'John Quincy Adams wrote a very long letter that night and sealed it, and in the morning it went by the first post to John Adams.';
    expect(adams(far).review([]).joins).toHaveLength(1);
    const senator = book([['John Quincy Adams wrote to John Adams.'], ['Senator John Quincy Adams sat.'], ['President John Adams read it.']], {
      c2p1: [['Senator John Quincy Adams']],
      c3p1: [['President John Adams']],
    });
    expect(senator.review([]).joins).toEqual([]);
  });
});

describe('reviewAiStep', () => {
  function threeBatches(reply: Parameters<typeof fakeStepContext>[1]) {
    const names = ['Jeff', 'Jefferson Hope', 'Pat', 'Patrick Burns', 'Liz', 'Liza Stone'];
    // Pad the descriptions so only two entries fit per request at the production context size.
    const description = 'x'.repeat(90_000);
    const { text, merge } = book([[names.join(' ')]], {
      c1p1: names.map((name) => [name, [], 'character', description]),
    });
    return fakeStepContext({ text: { book: text }, merge: { book: merge } }, reply);
  }

  it('reviews the cast on the careful slot and applies the answer', async () => {
    const { text, merge, id } = cabman('Holmes laughed.');
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () =>
      JSON.stringify({ groups: [{ ids: [id('Jeff'), id('Jefferson Hope')], from: 2 }] }),
    );
    const step = reviewAiStep();
    expect(step).toMatchObject({ id: 'review', version: 7, slot: 'careful', dependsOn: ['text', 'merge'] });
    expect(step.units(ctx)).toEqual([{ id: 'cast' }]);
    expect(step.fingerprint(ctx, { id: 'cast' })).toMatch(/^[0-9a-f]{64}$/);
    const result = await step.run(ctx, { id: 'cast' });
    expect(result).toMatchObject({ joins: [{ member: id('Jefferson Hope'), chapter: 2 }] });
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].effort).toBe('medium');
  });

  it('leaves the cast out after two answers with no groups', async () => {
    const { text, merge } = cabman('Holmes laughed.');
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => '{"answer": "none"}');
    await expect(reviewAiStep().run(ctx, { id: 'cast' })).rejects.toMatchObject({ reason: 'invalid-json' });
    expect(ctx.requests).toHaveLength(2);
  });

  it.each([
    ['truncated JSON', '{"groups":[{"ids":[2,3]},{"ids":[2,2]},', 4],
    ['output limit', new AiError('too-long'), 3],
    ['invalid provider JSON', new AiError('invalid-json'), 4],
  ] as const)('keeps both surrounding batches after %s and leaves the missing pair apart', async (_, failure, calls) => {
    const ctx = threeBatches(({ user }) => {
      if (user.startsWith('2 |')) return failure;
      const ids = user.startsWith('0 |') ? [0, 1] : [4, 5];
      return JSON.stringify({ groups: [{ ids }, { ids: [ids[0], ids[0]] }] });
    });
    const result = await reviewAiStep().run(ctx, { id: 'cast' });
    expect(ctx.requests).toHaveLength(calls);
    expect(result).toMatchObject({
      groups: [{ ids: [0, 1] }, { ids: [4, 5] }],
      cast: [{ members: [0, 1] }, { members: [2] }, { members: [3] }, { members: [4, 5] }],
    });
  });

  it('counts a valid empty answer as a reviewed batch even when every other batch fails', async () => {
    const ctx = threeBatches((_, index) => (index === 1 ? '{"groups":[]}' : new AiError('too-long')));
    const result = await reviewAiStep().run(ctx, { id: 'cast' });
    expect(result).toMatchObject({ groups: [], joins: [] });
    expect(ctx.requests).toHaveLength(3);
  });

  it('says its system text repeats only when the cast needs several requests', async () => {
    const ctx = threeBatches(() => '{"groups":[]}');
    await reviewAiStep().run(ctx, { id: 'cast' });
    expect(ctx.requests).toHaveLength(3);
    expect(ctx.requests.map((request) => (request as { cache?: unknown }).cache)).toEqual(
      Array.from({ length: 3 }, () => ({ prefix: 'system', key: 'story-guide.test' })),
    );
  });

  it('still leaves the review out when every batch fails', async () => {
    const ctx = threeBatches(() => new AiError('too-long'));
    await expect(reviewAiStep().run(ctx, { id: 'cast' })).rejects.toMatchObject({ code: 'too-long' });
    expect(ctx.requests).toHaveLength(3);
  });

  it.each([
    new AiJobPause('over-estimate'),
    new AiError('cancelled'),
    new AiError('provider-down'),
    new AiUnitSkipped('refused'),
    new AiUnitSkipped('filtered'),
    new Error('unexpected failure'),
  ])('propagates $message immediately even after a successful batch', async (error) => {
    const ctx = threeBatches((_, index) => (index === 0 ? '{"groups":[]}' : error));
    await expect(reviewAiStep().run(ctx, { id: 'cast' })).rejects.toBe(error);
    expect(ctx.requests).toHaveLength(2);
  });
});

describe('the saved public-domain review', () => {
  it('builds the lab cast from the saved reply, every join dated', async () => {
    const replay = await labReplay();
    const { merge, review, text } = replay;
    expect(readReviewAnswer(parseJsonReply(replay.lab.review.raw) ?? {})).toHaveLength(replay.lab.review.groups.length);
    const sets = (groups: number[][]) => groups.map((ids) => [...ids].sort((a, b) => a - b).join(',')).sort();
    const labFinal = replay.lab.final as { ids: number[] }[];
    // The lab joined "Elder Stangerson" with the bare "Stangerson" that is mostly his son, and left him apart from
    // "Brother Stangerson"; it also kept "Kemball" and "Heber C. Kemball" as two.
    const name = (id: number) => merge.entities[id].name;
    expect([186, 203, 204, 227, 228].map(name)).toEqual(['Brother Stangerson', 'Elder Stangerson', 'Kemball', 'Stangerson', 'Heber C. Kemball']);
    const expected = labFinal.map((entity) => entity.ids).filter((ids) => ![186, 203, 204, 227, 228].some((id) => ids.includes(id)));
    // The lab also joined the groups "Sacred Council" and "Council of Four", which are one body and share no whole name.
    expect([226, 233].map(name)).toEqual(['Sacred Council', 'Council of Four']);
    const kept = expected.filter((ids) => !ids.includes(226));
    expect(review.cast).toHaveLength(251);
    expect(sets(review.cast.map((entity) => entity.members))).toEqual(sets([...kept, [186, 203], [204, 228], [227], [226], [233]]));
    expect(review.groups.map((group) => [group.ids, group.from])).toEqual(replay.lab.review.groups.map((group) => [group.ids, group.from]));

    const order = passageOrder(text);
    expect(review.joins).toHaveLength(12);
    // Watson is one entry from the passage that first says "Dr. Watson", not from chapter VI.
    expect(review.joins.find((join) => name(join.member) === 'Watson')).toMatchObject({
      into: 28,
      chapter: 1,
      at: { passage: 'c1p2', text: 'Dr. Watson' },
    });
    expect(review.joins.filter((join) => join.reveal)).toHaveLength(0);
    for (const join of review.joins) {
      const sighting = firstSighting(merge.entities[join.member], order);
      const into = firstSighting(merge.entities[join.into], order);
      const later = order.get(sighting.passage)! >= order.get(into.passage)! ? sighting : into;
      expect(order.get(join.at.passage)).toBeGreaterThanOrEqual(order.get(later.passage)!);
    }
    expect(review.blocked).toEqual([
      { id: 156, reason: 'shared-surname' },
      { id: 163, reason: 'shared-surname' },
      { id: 202, reason: 'honorific' },
      { id: 203, reason: 'another-person' },
      { id: 227, reason: 'another-person' },
      { id: 226, reason: 'no-name-link' },
      { id: 233, reason: 'no-name-link' },
    ]);
  });
});

it('keeps a French title on its own out of a review join even with identical upstream cast entries', async () => {
  const { text, merge } = book([['Mme. On attend Mme Caron.']], { c1p1: [['Mme'], ['Mme Caron']] });
  const step = reviewAiStep();
  const inputs = { text: { book: text }, merge: { book: merge } };
  const ctx = (language: string) => fakeStepContext(inputs, () => '{"groups":[{"ids":[0,1]}]}', { text: { language } as BookFileTextRow });
  const unit = { id: 'cast' };
  const en = ctx('en');
  const fr = ctx('fr');
  expect(await step.run(en, unit)).toMatchObject({ cast: [{ members: [0, 1] }] });
  expect(await step.run(fr, unit)).toMatchObject({ blocked: [{ id: 0, reason: 'honorific' }] });
  expect(step.fingerprint(fr, unit)).not.toBe(step.fingerprint(en, unit));
  expect(step.fingerprint(ctx('es'), unit)).toBe(step.fingerprint(en, unit));
});

it('keeps co-present French characters with distinct surname particles apart when the model joins them', () => {
  const { text, merge } = book([['Luc de La Perrière retrouve Luc Perrière, son voisin.']], {
    c1p1: [['Luc de La Perrière'], ['Luc Perrière']],
  });
  const result = applyReview(reviewGroups([{ ids: [0, 1] }], merge, text), merge, text, storyLexicon('fr'));
  expect(result.cast.map((person) => person.members)).toEqual([[0], [1]]);
  expect(result.blocked).toEqual([{ id: 1, reason: 'another-person' }]);
});

it('keeps a particle difference conservative in one passage and permits an explicit cross-passage join', () => {
  const french = storyLexicon('fr');
  const same = book([['Charles de Montfort signe aussi Charles Montfort.']], { c1p1: [['Charles de Montfort'], ['Charles Montfort']] });
  const review = applyReview(reviewGroups([{ ids: [0, 1] }], same.merge, same.text), same.merge, same.text, french);
  expect(review.cast.map(({ members }) => members)).toEqual([[0], [1]]);

  const later = book([['Charles de Montfort cache sa signature.'], ['Charles Montfort montre sa signature : il se nomme Charles de Montfort.']], {
    c1p1: [['Charles de Montfort']],
    c2p1: [['Charles Montfort']],
  });
  const reveal = applyReview(reviewGroups([{ ids: [0, 1], from: 2 }], later.merge, later.text), later.merge, later.text, french);
  expect(reveal.cast.map(({ members }) => members)).toEqual([[0, 1]]);
  expect(reveal.joins).toMatchObject([{ chapter: 2, at: { passage: 'c2p1', offset: 0 } }]);
});
