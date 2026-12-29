import { foldTitle } from './story-sections';
import { NON_FICTION_MATTER, matterRoleOfTitle } from './nonfiction-matter-lexicon';

/** A stretch of text that cites or annotates and is not part of what the book says in its own voice. */
export interface TextSpan {
  start: number;
  end: number;
  kind: 'marker' | 'author-year' | 'note-block';
}

const SUPERSCRIPT = '\u2070\u00B9\u00B2\u00B3\u2074-\u2079';
const CLOSING = '.,;:!?"\'\u201D\u2019)';
const DASH = '\\-\u2013';

const BRACKET_MARKER = new RegExp(`\\[(?:\\d{1,3}(?:\\s*[,${DASH}]\\s*\\d{1,3})*|[*\u2020\u2021])\\]`, 'gu');
const SUPERSCRIPT_MARKER = new RegExp(`[${SUPERSCRIPT}]+`, 'gu');
const AFTER_NUMBER = `(?![\\p{L}\\p{N}%\u00B0]|[.,:/${DASH}]\\d)`;
const WORD_GLUED_MARKER = new RegExp(`(?<=\\p{Ll}{3})\\d{1,3}${AFTER_NUMBER}`, 'gu');
const PUNCTUATION_GLUED_MARKER = new RegExp(`(?<=\\p{L}[${CLOSING}]+)\\d{1,3}${AFTER_NUMBER}`, 'gu');
const WORD_BEFORE = /[\p{L}\p{N}]+$/u;
const UNIT_POWER = /^[\u00B2\u00B3]$/u;

const PARENTHESES = /\(([^()]{4,160})\)/gu;
const NAME = "\\p{Lu}[\\p{L}'\u2019.\\-]*";
const YEAR = `(?:1[4-9]\\d\\d|20\\d\\d)[a-z]?(?:\\s*[${DASH}]\\s*\\d{2,4})?`;
const LOCATOR = `(?:[,:]\\s*(?:[\\p{L}]{1,5}\\.?\\s*)?\\d[\\d\\s,${DASH}]*)?`;
const YEARS = `${YEAR}(?:,\\s*${YEAR})*${LOCATOR}`;
const CITED_WORK = new RegExp(
  `^(?:[\\p{Ll}.]+,?\\s+){0,5}${NAME}(?:(?:,\\s*|\\s+(?:(?:&|\\p{Ll}+)\\s+){1,2}|\\s+)${NAME})*(?:\\s+et\\s+al\\.?)?,?\\s+${YEARS}$`,
  'u',
);
const YEARS_ONLY = new RegExp(`^${YEARS}$`, 'u');
/** Capitalised words and a year with nothing else: no comma, no page, no "and", no "et al.". */
const BARE_CITED_WORK = new RegExp(`^(${NAME}(?:\\s+${NAME})*)\\s+${YEAR}$`, 'u');
const LOWER_CASE_WORD = /(?<![\p{L}\p{N}'\u2019])\p{Ll}[\p{L}'\u2019-]*/gu;
/** A word before a surname in a bare citation is a particle of the name ("Van", "De", "Le") and no longer than this. */
const NAME_PARTICLE_MAX_LETTERS = 3;

/** What `citationSpans` may know beside the text. */
export interface CitationOptions {
  /** Lower-case words that never name an author, such as the language's months and weekdays ("May 1968"). */
  notAuthors?: ReadonlySet<string>;
}

const NOTE_WORDS = NON_FICTION_MATTER.noteWords.join('|');
const STRONG_NOTE_OPENING = new RegExp(`^(?:\\[(?:\\d{1,3}|[*\u2020\u2021])\\]|\\[(?:${NOTE_WORDS})\\b|[${SUPERSCRIPT}]+|[\u2020\u2021])`, 'iu');
const PLAIN_NOTE_OPENING = /^\d{1,3}(?:[.)]\s*|\s+)(?=[\p{L}"'\u201C\u2018([])/u;
const REFERENCE_ABBREVIATIONS = new Set(NON_FICTION_MATTER.referenceAbbreviations);

/** A notes heading may be followed by this many blocks that open with no marker before its notes go on. */
const NOTE_RUN_GAP = 2;

function wordBefore(text: string, end: number): string {
  return WORD_BEFORE.exec(text.slice(Math.max(0, end - 40), end))?.[0] ?? '';
}

function isWordGluedMarker(text: string, at: number): boolean {
  const word = wordBefore(text, at);
  return /^\p{L}\p{Ll}+$/u.test(word);
}

function isPunctuationGluedMarker(text: string, at: number): boolean {
  let end = at;
  while (end > 0 && CLOSING.includes(text[end - 1])) end--;
  const word = wordBefore(text, end);
  if (word.length < 2 || !/^\p{L}+$/u.test(word)) return false;
  return text.slice(end, at) !== '.' || !REFERENCE_ABBREVIATIONS.has(word.toLowerCase());
}

function isSuperscriptMarker(text: string, at: number, marker: string): boolean {
  if (!UNIT_POWER.test(marker) || at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1])) return true;
  const word = wordBefore(text, at);
  return word.length > 2 && /^\p{L}+$/u.test(word);
}

function letters(word: string): string {
  return word.replace(/[^\p{L}]/gu, '').toLowerCase();
}

/**
 * Whether capitalised words before a year, with nothing else to mark a citation, name an author:
 * not when the text also writes the last of them in lower case or it is a word that names no one,
 * since "(In 1841)" and "(May 1968)" open with an ordinary word, and not when a long word stands
 * before the last, since "(Reform Act 1832)" names a thing and a surname takes only short particles.
 */
