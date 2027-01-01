import { createHash } from 'crypto';

import { STORY_GUIDE_SUBKIND_KINDS } from '@bookorbit/types';

import { AiUnitSkipped } from '../../../ai-jobs/ai-feature';
import { entityKind } from '../merge-step';
import { REVIEW_SCHEMA, REVIEW_SYSTEM, applyReview, reviewGroups, reviewRequests } from '../review-step';
import { fakeStepContext } from '../step-context.testing';
import type { StoryReviewResult } from '../story-guide.types';
import { essayCast } from './nonfiction-book.testing';
import { nonFictionLinesRows } from './nonfiction-lines-step';
import {
  EMPTY_ANSWER_ROWS,
  GROUP_MAX,
  LISTED_MAX,
  NEIGHBOUR_MIN_GROUPS,
  NON_FICTION_REVIEW_SYSTEM,
  TRUSTED_MIN_GROUPS,
  TRUSTED_SHARE,
  applyNonFictionAnswers,
  applyNonFictionReview,
  nonFictionReviewAiStep,
  nonFictionReviewGroups,
  nonFictionReviewRequests,
  nonFictionReviewRetries,
  oversizedGroup,
  trustedAnswer,
  walksTheList,
  type NonFictionCastReviewResult,
} from './nonfiction-review-step';

/** A cast of bodies, a place and ideas that share no name. */
function society() {
  return essayCast({
    c1p1: [
      { name: 'Stoics', subkind: 'school' },
      { name: 'willpower', subkind: 'concept' },
      { name: 'Harrow College', subkind: 'organisation' },
    ],
    c2p1: [
      { name: 'the Reform Society', subkind: 'organisation' },
      { name: 'Leeds', subkind: 'place' },
      { name: 'keystone habit', subkind: 'term' },
    ],
  });
}

describe('non-fiction review prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(createHash('sha256').update(NON_FICTION_REVIEW_SYSTEM).digest('hex').slice(0, 16)).toBe('d09a3495674da174');
  });

  it('is not the story prompt and asks for the same answer shape', () => {
    expect(NON_FICTION_REVIEW_SYSTEM).not.toBe(REVIEW_SYSTEM);
    expect(NON_FICTION_REVIEW_SYSTEM).not.toContain('novel');
    expect(NON_FICTION_REVIEW_SYSTEM.endsWith('{"groups": [{"ids": [1, 2], "from": 3}]}')).toBe(true);
  });

  it('sends the story review lines and schema under its own prompt', () => {
    const { merge, text } = essayCast();
    const requests = nonFictionReviewRequests(merge, text);
    const story = reviewRequests(merge, text);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({ ...story[0], system: NON_FICTION_REVIEW_SYSTEM });
    expect(requests[0].schema).toBe(REVIEW_SCHEMA);
    expect(requests[0].user.split('\n')[0]).toBe('0 | habit loop |  | idea | 1,2 | cue, routine and reward in sequence');
  });

  it('cuts a reference list too large for the context into batches', () => {
    const { merge, text } = essayCast();
    expect(nonFictionReviewRequests(merge, text, 16_300).length).toBeGreaterThan(1);
  });
});

describe('nonFictionReviewGroups', () => {
  it('dates every group no later than its later member first chapter, whatever the model answered', () => {
    const { merge, text, id } = essayCast();
    const answered = [
      { ids: [id('habit loop'), id('keystone habit')], from: 9 },
      { ids: [id('willpower'), id('Stoics')], from: 0 },
      { ids: [id('Leeds')], from: 2 },
      { ids: [id('Leeds'), 99], from: 2 },
      'nonsense',
    ];
    expect(reviewGroups(answered, merge, text).map((group) => group.from)).toEqual([9, 1]);
    expect(nonFictionReviewGroups(answered, merge, text)).toEqual([
      { ids: [id('habit loop'), id('keystone habit')], from: 2, modelFrom: 2 },
      { ids: [id('willpower'), id('Stoics')], from: 1, modelFrom: 0 },
    ]);
    expect(nonFictionReviewGroups([{ ids: [id('habit loop'), id('keystone habit')] }], merge, text)[0]).toMatchObject({ from: 2, modelFrom: null });
  });
});

describe('applyNonFictionReview', () => {
  it('joins two entries only on name evidence', () => {
    const { merge, text, id } = society();
    const more = essayCast();
    expect(merge.entities.map((entity) => entity.name)).toContain('Reform Society');
    const groups = [
      { ids: [id('Stoics'), id('willpower')], from: 1 },
      { ids: [id('Harrow College'), id('Leeds')], from: 2 },
    ];
    const apart = applyNonFictionReview(groups, merge, text);
    expect(apart.joins).toEqual([]);
    expect(apart.cast).toHaveLength(merge.entities.length);
    expect(applyNonFictionReview([{ ids: [more.id('habit loop'), more.id('keystone habit')], from: 2 }], more.merge, more.text).joins).toEqual([]);
  });

  it('joins one body under two forms of its name, at the later entry first sighting and never as a reveal', () => {
    const { text, merge, id } = essayCast(
      {
        c1p1: [{ name: 'Reform Club', subkind: 'organisation' }],
        c2p1: [{ name: 'Leeds', subkind: 'place' }],
        c3p1: [{ name: 'Reform Clubs', subkind: 'organisation' }],
      },
      undefined,
      [['The Reform Club met weekly.'], ['Nothing happened in Leeds.'], ['Two Reform Clubs were founded, it was said.']],
    );
    expect(merge.entities.map((entity) => entity.name)).toEqual(['Reform Club', 'Leeds', 'Reform Clubs']);
    const late = [{ ids: [id('Reform Club'), id('Reform Clubs')], from: 9 }];
    const review = applyNonFictionReview(late, merge, text);
    expect(review.joins).toEqual([
      { member: id('Reform Clubs'), into: id('Reform Club'), chapter: 3, at: merge.entities[id('Reform Clubs')].names[0].at, reveal: false },
    ]);
    expect(review.cast.find((entity) => entity.members.length === 2)).toMatchObject({ kind: 'group', name: 'Reform Club' });
    expect(review.blocked).toEqual([]);
    const story = applyReview(reviewGroups(late, merge, text), merge, text);
    expect(story.joins).toEqual([]);
    expect(story.blocked).toContainEqual({ id: id('Reform Clubs'), reason: 'reveal-without-quote' });
  });
});

/** People a book cites by surname: a couple, two bearers of one surname in different chapters, and lone surnames. */
function cited() {
  return essayCast(
    {
      c1p1: [
        { name: 'Mr. Taylor', subkind: 'person' },
        { name: 'Mrs. Taylor', subkind: 'person' },
        { name: 'General Sir Samuel Bentham', subkind: 'person' },
        { name: 'Jeremy Bowring', subkind: 'person' },
      ],
      c2p1: [
        { name: 'Leeds', subkind: 'place' },
        { name: 'John Knox', subkind: 'person', what: 'a stern preacher of the northern church' },
        { name: 'Samuel Bowring', subkind: 'person' },
      ],
      c3p1: [
        { name: 'Bentham', subkind: 'person' },
        { name: 'Knox', subkind: 'person', what: 'preacher who shaped the northern church' },
      ],
    },
    undefined,
    [
      ['He dined at the house of Mr. Taylor. Mrs. Taylor was there. He travelled with General Sir Samuel Bentham and met Jeremy Bowring.'],
      ['Nothing happened in Leeds. John Knox preached there. Samuel Bowring came.'],
      ['In the apt language of Bentham it is called evidence. Knox wrote again.'],
    ],
  );
}

