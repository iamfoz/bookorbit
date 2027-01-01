import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import { applyStoryGuideFixes } from '../../fixes/apply-fixes';
import { linesUnits, namedLater } from '../lines-step';
import type { StoryLinesResult } from '../story-guide.types';
import { PASSAGE_CHARS } from '../text-step';
import { assembleNonFictionGuide } from './nonfiction-assemble';
import { essayAssembleInput, essayCast, type EssayCast } from './nonfiction-book.testing';
import { passageLaterNames, passagesAsParts } from './nonfiction-early-lines';
import { nonFictionLaterNames } from './nonfiction-lines-step';

/** A block that fills most of a passage, so that every second block starts one. */
const filler = (word: string) =>
  `${`The ${word} went on and nothing came of it. `
    .repeat(300)
    .slice(0, PASSAGE_CHARS - 1500)
    .trim()} So it ended for the ${word}.`;

/** Chapter one in three passages, chapter two in one. */
const BLOCKS = [
  [
    'Hugh Marsh built the Tarn Mill and spoke of the slow wheel.',
    filler('winter'),
    'The slow wheel turned at Tarn Mill, and Ada Finch kept the accounts. Old Marsh was pleased.',
    filler('summer'),
    'Ada Finch wrote of the head race and of the Weir Company.',
    filler('harvest'),
  ],
  ['The Weir Company bought the mill from Hugh Marsh, and the tail race was dug.'],
];

type Entry = { name: string; aliases?: string[]; subkind: string; what?: string };

const ANSWERS: Record<string, Entry[]> = {
  c1p1: [
    { name: 'Hugh Marsh', subkind: 'person', what: 'builder of a mill' },
    { name: 'Tarn Mill', subkind: 'place', what: 'Mill whose accounts Ada Finch kept.' },
    { name: 'slow wheel', subkind: 'term', what: 'slow wheel' },
  ],
  c1p2: [
    { name: 'slow wheel', subkind: 'term', what: 'What turned at the mill.' },
    { name: 'Tarn Mill', subkind: 'place', what: 'Where the wheel turned.' },
    { name: 'Ada Finch', subkind: 'person', what: 'Keeper of the accounts.' },
  ],
  c1p3: [
    { name: 'Ada Finch', subkind: 'person', what: 'Writer on the head race.' },
    { name: 'head race', subkind: 'term', what: 'What Ada Finch wrote of.' },
    { name: 'Weir Company', subkind: 'organisation', what: 'Body Ada Finch wrote of.' },
  ],
  c2p1: [
    { name: 'Weir Company', subkind: 'organisation', what: 'Buyer of the mill.' },
    { name: 'tail race', subkind: 'term', what: 'Channel dug at the mill.' },
  ],
};

const NO_GROUPS: Parameters<typeof essayCast>[1] = () => [];

function unitLines(cast: EssayCast, chapter: number, lines: Record<string, string>): StoryLinesResult {
  return {
    through: { chapter, part: null },
    lines: Object.entries(lines).map(([name, text]) => ({ entity: cast.id(name), name, text })),
    dropped: [],
    rewritten: 0,
  };
}

function built(
  answers: Record<string, Entry[]> = ANSWERS,
  lines: (cast: EssayCast) => StoryLinesResult[] = () => [],
  more: { groups?: typeof NO_GROUPS; language?: string; change?: (cast: EssayCast) => EssayCast } = {},
) {
  const first = essayCast(answers, more.groups ?? NO_GROUPS, BLOCKS);
  const cast = more.change?.(first) ?? first;
  const input = essayAssembleInput(cast, { lines: lines(cast), language: more.language ?? 'en' });
  const payload = assembleNonFictionGuide(input).payload;
  return { cast, input, payload, lines: (key: string) => shown(payload, key) };
}

function holder(payload: StoryGuidePayloadV1, key: string) {
  return payload.entities.flatMap((entity) => [entity, ...entity.joins]).find((item) => item.key === key)!;
}

/** Each line of an entry with the last words of where it holds from. */
function shown(payload: StoryGuidePayloadV1, key: string): [string, string][] {
  return holder(payload, key).lines.map(({ through, text }) => [
    'q' in through ? through.q.split(' ').slice(-2).join(' ') : `end ${through.s}`,
    text,
  ]);
}

const P1 = 'the winter.';
const P2 = 'was pleased.';