function namesAnAuthor(names: string, lowerCase: () => ReadonlySet<string>, notAuthors: ReadonlySet<string> | undefined): boolean {
  const words = names.split(/\s+/u);
  if (words.slice(0, -1).some((word) => letters(word).length > NAME_PARTICLE_MAX_LETTERS)) return false;
  const last = words[words.length - 1].replace(/\.+$/u, '').toLowerCase();
  return !lowerCase().has(last) && !notAuthors?.has(last);
}

function isCitation(content: string, lowerCase: () => ReadonlySet<string>, notAuthors: ReadonlySet<string> | undefined): boolean {
  const pieces = content.split(';').map((piece) => piece.trim());
  return pieces.every((piece, index) => {
    if (index > 0 && YEARS_ONLY.test(piece)) return true;
    if (!CITED_WORK.test(piece)) return false;
    const bare = BARE_CITED_WORK.exec(piece);
    return !bare || namesAnAuthor(bare[1], lowerCase, notAuthors);
  });
}

/**
 * The inline citation marks of a text: bracketed note numbers ("[3]", "[4, 5]"), note numbers glued
 * to a word or to closing punctuation ("liberty.3"), superscript note numbers ("truth¹"), and author and year in round
 * brackets ("(Mill 1859, p. 12)"), but not a date or a named thing with its year ("(In 1841)", "(Reform Act 1832)").
 * In reading order and never overlapping.
 */
export function citationSpans(text: string, options: CitationOptions = {}): TextSpan[] {
  const found: TextSpan[] = [];
  let words: Set<string> | undefined;
  const lowerCase = () => (words ??= new Set(text.match(LOWER_CASE_WORD) ?? []));
  const add = (pattern: RegExp, kind: TextSpan['kind'], accept: (match: RegExpExecArray) => boolean) => {
    for (const match of text.matchAll(pattern)) {
      if (accept(match)) found.push({ start: match.index, end: match.index + match[0].length, kind });
    }
  };
  add(PARENTHESES, 'author-year', (match) => isCitation(match[1], lowerCase, options.notAuthors));
  add(BRACKET_MARKER, 'marker', () => true);
  add(SUPERSCRIPT_MARKER, 'marker', (match) => isSuperscriptMarker(text, match.index, match[0]));
  add(WORD_GLUED_MARKER, 'marker', (match) => isWordGluedMarker(text, match.index));
  add(PUNCTUATION_GLUED_MARKER, 'marker', (match) => isPunctuationGluedMarker(text, match.index));
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const spans: TextSpan[] = [];
  for (const span of found) {
    if (spans.length === 0 || span.start >= spans[spans.length - 1].end) spans.push(span);
  }
  return spans;
}

/** Whether a block opens as a note does: `strong` by a mark only notes use, `plain` by a bare number. */
export function noteOpening(line: string): 'strong' | 'plain' | null {
  if (STRONG_NOTE_OPENING.test(line)) return 'strong';
  return PLAIN_NOTE_OPENING.test(line) ? 'plain' : null;
}

/** Whether a block is nothing but a notes heading ("FOOTNOTES:", "Notes"). */
export function isNotesHeading(line: string): boolean {
  return matterRoleOfTitle(foldTitle(line)) === 'notes';
}

/**
 * The runs of note blocks among a chapter's lines, as inclusive line indexes. A run is a notes
 * heading with the notes under it (a few blocks between two notes are a note's further
 * paragraphs; a heading with no marked note takes the one block under it), or blocks in a row
 * that each open with a mark only notes use.
 */
export function noteBlocks(lines: readonly string[]): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = [];
  let at = 0;
  while (at < lines.length) {
    let to = -1;
    if (isNotesHeading(lines[at])) {
      to = at;
      let gap = 0;
      for (let next = at + 1; next < lines.length && gap <= NOTE_RUN_GAP; next++) {
        if (isNotesHeading(lines[next])) break;
        if (noteOpening(lines[next])) {
          to = next;
          gap = 0;
        } else gap++;
      }
      if (to === at && at + 1 < lines.length && !isNotesHeading(lines[at + 1])) to = at + 1;
    } else if (noteOpening(lines[at]) === 'strong') {
      to = at;
      while (to + 1 < lines.length && noteOpening(lines[to + 1]) === 'strong') to++;
    }
    if (to < 0) {
      at++;
      continue;
    }
    runs.push({ from: at, to });
    at = to + 1;
  }
  return runs;
}

/** Ranges of note blocks as spans, to use beside `citationSpans`. */
export function noteBlockSpans(ranges: readonly { start: number; end: number }[]): TextSpan[] {
  return ranges.map((range) => ({ start: range.start, end: range.end, kind: 'note-block' }));
}

/** The text with every span turned to spaces: the same length, so offsets into it still hold. */
export function blankSpans(text: string, spans: readonly TextSpan[]): string {
  const chars = text.split('');
  for (const span of spans) {
    for (let index = Math.max(0, span.start); index < Math.min(text.length, span.end); index++) {
      if (chars[index] !== '\n') chars[index] = ' ';
    }
  }
  return chars.join('');
}

/** Whether `[start, end)` lies wholly inside one of the spans. */
export function insideSpans(start: number, end: number, spans: readonly TextSpan[]): boolean {
  return spans.some((span) => span.start <= start && end <= span.end);
}