describe('walksTheList', () => {
  const runs = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ ids: [from + index * 2, from + index * 2 + 1] }));
  const scattered = (count: number) => Array.from({ length: count }, (_, index) => ({ ids: [index, index + 40] }));

  it('sees an answer that pairs off neighbouring ids instead of finding matches', () => {
    expect(walksTheList(runs(NEIGHBOUR_MIN_GROUPS))).toBe(true);
    expect(walksTheList([...runs(6), ...scattered(4), { ids: [70, 71, 72] }])).toBe(true);
  });

  it('trusts an answer of scattered matches, and one too small to show a pattern', () => {
    expect(walksTheList(scattered(20))).toBe(false);
    expect(walksTheList([...runs(5), ...scattered(5)])).toBe(false);
    expect(walksTheList(runs(NEIGHBOUR_MIN_GROUPS - 1))).toBe(false);
    expect(walksTheList([])).toBe(false);
  });
});

describe('joins of people a book cites by surname', () => {
  const pairs = (review: { joins: { member: number; into: number }[] }) => review.joins.map((join) => [join.member, join.into]);

  it('never joins two names with different honorifics, even when the review lists them together', () => {
    const { merge, text, id } = cited();
    const review = applyNonFictionReview([{ ids: [id('Mr. Taylor'), id('Mrs. Taylor')], from: 1 }], merge, text);
    expect(pairs(review)).toEqual([]);
    expect(review.undone).toContainEqual({ member: id('Mrs. Taylor'), into: id('Mr. Taylor'), reason: 'honorifics-differ' });
    expect(review.blocked).toContainEqual({ id: id('Mrs. Taylor'), reason: 'another-person' });
    expect(review.cast.filter((entity) => entity.name.endsWith('Taylor')).map((entity) => entity.members)).toEqual([
      [id('Mr. Taylor')],
      [id('Mrs. Taylor')],
    ]);
  });

  it('never joins two full names with different first names', () => {
    const { merge, text, id } = cited();
    const review = applyNonFictionReview([{ ids: [id('Jeremy Bowring'), id('Samuel Bowring')], from: 2 }], merge, text);
    expect(pairs(review)).toEqual([]);
    expect(review.cast.find((entity) => entity.name === 'Samuel Bowring')!.members).toEqual([id('Samuel Bowring')]);
  });

  it('leaves a lone surname apart from the one full name of another chapter, and records the join taken back', () => {
    const { merge, text, id } = cited();
    const review = applyNonFictionReview([], merge, text);
    expect(pairs(review)).toEqual([]);
    expect(review.undone).toEqual([
      { member: id('Bentham'), into: id('General Sir Samuel Bentham'), reason: 'surname-alone' },
      { member: id('Knox'), into: id('John Knox'), reason: 'surname-alone' },
    ]);
    expect(review.cast).toHaveLength(merge.entities.length);
    expect(review.cast.map((entity) => entity.name)).toEqual(merge.entities.map((entity) => entity.name));
    expect(applyReview([], merge, text).joins.map((join) => [join.member, join.into])).toEqual([
      [id('Bentham'), id('General Sir Samuel Bentham')],
      [id('Knox'), id('John Knox')],
    ]);
  });

  it('joins a lone surname to a full name the review lists it with when the descriptions agree, or one named in the same chapter', () => {
    const { merge, text, id } = cited();
    expect(pairs(applyNonFictionReview([{ ids: [id('Bentham'), id('General Sir Samuel Bentham')], from: 3 }], merge, text))).toEqual([]);
    const listed = applyNonFictionReview([{ ids: [id('Knox'), id('John Knox')], from: 3 }], merge, text);
    expect(pairs(listed)).toEqual([[id('Knox'), id('John Knox')]]);
    expect(listed.undone.map((item) => item.member)).toEqual([id('Bentham')]);
    const oneChapter = { ...text, passages: text.passages.map((passage) => ({ ...passage, chapter: 1 })) };
    expect(pairs(applyNonFictionReview([], merge, oneChapter))).toEqual([
      [id('Bentham'), id('General Sir Samuel Bentham')],
      [id('Knox'), id('John Knox')],
    ]);
  });

  it('joins a lone surname to a full name a passage gave it as another name', () => {
    const { merge, text, id } = cited();
    const full = merge.entities[id('John Knox')];
    const given = {
      ...merge,
      entities: merge.entities.map((entity) => (entity.name === 'Knox' ? { ...entity, names: [...entity.names, ...full.names] } : entity)),
    };
    const review = applyNonFictionReview([], given, text);
    expect(pairs(review)).toEqual([[id('Knox'), id('John Knox')]]);
    expect(review.undone.map((item) => item.member)).toEqual([id('Bentham')]);
  });

  describe('an idea of one word beside a phrase', () => {
    const blocks = [
      [
        'Liberty is loved. Liberty lasts, and liberty is won. What is called freedom is won too. ' +
          'Individual liberty grows. Individual liberty wins. Individual liberty is dear, and such freedom is rare.',
      ],
    ];
    const ideas = () =>
      essayCast(
        {
          c1p1: [
            { name: 'liberty', subkind: 'concept' },
            { name: 'freedom', subkind: 'term' },
            { name: 'individual liberty', subkind: 'concept' },
          ],
        },
        undefined,
        blocks,
      );
    const withNames = ({ merge, id }: ReturnType<typeof ideas>, to: string, from: string) => ({
      ...merge,
      entities: merge.entities.map((entity) =>
        entity.id === id(to) ? { ...entity, names: [...entity.names, ...merge.entities[id(from)].names] } : entity,
      ),
    });

    it('is never joined to a phrase that has the word, listed or given as another name, whichever comes first', () => {
      const cast = ideas();
      const { text, id } = cast;
      const group = { ids: [id('liberty'), id('individual liberty')], from: 1 };
      for (const merge of [cast.merge, withNames(cast, 'individual liberty', 'liberty'), withNames(cast, 'liberty', 'individual liberty')]) {
        for (const groups of [[], [group]]) {
          const review = applyNonFictionReview(groups, merge, text);
          expect(pairs(review)).toEqual([]);
          expect(review.cast.map((entity) => entity.name)).toEqual(['liberty', 'freedom', 'individual liberty']);
        }
      }
      const review = applyNonFictionReview([group], withNames(cast, 'individual liberty', 'liberty'), text);
      expect(review.undone).toEqual([{ member: id('individual liberty'), into: id('liberty'), reason: 'part-of-a-phrase' }]);
    });

    it('is joined to another phrase only when the review lists them together', () => {
      const cast = ideas();
      const { text, id } = cast;
      const merge = withNames(cast, 'individual liberty', 'freedom');
      expect(applyNonFictionReview([], merge, text).undone).toEqual([
        { member: id('individual liberty'), into: id('freedom'), reason: 'other-name-alone' },
      ]);
      const listed = applyNonFictionReview([{ ids: [id('freedom'), id('individual liberty')], from: 1 }], merge, text);
      expect(pairs(listed)).toEqual([[id('individual liberty'), id('freedom')]]);
    });
  });

  it('does not let agreeing descriptions join a lone surname that another full name has too', () => {
    const joined = (other: string) => {
      const what = 'Naval engineer and inventor';
      const { merge, text, id } = essayCast(
        {
          c1p1: [{ name: 'Tom Hale', subkind: 'person', what }],
          c2p1: [{ name: other, subkind: 'person' }],
          c3p1: [{ name: 'Hale', subkind: 'person', what }],
        },
        undefined,
        [['Tom Hale sailed.'], [`${other} wrote.`], ['So said Hale.']],
      );
      return pairs(applyNonFictionReview([{ ids: [id('Tom Hale'), id('Hale')], from: 3 }], merge, text));
    };
    expect(joined('Ann Dale')).toHaveLength(1);
    expect(joined('Ann Hale')).toEqual([]);
  });

  it('does not let a listing join a lone surname where two people of the cast bear it', () => {
    const { merge, text, id } = essayCast(
      {
        c1p1: [{ name: 'Samuel Bentham', subkind: 'person' }],
        c2p1: [{ name: 'Jeremy Bentham', subkind: 'person' }],
        c3p1: [{ name: 'Bentham', subkind: 'person' }],
      },
      undefined,
      [['Samuel Bentham sailed.'], ['Jeremy Bentham wrote.'], ['So said Bentham.']],
    );
    const review = applyNonFictionReview([{ ids: [id('Samuel Bentham'), id('Jeremy Bentham'), id('Bentham')], from: 3 }], merge, text);
    expect(pairs(review)).toEqual([]);
    expect(review.undone).toEqual([{ member: id('Bentham'), into: id('Samuel Bentham'), reason: 'surname-alone' }]);
  });

  it('keeps people the merge told apart as two, and joins a listed pair only when their descriptions agree', () => {
    const cast = essayCast(
      {
        c1p1: [
          { name: 'Tom Marsh', subkind: 'person', what: 'a miller' },
          { name: 'Tom', subkind: 'person', what: "Marsh's son" },
          { name: 'Tom Dale', subkind: 'person', what: 'a weaver of coarse cloth' },
        ],
        c2p1: [{ name: 'Tom', subkind: 'person', what: 'a boy at the fair' }],
        c3p1: [{ name: 'Tom', subkind: 'person', what: 'weaver who sold his cloth' }],
      },
      undefined,
      [['Tom Marsh had a son, Tom. Tom Dale wove.'], ['A boy called Tom sang.'], ['Tom sold cloth.']],
    );
    const [son, boy, weaver] = cast.merge.entities.filter(
      (entity) => entity.names.some((name) => name.key === 'tom') && !/Marsh$|Dale$/u.test(entity.name),
    );
    const listed = applyNonFictionReview(
      [
        { ids: [cast.id('Tom Marsh'), son.id], from: 1 },
        { ids: [cast.id('Tom Dale'), weaver.id], from: 3 },
      ],
      cast.merge,
      cast.text,
    );
    expect(pairs(listed)).toEqual([[weaver.id, cast.id('Tom Dale')]]);
    const doubtful = applyNonFictionReview([{ ids: [cast.id('Tom Dale'), boy.id], from: 2 }], cast.merge, cast.text);
    expect(pairs(doubtful)).toEqual([]);
    expect(doubtful.undone).toMatchObject([{ reason: 'namesakes' }]);
    expect(pairs(applyNonFictionReview([], cast.merge, cast.text))).toEqual([]);
  });

  it('keeps two relatives of one person apart, though the review lists them together', () => {
    const cast = essayCast(
      {
        c1p1: [
          { name: 'Tom Hale', subkind: 'person' },
          { name: 'Tom Dale', subkind: 'person' },
        ],
        c2p1: [{ name: 'Tom', subkind: 'person', what: "Marsh's son" }],
        c3p1: [{ name: 'Tom', subkind: 'person', what: "Marsh's brother" }],
      },
      undefined,
      [['Tom Hale met Tom Dale.'], ['Marsh had a son, Tom.'], ['Marsh had a brother, Tom.']],
    );
    const toms = cast.merge.entities.filter((entity) => entity.passages[0] !== 'c1p1').map((entity) => entity.id);
    expect(toms).toHaveLength(2);
    const review = applyNonFictionReview([{ ids: toms, from: 2 }], cast.merge, cast.text);
    expect(pairs(review)).toEqual([]);
    expect(review.undone).toMatchObject([{ reason: 'namesakes' }]);
  });

  it('joins a first name to a full name when its description gives the surname', () => {
    const joined = (what: string) => {
      const { text, merge } = essayCast(
        { c1p1: [{ name: 'Nicholas Marsh', subkind: 'person' }], c2p1: [{ name: 'Nicholas', subkind: 'person', what }] },
        undefined,
        [['Nicholas Marsh set out.'], ['Nicholas came home.']],
      );
      return pairs(applyNonFictionReview([], merge, text)).length + (2 - merge.entities.length);
    };
    expect(joined('the elder Marsh brother')).toBe(1);
    expect(joined('the elder brother')).toBe(0);
  });

  it('throws away an answer that walks down the list, keeps it in the result and joins only what the names show', () => {
    const { text, merge, id } = essayCast(
      {
        c1p1: [
          { name: 'Reform Club', subkind: 'organisation' },
          ...'ABCDEFGHIJKLMNOP'.split('').map((letter) => ({ name: `${letter}ton Hall`, subkind: 'place' })),
        ],
        c2p1: [{ name: 'Leeds', subkind: 'place' }],
        c3p1: [{ name: 'Reform Clubs', subkind: 'organisation' }],
      },
      undefined,
      [
        [
          `The Reform Club met weekly at ${'ABCDEFGHIJKLMNOP'
            .split('')
            .map((letter) => `${letter}ton Hall`)
            .join(', at ')}.`,
        ],
        ['Nothing happened in Leeds.'],
        ['Two Reform Clubs were founded, it was said.'],
      ],
    );
    const match = { ids: [id('Reform Club'), id('Reform Clubs')], from: 3 };
    const walk = Array.from({ length: NEIGHBOUR_MIN_GROUPS }, (_, index) => ({ ids: [1 + index * 2, 2 + index * 2], from: 1 }));
    const trusted = applyNonFictionReview([match], merge, text);
    expect(pairs(trusted)).toEqual([[id('Reform Clubs'), id('Reform Club')]]);
    expect(trusted.discarded).toBeUndefined();
    const walked = applyNonFictionReview([match, ...walk], merge, text);
    expect(walked.discarded).toEqual({ reason: 'neighbouring-ids', groups: NEIGHBOUR_MIN_GROUPS + 1, runs: NEIGHBOUR_MIN_GROUPS });
    expect(walked.groups).toHaveLength(NEIGHBOUR_MIN_GROUPS + 1);
    expect(pairs(walked)).toEqual([]);
    expect(walked.blocked).toEqual([]);
  });
});

