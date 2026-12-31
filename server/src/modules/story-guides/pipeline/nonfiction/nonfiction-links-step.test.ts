import { createHash } from 'crypto';

import {
  STORY_GUIDE_LINK_TYPES,
  STORY_GUIDE_NONFICTION_TIE_TYPES,
  STORY_GUIDE_SUBKIND_KINDS,
  STORY_GUIDE_TIE_TYPES,
  storyGuideTieType,
  type StoryGuideSubkind,
} from '@bookorbit/types';

import { nameKey } from '../name-text';
import { TIES_SCHEMA, TIES_SYSTEM } from '../ties-step';
import { fakeStepContext } from '../step-context.testing';
import { ESSAY_BLOCKS, essayCast, type EssayCast } from './nonfiction-book.testing';
import { nonFictionLexicon } from './nonfiction-lexicon';
import {
  LINK_CUE_REACH,
  LINK_QUOTE_MAX_WORDS,
  NON_FICTION_LINKS_SYSTEM,
  NON_FICTION_TIE_ENDS,
  checkNonFictionLinks,
  nonFictionLinkMinor,
  nonFictionLinkable,
  nonFictionLinksAiStep,
  nonFictionLinksCast,
  nonFictionLinksRequest,
  readNonFictionLinksAnswer,
  type NonFictionLinksBook,
  type NonFictionLinksResult,
} from './nonfiction-links-step';
import type { NonFictionTiesResult } from './nonfiction.types';

type Relation = { a: string; type: string; b: string; quote: string };

function check(
  cast: EssayCast,
  passageId: string,
  relations: unknown[],
  language = 'en',
  book: Omit<NonFictionLinksBook, 'placement'> = {},
): NonFictionLinksResult {
  const passage = cast.text.passages.find((item) => item.id === passageId)!;
  const placement = cast.merge.placement[passageId];
  return checkNonFictionLinks(
    relations,
    passage,
    nonFictionLinksCast(cast.names.get(passageId)!, { placement, ...book }),
    placement,
    nonFictionLexicon(language),
    cast.text.noteRanges[passageId] ?? [],
  );
}

type HandEntry = { name: string; aliases?: string[]; subkind: StoryGuideSubkind };

/** A passage and its entries written by hand, each entry its own entity, so that no other step's checks decide what these tests see. */
function handCast(blocks: readonly string[], entries: readonly HandEntry[]) {
  const names = {
    entries: entries.map((entry) => ({
      name: entry.name,
      aliases: entry.aliases ?? [],
      kind: STORY_GUIDE_SUBKIND_KINDS[entry.subkind],
      what: '',
      at: {},
      subkind: entry.subkind,
    })),
  };
  const placement = Object.fromEntries(
    entries.flatMap((entry, index) => [entry.name, ...(entry.aliases ?? [])].map((name) => [nameKey(name), index])),
  );
  const id = (name: string) => placement[nameKey(name)];
  const run = (relations: unknown[], book: Omit<NonFictionLinksBook, 'placement'> = {}) =>
    checkNonFictionLinks(relations, { id: 'c1p1', text: blocks.join('\n') }, nonFictionLinksCast(names, { placement, ...book }), placement);
  return { names, placement, id, run };
}

/** An invented pamphlet war over trade, for the wordings the essay does not have. */
const TRADE = handCast(
  [
    'Chapter One',
    'The struggle between free trade and protection filled the century. It was not free trade that the towns wanted, but protection.',
    'Arthur Penn: The Open Market. The Closed Harbour of Miss Ruth Hale answered him. Penn, in a mood of triumph, sent her his Open Market. ' +
      "Hale's praise shaped The Open Market in its second printing. Dunmore lived in Leeds for ten years.",
    'The contrast, as every merchant of the old ports knew, lay elsewhere: mercantilism and physiocracy were taught together. ' +
      'Mercantilism, unlike physiocracy, prized bullion. Penn, unlike Hale, prized neither.',
    'A tariff is not a part of any customs union. A tariff is not only a part of the customs union but its heart. ' +
      'The tariff as a part of the customs union is hardly known. Penn was never a member of the Trade League.',
  ],
  [
    { name: 'Arthur Penn', aliases: ['Penn'], subkind: 'person' },
    { name: 'The Open Market', aliases: ['Open Market'], subkind: 'work' },
    { name: 'Ruth Hale', aliases: ['Hale'], subkind: 'person' },
    { name: 'The Closed Harbour', subkind: 'work' },
    { name: 'free trade', subkind: 'concept' },
    { name: 'protection', subkind: 'concept' },
    { name: 'mercantilism', subkind: 'school' },
    { name: 'physiocracy', subkind: 'school' },
    { name: 'tariff', subkind: 'term' },
    { name: 'customs union', subkind: 'concept' },
    { name: 'Trade League', subkind: 'organisation' },
    { name: 'Dunmore', subkind: 'person' },
    { name: 'Leeds', subkind: 'place' },
  ],
);

/** Chapter one of the essay with its entries written by hand. */
const HABITS = handCast(ESSAY_BLOCKS[0], [
  { name: 'habit loop', subkind: 'term' },
  { name: 'Clara Dunmore', aliases: ['Dunmore'], subkind: 'person' },
  { name: 'The Quiet Engine', subkind: 'work' },
  { name: 'Harrow College', subkind: 'organisation' },
  { name: 'Peter Vance', aliases: ['Vance'], subkind: 'person' },
  { name: 'willpower', subkind: 'concept' },
  { name: 'Stoics', subkind: 'school' },
]);

const GOOD_ONE: Relation[] = [
  { a: 'Clara Dunmore', type: 'studies_at', b: 'Harrow College', quote: 'Dunmore studied at Harrow College' },
  { a: 'Peter Vance', type: 'teaches', b: 'Clara Dunmore', quote: 'she was a pupil of Peter Vance' },
  { a: 'Clara Dunmore', type: 'wrote', b: 'The Quiet Engine', quote: 'described by Clara Dunmore in her essay The Quiet Engine' },
  { a: 'Peter Vance', type: 'argues_against', b: 'willpower', quote: 'Vance rejected the doctrine of willpower' },
  { a: 'willpower', type: 'contrasts_with', b: 'habit loop', quote: 'A habit loop, unlike willpower, needs no effort' },
];
const GOOD_TWO: Relation[] = [
  { a: 'keystone habit', type: 'example_of', b: 'habit loop', quote: 'A keystone habit is an example of a habit loop' },
  { a: 'Vance', type: 'member_of', b: 'Reform Society', quote: 'Vance was a member of the Reform Society' },
  { a: 'Dunmore', type: 'founded', b: 'Reform Society', quote: 'the Reform Society, which Dunmore founded in Leeds' },
  { a: 'Dunmore', type: 'lives_at', b: 'Leeds', quote: 'Dunmore lived in Leeds for ten years' },
];

describe('non-fiction links prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(createHash('sha256').update(NON_FICTION_LINKS_SYSTEM).digest('hex').slice(0, 16)).toBe('c670e7d848654982');
  });

  it('offers the literal tie types and the link vocabulary, and no love, friendship or ownership type', () => {
    expect(NON_FICTION_LINKS_SYSTEM).not.toBe(TIES_SYSTEM);
    for (const type of STORY_GUIDE_NONFICTION_TIE_TYPES) expect(NON_FICTION_LINKS_SYSTEM).toContain(`- ${type}: `);
    for (const info of STORY_GUIDE_LINK_TYPES) expect(NON_FICTION_LINKS_SYSTEM).toContain(`- ${info.type}: `);
    const offered = new Set<string>([...STORY_GUIDE_NONFICTION_TIE_TYPES, ...STORY_GUIDE_LINK_TYPES.map((info) => info.type)]);
    for (const info of STORY_GUIDE_TIE_TYPES) {
      if (!offered.has(info.type)) expect(NON_FICTION_LINKS_SYSTEM).not.toContain(info.type);
    }
  });

  it('lets a tie type join only ends the shared registry allows for it', () => {
    for (const type of STORY_GUIDE_NONFICTION_TIE_TYPES) {
      const registry = storyGuideTieType(type)!;
      const ends = NON_FICTION_TIE_ENDS[type];
      for (const subkind of ends.from) expect(registry.from).toContain(STORY_GUIDE_SUBKIND_KINDS[subkind]);
      for (const subkind of ends.to) expect(registry.to).toContain(STORY_GUIDE_SUBKIND_KINDS[subkind]);
    }
  });

  it('sends the passage and its entries with their subkinds, under the story ties schema', () => {
    const entries = nonFictionLinksCast(TRADE.names);
    expect(nonFictionLinksRequest('The passage.', entries)).toEqual({
      system: NON_FICTION_LINKS_SYSTEM,
      user:
        'Passage:\nThe passage.\n\nEntries:\nArthur Penn (person), also Penn\nThe Open Market (work), also Open Market\nRuth Hale (person), also Hale\n' +
        'The Closed Harbour (work)\nfree trade (concept)\nprotection (concept)\nmercantilism (school)\nphysiocracy (school)\ntariff (term)\n' +
        'customs union (concept)\nTrade League (organisation)\nDunmore (person)\nLeeds (place)',
      schema: TIES_SCHEMA,
      maxOutputTokens: 6000,
      effort: 'medium',
    });
  });

  it('reads the relations, an empty list included, and nothing else', () => {
    expect(readNonFictionLinksAnswer({ relations: [] })).toEqual([]);
    expect(readNonFictionLinksAnswer({ links: [] })).toBeNull();
  });
});

