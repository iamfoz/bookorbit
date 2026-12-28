import { STORY_GUIDE_TIE_TYPES, storyGuideTieType, type StoryGuideEntityKind, type StoryGuideTieType } from '@bookorbit/types';

import type { AiStep, AiStepRequest } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { splitWhileTooLong } from '../../ai-jobs/ai-split';
import { askForJson } from './json-reply';
import { CANONICAL_WORD_CHAR, WORD_EDGE, escapeRegExp, nameKey, nameSearchText, splitWords, straight, stripChars } from './name-text';
import { toldInFirstPerson } from './names-step';
import { sharingSystem } from './stable-prefix';
import { mergeResult, namesResults, passageById, reviewResult, textResult } from './step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from './story-lexicon';
import type { StoryGuideSubject } from './story-guide-subject';
import type {
  PassageSpan,
  StoryDroppedTie,
  StoryMergeResult,
  StoryNamesResult,
  StoryReviewResult,
  StoryTie,
  StoryTieDropReason,
  StoryTiesResult,
} from './story-guide.types';
import type { StoryPassage, TextStepResult } from './text-step';

export const TIES_SYSTEM =
  'You read one passage of a novel and list the lasting relationships it states between the names listed after it.\n' +
  'Use only these types (read as "a <type> b"):\n' +
  '- family: parent_of, grandparent_of, sibling_of, spouse_of (married), betrothed_to (promised or engaged to marry, not yet married), ' +
  'aunt_or_uncle_of, cousin_of, relative_of (any other family tie)\n' +
  '- teaches (a teaches b: a pupil, a class or a subject), studies_at (a is a pupil at b), works_for (a works for or at b, or serves b), ' +
  'member_of (a belongs to the group, house, team or order b), owns (a owns or keeps b: a pet, creature, object or business), lives_at (a ' +
  'lives at b), bonded_to (a and b share a lasting bond: a rider and their dragon, a witch and their familiar, sworn or magical partners; ' +
  'never a romance or a friendship)\n' +
  '- friend_of, enemy_of, rival_of, loves: only when the passage says so in plain words, never from how they act in one scene. loves is ' +
  'romantic love only, never love for family or friends. Words used as a comparison ("like a brother") state no tie.\n' +
  'Rules:\n' +
  '- A relationship is a lasting tie, not something that happens in one scene. Handing over a letter, shouting at, sitting with, visiting ' +
  'or helping once are not relationships.\n' +
  '- The passage must state it or make it plain. Never use what you know about the book from elsewhere and never guess what comes later.\n' +
  '- Read each type exactly. works_for is a job or service, never loyalty, an office the person holds ("is the King\'s Own"), being sent ' +
  'somewhere or one errand. studies_at is a school the person attends now: a house, class or subject is not a school, and someone who has ' +
  'left or is only going to go does not study there. lives_at is where someone lives now, never a place visited or left, and never a ' +
  'person. member_of points at a group, house, team, order or lineage ("Descended from the X Line"), never a title, office or single ' +
  'person. owns is owning or keeping: lent, borrowed or touched is not owning, and a rider and their dragon are bonded_to. teaches needs ' +
  'lasting teaching, not one tip; a is the teacher.\n' +
  '- Rumours, disguises, cover stories and comparisons state no tie, and neither does one person\'s mistaken view. "X\'s friends" ties X ' +
  'to those friends, not to anyone else in the sentence.\n' +
  '- A family named as a whole ("the Harpers") is not a person: it is never a side of parent_of, grandparent_of, aunt_or_uncle_of, ' +
  'sibling_of, spouse_of, betrothed_to, cousin_of or relative_of. Tie the people it names instead, and when the passage names none, give no ' +
  'family tie.\n' +
  '- Strong words a character says or thinks in anger, fear, sleep or a vision ("my brother is my enemy" in a dream), a prophecy, a threat ' +
  'or an insult state no tie. enemy_of, rival_of and friend_of need the narration or a plain statement of a lasting bond, and relatives ' +
  'stay relatives.\n' +
  '- "Aunt", "Aunty", "Uncle", "Cousin", "Gran" or "Granny" in front of a name is often a title of respect, not family. File a family tie ' +
  'only when the quote states it in words other than the name ("his aunt", "her nephew").\n' +
  '- Use the names exactly as listed; both must be on the list and must be different.\n' +
  '- quote: the shortest exact words from the passage that show the tie, at most twenty, copied character for character.\n' +
  'Answer with JSON only: {"relations": [{"a": "...", "type": "...", "b": "...", "quote": "..."}]}. An empty list is a good answer when ' +
  'the passage states no lasting tie.';

/**
 * The answer's shape as a schema, so a provider that enforces one always answers valid JSON and the
 * client asks again when a reply does not fit. The type stays free text: the checks read "family:
 * parent_of" as parent_of and drop a type that is not on the list.
 */
export const TIES_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    relations: {
      type: 'array',
      items: {
        type: 'object',
        properties: { a: { type: 'string' }, type: { type: 'string' }, b: { type: 'string' }, quote: { type: 'string' } },
        required: ['a', 'type', 'b', 'quote'],
        additionalProperties: false,
      },
    },
  },
  required: ['relations'],
  additionalProperties: false,
};

export const TIES_MAX_OUTPUT_TOKENS = 6000;

/** One side may be named in the quote's paragraph and the other this many characters before it ("His aunt and uncle"). */
export const TIE_WINDOW = 1500;

/** How far before and after the quote a name standing beside a role word is read ("his private secretary", then ", Mr. Joseph Stangerson"). */
const TIE_ROLE_REACH = 40;

