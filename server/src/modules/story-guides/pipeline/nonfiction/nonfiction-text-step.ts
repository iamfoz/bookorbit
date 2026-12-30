import { AiJobFailure, type AiStep } from '../../../ai-jobs/ai-feature';
import type { BookText, BookTextSection } from '../../text/book-text.types';
import { isNotesHeading, noteBlocks } from '../../text/citations';
import { NON_FICTION_FRONT, matterRoleOfTitle } from '../../text/nonfiction-matter-lexicon';
import {
  nonFictionSections,
  type NonFictionGlossaryEntry,
  type NonFictionMatterCut,
  type NonFictionSectionPlan,
} from '../../text/nonfiction-sections';
import { countWords, sectionParts, type SectionPart } from '../../text/section-parts';
import { foldTitle, isMatterTitle, type StorySection } from '../../text/story-sections';
import { chapterMark, chapterTitles, numeralValue, opensWithNumber, type HeadingKind, type TitledSection } from './nonfiction-chapter-titles';
import type { StoryGuideSubject } from '../story-guide-subject';
import {
  chapterPassages,
  storyLines,
  textStep,
  type StoryChapter,
  type StoryLine,
  type StoryPassage,
  type StoryTextSource,
  type TextStepResult,
} from '../text-step';

export const NON_FICTION_TEXT_VERSION = 4;

export type NonFictionFrontReason =
  /** A line that names front matter: "With an Introduction by ...", a copyright line, a contents heading. */
  | 'matter-line'
  /** A stretch under a contents title that names front matter. */
  | 'matter-heading'
  /** A list of the book's own contents titles. */
  | 'contents'
  /** An introduction, a preface or a foreword the text gives to someone other than the author. */
  | 'introduction-by-another'
  /** The notes of what was left out just before them. */
  | 'notes'
  /** Text that stands before front matter and is no chapter: a title page, a publisher's line, a dedication. */
  | 'before-front-matter';

/** A range of a story section left out of the guide as front matter (raw offsets), and why. */
export interface NonFictionFrontMatter {
  s: number;
  start: number;
  end: number;
  reason: NonFictionFrontReason;
  words: number;
  /** The heading or line the reason was read from. */
  heading: string | null;
}

export interface NonFictionTextResult extends TextStepResult {
  /** Story sections that are not chapters: notes, a bibliography, an index, a glossary, acknowledgements. */
  skipped: NonFictionSectionPlan['skipped'];
  /** A glossary's terms with their definitions: a hint for the lines step, never anchored. */
  glossary: NonFictionGlossaryEntry[];
  /**
   * For each passage that holds note blocks, or the paragraph of a preface that thanks people, their
   * ranges as offsets into the passage's text: a name found nowhere else makes no entry.
   */
  noteRanges: Record<string, { start: number; end: number }[]>;
  /** What was left out from the opening of the book as front matter, in reading order. */
  frontMatter?: NonFictionFrontMatter[];
  /** What was left out from a matter heading on in a section that opens with the end of a chapter. */
  backMatter?: NonFictionMatterCut[];
}

/** What the text step may know of the book beside its text. */
export interface NonFictionTextOptions {
  /** The book's authors, so "with a preface by" one of them is read as the author's own. */
  authors?: readonly string[];
}

/** Front matter is left out only while at most this many words stand before it that nothing names as front matter. */
export const FRONT_LOOSE_WORDS = 400;
/** A heading inside a section starts a unit only when at least this many words stand on each side of it. */
export const HEADING_UNIT_MIN_WORDS = 1000;
/** Front matter is never left out when less than this share of the book's words would stay. */
const FRONT_MIN_KEPT_SHARE = 0.5;
const HEADING_LINE_MAX_WORDS = 20;
const LIST_LINE_MAX_WORDS = 14;
const PARAGRAPH_MIN_WORDS = 40;
/** A contents block lists at least this many titles that stand elsewhere. */
const CONTENTS_MIN_OTHER_TITLES = 2;
const TITLE_MIN_CHARS = 4;
const ATTRIBUTION_LINES = 400;
const ATTRIBUTION_GAP_WORDS = 4;
const AUTHOR_WORD_MIN_CHARS = 3;
const FIRST_NUMERAL = /^[\s.:,-]+(?:i|1)$/u;
const LETTER = /\p{L}/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const NOT_WORD = /[^\p{L}\p{N}]+/u;

function fold(text: string): string {
  return foldTitle(text).replace(/[\u2019\u02BC]/gu, "'");
}

