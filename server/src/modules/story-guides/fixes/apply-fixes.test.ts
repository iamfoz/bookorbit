import { readFileSync } from 'fs';
import { join } from 'path';

import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import { FIXTURES_DIR } from '../testing/story-guide-fixtures';
import { applyStoryGuideFixes, compareAnchors, type StoryGuideFixInput } from './apply-fixes';

/** The shared fixture, with three more story sections so a fix can start later than the cast. */
function guide(): StoryGuidePayloadV1 {
  const payload = JSON.parse(readFileSync(join(FIXTURES_DIR, 'story-guide-payload.json'), 'utf8')) as StoryGuidePayloadV1;
  payload.sections.push({ s: 5, title: 'Chapter 3', chars: 10, h: '00000000' }, { s: 7, title: 'Chapter 4', chars: 10, h: '00000000' });
  return payload;
}

let next = 0;
function fix(kind: string, key: string, data: Record<string, unknown> = {}, extra: Partial<StoryGuideFixInput> = {}): StoryGuideFixInput {
  next += 1;
  return { id: `fix-${next}`, kind, target: { key, names: [] }, data, from: null, ...extra };
}

function apply(...fixes: StoryGuideFixInput[]) {
  return applyStoryGuideFixes(guide(), fixes);
}

function entity(payload: StoryGuidePayloadV1, key: string) {
  return payload.entities.find((candidate) => candidate.key === key);
}

