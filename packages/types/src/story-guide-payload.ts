import type { StoryGuideLink, StoryGuideVariant } from "./story-guide-nonfiction";
import type { StoryGuideEntityKind } from "./story-guide-ties";

/**
 * A story guide as the content route serves it, format 1. Clients ignore fields they do not know,
 * show a kind they do not know under Terms, and a tie type they do not know by its `label`.
 */

/**
 * A place in the book: spine index `s`, the raw UTF-16 offset `o` as a hint, and the quote `q`, at
 * most 12 words exactly as in the book and inside one block. `end: true` is the end of spine item `s`.
 */
export type StoryGuideAnchor = { s: number; o: number; q: string } | { s: number; end: true };

export interface StoryGuideName {
  text: string;
  /** Where the name first appears. */
  at: StoryGuideAnchor;
}

export interface StoryGuideLine {
  /**
   * The line holds from here on: the end of a chapter, or of a part of a long chapter. In a non-fiction
   * guide an entry's first line may hold from a place inside one, the last words that were read for it.
   */
  through: StoryGuideAnchor;
  text: string;
  /** On a non-fiction summary: its main claim. */
  claim?: string;
}

/** How often one chapter, or part of a long chapter, names an entry. */
export interface StoryGuideSeen {
  /** The end of that chapter or part, as a line's `through`. */
  through: StoryGuideAnchor;
  n: number;
}

/** An entry merged into an entity from `at` on. Before `at` it is its own entry. */
export interface StoryGuideJoin {
  key: string;
  name: string;
  names: StoryGuideName[];
  lines: StoryGuideLine[];
  /** Absent from guides built before profiles. */
  profiles?: StoryGuideLine[];
  /** Its own mentions, as the entity's. Absent from guides built before mention counts. */
  seen?: StoryGuideSeen[];
  at: StoryGuideAnchor;
}

export interface StoryGuideEntity {
  /** The folded name, spaces to hyphens, with `-2`, `-3` for collisions in reading order. */
  key: string;
  name: string;
  kind: StoryGuideEntityKind;
  names: StoryGuideName[];
  joins: StoryGuideJoin[];
  /** Short identity lines, each holding from its chapter's end on; in non-fiction the first may hold from earlier (see `StoryGuideLine`). */
  lines: StoryGuideLine[];
  /**
   * A few sentences on who the character is and what they have done so far, each holding from its
   * chapter's end on. Absent from guides built before profiles.
   */
  profiles?: StoryGuideLine[];
  /**
   * How often the book names it under its own names, by chapter or part in reading order; a join
   * keeps its own. Absent from guides built before mention counts, and from an entry made by a fix.
   */
  seen?: StoryGuideSeen[];
  /** Non-fiction only: what it is, finer than `kind`. A client that does not know a subkind goes by `kind`. */
  subkind?: string;
  /** Non-fiction only: where the book defines it, in reading order, at most 3. */
  defined?: StoryGuideAnchor[];
  /** Shared fixes changed this entity. */
  fixed: boolean;
}

export interface StoryGuideTie {
  /** `a|type|b`, with `a` and `b` in key order for a symmetric type. */
  key: string;
  /** Entity or join keys. */
  a: string;
  type: string;
  b: string;
  /** English fallback, read as "a <label> b". */
  label: string;
  /** The first quote; in non-fiction, where an end is first named when that comes after the quote. */
  at: StoryGuideAnchor;
  /** The first few quotes, in reading order. */
  quotes: StoryGuideAnchor[];
  /** How many quotes state the tie. */
  count: number;
  fixed: boolean;
}

export interface StoryGuideSectionInfo {
  s: number;
  title: string | null;
  /** The section's raw text length and the first 8 hex characters of its flattened text's SHA-256. */
  chars: number;
  h: string;
}

export interface StoryGuidePayloadV1 {
  format: 1;
  textKey: string;
  pipeline: string;
  builtAt: string;
  language: string;
  /** Model names by slot. */
  models: Partial<Record<"fast" | "careful", string>>;
  coverage: number;
  fixesRevision: number;
  sections: StoryGuideSectionInfo[];
  entities: StoryGuideEntity[];
  ties: StoryGuideTie[];
  /**
   * What happens in each chapter, or part of a long chapter, in reading order: a few sentences on
   * that stretch alone, holding from its end on. Absent from guides built before summaries.
   */
  summaries?: StoryGuideLine[];
  /** Absent means fiction. */
  variant?: StoryGuideVariant;
  /** Non-fiction only: how entries relate in the book's argument. Never shown as ties. */
  links?: StoryGuideLink[];
}

/** An entry named no more often than this, in one chapter or part and in no tie, is a passing mention. */
export const STORY_GUIDE_MINOR_MENTIONS = 3;

type StoryGuideRead = (anchor: StoryGuideAnchor) => boolean;

function readSeen(entity: StoryGuideEntity, read: StoryGuideRead): StoryGuideSeen[] {
  const entries = [entity, ...entity.joins.filter((join) => read(join.at))];
  return entries.flatMap((entry) => entry.seen ?? []).filter((seen) => read(seen.through));
}

function seenEnd({ through }: StoryGuideSeen): [number, number] {
  return [through.s, "end" in through ? Infinity : through.o];
}

/**
 * How often the book has named an entity so far, its joined entries included, to order entries by.
 * `read` says whether the reader is past an anchor; without it the whole book counts.
 */
export function storyGuideMentions(entity: StoryGuideEntity, read: StoryGuideRead = () => true): number {
  return readSeen(entity, read).reduce((sum, seen) => sum + seen.n, 0);
}

/**
 * The keys of the entries a client may fold away as passing mentions, never drop. Only what the
 * reader is past counts, so nothing shows that an entry matters later, and an entry with no count
 * read yet is never minor: one first named in the chapter being read, or any entry of a guide
 * built before mention counts. Nor is one named in the last chapter or part read, which the book
 * has not yet gone on without. A join the reader has not reached is judged as its own entry.
 */
export function storyGuideMinorKeys(guide: Pick<StoryGuidePayloadV1, "entities" | "ties">, read: StoryGuideRead = () => true): Set<string> {
  const tied = new Set<string>();
  for (const tie of guide.ties) {
    if (read(tie.at)) tied.add(tie.a).add(tie.b);
  }
  let last = [-1, -1];
  for (const entry of guide.entities.flatMap((entity) => [entity, ...entity.joins])) {
    for (const seen of entry.seen ?? []) {
      const end = seenEnd(seen);
      if (read(seen.through) && (end[0] > last[0] || (end[0] === last[0] && end[1] > last[1]))) last = end;
    }
  }
  const passing = (keys: string[], seen: StoryGuideSeen[]): boolean => {
    const ends = new Set(seen.map((item) => seenEnd(item).join(":")));
    const mentions = seen.reduce((sum, item) => sum + item.n, 0);
    return ends.size === 1 && !ends.has(last.join(":")) && mentions <= STORY_GUIDE_MINOR_MENTIONS && !keys.some((key) => tied.has(key));
  };
  const minor = new Set<string>();
  for (const entity of guide.entities) {
    const joined = entity.joins.filter((join) => read(join.at));
    if (passing([entity.key, ...joined.map((join) => join.key)], readSeen(entity, read))) minor.add(entity.key);
    for (const join of entity.joins) {
      if (read(join.at)) continue;
      const own = (join.seen ?? []).filter((seen) => read(seen.through));
      if (passing([join.key], own)) minor.add(join.key);
    }
  }
  return minor;
}
