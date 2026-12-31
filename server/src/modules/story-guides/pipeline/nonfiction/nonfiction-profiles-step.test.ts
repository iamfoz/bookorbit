import { createHash } from 'crypto';

import { PROFILES_SCHEMA, PROFILES_SYSTEM, PROFILE_MAX_WORDS, profilesRows } from '../profiles-step';
import { mergeNames } from '../merge-step';
import { applyReview } from '../review-step';
import { fakeStepContext, syntheticNames, syntheticText } from '../step-context.testing';
import { SPANISH_STORY_LEXICON } from '../story-lexicon';
import type { StoryProfilesResult } from '../story-guide.types';
import { essayCast } from './nonfiction-book.testing';
import { nonFictionLaterNames } from './nonfiction-lines-step';
import type { NonFictionLink } from './nonfiction.types';
import {
  NON_FICTION_PROFILES_AGAIN,
  NON_FICTION_PROFILES_BATCH,
  NON_FICTION_PROFILES_REWRITE_SYSTEM,
  NON_FICTION_PROFILES_SYSTEM,
  PROFILE_LIST_ENTRIES,
  PROFILE_LIST_GAP,
  PROFILE_MUCH_MENTIONS,
  listedOnly,
  nonFictionProfileProblem,
  nonFictionProfilesAiStep,
  nonFictionProfilesRequest,
  nonFictionProfilesRows,
  linesForProfiles,
  profilesWithLinks,
  unitMentions,
  writeNonFictionProfiles,
} from './nonfiction-profiles-step';

const reply = (profiles: Record<string, string>) =>
  JSON.stringify({ profiles: Object.entries(profiles).map(([name, profile]) => ({ name, profile })) });
const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');

describe('non-fiction profiles prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(
      createHash('sha256')
        .update(NON_FICTION_PROFILES_SYSTEM + NON_FICTION_PROFILES_REWRITE_SYSTEM + NON_FICTION_PROFILES_AGAIN)
        .digest('hex')
        .slice(0, 16),
    ).toBe('cd74b9eb36bc365e');
  });

  it('is not the story prompt, and asks for the definition as refined and its part in the argument', () => {
    expect(NON_FICTION_PROFILES_SYSTEM).not.toBe(PROFILES_SYSTEM);
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('the definition as the book has refined it so far');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('at most 80 words');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('never as what "the chapter" says or adds');
    expect(NON_FICTION_PROFILES_SYSTEM).not.toContain('novel');
  });

  it('asks for a profile again when the chapter only adds to it, and never says that most entries need none', () => {
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('a profile that is still true may well need writing again');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('never answer with a current profile unchanged');
    expect(NON_FICTION_PROFILES_SYSTEM).not.toContain('most entries in most chapters');
  });

  it('sends the chapter and each entry with its subkind, other names and current profile, under the story schema', () => {
    const cast = essayCast();
    const rows = nonFictionProfilesRows(1, cast.text, cast.merge, cast.review, new Map([[cast.id('habit loop'), 'A cue, a routine and a reward.']]));
    const request = nonFictionProfilesRequest('The chapter.', rows);
    expect(request.system).toBe(NON_FICTION_PROFILES_SYSTEM);
    expect(request.schema).toBe(PROFILES_SCHEMA);
    expect(request.user).toBe(
      '<chapter>\nThe chapter.\n</chapter>\n\nEntries:\n' +
        '- habit loop | term | current: A cue, a routine and a reward.\n' +
        '- Clara Dunmore | person | also: Dunmore | current: none\n' +
        '- Peter Vance | person | also: Vance | current: none\n' +
        '- keystone habit | term | also: Keystone habits | current: none',
    );
    expect(nonFictionProfilesRequest('x', rows, SPANISH_STORY_LEXICON).system).toContain('Write every profile in Spanish.');
  });
});