const alternatives = (words: readonly string[]) => words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|');
const INTRODUCTIONS = alternatives(NON_FICTION_FRONT.introductions);
const ATTRIBUTIONS = alternatives(NON_FICTION_FRONT.attributions);
const INTRODUCTION = new RegExp(
  `^(?:(${alternatives(NON_FICTION_FRONT.otherHands)})\\s+|(${alternatives(NON_FICTION_FRONT.ownHands)})\\s+)?(${INTRODUCTIONS})(.*)$`,
  'u',
);
const EDITION = new RegExp(
  `^\\s+(?:${alternatives(NON_FICTION_FRONT.editionOpenings)})\\s+(?:.*\\s)?(?:${alternatives(NON_FICTION_FRONT.editionWords)})(?![\\p{L}\\p{N}])`,
  'u',
);
const THANKS = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives(NON_FICTION_FRONT.thanks)})(?![\\p{L}\\p{N}])`, 'u');
/** A name with an initial in it ("B. R. Hale", "MARY K. LOWE"), which is what a signature must have to be told from a place. */
const INITIAL = /^\p{Lu}\.$/u;
const NAME_WORD = /^\p{Lu}[\p{L}'\u2019-]{2,}$/u;
const CLOSED_NAME = /(?<=\p{L}{3})\.$/u;
const SIGNATURE_MAX_WORDS = 6;
/** A preface that says its author's full name this many times speaks of someone else. */
const THIRD_PERSON_MENTIONS = 2;
const ATTRIBUTED = new RegExp(`^\\s+(?:${ATTRIBUTIONS})\\s+(.+)$`, 'u');
const ATTRIBUTION_LINE = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])(${INTRODUCTIONS})((?:\\s+[\\p{L}\\p{N}'&]+){0,${ATTRIBUTION_GAP_WORDS}}?)\\s+(?:${ATTRIBUTIONS})\\s+(.+)$`,
  'u',
);

/** Whether `part` stands in `whole` at its start or its end, cut at a word's edge. */
function standsAtEdge(whole: string, part: string): boolean {
  if (whole.startsWith(part) && !WORD_CHAR.test(whole[part.length] ?? '')) return true;
  return whole.endsWith(part) && !WORD_CHAR.test(whole[whole.length - part.length - 1] ?? '');
}

/** How a folded line names a folded contents title: wholly, or as one end of it or with it at one end. */
function titleMatch(line: string, title: string): 'whole' | 'part' | null {
  if (!line || !title) return null;
  if (line === title) return 'whole';
  if (line.length < TITLE_MIN_CHARS || title.length < TITLE_MIN_CHARS) return null;
  return standsAtEdge(title, line) || standsAtEdge(line, title) ? 'part' : null;
}

interface SectionHeading {
  /** Where its line starts in the section's raw text. */
  at: number;
  line: number;
  title: string;
  kind: HeadingKind;
  /** An introduction whose heading carries its first numeral, so the bare numerals after it are its parts. */
  numbered: boolean;
  /** Its hand is given by the heading or by the title page, so its text is not asked. */
  settled: boolean;
  /** The number a numeral heading is. */
  numeral: number | null;
  /** A contents title between it and the next heading was not found, so where its stretch ends is not known. */
  open: boolean;
}

interface LineRange {
  from: number;
  /** Exclusive. */
  to: number;
}

interface SectionShape {
  lines: StoryLine[];
  words: number[];
  contents: LineRange[];
  headings: SectionHeading[];
}

/** What the book says of who wrote its introductions, read from its title pages. */
interface Attributions {
  /** Folded names by the introduction word they follow, each used for one heading. */
  open: Map<string, string[]>;
  authorWords: ReadonlySet<string>;
  /** Folded full names of the authors, as their first name and their surname. */
  authorNames: readonly { first: string; last: string }[];
}

interface ListedTitle {
  s: number;
  title: string;
}

function isOwnHand(name: string, authorWords: ReadonlySet<string>): boolean {
  if (NON_FICTION_FRONT.ownHands.some((own) => standsAtEdge(name, own))) return true;
  return name.split(NOT_WORD).some((word) => authorWords.has(word));
}

function isShort(words: number, max: number): boolean {
  return words > 0 && words <= max;
}

function sum(counts: readonly number[], from = 0, to = counts.length): number {
  let total = 0;
  for (let index = Math.max(0, from); index < Math.min(counts.length, to); index++) total += counts[index];
  return total;
}

/** Whether a line names matter by the words of the section rules: "Notes", "Index", "Acknowledgements". */
function namesMatter(line: string): boolean {
  return isMatterTitle(line) || matterRoleOfTitle(fold(line)) !== null;
}

/**
 * The contents blocks among a section's lines: a run of short lines that names at least two
 * contents titles found elsewhere, from the first title it names to the last, with the page
 * numbers and the matter titles after it. Elsewhere is another section, or this one below the
 * list, as in a book that is one file. It ends before a line that names a title the list has
 * already passed, which is that chapter's own heading.
 */
function contentsBlocks(lines: readonly StoryLine[], words: readonly number[], s: number, listing: readonly ListedTitle[]): LineRange[] {
  const blocks: LineRange[] = [];
  const folded = lines.map((line, index) => (isShort(words[index], LIST_LINE_MAX_WORDS) ? fold(line.text) : null));
  const named = (index: number, position: number) => folded[index] !== null && titleMatch(folded[index]!, listing[position].title) !== null;
  let at = 0;
  while (at < lines.length) {
    let runEnd = at;
    while (runEnd < lines.length && folded[runEnd] !== null) runEnd++;
    let first = -1;
    let last = -1;
    let reached = -1;
    const others = new Set<number>();
    const own = new Set<number>();
    for (let index = at; index < runEnd; index++) {
      const matched = listing.flatMap((_, position) => (named(index, position) ? [position] : []));
      if (matched.length === 0) continue;
      const onward = matched.filter((position) => position >= reached);
      if (onward.length === 0) break;
      reached = onward[0];
      if (first < 0) first = index;
      last = index;
      for (const position of onward) (listing[position].s === s ? own : others).add(position);
    }
    for (const position of own) {
      if (others.size >= CONTENTS_MIN_OTHER_TITLES) break;
      for (let index = last + 1; index < lines.length; index++) {
        if (!named(index, position)) continue;
        others.add(position);
        break;
      }
    }
    if (first >= 0 && others.size >= CONTENTS_MIN_OTHER_TITLES) {
      let to = last + 1;
      while (to < runEnd && (!LETTER.test(lines[to].text) || namesMatter(lines[to].text))) to++;
      blocks.push({ from: first, to });
    }
    at = runEnd + 1;
  }
  return blocks;
}

