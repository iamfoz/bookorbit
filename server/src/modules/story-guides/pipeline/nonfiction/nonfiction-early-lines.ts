import type { StoryGuideAnchor, StoryGuideEntity, StoryGuideJoin, StoryGuideLine, StoryGuidePayloadV1 } from '@bookorbit/types';

import { StoryAnchors } from '../anchors';
import type { AssembleInput, AssemblePlaced } from '../assemble-step';
import { isPlaceholder, linesUnits, type LineNames } from '../lines-step';
import { WORD_CHAR, nameComparison, nameKey, namePattern, splitWords } from '../name-text';
import type { StoryMergeResult } from '../story-guide.types';
import type { TextStepResult } from '../text-step';
import { nonFictionLexicon } from './nonfiction-lexicon';
import {
  NON_FICTION_LINE_MAX_WORDS,
  capitalised,
  cleanNonFictionLine,
  lineKey,
  nonFictionLaterNames,
  nonFictionLineProblem,
  trimNonFictionLine,
  vagueLineWords,
  withMissingForms,
  withoutWorkingNote,
  workingNoteWords,
  type NonFictionLineDropReason,
} from './nonfiction-lines-step';

/** What the names step said an entity is, at the end of the passage it said it of. */
export interface EarlyLine {
  entity: number;
  passage: string;
  text: string;
}

export interface EarlyLines {
  added: EarlyLine[];
  refused: (EarlyLine & { reason: NonFictionLineDropReason | 'placeholder'; detail: string })[];
  /** Unit lines left out because they only repeat the early line before them. */
  repeated: number;
}

/** The text with its passages as the parts of its chapters, so that what is worked out for a part's end is worked out for a passage's. */
export function passagesAsParts(text: TextStepResult): TextStepResult {
  const chapters = text.chapters.map((chapter) => ({
    ...chapter,
    parts: text.passages.filter((passage) => passage.chapter === chapter.number).map(({ start, end }, index) => ({ part: index + 1, start, end })),
  }));
  return { ...text, chapters };
}

/**
 * The same text for anchors alone: a chapter with another after it in its section gets a part that
 * holds nothing, so that its last passage ends at its own last words and not with the section.
 */
function endingWithChapters(text: TextStepResult): TextStepResult {
  const chapters = text.chapters.map((chapter) => {
    const last = !text.chapters.some((other) => other.s === chapter.s && other.start >= chapter.end && other.number !== chapter.number);
    return last ? chapter : { ...chapter, parts: [...chapter.parts, { part: chapter.parts.length + 1, start: chapter.end, end: chapter.end }] };
  });
  return { ...text, chapters };
}

/** One of the book's names; its pattern and where the text first holds it are worked out when a line first needs them. */
interface KnownName {
  text: string;
  words: string[];
  /** The index of the first passage that lists it. */
  listed: number;
  pattern?: RegExp;
  /** The index of the first passage that holds it in any case. */
  printed?: number;
}

/** Everywhere in a line a name could start. */
const NAME_START = new RegExp(`(?<!${WORD_CHAR})\\S`, 'gu');

const OPENING_LETTERS = 8;
/** An ending can change a name's last letters: a doubled "gy" is written "ggy". */
const ENDING_LETTERS = 2;

/** What a name or a stretch of a line opens with, folded and without accents: only names that open as some word of a line does are looked for in it. */
function openingOf(text: string): string {
  const plain = text
    .slice(0, 2 * OPENING_LETTERS)
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  return plain.slice(0, OPENING_LETTERS).toLowerCase();
}

/**
 * The names a line written at the end of a passage must not use, as `nonFictionLaterNames` has them
 * for a unit's end. That takes every name through all the text read so far, which is too slow for
 * each passage of a long book; here only the names the line holds are worked out, with every entry
 * that has all the words of one of them, as a longer name read before may be what makes it known.
 */
export function passageLaterNames(
  text: TextStepResult,
  merge: StoryMergeResult,
  language: string | null,
): (line: string, passage: string) => LineNames {
  const lexicon = nonFictionLexicon(language).story;
  const canonical = !!lexicon.canonicalNameMatches;
  const { unitOf } = linesUnits(text);
  const byKey = new Map<string, KnownName>();
  const byWord = new Map<string, Set<number>>();
  const byOpening = new Map<string, KnownName[]>();
  for (const entity of merge.entities) {
    for (const name of entity.names) {
      const key = lineKey(name.text, lexicon);
      const words = key.split(' ');
      const listed = unitOf.get(name.at.passage)!;
      const known = byKey.get(key);
      if (known) known.listed = Math.min(known.listed, listed);
      else {
        const added: KnownName = { text: name.text, words, listed };
        const spelled = nameComparison(name.text, canonical);
        const opening = openingOf(spelled.slice(0, Math.max(1, spelled.length - ENDING_LETTERS)));
        byKey.set(key, added);
        byOpening.set(opening, [...(byOpening.get(opening) ?? []), added]);
      }
      for (const word of words) byWord.set(word, (byWord.get(word) ?? new Set()).add(entity.id));
    }
  }
  const patternOf = (name: KnownName) => (name.pattern ??= namePattern(name.text, lexicon.nameInflection, 'iu', lexicon.canonicalNameMatches));
  const printedIn = (name: KnownName) => {
    if (name.printed === undefined) {
      const passage = text.passages.find((item) => patternOf(name).test(nameComparison(item.text, canonical)));
      name.printed = passage ? unitOf.get(passage.id)! : Infinity;
    }
    return name.printed;
  };
  return (line, passage) => {
    const index = unitOf.get(passage)!;
    const folded = nameComparison(line, canonical);
    const openings = new Set<string>();
    for (const { index: start } of folded.matchAll(NAME_START)) {
      const opening = openingOf(folded.slice(start));
      for (let length = 1; length <= opening.length; length++) openings.add(opening.slice(0, length));
    }
    const held = [...openings]
      .flatMap((opening) => byOpening.get(opening) ?? [])
      .filter((name) => name.listed > index && patternOf(name).test(folded) && printedIn(name) > index);
    if (held.length === 0) return { later: [], visible: [], lexicon };
    const near = new Set(held.flatMap(({ words }) => [...byWord.get(words[0])!].filter((id) => words.every((word) => byWord.get(word)!.has(id)))));
    return nonFictionLaterNames(index, text, { ...merge, entities: merge.entities.filter(({ id }) => near.has(id)) }, lexicon, language);
  };
}