describe('nonFictionProfilesRows', () => {
  const cast = essayCast();

  it('lists the ideas, and anything else only once two passages so far have had an entry for it', () => {
    const one = nonFictionProfilesRows(0, cast.text, cast.merge, cast.review, new Map());
    expect(one.map((row) => [row.name, row.subkind])).toEqual([
      ['habit loop', 'term'],
      ['willpower', 'concept'],
    ]);
    const two = nonFictionProfilesRows(1, cast.text, cast.merge, cast.review, new Map());
    expect(two.map((row) => row.name)).toEqual(['habit loop', 'Clara Dunmore', 'Peter Vance', 'keystone habit']);
  });

  const PASSAGE =
    'Vance taught for forty years. Vance wrote little, and Vance kept no notes.\n' +
    '[2] Kern, Kern and Kern again.\n' +
    'The old schools praised thrift, patience, courage and candour alike. Hale came once. Effort is another matter.';
  const dense = () => {
    const text = syntheticText([[PASSAGE]]);
    const ideas = ['thrift', 'patience', 'courage', 'candour', 'Effort'].map((name): [string, string[], 'idea'] => [name, [], 'idea']);
    const names = syntheticNames(text, { c1p1: [['Vance'], ['Kern'], ['Hale'], ...ideas] });
    const merge = mergeNames(text.passages, names);
    const noteRanges = { c1p1: [{ start: PASSAGE.indexOf('[2]'), end: PASSAGE.indexOf('The old') }] };
    return {
      text: { ...text, noteRanges },
      merge,
      review: applyReview([], merge, text),
      id: (name: string) => merge.entities.find((entity) => entity.name === name)!.id,
    };
  };

  it('gives a person the unit names three times a profile, none to one named in passing or only in a note, and none to an idea named only in a list', () => {
    const cast = dense();
    const rows = nonFictionProfilesRows(0, cast.text, cast.merge, cast.review, new Map());
    expect(rows.map((row) => [row.name, row.subkind])).toEqual([
      ['Vance', 'person'],
      ['Effort', 'concept'],
    ]);
  });

  it('gives a substance or an apparatus of one passage a profile as it does an idea, and a work none', () => {
    const rows = (subkind: string) => {
      const listed = essayCast({ c1p1: [{ name: 'madder', subkind }] }, undefined, [['By madder I mean a red root.']]);
      return nonFictionProfilesRows(0, listed.text, { ...listed.merge, definitions: {} }, listed.review, new Map()).map((row) => row.subkind);
    };
    expect(['concept', 'substance', 'apparatus', 'work'].map(rows)).toEqual([['concept'], ['substance'], ['apparatus'], []]);
  });

  it('keeps an entry that has a profile already, whatever the unit says of it', () => {
    const cast = dense();
    const state = new Map([
      [cast.id('thrift'), 'A virtue.'],
      [cast.id('Hale'), 'A visitor.'],
    ]);
    const rows = nonFictionProfilesRows(0, cast.text, cast.merge, cast.review, state);
    expect(rows.map((row) => row.name)).toEqual(['Vance', 'Hale', 'thrift', 'Effort']);
  });

  it('counts a name with its endings and inside no note, a short name inside a longer one once, and stops at the limit', () => {
    const passages = [{ id: 'p', text: 'Clara Dunmore wrote. Dunmore\u2019s loops are habit loops. See Dunmore.' }];
    expect(unitMentions(['Clara Dunmore', 'Dunmore'], passages, undefined, "'s|s|es", 9)).toBe(3);
    expect(unitMentions(['Clara Dunmore', 'Dunmore'], passages, { p: [{ start: 57, end: 69 }] }, "'s|s|es", 9)).toBe(2);
    expect(unitMentions(['habit loop'], passages, undefined, "'s|s|es", 9)).toBe(1);
    expect(unitMentions(['habit loop'], passages, undefined, '', 9)).toBe(0);
    expect(unitMentions(['Dunmore'], passages, undefined, '', 2)).toBe(2);
  });

  it('calls an entry listed only when every place that names it is a run of four entries or more', () => {
    const entries = ['thrift', 'patience', 'courage', 'candour', 'effort', 'grace'].map((name, entity) => ({ entity, names: [name] }));
    const text = 'They praised thrift, patience, courage and candour. Dr. Hale praised candour. Effort is another matter.';
    expect(PROFILE_LIST_ENTRIES).toBe(4);
    expect([...listedOnly(entries, [{ id: 'p', text }], undefined, '')]).toEqual([0, 1, 2]);
    const noted = `${text}\n[1] On thrift alone.`;
    expect([...listedOnly(entries, [{ id: 'p', text: noted }], undefined, '')]).toEqual([1, 2]);
    expect([...listedOnly(entries, [{ id: 'p', text: noted }], { p: [{ start: text.length + 1, end: noted.length }] }, '')]).toEqual([0, 1, 2]);
  });

  it('reads a long sentence that names four entries far apart as no list, in any script', () => {
    const entries = ['thrift', 'patience', 'courage', 'candour'].map((name, entity) => ({ entity, names: [name] }));
    const long =
      'The subject here is thrift, which the old schools so unfortunately opposed to patience; and the limits that custom sets on ' +
      'courage are in turn what the argument about candour rests on';
    expect(PROFILE_LIST_GAP).toBe(3);
    expect([...listedOnly(entries, [{ id: 'p', text: long }], undefined, '')]).toEqual([]);
    expect([...listedOnly(entries, [{ id: 'p', text: 'thrift; patience; courage, or else candour' }], undefined, '')]).toEqual([0, 1, 2, 3]);
    const korean = ['\uC808\uC57D', '\uC778\uB0B4', '\uC6A9\uAE30', '\uC815\uC9C1'].map((name, entity) => ({ entity, names: [name] }));
    const prose =
      '\uC808\uC57D \uADF8\uB9AC\uACE0 \uB098\uC11C \uC544\uC8FC \uC624\uB798 \uB4A4\uC5D0 \uC778\uB0B4 \uADF8\uB9AC\uACE0 \uB098\uC11C \uC544\uC8FC \uC624\uB798 \uB4A4\uC5D0 \uC6A9\uAE30 \uADF8\uB9AC\uACE0 \uB098\uC11C \uC544\uC8FC \uC624\uB798 \uB4A4\uC5D0 \uC815\uC9C1';
    expect([...listedOnly(korean, [{ id: 'p', text: prose }], undefined, '')]).toEqual([]);
  });

  it('does not read a name inside a longer name of another entry', () => {
    const entries = ['thrift', 'patience', 'courage', 'candour', 'school of thrift'].map((name, entity) => ({ entity, names: [name] }));
    const text = 'The school of thrift stood alone. They praised thrift, patience, courage and candour.';
    expect([...listedOnly(entries, [{ id: 'p', text }], undefined, '')]).toEqual([0, 1, 2, 3]);
  });

  it('is the story rows of every kind, narrowed', () => {
    const story = profilesRows(1, cast.text, cast.merge, cast.review, new Map());
    expect(story.map((row) => row.name)).toEqual(['Clara Dunmore', 'Peter Vance']);
    const all = profilesRows(1, cast.text, cast.merge, cast.review, new Map(), new Set(['character', 'place', 'group', 'event', 'object', 'idea']));
    expect(all.map((row) => row.name)).toEqual(['habit loop', 'Clara Dunmore', 'Peter Vance', 'keystone habit', 'Reform Society', 'Leeds']);
  });
});

