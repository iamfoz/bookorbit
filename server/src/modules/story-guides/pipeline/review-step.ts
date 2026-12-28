import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AiUnitSkipped, type AiStep, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { aiErrorCode } from '../../ai-jobs/ai-jobs.ports';
import { askForJson } from './json-reply';
import { entityKind } from './merge-step';
import {
  callingWords,
  generationOf,
  isNumberOnly,
  mostCommon,
  nameKey,
  namePattern,
  nameSearchText,
  namesConflict,
  ownWords,
  splitWords,
  thingKey,
} from './name-text';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from './story-lexicon';
import { sharingSystem } from './stable-prefix';
import { mergeResult, passageOrder, textResult } from './step-context';
import type { StoryGuideSubject } from './story-guide-subject';
import type {
  PassageSpan,
  StoryCastEntity,
  StoryJoin,
  StoryMergedEntity,
  StoryMergeResult,
  StoryReviewBlockReason,
  StoryReviewGroup,
  StoryReviewResult,
} from './story-guide.types';
import type { TextStepResult } from './text-step';

export const REVIEW_SYSTEM =
  'Below is the cast of one novel, found chapter by chapter, so the same person or thing can appear as several entries. Each line is: ' +
  'id | name | other names | kind | chapters it appears in | what it is where it first appears.\n' +
  'Group the entries that are the same person or thing. Join two entries only when their names or descriptions show it: a first name and ' +
  'a full name, a title and a surname, a nickname the descriptions tie to someone. A title and surname ("Lady Kaltar") can be the person a ' +
  'later chapter names with a title and first name ("Lady Porthia") when the descriptions agree, for example the same husband, house or ' +
  'role. A title and surname can also be the father, mother or spouse of someone with that surname; never join a parent with a son or ' +
  'daughter. A common noun, honorific or bare title used as a name ("House", "Fair", "Gift", "Ladyship", "Guildmaster", "the Watch") can ' +
  'mean different things in different chapters: never join it with a named entry, and never join two different groups or offices that ' +
  'share a word. Relatives are different people. A family and its members are different entries. A person is never the same entry as a ' +
  'house, family, group, office, title or idea, even when the person leads it or is called by it. Two people who share a first name or a ' +
  'surname are different people (a father and son, a grandfather and grandson, two cousins) unless the descriptions say they are one. Do ' +
  'not use what you know about the book from elsewhere; use only these lines.\n' +
  'For each group give its ids and "from": the chapter in which the book first shows they are the same, never earlier than the chapter ' +
  'where the later entry first appears. When the book reveals that someone was known by another name or was someone else all along, ' +
  '"from" is the chapter of the reveal.\n' +
  'A line that ends with "narrator" names someone the book shows telling a passage as "I". One narrator can appear as several entries ' +
  '(a full name, a nickname, a pet name): join the marked lines whose names or descriptions fit one person, and keep apart narrators who ' +
  'are different people. The mark alone never joins two lines.\n' +
  'List only matches. Each group must contain at least two different ids from the list. Use each id at most once in the entire answer. ' +
  'Most entries have no match. Leave them out. If nothing matches, return {"groups": []}. Close the JSON after the last group and stop.\n' +
  'Answer with JSON only, in this shape: {"groups": [{"ids": [1, 2], "from": 3}]}';

/**
 * The answer's shape as a schema, so a provider that enforces one always answers valid JSON and the
 * client asks again when a reply does not fit.
 */
export const REVIEW_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ids: { type: 'array', items: { type: 'integer' } }, from: { type: 'integer' } },
        required: ['ids', 'from'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups'],
  additionalProperties: false,
};

export const REVIEW_MAX_OUTPUT_TOKENS = 16000;
/** The Careful model's context when the model list does not say; the step cannot see the list. */
export const REVIEW_CONTEXT_TOKENS = 100_000;
/** A cautious estimate, so a batch never overflows the context. */
const CHARS_PER_TOKEN = 3;
/** A reveal's quote, like any anchor's, is at most this many words. */
export const QUOTE_WORDS = 12;

/** One line of the cast list: id | name | other names | kind | chapters | what it is where it first appears, then "narrator" for who tells passages as "I". */
export function reviewLine(entity: StoryMergedEntity, chapterOf: ReadonlyMap<string, number>): string {
  const others = entity.names.filter((name) => name.key !== nameKey(entity.name)).map((name) => name.text);
  const chapters = [...new Set(entity.passages.map((passage) => chapterOf.get(passage)!))].sort((a, b) => a - b);
  const fields = [entity.id, entity.name, others.slice(0, 6).join(', '), entityKind(entity), chapters.join(','), entity.what[0]?.text ?? ''];
  return (entity.narrated ? [...fields, 'narrator'] : fields).join(' | ');
}

/**
 * The cast in batches that each fit the context, or one batch when the whole cast does. Entities
 * that share a name word go in one batch where they can; an entity with two such words can land in
 * two batches, and a word shared by more than a batch holds is cut with an overlap, so a join across
 * batches is still seen together somewhere.
 */
export function reviewBatches(
  entities: readonly StoryMergedEntity[],
  lines: readonly string[],
  budgetChars: number,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): number[][] {
  const size = (id: number) => lines[id].length + 1;
  if (entities.reduce((sum, entity) => sum + size(entity.id), 0) <= budgetChars) return [entities.map((entity) => entity.id)];

  const buckets = new Map<string, number[]>();
  for (const entity of entities) {
    for (const word of new Set(entity.names.flatMap((name) => ownWords(name.text, lexicon)).filter((word) => word.length >= 3))) {
      const bucket = buckets.get(word);
      if (bucket) bucket.push(entity.id);
      else buckets.set(word, [entity.id]);
    }
  }
  const sharedBuckets = [...buckets.values()].filter((ids) => ids.length >= 2).sort((a, b) => b.length - a.length || a[0] - b[0]);
  const batches: number[][] = [];
  let current = new Set<number>();
  let used = 0;
  const flush = () => {
    if (current.size > 0) batches.push([...current].sort((a, b) => a - b));
    current = new Set();
    used = 0;
  };
  const place = (ids: readonly number[]) => {
    const fresh = ids.filter((id) => !current.has(id));
    const needed = fresh.reduce((sum, id) => sum + size(id), 0);
    if (used + needed > budgetChars) flush();
    for (const id of ids) {
      if (current.has(id)) continue;
      current.add(id);
      used += size(id);
    }
  };
  const placed = new Set<number>();
  for (const ids of sharedBuckets) {
    for (const chunk of overlappingChunks(ids, size, budgetChars)) {
      place(chunk);
      chunk.forEach((id) => placed.add(id));
    }
  }
  for (const entity of entities) if (!placed.has(entity.id)) place([entity.id]);
  flush();
  return batches;
}