/** One entry a passage, each in a chapter of its own; an inner list puts several in one. */
function people(...list: (Record<string, unknown> | Record<string, unknown>[])[]) {
  const passages = list.map((item) => (Array.isArray(item) ? item : [item]).map((entry) => ({ subkind: 'person', ...entry })));
  const written = (entry: Record<string, unknown>) =>
    [entry.name, ...((entry.aliases as string[]) ?? [])].map((name) => `Then ${String(name)} came.`);
  const cast = essayCast(
    Object.fromEntries(passages.map((entries, index) => [`c${index + 1}p1`, entries])) as never,
    undefined,
    passages.map((entries) => [entries.flatMap(written).join(' ')]),
  );
  const all = cast.merge.entities.map((entity) => entity.id);
  const members = (groups: unknown[]) =>
    applyNonFictionReview(groups, cast.merge, cast.text)
      .cast.map((entity) => entity.members)
      .filter((ids) => ids.length > 1);
  return { ...cast, all, members, listed: () => members([{ ids: all, from: null }]) };
}

describe('groups too large to be one', () => {
  it('goes by the size of a group, and in a short list by its share of the rows', () => {
    expect(oversizedGroup(8, 5000)).toBe(true);
    expect([oversizedGroup(GROUP_MAX + 1, 5000), oversizedGroup(GROUP_MAX, 5000)]).toEqual([true, false]);
    expect([oversizedGroup(LISTED_MAX + 1, 10), oversizedGroup(LISTED_MAX, 5), oversizedGroup(LISTED_MAX + 1, 40)]).toEqual([true, false, false]);
  });

  it('refuses only the oversized group, says so, and keeps the others of the answer', () => {
    const halls = ['Aton', 'Bexton', 'Corley', 'Dunmere', 'Elsham', 'Farrow', 'Garth'].map((name) => ({ name, subkind: 'place' }));
    const club = (name: string) => ({ name, subkind: 'organisation' });
    const cast = people([club('Reform Club'), club('Chess Circle')], halls, [club('Reform Clubs')]);
    const { merge, text, id } = cast;
    const large = { ids: [...halls.map((hall) => id(hall.name)), id('Chess Circle')], from: 2 };
    const review = applyNonFictionReview([large, { ids: [id('Reform Club'), id('Reform Clubs')], from: 3 }], merge, text);
    expect(review.joins.map((join) => [join.member, join.into])).toEqual([[id('Reform Clubs'), id('Reform Club')]]);
    expect(review.oversized).toEqual({ groups: [{ group: 0, size: 8, rows: merge.entities.length }], retries: 0, failed: 0 });
    expect(review.groups).toHaveLength(2);
    expect(review.blocked).toEqual([]);
  });

  it('judges each answer on its own: a walk down one list leaves another answer standing', () => {
    const towns = Array.from({ length: NEIGHBOUR_MIN_GROUPS * 2 }, (_, index) => ({
      name: `${String.fromCharCode(65 + index)}xford`,
      subkind: 'place',
    }));
    const cast = people({ name: 'Reform Club', subkind: 'organisation' }, towns, { name: 'Reform Clubs', subkind: 'organisation' });
    const walk = Array.from({ length: NEIGHBOUR_MIN_GROUPS }, (_, index) => ({ ids: [1 + index * 2, 2 + index * 2], from: 2 }));
    const match = { ids: [cast.id('Reform Club'), cast.id('Reform Clubs')], from: 3 };
    const answers = [match, ...walk].length;
    const review = applyNonFictionAnswers(
      [
        { groups: [match], rows: answers },
        { groups: walk, rows: answers },
      ],
      cast.merge,
      cast.text,
    );
    expect(review.joins).toHaveLength(1);
    expect(review.discarded).toEqual({ reason: 'neighbouring-ids', groups: NEIGHBOUR_MIN_GROUPS, runs: NEIGHBOUR_MIN_GROUPS });
  });
});

