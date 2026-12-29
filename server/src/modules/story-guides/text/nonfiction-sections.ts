import type { BookText, BookTextSection } from './book-text.types';
import { storyLines, type StoryLine } from '../pipeline/text-step';
import { noteBlocks, noteOpening } from './citations';
import { matterRoleOfHeading, matterRoleOfTitle } from './nonfiction-matter-lexicon';
import { countWords } from './section-parts';
import { flattenSectionText } from './section-text';
import { foldTitle, isMatterTitle, readsAsBackMatter, type StorySection } from './story-sections';

export type NonFictionSectionRole = 'notes' | 'bibliography' | 'index' | 'glossary' | 'acknowledgements';

export interface NonFictionGlossaryEntry {
  term: string;
  definition: string;
  /** The section the entry stands in. */
  s: number;
}

export interface NonFictionSectionPlan {
  /** The chapters: story sections that are not notes, a bibliography, an index, a glossary or thanks, with runs of notes cut from their ends. */
  content: StorySection[];
  skipped: { s: number; title: string | null; role: NonFictionSectionRole }[];
  glossary: NonFictionGlossaryEntry[];
  /** Each chapter's title, by section index: its first contents title that names no matter. */
  titles: Record<number, string | null>;
}

/** A section needs this many blocks before its shape says what it is. */
const SHAPE_MIN_BLOCKS = 5;
/** The share of a section's blocks that must read as notes or as citation entries. */
const SHAPE_SHARE = 0.6;
const HEADING_MAX_WORDS = 8;
/** A chapter's heading may stand this many blocks after the notes that open its section. */
const HEADING_REACH = 3;
const CITATION_ENTRY_MAX_CHARS = 600;
/** An index entry is short, or a good share of its words are page numbers; a paragraph that ends in a note number or a year is neither. */
const INDEX_ENTRY_MAX_WORDS = 12;
const INDEX_ENTRY_NUMBER_SHARE = 0.2;
const INDEX_ENTRY_SHARE = 0.4;
const GLOSSARY_MAX_ENTRIES = 1000;
const GLOSSARY_TERM_MAX_WORDS = 6;
const GLOSSARY_TERM_MAX_CHARS = 50;
const GLOSSARY_DEFINITION_MAX_CHARS = 500;