describe('applyStoryGuideFixes', () => {
  it('leaves the payload it was given alone', () => {
    const payload = guide();
    const before = JSON.stringify(payload);
    applyStoryGuideFixes(payload, [fix('hide', 'violetta')]);
    expect(JSON.stringify(payload)).toBe(before);
  });

  it('passes the chapter summaries through unchanged', () => {
    const summaries = guide().summaries;
    expect(summaries).toHaveLength(2);
    const { payload } = apply(
      fix('hide', 'violetta'),
      fix('rename', 'tom-2', { name: 'tom' }),
      fix('line', 'lord-leverance', { text: 'Owner of the egg' }, { from: { s: 7, o: 0 } }),
    );
    expect(payload.summaries).toEqual(summaries);
  });

  it('hides an entity with its joins and every tie that names them', () => {
    const { payload, outcomes } = apply(fix('hide', 'violetta'));
    expect(entity(payload, 'violetta')).toBeUndefined();
    expect(payload.ties.map((tie) => tie.key)).toEqual(['tom|friend_of|tom-2']);
    expect([...outcomes.values()]).toEqual([{ applied: true, key: 'violetta', via: 'key' }]);
  });

  it('hides a join only, with its ties', () => {
    const { payload } = apply(fix('hide', 'the-masked-girl'));
    expect(entity(payload, 'violetta')).toMatchObject({ joins: [], fixed: true });
    expect(payload.ties.map((tie) => tie.key)).not.toContain('lord-leverance|enemy_of|the-masked-girl');
    expect(payload.ties.map((tie) => tie.key)).toContain('violetta|loves|tom');
  });

  it('renames to a name the book uses without adding one, and to a new name from where it was picked', () => {
    const { payload } = apply(
      fix('rename', 'tom-2', { name: 'tom' }),
      fix('rename', 'lord-leverance', { name: 'The Lord' }, { from: { s: 7, o: 120 } }),
    );
    expect(entity(payload, 'tom-2')).toMatchObject({ name: 'tom', names: [{ text: 'TOM' }], fixed: true });
    // From chapter 4, which starts where the story section before it ends.
    expect(entity(payload, 'lord-leverance')?.names).toEqual([
      { text: 'Lord Leverance', at: { s: 3, o: 45, q: 'Lord  Leverance' } },
      { text: 'The Lord', at: { s: 5, end: true } },
    ]);
  });

  it('never starts added text before the entry is first named', () => {
    const { payload } = apply(fix('rename', 'tom-2', { name: 'Smaug' }, { from: { s: 3, o: 0 } }));
    expect(entity(payload, 'tom-2')?.names[1]).toEqual({ text: 'Smaug', at: { s: 4, o: 74, q: 'TOM' } });
  });

  it('moves an entity between tabs and to a finer guide kind', () => {
    const { payload } = apply(
      fix('kind', 'tom-2', { kind: 'term' }),
      fix('kind', 'lord-leverance', { kind: 'place' }),
      fix('guide-kind', 'tom', { kind: 'group' }),
      fix('guide-kind', 'the-masked-girl', { kind: 'object' }),
    );
    expect(payload.entities.map((item) => [item.key, item.kind])).toEqual([
      ['violetta', 'object'],
      ['lord-leverance', 'place'],
      ['tom', 'group'],
      ['tom-2', 'idea'],
    ]);
  });

  it('orphans a kind the guide does not have', () => {
    const { outcomes } = apply(fix('guide-kind', 'tom', { kind: 'planet' }), fix('kind', 'tom', { kind: 'group' }));
    expect([...outcomes.values()]).toEqual([{ applied: false }, { applied: false }]);
  });

  it('merges an entity into another as a join from its first name, dropping the tie between them', () => {
    const { payload } = apply(fix('merge', 'tom-2', { into: { key: 'tom', names: [] } }));
    expect(entity(payload, 'tom-2')).toBeUndefined();
    expect(entity(payload, 'tom')).toMatchObject({
      fixed: true,
      joins: [{ key: 'tom-2', name: 'TOM', at: { s: 4, o: 74, q: 'TOM' }, lines: [{ text: 'A sleeping dragon' }] }],
    });
    expect(payload.ties.map((tie) => tie.key)).not.toContain('tom|friend_of|tom-2');
  });

  it('merges from a picked chapter, and a later fix finds the merged entry as a join', () => {
    const { payload, outcomes } = apply(
      fix('merge', 'tom', { into: { key: 'violetta', names: [] } }, { from: { s: 5, o: 3 } }),
      fix('rename', 'tom', { name: 'Young Tom' }),
    );
    const violetta = entity(payload, 'violetta')!;
    expect(violetta.joins.map((join) => [join.key, join.at])).toEqual([
      ['the-masked-girl', { s: 4, o: 11, q: 'The masked girl was Violetta' }],
      ['tom', { s: 4, end: true }],
    ]);
    expect(violetta.joins[1].name).toBe('Young Tom');
    expect([...outcomes.values()].every((outcome) => outcome.applied)).toBe(true);
  });

  it('splits a join out into an entity of its own, keeping its key', () => {
    const { payload } = apply(fix('split', 'violetta', { name: 'The Masked Girl' }));
    expect(entity(payload, 'violetta')?.joins).toEqual([]);
    expect(payload.entities.map((item) => item.key)).toEqual(['the-masked-girl', 'violetta', 'lord-leverance', 'tom', 'tom-2']);
    expect(entity(payload, 'the-masked-girl')).toMatchObject({ kind: 'character', fixed: true, lines: [{ text: 'Thief who takes the egg' }] });
  });

  it('splits one of an entity name out under a new key, and orphans a split of its only name', () => {
    const payload = guide();
    payload.entities[1].names.push({ text: 'Tom', at: { s: 4, o: 2, q: 'Tom' } });
    const { payload: fixed, outcomes } = applyStoryGuideFixes(payload, [
      fix('split', 'lord-leverance', { name: 'Tom' }),
      fix('split', 'tom', { name: 'Tom' }),
    ]);
    expect(fixed.entities.find((item) => item.key === 'tom-3')).toMatchObject({ name: 'Tom', names: [{ at: { s: 4, o: 2 } }] });
    expect(entity(fixed, 'lord-leverance')?.names.map((name) => name.text)).toEqual(['Lord Leverance']);
    expect([...outcomes.values()].map((outcome) => outcome.applied)).toEqual([true, false]);
  });

  it('replaces a line where it stood, and adds one from a picked chapter', () => {
    const { payload } = apply(
      fix('line', 'violetta', { text: 'The thief', through: { s: 3, end: true } }),
      fix('line', 'lord-leverance', { text: 'Owner of the egg' }, { from: { s: 7, o: 0 } }),
      fix('line', 'the-masked-girl', { text: 'A thief' }, { from: { s: 3, o: 40 } }),
    );
    expect(entity(payload, 'violetta')?.lines.map((line) => line.text)).toEqual(['The thief', 'Daughter of Lord Leverance who stole the egg']);
    expect(entity(payload, 'lord-leverance')?.lines).toEqual([{ through: { s: 5, end: true }, text: 'Owner of the egg' }]);
    expect(entity(payload, 'violetta')?.joins[0].lines).toEqual([
      { through: { s: 3, o: 11, q: 'The masked girl' }, text: 'A thief' },
      { through: { s: 3, end: true }, text: 'Thief who takes the egg' },
    ]);
    // The profile at the same end takes the fixed text, so the entry page shows it too.
    expect(entity(payload, 'violetta')?.profiles?.map((profile) => profile.text)).toEqual([
      'The thief',
      'The daughter of Lord Leverance, and the masked thief who stole his egg.',
    ]);
    expect(entity(payload, 'lord-leverance')?.profiles).toEqual([{ through: { s: 5, end: true }, text: 'Owner of the egg' }]);
  });

  it('leaves profiles absent from a guide built before them', () => {
    const payload = guide();
    for (const item of payload.entities) delete item.profiles;
    const fixed = applyStoryGuideFixes(payload, [fix('line', 'violetta', { text: 'The thief', through: { s: 3, end: true } })]).payload;
    expect(entity(fixed, 'violetta')?.profiles).toBeUndefined();
  });

  it('moves profiles with an entry merged into another and with a join split off', () => {
    const merged = apply(fix('merge', 'tom-2', { into: { key: 'violetta', names: [] } })).payload;
    expect(entity(merged, 'violetta')?.joins.find((join) => join.key === 'tom-2')?.profiles).toEqual(entity(guide(), 'tom-2')?.profiles);
    const split = apply(fix('split', 'violetta', { name: 'the masked girl' })).payload;
    expect(entity(split, 'the-masked-girl')?.profiles).toEqual([
      { through: { s: 3, end: true }, text: 'A thief in a mask who takes the egg from Lord Leverance.' },
    ]);
  });

  it('moves mention counts with an entry merged into another and with a join split off', () => {
    const counted = guide();
    const violetta = counted.entities.find((item) => item.key === 'violetta')!;
    counted.entities.find((item) => item.key === 'tom-2')!.seen = [{ through: { s: 3, end: true }, n: 2 }];
    violetta.joins[0].seen = [{ through: { s: 3, end: true }, n: 1 }];
    const merged = applyStoryGuideFixes(counted, [fix('merge', 'tom-2', { into: { key: 'violetta', names: [] } })]).payload;
    expect(entity(merged, 'violetta')?.joins.find((join) => join.key === 'tom-2')?.seen).toEqual([{ through: { s: 3, end: true }, n: 2 }]);
    const split = applyStoryGuideFixes(counted, [fix('split', 'violetta', { name: 'the masked girl' })]).payload;
    expect(entity(split, 'the-masked-girl')?.seen).toEqual([{ through: { s: 3, end: true }, n: 1 }]);
    const uncounted = apply(fix('split', 'violetta', { name: 'the masked girl' })).payload;
    expect('seen' in entity(uncounted, 'the-masked-girl')!).toBe(false);
  });

  it('removes a line, and orphans the removal of a line that is gone', () => {
    const { payload, outcomes } = apply(
      fix('line-hide', 'violetta', { through: { s: 4, end: true } }),
      fix('line-hide', 'tom', { through: { s: 4, end: true } }),
    );
    expect(entity(payload, 'violetta')?.lines.map((line) => line.text)).toEqual(['Daughter of Lord Leverance']);
    expect(entity(payload, 'violetta')?.profiles?.map((profile) => profile.text)).toEqual(['The daughter of Lord Leverance.']);
    expect([...outcomes.values()].map((outcome) => outcome.applied)).toEqual([true, false]);
  });

  it('hides a tie, retypes one in key order for a symmetric type, and merges into a tie already there', () => {
    const { payload } = apply(
      fix('tie-hide', 'lord-leverance|enemy_of|the-masked-girl'),
      fix('tie-type', 'violetta|loves|tom', { type: 'spouse_of' }),
      fix('tie-type', 'tom|friend_of|tom-2', { type: 'sibling_of' }),
    );
    expect(payload.ties.map((tie) => [tie.key, tie.label, tie.fixed])).toEqual([
      ['lord-leverance|parent_of|violetta', 'parent of', false],
      ['tom|sibling_of|tom-2', 'sibling of', true],
      ['tom|spouse_of|violetta', 'spouse of', true],
    ]);
  });

  it('adds a tie from where both sides are named, and orphans an unknown type', () => {
    const { payload, outcomes } = apply(
      fix('tie-add', 'tom-2', { type: 'enemy_of', b: { key: 'lord-leverance', names: [] } }, { from: { s: 3, o: 0 } }),
      fix('tie-add', 'tom', { type: 'nemesis_of', b: { key: 'violetta', names: [] } }),
    );
    expect(payload.ties.at(-1)).toEqual({
      key: 'lord-leverance|enemy_of|tom-2',
      a: 'lord-leverance',
      type: 'enemy_of',
      b: 'tom-2',
      label: 'enemy of',
      at: { s: 4, o: 74, q: 'TOM' },
      quotes: [],
      count: 0,
      fixed: true,
    });
    expect([...outcomes.values()].map((outcome) => outcome.applied)).toEqual([true, false]);
  });

  describe('after a Rebuild', () => {
    /** The same cast with new keys: Violetta now goes by her title, and Lord Leverance is gone. */
    function rebuilt(): StoryGuidePayloadV1 {
      const payload = guide();
      const violetta = payload.entities[0];
      violetta.key = 'lady-violetta';
      violetta.name = 'Lady Violetta';
      violetta.names.push({ text: 'Lady Violetta', at: { s: 4, o: 30, q: 'Lady Violetta' } });
      payload.entities.splice(1, 1);
      payload.ties = payload.ties
        .filter((tie) => !tie.key.includes('lord-leverance'))
        .map((tie) => (tie.a === 'violetta' ? { ...tie, a: 'lady-violetta', key: tie.key.replace('violetta|', 'lady-violetta|') } : tie));
      return payload;
    }

    it('finds a fix by key, then by former names, and orphans one with neither', () => {
      const fixes = [
        { ...fix('line', 'tom', { text: 'Keeps watch' }, { from: { s: 4, o: 0 } }), target: { key: 'tom', names: ['tom'] } },
        { ...fix('rename', 'violetta', { name: 'Vi' }), target: { key: 'violetta', names: ['violetta'] } },
        { ...fix('hide', 'lord-leverance'), target: { key: 'lord-leverance', names: ['lord-leverance'] } },
        { ...fix('tie-type', 'violetta|loves|tom', { type: 'betrothed_to', a: ['violetta'] }) },
      ];
      const { payload, outcomes } = applyStoryGuideFixes(rebuilt(), fixes);
      expect([...outcomes.values()]).toEqual([
        { applied: true, key: 'tom', via: 'key' },
        { applied: true, key: 'lady-violetta', via: 'names' },
        { applied: false },
        { applied: true, key: 'lady-violetta|loves|tom', via: 'names' },
      ]);
      expect(entity(payload, 'lady-violetta')?.name).toBe('Vi');
      expect(payload.ties.map((tie) => tie.key)).toContain('lady-violetta|betrothed_to|tom');
    });

    it('follows a hide by former names only when two of them agree, and orphans it on one', () => {
      const hideBy = (names: string[]) => applyStoryGuideFixes(rebuilt(), [{ ...fix('hide', 'violetta'), target: { key: 'violetta', names } }]);
      const agreeing = hideBy(['violetta', 'Lady Violetta']);
      expect([...agreeing.outcomes.values()]).toEqual([{ applied: true, key: 'lady-violetta', via: 'names' }]);
      expect(entity(agreeing.payload, 'lady-violetta')).toBeUndefined();
      for (const names of [['violetta'], ['violetta', 'the masked lady']]) {
        const alone = hideBy(names);
        expect([...alone.outcomes.values()]).toEqual([{ applied: false }]);
        expect(entity(alone.payload, 'lady-violetta')).toBeDefined();
      }
    });

    it('keeps following other fixes by a single former name', () => {
      const { outcomes } = applyStoryGuideFixes(rebuilt(), [
        { ...fix('rename', 'violetta', { name: 'Vi' }), target: { key: 'violetta', names: ['violetta'] } },
      ]);
      expect([...outcomes.values()]).toEqual([{ applied: true, key: 'lady-violetta', via: 'names' }]);
    });

    it('still hides by key when the names are few', () => {
      const { outcomes } = applyStoryGuideFixes(guide(), [{ ...fix('hide', 'violetta'), target: { key: 'violetta', names: ['violetta'] } }]);
      expect([...outcomes.values()]).toEqual([{ applied: true, key: 'violetta', via: 'key' }]);
    });

    it('orphans a fix whose former names fit two entries equally', () => {
      const { outcomes } = applyStoryGuideFixes(rebuilt(), [{ ...fix('hide', 'gone'), target: { key: 'gone', names: ['tom'] } }]);
      expect([...outcomes.values()]).toEqual([{ applied: false }]);
    });
  });
});

