import {
  STORY_GUIDE_SUBKIND_KINDS,
  storyGuideLinkType,
  storyGuideTieType,
  type StoryGuideAnchor,
  type StoryGuideLink,
  type StoryGuideLinkType,
  type StoryGuideName,
  type StoryGuidePayloadV1,
} from '@bookorbit/types';

import { TIE_QUOTES, assembleStoryGuide, type AssembleDropped, type AssembleInput, type AssemblePlaced } from '../assemble-step';
import { citationSpans } from '../../text/citations';
import { countWords } from '../../text/section-parts';
import { StoryAnchors } from '../anchors';
import { nameKey, namePattern } from '../name-text';
import { passageOrder } from '../step-context';
import type { PassageSpan, StoryMergedEntity } from '../story-guide.types';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { chapterRangeTitle } from './nonfiction-chapter-titles';
import { addEarlyLines } from './nonfiction-early-lines';
import { nonFictionLexicon } from './nonfiction-lexicon';
import { beforeNoun, capitalisedInside } from './nonfiction-names-step';
import type { NonFictionTextResult } from './nonfiction-text-step';
import { isIdeaLike, type NonFictionMergeResult, type NonFictionSummaryResult, type NonFictionTiesResult } from './nonfiction.types';

/** An entry carries at most this many places where the book defines it. */
export const DEFINITION_ANCHORS = 3;

export interface NonFictionAssembleInput extends AssembleInput {
  /** The book's title, which names the book and not the idea it has in it. */
  title?: string;
  text: AssembleInput['text'] & Partial<Pick<NonFictionTextResult, 'noteRanges' | 'backMatter'>>;
  merge: AssembleInput['merge'] & Partial<Pick<NonFictionMergeResult, 'subkinds' | 'definitions'>>;
  ties: Iterable<AssembleInput['ties'] extends Iterable<infer Tie> ? Tie & Partial<Pick<NonFictionTiesResult, 'links'>> : never>;
  summaries: Iterable<AssembleInput['summaries'] extends Iterable<infer Summary> ? Summary & Partial<Pick<NonFictionSummaryResult, 'claim'>> : never>;
}

/** What the non-fiction additions left out because they could not be anchored or placed. */
export interface NonFictionAssembleDropped extends AssembleDropped {
  definitions: number;
  links: number;
}

function sameAnchor(a: StoryGuideAnchor, b: StoryGuideAnchor): boolean {
  return a.s === b.s && ('end' in a ? 'end' in b : !('end' in b) && a.o === b.o);
}

/** An entry's names in reading order, so the first listed is the first a reader meets. */
function inReadingOrder(names: readonly StoryGuideName[], sectionOrder: ReadonlyMap<number, number>): StoryGuideName[] {
  const place = (at: StoryGuideAnchor): [number, number] => [
    sectionOrder.get(at.s) ?? Number.MAX_SAFE_INTEGER,
    'end' in at ? Number.MAX_SAFE_INTEGER : at.o,
  ];
  return names
    .map((name, index) => ({ name, index, at: place(name.at) }))
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.index - b.index)
    .map((item) => item.name);
}

/**
 * Moves what holds from the end of a section up to the last words of the chapter in it, where the
 * section goes on with matter that is no part of the guide: a reader who stops at the notes has
 * read the chapter.
 */
function endBeforeBackMatter(payload: StoryGuidePayloadV1, input: NonFictionAssembleInput): void {
  const cut = new Set((input.text.backMatter ?? []).map((item) => item.s));
  const ends = new Map<number, StoryGuideAnchor>();
  for (const chapter of input.text.chapters.filter((item) => cut.has(item.s))) {
    const parts = [...chapter.parts, { part: chapter.parts.length + 1, start: chapter.end, end: chapter.end }];
    const text = { ...input.text, chapters: [{ ...chapter, parts }] };
    const end = new StoryAnchors(text, input.raw).through({ chapter: chapter.number, part: chapter.parts.length });
    if (end) ends.set(chapter.s, end);
  }
  if (ends.size === 0) return;
  const move = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    const item = value as { through?: StoryGuideAnchor };
    if (item.through && 'end' in item.through) item.through = ends.get(item.through.s) ?? item.through;
    Object.values(value).forEach(move);
  };
  move(payload);
}