/** A word's entities in pieces of at most half a batch, each repeating the last quarter of the one before. */
function overlappingChunks(ids: readonly number[], size: (id: number) => number, budgetChars: number): number[][] {
  const total = ids.reduce((sum, id) => sum + size(id), 0);
  if (total <= budgetChars / 2) return [[...ids]];
  const chunks: number[][] = [];
  let start = 0;
  while (start < ids.length) {
    let end = start;
    let used = 0;
    while (end < ids.length && (end === start || used + size(ids[end]) <= budgetChars / 2)) used += size(ids[end++]);
    chunks.push(ids.slice(start, end));
    if (end >= ids.length) break;
    start = Math.max(start + 1, end - Math.max(1, Math.floor((end - start) / 4)));
  }
  return chunks;
}

/** The requests that review the cast, one per batch. */
export function reviewRequests(
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  contextTokens = REVIEW_CONTEXT_TOKENS,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest[] {
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const lines = merge.entities.map((entity) => reviewLine(entity, chapterOf));
  const budget = (contextTokens - REVIEW_MAX_OUTPUT_TOKENS) * CHARS_PER_TOKEN - REVIEW_SYSTEM.length;
  return reviewBatches(merge.entities, lines, budget, lexicon).map((ids) => ({
    system: REVIEW_SYSTEM,
    user: ids.map((id) => lines[id]).join('\n'),
    schema: REVIEW_SCHEMA,
    maxOutputTokens: REVIEW_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  }));
}

/** The answer's groups, or null when it has no list of them. An empty list is an answer. */
export function readReviewAnswer(answer: Record<string, unknown>): unknown[] | null {
  return Array.isArray(answer.groups) ? answer.groups : null;
}

/** The answered groups with ids that exist, at least two each, dated no earlier than the later member's first chapter. */
export function reviewGroups(answered: readonly unknown[], merge: StoryMergeResult, text: Pick<TextStepResult, 'passages'>): StoryReviewGroup[] {
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const firstChapter = (id: number) => chapterOf.get(merge.entities[id].first)!;
  return answered.flatMap((item): StoryReviewGroup[] => {
    if (item === null || typeof item !== 'object') return [];
    const group = item as Record<string, unknown>;
    const raw = Array.isArray(group.ids) ? group.ids : [];
    const ids = [...new Set(raw.filter((id): id is number => Number.isInteger(id) && id >= 0 && id < merge.entities.length))];
    if (ids.length < 2) return [];
    const earliest = Math.max(...ids.map(firstChapter));
    const modelFrom = chapterNumber(group.from);
    return [{ ids, from: Math.max(modelFrom || earliest, earliest), modelFrom }];
  });
}

function chapterNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

interface Link {
  members: number[];
  at: PassageSpan;
  chapter: number;
  reveal: boolean;
}

/** Particles inside a family name that two different families share. */
const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'de',
  'del',
  'la',
  'le',
  'du',
  'von',
  'van',
  'der',
  'den',
  'di',
  'da',
  'bin',
  'ibn',
  'mac',
  'the',
  'and',
  'of',
]);

/** Two names' own words share a word, or a first name and its short form ("Pat", "Patrick"). */
function shareName(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const real = (word: string) => word.length >= 3 && !NAME_PARTICLES.has(word);
  for (const word of a) {
    if (!real(word)) continue;
    if (b.has(word)) return true;
    for (const other of b) if (real(other) && (word.startsWith(other) || other.startsWith(word))) return true;
  }
  return false;
}

/**
 * Applies the review's groups. A group is only what the review listed together, which can be what merely
 * appears together: code reads it as the sets of two or more entries of one kind that their names link,
 * and leaves the rest alone. People are linked by a shared name word. Places, groups and things are linked
 * only by the same name, compared without articles, case, spelling marks and number, or by a name the
 * chapters gave one of them that is the other's: a part of its own name ("Yard" for "Scotland Yard") only
 * when no other entry holds it and both are in one chapter. A part and its whole ("Nevada
 * Mountains", "Nevada") and two names for one thing that share no whole name stay apart. Text that says
 * in words that two are one links either. An entry the review used in several groups joins by the first
 * that links it.
 *
 * Code keeps out of a group: names made only of titles, honorifics,
 * role words or numbers; a one-word surname two or more people carry; members of another kind than
 * most; and a full name that conflicts with every kept one, with the bare names of who left. A name
 * that marks a generation ("Elder Stangerson") only joins names with the same mark when someone else
 * carries the surname.
 *
 * A group that is not a reveal needs more evidence of one person. Two full names with the same first
 * name and different family names are two people, and so are two characters who share only a name
 * several people carry ("Mr. Bennet" and "Jane Bennet") when the chapters list them as separate
 * entries together. A character who shares no name with another kept one stays apart unless the text
 * says in words that they are one ("known as", "née") with both names within a quote's length.
 *
 * The review sees no text, so code dates each join. A group whose members all appeared before the
 * chapter the review gave is a reveal: each member joins at the first quote of at most 12 words, from
 * the later member's first chapter on, that names it and another member and says in words that they
 * are one ("Jeff was Jefferson Hope", "known as"), and stays apart when there is none. Any other
 * member joins at its own first appearance, and not before the review's chapter. A member joins its
 * entity, the member with the most passages, once a chain of joins reaches it; before that it is its
 * own entry.
 *
 * Where names are written given name first, code also joins what the cast's own names show to be one,
 * whatever the review answered: a name with and without its title, a bare first name or surname only
 * one person in the whole cast has, a full name with and without its middle names, and an entry named
 * by what the chapters gave one other entry as a name. These pass the same checks as the review's groups.
 */