describe('checkNonFictionLinks', () => {
  const cast = essayCast();
  const id = cast.id;

  it('keeps a literal tie with its quote, and a link apart from the ties', () => {
    const one = check(cast, 'c1p1', GOOD_ONE);
    expect(one.dropped).toEqual([]);
    expect(one.droppedLinks).toEqual([]);
    expect(one.narrator).toBeNull();
    expect(one.kept.map((tie) => [tie.a, tie.type, tie.b, tie.aEntity, tie.bEntity, tie.evidence])).toEqual([
      ['Clara Dunmore', 'studies_at', 'Harrow College', id('Clara Dunmore'), id('Harrow College'), 'quote'],
      ['Peter Vance', 'teaches', 'Clara Dunmore', id('Peter Vance'), id('Clara Dunmore'), 'quote'],
    ]);
    expect(one.links.map((link) => [link.a, link.type, link.b, link.evidence])).toEqual([
      ['Clara Dunmore', 'wrote', 'The Quiet Engine', 'quote'],
      ['Peter Vance', 'argues_against', 'willpower', 'quote'],
      ['willpower', 'contrasts_with', 'habit loop', 'quote'],
    ]);
    const two = check(cast, 'c2p1', GOOD_TWO);
    expect(two.dropped).toEqual([]);
    expect(two.droppedLinks).toEqual([]);
    expect(two.kept.map((tie) => tie.type)).toEqual(['member_of', 'lives_at']);
    expect(two.links.map((link) => link.type)).toEqual(['example_of', 'founded']);
  });

  it('keeps every quote as exact words of the passage', () => {
    const passage = cast.text.passages[0];
    const one = check(cast, 'c1p1', [{ ...GOOD_ONE[0], quote: 'dunmore   STUDIED at harrow college' }, ...GOOD_ONE.slice(1)]);
    for (const item of [...one.kept, ...one.links]) {
      expect(passage.text.slice(item.quote.offset, item.quote.offset + item.quote.text.length)).toBe(item.quote.text);
    }
    expect(one.kept[0].quote.text).toBe('Dunmore studied at Harrow College');
  });

  it('never keeps a tie type outside the list, whatever the passage says', () => {
    const quote = 'she was a pupil of Peter Vance';
    const result = check(
      cast,
      'c1p1',
      ['enemy_of', 'friend_of', 'ancestor_of', 'loves', 'owns', 'bonded_to', 'admires', ''].map((type) => ({
        a: 'Peter Vance',
        type,
        b: 'Clara Dunmore',
        quote,
      })),
    );
    expect(result.kept).toEqual([]);
    expect(result.links).toEqual([]);
    expect(result.dropped.map((item) => item.reason)).toEqual(Array(8).fill('type not on the list'));
    expect(result.droppedLinks).toEqual([]);
  });

  it('drops a name that is not among the entries, and a relation of an entry with itself', () => {
    const result = check(cast, 'c1p1', [
      { a: 'Aristotle', type: 'teaches', b: 'Clara Dunmore', quote: 'she was a pupil of Peter Vance' },
      { a: 'Tobias Kern', type: 'wrote', b: 'The Quiet Engine', quote: 'her essay The Quiet Engine' },
      { a: 'Dunmore', type: 'teaches', b: 'Clara Dunmore', quote: 'she was a pupil of Peter Vance' },
      { a: 'habit loop', type: 'contrasts_with', b: 'Habit Loop', quote: 'A habit loop, unlike willpower' },
      'not an object',
      null,
    ]);
    expect(result.kept).toEqual([]);
    expect(result.links).toEqual([]);
    expect(result.dropped.map((item) => [item.a, item.reason])).toEqual([
      ['Aristotle', 'name not in the cast'],
      ['Clara Dunmore', 'points at itself'],
      ['', 'type not on the list'],
      ['', 'type not on the list'],
    ]);
    expect(result.droppedLinks.map((item) => [item.a, item.reason])).toEqual([
      ['Tobias Kern', 'name not in the cast'],
      ['habit loop', 'points at itself'],
    ]);
  });

  it('drops a quote the passage does not hold', () => {
    const result = check(cast, 'c1p1', [
      { ...GOOD_ONE[0], quote: 'Dunmore read philosophy at Harrow College for three years' },
      { ...GOOD_ONE[2], quote: '' },
      { ...GOOD_ONE[3], quote: 'rejected' },
    ]);
    expect(result.dropped.map((item) => item.reason)).toEqual(['quote not in the passage']);
    expect(result.droppedLinks.map((item) => item.reason)).toEqual(['quote not in the passage', 'quote not in the passage']);
    expect(result.kept).toEqual([]);
    expect(result.links).toEqual([]);
  });

  it('drops a quote that lies in a footnote', () => {
    const noted = essayCast({
      c1p1: [
        { name: 'Tobias Kern', aliases: ['Kern'], subkind: 'person' },
        { name: 'Notes on Routine', subkind: 'work' },
        { name: 'Clara Dunmore', subkind: 'person' },
      ],
      c2p1: [],
    });
    const passage = noted.text.passages[0];
    const entries = nonFictionLinksCast({
      entries: [
        { name: 'Tobias Kern', aliases: [], kind: 'character', what: '', at: {}, subkind: 'person' },
        { name: 'Notes on Routine', aliases: [], kind: 'object', what: '', at: {}, subkind: 'work' },
      ],
    });
    const relation = { a: 'Tobias Kern', type: 'wrote', b: 'Notes on Routine', quote: 'See Tobias Kern, Notes on Routine' };
    const placement = { 'tobias kern': 0, 'notes on routine': 1 };
    const inNote = checkNonFictionLinks([relation], passage, entries, placement, nonFictionLexicon('en'), noted.text.noteRanges.c1p1);
    expect(inNote.links).toEqual([]);
    expect(inNote.droppedLinks).toEqual([{ ...relation, reason: 'quote not in the passage', detail: 'quote inside a note' }]);
    const noNotes = checkNonFictionLinks([relation], passage, entries, placement, nonFictionLexicon('en'), []);
    expect(noNotes.droppedLinks.map((item) => item.reason)).toEqual(['type not shown by the quote']);
  });

  it('drops a quote that runs across paragraphs or far past the words asked for, where naming both ends and a cue shows nothing', () => {
    const across = check(cast, 'c1p1', [
      {
        a: 'Peter Vance',
        type: 'argues_against',
        b: 'willpower',
        quote: 'Vance rejected the doctrine of willpower, which the Stoics had taught. Willpower is called here',
      },
    ]);
    expect(across.links).toEqual([]);
    expect(across.droppedLinks.map((item) => [item.reason, item.detail])).toEqual([['type not shown by the quote', 'quote too long']]);

    const sentence = `Vance rejected ${Array.from({ length: LINK_QUOTE_MAX_WORDS }, () => 'old').join(' ')} doctrine of willpower.`;
    const passage = { id: 'c1p1', text: `Chapter One\n${sentence}` };
    const run = (quote: string) =>
      checkNonFictionLinks(
        [{ a: 'Peter Vance', type: 'argues_against', b: 'willpower', quote }],
        passage,
        nonFictionLinksCast(cast.names.get('c1p1')!),
        cast.merge.placement.c1p1,
      );
    expect(run('Vance rejected old').links).toHaveLength(1);
    const long = run(sentence);
    expect(long.links).toEqual([]);
    expect(long.droppedLinks.map((item) => item.detail)).toEqual(['quote too long']);
  });

  it('needs both ends named in the sentence of the quote, or at least in its block', () => {
    const result = check(cast, 'c1p1', [
      { a: 'Peter Vance', type: 'argues_against', b: 'Stoics', quote: 'rejected the doctrine of willpower' },
      { a: 'Clara Dunmore', type: 'argues_against', b: 'willpower', quote: 'Vance rejected the doctrine of willpower' },
      { a: 'Clara Dunmore', type: 'argues_against', b: 'habit loop', quote: 'Vance rejected the doctrine of willpower' },
      { a: 'Stoics', type: 'builds_on', b: 'habit loop', quote: 'By a "habit loop" I mean a cue' },
    ]);
    expect(result.links.map((link) => [link.a, link.b, link.evidence])).toEqual([
      ['Peter Vance', 'Stoics', 'quote'],
      ['Clara Dunmore', 'willpower', 'paragraph'],
    ]);
    expect(result.droppedLinks.map((item) => [item.a, item.b, item.reason])).toEqual([
      ['Clara Dunmore', 'habit loop', 'a side is not named near the quote'],
      ['Stoics', 'habit loop', 'a side is not named near the quote'],
    ]);
  });

  it('keeps a tie only when the sentence of its quote names both ends, since a client shows it as a fact', () => {
    const result = check(cast, 'c1p1', [
      { a: 'Peter Vance', type: 'teaches', b: 'Clara Dunmore', quote: 'which the Stoics had taught' },
      { a: 'Peter Vance', type: 'teaches', b: 'Clara Dunmore', quote: 'she was a pupil of Peter Vance' },
    ]);
    expect(result.kept.map((tie) => [tie.a, tie.b, tie.quote.text, tie.evidence])).toEqual([
      ['Peter Vance', 'Clara Dunmore', 'she was a pupil of Peter Vance', 'quote'],
    ]);
    expect(result.dropped.map((item) => [item.quote, item.reason])).toEqual([['which the Stoics had taught', 'a side is not named near the quote']]);
  });

  it('drops a relation whose ends are not of the subkinds its type allows', () => {
    const result = check(cast, 'c1p1', [
      { a: 'Peter Vance', type: 'founded', b: 'willpower', quote: 'Vance rejected the doctrine of willpower' },
      { a: 'Clara Dunmore', type: 'studies_at', b: 'Peter Vance', quote: 'she was a pupil of Peter Vance' },
      { a: 'Harrow College', type: 'teaches', b: 'Clara Dunmore', quote: 'Dunmore studied at Harrow College' },
      { a: 'Peter Vance', type: 'contrasts_with', b: 'willpower', quote: 'Vance rejected the doctrine of willpower' },
    ]);
    expect(result.kept).toEqual([]);
    expect(result.links).toEqual([]);
    for (const item of [...result.dropped, ...result.droppedLinks]) {
      expect(item).toMatchObject({ reason: 'type not shown by the quote', detail: 'ends do not fit the type' });
    }
    expect(result.dropped).toHaveLength(2);
    expect(result.droppedLinks).toHaveLength(2);
  });

  it('drops a relation whose quote holds no word for its type besides the names', () => {
    const result = check(cast, 'c1p1', [
      { a: 'Clara Dunmore', type: 'works_for', b: 'Harrow College', quote: 'Dunmore studied at Harrow College' },
      { a: 'Peter Vance', type: 'builds_on', b: 'willpower', quote: 'Vance rejected the doctrine of willpower' },
      { a: 'Clara Dunmore', type: 'founded', b: 'Stoics', quote: 'Vance rejected the doctrine of willpower, which the Stoics had taught' },
    ]);
    expect(result.dropped).toEqual([
      {
        a: 'Clara Dunmore',
        type: 'works_for',
        b: 'Harrow College',
        quote: 'Dunmore studied at Harrow College',
        reason: 'type not shown by the quote',
      },
    ]);
    expect(result.droppedLinks.map((item) => [item.type, item.reason, item.detail])).toEqual([
      ['builds_on', 'type not shown by the quote', undefined],
      ['founded', 'type not shown by the quote', undefined],
    ]);
  });

  it('does not take a cue from a name: a society called "Reform Members" is no membership', () => {
    const named = essayCast(
      {
        c1p1: [
          { name: 'Clara Dunmore', aliases: ['Dunmore'], subkind: 'person' },
          { name: 'Members Club', subkind: 'organisation' },
        ],
      },
      undefined,
      [['Clara Dunmore walked past the Members Club every day.']],
    );
    const result = check(named, 'c1p1', [
      { a: 'Clara Dunmore', type: 'member_of', b: 'Members Club', quote: 'Clara Dunmore walked past the Members Club' },
    ]);
    expect(result.kept).toEqual([]);
    expect(result.dropped[0].reason).toBe('type not shown by the quote');
  });

  describe('ties a sentence states by where the two stand', () => {
    const people = ['Hugh Dale of Leeds', 'Hugh Marsh', 'Ann Dale', 'Tom Marsh', 'Edwin Hale', 'Bess'];
    const tie = (text: string, a: string, type: string, b: string, quote = text) => {
      const cast = essayCast(
        {
          c1p1: [
            ...people.filter((name) => text.includes(name)).map((name) => ({ name, subkind: 'person' })),
            ...['Leeds', 'Ferrol', 'Gate House'].filter((name) => text.includes(name)).map((name) => ({ name, subkind: 'place' })),
            ...['Wool Company', 'River Watch'].filter((name) => text.includes(name)).map((name) => ({ name, subkind: 'organisation' })),
          ],
        },
        undefined,
        [[text]],
      );
      const result = check(cast, 'c1p1', [{ a, type, b, quote }]);
      return result.kept.length > 0 ? 'kept' : (result.dropped[0].rule ?? result.dropped[0].detail ?? result.dropped[0].reason);
    };

    it('keeps a tie of family the sentence states of the two, whoever is named first', () => {
      expect(tie("Hugh Marsh's wife, Ann Dale, kept the books.", 'Ann Dale', 'spouse_of', 'Hugh Marsh')).toBe('kept');
      expect(tie('Ann Dale, who married Hugh Marsh, kept the books.', 'Ann Dale', 'spouse_of', 'Hugh Marsh')).toBe('kept');
      expect(tie('Hugh Marsh and his brother Edwin Hale came.', 'Hugh Marsh', 'sibling_of', 'Edwin Hale')).toBe('kept');
      expect(tie('Hugh Marsh, the miller, lost his wife Bess that year.', 'Hugh Marsh', 'spouse_of', 'Bess')).toBe('kept');
      expect(tie('Ann Dale had two sons, Edwin Hale and Bess, and a mill.', 'Ann Dale', 'parent_of', 'Edwin Hale')).toBe('kept');
      expect(tie('Edwin Hale was the second son of Ann Dale.', 'Ann Dale', 'parent_of', 'Edwin Hale')).toBe('kept');
      expect(tie('Ann Dale had two sons, Edwin Hale and Bess.', 'Ann Dale', 'parent_of', 'Bess')).toBe('kept');
      expect(tie('Ann Dale was betrothed to Edwin Hale.', 'Ann Dale', 'betrothed_to', 'Edwin Hale')).toBe('kept');
    });

    it('tells two of one surname apart by the rest of their names', () => {
      expect(tie("Hugh Marsh's son Tom Marsh came.", 'Hugh Marsh', 'parent_of', 'Tom Marsh')).toBe('kept');
      expect(tie('Marsh left his son Tom Marsh a mill, said Hugh Marsh.', 'Hugh Marsh', 'parent_of', 'Tom Marsh')).toBe(
        'family not stated of the two',
      );
    });

    it.each([
      ['of someone in between', "Hugh Marsh's brother's wife, Ann Dale, came.", 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
      ['by marriage only', "Hugh Marsh's brother-in-law, Edwin Hale, came.", 'Hugh Marsh', 'sibling_of', 'Edwin Hale'],
      ['of the one before in a list', "Hugh Marsh's brother Edwin Hale and Ann Dale came.", 'Hugh Marsh', 'sibling_of', 'Ann Dale'],
      ['of an unnamed other', 'Hugh Marsh served the duke and his son Edwin Hale.', 'Hugh Marsh', 'parent_of', 'Edwin Hale'],
      ['of a priest who wed two others', 'Hugh Marsh married Ann Dale to Edwin Hale.', 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
      [
        'of the one the sentence speaks of first',
        'Edwin Hale wrote to Hugh Marsh about his brother Tom Marsh.',
        'Hugh Marsh',
        'sibling_of',
        'Tom Marsh',
      ],
      ['of someone called he', 'He wrote to Hugh Marsh about his wife Bess.', 'Hugh Marsh', 'spouse_of', 'Bess'],
      ['of a wife lost before another clause', 'When Hugh Marsh lost his wife, Ann Dale kept the mill.', 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
      [
        'of a son who died before another clause',
        "After the death of Hugh Marsh's son, Edwin Hale took the mill.",
        'Hugh Marsh',
        'parent_of',
        'Edwin Hale',
      ],
      ['of another of the same surname', 'Tom Marsh came when Hugh Marsh married Ann Dale.', 'Tom Marsh', 'spouse_of', 'Ann Dale'],
      ['by a likeness', 'Edwin Hale was like a son of Ann Dale.', 'Ann Dale', 'parent_of', 'Edwin Hale'],
      ['that never was', 'Hugh Marsh never married Ann Dale.', 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
      ['that is denied before it is told', "It is not Hugh Marsh's son Edwin Hale who came.", 'Hugh Marsh', 'parent_of', 'Edwin Hale'],
      ['by a word for something else', 'Hugh Marsh fathered a plan with Ann Dale.', 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
    ])('drops a tie of family %s', (_, text, a, type, b) => {
      expect(tie(text, a, type, b)).toBe('family not stated of the two');
    });

    it('keeps a tie of family told with "he" or "his" where only one of the two can be meant', () => {
      const text =
        'There was a man called Hugh Marsh in Leeds.[1] He had a wife called Bess and two children called Tom Marsh and Edwin Hale; and he owned a mill.';
      expect(tie(text, 'Hugh Marsh', 'spouse_of', 'Bess', 'He had a wife called Bess')).toBe('kept');
      expect(tie(text, 'Bess', 'spouse_of', 'Hugh Marsh', 'He had a wife called Bess')).toBe('kept');
      expect(tie(text, 'Hugh Marsh', 'parent_of', 'Edwin Hale', 'two children called')).toBe('kept');
      expect(tie('Hugh Marsh grew rich, for in 1475 he married Ann Dale, a widow.', 'Hugh Marsh', 'spouse_of', 'Ann Dale')).toBe('kept');
      const named = 'Hugh Marsh was rich. We know from his will that he had a wife named Bess, and two daughters, Ann Dale and Edwin Hale.';
      expect(tie(named, 'Hugh Marsh', 'parent_of', 'Ann Dale', 'two daughters, Ann Dale')).toBe('kept');
      expect(
        tie('Hugh Marsh grew up in Leeds. His father, Edwin Hale, was a miller.', 'Edwin Hale', 'parent_of', 'Hugh Marsh', 'His father, Edwin Hale'),
      ).toBe('kept');
    });

    it('says that a tie told with a pronoun is not all in the sentence of its quote', () => {
      const hand = handCast(
        ['Hugh Marsh was rich. He had a wife called Bess.'],
        [
          { name: 'Hugh Marsh', subkind: 'person' },
          { name: 'Bess', subkind: 'person' },
        ],
      );
      const result = hand.run([{ a: 'Hugh Marsh', type: 'spouse_of', b: 'Bess', quote: 'He had a wife called Bess' }]);
      expect(result.kept).toMatchObject([{ evidence: 'paragraph', quote: { text: 'He had a wife called Bess' } }]);
    });

    it.each([
      ['two could be meant', 'Hugh Marsh met Edwin Hale. He had a wife called Bess.', 'Hugh Marsh', 'spouse_of', 'Bess'],
      ['a title hides nobody', 'Hugh Marsh met Mr. Edwin Hale. He had a wife called Bess.', 'Edwin Hale', 'spouse_of', 'Bess'],
      ['a step-son is told', 'Hugh Marsh was rich. His step-son Edwin Hale was not.', 'Hugh Marsh', 'parent_of', 'Edwin Hale'],
      ['a stepson is told', 'Hugh Marsh was rich. His stepson Edwin Hale was not.', 'Hugh Marsh', 'parent_of', 'Edwin Hale'],
      ['a godson is told', 'Hugh Marsh was rich. His godson, Edwin Hale, was not.', 'Hugh Marsh', 'parent_of', 'Edwin Hale'],
      ['an adopted son is told', 'Hugh Marsh was rich. His adopted son, Edwin Hale, was not.', 'Hugh Marsh', 'parent_of', 'Edwin Hale'],
      ['a brother-in-law is told', 'Hugh Marsh was rich. His brother-in-law, Edwin Hale, was not.', 'Hugh Marsh', 'sibling_of', 'Edwin Hale'],
      ['it is denied', 'Hugh Marsh was rich. He never married Ann Dale.', 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
      ['it is a report', 'Hugh Marsh was rich. It was rumoured that he had a wife called Bess.', 'Hugh Marsh', 'spouse_of', 'Bess'],
      ['it is a guess', 'Hugh Marsh was rich. Perhaps he married Ann Dale.', 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
      ['it is a report, told after', 'Hugh Marsh was rich. He married Ann Dale, or so it was rumoured.', 'Hugh Marsh', 'spouse_of', 'Ann Dale'],
      ['it is a guess, told after', 'Hugh Marsh was rich. He had a wife called Bess, perhaps.', 'Hugh Marsh', 'spouse_of', 'Bess'],
      ['it is a likeness', 'Hugh Marsh was rich. He was like his father Edwin Hale.', 'Edwin Hale', 'parent_of', 'Hugh Marsh'],
      ['someone else says it', "Hugh Marsh was rich. They cried: 'He had a wife called Bess.'", 'Hugh Marsh', 'spouse_of', 'Bess'],
    ])('drops a tie of family told with a pronoun when %s', (_, text, a, type, b) => {
      const quote = text.split(/(?<=[^r]\.) /u).at(-1);
      expect(tie(text, a, type, b, quote)).toMatch(/family not stated of the two|a side is not named near the quote/u);
    });

    it('turns a parent and a child given the wrong way round, once for the same words, and no other tie', () => {
      const cast = essayCast({ c1p1: ['Ann Dale', 'Edwin Hale'].map((name) => ({ name, subkind: 'person' as const })) }, undefined, [
        ['Edwin Hale was the son of Ann Dale.'],
      ]);
      const quote = 'Edwin Hale was the son of Ann Dale';
      const wrong = { a: 'Edwin Hale', type: 'parent_of', b: 'Ann Dale', quote };
      const right = { a: 'Ann Dale', type: 'parent_of', b: 'Edwin Hale', quote };
      const [parent, child] = [cast.id('Ann Dale'), cast.id('Edwin Hale')];
      expect(check(cast, 'c1p1', [wrong]).kept).toMatchObject([{ a: 'Ann Dale', b: 'Edwin Hale', aEntity: parent, bEntity: child, reversed: true }]);
      for (const relations of [
        [wrong, right],
        [right, wrong],
      ]) {
        const both = check(cast, 'c1p1', relations);
        expect(both.kept).toHaveLength(1);
        expect(both.kept[0]).not.toHaveProperty('reversed');
        expect(both.dropped).toEqual([{ ...wrong, reason: 'type not shown by the quote', rule: 'already kept from the same words' }]);
      }
    });

    it.each([
      ['guess', 'Perhaps Edwin Hale was the son of Ann Dale.', 'Edwin Hale was the son of Ann Dale'],
      ['report', 'Edwin Hale was the son of Ann Dale, it was said.', 'Edwin Hale was the son of Ann Dale'],
      ['cry', "They cried: 'Edwin Hale is the son of Ann Dale.'", 'Edwin Hale is the son of Ann Dale'],
    ])('turns no parent and child that only a %s makes so', (_, text, quote) => {
      expect(tie(text, 'Edwin Hale', 'parent_of', 'Ann Dale', quote)).toBe('family not stated of the two');
    });

    it('turns them after a doubt of the sentence before, which a note mark ends', () => {
      const text = 'Perhaps Hugh Marsh came.[2] Edwin Hale was the son of Ann Dale.';
      expect(tie(text, 'Edwin Hale', 'parent_of', 'Ann Dale', 'Edwin Hale was the son of Ann Dale')).toBe('kept');
    });

    it('reads no first name as the person who bears it when it can be someone else', () => {
      const people = (names: string[], text: string, a: string, type: string, b: string) => {
        const hand = handCast(
          [text],
          names.map((name) => ({ name, subkind: 'person' as const })),
        );
        const result = hand.run([{ a, type, b, quote: text }]);
        return result.kept.length > 0 ? 'kept' : result.dropped[0].rule;
      };
      const godson = 'Hugh Marsh stood godfather to Hugh, son of Tom Dale.';
      expect(people(['Hugh Marsh', 'Tom Dale'], godson, 'Tom Dale', 'parent_of', 'Hugh Marsh')).toBe('family not stated of the two');
      const shared = 'Hugh married Ann Dale, and Hugh Hale was there.';
      expect(people(['Hugh Marsh', 'Ann Dale', 'Hugh Hale'], shared, 'Hugh Marsh', 'spouse_of', 'Ann Dale')).toBe('family not stated of the two');
      const apart = 'Hugh married Ann Dale in May.';
      expect(people(['Hugh Marsh', 'Ann Dale', 'Hugh Hale'], apart, 'Hugh Marsh', 'spouse_of', 'Ann Dale')).toBe('family not stated of the two');
      const surname = 'Tom Marsh came when Marsh married Ann Dale.';
      expect(people(['Hugh Marsh', 'Ann Dale', 'Tom Marsh'], surname, 'Hugh Marsh', 'spouse_of', 'Ann Dale')).toBe('family not stated of the two');
      const later = 'Hugh married Ann Dale, and Hugh Marsh grew rich.';
      expect(people(['Hugh Marsh', 'Ann Dale'], later, 'Hugh Marsh', 'spouse_of', 'Ann Dale')).toBe('kept');
    });

    it("leaves a surname inside someone else's full name to them", () => {
      const run = (a: string, b: string) => {
        const hand = handCast(
          ["Edwin Marsh's father, Hugh, kept the mill. Marsh was away."],
          ['Marsh', 'Edwin Marsh', 'Hugh'].map((name) => ({ name, subkind: 'person' as const })),
        );
        return hand.run([{ a, type: 'parent_of', b, quote: "Marsh's father, Hugh, kept" }]);
      };
      expect(run('Hugh', 'Edwin Marsh').kept).toHaveLength(1);
      expect(run('Hugh', 'Marsh').kept).toEqual([]);
    });

    it('reads a full name inside a longer name given to someone else', () => {
      const listed = handCast(
        ['Ann Dale met her brothers, Tom and Hugh Marsh.'],
        [
          { name: 'Tom', subkind: 'person', aliases: ['Tom and Hugh Marsh'] },
          { name: 'Hugh Marsh', subkind: 'person' },
          { name: 'Ann Dale', subkind: 'person' },
        ],
      );
      expect(listed.run([{ a: 'Hugh Marsh', type: 'sibling_of', b: 'Ann Dale', quote: 'her brothers, Tom and Hugh Marsh' }]).kept).toHaveLength(1);
    });

    it.each([
      ['a guess before the word of kin', 'Edwin Hale, doubtless the son of Ann Dale, came.', false],
      ['a guess after the verb', 'Edwin Hale was perhaps the son of Ann Dale.', false],
      ['a son and heir', "The land went to Ann Dale's son and heir, Edwin Hale.", true],
      ['an heir named first', 'Edwin Hale, son and heir of Ann Dale, came.', true],
      ['a son she certainly had', 'Ann Dale certainly had a son Edwin Hale.', true],
      ['a son she never had', 'Ann Dale never had a son Edwin Hale.', false],
    ])('reads %s', (_, text, kept) => {
      expect(tie(text, 'Ann Dale', 'parent_of', 'Edwin Hale') === 'kept').toBe(kept);
    });

    it('drops work and teaching the sentence states the other way round', () => {
      const other = 'stated the other way round';
      const service = "Hugh Marsh and Edwin Hale stayed in the duke's town, Edwin Hale in Hugh Marsh's service.";
      expect(tie(service, 'Hugh Marsh', 'works_for', 'Edwin Hale')).toBe(other);
      expect(tie(service, 'Edwin Hale', 'works_for', 'Hugh Marsh')).toBe('kept');
      expect(tie('Edwin Hale served Hugh Marsh for years.', 'Hugh Marsh', 'works_for', 'Edwin Hale')).toBe(other);
      expect(tie('Hugh Marsh employed Edwin Hale for years.', 'Hugh Marsh', 'works_for', 'Edwin Hale')).toBe(other);
      expect(tie("During Hugh Marsh's service with Edwin Hale he grew rich.", 'Hugh Marsh', 'works_for', 'Edwin Hale')).toBe('kept');
      expect(tie('Hugh Marsh was a pupil of Edwin Hale.', 'Hugh Marsh', 'teaches', 'Edwin Hale')).toBe(other);
      expect(tie('Hugh Marsh was a pupil of Edwin Hale.', 'Edwin Hale', 'teaches', 'Hugh Marsh')).toBe('kept');
      expect(tie('Edwin Hale taught Hugh Marsh.', 'Hugh Marsh', 'teaches', 'Edwin Hale')).toBe(other);
    });

    it('takes no tie from words said to or of the speaker, unless they name both', () => {
      const text = "Ann Dale brought Edwin Hale and said: 'This is your servant, and my son.'";
      expect(tie(text, 'Edwin Hale', 'works_for', 'Ann Dale', 'This is your servant, and my son')).toBe('said by someone in a quote');
      expect(tie("'My lord, Ann Dale's son Edwin Hale is here.'", 'Ann Dale', 'parent_of', 'Edwin Hale')).toBe('kept');
    });

    it('takes no country, king or mine for a speaker', () => {
      const text = 'Hugh Marsh, under Henry I, lived in Leeds in the US by the mine.';
      expect(tie(text, 'Hugh Marsh', 'lives_at', 'Leeds', 'under Henry I, lived in Leeds in the US by the mine')).toBe('kept');
      expect(tie("Hugh Marsh said 'I lived in Leeds' of a dream.", 'Hugh Marsh', 'lives_at', 'Leeds', 'I lived in Leeds')).toBe(
        'said by someone in a quote',
      );
    });

    it('keeps an office, a home and a membership the sentence states in so many words', () => {
      expect(tie('Hugh Marsh, clerk of the Wool Company, wrote it.', 'Hugh Marsh', 'works_for', 'Wool Company', 'clerk of the Wool Company')).toBe(
        'kept',
      );
      expect(tie("Hugh Marsh's agent, Edwin Hale, wrote it.", 'Edwin Hale', 'works_for', 'Hugh Marsh')).toBe('kept');
      expect(tie('He bought wool of Hugh Marsh of Leeds that day.', 'Hugh Marsh', 'lives_at', 'Leeds')).toBe('kept');
      expect(tie('He met Hugh Marsh, a Leeds merchant, that day.', 'Hugh Marsh', 'lives_at', 'Leeds')).toBe('kept');
      expect(tie('He met Hugh Marsh of the River Watch.', 'Hugh Marsh', 'member_of', 'River Watch')).toBe('kept');
      const listed = 'With those other River Watch, Hugh Marsh and Edwin Hale, he rode.';
      expect(tie(listed, 'Edwin Hale', 'member_of', 'River Watch')).toBe('kept');
      expect(tie('He met two Leeds wool dealers, Hugh Marsh and Edwin Hale.', 'Edwin Hale', 'lives_at', 'Leeds')).toBe('kept');
    });

    it('drops a home or body that is only near, on the way, or part of a name', () => {
      const shown = 'type not shown by the quote';
      expect(tie('Hugh Marsh rode through Ferrol.', 'Hugh Marsh', 'lives_at', 'Ferrol')).toBe(shown);
      expect(tie('He met Bess of Leeds.', 'Bess', 'lives_at', 'Leeds')).toBe(shown);
      expect(tie('He read Hugh Dale of Leeds.', 'Hugh Dale of Leeds', 'lives_at', 'Leeds')).toBe(shown);
      expect(tie('The will of Hugh Marsh is at Gate House.', 'Hugh Marsh', 'lives_at', 'Gate House')).toBe(shown);
      expect(tie("Hugh Marsh liked Edwin Hale's agent.", 'Hugh Marsh', 'works_for', 'Edwin Hale')).toBe(shown);
      expect(tie('The conquest by Hugh Marsh of Leeds was swift.', 'Hugh Marsh', 'lives_at', 'Leeds')).toBe(shown);
      expect(tie('The report by Hugh Marsh of the River Watch was long.', 'Hugh Marsh', 'member_of', 'River Watch')).toBe(shown);
      expect(tie('Like the merchant Hugh Marsh, citizens of Leeds paid.', 'Hugh Marsh', 'lives_at', 'Leeds')).toBe(shown);
      expect(tie('Then Hugh Marsh, ambassador to Ferrol, came.', 'Hugh Marsh', 'works_for', 'Ferrol')).toBe(shown);
      expect(tie('Then Hugh Marsh, partner of Edwin Hale, came.', 'Hugh Marsh', 'works_for', 'Edwin Hale')).toBe(shown);
    });
  });

  it('reads a type written with its group, and a name written with its subkind', () => {
    const result = check(cast, 'c1p1', [
      {
        a: 'Clara Dunmore (person), also Dunmore',
        type: 'Facts: STUDIES_AT',
        b: 'Harrow College (organisation)',
        quote: 'Dunmore studied at Harrow College',
      },
    ]);
    expect(result.kept.map((tie) => [tie.a, tie.type, tie.b])).toEqual([['Clara Dunmore', 'studies_at', 'Harrow College']]);
  });

  it('keeps nothing in a language without cue words, and says why', () => {
    const result = check(cast, 'c1p1', GOOD_ONE, 'de');
    expect(result.kept).toEqual([]);
    expect(result.links).toEqual([]);
    for (const item of [...result.dropped, ...result.droppedLinks]) {
      expect(item).toMatchObject({ reason: 'type not shown by the quote', detail: 'no cue words for the language' });
    }
    expect(result.dropped).toHaveLength(2);
    expect(result.droppedLinks).toHaveLength(3);
  });
});

describe('checkNonFictionLinks: how a type is shown', () => {
  const kept = (result: NonFictionLinksResult) => result.links.map((link) => [link.a, link.type, link.b]);

  it('takes a cue beside the two ends in the sentence when the quote is cut short of it', () => {
    const result = TRADE.run([{ a: 'free trade', type: 'contrasts_with', b: 'protection', quote: 'free trade and protection' }]);
    expect(kept(result)).toEqual([['free trade', 'contrasts_with', 'protection']]);
    expect(result.links[0].quote.text).toBe('free trade and protection');
  });

  it('takes no cue from further off in the sentence than the reach', () => {
    const quote = 'mercantilism and physiocracy were taught together';
    expect(LINK_CUE_REACH).toBeLessThan('as every merchant of the old ports knew, lay elsewhere:'.split(' ').length);
    const result = TRADE.run([{ a: 'mercantilism', type: 'contrasts_with', b: 'physiocracy', quote }]);
    expect(result.links).toEqual([]);
    expect(result.droppedLinks).toEqual([
      { a: 'mercantilism', type: 'contrasts_with', b: 'physiocracy', quote, reason: 'type not shown by the quote' },
    ]);
  });

  it('takes the cue of a tie from its quote alone, since a client shows a tie as a fact, and still hears a denial beside the ends', () => {
    const town = handCast(
      ['Dunmore met Vance at the home of a friend in Leeds. Dunmore never had a home in Leeds.'],
      [
        { name: 'Dunmore', subkind: 'person' },
        { name: 'Vance', subkind: 'person' },
        { name: 'Leeds', subkind: 'place' },
      ],
    );
    const beside = { a: 'Dunmore', type: 'lives_at', b: 'Leeds', quote: 'a friend in Leeds' };
    const cut = { a: 'Dunmore', type: 'lives_at', b: 'Leeds', quote: 'a home in Leeds' };
    const result = town.run([beside, cut]);
    expect(result.kept).toEqual([]);
    expect(result.dropped).toEqual([
      { ...beside, reason: 'type not shown by the quote' },
      { ...cut, reason: 'type not shown by the quote', rule: 'cue negated' },
    ]);
  });

  it('does not make an author of someone who reviewed a title that is by another', () => {
    const shelf = handCast(
      ['Penn reviewed The Closed Harbour by Hale in the spring.'],
      [
        { name: 'Penn', subkind: 'person' },
        { name: 'The Closed Harbour', subkind: 'work' },
        { name: 'Hale', subkind: 'person' },
      ],
    );
    const result = shelf.run([
      { a: 'Penn', type: 'wrote', b: 'The Closed Harbour', quote: 'Penn reviewed The Closed Harbour' },
      { a: 'Hale', type: 'wrote', b: 'The Closed Harbour', quote: 'The Closed Harbour by Hale' },
    ]);
    expect(kept(result)).toEqual([['Hale', 'wrote', 'The Closed Harbour']]);
    expect(result.droppedLinks.map((item) => [item.a, item.reason])).toEqual([['Penn', 'type not shown by the quote']]);
  });

  describe('a cue that is not said of the two', () => {
    const shelf = (text: string, a: string, type: string, b: string, quote = text) => {
      const kinds: Record<string, StoryGuideSubkind> = {
        Penn: 'person',
        Hale: 'person',
        'The Closed Harbour': 'work',
        Norsemen: 'school',
        'free trade': 'concept',
        tariff: 'concept',
        bounty: 'concept',
      };
      const hand = handCast(
        [text],
        Object.entries(kinds).map(([name, subkind]) => ({ name, subkind })),
      );
      const result = hand.run([{ a, type, b, quote }]);
      return result.links.length > 0 ? 'kept' : (result.droppedLinks[0].rule ?? result.droppedLinks[0].reason);
    };

    it('makes no author of someone when the words say who wrote it', () => {
      const poem = "Penn's book holds a long poem written in 1342 by Hale, a clerk, and called The Closed Harbour.";
      const said = 'a long poem written in 1342 by Hale';
      expect(shelf(poem, 'Penn', 'wrote', 'The Closed Harbour', said)).toBe('written by someone else');
      expect(shelf(poem, 'Hale', 'wrote', 'The Closed Harbour', said)).toBe('kept');
      const both = 'The Closed Harbour was written by Hale and Penn.';
      expect(shelf(both, 'Penn', 'wrote', 'The Closed Harbour')).toBe('kept');
      const answer = 'Penn wrote The Closed Harbour, an answer to an essay by Hale.';
      expect(shelf(answer, 'Penn', 'wrote', 'The Closed Harbour')).toBe('kept');
      expect(shelf('The Closed Harbour, written by the hand of the aforesaid Penn.', 'Penn', 'wrote', 'The Closed Harbour')).toBe('kept');
    });

    it('takes a war for no argument, unless words of argument stand beside it or an idea is fought', () => {
      expect(shelf('Penn led another campaign against the Norsemen.', 'Penn', 'argues_against', 'Norsemen')).toBe('a fight and no argument');
      expect(shelf('Penn, after the war, wrote a book against Hale.', 'Penn', 'argues_against', 'Hale')).toBe('kept');
      expect(shelf('Penn waged war against free trade.', 'Penn', 'argues_against', 'free trade')).toBe('kept');
      expect(shelf('Penn spoke against Hale.', 'Penn', 'argues_against', 'Hale')).toBe('kept');
    });

    it('takes a distinction between two things for no contrast with a third that is likened to them', () => {
      const text = 'Beside the tariff stood the levy, and the distinction corresponds to the distinction between free trade and bounty.';
      const said = 'the distinction corresponds to the distinction between free trade and bounty';
      expect(shelf(text, 'tariff', 'contrasts_with', 'bounty', said)).toBe('a contrast of two others');
      expect(shelf(text, 'free trade', 'contrasts_with', 'bounty', said)).toBe('kept');
      expect(shelf('The tariff is old, and the contrast between it and bounty is plain.', 'tariff', 'contrasts_with', 'bounty')).toBe('kept');
    });
  });

  it('takes no example from "a kind of" said of the example and not of what it would be one of', () => {
    const kinds = { baize: 'substance', bung: 'apparatus', stopper: 'apparatus' } as const;
    const example = (text: string, a = 'baize', b = 'bung', quote?: string) => verdict(text, [a, 'example_of', b], kinds, quote);
    for (const text of [
      'Bungs are now and then cut from a kind of baize.',
      'The bung is wrapped in two sorts of coarse green baize.',
      'A bung may be cut from this species of baize, or from cork.',
      'The bung is made of a kind of baize stopper.',
    ]) {
      expect([text, example(text)]).toEqual([text, 'a kind of a and not of b']);
    }
    expect(example('The bung is old. It is a kind of baize.', 'baize', 'bung', 'It is a kind of baize')).toBe('a kind of a and not of b');
    expect(example('The baize is a kind of baize stopper.', 'baize', 'stopper')).toBe('a kind of a and not of b');
    for (const text of [
      'Baize is a kind of bung.',
      'This kind of baize is a form of bung.',
      'A stopper of baize is a rare sort of soft bung.',
      'The bung is common, and an example of this is baize.',
      'Take a bung, for example baize.',
      'Many a bung, such as this kind of baize, is soon worn.',
      'The use of a bung is well seen in the case of baize.',
      'One of the bungs, baize, is a kind of baize felt.',
    ]) {
      expect([text, example(text)]).toEqual([text, 'baize > bung']);
    }
  });

  it('reads a type from where the two ends stand: "not A but B", an author before a colon, a title of its author, a possessive', () => {
    const result = TRADE.run([
      { a: 'protection', type: 'contrasts_with', b: 'free trade', quote: 'It was not free trade that the towns wanted' },
      { a: 'Arthur Penn', type: 'wrote', b: 'The Open Market', quote: 'Arthur Penn: The Open Market' },
      { a: 'Ruth Hale', type: 'wrote', b: 'The Closed Harbour', quote: 'The Closed Harbour of Miss Ruth Hale' },
      { a: 'Penn', type: 'wrote', b: 'Open Market', quote: 'sent her his Open Market' },
    ]);
    expect(result.droppedLinks).toEqual([]);
    expect(kept(result)).toEqual([
      ['protection', 'contrasts_with', 'free trade'],
      ['Arthur Penn', 'wrote', 'The Open Market'],
      ['Ruth Hale', 'wrote', 'The Closed Harbour'],
      ['Arthur Penn', 'wrote', 'The Open Market'],
    ]);
  });

  it('reads no structure for an end the sentence does not name: the wrong author of a title stays out', () => {
    const result = TRADE.run([{ a: 'Ruth Hale', type: 'wrote', b: 'The Open Market', quote: 'Arthur Penn: The Open Market' }]);
    expect(result.links).toEqual([]);
    expect(result.droppedLinks.map((item) => item.reason)).toEqual(['type not shown by the quote']);
  });

  it('turns a link given the wrong way round when its type reads only one way, and says so', () => {
    const result = TRADE.run([{ a: 'The Closed Harbour', type: 'wrote', b: 'Ruth Hale', quote: 'The Closed Harbour of Miss Ruth Hale' }]);
    const id = TRADE.id;
    expect(result.droppedLinks).toEqual([]);
    expect(result.links).toMatchObject([
      { a: 'Ruth Hale', type: 'wrote', b: 'The Closed Harbour', aEntity: id('Ruth Hale'), bEntity: id('The Closed Harbour'), reversed: true },
    ]);
    const right = TRADE.run([{ a: 'Ruth Hale', type: 'wrote', b: 'The Closed Harbour', quote: 'The Closed Harbour of Miss Ruth Hale' }]);
    expect(right.links[0]).not.toHaveProperty('reversed');
  });

  it('never turns a link whose type could read both ways, nor a tie', () => {
    const shaped = { a: 'Ruth Hale', type: 'influenced', b: 'The Open Market', quote: "Hale's praise shaped The Open Market" };
    const result = TRADE.run([shaped]);
    expect(result.links).toEqual([]);
    expect(result.droppedLinks).toEqual([{ ...shaped, reason: 'type not shown by the quote', detail: 'ends do not fit the type' }]);
    expect(TRADE.run([{ a: 'Dunmore', type: 'lives_at', b: 'Leeds', quote: 'Dunmore lived in Leeds for ten years' }]).kept).toHaveLength(1);
    const tie = TRADE.run([{ a: 'Leeds', type: 'lives_at', b: 'Dunmore', quote: 'Dunmore lived in Leeds for ten years' }]);
    expect(tie.kept).toEqual([]);
    expect(tie.dropped.map((item) => [item.a, item.b, item.detail])).toEqual([['Leeds', 'Dunmore', 'ends do not fit the type']]);
  });

  it('lets a school of thought be set against a school or an idea, and nothing else be', () => {
    const result = TRADE.run([
      { a: 'mercantilism', type: 'contrasts_with', b: 'physiocracy', quote: 'Mercantilism, unlike physiocracy, prized bullion' },
      { a: 'Penn', type: 'contrasts_with', b: 'Hale', quote: 'Penn, unlike Hale, prized neither' },
    ]);
    expect(kept(result)).toEqual([['mercantilism', 'contrasts_with', 'physiocracy']]);
    expect(result.droppedLinks.map((item) => item.detail)).toEqual(['ends do not fit the type']);
  });

  it('drops a link or a tie whose cue the words around it deny, and keeps "not only"', () => {
    const part = (quote: string) => ({ a: 'tariff', type: 'part_of', b: 'customs union', quote });
    const result = TRADE.run([
      part('A tariff is not a part of any customs union'),
      part('A tariff is not only a part of the customs union'),
      part('The tariff as a part of the customs union is hardly known'),
      { a: 'Penn', type: 'member_of', b: 'Trade League', quote: 'Penn was never a member of the Trade League' },
    ]);
    expect(result.links.map((link) => link.quote.text)).toEqual(['A tariff is not only a part of the customs union']);
    expect(result.droppedLinks.map((item) => [item.quote, item.reason, item.rule])).toEqual([
      ['A tariff is not a part of any customs union', 'type not shown by the quote', 'cue negated'],
      ['The tariff as a part of the customs union is hardly known', 'type not shown by the quote', 'cue negated'],
    ]);
    expect(result.kept).toEqual([]);
    expect(result.dropped.map((item) => [item.reason, item.rule])).toEqual([['type not shown by the quote', 'cue negated']]);
  });
});

/** One relation proposed of a one-paragraph text, with what each entry named in it is: the ends kept, or why it was dropped. */
function verdict(
  text: string,
  [a, type, b]: [string, string, string],
  kinds: Readonly<Record<string, StoryGuideSubkind>>,
  quote = text,
  book: Omit<NonFictionLinksBook, 'placement'> = {},
): string {
  const result = handCast(
    [text],
    Object.entries(kinds).map(([name, subkind]) => ({ name, subkind })),
  ).run([{ a, type, b, quote }], book);
  const [link] = result.links;
  return link ? `${link.a} > ${link.b}` : (result.droppedLinks[0].rule ?? result.droppedLinks[0].detail ?? result.droppedLinks[0].reason);
}

const NOT_SHOWN = 'type not shown by the quote';

describe('checkNonFictionLinks: a denial in the clause of the cue', () => {
  const kinds: Record<string, StoryGuideSubkind> = { 'house rule': 'concept', 'guild law': 'concept' };
  const part = (text: string, quote?: string) => verdict(text, ['house rule', 'part_of', 'guild law'], kinds, quote);

  it('hears a denial that stands further off than the words beside the ends', () => {
    expect(part('It is not a true or settled part of the guild law, this house rule.')).toBe('cue negated');
    expect(part('The house rule has not since been a part of the guild law.')).toBe('cue negated');
    expect(part('No master has yet shown the house rule to be a part of the guild law.')).toBe('cue negated');
    expect(part('The town rule, not the house rule, is a part of the guild law.')).toBe('cue negated');
    const guild = handCast(
      ['Penn was not yet a member of the Trade League.'],
      [
        { name: 'Penn', subkind: 'person' },
        { name: 'Trade League', subkind: 'organisation' },
      ],
    ).run([{ a: 'Penn', type: 'member_of', b: 'Trade League', quote: 'a member of the Trade League' }]);
    expect(guild.kept).toEqual([]);
    expect(guild.dropped.map((item) => item.rule)).toEqual(['cue negated']);
    expect(part('Nobody doubts it, yet it is never quite a part of all that old and venerable guild law which the house rule serves.')).toBe(
      'cue negated',
    );
    expect(part('It is not, as some of the masters have long supposed, a part of the guild law that the house rule serves.')).toBe('cue negated');
    expect(part('It is not (whatever the masters say) a part of the guild law that the house rule serves.')).toBe('cue negated');
  });

  it('hears a denial that the quote is cut short of', () => {
    expect(part('The house rule is not a part of the guild law.', 'a part of the guild law')).toBe('cue negated');
    expect(part('The house rule as a part of the guild law is not known.', 'The house rule as a part of the guild law')).toBe('cue negated');
  });

  it('takes no denial from another clause of the sentence', () => {
    for (const text of [
      'It is not old; part of the guild law is the house rule.',
      'No one wrote it down.[1] Part of the guild law is the house rule.',
      'It is not old, but part of the guild law is the house rule.',
      'It is not old, and part of the guild law is the house rule.',
      'The masters did not agree: part of the guild law is the house rule.',
      'The house rule is a part of the guild law, which no master has ever read.',
      'The house rule is a part of the guild law, though it is not written there.',
    ]) {
      expect(part(text)).toBe('house rule > guild law');
    }
  });
});

describe('checkNonFictionLinks: what a thing is composed of', () => {
  const kinds: Record<string, StoryGuideSubkind> = {
    glimmer: 'substance',
    veldrite: 'substance',
    'oil of veldrite': 'substance',
    tharn: 'substance',
    osk: 'term',
    kiln: 'apparatus',
    grate: 'apparatus',
  };
  const part = (text: string, a = 'veldrite', b = 'glimmer', quote?: string) => verdict(text, [a, 'part_of', b], kinds, quote);

  const STATED = [
    'Glimmer is composed of veldrite and tharn.',
    'Glimmer is chiefly composed of tharn and veldrite.',
    'Glimmer consists of tharn, osk and veldrite.',
    'Glimmer consists of tharn, osk, and pure veldrite, as every dyer knows.',
    'Glimmer is made up of tharn and the veldrite.',
    'Glimmer is a compound of veldrite and tharn.',
    'Glimmer, a white mixture of tharn and veldrite, melts early.',
    'Glimmer, which is composed of veldrite, melts early.',
    'Glimmer is a body composed of tharn and veldrite.',
    'Glimmer contains veldrite.',
    'Ten pints of glimmer contain only 1 pint of tharn, and 9 pints, or 9 parts, of veldrite by weight.',
    'We learn the nature of glimmer as consisting of tharn and veldrite.',
    'Being a mixed body, consisting of veldrite and tharn, glimmer is soon parted.',
    'Veldrite is a constituent of glimmer.',
    'Veldrite is one of the constituents of glimmer.',
    'Veldrite and tharn are the constituents of glimmer.',
    'Veldrite forms a part of glimmer.',
    'Veldrite, a constituent of glimmer, burns early.',
    'Veldrite is contained in glimmer.',
    'The constituents of glimmer are tharn and veldrite.',
    'Glimmer has two components: tharn and veldrite.',
    "Glimmer's elements are veldrite and tharn.",
    'Glimmer contains from 3 to 4 per cent. of veldrite.',
    'Glimmer contains, besides tharn and osk, veldrite.',
    'Glimmer contains not only veldrite, but tharn.',
    'Glimmer contains one part, known as veldrite.',
    'Glimmer was found to contain veldrite.',
    'Glimmer is known to be composed of tharn and veldrite.',
    'Glimmer, dried in the sun, consists of tharn and veldrite.',
    'Glimmer\u2014which is a compound of tharn and veldrite\u2014melts early.',
    'The whole mass of glimmer consists of veldrite.',
    'Veldrite is found in the glimmer, and forms a small part of it.',
    'The dyers saw the veldrite which was present in the glimmer, making up the best portion of it.',
    'These, then, are the veldrite that is contained in glimmer, forming a part of it.',
  ];

  it('keeps the part the sentence states, first or last of a list', () => {
    for (const text of STATED) expect([text, part(text)]).toEqual([text, 'veldrite > glimmer']);
  });

  it('refuses the same pair given the wrong way round', () => {
    for (const text of STATED) expect([text, part(text, 'glimmer', 'veldrite')]).toEqual([text, 'stated the other way round']);
  });

  it('makes no part of what stands beside another in the list', () => {
    const text = 'Glimmer is composed of tharn, osk and veldrite.';
    for (const a of ['tharn', 'osk', 'veldrite']) expect(part(text, a)).toBe(`${a} > glimmer`);
    expect(part(text, 'tharn', 'veldrite')).toBe(NOT_SHOWN);
    expect(part(text, 'osk', 'veldrite')).toBe(NOT_SHOWN);
  });

  it('keeps nothing of two things put together', () => {
    for (const text of [
      'Veldrite combined with glimmer burns.',
      'Glimmer mixed with veldrite burns.',
      'Eight parts of veldrite, united with one part of glimmer, burn.',
      'He took a portion of veldrite mixed with glimmer.',
      'Osk is a mixture of veldrite and glimmer.',
      'Osk, composed of veldrite and glimmer, burns.',
    ]) {
      expect([text, part(text).includes('>')]).toEqual([text, false]);
      expect([text, part(text, 'glimmer', 'veldrite').includes('>')]).toEqual([text, false]);
    }
    expect(part('Veldrite combined with glimmer burns.')).toBe('put together with the other, no part of it');
  });

  it('keeps nothing denied, doubted, reported or asked', () => {
    for (const text of [
      'Glimmer is not composed of veldrite.',
      'Glimmer does not contain veldrite.',
      'Glimmer contains no veldrite.',
      'Glimmer never contains veldrite.',
      'It is not true that glimmer contains veldrite.',
      'No dyer has yet shown that glimmer contains veldrite.',
      'Neither glimmer nor osk contains veldrite.',
      'Glimmer consists of tharn without veldrite.',
      'Glimmer consists of tharn, not veldrite.',
      'Glimmer contains more tharn than veldrite.',
      'Veldrite is not a constituent of glimmer.',
      'Glimmer may be composed of veldrite.',
      'Glimmer ought to contain veldrite.',
      'Glimmer is said to be composed of veldrite.',
      'Perhaps glimmer is composed of veldrite.',
      'If glimmer contains veldrite, it will burn.',
      'The old dyers believed that glimmer is composed of veldrite.',
      'It was once held that glimmer consists of veldrite.',
      'Glimmer is composed of veldrite, or so it was said.',
      'Is glimmer composed of veldrite?',
      'Were glimmer composed of veldrite, it would burn.',
      'In truth, is glimmer composed of veldrite or of tharn?',
      'Osk stood by, was glimmer composed of veldrite.',
      'Veldrite is not present in glimmer, forming a part of it.',
      'Veldrite is present in glimmer, but forms no part of it.',
      'Veldrite is present in glimmer, forming no part of it.',
    ]) {
      expect([text, part(text).includes('>')]).toEqual([text, false]);
    }
  });

  it('keeps nothing said of something else than the two', () => {
    for (const text of [
      'The smoke of glimmer consists of veldrite.',
      'Veldrite is present in glimmer.',
      'Veldrite is found in glimmer, forming a part of tharn.',
      'Veldrite is found in glimmer, and forms a part of the whole trade.',
      'Veldrite is found in glimmer as an element.',
      'The smoke of veldrite is present in glimmer, forming a part of it.',
      'The jars in the glimmer contain veldrite.',
      'Glimmer consists of the salts of veldrite.',
      'Glimmer is composed of veldrite wax.',
      "Glimmer contains veldrite's enemy.",
      'Glimmer is composed of oil of veldrite.',
      'Glimmer that contains veldrite is brittle.',
      'This glimmer contains veldrite.',
      'Some glimmer contains veldrite.',
      'They sold veldrite, a large part of glimmer, and tharn.',
      'It smelt of tharn and glimmer, a strange mixture of veldrite and osk.',
      "He tied the 'best' to glimmer consists of veldrite.",
      'He burnt glimmer, and the ash contains veldrite.',
      'Glimmer consists of tharn and dissolves veldrite.',
      'Glimmer needs sufficient of the veldrite for its burning.',
      'The parts of glimmer, warming veldrite, fell away.',
      'Two parts of veldrite went to glimmer.',
      'Glimmer contains, besides veldrite, tharn.',
      'Glimmer, mixed with tharn, contains veldrite.',
      'Glimmer, when mixed with tharn, contains veldrite.',
      'Glimmer, being combined with tharn, consists of veldrite.',
      'Glimmer, dissolved in tharn, contains veldrite.',
      'Glimmer, melted over tharn, contains veldrite.',
      'Glimmer, with tharn beside it, contains veldrite.',
      'Glimmer, in tharn, contains veldrite.',
      'Glimmer contains a jar called veldrite wax.',
      'Glimmer was not found to contain veldrite.',
      'Glimmer contains 3 per cent. The dyers sold veldrite.',
    ]) {
      expect([text, part(text).includes('>')]).toEqual([text, false]);
    }
    expect(part('Glimmer is composed of oil of veldrite.', 'oil of veldrite')).toBe('oil of veldrite > glimmer');
  });

  it('takes what a vessel holds for no part of it, and its own parts for parts', () => {
    expect(part('The kiln contains veldrite.', 'veldrite', 'kiln')).toBe(NOT_SHOWN);
    expect(part('Veldrite is contained in the kiln.', 'veldrite', 'kiln')).toBe(NOT_SHOWN);
    expect(part('Veldrite is present in the kiln, forming the greater part of it.', 'veldrite', 'kiln')).toBe('no part stated of the two');
    expect(part('The grate is found in the kiln, forming a part of it.', 'grate', 'kiln')).toBe('grate > kiln');
    expect(part('The kiln contains a grate.', 'grate', 'kiln')).toBe('grate > kiln');
    expect(part('The grate is a part of the kiln.', 'grate', 'kiln')).toBe('grate > kiln');
    const book = { subkinds: { 0: 'apparatus' as const } };
    expect(verdict('The urn contains osk.', ['osk', 'part_of', 'urn'], { urn: 'term', osk: 'term' })).toBe('osk > urn');
    expect(verdict('The urn contains osk.', ['osk', 'part_of', 'urn'], { urn: 'term', osk: 'term' }, undefined, book)).toBe(NOT_SHOWN);
  });

  it('shows no part of a thing of matter by a loose word, which an idea may still have', () => {
    const text = (a: string, b: string) => `The ${a} is as much a part of the good ${b} as any other.`;
    expect(part(text('veldrite', 'glimmer'))).toBe('no part stated of the two');
    expect(verdict(text('thrift', 'household'), ['thrift', 'part_of', 'household'], { thrift: 'concept', household: 'concept' })).toBe(
      'thrift > household',
    );
    expect(verdict('Of thrift, 9 parts of ten are household.', ['thrift', 'part_of', 'household'], { thrift: 'concept', household: 'concept' })).toBe(
      NOT_SHOWN,
    );
  });

  it('reads a long list in no time', () => {
    const text = `Glimmer is composed of ${'a little very old dry red clay, and '.repeat(12)}it burns with veldrite.`;
    const start = performance.now();
    expect(part(text, 'veldrite', 'glimmer', 'it burns with veldrite')).toBe(NOT_SHOWN);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('checkNonFictionLinks: two things told apart', () => {
  const kinds: Record<string, StoryGuideSubkind> = { glimmer: 'substance', veldrite: 'substance', kiln: 'apparatus', osk: 'term' };
  const apart = (text: string, a = 'glimmer', b = 'veldrite', quote?: string) => verdict(text, [a, 'contrasts_with', b], kinds, quote);

  it('keeps the pair a difference is said to be between, though the names stand again nearer each other', () => {
    for (const [text, quote] of [
      ['You must learn the difference between a glimmer and a veldrite: a glimmer lasts, a veldrite fades.', 'a glimmer lasts, a veldrite fades'],
      ['The difference between glimmer, which osk makes, and veldrite is plain.', undefined],
      ['One learns early to distinguish glimmer from veldrite.', undefined],
      ['One learns to distinguish between glimmer and veldrite.', undefined],
      ['Glimmer differs in weight from veldrite.', undefined],
      ['Glimmer differs widely from veldrite.', undefined],
      ['Glimmer is a very different thing from veldrite.', undefined],
      ['In the kiln, glimmer and veldrite differ.', undefined],
      ['The difference between glimmer and veldrite or osk is plain.', undefined],
      ['Glimmer, unlike veldrite, lasts.', undefined],
      ['Glimmer is easily distinguished from veldrite.', undefined],
    ] as const) {
      expect([text, apart(text, 'glimmer', 'veldrite', quote)]).toEqual([text, 'glimmer > veldrite']);
      expect([text, apart(text, 'veldrite', 'glimmer', quote)]).toEqual([text, 'veldrite > glimmer']);
    }
  });

  it('keeps no pair of which one or both are not what is told apart', () => {
    for (const [text, a, b] of [
      ['The difference between glimmer and osk is plain in veldrite.', 'glimmer', 'veldrite'],
      ['We see the difference between osk and glimmer or veldrite.', 'glimmer', 'veldrite'],
      ['We distinguish glimmer from osk by the use of veldrite.', 'glimmer', 'veldrite'],
      ['Glimmer differs from osk, as veldrite shows.', 'glimmer', 'veldrite'],
      ['In glimmer and veldrite the osk differs from the kiln.', 'glimmer', 'veldrite'],
      ['The kiln shows the difference between osk and veldrite\u2014that one lasts beside glimmer.', 'glimmer', 'veldrite'],
    ] as const) {
      expect([text, apart(text, a, b)]).toEqual([text, 'a contrast of two others']);
    }
  });

  it('sets no thing of matter against another by a loose word, which an idea may still have', () => {
    for (const text of [
      'For glimmer, or veldrite, we need different kinds of kiln.',
      'The glimmer was driven against the veldrite.',
      'I shall tell you more distinctly of glimmer and veldrite.',
    ]) {
      expect([text, apart(text)]).toEqual([text, NOT_SHOWN]);
    }
    const ideas = { thrift: 'concept', plenty: 'concept' } as const;
    expect(verdict('Thrift is set against plenty.', ['thrift', 'contrasts_with', 'plenty'], ideas)).toBe('thrift > plenty');
  });

  it('sets a thing of matter apart only where one sentence names both, which an idea needs no more than its paragraph for', () => {
    const text =
      'Osk was tried first. I put the glimmer in contrast with veldrite. The kiln stood by, and thrift was unlike plenty. Greed came later.';
    const all = { ...kinds, thrift: 'concept', plenty: 'concept', greed: 'concept' } as const;
    const set = (a: string, b: string, quote: string, book?: Omit<NonFictionLinksBook, 'placement'>) =>
      verdict(text, [a, 'contrasts_with', b], all, quote, book);
    const glimmer = 'I put the glimmer in contrast with veldrite';
    const thrift = 'thrift was unlike plenty';
    const FAR = 'a side is not named near the quote';
    expect(set('glimmer', 'veldrite', glimmer)).toBe('glimmer > veldrite');
    expect(set('osk', 'veldrite', glimmer)).toBe(FAR);
    expect(set('veldrite', 'osk', glimmer)).toBe(FAR);
    expect(set('kiln', 'osk', 'The kiln stood by, and thrift was unlike plenty')).toBe(FAR);
    expect(set('greed', 'plenty', thrift)).toBe('greed > plenty');
    const greed = Object.keys(all).indexOf('greed');
    expect(set('greed', 'plenty', thrift, { subkinds: { [greed]: 'substance' } })).toBe(FAR);
  });

  it('keeps no contrast the clause denies', () => {
    for (const text of [
      'There is no difference between glimmer and veldrite.',
      'Glimmer does not differ from veldrite.',
      'Glimmer hardly differs from veldrite.',
      'Nobody can tell them apart, and one cannot distinguish glimmer from veldrite.',
    ]) {
      expect([text, apart(text)]).toEqual([text, 'cue negated']);
    }
  });
});

describe('checkNonFictionLinks: what the whole book says of the ends', () => {
  const { id, run } = HABITS;
  const WROTE = { a: 'Clara Dunmore', type: 'wrote', b: 'The Quiet Engine', quote: 'described by Clara Dunmore in her essay The Quiet Engine' };
  const STUDIES = { a: 'Clara Dunmore', type: 'studies_at', b: 'Harrow College', quote: 'Dunmore studied at Harrow College' };
  const minor = (...names: string[]) => ({ minor: new Set(names.map((name) => id(name))) });

  it('drops a link when the book files an end as something its type does not take, whatever the passage calls it', () => {
    expect(run([WROTE], { subkinds: { [id('The Quiet Engine')]: 'work' } }).links).toHaveLength(1);
    const result = run([WROTE], { subkinds: { [id('The Quiet Engine')]: 'concept' } });
    expect(result.links).toEqual([]);
    expect(result.droppedLinks).toEqual([{ ...WROTE, reason: 'type not shown by the quote', detail: 'ends do not fit the type' }]);
  });

  it('does not let what the book calls an end make up for what the passage calls it', () => {
    const relation = { a: 'Stoics', type: 'wrote', b: 'willpower', quote: 'the doctrine of willpower, which the Stoics had taught' };
    const result = run([relation], { subkinds: { [id('Stoics')]: 'person', [id('willpower')]: 'work' } });
    expect(result.links).toEqual([]);
    expect(result.droppedLinks[0]).toMatchObject({ detail: 'ends do not fit the type' });
  });

  it('drops a tie or a link with an end the cast leaves out, and says so', () => {
    expect(run([WROTE, STUDIES]).droppedLinks).toEqual([]);
    const result = run([WROTE, STUDIES], minor('Clara Dunmore'));
    expect(result.links).toEqual([]);
    expect(result.kept).toEqual([]);
    expect(result.droppedLinks).toEqual([{ ...WROTE, reason: 'name not in the cast', rule: 'an end is a minor entry' }]);
    expect(result.dropped).toEqual([{ ...STUDIES, reason: 'name not in the cast', rule: 'an end is a minor entry' }]);
  });

  it('tells an end the merge leaves out of the book from a name the passage never listed', () => {
    const { names, placement } = HABITS;
    const unplaced = Object.fromEntries(Object.entries(placement).filter(([key]) => key !== 'the quiet engine'));
    const absent = { ...WROTE, b: 'The Loud Engine' };
    const result = checkNonFictionLinks(
      [WROTE, absent],
      { id: 'c1p1', text: ESSAY_BLOCKS[0].join('\n') },
      nonFictionLinksCast(names, { placement: unplaced }),
      unplaced,
    );
    expect(result.links).toEqual([]);
    expect(result.droppedLinks).toEqual([
      { ...WROTE, reason: 'name not in the cast', rule: 'an end is a minor entry' },
      { ...absent, reason: 'name not in the cast' },
    ]);
  });

  it('keeps a link between two entries the book names once each: how often a name stands is no reason to drop what the book states', () => {
    const { names, placement } = HABITS;
    const once = { entries: names.entries.map((entry) => ({ ...entry, mentions: 1 })) };
    const result = checkNonFictionLinks(
      [WROTE],
      { id: 'c1p1', text: ESSAY_BLOCKS[0].join('\n') },
      nonFictionLinksCast(once, { placement }),
      placement,
    );
    expect(result.links.map((link) => link.type)).toEqual(['wrote']);
  });

  it('leaves an entry the cast leaves out off the list sent to the model, and still knows its name', () => {
    const { names, placement } = TRADE;
    const all = nonFictionLinksCast(names, { placement }).lines;
    const entries = nonFictionLinksCast(names, { placement, minor: new Set([TRADE.id('Leeds')]) });
    expect(all.at(-1)).toBe('Leeds (place)');
    expect(entries.lines).toEqual(all.slice(0, -1));
    expect(entries.lookup.get('leeds')).toBe('Leeds');
    const refiled = nonFictionLinksCast(names, { placement, subkinds: { [TRADE.id('Leeds')]: 'organisation' } });
    expect(refiled.lines).toEqual(all);
    const unplaced = Object.fromEntries(Object.entries(placement).filter(([key]) => key !== 'leeds'));
    expect(nonFictionLinksCast(names, { placement: unplaced }).lines).toEqual(all.slice(0, -1));
    expect(nonFictionLinksCast(names).lines).toEqual(all);
  });
});

describe('nonFictionLinkMinor', () => {
  const placement = { c1p1: { alpha: 0, beta: 1, gamma: 2 }, c2p1: { beta: 1, delta: 3, epsilon: 4 } };
  const group = (id: number, members = [id]) => ({ id, kind: 'idea' as const, name: String(id), members });

  it('holds the entities the merge places and no entry of the cast has, a joined member not among them', () => {
    expect([...nonFictionLinkMinor({ placement }, { cast: [group(0), group(1, [1, 3])] })].sort()).toEqual([2, 4]);
    expect(nonFictionLinkMinor({ placement }, { cast: [group(0), group(1), group(2), group(3), group(4)] }).size).toBe(0);
  });
});

describe('nonFictionLinkable', () => {
  const { names, placement, id } = HABITS;
  const passage = { text: ESSAY_BLOCKS[0].join('\n') };
  const linkable = (minor: string[], text = passage) =>
    nonFictionLinkable(text, nonFictionLinksCast(names, { placement, minor: new Set(minor.map((name) => id(name))) }), placement);
  const all = names.entries.map((entry) => entry.name);

  it('is true when a paragraph names two entries, and false when no paragraph does', () => {
    expect(linkable([])).toBe(true);
    expect(linkable([], { text: 'Willpower is a muscle.\nA habit loop needs no effort.\nDunmore said so.' })).toBe(false);
    expect(linkable([], { text: 'Willpower is a muscle. A habit loop needs no effort.' })).toBe(true);
    expect(linkable([], { text: 'Clara Dunmore was known to all as Dunmore.' })).toBe(false);
  });

  it('is false when the two entries a paragraph names are one entity of the book', () => {
    const text = { text: 'Willpower is a muscle. A habit loop needs no effort.' };
    const same = { ...placement, [nameKey('habit loop')]: id('willpower') };
    expect(nonFictionLinkable(text, nonFictionLinksCast(names, { placement: same }), same)).toBe(false);
    expect(nonFictionLinkable(text, nonFictionLinksCast(names, { placement }), placement)).toBe(true);
  });

  it('is false when every entry but one is left out of the cast, and true while two are in it', () => {
    expect(linkable(all.slice(1))).toBe(false);
    expect(linkable(all.slice(2))).toBe(true);
  });
});

describe('nonFictionLinksAiStep', () => {
  const step = nonFictionLinksAiStep();
  const cast = essayCast();
  const results = {
    text: { book: cast.text },
    names: Object.fromEntries(cast.names),
    merge: { book: cast.merge },
    review: { cast: cast.review },
  };

  it('is the ties step of the story pipeline in id, slot and what it reads', () => {
    expect(step).toMatchObject({ id: 'ties', version: 6, slot: 'fast', dependsOn: ['text', 'names', 'merge', 'review'] });
    expect(step.sequential).toBeUndefined();
    expect(step.units(fakeStepContext(results))).toEqual([{ id: 'c1p1' }, { id: 'c2p1' }]);
    expect(step.units(fakeStepContext({ ...results, names: { c2p1: cast.names.get('c2p1') } }))).toEqual([{ id: 'c2p1' }]);
  });

  it('fingerprints the request of each passage', () => {
    const ctx = fakeStepContext(results);
    expect(step.fingerprint(ctx, { id: 'c1p1' })).toBe(step.fingerprint(ctx, { id: 'c1p1' }));
    expect(step.fingerprint(ctx, { id: 'c1p1' })).not.toBe(step.fingerprint(ctx, { id: 'c2p1' }));
  });

  it('asks once per passage and files ties and links apart', async () => {
    const ctx = fakeStepContext(results, () =>
      JSON.stringify({ relations: [...GOOD_TWO, { a: 'Dunmore', type: 'enemy_of', b: 'Vance', quote: 'Vance was a member' }] }),
    );
    const result = (await step.run(ctx, { id: 'c2p1' })) as NonFictionTiesResult;
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].system).toBe(NON_FICTION_LINKS_SYSTEM);
    expect(result.kept.map((tie) => tie.type)).toEqual(['member_of', 'lives_at']);
    expect(result.links.map((link) => link.type)).toEqual(['example_of', 'founded']);
    expect(result.dropped.map((item) => item.type)).toEqual(['enemy_of']);
  });

  it('asks nothing of a passage with fewer than two entries', async () => {
    const one = essayCast({ c1p1: [{ name: 'willpower', subkind: 'concept' }], c2p1: [] });
    const ctx = fakeStepContext({
      text: { book: one.text },
      names: Object.fromEntries(one.names),
      merge: { book: one.merge },
      review: { cast: one.review },
    });
    expect(await step.run(ctx, { id: 'c1p1' })).toEqual({ passage: 'c1p1', narrator: null, kept: [], dropped: [], links: [], droppedLinks: [] });
    expect(ctx.requests).toEqual([]);
  });

  /** Stored results written by hand: one passage, each entry its own entity and its own cast entry. */
  function stored(text: string, entries: (HandEntry & { mentions?: number })[], merge: Record<string, unknown> = {}) {
    const hand = handCast([text], entries);
    const names = { ...hand.names, entries: hand.names.entries.map((entry, index) => ({ ...entry, mentions: entries[index].mentions })) };
    return {
      text: { book: { passages: [{ id: 'c1p1', text }], noteRanges: {} } },
      names: { c1p1: names },
      merge: { book: { placement: { c1p1: hand.placement }, subkinds: {}, definitions: {}, ...merge } },
      review: { cast: { cast: entries.map((_, index) => ({ id: index, members: [index] })) } },
    };
  }
  const EMPTY = { passage: 'c1p1', narrator: null, kept: [], dropped: [], links: [], droppedLinks: [] };
  const PAIR: HandEntry[] = [
    { name: 'willpower', subkind: 'concept' },
    { name: 'habit loop', subkind: 'term' },
  ];

  it('asks nothing of a passage in which no paragraph names two entries, and asks one in which a paragraph does', async () => {
    const reply = () => JSON.stringify({ relations: [] });
    const apart = fakeStepContext(stored('Willpower is a muscle. Willpower tires.\nA habit loop needs no effort.', PAIR), reply);
    expect(await step.run(apart, { id: 'c1p1' })).toEqual(EMPTY);
    expect(apart.requests).toEqual([]);
    const together = fakeStepContext(stored('Willpower is a muscle. A habit loop needs no effort.', PAIR), reply);
    expect(await step.run(together, { id: 'c1p1' })).toEqual(EMPTY);
    expect(together.requests).toHaveLength(1);
  });

  it('asks nothing of a book in a language without cue words, where no relation could be kept', async () => {
    const german = fakeStepContext(results, () => JSON.stringify({ relations: GOOD_ONE }), { text: { language: 'de' } as never });
    expect(await step.run(german, { id: 'c1p1' })).toEqual(EMPTY);
    expect(german.requests).toEqual([]);
  });

  it('checks against the whole book: what the merge calls an end, and what the merge or the cast leaves out', async () => {
    const text = 'A habit loop, unlike willpower, needs no effort. Clara Dunmore wrote The Quiet Engine. Clara Dunmore wrote little else.';
    const entries = [
      { name: 'willpower', subkind: 'concept' as const, mentions: 1 },
      { name: 'habit loop', subkind: 'term' as const, mentions: 1 },
      { name: 'Clara Dunmore', subkind: 'person' as const, mentions: 2 },
      { name: 'The Quiet Engine', subkind: 'work' as const, mentions: 1 },
    ];
    const relations = [
      { a: 'willpower', type: 'contrasts_with', b: 'habit loop', quote: 'A habit loop, unlike willpower, needs no effort' },
      { a: 'Clara Dunmore', type: 'wrote', b: 'The Quiet Engine', quote: 'Clara Dunmore wrote The Quiet Engine' },
    ];
    const reply = () => JSON.stringify({ relations });
    const ctx = fakeStepContext(stored(text, entries), reply);
    const result = (await step.run(ctx, { id: 'c1p1' })) as NonFictionLinksResult;
    expect(result.links.map((link) => link.type)).toEqual(['contrasts_with', 'wrote']);
    expect(result.droppedLinks).toEqual([]);

    const other = fakeStepContext(stored(text, entries, { subkinds: { 3: 'concept' } }), reply);
    const refiled = (await step.run(other, { id: 'c1p1' })) as NonFictionLinksResult;
    expect(refiled.links.map((link) => link.type)).toEqual(['contrasts_with']);
    expect(refiled.droppedLinks.map((item) => item.detail)).toEqual(['ends do not fit the type']);
    expect(other.requests[0]).toEqual(ctx.requests[0]);

    const left = stored(text, entries);
    left.review.cast.cast.splice(2, 1);
    const flagged = fakeStepContext(left, reply);
    const without = (await step.run(flagged, { id: 'c1p1' })) as NonFictionLinksResult;
    expect(without.links.map((link) => link.type)).toEqual(['contrasts_with']);
    expect(without.droppedLinks.map((item) => [item.type, item.reason, item.rule])).toEqual([
      ['wrote', 'name not in the cast', 'an end is a minor entry'],
    ]);
    expect(flagged.requests[0].user).not.toContain('Clara Dunmore (person)');
    expect(flagged.requests[0].user).toContain('The Quiet Engine (work)');

    const gone = stored(text, entries);
    delete (gone.merge.book.placement.c1p1 as Record<string, number>)['habit loop'];
    const unplaced = fakeStepContext(gone, reply);
    const fewer = (await step.run(unplaced, { id: 'c1p1' })) as NonFictionLinksResult;
    expect(fewer.links.map((link) => link.type)).toEqual(['wrote']);
    expect(fewer.droppedLinks.map((item) => [item.type, item.rule])).toEqual([['contrasts_with', 'an end is a minor entry']]);
    expect(unplaced.requests[0].user).not.toContain('habit loop (term)');

    const prints = [ctx, other, flagged, unplaced].map((item) => step.fingerprint(item, { id: 'c1p1' }));
    expect(new Set(prints).size).toBe(4);
  });
});