describe('addEarlyLines', () => {
  it('reads the book it is tested on as three passages and one', () => {
    expect(essayCast(ANSWERS, NO_GROUPS, BLOCKS).text.passages.map((passage) => passage.id)).toEqual(['c1p1', 'c1p2', 'c1p3', 'c2p1']);
  });

  it('gives an entry its line from the last words of the passage that first says what it is, before its unit line', () => {
    const { payload, cast, lines } = built(ANSWERS, (cast) => [unitLines(cast, 1, { 'Hugh Marsh': 'Miller at the Tarn Mill.' })]);
    expect(lines('hugh-marsh')).toEqual([
      [P1, 'Builder of a mill'],
      ['end 2', 'Miller at the Tarn Mill.'],
    ]);
    const { through } = holder(payload, 'hugh-marsh').lines[0];
    if (!('q' in through)) throw new Error('no quote');
    const raw = cast.raw.get(2)!;
    expect(raw.slice(through.o, through.o + through.q.length)).toBe(through.q);
    expect(raw.slice(through.o + through.q.length)).toMatch(/^The slow wheel turned/u);
  });

  it('takes the first wording that passes the checks: none that repeats the name or names what is met after the passage', () => {
    const { lines } = built();
    expect(lines('slow-wheel')).toEqual([[P2, 'What turned at the mill.']]);
    expect(lines('tarn-mill')).toEqual([[P2, 'Where the wheel turned.']]);
  });

  it('refuses any of the names of the entry, a placeholder, a vague wording and a note on the passage', () => {
    for (const what of ['Old Marsh', 'unknown', 'None given', 'A certain builder.', 'Builder the passage names.']) {
      const answers = { ...ANSWERS, c1p1: [{ name: 'Hugh Marsh', aliases: ['Marsh', 'Old Marsh'], subkind: 'person', what }] };
      const named = (cast: EssayCast): EssayCast => {
        const id = cast.id('Hugh Marsh');
        const at = cast.span('c1p2', 'Old Marsh');
        const entities = cast.merge.entities.map((item) =>
          item.id === id ? { ...item, names: [...item.names, { text: 'Old Marsh', key: 'old marsh', at }] } : item,
        );
        return { ...cast, merge: { ...cast.merge, entities } };
      };
      expect([what, built(answers, undefined, { change: named }).lines('hugh-marsh')]).toEqual([what, []]);
    }
  });

  it('keeps the words of a language without cue words, which has none of the checks that need them', () => {
    const answers = { ...ANSWERS, c1p1: [{ name: 'Hugh Marsh', subkind: 'person', what: 'Builder the passage names.' }] };
    expect(built(answers, undefined, { language: 'de' }).lines('hugh-marsh')).toEqual([[P1, 'Builder the passage names.']]);
  });

  it('cuts a wording over the length of a line at a clause, and cleans its markers', () => {
    const what = `new: Builder of a mill; ${'one who worked and worked '.repeat(5).trim()}.`;
    const answers = { ...ANSWERS, c1p1: [{ name: 'Hugh Marsh', subkind: 'person', what }] };
    const cast = (item: EssayCast): EssayCast => {
      const entities = item.merge.entities.map((entity) =>
        entity.name === 'Hugh Marsh' ? { ...entity, what: [{ passage: 'c1p1', text: what }] } : entity,
      );
      return { ...item, merge: { ...item.merge, entities } };
    };
    expect(built(answers, undefined, { change: cast }).lines('hugh-marsh')).toEqual([[P1, 'Builder of a mill.']]);
  });

  it('adds none where a line already holds: at the end of the same unit, or from an earlier one', () => {
    const same = built(ANSWERS, (cast) => [unitLines(cast, 1, { 'head race': 'A channel.' })]);
    expect(same.lines('head-race')).toEqual([['end 2', 'A channel.']]);
    const answers = { ...ANSWERS, c1p3: [{ name: 'Weir Company', subkind: 'organisation', what: 'Weir Company' }] };
    const earlier = built(answers, (cast) => [unitLines(cast, 1, { 'Weir Company': 'A body of owners.' })]);
    expect(earlier.lines('weir-company')).toEqual([['end 2', 'A body of owners.']]);
  });

  it('gives an entry whose unit has no line for it one from the end of the unit, when its passage ends there', () => {
    expect(built().lines('head-race')).toEqual([['end 2', 'What Ada Finch wrote of.']]);
    expect(built().lines('tail-race')).toEqual([['end 3', 'Channel dug at the mill.']]);
  });

  it('keeps only the early one of two lines that say the same, and every line after them', () => {
    const { lines } = built(ANSWERS, (cast) => [
      unitLines(cast, 1, { 'Hugh Marsh': 'Builder of a mill.', 'Ada Finch': 'Keeper of accounts.' }),
      unitLines(cast, 2, { 'Hugh Marsh': 'Seller of a mill.' }),
    ]);
    expect(lines('hugh-marsh')).toEqual([
      [P1, 'Builder of a mill'],
      ['end 3', 'Seller of a mill.'],
    ]);
    expect(lines('ada-finch').map(([, text]) => text)).toEqual(['Keeper of the accounts.', 'Keeper of accounts.']);
  });

  describe('of an entry with a profile at the end of the same unit', () => {
    const SAID = 'Builder of a mill.';
    const first = essayCast(ANSWERS, NO_GROUPS, BLOCKS);
    const profiles = [
      {
        through: { chapter: 1, part: null },
        profiles: [{ entity: first.id('Hugh Marsh'), name: 'Hugh Marsh', text: `${SAID} He sold it.` }],
        dropped: [],
        rewritten: 0,
      },
    ];
    const input = essayAssembleInput(first, { lines: [unitLines(first, 1, { 'Hugh Marsh': SAID })], language: 'en', profiles });
    const { payload } = assembleNonFictionGuide(input);
    const end = { s: 2, end: true as const };
    const fixed = (kind: string, data: object) => {
      const fix = { id: 'a', kind, target: { key: 'hugh-marsh', names: [] }, data: data as Record<string, unknown>, from: null };
      const result = applyStoryGuideFixes(payload, [fix]);
      return { marsh: holder(result.payload, 'hugh-marsh'), outcome: result.outcomes.get('a') };
    };

    it('keeps a unit line that repeats the early one, as what a reader corrects there corrects the profile', () => {
      expect(shown(payload, 'hugh-marsh')).toEqual([
        [P1, 'Builder of a mill'],
        ['end 2', SAID],
      ]);
      expect(holder(payload, 'hugh-marsh').profiles).toHaveLength(1);
    });

    it('lets a fix stored for the end of the unit still find its line, and the profile with it', () => {
      const hidden = fixed('line-hide', { through: end });
      expect(hidden.outcome?.applied).toBe(true);
      expect(hidden.marsh.profiles ?? []).toEqual([]);
      const corrected = fixed('line', { text: 'Owner of a mill.', through: end });
      expect(corrected.outcome?.applied).toBe(true);
      expect(corrected.marsh.lines.at(-1)).toEqual({ through: end, text: 'Owner of a mill.' });
      expect(JSON.stringify(corrected.marsh.profiles ?? [])).not.toContain(SAID);
    });
  });

  it('ends the last passage of a chapter at its own words where another chapter goes on in its section', () => {
    const cast = essayCast(ANSWERS, NO_GROUPS, BLOCKS);
    const [one, two] = cast.text.chapters;
    // One file for both chapters, as some books have it.
    const moved = cast.raw.get(one.s)!.length + 1;
    const raw = new Map([[one.s, `${cast.raw.get(one.s)}\n${cast.raw.get(two.s)}`]]);
    const shift = <T extends { s: number; start: number; end: number }>(item: T): T =>
      item.s === two.s ? { ...item, s: one.s, start: item.start + moved, end: item.end + moved } : item;
    const text = {
      ...cast.text,
      chapters: cast.text.chapters.map((chapter) => ({
        ...shift(chapter),
        parts: chapter.parts.map((part) => shift({ ...part, s: chapter.s })),
        lines: chapter.lines.map((line) => ({ ...line, at: line.at + (chapter.s === two.s ? moved : 0) })),
      })),
      passages: cast.text.passages.map(shift),
    };
    const { payload } = assembleNonFictionGuide({ ...essayAssembleInput(cast, { lines: [], language: 'en' }), text, raw });
    const { through } = holder(payload, 'head-race').lines[0];
    if (!('q' in through)) throw new Error('at the end of the section');
    expect(through.q).toMatch(/for the harvest\.$/u);
    expect(through.o + through.q.length).toBeLessThanOrEqual(one.end);
    expect(shown(payload, 'tail-race')).toEqual([['end 2', 'Channel dug at the mill.']]);
  });

  it('changes nothing but the lines of entries and joins', () => {
    const { payload, cast, input } = built(ANSWERS, (cast) => [unitLines(cast, 1, { 'Hugh Marsh': 'Miller.' })]);
    const silent = cast.merge.entities.map((entity) => ({ ...entity, what: [] }));
    const without = assembleNonFictionGuide({ ...input, merge: { ...cast.merge, entities: silent } }).payload;
    const bare = (guide: StoryGuidePayloadV1) => ({ ...guide, entities: guide.entities.map((entity) => ({ ...entity, lines: [] })) });
    expect(bare(payload)).toEqual(bare(without));
    expect(payload).not.toEqual(without);
  });

  describe('of entries that are one', () => {
    const JOINED: Record<string, Entry[]> = {
      c1p1: [{ name: 'Hugh Marsh', subkind: 'person', what: 'Builder of a mill.' }],
      c1p2: [{ name: 'Ada Finch', subkind: 'person', what: 'Keeper of the accounts.' }],
      c1p3: [{ name: 'Weir Company', subkind: 'organisation', what: 'Body Ada Finch wrote of.' }],
      c2p1: [{ name: 'tail race', subkind: 'term', what: 'Channel dug at the mill.' }],
    };
    /** Makes `member` one with `into` from `words` of `passage` on. */
    const joined = (into: string, member: string, passage: string, words: string) => (cast: EssayCast) => {
      const [id, other] = [cast.id(into), cast.id(member)];
      const kept = cast.review.cast.filter((item) => item.id !== other).map((item) => (item.id === id ? { ...item, members: [id, other] } : item));
      const join = { member: other, into: id, at: cast.span(passage, words) };
      return { ...cast, review: { ...cast.review, cast: kept, joins: [join as EssayCast['review']['joins'][number]] } };
    };

    it('leaves a member its own until its join', () => {
      const { lines } = built(JOINED, undefined, { change: joined('Ada Finch', 'Hugh Marsh', 'c1p3', 'Ada Finch wrote') });
      expect(lines('hugh-marsh')).toEqual([[P1, 'Builder of a mill.']]);
      expect(lines('ada-finch')).toEqual([[P2, 'Keeper of the accounts.']]);
    });

    it('gives a member none from its join on', () => {
      const { lines } = built(JOINED, undefined, { change: joined('Hugh Marsh', 'Ada Finch', 'c1p2', 'Ada Finch kept') });
      expect(lines('ada-finch')).toEqual([]);
      expect(lines('hugh-marsh')).toEqual([[P1, 'Builder of a mill.']]);
    });

    it('gives an entry none where a member that has joined by then has a line, its own early one or one of its unit', () => {
      const early = built(JOINED, undefined, { change: joined('Weir Company', 'Hugh Marsh', 'c1p3', 'Ada Finch wrote') });
      expect(early.lines('hugh-marsh')).toEqual([[P1, 'Builder of a mill.']]);
      expect(early.lines('weir-company')).toEqual([]);
      const silent = { ...JOINED, c1p3: [{ name: 'Weir Company', subkind: 'organisation', what: 'Weir Company' }] };
      const change = joined('tail race', 'Weir Company', 'c2p1', 'The Weir Company bought');
      const write = (cast: EssayCast) => [unitLines(cast, 1, { 'Weir Company': 'A body of owners.' })];
      expect(built(silent, write, { change }).lines('tail-race')).toEqual([]);
      expect(built(silent, undefined, { change }).lines('tail-race')).toEqual([['end 3', 'Channel dug at the mill.']]);
    });
  });
});

