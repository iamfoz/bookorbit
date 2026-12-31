import { STORY_GUIDE_SUBKINDS, STORY_GUIDE_SUBKIND_KINDS, type StoryGuideSubkind } from '@bookorbit/types';

import type { AiStep, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { splitWhileTooLong } from '../../../ai-jobs/ai-split';
import { blankSpans, citationSpans, insideSpans, noteBlockSpans, type TextSpan } from '../../text/citations';
import { askForJson } from '../json-reply';
import {
  WORD_CHAR,
  escapeRegExp,
  isNumberOnly,
  locateName,
  nameKey,
  namePattern,
  nameSearchText,
  splitWords,
  startsUpper,
  straight,
  stripChars,
  type NameSearchText,
} from '../name-text';
import {
  NAMES_MAX_OUTPUT_TOKENS,
  bookFilter,
  countMentions,
  dropRoleNames,
  nameCandidates,
  plainWords,
  validateEntries,
  type NamesBook,
  type RawNameEntry,
} from '../names-step';
import { passageById, textResult } from '../step-context';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { PassageSpan } from '../story-guide.types';
import type { StoryPassage } from '../text-step';
import { findQuote } from '../ties-step';
import { nonFictionCastLexicon, type NonFictionCastLexicon, type NonFictionDefiningCues } from './nonfiction-cast-lexicon';
import { nonFictionLexicon, type NonFictionLexicon } from './nonfiction-lexicon';
import type { NonFictionTextResult } from './nonfiction-text-step';
import { IDEA_LIKE_SUBKINDS, type NonFictionNameDropReason, type NonFictionNameEntry, type NonFictionNamesResult } from './nonfiction.types';

/** Any change to it bumps the step's version. */
export const NON_FICTION_NAMES_SYSTEM =
  'You build the reference list for one passage of a non-fiction book: the people, organisations, places, works, ideas, substances and ' +
  'apparatus a reader of the book may want to look up later, grouped by what each refers to.\n\n' +
  'List:\n' +
  '- every person, organisation, school of thought, place, work, law and event the passage names;\n' +
  '- the few terms and concepts the passage defines or its argument turns on, about eight at most, even when they are written without a ' +
  'capital ("the tyranny of the majority", "natural selection"). Leave out abstract nouns the passage merely uses;\n' +
  '- beside those, about four more at most: a demonstration, game, mixture or process the passage calls by a name of its own ("blind ' +
  'man\'s buff", "puddling"), a phrase it makes its own, and an unfamiliar word for something it shows or explains, even a verb ' +
  '("retted"). One use is enough;\n' +
  '- the few substances and pieces of apparatus the passage itself is about, about eight more at most, also without a capital. Leave out ' +
  'materials, goods and tools it merely mentions or uses in passing: most passages of most books have none to list. An old, foreign or ' +
  'technical name ("madder", "quern") is what a reader looks up, so choose it before an everyday word ("broom", "nail"), which is an ' +
  'entry only where the passage explains the thing itself, however often it is used.\n\n' +
  'For each entry give:\n' +
  '- "name": its fullest name, exactly as the passage prints it. For a term, concept, substance or apparatus, the shortest wording ' +
  'the passage itself uses for it, at most six words, without "the" or "a" in front; for a substance its plain name, not a piece of it ' +
  '("slate", not "slate roof").\n' +
  '- "aliases": every other wording the passage uses for the same one, exactly as printed. Never a description, a pronoun or a role such ' +
  'as "the author" or "this principle". Each alias belongs to one entry only. Only join two names when the passage shows they are the ' +
  'same one.\n' +
  '- "subkind", one of:\n' +
  '  person: one human being, real or legendary. A plural or collective noun for people ("the Greeks", "believers", "the clergy") is a ' +
  'school or an organisation, never a person.\n' +
  '  organisation: a company, government body, church as an institution, university, court or other body that acts as one.\n' +
  '  school: a school of thought, movement, sect, creed or party of opinion.\n' +
  '  place: a country, region, city, building or other place.\n' +
  '  work: a book, paper, essay, speech, poem, picture or other titled piece of writing or art, never a device or a ship.\n' +
  '  law: a statute, treaty, constitution, code or doctrine named as a legal text.\n' +
  '  event: a war, revolution, trial, council, period or other event.\n' +
  '  experiment: a trial, demonstration, study, survey or case the passage gives a name of its own.\n' +
  '  substance: a material, chemical, gas, metal or other stuff of which the passage says something a reader may want to look up, such as ' +
  'what it is, how it is made or how it behaves, not one it merely mentions or uses.\n' +
  '  apparatus: a device, instrument, machine or lamp the passage explains, or one with a name of its own ("spinning jenny"). Never a plain ' +
  'vessel, tube, stand, tool or container that only holds or carries something, whatever it is made of ("stone trough").\n' +
  '  concept: an idea, principle, theory or distinction the argument uses.\n' +
  '  term: a word or phrase the passage gives a meaning of its own.\n' +
  '- "what": what it is and what the passage uses it for, in at most twelve words, from this passage only.\n' +
  '- "definition": for a term, concept, substance or apparatus the passage defines, the exact words of the passage that define it, ' +
  'at most thirty, copied character for character from one paragraph that also names it. An empty string when the passage does not define it.\n\n' +
  'Ignore footnote and endnote markers (a number in square brackets, a small number after a word). Never list a name that appears only ' +
  'in a note, a source reference or a citation in brackets. ' +
  "The book's title and its author are given before the passage: neither is ever an entry, but a concept the title names is still listed as a concept. Leave out days, months, chapter headings and " +
  'words capitalised only because they start a sentence.\n\n' +
  'After the passage comes a checklist of capitalised and quoted words and phrases found in it. Use it so that nothing is missed. Many ' +
  'items are not entries; leave those out. What the passage writes without a capital is mostly not in it. Never add a name the passage does not use.\n\n' +
  'Describe each entry only from what this passage states. Never use what you know about the book, its author or its subject from ' +
  'elsewhere.';

export const NON_FICTION_NAMES_SHAPE =
  '\n\nAnswer with JSON only, in this shape: {"entries": [{"name": "...", "aliases": ["..."], "subkind": "person, organisation, school, ' +
  'place, work, law, event, experiment, substance, apparatus, concept or term", "what": "...", "definition": "..."}]}';

export const NON_FICTION_NAMES_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    entries: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          aliases: { type: 'array', items: { type: 'string' } },
          subkind: { type: 'string' },
          what: { type: 'string' },
          definition: { type: 'string' },
        },
        required: ['name', 'aliases', 'subkind', 'what', 'definition'],
        additionalProperties: false,
      },
    },
  },
  required: ['entries'],
  additionalProperties: false,
};

