import {
  STORY_GUIDE_NONFICTION_TIE_TYPES,
  storyGuideLinkType,
  type StoryGuideLinkType,
  type StoryGuideNonFictionTieType,
  type StoryGuideSubkind,
} from '@bookorbit/types';

import type { AiStep, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { splitWhileTooLong } from '../../../ai-jobs/ai-split';
import { askForJson } from '../json-reply';
import { WORD_CHAR, escapeRegExp, nameKey, nameSearchText, splitWords, straight, namePattern } from '../name-text';
import { mergeResult, namesResults, passageById, reviewResult, textResult } from '../step-context';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { PassageSpan, StoryReviewResult, StoryTie, StoryTieDropReason } from '../story-guide.types';
import type { StoryPassage, TextStepResult } from '../text-step';
import { TIES_MAX_OUTPUT_TOKENS, TIES_SCHEMA, findQuote, nameTokens } from '../ties-step';
import { LINK_END_A, LINK_END_B, nonFictionLexicon, type NonFictionLexicon } from './nonfiction-lexicon';
import { insideQuotation, pronounSentences, pronounsOf, type PronounEntry } from './nonfiction-pronouns';
import type { NonFictionTextResult } from './nonfiction-text-step';
import type {
  NonFictionDroppedTie,
  NonFictionLink,
  NonFictionMergeResult,
  NonFictionNamesResult,
  NonFictionTieDropDetail,
  NonFictionTiesResult,
} from './nonfiction.types';

/** The subkinds each end of a tie may have, so that a tie is only said where it is literally true. */
export const NON_FICTION_TIE_ENDS: Record<StoryGuideNonFictionTieType, { from: readonly StoryGuideSubkind[]; to: readonly StoryGuideSubkind[] }> = {
  member_of: { from: ['person', 'organisation'], to: ['organisation', 'school'] },
  works_for: { from: ['person'], to: ['organisation', 'person', 'place'] },
  studies_at: { from: ['person'], to: ['organisation', 'place'] },
  teaches: { from: ['person'], to: ['person'] },
  lives_at: { from: ['person'], to: ['place'] },
  parent_of: { from: ['person'], to: ['person'] },
  spouse_of: { from: ['person'], to: ['person'] },
  sibling_of: { from: ['person'], to: ['person'] },
  betrothed_to: { from: ['person'], to: ['person'] },
};

/** What a dropped tie or link failed that neither the story reasons nor the non-fiction details have a word for. */
export type NonFictionLinkRule =
  | 'cue negated'
  | 'an end is a minor entry'
  | 'family not stated of the two'
  | 'said by someone in a quote'
  | 'stated the other way round'
  | 'written by someone else'
  | 'a fight and no argument'
  | 'a contrast of two others'
  | 'a kind of a and not of b'
  | 'put together with the other, no part of it'
  | 'no part stated of the two'
  | 'already kept from the same words';

export type NonFictionCheckedDrop = NonFictionDroppedTie & { rule?: NonFictionLinkRule };

/** A kept link. `reversed` marks one whose ends the model gave the other way round and whose type reads only one way for them. */
export type NonFictionCheckedLink = NonFictionLink & { reversed?: true };

/** A kept tie. `reversed` marks one of a parent and a child whom the model gave the other way round. */
export type NonFictionCheckedTie = StoryTie & { reversed?: true };

export type NonFictionLinksResult = Omit<NonFictionTiesResult, 'kept' | 'dropped' | 'links' | 'droppedLinks'> & {
  kept: NonFictionCheckedTie[];
  dropped: NonFictionCheckedDrop[];
  links: NonFictionCheckedLink[];
  droppedLinks: NonFictionCheckedDrop[];
};

/** Any change to it bumps the step's version. */
export const NON_FICTION_LINKS_SYSTEM =
  'You read one passage of a non-fiction book and list what it states about how the entries listed after it relate. Each entry is ' +
  'listed with what it is in brackets.\n' +
  'Use only these types (read as "a <type> b").\n' +
  'Facts about people and bodies, only where the passage states them literally:\n' +
  '- member_of: a (a person or organisation) belongs to b (an organisation or a school of thought).\n' +
  '- works_for: a (a person) works for or serves b (an organisation, a person or a place of work).\n' +
  '- studies_at: a (a person) studies or studied at b (an organisation or place).\n' +
  '- teaches: a (a person) is or was the teacher of b (a person).\n' +
  '- lives_at: a (a person) lives or lived at b (a place).\n' +
  '- parent_of: a (a person) is the father or mother of b (a person).\n' +
  '- spouse_of: a (a person) is or was married to b (a person).\n' +
  '- sibling_of: a (a person) is the brother or sister of b (a person).\n' +
  '- betrothed_to: a (a person) is or was engaged to marry b (a person).\n' +
  'How the argument connects its entries:\n' +
  '- argues_against: a (a person, school or work) argues against b (a person, school, concept or work).\n' +
  '- builds_on: a (a person, school or work) takes up and extends b (a person, school, concept or work).\n' +
  '- influenced: a (a person, school or work) influenced b (a person or school).\n' +
  '- wrote: a (a person) wrote b (a work or law).\n' +
  '- founded: a (a person) founded b (an organisation or school).\n' +
  '- defines: a (a person or work) defines or names b (a concept, term, substance or apparatus).\n' +
  '- example_of: a is given as an example, a case or a kind of b (a concept, term, substance or apparatus).\n' +
  '- part_of: a (a concept, term, substance, apparatus or organisation) is a part or a branch of b (one of the same). a is the part, b ' +
  'the whole. It also covers what a substance is composed of (a is one of its constituents) and the parts of an apparatus. A thing ' +
  'only needed for, used in, mixed with, held in or produced by another is not a part of it.\n' +
  '- contrasts_with: the passage sets a against b (concepts, terms, substances, apparatus or schools of thought) or tells them apart.\n' +
  'Rules:\n' +
  '- The passage must state it in words. Never use what you know about the people, the book or its subject from elsewhere.\n' +
  '- Never use a type for something like it. Disagreeing with someone is argues_against, never a personal tie. Writing a book is ' +
  'wrote. Admiring, quoting or mentioning someone states nothing.\n' +
  '- What the author of the book thinks is not an entry: list only relations between the listed entries.\n' +
  '- Ignore footnotes, endnotes and source references: never take a quote from one.\n' +
  '- Use the names exactly as listed; both must be on the list and must be different.\n' +
  '- quote: the shortest exact words from the passage that state it, at most twenty-five, copied character for character from one ' +
  'sentence that names both.\n' +
  'Answer with JSON only: {"relations": [{"a": "...", "type": "...", "b": "...", "quote": "..."}]}. An empty list is a good answer when ' +
  'the passage states none.';

/** The prompt asks for at most twenty-five words; a quote past this, or across paragraphs, shows too little about its two ends. */
export const LINK_QUOTE_MAX_WORDS = 50;

/** How many words before and after the two ends in the quote's sentence may hold the cue, beside the words between them. */
export const LINK_CUE_REACH = 4;

/** Two ends further apart than this many words in a sentence show nothing by the words between them. */
export const LINK_ENDS_MAX_APART = 25;

/**
 * The entities the cast leaves out: placed by the merge and in no entry of the review's cast. An
 * entry the merge leaves out has no entity at all and is read off the passage's placement.
 */
export function nonFictionLinkMinor(merge: Pick<NonFictionMergeResult, 'placement'>, review: Pick<StoryReviewResult, 'cast'>): Set<number> {
  const inCast = new Set(review.cast.flatMap((cast) => cast.members));
  const minor = new Set<number>();
  for (const placement of Object.values(merge.placement)) {
    for (const id of Object.values(placement)) if (!inCast.has(id)) minor.add(id);
  }
  return minor;
}

const TIE_TYPES: ReadonlySet<string> = new Set(STORY_GUIDE_NONFICTION_TIE_TYPES);
const FAMILY: ReadonlySet<string> = new Set(['parent_of', 'spouse_of', 'sibling_of', 'betrothed_to']);
const PEOPLE: ReadonlySet<StoryGuideSubkind> = new Set(['person']);
/** Things of matter: "8 parts of" shows no part of one, nor "different kinds of burning" a contrast. */
const MATERIAL: ReadonlySet<StoryGuideSubkind> = new Set(['substance', 'apparatus']);

/** The passage's entries as the links step reads them. */
export interface NonFictionLinksCast {
  /** Name key to the entry name it belongs to. */
  lookup: Map<string, string>;
  /** Entry name to all its names. */
  namesOf: Map<string, string[]>;
  /** What the passage calls each entry. */
  subkindOf: Map<string, StoryGuideSubkind>;
  /** What the whole book calls the entity of an entry, where the merge says and it is not what the passage calls it. */
  bookSubkindOf: Map<string, StoryGuideSubkind>;
  /** The entries the merge or the cast leaves out of the book. */
  minor: Set<string>;
  /** The "Entries" list sent with the passage: every entry but those the cast leaves out. */
  lines: string[];
}

/** What the book as a whole says of a passage's entries. */
export interface NonFictionLinksBook {
  /** The passage's own placement: name key to entity id. */
  placement: Readonly<Record<string, number>>;
  subkinds?: Readonly<Record<number, StoryGuideSubkind>>;
  minor?: ReadonlySet<number>;
}

export function nonFictionLinksCast(names: Pick<NonFictionNamesResult, 'entries'>, book?: NonFictionLinksBook): NonFictionLinksCast {
  const lookup = new Map<string, string>();
  const namesOf = new Map<string, string[]>();
  const subkindOf = new Map<string, StoryGuideSubkind>();
  const bookSubkindOf = new Map<string, StoryGuideSubkind>();
  const minor = new Set<string>();
  const lines: string[] = [];
  for (const entry of names.entries) {
    const all = [entry.name, ...entry.aliases];
    const id = book?.placement[nameKey(entry.name)];
    const left = !!book && (id === undefined || !!book.minor?.has(id));
    namesOf.set(entry.name, all);
    const subkind = entry.subkind ?? 'term';
    const inBook = id === undefined ? undefined : book?.subkinds?.[id];
    subkindOf.set(entry.name, subkind);
    if (inBook && inBook !== subkind) bookSubkindOf.set(entry.name, inBook);
    if (left) minor.add(entry.name);
    for (const name of all) if (!lookup.has(nameKey(name))) lookup.set(nameKey(name), entry.name);
    if (left) continue;
    lines.push(`${entry.name} (${entry.subkind ?? 'term'})` + (entry.aliases.length > 0 ? `, also ${entry.aliases.join(', ')}` : ''));
  }
  return { lookup, namesOf, subkindOf, bookSubkindOf, minor, lines };
}

export function nonFictionLinksRequest(passageText: string, cast: Pick<NonFictionLinksCast, 'lines'>): AiStepRequest {
  return {
    system: NON_FICTION_LINKS_SYSTEM,
    user: 'Passage:\n' + passageText + '\n\nEntries:\n' + cast.lines.join('\n'),
    schema: TIES_SCHEMA,
    maxOutputTokens: TIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** The answer's relations, or null when it has no list of them. An empty list is an answer. */
export function readNonFictionLinksAnswer(answer: Record<string, unknown>): unknown[] | null {
  return Array.isArray(answer.relations) ? answer.relations : null;
}

function cleanName(value: unknown): string {
  const name = typeof value === 'string' ? value : '';
  return name
    .replace(/\s*\([^)]*\)/gu, '')
    .replace(/,\s*also\s.*$/u, '')
    .trim();
}

function typeOf(value: unknown): string {
  return (typeof value === 'string' ? value : '').split(':').at(-1)!.trim().toLowerCase();
}

/** Not the full stop of "per cent. of", which cannot end a sentence. */
const SENTENCE_END = /(?:[!?\u2026]["'\u201D\u2019)\]]*\s|\.["'\u201D\u2019)\]]*\s(?!\p{Ll}))/u;

/** The sentence or sentences a span lies in, inside its block. */
function sentenceAround(text: string, start: number, end: number, blockStart: number, blockEnd: number): [number, number] {
  let from = blockStart;
  for (const match of text.slice(blockStart, start).matchAll(new RegExp(SENTENCE_END.source, 'gu')))
    from = blockStart + match.index + match[0].length;
  const after = SENTENCE_END.exec(text.slice(end - 1, blockEnd));
  return [from, after ? end - 1 + after.index + 1 : blockEnd];
}

function wholeWords(name: string, lexicon: NonFictionLexicon): RegExp {
  const ending = lexicon.nameEndings ? `(?:${lexicon.nameEndings})?` : '';
  return new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(straight(name))}${ending}(?!${WORD_CHAR})`, 'iu');
}

/** A word without a possessive ending or the single quotes around it. */
function bareWord(word: string): string {
  return word.replace(/^'+|'s$|'+$/gu, '');
}

/**
 * Whether a stretch names an entry. A person is named by any word of their names that is no title;
 * anything else only by one of its names in full, in any case, with a plural or possessive ending.
 */
function namer(names: readonly string[], person: boolean, lexicon: NonFictionLexicon): (stretch: string) => boolean {
  if (!person) {
    const patterns = names.map((name) => wholeWords(name, lexicon));
    return (stretch) => patterns.some((pattern) => pattern.test(stretch));
  }
  const tokens = nameTokens(names, lexicon.story);
  return (stretch) => {
    const words = straight(stretch)
      .toLowerCase()
      .match(/[\p{L}\p{N}_']+/gu);
    return (words ?? []).some((word) => tokens.has(bareWord(word)));
  };
}

function withoutNames(quote: string, names: readonly string[], lexicon: NonFictionLexicon): string {
  let text = straight(quote);
  for (const name of [...new Set(names)].sort((a, b) => b.length - a.length)) {
    text = text.replace(new RegExp(wholeWords(name, lexicon).source, 'giu'), ' ');
  }
  return text;
}

interface LinkEnd {
  names: readonly string[];
  person: boolean;
  /** Words of the names that could as well mean someone else, so that they mark this one only as a part of a longer name. */
  ambiguous?: ReadonlySet<string>;
}

/**
 * A sentence with `LINK_END_A` and `LINK_END_B` in place of the two ends, a possessive ending kept
 * after them, for the structures of the lexicon. A longer name of someone else that holds the name of
 * an end stays as it is.
 */
function markEnds(sentence: string, a: LinkEnd, b: LinkEnd, lexicon: NonFictionLexicon, others: readonly string[] = []): string {
  const ending = lexicon.nameEndings ? `(${lexicon.nameEndings})?` : '()';
  const sides = [
    { end: a, mark: LINK_END_A },
    { end: b, mark: LINK_END_B },
  ];
  const put = (mark: string, tail: string | undefined) => mark + (tail === "'s" ? tail : '');
  let text = straight(sentence);
  const full: { name: string; mark?: string }[] = sides.flatMap(({ end, mark }) => end.names.map((name) => ({ name: straight(name), mark })));
  full.push(...others.map((name) => ({ name: straight(name) })));
  const kept: string[] = [];
  for (const { name, mark } of full.sort((x, y) => y.name.length - x.name.length)) {
    const pattern = new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(name)}${ending}(?!${WORD_CHAR})`, 'giu');
    text = text.replace(pattern, (all: string, tail: string | undefined) => (mark ? put(mark, tail) : `\u0000${kept.push(all) - 1}\u0000`));
  }
  for (const { end, mark } of sides) {
    if (!end.person) continue;
    const tokens = nameTokens(end.names, lexicon.story);
    text = text.replace(/[\p{L}\p{N}_']+/gu, (word) => {
      const tail = /'s$/u.test(word) ? "'s" : undefined;
      const own = bareWord(word.toLowerCase());
      if (!tokens.has(own) || end.ambiguous?.has(own)) return word;
      return word.startsWith("'") ? `'${put(mark, tail)}` : put(mark, tail);
    });
    text = text.replace(new RegExp(`${mark}(?:\\s+${mark})+`, 'gu'), mark);
  }
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0000(\d+)\u0000/gu, (_all, place: string) => kept[Number(place)]);
}

