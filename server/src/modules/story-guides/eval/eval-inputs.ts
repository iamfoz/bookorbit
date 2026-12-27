import { readFileSync } from 'fs';
import { gunzipSync } from 'zlib';

import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import { extractBookText } from '../text/foliate-book-text';
import type { EvalSection, ReferenceTie } from './guide-eval';

/** A JSON file, gzipped or not. */
export function readJson(path: string): unknown {
  const bytes = readFileSync(path);
  return JSON.parse((path.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
}

/** A stored guide: the payload itself, or an object holding it under `payload`, `guide` or `content`. */
export function readGuide(path: string): StoryGuidePayloadV1 {
  const read = readJson(path) as Record<string, unknown>;
  const found = [read, read.payload, read.guide, read.content].find(
    (value) => value !== null && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).entities),
  );
  if (!found) throw new TypeError(`${path} holds no story guide: no "entities" list`);
  const guide = found as StoryGuidePayloadV1;
  return { ...guide, ties: guide.ties ?? [], sections: guide.sections ?? [] };
}

/**
 * The book's sections as the reader indexes them: from a JSON file with `sections` of `index` and
 * `text` (the shape of `test-fixtures/expected/*.json.gz`), or read from the book file itself.
 */
export async function readSections(path: string): Promise<EvalSection[]> {
  if (/\.json(?:\.gz)?$/u.test(path)) {
    const read = readJson(path) as { sections?: EvalSection[] } | EvalSection[];
    const sections = Array.isArray(read) ? read : read.sections;
    if (!sections) throw new TypeError(`${path} holds no "sections" list`);
    return sections.map((section) => ({ index: section.index, text: section.text ?? '' }));
  }
  const book = await extractBookText(path);
  return book.sections.map((section) => ({ index: section.index, text: section.text }));
}

/** A hand reference: a list of ties with `a`, `type`, `b` and, where given, the `quote` that states each. */
export function readReference(path: string): ReferenceTie[] {
  const read = readJson(path);
  if (!Array.isArray(read)) throw new TypeError(`${path} is not a list of ties`);
  return read.filter((tie): tie is ReferenceTie => typeof tie?.a === 'string' && typeof tie?.b === 'string' && typeof tie?.type === 'string');
}