/** A term, concept, substance or apparatus is at most this many words. */
export const TERM_MAX_WORDS = 6;
/** A work, law, event, experiment or school goes by its title, which may be longer. */
export const TITLE_MAX_WORDS = 16;
/** The prompt asks for at most thirty defining words; a longer quote is a paragraph, not a definition. */
export const DEFINITION_MAX_WORDS = 60;
/** The checklist lists at most this many term candidates. */
const MAX_TERM_CANDIDATES = 80;

const SUBKINDS: ReadonlySet<string> = new Set(STORY_GUIDE_SUBKINDS);
const SUBKIND_SPELLINGS: Readonly<Record<string, StoryGuideSubkind>> = {
  organization: 'organisation',
  'school of thought': 'school',
  material: 'substance',
  chemical: 'substance',
  device: 'apparatus',
  instrument: 'apparatus',
};
/** Subkinds named by a proper name, which the story checks on names fit. The others may be written without a capital. */
const PROPER_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['person', 'organisation', 'place']);
const TERM_EDGE_CHARS = ' \t"\'.,;:!?()[]\u201C\u201D\u2018\u2019\u00AB\u00BB';

/** One of the subkinds; an answer outside them is filed as a term. */
export function entrySubkind(value: string): StoryGuideSubkind {
  const plain = value.trim().toLowerCase();
  return SUBKINDS.has(plain) ? (plain as StoryGuideSubkind) : (SUBKIND_SPELLINGS[plain] ?? 'term');
}

/** An entry as the model wrote it. `kind` is the kind its subkind is filed under. */
export interface RawNonFictionEntry extends RawNameEntry {
  subkind: StoryGuideSubkind;
  definition: string;
}

export interface NonFictionNamesAnswer {
  entries: RawNonFictionEntry[];
}

function termWords(name: string): string[] {
  return splitWords(name)
    .map((word) => stripChars(word, TERM_EDGE_CHARS).toLowerCase())
    .filter(Boolean);
}

/** The most words a name of this subkind may have. */
export function nameMaxWords(subkind: StoryGuideSubkind): number {
  return IDEA_LIKE_SUBKINDS.has(subkind) ? TERM_MAX_WORDS : TITLE_MAX_WORDS;
}