export function applyReview(
  groups: readonly StoryReviewGroup[],
  merge: StoryMergeResult,
  text: TextStepResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): StoryReviewResult {
  const { titles, namePrefixWords, honorificOnly, nameFold, eitherNameOrder: either, generationWords } = lexicon;
  const marker = (word: string) => generationWords.elder.has(word) || generationWords.younger.has(word);
  const entities = merge.entities;
  const order = passageOrder(text);
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const firstChapter = (id: number) => chapterOf.get(entities[id].first)!;
  const kind = (id: number) => entityKind(entities[id]);
  const canonical = !!lexicon.canonicalNameMatches;
  const comparison = (word: string) => (canonical ? word.normalize('NFC') : word);
  const fullName = (id: number) => {
    const words = bareWords(id);
    return kind(id) === 'character' && words.length >= 2 ? words : null;
  };
  // A title word that ends a name right after one of its own words is a surname ("Brigham Young"), and so
  // is that word alone ("Young").
  const plain = (word: string | undefined) => !!word && !titles.has(word) && !namePrefixWords.has(word) && !marker(word);
  const titleSurnames = new Set<string>();
  if (lexicon.givenNameFirst) {
    const people = entities.filter((entity) => entityKind(entity) === 'character');
    for (const entity of people) {
      const all = nameKey(entity.name).split(' ').map(comparison);
      if (all.length >= 2 && !plain(all.at(-1)) && !marker(all.at(-1)!) && plain(all.at(-2))) titleSurnames.add(all.at(-1)!);
    }
    // Not a word the cast also uses as a title before a name ("King Henry" beside "Edward King").
    for (const name of people.flatMap((entity) => entity.names)) {
      const all = name.key.split(' ').map(comparison);
      if (all.length >= 2 && plain(all[1])) titleSurnames.delete(all[0]);
    }
  }
  const ownOf = (name: string) => {
    const all = nameKey(name).split(' ').map(comparison);
    const surname = (index: number) => index === all.length - 1 && titleSurnames.has(all[index]) && (index === 0 || plain(all[index - 1]));
    const own = all.filter((word, index) => plain(word) || surname(index));
    // A generation word that is all of a name is the name ("Junior", "Mr. Elder").
    return (own.length > 0 ? own : all.filter(marker)).map(nameFold);
  };
  const bareWords = (id: number) => ownOf(entities[id].name);
  // The older or the younger of two namesakes: by its own name, or, for an entry with no personal name, by any name it has.
  const generation = (id: number) => {
    if (kind(id) !== 'character' || !nameKey(entities[id].name).split(' ').map(comparison).some(plain)) return null;
    const own = generationOf(entities[id].name, generationWords);
    if (own || fullName(id)) return own;
    const marks = new Set(entities[id].names.map((name) => generationOf(name.text, generationWords)).filter((mark) => mark !== null));
    return marks.size === 1 ? [...marks][0] : null;
  };

  // A one-word name that is the surname of two or more people ("Drebber") never joins anyone. People
  // are counted by review group, and only names with a personal name before the surname count. Where
  // names come in either order, either end of a name may be its surname.
  const untitled = (entity: StoryMergedEntity) =>
    splitWords(entity.name)
      .map((word) => word.toLowerCase())
      .map(comparison)
      .filter((word) => !titles.has(word.replace(/^\.+|\.+$/g, '')))
      .map(nameFold);
  const personal = (entity: StoryMergedEntity) =>
    either
      ? untitled(entity).length >= 2
      : splitWords(entity.name)
          .slice(0, -1)
          .map((word) => comparison(word.replace(/^\.+|\.+$/g, '').toLowerCase()))
          .some((word) => !titles.has(word) && !marker(word));
  const together = (a: number, b: number) => entities[a].passages.some((passage) => entities[b].passages.includes(passage));
  const surnameOf = (entity: StoryMergedEntity) =>
    comparison(
      splitWords(entity.name)
        .map((word) => word.replace(/^\.+|\.+$/g, '').toLowerCase())
        .filter((word) => !marker(word))
        .at(-1) ?? '',
    );
  const allWords = new Map<number, Set<string>>();
  const wordsOf = (id: number) => {
    let words = allWords.get(id);
    if (!words) allWords.set(id, (words = new Set(entities[id].names.flatMap((name) => ownOf(name.text)))));
    return words;
  };
  // The entries the chapters gave a name that is not their own, by that name.
  const holders = new Map<string, Set<number>>();
  for (const entity of entities) {
    for (const name of entity.names) {
      if (name.key !== nameKey(entity.name)) holders.set(name.key, (holders.get(name.key) ?? new Set()).add(entity.id));
    }
  }
  // The one other entry the chapters gave this entry's name to, when both are in one chapter.
  const holderOf = (id: number): number | null => {
    const [holder, ...more] = [...(holders.get(nameKey(entities[id].name)) ?? [])].filter((other) => other !== id);
    if (holder === undefined || more.length > 0 || kind(holder) !== kind(id)) return null;
    const chapters = new Set(entities[holder].passages.map((passage) => chapterOf.get(passage)));
    return entities[id].passages.some((passage) => chapters.has(chapterOf.get(passage))) ? holder : null;
  };
  // Two entries that are not people are one only by name: the same name but for articles, case, spelling marks and
  // number, or a name the chapters gave one that is the other's. A name that is a part of its holder's own ("Yard" in
  // "Scotland Yard", "Baker Street" in "221B, Baker Street") counts only for the one entry that holds it, in a chapter
  // both are in.
  const sameThing = (a: number, b: number) => {
    const key = (name: string) => thingKey(name, lexicon.connectives);
    const [mine, theirs] = [key(entities[a].name), key(entities[b].name)];
    if (!mine || !theirs) return false;
    const called = (id: number, own: string, other: string) =>
      other.split(' ').some((word) => !own.split(' ').includes(word)) && entities[id].names.some((name) => key(name.text) === other);
    return mine === theirs || called(a, mine, theirs) || called(b, theirs, mine) || holderOf(a) === b || holderOf(b) === a;
  };
  // What shows two entries of a group to be one: for people a shared name, for anything else the same name, and for
  // both the text saying so in words. Appearing together shows nothing.
  const evidence = new Map<string, boolean>();
  // The lines an alias cue can be in. Only where names are not matched canonically: there the cue is all that stands between two names.
  let cueLines: string[] | undefined;
  const cued = () => (cueLines ??= text.passages.flatMap((passage) => passage.text.split('\n')).filter((line) => lexicon.aliasCue.test(line)));
  const nameLinked = (a: number, b: number, revealed: boolean): boolean => {
    if (kind(a) !== kind(b)) return false;
    const key = `${Math.min(a, b)} ${Math.max(a, b)} ${revealed}`;
    let linked = evidence.get(key);
    if (linked === undefined) {
      const later = order.get(entities[a].first)! > order.get(entities[b].first)! ? a : b;
      linked =
        (kind(a) === 'character' ? shareName(wordsOf(a), wordsOf(b)) : sameThing(a, b)) ||
        (canonical || revealed ? !!revealQuote(entities, a, [b], text, firstChapter(later), lexicon) : aliasCue(entities, a, b, cued(), lexicon));
      evidence.set(key, linked);
    }
    return linked;
  };
  // The sets of two or more entries that a group's names link. A group is only what the review listed together.
  const linkedSets = (ids: readonly number[], modelFrom: number | null): number[][] => {
    const latest = (id: number) => Math.max(...ids.filter((other) => kind(other) === kind(id)).map(firstChapter));
    const sets = unionFind(entities.length);
    for (const [index, a] of ids.entries()) {
      for (const b of ids.slice(index + 1)) if (nameLinked(a, b, modelFrom !== null && modelFrom > latest(a))) sets.union(a, b);
    }
    const found = new Map<number, number[]>();
    for (const id of ids) found.set(sets.find(id), [...(found.get(sets.find(id)) ?? []), id]);
    return [...found.values()].filter((set) => set.length >= 2);
  };

  const groupOf = new Map<number, number>();
  let persons = 0;
  for (const group of groups) {
    for (const set of linkedSets(
      group.ids.filter((id) => !groupOf.has(id)),
      group.modelFrom,
    )) {
      set.forEach((id) => groupOf.set(id, persons));
      persons++;
    }
  }
  const pairs = lexicon.givenNameFirst ? namePairs() : [];
  for (const [index, pair] of pairs.entries()) {
    const known = pair.ids.map((id) => groupOf.get(id)).find((group) => group !== undefined) ?? persons + index;
    pair.ids.forEach((id) => groupOf.has(id) || groupOf.set(id, known));
  }
  // The elder and the younger of a group are two people.
  const personOf = (id: number) => `${generation(id) ?? ''} ${groupOf.has(id) ? `group ${groupOf.get(id)}` : `alone ${id}`}`;
  const surnamePeople = new Map<string, Set<string>>();
  for (const entity of entities) {
    if (kind(entity.id) !== 'character' || splitWords(entity.name).length <= 1 || (!personal(entity) && !generation(entity.id))) continue;
    const surnames = either ? callingWords(untitled(entity), true) : [surnameOf(entity)];
    for (const surname of surnames) {
      const people = surnamePeople.get(surname) ?? new Set<string>();
      people.add(personOf(entity.id));
      surnamePeople.set(surname, people);
    }
  }
  const shared = (id: number) => {
    const entity = entities[id];
    const word = comparison(entity.name.toLowerCase());
    const surname = either ? nameFold(word) : word;
    if (splitWords(entity.name).length !== 1 || (surnamePeople.get(surname)?.size ?? 0) < 2) return false;
    return entity.names.every((name) => {
      const words = nameKey(name.key).split(' ').map(comparison);
      if (either) return words.some((word) => nameFold(word) === surname) && words.every((word) => nameFold(word) === surname || titles.has(word));
      return words.at(-1) === surname && words.slice(0, -1).every((word) => titles.has(word));
    });
  };
  const titleOnly = (id: number) =>
    splitWords(entities[id].name).every((word) => {
      const plain = comparison(word.replace(/^\.+|\.+$/g, '').toLowerCase());
      return titles.has(plain) || honorificOnly.has(plain) || namePrefixWords.has(plain);
    });
  // A lone title word that is someone's surname ("Young" beside "Brigham Young") is a name.
  const honorific = (id: number) =>
    (titleOnly(id) && !(kind(id) === 'character' && titleSurnames.has(comparison(nameKey(entities[id].name))))) ||
    isNumberOnly(entities[id].name, lexicon.numberOnly);

  // A name word that two or more people carry (by review group), over the full names of characters.
  const wordPeople = new Map<string, Set<string>>();
  for (const entity of entities) {
    for (const word of fullName(entity.id) ?? []) {
      const people = wordPeople.get(word) ?? new Set<string>();
      people.add(personOf(entity.id));
      wordPeople.set(word, people);
    }
  }
  // Not a reveal: the chapters, not a later reveal, are where the review says the names are one.
  const strictClash = (id: number, other: number) => {
    const mine = fullName(id);
    const theirs = fullName(other);
    if (!either && mine && theirs && mine[0] === theirs[0] && mine.at(-1) !== theirs.at(-1)) {
      if (!mine.every((word) => theirs.includes(word)) && !theirs.every((word) => mine.includes(word))) return true;
    }
    if (kind(id) !== 'character' || kind(other) !== 'character' || !together(id, other)) return false;
    const particles = lexicon.surnameParticles;
    if (particles && mine && theirs && mine[0] === theirs[0] && mine.at(-1) === theirs.at(-1)) {
      const inSurname = (words: readonly string[]) =>
        words
          .slice(1, -1)
          .filter((word) => particles.has(word))
          .join(' ');
      if (inSurname(mine) !== inSurname(theirs)) return true;
    }
    return bareWords(id).some((word) => bareWords(other).includes(word) && (wordPeople.get(word)?.size ?? 0) >= 2);
  };

  const blocked = new Map<string, { id: number; reason: StoryReviewBlockReason }>();
  const block = (id: number, reason: StoryReviewBlockReason) => blocked.set(`${id} ${reason}`, { id, reason });
  // The names of people split off a group, which a one-word member then no longer stands for: their
  // first names, and surnames no kept member has. Where names come in either order, every word of theirs
  // no kept member has.
  const leftNames = (left: readonly number[], kept: readonly number[]) => {
    const staySurnames = new Set(kept.flatMap((id) => fullName(id)?.slice(-1) ?? []));
    return new Set([
      ...left.map((id) => fullName(id)![0]),
      ...left.map((id) => fullName(id)!.at(-1)!).filter((surname) => !staySurnames.has(surname)),
    ]);
  };
  const leftWords = (left: readonly number[], kept: readonly number[]) => {
    const stay = new Set(kept.flatMap((id) => fullName(id) ?? []));
    return new Set(left.flatMap((id) => fullName(id)!).filter((word) => !stay.has(word)));
  };

  // Where names come in either order, no word is known to be the first name, so two names that share a
  // word are left to the review: a nickname ("Kőrössy Tyutyu") or a married surname ("Erőss Márta" for
  // "Harmat Márta") differs from the full name in its other word just as a relative does.
  const anotherPerson = (mine: readonly string[], theirs: readonly string[]) =>
    either ? !mine.some((word) => theirs.includes(word)) && namesConflict(mine, theirs, true) : namesConflict(mine, theirs);

  const links: Link[] = [];

  // The members of one kind that pass the checks, joined. False when fewer than two are one person.
  const join = (candidates: readonly number[], modelFrom: number | null, evidence?: PassageSpan): boolean => {
    const mainKind = kind(candidates[0]);
    const revealed = modelFrom !== null && modelFrom > Math.max(...candidates.map(firstChapter));

    let kept: number[] = [];
    const left: number[] = [];
    const apart: number[] = [];
    for (const id of [...candidates].sort((a, b) => entities[b].passages.length - entities[a].passages.length)) {
      const mine = fullName(id);
      const theirs = kept.map(fullName).filter((name): name is string[] => name !== null);
      if (mine && theirs.length > 0 && theirs.every((name) => anotherPerson(mine, name))) left.push(id);
      else if (!revealed && kept.length > 0 && kept.every((other) => strictClash(id, other))) apart.push(id);
      else kept.push(id);
    }
    const gone = either ? leftWords(left, kept) : leftNames(left, kept);
    left.push(...kept.filter((id) => bareWords(id).length === 1 && gone.has(bareWords(id)[0])));
    kept = kept.filter((id) => !left.includes(id));
    [...left, ...apart].forEach((id) => block(id, 'another-person'));
    if (kept.length < 2) return false;
    if (!revealed && canonical && mainKind === 'character') {
      const connected = new Set<number>();
      for (const [index, a] of kept.entries()) {
        for (const b of kept.slice(index + 1)) {
          const latest = order.get(entities[a].first)! > order.get(entities[b].first)! ? a : b;
          const first = firstChapter(latest);
          const sharesName = shareName(wordsOf(a), wordsOf(b));
          const cue = sharesName ? null : revealQuote(entities, a, [b], text, first, lexicon);
          if (!sharesName && !cue) continue;
          connected.add(a);
          connected.add(b);
          links.push({
            members: [a, b],
            at: cue?.at ?? firstSighting(entities[latest], order),
            chapter: cue ? chapterOf.get(cue.at.passage)! : first,
            reveal: !!cue,
          });
        }
      }
      kept.filter((id) => !connected.has(id)).forEach((id) => block(id, 'no-name-link'));
      return true;
    }

    if (!revealed) {
      const linked = kept.filter((id) => kept.some((other) => other !== id && nameLinked(id, other, false)));
      kept.filter((id) => !linked.includes(id)).forEach((id) => block(id, 'no-name-link'));
      kept = linked;
      if (kept.length < 2) return true;
    }

    const members = [...kept].sort((a, b) => order.get(entities[a].first)! - order.get(entities[b].first)! || a - b);
    const latest = members[members.length - 1];
    if (evidence) {
      links.push({ members, at: evidence, chapter: chapterOf.get(evidence.passage)!, reveal: false });
    } else if (modelFrom !== null && modelFrom > firstChapter(latest)) {
      // The review's chapter is a guess, so only the text dates a reveal: from where both have appeared.
      for (const id of members) {
        const others = members.filter((other) => other !== id);
        const quote = revealQuote(entities, id, others, text, firstChapter(latest), lexicon);
        if (quote) links.push({ members: [id, quote.partner], at: quote.at, chapter: chapterOf.get(quote.at.passage)!, reveal: true });
        else block(id, 'reveal-without-quote');
      }
    } else {
      // Each member joins where it first appears, or where the first member of the review's chapter does.
      members.slice(1).forEach((id, index) => {
        const shown = members.slice(index + 1).find((later) => modelFrom === null || firstChapter(later) >= modelFrom) ?? latest;
        links.push({ members: members.slice(0, index + 2), at: firstSighting(entities[shown], order), chapter: firstChapter(shown), reveal: false });
      });
    }
    return true;
  };

  // A name that marks a generation joins only names with the same mark, when the group names someone in full
  // without it or someone else carries the surname.
  const byGeneration = (candidates: readonly number[]): number[][] => {
    const marked = candidates.filter((id) => generation(id) !== null);
    const marks = new Set(marked.map(generation));
    const split =
      marks.size > 1 ||
      (marked.length > 0 &&
        (candidates.some((id) => generation(id) === null && fullName(id) !== null) ||
          marked.some((id) => (surnamePeople.get(surnameOf(entities[id]))?.size ?? 0) >= 2)));
    if (!split) return [[...candidates]];
    const parts = new Map<string, number[]>();
    for (const id of candidates) parts.set(generation(id) ?? '', [...(parts.get(generation(id) ?? '') ?? []), id]);
    return [...parts.values()];
  };

  const claimed = new Set<number>();
  for (const group of [...groups, ...pairs]) {
    group.ids.filter(honorific).forEach((id) => block(id, 'honorific'));
    const ids = group.ids.filter((id) => !honorific(id));
    if (ids.length < 2) continue;
    const mainKind = mostCommon(ids.map(kind));
    ids.filter(shared).forEach((id) => block(id, 'shared-surname'));
    const open = ids.filter((id) => !shared(id) && ('at' in group || !claimed.has(id)));
    const sets = linkedSets(open, group.modelFrom);
    if (!('at' in group)) sets.flat().forEach((id) => claimed.add(id));
    let joined = false;
    for (const set of sets) {
      const latest = Math.max(...open.filter((id) => kind(id) === kind(set[0])).map(firstChapter));
      for (const part of byGeneration(set)) {
        // A part of a group that is no reveal is none either, whenever its own members first appear.
        const from =
          group.modelFrom === null || group.modelFrom > latest ? group.modelFrom : Math.min(group.modelFrom, Math.max(...part.map(firstChapter)));
        if (part.length < 2) block(part[0], 'another-person');
        else if (join(part, from, 'at' in group ? group.at : undefined)) joined = true;
      }
    }
    const loose = open.filter((id) => !sets.some((set) => set.includes(id)));
    if (open.filter((id) => kind(id) === mainKind).length >= 2)
      loose.filter((id) => kind(id) === mainKind).forEach((id) => block(id, 'no-name-link'));
    if (joined) loose.filter((id) => kind(id) !== mainKind).forEach((id) => block(id, 'other-kind'));
  }

  /**
   * Pairs the cast's own names show to be one, each with where the text first has both. A pair is left
   * out when the chapters list its two entries side by side, since the names step then read two.
   */
  function namePairs(): { ids: number[]; modelFrom: null; at: PassageSpan }[] {
    const found: { ids: number[]; modelFrom: null; at: PassageSpan }[] = [];
    const later = (a: number, b: number) => (order.get(entities[a].first)! > order.get(entities[b].first)! ? a : b);
    const pair = (a: number, b: number, at: PassageSpan = firstSighting(entities[later(a, b)], order)) =>
      found.push({ ids: [a, b], modelFrom: null, at });
    const people = entities
      .filter((entity) => kind(entity.id) === 'character' && !isNumberOnly(entity.name, lexicon.numberOnly))
      .map((entity) => entity.id);
    const honorifics = (ids: readonly number[]) =>
      new Set(ids.flatMap((id) => nameKey(entities[id].name).split(' ')).filter((word) => lexicon.honorifics.has(word)));
    const byOwn = new Map<string, number[]>();
    const fullNamed = new Map<string, number[]>();
    const loneSurname = new Map<string, number[]>();
    const list = (map: Map<string, number[]>, key: string, id: number) => map.set(key, [...(map.get(key) ?? []), id]);
    for (const id of people) {
      const own = bareWords(id);
      if (own.length > 0) list(byOwn, own.join(' '), id);
      if (own.length >= 2) new Set([own[0], own.at(-1)!]).forEach((word) => list(fullNamed, word, id));
      else list(loneSurname, surnameOf(entities[id]), id);
    }
    const carriers = (word: string) => fullNamed.get(word) ?? [];
    const onePerson = (ids: readonly number[]) =>
      honorifics(ids).size <= 1 && new Set(ids.map(generation)).size === 1 && !ids.some((a) => ids.some((b) => a < b && together(a, b)));

    // A name with and without its title: "Dr. Watson" and "Watson", "Mr. Jefferson Hope" and "Jefferson Hope". A
    // surname someone full-named has may be anyone's, except the names that mark one generation ("Elder Stangerson").
    for (const [own, all] of byOwn) {
      const ids = !own.includes(' ') && carriers(own).length > 0 ? all.filter((id) => generation(id) !== null) : all;
      if (ids.length < 2 || !onePerson(ids)) continue;
      const sorted = [...ids].sort((a, b) => order.get(entities[a].first)! - order.get(entities[b].first)! || a - b);
      sorted.slice(1).forEach((id) => pair(sorted[0], id));
    }
    // A full name with and without its middle names: "Enoch J. Drebber" and "Enoch Drebber". Middle names that differ
    // ("John A. Smith", "John B. Smith") leave all who share the first name and surname apart.
    const byEnds = new Map<string, number[]>();
    // The entry's full name as the text can have it, with and without the titles and role words before it.
    const fullForms = (id: number) => {
      const full = entities[id].names.map((name) => name.text).filter((name) => ownOf(name).join(' ') === bareWords(id).join(' '));
      const untitled = (name: string) => {
        const words = splitWords(name);
        const first = words.findIndex((word) => plain(comparison(word.replace(/^\.+|\.+$/g, '').toLowerCase())));
        return words.slice(Math.max(first, 0)).join(' ');
      };
      return [...new Set([...full, ...full.map(untitled)])];
    };
    for (const own of byOwn.keys()) {
      const words = own.split(' ');
      if (words.length >= 2)
        list(
          byEnds,
          `${words[0]} ${words.at(-1)}`,
          byOwn.get(own)!.reduce((first, id) => (later(first, id) === first ? id : first)),
        );
    }
    for (const ids of byEnds.values()) {
      const middles = ids.map((id) => bareWords(id).slice(1, -1));
      const fits = (a: readonly string[], b: readonly string[]) =>
        a.every((word) => b.some((other) => (word.length === 1 ? other.startsWith(word) : other === word || other === word[0])));
      if (ids.length < 2 || !middles.every((a) => middles.every((b) => fits(a, b) || fits(b, a))) || !onePerson(ids)) continue;
      // Two forms the text names side by side, with no word saying they are one, are two people ("John Quincy Adams wrote to John Adams").
      if (ids.some((a) => ids.some((b) => a < b && namedApart(fullForms(a), fullForms(b), text, lexicon)))) continue;
      const sorted = [...ids].sort((a, b) => order.get(entities[a].first)! - order.get(entities[b].first)! || a - b);
      sorted.slice(1).forEach((id) => pair(sorted[0], id));
    }
    // A bare first name or surname that one person in the whole cast has: "Jefferson" and "Jefferson Hope".
    for (const id of people) {
      const words = nameKey(entities[id].name).split(' ').map(comparison).map(nameFold);
      if (words.length !== 1 || generation(id) !== null) continue;
      const full = carriers(words[0]);
      const titled = (loneSurname.get(words[0]) ?? []).some((other) => other !== id);
      if (full.length === 0 || titled || new Set(full.map((other) => bareWords(other).join(' '))).size > 1 || !onePerson([id, ...full])) continue;
      pair(
        id,
        full.reduce((first, other) => (later(first, other) === first ? other : first)),
      );
    }
    // An entry named by what the chapters gave exactly one other entry as a name, in a chapter both are in:
    // "Prophet" beside "Young", also called "Prophet".
    for (const entity of entities) {
      const holder = holderOf(entity.id);
      if (holder === null) continue;
      const given = entities[holder].names.find((name) => name.key === nameKey(entity.name))!.at;
      const mine = firstSighting(entity, order);
      const after = order.get(given.passage)! > order.get(mine.passage)! || (given.passage === mine.passage && given.offset > mine.offset);
      pair(entity.id, holder, after ? given : mine);
    }
    return found;
  }

  const dated = canonical ? preserveNamesakes(entities, links, order, (id) => block(id, 'another-person')) : links;
  const { cast, joins } = castFromLinks(entities, dated, order);
  return { groups: [...groups], joins, blocked: [...blocked.values()], cast };
}

