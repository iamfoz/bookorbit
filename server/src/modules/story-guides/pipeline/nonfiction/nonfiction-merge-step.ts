import { STORY_GUIDE_SUBKIND_KINDS, type StoryGuideSubkind } from '@bookorbit/types';

import type { AiStep } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { entityKind } from '../merge-step';
import { WORD_CHAR, escapeRegExp, mostCommon, nameKey, namePattern, ownWords, splitWords, startsUpper } from '../name-text';
import { namesResults, passageOrder, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { PassageSpan, StoryMergedEntity, StoryNameEntry, StoryNamesResult } from '../story-guide.types';
import type { StoryPassage } from '../text-step';
import { nonFictionCastLexicon, withTitleForms, type NonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { nonFictionLexicon } from './nonfiction-lexicon';
import {
  descriptionsAgree,
  distinctNames,
  mergeNamesakes,
  oneNameTwoSpellings,
  united,
  withoutOthersNames,
  type NamesakeGroup,
} from './nonfiction-namesakes';
import { beforeNoun, capitalisedInside, sentenceStart, termMarks, trimName, type Occurrence } from './nonfiction-names-step';
import {
  IDEA_LIKE_SUBKINDS,
  type NonFictionApartPair,
  type NonFictionMergeResult,
  type NonFictionNameEntry,
  type NonFictionSplit,
} from './nonfiction.types';

type Described = StoryNameEntry & Partial<Pick<NonFictionNameEntry, 'subkind' | 'definition'>>;

/** Why an idea entry is in the cast; `proposed` when nothing speaks for it but the passage's own list. */
export type NonFictionSalience = 'defined' | 'marked' | 'recurs' | 'discussed' | 'proposed';
export type NonFictionCastDropReason =
  'one-letter' | 'bare-adjective' | 'list-member' | 'named-thing' | 'plain-vessel' | 'common-word' | 'over-quota' | 'figure-label' | 'imprint';

/** `merge` for non-fiction, with what the cast checks joined and left out. */
export interface NonFictionCastMergeResult extends NonFictionMergeResult {
  /** Why each term, concept, substance and piece of apparatus is kept, by entity id. */
  salience: Record<number, NonFictionSalience>;
  /** Those left out of the cast. */
  dropped: { name: string; subkind: StoryGuideSubkind; passages: string[]; reason: NonFictionCastDropReason }[];
  /** Entries joined to another whose name is the same wording or the same name in another spelling, or that is also called so. */
  joined: { name: string; into: string }[];
  /** Entries that go by a shorter name than the one first met. */
  renamed: { from: string; to: string }[];
  /** People of one first name kept apart, by entity id. */
  apart: NonFictionApartPair[];
  /** People called by a first name others have who stay entries of their own, with those others. */
  split: NonFictionSplit[];
  /** The name the book writes for an entity whose `name` was made longer to tell it from another. */
  plainNames: Record<number, string>;
}

/** An entry is discussed, not just mentioned, when one passage names it this often. */
export const SALIENT_MENTIONS = 2;
/** A term recurs when this many passages list it, or write it when it is of several words or has a hyphen. */
export const SALIENT_PASSAGES = 2;
/** A plain word one passage lists once is a common one when this share of the passages write it, and at least so many. */
export const COMMON_SHARE = 0.1;
export const COMMON_PASSAGES = 4;
/** It is an idea of the book all the same when this share of the passages, and at least two, write it more than once. */
export const PLAIN_WORD_SHARE = 0.05;
/** A one-word name is an adjective when at least this share of its uses stand before a noun. */
export const ADJECTIVE_SHARE = 0.8;
/** A sentence with this many of its passage's ideas only lists them: a passage is asked for about so many ideas its argument turns on. */
export const LIST_MEMBERS = 8;
/**
 * Past this many ideas in one passage, or this many substances and pieces of apparatus, the least used with nothing to
 * speak for them go. The two are counted apart, as a passage
 * is asked for about eight substances and pieces of apparatus, and for about eight ideas with about four more named or unfamiliar words.
 */
export const PASSAGE_IDEAS = 12;
/**
 * An entry goes by the plain part of its name when the book writes the part alone at least this many
 * times as often: the long form is then at most a quarter of the uses, so the part is the usual name
 * and not a short form taken up now and then.
 */
export const PLAIN_NAME_LEAD = 3;

/** A plain vessel is what the book is about when this share of the passages, and at least so many, list it. */
export const VESSEL_SHARE = 0.25;
export const VESSEL_PASSAGES = 3;

/** A printer's or publisher's line is at most this long, and one of the book's first or last few lines. */
export const IMPRINT_MAX_CHARS = 120;
export const IMPRINT_OPENING_LINES = 12;
export const IMPRINT_CLOSING_LINES = 4;
/** A line of the title page is in capitals when this share of its letters are: a dedication may have run into it. */
const TITLE_CAPITALS_SHARE = 0.8;

/** Of the subkinds one thing is filed under, these say more than a concept or term does. */
const FINER_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['substance', 'apparatus']);
const CONCRETE_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set([...FINER_SUBKINDS, 'experiment']);
/** Whose name an idea or a substance may share without being the same. */
const NAMED_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['person', 'place', 'organisation', 'school']);
const PLACED_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['place', 'organisation']);
const DROPPED: ReadonlySet<string> = new Set<NonFictionCastDropReason>([
  'one-letter',
  'bare-adjective',
  'list-member',
  'named-thing',
  'plain-vessel',
  'common-word',
  'over-quota',
  'figure-label',
  'imprint',
]);