/** Whether a wording can name a term: one to `maxWords` words, not a number, and not made only of pronouns, calendar words and connectives. */
export function isTerm(name: string, lexicon: NonFictionLexicon, maxWords = TERM_MAX_WORDS): boolean {
  const words = termWords(name);
  if (words.length < 1 || words.length > maxWords || !/\p{L}/u.test(name)) return false;
  if (isNumberOnly(name, lexicon.story.numberOnly)) return false;
  return !words.every((word) => lexicon.termStop.has(word.replace(/['\u2019]s$/u, '')));
}

/** A phrase cut where its sentence goes on, without articles and connectives at either end. */
function termOf(phrase: string, lexicon: NonFictionLexicon): string {
  let words = splitWords(phrase);
  const stop = words.findIndex((word, index) => index > 0 && lexicon.termBreak.has(stripChars(word, TERM_EDGE_CHARS).toLowerCase()));
  if (stop > 0) words = words.slice(0, stop);
  const edge = (word: string) => lexicon.termStop.has(stripChars(word, TERM_EDGE_CHARS).toLowerCase());
  while (words.length > 0 && edge(words[0])) words = words.slice(1);
  while (words.length > 0 && edge(words[words.length - 1])) words = words.slice(0, -1);
  return stripChars(words.join(' '), TERM_EDGE_CHARS);
}

/**
 * Terms the checklist adds to the capitalised runs: phrases in quotation marks, and the words that
 * follow a definition cue ("known as", "the doctrine of") where the language has such cues.
 */
export function termCandidates(text: string, lexicon: NonFictionLexicon): string[] {
  const found = new Map<string, string>();
  const add = (phrase: string) => {
    const term = termOf(phrase, lexicon);
    if (term && isTerm(term, lexicon) && !found.has(term.toLowerCase())) found.set(term.toLowerCase(), term);
  };
  for (const match of text.matchAll(lexicon.quotedPhrase)) add(match[1]);
  if (lexicon.definitionCue) for (const match of text.matchAll(lexicon.definitionCue)) add(match[1]);
  return [...found.values()].slice(0, MAX_TERM_CANDIDATES);
}

/** The request for one passage, or one piece of it after a reply was cut short. */
export function nonFictionNamesRequest(book: NamesBook, text: string, lexicon: NonFictionLexicon = nonFictionLexicon('en')): AiStepRequest {
  const by = book.authors.filter((author) => author.trim()).join(' and ');
  const capitalised = nameCandidates(text, lexicon.story);
  const known = new Set(capitalised.map((item) => item.toLowerCase()));
  const checklist = [...capitalised, ...termCandidates(text, lexicon).filter((term) => !known.has(term.toLowerCase()))];
  const user =
    `Book: ${book.title}${by ? `, by ${by}` : ''}\n\nPassage:\n` + text + '\n\nChecklist:\n' + checklist.join('\n') + NON_FICTION_NAMES_SHAPE;
  const system = lexicon.story.namesRule ? `${NON_FICTION_NAMES_SYSTEM}\n\n${lexicon.story.namesRule}` : NON_FICTION_NAMES_SYSTEM;
  return { system, user, schema: NON_FICTION_NAMES_SCHEMA, maxOutputTokens: NAMES_MAX_OUTPUT_TOKENS, effort: 'medium' };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The answer's entries, or null when it has no list of them. */
export function readNonFictionNamesAnswer(answer: Record<string, unknown>): NonFictionNamesAnswer | null {
  if (!Array.isArray(answer.entries)) return null;
  const entries = answer.entries.flatMap((item): RawNonFictionEntry[] => {
    if (item === null || typeof item !== 'object') return [];
    const entry = item as Record<string, unknown>;
    const subkind = entrySubkind(text(entry.subkind) || text(entry.kind));
    return [
      {
        name: text(entry.name).trim(),
        aliases: Array.isArray(entry.aliases) ? entry.aliases.filter((alias): alias is string => typeof alias === 'string') : [],
        kind: STORY_GUIDE_SUBKIND_KINDS[subkind],
        what: text(entry.what),
        subkind,
        definition: text(entry.definition),
      },
    ];
  });
  return { entries };
}

/** A span of a passage's text. */
export type Occurrence = [start: number, end: number];

interface PassageSearch {
  search: NameSearchText;
  canonical: boolean;
  lexicon: NonFictionLexicon;
  passage: Pick<StoryPassage, 'id' | 'text'>;
}

/** Every place the passage writes a name as whole words: as printed for a proper name, in any case for a term. */
function occurrences(name: string, proper: boolean, at: PassageSearch): Occurrence[] {
  if (!name.trim()) return [];
  const pattern = namePattern(name, proper ? at.lexicon.story.nameInflection : null, proper ? 'gu' : 'giu', at.canonical);
  const found = [...at.search.text.matchAll(pattern)].map((match): Occurrence => at.search.rawSpan(match.index, match.index + match[0].length));
  if (found.length > 0 || !proper) return found;
  const loose = locateName(at.passage.text, name, at.lexicon.story.nameInflection, at.canonical, at.search);
  return loose ? [[loose.offset, loose.offset + loose.text.length]] : [];
}

const BRACKETS: readonly (readonly [open: string, close: string])[] = [
  ['(', ')'],
  ['[', ']'],
];

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** A name without the quotation marks and punctuation around it. A bracket at its edge stays when its partner is inside the name. */
export function trimName(name: string): string {
  const trimmed = stripChars(name, TERM_EDGE_CHARS);
  let start = name.indexOf(trimmed);
  let end = start + trimmed.length;
  for (const [open, close] of BRACKETS) {
    const inside = name.slice(start, end);
    if (countOf(inside, open) > countOf(inside, close) && name[end] === close) end++;
    else if (countOf(inside, close) > countOf(inside, open) && start > 0 && name[start - 1] === open) start--;
  }
  return name.slice(start, end);
}

/** A name up to a bracket that never closes, or from after one that never opened; the name itself when its brackets pair up. */
export function withoutOpenBracket(name: string): string {
  for (const [open, close] of BRACKETS) {
    if (countOf(name, open) > countOf(name, close)) return trimName(name.slice(0, name.lastIndexOf(open)));
    if (countOf(name, close) > countOf(name, open)) return trimName(name.slice(name.indexOf(close) + 1));
  }
  return name;
}

const SENTENCE_OPENERS = '.!?:;"\u201C\u2018(\u2014';

/** Whether a place in a text is inside a sentence: not at the start of the text or a line, nor after a mark that ends a sentence or opens a quote. */
function insideSentence(text: string, offset: number): boolean {
  const before = text.slice(0, offset);
  const kept = before.trimEnd();
  return kept.length > 0 && !before.slice(kept.length).includes('\n') && !SENTENCE_OPENERS.includes(kept[kept.length - 1]);
}

/**
 * A name without the article in front of it ("the Lollards" is "Lollards"). The article stays when the
 * passage prints it with a capital inside a sentence, where it is part of the name ("The Hague").
 */
export function withoutArticle(name: string, passageText: string, cast: NonFictionCastLexicon): string {
  const words = splitWords(name);
  if (words.length < 2 || !cast.articles.has(words[0].toLowerCase())) return name;
  if (cast.articleBound.has(stripChars(words[1], TERM_EDGE_CHARS).toLowerCase())) return name;
  if (startsUpper(words[0]) && [...passageText.matchAll(namePattern(name))].some((match) => insideSentence(passageText, match.index))) return name;
  return name.slice(name.indexOf(words[0]) + words[0].length).trimStart();
}

const WORD = `${WORD_CHAR}(?:${WORD_CHAR}|['\u2019-])*`;
const WORDS_BEFORE = new RegExp(`((?:${WORD}\\s+){0,3})$`, 'u');
const WORD_AFTER = new RegExp(`^[\\s\u2014-]*(${WORD})`, 'u');

/** The words right before and the word right after a place in a text, as printed, with no punctuation between. */
function around(text: string, [start, end]: Occurrence): { before: string[]; after: string | null } {
  return {
    before: splitWords(WORDS_BEFORE.exec(text.slice(Math.max(0, start - 60), start))?.[1] ?? ''),
    after: WORD_AFTER.exec(text.slice(end, end + 40))?.[1] ?? null,
  };
}

function lowerWord(word: string | null | undefined): boolean {
  return !!word && word === word.toLowerCase() && word !== word.toUpperCase();
}

/** A capitalised plural names a group when at least this share of its uses in the passage show one. */
export const GROUP_USE_SHARE = 0.5;

/**
 * Whether a one-word name the model filed as a person names people as a group: a plural written
 * without a capital ("heretics"); a plural of a word for a people ("Europeans", "Frenchmen"), unless
 * a word such as "was" follows it more often than its uses show a plural, as it does one person's
 * name ("Huysmans was"); another plural that mostly stands right after a word such as "the" or
 * before "are" ("the Lollards"), which one person's name ending in "s" does not; a word for a member mostly right after "a" or "an" ("a
 * Unitarian"); or a word for a whole people mostly right after "the" with no noun following ("the
 * French").
 */
export function namesGroup(name: string, found: readonly Occurrence[], passageText: string, cast: NonFictionCastLexicon): boolean {
  if (!cast.pluralEnding || !cast.demonymEnding || !cast.memberEnding || !cast.collectiveEnding) return false;
  if (splitWords(name).length !== 1) return false;
  const contexts = found.map((occurrence) => around(passageText, occurrence));
  const lead = (before: readonly string[]) => before.at(-1)?.toLowerCase() ?? '';
  const mostly = (uses: readonly unknown[]) => uses.length > 0 && uses.length >= contexts.length * GROUP_USE_SHARE;
  if (cast.pluralEnding.test(name)) {
    if (name === name.toLowerCase()) return true;
    const plural = contexts.filter(({ before, after }) => cast.pluralDeterminers.has(lead(before)) || (!!after && cast.pluralVerbs.has(after)));
    if (contexts.filter(({ after }) => !!after && cast.singularVerbs.has(after)).length > plural.length) return false;
    return cast.demonymEnding.test(name.replace(cast.pluralEnding, '')) || mostly(plural);
  }
  if (cast.memberEnding.test(name) && mostly(contexts.filter(({ before }) => cast.indefiniteArticles.has(lead(before))))) return true;
  return (
    cast.collectiveEnding.test(name) && mostly(contexts.filter(({ before, after }) => cast.articles.has(lead(before)) && !describes(after, cast)))
  );
}

/** Whether a word after a name is what the name describes: a word without a capital that carries content ("Roman empire"). */
function describes(after: string | null, cast: NonFictionCastLexicon): boolean {
  return lowerWord(after) && !cast.functionWords.has(after!);
}

/** Whether a place in a text uses a wording before the noun it describes ("social" in "social tyranny"). */
export function beforeNoun(text: string, occurrence: Occurrence, cast: NonFictionCastLexicon): boolean {
  return describes(around(text, occurrence).after, cast);
}

/**
 * Whether a one-word name the model filed as a place is only the adjective of one ("German", "Roman"):
 * it ends as such adjectives do, the passage uses it before a noun ("Roman empire") and never as a
 * place, after "the" or a word such as "in" with no noun following.
 */
export function placeAdjective(name: string, found: readonly Occurrence[], passageText: string, cast: NonFictionCastLexicon): boolean {
  if (!cast.demonymEnding || splitWords(name).length !== 1 || !cast.demonymEnding.test(name)) return false;
  const contexts = found.map((occurrence) => around(passageText, occurrence));
  if (!contexts.some(({ after }) => describes(after, cast))) return false;
  return !contexts.some(({ before, after }) => {
    const lead = before.at(-1)?.toLowerCase();
    return !!lead && (cast.articles.has(lead) || cast.locatives.has(lead)) && !describes(after, cast);
  });
}

export type NonFictionNameDropDetail = 'leading-determiner' | 'finite-verb' | 'unbalanced-bracket' | 'adjective-of-a-place' | 'book-title';

/**
 * Why a wording cannot name a term, concept, substance or apparatus, or null when it can: it points instead of naming
 * ("this doctrine"), it is a clause ("freedom cannot require"), or a bracket in it never closes. A
 * word in capitals is an abbreviation, never a verb ("IS curve"). Whether a one-word name is only
 * an adjective is for the merge to say, which sees every use in the book.
 */
export function termFragment(name: string, cast: NonFictionCastLexicon): NonFictionNameDropDetail | null {
  if (BRACKETS.some(([open, close]) => countOf(name, open) !== countOf(name, close))) return 'unbalanced-bracket';
  const words = splitWords(name)
    .map((word) => stripChars(word, TERM_EDGE_CHARS))
    .filter(Boolean);
  if (words.length === 0) return null;
  if (cast.determiners.has(words[0].toLowerCase())) return 'leading-determiner';
  const abbreviation = (word: string) => word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase();
  if (words.some((word) => !abbreviation(word) && cast.finiteVerbs.has(word.toLowerCase()))) return 'finite-verb';
  return null;
}

/** A title as it is compared: plain words, without the words a citation drops from its front and without the author's name before it. */
function citedTitle(name: string, authorWords: ReadonlySet<string>, lexicon: NonFictionLexicon, cast: NonFictionCastLexicon): string {
  const words = plainWords(name, lexicon.story).split(' ').filter(Boolean);
  let from = 0;
  while (from < words.length - 1 && authorWords.has(words[from].replace(/'s?$/u, ''))) from++;
  while (from < words.length - 1 && cast.titleLead.has(words[from])) from++;
  return words.slice(from).join(' ');
}

/**
 * Whether a wording names the book itself: its title, with or without the words a citation drops
 * from its front ("Liberty" for "On Liberty"), for a work; or that title after the author's name
 * ("Mill's Liberty") for any entry.
 */
export function namesTheBook(name: string, work: boolean, book: NamesBook, lexicon: NonFictionLexicon, cast: NonFictionCastLexicon): boolean {
  const authorWords = new Set(book.authors.flatMap((author) => plainWords(author, lexicon.story).split(' ').filter(Boolean)));
  const title = citedTitle(book.title, new Set(), lexicon, cast);
  if (!title || citedTitle(name, authorWords, lexicon, cast) !== title) return false;
  const first = plainWords(name, lexicon.story).split(' ')[0] ?? '';
  return work || authorWords.has(first.replace(/'s?$/u, ''));
}

/**
 * The wording that joins two names of one entry in the passage, when the first is a single word cut
 * off from it and the second has the word both describe ("Civil" and "Social Liberty" in "Civil, or
 * Social Liberty"); null when there is none.
 */
export function joinedWording(
  names: readonly string[],
  passageText: string,
  cast: NonFictionCastLexicon,
  maxWords: number,
): { name: string; part: string } | null {
  if (cast.alternatives.size === 0) return null;
  const between = `,?\\s+(?:${[...cast.alternatives].map(escapeRegExp).join('|')})\\s+`;
  for (const part of names) {
    if (splitWords(part).length !== 1) continue;
    for (const rest of names) {
      if (rest === part || splitWords(rest).length < 2) continue;
      const pattern = new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(part)}${between}${escapeRegExp(rest)}(?!${WORD_CHAR})`, 'iu');
      const match = pattern.exec(passageText);
      if (match && splitWords(match[0]).length <= maxWords) return { name: match[0], part };
    }
  }
  return null;
}

const OPEN_QUOTES = '["\u201C\u2018\u00AB]';
const QUOTE_AFTER = /^[.,;:!?]?\s*["\u201D\u2019\u00BB]/u;
/** A straight single quote is also an apostrophe: it opens only after a space or a bracket, and closes only before no letter. */
const SINGLE_QUOTE_BEFORE = /(?:^|[\s([\u2014-])'$/u;
const SINGLE_QUOTE_AFTER = /^[.,;:!?]?'(?![\p{L}\p{N}])/u;

/**
 * Whether the clause ends with a wording or goes on without it, as after "which we call X": in
 * "which we call X to order" or "for ..." X is what is called on, and no name.
 */
function namedLast(text: string, end: number, cast: NonFictionCastLexicon): boolean {
  const rest = text.slice(end);
  if (PREDICATE_ENDS.test(rest)) return true;
  const next = WORD_AFTER.exec(rest)?.[1].toLowerCase();
  return !!next && (cast.finiteVerbs.has(next) || !!cast.defining?.clauseOpeners.has(next));
}

/**
 * A test for whether a text marks a wording as a term at one place: it stands in quotation marks,
 * alone or after an article, or right after words that announce a term ("so-called", "what is meant
 * by", "the doctrine of", "which we call").
 */
export function termMarks(text: string, lexicon: NonFictionLexicon, cast: NonFictionCastLexicon): (occurrence: Occurrence) => boolean {
  const announced = new Set<number>();
  for (const match of lexicon.definitionCue ? text.matchAll(lexicon.definitionCue) : []) {
    let start = match.index + match[0].length - match[1].length;
    announced.add(start);
    for (const word of splitWords(match[1])) {
      if (!cast.articles.has(word.toLowerCase())) break;
      start = text.indexOf(word, start) + word.length;
      start += text.slice(start).length - text.slice(start).trimStart().length;
      announced.add(start);
    }
  }
  const articles = [...cast.articles].map(escapeRegExp).join('|');
  const quoteBefore = new RegExp(`${OPEN_QUOTES}\\s*${articles ? `(?:(?:${articles})\\s+)?` : ''}$`, 'iu');
  return ([start, end]) => {
    const before = text.slice(Math.max(0, start - 60), start);
    if (quoteBefore.test(before) && QUOTE_AFTER.test(text.slice(end, end + 4))) return true;
    if (SINGLE_QUOTE_BEFORE.test(before) && SINGLE_QUOTE_AFTER.test(text.slice(end, end + 4))) return true;
    // The checklist cue takes the words after "call" for a term wherever the clause goes.
    if (cast.calling?.test(before)) return namedLast(text, end, cast);
    return announced.has(start) || !!cast.termMark?.test(before);
  };
}

/** Whether a place in a text writes every content word of a wording with a capital, inside a sentence. */
export function capitalisedInside(text: string, [start, end]: Occurrence, cast: NonFictionCastLexicon): boolean {
  if (!cast.capitalMarksTerm || !insideSentence(text, start)) return false;
  const content = splitWords(text.slice(start, end)).filter((word) => !cast.functionWords.has(word.toLowerCase()));
  return content.length > 0 && content.every((word) => startsUpper(stripChars(word, TERM_EDGE_CHARS)));
}

/**
 * The checks on term entries, which the story checks on proper names do not fit: a wording that can
 * name a term, written in the passage in any case, with aliases held to the same. An entry whose
 * name the passage lacks takes its longest alias that it has.
 */
function validateTerms(entries: readonly RawNonFictionEntry[], present: (name: string) => boolean, lexicon: NonFictionLexicon): RawNonFictionEntry[] {
  return entries.flatMap((entry): RawNonFictionEntry[] => {
    const max = nameMaxWords(entry.subkind);
    const seen = new Set<string>();
    const aliases = entry.aliases.map(trimName).filter((alias) => {
      const key = nameKey(alias);
      if (!isTerm(alias, lexicon, max) || !present(alias) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const name = trimName(entry.name);
    if (isTerm(name, lexicon, max) && present(name))
      return [{ ...entry, name, aliases: aliases.filter((alias) => nameKey(alias) !== nameKey(name)) }];
    if (aliases.length === 0) return [];
    const promoted = aliases.reduce((best, alias) => (alias.length > best.length ? alias : best));
    return [{ ...entry, name: promoted, aliases: aliases.filter((alias) => alias !== promoted) }];
  });
}

/** An entry named as an earlier one, or by one of its aliases, is folded into it; an alias two entries claim goes to neither. */
function foldEntries(entries: readonly RawNonFictionEntry[]): RawNonFictionEntry[] {
  const folded: RawNonFictionEntry[] = [];
  for (const entry of entries) {
    const key = nameKey(entry.name);
    const home = folded.find((other) => nameKey(other.name) === key || other.aliases.some((alias) => nameKey(alias) === key));
    if (!home) {
      folded.push({ ...entry, aliases: [...entry.aliases] });
      continue;
    }
    const known = new Set([home.name, ...home.aliases].map(nameKey));
    home.aliases.push(...entry.aliases.filter((alias) => !known.has(nameKey(alias)) && known.add(nameKey(alias))));
    if (!home.definition) home.definition = entry.definition;
  }
  const claims = new Map<string, number>();
  for (const entry of folded) for (const alias of new Set(entry.aliases.map(nameKey))) claims.set(alias, (claims.get(alias) ?? 0) + 1);
  const names = new Set(folded.map((entry) => nameKey(entry.name)));
  for (const entry of folded) entry.aliases = entry.aliases.filter((alias) => claims.get(nameKey(alias)) === 1 && !names.has(nameKey(alias)));
  return folded;
}

function overlapsAny(start: number, end: number, ranges: readonly { start: number; end: number }[]): boolean {
  return ranges.some((range) => range.start < end && start < range.end);
}

/** The words of a text that carry content, without the given spans of it. */
function contentWords(text: string, cast: NonFictionCastLexicon, without: readonly Occurrence[] = [], from = 0): string[] {
  let kept = text;
  for (const [start, end] of without) {
    const [a, b] = [Math.max(0, start - from), Math.min(text.length, end - from)];
    if (a < b) kept = kept.slice(0, a) + ' '.repeat(b - a) + kept.slice(b);
  }
  return (kept.toLowerCase().match(new RegExp(WORD, 'gu')) ?? []).filter((word) => !cast.functionWords.has(word));
}

/** A defining predicate says at least this much besides the term. */
export const DEFINITION_MIN_CONTENT_WORDS = 2;
/** A term and its defining words stand at most this far apart. */
const DEFINITION_REACH = 80;
/** After the words that link a term to its definition, at most this much stands before the definition. */
const DEFINITION_SLACK = 40;
const SENTENCE_END = /[.!?;]["\u201D\u2019\u00BB)]?\s+/gu;
/** Whether what follows a term ends the clause there, so that the term is all of its predicate. */
export const PREDICATE_ENDS = /^["'\u201D\u2019\u00BB]?\s*(?:[.,;:!?)\u2014]|--|$)/u;

export type NonFictionDefinitionDropReason =
  'not-in-passage' | 'in-a-note' | 'too-long' | 'paragraph-does-not-name-it' | 'only-the-term' | 'no-defining-predicate' | 'reported-doctrine';

/** Where the sentence that holds a place starts, and where the one before it does, within the place's line. */
function sentenceStarts(text: string, at: number): { own: number; previous: number } {
  const line = text.lastIndexOf('\n', at - 1) + 1;
  const starts = [line, ...[...text.slice(line, at).matchAll(SENTENCE_END)].map((match) => line + match.index + match[0].length)];
  return { own: starts[starts.length - 1], previous: starts[Math.max(0, starts.length - 2)] };
}

/** Where the sentence that holds a place starts. */
export function sentenceStart(text: string, at: number): number {
  return sentenceStarts(text, at).own;
}

/**
 * Where the defining words of a quote start when its sentence opens by pointing back at the term:
 * after "It is", where the sentence before ends with the term, or after "In its true sense, that
 * of", where that sentence has it. Null for any other quote.
 */
export function definitionLead(text: string, [from, to]: Occurrence, terms: readonly Occurrence[], cues: NonFictionDefiningCues): number | null {
  const { own, previous } = sentenceStarts(text, from);
  if (own === previous) return null;
  const before = terms.filter(([start, end]) => start >= previous && end <= own);
  const ends = before.some(([, end]) => !/[\p{L}\p{N}]/u.test(text.slice(end, own)));
  const lead = (ends && cues.pronounLead.exec(text.slice(own, to))) || (before.length > 0 && cues.senseLead.exec(text.slice(own, to)));
  return lead && own + lead[0].length >= from ? own + lead[0].length : null;
}

/** Whether a term is the subject of the clause it stands in, and not a part of it ("whatever crushes X", "the evidence of X"). */
export function subjectOfClause(text: string, start: number, link: string, cues: NonFictionDefiningCues, cast: NonFictionCastLexicon): boolean {
  const line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
  if (cues.nameOf.test(line) || cast.calling?.test(line)) return true;
  const words = line.replace(/["\u201C\u2018\u00AB]$/u, '').match(/[^\s\u2014]+|\u2014/gu) ?? [];
  while (words.length > 0 && cast.articles.has(words[words.length - 1].toLowerCase())) words.pop();
  const last = words.at(-1)?.toLowerCase();
  if (!last || !/[\p{L}\p{N}]$/u.test(last) || cues.clauseOpeners.has(stripChars(last, TERM_EDGE_CHARS))) return true;
  if (!cast.prepositions.has(last)) return false;
  // After a mark such a word opens a clause ("; for X is"), and "by X is meant" is about X.
  const mark = words.at(-2);
  return (last === 'for' && !!mark && !/[\p{L}\p{N}]$/u.test(mark)) || (last === 'by' && cues.meaning.test(link));
}

/**
 * Whether quoted words define a term. The term has to be what is defined: the subject of a linking
 * word whose predicate is quoted ("X means ...", "By X is meant ..."), named before a colon, a comma
 * or "namely" with what it is after it, named by a word before it and described right after ("those
 * called X, who were ..."), or named last, after a naming word or as the whole predicate
 * ("... is called X", "... which we call X", "whatever does this is X", "... This is the so-called X"). A quote may also open with
 * "It is" where the sentence before ends with the term. A predicate that only denies, only judges
 * the term ("a legitimate ...") or only puts something in its class ("this is an X") defines
 * nothing, and neither does a sentence that gives what someone else holds ("on the ... theory").
 * Beside the term and the linking words the quote must carry content of its own.
 */
export function definesTerm(
  text: string,
  [from, to]: Occurrence,
  terms: readonly Occurrence[],
  cast: NonFictionCastLexicon,
): NonFictionDefinitionDropReason | null {
  const cues = cast.defining;
  const inside = terms.filter(([start, end]) => start >= from && end <= to);
  const enough = (words: readonly string[], least = DEFINITION_MIN_CONTENT_WORDS) => words.length >= least;
  const said = (start: number, end: number) => contentWords(text.slice(start, end), cast);
  const same = cues?.identity.exec(text.slice(from, to));
  if (!same && !enough(contentWords(text.slice(from, to), cast, inside, from))) return 'only-the-term';
  if (!cues) return null;
  const opening = sentenceStarts(text, from).own;
  const linked = terms.flatMap(([start, end]) => {
    const link = start >= opening && start < to ? cues.link.exec(text.slice(end, to)) : null;
    return link ? [end + link[0].length] : [];
  });
  if (cues.reported.test(text.slice(opening, Math.max(from, ...linked))) || cues.attributed.test(text.slice(opening, to))) return 'reported-doctrine';

  const states = (start: number) => {
    const sentence = text.slice(start).split(SENTENCE_END)[0];
    if (cues.denial.test(sentence)) return cues.denialTurn.test(sentence);
    return !cues.judgment.test(sentence) && !cues.passive.test(sentence);
  };
  const lead = definitionLead(text, [from, to], terms, cues);
  if (lead !== null && states(lead) && !cues.expletive.test(text.slice(lead, to)) && enough(said(lead, to))) return null;

  for (const [start, end] of terms) {
    if (start < to) {
      const rest = text.slice(end, to);
      const relative = cues.naming.test(text.slice(Math.max(opening, start - DEFINITION_REACH), start)) ? cues.relative.exec(rest) : null;
      const link = relative ?? cues.link.exec(rest);
      const apposition = cues.apposition.exec(rest);
      const cue = link ?? cues.apart.exec(rest) ?? (apposition && (end > from || end + apposition[0].length === from) ? apposition : null);
      const at = end + (cue?.[0].length ?? 0);
      const near = end <= from ? from - at <= DEFINITION_SLACK && from - end <= DEFINITION_REACH : start >= from;
      if (
        cue &&
        near &&
        (!link || (states(at) && (relative !== null || subjectOfClause(text, start, text.slice(end, Math.max(at, from)), cues, cast))))
      ) {
        if (enough(said(Math.max(at, from), to), same ? 1 : undefined)) return null;
      }
    }
    if (end > from && (start >= to || end <= to)) {
      const base = start >= to ? to : from;
      const before = text.slice(base, start);
      if (start >= to && before.length > DEFINITION_REACH) continue;
      if (start >= to && (cues.following.test(before) || (cues.callingNext.test(before) && namedLast(text, end, cast)))) return null;
      const calling = namedLast(text, end, cast) ? cast.calling?.exec(before) : null;
      const naming = cues.naming.exec(before) ?? (calling?.groups?.bare ? null : calling);
      const identity = cues.identity.exec(before);
      const equative = PREDICATE_ENDS.test(text.slice(end)) ? cues.equative.exec(before) : null;
      const cue = naming ?? (identity && identity.index + identity[0].length === before.trimEnd().length ? identity : equative);
      if (!cue || cues.emptySubject.test(before.slice(0, cue.index))) continue;
      if (cue === equative && equative[1] && !cues.genericSubject.test(text.slice(from, to))) continue;
      const loose = contentWords(before.slice(0, cue.index), cast);
      // "stories (known as X)": the bracket glosses the word right before it.
      const bracketed = cue === naming && before.slice(0, cue.index).trimEnd().endsWith('(');
      if (start >= to ? loose.length === 0 : enough(loose, cue === identity || bracketed ? 1 : undefined)) return null;
    }
  }
  return 'no-defining-predicate';
}

/**
 * The defining words, when the passage holds them outside its notes, the paragraph they stand in
 * names the entry and they say what the entry is; else why not. The span ends with that paragraph
 * and leaves out an opening that only points back at the term ("It is").
 */
function definitionSpan(
  quote: string,
  names: readonly string[],
  at: PassageSearch,
  quoteSearch: NameSearchText,
  notes: readonly { start: number; end: number }[],
  cast: NonFictionCastLexicon,
): PassageSpan | NonFictionDefinitionDropReason {
  const { passage } = at;
  const span = findQuote(quote, passage.text, at.lexicon.story, quoteSearch);
  if (!span) return 'not-in-passage';
  if (overlapsAny(span[0], span[1], notes)) return 'in-a-note';
  if (splitWords(passage.text.slice(span[0], span[1])).length > DEFINITION_MAX_WORDS) return 'too-long';
  const from = passage.text.lastIndexOf('\n', span[0]) + 1;
  const next = passage.text.indexOf('\n', span[0]);
  const to = next < 0 ? passage.text.length : next;
  const terms = names.flatMap((name) => occurrences(name, false, at)).filter(([start, end]) => start >= from && end <= to);
  if (terms.length === 0) return 'paragraph-does-not-name-it';
  const end = Math.min(span[1], to);
  const problem = definesTerm(passage.text, [span[0], end], terms, cast);
  if (problem) return problem;
  const lead = cast.defining && definitionLead(passage.text, [span[0], end], terms, cast.defining);
  const offset = Math.max(span[0], lead ?? 0);
  return { passage: passage.id, offset, text: passage.text.slice(offset, end) };
}

/** `names` for one passage of a non-fiction book, with what the cast checks removed, refiled and renamed. */
export interface NonFictionCastNamesResult extends NonFictionNamesResult {
  dropped: { name: string; reason: NonFictionNameDropReason; detail?: NonFictionNameDropDetail }[];
  /** Entries the checks filed under another subkind than the model gave. */
  refiled: { name: string; from: StoryGuideSubkind; to: StoryGuideSubkind; reason: 'group-of-people' | 'unmarked-term' }[];
  /** Definitions the model gave that were not kept. */
  droppedDefinitions: { name: string; quote: string; reason: NonFictionDefinitionDropReason }[];
}

const TITLED_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['work', 'law']);
/** What a group of people the model filed as a person is filed as. */
const GROUP_SUBKIND: StoryGuideSubkind = 'school';

/**
 * Every code check on one passage's answer. Names lose the punctuation around them and a leading
 * article, and a name cut off from the wording that joins it to its alias gets that wording back. A
 * person named by a noun for people is filed as a group; a place named only by its adjective, a term
 * that is a fragment and the book itself under a cited title are left out. An entry needs a name the
 * passage writes. A person, organisation or place passes the story checks on proper names; anything
 * else must be worded as a term can be. The book's title and author are never entries. An entry the
 * passage names only inside a citation or a note is left out as cited only, and mentions are counted
 * outside those. A definition is kept only when its words are in the passage, outside the notes, in
 * a paragraph that names the entry, are no longer than `DEFINITION_MAX_WORDS` and say what the entry
 * is. A term the passage neither marks nor defines is filed as a concept.
 */
export function checkNonFictionNames(
  answer: NonFictionNamesAnswer,
  passage: StoryPassage,
  book: NamesBook,
  lexicon: NonFictionLexicon = nonFictionLexicon('en'),
  noteRanges: readonly { start: number; end: number }[] = [],
): NonFictionCastNamesResult {
  const story = lexicon.story;
  const cast = nonFictionCastLexicon(lexicon.language);
  const canonical = !!story.canonicalNameMatches;
  const at: PassageSearch = { search: nameSearchText(passage.text, canonical), canonical, lexicon, passage };
  const dropped: NonFictionCastNamesResult['dropped'] = [];
  const refiled: NonFictionCastNamesResult['refiled'] = [];
  const droppedDefinitions: NonFictionCastNamesResult['droppedDefinitions'] = [];
  const drop = (name: string, reason: NonFictionNameDropReason, detail?: NonFictionNameDropDetail) =>
    dropped.push(detail ? { name, reason, detail } : { name, reason });
  const isProper = (entry: RawNonFictionEntry) => PROPER_SUBKINDS.has(entry.subkind);
  const present = (entry: RawNonFictionEntry) => (name: string) => occurrences(name, isProper(entry), at).length > 0;

  /** The entry with its names cleaned and what its names show it to be, or nothing when its names name no entry. */
  const shaped = (raw: RawNonFictionEntry): RawNonFictionEntry[] => {
    let entry = raw;
    const titled = TITLED_SUBKINDS.has(entry.subkind);
    const clean = (name: string) => withoutArticle(isProper(raw) ? name.trim() : withoutOpenBracket(trimName(name)), passage.text, cast);
    let names = [clean(entry.name), ...entry.aliases.map(clean).filter(Boolean)];
    const joined = joinedWording(names.filter(Boolean), passage.text, cast, nameMaxWords(entry.subkind));
    if (joined) names = [joined.name, ...names.filter((name) => name !== joined.part && nameKey(name) !== nameKey(joined.name))];
    if (namesTheBook(names[0], titled, book, lexicon, cast)) {
      drop(raw.name, 'not-a-term', 'book-title');
      return [];
    }
    names = [names[0], ...names.slice(1).filter((name) => !namesTheBook(name, titled, book, lexicon, cast))];
    const found = (name: string) => occurrences(name, isProper(entry), at);
    if (entry.subkind === 'person' && names[0] && namesGroup(names[0], found(names[0]), passage.text, cast)) {
      refiled.push({ name: names[0], from: entry.subkind, to: GROUP_SUBKIND, reason: 'group-of-people' });
      entry = { ...entry, subkind: GROUP_SUBKIND, kind: STORY_GUIDE_SUBKIND_KINDS[GROUP_SUBKIND] };
    }
    let fault: NonFictionNameDropDetail | null = null;
    const faulty = (name: string): NonFictionNameDropDetail | null => {
      if (entry.subkind === 'place') return placeAdjective(name, found(name), passage.text, cast) ? 'adjective-of-a-place' : null;
      return IDEA_LIKE_SUBKINDS.has(entry.subkind) ? termFragment(name, cast) : null;
    };
    if (names[0]) fault = faulty(names[0]);
    const others = names.slice(1).filter((name) => nameKey(name) !== nameKey(names[0]) && !faulty(name));
    if (!fault) return [{ ...entry, name: names[0], aliases: others }];
    drop(raw.name, 'not-a-term', fault);
    const usable = others.filter(present(entry));
    if (usable.length === 0) return [];
    const promoted = usable.reduce((best, alias) => (alias.length > best.length ? alias : best));
    return [{ ...entry, name: promoted, aliases: usable.filter((alias) => alias !== promoted) }];
  };

  const worded: RawNonFictionEntry[] = [];
  for (const entry of answer.entries.flatMap(shaped)) {
    const names = [entry.name, ...entry.aliases].filter(Boolean);
    if (names.length === 0) continue;
    if (!isProper(entry) && !names.some((name) => isTerm(name, lexicon, nameMaxWords(entry.subkind)))) drop(entry.name, 'not-a-term');
    else if (!names.some(present(entry))) drop(entry.name, 'not-in-passage');
    else worded.push(entry);
  }
  const proper = validateEntries(worded.filter(isProper), passage.text, story) as RawNonFictionEntry[];
  const terms = validateTerms(
    worded.filter((entry) => !isProper(entry)),
    (name) => occurrences(name, false, at).length > 0,
    lexicon,
  );
  const named = dropRoleNames(bookFilter(proper, book, story), story) as RawNonFictionEntry[];
  // A concept or a substance may have the very name of its book.
  const ideas = terms.flatMap(
    (entry) =>
      bookFilter(
        [entry],
        IDEA_LIKE_SUBKINDS.has((entry as RawNonFictionEntry).subkind) ? { ...book, title: '' } : book,
        story,
      ) as RawNonFictionEntry[],
  );
  const position = (entry: RawNonFictionEntry) =>
    worded.findIndex((item) => [item.name, ...item.aliases].some((name) => nameKey(name) === nameKey(entry.name)));
  const kept = foldEntries([...named, ...ideas].sort((a, b) => position(a) - position(b)));

  const cited: TextSpan[] = [...citationSpans(passage.text, { notAuthors: story.calendar }), ...noteBlockSpans(noteRanges)];
  const counted = blankSpans(passage.text, cited);
  const quoteSearch = nameSearchText(straight(passage.text), canonical);
  const termMarked = termMarks(passage.text, lexicon, cast);
  const entries: NonFictionNameEntry[] = [];
  for (const entry of kept) {
    const all = [entry.name, ...entry.aliases];
    const found = new Map(all.map((name) => [name, occurrences(name, isProper(entry), at)]));
    if (found.get(entry.name)!.length === 0) {
      drop(entry.name, 'not-in-passage');
      continue;
    }
    const outside = (list: readonly Occurrence[]) => list.filter(([start, end]) => !insideSpans(start, end, cited));
    if (all.every((name) => outside(found.get(name)!).length === 0)) {
      drop(entry.name, 'cited-only');
      continue;
    }
    const spans: Record<string, PassageSpan> = {};
    const written: string[] = [];
    for (const name of all) {
      const list = found.get(name)!;
      const first = outside(list)[0] ?? list[0];
      if (!first) continue;
      spans[name] = { passage: passage.id, offset: first[0], text: passage.text.slice(first[0], first[1]) };
      if (name !== entry.name) written.push(name);
    }
    const others = kept.flatMap((other) => (other === entry ? [] : [other.name, ...other.aliases]));
    const own = [entry.name, ...written];
    const lower = (list: readonly string[]) => list.map((name) => name.toLowerCase());
    const mentions = isProper(entry)
      ? countMentions(counted, own, story, others)
      : countMentions(counted.toLowerCase(), lower(own), story, lower(others));
    let definition: PassageSpan | undefined;
    if (!isProper(entry) && entry.definition.trim()) {
      const checked = definitionSpan(entry.definition, own, at, quoteSearch, noteRanges, cast);
      if (typeof checked === 'string') droppedDefinitions.push({ name: entry.name, quote: entry.definition.trim(), reason: checked });
      else definition = checked;
    }
    let subkind = entry.subkind;
    const marked = () => own.some((name) => found.get(name)!.some(termMarked));
    if (subkind === 'term' && cast.supported && !definition && !marked()) {
      subkind = 'concept';
      refiled.push({ name: entry.name, from: 'term', to: subkind, reason: 'unmarked-term' });
    }
    entries.push({
      name: entry.name,
      aliases: written,
      kind: STORY_GUIDE_SUBKIND_KINDS[subkind],
      what: entry.what,
      at: spans,
      mentions: Math.max(1, mentions),
      subkind,
      ...(definition ? { definition } : {}),
    });
  }
  return { passage: passage.id, chapter: passage.chapter, part: passage.part, narrator: null, entries, dropped, refiled, droppedDefinitions };
}

function bookOf(subject: StoryGuideSubject): NamesBook {
  return { title: subject.title, authors: subject.authors };
}

/** `names` for non-fiction: each passage's people, bodies, places, works and terms, on the fast slot, passages in parallel. */
export function nonFictionNamesAiStep(): AiStep<StoryGuideSubject> {
  return {
    id: 'names',
    version: 6,
    slot: 'fast',
    dependsOn: ['text'],
    units: (ctx) => textResult(ctx).passages.map((passage) => ({ id: passage.id })),
    fingerprint: (ctx, unit) => {
      const lexicon = nonFictionLexicon(ctx.subject.text.language);
      const request = nonFictionNamesRequest(bookOf(ctx.subject), passageById(textResult(ctx), unit.id).text, lexicon);
      return hashOf('nonfiction-names', request.system, request.user, request.schema);
    },
    async run(ctx, unit) {
      const book = bookOf(ctx.subject);
      const lexicon = nonFictionLexicon(ctx.subject.text.language);
      const text = textResult(ctx) as NonFictionTextResult;
      const passage = passageById(text, unit.id);
      const answers = await splitWhileTooLong(passage.text, (part) =>
        askForJson(ctx, nonFictionNamesRequest(book, part, lexicon), readNonFictionNamesAnswer, 'entries'),
      );
      return checkNonFictionNames(
        { entries: answers.flatMap((answer) => answer.entries) },
        passage,
        book,
        lexicon,
        text.noteRanges?.[passage.id] ?? [],
      );
    },
  };
}