/** A review can link the same members through several groups. Check namesakes as the groups connect. */
function preserveNamesakes(
  entities: readonly StoryMergedEntity[],
  links: readonly Link[],
  order: ReadonlyMap<string, number>,
  block: (id: number) => void,
): Link[] {
  const keys = entities.map((entity) => nameKey(entity.name).normalize('NFC'));
  const shared = new Set<string>();
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) shared.add(key);
    seen.add(key);
  }
  if (shared.size === 0) return [...links];

  const components = unionFind(entities.length);
  const names = keys.map((key) => new Set(shared.has(key) ? [key] : []));
  const sorted = [...links].sort((a, b) => order.get(a.at.passage)! - order.get(b.at.passage)! || a.at.offset - b.at.offset);
  const kept: Link[] = [];
  for (const link of sorted) {
    const [first, ...others] = link.members;
    const members = [first];
    for (const member of others) {
      const head = components.find(first);
      const root = components.find(member);
      if (head !== root) {
        if ([...names[root]].some((key) => names[head].has(key))) {
          block(member);
          continue;
        }
        components.union(head, root);
        const merged = components.find(head);
        const other = merged === head ? root : head;
        for (const key of names[other]) names[merged].add(key);
      }
      members.push(member);
    }
    if (members.length > 1) kept.push({ ...link, members });
  }
  return kept;
}

