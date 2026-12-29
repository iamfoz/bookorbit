import { join } from 'path';

import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import { ENGLISH_STORY_LEXICON } from '../pipeline/story-lexicon';
import { FIXTURES_DIR } from '../testing/story-guide-fixtures';
import { readGuide, readReference, readSections } from './eval-inputs';
import {
  comparableWords,
  EvalBook,
  renderScoreCard,
  scoreGuide,
  type EvalSection,
  type Measure,
  type ReferenceTie,
  type ScoreCard,
} from './guide-eval';

/**
 * The stored guide is a real build of A Study in Scarlet (pipeline x1.te2.na3.me5.re4.ti4.li1.pr4.su2.as2),
 * whose defects a reader listed by hand against the book. The harness has to find the ones text alone can show.
 */
let sections: EvalSection[];
let guide: StoryGuidePayloadV1;
let reference: ReferenceTie[];
let card: ScoreCard;

function measure(from: ScoreCard, id: string): Measure {
  const found = from.measures.find((entry) => entry.id === id);
  if (!found) throw new Error(`no measure ${id}`);
  return found;
}

function copy(): StoryGuidePayloadV1 {
  return structuredClone(guide);
}

function score(changed: StoryGuidePayloadV1): ScoreCard {
  return scoreGuide({ guide: changed, sections, reference });
}

beforeAll(async () => {
  sections = await readSections(join(FIXTURES_DIR, 'expected', 'a-study-in-scarlet.epub.json.gz'));
  guide = readGuide(join(__dirname, 'fixtures', 'a-study-in-scarlet.guide.json.gz'));
  reference = readReference(join(FIXTURES_DIR, 'public-domain', 'a-study-in-scarlet.hand.json'));
  card = score(guide);
});