describe('evidence that two listed people are two', () => {
  it('does not chain two full names through the first name they share', () => {
    const { merge, listed } = people({ name: 'Hugh Penn' }, { name: 'Hugh' }, { name: 'Hugh Wren' });
    expect(merge.entities).toHaveLength(3);
    expect(listed()).toEqual([]);
    expect(
      people(
        { name: 'Hugh Penn', what: 'a famous lawyer in Leeds' },
        { name: 'Hugh', what: 'lawyer, famous for wit' },
        { name: 'Hugh Wren' },
      ).listed(),
    ).toEqual([[0, 1]]);
  });

  it('keeps full names with other surnames apart, a short first name and a shared bare name included', () => {
    expect(people({ name: 'Will Penn' }, { name: 'William Wren' }).listed()).toEqual([]);
    expect(people({ name: 'Hugh of Leeds', aliases: ['Hugh'] }, { name: 'Hugh Wren', aliases: ['Hugh'] }).listed()).toEqual([]);
    expect(people({ name: 'Will Penn', aliases: ['Miller'] }, { name: 'William Wren', aliases: ['Miller'] }).listed()).toEqual([]);
    expect(people({ name: 'Will Penn' }, { name: 'William Penn' }).listed()).toEqual([[0, 1]]);
  });

  it('keeps a relative known by a first name apart from a titled person of that name', () => {
    const titled = [
      { name: 'Dame Bess the Prudent', aliases: ['Dame Bess'], what: 'housekeeper' },
      { name: 'Dame Bess', what: 'keeper of the house' },
    ];
    const daughter = people(...titled, { name: 'Bess', what: "Marsh's daughter" });
    expect((daughter.merge as unknown as { apart: unknown[] }).apart.length).toBeGreaterThan(0);
    expect(daughter.listed().flat()).not.toContain(daughter.id('Bess'));
  });

  it('keeps a lone name apart from a longer name of another chapter that only has the word', () => {
    expect(people({ name: 'Rowan', what: 'the shepherd of the farm' }, { name: 'Rowan Wood', what: 'outlaw of popular tales' }).listed()).toEqual([]);
    expect(people({ name: 'Marsh', what: 'quoted on trade' }, { name: 'Friar Marsh', what: 'figure of popular tales' }).listed()).toEqual([]);
  });

  /** What a review that lists everyone joins, with the whole book one chapter. */
  const inOneChapter = (...list: Parameters<typeof people>) => {
    const cast = people(...list);
    const text = { ...cast.text, passages: cast.text.passages.map((passage) => ({ ...passage, chapter: 1 })) };
    return applyNonFictionReview([{ ids: cast.all, from: 1 }], cast.merge, text).joins;
  };

  it('keeps apart two of one passage, and in one chapter someone named after another, a saint and another word with the title', () => {
    expect(people([{ name: 'Mrs. Penn' }, { name: 'Penn' }]).listed()).toEqual([]);
    expect(inOneChapter({ name: 'Penn' }, { name: "Penn's Miller" })).toEqual([]);
    expect(inOneChapter({ name: 'Penn' }, { name: 'Pennington' })).toEqual([]);
    expect(inOneChapter({ name: 'St Hugh' }, { name: 'Hugh Wren' })).toEqual([]);
    expect(inOneChapter({ name: 'Bishop of Leeds', aliases: ['Bishop'] }, { name: 'Boy Bishop' })).toEqual([]);
    expect(inOneChapter({ name: 'Penn' }, { name: 'Hugh Penn' })).toHaveLength(1);
  });
});