/** A text and the stretch of it in which a cue is looked for, so that a denial is heard from outside the stretch. */
interface Stretch {
  text: string;
  start: number;
  end: number;
}

/** The words from `LINK_CUE_REACH` before the nearer pair of the two ends to as many after it, the ends blanked; empty when they lie too far apart. */
function betweenEnds(marked: string): Stretch {
  const words = [...marked.matchAll(/\S+/gu)];
  const text = marked.replaceAll(LINK_END_A, ' ').replaceAll(LINK_END_B, ' ');
  const at = (mark: string) => words.flatMap(([word], index) => (word.includes(mark) ? [index] : []));
  let best: [number, number] | null = null;
  for (const i of at(LINK_END_A)) {
    for (const j of at(LINK_END_B)) {
      if (!best || Math.abs(i - j) < Math.abs(best[0] - best[1])) best = [i, j];
    }
  }
  if (!best || Math.abs(best[0] - best[1]) > LINK_ENDS_MAX_APART) return { text, start: 0, end: 0 };
  const first = words[Math.max(0, Math.min(...best) - LINK_CUE_REACH)];
  const last = words[Math.min(words.length - 1, Math.max(...best) + LINK_CUE_REACH)];
  return { text, start: first.index, end: last.index + last[0].length };
}

/** Whether the clause a cue stands in denies it. A denial in another clause of the sentence says nothing of it. */
function isDenied(text: string, start: number, end: number, denied: NonFictionLexicon['cueDenied']): boolean {
  if (!denied) return false;
  const clauseOf = (before: string) => {
    const last = [...before.matchAll(denied.clause)].at(-1);
    return last ? before.slice(last.index + last[0].length) : before;
  };
  const before = text.slice(0, start);
  const clauses = [before, before.replace(denied.aside, ' ')].map(clauseOf);
  return clauses.some((clause) => denied.before.test(clause) || denied.within.test(clause)) || denied.after.test(text.slice(end));
}

