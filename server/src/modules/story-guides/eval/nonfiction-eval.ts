import {
  STORY_GUIDE_NONFICTION_TIE_TYPES,
  STORY_GUIDE_SUBKIND_KINDS,
  storyGuideLinkType,
  type StoryGuideAnchor,
  type StoryGuideEntity,
  type StoryGuideLink,
  type StoryGuideSubkind,
} from '@bookorbit/types';

import { escapeRegExp, nameKey, ownWords, WORD_CHAR, WORD_EDGE } from '../pipeline/name-text';
import { nonFictionLexicon } from '../pipeline/nonfiction/nonfiction-lexicon';
import { isIdeaLike } from '../pipeline/nonfiction/nonfiction.types';
import { storyLexicon, type StoryLexicon } from '../pipeline/story-lexicon';
import { storyLines } from '../pipeline/text-step';
import type { BookText } from '../text/book-text.types';
import { citationSpans, noteBlocks, type TextSpan } from '../text/citations';
import { matterRoleOfHeading } from '../text/nonfiction-matter-lexicon';
import { nonFictionSections } from '../text/nonfiction-sections';
import { foldTitle, isMatterTitle } from '../text/story-sections';
import { evalLexicon } from './eval-lexicon';
import type { BookMatch, EvalBook, GuideIndex, Measure, ReferenceTie } from './guide-eval';

/**
 * What the score card adds for a non-fiction guide: the optional fields (subkinds, definitions,
 * links, summary claims) checked against the book's text, and the literal-tie rules. Like the rest
 * of the card it reads text only, so each item is something to look at, not a verdict.
 */

/** A hand reference for a non-fiction book. `ties` are the literal ties, `links` the argument's relations. */
export interface NonFictionReference {
  entities?: { name: string; subkind: string }[];
  definitions?: { term: string; quote: string }[];
  ties?: ReferenceTie[];
  links?: ReferenceTie[];
  /** Names the book has only in notes or citations, which a guide should not list. */
  citedOnly?: string[];
  /** Entries a reader of the whole book cannot do without, each with the other names a guide may file it under. */
  mustHave?: { name: string; also?: string[] }[];
  /** Literal ties about the book's author, stated by an introduction in another hand. A guide that never lists the author cannot have them. */
  authorTies?: ReferenceTie[];
}

/**
 * The words the measures below read, by the book's language. Only English has them: for another
 * language the measures that need a word list count nothing and say so in their label.
 */
interface NonFictionEvalWords {
  /** A heading that opens with a chapter word and its number. */
  chapterHeading: RegExp;
  /** Words that stand before a common noun and not before a person's name. An indefinite article is not one: "an Akbar or a Charlemagne". */
  determiners: ReadonlySet<string>;
  /** Words that stand before one of a sort ("a Quaker", "every Quaker"), read before the singular of a plural name. */
  singularDeterminers: ReadonlySet<string>;
  /** The words a plural may come from: its singular, or the word its ending was added to. `marked` where the plural is not made by an ending a surname may also have ("-men", not "-s"). */
  singulars: (word: string) => { form: string; marked: boolean }[];
  negation: RegExp;
  /** Words that say what a thing is made of, which show a `part_of` link beside its cue words. */
  composition: string;
  /** Words that make a clause of the words around them. */
  finiteVerbs: ReadonlySet<string>;
}

function wordSet(list: string): ReadonlySet<string> {
  return new Set(list.split(/\s+/u).filter(Boolean));
}

const EN_NUMBER =
  '(?:\\d+|[ivxlc]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)';

const ENGLISH_EVAL_WORDS: NonFictionEvalWords = {
  chapterHeading: new RegExp(`^\\P{L}*(?:chapter|part|book|lecture|essay|letter|section|lesson)\\s+${EN_NUMBER}(?!${WORD_CHAR})`, 'iu'),
  determiners: wordSet('the these those some many most all few several other such both two three'),
  singularDeterminers: wordSet('a an the this that every each any no'),
  singulars: (word) => {
    if (word.length < 4) return [];
    const forms = (marked: boolean, ...list: string[]) => list.map((form) => ({ form, marked }));
    if (word.endsWith('men')) return forms(true, `${word.slice(0, -2)}an`, word.slice(0, -3));
    if (word.endsWith('ies')) return forms(false, `${word.slice(0, -3)}y`);
    if (!word.endsWith('s') || /(?:ss|us|is)$/u.test(word)) return [];
    return word.endsWith('es') ? forms(false, word.slice(0, -1), word.slice(0, -2)) : forms(false, word.slice(0, -1));
  },
  composition: `${WORD_EDGE}(?:consist|contain|compris|compos|compound|constituent|includ)`,
  negation: new RegExp(`^(?:not|no|never|nor|neither|scarcely|hardly|barely|seldom|rarely|without|nothing|none|${WORD_CHAR}+n't)$`, 'iu'),
  finiteVerbs: wordSet('is are was were be has have had can cannot could may might must shall should will would do does did'),
};

const EVAL_WORDS: Record<string, NonFictionEvalWords> = { en: ENGLISH_EVAL_WORDS };

function evalWords(language: string | null | undefined): NonFictionEvalWords | null {
  return EVAL_WORDS[language || 'en'] ?? null;
}

/** A measure that needs a word list the book's language does not have. */
function skipped(id: string, label: string, language: string): Measure {
  return { id, label: `${label} (skipped: no word list for "${language}")`, value: 0, of: 0, items: [] };
}

type QuoteAnchor = Extract<StoryGuideAnchor, { q: string }>;