interface IntroductionHeading {
  word: string;
  otherHand: boolean;
  ownHand: boolean;
  /** Written for one edition, which says nothing of whose it is. */
  edition: boolean;
  /** The folded name the heading itself gives it to. */
  name: string | null;
  numbered: boolean;
}

/**
 * A folded heading that is an introduction and nothing more: alone, with its first numeral, with the
 * name of its hand, or with the edition it was written for.
 */
function introductionHeading(folded: string): IntroductionHeading | null {
  const found = INTRODUCTION.exec(folded);
  if (!found) return null;
  const [, otherHand, ownHand, word, rest] = found;
  const attributed = ATTRIBUTED.exec(rest);
  const numbered = FIRST_NUMERAL.test(rest);
  const edition = !attributed && EDITION.test(rest);
  if (!attributed && rest !== '' && !numbered && !edition) return null;
  return { word, otherHand: otherHand !== undefined, ownHand: ownHand !== undefined, edition, name: attributed?.[1] ?? null, numbered };
}

/** Takes the open attribution a heading answers, so no later heading is read by it: the one that names its hand, or the oldest. */
function takeAttribution(open: Map<string, string[]>, heading: IntroductionHeading): string | undefined {
  if (heading.name === null && (heading.ownHand || heading.edition)) return undefined;
  const names = open.get(heading.word) ?? [];
  const named = heading.name;
  const at = named === null ? 0 : names.findIndex((name) => name.includes(named) || named.includes(name));
  return at >= 0 && at < names.length ? names.splice(at, 1)[0] : undefined;
}

/** Whether a line names front matter: a contents heading, a copyright line, a list of illustrations. */
function namesFrontMatter(line: string): boolean {
  const folded = fold(line);
  return (isMatterTitle(line) && matterRoleOfTitle(folded) === null) || NON_FICTION_FRONT.lists.includes(folded);
}

/**
 * Whether a short line is a person's name with an initial in it, alone or before a comma, with or
 * without a full stop. One initial and one word not in capitals is as well a place or a degree
 * ("N. York.", "M. Phil."), so it is no signature with a full stop or before a date.
 */
function isSignature(line: string): boolean {
  const [name, ...rest] = line.trim().split(',');
  const words = name
    .replace(CLOSED_NAME, '')
    .replace(/(?<=\p{L}\.)(?=\p{L})/gu, ' ')
    .trim()
    .split(/\s+/u);
  if (words.length < 2 || words.length > SIGNATURE_MAX_WORDS) return false;
  const last = words[words.length - 1];
  const doubtful = CLOSED_NAME.test(name) || /\p{N}/u.test(rest.join());
  if (doubtful && words.length === 2 && last !== last.toUpperCase()) return false;
  return words.every((word) => INITIAL.test(word) || NAME_WORD.test(word)) && words.some((word) => INITIAL.test(word)) && NAME_WORD.test(last);
}

/**
 * Whether an introduction no heading or title page gives to anyone is by someone other than the
 * author: it closes with another's signature, or it says the author's full name again and again
 * and does not close with it. Without the authors nothing can be told.
 */
function readsAsOtherHand(lines: readonly StoryLine[], words: readonly number[], range: LineRange, attributions: Attributions): boolean {
  const { authorNames, authorWords } = attributions;
  if (authorNames.length === 0) return false;
  let close = range.to;
  while (close > range.from + 1 && isShort(words[close - 1], LIST_LINE_MAX_WORDS)) close--;
  const closing = lines.slice(close, range.to).map((line) => line.text);
  if (
    closing.some((line) =>
      fold(line)
        .split(NOT_WORD)
        .some((word) => authorWords.has(word)),
    )
  )
    return false;
  if (closing.some(isSignature)) return true;
  const prose = ` ${lines
    .slice(range.from + 1, close)
    .map((line) => fold(line.text).split(NOT_WORD).join(' '))
    .join(' ')} `;
  return authorNames.some(({ first, last }) => {
    const name = new RegExp(` ${first} (?:\\p{L}+ ){0,2}?${last}(?= )`, 'gu');
    return [...prose.matchAll(name)].length >= THIRD_PERSON_MENTIONS;
  });
}

