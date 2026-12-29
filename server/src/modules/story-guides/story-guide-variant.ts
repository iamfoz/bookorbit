import { STORY_GUIDE_NONFICTION_PIPELINE_PREFIX, type AiJobKind, type StoryGuideVariant } from '@bookorbit/types';

import type { AiStep } from '../ai-jobs/ai-feature';
import { STORY_GUIDE_VARIANT_WORDS as WORDS } from './story-guide-variant-words';
import { STORY_TEXT_EXTRACTION_VERSION } from './text/extraction-version';

export interface StoryGuideVariantEvidence {
  genres: readonly string[];
  tags: readonly string[];
}

export interface StoryGuideVariantDetection {
  variant: StoryGuideVariant;
  /** What was read, as `fiction:`, `nonfiction:`, `bisac:`, `topic:` and `unsure:` entries, for logs and tests. */
  signals: string[];
}

export function foldVariantWord(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function phrase(words: readonly string[]): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...words].sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
}

const NON_FICTION = phrase(WORDS.nonFiction);
const FICTION = phrase(WORDS.fiction);
const UNSURE = phrase(WORDS.unsure);
const BISAC_CODE = /(?<![A-Za-z0-9])([A-Z]{3})\d{6}(?![A-Za-z0-9])/g;
const FICTION_ALONE: ReadonlySet<string> = new Set(WORDS.fictionAlone);
const HEADINGS: ReadonlySet<string> = new Set(WORDS.headings);
const TOPICS: ReadonlySet<string> = new Set([...WORDS.headings, ...WORDS.topics]);

interface Reading {
  fiction: string[];
  strong: string[];
  topic: string | null;
  unsure: string | null;
}

function read(value: string): Reading {
  const reading: Reading = { fiction: [], strong: [], topic: null, unsure: null };
  for (const [, family] of value.toUpperCase().matchAll(BISAC_CODE)) {
    if ((WORDS.bisac.fiction as readonly string[]).includes(family!)) reading.fiction.push(`bisac:${family}`);
    else if ((WORDS.bisac.nonFiction as readonly string[]).includes(family!)) reading.strong.push(`bisac:${family}`);
  }
  const folded = foldVariantWord(value);
  const rest = folded.replace(NON_FICTION, ' ');
  if (rest !== folded) reading.strong.push(`nonfiction:${folded}`);
  const story = rest.match(FICTION);
  if (story) reading.fiction.push(`fiction:${story[0]}`);
  else if (FICTION_ALONE.has(folded)) reading.fiction.push(`fiction:${folded}`);
  const [head, ...tail] = value.split('/').map(foldVariantWord);
  if (tail.some((part) => part.length > 0) && HEADINGS.has(head!)) reading.strong.push(`bisac:${head}`);
  if (TOPICS.has(folded)) reading.topic = folded;
  else reading.unsure = rest.match(UNSURE)?.[0] ?? null;
  return reading;
}

/**
 * What a book's genres and tags say it is. Non-fiction only when nothing says story and either one
 * genre or tag says non-fiction outright, by the word or by a BISAC subject, or two genres name
 * different topics and no genre or tag is of a sort stories often have. Anything less sure is
 * fiction, which is what every guide was before.
 */
export function detectStoryGuideVariant(evidence: StoryGuideVariantEvidence): StoryGuideVariantDetection {
  const fiction: string[] = [];
  const strong: string[] = [];
  const topics = new Set<string>();
  const unsure = new Set<string>();
  for (const genre of evidence.genres) {
    const reading = read(genre);
    fiction.push(...reading.fiction);
    strong.push(...reading.strong);
    if (reading.topic) topics.add(reading.topic);
    if (reading.unsure) unsure.add(reading.unsure);
  }
  for (const tag of evidence.tags) {
    const reading = read(tag);
    fiction.push(...reading.fiction);
    strong.push(...reading.strong);
    if (reading.unsure) unsure.add(reading.unsure);
  }
  const signals = [
    ...new Set([...fiction, ...strong, ...[...topics].map((topic) => `topic:${topic}`), ...[...unsure].map((word) => `unsure:${word}`)]),
  ];
  const nonFiction = fiction.length === 0 && (strong.length > 0 || (topics.size >= 2 && unsure.size === 0));
  return { variant: nonFiction ? 'nonfiction' : 'fiction', signals };
}

/**
 * The variant a request builds. An update never changes it; a build or rebuild takes what was asked
 * for, then what the guide already is, then a story. What the book's genres and tags say is only a
 * suggestion for the person who builds, so it is no input here.
 */
export function chooseStoryGuideVariant(input: {
  kind: AiJobKind;
  explicit?: StoryGuideVariant;
  existing: StoryGuideVariant | null;
}): StoryGuideVariant {
  if (input.kind === 'update') return input.existing ?? 'fiction';
  return input.explicit ?? input.existing ?? 'fiction';
}

/** The variant a job reference names. Anything but the non-fiction marker is fiction. */
export function variantOfRef(ref: { variant?: unknown } | null | undefined): StoryGuideVariant {
  return ref?.variant === 'nonfiction' ? 'nonfiction' : 'fiction';
}

/**
 * The non-fiction steps a non-fiction pipeline name says changed since another, with every step
 * after them that reads them. A name of another variant or other text rules changes them all.
 */
export function nonFictionChangedSteps(steps: readonly Pick<AiStep, 'id' | 'version' | 'dependsOn'>[], from: string, to: string): string[] {
  if (from === to) return [];
  const all = steps.map((step) => step.id);
  if (!from.startsWith(STORY_GUIDE_NONFICTION_PIPELINE_PREFIX)) return all;
  const before = new Set(from.slice(STORY_GUIDE_NONFICTION_PIPELINE_PREFIX.length).match(/[a-z]+\d+/g) ?? []);
  if (!before.has(`x${STORY_TEXT_EXTRACTION_VERSION}`)) return all;
  const changed = new Set<string>();
  for (const step of steps) {
    if (!before.has(`${step.id.slice(0, 2)}${step.version}`) || step.dependsOn.some((id) => changed.has(id))) changed.add(step.id);
  }
  return [...changed];
}