describe('cast', () => {
  it('counts the cast by kind', () => {
    expect(measure(card, 'cast.entities').value).toBe(268);
    expect(measure(card, 'cast.kind.character').value).toBe(71);
    expect(measure(card, 'cast.kind.place').value).toBe(108);
  });

  it('finds Brigham Young under three entries and the other split people', () => {
    const duplicates = measure(card, 'cast.duplicates.character');
    const cluster = (key: string) => duplicates.items.find((item) => item.split(':')[0].split(' + ').includes(key)) ?? '';
    for (const key of ['brigham-young', 'young', 'prophet']) expect(cluster('brigham-young').split(':')[0].split(' + ')).toContain(key);
    expect(cluster('jefferson')).toContain('jefferson-hope');
    expect(cluster('kemball')).toContain('heber-c-kemball');
    expect(cluster('dennis')).toContain('tom-dennis');
    expect(cluster('elder-stangerson')).toContain('joseph-stangerson');
    expect(duplicates.value).toBe(6);
  });

  it('keeps people who only share a surname apart', () => {
    const items = measure(card, 'cast.duplicates.character').items.join('\n');
    for (const key of ['john-ferrier', 'lucy-ferrier', 'madame-charpentier', 'arthur-charpentier', 'sherlock-holmes'])
      expect(items).not.toContain(key);
  });

  it('finds duplicate places and groups', () => {
    const items = measure(card, 'cast.duplicates.other').items.join('\n');
    expect(items).toContain('baker-street + 221b-baker-street');
    expect(items).toContain('sacred-council-of-four + council-of-four + council');
    expect(items).toContain('vehmgericht + german-vehmgericht');
  });

  it('finds Watson listed twice until his late join', () => {
    expect(measure(card, 'cast.doubled-until-join').items).toContain('watson and dr-watson (character): both listed from s4 until the join at s9');
    expect(measure(card, 'cast.doubled-until-join').items.join('\n')).not.toContain('mr-lestrade');
  });

  it('suspects the father and son fused in Drebber and in Stangerson, and no one else', () => {
    const fused = measure(card, 'cast.parent-child-fusion');
    expect(fused.items.map((item) => item.split(':')[0])).toEqual(['enoch-j-drebber', 'joseph-stangerson']);
    expect(fused.items[0]).toContain('Drebber has a son');
  });

  it('suspects a fusion by the names an entry never puts together, whether or not the lexicon knows them as titles', () => {
    const rename = (to: Record<string, string | null>) => {
      const changed = copy();
      const drebber = changed.entities.find((entity) => entity.key === 'enoch-j-drebber');
      if (!drebber) throw new Error('no Drebber');
      for (const holder of [drebber, ...drebber.joins]) {
        holder.names = holder.names.filter((name) => to[name.text] !== null).map((name) => ({ ...name, text: to[name.text] ?? name.text }));
      }
      return measure(score(changed), 'cast.parent-child-fusion').items.map((item) => item.split(':')[0]);
    };
    expect(ENGLISH_STORY_LEXICON.honorifics.has('sir') && ENGLISH_STORY_LEXICON.honorifics.has('uncle')).toBe(true);
    expect(rename({ 'Elder Drebber': 'Sir Drebber', 'Brother Drebber': 'Uncle Drebber' })).toContain('enoch-j-drebber');
    expect(rename({ 'Elder Drebber': null, 'Brother Drebber': null })).toEqual(['joseph-stangerson']);
  });

  it('suspects every passing allusion the audit named, and none of the leads', () => {
    const noise = measure(card, 'cast.noise.character');
    const keys = new Set(noise.items.map((item) => item.split(' ')[0]));
    const allusions =
      'von-bischoff mason muller lefevre samson thomas-carlyle euclid edgar-allen-poe-dupin poe gaboriau lecoq van-jansen norman-neruda chopin darwin ' +
      'charles philippe-de-croy william-whyte henri-murger marchioness-de-brinvilliers malthus her-majesty god jove joseph-smith angel-merona ' +
      'heber-c-kemball dolsky leturier';
    for (const key of allusions.split(' ')) expect(keys, key).toContain(key);
    const leads =
      'sherlock-holmes dr-watson lestrade tobias-gregson stamford enoch-j-drebber joseph-stangerson john-rance madame-charpentier wiggins ' +
      'jefferson-hope john-ferrier lucy-ferrier brigham-young alice cowper';
    for (const key of leads.split(' ')) expect(keys, key).not.toContain(key);
    expect(noise.of).toBe(71);
  });

  it('reports the fold of passing mentions only for a guide with mention counts, with the reference entities in it', () => {
    expect(card.measures.some((entry) => entry.id.startsWith('cast.minor'))).toBe(false);
    const counted = copy();
    const last = counted.sections[counted.sections.length - 1].s;
    const first = counted.sections[0].s;
    for (const entity of counted.entities) entity.seen = [{ through: { s: last, end: true }, n: 9 }];
    const fold = (key: string) => {
      counted.entities.find((entity) => entity.key === key)!.seen = [{ through: { s: first, end: true }, n: 1 }];
    };
    fold('euclid');
    fold('stamford');
    counted.ties = counted.ties.filter((tie) => tie.a !== 'stamford' && tie.b !== 'stamford');
    const scored = score(counted);
    expect(measure(scored, 'cast.minor').value).toBe(2);
    expect(measure(scored, 'cast.minor.character').items).toEqual(expect.arrayContaining(['euclid', 'stamford']));
    expect(measure(scored, 'cast.noise.character.shown').items).not.toContain('euclid');
    expect(measure(scored, 'cast.noise.character.shown').items).toContain('chopin');
    expect(measure(scored, 'cast.minor.reference').items).toEqual(['"Stamford": stamford']);
    const uncounted = structuredClone(counted);
    for (const entity of uncounted.entities) delete entity.seen;
    const anchors = measure(score(uncounted), 'structure.anchors-lost');
    expect(measure(scored, 'structure.anchors-lost')).toMatchObject({ value: anchors.value, of: anchors.of! + counted.entities.length });
  });
});

/**
 * The entries with joins of a later build (pipeline x1.te2.na4.me6.re5.ti5.li2.pr5.su3.as3), lines and
 * profiles left out: its review joined places and groups that only appear together, 44 of 52 wrongly by a reader's count.
 */
