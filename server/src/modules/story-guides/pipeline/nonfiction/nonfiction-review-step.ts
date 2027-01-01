import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import { AiUnitSkipped, type AiStep, type AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { aiErrorCode } from '../../../ai-jobs/ai-jobs.ports';
import { askForJson } from '../json-reply';
import { entityKind } from '../merge-step';
import { nameKey, namesConflict, ownWords } from '../name-text';
import {
  REVIEW_CONTEXT_TOKENS,
  REVIEW_MAX_OUTPUT_TOKENS,
  REVIEW_SCHEMA,
  applyReview,
  firstSighting,
  readReviewAnswer,
  reviewBatches,
  reviewGroups,
  reviewLine,
} from '../review-step';
import { mergeResult, passageOrder, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryCastEntity, StoryJoin, StoryMergeResult, StoryMergedEntity, StoryReviewGroup, StoryReviewResult } from '../story-guide.types';
import type { TextStepResult } from '../text-step';
import { nonFictionCastLexicon, withTitleForms, type NonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { wordBesidePhrase, writtenAloneIn, type NonFictionCastMergeResult } from './nonfiction-merge-step';
import { closeSpelling, descriptionsAgree, kinIn, ofAPlace, sameFirstName, twoLetterSpelling } from './nonfiction-namesakes';
import { IDEA_LIKE_SUBKINDS, isIdeaLike, type NonFictionApartPair } from './nonfiction.types';

/** Any change to it bumps the step's version. */
export const NON_FICTION_REVIEW_SYSTEM =
  'Below is the reference list of one non-fiction book, found passage by passage, so the same person, body, work or idea can appear as ' +
  'several entries. Each line is: id | name | other names | kind | chapters it appears in | what it is where it first appears. ' +
  'The kind "idea" covers concepts, terms, substances and apparatus.\n' +
  'Group the entries that are the same one. Join two entries only when their names show it: a surname and a full name of one person, a ' +
  'work under a short and a long title, an organisation under its name and its usual short form, one term in two spellings. Two people ' +
  'who share a surname are different people unless the descriptions say they are one. A person is never the same entry as a work they ' +
  'wrote, a school of thought named after them, an organisation they lead or an idea they hold. A term and a wider or narrower term are ' +
  'different entries, and so are a concept and one example of it. Two ideas that the book sets against each other are different entries. ' +
  'Do not use what you know about the subject from elsewhere; use only these lines.\n' +
  'For each group give its ids and "from": the first chapter in which the later entry appears.\n' +
  'List only matches. Each group must contain at least two different ids from the list. Use each id at most once in the entire answer. ' +
  'Most entries have no match. Leave them out. If nothing matches, return {"groups": []}. Close the JSON after the last group and stop.\n' +
  'Answer with JSON only, in this shape: {"groups": [{"ids": [1, 2], "from": 3}]}';

/** A cautious estimate, so a batch never overflows the context. */
const CHARS_PER_TOKEN = 3;

/** A list this long with no match at all is an answer that was not worked out. */
export const EMPTY_ANSWER_ROWS = 100;
/** The size of a batch when a list is asked for again in parts: a few hundred rows. */
export const RETRY_BATCH_CHARS = 30_000;

/**
 * The merge with every concept, term, substance and piece of apparatus under one kind. Passages file
 * one thing now as this and now as that, and the story review joins only within a kind.
 */
function oneIdeaKind(merge: StoryMergeResult): StoryMergeResult {
  const subkinds = (merge as Partial<NonFictionCastMergeResult>).subkinds ?? {};
  const refiled = (entity: StoryMergedEntity) => IDEA_LIKE_SUBKINDS.has(subkinds[entity.id]) && entityKind(entity) !== 'idea';
  if (!merge.entities.some(refiled)) return merge;
  const asIdea = (entity: StoryMergedEntity) => ({ ...entity, kinds: entity.kinds.map((item) => ({ ...item, kind: 'idea' as const })) });
  return { ...merge, entities: merge.entities.map((entity) => (refiled(entity) ? asIdea(entity) : entity)) };
}

/** The merge under the names the book writes, which the story review compares, where the cast shows a longer one. */
function plainMerge(merge: StoryMergeResult): StoryMergeResult {
  const plain = (merge as Partial<NonFictionCastMergeResult>).plainNames ?? {};
  if (Object.keys(plain).length === 0) return merge;
  return { ...merge, entities: merge.entities.map((entity) => ({ ...entity, name: plain[entity.id] ?? entity.name })) };
}

/** The merge with each title of a person in the form the lexicon knows, so that "Prof. Marsh" is held against "Mrs. Marsh" as "Professor Marsh" is. */
function usualTitles(merge: StoryMergeResult, cast: NonFictionCastLexicon): StoryMergeResult {
  if (cast.titleForms.size === 0) return merge;
  const usual = (name: string) =>
    name
      .split(/(\s+)/u)
      .map((word) => cast.titleForms.get(nameKey(word)) ?? word)
      .join('');
  const entities = merge.entities.map((entity) =>
    entityKind(entity) === 'character'
      ? { ...entity, name: usual(entity.name), names: entity.names.map((name) => ({ ...name, key: usual(name.key) })) }
      : entity,
  );
  return { ...merge, entities };
}

interface ReviewBatch {
  ids: number[];
  request: AiStepRequest;
}

function batches(
  given: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  budget: number,
  lexicon: StoryLexicon,
  keep: (entity: StoryMergedEntity) => boolean = () => true,
): ReviewBatch[] {
  const merge = oneIdeaKind(given);
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const lines = merge.entities.map((entity) => reviewLine(entity, chapterOf));
  return reviewBatches(plainMerge(merge).entities.filter(keep), lines, budget, lexicon).map((ids) => ({
    ids,
    request: {
      system: NON_FICTION_REVIEW_SYSTEM,
      user: ids.map((id) => lines[id]).join('\n'),
      schema: REVIEW_SCHEMA,
      maxOutputTokens: REVIEW_MAX_OUTPUT_TOKENS,
      effort: 'medium',
    },
  }));
}

/** The requests that ask again for entries that were answered with nothing or in groups too large: those of one kind at a time, in smaller parts. */
export function nonFictionReviewRetries(
  ids: readonly number[],
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest[] {
  return retryBatches(ids, merge, text, lexicon).map((batch) => batch.request);
}

function retryBatches(ids: readonly number[], merge: StoryMergeResult, text: Pick<TextStepResult, 'passages'>, lexicon: StoryLexicon): ReviewBatch[] {
  const mine = new Set(ids);
  const kinds = [...new Set(oneIdeaKind(merge).entities.map(entityKind))];
  return kinds
    .flatMap((kind) => batches(merge, text, RETRY_BATCH_CHARS, lexicon, (entity) => mine.has(entity.id) && entityKind(entity) === kind))
    .filter((batch) => batch.ids.length >= 2);
}

/** The requests that review the reference list, one per batch: the story review's lines and batches under the non-fiction prompt. */
export function nonFictionReviewRequests(
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  contextTokens = REVIEW_CONTEXT_TOKENS,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest[] {
  return firstBatches(merge, text, contextTokens, lexicon).map((batch) => batch.request);
}

function firstBatches(merge: StoryMergeResult, text: Pick<TextStepResult, 'passages'>, contextTokens: number, lexicon: StoryLexicon): ReviewBatch[] {
  const budget = (contextTokens - REVIEW_MAX_OUTPUT_TOKENS) * CHARS_PER_TOKEN - NON_FICTION_REVIEW_SYSTEM.length;
  return batches(merge, text, budget, lexicon);
}

/**
 * The answered groups, each dated no later than its later member's first chapter whatever the model
 * answered. The story review reads a later answer as a reveal, which a non-fiction book has none of.
 */
export function nonFictionReviewGroups(
  answered: readonly unknown[],
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
): StoryReviewGroup[] {
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  return reviewGroups(answered, merge, text).map((group) => {
    const from = Math.max(...group.ids.map((id) => chapterOf.get(merge.entities[id].first)!));
    return { ...group, from, modelFrom: group.modelFrom === null ? null : Math.min(group.modelFrom, from) };
  });
}

/** An answer with fewer groups than this is too small to show a pattern. */
export const NEIGHBOUR_MIN_GROUPS = 8;
/** An answer is a walk down the list when more than this share of its groups are runs of neighbouring ids. */
export const NEIGHBOUR_SHARE = 0.5;

function neighbours(ids: readonly number[]): boolean {
  const sorted = [...ids].sort((a, b) => a - b);
  return sorted.every((id, index) => index === 0 || id === sorted[index - 1] + 1);
}

/**
 * Whether an answer pairs off neighbours instead of finding matches: most of its groups are runs of
 * ids that follow one another in the list. Real duplicates are scattered over the book, so only a
 * few of them are neighbours.
 */
export function walksTheList(groups: readonly Pick<StoryReviewGroup, 'ids'>[]): boolean {
  if (groups.length < NEIGHBOUR_MIN_GROUPS) return false;
  return groups.filter((group) => neighbours(group.ids)).length > groups.length * NEIGHBOUR_SHARE;
}

/**
 * The most entries of one group that are read as one person or thing. In recorded answers the entries
 * of one were four at most and the largest group nearly all of one had 6; every group of 8 or more,
 * up to 511, listed what merely stood together.
 */
export const GROUP_MAX = 6;
/** In a short list a group is oversized from this share of the rows on, when it has more than `LISTED_MAX` entries. */
export const GROUP_SHARE = 0.25;
/** Only a group this small says of any two of its entries that they are one, unless the answer is trusted (see `trustedAnswer`). */
export const LISTED_MAX = 4;

/** Whether a group is too large to be one person or thing in several entries, by its size and by its share of the rows it was found in. */
export function oversizedGroup(size: number, rows: number): boolean {
  return size > GROUP_MAX || (size > LISTED_MAX && size > rows * GROUP_SHARE);
}

/** An answer is trusted only with this many groups: fewer show no pattern. */
export const TRUSTED_MIN_GROUPS = 8;
/**
 * An answer is trusted when no more than this share of its groups lists entries one passage has side by side. In recorded
 * answers the share was 0.19 where nearly every match was right, and 0.26 to 0.95 where many were wrong.
 */
export const TRUSTED_SHARE = 0.25;
/** Two words are alike when no more than this share of the longer one's letters differ ("Zealand", "Seland"). */
const ALIKE_SHARE = 1 / 3;
const ALIKE_MIN_LETTERS = 4;

/** Whether one passage has both, so that the names step read two things there. */
function sideBySide(a: Pick<StoryMergedEntity, 'passages'>, b: Pick<StoryMergedEntity, 'passages'>): boolean {
  return a.passages.some((passage) => b.passages.includes(passage));
}

/**
 * Whether an answer finds matches with care, judged by the answer alone: it has enough groups, none of them too
 * large, it does not walk down the list, and few of its groups list things that a passage has side by side. What such
 * an answer lists is believed where the names alone show nothing.
 */
export function trustedAnswer(
  groups: readonly Pick<StoryReviewGroup, 'ids'>[],
  entities: readonly Pick<StoryMergedEntity, 'passages'>[],
  rows: number,
): boolean {
  if (groups.length < TRUSTED_MIN_GROUPS || walksTheList(groups) || groups.some(({ ids }) => oversizedGroup(ids.length, rows))) return false;
  const beside = groups.filter(({ ids }) => ids.some((a, at) => ids.slice(at + 1).some((b) => sideBySide(entities[a], entities[b]))));
  return beside.length <= groups.length * TRUSTED_SHARE;
}

/** The groups of one answer, and how many rows it was asked about. */
export interface NonFictionReviewAnswer {
  groups: readonly unknown[];
  rows: number;
}

export type NonFictionJoinDropReason = 'honorifics-differ' | 'surname-alone' | 'part-of-a-phrase' | 'other-name-alone' | 'namesakes';

/**
 * `given-name`: a passage gave the one the other's name, which is a longer one for people and needs
 * the review to list the two for anything else. `spelling`: a listed pair of people with near
 * spellings whose descriptions agree. `same-words`: a listed pair whose names are the same words, for people in any
 * order. `trusted`: a pair that a trusted answer lists (see `trustedAnswer`).
 */
export type NonFictionJoinReason = 'given-name' | 'spelling' | 'same-words' | 'trusted';

/** `review` for non-fiction, with the model's answer when it was not used and the joins taken back. */
export interface NonFictionCastReviewResult extends StoryReviewResult {
  /** Set when the model's answer was thrown away, with what it looked like. */
  discarded?: { reason: 'neighbouring-ids'; groups: number; runs: number };
  /**
   * Set when a long list was answered with no match at all: how often, in how many parts it was
   * asked for again, and how many of those gave no answer that could be read.
   */
  empty?: { answers: number; retries: number; failed: number };
  /** Set when parts of the list got no answer that could be read: how many. The names alone join their entries. */
  unread?: number;
  /** Set when groups were refused for their size: which of `groups`, of how many rows, and what asking again for their entries gave. */
  oversized?: { groups: { group: number; size: number; rows: number }[]; retries: number; failed: number };
  /** Joins the story review has no rule for, by why they are safe. */
  added: { member: number; into: number; reason: NonFictionJoinReason }[];
  /** Joins taken back: the member stays an entry of its own. */
  undone: { member: number; into: number; reason: NonFictionJoinDropReason }[];
}

/** Two spellings of one person's name: the same words but one, which is long and never the first of several. */
function nearSpelling(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  const differ = a.flatMap((word, at) => (word === b[at] ? [] : [at]));
  return differ.length === 1 && (differ[0] > 0 || a.length === 1) && twoLetterSpelling(a[differ[0]], b[differ[0]]);
}

/** Whether two names are the same words, whatever stands between them: for people in any order ("Khan Kublai", "Kublai Khan"). */
function sameWords(a: string, b: string, person: boolean): boolean {
  const words = (name: string) => nameKey(name).match(/[\p{L}\p{N}'-]+/gu) ?? [];
  const [mine, theirs] = [words(a), words(b)];
  if (mine.length < 2) return false;
  const key = (list: readonly string[]) => (person ? [...list].sort() : list).join(' ');
  return key(mine) === key(theirs);
}

function lettersApart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (const [i, letter] of [...a].entries()) {
    const next = [i + 1];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (letter === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length];
}

/** Whether two names have a longer word in common, in one spelling or in two that are alike. */
function namesAlike(a: string, b: string): boolean {
  const words = (name: string) => (nameKey(name).match(/[\p{L}\p{N}'-]+/gu) ?? []).filter((word) => word.length >= ALIKE_MIN_LETTERS);
  return words(a).some((word) => words(b).some((other) => lettersApart(word, other) <= Math.max(word.length, other.length) * ALIKE_SHARE));
}

interface JoinEvidence {
  lexicon: StoryLexicon;
  chapterOf: ReadonlyMap<string, number>;
  /** Whether the review listed the two together, in a group small enough to say so or in a trusted answer. */
  grouped(a: number, b: number): boolean;
  /** Whether it did, and their descriptions agree or the answer is trusted. */
  borneOut(a: number, b: number): boolean;
  /** Whose relative a description says someone is, and names in it. */
  cast: NonFictionCastLexicon;
  /** The people of the cast with a first name and a surname, by their own words. */
  fullNames: readonly { id: number; words: string[] }[];
}

/** Whether a description of someone called by a first name gives a surname ("Marsh brother"), other than as whose relative they are. */
function saysOf(entity: StoryMergedEntity, surname: string, cast: NonFictionCastLexicon): boolean {
  const relatives = entity.what.flatMap((item) => kinIn(item.text, cast));
  if (relatives.some(({ holder }) => holder.includes(surname))) return false;
  return entity.what.some((item) => (item.text.match(/(?<!\p{L})\p{Lu}[\p{L}'’-]*/gu) ?? []).some((word) => nameKey(word) === surname));
}

/** Whether every word of one name is in another, a first name also in a short form or by its initial ("Will", "W" for "William"). */
function nameWithin(words: readonly string[], others: readonly string[]): boolean {
  const short = (a: string, b: string) => a.startsWith(b) && b.length !== 2;
  return words.every(
    (word, at) =>
      others.some((other) => sameFirstName(word, other) || (at > 0 && closeSpelling(word, other))) ||
      (at < others.length && word.length !== others[at].length && (at === 0 || word.length === 1 || others[at].length === 1)
        ? short(word, others[at]) || short(others[at], word)
        : false),
  );
}

/** Whether passages gave the two one name, of several words where `longer`. */
function sharesName(a: StoryMergedEntity, b: StoryMergedEntity, longer = false): boolean {
  return a.names.some(({ key }) => (!longer || key.includes(' ')) && b.names.some((name) => name.key === key));
}

/**
 * Whether two people are two whatever joins them: a passage lists both, or each has a full
 * name with a word the other has not ("Tom Hale", "Tom Dale"), which no bare first name between them
 * makes one. A name a passage gave to both tells otherwise, a longer one
 * where both have full names. Where names come in either order, full names are left to the story review.
 */
function twoPeople(a: StoryMergedEntity, b: StoryMergedEntity, evidence: JoinEvidence): boolean {
  const [mine, theirs] = [ownWords(a.name, evidence.lexicon), ownWords(b.name, evidence.lexicon)];
  const full = mine.length >= 2 && theirs.length >= 2;
  if (sharesName(a, b, full)) return false;
  if (a.passages.some((passage) => b.passages.includes(passage))) return true;
  return full && !evidence.lexicon.eitherNameOrder && !nameWithin(mine, theirs) && !nameWithin(theirs, mine) && !nearSpelling(mine, theirs);
}

/**
 * Why two people a join put together are not shown to be one, or null. Names with different
 * honorifics ("Mr. Taylor", "Mrs. Taylor") are two people; the story review already keeps full
 * names with different first names apart. A surname alone and a full name are one only on more than
 * the shared word: a passage gave the one the other's name, both are named in one chapter, or the
 * review listed them together and their descriptions agree. Where the cast has another full name with
 * that surname and another first name, only a passage that gave the name counts.
 */
function apart(a: StoryMergedEntity, b: StoryMergedEntity, evidence: JoinEvidence): NonFictionJoinDropReason | null {
  const { lexicon, chapterOf } = evidence;
  const honorifics = (entity: StoryMergedEntity) =>
    new Set(entity.names.flatMap((name) => name.key.split(' ')).filter((word) => lexicon.honorifics.has(word)));
  const [mine, theirs] = [honorifics(a), honorifics(b)];
  if (mine.size > 0 && theirs.size > 0 && ![...mine].some((word) => theirs.has(word))) return 'honorifics-differ';
  const [first, second] = [ownWords(a.name, lexicon), ownWords(b.name, lexicon)];
  if (first.length === 1 && second.length === 1)
    return sharesName(a, b) || sameFirstName(first[0], second[0]) || twoLetterSpelling(first[0], second[0]) ? null : 'surname-alone';
  if (first.length === 0 || second.length === 0 || (first.length === 1) === (second.length === 1)) return null;
  const [lone, full, surname, words] = first.length === 1 ? [a, b, first[0], second] : [b, a, second[0], first];
  if (sharesName(lone, full)) return null;
  const saint = (entity: StoryMergedEntity) =>
    nameKey(entity.name)
      .split(' ')
      .some((word) => evidence.cast.saints.has(word));
  const called = full.names.flatMap((name) => ownWords(name.text, lexicon));
  if (!called.some((word) => sameFirstName(word, surname) || closeSpelling(word, surname))) return 'surname-alone';
  if (saint(lone) && !saint(full) && !ofAPlace(full.name, evidence.cast)) return 'surname-alone';
  const rival = evidence.fullNames.some(
    (other) => other.id !== full.id && other.words.includes(surname) && namesConflict(other.words, words, !!lexicon.eitherNameOrder),
  );
  if (rival) return 'surname-alone';
  if (words[0] === surname && !ofAPlace(full.name, evidence.cast) && saysOf(lone, words.at(-1)!, evidence.cast)) return null;
  const chapters = new Set(full.passages.map((passage) => chapterOf.get(passage)));
  const together = lone.passages.some((passage) => chapters.has(chapterOf.get(passage)));
  return together || evidence.borneOut(a.id, b.id) ? null : 'surname-alone';
}

/**
 * The joined ideas, substances and apparatus each under the member whose name the book writes most outside longer names;
 * the story review takes the member most passages list. That member becomes the entity, since lines, profiles and the
 * assembly all name it by its `id`, and the one it replaces joins it where the two were joined. Only a member of the
 * group's first join takes over, so that every join stays where it was, and only when the reader has met its own name by
 * then, so that no name is shown early.
 */
function byUsualName(
  cast: readonly StoryCastEntity[],
  joins: readonly StoryJoin[],
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  bySpan: (a: StoryJoin['at'], b: StoryJoin['at']) => number,
): { cast: StoryCastEntity[]; joins: StoryJoin[] } {
  const { entities } = merge;
  const subkinds = (merge as Partial<NonFictionCastMergeResult>).subkinds ?? {};
  const joinOf = new Map(joins.map((join) => [join.member, join]));
  const order = passageOrder(text);
  const heads = new Map<number, number>();
  let written: ((name: string) => number) | undefined;
  for (const { id, members } of cast) {
    if (members.length < 2 || !members.every((member) => isIdeaLike(entityKind(entities[member]), subkinds[member]))) continue;
    const others = members.filter((member) => member !== id);
    const first = others.map((member) => joinOf.get(member)!.at).sort(bySpan)[0];
    const met = others.filter((member) => {
      const own = entities[member].names.find((name) => name.key === nameKey(entities[member].name));
      return bySpan(joinOf.get(member)!.at, first) === 0 && own !== undefined && bySpan(own.at, first) <= 0;
    });
    written ??= writtenAloneIn(
      text.passages,
      entities.flatMap((entity) => entity.names.map((name) => name.key)),
    );
    const uses = new Map([id, ...met].map((member) => [member, written!(entities[member].name)]));
    const usual = [...uses.keys()].reduce((best, member) => (uses.get(member)! > uses.get(best)! ? member : best));
    if (usual !== id) heads.set(id, usual);
  }
  return {
    cast: cast.map((entity) => {
      const id = heads.get(entity.id);
      if (id === undefined) return entity;
      const others = entity.members.filter((member) => member !== id);
      return { ...entity, id, members: [id, ...others.sort((a, b) => order.get(entities[a].first)! - order.get(entities[b].first)! || a - b)] };
    }),
    joins: joins.map((join) => {
      const into = heads.get(join.into);
      return into === undefined ? join : { ...join, into, member: join.member === into ? join.into : join.member };
    }),
  };
}

/**
 * The story review's joins, which need name evidence, over the non-fiction groups, then held to what
 * a book that cites people by surname needs. An answer that walks down the list is thrown away
 * whole, and an oversized group (see `oversizedGroup`) on its own. A person whose join the names do
 * not bear out (see `apart`) stays an entry of its own, and so does an idea of one word beside a
 * phrase (see `wordBesidePhrase`): always when the phrase has the word, and otherwise when only a
 * passage's other names join them and the review did not list them together. People the merge kept
 * apart stay apart, and so do two whom a passage or their full names tell apart (see `twoPeople`).
 * All are listed in `undone`. Substances and apparatus are held to what ideas are and join them. Then entries are joined
 * that a given name, a near spelling or the same words show to be one, or that a trusted answer lists (see `trustedAnswer`),
 * which `added` lists. Last, a joined idea, substance or piece of apparatus goes by the name the book
 * writes most (see `byUsualName`).
 */
export function applyNonFictionReview(
  answered: readonly unknown[],
  merge: StoryMergeResult,
  text: TextStepResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  language: string | null | undefined = lexicon.language,
): NonFictionCastReviewResult {
  return applyNonFictionAnswers([{ groups: answered, rows: merge.entities.length }], merge, text, lexicon, language);
}

/** `applyNonFictionReview` for answers to several lists, each judged as an answer on its own. */
export function applyNonFictionAnswers(
  answers: readonly NonFictionReviewAnswer[],
  merge: StoryMergeResult,
  text: TextStepResult,
  storyWords: StoryLexicon = ENGLISH_STORY_LEXICON,
  language: string | null | undefined = storyWords.language,
): NonFictionCastReviewResult {
  const words = nonFictionCastLexicon(storyWords.language);
  // The English story lexicon stands in for a language without one, whose books these title forms are not read in.
  const own = nonFictionCastLexicon(language);
  const lexicon = withTitleForms(storyWords, own);
  const answeredGroups: StoryReviewGroup[] = [];
  const groups: StoryReviewGroup[] = [];
  const oversized: { group: number; size: number; rows: number }[] = [];
  const walks: StoryReviewGroup[] = [];
  const trustedPairs: (readonly [number, number])[] = [];
  const pairsOf = (ids: readonly number[]) => ids.flatMap((a) => ids.filter((b) => b > a).map((b) => [a, b] as const));
  for (const answer of answers) {
    const read = nonFictionReviewGroups(answer.groups, merge, text);
    const walked = walksTheList(read);
    if (walked) walks.push(...read);
    if (trustedAnswer(read, merge.entities, answer.rows)) trustedPairs.push(...read.flatMap(({ ids }) => pairsOf(ids)));
    for (const group of read) {
      const size = group.ids.length;
      if (oversizedGroup(size, answer.rows)) oversized.push({ group: answeredGroups.length, size, rows: answer.rows });
      else if (!walked) groups.push(group);
      answeredGroups.push(group);
    }
  }
  const plain = usualTitles(plainMerge(oneIdeaKind(merge)), own);
  const base = applyReview(groups, plain, text, lexicon);
  const entities = plain.entities;
  const kept = new Map<string, NonFictionApartPair['reason']>();
  for (const { a, b, reason } of (merge as Partial<NonFictionCastMergeResult>).apart ?? []) kept.set(`${Math.min(a, b)} ${Math.max(a, b)}`, reason);
  const listedPairs = groups.flatMap(({ ids }) => (ids.length > LISTED_MAX ? [] : pairsOf(ids)));
  const trusted = new Set(trustedPairs.map(([a, b]) => `${a} ${b}`));
  const listed = new Set([...listedPairs.map(([a, b]) => `${a} ${b}`), ...trusted]);
  const grouped = (a: number, b: number) => listed.has(`${Math.min(a, b)} ${Math.max(a, b)}`);
  const evidence: JoinEvidence = {
    lexicon,
    cast: words,
    chapterOf: new Map(text.passages.map((passage) => [passage.id, passage.chapter])),
    grouped,
    borneOut: (a, b) =>
      trusted.has(`${Math.min(a, b)} ${Math.max(a, b)}`) || (grouped(a, b) && descriptionsAgree(entities[a], entities[b], lexicon, words)),
    fullNames: entities
      .filter((entity) => entityKind(entity) === 'character')
      .map((entity) => ({ id: entity.id, words: ownWords(entity.name, lexicon) }))
      .filter((item) => item.words.length >= 2),
  };

  /** Two people the merge kept apart: always when a passage shows them to be two, else unless a listing is borne out. */
  const namesakes = (a: number, b: number) => {
    const reason = kept.get(`${Math.min(a, b)} ${Math.max(a, b)}`);
    return reason !== undefined && (reason !== 'no-evidence' || !evidence.borneOut(a, b));
  };
  const undone: NonFictionCastReviewResult['undone'] = [];
  const cast: StoryCastEntity[] = [];
  /** Why a member is not one with the members kept so far, or null. */
  const refused = (member: number, others: readonly number[], kind: StoryCastEntity['kind']): NonFictionJoinDropReason | null => {
    if (others.some((other) => namesakes(member, other))) return 'namesakes';
    if (kind === 'idea') {
      const beside = others.map((other) => ({ other, how: wordBesidePhrase(entities[member].name, entities[other].name, words) }));
      if (beside.some(({ how }) => how === 'part')) return 'part-of-a-phrase';
      return beside.every(({ other, how }) => how === 'other' && !evidence.grouped(member, other)) ? 'other-name-alone' : null;
    }
    const reasons = others.map((other) => apart(entities[member], entities[other], evidence));
    if (reasons.includes('honorifics-differ')) return 'honorifics-differ';
    if (others.some((other) => twoPeople(entities[member], entities[other], evidence))) return 'namesakes';
    // A surname alone needs one member that bears it out: another bare form of it, or a full name with more than the word.
    return reasons.every((item) => item === 'surname-alone') ? 'surname-alone' : null;
  };
  for (const entity of base.cast) {
    if ((entity.kind !== 'character' && entity.kind !== 'idea') || entity.members.length < 2) {
      cast.push(entity);
      continue;
    }
    const together = [entity.id];
    for (const member of entity.members.slice(1)) {
      const reason = refused(member, together, entity.kind);
      if (!reason) together.push(member);
      else {
        undone.push({ member, into: entity.id, reason });
        cast.push({ id: member, name: entities[member].name, kind: entityKind(entities[member]), members: [member] });
      }
    }
    cast.push({ ...entity, members: together });
  }
  const left = new Set(undone.map((item) => item.member));
  const order = passageOrder(text);
  const joins = base.joins.filter((join) => !left.has(join.member));
  const added: NonFictionCastReviewResult['added'] = [];
  const holding = (id: number) => cast.find((entity) => entity.members.includes(id))!;
  const canBeOne = (a: number, b: number) =>
    !entities[a].passages.some((passage) => entities[b].passages.includes(passage)) &&
    (entityKind(entities[a]) !== 'character' || !refused(a, [b], 'character'));
  /** Joins two cast entries when every member of the one can be one with every member of the other. */
  const unite = (a: number, b: number, reason: NonFictionJoinReason, allowed = canBeOne) => {
    const [x, y] = [holding(a), holding(b)];
    if (x === y || x.members.some((one) => y.members.some((other) => !allowed(one, other)))) return;
    const heavier = entities[y.id].passages.length - entities[x.id].passages.length;
    const [into, from] = heavier > 0 || (heavier === 0 && y.id < x.id) ? [y, x] : [x, y];
    const met = [into, from].map((entity) => entity.members.map((id) => firstSighting(entities[id], order)).sort(bySpan)[0]).sort(bySpan)[1];
    for (const member of from.members) {
      const old = joins.findIndex((join) => join.member === member);
      const known = old < 0 ? null : joins.splice(old, 1)[0];
      const at = [met, firstSighting(entities[member], order), ...(known ? [known.at] : [])].sort(bySpan).at(-1)!;
      joins.push({ member, into: into.id, chapter: evidence.chapterOf.get(at.passage)!, at, reveal: false });
      added.push({ member, into: into.id, reason });
    }
    cast.splice(cast.indexOf(from), 1);
    const [head, ...others] = into.members;
    into.members = [head, ...[...others, ...from.members].sort((p, q) => order.get(entities[p].first)! - order.get(entities[q].first)! || p - q)];
  };
  const bySpan = (a: StoryJoin['at'], b: StoryJoin['at']) => order.get(a.passage)! - order.get(b.passage)! || a.offset - b.offset;
  const called = new Map<string, StoryMergedEntity[]>();
  for (const entity of entities) for (const { key } of entity.names) called.set(key, [...(called.get(key) ?? []), entity]);
  for (const entity of entities) {
    const key = nameKey(entity.name);
    const kind = entityKind(entity);
    if (kind === 'idea') continue;
    const holders = (called.get(key) ?? []).filter((other) => other !== entity && entityKind(other) === kind);
    if (new Set(holders.map((other) => holding(other.id))).size !== 1) continue;
    const shown =
      kind === 'character' ? key.includes(' ') && ownWords(entity.name, lexicon).length > 0 : holders.some((other) => grouped(entity.id, other.id));
    const own = ownWords(entity.name, lexicon);
    // "Mr. Marsh" may be any Marsh of the cast, whomever one passage calls so.
    const rival =
      own.length === 1 && evidence.fullNames.some((other) => other.words.includes(own[0]) && holding(other.id) !== holding(holders[0].id));
    if (shown && !rival) unite(entity.id, holders[0].id, 'given-name');
  }
  for (const [a, b] of listedPairs) {
    if (entityKind(entities[a]) !== 'character' || entityKind(entities[b]) !== 'character') continue;
    if (nearSpelling(ownWords(entities[a].name, lexicon), ownWords(entities[b].name, lexicon)) && evidence.borneOut(a, b)) unite(a, b, 'spelling');
  }
  /** Two entries under one name written in two ways. Two that the merge kept apart under the very same name are namesakes. */
  const oneName = (a: number, b: number) => {
    const kind = entityKind(entities[a]);
    if (kind !== entityKind(entities[b]) || !sameWords(entities[a].name, entities[b].name, kind === 'character')) return false;
    const reason = kept.get(`${Math.min(a, b)} ${Math.max(a, b)}`);
    return reason === undefined || (reason === 'other-name' && nameKey(entities[a].name) !== nameKey(entities[b].name));
  };
  for (const [a, b] of listedPairs) if (oneName(a, b)) unite(a, b, 'same-words', (one, other) => oneName(one, other) || canBeOne(one, other));
  /**
   * Two entries a trusted answer may make one: of one kind, with names alike, and never side by side in a passage but for
   * a spelling. Never two ideas, where a shared word most often tells two things apart ("glass tube", "india-rubber tube").
   */
  const believed = (a: number, b: number) => {
    const kind = entityKind(entities[a]);
    if (kind !== entityKind(entities[b])) return false;
    if (oneName(a, b)) return true;
    if (kind === 'idea' || !namesAlike(entities[a].name, entities[b].name)) return false;
    return canBeOne(a, b) || (kind !== 'character' && nearSpelling(nameKey(entities[a].name).split(' '), nameKey(entities[b].name).split(' ')));
  };
  for (const [a, b] of trustedPairs) if (believed(a, b)) unite(a, b, 'trusted', believed);
  const named = byUsualName(cast, joins, plain, text, bySpan);
  named.joins.sort((a, b) => bySpan(a.at, b.at) || a.member - b.member);
  const firstOrder = (id: number) => order.get(entities[id].first)!;
  named.cast.sort((a, b) => Math.min(...a.members.map(firstOrder)) - Math.min(...b.members.map(firstOrder)) || a.id - b.id);
  const joined = new Set(added.map(({ member }) => member));
  const stillApart = undone.filter(({ member, into }) => holding(member) !== holding(into));
  return {
    groups: answeredGroups,
    joins: named.joins,
    blocked: [
      ...base.blocked.filter(({ id }) => !joined.has(id)),
      ...stillApart.map(({ member }) => ({
        id: member,
        reason: entityKind(entities[member]) === 'idea' ? ('no-name-link' as const) : ('another-person' as const),
      })),
    ],
    cast: named.cast.map((entity) => ({
      ...entity,
      name: merge.entities[entity.id].name,
      kind: entity.kind === 'idea' ? entityKind(merge.entities[entity.id]) : entity.kind,
    })),
    ...(walks.length > 0
      ? { discarded: { reason: 'neighbouring-ids' as const, groups: walks.length, runs: walks.filter((group) => neighbours(group.ids)).length } }
      : {}),
    ...(oversized.length > 0 ? { oversized: { groups: oversized, retries: 0, failed: 0 } } : {}),
    added,
    undone: stillApart,
  };
}

/** Why a batch has no answer to use. The step goes on without it, since its one unit left out would end the build. */
const UNREAD: ReadonlySet<string> = new Set(['too-long', 'invalid-json', 'refused', 'filtered']);

/**
 * `review` for non-fiction: one call over the reference list (in batches when it is too large), on
 * the careful slot. A long list answered with no match at all is asked for again, one kind of entry
 * at a time, and so are the entries of oversized groups. What is asked again is never asked a third
 * time, so each batch costs at most one round more. A batch without a usable answer leaves its entries
 * to what their names show.
 */
export function nonFictionReviewAiStep(): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePipeline');
  return {
    id: 'review',
    version: 9,
    slot: 'careful',
    dependsOn: ['text', 'merge'],
    units: () => [{ id: 'cast' }],
    fingerprint: (ctx) => {
      const lexicon = storyLexicon(ctx.subject.text.language);
      const requests = nonFictionReviewRequests(mergeResult(ctx), textResult(ctx), REVIEW_CONTEXT_TOKENS, lexicon);
      return hashOf(
        'nonfiction-review',
        requests.map((request) => [request.system, request.user, request.schema]),
      );
    },
    async run(ctx) {
      const merge = mergeResult(ctx);
      const text = textResult(ctx);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const first = firstBatches(merge, text, REVIEW_CONTEXT_TOKENS, lexicon);
      const asked = [...first];
      const answers: NonFictionReviewAnswer[] = [];
      const empty = { answers: 0, retries: 0, failed: 0 };
      const again = { retries: 0, failed: 0 };
      let unread = 0;
      /** What each part asked again counts towards. */
      const causes: { retries: number; failed: number }[] = [];
      // The list grows with the parts of a batch that was answered with nothing or with groups too large.
      for (let index = 0; index < asked.length; index++) {
        const { ids, request } = asked[index];
        const startedAt = Date.now();
        try {
          const answer = await askForJson(ctx, request, readReviewAnswer);
          answers.push({ groups: answer, rows: ids.length });
          if (index >= first.length) continue;
          const nothing = answer.length === 0 && ids.length >= EMPTY_ANSWER_ROWS;
          const large = nonFictionReviewGroups(answer, merge, text).filter((group) => oversizedGroup(group.ids.length, ids.length));
          if (!nothing && large.length === 0) continue;
          const cause = nothing ? empty : again;
          const parts = retryBatches(nothing ? ids : large.flatMap((group) => group.ids), merge, text, lexicon);
          if (nothing) empty.answers++;
          cause.retries += parts.length;
          causes.push(...parts.map(() => cause));
          asked.push(...parts);
        } catch (error) {
          const reason = error instanceof AiUnitSkipped ? error.reason : aiErrorCode(error);
          if (ctx.signal.aborted || reason === null || !UNREAD.has(reason)) throw error;
          if (index >= first.length) causes[index - first.length].failed++;
          else unread++;
          const errorClass = error instanceof AiUnitSkipped ? 'AiUnitSkipped' : 'AiError';
          logger.warn(
            `[story_guide.review] [fail] jobId=${ctx.job.id} batch=${index + 1} batches=${asked.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(reason)}" - review batch skipped`,
          );
        }
      }
      const result = applyNonFictionAnswers(answers, merge, text, lexicon, ctx.subject.text.language);
      return {
        ...result,
        ...(unread > 0 ? { unread } : {}),
        ...(empty.answers > 0 ? { empty } : {}),
        ...(result.oversized ? { oversized: { ...result.oversized, ...again } } : {}),
      };
    },
  };
}