/** Where the stretch under an introduction's heading ends: at the next heading that is no numeral of it. */
function introductionEnd(headings: readonly SectionHeading[], position: number, lines: number): number | null {
  let part = 1;
  for (let at = position; ; at++) {
    if (headings[at].open) return null;
    const next = headings[at + 1];
    if (!next) return lines;
    if (!headings[position].numbered || next.kind !== 'numeral' || next.numeral! <= part) return next.line;
    part = next.numeral!;
  }
}

/** What a contents title is: a chapter, or matter of a kind, with an introduction read as the author's own unless the text names another hand. */
function headingKind(title: string, attributions: Attributions): Pick<SectionHeading, 'kind' | 'numbered' | 'settled' | 'numeral'> {
  const folded = fold(title);
  if (isNotesHeading(title)) return { kind: 'notes', numbered: false, settled: true, numeral: null };
  const numeral = numeralValue(folded);
  if (numeral !== null) return { kind: 'numeral', numbered: false, settled: true, numeral };
  const introduction = introductionHeading(folded);
  if (introduction) {
    const name = introduction.name ?? takeAttribution(attributions.open, introduction);
    if (introduction.name !== null) takeAttribution(attributions.open, introduction);
    const own = name !== undefined && isOwnHand(name, attributions.authorWords);
    const other = !own && !introduction.ownHand && (introduction.otherHand || name !== undefined);
    return {
      kind: other ? 'other-hand' : 'introduction',
      numbered: introduction.numbered,
      settled: other || own || introduction.ownHand,
      numeral: null,
    };
  }
  if (namesFrontMatter(title)) return { kind: 'matter', numbered: false, settled: true, numeral: null };
  return { kind: 'chapter', numbered: false, settled: true, numeral: null };
}

/**
 * A section's lines with its contents blocks and its own contents titles where the text prints
 * them, in contents order: each at the first heading line after the one before it that is the
 * title whole, or failing that one end of it, outside any contents block.
 */
function sectionShape(
  source: BookTextSection,
  section: Pick<StorySection, 'start' | 'end'>,
  listing: readonly ListedTitle[],
  attributions: Attributions,
): SectionShape {
  const lines = storyLines(source.text, source.blocks, section.start, section.end);
  const words = lines.map((line) => countWords(line.text));
  const contents = contentsBlocks(lines, words, source.index, listing);
  const headings: SectionHeading[] = [];
  let from = 0;
  for (const title of source.titles) {
    const folded = fold(title);
    let found = -1;
    for (let index = from; index < lines.length; index++) {
      if (!isShort(words[index], HEADING_LINE_MAX_WORDS) || contents.some((block) => block.from <= index && index < block.to)) continue;
      const match = titleMatch(fold(lines[index].text), folded);
      if (match === 'part' && found < 0) found = index;
      if (match !== 'whole') continue;
      found = index;
      break;
    }
    if (found < 0) {
      if (headings.length > 0) headings[headings.length - 1].open = true;
      continue;
    }
    headings.push({ at: lines[found].at, line: found, title, open: false, ...headingKind(title, attributions) });
    from = found + 1;
  }
  headings.forEach((heading, position) => {
    if (heading.kind !== 'introduction' || heading.settled) return;
    const to = introductionEnd(headings, position, lines.length);
    if (to !== null && readsAsOtherHand(lines, words, { from: heading.line, to }, attributions)) heading.kind = 'other-hand';
  });
  return { lines, words, contents, headings };
}

/**
 * Where a stretch of front matter from `from` on turns to a chapter the contents titles do not name:
 * a line that numbers a chapter with a paragraph under it before the next such line. A list of
 * chapters has no paragraphs.
 */
function unlistedChapter(lines: readonly StoryLine[], words: readonly number[], from: number, to: number): number {
  let mark: number | null = null;
  for (let index = from; index < to; index++) {
    if (isShort(words[index], HEADING_LINE_MAX_WORDS) && chapterMark(lines[index].text)) mark = index;
    else if (mark !== null && words[index] >= PARAGRAPH_MIN_WORDS) return mark;
  }
  return to;
}

interface FrontPiece extends LineRange {
  /** Null for the author's own introduction, which stays. */
  reason: NonFictionFrontReason | null;
  heading: string | null;
}

/**
 * What opens a section before its first chapter, as line ranges in order. Front matter is
 * introductions by another hand with their numbered parts (numerals that go on rising), stretches
 * under a matter title, contents blocks, lines that name matter, and the notes right after any of
 * these. A stretch under a heading is taken only when the next contents title was found, since it
 * ends there; otherwise it could hold a chapter whose heading the text prints another way. It also
 * ends where a chapter the contents titles do not name begins (see `unlistedChapter`). The
 * author's own introduction is a range of its own, which is kept, and front matter goes on after it
 * up to the next chapter heading. A piece counts only while the words before it that nothing names
 * stay within `FRONT_LOOSE_WORDS`, so a contents block or a copyright line deep in a chapter is
 * left alone. What stands between the pieces goes with them.
 */
