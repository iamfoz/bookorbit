import {
  storyGuideMinorKeys,
  storyGuideTieType,
  type StoryGuideAnchor,
  type StoryGuideEntity,
  type StoryGuideLine,
  type StoryGuidePayloadV1,
  type StoryGuideTie,
} from '@bookorbit/types';

import { escapeRegExp, nameKey, WORD_CHAR } from '../pipeline/name-text';
import { storyLexicon, type StoryLexicon } from '../pipeline/story-lexicon';
import { evalLexicon, type EvalLexicon } from './eval-lexicon';
import { matterSections, nonFictionMeasures, type NonFictionReference } from './nonfiction-eval';

/**
 * An offline score of a stored story guide against the book's text and, where there is one, a hand
 * reference. Every measure is a count with the items behind it. The checks read text only, so each
 * is a suspicion to look at, not a verdict: `README.md` lists what each can and cannot see.
 */

export interface EvalSection {
  /** The spine index a guide anchor's `s` refers to. */
  index: number;
  /** The raw section text a guide anchor's `o` is an offset into. */
  text: string;
  /** Where each block starts in `text`, when the input has the reader's block list. Only the non-fiction measures read it. */
  blocks?: number[];
  /** The contents titles that point into the section, when the input has them. Only the non-fiction measures read them. */
  titles?: string[];
}

export interface ReferenceTie {
  a: string;
  type: string;
  b: string;
  quote?: string;
}

export interface Measure {
  id: string;
  label: string;
  value: number;
  /** The total the value is a share of, where it is one. */
  of?: number;
  items: string[];
}

export interface ScoreCard {
  title: string;
  measures: Measure[];
}

const NOT_WORD_BEFORE = `(?<!${WORD_CHAR})`;
const NOT_WORD_AFTER = `(?!${WORD_CHAR})`;
const FAMILY_GROUPS = new Set(['family', 'love', 'bonds']);
const SENTENCE_END = /[.!?…]["”’)]?\s+/gu;
const QUOTED = /“([^”]+)”|"([^"]+)"|‘([^’]+)’/gu;

function foldApostrophes(text: string): string {
  return text.replace(/’/g, "'");
}

/** A name or phrase as a regex source: apostrophes folded, any whitespace run between its words. */
export function termSource(term: string): string {
  return foldApostrophes(term).trim().split(/\s+/u).map(escapeRegExp).join('\\s+');
}

function wholeWord(source: string, flags = 'gu'): RegExp {
  return new RegExp(`${NOT_WORD_BEFORE}(?:${source})${NOT_WORD_AFTER}`, flags);
}

function alternation(terms: readonly string[]): string {
  return [...new Set(terms.filter((term) => term.trim().length > 0))]
    .sort((a, b) => b.length - a.length)
    .map(termSource)
    .join('|');
}

export interface BookMatch {
  s: number;
  o: number;
  text: string;
  /** Offset in the whole book, sections in spine order. */
  position: number;
}

/** The book's sections with whole-book positions, so "before" and "after" compare as numbers. */
export class EvalBook {
  readonly order: number[];
  readonly length: number;
  private readonly raw = new Map<number, string>();
  private readonly folded = new Map<number, string>();
  private readonly starts = new Map<number, number>();
  private readonly blockStarts = new Map<number, number[]>();
  private readonly contentsTitles = new Map<number, string[]>();
  private readonly paragraphCache = new Map<number, [number, number][]>();
  private readonly dialogueCache = new Map<number, [number, number][]>();
  private readonly firstCache = new Map<string, number | null>();

  constructor(sections: readonly EvalSection[]) {
    const sorted = [...sections].sort((a, b) => a.index - b.index);
    let at = 0;
    for (const section of sorted) {
      this.raw.set(section.index, section.text);
      this.folded.set(section.index, foldApostrophes(section.text));
      this.starts.set(section.index, at);
      if (section.blocks) this.blockStarts.set(section.index, section.blocks);
      if (section.titles) this.contentsTitles.set(section.index, section.titles);
      at += section.text.length;
    }
    this.order = sorted.map((section) => section.index);
    this.length = at;
  }

  has(s: number): boolean {
    return this.raw.has(s);
  }

  text(s: number): string {
    return this.raw.get(s) ?? '';
  }

  start(s: number): number {
    return this.starts.get(s) ?? this.length;
  }

  /** The section's block starts; empty when the input has no block list. */
  blocks(s: number): number[] {
    return this.blockStarts.get(s) ?? [];
  }

  titles(s: number): string[] {
    return this.contentsTitles.get(s) ?? [];
  }

  end(s: number): number {
    return this.start(s) + this.text(s).length;
  }

  /** Where an anchor is in the whole book: its offset, or its section's end. */
  position(anchor: StoryGuideAnchor): number {
    return 'end' in anchor ? this.end(anchor.s) : this.start(anchor.s) + anchor.o;
  }

  /** The section a whole-book position falls in, as "s12". */
  where(position: number): string {
    let found = this.order[0];
    for (const s of this.order) if (this.start(s) <= position) found = s;
    return `s${found}`;
  }

  /** Every match of a regex source, apostrophes compared as one, from one section or the whole book. */
  find(source: string, flags = 'gu', only?: number): BookMatch[] {
    const found: BookMatch[] = [];
    for (const s of only === undefined ? this.order : [only]) {
      const text = this.folded.get(s);
      if (text === undefined) continue;
      for (const match of text.matchAll(new RegExp(source, flags.includes('g') ? flags : `${flags}g`))) {
        found.push({ s, o: match.index, text: match[0], position: this.start(s) + match.index });
      }
    }
    return found;
  }

  /** Whole-word mentions of any of the names, the longest name winning where two overlap. */
  mentions(names: readonly string[], only?: number): BookMatch[] {
    const source = alternation(names);
    return source ? this.find(`${NOT_WORD_BEFORE}(?:${source})${NOT_WORD_AFTER}`, 'gu', only) : [];
  }

  /** The whole-book position where a term first stands as a whole word; null when the book never has it. */
  first(term: string, caseless = false): number | null {
    const key = `${caseless ? 'i' : 's'}:${term}`;
    if (!this.firstCache.has(key)) {
      const source = termSource(term);
      let position: number | null = null;
      if (source) {
        const pattern = wholeWord(source, caseless ? 'iu' : 'u');
        for (const s of this.order) {
          const match = pattern.exec(this.folded.get(s) ?? '');
          if (match) {
            position = this.start(s) + match.index;
            break;
          }
        }
      }
      this.firstCache.set(key, position);
    }
    return this.firstCache.get(key) ?? null;
  }

  /** As `first`, also taking a one-word term with up to two more letters ("Mormon" in "Mormons"). */
  firstLoose(term: string): number | null {
    const exact = this.first(term);
    if (/\s/u.test(term.trim()) || term.trim().length < 4) return exact;
    const key = `l:${term}`;
    if (!this.firstCache.has(key)) {
      const loose = this.find(`${NOT_WORD_BEFORE}${termSource(term)}${WORD_CHAR}{0,2}${NOT_WORD_AFTER}`, 'u')[0]?.position ?? null;
      this.firstCache.set(key, loose);
    }
    const loose = this.firstCache.get(key) ?? null;
    return exact === null ? loose : loose === null ? exact : Math.min(exact, loose);
  }

  /** Paragraphs as `[start, end)` in a section: split at blank lines, or at line breaks where it has none. */
  paragraphs(s: number): [number, number][] {
    let cached = this.paragraphCache.get(s);
    if (!cached) {
      const text = this.text(s);
      const breaks = /\n\s*\n/u.test(text) ? /\n\s*\n/gu : /\n/gu;
      cached = [];
      let from = 0;
      for (const match of text.matchAll(breaks)) {
        if (match.index > from) cached.push([from, match.index]);
        from = match.index + match[0].length;
      }
      if (from < text.length) cached.push([from, text.length]);
      this.paragraphCache.set(s, cached);
    }
    return cached;
  }

