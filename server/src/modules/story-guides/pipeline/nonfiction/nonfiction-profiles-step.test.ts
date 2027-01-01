import { createHash } from 'crypto';

import { PROFILES_SYSTEM, PROFILE_MAX_WORDS, profilesRows } from '../profiles-step';
import { mergeNames } from '../merge-step';
import { applyReview } from '../review-step';
import { fakeStepContext, syntheticNames, syntheticText } from '../step-context.testing';
import { SPANISH_STORY_LEXICON } from '../story-lexicon';
import type { StoryProfilesResult } from '../story-guide.types';
import { essayCast } from './nonfiction-book.testing';
import { nonFictionLaterNames } from './nonfiction-lines-step';
import type { NonFictionProfilesResult } from './nonfiction-profile-sentences';
import type { NonFictionLink } from './nonfiction.types';
import {
  NON_FICTION_PROFILES_AGAIN,
  NON_FICTION_PROFILES_BATCH,
  NON_FICTION_PROFILES_FAULTS,
  NON_FICTION_PROFILES_MAX_OUTPUT_TOKENS,
  NON_FICTION_PROFILES_SCHEMA,
  NON_FICTION_PROFILES_SYSTEM,
  PROFILE_LIST_ENTRIES,
  PROFILE_LIST_GAP,
  PROFILE_MIN_MENTIONS,
  PROFILE_MUCH_MENTIONS,
  listedOnly,
  nonFictionProfilesAiStep,
  nonFictionProfilesRequest,
  nonFictionProfilesRows,
  linesForProfiles,
  profilesWithLinks,
  unitMentions,
  writeNonFictionProfiles,
} from './nonfiction-profiles-step';

type Sentence = [text: string, quote: string, replaces?: number[]];
const reply = (profiles: Record<string, Sentence[]>) =>
  JSON.stringify({
    profiles: Object.entries(profiles).map(([name, sentences]) => ({
      name,
      sentences: sentences.map(([text, quote, replaces = []]) => ({ text, quote, replaces })),
    })),
  });
const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');