describe('nonFictionProfileProblem', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);

  it('fails a profile that names a later term and one over the hard limit, and nothing else', () => {
    expect(nonFictionProfileProblem('The loop from which a keystone habit is built.', later)).toEqual({
      reason: 'names-later-entity',
      detail: 'names keystone habit, which has not been introduced yet',
    });
    expect(nonFictionProfileProblem(words(PROFILE_MAX_WORDS), later)).toBeNull();
    expect(nonFictionProfileProblem(words(PROFILE_MAX_WORDS + 1), later)).toMatchObject({ reason: 'too-long' });
    expect(nonFictionProfileProblem('Perhaps a cue or a reward, as the narrator says of willpower.', later)).toBeNull();
  });
});

describe('writeNonFictionProfiles', () => {
  const cast = essayCast();
  const rows = nonFictionProfilesRows(0, cast.text, cast.merge, cast.review, new Map());
  const later = nonFictionLaterNames(0, cast.text, cast.merge);
  const through = { chapter: 1, part: null };

  it('gives each entry of one name its own profile, by the name it is listed under', async () => {
    const named = [
      { entity: 1, name: 'Tom', aliases: ['Tom'], current: null, joined: [] },
      { entity: 2, name: "Tom (Marsh's son)", aliases: ['Tom'], current: null, joined: [] },
    ];
    const ctx = fakeStepContext({}, () => reply({ "Tom (Marsh's son)": 'A boy who rowed on the river.', Tom: 'A ship that carried wool.' }));
    const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', named, later);
    expect(result.profiles.map((item) => [item.entity, item.text])).toEqual([
      [1, 'A ship that carried wool.'],
      [2, 'A boy who rowed on the river.'],
    ]);
  });

  it('keeps a good profile of a term', async () => {
    const profile = 'A cue, a routine and a reward that follow one another. The book sets it against willpower.';
    const ctx = fakeStepContext({}, () => reply({ 'habit loop': profile, 'Clara Dunmore': 'Not a row of this unit.' }));
    const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', rows, later);
    expect(result.profiles).toEqual([{ entity: cast.id('habit loop'), name: 'habit loop', text: profile }]);
    expect(result.dropped).toEqual([]);
    expect(ctx.requests[0].system).toBe(NON_FICTION_PROFILES_SYSTEM);
  });

  it('takes "None given" for no profile, so the current one stands, and keeps a real sentence that starts so', async () => {
    const [loop, willpower] = rows;
    const current = [
      { ...loop, current: 'A cue, a routine and a reward.' },
      { ...willpower, current: null, joined: [{ name: 'resolve', profile: 'The will to act.' }] },
    ];
    const ctx = fakeStepContext({}, () => reply({ 'habit loop': 'None given.', willpower: 'No description.' }));
    const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', current, later, 'en');
    expect(result.profiles.map((item) => [item.name, item.text])).toEqual([['willpower', 'The will to act.']]);
    expect([result.dropped, result.rewritten, ctx.requests.length]).toEqual([[], 0, 1]);
    const real = 'None of the Stoics doubted it.';
    const kept = fakeStepContext({}, () => reply({ willpower: real }));
    expect((await writeNonFictionProfiles(kept, through, 'The chapter.', rows, later, 'en')).profiles[0].text).toBe(real);
    expect((await writeNonFictionProfiles(ctx, through, 'The chapter.', rows, later, 'de')).profiles[0].text).toBe('None given.');
  });

  it('gives a profile that names a later term or runs too long one rewrite, then drops what still fails', async () => {
    const answers = [
      reply({ 'habit loop': 'The loop a keystone habit is one case of.', willpower: words(PROFILE_MAX_WORDS + 5) }),
      reply({ 'habit loop': 'A cue, a routine and a reward.', willpower: words(PROFILE_MAX_WORDS + 1) }),
    ];
    const ctx = fakeStepContext({}, (_request, index) => answers[index]);
    const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', rows, later);
    expect(result.rewritten).toBe(2);
    expect(result.profiles.map((item) => [item.name, item.text])).toEqual([['habit loop', 'A cue, a routine and a reward.']]);
    expect(result.dropped.map((item) => [item.name, item.reason])).toEqual([['willpower', 'too-long']]);
    expect(ctx.requests).toHaveLength(2);
    expect(ctx.requests[1].system).toBe(NON_FICTION_PROFILES_REWRITE_SYSTEM);
    expect(ctx.requests[1].user).toContain(
      '- habit loop: "The loop a keystone habit is one case of." (names keystone habit, which has not been introduced yet)',
    );
  });

  it('asks for a chapter dense with entries in batches, each with the chapter, and keeps every profile', async () => {
    const many = Array.from({ length: NON_FICTION_PROFILES_BATCH * 2 + 5 }, (_, index) => ({
      entity: 1000 + index,
      name: `Entry ${index}`,
      aliases: [],
      current: null,
      joined: [],
    }));
    const listed = (user: string) =>
      user
        .slice(user.indexOf('Entries:\n') + 9)
        .split('\n')
        .map((line) => line.slice(2, line.indexOf(' | ')));
    const ctx = fakeStepContext({}, (request) => reply(Object.fromEntries(listed(request.user).map((name) => [name, `What ${name} is.`]))));
    const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', many, later);
    expect(ctx.requests.map((request) => listed(request.user).length)).toEqual([NON_FICTION_PROFILES_BATCH, NON_FICTION_PROFILES_BATCH, 5]);
    expect(ctx.requests.every((request) => request.user.startsWith('<chapter>\nThe chapter.\n</chapter>'))).toBe(true);
    expect(result.profiles.map((item) => item.entity)).toEqual(many.map((row) => row.entity));
    expect(result).toMatchObject({ through, dropped: [], rewritten: 0 });
  });

  describe('for entries the unit is much about', () => {
    const row = (entity: number, name: string, mentions: number | undefined, current: string | null = `Old ${name}.`) => ({
      entity,
      name,
      aliases: [],
      current,
      joined: [] as { name: string; profile: string }[],
      mentions,
    });
    const texts = (result: StoryProfilesResult) => result.profiles.map((item) => [item.name, item.text]);
    const much = PROFILE_MUCH_MENTIONS;

    it('asks once more for those left out or repeated, the most named first, and for no others', async () => {
      const asked = [
        row(1, 'alum', much),
        row(2, 'madder', much + 5),
        row(3, 'weld', much - 1),
        row(4, 'woad', much + 9),
        row(5, 'teasel', undefined),
      ];
      const answers = [reply({ madder: 'Old madder.', woad: 'New woad.' }), reply({ alum: 'New alum.', madder: 'New madder.', weld: 'New weld.' })];
      const ctx = fakeStepContext({}, (_request, index) => answers[index]);
      const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', asked, later);
      expect(ctx.requests).toHaveLength(2);
      expect(ctx.requests[1].system).toBe(NON_FICTION_PROFILES_SYSTEM);
      expect(ctx.requests[1].user).toBe(
        '<chapter>\nThe chapter.\n</chapter>\n\nEntries:\n' +
          `- madder | term | current: Old madder.\n- alum | term | current: Old alum.\n\n${NON_FICTION_PROFILES_AGAIN}`,
      );
      expect(texts(result)).toEqual([
        ['woad', 'New woad.'],
        ['madder', 'New madder.'],
        ['alum', 'New alum.'],
      ]);
    });

    it('leaves a profile that comes back unchanged again, and asks no third time', async () => {
      const ctx = fakeStepContext({}, () => reply({ madder: 'Old madder.' }));
      const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', [row(1, 'madder', much), row(2, 'alum', much)], later);
      expect(ctx.requests).toHaveLength(2);
      expect(result).toEqual({ through, profiles: [], dropped: [], rewritten: 0 });
    });

    it('sends one such request for a unit of several batches, after them all', async () => {
      const many = Array.from({ length: NON_FICTION_PROFILES_BATCH * 2 + 1 }, (_, at) => row(at, `Entry ${at}`, much + at));
      const ctx = fakeStepContext({}, () => reply({}));
      await writeNonFictionProfiles(ctx, through, 'The chapter.', many, later);
      expect(ctx.requests).toHaveLength(4);
      expect(ctx.requests[3].user.match(/^- Entry/gmu)).toHaveLength(NON_FICTION_PROFILES_BATCH);
      expect(ctx.requests[3].user).toContain(`Entries:\n- Entry ${NON_FICTION_PROFILES_BATCH * 2} |`);
    });

    it('keeps the profiles it has when the further reply cannot be read, and takes none that fails a check', async () => {
      const asked = [row(1, 'madder', much), row(2, 'woad', much), row(3, 'alum', much)];
      const first = reply({ woad: 'New woad.' });
      const unread = fakeStepContext({}, (_request, index) => (index === 0 ? first : 'no json'));
      expect(texts(await writeNonFictionProfiles(unread, through, 'The chapter.', asked, later))).toEqual([['woad', 'New woad.']]);
      expect(unread.requests).toHaveLength(2);
      const second = reply({ madder: 'What a keystone habit needs.', alum: 'None given.' });
      const failing = fakeStepContext({}, (_request, index) => (index === 0 ? first : second));
      const result = await writeNonFictionProfiles(failing, through, 'The chapter.', asked, later, 'en');
      expect(texts(result)).toEqual([['woad', 'New woad.']]);
      expect(result.dropped.map((item) => [item.name, item.reason])).toEqual([['madder', 'names-later-entity']]);
      expect(failing.requests).toHaveLength(2);
    });

    it('does not ask again for a profile a check dropped, but does for one only carried over from a joined entry', async () => {
      const long = words(PROFILE_MAX_WORDS + 1);
      const joined = { ...row(2, 'woad', much, null), joined: [{ name: 'pastel', profile: 'A blue dye.' }] };
      const answers = [reply({ madder: long }), reply({ madder: long }), reply({ woad: 'A blue dye, fermented in vats.' })];
      const ctx = fakeStepContext({}, (_request, index) => answers[index]);
      const result = await writeNonFictionProfiles(ctx, through, 'The chapter.', [row(1, 'madder', much), joined], later);
      expect(ctx.requests).toHaveLength(3);
      expect(ctx.requests[2].user).not.toContain('- madder');
      expect(texts(result)).toEqual([['woad', 'A blue dye, fermented in vats.']]);
    });

    it('counts every mention of the unit for a row', () => {
      const text = Array.from({ length: much + 2 }, () => 'The madder was sold.').join(' ');
      const dyed = essayCast({ c1p1: [{ name: 'madder', subkind: 'substance' }] }, undefined, [[text]]);
      expect(nonFictionProfilesRows(0, dyed.text, dyed.merge, dyed.review, new Map(), 'en')[0].mentions).toBe(much + 2);
    });
  });

  it('asks nothing when no entry gets a profile', async () => {
    const ctx = fakeStepContext({});
    expect(await writeNonFictionProfiles(ctx, through, '', [], later)).toEqual({ through, profiles: [], dropped: [], rewritten: 0 });
    expect(ctx.requests).toEqual([]);
  });
});

