import type { StoryGuideEntityKind, StoryGuideLinkType, StoryGuideSubkind } from '@bookorbit/types';

import type {
  PassageSpan,
  StoryDroppedTie,
  StoryMergeResult,
  StoryNameEntry,
  StoryNamesResult,
  StorySummaryResult,
  StoryTiesResult,
} from '../story-guide.types';

/**
 * What passages file one and the same thing under, now as this and now as that. They are held to the
 * same checks, and entries of one wording join across them.
 */
export const IDEA_LIKE_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['concept', 'term', 'substance', 'apparatus']);

/** Whether an entry is held to the rules for ideas: by its subkind, or by its kind where it has none. */
export function isIdeaLike(kind: StoryGuideEntityKind | undefined, subkind: string | undefined): boolean {
  return subkind ? (IDEA_LIKE_SUBKINDS as ReadonlySet<string>).has(subkind) : kind === 'idea';
}

/** One entry of a passage's cast in a non-fiction guide. Its `kind` is the kind its subkind is filed under. */
export interface NonFictionNameEntry extends StoryNameEntry {
  subkind: StoryGuideSubkind;
  /** The words with which the passage defines it, checked against the passage. */
  definition?: PassageSpan;
}

export type NonFictionNameDropReason = 'cited-only' | 'not-in-passage' | 'not-a-term';

/** `names`: one per passage. The narrator is always null. */
export interface NonFictionNamesResult extends StoryNamesResult {
  entries: NonFictionNameEntry[];
  dropped: { name: string; reason: NonFictionNameDropReason }[];
}

/** Two people of one first name that the merge kept apart. */
export interface NonFictionApartPair {
  a: number;
  b: number;
  /** One passage lists both, they are different relatives of one person, each has another full name, or nothing shows them to be one. */
  reason: 'listed-together' | 'other-relative' | 'other-name' | 'no-evidence';
}

/** Someone called by a first name others of the cast have, kept as an entry of their own. */
export interface NonFictionSplit {
  name: string;
  passages: string[];
  from: string[];
}

/** `merge`: the story merge, with what each entity is and where the book defines it, in reading order. */
export interface NonFictionMergeResult extends StoryMergeResult {
  subkinds: Record<number, StoryGuideSubkind>;
  definitions: Record<number, PassageSpan[]>;
}

/** A link that passed the checks. `a` and `b` are entry names of the passage's own cast. */
export interface NonFictionLink {
  a: string;
  type: StoryGuideLinkType;
  b: string;
  aEntity: number;
  bEntity: number;
  quote: PassageSpan;
  /** Where both ends are named: in the quote's sentence, or only in its block. */
  evidence: 'quote' | 'paragraph';
}

/** What a dropped tie or link failed that the story reasons have no word for. */
export type NonFictionTieDropDetail = 'quote inside a note' | 'quote too long' | 'ends do not fit the type' | 'no cue words for the language';

export interface NonFictionDroppedTie extends StoryDroppedTie {
  detail?: NonFictionTieDropDetail;
}

/** `ties`: one per passage. `kept` holds only tie types every client knows; the rest of the vocabulary is in `links`. */
export interface NonFictionTiesResult extends StoryTiesResult {
  dropped: NonFictionDroppedTie[];
  links: NonFictionLink[];
  droppedLinks: NonFictionDroppedTie[];
}

/** `summaries`: the stored text is the claim and its support, joined. */
export interface NonFictionSummaryResult extends StorySummaryResult {
  claim: string | null;
}