function isDrop(verdict: NonFictionSalience | NonFictionCastDropReason | undefined): verdict is NonFictionCastDropReason {
  return verdict !== undefined && DROPPED.has(verdict);
}

function nameWords(name: string): string[] {
  return nameKey(name)
    .split(/[^\p{L}\p{N}'-]+/u)
    .filter(Boolean);
}

/**
 * A name as two wordings of one term are compared: without case, hyphens, spaces and articles, and
 * with "X of Y" read as "Y X", so that a hyphen is a space or nothing. Word order otherwise stays:
 * "philosophy of history" and "history of philosophy" differ. Unless `exact`, a name of several words
 * or with a hyphen is also compared without a possessive before its last word and without the regular
 * plural of that word, its head. One word alone says too little: "well" and "Wells".
 */
export function wordingKey(name: string, cast: NonFictionCastLexicon, exact = false): string {
  const words = nameWords(name)
    .filter((word) => !cast.articles.has(word))
    .flatMap((word) => word.split('-').filter((part, index) => part && (index === 0 || !cast.articles.has(part))));
  const turns = words.flatMap((word, index) => (cast.genitive.has(word) ? [index] : []));
  const [at] = turns;
  const ordered = turns.length === 1 && at > 0 && at < words.length - 1 ? [...words.slice(at + 1), ...words.slice(0, at)] : words;
  if (exact || ordered.length < 2) return ordered.join('');
  const head = ordered.at(-1)!;
  const owners = ordered.slice(0, -1).map((word) => (cast.possessive ? word.replace(cast.possessive, '') : word));
  return [...owners, cast.regularPlural && !cast.ownPlurals.has(head) ? head.replace(cast.regularPlural, '') : head].join('');
}

/**
 * A term as any passage may write it: in any case, with another small word where it has one
 * ("experiments of living"), and with or without its hyphens.
 */
function recurringPattern(name: string, cast: NonFictionCastLexicon, endings: string): RegExp | null {
  const words = nameWords(name);
  if (words.length === 0) return null;
  const written = (word: string) => word.split('-').map(escapeRegExp).join('[-\\s]?');
  const body = words.map((word, index) => (index > 0 && cast.functionWords.has(word) ? `${WORD_CHAR}{1,7}` : written(word))).join('\\s+');
  return new RegExp(`(?<!${WORD_CHAR})${body}${endings ? `(?:${endings})?` : ''}(?!${WORD_CHAR})`, 'giu');
}

/** Whether a name is one word without a hyphen, which a book uses in passing far more often than a term of its own making. */
function plainWord(name: string): boolean {
  return nameWords(name).length === 1 && !name.trim().slice(1, -1).includes('-');
}

/** The first run of letters of a name, in lower case: a cheap test before a pattern is run on a passage. */
function firstLetters(name: string): string {
  return name.toLowerCase().match(/\p{L}+/u)?.[0] ?? '';
}

/**
 * How an idea of one word stands to one named by a phrase: `part` when the phrase has the word
 * ("liberty" and "individual liberty"), so that it names a kind of the idea and never the idea
 * itself, or `other`. Null for two words or two phrases.
 */
export function wordBesidePhrase(a: string, b: string, cast: NonFictionCastLexicon): 'part' | 'other' | null {
  const words = (name: string) =>
    nameKey(name)
      .split(/[^\p{L}\p{N}'-]+/u)
      .filter((word) => word && !cast.articles.has(word));
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  if (short.length !== 1 || long.length < 2) return null;
  return long.includes(short[0]) ? 'part' : 'other';
}

/**
 * The entries without another name that would join an idea of one word to a phrase that has the
 * word: a passage that calls "individual liberty" just "liberty" does not make the two one idea
 * where the book also has an entry of that other name.
 */
function apartFromPhrases(
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  cast: NonFictionCastLexicon,
): ReadonlyMap<string, StoryNamesResult> {
  const isIdea = (entry: Described) => !!entry.subkind && IDEA_LIKE_SUBKINDS.has(entry.subkind);
  const own = new Set(passages.flatMap(({ id }) => (names.get(id)?.entries ?? []).filter(isIdea).map((entry) => nameKey(entry.name))));
  const joins = (entry: Described, alias: string) => own.has(nameKey(alias)) && wordBesidePhrase(entry.name, alias, cast) === 'part';
  const kept = (entry: Described) => (isIdea(entry) ? { ...entry, aliases: entry.aliases.filter((alias) => !joins(entry, alias)) } : entry);
  return new Map([...names].map(([id, result]) => [id, { ...result, entries: result.entries.map(kept) }]));
}

/**
 * The entry under the name it is known by: a label of a figure ("Fig. 3") gives way to another name
 * of the entry, and the plural title of a list of people ("Professors Hale" of "Professors Hale and
 * Marsh") to the name without it. Null for a label with no other name, which names nothing. A law can
 * be a table ("Table VIII"), and `isThing` tells a name that the book uses as a thing's own.
 */
function properlyNamed(entry: Described, cast: NonFictionCastLexicon, isThing: (name: string) => boolean): Described | null {
  const label = (name: string) => entry.subkind !== 'law' && !!cast.figureLabel?.test(name.trim()) && !isThing(name);
  /** "The figure" is no more of a name than its number. */
  const real = (name: string) =>
    !label(name) &&
    !label(
      `${splitWords(name)
        .filter((word) => !cast.articles.has(word.toLowerCase()))
        .join(' ')} 1`,
    );
  const at = { ...entry.at };
  const untitled = (name: string): string => {
    const [first, ...rest] = splitWords(name);
    if (rest.length === 0 || entry.kind !== 'character' || !cast.pluralTitles.has(nameKey(first))) return name;
    const short = rest.join(' ');
    const span = entry.at[name];
    const from = span ? span.text.indexOf(rest[0]) : -1;
    if (from >= 0) at[short] ??= { ...span, offset: span.offset + from, text: span.text.slice(from) };
    return at[short] ? short : name;
  };
  const names = [entry.name, ...entry.aliases];
  const name = label(entry.name) ? names.find(real) : entry.name;
  if (name === undefined) return null;
  const [own, ...others] = [...new Set([name, ...names.filter((other) => other !== name && other !== entry.name)].map(untitled))];
  return own === entry.name && others.length === entry.aliases.length && others.every((other, index) => other === entry.aliases[index])
    ? entry
    : { ...entry, name: own, aliases: others.filter((other) => nameKey(other) !== nameKey(own)), at };
}

function inCapitals(line: string): boolean {
  const letters = line.match(/\p{Lu}|\p{Ll}/gu) ?? [];
  return letters.filter((letter) => startsUpper(letter)).length >= letters.length * TITLE_CAPITALS_SHARE;
}

/** Where the lines of a book stand that say who printed or published it, by passage. */
function imprintLines(passages: readonly StoryPassage[], cast: NonFictionCastLexicon): { passage: string; at: Occurrence }[] {
  const { imprint } = cast;
  if (!imprint) return [];
  return [...new Set([passages[0], passages.at(-1)])].flatMap((passage) => {
    if (!passage) return [];
    let end = -1;
    const lines = passage.text.split('\n').map((text) => {
      const start = end + 1;
      end = start + text.length;
      return { text: text.trim(), at: [start, end] as Occurrence };
    });
    const near = lines.filter(
      (_, index) =>
        (passage === passages[0] && index < IMPRINT_OPENING_LINES) || (passage === passages.at(-1) && index >= lines.length - IMPRINT_CLOSING_LINES),
    );
    const form = near.map(({ text }) => {
      if (text.length > IMPRINT_MAX_CHARS || !imprint.plain.test(text)) return null;
      if (imprint.firm.test(text)) return 'sure';
      return imprint.made.test(text) ? (imprint.sure.test(text) ? 'sure' : 'made') : null;
    });
    // "Printed in" a town can head a chapter; beside another such line it is the printer's.
    return near
      .filter((_, index) => form[index] === 'sure' || (form[index] === 'made' && (form[index - 1] === 'sure' || form[index + 1] === 'sure')))
      .map(({ at }) => ({ passage: passage.id, at }));
  });
}

/**
 * Whether an entry is called as someone or something else is and must not join it: a work named
 * after an idea or event ("Government", "French Revolution") or a ship named after a person, and a
 * place or body whose name a passage lists beside a person who goes by it ("Hartley" and "Sir
 * Edwin Hartley"). A substance or piece of apparatus called as a person, place or body is
 * ("silvanus", "Silvanus") is kept with the ideas of its name.
 */
function calledAsAnother(names: ReadonlyMap<string, StoryNamesResult>): (entry: Described) => NamesakeGroup | null {
  const stuff = new Set<string>();
  const named = new Set<string>();
  const others = new Set<string>();
  const people = new Set<string>();
  const beside = new Set<string>();
  const lists = [...names.values()].map((result) => result.entries as Described[]);
  const called = new Map<string, Set<string>>();
  for (const entry of lists.flat()) {
    if (entry.subkind !== 'work') others.add(nameKey(entry.name));
    if (FINER_SUBKINDS.has(entry.subkind!)) stuff.add(nameKey(entry.name));
    if (NAMED_SUBKINDS.has(entry.subkind!)) named.add(nameKey(entry.name));
    if (entry.subkind !== 'person') continue;
    const key = nameKey(entry.name);
    for (const name of [entry.name, ...entry.aliases]) people.add(nameKey(name));
    called.set(key, new Set([...(called.get(key) ?? []), ...entry.aliases.map(nameKey)]));
  }
  for (const list of lists) {
    const aliases = new Set(list.flatMap((entry) => [...(entry.subkind === 'person' ? (called.get(nameKey(entry.name)) ?? []) : [])]));
    for (const entry of list) if (PLACED_SUBKINDS.has(entry.subkind!) && aliases.has(nameKey(entry.name))) beside.add(nameKey(entry.name));
  }
  return (entry) => {
    const key = nameKey(entry.name);
    if (IDEA_LIKE_SUBKINDS.has(entry.subkind!)) return stuff.has(key) && named.has(key) ? 'idea' : null;
    const apart =
      entry.subkind === 'work'
        ? others.has(key) || [entry.name, ...entry.aliases].some((name) => people.has(nameKey(name)))
        : PLACED_SUBKINDS.has(entry.subkind!) && beside.has(key);
    return apart ? 'work' : null;
  };
}

/**
 * The subkind most passages gave an entity. What one passage files as a concept another files as a
 * term, a substance or apparatus, so these count as one against any other kind; among them a tie
 * goes to the finer one, and else to the first.
 */
function mostGiven(entity: StoryMergedEntity, given: readonly StoryGuideSubkind[]): StoryGuideSubkind | undefined {
  const sort = (item: StoryGuideSubkind) => (IDEA_LIKE_SUBKINDS.has(item) ? 'idea' : STORY_GUIDE_SUBKIND_KINDS[item]);
  const most = mostCommon(given.map(sort)) ?? entityKind(entity);
  const own = given.filter((item) => sort(item) === most);
  if (most !== 'idea') return mostCommon(own);
  return mostCommon([...own].sort((a, b) => Number(FINER_SUBKINDS.has(b)) - Number(FINER_SUBKINDS.has(a))));
}

/** Whether a name is a part of another, as whole words in a row; a hyphen parts words too. */
function partOfName(part: string, name: string): boolean {
  const words = (text: string) => ` ${(nameKey(text).match(/[\p{L}\p{N}']+/gu) ?? []).join(' ')} `;
  return words(part) !== words(name) && words(part).trim() !== '' && words(name).includes(words(part));
}

/** Finds the uses of a name in a passage, as whole words in any case. */
function nameFinder(passages: readonly StoryPassage[]): (name: string, passage: string) => Occurrence[] {
  const texts = new Map(passages.map(({ id, text }) => [id, { text, lower: text.toLowerCase() }]));
  return (name, passage) => {
    const { text, lower } = texts.get(passage)!;
    if (!lower.includes(firstLetters(name))) return [];
    return [...text.matchAll(namePattern(name, null, 'giu'))].map((match): Occurrence => [match.index, match.index + match[0].length]);
  };
}

/** What counts how often the book writes a name outside any longer one of `names` that has it. */
export function writtenAloneIn(passages: readonly StoryPassage[], names: Iterable<string>, found = nameFinder(passages)): (name: string) => number {
  const all = [...new Set(names)];
  return (name) => {
    const longer = all.filter((other) => partOfName(name, other));
    return passages.reduce((sum, { id }) => {
      const around = longer.flatMap((other) => found(other, id));
      return sum + found(name, id).filter(([start, end]) => !around.some((span) => span[0] <= start && end <= span[1])).length;
    }, 0);
  };
}

/**
 * Whether a name says no more than a plain vessel or fitting and what it is made of ("jar", "glass tubes"); a shape or
 * size counts as plain only where `shapes` lets it.
 */
export function plainVessel(name: string, cast: NonFictionCastLexicon, shapes = false): boolean {
  const own = nameWords(name).flatMap((word) => {
    const whole = word.replace(/-/g, '');
    return cast.vessels.has(whole) || cast.vesselMaterials.has(whole) ? [whole] : word.split('-').filter(Boolean);
  });
  const plain = (word: string) => cast.vessels.has(word) || cast.vesselMaterials.has(word) || (shapes && cast.vesselShapes.has(word));
  return own.some((word) => cast.vessels.has(word)) && own.every(plain);
}

/**
 * The cast of a non-fiction book from its passages' entries. The story merge joins entries that
 * share a name, with a work kept apart from anything else of its name and with people who share a
 * first name kept apart unless the passages show them to be one (see `mergeNamesakes`). Entries
 * whose names are one wording but for case, a hyphen, an article or "X of Y" for "Y X" are joined
 * too when they are of one kind, people excepted, concepts, terms, substances and apparatus counting as
 * one kind, with a work of that wording that nothing marks as a title, and so are names of several words that differ by a
 * letter (see `oneNameTwoSpellings`) or a hyphen. Each entity gets the subkind most of its entries
 * gave (see `mostGiven`), its kind the one that is filed under, and the places the book defines
 * it, in reading order.
 *
 * An entry one of whose descriptions says that it is also called as another idea or substance is joins that
 * one. One of these goes by the plain part of its name when passages list it so and the book mostly
 * writes that.
 *
 * A term, concept, substance or apparatus a passage lists stays, unless the book does not define it and its shape or use
 * shows that it names no idea: a single letter, an adjective, one of a sentence's long list, a
 * thing of a sort whose members are only listed (a coin, a month, a horse), a plain vessel or fitting
 * (see `plainVessel`) that has no name of its own and is not what the book is about, or a plain word that
 * one passage lists and names once and many write in passing. In a passage that lists far more ideas
 * than it was asked for, those with nothing to speak for them go until it is near that number, the
 * least used first. What is left out is listed in `dropped`.
 * People, bodies, places, works and events are all kept, but for an entry that is only the label of a
 * figure, whatever it was filed as, and for a place or body the book names nowhere but in its
 * printer's or publisher's line (see `imprintLines`).
 */
export function mergeNonFictionNames(
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  lexicon?: StoryLexicon,
  language: string | null | undefined = lexicon?.language,
): NonFictionCastMergeResult {
  const words = nonFictionLexicon(language);
  const cast = nonFictionCastLexicon(language);
  const titledLexicon = withTitleForms(lexicon ?? ENGLISH_STORY_LEXICON, cast);
  const dropped: NonFictionCastMergeResult['dropped'] = [];
  const found = nameFinder(passages);
  const things = new Map<string, boolean>();
  /** Whether a name like "Plate 43" is used anywhere as more than a pointer to a figure or its caption. */
  const isThing = (name: string): boolean => {
    if (!cast.figureOrThing?.test(name.trim())) return false;
    const key = nameKey(name);
    const known = things.get(key);
    if (known !== undefined) return known;
    const thing = passages.some(({ id, text }) =>
      found(name, id).some(([start, end]) => {
        const [line] = text.slice(end).split('\n');
        const before = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
        return !cast.figurePointer!.before.test(before) && !cast.figurePointer!.after.test(line);
      }),
    );
    things.set(key, thing);
    return thing;
  };
  /** The entries known by another name than the one their passage wrote, which its ties still use. */
  const known: { passage: string; written: string; name: string }[] = [];
  const named = new Map<string, StoryNamesResult>();
  for (const { id } of passages) {
    const result = names.get(id);
    if (!result) continue;
    const own = (result.entries as Described[]).flatMap((entry) => {
      const proper = properlyNamed(entry, cast, isThing);
      if (proper && proper.name !== entry.name) known.push({ passage: id, written: entry.name, name: proper.name });
      if (proper) return [proper];
      const label = dropped.find((item) => nameKey(item.name) === nameKey(entry.name));
      if (label) label.passages.push(id);
      else dropped.push({ name: entry.name, subkind: entry.subkind!, passages: [id], reason: 'figure-label' });
      return [];
    });
    named.set(id, { ...result, entries: own });
  }
  const entries = withoutOthersNames(passages, apartFromPhrases(passages, named, cast), titledLexicon, cast);
  const merged = mergeNamesakes(passages, entries, calledAsAnother(entries), titledLexicon, cast);
  for (const { passage, written, name } of known) {
    const placed = merged.placement[passage];
    if (placed?.[nameKey(name)] !== undefined) placed[nameKey(written)] ??= placed[nameKey(name)];
  }
  const order = passageOrder({ passages: [...passages] });
  const count = merged.entities.length;

  const given: StoryGuideSubkind[][] = Array.from({ length: count }, () => []);
  const defined: PassageSpan[][] = Array.from({ length: count }, () => []);
  const mentions: number[] = Array.from({ length: count }, () => 0);
  for (const passage of passages) {
    for (const entry of (names.get(passage.id)?.entries ?? []) as Described[]) {
      const id = merged.placement[passage.id]?.[nameKey(entry.name)];
      if (id === undefined) continue;
      if (entry.subkind) given[id].push(entry.subkind);
      if (entry.definition) defined[id].push(entry.definition);
      mentions[id] = Math.max(mentions[id], entry.mentions ?? 1);
    }
  }

  const texts = new Map(
    passages.map((passage) => [passage.id, { text: passage.text, lower: passage.text.toLowerCase(), marks: termMarks(passage.text, words, cast) }]),
  );
  /** Whether nothing marks a work as a titled one, and the book also writes its name as a plain word. */
  const untitled = (work: StoryMergedEntity): boolean => {
    if (!cast.supported || !cast.capitalMarksTerm || work.what.some((item) => cast.titledWork!.test(item.text))) return false;
    let plain = false;
    for (const { id } of passages) {
      const { text, marks } = texts.get(id)!;
      for (const at of work.names.flatMap((name) => found(name.text, id))) {
        const written = text.slice(at[0], at[1]);
        // A heading in capitals says nothing.
        if (written === written.toUpperCase()) continue;
        if (marks(at) || capitalisedInside(text, at, cast) || cast.titleBy!.test(text.slice(at[1], at[1] + 40))) return false;
        plain ||= !startsUpper(written);
      }
    }
    return plain;
  };

  // Entries whose names are one wording or one name in two spellings, the earlier taking the later in.
  const entities = [...merged.entities];
  const into = entities.map((entity) => entity.id);
  const joined: NonFictionCastMergeResult['joined'] = [];
  const joinTo = (home: number, entity: StoryMergedEntity) => {
    joined.push({ name: entity.name, into: entities[home].name });
    entities[home] = { ...united(entities[home], entity, order), id: home, name: entities[home].name, first: entities[home].first };
    for (const [id, target] of into.entries()) if (target === entity.id) into[id] = home;
    given[home].push(...given[entity.id]);
    defined[home].push(...defined[entity.id]);
    mentions[home] = Math.max(mentions[home], mentions[entity.id]);
  };
  const byWording = new Map<string, number>();
  /** The ideas and experiments by their wording without a possessive or plural. A place, body, work or law is a name, where these count. */
  const byLooseWording = new Map<string, number>();
  /** The entry one has gone to since it was noted. */
  const headOf = (id: number | undefined) => (id === undefined ? undefined : into[id]);
  const spelt: { id: number; kind: string; words: string[] }[] = [];
  const keptApart = new Set(merged.apart.flatMap(({ a, b }) => [`${a} ${b}`, `${b} ${a}`]));
  /** A name written with a hyphen and with a space. */
  const hyphened = (a: StoryMergedEntity, b: StoryMergedEntity) => {
    const [mine, theirs] = [nameKey(a.name), nameKey(b.name)];
    return mine !== theirs && mine.replace(/-/g, ' ') === theirs.replace(/-/g, ' ') && !keptApart.has(`${a.id} ${b.id}`);
  };
  const ideaLike = (entity: StoryMergedEntity) => {
    const subkind = mostGiven(entity, given[entity.id]);
    return subkind ? IDEA_LIKE_SUBKINDS.has(subkind) : entityKind(entity) === 'idea';
  };
  /**
   * Whether two names that differ by a possessive or a plural are one thing. Where either is filed as
   * a material, a piece of apparatus or an experiment they are; of a term or concept the plural is
   * often another idea ("special damages"), so their descriptions must agree, and the review judges
   * the rest.
   */
  const oneThing = (a: StoryMergedEntity, b: StoryMergedEntity) => {
    const concrete = [a, b].some((entity) => CONCRETE_SUBKINDS.has(mostGiven(entity, given[entity.id])!));
    return concrete || descriptionsAgree(a, b, titledLexicon, cast);
  };
  /** Two legal terms that differ by a plural alone, which is no other spelling there: "special damage" and "special damages". */
  const pluralLaws = (a: StoryMergedEntity, b: StoryMergedEntity) =>
    [a, b].every((entity) => mostGiven(entity, given[entity.id]) === 'law') &&
    wordingKey(a.name, cast, true) !== wordingKey(b.name, cast, true) &&
    wordingKey(a.name, cast) === wordingKey(b.name, cast);
  const isWork = (entity: StoryMergedEntity) => mostGiven(entity, given[entity.id]) === 'work';
  const ideaWordings = new Set(merged.entities.filter(ideaLike).map((entity) => wordingKey(entity.name, cast, true)));
  const works = merged.entities.filter((entity) => isWork(entity) && ideaWordings.has(wordingKey(entity.name, cast, true)));
  const titled = new Set(works.filter((work) => !untitled(work)).map((work) => wordingKey(work.name, cast, true)));
  for (const entity of merged.entities) {
    const subkind = mostGiven(entity, given[entity.id]);
    const wording = wordingKey(entity.name, cast, true);
    const plainWork = subkind === 'work' && ideaWordings.has(wording) && !titled.has(wording);
    // What a passage took for a work and nothing marks as one is what the others call it.
    if (plainWork) given[entity.id] = given[entity.id].filter((item) => item !== 'work');
    const kind = plainWork || ideaLike(entity) ? 'idea' : entityKind(entity);
    if (subkind !== 'person' && kind !== 'character') {
      const key = `${subkind === 'work' && !plainWork ? 'work' : kind} ${wording}`;
      const loose = wording && (kind === 'idea' || subkind === 'experiment') ? `${kind} ${wordingKey(entity.name, cast)}` : null;
      let home = wording ? headOf(byWording.get(key)) : undefined;
      if (home === undefined && loose !== null) {
        const other = headOf(byLooseWording.get(loose));
        // A passage that lists both means two things.
        if (
          other !== undefined &&
          !entities[other].passages.some((passage) => entity.passages.includes(passage)) &&
          oneThing(entities[other], entity)
        )
          home = other;
      }
      if (wording && !byWording.has(key)) byWording.set(key, home ?? entity.id);
      if (loose !== null && !byLooseWording.has(loose)) byLooseWording.set(loose, home ?? entity.id);
      if (home !== undefined) {
        joinTo(home, entity);
        continue;
      }
    }
    if (kind === 'idea') continue;
    const own = ownWords(entity.name, titledLexicon);
    const home = spelt.find(
      (other) =>
        other.kind === kind &&
        (oneNameTwoSpellings(other.words, own, kind === 'character') || hyphened(merged.entities[other.id], entity)) &&
        !entities[other.id].passages.some((passage) => entity.passages.includes(passage)) &&
        (!pluralLaws(entities[other.id], entity) || oneThing(entities[other.id], entity)),
    );
    if (home) joinTo(home.id, entity);
    else spelt.push({ id: entity.id, kind, words: own });
  }
  for (const { id } of merged.entities) {
    if (into[id] !== id || !cast.alsoCalled || !ideaLike(entities[id])) continue;
    const called = entities[id].what.flatMap((item) => cast.alsoCalled!.exec(item.text)?.[1].split(/[,;.(]/u)[0] ?? []);
    const other = called
      .map((name) => byWording.get(`idea ${wordingKey(trimName(name), cast, true)}`))
      .find((home) => home !== undefined && into[home] !== id);
    if (other === undefined) continue;
    const [home, later] = [into[other], id].sort((a, b) => a - b);
    joinTo(home, entities[later]);
  }
  for (const [id, entity] of entities.entries()) {
    const subkind = mostGiven(entity, given[id]);
    // Whatever kinds the passages gave, the entity's is the one its subkind is filed under.
    if (into[id] !== id || !subkind) continue;
    const kind = STORY_GUIDE_SUBKIND_KINDS[subkind];
    if (entityKind(entity) !== kind) entities[id] = { ...entity, kinds: entity.kinds.map((item) => ({ ...item, kind })) };
  }
  const heads = entities.filter((entity) => into[entity.id] === entity.id);

  /** How many passages write one of an entity's names at least so often. */
  const writtenIn = (entity: StoryMergedEntity, ask: (name: string) => boolean, times = 1): number => {
    const patterns = entity.names.flatMap((name) => {
      const pattern = ask(name.text) ? recurringPattern(name.text, cast, words.nameEndings) : null;
      return pattern ? [{ start: firstLetters(name.text), pattern }] : [];
    });
    return passages.filter(({ id }) =>
      patterns.some(({ start, pattern }) => texts.get(id)!.lower.includes(start) && [...texts.get(id)!.text.matchAll(pattern)].length >= times),
    ).length;
  };
  const subkindById = new Map(heads.map((entity) => [entity.id, mostGiven(entity, given[entity.id])]));
  const ideas = heads.filter((entity) => IDEA_LIKE_SUBKINDS.has(subkindById.get(entity.id)!));
  const usesOf = (entity: StoryMergedEntity) =>
    entity.passages.flatMap((passage) => entity.names.flatMap((name) => found(name.text, passage).map((at) => ({ passage, at }))));
  const uses = new Map(ideas.map((entity) => [entity.id, usesOf(entity)]));
  /** Where the sentences of a passage start that hold so many of its ideas that they only list them. */
  const sentenceAt = (passage: string, at: number) => `${passage}:${sentenceStart(texts.get(passage)!.text, at)}`;
  const inSentence = new Map<string, Set<number>>();
  for (const entity of ideas) {
    for (const { passage, at } of uses.get(entity.id)!) {
      const key = sentenceAt(passage, at[0]);
      inSentence.set(key, (inSentence.get(key) ?? new Set()).add(entity.id));
    }
  }
  const onlyListed = (entity: StoryMergedEntity) => {
    const own = uses.get(entity.id)!;
    return own.length > 0 && own.every(({ passage, at }) => inSentence.get(sentenceAt(passage, at[0]))!.size >= LIST_MEMBERS);
  };
  /** A thing of a sort whose members a book only lists. A "vessel" is a ship only with a name of its own. */
  const onlyOfASort = (entity: StoryMergedEntity, what: string) =>
    !!cast.listedThing?.test(what) ||
    (!!cast.listedNamedThing?.test(what) &&
      !given[entity.id].some((item) => FINER_SUBKINDS.has(item)) &&
      splitWords(entity.name).every((word) => startsUpper(word) || cast.functionWords.has(word.toLowerCase())));
  const atLeast = (least: number, share: number) => Math.max(least, Math.ceil(passages.length * share));
  /** A plain vessel the book neither names, marks nor is about. How often it is written says nothing: a jar in use is written often. */
  const onlyAVessel = (entity: StoryMergedEntity) =>
    given[entity.id].every((item) => FINER_SUBKINDS.has(item)) &&
    plainVessel(entity.name, cast) &&
    entity.names.every((name) => plainVessel(name.text, cast, true)) &&
    entity.passages.length < atLeast(VESSEL_PASSAGES, VESSEL_SHARE) &&
    !uses.get(entity.id)!.some(({ passage, at }) => texts.get(passage)!.marks(at));
  const verdictOf = (entity: StoryMergedEntity): NonFictionSalience | NonFictionCastDropReason => {
    if (defined[entity.id].length > 0) return 'defined';
    if (nameKey(entity.name).replace(/[^\p{L}\p{N}]/gu, '').length <= 1) return 'one-letter';
    const oneWord = nameWords(entity.name).length === 1;
    if (oneWord && cast.adjectiveEnding?.test(nameKey(entity.name))) {
      const own = passages.flatMap(({ id }) => found(entity.name, id).map((at) => beforeNoun(texts.get(id)!.text, at, cast)));
      if (own.length > 0 && own.filter(Boolean).length >= own.length * ADJECTIVE_SHARE) return 'bare-adjective';
    }
    if (onlyListed(entity)) return 'list-member';
    if (entity.what.length > 0 && entity.what.every((item) => onlyOfASort(entity, item.text))) return 'named-thing';
    if (onlyAVessel(entity)) return 'plain-vessel';
    if (entity.passages.length >= SALIENT_PASSAGES) return 'recurs';
    if (uses.get(entity.id)!.some(({ passage, at }) => texts.get(passage)!.marks(at) || capitalisedInside(texts.get(passage)!.text, at, cast)))
      return 'marked';
    if (mentions[entity.id] >= SALIENT_MENTIONS) return 'discussed';
    if (writtenIn(entity, (name) => !plainWord(name)) >= SALIENT_PASSAGES) return 'recurs';
    if (!oneWord || !plainWord(entity.name)) return 'proposed';
    if (writtenIn(entity, plainWord, SALIENT_MENTIONS) >= atLeast(SALIENT_PASSAGES, PLAIN_WORD_SHARE)) return 'recurs';
    return writtenIn(entity, plainWord) >= atLeast(COMMON_PASSAGES, COMMON_SHARE) ? 'common-word' : 'proposed';
  };
  const verdicts = new Map(ideas.map((entity) => [entity.id, verdictOf(entity)]));
  for (const { id } of passages) {
    const listed = ideas.filter((entity) => entity.passages.includes(id) && !isDrop(verdicts.get(entity.id)));
    for (const finer of [false, true]) {
      const here = listed.filter((entity) => FINER_SUBKINDS.has(subkindById.get(entity.id)!) === finer);
      if (here.length <= PASSAGE_IDEAS) continue;
      const least = here
        .filter((entity) => verdicts.get(entity.id) === 'proposed')
        .reverse()
        .sort((a, b) => uses.get(a.id)!.length - uses.get(b.id)!.length);
      for (const entity of least.slice(0, here.length - PASSAGE_IDEAS)) verdicts.set(entity.id, 'over-quota');
    }
  }

  /** How many passages list each entity under each name. */
  const listedAs = new Map<string, number>();
  for (const [passage, placed] of Object.entries(merged.placement)) {
    for (const key of new Set((names.get(passage)?.entries ?? []).map((entry) => nameKey(entry.name)))) {
      if (placed[key] !== undefined) listedAs.set(`${into[placed[key]]} ${key}`, (listedAs.get(`${into[placed[key]]} ${key}`) ?? 0) + 1);
    }
  }
  const listedBy = (entity: StoryMergedEntity, key: string) => listedAs.get(`${entity.id} ${key}`) ?? 0;
  const ownNames = new Set(heads.map((entity) => nameKey(entity.name)));
  const writtenAlone = writtenAloneIn(
    passages,
    heads.flatMap((entity) => entity.names.map((name) => name.key)),
    found,
  );
  /**
   * The name an idea or substance goes by: the plain part of the name first met ("slate" of
   * "slate-dust"), when more passages list it so than under the longer one and the book writes it
   * alone far more often. A part no passage lists may be a wider thing ("mill" for "paper mill"). A part
   * of a name tells a reader nothing that name did not.
   */
  const plainName = (entity: StoryMergedEntity): string => {
    const own = nameKey(entity.name);
    const parts = entity.names.filter(
      ({ key }) => partOfName(key, own) && !ownNames.has(key) && listedBy(entity, key) > listedBy(entity, own) && !cast.functionWords.has(key),
    );
    if (parts.length === 0) return entity.name;
    const least = passages.reduce((sum, { id }) => sum + found(entity.name, id).length, 0) * PLAIN_NAME_LEAD;
    const [best] = parts.map((name) => ({ name, uses: writtenAlone(name.text) })).sort((a, b) => b.uses - a.uses);
    return best.uses >= least ? best.name.text : entity.name;
  };

  const vessels = new Set(heads.filter((entity) => verdicts.get(entity.id) === 'plain-vessel').map((entity) => nameKey(entity.name)));
  /** An idea's names without those of a plain vessel left out: "jar", for a "bell-jar", would give it the use of any jar. */
  const withoutVessels = (names: StoryMergedEntity['names'], name: string) => names.filter(({ key }) => key === nameKey(name) || !vessels.has(key));

  const imprint = imprintLines(passages, cast);
  /**
   * Whether the book names a place or body only in its printer's or publisher's line. A name in a line of the
   * title page that is in capitals is no more than that line says; anywhere else one use is enough to keep it.
   */
  const onlyPrinted = (entity: StoryMergedEntity) => {
    if (imprint.length === 0 || !entity.passages.every((passage) => imprint.some((line) => line.passage === passage))) return false;
    const opening = passages[0].text.split('\n').slice(0, IMPRINT_OPENING_LINES).join('\n').length;
    let printed = false;
    return (
      passages.every(({ id }, index) =>
        entity.names.every((name) =>
          found(name.text, id).every(([start, end]) => {
            const inLine = imprint.some((line) => line.passage === id && line.at[0] <= start && end <= line.at[1]);
            printed ||= inLine;
            const { text } = texts.get(id)!;
            const lineEnd = text.indexOf('\n', end);
            const line = text.slice(text.lastIndexOf('\n', start) + 1, lineEnd < 0 ? text.length : lineEnd);
            return inLine || (index === 0 && end <= opening && inCapitals(line) && name.text !== name.text.toUpperCase());
          }),
        ),
      ) && printed
    );
  };

  const renumbered = new Map<number, number>();
  const result: NonFictionCastMergeResult = {
    entities: [],
    placement: {},
    subkinds: {},
    definitions: {},
    salience: {},
    dropped,
    joined,
    renamed: [],
    apart: [],
    split: merged.split,
    plainNames: {},
  };
  for (const entity of heads) {
    const subkind = subkindById.get(entity.id);
    const verdict = PLACED_SUBKINDS.has(subkind!) && onlyPrinted(entity) ? 'imprint' : verdicts.get(entity.id);
    if (isDrop(verdict)) {
      dropped.push({ name: entity.name, subkind: subkind!, passages: entity.passages, reason: verdict });
      continue;
    }
    const id = result.entities.length;
    renumbered.set(entity.id, id);
    const idea = !!subkind && IDEA_LIKE_SUBKINDS.has(subkind);
    const name = idea ? plainName(entity) : entity.name;
    for (const from of new Set(known.filter((item) => nameKey(item.name) === nameKey(name)).map((item) => item.written)))
      result.renamed.push({ from, to: name });
    if (name !== entity.name) result.renamed.push({ from: entity.name, to: name });
    result.entities.push({ ...entity, id, name, names: idea ? withoutVessels(entity.names, name) : entity.names });
    if (subkind) result.subkinds[id] = subkind;
    if (verdict) result.salience[id] = verdict;
    if (defined[entity.id].length > 0) {
      const seen = new Set<string>();
      result.definitions[id] = defined[entity.id]
        .filter((span) => !seen.has(`${span.passage}:${span.offset}`) && seen.add(`${span.passage}:${span.offset}`))
        .sort((a, b) => order.get(a.passage)! - order.get(b.passage)! || a.offset - b.offset);
    }
  }
  for (const [passage, placed] of Object.entries(merged.placement)) {
    const target: Record<string, number> = (result.placement[passage] = {});
    for (const [key, id] of Object.entries(placed)) {
      const now = renumbered.get(into[id]);
      if (now !== undefined) target[key] = now;
    }
  }
  for (const pair of merged.apart) {
    const [a, b] = [renumbered.get(into[pair.a]), renumbered.get(into[pair.b])];
    if (a !== undefined && b !== undefined && a !== b) result.apart.push({ ...pair, a, b });
  }
  const isPerson = (entity: StoryMergedEntity) => entityKind(entity) === 'character';
  for (const [id, name] of Object.entries(distinctNames(result.entities, isPerson, titledLexicon, cast))) {
    result.plainNames[Number(id)] = result.entities[Number(id)].name;
    result.entities[Number(id)] = { ...result.entities[Number(id)], name };
  }
  return result;
}

/** `merge` for non-fiction: code only, one unit for the book. */
export function nonFictionMergeAiStep(): AiStep<StoryGuideSubject> {
  return {
    id: 'merge',
    version: 8,
    slot: null,
    dependsOn: ['text', 'names'],
    units: () => [{ id: 'book' }],
    fingerprint: () => hashOf('nonfiction-merge'),
    run: (ctx) => {
      const language = ctx.subject.text.language;
      return Promise.resolve(mergeNonFictionNames(textResult(ctx).passages, namesResults(ctx), storyLexicon(language), language));
    },
  };
}