const YEAR = /\b(?:1[4-9]\d\d|20\d\d)[a-z]?\b/u;
const AUTHOR_OPENING = /^(?:\[?\d{1,3}[\].)]?\s+)?(?:\p{Lu}[\p{L}'\u2019-]+,\s+\p{Lu}|[\u2014_-]{2,})/u;
const ENDS_IN_NUMBER = /\d[\s.,;]*$/u;
const TITLE_AFTER_STOP = /\.\s+["'\u201C\u2018(]?\p{Lu}\p{L}+/u;
const GLOSSARY_SEPARATOR = /:\s+|\s+[-\u2013\u2014]\s+|\u2014/u;
const SENTENCE_END = /[.!?]["'\u201D\u2019)]*$/u;

type Line = StoryLine;

/** A range of a section as the text step cuts it into lines, so a cut made here falls where a chapter's line starts. */
function linesOf(source: BookTextSection | undefined, start: number, end: number): Line[] {
  return source ? storyLines(source.text, source.blocks, start, end) : [];
}

function isHeading(text: string): boolean {
  return text.split(/\s+/u).length <= HEADING_MAX_WORDS;
}

function isCitationEntry(text: string): boolean {
  return text.length <= CITATION_ENTRY_MAX_CHARS && YEAR.test(text) && AUTHOR_OPENING.test(text) && TITLE_AFTER_STOP.test(text);
}

function isIndexEntry(text: string): boolean {
  if (!ENDS_IN_NUMBER.test(text)) return false;
  const words = text.split(/\s+/u);
  return words.length <= INDEX_ENTRY_MAX_WORDS || words.filter((word) => /^\p{P}*\d/u.test(word)).length >= INDEX_ENTRY_NUMBER_SHARE * words.length;
}

function readsAsIndex(lines: readonly Line[]): boolean {
  if (!readsAsBackMatter(null, [{ text: '' }, ...lines])) return false;
  return lines.filter((line) => isIndexEntry(line.text)).length >= INDEX_ENTRY_SHARE * lines.length;
}

/** What a section is by the shape of its blocks; null when it reads as prose. */
function roleByShape(lines: readonly Line[], headed: NonFictionSectionRole | null): NonFictionSectionRole | null {
  const body = lines.length > 0 && isHeading(lines[0].text) ? lines.slice(1) : lines;
  if (body.length >= SHAPE_MIN_BLOCKS) {
    const notes = body.filter((line) => {
      const opening = noteOpening(line.text);
      return opening === 'strong' || (opening === 'plain' && headed === 'notes');
    }).length;
    if (notes >= SHAPE_SHARE * body.length) return 'notes';
    if (body.filter((line) => isCitationEntry(line.text)).length >= SHAPE_SHARE * body.length) return 'bibliography';
  }
  return readsAsIndex(lines) ? 'index' : null;
}

/** The matter role a section's own headings give it: every contents title, or with none its opening heading, names the same kind of matter. */
function roleByTitle(titles: readonly string[], lines: readonly Line[]): NonFictionSectionRole | null {
  const headings = titles.length > 0 ? titles : lines.length > 0 && isHeading(lines[0].text) ? [lines[0].text] : [];
  const roles = headings.map((heading) => matterRoleOfTitle(foldTitle(heading)));
  return roles.length > 0 && roles.every((role) => role !== null) ? roles[0] : null;
}

function chapterTitle(titles: readonly string[]): string | null {
  return titles.find((title) => !isMatterTitle(title) && matterRoleOfTitle(foldTitle(title)) === null) ?? null;
}

function sameHeading(line: string, title: string): boolean {
  const a = foldTitle(line);
  const b = foldTitle(title);
  if (a.length < 4 || b.length < 4) return false;
  return b.startsWith(a) || (a.startsWith(b) && isHeading(line));
}

/**
 * A section's range without the notes that open or close it: a run of note blocks at either end is
 * the previous chapter's notes or its own, and moving the range's start or end to a block start
 * keeps every anchor in the rest. Null when nothing but notes is left.
 */
function withoutEdgeNotes(lines: readonly Line[], title: string | null, start: number, end: number): { start: number; end: number } | null {
  const runs = noteBlocks(lines.map((line) => line.text));
  let first = 0;
  let last = lines.length - 1;
  const leading = runs[0];
  if (leading && leading.from === 0) {
    first = leading.to + 1;
    if (title !== null) {
      for (let at = first + 1; at <= Math.min(last, first + HEADING_REACH); at++) {
        if (sameHeading(lines[at].text, title)) first = at;
      }
    }
  }
  const trailing = runs[runs.length - 1];
  if (trailing && trailing.to === last && trailing.from >= first) last = trailing.from - 1;
  if (first > last) return null;
  return { start: first === 0 ? start : lines[first].at, end: last === lines.length - 1 ? end : lines[last + 1].at };
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut).trim();
}

function isTerm(text: string): boolean {
  return (
    /\p{L}{2}/u.test(text) &&
    text.length <= GLOSSARY_TERM_MAX_CHARS &&
    text.split(/\s+/u).length <= GLOSSARY_TERM_MAX_WORDS &&
    !SENTENCE_END.test(text)
  );
}

/**
 * The entries of a glossary section: one per block, the term before a colon or a dash, or on a
 * first short line of its own; or a block that is a term alone, defined by the block after it.
 */
function glossaryEntries(source: BookTextSection, lines: readonly Line[]): NonFictionGlossaryEntry[] {
  const entries: NonFictionGlossaryEntry[] = [];
  const add = (term: string, definition: string) => {
    const cleaned = term.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
    if (isTerm(cleaned) && definition) entries.push({ term: cleaned, definition: clip(definition, GLOSSARY_DEFINITION_MAX_CHARS), s: source.index });
  };
  const inline = (text: string) => {
    const separator = GLOSSARY_SEPARATOR.exec(text);
    if (!separator || !isTerm(text.slice(0, separator.index).trim())) return null;
    return { term: text.slice(0, separator.index), definition: text.slice(separator.index + separator[0].length).trim() };
  };
  for (let at = 0; at < lines.length; at++) {
    const { text } = lines[at];
    if (at === 0 && matterRoleOfTitle(foldTitle(text)) === 'glossary') continue;
    const entry = inline(text);
    if (entry) {
      add(entry.term, entry.definition);
      continue;
    }
    const end = lines[at + 1]?.at ?? source.text.length;
    const raw = source.text.slice(lines[at].at, end).trim();
    const brk = raw.search(/[\r\n]/u);
    const head = brk > 0 ? flattenSectionText(raw.slice(0, brk)) : '';
    if (head && isTerm(head)) {
      add(head, flattenSectionText(raw.slice(brk)));
      continue;
    }
    const next = lines[at + 1]?.text;
    if (next !== undefined && isTerm(text) && !isTerm(next) && !inline(next)) {
      add(text, next);
      at++;
    }
  }
  return entries;
}

function allTitlesAre(role: NonFictionSectionRole, titles: readonly string[]): boolean {
  return titles.length > 0 && titles.every((title) => matterRoleOfTitle(foldTitle(title)) === role);
}

/**
 * The chapters of a non-fiction book among its story sections. Notes, a bibliography, an index, a
 * glossary and acknowledgements are skipped wherever they stand: by the shape of their blocks
 * first, and by title only when every contents title of the section names matter, so a section
 * that opens with the last chapter's footnotes and then holds a chapter stays. The chapters are a
 * subset of the story sections, each with the same index, length and hash; only its range moves
 * inward past a run of notes. At least one section always stays.
 */
export function nonFictionSections(book: BookText, sections: readonly StorySection[]): NonFictionSectionPlan {
  const byIndex = new Map(book.sections.map((section) => [section.index, section]));
  const plan: NonFictionSectionPlan = { content: [], skipped: [], glossary: [], titles: {} };
  const story = new Set(sections.map((section) => section.s));
  const skip = (section: StorySection, role: NonFictionSectionRole, lines: readonly Line[]) => {
    plan.skipped.push({ s: section.s, title: section.title, role });
    const source = byIndex.get(section.s);
    if (role === 'glossary' && source) plan.glossary.push(...glossaryEntries(source, lines));
  };

  for (const section of sections) {
    const source = byIndex.get(section.s);
    const titles = source?.titles ?? [];
    const lines = linesOf(source, section.start, section.end);
    const title = chapterTitle(titles) ?? section.title;
    const named = roleByTitle(titles, lines);
    const role = roleByShape(lines, named ?? (lines.length > 0 ? matterRoleOfTitle(foldTitle(lines[0].text)) : null)) ?? named;
    if (role) {
      skip(section, role, lines);
      continue;
    }
    const range = withoutEdgeNotes(lines, title, section.start, section.end);
    if (!range) {
      skip(section, 'notes', lines);
      continue;
    }
    const moved = range.start !== section.start || range.end !== section.end;
    const words = moved ? countWords(flattenSectionText((source?.text ?? '').slice(range.start, range.end))) : section.words;
    plan.content.push({ ...section, title, start: range.start, end: range.end, words });
  }

  while (plan.content.length > 1) {
    const last = plan.content[plan.content.length - 1];
    const lines = linesOf(byIndex.get(last.s), last.start, last.end);
    if (!readsAsBackMatter(last.title, lines)) break;
    plan.content.pop();
    const heading = [last.title, lines[0]?.text].find((text) => text != null && matterRoleOfHeading(foldTitle(text)) !== null);
    plan.skipped.push({ s: last.s, title: last.title, role: (heading && matterRoleOfHeading(foldTitle(heading))) || 'acknowledgements' });
  }

  if (plan.content.length === 0 && sections.length > 0) {
    const kept = sections.reduce((best, section) => (section.words > best.words ? section : best));
    plan.content.push({ ...kept });
    plan.skipped = plan.skipped.filter((item) => item.s !== kept.s);
    plan.glossary = plan.glossary.filter((entry) => entry.s !== kept.s);
  }
  plan.skipped.sort((a, b) => sections.findIndex((section) => section.s === a.s) - sections.findIndex((section) => section.s === b.s));

  for (const source of book.sections) {
    if (plan.glossary.length >= GLOSSARY_MAX_ENTRIES) break;
    if (story.has(source.index) || !source.linear || source.error || !allTitlesAre('glossary', source.titles)) continue;
    plan.glossary.push(...glossaryEntries(source, linesOf(source, 0, source.text.length)));
  }
  plan.glossary = plan.glossary.slice(0, GLOSSARY_MAX_ENTRIES);
  for (const section of plan.content) plan.titles[section.s] = section.title;
  return plan;
}