describe('joins', () => {
  let joined: StoryGuidePayloadV1;
  let joinCard: ScoreCard;
  const rename = (owner: string, key: string, to: string) => {
    const changed = structuredClone(joined);
    const join = changed.entities.find((entity) => entity.key === owner)?.joins.find((entry) => entry.key === key);
    if (!join) throw new Error(`no join ${key}`);
    join.name = to;
    join.names = [{ ...join.names[0], text: to }];
    return changed;
  };
  const scored = (changed: StoryGuidePayloadV1) => scoreGuide({ guide: changed, sections });

  beforeAll(() => {
    joined = readGuide(join(__dirname, 'fixtures', 'a-study-in-scarlet.joins.json.gz'));
    joinCard = scored(joined);
  });

  it('counts the joins by kind and lists every pair', () => {
    expect(measure(joinCard, 'joins.count').value).toBe(63);
    expect(measure(joinCard, 'joins.kind.place').value).toBe(42);
    expect(measure(joinCard, 'joins.kind.character').value).toBe(11);
    expect(measure(joinCard, 'joins.kind.group').value).toBe(10);
    const places = measure(joinCard, 'joins.kind.place').items;
    expect(places).toContain(
      'afghanistan: netley (s4), peshawar (s4), england (s4), portsmouth (s4), holborn (s4), frankfort (s4), bradford (s4), montpellier (s4), new-orleans (s4)',
    );
    expect(places).toContain('liverpool: american-exchange (s6), new-york (s6)');
    expect(measure(joinCard, 'joins.kind.group').items).toContain('saints: chosen-people (s15), gentiles (s15)');
    expect(measure(card, 'joins.count').value).toBe(11);
    expect(measure(card, 'joins.kind.character').items).toContain('dr-watson: watson (s9), doctor-watson (s9)');
  });

  it('suspects the joined places and groups that share no name word, and no joined person', () => {
    const unshared = measure(joinCard, 'joins.no-shared-name-word');
    expect([unshared.value, unshared.of]).toEqual([50, 63]);
    expect(unshared.items).toContain(
      'afghanistan (place): netley, peshawar, england, portsmouth, holborn, frankfort, bradford, montpellier, new-orleans',
    );
    expect(unshared.items).toContain(
      'salt-lake-city (place): utah, land-of-the-saints, chosen-valley, nevada-mountains, nevada, st-petersburg, copenhagen',
    );
    expect(unshared.items).toContain('saints (group): chosen-people, gentiles');
    expect(unshared.items).toContain('new-yorkers (group): londoners');
    expect(unshared.items).toContain('waterloo-bridge (place): station');
    const text = unshared.items.join('\n');
    expect(text).not.toContain('(character)');
    expect(text).not.toContain('city-of-the-elect');
    expect(text).not.toContain('eagle-ravine');
  });

  it('flags two newspapers joined in the stored guide, and misses the third, which shares a word', () => {
    expect(measure(card, 'joins.no-shared-name-word').items).toEqual(['the-daily-telegraph (group): the-standard']);
  });

  it('does not take a generic word for a shared name, where the language has a list of them', () => {
    const items = (from: ScoreCard) => measure(from, 'joins.no-shared-name-word').items.join('\n');
    expect(items(scored(rename('duncan-street', 'houndsditch', 'Houndsditch Street')))).toContain('duncan-street (place): houndsditch');
    expect(items(scored(rename('duncan-street', 'houndsditch', 'Duncan Row')))).not.toContain('duncan-street');
    expect(items(scored(rename('waterloo-bridge', 'station', 'Bridge')))).not.toContain('waterloo-bridge');
    const other = scored({ ...rename('duncan-street', 'houndsditch', 'Houndsditch Street'), language: 'hu' });
    expect(items(other)).not.toContain('duncan-street');
  });

  it('lists the entries that took four or more others, the largest first', () => {
    expect(measure(joinCard, 'joins.absorbing-many').items).toEqual([
      'afghanistan (place): 9 joined entries, 9 with no name word in common',
      'salt-lake-city (place): 8 joined entries, 7 with no name word in common',
      'london (place): 7 joined entries, 7 with no name word in common',
      'sierra-blanco (place): 7 joined entries, 7 with no name word in common',
      'church (group): 4 joined entries, 4 with no name word in common',
    ]);
    expect(measure(card, 'joins.absorbing-many').value).toBe(0);
  });

  it('finds the joined pairs the text names apart', () => {
    const apart = measure(joinCard, 'joins.named-apart');
    expect(apart.value).toBe(19);
    expect(apart.items).toContain('salt-lake-city and st-petersburg (place), two items at s16: "Salt Lake City to St. Petersburg"');
    expect(apart.items).toContain('cleveland and ohio (place), one after the other at s6: "Cleveland, Ohio"');
    expect(apart.items).toContain('duncan-street and houndsditch (place), one after the other at s8: "Duncan Street, Houndsditch"');
    expect(apart.items).toContain('montpellier and new-orleans (place), one sentence at s4: "Montpellier, and Samson of New Orleans"');
    expect(apart.items).toContain('new-yorkers and londoners (group), one sentence at s16: "New Yorkers would puzzle the Londoners"');
    expect(apart.items.join('\n')).not.toContain('(character)');
    expect(measure(card, 'joins.named-apart').value).toBe(0);
  });

  it('needs the language patterns to call two names items of a list', () => {
    const other = measure(scored({ ...joined, language: 'hu' }), 'joins.named-apart').items;
    expect(other).toContain('salt-lake-city and st-petersburg (place), one sentence at s16: "Salt Lake City to St. Petersburg"');
    expect(other).toContain('cleveland and ohio (place), one after the other at s6: "Cleveland, Ohio"');
  });

  it('finds a joined name that belongs to another kind', () => {
    expect(measure(joinCard, 'joins.other-kind-name').value).toBe(0);
    expect(measure(card, 'joins.other-kind-name').items).toEqual([
      'stangerson in joseph-stangerson (character): "Secretary" is also the idea secretary',
    ]);
    expect(measure(scored(rename('liverpool', 'new-york', 'Dr. Watson')), 'joins.other-kind-name').items).toEqual([
      'new-york in liverpool (place): "Dr. Watson" is also the character dr-watson',
    ]);
    expect(measure(scored(rename('liverpool', 'new-york', 'Mr. Bender')), 'joins.other-kind-name').items).toEqual([
      'new-york in liverpool (place): "Mr. Bender" is a person\'s name by its title',
    ]);
  });
});

