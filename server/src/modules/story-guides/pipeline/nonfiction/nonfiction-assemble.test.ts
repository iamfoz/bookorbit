import {
  STORY_GUIDE_ENTITY_KINDS,
  STORY_GUIDE_NONFICTION_TIE_TYPES,
  STORY_GUIDE_SUBKIND_KINDS,
  storyGuideLinkType,
  type StoryGuideAnchor,
  type StoryGuidePayloadV1,
  type StoryGuideSubkind,
} from '@bookorbit/types';

import { assembleStoryGuide } from '../assemble-step';
import type { StoryLinesResult, StoryProfilesResult } from '../story-guide.types';
import { DEFINITION_ANCHORS, assembleNonFictionGuide } from './nonfiction-assemble';
import { ESSAY_NAMES, essayAssembleInput, essayCast, essayLinks } from './nonfiction-book.testing';
import type { NonFictionSummaryResult } from './nonfiction.types';

const RELATIONS = {
  c1p1: [
    { a: 'Clara Dunmore', type: 'studies_at', b: 'Harrow College', quote: 'Dunmore studied at Harrow College' },
    { a: 'Peter Vance', type: 'teaches', b: 'Clara Dunmore', quote: 'she was a pupil of Peter Vance' },
    { a: 'Clara Dunmore', type: 'wrote', b: 'The Quiet Engine', quote: 'described by Clara Dunmore in her essay The Quiet Engine' },
    { a: 'Peter Vance', type: 'argues_against', b: 'willpower', quote: 'Vance rejected the doctrine of willpower' },
    { a: 'willpower', type: 'contrasts_with', b: 'habit loop', quote: 'A habit loop, unlike willpower, needs no effort' },
    { a: 'habit loop', type: 'contrasts_with', b: 'willpower', quote: 'unlike willpower, needs no effort' },
  ],
  c2p1: [
    { a: 'keystone habit', type: 'example_of', b: 'habit loop', quote: 'A keystone habit is an example of a habit loop' },
    { a: 'Vance', type: 'member_of', b: 'Reform Society', quote: 'Vance was a member of the Reform Society' },
    { a: 'Dunmore', type: 'founded', b: 'Reform Society', quote: 'the Reform Society, which Dunmore founded in Leeds' },
    { a: 'Dunmore', type: 'lives_at', b: 'Leeds', quote: 'Dunmore lived in Leeds for ten years' },
  ],
};

function guide() {
  const cast = essayCast();
  const lines: StoryLinesResult[] = [
    {
      through: { chapter: 1, part: null },
      lines: [
        { entity: cast.id('habit loop'), name: 'habit loop', text: 'A cue, a routine and a reward in sequence.' },
        { entity: cast.id('Clara Dunmore'), name: 'Clara Dunmore', text: 'Essayist who first described the habit loop.' },
      ],
      dropped: [],
      rewritten: 0,
    },
  ];
  const profiles: StoryProfilesResult[] = [
    {
      through: { chapter: 1, part: null },
      profiles: [
        { entity: cast.id('willpower'), name: 'willpower', text: 'The capacity to act against a present wish, which the book sets against habit.' },
      ],
      dropped: [],
      rewritten: 0,
    },
  ];
  const summaries: NonFictionSummaryResult[] = [
    {
      through: { chapter: 1, part: null },
      text: 'Habits run as loops. Dunmore described them.',
      dropped: null,
      rewritten: false,
      claim: 'Habits run as loops.',
    },
    { through: { chapter: 2, part: null }, text: 'A keystone habit changes others.', dropped: null, rewritten: false, claim: null },
  ];
  const input = essayAssembleInput(cast, { ties: essayLinks(cast, RELATIONS), lines, profiles, summaries });
  return { cast, input, ...assembleNonFictionGuide(input) };
}