  /** Whether `[from, to)` of a section lies inside quoted speech, by the lexicon's dialogue pattern. */
  inDialogue(s: number, from: number, to: number, lexicon: StoryLexicon): boolean {
    let cached = this.dialogueCache.get(s);
    if (!cached) {
      cached = [...this.text(s).matchAll(new RegExp(lexicon.dialogue.source, 'gu'))].map((match) => [match.index, match.index + match[0].length]);
      this.dialogueCache.set(s, cached);
    }
    return cached.some(([start, end]) => start <= from && to <= end);
  }
}

/** The guide's entities by any key, with each entity's names including those of its joins. */
export class GuideIndex {
  readonly owner = new Map<string, StoryGuideEntity>();
  private readonly nameCache = new Map<string, string[]>();

  constructor(
    readonly guide: StoryGuidePayloadV1,
    readonly book: EvalBook,
  ) {
    for (const entity of guide.entities) {
      this.owner.set(entity.key, entity);
      for (const join of entity.joins) if (!this.owner.has(join.key)) this.owner.set(join.key, entity);
    }
  }

  names(entity: StoryGuideEntity): string[] {
    let cached = this.nameCache.get(entity.key);
    if (!cached) {
      cached = [
        ...new Set([
          entity.name,
          ...entity.names.map((name) => name.text),
          ...entity.joins.flatMap((join) => [join.name, ...join.names.map((name) => name.text)]),
        ]),
      ];
      this.nameCache.set(entity.key, cached);
    }
    return cached;
  }

  firstSeen(entity: StoryGuideEntity): number {
    const anchors = [...entity.names, ...entity.joins.flatMap((join) => join.names)].map((name) => this.book.position(name.at));
    return anchors.length > 0 ? Math.min(...anchors) : this.book.length;
  }

  allNames(): string[] {
    return [...new Set(this.guide.entities.flatMap((entity) => this.names(entity)))];
  }

  /** The names characters go by, which the spoiler check compares exactly. */
  characterNames(): Set<string> {
    return new Set(this.guide.entities.filter((entity) => entity.kind === 'character').flatMap((entity) => this.names(entity).map(foldApostrophes)));
  }
}

function share(value: number, of: number): string {
  return of > 0 ? `${Math.round((100 * value) / of)}%` : 'n/a';
}

function clip(text: string, length = 70): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

function anchorSection(anchor: StoryGuideAnchor): string {
  return `s${anchor.s}`;
}