describe('ties', () => {
  it('finds the Murray tie turned round by its own possessive', () => {
    const against = measure(card, 'ties.direction-against-possessive').items;
    expect(against.some((item) => item.startsWith('watson works_for murray') && item.includes("someone's orderly"))).toBe(true);
    expect(against.some((item) => item.startsWith('john-ferrier sibling_of lucy-ferrier'))).toBe(true);
    expect(against.some((item) => item.startsWith('lucy-ferrier owns john-ferrier'))).toBe(true);
    expect(against).toHaveLength(3);
  });

  it('leaves a tie alone when the possessive agrees with it', () => {
    const changed = copy();
    const tie = changed.ties.find((entry) => entry.key === 'watson|works_for|murray');
    if (!tie) throw new Error('no Murray tie');
    [tie.a, tie.b] = [tie.b, tie.a];
    expect(measure(score(changed), 'ties.direction-against-possessive').items.join('\n')).not.toContain('murray');
  });

  it('finds a place as the employer: Holmes works for London', () => {
    const items = measure(card, 'ties.place-or-thing-as-employer-or-relative').items;
    expect(items.some((item) => item.startsWith('sherlock-holmes works_for london'))).toBe(true);
    expect(items.some((item) => item.startsWith('john-rance works_for holland-grove'))).toBe(true);
    expect(items).toHaveLength(2);
  });

  it('finds people owned and a pair given clashing ties', () => {
    expect(measure(card, 'ties.owns-a-person').items.map((item) => item.split(' (')[0])).toEqual([
      'john-ferrier owns lucy-ferrier',
      'lucy-ferrier owns john-ferrier',
    ]);
    expect(measure(card, 'ties.clashing-pair').items).toEqual(['john-ferrier & lucy-ferrier: family ties parent_of and sibling_of; owns both ways']);
  });

  it('lists the ties that lean on a barely named character', () => {
    const items = measure(card, 'ties.with-noise-end').items.join('\n');
    expect(items).toContain('brigham-young works_for god');
    expect(items).toContain('henri-murger owns vie-de-boheme');
  });

  it('says where the ends of a tie are named around its quote', () => {
    expect(measure(card, 'ties.ends-apart').items.map((item) => item.split(' (')[0])).toContain('young member_of sacred-council-of-four');
    expect(measure(card, 'ties.end-by-pronoun').items.map((item) => item.split(' (')[0])).toContain('sherlock-holmes works_for london');
    const near = [
      ...measure(card, 'ties.ends-apart').items,
      ...measure(card, 'ties.end-by-pronoun').items,
      ...measure(card, 'ties.ends-in-next-paragraph').items,
    ];
    expect(near.join('\n')).not.toContain('tobias-gregson member_of scotland-yarders');
  });
});