/** Where an entity's first name occurs. */
export function firstSighting(entity: StoryMergedEntity, order: ReadonlyMap<string, number>): PassageSpan {
  return entity.names.reduce((best, name) =>
    order.get(name.at.passage)! < order.get(best.at.passage)! || (name.at.passage === best.at.passage && name.at.offset < best.at.offset)
      ? name
      : best,
  ).at;
}

/** The first quote, in a chapter from `fromChapter` on, that names `id` and one of `partners` and says in words that they are one. */
function revealQuote(
  entities: readonly StoryMergedEntity[],
  id: number,
  partners: readonly number[],
  text: TextStepResult,
  fromChapter: number,
  lexicon: StoryLexicon,
): { at: PassageSpan; partner: number } | null {
  const mine = entities[id].names.map((name) => name.text);
  const theirs = partners.flatMap((partner) => entities[partner].names.map((name) => ({ text: name.text, partner })));
  for (const passage of text.passages) {
    if (passage.chapter < fromChapter) continue;
    let best: { start: number; end: number; partner: number } | null = null;
    let lineStart = 0;
    for (const line of passage.text.split('\n')) {
      const search = nameSearchText(line, !!lexicon.canonicalNameMatches);
      const own = occurrences(search, mine, lexicon);
      if (own.length === 0) {
        lineStart += line.length + 1;
        continue;
      }
      const other = theirs.flatMap(({ text: name, partner }) => occurrences(search, [name], lexicon).map((found) => ({ ...found, partner })));
      for (const a of own) {
        for (const b of other) {
          if (a.start < b.end && b.start < a.end) continue;
          const start = Math.min(a.start, b.start);
          const end = Math.max(a.end, b.end);
          if (splitWords(line.slice(start, end)).length > QUOTE_WORDS) continue;
          // Two names near each other are not one person: the text has to say so.
          const between = line.slice(Math.min(a.end, b.end), Math.max(a.start, b.start));
          if (lexicon.canonicalNameMatches) {
            if (!lexicon.aliasCue.test(between.normalize('NFC'))) continue;
          } else if (!lexicon.aliasCue.test(line.slice(start, end)) && !lexicon.identityLink(between, line.slice(end, end + 2))) continue;
          if (!best || lineStart + start < best.start || (lineStart + start === best.start && lineStart + end < best.end)) {
            best = { start: lineStart + start, end: lineStart + end, partner: b.partner };
          }
        }
      }
      lineStart += line.length + 1;
    }
    if (best) {
      return { at: { passage: passage.id, offset: best.start, text: passage.text.slice(best.start, best.end) }, partner: best.partner };
    }
  }
  return null;
}