/** How often a stretch holds the cue as said, and how often denied. */
function readCue({ text, start, end }: Stretch, cue: RegExp, denied: NonFictionLexicon['cueDenied']): { shown: number; denied: number } {
  const count = { shown: 0, denied: 0 };
  for (const match of text.slice(start, end).matchAll(new RegExp(cue.source, 'giu'))) {
    const at = start + match.index;
    count[isDenied(text, at, at + match[0].length, denied) ? 'denied' : 'shown']++;
  }
  return count;
}

/** Whether a sentence says in so many words that a link of the type runs from a to b, neither denied nor doubted. */
function linkStated(type: StoryGuideLinkType, marked: string, holds: boolean, lexicon: NonFictionLexicon): boolean {
  const doubted = lexicon.linkDoubted[type];
  return (lexicon.linkStated[type] ?? []).some((pattern) =>
    [...marked.matchAll(pattern)].some((match) => {
      const end = match.index + match[0].length;
      return (
        (!holds || match.groups?.holds === undefined) &&
        !isDenied(marked, match.index, end, lexicon.cueDenied) &&
        !doubted?.before.test(marked.slice(clauseStart(marked, match.index), end)) &&
        !doubted?.after.test(marked.slice(end))
      );
    }),
  );
}

/**
 * Whether a sentence states a tie of two entries by a structure of the lexicon, undenied. Two people
 * often share a surname or a first name, so a word both have, or that is all of another entry's
 * name, marks neither. A place or body that is a part of someone's name ("Hugh of Leeds") says
 * nothing of where they lived or belonged, and neither does a name of one word before "of".
 */