describe('reference', () => {
  it('measures recall of the hand reference and precision over its stretch', () => {
    const found = measure(card, 'reference.entities.found');
    expect([found.value, found.of]).toEqual([30, 34]);
    expect(found.items.join('\n')).toContain('46, Audley Court, Kennington Park Gate');
    const exact = measure(card, 'reference.ties.exact');
    expect([exact.value, exact.of]).toEqual([10, 34]);
    expect(exact.items).toContain('missing Dr. Watson friend_of Sherlock Holmes');
    expect(exact.items).toContain('missing Lucy Ferrier member_of Mormons');
    const other = measure(card, 'reference.ties.other-type-or-direction').items;
    expect(other).toContain('Murray works_for Dr. Watson: the guide has dr-watson|works_for|murray');
    expect(other).toContain('Madame Charpentier parent_of Arthur Charpentier: the guide has arthur-charpentier|sibling_of|madame-charpentier');
    const precision = measure(card, 'reference.ties.precision');
    expect([precision.value, precision.of]).toEqual([9, 32]);
    expect(precision.items).toContain('not in the reference: sherlock-holmes|works_for|london');
  });

  it('leaves the reference measures out when there is none', () => {
    expect(scoreGuide({ guide, sections }).measures.some((entry) => entry.id.startsWith('reference.'))).toBe(false);
  });
});

describe('spoilers and grounding', () => {
  it('finds in the stored guide only a first name its chapter does not give: the reader found no spoiler', () => {
    const spoilers = measure(card, 'spoilers.statements').items;
    expect(spoilers).toHaveLength(1);
    expect(spoilers[0]).toContain('summary at s4');
    expect(spoilers[0]).toContain('"John" first at s6');
  });

  it('finds a line shown before the book names who it names', () => {
    const changed = copy();
    const lestrade = changed.entities.find((entity) => entity.key === 'lestrade');
    lestrade?.lines.push({ through: { s: 6, end: true }, text: 'Detective who will arrest Jefferson Hope' });
    const spoilers = measure(score(changed), 'spoilers.statements');
    expect(spoilers.value).toBe(2);
    expect(spoilers.items.some((item) => item.startsWith('line at s6 of lestrade') && item.includes('"Jefferson Hope" first at s10'))).toBe(true);
  });

  it('finds a summary and a profile that give away a later name', () => {
    const changed = copy();
    changed.summaries?.splice(0, 1, { through: { s: 4, end: true }, text: 'Watson meets Holmes, who will one day catch a man from Salt Lake City.' });
    changed.entities
      .find((entity) => entity.key === 'stamford')
      ?.profiles?.push({ through: { s: 4, end: true }, text: 'He knows nothing of Lucy Ferrier.' });
    const spoilers = measure(score(changed), 'spoilers.statements').items;
    expect(spoilers.some((item) => item.startsWith('summary at s4') && item.includes('"Salt Lake City" first at s12'))).toBe(true);
    expect(spoilers.some((item) => item.startsWith('profile at s4 of stamford') && item.includes('"Lucy Ferrier" first at s11'))).toBe(true);
  });

  it('does not call the same name a spoiler once the book has it', () => {
    const changed = copy();
    changed.entities
      .find((entity) => entity.key === 'lestrade')
      ?.lines.push({ through: { s: 10, end: true }, text: 'Detective who arrests Jefferson Hope' });
    expect(measure(score(changed), 'spoilers.statements').items.join('\n')).not.toContain('lestrade');
  });

  it('finds a name the book never has: the stored guide writes "Canyon" for the book\'s "Cañon"', () => {
    const profiles = measure(card, 'grounding.profile');
    expect(profiles.of).toBeGreaterThan(100);
    expect(profiles.items).toHaveLength(1);
    expect(profiles.items[0]).toContain('Canyon never in the book');
  });

  it('finds an invented name and invented quoted words', () => {
    const changed = copy();
    const holmes = changed.entities.find((entity) => entity.key === 'sherlock-holmes');
    holmes?.lines.push(
      { through: { s: 17, end: true }, text: 'Detective and old enemy of Moriarty' },
      { through: { s: 17, end: true }, text: 'Known for saying “elementary, my dear fellow”' },
    );
    const lines = measure(score(changed), 'grounding.line').items.join('\n');
    expect(lines).toContain('Moriarty never in the book');
    expect(lines).toContain('"elementary, my dear fellow" never in the book');
  });
});