function anchorsOf(payload: StoryGuidePayloadV1): StoryGuideAnchor[] {
  return [
    ...payload.entities.flatMap((entity) => [
      ...entity.names.map((name) => name.at),
      ...entity.lines.map((line) => line.through),
      ...(entity.profiles ?? []).map((line) => line.through),
      ...(entity.defined ?? []),
    ]),
    ...payload.ties.flatMap((tie) => [tie.at, ...tie.quotes]),
    ...(payload.links ?? []).flatMap((link) => [link.at, ...link.quotes]),
    ...(payload.summaries ?? []).map((line) => line.through),
  ];
}

describe('assembleNonFictionGuide', () => {
  const { cast, input, payload, dropped } = guide();
  const entity = (key: string) => payload.entities.find((item) => item.key === key)!;

  it('is the story payload with only optional fields and early lines added', () => {
    const story = assembleStoryGuide(input).payload;
    const bare: StoryGuidePayloadV1 = JSON.parse(JSON.stringify(payload));
    delete bare.variant;
    delete bare.links;
    for (const item of bare.entities) {
      delete item.subkind;
      delete item.defined;
    }
    for (const line of bare.summaries ?? []) delete line.claim;
    const unordered = (built: StoryGuidePayloadV1) => {
      const byText = (a: { text: string }, b: { text: string }) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0);
      return { ...built, entities: built.entities.map((item) => ({ ...item, lines: [], names: [...item.names].sort(byText) })) };
    };
    for (const item of story.entities.filter((one) => one.lines.length > 0)) expect(entity(item.key).lines).toEqual(item.lines);
    expect(entity('stoics').lines).toEqual([{ through: { s: 2, end: true }, text: 'Taught the doctrine of willpower' }]);
    expect(unordered(bare)).toEqual(unordered(JSON.parse(JSON.stringify(story))));
    expect(payload.format).toBe(1);
    expect(payload.variant).toBe('nonfiction');
    expect(dropped).toEqual({ names: 0, entries: 0, lines: 0, profiles: 0, summaries: 0, quotes: 0, definitions: 0, links: 0 });
  });

  it('lists the names of an entry and of a join in reading order', () => {
    const story = assembleStoryGuide(input).payload;
    const listed = (built: StoryGuidePayloadV1) => built.entities.find((item) => item.key === 'keystone-habit')!.names.map((name) => name.text);
    expect(listed(story)).toEqual(['keystone habit', 'Keystone habits']);
    expect(listed(payload)).toEqual(['Keystone habits', 'keystone habit']);
    const place = (at: StoryGuideAnchor) => [payload.sections.findIndex((item) => item.s === at.s), 'o' in at ? at.o : Infinity];
    for (const item of [...payload.entities, ...payload.entities.flatMap((one) => one.joins)]) {
      const places = item.names.map((name) => place(name.at));
      for (let index = 1; index < places.length; index++) {
        expect(
          places[index][0] > places[index - 1][0] || (places[index][0] === places[index - 1][0] && places[index][1] >= places[index - 1][1]),
        ).toBe(true);
      }
    }

    const cast = essayCast(
      {
        c1p1: [
          { name: 'Reform Club', subkind: 'organisation' },
          { name: 'drift', subkind: 'term', definition: 'the slow loss of a purpose' },
        ],
        c2p1: [{ name: 'Drifts', subkind: 'term', definition: 'losses of that kind' }],
      },
      (id) => [{ ids: [id('drift'), id('Drifts')], from: 2 }],
      [['The Reform Club spoke of drift, by which is meant the slow loss of a purpose.'], ['Drifts are losses of that kind, it was said.']],
    );
    const member = cast.id('Drifts');
    const later = { text: 'losses', key: 'losses', at: { passage: 'c2p1', offset: 'Drifts are '.length, text: 'losses' } };
    const merge = {
      ...cast.merge,
      entities: cast.merge.entities.map((item) => (item.id === member ? { ...item, names: [later, ...item.names] } : item)),
    };
    const joinNames = (built: StoryGuidePayloadV1) => built.entities.flatMap((item) => item.joins)[0].names.map((name) => name.text);
    const joinedInput = { ...essayAssembleInput(cast), merge };
    expect(joinNames(assembleStoryGuide(joinedInput).payload)).toEqual(['losses', 'Drifts']);
    expect(joinNames(assembleNonFictionGuide(joinedInput).payload)).toEqual(['Drifts', 'losses']);
  });

  describe('the title of a file of several chapters', () => {
    const long = (seed: string) => `${seed} ${'and so the talk went on about it '.repeat(8).trim()}.`;
    const preface = ['PREFACE', long('I gave these talks in winter')];
    const contents = ['CONTENTS', 'LECTURE I.', 'LECTURE II.', 'LECTURE III.', 'LECTURE IV.'];
    const talks = ['LECTURE I.', long('Salt'), 'LECTURE II.', long('Wool'), long('Wool'), 'LECTURE III.', long('Glass')];
    const built = (lines: string[], more: { left?: string[]; notes?: string[] } = {}) => {
      const cast = essayCast({}, () => [], [lines, ['LECTURE IV.', long('Iron')]]);
      const passages = cast.text.passages.map((passage) =>
        passage.chapter === 1 ? { ...passage, text: lines.filter((line) => !more.left?.includes(line)).join('\n') } : passage,
      );
      const body = passages.find((passage) => passage.chapter === 1)!;
      const noteRanges = more.notes
        ? { [body.id]: more.notes.map((note) => ({ start: body.text.indexOf(note), end: body.text.indexOf(note) + note.length })) }
        : {};
      const chapters = cast.text.chapters.map((chapter, index) => ({ ...chapter, title: index === 0 ? 'LECTURE II.' : 'LECTURE IV.' }));
      const text = { ...cast.text, chapters, passages, noteRanges };
      const before = JSON.stringify(text);
      const titles = assembleNonFictionGuide({ ...essayAssembleInput(cast), text }).payload.sections.map((item) => item.title);
      expect(JSON.stringify(text)).toBe(before);
      return titles;
    };

    it('is their range, and the text result keeps its own', () => {
      expect(built(talks)).toEqual(['LECTURE I. \u2013 LECTURE III.', 'LECTURE IV.']);
      expect(built([...preface, ...talks])).toEqual(['LECTURE I. \u2013 LECTURE III.', 'LECTURE IV.']);
    });

    it('is not read from what was left out or from notes', () => {
      const cut = [...preface, ...contents.filter((line) => !talks.includes(line))];
      expect(built([...cut, ...talks], { left: cut })[0]).toBe('LECTURE I. \u2013 LECTURE III.');
      const note = `LECTURE V.`;
      const body = long('A note on tin');
      expect(built([...talks, note, body], { notes: [note, body] })[0]).toBe('LECTURE I. \u2013 LECTURE III.');
      expect(built([...talks, note, body])[0]).toBe('LECTURE I. \u2013 LECTURE V.');
    });

    it('stays the chapter\u2019s own where the file holds the end of one chapter and the start of the next', () => {
      expect(built([long('Salt'), long('Salt'), 'LECTURE II.', long('Wool')])[0]).toBe('LECTURE II.');
    });
  });

  it('titles a section by the chapter read from it, and leaves a section with no chapter its own title', () => {
    const sections = [
      { ...input.sections[0], title: 'FOOTNOTES:' },
      { ...input.sections[1], title: null },
      { s: 9, title: 'Index', chars: 10, h: 'abcdef12' },
    ];
    const text = {
      ...input.text,
      chapters: input.text.chapters.map((chapter, index) => ({ ...chapter, title: index === 0 ? 'CHAPTER I. OF HABIT.' : null })),
    };
    const built = assembleNonFictionGuide({ ...input, sections, text }).payload;
    expect(built.sections).toEqual([
      { s: input.sections[0].s, title: 'CHAPTER I. OF HABIT.', chars: input.sections[0].chars, h: input.sections[0].h },
      { s: input.sections[1].s, title: null, chars: input.sections[1].chars, h: input.sections[1].h },
      { s: 9, title: 'Index', chars: 10, h: 'abcdef12' },
    ]);
    expect(assembleStoryGuide({ ...input, sections, text }).payload.sections[0].title).toBe('FOOTNOTES:');
  });

  it('ends a chapter at its own last words where its section goes on with matter left out', () => {
    const [chapter] = input.text.chapters;
    const text = {
      ...input.text,
      backMatter: [{ s: chapter.s, start: chapter.end, end: chapter.end + 100, role: 'notes' as const, heading: 'Notes' }],
    };
    const { payload: built } = assembleNonFictionGuide({ ...input, text });
    const [summary, next] = built.summaries!;
    const raw = input.raw.get(chapter.s)!;
    expect(summary.claim).toBe('Habits run as loops.');
    expect(summary.through).toMatchObject({ s: chapter.s, q: expect.any(String) });
    const { o, q } = summary.through as { o: number; q: string };
    expect(raw.slice(o)).toMatch(/\S/u);
    expect(raw.slice(o + q.length).trim()).toBe('');
    expect(next.through).toEqual({ s: input.text.chapters[1].s, end: true });
    const ends = (part: StoryGuidePayloadV1) => (JSON.stringify(part).match(new RegExp(`"s":${chapter.s},"end":true`, 'gu')) ?? []).length;
    expect(ends(payload)).toBeGreaterThan(0);
    expect(ends(built)).toBe(0);
  });

  it('files every entry under one of the six kinds and ships the subkind that maps to it', () => {
    expect(payload.entities.map((item) => [item.key, item.kind, item.subkind])).toEqual([
      ['habit-loop', 'idea', 'term'],
      ['clara-dunmore', 'character', 'person'],
      ['the-quiet-engine', 'object', 'work'],
      ['harrow-college', 'group', 'organisation'],
      ['peter-vance', 'character', 'person'],
      ['willpower', 'idea', 'concept'],
      ['stoics', 'group', 'school'],
      ['keystone-habit', 'idea', 'term'],
      ['reform-society', 'group', 'organisation'],
      ['leeds', 'place', 'place'],
    ]);
    for (const item of payload.entities) {
      expect(STORY_GUIDE_ENTITY_KINDS).toContain(item.kind);
      expect(STORY_GUIDE_SUBKIND_KINDS[item.subkind as StoryGuideSubkind]).toBe(item.kind);
    }
    expect(payload.entities.some((item) => item.key.includes('kern'))).toBe(false);
  });

  it('ships no subkind that the final kind contradicts', () => {
    const wrong = {
      ...cast.merge,
      subkinds: { ...cast.merge.subkinds, [cast.id('Stoics')]: 'person' as const, [cast.id('Leeds')]: undefined as never },
    };
    const built = assembleNonFictionGuide({ ...input, merge: wrong }).payload;
    expect(built.entities.find((item) => item.key === 'stoics')).not.toHaveProperty('subkind');
    expect(built.entities.find((item) => item.key === 'leeds')).not.toHaveProperty('subkind');
    expect(built.entities.find((item) => item.key === 'willpower')!.subkind).toBe('concept');
  });

  it('anchors where the book defines a term, and gives no such field to an entry without a definition', () => {
    const raw = cast.raw.get(2)!;
    const words = 'a cue, a routine and a reward that follow one another';
    expect(entity('habit-loop').defined).toEqual([{ s: 2, o: raw.indexOf(words), q: words }]);
    expect(entity('willpower').defined).toHaveLength(1);
    expect(entity('keystone-habit').defined).toEqual([
      { s: 3, o: cast.raw.get(3)!.indexOf('habits that change'), q: 'habits that change other habits' },
    ]);
    expect(entity('clara-dunmore')).not.toHaveProperty('defined');
  });

  it('keeps at most three definitions, in reading order, each once', () => {
    const at = (words: string) => cast.span('c1p1', words);
    const spans = [
      at('needs no effort'),
      at('a cue, a routine and a reward that follow one another'),
      at('a cue, a routine and a reward that follow one another'),
      at('first described by Clara Dunmore'),
      at('A habit loop, unlike willpower'),
    ];
    const merge = { ...cast.merge, definitions: { [cast.id('habit loop')]: spans } };
    const built = assembleNonFictionGuide({ ...input, merge });
    const defined = built.payload.entities.find((item) => item.key === 'habit-loop')!.defined!;
    expect(defined).toHaveLength(DEFINITION_ANCHORS);
    expect(defined.map((anchor) => ('q' in anchor ? anchor.q : ''))).toEqual([
      'a cue, a routine and a reward that follow one another',
      'first described by Clara Dunmore',
      'A habit loop, unlike willpower',
    ]);
  });

  it('counts a definition it cannot anchor and ships the rest', () => {
    const merge = {
      ...cast.merge,
      definitions: {
        [cast.id('willpower')]: [{ passage: 'c1p1', offset: 100_000, text: 'not there' }, ...cast.merge.definitions[cast.id('willpower')]],
      },
    };
    const built = assembleNonFictionGuide({ ...input, merge });
    expect(built.dropped.definitions).toBe(1);
    expect(built.payload.entities.find((item) => item.key === 'willpower')!.defined).toHaveLength(1);
  });

  it('keeps only the literal tie types among the ties, and the rest as links', () => {
    expect(payload.ties.map((tie) => tie.key)).toEqual([
      'clara-dunmore|studies_at|harrow-college',
      'peter-vance|teaches|clara-dunmore',
      'peter-vance|member_of|reform-society',
      'clara-dunmore|lives_at|leeds',
    ]);
    for (const tie of payload.ties) expect(STORY_GUIDE_NONFICTION_TIE_TYPES).toContain(tie.type);
    expect(payload.links!.map((link) => link.key)).toEqual([
      'clara-dunmore|wrote|the-quiet-engine',
      'peter-vance|argues_against|willpower',
      'habit-loop|contrasts_with|willpower',
      'keystone-habit|example_of|habit-loop',
      'clara-dunmore|founded|reform-society',
    ]);
    const keys = new Set(payload.entities.map((item) => item.key));
    for (const link of payload.links!) {
      expect(storyGuideLinkType(link.type)).toBeDefined();
      expect(link.label).toBe(storyGuideLinkType(link.type)!.label);
      expect(keys.has(link.a) && keys.has(link.b)).toBe(true);
    }
  });

  describe('from where a tie or a link holds', () => {
    const PEOPLE = {
      c1p1: [
        { name: 'Hugh Marsh', subkind: 'person' },
        { name: 'Ann Dale', subkind: 'person' },
        { name: 'free trade', subkind: 'concept' },
        { name: 'bounty', subkind: 'concept' },
      ],
    };
    const build = (block: string, relation: { a: string; type: string; b: string; quote: string }) => {
      const book = essayCast(PEOPLE, undefined, [[block]]);
      const built = assembleNonFictionGuide(essayAssembleInput(book, { ties: essayLinks(book, { c1p1: [relation] }) })).payload;
      return [...built.ties, ...built.links!][0];
    };

    it('is its first quote, also when an end is first named inside it', () => {
      const text = 'The mill was old. In the wet spring of that long year, with the mill shut and the river high, Hugh Marsh married Ann Dale.';
      const quote = 'In the wet spring of that long year, with the mill shut and the river high, Hugh Marsh married Ann Dale';
      const tie = build(text, { a: 'Hugh Marsh', type: 'spouse_of', b: 'Ann Dale', quote });
      expect(tie.at).toEqual(tie.quotes[0]);
      expect(tie.quotes).toEqual([{ s: 2, o: text.indexOf('In the wet'), q: quote.split(' ').slice(0, 12).join(' ') }]);
    });

    it('is the first mention of an end that is named only after the quote', () => {
      const text = 'The struggle was long, and no struggle of its day between free trade and any bounty was longer.';
      const link = build(text, { a: 'free trade', type: 'contrasts_with', b: 'bounty', quote: 'The struggle was long' });
      expect(link.at).toEqual({ s: 2, o: text.indexOf('bounty'), q: 'bounty' });
      expect(link.quotes).toMatchObject([{ o: 0 }]);
    });
  });

  it('folds a symmetric link stated both ways into one, its ends in key order, counting each statement', () => {
    const contrast = payload.links!.find((link) => link.type === 'contrasts_with')!;
    expect(contrast).toMatchObject({ a: 'habit-loop', b: 'willpower', count: 2 });
    expect(contrast.quotes).toHaveLength(2);
    expect(payload.links!.find((link) => link.type === 'wrote')).toMatchObject({ a: 'clara-dunmore', b: 'the-quiet-engine', count: 1 });
  });

  it('keeps at most three quotes of a link and counts them all', () => {
    const [found] = essayLinks(cast, { c1p1: [RELATIONS.c1p1[3]] })[0].links;
    const quotes = ['Vance rejected', 'rejected the doctrine', 'the doctrine of willpower', 'Vance rejected the doctrine of willpower'];
    const links = quotes.map((words) => ({ ...found, quote: cast.span('c1p1', words) }));
    const built = assembleNonFictionGuide({ ...input, ties: [{ passage: 'c1p1', narrator: null, kept: [], dropped: [], links }] });
    expect(built.payload.links).toHaveLength(1);
    expect(built.payload.links![0]).toMatchObject({ count: 4, key: 'peter-vance|argues_against|willpower' });
    expect(built.payload.links![0].quotes).toHaveLength(3);
  });

  it('leaves out a link of an unknown type, with an end that is no entry, or whose quote cannot be anchored', () => {
    const [found] = essayLinks(cast, { c1p1: [RELATIONS.c1p1[3]] })[0].links;
    const links = [
      { ...found, type: 'admires' as never },
      { ...found, bEntity: 999 },
      { ...found, quote: { passage: 'c1p1', offset: 100_000, text: 'not there' } },
      { ...found, bEntity: found.aEntity },
    ];
    const built = assembleNonFictionGuide({ ...input, ties: [{ passage: 'c1p1', narrator: null, kept: [], dropped: [], links }] });
    expect(built.payload.links).toEqual([]);
    expect(built.payload.ties).toEqual([]);
    expect(built.dropped.links).toBe(3);
  });

  it('reads plain story results: an empty list of links, no subkind, no claim', () => {
    const plain = assembleNonFictionGuide({
      ...input,
      merge: { entities: cast.merge.entities, placement: cast.merge.placement },
      ties: [{ passage: 'c1p1', narrator: null, kept: [], dropped: [] }],
      summaries: [{ through: { chapter: 1, part: null }, text: 'A summary.', dropped: null, rewritten: false }],
    }).payload;
    expect(plain.variant).toBe('nonfiction');
    expect(plain.links).toEqual([]);
    expect(plain.entities.some((item) => 'subkind' in item || 'defined' in item)).toBe(false);
    expect(plain.summaries).toEqual([{ through: { s: 2, end: true }, text: 'A summary.' }]);
  });

  it('keeps the claim beside the summary it belongs to, and none where the step kept none', () => {
    expect(payload.summaries).toEqual([
      { through: { s: 2, end: true }, text: 'Habits run as loops. Dunmore described them.', claim: 'Habits run as loops.' },
      { through: { s: 3, end: true }, text: 'A keystone habit changes others.' },
    ]);
  });

  it('writes every anchor as words of the raw text', () => {
    const anchors = anchorsOf(payload);
    expect(anchors.length).toBeGreaterThan(30);
    for (const anchor of anchors) {
      const raw = cast.raw.get(anchor.s);
      expect(raw).toBeDefined();
      if ('o' in anchor) expect(raw!.slice(anchor.o, anchor.o + anchor.q.length)).toBe(anchor.q);
    }
  });

  it('counts a definition of a joined entry for the entry it joined, from the join on', () => {
    const joined = essayCast(
      {
        c1p1: [
          { name: 'Reform Club', subkind: 'organisation' },
          { name: 'drift', subkind: 'term', definition: 'the slow loss of a purpose' },
        ],
        c2p1: [{ name: 'Drifts', subkind: 'term', definition: 'losses of that kind' }],
      },
      (id) => [{ ids: [id('drift'), id('Drifts')], from: 2 }],
      [['The Reform Club spoke of drift, by which is meant the slow loss of a purpose.'], ['Drifts are losses of that kind, it was said.']],
    );
    expect(joined.review.joins).toHaveLength(1);
    const built = assembleNonFictionGuide(essayAssembleInput(joined)).payload;
    const drift = built.entities.find((item) => item.key === 'drift')!;
    expect(drift.defined!.map((anchor) => ('q' in anchor ? [anchor.s, anchor.q] : []))).toEqual([
      [2, 'the slow loss of a purpose'],
      [3, 'losses of that kind'],
    ]);
    expect(Object.keys(ESSAY_NAMES)).toEqual(['c1p1', 'c2p1']);
  });

  describe('an idea the names step listed late', () => {
    const early = 'Dunmore left freedom of habit alone. So habit grew, and habit rules.';
    const cast = essayCast(
      {
        c1p1: [
          { name: 'freedom of habit', subkind: 'concept', definition: 'a will of its own' },
          { name: 'Reform Club', subkind: 'organisation' },
        ],
        c2p1: [
          { name: 'habit', subkind: 'concept', definition: 'a deed done without thought' },
          { name: 'Reform Club', subkind: 'organisation' },
        ],
      },
      undefined,
      [
        [
          'Of Habit',
          'ON HABIT.',
          'On Habit, a tract.',
          '[1] See habit in Kern.',
          'By freedom of habit I mean a will of its own. The Reform Club met.',
          early,
        ],
        ['Habit is a deed done without thought. The Reform Club knew it.'],
      ],
    );
    const text = {
      ...cast.text,
      chapters: cast.text.chapters.map((chapter, index) => (index === 0 ? { ...chapter, title: 'I. Of Habit' } : chapter)),
    };
    const lines: StoryLinesResult[] = [
      {
        through: { chapter: 2, part: null },
        lines: [{ entity: cast.id('habit'), name: 'habit', text: 'A deed done without thought.' }],
        dropped: [],
        rewritten: 0,
      },
    ];
    const input = { ...essayAssembleInput(cast, { lines, title: 'On Habit' }), text };
    const built = assembleNonFictionGuide(input).payload;
    const entry = (guide: StoryGuidePayloadV1, name: string) => guide.entities.find((item) => item.name === name)!;

    it('is first named where the text first uses its name: not in a heading, the title of the book, a note or a longer name', () => {
      expect(entry(assembleStoryGuide(input).payload, 'habit').names[0].at).toMatchObject({ s: 3 });
      const [first] = entry(built, 'habit').names;
      expect(first.at).toMatchObject({ s: 2, q: 'habit' });
      const raw = cast.raw.get(2)!;
      expect('o' in first.at && first.at.o).toBe(raw.indexOf('habit grew'));
    });

    it('is so for a substance or an apparatus too, which keeps its subkind, and for no work', () => {
      const first = (subkind: string) => {
        const listed = essayCast({ c1p1: [], c2p1: [{ name: 'madder', subkind }] }, undefined, [
          ['Then madder grew by the wall.'],
          ['By madder I mean a red root. The madder is red.'],
        ]);
        const [item] = assembleNonFictionGuide(essayAssembleInput(listed)).payload.entities;
        return [item.kind, item.subkind, item.names[0].at.s];
      };
      expect(first('concept')).toEqual(['idea', 'concept', 2]);
      expect(first('substance')).toEqual(['object', 'substance', 2]);
      expect(first('apparatus')).toEqual(['object', 'apparatus', 2]);
      expect(first('work')).toEqual(['object', 'work', 3]);
    });

    it('leaves the heading the names step found it in for its first use in that passage', () => {
      const listed = essayCast({ c1p1: [{ name: 'habit', subkind: 'concept' }] }, undefined, [['ON HABIT.', 'So habit grew, and habit rules.']]);
      const at = (title: string) => {
        const [name] = assembleNonFictionGuide(essayAssembleInput(listed, { title })).payload.entities[0].names;
        return 'q' in name.at ? name.at.q : null;
      };
      expect([at('On Habit'), at('Another Book')]).toEqual(['habit', 'HABIT']);
    });

    it('stays where the names step found it when only a capital marks it, or it is a function word or very short', () => {
      const listed = essayCast(
        {
          c2p1: ['State', 'Will', 'law'].map((name) => ({ name, subkind: 'concept' })),
        },
        undefined,
        [
          ['The state of the roads will improve.', 'So the State will act.', 'Dunmore, LAW clerk, met his brother in law.'],
          ['Here the State rules men. In all things the Will is lord, and the Will is blind. There is law in it.'],
        ],
      );
      const { payload } = assembleNonFictionGuide(essayAssembleInput(listed));
      expect(entry(payload, 'State').names[0].at).toMatchObject({ s: 3, q: 'State' });
      expect(entry(payload, 'law').names[0].at).toMatchObject({ s: 3, q: 'law' });
      expect(entry(payload, 'Will').names[0].at).toMatchObject({ s: 3, q: 'Will' });
    });

    it('is not first named in a citation, nor by an adjective of its letters before a noun', () => {
      const late = ['Then the moral of it is plain. The moral lasts.', 'So habit rules, and habit lasts.'];
      const blocks = [['Some say so (Habit, 1901).', 'A moral tale was told.'], late];
      const names = ['habit', 'moral'].map((name) => ({ name, subkind: 'concept' }));
      const listed = essayCast({ c2p1: names.map((item) => ({ ...item, definition: '' })) }, undefined, blocks);
      const { payload } = assembleNonFictionGuide(essayAssembleInput(listed));
      expect(['habit', 'moral'].map((name) => entry(payload, name).names[0].at.s)).toEqual([3, 3]);
    });

    it('takes a word of the text for an idea though it is the whole title of the book', () => {
      const listed = essayCast({ c2p1: [{ name: 'habit', subkind: 'concept' }] }, undefined, [
        ['HABIT', 'Habit grew with him.'],
        ['So habit rules, and habit lasts.'],
      ]);
      const { payload } = assembleNonFictionGuide(essayAssembleInput(listed, { title: 'Habit' }));
      expect(entry(payload, 'habit').names[0].at).toMatchObject({ s: 2, q: 'Habit' });
    });

    it('leaves a heading or a longer name of another entry with every name the entry has', () => {
      const listed = essayCast(
        {
          c1p1: [
            { name: 'rule of habit', aliases: ['habit'], subkind: 'concept' },
            { name: 'force of habit', subkind: 'concept' },
          ],
        },
        undefined,
        [
          [
            'ON THE RULE OF HABIT.',
            'The force of habit is great. The force of habit grows. Then habit rules, by the rule of habit. The rule of habit lasts.',
          ],
        ],
      );
      const { payload: named } = assembleNonFictionGuide(essayAssembleInput(listed, { title: 'On the Rule of Habit' }));
      const body = listed.raw.get(2)!;
      expect(entry(named, 'rule of habit').names.map((name) => [name.text, 'o' in name.at && name.at.o])).toEqual([
        ['habit', body.indexOf('habit rules')],
        ['rule of habit', body.indexOf('rule of habit')],
      ]);
    });

    it('shows no line or definition before the text that supports it, and moves no other entry', () => {
      const story = assembleStoryGuide(input).payload;
      expect(entry(built, 'habit').lines).toEqual(entry(story, 'habit').lines);
      expect(entry(built, 'habit').lines.map((line) => line.through.s)).toEqual([3]);
      expect(entry(built, 'habit').defined?.map((anchor) => anchor.s)).toEqual([3]);
      for (const name of ['freedom of habit', 'Reform Club']) expect(entry(built, name).names).toEqual(entry(story, name).names);
    });

    it('gives up another name that is the own name of another idea', () => {
      const [phrase, word] = [cast.id('freedom of habit'), cast.id('habit')];
      const names = [...cast.merge.entities[phrase].names, ...cast.merge.entities[word].names];
      const merge = { ...cast.merge, entities: cast.merge.entities.map((item) => (item.id === phrase ? { ...item, names } : item)) };
      const shared = { ...input, merge };
      expect(entry(assembleStoryGuide(shared).payload, 'freedom of habit').names.map((name) => name.text)).toContain('habit');
      expect(entry(assembleNonFictionGuide(shared).payload, 'freedom of habit').names.map((name) => name.text)).toEqual(['freedom of habit']);
    });
  });
});