describe('professors', () => {
  it('joins "Prof.", "Professor" and the name alone across chapters, without a listing', () => {
    expect(people({ name: 'Prof. Penn' }, { name: 'Penn' }).members([])).toEqual([[0, 1]]);
    expect(people({ name: 'Penn' }, { name: 'Prof. Penn' }, { name: 'Professor Penn' }).members([])).toEqual([[0, 1, 2]]);
    expect(people({ name: 'Prof. Hugh Penn' }, { name: 'Hugh Penn' }).members([])).toEqual([[0, 1]]);
  });

  it('keeps one apart from another title of the surname and from another professor', () => {
    expect(people({ name: 'Prof. Penn' }, { name: 'Mrs. Penn' }).listed()).toEqual([]);
    expect(people({ name: 'Prof. Penn' }, { name: 'Prof. Wren' }).listed()).toEqual([]);
    expect(people({ name: 'Prof. Hugh Penn' }, { name: 'Prof. Martin Penn' }).listed()).toEqual([]);
    // The title is no word the two share, so there is no join to take back.
    const two = people({ name: 'Prof. Penn' }, { name: 'Prof. Wren' });
    expect(applyNonFictionReview([{ ids: two.all, from: 1 }], two.merge, two.text).undone).toEqual([]);
    expect(people([{ name: 'Prof. Penn' }, { name: 'Penn' }]).listed()).toEqual([]);
  });

  it('reads the short title in no book of a language without words of its own', () => {
    const { merge, text } = people({ name: 'Prof. Penn' }, { name: 'Penn' });
    expect(applyNonFictionReview([], merge, text, undefined, 'de').joins).toEqual([]);
    expect(applyNonFictionReview([], merge, text, undefined, null).joins).toHaveLength(1);
  });

  it('shows the name as the book writes it', () => {
    const { merge, text } = people({ name: 'Prof. Penn' }, { name: 'Penn' });
    expect(applyNonFictionReview([], merge, text).cast.map((entity) => entity.name)).toEqual(['Prof. Penn']);
  });
});

describe('plain duplicates', () => {
  it('joins a person named in full as a passage called another entry, without a listing', () => {
    const cast = people({ name: 'Goodman of Leeds', aliases: ['Miller of Leeds'] }, { name: 'Penn' }, { name: 'Miller of Leeds' });
    const review = applyNonFictionReview([], cast.merge, cast.text);
    const [member, into] = [cast.id('Miller of Leeds'), cast.id('Goodman of Leeds')];
    expect(review.added).toEqual([{ member, into, reason: 'given-name' }]);
    expect(review.joins).toEqual([{ member, into, chapter: 3, at: cast.merge.entities[member].names[0].at, reveal: false }]);
    expect(review.cast.find((entity) => entity.id === into)!.members).toEqual([into, member]);
    expect(
      people({ name: 'Goodman of Leeds', aliases: ['Miller of Leeds'] }, [{ name: 'Goodman of Leeds' }, { name: 'Miller of Leeds' }]).members([]),
    ).toEqual([]);
  });

  it('does not take a title and a surname two people have for the one a passage called so', () => {
    const { merge, text } = people({ name: 'Edwin Marsh' }, { name: 'Hugh Marsh' }, { name: 'Mr. Marsh' });
    const [edwin, hugh, mister] = merge.entities;
    const given = { ...merge, entities: [{ ...edwin, names: [...edwin.names, ...mister.names] }, hugh, mister] };
    expect(applyNonFictionReview([], given, text).added).toEqual([]);
    const alone = { ...given, entities: given.entities.map((entity) => (entity === hugh ? { ...hugh, name: 'Hugh Penn' } : entity)) };
    expect(applyNonFictionReview([], alone, text).joins).toMatchObject([{ member: 2, into: 0 }]);
  });

  it('dates no member before it first appears when two joined entries become one', () => {
    const goodman = { name: 'Goodman of Leeds' };
    const cast = people(goodman, { name: 'Osric' }, { name: 'King Osric' }, { name: 'King Osric' }, goodman, goodman);
    const [first, bare, king] = cast.merge.entities;
    expect([first, bare, king].map((entity) => entity.passages.length)).toEqual([3, 1, 2]);
    const given = { ...cast.merge, entities: [{ ...first, names: [...first.names, ...king.names] }, bare, king] };
    const text = {
      ...cast.text,
      passages: cast.text.passages.map((passage) => ({ ...passage, chapter: king.passages.includes(passage.id) ? 2 : 1 })),
    };
    const review = applyNonFictionReview([], given, text);
    expect(review.added.map(({ member }) => member).sort()).toEqual([1, 2]);
    expect(review.joins.map(({ member, into, at }) => [member, into, at.passage])).toEqual([
      [1, 0, 'c3p1'],
      [2, 0, 'c3p1'],
    ]);
  });

  it('joins a body to one a passage gave its name only when the review lists the two', () => {
    const body = (name: string) => ({ name, subkind: 'organisation' });
    const { merge, text } = people(body('Merchants of the Harbour'), body('Quay'));
    const [merchants, quay] = merge.entities;
    const given = { ...merge, entities: [{ ...merchants, names: [...merchants.names, ...quay.names] }, quay] };
    expect(applyNonFictionReview([], given, text).joins).toEqual([]);
    const review = applyNonFictionReview([{ ids: [0, 1], from: 2 }], given, text);
    expect(review.joins).toMatchObject([{ member: 1, into: 0 }]);
    const both = { ...given, entities: given.entities.map((entity) => ({ ...entity, passages: ['c1p1', 'c2p1'] })) };
    expect(applyNonFictionReview([{ ids: [0, 1], from: 2 }], both, text).added).toEqual([]);
  });

  it('joins near spellings of a person only when a small group lists them and their descriptions agree', () => {
    const cast = people({ name: 'Winefride', what: 'patient figure of a famous tale' }, { name: 'Winifrede', what: 'patient wife of the tale' });
    expect(cast.members([])).toEqual([]);
    expect(cast.listed()).toEqual([[0, 1]]);
    expect(people({ name: 'Winefride', what: 'a nun' }, { name: 'Winifrede', what: 'patient wife of the tale' }).listed()).toEqual([]);
    expect(
      people({ name: 'Francis Hale', what: 'weaver of coarse cloth' }, { name: 'Frances Hale', what: 'weaver of coarse cloth' }).listed(),
    ).toEqual([]);
  });
});

describe('listed entries under the same words', () => {
  it('joins a person whose name is written in another order or with a comma, even where one passage has both', () => {
    expect(people([{ name: 'Khan Osric' }, { name: 'Osric Khan' }]).listed()).toEqual([[0, 1]]);
    expect(people({ name: 'Master Hugh, the Steward' }, { name: 'Master Hugh the Steward' }).listed()).toEqual([[0, 1]]);
    expect(people([{ name: 'Khan Osric' }, { name: 'Osric Khan' }]).members([])).toEqual([]);
  });

  it('keeps two people of one full name apart when the merge did, whoever lists them', () => {
    const places = Array.from({ length: TRUSTED_MIN_GROUPS }, (_, index) => `${'ABCDEFGH'[index]}ton`);
    const place = (name: string) => ({ name, subkind: 'place' });
    const sea = (name: string) => `${name} Sea`;
    const cast = people(
      { name: 'Edwin Marsh', what: 'weaver of coarse cloth' },
      { name: 'Hugh Penn', what: 'bishop at the council' },
      ...places.map(place),
      ...places.map((name) => place(sea(name))),
    );
    const others = places.map((name) => ({ ids: [cast.id(name), cast.id(sea(name))], from: null }));
    const joined = (name: string, other: string, reason: string, more: unknown[]) => {
      const named = (text: string) => ({ name: text, names: [{ ...cast.merge.entities[0].names[0], text, key: text.toLowerCase() }] });
      const entities = cast.merge.entities.map((entity, id) => (id > 1 ? entity : { ...entity, ...named(id === 0 ? name : other) }));
      const merge = { ...cast.merge, entities, apart: [{ a: 0, b: 1, reason }] } as typeof cast.merge;
      return applyNonFictionReview([{ ids: [0, 1], from: null }, ...more], merge, cast.text).cast.some(
        ({ members }) => members.includes(0) && members.includes(1),
      );
    };
    for (const reason of ['other-relative', 'other-name', 'listed-together'])
      for (const more of [[], others]) expect(joined('Edwin Marsh', 'Edwin Marsh', reason, more), reason).toBe(false);
    expect(joined('Edwin Marsh', 'Edwin Marsh', 'no-evidence', [])).toBe(false);
    expect(joined('Edwin Marsh, the Weaver', 'Edwin Marsh the Weaver', 'other-name', [])).toBe(true);
  });

  it('keeps places with the same words in another order apart', () => {
    const place = (name: string) => ({ name, subkind: 'place' });
    expect(people(place('Hill Farrow'), place('Farrow Hill')).listed()).toEqual([]);
  });
});