describe('profilesWithLinks', () => {
  const cast = essayCast();
  const link = (a: string, type: NonFictionLink['type'], b: string, passage: string, quote: string): NonFictionLink => ({
    a,
    type,
    b,
    aEntity: cast.id(a === 'Vance' ? 'Peter Vance' : a),
    bEntity: cast.id(b),
    quote: cast.span(passage, quote),
    evidence: 'quote',
  });
  const contrast = link('habit loop', 'contrasts_with', 'willpower', 'c1p1', 'A habit loop, unlike willpower, needs no effort');
  const against = link('Vance', 'argues_against', 'willpower', 'c1p1', 'Vance rejected the doctrine of willpower');
  const example = link('keystone habit', 'example_of', 'habit loop', 'c2p1', 'A keystone habit is an example of a habit loop');
  const ties = [{ links: [contrast, against] }, { links: [example] }];
  const profile = (name: string, text: string) => ({ entity: cast.id(name), name, text });
  const one: StoryProfilesResult = {
    through: { chapter: 1, part: null },
    profiles: [
      profile('habit loop', 'A cue, a routine and a reward.'),
      profile('willpower', 'Acting against a wish.'),
      profile('Stoics', 'A school.'),
    ],
    dropped: [],
    rewritten: 0,
  };
  const two: StoryProfilesResult = {
    through: { chapter: 2, part: null },
    profiles: [profile('keystone habit', 'A habit that changes others.')],
    dropped: [],
    rewritten: 0,
  };
  const texts = (result: StoryProfilesResult) => result.profiles.map((item) => [item.name, item.text]);

  it('closes a profile with the links whose quote the reader has passed, from either end, and with none of a later unit', () => {
    const [first] = profilesWithLinks([one], ties, cast.text, cast.merge, cast.review);
    expect(texts(first)).toEqual([
      ['habit loop', 'A cue, a routine and a reward. Contrasted with willpower.'],
      ['willpower', 'Acting against a wish. Argued against by Vance. Contrasted with habit loop.'],
      ['Stoics', 'A school.'],
    ]);
  });

  it('gives a profile again in the unit where its links grow, and leaves the other profiles of that unit as they were written', () => {
    const [first, second] = profilesWithLinks([two, one], ties, cast.text, cast.merge, cast.review);
    expect(first.through).toEqual(one.through);
    expect(texts(second)).toEqual([
      ['keystone habit', 'A habit that changes others. An example of habit loop.'],
      ['habit loop', 'A cue, a routine and a reward. Contrasted with willpower. An example of it: keystone habit.'],
    ]);
  });

  it('writes the other name as it stands, whatever signs it holds', () => {
    const signs = { ...contrast, b: "Cost $& Price: $' and $1" };
    const [first] = profilesWithLinks([one], [{ links: [signs] }], cast.text, cast.merge, cast.review);
    expect(texts(first)[0]).toEqual(['habit loop', "A cue, a routine and a reward. Contrasted with Cost $& Price: $' and $1."]);
  });

  it('does nothing without links, or for a language with no wording', () => {
    expect(profilesWithLinks([one, two], undefined, cast.text, cast.merge, cast.review)).toEqual([one, two]);
    expect(profilesWithLinks([one, two], [{}, { links: [] }], cast.text, cast.merge, cast.review)).toEqual([one, two]);
    expect(profilesWithLinks([one, two], ties, cast.text, cast.merge, cast.review, 'de')).toEqual([one, two]);
  });

  it('states only a link whose sentence names both ends, between two entries of the cast', () => {
    const [loose] = profilesWithLinks([one], [{ links: [{ ...contrast, evidence: 'paragraph' }] }], cast.text, cast.merge, cast.review);
    expect(texts(loose)).toEqual(texts(one));
    const [outside] = profilesWithLinks([one], [{ links: [{ ...contrast, bEntity: 9999 }] }], cast.text, cast.merge, cast.review);
    expect(texts(outside)).toEqual(texts(one));
  });

  it('states no link whose quote lies in a unit not yet read, even between two entries already met', () => {
    const ahead = { ...contrast, quote: cast.span('c2p1', 'as Dunmore showed') };
    const [first, second] = profilesWithLinks([one, two], [{ links: [ahead] }], cast.text, cast.merge, cast.review);
    expect(texts(first)).toEqual(texts(one));
    expect(texts(second)).toContainEqual(['habit loop', 'A cue, a routine and a reward. Contrasted with willpower.']);
  });

  it('never states a link that names something met later, and adds no sentence that takes a profile over the limit', () => {
    const early = { ...example, quote: cast.span('c1p1', 'A habit loop, unlike willpower') };
    const [first] = profilesWithLinks([one], [{ links: [early] }], cast.text, cast.merge, cast.review);
    expect(texts(first)[0]).toEqual(['habit loop', 'A cue, a routine and a reward.']);
    const long = { ...one, profiles: [profile('habit loop', words(PROFILE_MAX_WORDS - 1))] };
    const [full] = profilesWithLinks([long], ties, cast.text, cast.merge, cast.review);
    expect(full.profiles[0].text).toBe(words(PROFILE_MAX_WORDS - 1));
  });
});