function tieStated(
  type: StoryGuideNonFictionTieType,
  sentence: string,
  a: LinkEnd,
  b: LinkEnd,
  cast: NonFictionLinksCast,
  lexicon: NonFictionLexicon,
  sure = false,
): boolean {
  const patterns = lexicon.tieStructures[type] ?? [];
  if (patterns.length === 0) return false;
  const tokens = (end: LinkEnd) => (end.person ? nameTokens(end.names, lexicon.story) : new Set<string>());
  const [ofA, ofB] = [tokens(a), tokens(b)];
  if (type === 'lives_at' || type === 'member_of') {
    const place = b.names.map(nameKey);
    if (ofA.size < 2 || a.names.some((name) => place.some((other) => ` ${nameKey(name)} `.includes(` ${other} `)))) return false;
  }
  const others = [...cast.namesOf].filter(([name, names]) => names !== a.names && names !== b.names && PEOPLE.has(cast.subkindOf.get(name)!));
  const alone = others.map(([name]) => nameKey(name)).filter((name) => !name.includes(' '));
  // "Hugh Marsh married again" says nothing of a Tom Marsh, though it holds his surname.
  const whole = straight(sentence);
  const own = new Set([...a.names, ...b.names].map(nameKey));
  const inOthers = others.flatMap(([, names]) =>
    names.filter((name) => /\s/u.test(name) && !own.has(nameKey(name)) && namePattern(straight(name)).test(whole)),
  );
  const ambiguous = new Set([
    ...[...ofA].filter((word) => ofB.has(word)),
    ...alone,
    ...nameTokens(inOthers, lexicon.story),
    ...[a, b].flatMap((end, index) => otherBearers(end, index === 0 ? LINK_END_A : LINK_END_B, whole, others, lexicon)),
  ]);
  // "The brothers Hugh and Edwin Marsh" as a name of the one still names the other.
  const longer = inOthers.filter((name) => ![...own].some((key) => key.includes(' ') && ` ${nameKey(name)} `.includes(` ${key} `)));
  const marked = markEnds(sentence, { ...a, ambiguous }, { ...b, ambiguous }, lexicon, longer);
  const otherNames = others.flatMap(([, names]) => names.map((name) => namePattern(name)));
  return patterns.some((pattern) => {
    const match = pattern.exec(marked);
    return (
      !!match &&
      // "Hugh wrote to Edwin about his brother": whose brother it is stays open.
      !(match.groups?.whose !== undefined && otherNames.some((name) => marked.slice(0, match.index).search(name) >= 0)) &&
      !lexicon.cueDenied?.before.test(marked.slice(0, match.index)) &&
      !lexicon.cueDenied?.after.test(marked.slice(match.index + match[0].length)) &&
      !(sure && lexicon.persons?.doubted.test(marked.slice(clauseStart(marked, match.index), match.index + match[0].length))) &&
      !(sure && lexicon.persons?.doubtedAfter.test(marked.slice(match.index + match[0].length)))
    );
  });
}