describe('non-fiction profiles prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(
      createHash('sha256')
        .update(NON_FICTION_PROFILES_SYSTEM + NON_FICTION_PROFILES_AGAIN + NON_FICTION_PROFILES_FAULTS)
        .digest('hex')
        .slice(0, 16),
    ).toBe('35d318041a696f10');
  });

  it('is not the story prompt, and asks for the definition as refined and its part in the argument', () => {
    expect(NON_FICTION_PROFILES_SYSTEM).not.toBe(PROFILES_SYSTEM);
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('the definition as the book has refined it so far');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('never as what "the chapter" says or adds');
    expect(NON_FICTION_PROFILES_SYSTEM).not.toContain('novel');
  });

  it('asks for new sentences only, each with its quote, and for amounts and relations as the book gives them', () => {
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('The sentences a profile has stay as they are.');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('copied word for word and without a gap');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('Give a relation the way round the book gives it');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('Give no reason, purpose or explanation the chapter does not state.');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('Keep every condition and limit the book sets');
    expect(NON_FICTION_PROFILES_SYSTEM).toContain("Say whose view it is when it is not the author's own");
    expect(NON_FICTION_PROFILES_SYSTEM).toContain('Never join two things the chapter tells apart');
  });

  it('sends the chapter and each entry with its subkind, other names and numbered sentences, those of a joined entry numbered on', () => {
    const cast = essayCast();
    const state = new Map([[cast.id('habit loop'), 'A cue, a routine and a reward. It needs no effort.']]);
    const rows = nonFictionProfilesRows(1, cast.text, cast.merge, cast.review, state);
    rows[0].joined = [{ name: 'loop', profile: 'A circle of habit.' }];
    const request = nonFictionProfilesRequest('The chapter.', rows);
    expect(request.system).toBe(NON_FICTION_PROFILES_SYSTEM);
    expect(request.schema).toBe(NON_FICTION_PROFILES_SCHEMA);
    expect(request.user).toBe(
      '<chapter>\nThe chapter.\n</chapter>\n\nEntries:\n' +
        '- habit loop | term | profile:\n  1. A cue, a routine and a reward.\n  2. It needs no effort.\n' +
        '  kept apart until now as loop:\n  3. A circle of habit.\n' +
        '- Clara Dunmore | person | also: Dunmore | no profile yet\n' +
        '- Peter Vance | person | also: Vance | no profile yet\n' +
        '- keystone habit | term | also: Keystone habits | no profile yet',
    );
    expect(nonFictionProfilesRequest('x', rows, SPANISH_STORY_LEXICON).system).toContain('Write every sentence of a profile in Spanish.');
  });

  it('closes every object of its schema and asks for every field', () => {
    const open: string[] = [];
    const walk = (schema: Record<string, unknown>, at: string) => {
      const properties = schema.properties as Record<string, Record<string, unknown>> | undefined;
      if (properties) {
        if (schema.additionalProperties !== false || JSON.stringify(schema.required) !== JSON.stringify(Object.keys(properties))) open.push(at);
        for (const [key, value] of Object.entries(properties)) walk(value, `${at}.${key}`);
      }
      if (schema.items) walk(schema.items as Record<string, unknown>, `${at}[]`);
    };
    walk(NON_FICTION_PROFILES_SCHEMA as Record<string, unknown>, '');
    expect(open).toEqual([]);
  });

  it('leaves room for a full batch in which every entry gets three long sentences with long quotes', () => {
    const text = 'x'.repeat(30 * 6.2);
    const quote = 'x'.repeat(25 * 6);
    const sentences = [0, 1, 2].map(() => ({ text, quote, replaces: [1] }));
    const profiles = Array.from({ length: NON_FICTION_PROFILES_BATCH }, () => ({ name: 'An entry of four words', sentences }));
    expect(JSON.stringify({ profiles }).length / 3).toBeLessThan(NON_FICTION_PROFILES_MAX_OUTPUT_TOKENS);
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

describe('writeNonFictionProfiles', () => {
  const cast = essayCast();
  const rows = nonFictionProfilesRows(0, cast.text, cast.merge, cast.review, new Map());
  const later = nonFictionLaterNames(0, cast.text, cast.merge);
  const through = { chapter: 1, part: null };
  const CHAPTER =
    'Madder is a red root that dyers grind in autumn. It is steeped for three days in rain water.\n' +
    'Woad gives a blue, and woad is weaker than indigo. Alum fixes the red of madder but not the blue of woad.';
  const ROOT: Sentence = ['Madder is a red root.', 'Madder is a red root that dyers grind'];
  const STEEP: Sentence = ['Madder is steeped for 3 days.', 'It is steeped for three days in rain water'];
  const WOAD: Sentence = ['Woad gives a blue.', 'Woad gives a blue, and woad'];
  const row = (entity: number, name: string, current: string | null = null, mentions = 1) => ({
    entity,
    name,
    aliases: [] as string[],
    current,
    joined: [] as { name: string; profile: string }[],
    mentions,
  });
  const much = PROFILE_MUCH_MENTIONS;
  const texts = (result: StoryProfilesResult) => result.profiles.map((item) => [item.name, item.text]);
  const listed = (user: string) => [...user.slice(user.indexOf('Entries:\n')).matchAll(/^- (.*?) \| /gmu)].map((match) => match[1]);

  it('stores the sentences of each profile with the book\u2019s words for them, beside the profile as one text', async () => {
    const ctx = fakeStepContext({}, () => reply({ madder: [ROOT, STEEP], woad: [] }));
    const result = await writeNonFictionProfiles(ctx, through, CHAPTER, [row(1, 'madder'), row(2, 'woad')], later, 'en');
    expect(result).toEqual({
      through,
      profiles: [{ entity: 1, name: 'madder', text: 'Madder is a red root. Madder is steeped for 3 days.' }],
      dropped: [],
      rewritten: 0,
      sentences: [
        {
          entity: 1,
          sentences: [
            { text: ROOT[0], quote: ROOT[1], through },
            { text: STEEP[0], quote: STEEP[1], through },
          ],
        },
      ],
      droppedSentences: [],
      retiredSentences: [],
    });
    expect(ctx.requests).toHaveLength(1);
  });

  it('gives each entry of one name its own profile, by the name it is listed under', async () => {
    const named = [row(1, 'Woad'), row(2, 'Woad (the town)')];
    const town: Sentence = ['A town named for a blue.', 'Woad gives a blue, and woad'];
    const ctx = fakeStepContext({}, () => reply({ 'Woad (the town)': [town], Woad: [WOAD] }));
    const result = await writeNonFictionProfiles(ctx, through, CHAPTER, named, later, 'en');
    expect(result.profiles.map((item) => [item.entity, item.text])).toEqual([
      [1, 'Woad gives a blue.'],
      [2, 'A town named for a blue.'],
    ]);
  });

  it('tells two entries of one name apart by what they are, and gives each its own sentences', async () => {
    const named = [row(1, 'Woad'), { ...row(2, 'woad'), subkind: 'place' as const }];
    const town: Sentence = ['Woad is a town of dyers.', 'Woad gives a blue, and woad'];
    const ctx = fakeStepContext({}, () => reply({ 'Woad (term)': [WOAD], 'woad (place)': [town] }));
    const result = await writeNonFictionProfiles(ctx, through, CHAPTER, named, later, 'en');
    expect(listed(ctx.requests[0].user)).toEqual(['Woad (term)', 'woad (place)']);
    expect(result.profiles.map((item) => [item.entity, item.name, item.text])).toEqual([
      [1, 'Woad', WOAD[0]],
      [2, 'woad', town[0]],
    ]);
    expect(result.unasked ?? []).toEqual([]);
  });

  it('asks for the first of two entries that are one in name and subkind, keeps what the other had, and records it', async () => {
    const joining = { ...row(2, 'Woad'), joined: [{ name: 'pastel', profile: 'A blue dye.' }] };
    const ctx = fakeStepContext({}, () => reply({ woad: [WOAD], madder: [ROOT] }));
    const result = await writeNonFictionProfiles(ctx, through, CHAPTER, [row(1, 'woad', 'A plant.', much), joining, row(3, 'madder')], later, 'en');
    expect(listed(ctx.requests[0].user)).toEqual(['woad (term)', 'madder']);
    expect(result.unasked).toEqual([{ entity: 2, name: 'Woad' }]);
    expect(result.profiles.map((item) => [item.entity, item.text])).toEqual([
      [2, 'A blue dye.'],
      [3, 'Madder is a red root.'],
    ]);
  });

  it('takes the sentences of a joined entry in, even when the reply leaves the entry out', async () => {
    const joined = [{ name: 'pastel', profile: 'A blue dye. It ferments in vats.' }];
    const asked = [
      { ...row(1, 'woad', 'A plant.'), joined },
      { ...row(2, 'madder'), joined },
    ];
    const ctx = fakeStepContext({}, () => reply({}));
    const result = await writeNonFictionProfiles(ctx, through, CHAPTER, asked, later, 'en');
    expect(texts(result)).toEqual([
      ['woad', 'A plant. A blue dye. It ferments in vats.'],
      ['madder', 'A blue dye. It ferments in vats.'],
    ]);
    expect(ctx.requests).toHaveLength(1);
  });

  it('passes over items it cannot read and keeps the rest', async () => {
    const sentence = { text: ROOT[0], quote: ROOT[1], replaces: 'none' };
    const items = [null, 4, { name: 'woad' }, { name: 'woad', profile: 'A blue dye.' }, { name: 7, sentences: [] }];
    const answer = JSON.stringify({ profiles: [...items, { name: 'madder', sentences: [null, 'x', { text: 3 }, sentence] }] });
    const ctx = fakeStepContext({}, () => answer);
    const result = await writeNonFictionProfiles(ctx, through, CHAPTER, [row(1, 'madder'), row(2, 'woad')], later, 'en');
    expect(texts(result)).toEqual([['madder', 'Madder is a red root.']]);
    expect(ctx.requests).toHaveLength(1);
  });

  it('asks for a chapter dense with entries in batches, each with the chapter, and keeps every profile', async () => {
    const many = Array.from({ length: NON_FICTION_PROFILES_BATCH * 2 + 5 }, (_, index) => row(1000 + index, `Entry ${index}`));
    const ctx = fakeStepContext({}, (request) =>
      reply(Object.fromEntries(listed(request.user).map((name) => [name, [[`${name} is a dye.`, WOAD[1]]] as Sentence[]]))),
    );
    const result = await writeNonFictionProfiles(ctx, through, CHAPTER, many, later, 'en');
    expect(ctx.requests.map((request) => listed(request.user).length)).toEqual([NON_FICTION_PROFILES_BATCH, NON_FICTION_PROFILES_BATCH, 5]);
    expect(ctx.requests.every((request) => request.user.startsWith(`<chapter>\n${CHAPTER}\n</chapter>`))).toBe(true);
    expect(result.profiles.map((item) => item.entity)).toEqual(many.map((item) => item.entity));
  });

  describe('the one further request', () => {
    it('is for entries the unit is much about that got nothing new, the most named first, and for no others', async () => {
      const asked = [
        row(1, 'alum', 'Old alum.', much),
        row(2, 'madder', 'Madder is a red root.', much + 5),
        row(3, 'weld', 'Old weld.', much - 1),
        row(4, 'woad', 'Old woad.', much + 9),
      ];
      const fixes: Sentence = ['Alum fixes the red of madder.', 'Alum fixes the red of madder'];
      const answers = [reply({ madder: [ROOT], woad: [WOAD] }), reply({ alum: [fixes], madder: [STEEP], weld: [['Weld is new.', WOAD[1]]] })];
      const ctx = fakeStepContext({}, (_request, index) => answers[index]);
      const result = await writeNonFictionProfiles(ctx, through, CHAPTER, asked, later, 'en');
      expect(ctx.requests).toHaveLength(2);
      expect(ctx.requests[1].system).toBe(NON_FICTION_PROFILES_SYSTEM);
      expect(ctx.requests[1].user).toBe(
        `<chapter>\n${CHAPTER}\n</chapter>\n\nEntries:\n` +
          '- madder | term | profile:\n  1. Madder is a red root.\n- alum | term | profile:\n  1. Old alum.' +
          `\n\n${NON_FICTION_PROFILES_AGAIN}`,
      );
      expect(texts(result)).toEqual([
        ['alum', 'Old alum. Alum fixes the red of madder.'],
        ['madder', 'Madder is a red root. Madder is steeped for 3 days.'],
        ['woad', 'Old woad. Woad gives a blue.'],
      ]);
    });

    it('is also for an entry with no profile whose every sentence fell, and says what was wrong', async () => {
      const wrong: Sentence = ['Madder is steeped for 5 days.', STEEP[1]];
      const answers = [reply({ madder: [wrong], woad: [['Woad is best.', 'nowhere in the book at all']] }), reply({ madder: [STEEP] })];
      const ctx = fakeStepContext({}, (_request, index) => answers[index]);
      const result = await writeNonFictionProfiles(
        ctx,
        through,
        CHAPTER,
        [row(1, 'madder', null, PROFILE_MIN_MENTIONS), row(2, 'woad', 'Old woad.')],
        later,
        'en',
      );
      expect(ctx.requests).toHaveLength(2);
      expect(listed(ctx.requests[1].user)).toEqual(['madder']);
      expect(ctx.requests[1].user).toContain(
        `\n\n${NON_FICTION_PROFILES_AGAIN}\n\n${NON_FICTION_PROFILES_FAULTS}\n- madder: "Madder is steeped for 5 days." (its quote does not hold "5")`,
      );
      expect(texts(result)).toEqual([['madder', 'Madder is steeped for 3 days.']]);
      expect(result.droppedSentences!.map((item) => [item.name, item.reason])).toEqual([
        ['madder', 'number-not-in-quote'],
        ['woad', 'quote-not-found'],
      ]);
    });

    it('is not sent for the sake of entries named in passing, which join one that others need', async () => {
      const wrong: Sentence = ['Madder is steeped for 5 days.', STEEP[1]];
      const asked = async (mentions: number) => {
        const ctx = fakeStepContext({}, () => reply({ madder: [wrong] }));
        const rows = [row(1, 'madder', null, PROFILE_MIN_MENTIONS - 1), row(2, 'woad', 'Old woad.', mentions)];
        await writeNonFictionProfiles(ctx, through, CHAPTER, rows, later, 'en');
        return ctx.requests.map((request) => listed(request.user));
      };
      expect(await asked(1)).toEqual([['madder', 'woad']]);
      expect(await asked(much)).toEqual([
        ['madder', 'woad'],
        ['woad', 'madder'],
      ]);
    });

    it('is sent once for a unit of several batches, after them all, and never a third time', async () => {
      const many = Array.from({ length: NON_FICTION_PROFILES_BATCH * 2 + 1 }, (_, at) => row(at, `Entry ${at}`, 'Old.', much + at));
      const ctx = fakeStepContext({}, () => reply({}));
      const result = await writeNonFictionProfiles(ctx, through, CHAPTER, many, later, 'en');
      expect(ctx.requests).toHaveLength(4);
      expect(listed(ctx.requests[3].user)).toHaveLength(NON_FICTION_PROFILES_BATCH);
      expect(listed(ctx.requests[3].user)[0]).toBe(`Entry ${NON_FICTION_PROFILES_BATCH * 2}`);
      expect(result.profiles).toEqual([]);
    });

    it('leaves what the unit has when its reply cannot be read', async () => {
      const ctx = fakeStepContext({}, (_request, index) => (index === 0 ? reply({ woad: [WOAD] }) : 'no json'));
      const result = await writeNonFictionProfiles(ctx, through, CHAPTER, [row(1, 'madder', null, much), row(2, 'woad')], later, 'en');
      expect(texts(result)).toEqual([['woad', 'Woad gives a blue.']]);
      expect(ctx.requests).toHaveLength(2);
    });

    it('is asked for an entry that only took in the sentences of another', async () => {
      const joined = { ...row(1, 'woad', null, much), joined: [{ name: 'pastel', profile: 'A blue dye.' }] };
      const ctx = fakeStepContext({}, (_request, index) => (index === 0 ? reply({}) : reply({ woad: [[WOAD[0], WOAD[1], [1]]] })));
      const result = await writeNonFictionProfiles(ctx, through, CHAPTER, [joined], later, 'en');
      expect(ctx.requests).toHaveLength(2);
      expect(texts(result)).toEqual([['woad', 'Woad gives a blue.']]);
      expect(result.retiredSentences).toEqual([{ entity: 1, name: 'woad', text: 'A blue dye.', reason: 'replaced' }]);
    });
  });

  it('counts every mention of the unit for a row', () => {
    const text = Array.from({ length: much + 2 }, () => 'The madder was sold.').join(' ');
    const dyed = essayCast({ c1p1: [{ name: 'madder', subkind: 'substance' }] }, undefined, [[text]]);
    expect(nonFictionProfilesRows(0, dyed.text, dyed.merge, dyed.review, new Map(), 'en')[0].mentions).toBe(much + 2);
  });

  it('asks nothing when no entry gets a profile, and fails only on a reply that cannot be read at all', async () => {
    const ctx = fakeStepContext({});
    expect(await writeNonFictionProfiles(ctx, through, '', [], later)).toEqual({ through, profiles: [], dropped: [], rewritten: 0 });
    expect(ctx.requests).toEqual([]);
    const unread = fakeStepContext({}, () => 'no json');
    await expect(writeNonFictionProfiles(unread, through, CHAPTER, rows, later)).rejects.toThrow();
    expect(unread.requests).toHaveLength(2);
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

  it('adds no line that is a note on the passage, in a language whose notes can be told', () => {
    const profiled = [profiles(1, { willpower: 'A wish the passage argues against. Second.' })];
    expect(run([], profiled)).toEqual([]);
    expect(linesForProfiles([], profiled, cast.text, cast.merge, cast.review, 'fr')).toHaveLength(1);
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

  it('is the profiles step of the story pipeline in id, order and what it reads, on the careful slot', () => {
    expect(step).toMatchObject({ id: 'profiles', version: 7, slot: 'careful', dependsOn: ['text', 'merge', 'review'], sequential: true });
    expect(step.optional).toBeUndefined();
    expect(step.units(fakeStepContext(results()))).toEqual([{ id: 'c1' }, { id: 'c2' }]);
  });

  const LOOP: Sentence = ['A cue, a routine and a reward.', 'a cue, a routine and a reward that follow'];
  const EASE: Sentence = ['The habit loop needs no effort.', 'A habit loop, unlike willpower, needs no effort'];

  it('chains the units: the sentences of chapter one are numbered in chapter two, stay with their quotes, and change its fingerprint', async () => {
    const first = fakeStepContext(results(), () => reply({ 'habit loop': [LOOP, EASE] }));
    const one = (await step.run(first, { id: 'c1' })) as NonFictionProfilesResult;
    expect(first.requests[0].user).toContain('Dunmore studied at Harrow College');
    const example: Sentence = ['A keystone habit is one case of it.', 'A keystone habit is an example of a habit loop', [2]];
    const second = fakeStepContext(results({ c1: one }), () => reply({ 'habit loop': [example] }));
    const two = (await step.run(second, { id: 'c2' })) as NonFictionProfilesResult;
    expect(second.requests[0].user).toContain(
      '- habit loop | term | profile:\n  1. A cue, a routine and a reward.\n  2. The habit loop needs no effort.',
    );
    expect(two.profiles.map((item) => item.text)).toEqual(['A cue, a routine and a reward. A keystone habit is one case of it.']);
    expect(two.sentences![0].sentences).toEqual([
      { text: LOOP[0], quote: LOOP[1], through: { chapter: 1, part: null } },
      { text: example[0], quote: example[1], through: { chapter: 2, part: null } },
    ]);
    const fingerprint = (saved: Record<string, StoryProfilesResult>) => step.fingerprint(fakeStepContext(results(saved)), { id: 'c2' });
    expect(fingerprint({ c1: one })).not.toBe(fingerprint({}));
    const requoted = {
      ...one,
      sentences: [{ ...one.sentences![0], sentences: one.sentences![0].sentences.map((item) => ({ ...item, quote: 'x' })) }],
    };
    expect(fingerprint({ c1: requoted })).not.toBe(fingerprint({ c1: one }));
  });

  it('numbers stored sentences as they were stored, and splits a profile stored without them', async () => {
    const entity = cast.id('habit loop');
    const text = 'A loop of Wm. Dunmore kind. It runs.';
    const whole: NonFictionProfilesResult = {
      through: { chapter: 1, part: null },
      profiles: [{ entity, name: 'habit loop', text }],
      dropped: [],
      rewritten: 0,
      sentences: [
        {
          entity,
          sentences: [
            { text: 'A loop of Wm. Dunmore kind.', quote: '' },
            { text: 'It runs.', quote: '' },
          ],
        },
      ],
    };
    const shown = async (saved: NonFictionProfilesResult) => {
      const ctx = fakeStepContext(results({ c1: saved }), () => reply({}));
      await step.run(ctx, { id: 'c2' });
      return /^- habit loop .*\n((?: {2}\d.*\n)+)/mu.exec(ctx.requests[0].user)![1];
    };
    expect(await shown(whole)).toBe('  1. A loop of Wm. Dunmore kind.\n  2. It runs.\n');
    const split = { ...whole };
    delete split.sentences;
    expect(await shown(split)).toBe('  1. A loop of Wm.\n  2. Dunmore kind.\n  3. It runs.\n');
  });
});
