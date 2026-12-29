import type { StoryGuideAnchor, StoryGuideEntity } from '@bookorbit/types';

import { guideBody, mapGuideBody, type GuideBody } from './guide-body';
import { publicDomainGuide } from './public-domain-guide.testing';
import { anchorKey, guideAnchors } from './spots';

const same = (a: number, b: number) => a === b;

function body(): GuideBody<number> {
  return {
    entities: [
      {
        key: 'violetta',
        name: 'Violetta',
        kind: 'character',
        names: [
          { text: 'Violetta', at: 2 },
          { text: 'Vi', at: 5 },
        ],
        joins: [
          {
            key: 'the-masked-girl',
            name: 'the masked girl',
            names: [{ text: 'the masked girl', at: 1 }],
            lines: [{ through: 4, text: 'A thief' }],
            at: 6,
          },
        ],
        lines: [
          { through: 4, text: 'A daughter' },
          { through: 8, text: 'A thief after all' },
        ],
        profiles: [{ through: 8, text: 'Took the egg.' }],
        fixed: false,
      },
      { key: 'tom', name: 'Tom', kind: 'character', names: [{ text: 'Tom', at: 3 }], joins: [], lines: [], fixed: false },
    ],
    ties: [
      { key: 'tom|loves|violetta', a: 'tom', type: 'loves', b: 'violetta', label: 'loves', at: 3, quotes: [3, 7], count: 4, fixed: false },
      {
        key: 'the-masked-girl|enemy_of|tom',
        a: 'the-masked-girl',
        type: 'enemy_of',
        b: 'tom',
        label: 'enemy of',
        at: 1,
        quotes: [1],
        count: 1,
        fixed: false,
      },
    ],
    summaries: [
      { through: 4, text: 'Chapter one.' },
      { through: 8, text: 'Chapter two.' },
    ],
  };
}

function entityAt(): StoryGuideEntity {
  return { key: 'a', name: 'A', kind: 'character', names: [{ text: 'A', at: { s: 1, o: 0, q: 'A' } }], joins: [], lines: [], fixed: false };
}

const without = (...gone: number[]) => mapGuideBody(body(), (at) => (gone.includes(at) ? null : at), same);

describe('mapGuideBody', () => {
  it('changes nothing when every place is kept, and makes new objects', () => {
    const input = body();
    const { body: mapped, losses } = mapGuideBody(input, (at) => at, same);
    expect(mapped).toEqual(input);
    expect(mapped.entities[0]).not.toBe(input.entities[0]);
    expect(losses).toEqual({ entries: 0, names: 0, lines: 0, ties: 0, summaries: 0 });
  });

  it('carries mention counts, adds up those that end at one place and leaves out one without a place', () => {
    const counted = body();
    counted.entities[0].seen = [
      { through: 4, n: 2 },
      { through: 8, n: 5 },
    ];
    counted.entities[0].joins[0].seen = [{ through: 4, n: 1 }];
    const kept = mapGuideBody(counted, (at) => at, same);
    expect(kept.body).toEqual(counted);
    expect('seen' in kept.body.entities[1]).toBe(false);
    const one = mapGuideBody(counted, (at) => (at === 4 ? 8 : at), same);
    expect(one.body.entities[0].seen).toEqual([{ through: 8, n: 7 }]);
    const gone = mapGuideBody(counted, (at) => (at === 4 ? null : at), same);
    expect(gone.body.entities[0].seen).toEqual([{ through: 8, n: 5 }]);
    expect(gone.body.entities[0].joins[0].seen).toEqual([]);
    expect(guideAnchors({ entities: [{ ...entityAt(), seen: [{ through: { s: 9, end: true }, n: 1 }] }], ties: [] })).toContainEqual({
      s: 9,
      end: true,
    });
  });

  it('leaves out a name, a line and a summary without a place', () => {
    const { body: mapped, losses } = without(5, 8);
    expect(mapped.entities[0].names).toEqual([{ text: 'Violetta', at: 2 }]);
    expect(mapped.entities[0].lines).toEqual([{ through: 4, text: 'A daughter' }]);
    expect(mapped.entities[0].profiles).toEqual([]);
    expect(mapped.summaries).toEqual([{ through: 4, text: 'Chapter one.' }]);
    expect(losses).toEqual({ entries: 0, names: 1, lines: 2, ties: 0, summaries: 1 });
  });

  it('leaves out an entry without names, with its joins and every tie on either', () => {
    const { body: mapped, losses } = without(2, 5);
    expect(mapped.entities.map((entity) => entity.key)).toEqual(['tom']);
    expect(mapped.ties).toEqual([]);
    expect(losses).toMatchObject({ entries: 2, ties: 2 });
  });

  it('leaves out a join without its place, and the ties on its key', () => {
    const { body: mapped } = without(6);
    expect(mapped.entities[0].joins).toEqual([]);
    expect(mapped.ties.map((tie) => tie.key)).toEqual(['tom|loves|violetta']);
  });

  it('keeps a tie while one of its quotes has a place', () => {
    expect(without(3).body.ties.map((tie) => tie.key)).not.toContain('tom|loves|violetta');
    const { body: mapped } = without(7);
    expect(mapped.ties[0]).toMatchObject({ at: 3, quotes: [3], count: 3 });
    const first = mapGuideBody(body(), (at) => (at === 1 ? null : at), same).body.ties;
    expect(first.map((tie) => tie.key)).toEqual(['tom|loves|violetta']);
  });

  it('joins lines that now end at the same place, keeping the last', () => {
    const { body: mapped } = mapGuideBody(body(), (at) => (at === 4 ? 8 : at), same);
    expect(mapped.entities[0].lines).toEqual([{ through: 8, text: 'A thief after all' }]);
    expect(mapped.summaries).toEqual([{ through: 8, text: 'Chapter two.' }]);
  });

  it('has no lists a guide from before them lacks', () => {
    const old = body();
    delete old.summaries;
    delete old.entities[0].profiles;
    const { body: mapped } = mapGuideBody(old, (at) => at, same);
    expect(mapped).not.toHaveProperty('summaries');
    expect(mapped.entities[0]).not.toHaveProperty('profiles');
  });
});

