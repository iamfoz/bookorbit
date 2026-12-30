import type { StoryGuideAnchor } from "./story-guide-payload";
import type { StoryGuideEntityKind } from "./story-guide-ties";

/**
 * The non-fiction variant of a story guide. Such a guide is a valid format 1 payload with the six
 * entry kinds and tie types every client knows; what is finer rides in optional fields that a client
 * may ignore. A guide, job or subject without a variant is fiction.
 */
export const STORY_GUIDE_VARIANTS = ["fiction", "nonfiction"] as const;
export type StoryGuideVariant = (typeof STORY_GUIDE_VARIANTS)[number];

/** A non-fiction guide's pipeline name starts with this. */
export const STORY_GUIDE_NONFICTION_PIPELINE_PREFIX = "nf.";

export function storyGuideVariantOfPipeline(pipeline: string): StoryGuideVariant {
  return pipeline.startsWith(STORY_GUIDE_NONFICTION_PIPELINE_PREFIX) ? "nonfiction" : "fiction";
}

/** What a non-fiction entry is, finer than its kind. */
export const STORY_GUIDE_SUBKINDS = [
  "person",
  "organisation",
  "school",
  "concept",
  "term",
  "work",
  "law",
  "substance",
  "apparatus",
  "place",
  "event",
  "experiment",
] as const;
export type StoryGuideSubkind = (typeof STORY_GUIDE_SUBKINDS)[number];

/** The kind an entry of each subkind is filed under. */
export const STORY_GUIDE_SUBKIND_KINDS: Record<StoryGuideSubkind, StoryGuideEntityKind> = {
  person: "character",
  organisation: "group",
  school: "group",
  concept: "idea",
  term: "idea",
  work: "object",
  law: "object",
  substance: "object",
  apparatus: "object",
  place: "place",
  event: "event",
  experiment: "event",
};

/** The tie types a non-fiction build may emit, each only where it is literally true. */
export const STORY_GUIDE_NONFICTION_TIE_TYPES = [
  "member_of",
  "works_for",
  "studies_at",
  "teaches",
  "lives_at",
  "parent_of",
  "spouse_of",
  "sibling_of",
  "betrothed_to",
] as const;
export type StoryGuideNonFictionTieType = (typeof STORY_GUIDE_NONFICTION_TIE_TYPES)[number];

export interface StoryGuideLinkTypeInfo {
  type: string;
  /** "a <type> b" says the same as "b <type> a"; such a link's key orders a and b. */
  symmetric: boolean;
  /** Subkinds a may have. */
  from: readonly StoryGuideSubkind[];
  /** Subkinds b may have. */
  to: readonly StoryGuideSubkind[];
  /** English fallback, read as "a <label> b". */
  label: string;
}

const THINKERS = ["person", "school", "work"] as const;
const POSITIONS = ["person", "school", "concept", "work"] as const;
const NOTIONS = ["concept", "term", "substance", "apparatus"] as const;
const WHOLES = ["concept", "term", "substance", "apparatus", "organisation"] as const;
const OPPOSABLES = ["concept", "term", "substance", "apparatus", "school"] as const;

/** How a non-fiction guide's entries relate in the book's argument. Never a tie type. */
export const STORY_GUIDE_LINK_TYPES = [
  { type: "argues_against", symmetric: false, from: THINKERS, to: POSITIONS, label: "argues against" },
  { type: "builds_on", symmetric: false, from: THINKERS, to: POSITIONS, label: "builds on" },
  { type: "influenced", symmetric: false, from: THINKERS, to: ["person", "school"], label: "influenced" },
  { type: "wrote", symmetric: false, from: ["person"], to: ["work", "law"], label: "wrote" },
  { type: "founded", symmetric: false, from: ["person"], to: ["organisation", "school"], label: "founded" },
  { type: "defines", symmetric: false, from: ["person", "work"], to: NOTIONS, label: "defines" },
  { type: "example_of", symmetric: false, from: STORY_GUIDE_SUBKINDS, to: NOTIONS, label: "is an example of" },
  { type: "part_of", symmetric: false, from: WHOLES, to: WHOLES, label: "is part of" },
  { type: "contrasts_with", symmetric: true, from: OPPOSABLES, to: OPPOSABLES, label: "contrasts with" },
] as const satisfies readonly StoryGuideLinkTypeInfo[];

export type StoryGuideLinkType = (typeof STORY_GUIDE_LINK_TYPES)[number]["type"];

const LINK_TYPES_BY_NAME: ReadonlyMap<string, StoryGuideLinkTypeInfo> = new Map(STORY_GUIDE_LINK_TYPES.map((info) => [info.type, info]));

/** The vocabulary entry for a link type, or undefined for one this version does not know. */
export function storyGuideLinkType(type: string): StoryGuideLinkTypeInfo | undefined {
  return LINK_TYPES_BY_NAME.get(type);
}

/** A tie's shape without `fixed`. A link whose end is not a key of the guide is ignored. */
export interface StoryGuideLink {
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
  count: number;
}