/**
 * The first names of a person that a sentence may use of someone else: the entry is not called by
 * one alone, and another person of the passage bears it or the sentence names the entry first, as
 * in "William Marsh stood godfather to William, son of Henry".
 */
function otherBearers(end: LinkEnd, mark: string, sentence: string, others: readonly [string, string[]][], lexicon: NonFictionLexicon): string[] {
  if (!end.person) return [];
  const called = new Set(end.names.map(nameKey));
  const places = [mark, ...end.names.filter((name) => /\s/u.test(name)).map(straight)].flatMap((name) => {
    const at = name === mark ? sentence.indexOf(mark) : sentence.search(namePattern(name, null, 'u'));
    return at < 0 ? [] : [at];
  });
  const named = Math.min(...places);
  const theirs = nameTokens(
    others.flatMap(([, names]) => names),
    lexicon.story,
  );
  const first = end.names.flatMap((name) => [...nameTokens([name], lexicon.story)].slice(0, -1));
  return first.filter((word) => !called.has(word) && (theirs.has(word) || sentence.search(namePattern(word, null, 'iu')) >= named));
}

/** Where the clause of a place starts, a clause being what colons and semicolons part. */
function clauseStart(text: string, at: number): number {
  return Math.max(text.lastIndexOf(';', at - 1), text.lastIndexOf(':', at - 1)) + 1;
}

/**
 * Whether the sentence of a quote states a tie of family with a "he" or "his" for one of the two,
 * where the pronoun can stand for nobody else (see `pronounsOf`). The sentence is then read with
 * that end in the pronoun's place, and nothing in its clause may make it a guess or a report.
 */
function tieStatedByPronoun(
  type: StoryGuideNonFictionTieType,
  block: string,
  at: number,
  [a, aEntity]: [LinkEnd, number],
  [b, bEntity]: [LinkEnd, number],
  cast: NonFictionLinksCast,
  placement: Readonly<Record<string, number>>,
  lexicon: NonFictionLexicon,
  passage: string,
): boolean {
  if (!lexicon.persons) return false;
  const sentence = pronounSentences(straight(block), lexicon).find(([from, to]) => from <= at && at < to);
  if (!sentence) return false;
  const entries: PronounEntry[] = [...cast.namesOf].map(([name, names]) => ({
    name,
    names,
    subkind: cast.subkindOf.get(name)!,
    entity: placement[nameKey(name)],
  }));
  const own = straight(block).slice(...sentence);
  const pronouns = pronounsOf(block, sentence, entries, lexicon, passage).filter(({ entity }) => entity === aEntity || entity === bEntity);
  return pronouns.some(({ start, end, possessive, entity }) => {
    const mark = (entity === aEntity ? LINK_END_A : LINK_END_B) + (possessive ? "'s" : '');
    return tieStated(type, own.slice(0, start) + mark + own.slice(end), a, b, cast, lexicon, true);
  });
}

/** What shows that a cue is not said of the two ends of a link, though it stands beside them. */
function misread(
  type: string,
  said: string,
  marked: string,
  target: StoryGuideSubkind,
  cue: RegExp,
  lexicon: NonFictionLexicon,
): NonFictionLinkRule | undefined {
  const words = lexicon.linkMisread;
  if (!words) return undefined;
  if (type === 'wrote' && !words.wroteIt.test(marked)) {
    const others = [words.writtenBy.exec(said), words.titleBy.exec(marked)].map((match) => match?.groups?.who ?? '');
    if (others.some((who) => /\p{Lu}/u.test(who) && !who.includes(LINK_END_A))) return 'written by someone else';
  }
  if (type === 'argues_against' && (target === 'person' || target === 'school')) {
    if ([said, marked].some((text) => words.warfare.test(text)) && ![said, marked].some((text) => words.argument.test(text)))
      return 'a fight and no argument';
  }
  if (type === 'example_of') {
    const text = marked || said;
    if (words.kindOf.a.test(text) && !words.kindOf.b.test(text)) return 'a kind of a and not of b';
  }
  if (type === 'contrasts_with') {
    const match = words.contrastOf.exec(said);
    const pair = match?.groups?.pair ?? '';
    const parts = (whole: string) => {
      const [one, ...other] = whole.split(words.pairJoin);
      const sides = other.length > 0 ? [one, other.join(' ')] : [whole, whole];
      return [
        [LINK_END_A, LINK_END_B],
        [LINK_END_B, LINK_END_A],
      ].some((marks) => marks.every((mark, index) => sides[index].includes(mark)));
    };
    const both = parts(pair);
    const apart = words.contrastApart.exec(marked)?.groups?.pair;
    if (apart !== undefined && !parts(apart) && !words.pointsBack.test(apart)) return 'a contrast of two others';
    const from = words.contrastFrom.exec(marked);
    if (from) {
      const other = from.groups?.other ?? '';
      const subject = marked.slice(clauseStart(marked, from.index), from.index);
      const told = (one: string, two: string) => other.includes(two) && (subject.includes(one) || words.pointsBack.test(subject));
      if (!told(LINK_END_A, LINK_END_B) && !told(LINK_END_B, LINK_END_A) && !words.pointsBack.test(other)) return 'a contrast of two others';
    }
    if (match && !both && !words.pointsBack.test(pair) && !cue.test(said.replace(match[0], ' ').replace(words.contrastAlone, ' ')))
      return 'a contrast of two others';
  }
  return undefined;
}

function overlapsAny(start: number, end: number, ranges: readonly { start: number; end: number }[]): boolean {
  return ranges.some((range) => range.start < end && start < range.end);
}