type Span = { start: number; end: number };

/** A shorter name ("law", "M") meets other words of its letters too often to be looked for in passages that did not list it. */
export const MIN_MOVED_LETTERS = 4;

/**
 * Better places for the names of an idea, by name: its own name at its first use in the kept text
 * as a word of its own, where the names step found it only later, and a name that step found in a
 * heading or inside a longer name at its first use of its own in that passage, if it has one. A name
 * of one word that only a capital marks inside a sentence ("the State"), or that is a function word,
 * or that is very short, stays where the names step found it: elsewhere it can be another word.
 */
function firstUses(input: NonFictionAssembleInput): Map<number, Map<string, PassageSpan>> {
  const { text, merge, review } = input;
  const lexicon = nonFictionLexicon(input.language);
  const cast = nonFictionCastLexicon(input.language);
  const order = passageOrder(text);
  const before = (a: PassageSpan, b: PassageSpan) => (order.get(a.passage)! - order.get(b.passage)! || a.offset - b.offset) < 0;
  const headingWords = (line: string) => ` ${(nameKey(line).match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `;
  const book = headingWords(input.title ?? '');
  const titles = new Map(text.chapters.map((chapter) => [chapter.number, headingWords(chapter.title ?? '')]));
  const matches = (pattern: RegExp, body: string): Span[] =>
    [...body.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
  const closed = new Map<string, Span[]>();
  /** The parts of a passage where a word is no use of an idea: notes, citations, chapter headings and the book's title. */
  const shut = (passage: (typeof text.passages)[number]): Span[] => {
    let spans = closed.get(passage.id);
    if (!spans) {
      const heading = titles.get(passage.chapter) ?? '';
      const lines = matches(/[^\n]+/gu, passage.text).filter(({ start, end }) => {
        const line = headingWords(passage.text.slice(start, end));
        return line === book || heading.includes(line);
      });
      spans = [
        ...citationSpans(passage.text, { notAuthors: lexicon.story.calendar }),
        ...(text.noteRanges?.[passage.id] ?? []),
        ...lines,
        ...(/\S\s+\S/u.test(input.title ?? '') ? matches(namePattern(input.title!.trim()), passage.text) : []),
      ];
      closed.set(passage.id, spans);
    }
    return spans;
  };
  const names = [...new Set(merge.entities.flatMap((entity) => entity.names.map((name) => name.text)))];
  /** What gives the first use of a name in a passage outside of what is shut and of longer names, and whether a place is in either. */
  const usesOf = (name: string) => {
    const pattern = namePattern(name, null, 'giu');
    const longer = names.filter((other) => other.length > name.length && other.search(pattern) >= 0).map((other) => namePattern(other, null, 'giu'));
    const adjective = !/\s/u.test(name) && !!cast.adjectiveEnding?.test(name.toLowerCase());
    const taken = (passage: (typeof text.passages)[number], { start, end }: Span) =>
      [...shut(passage), ...longer.flatMap((other) => matches(other, passage.text))].some((span) => span.start <= start && end <= span.end);
    const first = (passage: (typeof text.passages)[number]) =>
      matches(pattern, passage.text).find((use) => !taken(passage, use) && !(adjective && beforeNoun(passage.text, [use.start, use.end], cast)));
    return { first, taken };
  };
  const spanOf = (passage: string, body: string, { start, end }: Span): PassageSpan => ({ passage, offset: start, text: body.slice(start, end) });

  const found = new Map<number, Map<string, PassageSpan>>();
  for (const { id, kind } of review.cast) {
    if (!isIdeaLike(kind, merge.subkinds?.[id])) continue;
    const entity = merge.entities[id];
    const places = new Map<string, PassageSpan>();
    for (const name of entity.names) {
      const passage = text.passages.find((item) => item.id === name.at.passage)!;
      const { first, taken } = usesOf(name.text);
      const place = { start: name.at.offset, end: name.at.offset + name.at.text.length };
      const use = taken(passage, place) ? first(passage) : undefined;
      if (use) places.set(name.key, spanOf(passage.id, passage.text, use));
    }
    const own = nameKey(entity.name);
    const { first, taken } = usesOf(entity.name);
    const stays =
      (own.match(/\p{L}/gu) ?? []).length < MIN_MOVED_LETTERS ||
      cast.functionWords.has(own) ||
      entity.names.some(({ key, at }) => {
        const passage = text.passages.find((item) => item.id === at.passage)!;
        const place = { start: at.offset, end: at.offset + at.text.length };
        return !/\s/u.test(own) && key === own && !taken(passage, place) && capitalisedInside(passage.text, [place.start, place.end], cast);
      });
    if (stays) {
      if (places.size > 0) found.set(id, places);
      continue;
    }
    const known = entity.names.map((name) => places.get(name.key) ?? name.at).reduce((best, at) => (before(at, best) ? at : best));
    for (const passage of text.passages) {
      if (order.get(passage.id)! > order.get(known.passage)!) break;
      const use = first(passage);
      if (!use) continue;
      const at = spanOf(passage.id, passage.text, use);
      if (before(at, known)) places.set(own, at);
      break;
    }
    if (places.size > 0) found.set(id, places);
  }
  return found;
}

/**
 * The merged entities as the payload names them. An idea is first named where the text first uses
 * its name, although the names step may have listed it only later: a model reads one passage at a
 * time and passes over a word that passage makes little of. Until its first line holds, such an
 * entry shows its name and nothing else. An idea also gives up another name that is the whole name
 * of another idea, which the review kept apart from it.
 */
function namedEntities(input: NonFictionAssembleInput): StoryMergedEntity[] {
  const uses = firstUses(input);
  const cast = input.review.cast.filter(({ id, kind }) => isIdeaLike(kind, input.merge.subkinds?.[id]));
  const ideas = new Map(cast.map(({ id }) => [nameKey(input.merge.entities[id].name), id]));
  const members = new Set(cast.flatMap((item) => item.members));
  return input.merge.entities.map((entity) => {
    if (!members.has(entity.id)) return entity;
    const own = nameKey(entity.name);
    const names = entity.names.filter((name) => name.key === own || (ideas.get(name.key) ?? entity.id) === entity.id);
    const places = uses.get(entity.id);
    return { ...entity, names: names.map((name) => ({ ...name, at: places?.get(name.key) ?? name.at })) };
  });
}

type AnchorOrder = (x: StoryGuideAnchor, y: StoryGuideAnchor) => number;

/** Compares two anchors by their place in the book. */
function anchorOrder(sectionOrder: ReadonlyMap<number, number>): AnchorOrder {
  const place = (anchor: StoryGuideAnchor) => [
    sectionOrder.get(anchor.s) ?? Number.MAX_SAFE_INTEGER,
    'end' in anchor ? Number.MAX_SAFE_INTEGER : anchor.o,
  ];
  return (x, y) => place(x)[0] - place(y)[0] || place(x)[1] - place(y)[1];
}

/**
 * Where a tie or link holds from: its first quote, or the first mention of an end that is named only
 * after that quote, as when a "he" stands for someone the book names later. Its quotes stay as they are.
 */
function heldFrom(
  quotes: readonly PassageSpan[],
  ends: readonly string[],
  placed: AssemblePlaced,
  namedAt: ReadonlyMap<string, StoryGuideAnchor>,
  order: AnchorOrder,
): StoryGuideAnchor | undefined {
  const anchored = quotes.find((quote) => placed.anchors.span(quote));
  if (!anchored) return undefined;
  const last = /\S+\s*$/u.exec(anchored.text);
  const end = last && placed.anchors.span({ ...anchored, offset: anchored.offset + last.index, text: last[0].trimEnd() });
  const start = placed.anchors.span(anchored)!;
  const later = ends.flatMap((key) => namedAt.get(key) ?? []).filter((at) => order(at, end ?? start) > 0);
  return later.reduce((latest, at) => (order(at, latest) > 0 ? at : latest), start);
}

/** The first mention of every entry and join, by key. A join comes no earlier than its entry, so its names never date the entry. */
function firstMentions(payload: StoryGuidePayloadV1, order: AnchorOrder): Map<string, StoryGuideAnchor> {
  const named = payload.entities.flatMap((entity) => [entity, ...entity.joins]).filter(({ names }) => names.length > 0);
  return new Map(named.map(({ key, names }) => [key, names.map((name) => name.at).reduce((best, at) => (order(at, best) < 0 ? at : best))]));
}

/**
 * The range of chapters a chapter's file holds, where its one title would name only one of them;
 * read from its passages, which hold nothing that was left out.
 */
function rangeTitle(text: NonFictionAssembleInput['text'], chapter: number): string | null {
  const lines = text.passages
    .filter((passage) => passage.chapter === chapter)
    .flatMap((passage) => {
      const notes = text.noteRanges?.[passage.id] ?? [];
      return [...passage.text.matchAll(/[^\n]+/gu)]
        .filter(({ index }) => !notes.some(({ start, end }) => start <= index && index < end))
        .map(([line]) => ({ text: line, words: countWords(line) }));
    });
  return chapterRangeTitle(lines);
}

/**
 * The story payload in the shape a client reads today, then what only a non-fiction guide has, in
 * optional fields: the variant, each entry's subkind where its kind agrees with it, where the book
 * defines it, the links between entries and each summary's claim. A member's definitions count for
 * its entity from its join on, so they never show a join early. Some plain fields differ from the
 * story assembly: a section a chapter was read from carries the chapter's title, which is the
 * heading its text prints and not the first contents entry of its file (often the notes of the
 * chapter before), or the range of its chapters where it holds several (see `rangeTitle`); a tie
 * whose end is named only after its quote holds from there (see `heldFrom`); and every entry lists its
 * names in reading order, an idea from its first use on (see `namedEntities`). Most entries also have
 * a line from the end of the passage that first says what they are (see `addEarlyLines`).
 */
export function assembleNonFictionGuide(input: NonFictionAssembleInput): {
  payload: StoryGuidePayloadV1;
  dropped: NonFictionAssembleDropped;
  placed: AssemblePlaced;
} {
  const summaries = [...input.summaries];
  const ties = [...input.ties];
  const merged = { ...input.merge, entities: namedEntities(input) };
  const { payload, dropped: storyDropped, placed } = assembleStoryGuide({ ...input, merge: merged, summaries, ties });
  const dropped: NonFictionAssembleDropped = { ...storyDropped, definitions: 0, links: 0 };
  const { merge, review } = input;
  const order = passageOrder(input.text);
  const at = (span: PassageSpan): [number, number] => [order.get(span.passage) ?? Number.MAX_SAFE_INTEGER, span.offset];
  const byPlace = (a: PassageSpan, b: PassageSpan) => at(a)[0] - at(b)[0] || at(a)[1] - at(b)[1];
  payload.variant = 'nonfiction';

  const chapterTitle = new Map<number, string>();
  for (const chapter of input.text.chapters) {
    const title = rangeTitle(input.text, chapter.number) ?? chapter.title;
    if (title && !chapterTitle.has(chapter.s)) chapterTitle.set(chapter.s, title);
  }
  payload.sections = payload.sections.map((section) => ({ ...section, title: chapterTitle.get(section.s) ?? section.title }));
  const sectionOrder = new Map(payload.sections.map((section, index) => [section.s, index]));
  for (const entity of payload.entities) {
    entity.names = inReadingOrder(entity.names, sectionOrder);
    for (const join of entity.joins) join.names = inReadingOrder(join.names, sectionOrder);
  }

  const joinOf = new Map(review.joins.map((join) => [join.member, join]));
  const castOfKey = new Map(review.cast.flatMap((cast) => (placed.keyOf(cast.id) ? [[placed.keyOf(cast.id)!, cast] as const] : [])));
  for (const entity of payload.entities) {
    const cast = castOfKey.get(entity.key);
    if (!cast) continue;
    const subkind = merge.subkinds?.[cast.id];
    if (subkind && STORY_GUIDE_SUBKIND_KINDS[subkind] === entity.kind) entity.subkind = subkind;
    const spans = cast.members
      .flatMap((id) => {
        const join = id === cast.id ? undefined : joinOf.get(id);
        if (id !== cast.id && (!join || placed.keyOf(id) === undefined)) return [];
        return (merge.definitions?.[id] ?? []).filter((span) => !join || byPlace(span, join.at) >= 0);
      })
      .sort(byPlace);
    const defined: StoryGuideAnchor[] = [];
    for (const span of spans) {
      if (defined.length === DEFINITION_ANCHORS) break;
      const anchor = placed.anchors.span(span);
      if (!anchor) dropped.definitions++;
      else if (!defined.some((known) => sameAnchor(known, anchor))) defined.push(anchor);
    }
    if (defined.length > 0) entity.defined = defined;
  }

  const byAnchor = anchorOrder(sectionOrder);
  const namedAt = firstMentions(payload, byAnchor);
  const kept = ties.flatMap((result) => result.kept).sort((x, y) => byPlace(x.quote, y.quote));
  for (const tie of payload.ties) {
    const quotes = kept.filter(({ type, aEntity, bEntity, quote }) => {
      const [a, b] = [placed.sideKey(aEntity, quote), placed.sideKey(bEntity, quote)];
      return type === tie.type && ((a === tie.a && b === tie.b) || (storyGuideTieType(type)?.symmetric && a === tie.b && b === tie.a));
    });
    tie.at =
      heldFrom(
        quotes.map((item) => item.quote),
        [tie.a, tie.b],
        placed,
        namedAt,
        byAnchor,
      ) ?? tie.at;
  }

  const grouped = new Map<string, { a: string; type: StoryGuideLinkType; b: string; quotes: PassageSpan[] }>();
  const found = ties.flatMap((result) => result.links ?? []).sort((x, y) => byPlace(x.quote, y.quote));
  for (const link of found) {
    const info = storyGuideLinkType(link.type);
    let a = placed.sideKey(link.aEntity, link.quote);
    let b = placed.sideKey(link.bEntity, link.quote);
    if (!info || !a || !b) {
      dropped.links++;
      continue;
    }
    if (a === b) continue;
    if (info.symmetric && a > b) [a, b] = [b, a];
    const key = `${a}|${link.type}|${b}`;
    const known = grouped.get(key);
    if (known) known.quotes.push(link.quote);
    else grouped.set(key, { a, type: link.type, b, quotes: [link.quote] });
  }
  const links: StoryGuideLink[] = [];
  for (const [key, link] of grouped) {
    const quotes: StoryGuideAnchor[] = [];
    for (const quote of link.quotes) {
      if (quotes.length === TIE_QUOTES) break;
      const anchor = placed.anchors.span(quote);
      if (anchor) quotes.push(anchor);
    }
    if (quotes.length === 0) {
      dropped.links += link.quotes.length;
      continue;
    }
    links.push({
      key,
      a: link.a,
      type: link.type,
      b: link.b,
      label: storyGuideLinkType(link.type)!.label,
      at: heldFrom(link.quotes, [link.a, link.b], placed, namedAt, byAnchor) ?? quotes[0],
      quotes,
      count: link.quotes.length,
    });
  }
  payload.links = links;

  for (const result of summaries) {
    if (!result.text || !result.claim) continue;
    const through = placed.anchors.through(result.through);
    const line = through && payload.summaries?.find((item) => item.text === result.text && sameAnchor(item.through, through));
    if (line) line.claim = result.claim;
  }
  addEarlyLines(payload, input, placed, byAnchor);
  endBeforeBackMatter(payload, input);
  return { payload, dropped, placed };
}
