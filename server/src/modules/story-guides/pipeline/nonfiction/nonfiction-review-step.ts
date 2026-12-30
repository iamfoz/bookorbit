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
  readReviewAnswer,
  reviewBatches,
  reviewGroups,
  reviewLine,
} from '../review-step';
import { mergeResult, passageOrder, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryCastEntity, StoryMergeResult, StoryMergedEntity, StoryReviewGroup, StoryReviewResult } from '../story-guide.types';
import type { TextStepResult } from '../text-step';
import { nonFictionCastLexicon, type NonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { wordBesidePhrase, type NonFictionCastMergeResult } from './nonfiction-merge-step';
import { kinIn, ofAPlace } from './nonfiction-namesakes';
import type { NonFictionApartPair } from './nonfiction.types';

/** Any change to it bumps the step's version. */
export const NON_FICTION_REVIEW_SYSTEM =
  'Below is the reference list of one non-fiction book, found passage by passage, so the same person, body, work or idea can appear as ' +
  'several entries. Each line is: id | name | other names | kind | chapters it appears in | what it is where it first appears.\n' +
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

/** The merge under the names the book writes, which the story review compares, where the cast shows a longer one. */
function plainMerge(merge: StoryMergeResult): StoryMergeResult {
  const plain = (merge as Partial<NonFictionCastMergeResult>).plainNames ?? {};
  if (Object.keys(plain).length === 0) return merge;
  return { ...merge, entities: merge.entities.map((entity) => ({ ...entity, name: plain[entity.id] ?? entity.name })) };
}

interface ReviewBatch {
  ids: number[];
  request: AiStepRequest;
}

function batches(
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  budget: number,
  lexicon: StoryLexicon,
  keep: (entity: StoryMergedEntity) => boolean = () => true,
): ReviewBatch[] {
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

/** The requests that ask again for a batch that was answered with nothing: its entries of one kind at a time, in smaller parts. */
export function nonFictionReviewRetries(
  ids: readonly number[],
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest[] {
  const mine = new Set(ids);
  const kinds = [...new Set(merge.entities.map(entityKind))];
  return kinds
    .flatMap((kind) => batches(merge, text, RETRY_BATCH_CHARS, lexicon, (entity) => mine.has(entity.id) && entityKind(entity) === kind))
    .filter((batch) => batch.ids.length >= 2)
    .map((batch) => batch.request);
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

export type NonFictionJoinDropReason = 'honorifics-differ' | 'surname-alone' | 'part-of-a-phrase' | 'other-name-alone' | 'namesakes';

/** `review` for non-fiction, with the model's answer when it was not used and the joins taken back. */
export interface NonFictionCastReviewResult extends StoryReviewResult {
  /** Set when the model's answer was thrown away, with what it looked like. */
  discarded?: { reason: 'neighbouring-ids'; groups: number; runs: number };
  /**
   * Set when a long list was answered with no match at all: how often, in how many parts it was
   * asked for again, and how many of those gave no answer that could be read.
   */
  empty?: { answers: number; retries: number; failed: number };
  /** Joins taken back: the member stays an entry of its own. */
  undone: { member: number; into: number; reason: NonFictionJoinDropReason }[];
}

interface JoinEvidence {
  lexicon: StoryLexicon;
  chapterOf: ReadonlyMap<string, number>;
  /** Whether the review listed the two together. */
  grouped(a: number, b: number): boolean;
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

/**
 * Why two people a join put together are not shown to be one, or null. Names with different
 * honorifics ("Mr. Taylor", "Mrs. Taylor") are two people; the story review already keeps full
 * names with different first names apart. A surname alone and a full name are one only on more than
 * the shared word: a passage gave the one the other's name, both are named in one chapter, or the
 * review listed them together. Where the cast has another full name with that surname and another
 * first name, only a passage that gave the name counts.
 */
function apart(a: StoryMergedEntity, b: StoryMergedEntity, evidence: JoinEvidence): NonFictionJoinDropReason | null {
  const { lexicon, chapterOf } = evidence;
  const honorifics = (entity: StoryMergedEntity) =>
    new Set(entity.names.flatMap((name) => name.key.split(' ')).filter((word) => lexicon.honorifics.has(word)));
  const [mine, theirs] = [honorifics(a), honorifics(b)];
  if (mine.size > 0 && theirs.size > 0 && ![...mine].some((word) => theirs.has(word))) return 'honorifics-differ';
  const [first, second] = [ownWords(a.name, lexicon), ownWords(b.name, lexicon)];
  if (first.length === 0 || second.length === 0 || (first.length === 1) === (second.length === 1)) return null;
  const [lone, full, surname, words] = first.length === 1 ? [a, b, first[0], second] : [b, a, second[0], first];
  if (lone.names.some((name) => full.names.some((other) => other.key === name.key))) return null;
  const rival = evidence.fullNames.some(
    (other) => other.id !== full.id && other.words.includes(surname) && namesConflict(other.words, words, !!lexicon.eitherNameOrder),
  );
  if (rival) return 'surname-alone';
  if (words[0] === surname && !ofAPlace(full.name, evidence.cast) && saysOf(lone, words.at(-1)!, evidence.cast)) return null;
  const chapters = new Set(full.passages.map((passage) => chapterOf.get(passage)));
  const together = lone.passages.some((passage) => chapters.has(chapterOf.get(passage)));
  return together || evidence.grouped(a.id, b.id) ? null : 'surname-alone';
}

/**
 * The story review's joins, which need name evidence, over the non-fiction groups, then held to what
 * a book that cites people by surname needs. An answer that walks down the list is thrown away
 * whole. A person whose join the names do not bear out (see `apart`) stays an entry of its own, and
 * so does an idea of one word beside a phrase (see `wordBesidePhrase`): always when the phrase has
 * the word, and otherwise when only a passage's other names join them and the review did not list
 * them together. People the merge kept apart stay apart. All are listed in `undone`.
 */
export function applyNonFictionReview(
  answered: readonly unknown[],
  merge: StoryMergeResult,
  text: TextStepResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): NonFictionCastReviewResult {
  const answeredGroups = nonFictionReviewGroups(answered, merge, text);
  const walked = walksTheList(answeredGroups);
  const plain = plainMerge(merge);
  const words = nonFictionCastLexicon(lexicon.language);
  const groups = walked ? [] : answeredGroups;
  const base = applyReview(groups, plain, text, lexicon);
  const entities = plain.entities;
  const kept = new Map<string, NonFictionApartPair['reason']>();
  for (const { a, b, reason } of (merge as Partial<NonFictionCastMergeResult>).apart ?? []) kept.set(`${Math.min(a, b)} ${Math.max(a, b)}`, reason);
  const evidence: JoinEvidence = {
    lexicon,
    cast: words,
    chapterOf: new Map(text.passages.map((passage) => [passage.id, passage.chapter])),
    grouped: (a, b) => groups.some((group) => group.ids.includes(a) && group.ids.includes(b)),
    fullNames: entities
      .filter((entity) => entityKind(entity) === 'character')
      .map((entity) => ({ id: entity.id, words: ownWords(entity.name, lexicon) }))
      .filter((item) => item.words.length >= 2),
  };

  /** Two people the merge kept apart: always when a passage shows them to be two, else unless the review listed them together. */
  const namesakes = (a: number, b: number) => {
    const reason = kept.get(`${Math.min(a, b)} ${Math.max(a, b)}`);
    return reason !== undefined && (reason !== 'no-evidence' || !evidence.grouped(a, b));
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
    const clash = reasons.find((reason) => reason === 'honorifics-differ');
    // A surname alone needs one member that bears it out: another bare form of it, or a full name with more than the word.
    return clash ?? (reasons.every((item) => item === 'surname-alone') ? 'surname-alone' : null);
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
  const firstOrder = (id: number) => order.get(entities[id].first)!;
  cast.sort((a, b) => Math.min(...a.members.map(firstOrder)) - Math.min(...b.members.map(firstOrder)) || a.id - b.id);
  return {
    groups: answeredGroups,
    joins: base.joins.filter((join) => !left.has(join.member)),
    blocked: [
      ...base.blocked,
      ...undone.map(({ member }) => ({
        id: member,
        reason: entityKind(entities[member]) === 'idea' ? ('no-name-link' as const) : ('another-person' as const),
      })),
    ],
    cast: cast.map((entity) => ({ ...entity, name: merge.entities[entity.id].name })),
    ...(walked
      ? {
          discarded: {
            reason: 'neighbouring-ids' as const,
            groups: answeredGroups.length,
            runs: answeredGroups.filter((group) => neighbours(group.ids)).length,
          },
        }
      : {}),
    undone,
  };
}

/**
 * `review` for non-fiction: one call over the reference list (in batches when it is too large), on
 * the careful slot. A long list answered with no match at all is asked for again, one kind of entry
 * at a time.
 */
export function nonFictionReviewAiStep(): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePipeline');
  return {
    id: 'review',
    version: 4,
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
      const requests = first.map((batch) => batch.request);
      const answers: unknown[][] = [];
      const empty = { answers: 0, retries: 0, failed: 0 };
      // The list grows with the parts of a batch that was answered with nothing.
      for (let index = 0; index < requests.length; index++) {
        const request = requests[index];
        const startedAt = Date.now();
        try {
          const answer = await askForJson(ctx, request, readReviewAnswer);
          answers.push(answer);
          if (answer.length === 0 && index < first.length && first[index].ids.length >= EMPTY_ANSWER_ROWS) {
            const parts = nonFictionReviewRetries(first[index].ids, merge, text, lexicon);
            empty.answers++;
            empty.retries += parts.length;
            requests.push(...parts);
          }
        } catch (error) {
          const reason = error instanceof AiUnitSkipped ? error.reason : aiErrorCode(error);
          if (ctx.signal.aborted || (reason !== 'too-long' && reason !== 'invalid-json')) throw error;
          if (answers.length === 0 && index === requests.length - 1) throw error;
          if (index >= first.length) empty.failed++;
          const errorClass = error instanceof AiUnitSkipped ? 'AiUnitSkipped' : 'AiError';
          logger.warn(
            `[story_guide.review] [fail] jobId=${ctx.job.id} batch=${index + 1} batches=${requests.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(reason)}" - review batch skipped`,
          );
        }
      }
      const result = applyNonFictionReview(answers.flat(), merge, text, lexicon);
      return empty.answers > 0 ? { ...result, empty } : result;
    },
  };
}
