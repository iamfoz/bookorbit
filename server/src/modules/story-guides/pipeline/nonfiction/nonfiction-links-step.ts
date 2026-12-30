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
export type NonFictionLinkRule = 'cue negated' | 'an end is a minor entry' | 'family not stated of the two' | 'said by someone in a quote';

export type NonFictionCheckedDrop = NonFictionDroppedTie & { rule?: NonFictionLinkRule };

/** A kept link. `reversed` marks one whose ends the model gave the other way round and whose type reads only one way for them. */
export type NonFictionCheckedLink = NonFictionLink & { reversed?: true };

export type NonFictionLinksResult = Omit<NonFictionTiesResult, 'dropped' | 'links' | 'droppedLinks'> & {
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
  '- defines: a (a person or work) defines or names b (a concept or term).\n' +
  '- example_of: a is given as an example or a case of b (a concept or term).\n' +
  '- part_of: a (a concept, term or organisation) is a part or a branch of b (a concept, term or organisation).\n' +
  '- contrasts_with: the passage sets a against b (both concepts or terms) or tells them apart.\n' +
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

const SENTENCE_END = /[.!?\u2026]["'\u201D\u2019)\]]*\s/u;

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
 * after them, for the structures of the lexicon.
 */
function markEnds(sentence: string, a: LinkEnd, b: LinkEnd, lexicon: NonFictionLexicon): string {
  const ending = lexicon.nameEndings ? `(${lexicon.nameEndings})?` : '()';
  const sides = [
    { end: a, mark: LINK_END_A },
    { end: b, mark: LINK_END_B },
  ];
  const put = (mark: string, tail: string | undefined) => mark + (tail === "'s" ? tail : '');
  let text = straight(sentence);
  const full = sides.flatMap(({ end, mark }) => end.names.map((name) => ({ name: straight(name), mark })));
  for (const { name, mark } of full.sort((x, y) => y.name.length - x.name.length)) {
    const pattern = new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(name)}${ending}(?!${WORD_CHAR})`, 'giu');
    text = text.replace(pattern, (_all, tail: string | undefined) => put(mark, tail));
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
  return text;
}

/** The words from `LINK_CUE_REACH` before the nearer pair of the two ends to as many after it, without the ends; empty when they lie too far apart. */
function betweenEnds(marked: string): string {
  const words = splitWords(marked);
  const at = (mark: string) => words.flatMap((word, index) => (word.includes(mark) ? [index] : []));
  let best: [number, number] | null = null;
  for (const i of at(LINK_END_A)) {
    for (const j of at(LINK_END_B)) {
      if (!best || Math.abs(i - j) < Math.abs(best[0] - best[1])) best = [i, j];
    }
  }
  if (!best || Math.abs(best[0] - best[1]) > LINK_ENDS_MAX_APART) return '';
  const [low, high] = [Math.min(...best), Math.max(...best)];
  return words
    .slice(Math.max(0, low - LINK_CUE_REACH), high + LINK_CUE_REACH + 1)
    .join(' ')
    .replaceAll(LINK_END_A, ' ')
    .replaceAll(LINK_END_B, ' ');
}

/** How often a stretch holds the cue as said, and how often with the words around it denying it. */
function readCue(stretch: string, cue: RegExp, denied: NonFictionLexicon['cueDenied']): { shown: number; denied: number } {
  const count = { shown: 0, denied: 0 };
  for (const match of stretch.matchAll(new RegExp(cue.source, 'giu'))) {
    const isDenied =
      !!denied && (denied.before.test(stretch.slice(0, match.index)) || denied.after.test(stretch.slice(match.index + match[0].length)));
    count[isDenied ? 'denied' : 'shown']++;
  }
  return count;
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
  const ambiguous = new Set([...[...ofA].filter((word) => ofB.has(word)), ...alone]);
  const marked = markEnds(sentence, { ...a, ambiguous }, { ...b, ambiguous }, lexicon);
  const otherNames = others.flatMap(([, names]) => names.map((name) => namePattern(name)));
  return patterns.some((pattern) => {
    const match = pattern.exec(marked);
    return (
      !!match &&
      // "Hugh wrote to Edwin about his brother": whose brother it is stays open.
      !(match.groups?.whose !== undefined && otherNames.some((name) => name.test(marked.slice(0, match.index)))) &&
      !lexicon.cueDenied?.before.test(marked.slice(0, match.index)) &&
      !lexicon.cueDenied?.after.test(marked.slice(match.index + match[0].length))
    );
  });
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
 * block instead, and one given the wrong way round is turned when its type reads only one way.
 *
 * An end suits a type when what the passage calls it and what the whole book calls it both do.
 * The type is shown by a cue word in the quote, names left out; for a link also by one in its
 * sentence between the two ends and `LINK_CUE_REACH` words either side of them, or by a structure
 * of the lexicon over the sentence. A cue that the words near it deny, in the quote or beside the
 * ends, drops a tie as well as a link. A language without cue words keeps nothing.
 *
 * A tie is also shown by a structure of the lexicon over the sentence, and one of family only so (see
 * `tieStated`). A quote someone says of themselves or to another shows no tie unless it names both.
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
      const endA: LinkEnd = { names: cast.namesOf.get(a)!, person: PEOPLE.has(cast.subkindOf.get(a)!) };
      const endB: LinkEnd = { names: cast.namesOf.get(b)!, person: PEOPLE.has(cast.subkindOf.get(b)!) };
      const blockStart = text.lastIndexOf('\n', span[0]) + 1;
      const nextBreak = text.indexOf('\n', span[1] - 1);
      const blockEnd = nextBreak < 0 ? text.length : nextBreak;
      const [from, to] = sentenceAround(text, span[0], span[1], blockStart, blockEnd);
      const inA = namer(endA.names, endA.person, lexicon);
      const inB = namer(endB.names, endB.person, lexicon);
      const sentence = text.slice(from, to);
      const block = text.slice(blockStart, blockEnd);
      const cue = tie ? lexicon.tieCues[type as StoryGuideNonFictionTieType] : lexicon.linkCues[type as StoryGuideLinkType];
      if (inA(sentence) && inB(sentence)) evidence = 'quote';
      else if (!tie && inA(block) && inB(block)) evidence = 'paragraph';
      else reason = 'a side is not named near the quote';
      if (!reason && !fits(a, b)) {
        reason = 'type not shown by the quote';
        detail = 'ends do not fit the type';
      } else if (!reason && !cue) {
        reason = 'type not shown by the quote';
        detail = 'no cue words for the language';
      } else if (!reason) {
        const marked = evidence === 'quote' ? markEnds(sentence, endA, endB, lexicon) : '';
        const family = FAMILY.has(type);
        const said = text.slice(span[0], span[1]);
        const structure = tie
          ? tieStated(type as StoryGuideNonFictionTieType, sentence, endA, endB, cast, lexicon)
          : (lexicon.linkStructures[type as StoryGuideLinkType] ?? []).some((pattern) => pattern.test(marked));
        if (tie && lexicon.addressed?.test(said) && !(inA(said) && inB(said))) {
          reason = 'type not shown by the quote';
          rule = 'said by someone in a quote';
        } else if (family && !structure) {
          reason = 'type not shown by the quote';
          rule = 'family not stated of the two';
        } else if (!structure) {
          const words = withoutNames(said, [...endA.names, ...endB.names], lexicon);
          const [inQuote, beside] = [words, betweenEnds(marked)].map((stretch) => readCue(stretch, cue!, lexicon.cueDenied));
          if (inQuote.denied + beside.denied > 0) {
            reason = 'type not shown by the quote';
            rule = 'cue negated';
          } else if (inQuote.shown + (tie ? 0 : beside.shown) === 0) reason = 'type not shown by the quote';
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
      const kept: StoryTie = { a, type: type as StoryGuideNonFictionTieType, b, aEntity, bEntity, quote: at, evidence };
      result.kept.push(kept);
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
    version: 3,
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