function sameWords(a: string, b: string): boolean {
  const plain = (text: string) =>
    text
      .trim()
      .replace(/[.\u3002]$/u, '')
      .toLocaleLowerCase();
  return plain(a) === plain(b);
}

/**
 * Gives each entry a line from the end of the first passage that says what it is, where its own
 * first line would hold only from the end of the chapter or part: until then a reader at the place
 * itself sees a bare name. The words are those the names step wrote from that passage alone, and
 * they pass the checks of a line, names met later being those met after the passage. An entry whose
 * line holds by then needs none, nor does a member from its join on, nor an entry joined by then by
 * one that has a line. A unit's line that only repeats the early one is left out, but not where the
 * entry's profile was written at the same end: a reader's correction of the line there is what
 * corrects the profile.
 */
export function addEarlyLines(
  payload: StoryGuidePayloadV1,
  input: Pick<AssembleInput, 'text' | 'raw' | 'merge' | 'review' | 'language'>,
  placed: AssemblePlaced,
  order: (a: StoryGuideAnchor, b: StoryGuideAnchor) => number,
): EarlyLines {
  const { merge, review, language } = input;
  const text = passagesAsParts(input.text);
  const anchors = new StoryAnchors(endingWithChapters(text), input.raw);
  const laterNames = passageLaterNames(text, merge, language);
  const check = { vague: vagueLineWords(language), workingNote: workingNoteWords(language) };
  const passages = new Map(text.passages.map((passage, index) => [passage.id, { passage, index }]));
  const ends = new Map<string, StoryGuideAnchor | null>();
  for (const { number } of text.chapters) {
    text.passages
      .filter((passage) => passage.chapter === number)
      .forEach((passage, index) => ends.set(passage.id, anchors.through({ chapter: number, part: index + 1 })));
  }
  const holders = new Map<string, StoryGuideEntity | StoryGuideJoin>(
    payload.entities.flatMap((entity) => [entity, ...entity.joins]).map((holder) => [holder.key, holder]),
  );
  const holderOf = (id: number) => holders.get(placed.keyOf(id) ?? '');
  const joinedIn = new Map(review.joins.map((join) => [join.member, passages.get(join.at.passage)!.index]));
  const result: EarlyLines = { added: [], refused: [], repeated: 0 };

  const problem = (line: string, names: LineNames, entity: number) => {
    if (!line || isPlaceholder(line, names.lexicon)) return { reason: 'placeholder' as const, detail: 'says nothing' };
    const { name, names: own } = merge.entities[entity];
    const key = nameKey(line);
    return nonFictionLineProblem(line, names, { ...check, row: { name: own.some((item) => item.key === key) ? line : name } });
  };
  const earlyLine = (entity: number, holds: (passage: number, end: StoryGuideAnchor) => boolean): void => {
    const holder = holderOf(entity);
    if (!holder) return;
    for (const what of merge.entities[entity].what) {
      const end = ends.get(what.passage);
      if (!end) continue;
      if ((holder.lines[0] && order(holder.lines[0].through, end) <= 0) || holds(passages.get(what.passage)!.index, end)) return;
      const clean = withoutWorkingNote(cleanNonFictionLine(what.text), check.workingNote);
      const names = withMissingForms(laterNames(clean, what.passage), language);
      const line = splitWords(clean).length > NON_FICTION_LINE_MAX_WORDS ? (trimNonFictionLine(clean, names) ?? clean) : clean;
      const text = capitalised(line);
      const failed = problem(text, names, entity);
      if (failed) {
        result.refused.push({ entity, passage: what.passage, text: what.text, ...failed });
        continue;
      }
      const early: StoryGuideLine = { through: end, text };
      const next = holder.lines[0];
      const repeats = next && sameWords(next.text, text) && !holder.profiles?.some((profile) => order(profile.through, next.through) === 0);
      if (repeats) result.repeated++;
      holder.lines = [early, ...holder.lines.slice(repeats ? 1 : 0)];
      result.added.push({ entity, passage: what.passage, text });
      return;
    }
  };
  for (const cast of review.cast) {
    const members = cast.members.filter((id) => id !== cast.id && joinedIn.has(id));
    for (const id of members) earlyLine(id, (passage) => joinedIn.get(id)! <= passage);
    const held = members.flatMap((id) => (holderOf(id)?.lines ?? []).slice(0, 1).map((line) => ({ from: joinedIn.get(id)!, line })));
    earlyLine(cast.id, (passage, end) => held.some(({ from, line }) => from <= passage && order(line.through, end) <= 0));
  }
  return result;
}