function frontPieces(shape: SectionShape): FrontPiece[] {
  const { lines, words, contents, headings } = shape;
  const found: FrontPiece[] = [];
  let inherited: { reason: NonFictionFrontReason; numbered: boolean; part: number } | null = null;
  headings.forEach((heading, position) => {
    const part: number = heading.numeral ?? 1;
    if (heading.kind === 'other-hand') inherited = { reason: 'introduction-by-another', numbered: heading.numbered, part };
    else if (heading.kind === 'matter') inherited = { reason: 'matter-heading', numbered: false, part };
    else if (heading.kind === 'numeral' && inherited?.numbered && part > inherited.part) inherited = { ...inherited, part };
    else inherited = null;
    if (heading.open) inherited = null;
    if (inherited) {
      const to = unlistedChapter(lines, words, heading.line + 1, headings[position + 1]?.line ?? lines.length);
      found.push({ from: heading.line, to, reason: inherited.reason, heading: heading.title });
    }
    const end = heading.kind === 'introduction' ? introductionEnd(headings, position, lines.length) : null;
    if (end !== null) found.push({ from: heading.line, to: end, reason: null, heading: heading.title });
  });
  for (const block of contents) found.push({ ...block, reason: 'contents', heading: lines[block.from].text });
  lines.forEach((line, index) => {
    if (isShort(words[index], LIST_LINE_MAX_WORDS) && !isNotesHeading(line.text) && namesFrontMatter(line.text)) {
      found.push({ from: index, to: index + 1, reason: 'matter-line', heading: line.text });
    }
  });
  for (const run of noteBlocks(lines.map((line) => line.text))) {
    if (contents.some((block) => block.from <= run.from && run.from < block.to)) continue;
    found.push({ from: run.from, to: run.to + 1, reason: 'notes', heading: lines[run.from].text });
  }
  found.sort((a, b) => a.from - b.from || b.to - a.to);

  const pieces: FrontPiece[] = [];
  let end = 0;
  let loose = 0;
  for (const piece of found) {
    if (piece.to <= end) continue;
    const last = pieces[pieces.length - 1];
    if (piece.reason === 'notes' && (!last || last.reason === null || piece.from > end)) continue;
    const gap = sum(words, end, piece.from);
    if (loose + gap > FRONT_LOOSE_WORDS) break;
    // A paragraph before the author's introduction may be a prologue.
    if (piece.reason === null && words.slice(end, piece.from).some((count) => count >= PARAGRAPH_MIN_WORDS)) break;
    const introduced = pieces.some((item) => item.reason === null);
    if (
      headings.some(
        ({ line, kind, title }) =>
          end <= line && line < piece.from && kind === 'chapter' && (introduced || chapterMark(title) || opensWithNumber(title)),
      )
    )
      break;
    loose += gap;
    if (piece.from > end) pieces.push({ from: end, to: piece.from, reason: 'before-front-matter', heading: null });
    pieces.push({ ...piece, from: Math.max(end, piece.from) });
    end = piece.to;
  }
  return pieces;
}

/** The book's contents titles that name chapters, by which a list of them is told from a heading. */
function listedTitles(book: BookText): ListedTitle[] {
  return book.sections.flatMap((section) =>
    section.titles.flatMap((title) => {
      const folded = fold(title);
      const listed = folded.length >= TITLE_MIN_CHARS && !isMatterTitle(title) && matterRoleOfTitle(folded) === null;
      return listed ? [{ s: section.index, title: folded }] : [];
    }),
  );
}

/** An author's surname as folded: the word before a comma ("Mill, John Stuart"), or the last word. */
function surname(author: string): string[] {
  const words = (word: string) => word.split(NOT_WORD).filter((item) => item.length >= AUTHOR_WORD_MIN_CHARS);
  const [first, ...rest] = fold(author).split(',');
  const family = rest.length > 0 && words(first).length > 0 && words(rest.join(' ')).length > 0 ? first : fold(author);
  return words(family).slice(-1);
}

/** An author's first name and surname as folded; none for a name of one word or one that opens with an initial. */
function fullName(author: string): Attributions['authorNames'] {
  const [last] = surname(author);
  const parts = fold(author).split(',');
  const given = (parts.length > 1 && !standsAtEdge(parts[1].trim(), last ?? '') ? parts[1] : parts[0]).split(NOT_WORD).filter(Boolean);
  const [first] = given;
  return last && first && first !== last && first.length > 1 ? [{ first, last }] : [];
}

/**
 * Who the book's title pages give its introductions to: read from the short lines up to the end of
 * its first chapter section. An introduction that stands before that section, as a heading or as
 * a contents title, has answered its attribution already, so the author's own introduction after
 * it is not read by it. A line with words between the introduction and the name ("An Introduction
 * to Logic by ...") may be the book's own title, so it counts only when the authors are known.
 */