describe('guideAnchors', () => {
  it('lists every place of a guide once, in reading order', async () => {
    const guide = await publicDomainGuide();
    const anchors = guideAnchors(guide);
    const keys = anchors.map(anchorKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThan(100);
    const seen = new Set<string>();
    mapGuideBody(
      guideBody(guide),
      (anchor: StoryGuideAnchor) => {
        seen.add(anchorKey(anchor));
        return anchor;
      },
      (a, b) => a === b,
    );
    for (const tie of guide.ties) seen.add(anchorKey(tie.at));
    expect(seen).toEqual(new Set(keys));
    const place = (anchor: StoryGuideAnchor) => anchor.s * 1e7 + ('end' in anchor ? 9e6 : anchor.o);
    for (let i = 1; i < anchors.length; i++) expect(place(anchors[i])).toBeGreaterThanOrEqual(place(anchors[i - 1]));
  });
});

describe('a guide without what only a non-fiction guide has', () => {
  it('maps to the same bytes, and lists the places it always listed', async () => {
    const guide = await publicDomainGuide();
    const { body: mapped } = mapGuideBody(
      guideBody(guide),
      (anchor: StoryGuideAnchor) => anchor,
      (a, b) => anchorKey(a) === anchorKey(b),
    );
    expect(JSON.stringify(mapped)).toBe(JSON.stringify(guideBody(guide)));
    expect(mapped).not.toHaveProperty('links');
    expect(mapped.entities.some((entity) => 'subkind' in entity || 'defined' in entity)).toBe(false);
    expect((mapped.summaries ?? []).some((line) => 'claim' in line)).toBe(false);

    const before = guideAnchors(guide).map(anchorKey);
    const first = guide.entities[0].names[0].at;
    const known = { ...guide, entities: [{ ...guide.entities[0], defined: [first] }, ...guide.entities.slice(1)] };
    expect(guideAnchors(known).map(anchorKey)).toEqual(before);
  });
});

describe("a non-fiction guide's own fields", () => {
  function nonFiction(): GuideBody<number> {
    const base = body();
    base.entities[0] = { ...base.entities[0], subkind: 'person', defined: [9, 10] };
    base.entities[1] = { ...base.entities[1], subkind: 'term' };
    base.summaries = [
      { through: 4, text: 'Chapter one.', claim: 'The first claim.' },
      { through: 8, text: 'Chapter two.' },
    ];
    base.links = [
      { key: 'violetta|defines|tom', a: 'violetta', type: 'defines', b: 'tom', label: 'defines', at: 11, quotes: [11, 12], count: 4 },
      {
        key: 'the-masked-girl|argues_against|tom',
        a: 'the-masked-girl',
        type: 'argues_against',
        b: 'tom',
        label: 'argues against',
        at: 1,
        quotes: [1],
        count: 1,
      },
    ];
    return base;
  }

  it('come along unchanged when every place is kept', () => {
    const before = nonFiction();
    const { body: mapped, losses } = mapGuideBody(before, (at) => at, same);
    expect(mapped).toEqual(before);
    expect(mapped.links![0]).not.toBe(before.links![0]);
    expect(losses).toEqual({ entries: 0, names: 0, lines: 0, ties: 0, summaries: 0 });
    expect(mapped.entities[1]).not.toHaveProperty('defined');
    expect(mapped.summaries![1]).not.toHaveProperty('claim');
  });

  it('move with their places', () => {
    const { body: mapped } = mapGuideBody(
      nonFiction(),
      (at) => `p${at}`,
      (a, b) => a === b,
    );
    expect(mapped.entities[0].defined).toEqual(['p9', 'p10']);
    expect(mapped.links![0]).toMatchObject({ at: 'p11', quotes: ['p11', 'p12'], count: 4 });
    expect(mapped.summaries![0]).toEqual({ through: 'p4', text: 'Chapter one.', claim: 'The first claim.' });
  });

  it('lose a definition without a place, a quote without one, and a link with no quote or no end left', () => {
    const gone = (...lost: number[]) => mapGuideBody(nonFiction(), (at) => (lost.includes(at) ? null : at), same).body;
    expect(gone(10).entities[0].defined).toEqual([9]);
    expect(gone(9, 10).entities[0]).not.toHaveProperty('defined');
    expect(gone(9, 10).entities[0].subkind).toBe('person');
    expect(gone(11).links![0]).toMatchObject({ at: 12, quotes: [12], count: 3 });
    expect(gone(6).links!.map((link) => link.key)).toEqual(['violetta|defines|tom']);
    expect(gone(1).links!.map((link) => link.key)).toEqual(['violetta|defines|tom']);
    expect(gone(11, 12, 1).links).toEqual([]);
    expect(gone(3).entities.map((entity) => entity.key)).toEqual(['violetta']);
    expect(gone(3).links).toEqual([]);
  });

  it('count no loss for a link or a definition, which no reader of the story fields sees', () => {
    const { losses } = mapGuideBody(nonFiction(), (at) => ([1, 9].includes(at) ? null : at), same);
    expect(losses.ties).toBe(1);
    expect(losses).toEqual({ entries: 1, names: 1, lines: 0, ties: 1, summaries: 0 });
  });

  it('keep the claim of the last of the lines that now end at one place', () => {
    const one = nonFiction();
    one.summaries = [
      { through: 4, text: 'Chapter one.', claim: 'The first claim.' },
      { through: 8, text: 'Chapter two.' },
    ];
    expect(mapGuideBody(one, () => 1, same).body.summaries).toEqual([{ through: 1, text: 'Chapter two.' }]);
    one.summaries.reverse();
    expect(mapGuideBody(one, () => 1, same).body.summaries).toEqual([{ through: 1, text: 'Chapter one.', claim: 'The first claim.' }]);
  });

  it('add their places to the list of a guide, each once and in reading order', () => {
    const a: StoryGuideAnchor = { s: 1, o: 0, q: 'A' };
    const defined: StoryGuideAnchor = { s: 1, o: 40, q: 'a thing is' };
    const quote: StoryGuideAnchor = { s: 0, o: 9, q: 'A opposes B' };
    const b: StoryGuideEntity = { ...entityAt(), key: 'b', name: 'B', names: [{ text: 'B', at: { s: 1, o: 20, q: 'B' } }] };
    const plain = { entities: [entityAt(), b], ties: [] };
    expect(guideAnchors(plain).map(anchorKey)).toEqual(['1:0:1', '1:20:1']);
    const rich = {
      entities: [{ ...entityAt(), defined: [defined, a] }, b],
      ties: [],
      links: [
        { key: 'a|argues_against|b', a: 'a', type: 'argues_against', b: 'b', label: 'argues against', at: quote, quotes: [quote, defined], count: 2 },
      ],
    };
    expect(guideAnchors(rich).map(anchorKey)).toEqual(['0:9:11', '1:0:1', '1:20:1', '1:40:10']);
  });
});