/** A name's words for comparing entries: leading titles and role words dropped while a word remains. */
export function comparableWords(name: string, lexicon: StoryLexicon): string[] {
  const words = nameKey(name.replace(/[,;:()"“”]/gu, ' '))
    .split(' ')
    .filter(Boolean)
    .map(lexicon.nameFold);
  while (words.length > 1 && (lexicon.titles.has(words[0]) || lexicon.honorifics.has(words[0]) || lexicon.namePrefixWords.has(words[0])))
    words.shift();
  return words;
}

function isTitleOnly(name: string, lexicon: StoryLexicon): boolean {
  const words = nameKey(name).split(' ').filter(Boolean);
  return (
    words.length > 0 &&
    words.every(
      (word) =>
        lexicon.honorifics.has(word) ||
        lexicon.honorificOnly.has(word) ||
        lexicon.namePrefixWords.has(word) ||
        lexicon.familyAndRoleWords.has(word) ||
        lexicon.roleOnly.has(word) ||
        lexicon.pronouns.has(word),
    )
  );
}

export function castSize(guide: StoryGuidePayloadV1): Measure[] {
  const kinds = new Map<string, number>();
  for (const entity of guide.entities) kinds.set(entity.kind, (kinds.get(entity.kind) ?? 0) + 1);
  const sorted = [...kinds].sort((a, b) => b[1] - a[1]);
  return [
    {
      id: 'cast.entities',
      label: 'Cast entries',
      value: guide.entities.length,
      items: [sorted.map(([kind, count]) => `${kind} ${count}`).join(', ')],
    },
    ...sorted.map(([kind, count]) => ({ id: `cast.kind.${kind}`, label: `  of kind ${kind}`, value: count, items: [] })),
  ];
}

export interface DuplicatePair {
  a: string;
  b: string;
  kind: string;
  reason: string;
}

/**
 * Pairs of entries of one kind that look like one thing: a shared name, names equal once titles are
 * dropped, one entry's own name held in a name of the other, or one-word names a letter or two apart.
 */
export function duplicatePairs(index: GuideIndex, lexicon: StoryLexicon): DuplicatePair[] {
  const forms = index.guide.entities.map((entity) => ({
    entity,
    primary: comparableWords(entity.name, lexicon),
    keys: new Set(index.names(entity).map(nameKey)),
    all: index.names(entity).map((name) => ({ name, words: comparableWords(name, lexicon) })),
  }));
  const meaningful = (words: readonly string[]) => words.length > 0 && words.some((word) => word.length >= 3 && !/^\d+$/u.test(word));
  const held = (inner: readonly string[], outer: readonly string[]) => inner.length < outer.length && inner.every((word) => outer.includes(word));
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < forms.length; i++) {
    for (let j = i + 1; j < forms.length; j++) {
      const a = forms[i];
      const b = forms[j];
      if (a.entity.kind !== b.entity.kind) continue;
      let reason: string | null = null;
      const shared = [...a.keys].find((key) => b.keys.has(key));
      if (shared) reason = `both are named "${shared}"`;
      if (!reason) {
        const same = a.all.find((form) => meaningful(form.words) && b.all.some((other) => other.words.join(' ') === form.words.join(' ')));
        if (same) reason = `same name without titles "${same.words.join(' ')}"`;
      }
      if (!reason) {
        const inB = meaningful(a.primary) ? b.all.find((form) => held(a.primary, form.words)) : undefined;
        const inA = meaningful(b.primary) ? a.all.find((form) => held(b.primary, form.words)) : undefined;
        if (inB) reason = `"${a.entity.name}" is within "${inB.name}"`;
        else if (inA) reason = `"${b.entity.name}" is within "${inA.name}"`;
      }
      if (!reason && a.primary.length === 1 && b.primary.length === 1) {
        const [short, long] = a.primary[0].length <= b.primary[0].length ? [a.primary[0], b.primary[0]] : [b.primary[0], a.primary[0]];
        if (short.length >= 4 && long.startsWith(short) && long.length - short.length <= 2) reason = `spellings "${short}" and "${long}"`;
      }
      if (reason) pairs.push({ a: a.entity.key, b: b.entity.key, kind: a.entity.kind, reason });
    }
  }
  return pairs;
}

function clusters(pairs: readonly DuplicatePair[]): { keys: string[]; reasons: string[] }[] {
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    const up = parent.get(key);
    if (up === undefined || up === key) return key;
    const top = root(up);
    parent.set(key, top);
    return top;
  };
  for (const pair of pairs) {
    for (const key of [pair.a, pair.b]) if (!parent.has(key)) parent.set(key, key);
    parent.set(root(pair.a), root(pair.b));
  }
  const groups = new Map<string, { keys: string[]; reasons: string[] }>();
  for (const key of parent.keys()) {
    const top = root(key);
    if (!groups.has(top)) groups.set(top, { keys: [], reasons: [] });
    groups.get(top)?.keys.push(key);
  }
  for (const pair of pairs) groups.get(root(pair.a))?.reasons.push(pair.reason);
  return [...groups.values()];
}

export function duplicateMeasures(index: GuideIndex, lexicon: StoryLexicon): Measure[] {
  const pairs = duplicatePairs(index, lexicon);
  const measure = (id: string, label: string, chosen: DuplicatePair[]): Measure => {
    const groups = clusters(chosen);
    return {
      id,
      label,
      value: groups.reduce((sum, group) => sum + group.keys.length - 1, 0),
      items: groups.map((group) => `${group.keys.join(' + ')}: ${[...new Set(group.reasons)].join('; ')}`),
    };
  };
  const doubled: string[] = [];
  for (const entity of index.guide.entities) {
    const own = entity.names.map((name) => index.book.position(name.at));
    const ownFirst = own.length > 0 ? Math.min(...own) : index.book.length;
    for (const join of entity.joins) {
      const joinFirst = join.names.length > 0 ? Math.min(...join.names.map((name) => index.book.position(name.at))) : index.book.length;
      const from = Math.max(ownFirst, joinFirst);
      if (index.book.has(join.at.s) && index.book.start(join.at.s) > from) {
        doubled.push(
          `${join.key} and ${entity.key} (${entity.kind}): both listed from ${index.book.where(from)} until the join at ${anchorSection(join.at)}`,
        );
      }
    }
  }
  return [
    measure(
      'cast.duplicates.character',
      'Suspected duplicate character entries (extra entries)',
      pairs.filter((pair) => pair.kind === 'character'),
    ),
    measure(
      'cast.duplicates.other',
      'Suspected duplicate entries of other kinds (extra entries)',
      pairs.filter((pair) => pair.kind !== 'character'),
    ),
    { id: 'cast.doubled-until-join', label: 'Entries listed twice until a later join', value: doubled.length, items: doubled },
  ];
}

interface JoinMember {
  key: string;
  names: string[];
}

function joinMembers(entity: StoryGuideEntity): JoinMember[] {
  return [entity, ...entity.joins].map((holder) => ({
    key: holder.key,
    names: [...new Set([holder.name, ...holder.names.map((name) => name.text)])].sort((a, b) => b.length - a.length),
  }));
}

function sameNameWord(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short === long || (short.length >= 4 && long.startsWith(short) && long.length - short.length <= 2);
}

/**
 * Whether two entries share a name word once titles, articles and generic words are dropped, or one
 * has a name of generic words only that stands whole within a name of the other ("City" in "Salt Lake City").
 */
function shareNameWord(a: JoinMember, b: JoinMember, lexicon: StoryLexicon, generic: ReadonlySet<string>): boolean {
  const stop = (word: string) =>
    lexicon.tieStop.has(word) ||
    lexicon.connectives.has(word) ||
    lexicon.titles.has(word) ||
    lexicon.honorifics.has(word) ||
    lexicon.namePrefixWords.has(word) ||
    generic.has(word);
  const forms = (member: JoinMember) =>
    member.names.map((name) => {
      const all = comparableWords(name, lexicon).filter((word) => !lexicon.connectives.has(word));
      return { all, own: all.filter((word) => !stop(word)) };
    });
  const held = (inner: string[], outer: string[]) => inner.length > 0 && inner.every((word) => outer.some((other) => sameNameWord(word, other)));
  return forms(a).some((one) =>
    forms(b).some(
      (other) =>
        one.own.some((word) => other.own.some((match) => sameNameWord(word, match))) ||
        (one.own.length === 0 && held(one.all, other.all)) ||
        (other.own.length === 0 && held(other.all, one.all)),
    ),
  );
}

const MANY_JOINS = 4;
const SENTENCE_GAP = '(?<between>(?:(?!\\n\\s*\\n)[^.!?…]){0,200}?)';

/**
 * Where the text sets two entries of one join apart: a name of each in one sentence, as two items of
 * a list or an address, or with other words between that do not say they are one.
 */
function namedApart(
  a: JoinMember,
  b: JoinMember,
  kind: string,
  index: GuideIndex,
  lexicon: StoryLexicon,
  patterns: EvalLexicon | null,
): { how: string; s: number; text: string } | null {
  const within = (inner: string, outer: string) => {
    const words = comparableWords(outer, lexicon);
    return comparableWords(inner, lexicon).every((word) => words.includes(word));
  };
  let loose: { how: string; s: number; text: string } | null = null;
  for (const [first, second] of [
    [a, b],
    [b, a],
  ]) {
    for (const one of first.names) {
      if (second.names.some((name) => within(one, name) || within(name, one))) continue;
      for (const other of second.names) {
        if (first.names.some((name) => within(other, name) || within(name, other))) continue;
        const source = `${NOT_WORD_BEFORE}${termSource(one)}(?:'s)?${SENTENCE_GAP}${NOT_WORD_BEFORE}${termSource(other)}${NOT_WORD_AFTER}`;
        for (const found of index.book.find(source)) {
          const between = new RegExp(source, 'u').exec(found.text)?.groups?.between ?? '';
          const after = foldApostrophes(index.book.text(found.s)).slice(found.o + found.text.length, found.o + found.text.length + 3);
          if (lexicon.aliasCue.test(between) || lexicon.identityLink(between, after)) continue;
          const comma = /^,\s*$/u.test(between);
          if (comma && kind === 'character') continue;
          if (comma || patterns?.listLink.test(between)) return { how: comma ? 'one after the other' : 'two items', s: found.s, text: found.text };
          loose ??= { how: 'one sentence', s: found.s, text: found.text };
        }
      }
    }
  }
  return loose;
}

/**
 * The joins the guide made, by kind with every pair, and the ones to doubt: joined entries that share
 * no name word with the entry they went into, entries that took many others, pairs the text names
 * apart, and joined names that belong to another kind.
 */
export function joinMeasures(index: GuideIndex, lexicon: StoryLexicon, patterns: EvalLexicon | null): Measure[] {
  const generic = patterns?.genericNameWords ?? new Set<string>();
  const byKind = new Map<string, { count: number; items: string[] }>();
  const unshared: string[] = [];
  let unsharedCount = 0;
  const many: { size: number; item: string }[] = [];
  const apart: string[] = [];
  const otherKind: string[] = [];
  let joins = 0;

  const kindsOfName = new Map<string, Map<string, string>>();
  for (const entity of index.guide.entities) {
    for (const name of [entity.name, ...entity.names.map((own) => own.text)]) {
      const key = nameKey(name);
      if (!kindsOfName.has(key)) kindsOfName.set(key, new Map());
      if (!kindsOfName.get(key)?.has(entity.kind)) kindsOfName.get(key)?.set(entity.kind, entity.key);
    }
  }

  for (const entity of index.guide.entities) {
    if (entity.joins.length === 0) continue;
    joins += entity.joins.length;
    const held = byKind.get(entity.kind) ?? { count: 0, items: [] };
    held.count += entity.joins.length;
    held.items.push(`${entity.key}: ${entity.joins.map((join) => `${join.key} (${anchorSection(join.at)})`).join(', ')}`);
    byKind.set(entity.kind, held);

    const members = joinMembers(entity);
    const linked = new Set([0]);
    for (let grew = true; grew;) {
      grew = false;
      for (let i = 1; i < members.length; i++) {
        if (linked.has(i) || ![...linked].some((other) => shareNameWord(members[i], members[other], lexicon, generic))) continue;
        linked.add(i);
        grew = true;
      }
    }
    const loose = members.filter((_, at) => !linked.has(at));
    if (loose.length > 0) {
      unsharedCount += loose.length;
      unshared.push(`${entity.key} (${entity.kind}): ${loose.map((member) => member.key).join(', ')}`);
    }
    if (entity.joins.length >= MANY_JOINS) {
      many.push({
        size: entity.joins.length,
        item: `${entity.key} (${entity.kind}): ${entity.joins.length} joined entries, ${loose.length} with no name word in common`,
      });
    }
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const found = namedApart(members[i], members[j], entity.kind, index, lexicon, patterns);
        if (found) apart.push(`${members[i].key} and ${members[j].key} (${entity.kind}), ${found.how} at s${found.s}: "${clip(found.text, 90)}"`);
      }
    }
    for (const join of entity.joins) {
      const names = [join.name, ...join.names.map((name) => name.text)];
      let reason: string | null = null;
      for (const name of names) {
        const other = [...(kindsOfName.get(nameKey(name)) ?? [])].find(([kind, key]) => kind !== entity.kind && key !== entity.key);
        if (other) reason = `"${name}" is also the ${other[0]} ${other[1]}`;
        if (reason) break;
      }
      const lead = nameKey(join.name).split(' ');
      if (!reason && entity.kind !== 'character' && lead.length > 1 && lexicon.honorifics.has(lead[0]))
        reason = `"${join.name}" is a person's name by its title`;
      if (reason) otherKind.push(`${join.key} in ${entity.key} (${entity.kind}): ${reason}`);
    }
  }
  const sorted = [...byKind].sort((a, b) => b[1].count - a[1].count);
  many.sort((a, b) => b.size - a.size);
  return [
    {
      id: 'joins.count',
      label: 'Joined entries',
      value: joins,
      items: [sorted.map(([kind, held]) => `${kind} ${held.count}`).join(', ')].filter(Boolean),
    },
    ...sorted.map(([kind, held]) => ({ id: `joins.kind.${kind}`, label: `  into entries of kind ${kind}`, value: held.count, items: held.items })),
    {
      id: 'joins.no-shared-name-word',
      label: 'Joined entries with no name word in common with the rest',
      value: unsharedCount,
      of: joins,
      items: unshared,
    },
    {
      id: 'joins.absorbing-many',
      label: `Entries that took ${MANY_JOINS} or more others`,
      value: many.length,
      items: many.map((entry) => entry.item),
    },
    { id: 'joins.named-apart', label: 'Joined pairs the text names apart in one sentence', value: apart.length, items: apart },
    { id: 'joins.other-kind-name', label: 'Joined entries whose name belongs to another kind', value: otherKind.length, of: joins, items: otherKind },
  ];
}