function readAttributions(book: BookText, first: StorySection | undefined, authors: readonly string[]): Attributions {
  const open = new Map<string, string[]>();
  const authorWords = new Set(authors.flatMap(surname));
  let read = 0;
  for (const section of book.sections) {
    if (!first || section.index > first.s || read >= ATTRIBUTION_LINES) break;
    if (section.index !== first.s && (!section.linear || section.error)) continue;
    const [start, end] = section.index === first.s ? [first.start, first.end] : [0, section.text.length];
    const answered = new Set<string>();
    for (const line of storyLines(section.text, section.blocks, start, end)) {
      if (++read > ATTRIBUTION_LINES) break;
      if (!isShort(countWords(line.text), HEADING_LINE_MAX_WORDS)) continue;
      const folded = fold(line.text);
      const heading = section.index === first.s ? null : introductionHeading(folded);
      const found = heading ? null : ATTRIBUTION_LINE.exec(folded);
      if (heading) {
        takeAttribution(open, heading);
        answered.add(heading.word);
      } else if (found && (found[2] === '' || authorWords.size > 0) && !open.get(found[1])?.includes(found[3])) {
        open.set(found[1], [...(open.get(found[1]) ?? []), found[3]]);
      }
    }
    if (section.index === first.s) continue;
    for (const title of section.titles) {
      const heading = introductionHeading(fold(title));
      if (!heading || answered.has(heading.word)) continue;
      takeAttribution(open, heading);
      answered.add(heading.word);
    }
  }
  return { open, authorWords, authorNames: authors.flatMap(fullName) };
}

/** A range of a section's raw text. */
interface Stretch {
  start: number;
  end: number;
}

/**
 * The chapters without the front matter that opens the book inside them: each section in turn has
 * its start moved past its front matter, or is left out when it is nothing else, until one keeps
 * more than the author's introduction. Where such an introduction is followed by front matter the
 * section keeps two or more `stretches`. A range ends at a block's start and no line in it is
 * touched, so every anchor in the rest holds. Nothing is cut when less than half of the book's
 * words would stay.
 */
function withoutFrontMatter(
  content: readonly StorySection[],
  shapes: ReadonlyMap<number, SectionShape>,
): { content: StorySection[]; frontMatter: NonFictionFrontMatter[]; stretches: Map<number, Stretch[]> } {
  const stretches = new Map<number, Stretch[]>();
  const frontMatter: NonFictionFrontMatter[] = [];
  const kept: StorySection[] = [];
  let front = true;
  for (const section of content) {
    const shape = shapes.get(section.s);
    const found = front && shape ? frontPieces(shape) : [];
    const named = ({ reason }: FrontPiece) => reason !== null && reason !== 'before-front-matter' && reason !== 'notes';
    const pieces = found.some(named) ? found : [];
    if (!shape || pieces.length === 0) {
      kept.push(section);
      front &&= !!shape && found.some((piece) => piece.reason === null && piece.to === shape.lines.length);
      continue;
    }
    const lineAt = (index: number) => shape.lines[index]?.at ?? section.end;
    const cut = pieces[pieces.length - 1].to;
    const own: Stretch[] = [];
    const keep = (start: number, end: number) => {
      const last = own[own.length - 1];
      if (last?.end === start) last.end = end;
      else own.push({ start, end });
    };
    let words = sum(shape.words, cut);
    for (const { from, to, reason, heading } of pieces) {
      const start = from === 0 ? section.start : lineAt(from);
      const count = sum(shape.words, from, to);
      if (reason === null) {
        keep(start, lineAt(to));
        words += count;
      } else frontMatter.push({ s: section.s, start, end: lineAt(to), reason, words: count, heading });
    }
    if (cut < shape.lines.length) {
      front = false;
      keep(lineAt(cut), section.end);
    }
    if (own.length === 0) continue;
    stretches.set(section.s, own);
    kept.push({ ...section, start: own[0].start, end: own[own.length - 1].end, words });
  }
  const before = content.reduce((total, section) => total + section.words, 0);
  const after = kept.reduce((total, section) => total + section.words, 0);
  if (kept.length === 0 || after < FRONT_MIN_KEPT_SHARE * before) return { content: [...content], frontMatter: [], stretches: new Map() };
  return { content: kept, frontMatter, stretches };
}

/**
 * The title a chapter has by its section alone: its section's own, unless the text prints that one before the chapter's start
 * (it names front matter left out) or as no chapter heading; then the first chapter heading the
 * chapter prints. A title the text prints nowhere stays, since a heading found further down may be
 * a part of the chapter.
 */
function ownTitle(own: string | null, printed: readonly SectionHeading[], inChapter: readonly SectionHeading[]): string | null {
  const isChapter = (heading: SectionHeading) => heading.kind === 'chapter' || heading.kind === 'introduction' || heading.kind === 'numeral';
  const found = printed.find((heading) => heading.title === own);
  if (own !== null && (!found || (inChapter.includes(found) && isChapter(found)))) return own;
  return inChapter.find(isChapter)?.title ?? own;
}

/**
 * Where a chapter's units start: its own start, then each heading of its section's contents that
 * is no notes heading and has at least `HEADING_UNIT_MIN_WORDS` words on each side, so the tail of
 * one chapter and the next chapter's opening never share a unit, and a heading over a few lines
 * makes none.
 */
function unitStarts(lines: readonly StoryLine[], start: number, headings: readonly SectionHeading[]): number[] {
  const cuts = new Set(headings.filter((heading) => heading.kind !== 'notes' && heading.at > start).map((heading) => heading.at));
  const starts = [start];
  if (cuts.size === 0) return starts;
  const words = lines.map((line) => countWords(line.text));
  let rest = sum(words);
  let size = 0;
  lines.forEach((line, index) => {
    if (cuts.has(line.at) && size >= HEADING_UNIT_MIN_WORDS && rest >= HEADING_UNIT_MIN_WORDS) {
      starts.push(line.at);
      size = 0;
    }
    size += words[index];
    rest -= words[index];
  });
  return starts;
}