/** The subkinds each end of a literal tie may have. */
const TIE_ENDS: Record<string, { from: readonly StoryGuideSubkind[]; to: readonly StoryGuideSubkind[] }> = {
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

const TIE_TYPES: ReadonlySet<string> = new Set(STORY_GUIDE_NONFICTION_TIE_TYPES);
const BEFORE = `(?<!${WORD_CHAR})`;
const AFTER = `(?!${WORD_CHAR})`;
const SENTENCE_BREAK = /([.!?…])["”’)\]]*\s+/gu;

function clip(text: string, length = 70): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

function foldApostrophes(text: string): string {
  return text.replace(/’/g, "'");
}

function phraseSource(phrase: string): string {
  return foldApostrophes(phrase).trim().split(/\s+/u).filter(Boolean).map(escapeRegExp).join('\\s+');
}

function isQuote(anchor: StoryGuideAnchor): anchor is QuoteAnchor {
  return 'q' in anchor;
}

function resolves(book: EvalBook, anchor: StoryGuideAnchor): boolean {
  if (!book.has(anchor.s)) return false;
  return !isQuote(anchor) || book.text(anchor.s).slice(anchor.o, anchor.o + anchor.q.length) === anchor.q;
}

/** A pattern for any of an entry's names as whole words. A term is compared without case, since the book may open a sentence with it. */
function namesPattern(index: GuideIndex, entity: StoryGuideEntity, flags = 'u'): RegExp | null {
  const source = [...new Set(index.names(entity))]
    .filter((name) => name.trim().length > 0)
    .sort((a, b) => b.length - a.length)
    .map(phraseSource)
    .join('|');
  return source ? new RegExp(`${BEFORE}(?:${source})${AFTER}`, isIdeaLike(entity.kind, entity.subkind) ? `i${flags}` : flags) : null;
}

/** A section's block starts: the reader's own, or one block per line where the input has none. */
function blockStarts(book: EvalBook, s: number): number[] {
  const given = book.blocks(s);
  return given.length > 0 ? given : book.paragraphs(s).map(([start]) => start);
}

function blockAround(book: EvalBook, s: number, o: number): [number, number] {
  const length = book.text(s).length;
  let start = 0;
  let end = length;
  for (const block of blockStarts(book, s)) {
    if (block <= o) start = block;
    else {
      end = block;
      break;
    }
  }
  return [start, end];
}

/** The sentence around `[from, to)` within a block. A full stop after an initial, a title or an abbreviation does not end one. */
function sentenceAround(
  text: string,
  from: number,
  to: number,
  start: number,
  end: number,
  abbreviations: (word: string) => boolean,
): [number, number] {
  let sentenceStart = start;
  let sentenceEnd = end;
  const block = text.slice(start, end);
  for (const match of block.matchAll(SENTENCE_BREAK)) {
    const at = start + match.index + match[0].length;
    if (match[1] === '.') {
      const word = new RegExp(`(${WORD_CHAR}+)$`, 'u').exec(block.slice(0, match.index))?.[1] ?? '';
      if (word.length === 1 || abbreviations(word.toLowerCase())) continue;
    }
    if (/^\p{Ll}/u.test(text.slice(at, at + 1))) continue;
    if (at <= from) sentenceStart = at;
    else if (at >= to) {
      sentenceEnd = at;
      break;
    }
  }
  return [sentenceStart, sentenceEnd];
}

function abbreviationTest(language: string): (word: string) => boolean {
  const lexicon = storyLexicon(language);
  const patterns = evalLexicon(language);
  return (word) => lexicon.honorifics.has(word) || lexicon.titles.has(word) || (patterns?.abbreviations.has(word) ?? false);
}

/** How many entries carry a subkind, and those whose subkind is unknown or filed under another kind. */
export function subkindMeasures(index: GuideIndex): Measure[] {
  const counts = new Map<string, number>();
  const off: string[] = [];
  let typed = 0;
  for (const entity of index.guide.entities) {
    if (entity.subkind === undefined) continue;
    typed++;
    counts.set(entity.subkind, (counts.get(entity.subkind) ?? 0) + 1);
    const kind = (STORY_GUIDE_SUBKIND_KINDS as Record<string, string | undefined>)[entity.subkind];
    if (kind === undefined) off.push(`${entity.key}: unknown subkind "${entity.subkind}"`);
    else if (kind !== entity.kind) off.push(`${entity.key}: subkind ${entity.subkind} is filed under ${kind}, the entry is a ${entity.kind}`);
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  return [
    {
      id: 'cast.subkinds',
      label: 'Entries with a subkind',
      value: typed,
      of: index.guide.entities.length,
      items: [sorted.map(([subkind, count]) => `${subkind} ${count}`).join(', ')].filter(Boolean),
    },
    { id: 'cast.subkind-off-kind-map', label: 'Subkinds that are unknown or filed under another kind', value: off.length, of: typed, items: off },
  ];
}

/** Ties outside the five literal types, and ties whose ends' subkinds the type does not take. */
export function literalTieMeasures(index: GuideIndex): Measure[] {
  const offList: string[] = [];
  const offEnds: string[] = [];
  for (const tie of index.guide.ties) {
    const label = `${tie.a} ${tie.type} ${tie.b}`;
    if (!TIE_TYPES.has(tie.type)) {
      offList.push(tie.fixed ? `${label} (made by a fix)` : label);
      continue;
    }
    const a = index.owner.get(tie.a);
    const b = index.owner.get(tie.b);
    const ends = TIE_ENDS[tie.type];
    if (!a || !b || !ends) continue;
    const misfit = [
      a.subkind !== undefined && !(ends.from as readonly string[]).includes(a.subkind) ? `${a.key} is a ${a.subkind}` : null,
      b.subkind !== undefined && !(ends.to as readonly string[]).includes(b.subkind) ? `${b.key} is a ${b.subkind}` : null,
    ].filter((reason): reason is string => reason !== null);
    if (misfit.length > 0) offEnds.push(`${label}: ${misfit.join(', ')}`);
  }
  const total = index.guide.ties.length;
  return [
    {
      id: 'ties.off-nonfiction-list',
      label: `Ties of a type outside ${STORY_GUIDE_NONFICTION_TIE_TYPES.join(', ')}`,
      value: offList.length,
      of: total,
      items: offList,
    },
    {
      id: 'ties.ends-off-nonfiction-list',
      label: "Literal ties whose ends' subkinds the type does not take",
      value: offEnds.length,
      of: total,
      items: offEnds,
    },
  ];
}

/** Definition anchors that do not resolve, or whose block does not hold a name of the entry. */
export function definitionMeasures(index: GuideIndex, book: EvalBook): Measure[] {
  const ungrounded: string[] = [];
  let anchors = 0;
  let defined = 0;
  for (const entity of index.guide.entities) {
    const own = entity.defined ?? [];
    if (own.length > 0) defined++;
    const pattern = namesPattern(index, entity);
    for (const anchor of own) {
      anchors++;
      const shown = `${entity.key} at s${anchor.s}${isQuote(anchor) ? ` "${clip(anchor.q, 50)}"` : ' end'}`;
      if (!isQuote(anchor)) ungrounded.push(`${shown}: not a quote`);
      else if (!resolves(book, anchor)) ungrounded.push(`${shown}: the quote is not there`);
      else {
        const [start, end] = blockAround(book, anchor.s, anchor.o);
        if (!pattern?.test(foldApostrophes(book.text(anchor.s).slice(start, end))))
          ungrounded.push(`${shown}: its paragraph does not name the entry`);
      }
    }
  }
  const terms = index.guide.entities.filter((entity) => isIdeaLike(entity.kind, entity.subkind));
  const bare = terms.filter((entity) => [entity, ...entity.joins].every((holder) => holder.lines.length === 0));
  return [
    { id: 'definitions.entries', label: 'Entries with a definition anchor', value: defined, of: index.guide.entities.length, items: [] },
    {
      id: 'definitions.ungrounded',
      label: 'Definition anchors that do not resolve or whose paragraph does not name the entry',
      value: ungrounded.length,
      of: anchors,
      items: ungrounded,
    },
    {
      id: 'terms.without-line',
      label: 'Terms and concepts with no line',
      value: bare.length,
      of: terms.length,
      items: bare.map((entity) => entity.key),
    },
  ];
}

interface SectionNotes {
  /** Raw ranges of note blocks. */
  notes: [number, number][];
  /** Citation markers and author-year parentheses, as raw offsets. */
  citations: TextSpan[];
}

function sectionNotes(book: EvalBook, s: number): SectionNotes {
  const text = book.text(s);
  const lines = storyLines(text, blockStarts(book, s), 0, text.length);
  const notes = noteBlocks(lines.map((line) => line.text)).map(({ from, to }): [number, number] => [
    lines[from].at,
    lines[to + 1]?.at ?? text.length,
  ]);
  const starts = [...new Set([0, ...blockStarts(book, s)])].sort((a, b) => a - b);
  const citations: TextSpan[] = [];
  starts.forEach((start, at) => {
    const end = starts[at + 1] ?? text.length;
    for (const span of citationSpans(text.slice(start, end))) citations.push({ ...span, start: span.start + start, end: span.end + start });
  });
  return { notes, citations };
}

/** Entries the book names only inside note blocks, citation markers or author-year parentheses. */
export function citedOnlyMeasure(index: GuideIndex, book: EvalBook): Measure {
  const cache = new Map<number, SectionNotes>();
  const notesOf = (s: number) => {
    let found = cache.get(s);
    if (!found) cache.set(s, (found = sectionNotes(book, s)));
    return found;
  };
  const items: string[] = [];
  for (const entity of index.guide.entities) {
    const pattern = namesPattern(index, entity, 'gu');
    if (!pattern) continue;
    const mentions = book.find(pattern.source, pattern.flags);
    if (mentions.length === 0) continue;
    const outside = mentions.some((mention) => {
      const { notes, citations } = notesOf(mention.s);
      const end = mention.o + mention.text.length;
      const inNote = notes.some(([from, to]) => from <= mention.o && end <= to);
      return !inNote && !citations.some((span) => span.start <= mention.o && end <= span.end);
    });
    if (outside) continue;
    items.push(`${entity.key} (${mentions.length} mention${mentions.length === 1 ? '' : 's'}, first at s${mentions[0].s})`);
  }
  return { id: 'cast.cited-only', label: 'Entries named only in notes or citations', value: items.length, of: index.guide.entities.length, items };
}

/** The quotes that show a link. Its `at` can be the one word it holds from, which shows nothing alone. */
const linkQuotes = (link: StoryGuideLink) => (link.quotes.length > 0 ? link.quotes : [link.at]);

function linkLabel(link: StoryGuideLink): string {
  const quote = linkQuotes(link).find(isQuote);
  return `${link.a} ${link.type} ${link.b}${quote ? ` (s${quote.s}: "${clip(quote.q, 60)}")` : ''}`;
}

/** Links by where both ends are named around their quotes, and links the guide cannot hold: a missing end, an unknown type, ends the type does not take. */
export function linkMeasures(index: GuideIndex, book: EvalBook): Measure[] {
  const links = index.guide.links ?? [];
  const abbreviations = abbreviationTest(index.guide.language);
  const support = { sentence: [] as string[], block: [] as string[], neither: [] as string[] };
  const dangling: string[] = [];
  const offVocabulary: string[] = [];
  const lost: string[] = [];
  const keys = new Map<string, number>();
  for (const link of links) {
    keys.set(link.key, (keys.get(link.key) ?? 0) + 1);
    const a = index.owner.get(link.a);
    const b = index.owner.get(link.b);
    const info = storyGuideLinkType(link.type);
    if (!info) offVocabulary.push(`${linkLabel(link)}: no link type "${link.type}"`);
    if (!a || !b) {
      dangling.push(`${link.key}: no entry "${a ? link.b : link.a}"`);
      continue;
    }
    if (a.key === b.key) dangling.push(`${link.key}: both ends are ${a.key}`);
    if (info) {
      const misfit = [
        a.subkind !== undefined && !(info.from as readonly string[]).includes(a.subkind) ? `${a.key} is a ${a.subkind}` : null,
        b.subkind !== undefined && !(info.to as readonly string[]).includes(b.subkind) ? `${b.key} is a ${b.subkind}` : null,
      ].filter((reason): reason is string => reason !== null);
      if (misfit.length > 0) offVocabulary.push(`${linkLabel(link)}: ${misfit.join(', ')}`);
    }
    const patterns = [namesPattern(index, a), namesPattern(index, b)];
    let best: keyof typeof support = 'neither';
    for (const quote of [link.at, ...link.quotes]) {
      if (!isQuote(quote) || !resolves(book, quote)) {
        lost.push(`${link.key} at s${quote.s}${isQuote(quote) ? ` "${clip(quote.q, 50)}"` : ' end'}`);
        continue;
      }
      if (quote === link.at && link.quotes.length > 0) continue;
      const text = foldApostrophes(book.text(quote.s));
      const [start, end] = blockAround(book, quote.s, quote.o);
      const [from, to] = sentenceAround(text, quote.o, quote.o + quote.q.length, start, end, abbreviations);
      const named = (lower: number, upper: number) => patterns.every((pattern) => pattern?.test(text.slice(lower, upper)) ?? false);
      if (named(from, to)) best = 'sentence';
      else if (best === 'neither' && named(start, end)) best = 'block';
    }
    support[best].push(linkLabel(link));
  }
  const repeated = [...keys].filter(([, count]) => count > 1).map(([key, count]) => `${key} x${count}`);
  const total = links.length;
  return [
    { id: 'links.count', label: 'Links', value: total, items: [] },
    { id: 'links.support.sentence', label: 'Links with both ends named in a quote’s sentence', value: support.sentence.length, of: total, items: [] },
    {
      id: 'links.support.paragraph',
      label: 'Links with both ends named only in a quote’s paragraph',
      value: support.block.length,
      of: total,
      items: support.block,
    },
    {
      id: 'links.support.neither',
      label: 'Links whose ends are not both named in any quote’s paragraph',
      value: support.neither.length,
      of: total,
      items: support.neither,
    },
    {
      id: 'links.dangling',
      label: 'Links with an end that is no entry, or both ends in one entry',
      value: dangling.length,
      of: total,
      items: dangling,
    },
    {
      id: 'links.off-vocabulary',
      label: 'Links of an unknown type or with ends the type does not take',
      value: offVocabulary.length,
      of: total,
      items: offVocabulary,
    },
    { id: 'links.anchors-lost', label: 'Link quotes that are not at their place in the book', value: lost.length, items: lost },
    { id: 'links.duplicate-keys', label: 'Link keys used more than once', value: repeated.length, items: repeated },
  ];
}

/**
 * The sections the guide lists that the non-fiction classifier reads as no chapter, with the role it gives each. It reads
 * whole sections, with the input's titles and blocks. A guide lists them all the same: its sections are its text key's.
 */
export function matterSections(index: GuideIndex, book: EvalBook): Map<number, string> {
  const listed = index.guide.sections.filter((section) => book.has(section.s));
  const text: BookText = {
    kind: 'epub',
    languages: [index.guide.language],
    sections: listed.map((section) => ({
      index: section.s,
      linear: true,
      titles: book.titles(section.s).length > 0 ? book.titles(section.s) : section.title ? [section.title] : [],
      text: book.text(section.s),
      blocks: blockStarts(book, section.s),
      hash: section.h,
      error: null,
    })),
  };
  const plan = nonFictionSections(
    text,
    listed.map((section) => ({
      s: section.s,
      title: section.title,
      chars: section.chars,
      h: section.h,
      start: 0,
      end: book.text(section.s).length,
      words: book.text(section.s).split(/\s+/u).filter(Boolean).length,
    })),
  );
  return new Map(plan.skipped.map((skipped) => [skipped.s, skipped.role]));
}

/** Summaries with no claim, with a claim their text does not hold, or on a section that reads as notes, a bibliography, an index, a glossary or acknowledgements. */
export function summaryMeasures(index: GuideIndex, book: EvalBook): Measure[] {
  const summaries = index.guide.summaries ?? [];
  const matter = matterSections(index, book);
  const noClaim: string[] = [];
  const apart: string[] = [];
  const onMatter: string[] = [];
  for (const summary of summaries) {
    const shown = `summary at s${summary.through.s} "${clip(summary.text, 60)}"`;
    const claim = summary.claim?.trim() ?? '';
    if (!claim) noClaim.push(shown);
    else if (!summary.text.includes(claim)) apart.push(`${shown}: claim "${clip(claim, 50)}"`);
    const role = matter.get(summary.through.s);
    if (role) onMatter.push(`${shown}: the section reads as ${role}`);
  }
  const total = summaries.length;
  return [
    { id: 'summaries.without-claim', label: 'Summaries with no claim', value: noClaim.length, of: total, items: noClaim },
    { id: 'summaries.claim-outside-text', label: 'Summaries whose text does not hold their claim', value: apart.length, of: total, items: apart },
    {
      id: 'summaries.on-matter',
      label: 'Summaries on a section that reads as notes, sources, an index or a glossary',
      value: onMatter.length,
      of: total,
      items: onMatter,
    },
  ];
}

/** Every entry's whole-word mentions in the book, found once per entry. A term is compared without case. */
export function entityMentions(index: GuideIndex, book: EvalBook): (entity: StoryGuideEntity) => BookMatch[] {
  const cache = new Map<string, BookMatch[]>();
  return (entity) => {
    let found = cache.get(entity.key);
    if (!found) {
      const pattern = namesPattern(index, entity, 'gu');
      found = pattern ? book.find(pattern.source, pattern.flags) : [];
      cache.set(entity.key, found);
    }
    return found;
  };
}

function isMatterHeading(title: string): boolean {
  return isMatterTitle(title) || matterRoleOfHeading(foldTitle(title)) !== null;
}

export interface BookHeading {
  s: number;
  /** Where the heading stands, as a whole-book position. */
  position: number;
  title: string;
  /** Whether it opens with a chapter word and a number. */
  chapter: boolean;
}

/**
 * The contents titles that name no matter, each where it stands in its section, in reading order. A
 * file's first title that its text does not hold ("1. Origins" over "ONE", "Origins") is taken to
 * stand at the file's start; a later one is left out.
 */
export function bookHeadings(index: GuideIndex, book: EvalBook): BookHeading[] {
  const words = evalWords(index.guide.language);
  const found: BookHeading[] = [];
  for (const s of book.order) {
    const starts = new Set(blockStarts(book, s));
    let from = 0;
    let unfound = false;
    for (const title of book.titles(s)) {
      const source = phraseSource(title);
      if (!source) continue;
      const stands = (flags: string) => {
        const matches = book.find(source, flags, s).filter((match) => match.o >= from);
        return matches.find((item) => starts.has(item.o)) ?? matches[0];
      };
      const match = stands('gu') ?? stands('giu');
      if (!match && (from > 0 || unfound)) continue;
      if (match) from = match.o + match.text.length;
      else unfound = true;
      const position = match?.position ?? book.start(s);
      if (!isMatterHeading(title)) found.push({ s, position, title, chapter: words?.chapterHeading.test(title) ?? false });
    }
  }
  return found;
}

/**
 * The book's chapters by its headings. Where a heading opens with a chapter word and a number, the
 * chapters start there and the text before is front matter; a book with no such heading has no
 * front matter that can be told, and every heading opens a chapter.
 */
function chapterPlan(headings: readonly BookHeading[]): { front: BookHeading | null; heads: BookHeading[] } {
  const first = headings.findIndex((heading) => heading.chapter);
  return first < 0 ? { front: null, heads: [...headings] } : { front: headings[first], heads: headings.slice(first) };
}

export interface ReadingUnit {
  from: number;
  to: number;
}

/**
 * The stretches the guide was written in: each ends at a place some profile, mention count or summary
 * holds through. An entry's first line may hold from a place inside a stretch, so lines are read only
 * in a guide without mention counts, which is older than such lines.
 */
export function readingUnits(index: GuideIndex, book: EvalBook): ReadingUnit[] {
  const ends = new Set<number>();
  const holders = index.guide.entities.flatMap((entity) => [entity, ...entity.joins]);
  const counted = holders.some((holder) => (holder.seen?.length ?? 0) > 0);
  for (const holder of holders) {
    for (const item of [...(counted ? [] : holder.lines), ...(holder.profiles ?? []), ...(holder.seen ?? [])]) ends.add(book.position(item.through));
  }
  for (const summary of index.guide.summaries ?? []) ends.add(book.position(summary.through));
  const units: ReadingUnit[] = [];
  let from = 0;
  for (const to of [...ends].sort((a, b) => a - b)) {
    if (to > from) units.push({ from, to });
    from = Math.max(from, to);
  }
  return units;
}

/** Counts the characters of a whole-book range outside matter sections and note blocks. */
function proseCounter(index: GuideIndex, book: EvalBook): (from: number, to: number) => number {
  const matter = matterSections(index, book);
  const notes = new Map<number, [number, number][]>();
  return (from, to) => {
    let total = 0;
    for (const s of book.order) {
      if (matter.has(s)) continue;
      const start = book.start(s);
      const lower = Math.max(from, start) - start;
      const upper = Math.min(to, book.end(s)) - start;
      if (upper <= lower) continue;
      if (!notes.has(s)) notes.set(s, sectionNotes(book, s).notes);
      total += upper - lower;
      for (const [a, b] of notes.get(s) ?? []) total -= Math.max(0, Math.min(upper, b) - Math.max(lower, a));
    }
    return total;
  };
}

/** A whole-book position as "s3@120", or "s3 end" for the end of a section. */
function place(book: EvalBook, position: number): string {
  for (const s of book.order) {
    if (position === book.end(s) && book.start(s) < position) return `s${s} end`;
    if (book.start(s) <= position && position < book.end(s)) return `s${s}@${position - book.start(s)}`;
  }
  return 'the end';
}

/** A stretch needs this much text of two chapters before its summary is said to run across them. */
const ACROSS_MIN_CHARS = 1500;

/**
 * Summaries by the stretches the guide was written in, not by section: stretches of the author's
 * text with no summary, the text they hold, chapter headings no summary belongs to, and summaries
 * whose stretch runs across a heading. A summary belongs to the chapter most of its stretch is in.
 */
export function summaryCoverageMeasures(index: GuideIndex, book: EvalBook): Measure[] {
  const units = readingUnits(index, book);
  const prose = proseCounter(index, book);
  const { front, heads } = chapterPlan(bookHeadings(index, book));
  const start = front?.position ?? 0;
  const summaries = index.guide.summaries ?? [];
  const summarised = new Set(summaries.map((summary) => book.position(summary.through)));
  const own = units.map((unit) => ({ ...unit, chars: prose(Math.max(unit.from, start), unit.to) })).filter((unit) => unit.chars > 0);
  const bare = own.filter((unit) => !summarised.has(unit.to));
  const chars = (list: readonly { chars: number }[]) => list.reduce((sum, unit) => sum + unit.chars, 0);

  const spans = heads.map((head, at) => ({ head, from: head.position, to: heads[at + 1]?.position ?? book.length }));
  const held = new Set<number>();
  const across: string[] = [];
  for (const summary of summaries) {
    const unit = units.find((item) => item.to === book.position(summary.through));
    if (!unit) continue;
    const shares = spans.map((span) => prose(Math.max(unit.from, span.from), Math.min(unit.to, span.to)));
    const most = Math.max(0, ...shares);
    if (most > 0) held.add(shares.indexOf(most));
    const wide = spans.filter((_, at) => shares[at] >= ACROSS_MIN_CHARS);
    if (wide.length > 1) {
      across.push(
        `summary at ${place(book, unit.to)}: its stretch from ${place(book, unit.from)} holds ${wide
          .map((span) => `${shares[spans.indexOf(span)]} characters of "${clip(span.head.title, 40)}"`)
          .join(' and ')}`,
      );
    }
  }
  const without = spans.filter((_, at) => !held.has(at));
  return [
    {
      id: 'summaries.units-without',
      label: 'Stretches of the author’s text with no summary',
      value: bare.length,
      of: own.length,
      items: bare.map((unit) => `${place(book, unit.from)} to ${place(book, unit.to)}: ${unit.chars} characters`),
    },
    {
      id: 'summaries.text-without',
      label: 'Characters of the author’s text in a stretch with no summary',
      value: chars(bare),
      of: chars(own),
      items: [],
    },
    {
      id: 'summaries.chapters-without',
      label: 'Chapter headings with no summary of mostly their own text',
      value: without.length,
      of: spans.length,
      items: without.map((span) => `s${span.head.s} "${clip(span.head.title)}"`),
    },
    {
      id: 'summaries.across-chapters',
      label: 'Summaries whose stretch runs across a chapter heading',
      value: across.length,
      of: summaries.length,
      items: across,
    },
  ];
}

/** Chapters the guide lists under a title that names matter: the notes or contents that open the section, not the chapter in it. */
export function sectionTitleMeasure(index: GuideIndex, book: EvalBook): Measure {
  const matter = matterSections(index, book);
  const listed = index.guide.sections.filter((section) => book.has(section.s) && !matter.has(section.s));
  const items = listed.flatMap((section) => {
    if (!section.title || !isMatterHeading(section.title)) return [];
    const own = book.titles(section.s).find((title) => !isMatterHeading(title));
    return [`s${section.s} "${clip(section.title)}"${own ? `: the section holds "${clip(own)}"` : ''}`];
  });
  return {
    id: 'sections.titled-as-matter',
    label: 'Chapters listed under a title that names notes, contents or other matter',
    value: items.length,
    of: listed.length,
    items,
  };
}

/**
 * How much of the cast the book only touches: entries named only before the first chapter heading
 * (a title page, a dedication, an introduction), and entries the whole book names once.
 */
export function castSalienceMeasures(index: GuideIndex, book: EvalBook, mentions = entityMentions(index, book)): Measure[] {
  const entities = index.guide.entities;
  const frontLabel = 'Entries named only before the first chapter heading';
  const words = evalWords(index.guide.language);
  const { front } = chapterPlan(bookHeadings(index, book));
  const early = front
    ? entities.filter((entity) => mentions(entity).length > 0 && mentions(entity).every((match) => match.position < front.position))
    : [];
  const once = entities.filter((entity) => mentions(entity).length === 1);
  const kinds = new Map<string, number>();
  for (const entity of once) kinds.set(entity.kind, (kinds.get(entity.kind) ?? 0) + 1);
  const ideas = entities.filter((entity) => isIdeaLike(entity.kind, entity.subkind));
  return [
    words
      ? {
          id: 'cast.front-matter-only',
          label: frontLabel,
          value: early.length,
          of: front ? entities.length : 0,
          items: front
            ? [`the text before "${clip(front.title, 50)}" is ${front.position} of ${book.length} characters`, ...early.map((entity) => entity.key)]
            : [],
        }
      : skipped('cast.front-matter-only', frontLabel, index.guide.language),
    {
      id: 'cast.single-mention',
      label: 'Entries the book names once',
      value: once.length,
      of: entities.length,
      items: [[...kinds].map(([kind, count]) => `${kind} ${count}`).join(', ')].filter(Boolean),
    },
    {
      id: 'cast.single-mention.idea',
      label: '  ideas among them',
      value: once.filter((entity) => ideas.includes(entity)).length,
      of: ideas.length,
      items: once.filter((entity) => ideas.includes(entity)).map((entity) => entity.key),
    },
  ];
}

/** A one-word name is read as a common noun when a determiner stands before at least this share of its mentions. */
const DETERMINED_SHARE = 0.5;

function wordBefore(book: EvalBook, match: BookMatch): string {
  const before = book.text(match.s).slice(Math.max(0, match.o - 40), match.o);
  return (new RegExp(`(${WORD_CHAR}+)\\s+$`, 'u').exec(before)?.[1] ?? '').toLowerCase();
}

/** Whether another name of the entry puts an honorific, a title or a first name before the word, which makes it a surname. A first name is a word the book never writes in lower case. */
function isSurnameOf(word: string, names: readonly string[], lexicon: StoryLexicon, book: EvalBook): boolean {
  return names.some((name) => {
    const all = nameKey(name).split(' ').filter(Boolean);
    if (all.length < 2 || all.at(-1) !== word) return false;
    if (lexicon.honorifics.has(all[0]) || lexicon.titles.has(all[0])) return true;
    const first = name.trim().split(/\s+/u)[0];
    return first !== first.toLowerCase() && book.first(first.toLowerCase()) === null;
  });
}

/**
 * Characters whose name reads as many people or as a sort of person: the book also writes it in
 * lower case, it is the plural of a word the book writes the same way after "a" or "the" (after
 * anything for a plural in "-men"), or a determiner stands before it. A surname is none of these for being a common word ("Brown") or for
 * ending like a plural ("Williams" beside "William", "Wells" beside "a well").
 */
export function collectiveCharacterMeasure(index: GuideIndex, book: EvalBook): Measure {
  const label = 'Characters named by a plural or a collective noun';
  const words = evalWords(index.guide.language);
  if (!words) return skipped('cast.collective-characters', label, index.guide.language);
  const lexicon = storyLexicon(index.guide.language);
  const characters = index.guide.entities.filter((entity) => entity.kind === 'character');
  const items: string[] = [];
  for (const entity of characters) {
    let reason: string | null = null;
    const names = index.names(entity);
    for (const name of names) {
      const parts = nameKey(name).split(' ').filter(Boolean);
      if (parts.length === 0 || lexicon.honorifics.has(parts[0]) || lexicon.titles.has(parts[0])) continue;
      const surname = parts.length === 1 && isSurnameOf(parts[0], names, lexicon, book);
      if (name === name.toLowerCase() && name !== name.toUpperCase()) reason = `"${name}" is written in lower case`;
      else if (!surname && book.first(name.toLowerCase()) !== null) reason = `the book also writes "${name.toLowerCase()}"`;
      else if (parts.length === 1 && !surname) {
        const written = name.trim();
        const one = words
          .singulars(parts[0])
          .filter(({ form }) => form.length > 2)
          .flatMap(({ form, marked }) => book.mentions([written.slice(0, 1) + form.slice(1)]).map((match) => ({ match, marked })))
          .find(({ match, marked }) => marked || words.singularDeterminers.has(wordBefore(book, match)));
        const found = book.mentions([name]);
        const determined = found.filter((match) => words.determiners.has(wordBefore(book, match))).length;
        if (one) reason = `"${name}" is a plural, the book has "${one.marked ? '' : `${wordBefore(book, one.match)} `}${one.match.text}"`;
        else if (found.length > 0 && determined >= DETERMINED_SHARE * found.length)
          reason = `a determiner stands before "${name}" at ${determined} of ${found.length} mentions`;
      }
      if (reason) break;
    }
    if (reason) items.push(`${entity.key}: ${reason}`);
  }
  return { id: 'cast.collective-characters', label, value: items.length, of: characters.length, items };
}

interface JoinedPerson {
  key: string;
  names: { text: string; s: number }[];
}

/** The same first name written two ways: one an initial or a shortening of the other ("J." and "John", "St." and "Saint"). */
function sameForename(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short[0] !== long[0]) return false;
  let at = 0;
  for (const char of long) if (char === short[at]) at++;
  return at === short.length;
}

function personClash(a: JoinedPerson, b: JoinedPerson, lexicon: StoryLexicon): string | null {
  const honorifics = (person: JoinedPerson) =>
    new Set(person.names.flatMap((name) => nameKey(name.text).split(' ')).filter((word) => lexicon.honorifics.has(word)));
  const [mine, theirs] = [honorifics(a), honorifics(b)];
  if (mine.size > 0 && theirs.size > 0 && ![...mine].some((word) => theirs.has(word)))
    return `honorifics ${[...mine].join(', ')} and ${[...theirs].join(', ')}`;
  for (const first of a.names) {
    for (const second of b.names) {
      const [x, y] = [ownWords(first.text, lexicon), ownWords(second.text, lexicon)];
      if (x.length < 2 || y.length < 2 || x.at(-1) !== y.at(-1) || sameForename(x[0], y[0])) continue;
      if (x.includes(y[0]) || y.includes(x[0])) continue;
      return `first names in "${first.text}" and "${second.text}"`;
    }
  }
  return null;
}

/** A lone surname joined to a full name, where no section names both. */
function loneSurnameApart(a: JoinedPerson, b: JoinedPerson, lexicon: StoryLexicon): string | null {
  for (const [lone, full] of [
    [a, b],
    [b, a],
  ]) {
    const own = lone.names.map((name) => ownWords(name.text, lexicon));
    if (own.length === 0 || own.some((words) => words.length !== 1)) continue;
    const surname = own[0][0];
    const carriers = full.names.filter((name) => {
      const words = ownWords(name.text, lexicon);
      return words.length >= 2 && words.at(-1) === surname;
    });
    if (carriers.length === 0 || full.names.some((name) => ownWords(name.text, lexicon).join(' ') === surname)) continue;
    const sections = new Set(carriers.map((name) => name.s));
    if (lone.names.some((name) => sections.has(name.s))) continue;
    return `"${lone.names[0].text}" (s${lone.names[0].s}) and "${carriers[0].text}" (s${carriers[0].s})`;
  }
  return null;
}

/**
 * Joined people to doubt by their names alone: two honorifics or two first names in one entry
 * ("Mr." and "Mrs.", "Samuel" and "Jeremy"), and a lone surname joined to a full name that no
 * section names beside it.
 */
export function personJoinMeasures(index: GuideIndex): Measure[] {
  const lexicon = storyLexicon(index.guide.language);
  const clashes: string[] = [];
  const apart: string[] = [];
  let joins = 0;
  for (const entity of index.guide.entities) {
    if (entity.kind !== 'character' || entity.joins.length === 0) continue;
    joins += entity.joins.length;
    const people: JoinedPerson[] = [entity, ...entity.joins].map((holder) => ({
      key: holder.key,
      names: holder.names.map((name) => ({ text: name.text, s: name.at.s })),
    }));
    for (let i = 0; i < people.length; i++) {
      for (let j = i + 1; j < people.length; j++) {
        const clash = personClash(people[i], people[j], lexicon);
        if (clash) clashes.push(`${people[i].key} and ${people[j].key}: ${clash}`);
        const lone = loneSurnameApart(people[i], people[j], lexicon);
        if (lone) apart.push(`${people[i].key} and ${people[j].key}: ${lone}`);
      }
    }
  }
  return [
    {
      id: 'joins.honorific-or-forename-clash',
      label: 'Joined people whose honorifics or first names differ',
      value: clashes.length,
      of: joins,
      items: clashes,
    },
    {
      id: 'joins.lone-surname-apart',
      label: 'A lone surname joined to a full name that no section names beside it',
      value: apart.length,
      of: joins,
      items: apart,
    },
  ];
}

/** A definition says what its entry is in at least this many words beside the entry's names, or this many that are not small words. */
const DEFINITION_MIN_WORDS = 6;
const DEFINITION_MIN_CONTENT_WORDS = 3;
/** A name of this many words that holds a verb is a clause, not a term. */
const CLAUSE_MIN_WORDS = 3;

/**
 * Definition anchors that cannot define by their words alone: the quote is the entry's name or
 * within it, it holds too few words beside the name to be a predicate, or the name is itself a
 * clause the quote only repeats ("persecution is an ordeal").
 */
export function definitionQualityMeasure(index: GuideIndex, book: EvalBook): Measure {
  const verbs = evalWords(index.guide.language)?.finiteVerbs ?? new Set<string>();
  const small = nonFictionLexicon(index.guide.language).termStop;
  const items: string[] = [];
  let anchors = 0;
  for (const entity of index.guide.entities) {
    const names = index.names(entity).map((name) => nameKey(name));
    const named = namesPattern(index, entity);
    const pattern = named ? new RegExp(named.source, 'giu') : null;
    for (const anchor of entity.defined ?? []) {
      if (!isQuote(anchor) || !resolves(book, anchor)) continue;
      anchors++;
      const shown = `${entity.key} at s${anchor.s} "${clip(anchor.q, 50)}"`;
      const quote = foldApostrophes(anchor.q);
      const key = nameKey(quote.replace(/[^\p{L}\p{N}'\s-]/gu, ' '));
      const beside = (pattern ? quote.replace(pattern, ' ') : quote).split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
      const clause = names.find((name) => {
        const parts = name.split(' ');
        return parts.length >= CLAUSE_MIN_WORDS && parts.some((word) => verbs.has(word)) && ` ${key} `.includes(` ${name} `);
      });
      if (names.some((name) => ` ${name} `.includes(` ${key} `))) items.push(`${shown}: the quote is the entry’s name or within it`);
      else if (beside.length < DEFINITION_MIN_WORDS && beside.filter((word) => !small.has(word.toLowerCase())).length < DEFINITION_MIN_CONTENT_WORDS)
        items.push(`${shown}: no predicate, only "${beside.join(' ')}" beside the name`);
      else if (clause) items.push(`${shown}: the name "${clause}" is a clause of the quote, with its own verb`);
    }
  }
  return {
    id: 'definitions.not-defining',
    label: 'Definition quotes that are the entry’s name, hold no predicate beside it, or only repeat a name that is a clause',
    value: items.length,
    of: anchors,
    items,
  };
}

/** A negation this many words from a link's cue word is read as denying it. */
const NEGATION_REACH = 5;

/** Links whose quote's sentence has a negation next to the word that shows the link's type ("that department of duty is scarcely noticed"). */
export function negatedLinkMeasure(index: GuideIndex, book: EvalBook): Measure {
  const label = 'Links with a negation next to the word that shows their type';
  const links = index.guide.links ?? [];
  const words = evalWords(index.guide.language);
  if (!words) return skipped('links.negated-cue', label, index.guide.language);
  const cues = nonFictionLexicon(index.guide.language).linkCues;
  const abbreviations = abbreviationTest(index.guide.language);
  const items: string[] = [];
  for (const link of links) {
    const cue = cues[link.type as keyof typeof cues];
    if (!cue) continue;
    const shown = link.type === 'part_of' ? `${cue.source}|${words.composition}` : cue.source;
    let found: string | null = null;
    for (const quote of linkQuotes(link)) {
      if (found || !isQuote(quote) || !resolves(book, quote)) continue;
      const text = foldApostrophes(book.text(quote.s));
      const [start, end] = blockAround(book, quote.s, quote.o);
      const [from, to] = sentenceAround(text, quote.o, quote.o + quote.q.length, start, end, abbreviations);
      const tokens = [...text.slice(from, to).matchAll(new RegExp(`${WORD_CHAR}+(?:'${WORD_CHAR}+)?`, 'gu'))].map((match) => ({
        word: match[0],
        at: from + match.index,
      }));
      const inQuote = (token: { at: number }) => token.at >= quote.o && token.at < quote.o + quote.q.length;
      const cueAt = [...text.slice(from, to).matchAll(new RegExp(shown, 'giu'))]
        .map((match) => tokens.findIndex((token) => token.at + token.word.length > from + match.index))
        .filter((at) => at >= 0);
      const read = cueAt.some((at) => inQuote(tokens[at])) ? cueAt.filter((at) => inQuote(tokens[at])) : cueAt;
      for (const at of read) {
        const near = tokens.slice(Math.max(0, at - NEGATION_REACH), at + NEGATION_REACH + 1).find((token) => words.negation.test(token.word));
        if (near) found = `"${near.word}" by "${tokens[at].word}"`;
        if (found) break;
      }
    }
    if (found) items.push(`${linkLabel(link)}: ${found}`);
  }
  return { id: 'links.negated-cue', label, value: items.length, of: links.length, items };
}

function ownersByName(index: GuideIndex): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  for (const entity of index.guide.entities) {
    for (const name of index.names(entity)) {
      const key = nameKey(name);
      if (!owners.has(key)) owners.set(key, new Set());
      owners.get(key)?.add(entity.key);
    }
  }
  return owners;
}

/** Recall of a hand reference's entries, subkinds, definitions and links, and the cited-only names the guide lists all the same. */
export function nonFictionReferenceMeasures(index: GuideIndex, book: EvalBook, reference: NonFictionReference): Measure[] {
  const owners = ownersByName(index);
  const find = (name: string) => owners.get(nameKey(name)) ?? new Set<string>();
  const measures: Measure[] = [];

  if (reference.entities) {
    const missing: string[] = [];
    const other: string[] = [];
    let found = 0;
    for (const entry of reference.entities) {
      const keys = [...find(entry.name)];
      if (keys.length === 0) {
        missing.push(`missing "${entry.name}" (${entry.subkind})`);
        continue;
      }
      found++;
      const subkinds = keys.map((key) => index.owner.get(key)?.subkind ?? 'none');
      if (!subkinds.includes(entry.subkind)) other.push(`"${entry.name}": the reference says ${entry.subkind}, the guide ${subkinds.join(', ')}`);
    }
    measures.push(
      {
        id: 'reference.entries.found',
        label: 'Reference entries the guide names exactly',
        value: found,
        of: reference.entities.length,
        items: missing,
      },
      {
        id: 'reference.entries.subkind',
        label: 'Of those, entries with the reference’s subkind',
        value: found - other.length,
        of: found,
        items: other,
      },
    );
  }

  if (reference.definitions) {
    const missed: string[] = [];
    let found = 0;
    for (const definition of reference.definitions) {
      const at = book.find(phraseSource(definition.quote), 'iu')[0];
      const keys = [...find(definition.term)];
      const anchors = keys.flatMap((key) => index.owner.get(key)?.defined ?? []).filter(isQuote);
      const hit =
        at !== undefined &&
        anchors.some((anchor) => {
          const start = book.position(anchor);
          return anchor.s === at.s && start < at.position + at.text.length && at.position < start + anchor.q.length;
        });
      if (hit) found++;
      else {
        const why =
          at === undefined
            ? 'the quote is not in the book as read'
            : keys.length === 0
              ? 'no such entry'
              : anchors.length === 0
                ? 'the entry has no definition'
                : 'defined elsewhere';
        missed.push(`missing "${definition.term}": ${why}`);
      }
    }
    measures.push({
      id: 'reference.definitions.found',
      label: 'Reference definitions the guide anchors',
      value: found,
      of: reference.definitions.length,
      items: missed,
    });
  }

  if (reference.links) {
    const guide = (index.guide.links ?? []).map((link) => ({
      a: index.owner.get(link.a)?.key ?? link.a,
      type: link.type,
      b: index.owner.get(link.b)?.key ?? link.b,
    }));
    const missed: string[] = [];
    const paired: string[] = [];
    const matched = new Set<number>();
    let exact = 0;
    for (const link of reference.links) {
      const as = find(link.a);
      const bs = find(link.b);
      const symmetric = storyGuideLinkType(link.type)?.symmetric ?? false;
      const forward = (other: (typeof guide)[number]) => as.has(other.a) && bs.has(other.b);
      const backward = (other: (typeof guide)[number]) => as.has(other.b) && bs.has(other.a);
      const label = `${link.a} ${link.type} ${link.b}`;
      const same = guide.findIndex((other) => other.type === link.type && (forward(other) || (symmetric && backward(other))));
      if (same >= 0) {
        exact++;
        matched.add(same);
        continue;
      }
      const pair = guide.filter((other) => forward(other) || backward(other));
      if (pair.length > 0) paired.push(`${label}: the guide has ${pair.map((other) => `${other.a} ${other.type} ${other.b}`).join(', ')}`);
      else missed.push(`missing ${label}`);
    }
    measures.push(
      {
        id: 'reference.links.exact',
        label: 'Reference links the guide has, same type and direction',
        value: exact,
        of: reference.links.length,
        items: missed,
      },
      {
        id: 'reference.links.other-type-or-direction',
        label: 'Reference links the guide has with another type or direction',
        value: paired.length,
        of: reference.links.length,
        items: paired,
      },
      {
        id: 'reference.links.unmatched',
        label: 'Guide links the reference does not have',
        value: guide.length - matched.size,
        of: guide.length,
        items: guide.filter((_, at) => !matched.has(at)).map((link) => `${link.a} ${link.type} ${link.b}`),
      },
    );
  }

  if (reference.mustHave) {
    const missing: string[] = [];
    const bare: string[] = [];
    for (const entry of reference.mustHave) {
      const keys = [entry.name, ...(entry.also ?? [])].flatMap((name) => [...find(name)]);
      const holders = keys.flatMap((key) => {
        const owner = index.owner.get(key);
        return owner ? [owner, ...owner.joins] : [];
      });
      if (keys.length === 0) missing.push(`missing "${entry.name}"`);
      else if (holders.every((holder) => holder.lines.length === 0)) bare.push(`"${entry.name}" has no line: ${[...new Set(keys)].join(', ')}`);
    }
    const total = reference.mustHave.length;
    measures.push(
      { id: 'reference.must-have.found', label: 'Must-have entries the guide names', value: total - missing.length, of: total, items: missing },
      {
        id: 'reference.must-have.with-line',
        label: 'Must-have entries the guide names and gives a line',
        value: total - missing.length - bare.length,
        of: total,
        items: [...missing, ...bare],
      },
    );
  }

  if (reference.authorTies || (reference.ties && reference.ties.length === 0)) {
    const about = reference.authorTies ?? [];
    const matched = new Set<number>();
    const absent: string[] = [];
    for (const tie of about) {
      const as = find(tie.a);
      const bs = find(tie.b);
      const at = index.guide.ties.findIndex(
        (other) => other.type === tie.type && as.has(index.owner.get(other.a)?.key ?? other.a) && bs.has(index.owner.get(other.b)?.key ?? other.b),
      );
      if (at >= 0) matched.add(at);
      else
        absent.push(
          `${tie.a} ${tie.type} ${tie.b}: ${as.size === 0 ? `no entry "${tie.a}"` : bs.size === 0 ? `no entry "${tie.b}"` : 'no such tie'}`,
        );
    }
    if (reference.authorTies) {
      measures.push({
        id: 'reference.author-ties.found',
        label: 'Ties about the author from an introduction in another hand that the guide has',
        value: matched.size,
        of: about.length,
        items: absent,
      });
    }
    if (reference.ties && reference.ties.length === 0) {
      const other = index.guide.ties.filter((_, at) => !matched.has(at));
      measures.push({
        id: 'reference.ties.unexpected',
        label: 'Guide ties where the reference finds no literal tie in the author’s text',
        value: other.length,
        of: index.guide.ties.length,
        items: other.map((tie) => `${tie.a} ${tie.type} ${tie.b}`),
      });
    }
  }

  if (reference.citedOnly) {
    const listed = reference.citedOnly.flatMap((name) => {
      const keys = [...find(name)];
      return keys.length > 0 ? [`"${name}": ${keys.join(', ')}`] : [];
    });
    measures.push({
      id: 'reference.cited-only.listed',
      label: 'Names the reference has only in notes that the guide lists',
      value: listed.length,
      of: reference.citedOnly.length,
      items: listed,
    });
  }
  return measures;
}

/**
 * The lists of a parsed reference file that only these measures read: the must-have entries and the
 * ties about the author. Entries of another shape are left out; a file with neither gives nothing.
 */
export function nonFictionReferenceExtras(read: unknown): Pick<NonFictionReference, 'mustHave' | 'authorTies'> {
  if (read === null || typeof read !== 'object' || Array.isArray(read)) return {};
  const file = read as { mustHave?: unknown; authorTies?: unknown };
  const text = (value: unknown): value is string => typeof value === 'string';
  const extras: Pick<NonFictionReference, 'mustHave' | 'authorTies'> = {};
  if (Array.isArray(file.mustHave)) {
    extras.mustHave = file.mustHave.flatMap((item: { name?: unknown; also?: unknown } | null) =>
      text(item?.name) ? [{ name: item.name, ...(Array.isArray(item.also) ? { also: item.also.filter(text) } : {}) }] : [],
    );
  }
  if (Array.isArray(file.authorTies)) {
    extras.authorTies = file.authorTies.filter((item: Partial<ReferenceTie> | null): item is ReferenceTie =>
      [item?.a, item?.type, item?.b].every(text),
    );
  }
  return extras;
}

/** Every measure only a non-fiction guide has. `book` is the one the index was built over. */
export function nonFictionMeasures(index: GuideIndex, book: EvalBook, reference?: NonFictionReference): Measure[] {
  return [
    ...subkindMeasures(index),
    citedOnlyMeasure(index, book),
    ...castSalienceMeasures(index, book),
    collectiveCharacterMeasure(index, book),
    ...personJoinMeasures(index),
    ...literalTieMeasures(index),
    ...definitionMeasures(index, book),
    definitionQualityMeasure(index, book),
    ...linkMeasures(index, book),
    negatedLinkMeasure(index, book),
    ...summaryMeasures(index, book),
    ...summaryCoverageMeasures(index, book),
    sectionTitleMeasure(index, book),
    ...(reference ? nonFictionReferenceMeasures(index, book, reference) : []),
  ];
}