/**
 * A character entry whose names put words before one surname that no name of the entry puts
 * together ("Mr. Enoch Drebber" pairs two, "Elder Drebber" stands apart), where the text gives one
 * of those names a child: a parent and a child may share the entry. Which words are titles is not
 * asked, so the count does not move when the lexicon learns a title.
 */
export function fusionSuspects(index: GuideIndex, patterns: EvalLexicon | null): Measure {
  const items: string[] = [];
  if (patterns) {
    for (const entity of index.guide.entities) {
      if (entity.kind !== 'character') continue;
      const names = index.names(entity);
      const surname = nameKey(entity.name).split(' ').at(-1) ?? '';
      const together = new Map<string, Set<string>>();
      for (const name of names) {
        const words = nameKey(name).split(' ').filter(Boolean);
        if (words.length < 2 || words.at(-1) !== surname) continue;
        const lead = words.slice(0, -1).filter((word) => word.length > 1);
        for (const word of lead) together.set(word, new Set([...(together.get(word) ?? []), ...lead]));
      }
      const distinct: string[] = [];
      for (const lead of together.keys()) {
        const same = (other: string) =>
          together.get(lead)?.has(other) || together.get(other)?.has(lead) || other.startsWith(lead) || lead.startsWith(other);
        if (!distinct.some(same)) distinct.push(lead);
      }
      if (distinct.length < 2) continue;
      for (const name of names) {
        const found = index.book.find(patterns.hasChild(termSource(name)), 'gu')[0];
        if (!found) continue;
        items.push(
          `${entity.key}: named ${distinct.map((lead) => `"${lead} …"`).join(' and ')}, and the text gives "${name}" a child (s${found.s}: "${clip(found.text, 60)}")`,
        );
        break;
      }
    }
  }
  return { id: 'cast.parent-child-fusion', label: 'Entries that may hold a parent and a child', value: items.length, items };
}

/** Characters the book barely names: once, only inside quoted speech, a couple of times in one section with no tie, or by a title alone. */
export function noiseSuspects(index: GuideIndex, lexicon: StoryLexicon): Measure & { keys: Set<string> } {
  const tied = new Set<string>();
  for (const tie of index.guide.ties) {
    for (const key of [tie.a, tie.b]) {
      const owner = index.owner.get(key);
      if (owner) tied.add(owner.key);
    }
  }
  const items: string[] = [];
  const keys = new Set<string>();
  let characters = 0;
  for (const entity of index.guide.entities) {
    if (entity.kind !== 'character') continue;
    characters++;
    const mentions = index.book.mentions(index.names(entity));
    const sections = new Set(mentions.map((mention) => mention.s));
    const reasons: string[] = [];
    if (mentions.length <= 1) reasons.push('named once');
    else if (mentions.length <= 2 && sections.size === 1 && !tied.has(entity.key))
      reasons.push(`named ${mentions.length} times in one section, no tie`);
    if (mentions.length > 0 && mentions.every((mention) => index.book.inDialogue(mention.s, mention.o, mention.o + mention.text.length, lexicon))) {
      reasons.push('only inside quotations');
    }
    if (isTitleOnly(entity.name, lexicon)) reasons.push('a title or role word alone');
    if (reasons.length === 0) continue;
    keys.add(entity.key);
    items.push(`${entity.key} (${mentions.length} mentions): ${reasons.join(', ')}`);
  }
  return { id: 'cast.noise.character', label: 'Suspected noise among characters', value: items.length, of: characters, items, keys };
}

/**
 * What the fold of passing mentions holds once the whole book is read; nothing for a guide without mention counts.
 * `noise` is the suspected noise, whose shown rest the fold should make small; a reference name in the fold is right
 * content a reader has to open the fold to see.
 */
export function minorMeasures(index: GuideIndex, lexicon: StoryLexicon, noise: ReadonlySet<string>, reference?: readonly ReferenceTie[]): Measure[] {
  const { guide } = index;
  if (!guide.entities.some((entity) => entity.seen)) return [];
  const minor = storyGuideMinorKeys(guide);
  const kinds = new Map<string, [number, number]>();
  for (const entity of guide.entities) {
    const [folded, all] = kinds.get(entity.kind) ?? [0, 0];
    kinds.set(entity.kind, [folded + Number(minor.has(entity.key)), all + 1]);
  }
  const characters = guide.entities.filter((entity) => entity.kind === 'character');
  const folded = characters.filter((entity) => minor.has(entity.key));
  const shownNoise = characters.filter((entity) => noise.has(entity.key) && !minor.has(entity.key));
  const measures: Measure[] = [
    {
      id: 'cast.minor',
      label: 'Entries folded as passing mentions, whole book read',
      value: guide.entities.filter((entity) => minor.has(entity.key)).length,
      of: guide.entities.length,
      items: [[...kinds].map(([kind, [inFold, all]]) => `${kind} ${inFold}/${all}`).join(', ')],
    },
    {
      id: 'cast.minor.character',
      label: '  characters in the fold',
      value: folded.length,
      of: characters.length,
      items: folded.map((entity) => entity.key),
    },
    {
      id: 'cast.noise.character.shown',
      label: '  suspected noise among characters left outside the fold',
      value: shownNoise.length,
      of: characters.length - folded.length,
      items: shownNoise.map((entity) => entity.key),
    },
  ];
  if (reference) {
    const names = [...new Set(reference.flatMap((tie) => [tie.a, tie.b]))];
    const hidden = names.flatMap((name) => {
      const found = [...resolveReferenceName(name, index, lexicon).exact];
      return found.length > 0 && found.every((key) => minor.has(key)) ? [`"${name}": ${found.join(', ')}`] : [];
    });
    measures.push({ id: 'cast.minor.reference', label: '  reference entities in the fold', value: hidden.length, of: names.length, items: hidden });
  }
  return measures;
}

interface NormalTie {
  a: string;
  type: string;
  b: string;
  position: number;
  key: string;
}

function resolveReferenceName(name: string, index: GuideIndex, lexicon: StoryLexicon): { exact: Set<string>; loose: Set<string> } {
  const key = nameKey(name);
  const words = comparableWords(name, lexicon);
  const exact = new Set<string>();
  const loose = new Set<string>();
  for (const entity of index.guide.entities) {
    const names = index.names(entity);
    if (names.some((other) => nameKey(other) === key)) exact.add(entity.key);
    else if (
      names.some((other) => {
        const otherWords = comparableWords(other, lexicon);
        const [inner, outer] = otherWords.length <= words.length ? [otherWords, words] : [words, otherWords];
        return inner.some((word) => word.length >= 3) && inner.every((word) => outer.includes(word));
      })
    ) {
      loose.add(entity.key);
    }
  }
  return { exact, loose };
}