/**
 * The words a language gives the type and direction checks, as `tieCues` on its lexicon. A language
 * without them gets neither check.
 */
export interface StoryTieCues {
  /** Per type, a word the quote must hold besides the names ("brother" for sibling_of), tested on the quote. */
  cue: Partial<Record<StoryGuideTieType, RegExp>>;
  /**
   * Per directed type, the role words that name each side, each tested on one lowercase word:
   * for works_for `a` is who serves ("orderly") and `b` who is served ("employer").
   */
  holder: Partial<Record<StoryGuideTieType, { a: RegExp; b: RegExp }>>;
}

/** The narrator a first-person passage with none of its own takes from its chapter or the book. */
export interface FilledNarrator {
  name: string;
  names: string[];
  /** The cast entity. */
  entity: number;
  members?: readonly number[];
}

interface TieOwner {
  name: string;
  names: string[];
  filledEntity?: number;
}

/** The passage's cast as the ties step reads it. */
export interface TiesCast {
  /** Name key to the entry name it belongs to. */
  lookup: Map<string, string>;
  canonicalOwners?: TieOwner[];
  /** Entry name to all its names. */
  namesOf: Map<string, string[]>;
  /** Entry name to its kind in this passage. */
  kindOf?: Map<string, StoryGuideEntityKind>;
  /** The "Names" list sent with the passage. */
  lines: string[];
  narrator: string | null;
  /** The entity of a narrator filled in from the cast, which the passage's placement does not hold. */
  filled: FilledNarrator | null;
  /** The book's lexicon; English when absent. */
  lexicon?: StoryLexicon;
}

export function tiesCast(
  names: StoryNamesResult,
  passageText: string,
  fill: FilledNarrator | undefined,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): TiesCast {
  const lookup = new Map<string, string>();
  const namesOf = new Map<string, string[]>();
  const kindOf = new Map<string, StoryGuideEntityKind>();
  const canonicalOwners: TieOwner[] | undefined = lexicon.canonicalNameMatches ? [] : undefined;
  const lines: string[] = [];
  for (const entry of names.entries) {
    const all = [entry.name, ...entry.aliases];
    namesOf.set(entry.name, all);
    kindOf.set(entry.name, entry.kind);
    canonicalOwners?.push({ name: entry.name, names: all });
    for (const name of all) if (!lookup.has(nameKey(name))) lookup.set(nameKey(name), entry.name);
    lines.push(`${entry.name} (${entry.kind})` + (entry.aliases.length > 0 ? `, also ${entry.aliases.join(', ')}` : ''));
  }
  let narrator = names.narrator && toldInFirstPerson(passageText, lexicon) ? names.narrator : null;
  let filled: FilledNarrator | null = null;
  if (!narrator && fill) {
    narrator = fill.name;
    filled = fill;
    canonicalOwners?.push({ name: fill.name, names: [fill.name, ...fill.names], filledEntity: fill.entity });
    if (!namesOf.has(fill.name)) {
      namesOf.set(fill.name, fill.names);
      kindOf.set(fill.name, 'character');
      for (const name of fill.names) if (!lookup.has(nameKey(name))) lookup.set(nameKey(name), fill.name);
      lines.push(`${fill.name} (character)`);
    }
  }
  return { lookup, canonicalOwners, namesOf, kindOf, lines, narrator, filled, lexicon };
}