describe('trustedAnswer', () => {
  const entities = (beside: number) =>
    Array.from({ length: 40 }, (_, id) => ({ passages: id < 20 ? [`p${id}`] : [id - 20 < beside ? `p${id - 20}` : `q${id}`] }));
  const answer = (count: number) => Array.from({ length: count }, (_, index) => ({ ids: [index, index + 20] }));

  it('goes by how many groups list things that one passage has side by side', () => {
    const most = 20 * TRUSTED_SHARE;
    expect(trustedAnswer(answer(20), entities(0), 500)).toBe(true);
    expect([trustedAnswer(answer(20), entities(most), 500), trustedAnswer(answer(20), entities(most + 1), 500)]).toEqual([true, false]);
  });

  it('trusts no answer that is small, walks down the list or has a group too large', () => {
    expect(trustedAnswer(answer(TRUSTED_MIN_GROUPS), entities(0), 500)).toBe(true);
    expect(trustedAnswer(answer(TRUSTED_MIN_GROUPS - 1), entities(0), 500)).toBe(false);
    const walk = Array.from({ length: 10 }, (_, index) => ({ ids: [index * 2, index * 2 + 1] }));
    expect(trustedAnswer(walk, entities(0), 500)).toBe(false);
    const large = { ids: Array.from({ length: GROUP_MAX + 1 }, (_, index) => index * 2 + 1) };
    expect(trustedAnswer([...answer(20), large], entities(0), 500)).toBe(false);
  });
});

describe('what a trusted answer joins', () => {
  const places = ['Aton', 'Bexley', 'Corfield', 'Dunmere', 'Elsham', 'Farrowby', 'Garthwick', 'Hollins'];
  const place = (name: string) => ({ name, subkind: 'place' });
  /** The entries under test, each in a passage of its own unless given together, in an answer with enough other matches. */
  function trusted(...list: Parameters<typeof people>) {
    const cast = people(...list, ...places.map(place), ...places.map((name) => place(`${name} Sea`)));
    const others = places.map((name) => ({ ids: [cast.id(name), cast.id(`${name} Sea`)], from: null }));
    const names = list.flat().map((entry) => String(entry.name));
    const pair = names.map(cast.id);
    const joined = (groups: unknown[]) => cast.members(groups).some((ids) => pair.every((id) => ids.includes(id)));
    return { trusted: joined([{ ids: pair, from: null }, ...others]), alone: joined([{ ids: pair, from: null }]) };
  }

  it('joins places and bodies with names alike, which the same pair in a small answer does not', () => {
    expect(trusted(place('Merrow Sea'), place('Merrow'))).toEqual({ trusted: true, alone: false });
    expect(trusted(place('Zealand'), place('Seland'))).toEqual({ trusted: true, alone: false });
    const body = (name: string) => ({ name, subkind: 'organisation' });
    expect(trusted(body('Christian church'), body('Church'))).toEqual({ trusted: true, alone: false });
  });

  it('keeps apart names that are not alike, and things side by side in a passage', () => {
    expect(trusted(place('Constantinople'), place('Byzantium')).trusted).toBe(false);
    expect(trusted([place('Roman Empire'), place('Empire')]).trusted).toBe(false);
    expect(trusted([place('Venice'), place('Venise')]).trusted).toBe(true);
  });

  it('believes nothing of ideas', () => {
    const idea = (name: string) => ({ name, subkind: 'concept' });
    expect(trusted(idea('habit of mind'), idea('habit of body')).trusted).toBe(false);
  });

  it('still keeps people apart by honorific, by full name and by a namesake', () => {
    expect(trusted({ name: 'Mr. Marsh' }, { name: 'Mrs. Marsh' }).trusted).toBe(false);
    expect(trusted({ name: 'Edwin Marsh' }, { name: 'Hugh Marsh' }).trusted).toBe(false);
    const cast = people(
      { name: 'Edwin Marsh' },
      { name: 'Marsh' },
      { name: 'Hugh Marsh' },
      ...places.map(place),
      ...places.map((name) => place(`${name} Sea`)),
    );
    const others = places.map((name) => ({ ids: [cast.id(name), cast.id(`${name} Sea`)], from: null }));
    const pair = [cast.id('Edwin Marsh'), cast.id('Marsh')];
    expect(cast.members([{ ids: pair, from: null }, ...others]).some((ids) => pair.every((id) => ids.includes(id)))).toBe(false);
  });
});

describe('concepts, terms, substances and apparatus in the review', () => {
  const dye = (first: string, second: string, names = ['orchil crème', 'orchil creme']) =>
    essayCast(
      { c1p1: [{ name: names[0], subkind: first }], c2p1: [{ name: names[1], subkind: second }] },
      (id) => [{ ids: [id(names[0]), id(names[1])], from: 2 }],
      [[`He drew ${names[0]}, and ${names[0]} stank.`], [`She sold ${names[1]}, and ${names[1]} sold.`]],
    );

  it('joins two of them the review lists as one, whatever passages filed them under, with the kind of the entry it is shown as', () => {
    for (const [first, second] of [
      ['substance', 'concept'],
      ['concept', 'apparatus'],
      ['term', 'substance'],
      ['substance', 'apparatus'],
    ]) {
      const { review, merge } = dye(first, second);
      expect(review.cast.map((entity) => entity.members)).toEqual([[0, 1]]);
      expect(review.cast[0].kind).toBe(entityKind(merge.entities[review.cast[0].id]));
      expect(STORY_GUIDE_SUBKIND_KINDS[merge.subkinds[review.cast[0].id]]).toBe(review.cast[0].kind);
    }
  });

  it('joins none of them with a work, a law or a place', () => {
    for (const other of ['work', 'law', 'place']) expect(dye('substance', other).review.cast, other).toHaveLength(2);
  });

  it('keeps a substance of one word apart from a phrase that has it, as it does an idea', () => {
    const { review } = dye('substance', 'substance', ['orchil', 'orchil gas']);
    expect(review.cast.map((entity) => [entity.kind, entity.members])).toEqual([
      ['object', [0]],
      ['object', [1]],
    ]);
  });

  it('lists all four under one kind and asks for them again together', () => {
    const { merge, text } = dye('substance', 'concept');
    expect(NON_FICTION_REVIEW_SYSTEM).toContain('The kind "idea" covers concepts, terms, substances and apparatus.');
    const kinds = (user: string) => user.split('\n').map((line) => line.split(' | ')[3]);
    expect(kinds(nonFictionReviewRequests(merge, text)[0].user)).toEqual(['idea', 'idea']);
    const retries = nonFictionReviewRetries([0, 1], merge, text);
    expect(retries.map((request) => kinds(request.user))).toEqual([['idea', 'idea']]);
  });
});

