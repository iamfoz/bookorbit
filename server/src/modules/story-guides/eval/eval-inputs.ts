import { readFileSync } from 'fs';
import { gunzipSync } from 'zlib';

import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import { extractBookText } from '../text/foliate-book-text';
import type { EvalSection, ReferenceTie } from './guide-eval';
import { nonFictionReferenceExtras, type NonFictionReference } from './nonfiction-eval';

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
    return sections.map((section) => ({
      index: section.index,
      text: section.text ?? '',
      ...(Array.isArray(section.blocks) ? { blocks: section.blocks } : {}),
      ...(Array.isArray(section.titles) ? { titles: section.titles } : {}),
    }));
  }
  const book = await extractBookText(path);
  return book.sections.map((section) => ({ index: section.index, text: section.text, blocks: section.blocks, titles: section.titles }));
}

function isTie(tie: unknown): tie is ReferenceTie {
  const read = tie as Partial<ReferenceTie> | null;
  return typeof read?.a === 'string' && typeof read?.b === 'string' && typeof read?.type === 'string';
}

function listOf<T>(value: unknown, keep: (item: unknown) => item is T): T[] | undefined {
  return Array.isArray(value) ? value.filter(keep) : undefined;
}

/**
 * A hand reference's ties, each with `a`, `type`, `b` and, where given, the `quote` that states it:
 * the file is a list of them, or an object holding the list under `ties`.
 */
export function readReference(path: string): ReferenceTie[] {
  const read = readJson(path);
  const ties = Array.isArray(read) ? read : (read as { ties?: unknown } | null)?.ties;
  if (!Array.isArray(ties)) throw new TypeError(`${path} is not a list of ties`);
  return ties.filter(isTie);
}

/** A non-fiction hand reference with every list it holds; undefined for a file that is only a list of ties. Entries of another shape are left out. */
export function readNonFictionReference(path: string): NonFictionReference | undefined {
  const read = readJson(path) as Record<string, unknown> | null;
  if (read === null || typeof read !== 'object' || Array.isArray(read)) return undefined;
  const text = (value: unknown): value is string => typeof value === 'string';
  const entity = (value: unknown): value is { name: string; subkind: string } => {
    const item = value as { name?: unknown; subkind?: unknown } | null;
    return text(item?.name) && text(item?.subkind);
  };
  const definition = (value: unknown): value is { term: string; quote: string } => {
    const item = value as { term?: unknown; quote?: unknown } | null;
    return text(item?.term) && text(item?.quote);
  };
  const reference: NonFictionReference = {
    entities: listOf(read.entities, entity),
    definitions: listOf(read.definitions, definition),
    ties: listOf(read.ties, isTie),
    links: listOf(read.links, isTie),
    citedOnly: listOf(read.citedOnly, text),
    ...nonFictionReferenceExtras(read),
  };
  for (const key of Object.keys(reference) as (keyof NonFictionReference)[]) if (reference[key] === undefined) delete reference[key];
  return reference;
}

/**
 * Both readings of one reference file for the score card. A non-fiction reference need not hold
 * ties, so a file that is no list is never refused for having none.
 */
export function readReferences(path: string): { reference?: ReferenceTie[]; nonFiction?: NonFictionReference } {
  const nonFiction = readNonFictionReference(path);
  if (nonFiction) return { nonFiction, ...(nonFiction.ties ? { reference: nonFiction.ties } : {}) };
  return { reference: readReference(path) };
}
