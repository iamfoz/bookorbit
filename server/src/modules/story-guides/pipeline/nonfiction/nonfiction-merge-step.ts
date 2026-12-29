import { STORY_GUIDE_SUBKIND_KINDS, type StoryGuideSubkind } from '@bookorbit/types';

import type { AiStep } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { entityKind, mergeNames } from '../merge-step';
import { WORD_CHAR, escapeRegExp, mostCommon, nameKey, namePattern } from '../name-text';
import { namesResults, passageOrder, textResult } from '../step-context';
import { storyLexicon, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { PassageSpan, StoryMergedEntity, StoryMergeResult, StoryNameEntry, StoryNamesResult } from '../story-guide.types';
import type { StoryPassage } from '../text-step';
import { nonFictionCastLexicon, type NonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { nonFictionLexicon } from './nonfiction-lexicon';
import { PREDICATE_ENDS, beforeNoun, capitalisedInside, subjectOfClause, termMarks, type Occurrence } from './nonfiction-names-step';
import type { NonFictionMergeResult, NonFictionNameEntry } from './nonfiction.types';

type Described = StoryNameEntry & Partial<Pick<NonFictionNameEntry, 'subkind' | 'definition'>>;

/** Why an idea entry is in the cast. */
export type NonFictionSalience = 'recurs' | 'defined' | 'marked' | 'discussed' | 'family' | 'announced' | 'contrasted';
export type NonFictionCastDropReason = 'not-salient' | 'bare-adjective';

/** `merge` for non-fiction, with what the cast checks joined and left out. */
export interface NonFictionCastMergeResult extends NonFictionMergeResult {
  /** Why each term or concept is kept, by entity id. */
  salience: Record<number, NonFictionSalience>;
  /** Terms and concepts left out of the cast. */
  dropped: { name: string; subkind: StoryGuideSubkind; passages: string[]; reason: NonFictionCastDropReason }[];
  /** Entries joined to another whose name is the same wording. */
  joined: { name: string; into: string }[];
}

/** An entry is discussed, not just mentioned, when one passage names it this often. */
export const SALIENT_MENTIONS = 2;
/** A term of several words, or of one with a hyphen, recurs when this many passages write it; a plain word when this many are about it (`SALIENT_MENTIONS`). */
export const SALIENT_PASSAGES = 2;
/** A plain word needs this share of the passages where that is more: in a long book any common noun is named often in a few. */
export const PLAIN_WORD_SHARE = 0.05;
/** A one-word name is an adjective when at least this share of its uses stand before a noun. */
export const ADJECTIVE_SHARE = 0.8;
/** A head word shorter than this makes no family. */
const HEAD_MIN_LETTERS = 4;

const IDEA_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['concept', 'term']);

function nameWords(name: string): string[] {
  return nameKey(name)
    .split(/[^\p{L}\p{N}'-]+/u)
    .filter(Boolean);
}

/**
 * A name as two wordings of one term are compared: without case, hyphens and articles, and with
 * "X of Y" read as "Y X". Word order otherwise stays, so "philosophy of history" and "history of
 * philosophy" differ.
 */
export function wordingKey(name: string, cast: NonFictionCastLexicon): string {
  const words = nameWords(name).filter((word) => !cast.articles.has(word));
  const turns = words.flatMap((word, index) => (cast.genitive.has(word) ? [index] : []));
  const [at] = turns;
  const ordered = turns.length === 1 && at > 0 && at < words.length - 1 ? [...words.slice(at + 1), ...words.slice(0, at)] : words;
  return ordered.map((word) => word.replace(/-/g, '')).join(' ');
}

/** The word a term is a kind of: the last before its first preposition ("tyranny" in "social tyranny" and "tyranny of the majority"). */
export function headWord(name: string, cast: NonFictionCastLexicon): string | null {
  const words = nameWords(name).filter((word) => !cast.articles.has(word));
  const stop = words.findIndex((word, index) => index > 0 && cast.prepositions.has(word));
  const head = (stop > 0 ? words.slice(0, stop) : words).at(-1);
  if (!head || head.length < HEAD_MIN_LETTERS || cast.functionWords.has(head)) return null;
  return head.length > HEAD_MIN_LETTERS && head.endsWith('s') && !head.endsWith('ss') ? head.slice(0, -1) : head;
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

function byReadingOrder<T>(order: ReadonlyMap<string, number>, passage: (item: T) => string, offset: (item: T) => number = () => 0) {
  return (a: T, b: T) => order.get(passage(a))! - order.get(passage(b))! || offset(a) - offset(b);
}

/** One entity from two: every name, kind and description of both, in reading order, under the earlier one's name. */
function united(a: StoryMergedEntity, b: StoryMergedEntity, order: ReadonlyMap<string, number>): StoryMergedEntity {
  const [into, other] = order.get(a.first)! <= order.get(b.first)! ? [a, b] : [b, a];
  const keys = new Set(into.names.map((name) => name.key));
  const narrated = (into.narrated ?? 0) + (other.narrated ?? 0);
  return {
    ...into,
    names: [...into.names, ...other.names.filter((name) => !keys.has(name.key))].sort(
      byReadingOrder(
        order,
        (name) => name.at.passage,
        (name) => name.at.offset,
      ),
    ),
    kinds: [...into.kinds, ...other.kinds].sort(byReadingOrder(order, (item) => item.passage)),
    what: [...into.what, ...other.what].sort(byReadingOrder(order, (item) => item.passage)),
    passages: [...new Set([...into.passages, ...other.passages])].sort(byReadingOrder(order, (passage) => passage)),
    ...(narrated > 0 ? { narrated } : {}),
  };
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
  const isIdea = (entry: Described) => !!entry.subkind && IDEA_SUBKINDS.has(entry.subkind);
  const own = new Set(passages.flatMap(({ id }) => (names.get(id)?.entries ?? []).filter(isIdea).map((entry) => nameKey(entry.name))));
  const joins = (entry: Described, alias: string) => own.has(nameKey(alias)) && wordBesidePhrase(entry.name, alias, cast) === 'part';
  const kept = (entry: Described) => (isIdea(entry) ? { ...entry, aliases: entry.aliases.filter((alias) => !joins(entry, alias)) } : entry);
  return new Map([...names].map(([id, result]) => [id, { ...result, entries: result.entries.map(kept) }]));
}

/**
 * The story merge with a work kept apart from anything else of its name: a book called as an idea
 * or an event is called ("Government", "French Revolution") is another entry than that idea or
 * event. Entities come back in the order they first appear.
 */
function mergeApart(
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  lexicon: StoryLexicon | undefined,
): StoryMergeResult {
  const isWork = (entry: Described) => entry.subkind === 'work';
  const works = new Set<string>();
  const others = new Set<string>();
  for (const result of names.values()) for (const entry of result.entries as Described[]) (isWork(entry) ? works : others).add(nameKey(entry.name));
  const clash = (entry: Described) => isWork(entry) && others.has(nameKey(entry.name));
  if (![...works].some((key) => others.has(key))) return mergeNames(passages, names, lexicon);

  const part = (keep: (entry: Described) => boolean) =>
    new Map([...names].map(([id, result]) => [id, { ...result, entries: (result.entries as Described[]).filter(keep) }]));
  const main = mergeNames(
    passages,
    part((entry) => !clash(entry)),
    lexicon,
  );
  const apart = mergeNames(passages, part(clash), lexicon);
  const order = passageOrder({ passages: [...passages] });
  const listed = (entity: StoryMergedEntity) =>
    (names.get(entity.first)?.entries ?? []).findIndex((entry) => entity.names.some((name) => name.key === nameKey(entry.name)));
  const all = [
    ...main.entities.map((entity) => ({ entity, from: main, work: false })),
    ...apart.entities.map((entity) => ({ entity, from: apart, work: true })),
  ].sort((a, b) => order.get(a.entity.first)! - order.get(b.entity.first)! || listed(a.entity) - listed(b.entity));
  const idOf = new Map(all.map((item, index) => [item.entity, index]));
  const placement: StoryMergeResult['placement'] = {};
  for (const source of [main, apart]) {
    for (const [passage, placed] of Object.entries(source.placement)) {
      const target = (placement[passage] ??= {});
      for (const [key, id] of Object.entries(placed)) target[key] ??= idOf.get(source.entities[id])!;
    }
  }
  return { entities: all.map(({ entity }, id) => ({ ...entity, id })), placement };
}

/**
 * The cast of a non-fiction book from its passages' entries. The story merge joins entries that
 * share a name, with a work kept apart from an idea or event of its name. Entries whose names are
 * one wording but for case, a hyphen, an article or "X of Y" for "Y X" are joined too when they are
 * of one kind, people excepted. Each entity gets the subkind most of its entries gave, among the
 * subkinds filed under its kind where there is one, and the places the book defines it, in reading
 * order.
 *
 * A term or concept then stays only when the book does more than use the words once: several
 * passages list it or write its several words, a passage defines it, the text marks it (quotation
 * marks, words that announce a term, capitals inside a sentence), one passage names it
 * `SALIENT_MENTIONS` times, or it is a kind of a term kept for one of those reasons ("social
 * tyranny" beside "tyranny of the majority"). Of what is left, a plain word stays when several
 * passages name it that often, a term when its own sentence says what it means or leads up to it
 * ("the sole end of ... is X"), and last a term set against a kept one ("X, not Y"). None of these
 * three makes a family. A one-word name the book uses before a noun is an adjective and goes unless
 * defined. What is left out is listed in `dropped`. People, bodies, places, works and events are all
 * kept.
 */
export function mergeNonFictionNames(
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  lexicon?: StoryLexicon,
  language: string | null | undefined = lexicon?.language,
): NonFictionCastMergeResult {
  const words = nonFictionLexicon(language);
  const cast = nonFictionCastLexicon(language);
  const merged = mergeApart(passages, apartFromPhrases(passages, names, cast), lexicon);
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
  const subkindOf = (entity: StoryMergedEntity, list: readonly StoryGuideSubkind[]) =>
    mostCommon(list.filter((item) => STORY_GUIDE_SUBKIND_KINDS[item] === entityKind(entity))) ?? mostCommon(list);

  // Entries whose names are one wording, the earlier taking the later in.
  const entities = [...merged.entities];
  const into = entities.map((entity) => entity.id);
  const joined: NonFictionCastMergeResult['joined'] = [];
  const byWording = new Map<string, number>();
  for (const entity of merged.entities) {
    const subkind = subkindOf(entity, given[entity.id]);
    const wording = wordingKey(entity.name, cast);
    if (!wording || subkind === 'person' || entityKind(entity) === 'character') continue;
    const key = `${subkind === 'work' ? 'work' : entityKind(entity)} ${wording}`;
    const home = byWording.get(key);
    if (home === undefined) {
      byWording.set(key, entity.id);
      continue;
    }
    joined.push({ name: entity.name, into: entities[home].name });
    entities[home] = { ...united(entities[home], entity, order), id: home, name: entities[home].name, first: entities[home].first };
    into[entity.id] = home;
    given[home].push(...given[entity.id]);
    defined[home].push(...defined[entity.id]);
    mentions[home] = Math.max(mentions[home], mentions[entity.id]);
  }
  const heads = entities.filter((entity) => into[entity.id] === entity.id);

  const texts = new Map(
    passages.map((passage) => [passage.id, { text: passage.text, lower: passage.text.toLowerCase(), marks: termMarks(passage.text, words, cast) }]),
  );
  const found = (name: string, passage: string): Occurrence[] => {
    const { text, lower } = texts.get(passage)!;
    if (!lower.includes(firstLetters(name))) return [];
    return [...text.matchAll(namePattern(name, null, 'giu'))].map((match): Occurrence => [match.index, match.index + match[0].length]);
  };
  const salienceOf = (entity: StoryMergedEntity): NonFictionSalience | NonFictionCastDropReason => {
    const uses = entity.passages.flatMap((passage) => entity.names.flatMap((name) => found(name.text, passage).map((at) => ({ passage, at }))));
    const isDefined = defined[entity.id].length > 0;
    if (!isDefined && nameWords(entity.name).length === 1 && cast.adjectiveEnding?.test(nameKey(entity.name))) {
      const own = passages.flatMap(({ id }) => found(entity.name, id).map((at) => beforeNoun(texts.get(id)!.text, at, cast)));
      if (own.length > 0 && own.filter(Boolean).length >= own.length * ADJECTIVE_SHARE) return 'bare-adjective';
    }
    if (entity.passages.length >= SALIENT_PASSAGES) return 'recurs';
    if (isDefined) return 'defined';
    if (uses.some(({ passage, at }) => texts.get(passage)!.marks(at) || capitalisedInside(texts.get(passage)!.text, at, cast))) return 'marked';
    if (mentions[entity.id] >= SALIENT_MENTIONS) return 'discussed';
    return writtenIn(entity, (name) => !plainWord(name), 1) >= SALIENT_PASSAGES ? 'recurs' : 'not-salient';
  };
  /** How many passages write one of an entity's names, of those asked for, at least so often. */
  const writtenIn = (entity: StoryMergedEntity, ask: (name: string) => boolean, times: number): number => {
    const patterns = entity.names.flatMap((name) => {
      const pattern = ask(name.text) ? recurringPattern(name.text, cast, words.nameEndings) : null;
      return pattern ? [{ start: firstLetters(name.text), pattern }] : [];
    });
    return passages.filter(({ id }) =>
      patterns.some(({ start, pattern }) => texts.get(id)!.lower.includes(start) && [...texts.get(id)!.text.matchAll(pattern)].length >= times),
    ).length;
  };
  /** Whether one of an entity's own sentences says what it means, or leads up to it and ends its clause with it. */
  const announced = (entity: StoryMergedEntity): boolean =>
    entity.passages.some((passage) =>
      entity.names.some((name) =>
        found(name.text, passage).some(([start, end]) => {
          const { text } = texts.get(passage)!;
          const link = cast.defining?.link.exec(text.slice(end, end + 200))?.[0] ?? '';
          if (cast.defining?.meaning.test(link) && subjectOfClause(text, start, link, cast.defining, cast)) return true;
          return PREDICATE_ENDS.test(text.slice(end, end + 4)) && !!cast.announced?.test(text.slice(Math.max(0, start - 400), start));
        }),
      ),
    );
  /** Whether a passage of an entity sets it against one of the given entities. */
  const contrasted = (entity: StoryMergedEntity, others: readonly StoryMergedEntity[]): boolean => {
    const cues = cast.antithesis;
    if (!cues) return false;
    const opposed = (text: string, [from, x]: Occurrence, [y]: Occurrence) =>
      x <= y && (cues.not.test(text.slice(x, y)) || (cues.but.test(text.slice(x, y)) && cues.denied.test(text.slice(Math.max(0, from - 20), from))));
    const places = (item: StoryMergedEntity, passage: string) => item.names.flatMap((name) => found(name.text, passage));
    return entity.passages.some((passage) => {
      const { text } = texts.get(passage)!;
      const own = places(entity, passage);
      return others.some((other) =>
        places(other, passage).some((there) => own.some((here) => opposed(text, here, there) || opposed(text, there, here))),
      );
    });
  };

  const subkindById = new Map(heads.map((entity) => [entity.id, subkindOf(entity, given[entity.id])]));
  const verdicts = new Map<number, NonFictionSalience | NonFictionCastDropReason>();
  for (const entity of heads) if (IDEA_SUBKINDS.has(subkindById.get(entity.id)!)) verdicts.set(entity.id, salienceOf(entity));
  const kept = (verdict: string | undefined) => verdict !== 'not-salient' && verdict !== 'bare-adjective';
  if (cast.supported) {
    const families = new Set(
      heads.flatMap((entity) => (verdicts.has(entity.id) && kept(verdicts.get(entity.id)) ? (headWord(entity.name, cast) ?? []) : [])),
    );
    for (const entity of heads) {
      const head = verdicts.get(entity.id) === 'not-salient' ? headWord(entity.name, cast) : null;
      if (head && families.has(head) && nameWords(entity.name).length > 1) verdicts.set(entity.id, 'family');
    }
  }
  const left = () => heads.filter((entity) => verdicts.get(entity.id) === 'not-salient');
  const enough = Math.max(SALIENT_PASSAGES, Math.ceil(passages.length * PLAIN_WORD_SHARE));
  for (const entity of left()) {
    if (writtenIn(entity, (name) => plainWord(name) && !cast.functionWords.has(nameKey(name)), SALIENT_MENTIONS) >= enough)
      verdicts.set(entity.id, 'recurs');
    else if (announced(entity)) verdicts.set(entity.id, 'announced');
  }
  const ideas = heads.filter((entity) => verdicts.has(entity.id) && kept(verdicts.get(entity.id)));
  for (const entity of left()) if (contrasted(entity, ideas)) verdicts.set(entity.id, 'contrasted');

  const dropped: NonFictionCastMergeResult['dropped'] = [];
  const renumbered = new Map<number, number>();
  const result: NonFictionCastMergeResult = { entities: [], placement: {}, subkinds: {}, definitions: {}, salience: {}, dropped, joined };
  for (const entity of heads) {
    const verdict = verdicts.get(entity.id);
    const subkind = subkindById.get(entity.id);
    if (verdict === 'not-salient' || verdict === 'bare-adjective') {
      dropped.push({ name: entity.name, subkind: subkind!, passages: entity.passages, reason: verdict });
      continue;
    }
    const id = result.entities.length;
    renumbered.set(entity.id, id);
    result.entities.push({ ...entity, id });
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
  return result;
}

/** `merge` for non-fiction: code only, one unit for the book. */
export function nonFictionMergeAiStep(): AiStep<StoryGuideSubject> {
  return {
    id: 'merge',
    version: 3,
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