/**
 * The code checks on one passage's relations, the same for a tie and a link: a type on the list,
 * both names among the passage's entries and different, the quote in the passage, outside its
 * notes, inside one paragraph and no longer than `LINK_QUOTE_MAX_WORDS`, both ends named in the
 * quote's sentence, ends of the subkinds the type allows, the type shown by its words, and ends
 * that count in the book. A link, which no client shows as a fact, may have its ends in the quote's
 * block instead, unless it sets a substance or an apparatus against something, and one given the
 * wrong way round is turned when its type reads only one way.
 *
 * An end suits a type when what the passage calls it and what the whole book calls it both do.
 * The type is shown by a cue word in the quote, names left out; for a link also by one in its
 * sentence between the two ends and `LINK_CUE_REACH` words either side of them, or by a structure
 * of the lexicon over the sentence. A cue that the words near it deny, in the quote or beside the
 * ends, drops a tie as well as a link. A language without cue words keeps nothing.
 *
 * What a thing is composed of is read only where the sentence states it of the two (see `linkStated`),
 * and a pair given the wrong way round is dropped. A substance or an apparatus is part of something
 * only so, and what an apparatus contains is no part of it unless it is an apparatus too. Either is
 * set against something only by such a wording or a word that says nothing else.
 *
 * A tie is also shown by a structure of the lexicon over the sentence, and one of family only so (see
 * `tieStated`). A quote someone says of themselves or to another shows no tie unless it names both.
 * One of family may name an end by "he" or "his" where nobody else can be meant (see
 * `tieStatedByPronoun`), and a parent and a child given the wrong way round are turned. Work and
 * teaching the sentence states from b to a are dropped, and so is a link whose cue is said of others
 * (see `misread`).
 *
 * An end the merge or the cast leaves out drops a tie or link. `kept` holds only the tie types every client knows; the rest are links.
 */