/** Whether one of the lines, those of the text that hold an alias cue, names both entities within a quote's length with the cue between. */
function aliasCue(entities: readonly StoryMergedEntity[], a: number, b: number, lines: readonly string[], lexicon: StoryLexicon): boolean {
  const mine = entities[a].names.map((name) => name.text);
  const theirs = entities[b].names.map((name) => name.text);
  for (const line of lines) {
    const search = nameSearchText(line, false);
    const own = occurrences(search, mine, lexicon);
    if (own.length === 0) continue;
    const other = occurrences(search, theirs, lexicon);
    for (const x of own) {
      for (const y of other) {
        if (x.start < y.end && y.start < x.end) continue;
        const between = line.slice(Math.min(x.start, y.start), Math.max(x.end, y.end));
        if (splitWords(between).length <= QUOTE_WORDS && lexicon.aliasCue.test(between)) return true;
      }
    }
  }
  return false;
}

/** Whether a line has a name of each list within a quote's length and does not say that the two are one. */
function namedApart(mine: readonly string[], theirs: readonly string[], text: TextStepResult, lexicon: StoryLexicon): boolean {
  for (const passage of text.passages) {
    for (const line of passage.text.split('\n')) {
      const search = nameSearchText(line, !!lexicon.canonicalNameMatches);
      const own = occurrences(search, mine, lexicon);
      if (own.length === 0) continue;
      const other = occurrences(search, theirs, lexicon);
      for (const x of own) {
        for (const y of other) {
          if (x.start < y.end && y.start < x.end) continue;
          const [start, end] = [Math.min(x.start, y.start), Math.max(x.end, y.end)];
          if (splitWords(line.slice(start, end)).length > QUOTE_WORDS || lexicon.aliasCue.test(line.slice(start, end))) continue;
          if (!lexicon.identityLink(line.slice(Math.min(x.end, y.end), Math.max(x.start, y.start)), line.slice(end, end + 2))) return true;
        }
      }
    }
  }
  return false;
}