describe('the name of joined ideas', () => {
  /** A cast of these passages, the names each lists after its text, with the names `also` gives entries in passages; the review lists all entries as one, or none. */
  const joinedAs = (
    passages: readonly (readonly [text: string, ...names: string[]])[],
    also: readonly (readonly [entity: string, alias: string, passage: string])[],
    subkind = 'substance',
    listed = true,
  ) => {
    const { merge, text, id, span } = essayCast(
      Object.fromEntries(passages.map(([, ...names], index) => [`c${index + 1}p1`, names.map((name) => ({ name, subkind }))])),
      undefined,
      passages.map(([line]) => [line]),
    );
    const entities = merge.entities.map((entity) => {
      const more = also.filter(([name]) => name === entity.name).map(([, alias, passage]) => ({ key: alias, text: alias, at: span(passage, alias) }));
      return { ...entity, names: [...entity.names, ...more] };
    });
    const cast = { ...merge, entities };
    const names = [...new Set(passages.flatMap(([, ...own]) => own))];
    const review = applyNonFictionReview(listed ? [{ ids: names.map(id), from: 1 }] : [], cast, text);
    const name = (entity: number) => entities[entity].name;
    return {
      cast: review.cast.filter((entity) => entity.members.length > 1).map((entity) => [entity.name, ...entity.members.map(name)]),
      joins: review.joins.map((join) => [name(join.member), name(join.into), join.at.passage, join.chapter]),
      rows: passages.map((_, index) => nonFictionLinesRows(index, text, cast, review, new Map()).map((row) => row.name)),
    };
  };
  const FLAX = 'The flax is wet. The flax is long. The flax is sold.';

  it('is the one the book writes most, not the one more passages list', () => {
    const met = joinedAs(
      [
        [FLAX, 'flax'],
        ['The lint is flax.', 'lint'],
        ['Then lint is spun.', 'lint'],
      ],
      [['lint', 'flax', 'c2p1']],
    );
    expect(met.cast).toEqual([['flax', 'flax', 'lint']]);
    expect(met.joins).toEqual([['lint', 'flax', 'c2p1', 2]]);
    expect(met.rows).toEqual([['flax'], ['flax'], ['flax']]);
  });

  it('is shown only from the join on where it is met second: until then the first entry stands under its own name', () => {
    const met = joinedAs(
      [
        ['Then lint is spun.', 'lint'],
        [FLAX, 'flax'],
        ['The lint is flax.', 'lint'],
      ],
      [['lint', 'flax', 'c3p1']],
    );
    expect(met.cast).toEqual([['flax', 'flax', 'lint']]);
    expect(met.joins).toEqual([['lint', 'flax', 'c2p1', 2]]);
    expect(met.rows).toEqual([['lint'], ['flax'], ['flax']]);
  });

  it('stays where the two are written as often, and counts no use inside a longer name', () => {
    const lint = ['The lint is flax. Then lint is spun.', 'lint'] as const;
    const kept = [['lint', 'lint', 'flax']];
    const flax = 'The flax is wet. The flax is old.';
    expect(joinedAs([[flax, 'flax'], lint, ['Lint.', 'lint']], [['lint', 'flax', 'c2p1']]).cast).toEqual(kept);
    expect(joinedAs([[`${flax} The flax is long.`, 'flax'], lint, ['Lint.', 'lint']], [['lint', 'flax', 'c2p1']]).cast).toEqual([
      ['flax', 'flax', 'lint'],
    ]);
    const inside = 'The flax is wet. The flax seed is dry. The flax seed is sold.';
    expect(
      joinedAs(
        [[inside, 'flax'], lint, ['Lint.', 'lint']],
        [
          ['lint', 'flax', 'c2p1'],
          ['flax', 'flax seed', 'c1p1'],
        ],
      ).cast,
    ).toEqual(kept);
  });

  it('is none the reader meets only after the join, where the entry was first met under another name', () => {
    const passages = [
      ['Then lint is spun.', 'lint'],
      [`The tow is dry. ${FLAX}`, 'flax'],
      ['The lint is flax.', 'lint'],
    ] as const;
    expect(
      joinedAs(passages, [
        ['lint', 'flax', 'c3p1'],
        ['flax', 'tow', 'c2p1'],
      ]).cast,
    ).toEqual([['lint', 'lint', 'flax']]);
  });

  it('is one of the first join where three are joined, so that no join comes later', () => {
    const tow = 'The tow is lint. The tow is wet. The tow is old. The tow is sold. The tow is long.';
    const met = joinedAs(
      [
        [FLAX, 'flax'],
        ['The lint is flax.', 'lint'],
        ['Then lint is spun.', 'lint'],
        [tow, 'tow'],
      ],
      [
        ['lint', 'flax', 'c2p1'],
        ['tow', 'lint', 'c4p1'],
      ],
    );
    expect(met.cast).toEqual([['flax', 'flax', 'lint', 'tow']]);
    expect(met.joins).toEqual([
      ['lint', 'flax', 'c2p1', 2],
      ['tow', 'flax', 'c4p1', 4],
    ]);
  });

  it('is none met early but joined after another of the group, which would then join before the book links them', () => {
    const passages = [
      ['The tow is wet. The tow is dry. The tow is old. The tow is long. The tow is sold. The lint is spun.', 'tow', 'lint'],
      ['The flax is lint, and lint is flax.', 'flax', 'lint'],
      ['Then lint is tow.', 'lint'],
      ['Then lint is sold.', 'lint'],
    ] as const;
    const met = joinedAs(
      passages,
      [
        ['lint', 'flax', 'c2p1'],
        ['lint', 'tow', 'c3p1'],
      ],
      'substance',
      false,
    );
    expect(met.cast).toEqual([['lint', 'lint', 'tow', 'flax']]);
    expect(met.joins).toEqual([
      ['flax', 'lint', 'c2p1', 2],
      ['tow', 'lint', 'c3p1', 3],
    ]);
  });

  it('leaves the other members in reading order', () => {
    const passages = [
      ['The flax is tow. The flax is wet. The flax is long. The flax is old.', 'flax'],
      ['The tow is dry.', 'tow'],
      ['The lint is flax.', 'lint'],
      ['Then lint is spun.', 'lint'],
    ] as const;
    expect(
      joinedAs(passages, [
        ['lint', 'flax', 'c3p1'],
        ['flax', 'tow', 'c1p1'],
      ]).cast,
    ).toEqual([['flax', 'flax', 'tow', 'lint']]);
  });

  it('changes nothing for bodies, places and works', () => {
    const club = (subkind: string, first: string, second: string) =>
      joinedAs(
        [
          [`${first}. ${first}. ${first}.`, first],
          [`${second}.`, second],
          [`${second}.`, second],
        ],
        [],
        subkind,
      );
    for (const subkind of ['organisation', 'place', 'work', 'school'])
      expect(club(subkind, 'Reform Club', 'Reform Clubs').cast, subkind).toEqual([['Reform Clubs', 'Reform Clubs', 'Reform Club']]);
    expect(club('substance', 'orchil crème', 'orchil creme').cast).toEqual([['orchil crème', 'orchil crème', 'orchil creme']]);
  });
});