/**
 * Recall of a hand reference's entities and ties, and the precision of the guide's ties over the
 * stretch of the book the reference covers (up to its last quote).
 */
export function referenceMeasures(index: GuideIndex, lexicon: StoryLexicon, reference: readonly ReferenceTie[]): Measure[] {
  const { guide, book } = index;
  const names = [...new Set(reference.flatMap((tie) => [tie.a, tie.b]))];
  const resolved = new Map(names.map((name) => [name, resolveReferenceName(name, index, lexicon)]));
  // A person the guide names exactly is that entry alone: a relative who shares the surname is someone else.
  const candidates = (name: string): Set<string> => {
    const found = resolved.get(name);
    if (!found) return new Set();
    if (found.exact.size === 0) return found.loose;
    return new Set([...found.exact, ...[...found.loose].filter((key) => index.owner.get(key)?.kind !== 'character')]);
  };
  const missing = names.filter((name) => (resolved.get(name)?.exact.size ?? 0) === 0);

  const normal: NormalTie[] = [];
  const seen = new Set<string>();
  for (const tie of guide.ties) {
    const a = index.owner.get(tie.a)?.key ?? tie.a;
    const b = index.owner.get(tie.b)?.key ?? tie.b;
    const key = `${a}|${tie.type}|${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normal.push({ a, type: tie.type, b, position: book.position(tie.at), key });
  }

  let scopeEnd = 0;
  for (const tie of reference) {
    if (!tie.quote) continue;
    const found = book.first(tie.quote, true);
    if (found !== null) scopeEnd = Math.max(scopeEnd, found + tie.quote.length);
  }

  const matchedGuide = new Set<string>();
  const pairedGuide = new Set<string>();
  const exactItems: string[] = [];
  const pairItems: string[] = [];
  const missedItems: string[] = [];
  for (const tie of reference) {
    const as = candidates(tie.a);
    const bs = candidates(tie.b);
    const symmetric = storyGuideTieType(tie.type)?.symmetric ?? false;
    const forward = (other: NormalTie) => as.has(other.a) && bs.has(other.b);
    const backward = (other: NormalTie) => as.has(other.b) && bs.has(other.a);
    const exact = normal.find((other) => other.type === tie.type && (forward(other) || (symmetric && backward(other))));
    const label = `${tie.a} ${tie.type} ${tie.b}`;
    if (exact) {
      matchedGuide.add(exact.key);
      pairedGuide.add(exact.key);
      exactItems.push(label);
      continue;
    }
    const pair = normal.filter((other) => forward(other) || backward(other));
    if (pair.length > 0) {
      for (const other of pair) pairedGuide.add(other.key);
      pairItems.push(`${label}: the guide has ${pair.map((other) => other.key).join(', ')}`);
    } else {
      missedItems.push(label);
    }
  }
  const inScope = normal.filter((tie) => tie.position <= scopeEnd);
  const unmatched = inScope.filter((tie) => !matchedGuide.has(tie.key));
  return [
    {
      id: 'reference.entities.found',
      label: 'Reference entities the guide names exactly',
      value: names.length - missing.length,
      of: names.length,
      items: missing.map((name) => {
        const loose = [...(resolved.get(name)?.loose ?? [])];
        return `missing "${name}"${loose.length > 0 ? ` (near: ${loose.slice(0, 4).join(', ')})` : ''}`;
      }),
    },
    {
      id: 'reference.ties.exact',
      label: 'Reference ties the guide has, same type and direction',
      value: exactItems.length,
      of: reference.length,
      items: missedItems.map((item) => `missing ${item}`),
    },
    {
      id: 'reference.ties.other-type-or-direction',
      label: 'Reference ties the guide has with another type or direction',
      value: pairItems.length,
      of: reference.length,
      items: pairItems,
    },
    {
      id: 'reference.ties.precision',
      label: `Guide ties within the reference's stretch (to ${book.where(scopeEnd)}) that the reference has`,
      value: inScope.length - unmatched.length,
      of: inScope.length,
      items: unmatched.map((tie) => `not in the reference${pairedGuide.has(tie.key) ? ' as stated' : ''}: ${tie.key}`),
    },
  ];
}

function sentenceAround(text: string, from: number, to: number, start: number, end: number): [number, number] {
  let sentenceStart = start;
  let sentenceEnd = end;
  for (const match of text.slice(start, end).matchAll(SENTENCE_END)) {
    const at = start + match.index + match[0].length;
    if (at <= from) sentenceStart = at;
    else if (at >= to) {
      sentenceEnd = at;
      break;
    }
  }
  return [sentenceStart, sentenceEnd];
}

function tieQuotes(tie: StoryGuideTie): Extract<StoryGuideAnchor, { q: string }>[] {
  return [tie.at, ...tie.quotes].filter((anchor): anchor is Extract<StoryGuideAnchor, { q: string }> => 'q' in anchor);
}

function tieLabel(tie: StoryGuideTie): string {
  const quote = tieQuotes(tie)[0];
  return `${tie.a} ${tie.type} ${tie.b}${quote ? ` (s${quote.s}: "${clip(quote.q, 60)}")` : ''}`;
}

/** Where a tie's two ends are named around its quotes: in the sentence, the paragraph, the paragraphs next to it, or not at all. */
export function tieProximity(index: GuideIndex, lexicon: StoryLexicon): Measure[] {
  const { book } = index;
  const apart: string[] = [];
  const pronoun: string[] = [];
  const beside: string[] = [];
  for (const tie of index.guide.ties) {
    const ends = [index.owner.get(tie.a), index.owner.get(tie.b)];
    if (!ends[0] || !ends[1]) continue;
    const sources = ends.map((entity) => wholeWord(alternation(index.names(entity as StoryGuideEntity)), 'u'));
    let best = 0;
    for (const quote of tieQuotes(tie)) {
      const text = foldApostrophes(book.text(quote.s));
      const paragraphs = book.paragraphs(quote.s);
      const at = paragraphs.findIndex(([start, end]) => start <= quote.o && quote.o < end);
      if (at < 0) continue;
      const [start, end] = paragraphs[at];
      const named = (from: number, to: number) => sources.map((source) => source.test(text.slice(from, to)));
      const [sentenceStart, sentenceEnd] = sentenceAround(text, quote.o, quote.o + quote.q.length, start, end);
      const inSentence = named(sentenceStart, sentenceEnd);
      const inParagraph = named(start, end);
      const around = named(paragraphs[Math.max(0, at - 1)][0], paragraphs[Math.min(paragraphs.length - 1, at + 1)][1]);
      const firstPerson = new RegExp(lexicon.firstPerson.source, 'u').test(text.slice(start, end));
      let level = 0;
      if (inSentence[0] && inSentence[1]) level = 4;
      else if (inParagraph[0] && inParagraph[1]) level = 3;
      else if (around[0] && around[1]) level = 2;
      else if (firstPerson && (around[0] || around[1])) level = 1;
      best = Math.max(best, level);
    }
    if (best === 0) apart.push(tieLabel(tie));
    else if (best === 1) pronoun.push(tieLabel(tie));
    else if (best === 2) beside.push(tieLabel(tie));
  }
  const total = index.guide.ties.length;
  return [
    { id: 'ties.ends-apart', label: 'Ties whose ends are not both named near any quote', value: apart.length, of: total, items: apart },
    {
      id: 'ties.end-by-pronoun',
      label: 'Ties with one end named and a first-person speaker near the quote',
      value: pronoun.length,
      of: total,
      items: pronoun,
    },
    {
      id: 'ties.ends-in-next-paragraph',
      label: 'Ties whose ends meet only across neighbouring paragraphs',
      value: beside.length,
      of: total,
      items: beside,
    },
  ];
}

