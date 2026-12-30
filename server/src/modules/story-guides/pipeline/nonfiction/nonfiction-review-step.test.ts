import { createHash } from 'crypto';

import { AiUnitSkipped } from '../../../ai-jobs/ai-feature';
import { REVIEW_SCHEMA, REVIEW_SYSTEM, applyReview, reviewGroups, reviewRequests } from '../review-step';
import { fakeStepContext } from '../step-context.testing';
import type { StoryReviewResult } from '../story-guide.types';
import { essayCast } from './nonfiction-book.testing';
import {
  EMPTY_ANSWER_ROWS,
  NEIGHBOUR_MIN_GROUPS,
  NON_FICTION_REVIEW_SYSTEM,
  applyNonFictionReview,
  nonFictionReviewAiStep,
  nonFictionReviewGroups,
  nonFictionReviewRequests,
  nonFictionReviewRetries,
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
    expect(createHash('sha256').update(NON_FICTION_REVIEW_SYSTEM).digest('hex').slice(0, 16)).toBe('71b55d0d5b823458');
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
        { name: 'John Knox', subkind: 'person' },
        { name: 'Samuel Bowring', subkind: 'person' },
      ],
      c3p1: [
        { name: 'Bentham', subkind: 'person' },
        { name: 'Knox', subkind: 'person' },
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

  it('joins a lone surname to a full name the review lists it with, or one named in the same chapter', () => {
    const { merge, text, id } = cited();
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

  it('keeps people the merge told apart as two, and joins a listed pair only when nothing speaks against it', () => {
    const cast = essayCast(
      {
        c1p1: [
          { name: 'Tom Marsh', subkind: 'person', what: 'a miller' },
          { name: 'Tom', subkind: 'person', what: "Marsh's son" },
          { name: 'Tom Dale', subkind: 'person', what: 'a weaver' },
        ],
        c2p1: [{ name: 'Tom', subkind: 'person', what: 'a boy at the fair' }],
      },
      undefined,
      [['Tom Marsh had a son, Tom. Tom Dale wove.'], ['A boy called Tom sang.']],
    );
    const [son, boy] = cast.merge.entities.filter((entity) => entity.names.some((name) => name.key === 'tom') && !/Marsh$|Dale$/u.test(entity.name));
    const listed = applyNonFictionReview(
      [
        { ids: [cast.id('Tom Marsh'), son.id], from: 1 },
        { ids: [cast.id('Tom Dale'), boy.id], from: 2 },
      ],
      cast.merge,
      cast.text,
    );
    expect(pairs(listed)).toEqual([[boy.id, cast.id('Tom Dale')]]);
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

describe('nonFictionReviewAiStep', () => {
  const step = nonFictionReviewAiStep();

  it('is the review step of the story pipeline in id, slot and what it reads', () => {
    const { text, merge } = essayCast();
    expect(step).toMatchObject({ id: 'review', version: 4, slot: 'careful', dependsOn: ['text', 'merge'] });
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

  it('takes an empty answer for a short list as it is', async () => {
    const { text, merge } = essayCast();
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => JSON.stringify({ groups: [] }));
    const review = (await step.run(ctx, { id: 'cast' })) as NonFictionCastReviewResult;
    expect(ctx.requests).toHaveLength(1);
    expect(review.empty).toBeUndefined();
  });

  it('leaves the unit out when its only batch cannot be read twice', async () => {
    const { text, merge } = essayCast();
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => 'no json here');
    await expect(step.run(ctx, { id: 'cast' })).rejects.toBeInstanceOf(AiUnitSkipped);
    expect(ctx.requests).toHaveLength(2);
  });
});
