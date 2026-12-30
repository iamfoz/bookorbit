import { NON_FICTION_CHAPTER } from '../../text/nonfiction-matter-lexicon';
import { foldTitle } from '../../text/story-sections';
import type { StoryLine } from '../text-step';

export type HeadingKind = 'chapter' | 'introduction' | 'numeral' | 'notes' | 'matter' | 'other-hand';

/** One section of the book as the titles are read from it. */
export interface TitledSection {
  s: number;
  /** `skipped` is a section of notes, a bibliography or an index; `other` one that is too short to be a chapter, which may still print its heading. */
  role: 'chapter' | 'skipped' | 'other';
  titles: readonly string[];
  lines: readonly StoryLine[];
  /** Each line's words, zero for a note and for a line left out of the guide. */
  words: readonly number[];
  /** The contents titles the text prints, in order, by the index of their line. */
  headings: readonly { line: number; title: string; kind: HeadingKind }[];
  /** Whether a line stands in a list of contents, where a chapter's name is no heading. */
  listed(line: number): boolean;
  /** The title the section has by its own contents titles alone. */
  own: string | null;
}

/** Headings count as chapters by their number only in a book that numbers at least this many. */
const MARKED_MIN_CHAPTERS = 2;
const TITLE_LINE_MAX_WORDS = 14;
/** A chapter in a range of chapters holds a line of at least this many words, which an entry in a list of contents does not. */
const PARAGRAPH_MIN_WORDS = 40;
const ROMAN_NUMERAL = /^(?=[ivxlc])(c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/u;
const ARABIC_NUMERAL = /^\d{1,3}$/u;
const ROMAN_DIGITS: Readonly<Record<string, number>> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
const WORDS = NON_FICTION_CHAPTER.words.join('|');
const NUMBER = `(\\d{1,3}|[ivxlc]+|${NON_FICTION_CHAPTER.numbers.join('|')})`;
const CHAPTER_MARK = new RegExp(`^(?:(?:${WORDS})\\s+${NUMBER}|${NUMBER}[.\\s]+(?:${WORDS}))(?![\\p{L}\\p{N}])(.*)$`, 'u');
/** A number spelled in two words ("Chapter Twenty-One"), which the lexicon does not count. */
const COMPOUND_MARK = new RegExp(
  `^(?:${WORDS})\\s+(?:${NON_FICTION_CHAPTER.numbers.join('|')})[\\s\\p{Pd}]+(?:${NON_FICTION_CHAPTER.numbers.join('|')})(?![\\p{L}\\p{N}])`,
  'u',
);
const SEPARATOR = /^\s*[.:\u2013\u2014-]/u;
/** A heading with a number of its own ("4. The Wool Trade", "II. Costs"): a part of a chapter where chapters are numbered by word. */
const NUMBERED = /^(?:\d{1,3}(?:[.)]|\s)|[ivxlc]+[.)])/u;
const TITLE_OPENING = /^[\p{Lu}\p{N}\u00BF\u00A1]/u;
const CLOSED_LINE = /[.,;:]["'\u201D\u2019)]*$/u;

/** The number a folded heading is when it is nothing else ("iv", "12"); null for a word that only looks like one ("civil", "mix"). */
export function numeralValue(folded: string): number | null {
  if (ARABIC_NUMERAL.test(folded)) return Number(folded);
  if (!ROMAN_NUMERAL.test(folded)) return null;
  let value = 0;
  for (let index = 0; index < folded.length; index++) {
    const digit = ROMAN_DIGITS[folded[index]];
    value += digit < (ROMAN_DIGITS[folded[index + 1]] ?? 0) ? -digit : digit;
  }
  return value;
}

export function opensWithNumber(heading: string): boolean {
  return NUMBERED.test(foldTitle(heading));
}

/** Whether a heading numbers a chapter by word, with nothing after the number (`bare`), a title set off from it, or other words. */
export function chapterMark(heading: string): 'bare' | 'titled' | 'loose' | null {
  const found = CHAPTER_MARK.exec(foldTitle(heading));
  if (!found) return null;
  const number = found[1] ?? found[2];
  if (/^[ivxlc]+$/u.test(number) && numeralValue(number) === null) return null;
  if (!/[\p{L}\p{N}]/u.test(found[3])) return 'bare';
  return SEPARATOR.test(found[3]) ? 'titled' : 'loose';
}

/** The first two words of a heading that numbers its chapter, with the full stop after them. */
const PRINTED_MARK = /^[^\p{L}\p{N}]*([\p{L}\p{M}\p{N}]+[^\p{L}\p{N}]+[\p{L}\p{M}\p{N}]+\.?)/u;

/** A heading's chapter word, number and the two as printed ("CHAPTER IV."); null unless it is `bare` or `titled`. */
function chapterNumber(heading: string): { word: string; number: number; printed: string } | null {
  const mark = chapterMark(heading);
  const printed = PRINTED_MARK.exec(heading)?.[1];
  if (!printed || (mark !== 'bare' && mark !== 'titled')) return null;
  const parts = foldTitle(printed).match(/[\p{L}\p{N}]+/gu) ?? [];
  const word = parts.find((part) => (NON_FICTION_CHAPTER.words as readonly string[]).includes(part));
  const value = parts.find((part) => part !== word);
  if (!word || !value) return null;
  const spelled = (NON_FICTION_CHAPTER.numbers as readonly string[]).indexOf(value) + 1;
  const number = spelled || numeralValue(value);
  return number ? { word, number, printed } : null;
}

/**
 * The title of a file that holds several chapters numbered by word, from the first and the last
 * number it prints ("CHAPTER I. \u2013 CHAPTER VI."); the dash is there because it reads the same in any
 * language. Null, so that the file keeps the title it has, when one chapter or what stands before
 * the first covers at least half of the words, or when the numbers do not go on rising under one
 * word. Headings with no paragraph under them are passed over only as a list of contents before the
 * first chapter, whose numbers then start again.
 * `lines` are what the guide reads of the file, without its notes.
 */
export function chapterRangeTitle(lines: readonly { text: string; words: number }[]): string | null {
  const chapters: { mark: NonNullable<ReturnType<typeof chapterNumber>>; words: number; prose: boolean }[] = [];
  let before = 0;
  let total = 0;
  for (const { text, words } of lines) {
    const short = words > 0 && words <= TITLE_LINE_MAX_WORDS;
    if (short && COMPOUND_MARK.test(foldTitle(text))) return null;
    const mark = short ? chapterNumber(text) : null;
    const last = chapters[chapters.length - 1];
    if (mark && !(last && last.mark.word === mark.word && last.mark.number === mark.number)) chapters.push({ mark, words: 0, prose: false });
    const current = chapters[chapters.length - 1];
    if (current) {
      current.words += words;
      current.prose ||= words >= PARAGRAPH_MIN_WORDS;
    } else before += words;
    total += words;
  }
  if ([before, ...chapters.map((chapter) => chapter.words)].some((words) => words * 2 >= total)) return null;
  const first = chapters.findIndex((chapter) => chapter.prose);
  const held = chapters.slice(Math.max(first, 0));
  if (held.length < 2 || held.some((chapter) => !chapter.prose)) return null;
  if (first > 0 && chapters[first - 1].mark.number < held[0].mark.number) return null;
  const rising = held.every(
    ({ mark }, index) => index === 0 || (mark.word === held[index - 1].mark.word && mark.number > held[index - 1].mark.number),
  );
  return rising ? `${held[0].mark.printed} \u2013 ${held[held.length - 1].mark.printed}` : null;
}

function readsAsTitle(line: string, words: number): boolean {
  if (words === 0 || words > TITLE_LINE_MAX_WORDS || !TITLE_OPENING.test(line) || !/\p{L}/u.test(line)) return false;
  if (opensWithNumber(line) || chapterMark(line)) return false;
  return !CLOSED_LINE.test(line) || (line.endsWith('.') && line === line.toUpperCase());
}

/** A chapter's title, with the title line right under a heading that is only its number. */
function fullTitle(section: TitledSection, title: string, line: number): string {
  const printed = section.lines[line]?.text ?? '';
  const number = chapterMark(title) === 'bare' || numeralValue(foldTitle(title)) !== null;
  if (!number) return title;
  if (chapterMark(title) && chapterMark(printed) === 'titled') return printed;
  const listed = section.headings.find((heading) => heading.line === line + 1 && heading.kind === 'chapter' && !chapterMark(heading.title));
  const under = section.lines[line + 1]?.text ?? '';
  const name = listed?.title ?? (readsAsTitle(under, section.words[line + 1] ?? 0) ? under : null);
  return name === null ? title : `${title.replace(/[\s.:]+$/u, '')}. ${name}`;
}

function printedMarks(section: TitledSection): number[] {
  if (section.role === 'skipped') return [];
  return section.lines.flatMap((line, index) => {
    const words = section.words[index];
    if (words === 0 || words > TITLE_LINE_MAX_WORDS || section.listed(index)) return [];
    const mark = chapterMark(line.text);
    return mark === 'bare' || mark === 'titled' ? [index] : [];
  });
}

/**
 * The chapter each section of the text is titled by: the one that covers most of its words. A file
 * may open with the end of the chapter before, hold several, or have no heading, so the chapter in
 * force is carried from file to file, past nothing that is matter. The contents give no levels.
 * Where at least two headings number their chapters by word ("Chapter IV"), those are the
 * chapters, with an unnumbered heading that opens a file or stands before the first of them; any
 * other heading is a part. In any other book a section has its own first title, and the chapter
 * before it only when it has none or that one covers more.
 */
export function chapterTitles(sections: readonly TitledSection[]): Map<number, string | null> {
  const marks = new Map(sections.map((section) => [section, printedMarks(section)]));
  const numbered = sections.reduce((total, section) => {
    if (section.role === 'skipped') return total;
    const printed = new Set(section.headings.filter((heading) => chapterMark(heading.title)).map((heading) => heading.line));
    const unprinted = section.titles.filter((title) => chapterMark(title) && !section.headings.some((heading) => heading.title === title));
    return total + new Set([...printed, ...marks.get(section)!]).size + unprinted.length;
  }, 0);
  const byWord = numbered >= MARKED_MIN_CHAPTERS;
  const titles = new Map<number, string | null>();
  let force: string | null = null;
  let begun = false;

  for (const section of sections) {
    if (section.role === 'skipped') {
      force = null;
      continue;
    }
    const first = section.words.findIndex((words) => words > 0);
    const kept = section.headings.filter((heading) => section.words[heading.line] > 0);
    const starts: { line: number; title: string }[] = [];
    if (byWord) {
      const printed = new Set(section.headings.map((heading) => heading.title));
      const unprinted = section.titles.filter((title) => !printed.has(title));
      const ownMark = unprinted.find((title) => chapterMark(title));
      const isName = (title: string) => title === section.own && !opensWithNumber(title);
      const opening = ownMark ?? (section.headings.length === 0 && section.role === 'chapter' ? unprinted.find(isName) : undefined);
      const before = (title: string, heading: string) => section.titles.indexOf(title) < section.titles.indexOf(heading);
      const listedFirst = opening !== undefined && !kept.some((heading) => chapterMark(heading.title) && before(heading.title, opening));
      if (ownMark && listedFirst) begun = true;
      const byLine = new Map(kept.map((heading) => [heading.line, heading]));
      const lines = [...new Set([...byLine.keys(), ...marks.get(section)!])].sort((a, b) => a - b);
      for (const line of lines) {
        const heading = byLine.get(line);
        const title = heading?.title ?? section.lines[line].text;
        if (!chapterMark(title) && !chapterMark(section.lines[line].text)) {
          const named = heading!.kind === 'introduction' || (heading!.kind === 'chapter' && !opensWithNumber(title));
          if (!named || section.role === 'other' || (begun && line !== first)) continue;
        } else begun = true;
        starts.push({ line, title: fullTitle(section, title, line) });
      }
      if (opening !== undefined && listedFirst && starts[0]?.line !== first) starts.unshift({ line: Math.max(first, 0), title: opening });
      if (ownMark) begun = true;
    } else if (section.own !== null) {
      const line = kept.find((heading) => heading.title === section.own)?.line;
      starts.push({ line: line ?? Math.max(first, 0), title: line === undefined ? section.own : fullTitle(section, section.own, line) });
    }

    if (section.role === 'chapter') {
      const covered = new Map<string, number>();
      let title = force;
      let at = 0;
      const add = (to: number) => {
        const words = section.words.slice(at, to).reduce((total, count) => total + count, 0);
        if (title !== null) covered.set(title, (covered.get(title) ?? 0) + words);
        at = to;
      };
      for (const start of starts) {
        add(start.line);
        title = start.title;
      }
      add(section.words.length);
      const most = [...covered].reduce<[string, number] | null>((best, item) => (best === null || item[1] >= best[1] ? item : best), null);
      titles.set(section.s, most?.[0] ?? section.own);
    }
    force = starts[starts.length - 1]?.title ?? force;
    if (section.headings[section.headings.length - 1]?.kind === 'matter') force = null;
  }
  return titles;
}