/** Ties whose ends cannot hold the relation: a place or thing as employer or relative, a person owned, and one pair given clashing ties. */
export function tieKindMeasures(index: GuideIndex, noise: ReadonlySet<string> = new Set()): Measure[] {
  const noiseEnd: string[] = [];
  const wrongKind: string[] = [];
  const ownsPerson: string[] = [];
  const offRegistry: string[] = [];
  const byPair = new Map<string, StoryGuideTie[]>();
  for (const tie of index.guide.ties) {
    const a = index.owner.get(tie.a);
    const b = index.owner.get(tie.b);
    if (!a || !b) continue;
    const info = storyGuideTieType(tie.type);
    if (info && FAMILY_GROUPS.has(info.group) && (a.kind !== 'character' || b.kind !== 'character')) {
      wrongKind.push(`${tieLabel(tie)}: a ${a.kind !== 'character' ? a.kind : b.kind} as a relative`);
    } else if ((tie.type === 'works_for' || tie.type === 'teaches') && b.kind !== 'character' && b.kind !== 'group') {
      wrongKind.push(`${tieLabel(tie)}: ${tie.type === 'works_for' ? 'the employer' : 'the one taught'} is a ${b.kind}`);
    } else if (info && (!info.from.includes(a.kind) || !info.to.includes(b.kind))) {
      offRegistry.push(`${tieLabel(tie)}: ${a.kind} to ${b.kind}`);
    }
    if (tie.type === 'owns' && b.kind === 'character') ownsPerson.push(tieLabel(tie));
    const barely = [a, b].filter((entity) => noise.has(entity.key));
    if (barely.length > 0) noiseEnd.push(`${tieLabel(tie)}: ${barely.map((entity) => entity.key).join(' and ')}`);
    const pair = [a.key, b.key].sort().join(' & ');
    byPair.set(pair, [...(byPair.get(pair) ?? []), tie]);
  }
  const clashes: string[] = [];
  for (const [pair, ties] of byPair) {
    const family = new Set(
      ties.filter((tie) => storyGuideTieType(tie.type)?.group === 'family' && tie.type !== 'relative_of').map((tie) => tie.type),
    );
    const reasons: string[] = [];
    const exclusive = [...family].filter((type) => type !== 'betrothed_to' && type !== 'spouse_of');
    if (exclusive.length > 1 || (exclusive.length === 1 && family.size > 1)) reasons.push(`family ties ${[...family].join(' and ')}`);
    for (const tie of ties) {
      const info = storyGuideTieType(tie.type);
      if (!info || info.symmetric) continue;
      const ownerA = index.owner.get(tie.a)?.key;
      if (
        ties.some((other) => other !== tie && other.type === tie.type && index.owner.get(other.b)?.key === ownerA) &&
        !reasons.includes(`${tie.type} both ways`) &&
        tie.type !== 'loves'
      ) {
        reasons.push(`${tie.type} both ways`);
      }
    }
    if (reasons.length > 0) clashes.push(`${pair}: ${reasons.join('; ')}`);
  }
  const total = index.guide.ties.length;
  return [
    {
      id: 'ties.place-or-thing-as-employer-or-relative',
      label: 'Ties with a place or thing as employer or relative',
      value: wrongKind.length,
      of: total,
      items: wrongKind,
    },
    { id: 'ties.owns-a-person', label: 'Ties where a person is owned', value: ownsPerson.length, of: total, items: ownsPerson },
    { id: 'ties.clashing-pair', label: 'Pairs given clashing ties', value: clashes.length, items: clashes },
    { id: 'ties.with-noise-end', label: 'Ties with a suspected-noise character at an end', value: noiseEnd.length, of: total, items: noiseEnd },
    {
      id: 'ties.kinds-off-registry',
      label: 'Ties whose kinds the tie type does not allow',
      value: offRegistry.length,
      of: total,
      items: offRegistry,
    },
  ];
}

/** Ties whose direction or type a possessive in their own quote contradicts ("Murray, my orderly" under "x works_for Murray"). */
export function tieDirection(index: GuideIndex, patterns: EvalLexicon | null): Measure {
  const items: string[] = [];
  if (patterns) {
    for (const tie of index.guide.ties) {
      const a = index.owner.get(tie.a);
      const b = index.owner.get(tie.b);
      const info = storyGuideTieType(tie.type);
      if (!a || !b || !info) continue;
      const quotes = tieQuotes(tie).map((quote) => foldApostrophes(quote.q));
      const match = (entity: StoryGuideEntity, pattern: (name: string) => string) => {
        const source = pattern(`(?:${alternation(index.names(entity))})`);
        for (const quote of quotes) {
          const found = new RegExp(source, 'u').exec(quote);
          if (found) return found;
        }
        return null;
      };
      let reason: string | null = null;
      if (tie.type === 'works_for' || tie.type === 'teaches' || tie.type === 'owns') {
        const possessed = match(b, patterns.possessed);
        const role = (possessed?.groups?.role ?? possessed?.groups?.role2 ?? '').toLowerCase();
        if (
          possessed &&
          tie.type !== 'owns' &&
          !patterns.superiorRoles.has(role) &&
          !patterns.parentRoles.has(role) &&
          !patterns.childRoles.has(role)
        ) {
          reason = `the quote makes ${b.key} someone's ${role}, yet the tie has ${a.key} serving ${b.key}`;
        }
        if (!reason && tie.type === 'owns' && match(b, patterns.possessor))
          reason = `the quote makes ${b.key} the owner, yet the tie has ${b.key} owned`;
      }
      if (!reason && info.group === 'family') {
        const parentIsB = match(b, patterns.hasChild);
        const parentIsA = match(a, patterns.hasChild);
        if (tie.type === 'parent_of' && parentIsB && !parentIsA) reason = `the quote gives ${b.key} a child, yet the tie makes ${b.key} the child`;
        else if (tie.type !== 'parent_of' && (parentIsA || parentIsB))
          reason = `the quote gives ${parentIsA ? a.key : b.key} a child, yet the tie says ${tie.type}`;
      }
      if (reason) items.push(`${tieLabel(tie)}: ${reason}`);
    }
  }
  return {
    id: 'ties.direction-against-possessive',
    label: 'Ties a possessive in the quote contradicts',
    value: items.length,
    of: index.guide.ties.length,
    items,
  };
}

export interface Statement {
  what: 'line' | 'profile' | 'summary';
  /** The entity or join key it belongs to; null for a summary. */
  owner: string | null;
  text: string;
  /** The whole-book position it holds from. */
  position: number;
  section: number;
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…]["”’)]?)\s+(?=["“‘(]?\p{Lu})/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Every line, every profile sentence and every summary, each once per owner at the earliest place it holds from. */
export function statements(index: GuideIndex): Statement[] {
  const { guide, book } = index;
  const byKey = new Map<string, Statement>();
  const add = (what: Statement['what'], owner: string | null, line: StoryGuideLine, pieces: string[]) => {
    const position = book.position(line.through);
    for (const text of pieces) {
      const key = `${what}|${owner}|${text}`;
      const held = byKey.get(key);
      if (!held || position < held.position) byKey.set(key, { what, owner, text, position, section: line.through.s });
    }
  };
  for (const entity of guide.entities) {
    for (const holder of [entity, ...entity.joins]) {
      for (const line of holder.lines) add('line', holder.key, line, [line.text]);
      for (const profile of holder.profiles ?? []) add('profile', holder.key, profile, sentences(profile.text));
    }
  }
  for (const summary of guide.summaries ?? []) add('summary', null, summary, [summary.text]);
  return [...byKey.values()];
}

export interface StatementCheck {
  statement: Statement;
  /** Names and words whose first place in the book is after the statement's position. */
  later: { term: string; first: number }[];
  /** Names and quoted words the book never has. */
  absent: string[];
  /** How many names and quoted words were checked. */
  terms: number;
}