describe('linesForProfiles', () => {
  const cast = essayCast();
  const profiles = (chapter: number, items: Record<string, string>): StoryProfilesResult => ({
    through: { chapter, part: null },
    profiles: Object.entries(items).map(([name, text]) => ({ entity: cast.id(name), name, text })),
    dropped: [],
    rewritten: 0,
  });
  const lines = (chapter: number, items: Record<string, string>) => ({
    through: { chapter, part: null },
    lines: Object.entries(items).map(([name, text]) => ({ entity: cast.id(name), name, text })),
    dropped: [],
    rewritten: 0,
  });
  const run = (written: ReturnType<typeof lines>[], profiled: StoryProfilesResult[]) =>
    linesForProfiles(written, profiled, cast.text, cast.merge, cast.review).map((result) => result.lines.map((line) => [line.name, line.text]));

  it('gives an entry with a profile and no line the first sentence of the profile, and leaves an entry with a line alone', () => {
    const written = [lines(1, { 'habit loop': 'A cue, a routine and a reward.' })];
    const profiled = [profiles(1, { 'habit loop': 'A loop. It runs.', willpower: 'Acting against a present wish. Vance rejected it.' })];
    expect(run(written, profiled)).toEqual([
      [
        ['habit loop', 'A cue, a routine and a reward.'],
        ['willpower', 'Acting against a present wish.'],
      ],
    ]);
    expect(linesForProfiles(written, [profiles(1, { 'habit loop': 'A loop.' })], cast.text, cast.merge, cast.review)).toEqual(written);
  });

  it('adds the line in the unit of the profile, cut at a clause boundary, and none when the entry got a line in an earlier unit', () => {
    const long = `A habit that changes others; ${words(30)}. More.`;
    const written = [lines(1, { willpower: 'Acting against a wish.' })];
    const profiled = [profiles(2, { 'keystone habit': long, willpower: 'The capacity to act against a wish.' })];
    expect(run(written, profiled)).toEqual([[['willpower', 'Acting against a wish.']], [['keystone habit', 'A habit that changes others.']]]);
  });

  it('adds no line that names something met later, and none that cannot be cut to a line', () => {
    expect(run([], [profiles(1, { willpower: 'What a keystone habit spares. Second.' })])).toEqual([]);
    expect(run([], [profiles(1, { willpower: `${words(40)}. Second.` })])).toEqual([]);
  });
});