/** The ranges a chapter is cut into for its units, in order: its stretches, each cut at its unit starts. */
function unitRanges(chapter: StoryChapter, stretches: readonly Stretch[], headings: readonly SectionHeading[]): Stretch[] {
  return stretches.flatMap(({ start, end }) => {
    const lines = chapter.lines.filter((line) => line.at >= start && line.at < end);
    const starts = unitStarts(
      lines,
      start,
      headings.filter((heading) => heading.at < end),
    );
    return starts.map((from, index) => ({ start: from, end: starts[index + 1] ?? end }));
  });
}

/**
 * A chapter cut at its unit ranges: each gets its own parts, cut by size as a whole section is, and
 * its own passages, numbered through the chapter. A few lines before a gap (a short author's note)
 * share the unit after them. What lies between two ranges was left out: it is in no passage, and
 * its lines stay in the chapter only because an anchor reads where a line ends from the next one.
 */
function cutAtRanges(
  chapter: StoryChapter,
  ranges: readonly Stretch[],
  source: BookTextSection,
): { chapter: StoryChapter; passages: StoryPassage[] } {
  const parts: SectionPart[] = [];
  const passages: StoryPassage[] = [];
  let waiting: number | null = null;
  ranges.forEach(({ start, end }, index) => {
    const lines = chapter.lines.filter((line) => line.at >= start && line.at < end);
    for (const passage of chapterPassages({ ...chapter, start, end, lines })) {
      const part = passages.length + 1;
      passages.push({ ...passage, id: `c${chapter.number}p${part}`, part });
    }
    const next = ranges[index + 1];
    if (next && next.start > end && sum(lines.map((line) => countWords(line.text))) < FRONT_LOOSE_WORDS) {
      waiting ??= start;
      return;
    }
    const blocks = source.blocks.filter((block) => block >= start && block < end).map((block) => block - start);
    for (const part of sectionParts(source.text.slice(start, end), blocks.length > 0 ? blocks : [0])) {
      parts.push({ part: parts.length + 1, start: waiting ?? part.start + start, end: part.end + start });
      waiting = null;
    }
  });
  return { chapter: { ...chapter, parts }, passages };
}

/** The lines of the author's own introductions that thank people and firms: they are named for no more than that. */
function thanksLines(shape: SectionShape | undefined): Set<number> {
  const found = new Set<number>();
  shape?.headings.forEach((heading, position) => {
    const end = heading.kind === 'introduction' ? introductionEnd(shape.headings, position, shape.lines.length) : null;
    for (let line = heading.line + 1; line < (end ?? 0); line++) {
      if (THANKS.test(fold(shape.lines[line].text))) found.add(shape.lines[line].at);
    }
  });
  return found;
}

/** The lines that stand in a note block. */
function noteLines(lines: readonly StoryLine[]): Set<StoryLine> {
  return new Set(noteBlocks(lines.map((line) => line.text)).flatMap(({ from, to }) => lines.slice(from, to + 1)));
}

/**
 * Where the note blocks of a chapter, and its lines of thanks, fall in each of its passages. Nothing is cut from a chapter,
 * because an anchor needs each line of the model's input to equal its raw block; the checks read
 * these ranges instead.
 */
function passageNoteRanges(
  chapter: StoryChapter,
  passages: readonly StoryPassage[],
  thanks: ReadonlySet<number>,
): NonFictionTextResult['noteRanges'] {
  const notes = noteLines(chapter.lines.filter(({ at }) => passages.some(({ start, end }) => start <= at && at < end)));
  const ranges: NonFictionTextResult['noteRanges'] = {};
  if (notes.size === 0 && thanks.size === 0) return ranges;
  const isNote = chapter.lines.map((line) => thanks.has(line.at) || notes.has(line));
  for (const passage of passages) {
    const found: { start: number; end: number }[] = [];
    let cursor = 0;
    chapter.lines.forEach((line, index) => {
      if (line.at < passage.start || line.at >= passage.end) return;
      const end = cursor + line.text.length;
      if (isNote[index]) {
        const last = found[found.length - 1];
        if (last && last.end === cursor - 1) last.end = end;
        else found.push({ start: cursor, end });
      }
      cursor = end + 1;
    });
    if (found.length > 0) ranges[passage.id] = found;
  }
  return ranges;
}

/**
 * Every section as the chapter titles are read from it: a chapter by what the guide keeps of it,
 * any other by its whole text, since a page with nothing but a chapter's heading may stand before it.
 */