describe('structure', () => {
  it('finds the stored guide sound', () => {
    for (const id of [
      'structure.anchors-lost',
      'structure.anchors-moved',
      'structure.dangling-tie-ends',
      'structure.duplicate-keys',
      'structure.empty-texts',
      'structure.summary-per-section',
    ]) {
      expect(measure(card, id).value, id).toBe(0);
    }
    expect(measure(card, 'structure.anchors-lost').of).toBeGreaterThan(462);
  });

  it('finds the profile gaps the audit named', () => {
    const behind = measure(card, 'structure.profiles-behind').items;
    expect(behind.some((item) => item.startsWith('enoch-j-drebber: lines change until s17, last profile at s13'))).toBe(true);
    expect(behind).toContain('dr-watson: lines change until s9, last profile at s8');
    expect(behind).toContain('tobias-gregson: first line at s6, first profile at s9');
    expect(behind.some((item) => item.startsWith('sherlock-holmes'))).toBe(false);
    expect(measure(card, 'structure.characters-without-profile').items.map((item) => item.split(':')[0])).toEqual([
      'darwin',
      'charles',
      'philippe-de-croy',
      'william-whyte',
      'dennis',
      'henri-murger',
      'heber-c-kemball',
      'jefferson',
    ]);
  });

  it('finds a broken guide broken', () => {
    const changed = copy();
    const murray = changed.entities.find((entity) => entity.key === 'murray');
    if (!murray || !('o' in murray.names[0].at)) throw new Error('no Murray');
    murray.names[0].at.o += 7;
    const stamford = changed.entities.find((entity) => entity.key === 'stamford');
    if (stamford) stamford.names[0].at = { s: 4, o: 10, q: 'words the chapter does not hold' };
    changed.ties[0].b = 'no-such-entry';
    changed.summaries?.splice(2, 1);
    changed.entities.push({ ...structuredClone(murray), lines: [{ through: { s: 4, end: true }, text: ' ' }] });
    const broken = score(changed);
    expect(measure(broken, 'structure.anchors-moved').items).toHaveLength(2);
    expect(measure(broken, 'structure.anchors-lost').items).toEqual(['name "Stamford" of stamford at s4 "words the chapter does not hold"']);
    expect(measure(broken, 'structure.dangling-tie-ends').items).toEqual(['watson|member_of|university-of-london: no entry "no-such-entry"']);
    expect(measure(broken, 'structure.summary-per-section').items).toEqual(['s6 "CHAPTER III. THE LAURISTON GARDENS MYST…" has no summary']);
    expect(measure(broken, 'structure.duplicate-keys').items).toEqual(['murray x2']);
    expect(measure(broken, 'structure.empty-texts').items).toEqual(['line of murray at s4']);
  });
});