describe('nonFictionProfilesAiStep', () => {
  const step = nonFictionProfilesAiStep();
  const cast = essayCast();
  const results = (profiles: Record<string, StoryProfilesResult> = {}) => ({
    text: { book: cast.text },
    merge: { book: cast.merge },
    review: { cast: cast.review },
    profiles,
  });

  it('is the profiles step of the story pipeline in id, slot, order and what it reads', () => {
    expect(step).toMatchObject({ id: 'profiles', version: 4, slot: 'fast', dependsOn: ['text', 'merge', 'review'], sequential: true });
    expect(step.optional).toBeUndefined();
    expect(step.units(fakeStepContext(results()))).toEqual([{ id: 'c1' }, { id: 'c2' }]);
  });

  it('chains the units: the profile of chapter one is current in chapter two and changes its fingerprint', async () => {
    const first = fakeStepContext(results(), () => reply({ willpower: 'The capacity to act against a present wish.' }));
    const one = (await step.run(first, { id: 'c1' })) as StoryProfilesResult;
    expect(first.requests[0].user).toContain('Dunmore studied at Harrow College');
    const withOne = results({
      c1: { ...one, profiles: [{ entity: cast.id('habit loop'), name: 'habit loop', text: 'A cue, a routine and a reward.' }] },
    });
    const second = fakeStepContext(withOne, () => reply({ 'Peter Vance': 'Teacher of Dunmore and member of the Reform Society.' }));
    const two = (await step.run(second, { id: 'c2' })) as StoryProfilesResult;
    expect(second.requests[0].user).toContain('- habit loop | term | current: A cue, a routine and a reward.');
    expect(two.profiles.map((item) => item.name)).toEqual(['Peter Vance']);
    expect(step.fingerprint(second, { id: 'c2' })).not.toBe(step.fingerprint(fakeStepContext(results()), { id: 'c2' }));
  });
});