/** Whole-word occurrences of any of the names, comparing apostrophes as one, with their case endings where names inflect. */
function occurrences(search: ReturnType<typeof nameSearchText>, names: readonly string[], lexicon: StoryLexicon): { start: number; end: number }[] {
  return names.flatMap((name) => {
    if (!name) return [];
    return [...search.text.matchAll(namePattern(name, lexicon.nameInflection, 'gu', lexicon.canonicalNameMatches))].map((match) => {
      const [start, end] = search.rawSpan(match.index, match.index + match[0].length);
      return { start, end };
    });
  });
}

/**
 * The cast from the links: each connected set of entities is one cast entity, named by its member
 * with the most passages. A member joins it at the first link that connects the two.
 */
function castFromLinks(
  entities: readonly StoryMergedEntity[],
  links: readonly Link[],
  order: ReadonlyMap<string, number>,
): { cast: StoryCastEntity[]; joins: StoryJoin[] } {
  const all = unionFind(entities.length);
  for (const link of links) for (const id of link.members.slice(1)) all.union(link.members[0], id);
  const components = new Map<number, number[]>();
  for (const entity of entities) {
    const root = all.find(entity.id);
    const members = components.get(root) ?? [];
    members.push(entity.id);
    components.set(root, members);
  }
  const head = new Map<number, number>();
  for (const members of components.values()) {
    const canonical = members.reduce((best, id) => (entities[id].passages.length > entities[best].passages.length ? id : best));
    for (const id of members) head.set(id, canonical);
  }

  const sorted = [...links].sort((a, b) => order.get(a.at.passage)! - order.get(b.at.passage)! || a.at.offset - b.at.offset);
  const sofar = unionFind(entities.length);
  const joins = new Map<number, StoryJoin>();
  for (const link of sorted) {
    for (const id of link.members.slice(1)) sofar.union(link.members[0], id);
    const canonical = head.get(link.members[0])!;
    for (const id of components.get(all.find(canonical))!) {
      if (id === canonical || joins.has(id) || sofar.find(id) !== sofar.find(canonical)) continue;
      joins.set(id, { member: id, into: canonical, chapter: link.chapter, at: link.at, reveal: link.reveal });
    }
  }

  const firstOrder = (id: number) => order.get(entities[id].first)!;
  const cast = [...components.values()]
    .map((members): StoryCastEntity => {
      const canonical = head.get(members[0])!;
      const others = members.filter((id) => id !== canonical).sort((a, b) => firstOrder(a) - firstOrder(b) || a - b);
      return { id: canonical, name: entities[canonical].name, kind: entityKind(entities[canonical]), members: [canonical, ...others] };
    })
    .sort((a, b) => Math.min(...a.members.map(firstOrder)) - Math.min(...b.members.map(firstOrder)) || a.id - b.id);
  const joinList = [...joins.values()].sort(
    (a, b) => order.get(a.at.passage)! - order.get(b.at.passage)! || a.at.offset - b.at.offset || a.member - b.member,
  );
  return { cast, joins: joinList };
}