describe('nonFictionReviewAiStep', () => {
  const step = nonFictionReviewAiStep();

  it('is the review step of the story pipeline in id, slot and what it reads', () => {
    const { text, merge } = essayCast();
    expect(step).toMatchObject({ id: 'review', version: 9, slot: 'careful', dependsOn: ['text', 'merge'] });
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } });
    expect(step.units(ctx)).toEqual([{ id: 'cast' }]);
    expect(step.fingerprint(ctx, { id: 'cast' })).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('fingerprints the list it sends: another entry is another fingerprint', () => {
    const one = essayCast();
    const two = society();
    const print = (cast: typeof one) => step.fingerprint(fakeStepContext({ text: { book: cast.text }, merge: { book: cast.merge } }), { id: 'cast' });
    expect(print(one)).toBe(print(essayCast()));
    expect(print(one)).not.toBe(print(two));
  });

  it('asks once and applies the answer, a wrong one included, as groups that need name evidence', async () => {
    const { text, merge, id } = essayCast();
    const reply = JSON.stringify({ groups: [{ ids: [id('habit loop'), id('willpower')], from: 1 }] });
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => reply);
    const review = (await step.run(ctx, { id: 'cast' })) as StoryReviewResult;
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].system).toBe(NON_FICTION_REVIEW_SYSTEM);
    expect(review.joins).toEqual([]);
    expect(review.cast.map((entity) => entity.name)).toEqual(merge.entities.map((entity) => entity.name));
  });

  /** A list long enough that no match at all is no answer: a town for each row, one written two ways, and a body. */
  const long = () => {
    const letter = (index: number) => String.fromCharCode(97 + index);
    const towns = Array.from({ length: EMPTY_ANSWER_ROWS }, (_, index) => `Q${letter(index % 26)}${letter(Math.floor(index / 26))}xford`);
    return essayCast(
      {
        c1p1: [{ name: 'Reform Club', subkind: 'organisation' }, ...towns.map((name) => ({ name, subkind: 'place' }))],
        c2p1: [{ name: 'Reform Clubs', subkind: 'organisation' }],
      },
      undefined,
      [[`The Reform Club met in ${towns.join(', in ')}.`], ['Two Reform Clubs were founded.']],
    );
  };

  it('asks again, kind by kind, when a long list is answered with no match, and uses what that finds', async () => {
    const { text, merge, id } = long();
    const parts = nonFictionReviewRetries(
      merge.entities.map((entity) => entity.id),
      merge,
      text,
    );
    expect(parts).toHaveLength(2);
    const lines = parts.map((request) => request.user.split('\n').length).sort((a, b) => a - b);
    expect(lines).toEqual([2, EMPTY_ANSWER_ROWS]);
    const match = JSON.stringify({ groups: [{ ids: [id('Reform Club'), id('Reform Clubs')], from: 2 }] });
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, (request) =>
      request.user.split('\n').length === 2 ? match : JSON.stringify({ groups: [] }),
    );
    const review = (await step.run(ctx, { id: 'cast' })) as NonFictionCastReviewResult;
    expect(ctx.requests).toHaveLength(3);
    expect(review.empty).toEqual({ answers: 1, retries: 2, failed: 0 });
    expect(review.joins.map((join) => [join.member, join.into])).toEqual([[id('Reform Clubs'), id('Reform Club')]]);
  });

  it('says so when what it asked again could not be read, and still joins what the names show', async () => {
    const { text, merge } = long();
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, (_, index) =>
      index === 0 ? JSON.stringify({ groups: [] }) : 'no json',
    );
    const review = (await step.run(ctx, { id: 'cast' })) as NonFictionCastReviewResult;
    expect(review.empty).toEqual({ answers: 1, retries: 2, failed: 2 });
    expect(review.cast.length).toBeGreaterThan(EMPTY_ANSWER_ROWS);
  });

  it('finishes with what the names show when every part is answered with no match too', async () => {
    const { text, merge } = long();
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => JSON.stringify({ groups: [] }));
    const review = (await step.run(ctx, { id: 'cast' })) as NonFictionCastReviewResult;
    expect(ctx.requests).toHaveLength(3);
    expect(review.empty).toEqual({ answers: 1, retries: 2, failed: 0 });
    expect(review.cast.length).toBeGreaterThan(EMPTY_ANSWER_ROWS);
  });

  describe('an oversized group in the answer', () => {
    const run = async (parts: (rows: string[], cast: ReturnType<typeof long>) => unknown) => {
      const cast = long();
      const { text, merge, id } = cast;
      const all = merge.entities.map((entity) => entity.id);
      const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, (request, index) => {
        const answer = index === 0 ? { groups: [{ ids: all, from: 1 }] } : parts(request.user.split('\n'), cast);
        return typeof answer === 'string' ? answer : JSON.stringify(answer);
      });
      const review = (await step.run(ctx, { id: 'cast' })) as NonFictionCastReviewResult;
      return { ctx, review, joins: review.joins.map((join) => [join.member, join.into]), match: [id('Reform Clubs'), id('Reform Club')] };
    };
    const idsOf = (rows: string[]) => rows.map((row) => Number(row.split(' | ')[0]));

    it('is asked for again kind by kind, and what that finds is used', async () => {
      const { ctx, review, joins, match } = await run((rows) => ({ groups: rows.length === 2 ? [{ ids: idsOf(rows), from: 2 }] : [] }));
      expect(ctx.requests).toHaveLength(3);
      expect(joins).toEqual([match]);
      expect(review.oversized).toMatchObject({ groups: [{ group: 0, size: EMPTY_ANSWER_ROWS + 2 }], retries: 2, failed: 0 });
    });

    it('is never asked for a third time: oversized, walking, empty and unreadable parts end in what the names show', async () => {
      const pairsOf = (ids: number[]) =>
        ids.flatMap((id, index) => (index % 2 === 0 && index + 1 < ids.length ? [{ ids: [id, ids[index + 1]], from: 1 }] : []));
      const large = await run((rows) => ({ groups: [{ ids: idsOf(rows), from: 1 }] }));
      expect(large.review.oversized!.groups).toHaveLength(2);
      expect(large.joins).toEqual([large.match]);
      const walking = await run((rows) => ({ groups: rows.length > 2 ? pairsOf(idsOf(rows)) : [] }));
      expect(walking.review.discarded).toMatchObject({ reason: 'neighbouring-ids' });
      const empty = await run(() => ({ groups: [] }));
      const broken = await run(() => 'no json');
      expect(broken.review.oversized).toMatchObject({ retries: 2, failed: 2 });
      for (const { joins } of [walking, empty, broken]) expect(joins).toEqual([]);
      for (const { ctx } of [large, walking, empty]) expect(ctx.requests).toHaveLength(3);
    });
  });

  it('takes an empty answer for a short list as it is', async () => {
    const { text, merge } = essayCast();
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => JSON.stringify({ groups: [] }));
    const review = (await step.run(ctx, { id: 'cast' })) as NonFictionCastReviewResult;
    expect(ctx.requests).toHaveLength(1);
    expect(review.empty).toBeUndefined();
  });

  it('goes on with what the names show when its only batch cannot be read twice or is refused', async () => {
    const { text, merge } = essayCast();
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => 'no json here');
    expect(await step.run(ctx, { id: 'cast' })).toEqual({ ...applyNonFictionReview([], merge, text), unread: 1 });
    expect(ctx.requests).toHaveLength(2);
    const refusing = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => {
      throw new AiUnitSkipped('refused');
    });
    expect(await step.run(refusing, { id: 'cast' })).toMatchObject({ unread: 1 });
  });

  it('still fails when the provider does', async () => {
    const { text, merge } = essayCast();
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => {
      throw new Error('no connection');
    });
    await expect(step.run(ctx, { id: 'cast' })).rejects.toThrow('no connection');
  });
});