export function checkNonFictionLinks(
  relations: readonly unknown[],
  passage: Pick<StoryPassage, 'id' | 'text'>,
  cast: NonFictionLinksCast,
  placement: Readonly<Record<string, number>>,
  lexicon: NonFictionLexicon = nonFictionLexicon('en'),
  noteRanges: readonly { start: number; end: number }[] = [],
): NonFictionLinksResult {
  const text = passage.text;
  const result: NonFictionLinksResult = { passage: passage.id, narrator: null, kept: [], dropped: [], links: [], droppedLinks: [] };
  const search = nameSearchText(straight(text), !!lexicon.story.canonicalNameMatches);
  for (const item of relations) {
    const relation = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const type = typeOf(relation.type);
    const quote = typeof relation.quote === 'string' ? relation.quote : '';
    let a = cast.lookup.get(nameKey(cleanName(relation.a)));
    let b = cast.lookup.get(nameKey(cleanName(relation.b)));
    const tie = TIE_TYPES.has(type) ? NON_FICTION_TIE_ENDS[type as StoryGuideNonFictionTieType] : undefined;
    const ends = tie ?? storyGuideLinkType(type);
    let aEntity = a === undefined ? undefined : placement[nameKey(a)];
    let bEntity = b === undefined ? undefined : placement[nameKey(b)];
    const span = findQuote(quote, text, lexicon.story, search);
    let reason: StoryTieDropReason | null = null;
    let detail: NonFictionTieDropDetail | undefined;
    let rule: NonFictionLinkRule | undefined;
    let evidence: NonFictionLink['evidence'] = 'quote';
    let reversed = false;
    if (!ends) reason = 'type not on the list';
    else if (a === undefined || b === undefined) reason = 'name not in the cast';
    else if (aEntity === undefined || bEntity === undefined) {
      reason = 'name not in the cast';
      rule = 'an end is a minor entry';
    } else if (a === b || aEntity === bEntity) reason = 'points at itself';
    else if (!span) reason = 'quote not in the passage';
    else if (overlapsAny(span[0], span[1], noteRanges)) {
      reason = 'quote not in the passage';
      detail = 'quote inside a note';
    } else if (text.slice(span[0], span[1]).includes('\n') || splitWords(text.slice(span[0], span[1])).length > LINK_QUOTE_MAX_WORDS) {
      reason = 'type not shown by the quote';
      detail = 'quote too long';
    } else {
      const suits = (allowed: readonly StoryGuideSubkind[], name: string) =>
        allowed.includes(cast.subkindOf.get(name)!) && allowed.includes(cast.bookSubkindOf.get(name) ?? cast.subkindOf.get(name)!);
      const fits = (from: string, to: string) => suits(ends.from, from) && suits(ends.to, to);
      const oneWay = !ends.from.some((subkind) => ends.to.includes(subkind));
      if (!tie && oneWay && !fits(a, b) && fits(b, a)) {
        [a, b, aEntity, bEntity] = [b, a, bEntity, aEntity];
        reversed = true;
      }
      let endA: LinkEnd = { names: cast.namesOf.get(a)!, person: PEOPLE.has(cast.subkindOf.get(a)!) };
      let endB: LinkEnd = { names: cast.namesOf.get(b)!, person: PEOPLE.has(cast.subkindOf.get(b)!) };
      const blockStart = text.lastIndexOf('\n', span[0]) + 1;
      const nextBreak = text.indexOf('\n', span[1] - 1);
      const blockEnd = nextBreak < 0 ? text.length : nextBreak;
      const [from, to] = sentenceAround(text, span[0], span[1], blockStart, blockEnd);
      const inA = namer(endA.names, endA.person, lexicon);
      const inB = namer(endB.names, endB.person, lexicon);
      const sentence = text.slice(from, to);
      const block = text.slice(blockStart, blockEnd);
      const family = FAMILY.has(type);
      const cue = tie ? lexicon.tieCues[type as StoryGuideNonFictionTieType] : lexicon.linkCues[type as StoryGuideLinkType];
      const is = (name: string, subkind: StoryGuideSubkind) => cast.subkindOf.get(name) === subkind || cast.bookSubkindOf.get(name) === subkind;
      const material = [a, b].some((name) => [...MATERIAL].some((subkind) => is(name, subkind)));
      if (inA(sentence) && inB(sentence)) evidence = 'quote';
      else if (!tie && !(type === 'contrasts_with' && material) && inA(block) && inB(block)) evidence = 'paragraph';
      else reason = 'a side is not named near the quote';
      let stated = false;
      if (family && fits(a, b)) {
        const inSentence = !reason;
        const at = span[0] - blockStart;
        // The clause of a doubt must not reach back over a note mark into the sentence before.
        const own = pronounSentences(straight(block), lexicon).find(([start, end]) => start <= at && at < end);
        const states = (one: [LinkEnd, number], other: [LinkEnd, number], turned = false): StoryTie['evidence'] | undefined => {
          const tieType = type as StoryGuideNonFictionTieType;
          const read = turned ? own && !insideQuotation(block, at) && block.slice(...own) : sentence;
          if (inSentence && read && tieStated(tieType, read, one[0], other[0], cast, lexicon, turned)) return 'quote';
          return tieStatedByPronoun(tieType, block, at, one, other, cast, placement, lexicon, text) ? 'paragraph' : undefined;
        };
        const ends: [LinkEnd, number][] = [
          [endA, aEntity],
          [endB, bEntity],
        ];
        let shown = states(ends[0], ends[1]);
        if (!shown && type === 'parent_of') {
          shown = states(ends[1], ends[0], true);
          if (shown) {
            [a, b, aEntity, bEntity, endA, endB] = [b, a, bEntity, aEntity, endB, endA];
            reversed = true;
          }
        }
        if (shown) {
          stated = true;
          evidence = shown === 'quote' ? 'quote' : 'paragraph';
          reason = null;
        }
      }
      if (!reason && !fits(a, b)) {
        reason = 'type not shown by the quote';
        detail = 'ends do not fit the type';
      } else if (!reason && !cue) {
        reason = 'type not shown by the quote';
        detail = 'no cue words for the language';
      } else if (!reason) {
        const marked = evidence === 'quote' ? markEnds(sentence, endA, endB, lexicon) : '';
        const said = text.slice(span[0], span[1]);
        /** A vessel contains what is no part of it. */
        const holds = (part: string, whole: string) => is(whole, 'apparatus') && !is(part, 'apparatus');
        /** The sentence with longer names of other entries left whole: "oil of cloves" is no oil, and no cloves. */
        const strictly = (one: LinkEnd, other: LinkEnd) =>
          evidence === 'quote'
            ? markEnds(
                sentence,
                one,
                other,
                lexicon,
                [...cast.namesOf.values()].filter((names) => names !== one.names && names !== other.names).flat(),
              )
            : '';
        const structure = family
          ? stated
          : tie
            ? tieStated(type as StoryGuideNonFictionTieType, sentence, endA, endB, cast, lexicon)
            : (lexicon.linkStructures[type as StoryGuideLinkType] ?? []).some((pattern) => pattern.test(marked)) ||
              linkStated(type as StoryGuideLinkType, strictly(endA, endB), holds(a, b), lexicon);
        if (tie && lexicon.addressed?.test(said) && !(inA(said) && inB(said))) {
          reason = 'type not shown by the quote';
          rule = 'said by someone in a quote';
        } else if (family && !structure) {
          reason = 'type not shown by the quote';
          rule = 'family not stated of the two';
        } else if (!structure && tie && lexicon.tieReversed[type as StoryGuideNonFictionTieType]?.some((pattern) => pattern.test(marked))) {
          reason = 'type not shown by the quote';
          rule = 'stated the other way round';
        } else if (type === 'part_of' && !structure && linkStated(type, strictly(endB, endA), holds(b, a), lexicon)) {
          reason = 'type not shown by the quote';
          rule = 'stated the other way round';
        } else if (type === 'part_of' && !structure && lexicon.linkMisread?.joined.test(marked)) {
          reason = 'type not shown by the quote';
          rule = 'put together with the other, no part of it';
        } else if (!tie) {
          const target = cast.bookSubkindOf.get(b) ?? cast.subkindOf.get(b)!;
          rule =
            structure && (type === 'contrasts_with' || type === 'example_of')
              ? undefined
              : misread(type, markEnds(said, endA, endB, lexicon), marked, target, cue!, lexicon);
          if (rule) reason = 'type not shown by the quote';
        }
        if (!reason && !structure) {
          const [head, words, tail] = [text.slice(from, span[0]), said, text.slice(span[1], to)].map((part) =>
            withoutNames(part, [...endA.names, ...endB.names], lexicon),
          );
          const quoted = { text: head + words + tail, start: head.length, end: head.length + words.length };
          const sure = (type === 'contrasts_with' && material && lexicon.linkMisread?.contrastSure) || cue!;
          const stretches = [quoted, betweenEnds(marked)];
          const [inQuote, beside] = stretches.map((stretch) => readCue(stretch, sure, lexicon.cueDenied));
          if (stretches.some((stretch) => readCue(stretch, cue!, lexicon.cueDenied).denied > 0)) {
            reason = 'type not shown by the quote';
            rule = 'cue negated';
          } else if (inQuote.shown + (tie ? 0 : beside.shown) === 0) reason = 'type not shown by the quote';
          else if (type === 'part_of' && material) {
            reason = 'type not shown by the quote';
            rule = 'no part stated of the two';
          }
        }
      }
      if (!reason && (cast.minor.has(a) || cast.minor.has(b))) {
        reason = 'name not in the cast';
        rule = 'an end is a minor entry';
      }
    }
    if (reason || !span || a === undefined || b === undefined || aEntity === undefined || bEntity === undefined) {
      const given = reversed ? [b, a] : [a, b];
      const drop: NonFictionCheckedDrop = {
        a: given[0] ?? cleanName(relation.a),
        type,
        b: given[1] ?? cleanName(relation.b),
        quote,
        reason: reason ?? 'name not in the cast',
        ...(detail ? { detail } : {}),
        ...(rule ? { rule } : {}),
      };
      (tie || !ends ? result.dropped : result.droppedLinks).push(drop);
      continue;
    }
    const at: PassageSpan = { passage: passage.id, offset: span[0], text: text.slice(span[0], span[1]) };
    if (tie) {
      const kept: NonFictionCheckedTie = { a, type: type as StoryGuideNonFictionTieType, b, aEntity, bEntity, quote: at, evidence };
      result.kept.push(reversed ? { ...kept, reversed: true } : kept);
    } else {
      result.links.push({
        a,
        type: type as StoryGuideLinkType,
        b,
        aEntity,
        bEntity,
        quote: at,
        evidence,
        ...(reversed ? { reversed: true as const } : {}),
      });
    }
  }
  return withoutRepeatedTurns(result);
}