function sentenceInitial(text: string, at: number): boolean {
  return at === 0 || /(?:[.!?…:;]["”’)]?\s+|["“‘(]\s*)$/u.test(text.slice(0, at));
}

/**
 * What a statement names, checked against the book: guide names, other capitalised words and
 * quoted words, each with where the book first has it. A character's name is compared exactly;
 * other words may take an ending. A capitalised word that opens a sentence is checked only when it
 * is a guide name.
 */
export function checkStatement(
  statement: Statement,
  index: GuideIndex,
  lexicon: StoryLexicon,
  guideNames: RegExp | null,
  characterNames: ReadonlySet<string> = index.characterNames(),
): StatementCheck {
  const { book } = index;
  const text = foldApostrophes(statement.text);
  const terms = new Map<string, number | null>();
  const taken: [number, number][] = [];
  if (guideNames) {
    for (const match of text.matchAll(guideNames)) {
      taken.push([match.index, match.index + match[0].length]);
      terms.set(match[0], characterNames.has(match[0]) ? book.first(match[0]) : book.firstLoose(match[0]));
    }
  }
  for (const run of text.matchAll(new RegExp(lexicon.run.source, 'gu'))) {
    let offset = run.index;
    for (const piece of run[0].split(' ')) {
      const at = offset;
      offset += piece.length + 1;
      const word = piece.replace(/'s?$/u, '').replace(/[.,]$/u, '');
      if (word.length < 2 || taken.some(([start, end]) => at < end && at + piece.length > start)) continue;
      const lower = word.toLowerCase();
      if (lexicon.pronouns.has(lower) || lexicon.pronounRuns.has(word) || lexicon.titles.has(lower) || lexicon.honorifics.has(lower)) continue;
      if (sentenceInitial(text, at)) continue;
      let first = book.firstLoose(word);
      if (first === null)
        first = book.find(`${NOT_WORD_BEFORE}${escapeRegExp(word.length > 4 ? word.slice(0, -1) : word)}`, 'u')[0]?.position ?? null;
      if (first === null && book.first(lower) !== null) continue;
      terms.set(word, first);
    }
  }
  for (const quoted of text.matchAll(QUOTED)) {
    const phrase = (quoted[1] ?? quoted[2] ?? quoted[3] ?? '').replace(/[.,;:!?…]+$/u, '').trim();
    if (phrase.length < 3 || terms.has(phrase)) continue;
    terms.set(`"${phrase}"`, book.first(phrase, true));
  }
  const later: StatementCheck['later'] = [];
  const absent: string[] = [];
  for (const [term, first] of terms) {
    if (first === null) absent.push(term);
    else if (first >= statement.position) later.push({ term, first });
  }
  return { statement, later, absent, terms: terms.size };
}

function statementLabel(statement: Statement): string {
  return `${statement.what} at s${statement.section}${statement.owner ? ` of ${statement.owner}` : ''} "${clip(statement.text, 80)}"`;
}

/** The spoiler check and the grounding share, from one pass over the statements. */
export function statementMeasures(index: GuideIndex, lexicon: StoryLexicon): Measure[] {
  const source = alternation(index.allNames().filter((name) => name.length >= 2));
  const guideNames = source ? wholeWord(source) : null;
  const characterNames = index.characterNames();
  const checks = statements(index).map((statement) => checkStatement(statement, index, lexicon, guideNames, characterNames));
  const spoilers = checks.filter((check) => check.later.length > 0);
  const measures: Measure[] = [
    {
      id: 'spoilers.statements',
      label: 'Lines, profile sentences and summaries naming something the book has only later',
      value: spoilers.length,
      of: checks.length,
      items: spoilers.map(
        (check) =>
          `${statementLabel(check.statement)}: ${check.later.map((later) => `"${later.term}" first at ${index.book.where(later.first)}`).join(', ')}`,
      ),
    },
  ];
  for (const what of ['line', 'profile', 'summary'] as const) {
    const checkable = checks.filter((check) => check.statement.what === what && check.terms > 0);
    const failed = checkable.filter((check) => check.absent.length > 0 || check.later.length > 0);
    measures.push({
      id: `grounding.${what}`,
      label: `Grounded ${what === 'profile' ? 'profile sentences' : what === 'line' ? 'lines' : 'summaries'}: every name and quoted word is in the book by then`,
      value: checkable.length - failed.length,
      of: checkable.length,
      items: failed.map(
        (check) =>
          `${statementLabel(check.statement)}: ${[...check.absent.map((term) => `${term} never in the book`), ...check.later.map((later) => `"${later.term}" only later`)].join(', ')}`,
      ),
    });
  }
  const unchecked = checks.filter((check) => check.terms === 0 && check.statement.what !== 'summary').length;
  measures.push({
    id: 'grounding.nothing-to-check',
    label: 'Lines and profile sentences with no name or quoted word to check',
    value: unchecked,
    of: checks.length,
    items: [],
  });
  return measures;
}

function anchorState(book: EvalBook, anchor: StoryGuideAnchor): 'ok' | 'moved' | 'lost' {
  if (!book.has(anchor.s)) return 'lost';
  if ('end' in anchor) return 'ok';
  const text = book.text(anchor.s);
  if (text.slice(anchor.o, anchor.o + anchor.q.length) === anchor.q) return 'ok';
  return text.includes(anchor.q) ? 'moved' : 'lost';
}

/**
 * Anchors, tie ends, keys, empty texts, summaries per section, and where each character's profiles fall behind.
 * A section in `noSummary` is one no summary is expected for.
 */
export function structureMeasures(index: GuideIndex, noSummary: ReadonlySet<number> = new Set()): Measure[] {
  const { guide, book } = index;
  const lost: string[] = [];
  const moved: string[] = [];
  let anchors = 0;
  const check = (where: string, anchor: StoryGuideAnchor) => {
    anchors++;
    const state = anchorState(book, anchor);
    const shown = `${where} at s${anchor.s}${'q' in anchor ? ` "${clip(anchor.q, 50)}"` : ' end'}`;
    if (state === 'lost') lost.push(shown);
    else if (state === 'moved') moved.push(shown);
  };
  const empty: string[] = [];
  const keys = new Map<string, number>();
  for (const entity of guide.entities) {
    keys.set(entity.key, (keys.get(entity.key) ?? 0) + 1);
    for (const holder of [entity, ...entity.joins]) {
      if (holder !== entity) keys.set(holder.key, (keys.get(holder.key) ?? 0) + 1);
      for (const name of holder.names) check(`name "${name.text}" of ${holder.key}`, name.at);
      for (const line of holder.lines) {
        check(`line of ${holder.key}`, line.through);
        if (!line.text.trim()) empty.push(`line of ${holder.key} at s${line.through.s}`);
      }
      for (const seen of holder.seen ?? []) check(`mention count of ${holder.key}`, seen.through);
      for (const profile of holder.profiles ?? []) {
        check(`profile of ${holder.key}`, profile.through);
        if (!profile.text.trim()) empty.push(`profile of ${holder.key} at s${profile.through.s}`);
      }
    }
    for (const join of entity.joins) check(`join ${join.key}`, join.at);
  }
  const dangling: string[] = [];
  for (const tie of guide.ties) {
    for (const quote of [tie.at, ...tie.quotes]) check(`tie ${tie.key}`, quote);
    for (const end of [tie.a, tie.b]) if (!index.owner.has(end)) dangling.push(`${tie.key}: no entry "${end}"`);
  }
  const duplicateKeys = [...keys].filter(([, count]) => count > 1).map(([key, count]) => `${key} x${count}`);

  const perSection = new Map<number, number>();
  for (const summary of guide.summaries ?? []) {
    check('summary', summary.through);
    if (!summary.text.trim()) empty.push(`summary at s${summary.through.s}`);
    perSection.set(summary.through.s, (perSection.get(summary.through.s) ?? 0) + 1);
  }
  const summaryIssues: string[] = [];
  for (const section of guide.sections) {
    const count = perSection.get(section.s) ?? 0;
    if (count === 0 && !noSummary.has(section.s)) summaryIssues.push(`s${section.s} "${clip(section.title ?? '', 40)}" has no summary`);
  }
  for (const s of perSection.keys())
    if (!guide.sections.some((section) => section.s === s)) summaryIssues.push(`a summary at s${s}, which is not a section of the guide`);

  const none: string[] = [];
  const behind: string[] = [];
  let characters = 0;
  for (const entity of guide.entities) {
    if (entity.kind !== 'character') continue;
    characters++;
    const lines = [entity, ...entity.joins].flatMap((holder) => holder.lines);
    const profiles = [entity, ...entity.joins].flatMap((holder) => holder.profiles ?? []);
    if (lines.length === 0 && profiles.length === 0) {
      none.push(`${entity.key}: no line and no profile`);
      continue;
    }
    if (profiles.length === 0) {
      none.push(`${entity.key}: ${lines.length} line${lines.length === 1 ? '' : 's'}, no profile`);
      continue;
    }
    const firstLine = Math.min(...lines.map((line) => line.through.s), Number.POSITIVE_INFINITY);
    const lastLine = Math.max(...lines.map((line) => line.through.s), Number.NEGATIVE_INFINITY);
    const firstProfile = Math.min(...profiles.map((profile) => profile.through.s));
    const lastProfile = Math.max(...profiles.map((profile) => profile.through.s));
    const names = index.names(entity);
    const laterSections = book.order.filter((s) => s > lastProfile && book.mentions(names, s).length >= 3);
    const gaps: string[] = [];
    if (firstProfile > firstLine) gaps.push(`first line at s${firstLine}, first profile at s${firstProfile}`);
    if (lastLine > lastProfile) gaps.push(`lines change until s${lastLine}, last profile at s${lastProfile}`);
    if (laterSections.length > 0)
      gaps.push(`named 3 or more times in ${laterSections.map((s) => `s${s}`).join(', ')} after the last profile at s${lastProfile}`);
    if (gaps.length > 0) behind.push(`${entity.key}: ${gaps.join('; ')}`);
  }
  return [
    { id: 'structure.anchors-lost', label: 'Anchors whose quote is not in their section', value: lost.length, of: anchors, items: lost },
    {
      id: 'structure.anchors-moved',
      label: 'Anchors whose quote is in the section at another offset',
      value: moved.length,
      of: anchors,
      items: moved,
    },
    { id: 'structure.dangling-tie-ends', label: 'Tie ends that are no entry', value: dangling.length, items: dangling },
    { id: 'structure.duplicate-keys', label: 'Keys used more than once', value: duplicateKeys.length, items: duplicateKeys },
    { id: 'structure.empty-texts', label: 'Empty lines, profiles or summaries', value: empty.length, items: empty },
    {
      id: 'structure.summary-per-section',
      label: 'Sections without a summary, and stray summaries',
      value: summaryIssues.length,
      of: guide.sections.length,
      items: summaryIssues,
    },
    { id: 'structure.characters-without-profile', label: 'Characters with no profile', value: none.length, of: characters, items: none },
    {
      id: 'structure.profiles-behind',
      label: 'Characters whose profiles fall behind their lines or mentions',
      value: behind.length,
      of: characters,
      items: behind,
    },
  ];
}

export interface ScoreInput {
  guide: StoryGuidePayloadV1;
  /** The whole book; only the sections the guide lists are read, so a contents page cannot count as a first mention. */
  sections: readonly EvalSection[];
  reference?: readonly ReferenceTie[];
  /** A non-fiction hand reference, read only for a non-fiction guide; its ties stand in for `reference` when that is not given. */
  nonFiction?: NonFictionReference;
}

/** Measures that read a story's shape (speech, family, a narrator) and say nothing about a non-fiction guide. */
const FICTION_ONLY_MEASURES: ReadonlySet<string> = new Set([
  'cast.parent-child-fusion',
  'cast.noise.character',
  'cast.noise.character.shown',
  'ties.end-by-pronoun',
  'ties.place-or-thing-as-employer-or-relative',
  'ties.owns-a-person',
  'ties.clashing-pair',
  'ties.with-noise-end',
  'ties.direction-against-possessive',
  'structure.characters-without-profile',
]);

export function scoreGuide(input: ScoreInput): ScoreCard {
  const { guide } = input;
  if (guide.variant === 'nonfiction') return scoreNonFictionGuide(input);
  return scoreStoryGuide(input);
}

function scoreNonFictionGuide(input: ScoreInput): ScoreCard {
  const reference = input.reference ?? input.nonFiction?.ties;
  const book = evalBook(input);
  const index = new GuideIndex(input.guide, book);
  const matter = new Set(matterSections(index, book).keys());
  const story = scoreStoryGuide({ ...input, reference: reference && reference.length > 0 ? reference : undefined }, matter);
  return {
    title: story.title.replace(/^Story guide score card/u, 'Non-fiction guide score card'),
    measures: [...story.measures.filter((measure) => !FICTION_ONLY_MEASURES.has(measure.id)), ...nonFictionMeasures(index, book, input.nonFiction)],
  };
}

function evalBook(input: ScoreInput): EvalBook {
  const covered = new Set(input.guide.sections.map((section) => section.s));
  return new EvalBook(covered.size > 0 ? input.sections.filter((section) => covered.has(section.index)) : input.sections);
}

function scoreStoryGuide(input: ScoreInput, noSummary: ReadonlySet<number> = new Set()): ScoreCard {
  const { guide } = input;
  const lexicon = storyLexicon(guide.language);
  const patterns = evalLexicon(guide.language);
  const book = evalBook(input);
  const index = new GuideIndex(guide, book);
  const models = Object.entries(guide.models ?? {})
    .map(([slot, model]) => `${slot} ${model}`)
    .join(', ');
  const { keys: noiseKeys, ...noise } = noiseSuspects(index, lexicon);
  const measures: Measure[] = [
    ...castSize(guide),
    ...duplicateMeasures(index, lexicon),
    ...joinMeasures(index, lexicon, patterns),
    fusionSuspects(index, patterns),
    noise,
    ...minorMeasures(index, lexicon, noiseKeys, input.reference),
    ...(input.reference ? referenceMeasures(index, lexicon, input.reference) : []),
    { id: 'ties.count', label: 'Ties', value: guide.ties.length, items: [] },
    ...tieProximity(index, lexicon),
    ...tieKindMeasures(index, noiseKeys),
    tieDirection(index, patterns),
    ...statementMeasures(index, lexicon),
    ...structureMeasures(index, noSummary),
  ];
  const notes = patterns ? '' : ` (no evaluation patterns for "${guide.language}": the fusion, possessive and list checks are skipped)`;
  return { title: `Story guide score card: pipeline ${guide.pipeline}, language ${guide.language}, models ${models || 'unknown'}${notes}`, measures };
}

/** The card as text: one line per measure, then the items behind it, at most `maxItems` each. */
export function renderScoreCard(card: ScoreCard, maxItems = 12): string {
  const out: string[] = [card.title, ''];
  const width = Math.max(...card.measures.map((measure) => measure.id.length));
  for (const measure of card.measures) {
    const value = measure.of === undefined ? `${measure.value}` : `${measure.value}/${measure.of} (${share(measure.value, measure.of)})`;
    out.push(`${measure.id.padEnd(width)}  ${value.padEnd(14)}  ${measure.label.trim()}`);
  }
  for (const measure of card.measures) {
    if (measure.items.length === 0) continue;
    out.push('', `${measure.id}: ${measure.value}${measure.of === undefined ? '' : ` of ${measure.of}`}`);
    for (const item of measure.items.slice(0, maxItems)) out.push(`  - ${item}`);
    if (measure.items.length > maxItems) out.push(`  (+${measure.items.length - maxItems} more)`);
  }
  return `${out.join('\n')}\n`;
}