export function tiesRequest(passageText: string, cast: Pick<TiesCast, 'lines' | 'narrator'>): AiStepRequest {
  const told = cast.narrator ? `\n\nThis passage is told by ${cast.narrator} as "I".` : '';
  return {
    system: TIES_SYSTEM,
    user: 'Passage:\n' + passageText + told + '\n\nNames:\n' + cast.lines.join('\n'),
    schema: TIES_SCHEMA,
    maxOutputTokens: TIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** The answer's relations, or null when it has no list of them. An empty list is an answer. */
export function readTiesAnswer(answer: Record<string, unknown>): unknown[] | null {
  return Array.isArray(answer.relations) ? answer.relations : null;
}

/**
 * Who tells each first-person passage that names no narrator: its chapter's narrator, or the book's
 * when every named narrator is one cast entity. A first-person passage that never names its narrator
 * otherwise gets no ties from "my sister".
 */
export function narratorFill(
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  merge: StoryMergeResult,
  review: StoryReviewResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): Map<string, FilledNarrator> {
  const entityOf = new Map<string, number | null>();
  const castOf = new Map<number, number>();
  const namesOfCast = new Map<number, string[]>();
  for (const entity of review.cast) {
    for (const id of entity.members) castOf.set(id, entity.id);
    const members = entity.members.flatMap((id) => merge.entities[id].names);
    const keys = members.map((name) => name.key);
    if (lexicon.canonicalNameMatches) {
      const selected = new Map([[endpointKey(entity.name), entity.name]]);
      for (const name of members) {
        const key = name.key.normalize('NFC');
        if (!selected.has(key)) selected.set(key, name.text);
      }
      namesOfCast.set(entity.id, [...selected.values()]);
      for (const key of selected.keys()) claimOwner(entityOf, key, entity.id);
    } else {
      namesOfCast.set(entity.id, [entity.name, ...keys.filter((key) => key !== nameKey(entity.name))]);
      for (const key of [nameKey(entity.name), ...keys]) if (!entityOf.has(key)) entityOf.set(key, entity.id);
    }
  }
  const reviewedById = new Map(review.cast.map((entity) => [entity.id, entity]));
  const named = new Map<string, number>();
  for (const passage of passages) {
    const narrator = names.get(passage.id)?.narrator;
    // A narrator written with a case ending ("Kunt") is not among the merged names, but the passage still places it.
    if (!narrator) continue;
    const placement = merge.placement[passage.id] ?? {};
    const key = lexicon.canonicalNameMatches ? endpointKey(narrator) : nameKey(narrator);
    const placed = lexicon.canonicalNameMatches ? canonicalPlacement(placement).get(key) : placement[key];
    const owner = entityOf.get(key);
    if (owner === null || placed === null) continue;
    const placedCast = placed === undefined ? undefined : castOf.get(placed);
    if (lexicon.canonicalNameMatches && owner !== undefined && placedCast !== undefined && owner !== placedCast) continue;
    const entity = owner ?? placedCast;
    if (entity !== undefined) named.set(passage.id, entity);
  }
  const byChapter = new Map<number, Set<number>>();
  for (const passage of passages) {
    const entity = named.get(passage.id);
    if (entity === undefined) continue;
    const set = byChapter.get(passage.chapter) ?? new Set<number>();
    set.add(entity);
    byChapter.set(passage.chapter, set);
  }
  const bookWide = new Set(named.values());
  const fill = new Map<string, FilledNarrator>();
  for (const passage of passages) {
    if (names.get(passage.id)?.narrator || !toldInFirstPerson(passage.text, lexicon)) continue;
    const chapter = byChapter.get(passage.chapter);
    const pick = chapter && chapter.size > 0 ? chapter : bookWide;
    if (pick.size !== 1) continue;
    const entity = [...pick][0];
    const reviewed = reviewedById.get(entity)!;
    fill.set(passage.id, {
      name: reviewed.name,
      names: namesOfCast.get(entity)!,
      entity,
      ...(lexicon.canonicalNameMatches ? { members: reviewed.members } : {}),
    });
  }
  return fill;
}

/** The tokens a side's names give: words of three letters or more, without titles and role words. */
export function nameTokens(names: readonly string[], lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): Set<string> {
  const tokens = new Set<string>();
  for (const name of names) {
    for (const match of straight(name).matchAll(lexicon.nameToken)) {
      const lower = match[0].toLowerCase().replace(/'s$/u, '');
      const word = lexicon.canonicalNameMatches ? lexicon.nameFold(lower) : lower;
      if (word.length >= 3 && !lexicon.tieStop.has(word)) tokens.add(word);
    }
  }
  return tokens;
}

function endpointKey(name: string): string {
  return nameKey(name).normalize('NFC');
}

function claimOwner(owners: Map<string, number | null>, key: string, entity: number | null): void {
  const prior = owners.get(key);
  owners.set(key, prior === undefined || prior === entity ? entity : null);
}

function canonicalPlacement(placement: Readonly<Record<string, number>>): Map<string, number | null> {
  const owners = new Map<string, number | null>();
  for (const [key, entity] of Object.entries(placement)) claimOwner(owners, key.normalize('NFC'), entity);
  return owners;
}

function frenchTieEvidence(cast: TiesCast, placement: Readonly<Record<string, number>>, lexicon: StoryLexicon) {
  const placed = canonicalPlacement(placement);
  const owners = cast.canonicalOwners ?? [];
  const localNarratorMembers = new Set<number>();
  const reviewedMembers = cast.filled?.members;
  const localOwner = (owner: TieOwner): number | null => {
    const direct = placed.get(endpointKey(owner.name));
    if (direct !== undefined) return direct;
    const aliases = new Set(
      owner.names
        .slice(1)
        .map((name) => placed.get(endpointKey(name)))
        .filter((id) => id !== undefined),
    );
    return aliases.size === 1 ? [...aliases][0] : null;
  };
  if (reviewedMembers) {
    for (const owner of owners) {
      if (owner.filledEntity !== undefined) continue;
      const id = localOwner(owner);
      if (id != null && reviewedMembers.includes(id)) localNarratorMembers.add(id);
    }
  }
  // Assembly dates the join using the passage's member ID, while the filled narrator names the reviewed cast.
  const narratorMember = localNarratorMembers.size === 1 ? [...localNarratorMembers][0] : undefined;
  const endpoints = new Map<string, number | null>();
  const tokenOwners = new Map<string, number | null>();
  const entities = new Map<number, TieOwner>();
  const phrases = new Map<string, { words: string[]; entity: number | null }[]>();
  const firstPerson = new Set(lexicon.firstPersonWords);
  for (const owner of owners) {
    const fallback = owner.filledEntity === undefined ? localOwner(owner) : (narratorMember ?? owner.filledEntity);
    for (const name of owner.names) {
      const key = endpointKey(name);
      const local = endpoints.get(key);
      // A filled alias can corroborate an explicit local member of the same reviewed cast.
      const entity = owner.filledEntity !== undefined && local != null && localNarratorMembers.has(local) ? local : fallback;
      claimOwner(endpoints, key, entity);
      for (const token of nameTokens([name], lexicon)) claimOwner(tokenOwners, token, entity);
      const words = frenchTokens(name).map(({ word }) => word);
      if (words.length > 1) {
        const matches = phrases.get(words[0]) ?? [];
        matches.push({ words, entity });
        phrases.set(words[0], matches);
      }
      if (entity === null) continue;
      const existing = entities.get(entity);
      if (existing) existing.names.push(name);
      else entities.set(entity, { name: owner.name, names: [name] });
    }
  }
  const isFilledMember = (entity: number) => entity === cast.filled?.entity || localNarratorMembers.has(entity);
  return {
    sameEntity(a: number, b: number) {
      return a === b || (isFilledMember(a) && isFilledMember(b));
    },
    resolve(name: string) {
      const entity = endpoints.get(endpointKey(name));
      return entity == null ? undefined : { ...entities.get(entity)!, entity };
    },
    evidence(text: string, offset: number, inDialogue: (start: number, end: number) => boolean) {
      const words = frenchTokens(text);
      const named = new Set<number>();
      let firstPersonMention = false;
      for (let index = 0; index < words.length;) {
        const { word, start, end } = words[index];
        const elided = /^[dl]'/u.test(word) && !tokenOwners.has(word) && !phrases.has(word);
        const first = elided ? word.slice(2) : word;
        let length = 1;
        let entity = tokenOwners.get(first);
        for (const phrase of phrases.get(first) ?? []) {
          if (phrase.words.length < length) continue;
          const present = phrase.words.slice(1).every((part, rest) => {
            const previous = words[index + rest];
            const next = words[index + rest + 1];
            if (next?.word !== part) return false;
            const gap = text.slice(previous.end, next.start);
            return /^[ \t\p{Zs}\p{Pd}]+$/u.test(gap) || (lexicon.honorifics.has(previous.word) && /^\.[ \t\p{Zs}]+$/u.test(gap));
          });
          if (!present) continue;
          entity = phrase.words.length > length || entity === phrase.entity ? phrase.entity : null;
          length = phrase.words.length;
        }
        if (entity != null) named.add(entity);
        if (length === 1 && (firstPerson.has(word) || /^j'\p{L}/u.test(word)) && !inDialogue(offset + start, offset + end)) {
          firstPersonMention = true;
        }
        index += length;
      }
      return { named, firstPersonMention };
    },
  };
}

function frenchTokens(text: string): { word: string; start: number; end: number }[] {
  const words = straight(text).matchAll(/[\p{L}\p{M}\p{N}_']+/gu);
  return [...words].map((match) => ({
    word: match[0].toLowerCase().normalize('NFC').replace(/'s$/u, ''),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function textWords(text: string): Set<string> {
  return new Set(
    (
      straight(text)
        .toLowerCase()
        .match(/[\p{L}\p{N}_']+/gu) ?? []
    ).map((word) => word.replace(/'s$/u, '')),
  );
}

/** The quote in the passage, matched word by word whatever the punctuation and case between; null when absent. */
export function findQuote(
  quote: string,
  passageText: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  search = nameSearchText(straight(passageText), !!lexicon.canonicalNameMatches),
): [number, number] | null {
  const canonical = lexicon.canonicalNameMatches;
  const folded = straight(quote);
  const parts = splitWords(canonical ? folded.normalize('NFC') : folded)
    .map((word) => stripChars(word, lexicon.quoteEdgeChars))
    .filter(Boolean);
  if (parts.length < 2) return null;
  const word = canonical ? '\\p{L}\\p{M}\\p{N}_' : '\\p{L}\\p{N}_';
  const body = parts.map(escapeRegExp).join(`[^${word}]+`);
  const pattern = canonical ? `(?<!${CANONICAL_WORD_CHAR})${body}(?!${CANONICAL_WORD_CHAR})` : body;
  const match = new RegExp(pattern, 'iu').exec(search.text);
  return match ? search.rawSpan(match.index, match.index + match[0].length) : null;
}

function withoutNames(quote: string, names: readonly string[], lexicon: StoryLexicon): string {
  const comparison = (value: string) => (lexicon.canonicalNameMatches ? straight(value).normalize('NFC') : straight(value));
  let text = comparison(quote);
  const unique = [...new Set(names.map(comparison))].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  for (const name of unique) text = text.replace(new RegExp(`${WORD_EDGE}${escapeRegExp(name)}(?:'s)?${WORD_EDGE}`, 'giu'), ' ');
  return text;
}

function cleanName(value: unknown): string {
  const name = typeof value === 'string' ? value : value == null ? '' : String(value as string | number);
  return name
    .replace(/\s*\([^)]*\)/gu, '')
    .replace(new RegExp(`,\\s*also${WORD_EDGE}.*$`, 'u'), '')
    .trim();
}

/**
 * Whether the quote pairs the one side it names with another cast name of the missing side's sort:
 * "Harry Murcher, him who has the Holland Grove beat" gives the beat to Murcher, whoever the model
 * filed it under, and "Hope hails also from Salt Lake City" names no church. Only for a tie between
 * a character and something else, where the other name is a person for the missing person or a
 * place, group or thing for the missing one. `unnamed` is the quote without the two sides' names; a
 * name that shares a word with the named side is that side again ("Ex libris Guliolmi Whyte").
 */
function tiesAnother(unnamed: string, missing: string, named: readonly string[], cast: TiesCast): boolean {
  const lexicon = cast.lexicon ?? ENGLISH_STORY_LEXICON;
  const person = (name: string) => cast.kindOf?.get(name) === 'character';
  const comparison = (value: string) => (lexicon.canonicalNameMatches ? straight(value).normalize('NFC') : straight(value));
  const own = nameTokens(named, lexicon);
  for (const [name, names] of cast.namesOf) {
    if (name === missing || !cast.kindOf?.has(name) || person(name) !== person(missing) || overlaps(own, nameTokens(names, lexicon))) continue;
    if (names.some((one) => new RegExp(`${WORD_EDGE}${escapeRegExp(comparison(one))}(?:'s)?${WORD_EDGE}`, 'u').test(unnamed))) return true;
  }
  return false;
}

/**
 * Whether the words right after the quote are an apposition that names others of the missing side's
 * sort and not the missing side: "the well-known Scotland Yard officials, Messrs. Lestrade and
 * Gregson" gives the Yard to those two, whoever else the paragraph names. Only a run of names counts,
 * with their titles and "and" between, closed by a stop or the paragraph's end, and only a run of
 * two or more: one name after a comma is as often the person spoken to ("of the Club, Watson").
 */
function besideAnother(after: string, missing: string, named: readonly string[], cast: TiesCast): boolean {
  const lexicon = cast.lexicon ?? ENGLISH_STORY_LEXICON;
  const opening = /^\s*[,:(\u2014\u2013]\s*/u.exec(after);
  if (!opening) return false;
  const person = (name: string) => cast.kindOf?.get(name) === 'character';
  const own = nameTokens(named, lexicon);
  const mine = new Set(nameTokens(cast.namesOf.get(missing) ?? [], lexicon));
  if (missing === cast.narrator) for (const word of lexicon.firstPersonWords) mine.add(word);
  const others = new Map<string, Set<string>>();
  for (const [name, names] of cast.namesOf) {
    const tokens = nameTokens(names, lexicon);
    if (name === missing || !cast.kindOf?.has(name) || person(name) !== person(missing) || overlaps(own, tokens)) continue;
    for (const token of tokens) others.set(token, (others.get(token) ?? new Set()).add(name));
  }
  let one: Set<string> | null = null;
  let several = false;
  const words = /([\p{L}\p{M}\p{N}_'-]+)([^\p{L}\p{M}\p{N}_]*)/uy;
  words.lastIndex = opening[0].length;
  const text = straight(after);
  for (let match = words.exec(text); match; match = words.exec(text)) {
    const word = match[1].toLowerCase().replace(/'s$/u, '');
    const gap = match[2];
    if (mine.has(word)) return false;
    const owners = others.get(word);
    if (owners) {
      const same: Set<string> = one ? new Set([...owners].filter((name) => one!.has(name))) : owners;
      if (one && same.size === 0) several = true;
      else one = same;
      if (!/^,?\s+$/u.test(gap)) return several;
    } else if (lexicon.connectives.has(word) || lexicon.honorifics.has(word) || /^\p{Lu}/u.test(match[1])) {
      // A title or an abbreviation before a name ("Mr.", "Messrs.").
      if (!/^\.?\s+$/u.test(gap)) return false;
    } else return false;
  }
  return several;
}

/**
 * Whether the quote names the owner as the maker of a titled work: a possessive right before the
 * work's name in quotation marks (Henri Murger's "Vie de Boheme") says who wrote it, not who owns it.
 */
function authored(shown: string, owner: readonly string[], work: readonly string[]): boolean {
  const either = (names: readonly string[]) => names.map((name) => escapeRegExp(straight(name).normalize('NFC'))).join('|');
  return new RegExp(`${WORD_EDGE}(?:${either(owner)})'s\\s+["'\u00ab\u2039\u201e\u201a]\\s*(?:${either(work)})${WORD_EDGE}`, 'iu').test(
    shown.normalize('NFC'),
  );
}

/**
 * Whether a role word beside a name says the tie runs the other way: "Murray, my orderly" names
 * Murray as the one who serves, so "a works_for Murray" is turned round. Read only where a
 * possessive stands before the role word and the name stands right beside it ("his private
 * secretary, Mr. Joseph Stangerson"); false when the text does not say, or says both, as it does
 * with a side on each hand of the words ("Drebber, his secretary Stangerson").
 */
function turnedByRole(
  around: string,
  roles: { a: RegExp; b: RegExp },
  ta: ReadonlySet<string>,
  tb: ReadonlySet<string>,
  lexicon: StoryLexicon,
): boolean {
  const words = frenchTokens(around);
  const wordAt = (index: number) => words[index]?.word ?? '';
  const sideOf = (word: string) => (ta.has(word) === tb.has(word) ? null : ta.has(word) ? 'a' : 'b');
  const gap = (from: number) => (words[from] && words[from + 1] ? around.slice(words[from].end, words[from + 1].start) : '');
  const spaced = (from: number) => /^\s+$/u.test(gap(from));
  const said = new Set<boolean>();
  words.forEach(({ word }, at) => {
    const role = roles.a.test(word) ? 'a' : roles.b.test(word) ? 'b' : null;
    if (!role) return;
    // The possessive stands right before the role word, or one word before it ("his private secretary").
    const owner = [at - 1, at - 2].find((index) => lexicon.pronouns.has(wordAt(index)) && spaced(index) && spaced(at - 1));
    if (owner === undefined) return;
    const before = /^,\s+$/u.test(gap(owner - 1)) ? sideOf(wordAt(owner - 1)) : null;
    let after: 'a' | 'b' | null = null;
    if (spaced(at) || (/^,\s+$/u.test(gap(at)) && lexicon.honorifics.has(wordAt(at + 1)))) {
      let next = at + 1;
      while (lexicon.honorifics.has(wordAt(next)) && /^\.?\s+$/u.test(gap(next))) next++;
      after = sideOf(wordAt(next));
    }
    if (before && after && before !== after) return;
    const holder = before ?? after;
    if (holder) said.add(holder !== role);
  });
  return said.size === 1 && said.has(true);
}

/** Python's `str.rfind(sub, 0, end)` for one character. */
function lastBefore(text: string, char: string, end: number): number {
  return end <= 0 ? -1 : text.lastIndexOf(char, end - 1);
}

/**
 * The code checks on one passage's relations: a type on the list, both names in the passage's cast
 * and different, the quote really in the passage, and both sides named in the quote, in its
 * paragraph or the one before, or one there and the other within `TIE_WINDOW` characters before it.
 * A place of work must be named with its worker in the quote or those two paragraphs ("Here in
 * London", said a page after the speaker's name, employs nobody). In a first-person passage, "I" and
 * "my" name its narrator. A family tie by birth needs a family
 * word in its quote besides the names, or a possessive before a kin title; a marriage or betrothal
 * needs one only where the quote uses a kin title. A tie between a character and something else is
 * dropped when its quote, or a run of names right after it, gives the one side it names to another
 * name. An `owns` is dropped when its quote names the owner as the maker of a titled work. Where the
 * lexicon has `tieCues`, the quote must hold a word for the type, and a role word beside a name
 * turns a tie that runs the wrong way round.
 */
export function checkTies(
  relations: readonly unknown[],
  passage: Pick<StoryPassage, 'id' | 'text'>,
  cast: TiesCast,
  placement: Readonly<Record<string, number>>,
): StoryTiesResult {
  const text = passage.text;
  const lexicon = cast.lexicon ?? ENGLISH_STORY_LEXICON;
  const kept: StoryTie[] = [];
  const dropped: StoryDroppedTie[] = [];
  const tieCues = lexicon.tieCues;
  const isCharacter = (name: string) => cast.kindOf?.get(name) === 'character';
  const french = lexicon.canonicalNameMatches ? frenchTieEvidence(cast, placement, lexicon) : undefined;
  const frenchNarrator = french && cast.narrator ? french.resolve(cast.narrator)?.entity : undefined;
  const search = nameSearchText(straight(text), !!lexicon.canonicalNameMatches);
  const dialogue = frenchNarrator === undefined ? [] : [...text.matchAll(lexicon.dialogue)];
  const inDialogue = (start: number, end: number) => dialogue.some((match) => match.index < end && start < match.index + match[0].length);
  for (const item of relations) {
    const relation = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const aName = cleanName(relation.a);
    const bName = cleanName(relation.b);
    let aOwner = french?.resolve(aName);
    let bOwner = french?.resolve(bName);
    let a = french ? aOwner?.name : cast.lookup.get(nameKey(aName));
    let b = french ? bOwner?.name : cast.lookup.get(nameKey(bName));
    const type = (typeof relation.type === 'string' ? relation.type : relation.type == null ? '' : String(relation.type as string))
      .split(':')
      .at(-1)!
      .trim()
      .toLowerCase();
    const quote = typeof relation.quote === 'string' ? relation.quote : '';
    const span = findQuote(quote, text, lexicon, search);
    let reason: StoryTieDropReason | null = null;
    let turned = false;
    let evidence: StoryTie['evidence'] | null = null;
    if (!storyGuideTieType(type)) reason = 'type not on the list';
    else if (!a || !b) reason = 'name not in the cast';
    else if (french && aOwner && bOwner ? french.sameEntity(aOwner.entity, bOwner.entity) : a === b) reason = 'points at itself';
    else if (!span) reason = 'quote not in the passage';
    else {
      const p0 = lastBefore(text, '\n', Math.max(0, lastBefore(text, '\n', span[0]))) + 1;
      const p1 = text.indexOf('\n', span[1]);
      const paragraphEnd = p1 >= 0 ? p1 : text.length;
      const namesA = aOwner?.names ?? cast.namesOf.get(a)!;
      const namesB = bOwner?.names ?? cast.namesOf.get(b)!;
      let mentioned: (start: number, end: number) => [boolean, boolean];
      if (french && aOwner && bOwner) {
        const idA = aOwner.entity;
        const idB = bOwner.entity;
        mentioned = (start, end) => {
          const { named, firstPersonMention } = french.evidence(text.slice(start, end), start, inDialogue);
          const present = (entity: number) =>
            named.has(entity) || (frenchNarrator !== undefined && firstPersonMention && french.sameEntity(entity, frenchNarrator));
          return [present(idA), present(idB)];
        };
      } else {
        const ta = nameTokens(namesA, lexicon);
        const tb = nameTokens(namesB, lexicon);
        const me = cast.narrator && cast.namesOf.has(cast.narrator) ? nameTokens(cast.namesOf.get(cast.narrator)!, lexicon) : new Set<string>();
        const firstPerson = (tokens: Set<string>) => (overlaps(me, tokens) ? new Set([...tokens, ...lexicon.firstPersonWords]) : tokens);
        const inA = namedBy(firstPerson(ta), lexicon.nameInflection);
        const inB = namedBy(firstPerson(tb), lexicon.nameInflection);
        mentioned = (start, end) => {
          const words = textWords(text.slice(start, end));
          return [inA(words), inB(words)];
        };
        const roles = tieCues?.holder[type as StoryGuideTieType];
        const lineStart = lastBefore(text, '\n', span[0]) + 1;
        const around = text.slice(Math.max(lineStart, span[0] - TIE_ROLE_REACH), Math.min(paragraphEnd, span[1] + TIE_ROLE_REACH));
        turned = !!roles && turnedByRole(around, roles, ta, tb, lexicon);
      }
      const [quotedA, quotedB] = mentioned(span[0], span[1]);
      if (quotedA && quotedB) evidence = 'quote';
      else {
        const [paragraphA, paragraphB] = mentioned(p0, paragraphEnd);
        if (paragraphA && paragraphB) evidence = 'paragraph';
        else {
          const [nearbyA, nearbyB] = mentioned(Math.max(0, span[0] - TIE_WINDOW), paragraphEnd);
          const workplace = type === 'works_for' && cast.kindOf?.get(b) === 'place';
          if (!workplace && ((paragraphA && nearbyB) || (paragraphB && nearbyA))) evidence = 'nearby';
          else reason = 'a side is not named near the quote';
        }
      }
      const rawQuote = text.slice(span[0], span[1]);
      const shown = lexicon.canonicalNameMatches ? straight(rawQuote).normalize('NFC') : straight(rawQuote);
      const unnamed = withoutNames(shown, [...namesA, ...namesB], lexicon);
      const family = storyGuideTieType(type)!.group === 'family';
      const cue = tieCues?.cue[type as StoryGuideTieType];
      const unstated = family && !lexicon.familyWords.test(unnamed) && !lexicon.possessiveKin.test(shown);
      const titled = lexicon.kinTitle.test(shown);
      if (!reason) {
        if (unstated && titled) reason = 'family only by a title';
        else if (unstated && !BY_MARRIAGE.has(type)) reason = 'no family word in the quote';
        else if (cue && !cue.test(unnamed)) reason = 'type not shown by the quote';
        else if (type === 'owns' && WORK_KINDS.has(cast.kindOf?.get(b) ?? '') && authored(shown, namesA, namesB)) {
          reason = 'type not shown by the quote';
        } else if (quotedA !== quotedB && isCharacter(a) !== isCharacter(b)) {
          const missing = quotedA ? b : a;
          const named = quotedA ? namesA : namesB;
          if (tiesAnother(unnamed, missing, named, cast) || besideAnother(text.slice(span[1], paragraphEnd), missing, named, cast)) {
            reason = 'the quote ties another name';
          }
        }
      }
    }
    const elder = lexicon.elderTitle[type as StoryGuideTieType];
    const hasElderTitle = (names: readonly string[]) =>
      names.some((name) => elder?.test(lexicon.canonicalNameMatches ? name.normalize('NFC') : name));
    const elderFirst =
      elder && a && b && hasElderTitle(bOwner?.names ?? cast.namesOf.get(b)!) && !hasElderTitle(aOwner?.names ?? cast.namesOf.get(a)!);
    if (!reason && a && b && (elderFirst || (turned && !elder))) {
      [a, b] = [b, a];
      [aOwner, bOwner] = [bOwner, aOwner];
    }
    if (reason || !a || !b || !span || !evidence) {
      dropped.push({ a: a ?? cleanName(relation.a), type, b: b ?? cleanName(relation.b), quote, reason: reason ?? 'name not in the cast' });
      continue;
    }
    const at: PassageSpan = { passage: passage.id, offset: span[0], text: text.slice(span[0], span[1]) };
    kept.push({
      a,
      type: type as StoryGuideTieType,
      b,
      aEntity: aOwner?.entity ?? entityOf(a, cast, placement),
      bEntity: bOwner?.entity ?? entityOf(b, cast, placement),
      quote: at,
      evidence,
    });
  }
  return { passage: passage.id, narrator: cast.narrator, kept, dropped };
}

function entityOf(name: string, cast: TiesCast, placement: Readonly<Record<string, number>>): number {
  return placement[nameKey(name)] ?? cast.filled!.entity;
}

function overlaps(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const item of a) if (b.has(item)) return true;
  return false;
}

/** Whether words name a side: one of its tokens as a word, or with a case ending where names inflect ("bokát" for "boka"). */
function namedBy(tokens: ReadonlySet<string>, inflection: StoryLexicon['nameInflection']): (words: ReadonlySet<string>) => boolean {
  if (!inflection) return (words) => overlaps(tokens, words);
  const patterns = [...tokens].filter((token) => token.length >= 3).map((token) => new RegExp(`^${inflection(escapeRegExp(token))}$`, 'u'));
  return (words) => {
    if (overlaps(tokens, words)) return true;
    for (const word of words) if (patterns.some((pattern) => pattern.test(word))) return true;
    return false;
  };
}

/** A tie placed on the cast: `a` and `b` are the keys a payload names. */
export interface PlacedTie {
  a: string;
  type: StoryGuideTieType;
  b: string;
  quote: PassageSpan;
  /** Reading order of the quote's passage. */
  order: number;
}

export interface ShippedTie {
  a: string;
  type: StoryGuideTieType;
  b: string;
  /** The first quote, then every other in reading order. */
  quotes: PassageSpan[];
  count: number;
}

export type TieShipDropReason =
  'reversed family link' | 'kind' | 'vague duplicate of a family tie' | 'owns a relative' | 'another blood tie between the same two';

/** The kinds a titled work has. */
const WORK_KINDS: ReadonlySet<string> = new Set(['object', 'idea']);
const DIRECTED_FAMILY: ReadonlySet<string> = new Set(['parent_of', 'grandparent_of', 'aunt_or_uncle_of']);
const BY_MARRIAGE: ReadonlySet<string> = new Set(['spouse_of', 'betrothed_to']);
const SPECIFIC_FAMILY: ReadonlySet<string> = new Set([...DIRECTED_FAMILY, 'sibling_of', ...BY_MARRIAGE, 'cousin_of']);
/** Two people are one of these to each other, never two. */
const BLOOD_FAMILY: readonly string[] = [...DIRECTED_FAMILY, 'sibling_of'];

/**
 * The book's ties from every passage's, for assemble: one per (a, type, b), the sides of a symmetric
 * type in key order, with its quotes and count. Dropped: a directed family tie also found the other
 * way at least as often, sides of kinds the type does not allow, a `relative_of` beside a more
 * specific family tie between the same two, an `owns` between two people the book also ties by family or
 * love ("she's mine", "John Ferrier's property"), and the weaker of two blood ties between the same
 * two (parent and sibling at once): the one with fewer quotes, or the later one when they draw.
 */
export function shipTies(
  ties: readonly PlacedTie[],
  kindOf: (key: string) => StoryGuideEntityKind | undefined,
): { kept: ShippedTie[]; dropped: (ShippedTie & { reason: TieShipDropReason })[] } {
  const byKey = new Map<string, ShippedTie>();
  for (const tie of [...ties].sort((x, y) => x.order - y.order || x.quote.offset - y.quote.offset)) {
    let { a, b } = tie;
    if (a === b) continue;
    if (storyGuideTieType(tie.type)?.symmetric && a > b) [a, b] = [b, a];
    const key = `${a}|${tie.type}|${b}`;
    const found = byKey.get(key);
    if (found) {
      found.quotes.push(tie.quote);
      found.count++;
    } else byKey.set(key, { a, type: tie.type, b, quotes: [tie.quote], count: 1 });
  }
  const has = (a: string, type: string, b: string) => byKey.get(`${a}|${type}|${b}`);
  const either = (tie: ShippedTie, type: string) => has(tie.a, type, tie.b) ?? has(tie.b, type, tie.a);
  const place = new Map([...byKey.values()].map((tie, index) => [tie, index]));
  const closeTypes = STORY_GUIDE_TIE_TYPES.filter((info) => info.group === 'family' || info.group === 'love').map((info) => info.type);
  const fits = (tie: ShippedTie) => {
    const info = storyGuideTieType(tie.type)!;
    const kindA = kindOf(tie.a);
    const kindB = kindOf(tie.b);
    return !!kindA && !!kindB && info.from.includes(kindA) && info.to.includes(kindB);
  };
  const kept: ShippedTie[] = [];
  const dropped: (ShippedTie & { reason: TieShipDropReason })[] = [];
  for (const tie of byKey.values()) {
    const reverse = DIRECTED_FAMILY.has(tie.type) ? has(tie.b, tie.type, tie.a) : undefined;
    let reason: TieShipDropReason | null = null;
    if (reverse && reverse.count >= tie.count) reason = 'reversed family link';
    else if (!fits(tie)) reason = 'kind';
    else if (tie.type === 'relative_of' && [...SPECIFIC_FAMILY].some((type) => either(tie, type))) {
      reason = 'vague duplicate of a family tie';
    } else if (
      tie.type === 'owns' &&
      closeTypes.some((type) => {
        const close = either(tie, type);
        return close && fits(close);
      })
    ) {
      reason = 'owns a relative';
    } else if (
      BLOOD_FAMILY.includes(tie.type) &&
      BLOOD_FAMILY.some((type) => {
        const other = type === tie.type ? undefined : either(tie, type);
        return other && (other.count > tie.count || (other.count === tie.count && place.get(other)! < place.get(tie)!));
      })
    ) {
      reason = 'another blood tie between the same two';
    }
    if (reason) dropped.push({ ...tie, reason });
    else kept.push(tie);
  }
  return { kept, dropped };
}

/** `ties`: each passage's typed ties with quotes, on the fast slot, passages in parallel. */
export function tiesAiStep(): AiStep<StoryGuideSubject> {
  // Every unit reads the same fill; work it out once per review result.
  const fills = new WeakMap<object, Map<string, FilledNarrator>>();
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const text = textResult(ctx);
    const passage = passageById(text, id);
    const names = namesResults(ctx);
    const merge = mergeResult(ctx);
    const review = reviewResult(ctx);
    let fill = fills.get(review);
    const lexicon = storyLexicon(ctx.subject.text.language);
    if (!fill) fills.set(review, (fill = narratorFill(text.passages, names, merge, review, lexicon)));
    const own = names.get(id) ?? { passage: id, chapter: passage.chapter, part: passage.part, narrator: null, entries: [] };
    return { passage, cast: tiesCast(own, passage.text, fill.get(id), lexicon), placement: merge.placement[id] ?? {} };
  };
  return {
    id: 'ties',
    version: 6,
    slot: 'fast',
    dependsOn: ['text', 'names', 'merge', 'review'],
    units: (ctx) => passagesWithCast(textResult(ctx), namesResults(ctx)).map((passage) => ({ id: passage.id })),
    fingerprint: (ctx, unit) => {
      const { passage, cast } = prepare(ctx, unit.id);
      const request = tiesRequest(passage.text, cast);
      return cast.lexicon?.language === 'fr'
        ? hashOf('ties', request.system, request.user, request.schema, 'fr-validation-5')
        : hashOf('ties', request.system, request.user, request.schema);
    },
    async run(ctx, unit) {
      const { passage, cast, placement } = prepare(ctx, unit.id);
      // A tie needs two different names from the list.
      if (cast.lines.length < 2) return checkTies([], passage, cast, placement);
      const shared = sharingSystem(ctx, passagesWithCast(textResult(ctx), namesResults(ctx)).length);
      const answers = await splitWhileTooLong(passage.text, (part) => askForJson(shared, tiesRequest(part, cast), readTiesAnswer, 'relations'));
      return checkTies(answers.flat(), passage, cast, placement);
    },
  };
}

/** Passages whose names step finished; one left out has no cast to tie. */
function passagesWithCast(text: TextStepResult, names: ReadonlyMap<string, StoryNamesResult>): StoryPassage[] {
  return text.passages.filter((passage) => names.has(passage.id));
}