/** A turned tie that the same words already show the right way round counts once. */
function withoutRepeatedTurns(result: NonFictionLinksResult): NonFictionLinksResult {
  const end = (tie: StoryTie) => tie.quote.offset + tie.quote.text.length;
  const repeated = result.kept.filter(
    (tie, index) =>
      tie.reversed &&
      result.kept.some(
        (other, place) =>
          (!other.reversed || place < index) &&
          other.type === tie.type &&
          other.aEntity === tie.aEntity &&
          other.bEntity === tie.bEntity &&
          other.quote.offset < end(tie) &&
          tie.quote.offset < end(other),
      ),
  );
  for (const { a, type, b, quote } of repeated) {
    result.dropped.push({ a: b, type, b: a, quote: quote.text, reason: 'type not shown by the quote', rule: 'already kept from the same words' });
  }
  result.kept = result.kept.filter((tie) => !repeated.includes(tie));
  return result;
}

/**
 * Whether any paragraph of the passage names two of its entries that a link could join: different
 * entities, both in the cast. Without such a pair every relation would be dropped, so the passage
 * is not asked about.
 */
export function nonFictionLinkable(
  passage: Pick<StoryPassage, 'text'>,
  cast: NonFictionLinksCast,
  placement: Readonly<Record<string, number>>,
  lexicon: NonFictionLexicon = nonFictionLexicon('en'),
): boolean {
  const entries = [...cast.namesOf]
    .filter(([name]) => !cast.minor.has(name) && placement[nameKey(name)] !== undefined)
    .map(([name, names]) => ({
      entity: placement[nameKey(name)],
      named: namer(names, PEOPLE.has(cast.subkindOf.get(name)!), lexicon),
    }));
  if (entries.length < 2) return false;
  return passage.text.split('\n').some((block) => {
    const here = entries.filter((entry) => entry.named(block));
    return here.some((one) => here.some((other) => other.entity !== one.entity));
  });
}

function passagesWithCast(text: TextStepResult, names: ReadonlyMap<string, unknown>): StoryPassage[] {
  return text.passages.filter((passage) => names.has(passage.id));
}

const MINOR = new WeakMap<object, Set<number>>();

/** `ties` for non-fiction: each passage's literal ties and its links with quotes, on the fast slot, passages in parallel. */
export function nonFictionLinksAiStep(): AiStep<StoryGuideSubject> {
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const text = textResult(ctx) as NonFictionTextResult;
    const passage = passageById(text, id);
    const names = namesResults(ctx) as Map<string, NonFictionNamesResult>;
    const merge = mergeResult(ctx) as NonFictionMergeResult;
    const review = reviewResult(ctx);
    let minor = MINOR.get(review);
    if (!minor) MINOR.set(review, (minor = nonFictionLinkMinor(merge, review)));
    const placement = merge.placement[id] ?? {};
    return {
      passage,
      cast: nonFictionLinksCast(names.get(id) ?? { entries: [] }, { placement, subkinds: merge.subkinds, minor }),
      placement,
      noteRanges: text.noteRanges?.[id] ?? [],
    };
  };
  return {
    id: 'ties',
    version: 6,
    slot: 'fast',
    dependsOn: ['text', 'names', 'merge', 'review'],
    units: (ctx) => passagesWithCast(textResult(ctx), namesResults(ctx)).map((passage) => ({ id: passage.id })),
    fingerprint: (ctx, unit) => {
      const { passage, cast } = prepare(ctx, unit.id);
      const request = nonFictionLinksRequest(passage.text, cast);
      const read = [...cast.namesOf.keys()].map((name) => [name, cast.bookSubkindOf.get(name) ?? '', cast.minor.has(name)]);
      return hashOf('nonfiction-links', request.system, request.user, request.schema, read);
    },
    async run(ctx, unit) {
      const { passage, cast, placement, noteRanges } = prepare(ctx, unit.id);
      const lexicon = nonFictionLexicon(ctx.subject.text.language);
      if (!lexicon.supported || !nonFictionLinkable(passage, cast, placement, lexicon)) {
        return checkNonFictionLinks([], passage, cast, placement, lexicon, noteRanges);
      }
      const answers = await splitWhileTooLong(passage.text, (part) =>
        askForJson(ctx, nonFictionLinksRequest(part, cast), readNonFictionLinksAnswer, 'relations'),
      );
      return checkNonFictionLinks(answers.flat(), passage, cast, placement, lexicon, noteRanges);
    },
  };
}