describe('compareAnchors', () => {
  it('orders by section, then offset, with a section end after every offset in it', () => {
    const anchors = [
      { s: 4, o: 2, q: 'a' },
      { s: 3, end: true as const },
      { s: 3, o: 90, q: 'b' },
      { s: 4, end: true as const },
    ];
    expect([...anchors].sort(compareAnchors)).toEqual([anchors[2], anchors[1], anchors[0], anchors[3]]);
  });
});

describe('applyStoryGuideFixes and what only a non-fiction guide has', () => {
  function nonFiction(): StoryGuidePayloadV1 {
    const payload = guide();
    const quote = payload.ties[0].at;
    const link = (a: string, type: string, b: string) => ({
      key: `${a}|${type}|${b}`,
      a,
      type,
      b,
      label: type.replace('_', ' '),
      at: quote,
      quotes: [quote],
      count: 1,
    });
    payload.variant = 'nonfiction';
    payload.entities.find((item) => item.key === 'violetta')!.subkind = 'person';
    Object.assign(
      payload.entities.find((item) => item.key === 'tom')!,
      { kind: 'idea', subkind: 'concept', defined: [quote] },
    );
    Object.assign(
      payload.entities.find((item) => item.key === 'tom-2')!,
      { kind: 'idea', subkind: 'term' },
    );
    payload.summaries![0].claim = 'The egg is taken.';
    payload.links = [
      link('violetta', 'defines', 'tom'),
      link('the-masked-girl', 'argues_against', 'lord-leverance'),
      link('tom', 'contrasts_with', 'tom-2'),
    ];
    return payload;
  }
  const keys = (payload: StoryGuidePayloadV1) => payload.links!.map((item) => item.key);

  it('changes no byte of a guide with no fix to apply, story or not', () => {
    expect(JSON.stringify(applyStoryGuideFixes(guide(), []).payload)).toBe(JSON.stringify(guide()));
    expect(applyStoryGuideFixes(guide(), []).payload).not.toHaveProperty('links');
    expect(JSON.stringify(applyStoryGuideFixes(nonFiction(), []).payload)).toBe(JSON.stringify(nonFiction()));
  });

  it('keeps the variant, subkinds, definitions, claims and links through a fix that does not touch them', () => {
    const { payload } = applyStoryGuideFixes(nonFiction(), [fix('rename', 'lord-leverance', { name: 'The Lord' })]);
    const before = nonFiction();
    expect(payload.variant).toBe('nonfiction');
    expect(payload.links).toEqual(before.links);
    expect(entity(payload, 'tom')).toMatchObject({ subkind: 'concept', defined: before.entities.find((item) => item.key === 'tom')!.defined });
    expect(payload.summaries![0].claim).toBe('The egg is taken.');
  });

  it('drops the links of a hidden entry or join, and no others', () => {
    expect(keys(applyStoryGuideFixes(nonFiction(), [fix('hide', 'nobody')]).payload)).toEqual(keys(nonFiction()));
    expect(keys(applyStoryGuideFixes(nonFiction(), [fix('hide', 'violetta')]).payload)).toEqual(['tom|contrasts_with|tom-2']);
    expect(keys(applyStoryGuideFixes(nonFiction(), [fix('hide', 'the-masked-girl')]).payload)).toEqual([
      'violetta|defines|tom',
      'tom|contrasts_with|tom-2',
    ]);
  });

  it('drops a link whose two ends a merge made one entry, and keeps one to the merged entry from outside', () => {
    const { payload } = applyStoryGuideFixes(nonFiction(), [fix('merge', 'tom-2', { into: { key: 'tom', names: [] } })]);
    expect(keys(payload)).toEqual(['violetta|defines|tom', 'the-masked-girl|argues_against|lord-leverance']);
    const other = applyStoryGuideFixes(nonFiction(), [fix('merge', 'tom', { into: { key: 'lord-leverance', names: [] } })]).payload;
    expect(keys(other)).toEqual(keys(nonFiction()));
  });

  it('drops a link that names a key the guide does not have', () => {
    const payload = nonFiction();
    payload.links![0].b = 'nobody';
    expect(keys(applyStoryGuideFixes(payload, []).payload)).toEqual(['the-masked-girl|argues_against|lord-leverance', 'tom|contrasts_with|tom-2']);
  });

  it('drops a subkind the fixed kind contradicts, and keeps one it agrees with', () => {
    const person = applyStoryGuideFixes(nonFiction(), [fix('kind', 'tom', { kind: 'person' })]).payload;
    expect(entity(person, 'tom')).toMatchObject({ kind: 'character', fixed: true });
    expect(entity(person, 'tom')).not.toHaveProperty('subkind');
    expect(entity(person, 'tom-2')?.subkind).toBe('term');

    const term = applyStoryGuideFixes(nonFiction(), [fix('kind', 'tom', { kind: 'term' })]).payload;
    expect(entity(term, 'tom')).toMatchObject({ kind: 'idea', subkind: 'concept' });

    const group = applyStoryGuideFixes(nonFiction(), [fix('guide-kind', 'violetta', { kind: 'group' })]).payload;
    expect(entity(group, 'violetta')).not.toHaveProperty('subkind');
    const same = applyStoryGuideFixes(nonFiction(), [fix('guide-kind', 'violetta', { kind: 'character' })]).payload;
    expect(entity(same, 'violetta')?.subkind).toBe('person');

    const unknown = nonFiction();
    unknown.entities[0].subkind = 'theorem';
    expect(applyStoryGuideFixes(unknown, [fix('guide-kind', 'violetta', { kind: 'character' })]).payload.entities[0]).not.toHaveProperty('subkind');
  });

  describe('a first line that holds from inside a chapter and stands again at its end', () => {
    const early = { s: 3, o: 60, q: 'the egg' };
    const partEnd = { s: 3, o: 90, q: 'was gone' };
    const end = { s: 4, end: true as const };
    function repeated(again: typeof partEnd | typeof end, variant?: 'nonfiction'): StoryGuidePayloadV1 {
      const payload = nonFiction();
      if (!variant) delete payload.variant;
      Object.assign(
        payload.entities.find((item) => item.key === 'tom')!,
        {
          lines: [
            { through: early, text: 'A wrong line' },
            { through: again, text: 'a wrong line.' },
            { through: { s: 7, end: true }, text: 'Another line' },
          ],
          profiles: [{ through: again, text: 'A wrong profile.' }],
        },
      );
      return payload;
    }
    const fixed = (payload: StoryGuidePayloadV1, kind: string, data: Record<string, unknown>) =>
      entity(applyStoryGuideFixes(payload, [fix(kind, 'tom', data)]).payload, 'tom')!;

    it.each([
      ['the first, again at the end of the chapter', end, early],
      ['the first, again at the end of a part', partEnd, early],
    ])('corrects and hides both with the profile, from %s', (_, again, through) => {
      const line = fixed(repeated(again, 'nonfiction'), 'line', { through, text: 'The right line' });
      expect(line.lines.map((item) => item.text)).toEqual(['The right line', 'The right line', 'Another line']);
      expect(line.profiles!.map((item) => item.text)).toEqual(['The right line', 'The right line']);

      const hidden = fixed(repeated(again, 'nonfiction'), 'line-hide', { through });
      expect(hidden.lines.map((item) => item.text)).toEqual(['Another line']);
      expect(hidden.profiles).toEqual([]);
    });

    it('hides both from the second, and a correction of that never shows before its place', () => {
      expect(fixed(repeated(end, 'nonfiction'), 'line-hide', { through: end })).toMatchObject({ lines: [{ text: 'Another line' }], profiles: [] });
      const line = fixed(repeated(end, 'nonfiction'), 'line', { through: end, text: 'The right line' });
      expect(line.lines).toEqual([
        { through: end, text: 'The right line' },
        { through: { s: 7, end: true }, text: 'Another line' },
      ]);
      expect(line.profiles).toEqual([{ through: end, text: 'The right line' }]);
    });

    it('touches only the line picked where the words differ, and in a story guide', () => {
      expect(fixed(repeated(end, 'nonfiction'), 'line-hide', { through: { s: 7, end: true } }).lines).toHaveLength(2);
      expect(fixed(repeated(end), 'line-hide', { through: early }).lines.map((item) => item.text)).toEqual(['a wrong line.', 'Another line']);
    });
  });
});