describe('passageLaterNames', () => {
  it('finds the later names that working out every name for each passage finds', () => {
    const { text, merge } = essayCast(ANSWERS, NO_GROUPS, BLOCKS);
    const parts = passagesAsParts(text);
    const { unitOf } = linesUnits(parts);
    const quick = passageLaterNames(parts, merge, 'en');
    const lines = ['Ada Finch and the HEAD RACE of the Weir Company', 'the tail race', 'Tarn Mill', 'a finch on the weir', 'The slow wheels'];
    const found = text.passages.map(({ id }) => lines.map((line) => namedLater(line, quick(line, id))));
    const every = text.passages.map(({ id }) => lines.map((line) => namedLater(line, nonFictionLaterNames(unitOf.get(id)!, parts, merge))));
    expect(found.map((list) => list.map((names) => [...names].sort()))).toEqual(every.map((list) => list.map((names) => [...names].sort())));
    expect(found.map((list) => list.map((names) => names.length))).toEqual([
      [3, 1, 0, 0, 0],
      [2, 1, 0, 0, 0],
      [0, 1, 0, 0, 0],
      [0, 0, 0, 0, 0],
    ]);
  });

  it('finds a name whose ending changed its last letters', () => {
    const answers = { c1p1: [{ name: 'Hugh Marsh', subkind: 'person' }], c2p1: [{ name: 'Nagy', subkind: 'person' }] };
    const { text, merge } = essayCast(answers, NO_GROUPS, [BLOCKS[0], ['Here Nagy came to the mill.']]);
    const quick = passageLaterNames(passagesAsParts(text), merge, 'hu');
    for (const line of ['Marsh Naggyal', 'Nagynak', 'Nagy']) expect([line, namedLater(line, quick(line, 'c1p1'))]).toEqual([line, ['Nagy']]);
    expect(namedLater('Marsh Naggyal', quick('Marsh Naggyal', 'c2p1'))).toEqual([]);
  });
});