function titledSections(
  book: BookText,
  plan: NonFictionSectionPlan,
  chapters: readonly StoryChapter[],
  shapes: ReadonlyMap<number, SectionShape>,
  stretches: ReadonlyMap<number, Stretch[]>,
  listing: readonly ListedTitle[],
): TitledSection[] {
  const skipped = new Set(plan.skipped.map((item) => item.s));
  const byIndex = new Map(chapters.map((chapter) => [chapter.s, chapter]));
  const gone = new Set(plan.content.filter((section) => !byIndex.has(section.s)).map((section) => section.s));
  return book.sections.flatMap((source): TitledSection[] => {
    if (!source.linear || source.error) return [];
    const chapter = byIndex.get(source.index);
    const base = { s: source.index, titles: source.titles };
    if (!chapter) {
      const role =
        skipped.has(source.index) || gone.has(source.index) || (source.titles.length > 0 && source.titles.every(namesMatter)) ? 'skipped' : 'other';
      if (role === 'skipped') return [{ ...base, role, lines: [], words: [], headings: [], listed: () => false, own: null }];
    }
    const whole = { start: 0, end: source.text.length };
    const shape = shapes.get(source.index) ?? sectionShape(source, whole, listing, { open: new Map(), authorWords: new Set(), authorNames: [] });
    const kept = chapter ? (stretches.get(source.index) ?? [chapter]) : [whole];
    const held = shape.lines.filter(({ at }) => kept.some(({ start, end }) => start <= at && at < end));
    const notes = noteLines(held);
    const counted = new Set(held.filter((line) => !notes.has(line)));
    const words = shape.lines.map((line, index) => (counted.has(line) ? shape.words[index] : 0));
    const headings = shape.headings.filter((heading) => words[heading.line] > 0);
    const cut = new Set(shape.headings.filter((heading) => words[heading.line] === 0).map((heading) => heading.title));
    return [
      {
        ...base,
        titles: source.titles.filter((title) => !cut.has(title) && !namesMatter(title)),
        role: chapter ? 'chapter' : 'other',
        lines: shape.lines,
        words,
        headings,
        listed: (line) => shape.contents.some((block) => block.from <= line && line < block.to),
        own: chapter ? ownTitle(chapter.title, shape.headings, headings) : (headings.find((heading) => heading.kind === 'chapter')?.title ?? null),
      },
    ];
  });
}

/**
 * The non-fiction `text` step's output: the text step over the chapters `nonFictionSections`
 * keeps, without the front matter that opens the book inside them (a title page, a contents
 * block, a list of illustrations, an introduction by someone other than the author; the author's own
 * preface stays and is read as a chapter is). A chapter carries the title of the chapter that covers
 * most of its text (see `chapterTitles`), and its units and passages are cut at the headings of its section's contents. With them come the
 * sections skipped, the glossary read, what was left out as front matter and each passage's note ranges.
 */
export function nonFictionTextStep(
  book: BookText,
  sections: readonly StorySection[],
  key: string,
  options: NonFictionTextOptions = {},
): NonFictionTextResult {
  const plan = nonFictionSections(book, sections);
  const byIndex = new Map(book.sections.map((section) => [section.index, section]));
  const listing = listedTitles(book);
  const attributions = readAttributions(book, plan.content[0], options.authors ?? []);
  const shapes = new Map<number, SectionShape>();
  for (const section of plan.content) {
    const source = byIndex.get(section.s);
    if (source) shapes.set(section.s, sectionShape(source, section, listing, attributions));
  }
  const { content, frontMatter, stretches } = withoutFrontMatter(plan.content, shapes);
  const text = textStep(book, content, key);
  const chapters: StoryChapter[] = [];
  const passages: StoryPassage[] = [];
  const noteRanges: NonFictionTextResult['noteRanges'] = {};
  const titles = chapterTitles(titledSections(book, plan, text.chapters, shapes, stretches, listing));
  for (const read of text.chapters) {
    const source = byIndex.get(read.s);
    const shape = shapes.get(read.s);
    const headings = (shape?.headings ?? []).filter((heading) => heading.at >= read.start && heading.at < read.end);
    const ranges = unitRanges(read, stretches.get(read.s) ?? [read], headings);
    const own = text.passages.filter((passage) => passage.chapter === read.number);
    const cut = source && ranges.length > 1 ? cutAtRanges(read, ranges, source) : { chapter: read, passages: own };
    chapters.push({ ...cut.chapter, title: titles.get(read.s) ?? null });
    passages.push(...cut.passages);
    Object.assign(noteRanges, passageNoteRanges(cut.chapter, cut.passages, thanksLines(shape)));
  }
  return { key: text.key, chapters, passages, skipped: plan.skipped, glossary: plan.glossary, noteRanges, frontMatter, backMatter: plan.cut };
}

/** The non-fiction `text` step: code only, one unit for the book, failing as the fiction step does when the file cannot be read or its text changed. */
export function nonFictionTextAiStep(source: StoryTextSource): AiStep<StoryGuideSubject> {
  return {
    id: 'text',
    version: NON_FICTION_TEXT_VERSION,
    slot: null,
    dependsOn: [],
    units: () => [{ id: 'book' }],
    fingerprint: (ctx) => [ctx.subject.key, ...(ctx.subject.authors ?? [])].join('\n'),
    async run(ctx) {
      let read: Awaited<ReturnType<StoryTextSource['read']>>;
      try {
        read = await source.read(ctx.subject.file);
      } catch (error) {
        throw new AiJobFailure('unreadable', error instanceof Error ? error.message : String(error));
      }
      if (read.key !== ctx.subject.key) throw new AiJobFailure('source-changed', "the file's text changed since its key was read");
      return nonFictionTextStep(read.book, read.sections, read.key, { authors: ctx.subject.authors ?? [] });
    },
  };
}
