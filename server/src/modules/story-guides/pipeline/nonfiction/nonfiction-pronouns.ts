import type { StoryGuideSubkind } from '@bookorbit/types';

import { nameKey, namePattern, splitWords, straight } from '../name-text';
import { nameTokens } from '../ties-step';
import type { NonFictionLexicon, NonFictionPersonWords } from './nonfiction-lexicon';

/** A "he", "she", "his" or "her" of a sentence and the one entry it can stand for. */
export interface PronounStandsFor {
  /** Where it stands in the sentence. */
  start: number;
  end: number;
  possessive: boolean;
  /** The entity it stands for. */
  entity: number;
}

export interface PronounEntry {
  name: string;
  names: readonly string[];
  subkind: StoryGuideSubkind;
  entity: number | undefined;
}

type Span = [number, number];
type Sex = 'man' | 'woman';

interface Mention {
  start: number;
  end: number;
  /** Every person the words could name; more than one when several share them. */
  people: number[];
}

/** Someone without a name within this many words of a sentence's start is taken as its subject. */
const SUBJECT_WORDS = 4;

const STOP = /(?<=[.!?\u2026]["'\u201D\u2019)\]]*(?:\[[\p{L}\p{N}*\u2020]{1,4}\])*)\s+/gu;

/**
 * The sentences of a block, for reading a pronoun. Unlike the sentence a quote is read in, one ends
 * before a note mark too ("there.[1] He"), and none ends at a title, an initial or a short form
 * ("Mr. Hale", "d. 1505"): that would hide someone the pronoun could stand for.
 */
export function pronounSentences(block: string, lexicon: NonFictionLexicon): Span[] {
  const spans: Span[] = [];
  let from = 0;
  for (const match of block.matchAll(STOP)) {
    const before = block.slice(from, match.index);
    const word = (/(\S+)$/u.exec(before)?.[1] ?? '').replace(/^[("'\u2018\u201C[]+/u, '');
    const bare = /^([\p{L}.]+)\.$/u.exec(word)?.[1].toLowerCase();
    const next = block.slice(match.index + match[0].length);
    const short =
      bare !== undefined &&
      (bare.length === 1 || bare.includes('.') || lexicon.story.titles.has(bare) || lexicon.story.honorifics.has(bare) || /^\p{Ll}/u.test(next));
    if (short) continue;
    spans.push([from, match.index]);
    from = match.index + match[0].length;
  }
  if (from < block.length) spans.push([from, block.length]);
  return spans;
}

/** Whether a place lies inside quotation marks that open before it in its block. */
export function insideQuotation(block: string, at: number): boolean {
  let open = false;
  for (const match of block.slice(0, at + 1).matchAll(/["'\u2018\u2019\u201C\u201D]/gu)) {
    const before = block[match.index - 1] ?? ' ';
    const after = block[match.index + 1] ?? ' ';
    if (match[0] === '\u2018' || match[0] === '\u201C' || (/[\s([\u2014-]/u.test(before) && /\S/u.test(after))) open = true;
    else if (!/[\p{L}\p{N}]/u.test(after)) open = false;
  }
  return open;
}

/** Every person a stretch names, longest names first, then the words of a name that are left. */
function mentionsOf(stretch: string, entries: readonly PronounEntry[], persons: NonFictionPersonWords, lexicon: NonFictionLexicon) {
  const taken: Span[] = [];
  const free = (start: number, end: number) => !taken.some(([from, to]) => from < end && start < to);
  const mentions: Mention[] = [];
  const byName = new Map<string, { text: string; people: Set<number>; person: boolean }>();
  for (const entry of entries) {
    for (const name of entry.names) {
      const known = byName.get(nameKey(name)) ?? { text: straight(name), people: new Set<number>(), person: false };
      if (entry.subkind === 'person') {
        known.person = true;
        known.people.add(entry.entity ?? -1);
      }
      byName.set(nameKey(name), known);
    }
  }
  for (const { text, people, person } of [...byName.values()].sort((x, y) => y.text.length - x.text.length)) {
    for (const match of stretch.matchAll(namePattern(text, null, person ? 'gu' : 'giu'))) {
      const [start, end] = [match.index, match.index + match[0].length];
      if (!free(start, end)) continue;
      taken.push([start, end]);
      if (person) mentions.push({ start, end, people: [...people] });
    }
  }
  const people = entries.filter((entry) => entry.subkind === 'person');
  const tokens = people.map((entry) => ({ id: entry.entity ?? -1, words: nameTokens(entry.names, lexicon.story) }));
  const unknown: Span[] = [];
  for (const match of stretch.matchAll(/(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{M}]*/gu)) {
    const [start, end] = [match.index, match.index + match[0].length];
    if (!free(start, end)) continue;
    const word = match[0].toLowerCase();
    const found = [...new Set(tokens.filter((item) => item.words.has(word)).map((item) => item.id))];
    if (found.length === 0) unknown.push([start, end]);
    else if (!(persons.attribute.before.test(stretch.slice(0, start)) && persons.attribute.after.test(stretch.slice(end)))) {
      mentions.push({ start, end, people: found });
    }
  }
  return { mentions: mentions.sort((x, y) => x.start - y.start), unknown };
}

/** Whether titles and words of kin before the names of an entry, or in them, make it a man or a woman; undefined when they do neither or both. */
function sexOf(entity: number, text: string, entries: readonly PronounEntry[], persons: NonFictionPersonWords): Sex | undefined {
  const seen = new Set<Sex>();
  for (const entry of entries) {
    if (entry.entity !== entity) continue;
    for (const name of entry.names) {
      const first = splitWords(name)[0] ?? '';
      const places = [...text.matchAll(namePattern(straight(name)))].map((match) => text.slice(Math.max(0, match.index - 30), match.index));
      for (const before of [`${first} `, ...places]) {
        if (persons.man.test(before)) seen.add('man');
        if (persons.woman.test(before)) seen.add('woman');
      }
    }
  }
  return seen.size === 1 ? [...seen][0] : undefined;
}

/**
 * The pronouns of a sentence that can stand for one entry only. In the sentence before it and in its
 * own up to the pronoun, that entry is the only person of a fitting sex named, no "him" or "her"
 * after it means someone else ("Hugh wrote to him"), no capitalised word
 * is left that no entry explains, no pronoun of that sex comes first, and after the last mention of
 * the entry, or as the subject of its sentence, nobody is spoken of without a name whom the pronoun
 * could stand for. A pronoun in quotation marks, or in a sentence of someone who says "I" or "you",
 * stands for nobody known.
 */
export function pronounsOf(
  block: string,
  sentence: Span,
  entries: readonly PronounEntry[],
  lexicon: NonFictionLexicon,
  passage = block,
): PronounStandsFor[] {
  const persons = lexicon.persons;
  if (!persons) return [];
  const text = straight(block);
  const whole = straight(passage);
  const own = text.slice(...sentence);
  if (persons.speaker.test(own)) return [];
  const sentences = pronounSentences(text, lexicon);
  const index = sentences.findIndex(([from, to]) => from <= sentence[0] && sentence[0] < to);
  const from = index > 0 ? sentences[index - 1][0] : sentence[0];
  const read = text.slice(from, sentence[1]);
  const { mentions, unknown } = mentionsOf(read, entries, persons, lexicon);
  const starts = new Set(sentences.map(([start]) => start - from));
  const strangers = unknown.filter(([start, end]) => {
    const word = read.slice(start, end);
    const lower = word.toLowerCase();
    if (lexicon.termStop.has(lower) || lexicon.termBreak.has(lower) || lexicon.story.titles.has(lower) || lexicon.story.honorifics.has(lower))
      return false;
    return !(starts.has(start) && new RegExp(`(?<![\\p{L}\\p{N}])${lower}(?![\\p{L}\\p{N}])`, 'u').test(whole));
  });
  const out: PronounStandsFor[] = [];
  for (const [sex, pattern] of [
    ['man', persons.he],
    ['woman', persons.she],
  ] as const) {
    const someone = sex === 'man' ? persons.someMan : persons.someWoman;
    const object = sex === 'man' ? persons.him : persons.her;
    const all = [...read.matchAll(pattern)];
    for (const match of all) {
      const at = match.index;
      if (at < sentence[0] - from || insideQuotation(text, from + at)) continue;
      const before = mentions.filter((mention) => mention.end <= at);
      const fitting = before.filter((mention) =>
        mention.people.some((id) => {
          const known = sexOf(id, whole, entries, persons);
          return known === undefined || known === sex;
        }),
      );
      const last = fitting.at(-1);
      if (!last || last.people.length !== 1 || last.people[0] < 0) continue;
      const [entity] = last.people;
      if (fitting.some((mention) => mention.people.length !== 1 || mention.people[0] !== entity)) continue;
      if (strangers.some(([start]) => start < at) || all[0].index < fitting[0].start) continue;
      if (fitting.some((mention) => object.test(read.slice(mention.end, at)))) continue;
      const aside = persons.sameAfter.exec(read.slice(last.end, at));
      const between = read.slice(last.end + (aside?.[0].length ?? 0), at);
      const opening = read.slice(Math.max(...[...starts].filter((start) => start <= last.start)), last.start);
      const subject = splitWords(opening.replace(persons.sameBefore, '')).slice(0, SUBJECT_WORDS).join(' ');
      if ([between, subject].some((stretch) => stretch.search(someone) >= 0)) continue;
      out.push({
        start: from + at - sentence[0],
        end: from + at + match[0].length - sentence[0],
        possessive: match.groups?.possessive !== undefined,
        entity,
      });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}