function unionFind(size: number): { find(id: number): number; union(a: number, b: number): void } {
  const parent = Array.from({ length: size }, (_, index) => index);
  const find = (id: number): number => {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  };
  return {
    find,
    union(a, b) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    },
  };
}

/** `review`: one call over the cast list (in batches when it is too large), on the careful slot. */
export function reviewAiStep(): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePipeline');
  return {
    id: 'review',
    version: 7,
    slot: 'careful',
    dependsOn: ['text', 'merge'],
    units: () => [{ id: 'cast' }],
    fingerprint: (ctx) => {
      const lexicon = storyLexicon(ctx.subject.text.language);
      const requests = reviewRequests(mergeResult(ctx), textResult(ctx), REVIEW_CONTEXT_TOKENS, lexicon).map((request) => [
        request.system,
        request.user,
        request.schema,
      ]);
      return lexicon.language === 'fr' ? hashOf('review', requests, 'fr-validation-3') : hashOf('review', requests);
    },
    async run(ctx) {
      const merge = mergeResult(ctx);
      const text = textResult(ctx);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const requests = reviewRequests(merge, text, REVIEW_CONTEXT_TOKENS, lexicon);
      const answers: unknown[][] = [];
      const shared = sharingSystem(ctx, requests.length);
      for (const [index, request] of requests.entries()) {
        const startedAt = Date.now();
        try {
          answers.push(await askForJson(shared, request, readReviewAnswer));
        } catch (error) {
          const reason = error instanceof AiUnitSkipped ? error.reason : aiErrorCode(error);
          if (ctx.signal.aborted || (reason !== 'too-long' && reason !== 'invalid-json')) throw error;
          if (answers.length === 0 && index === requests.length - 1) throw error;
          const errorClass = error instanceof AiUnitSkipped ? 'AiUnitSkipped' : 'AiError';
          logger.warn(
            `[story_guide.review] [fail] jobId=${ctx.job.id} batch=${index + 1} batches=${requests.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(reason)}" - review batch skipped`,
          );
        }
      }
      return applyReview(reviewGroups(answers.flat(), merge, text), merge, text, lexicon);
    },
  };
}