describe('the pieces', () => {
  it('drops leading titles from a name but keeps a name that is one', () => {
    expect(comparableWords('Dr. Watson', ENGLISH_STORY_LEXICON)).toEqual(['watson']);
    expect(comparableWords('Young', ENGLISH_STORY_LEXICON)).toEqual(['young']);
    expect(comparableWords('221B, Baker Street', ENGLISH_STORY_LEXICON)).toEqual(['221b', 'baker', 'street']);
  });

  it('finds a name across a line break and with either apostrophe, as a whole word', () => {
    const book = new EvalBook([
      { index: 3, text: 'He hoped. The University of\nLondon was far.' },
      { index: 5, text: 'Charpentier’s house. Mr. Hope came.' },
    ]);
    expect(book.first('University of London')).toBe(14);
    expect(book.first("Charpentier's house")).toBe(book.start(5));
    expect(book.first('Hope')).toBe(book.start(5) + 25);
    expect(book.first('Lond')).toBeNull();
    expect(book.firstLoose('Charpentier')).toBe(book.start(5));
    expect(book.where(book.start(5) + 2)).toBe('s5');
  });

  it('skips the checks a language has no patterns for, and says so', () => {
    const other = score({ ...copy(), language: 'hu' });
    expect(other.title).toContain('no evaluation patterns for "hu"');
    expect(measure(other, 'ties.direction-against-possessive').value).toBe(0);
    expect(measure(other, 'cast.parent-child-fusion').value).toBe(0);
  });

  it('prints one line per measure and at most the asked number of items', () => {
    const text = renderScoreCard(card, 2);
    expect(text).toMatch(/^cast\.duplicates\.character\s+6\s+Suspected duplicate character entries/mu);
    expect(text).toMatch(/^reference\.entities\.found\s+30\/34 \(88%\)/mu);
    expect(text).toContain(
      'cast.noise.character: 50 of 71\n  - murray (1 mentions): named once\n  - von-bischoff (1 mentions): named once, only inside quotations\n  (+48 more)',
    );
  });
});

describe('a story guide beside the non-fiction measures', () => {
  it('is scored the same whatever non-fiction input comes with it', async () => {
    const withBlocks = await readSections(join(FIXTURES_DIR, 'a-study-in-scarlet.epub'));
    expect(withBlocks[1].blocks?.length).toBeGreaterThan(1);
    const plain = withBlocks.map(({ index, text }) => ({ index, text }));
    const nonFiction = { entities: [{ name: 'Sherlock Holmes', subkind: 'person' }], citedOnly: ['Murray'], links: [], definitions: [] };
    const before = renderScoreCard(scoreGuide({ guide, sections: plain, reference }), Number.POSITIVE_INFINITY);
    const after = renderScoreCard(scoreGuide({ guide, sections: withBlocks, reference, nonFiction }), Number.POSITIVE_INFINITY);
    expect(after).toBe(before);
  });

  it('has no measure of a non-fiction guide', () => {
    const ids = card.measures.map((entry) => entry.id);
    expect(ids.filter((id) => /^(?:links|definitions|summaries|terms)\.|subkind|cited-only|nonfiction/u.test(id))).toEqual([]);
    expect(ids).toContain('cast.parent-child-fusion');
    expect(ids).toContain('structure.characters-without-profile');
    expect(card.title).toMatch(/^Story guide score card: pipeline x1\./u);
  });

  it('scored as non-fiction, loses the story-only measures and gains the others', () => {
    const marked = score({ ...copy(), variant: 'nonfiction' });
    const ids = marked.measures.map((entry) => entry.id);
    for (const id of [
      'cast.parent-child-fusion',
      'cast.noise.character',
      'ties.owns-a-person',
      'ties.end-by-pronoun',
      'structure.characters-without-profile',
    ])
      expect(ids).not.toContain(id);
    expect(measure(marked, 'cast.entities').value).toBe(268);
    expect(measure(marked, 'ties.off-nonfiction-list').value).toBeGreaterThan(0);
    expect(measure(marked, 'cast.subkinds').value).toBe(0);
    expect(measure(marked, 'summaries.without-claim').value).toBe(measure(marked, 'summaries.without-claim').of);
  });
});
