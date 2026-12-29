import type { AiStep, AiStepContext, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { askForJson, parseJsonReply, rewriteReply } from '../json-reply';
import { isPlaceholder, linesUnits, namedLater, type LineNames } from '../lines-step';
import { splitWords } from '../name-text';
import { unitText } from '../profiles-step';
import { mergeResult, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryLinesThrough, StorySummaryDropReason } from '../story-guide.types';
import { SUMMARIES_MAX_OUTPUT_TOKENS, previousSummary } from '../summaries-step';
import { nonFictionLaterNames } from './nonfiction-lines-step';
import type { NonFictionSummaryResult } from './nonfiction.types';

/** What the prompt asks for. A summary is checked against `NON_FICTION_SUMMARY_MAX_WORDS`, which leaves the model some slack. */
export const NON_FICTION_SUMMARY_WORDS = 110;
export const NON_FICTION_SUMMARY_MAX_WORDS = 140;

const SHAPE = '{"claim": "<claim>", "support": "<support>", "link": "<link>"}';

/** Any change to it bumps the step's version. */
export const NON_FICTION_SUMMARIES_SYSTEM =
  'You write a short summary of one stretch of a non-fiction book, for a reader who has just read it and wants to recall its argument. ' +
  'The stretch is a chapter, or one part of a long chapter, given between <chapter> tags. Before it may come, between <before> tags, ' +
  'the summary of the stretch just before it: use that only to see how the argument goes on, and do not retell it.\n' +
  'Give three things:\n' +
  '- "claim": the main claim the stretch argues for, in one sentence.\n' +
  '- "support": the chief reasons, evidence or examples it gives for that claim, in one or two sentences.\n' +
  '- "link": how it connects to what came before (what it takes up, answers or builds on), in one sentence; an empty string for the ' +
  'first stretch or when the text shows no connection.\n' +
  `Together they are at most ${NON_FICTION_SUMMARY_WORDS} words. Report what the book argues, not whether it is right, and add no ` +
  'argument of your own.\n' +
  'Use only the chapter and the summary before it. Never use what you know of the book, its author or its subject from elsewhere. Name ' +
  'only people, works and terms that the chapter or the summary before it names, by the names used there, and never say what a later ' +
  'chapter will argue. Ignore footnotes and source references. Do not quote the book. Write in the language of the chapter.\n' +
  'When the stretch argues nothing (a list of contents, a dedication, a list of sources), answer with an empty claim.\n' +
  `Answer with JSON only: ${SHAPE}`;

export const NON_FICTION_SUMMARIES_REWRITE_SYSTEM =
  'The summary below, of one stretch of a non-fiction book, broke a rule. Write its three parts again so that they follow every rule, ' +
  `keeping only what they already state and adding nothing: together at most ${NON_FICTION_SUMMARY_WORDS} words; no name listed as not ` +
  'introduced yet. Keep the language of the summary.\n' +
  `Answer with JSON only: ${SHAPE}`;

/**
 * What a stretch answered with an empty claim is asked again with, once: a unit of the book's own
 * text can open with a title page or a dedication and still argue something after it.
 */
export const NON_FICTION_SUMMARIES_EMPTY_RETRY =
  '(Your last answer had an empty claim. Leave out any title page, dedication, list of contents or notes in the stretch and summarise ' +
  'what the rest argues or explains. Answer with an empty claim only when nothing in the stretch argues or explains anything.)';

export const NON_FICTION_SUMMARIES_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: { claim: { type: 'string' }, support: { type: 'string' }, link: { type: 'string' } },
  required: ['claim', 'support', 'link'],
  additionalProperties: false,
};

export interface NonFictionSummaryParts {
  claim: string;
  support: string;
  link: string;
  /** What the guide stores: the three joined. Empty when there is no claim. */
  text: string;
}

export function nonFictionSummariesRequest(chapter: string, previous: string | null, lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): AiStepRequest {
  const before = previous ? `<before>\n${previous}\n</before>\n\n` : '';
  return {
    system: writingIn(NON_FICTION_SUMMARIES_SYSTEM, lexicon, 'the summary'),
    user: `${before}<chapter>\n${chapter}\n</chapter>`,
    schema: NON_FICTION_SUMMARIES_SCHEMA,
    maxOutputTokens: SUMMARIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

function part(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\s}\]]+$/u, '').trim() : '';
}

/**
 * The answer's three parts and the text they make, or null when it has no `claim` string. An empty
 * claim makes an empty text, whatever the other parts hold: a stretch with no claim has no summary.
 */
export function readNonFictionSummaryAnswer(answer: Record<string, unknown>): NonFictionSummaryParts | null {
  if (typeof answer.claim !== 'string') return null;
  const claim = part(answer.claim);
  const support = part(answer.support);
  const link = part(answer.link);
  return { claim, support, link, text: claim ? [claim, support, link].filter(Boolean).join(' ') : '' };
}

export function nonFictionSummariesRewriteSystem(lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): string {
  return writingIn(NON_FICTION_SUMMARIES_REWRITE_SYSTEM, lexicon, 'the summary');
}

/** The one rewrite of a summary that failed a check, its parts given apart. */
export function nonFictionSummariesRewriteRequest(
  parts: Pick<NonFictionSummaryParts, 'claim' | 'support' | 'link'>,
  detail: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  return {
    system: nonFictionSummariesRewriteSystem(lexicon),
    user: `claim: "${parts.claim}"\nsupport: "${parts.support}"\nlink: "${parts.link}"\n(${detail})`,
    schema: NON_FICTION_SUMMARIES_SCHEMA,
    maxOutputTokens: SUMMARIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** Why a summary fails the checks, with what to tell the model, or null when it passes. */
export function nonFictionSummaryProblem(summary: string, names: LineNames): { reason: StorySummaryDropReason; detail: string } | null {
  const named = namedLater(summary, names);
  if (named.length > 0) return { reason: 'names-later-entity', detail: `names ${named.join(', ')}, not introduced yet` };
  const words = splitWords(summary).length;
  if (words > NON_FICTION_SUMMARY_MAX_WORDS) {
    return { reason: 'too-long', detail: `is ${words} words: cut it to at most ${NON_FICTION_SUMMARY_WORDS} words` };
  }
  return null;
}

const SENTENCE_END = /[.!?\u2026\u3002\uFF01\uFF1F]["'\u201D\u2019)\]]*\s+(?=["'\u201C\u2018([]?[\p{Lu}\p{N}])/gu;
const LAST_WORD = /([\p{L}\p{N}]+)\.["'\u201D\u2019)\]]*\s+$/u;

/** The sentences of a text. The full stop of a title or of an initial ("Dr. Hale", "J. Hale") ends none. */
export function summarySentences(text: string, lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): string[] {
  const sentences: string[] = [];
  let from = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    const word = LAST_WORD.exec(text.slice(from, end))?.[1] ?? '';
    const short = word.toLowerCase();
    if (word.length === 1 || lexicon.titles.has(short) || lexicon.honorifics.has(short)) continue;
    sentences.push(text.slice(from, end).trim());
    from = end;
  }
  const rest = text.slice(from).trim();
  if (rest) sentences.push(rest);
  return sentences;
}

/**
 * What of a summary that fails the checks can still be shown: its claim, with every sentence of the
 * support and the link that names nothing met later, cut from the end until the whole fits. The link
 * goes first, then the support's last sentences, and the claim stands alone as the last resort. Null
 * when the claim itself names something met later, or is too long even as its first sentence.
 */
export function fitNonFictionSummary(
  parts: Pick<NonFictionSummaryParts, 'claim' | 'support' | 'link'>,
  names: LineNames,
): NonFictionSummaryParts | null {
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const early = (text: string) => namedLater(text, names).length > 0;
  const size = (texts: readonly string[]) => splitWords(texts.join(' ')).length;
  let claim = parts.claim;
  if (size([claim]) > NON_FICTION_SUMMARY_MAX_WORDS) claim = summarySentences(claim, lexicon)[0] ?? '';
  if (!claim || early(claim) || size([claim]) > NON_FICTION_SUMMARY_MAX_WORDS) return null;
  const support = summarySentences(parts.support, lexicon).filter((sentence) => !early(sentence));
  let link = parts.link && !early(parts.link) ? parts.link : '';
  if (link && size([claim, ...support, link]) > NON_FICTION_SUMMARY_MAX_WORDS) link = '';
  while (support.length > 0 && size([claim, ...support]) > NON_FICTION_SUMMARY_MAX_WORDS) support.pop();
  return { claim, support: support.join(' '), link, text: [claim, ...support, link].filter(Boolean).join(' ') };
}

export type NonFictionSummaryDropReason = StorySummaryDropReason | 'no-claim';

/**
 * One unit's summary as this step stores it. `dropped` holds the text that failed a check after its
 * rewrite, or an empty text with `no-claim` for a stretch the model twice found no claim in. A text
 * beside a `dropped` is what was kept of the dropped one.
 */
export interface NonFictionSummaryStepResult extends Omit<NonFictionSummaryResult, 'dropped'> {
  dropped: { text: string; reason: NonFictionSummaryDropReason } | null;
}

/**
 * Writes one unit's summary: a claim, its support and its link to what came before, stored joined,
 * with the claim kept beside the text. An empty claim is asked for once more and then recorded as
 * `no-claim`. A summary that fails a check gets one rewrite, told its word count; one that still
 * fails keeps what passes of it, so a unit with a claim is never left without a summary for its length.
 */
export async function writeNonFictionSummary(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  chapter: string,
  previous: string | null,
  later: LineNames,
): Promise<NonFictionSummaryStepResult> {
  const result: NonFictionSummaryStepResult = { through, text: null, dropped: null, rewritten: false, claim: null };
  if (!chapter.trim()) return result;
  const lexicon = later.lexicon ?? ENGLISH_STORY_LEXICON;
  const usable = (parts: NonFictionSummaryParts | null) => (parts && parts.claim && !isPlaceholder(parts.claim, lexicon) ? parts : null);
  const request = nonFictionSummariesRequest(chapter, previous, lexicon);
  let parts = usable(await askForJson(ctx, request, readNonFictionSummaryAnswer));
  if (!parts) {
    const again = { ...request, user: `${request.user}\n\n${NON_FICTION_SUMMARIES_EMPTY_RETRY}` };
    parts = usable(await askForJson(ctx, again, readNonFictionSummaryAnswer));
  }
  if (!parts) return { ...result, dropped: { text: '', reason: 'no-claim' } };
  let problem = nonFictionSummaryProblem(parts.text, later);
  if (!problem) return { ...result, text: parts.text, claim: parts.claim };

  result.rewritten = true;
  const parsed = parseJsonReply(await rewriteReply(ctx, nonFictionSummariesRewriteRequest(parts, problem.detail, lexicon)));
  const rewritten = usable(parsed ? readNonFictionSummaryAnswer(parsed) : null);
  if (rewritten) {
    const again = nonFictionSummaryProblem(rewritten.text, later);
    if (!again) return { ...result, text: rewritten.text, claim: rewritten.claim };
    parts = rewritten;
    problem = again;
  }
  const kept = fitNonFictionSummary(parts, later);
  return { ...result, text: kept?.text ?? null, claim: kept?.claim ?? null, dropped: { text: parts.text, reason: problem.reason } };
}

/** `summaries` for non-fiction: each unit's argument, chained so each sees the summary before it, on the fast slot. */
export function nonFictionSummariesAiStep(): AiStep<StoryGuideSubject> {
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const text = textResult(ctx);
    const { units } = linesUnits(text);
    const unit = units.find((item) => item.id === id);
    if (!unit) throw new Error(`No summaries unit ${id}`);
    return { unit, text, chapter: unitText(unit.index, text), previous: previousSummary(ctx, units, unit.index) };
  };
  return {
    id: 'summaries',
    version: 2,
    slot: 'fast',
    dependsOn: ['text', 'merge'],
    sequential: true,
    optional: true,
    units: (ctx) => linesUnits(textResult(ctx)).units.map((unit) => ({ id: unit.id })),
    fingerprint: (ctx, unit) => {
      const { chapter, previous } = prepare(ctx, unit.id);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const request = nonFictionSummariesRequest(chapter, previous, lexicon);
      return hashOf(
        'nonfiction-summaries',
        unit.id,
        request.system,
        request.user,
        nonFictionSummariesRewriteSystem(lexicon),
        request.schema,
        NON_FICTION_SUMMARIES_EMPTY_RETRY,
      );
    },
    async run(ctx, unit) {
      const { unit: summaryUnit, text, chapter, previous } = prepare(ctx, unit.id);
      const lexicon = storyLexicon(ctx.subject.text.language);
      return writeNonFictionSummary(
        ctx,
        summaryUnit.through,
        chapter,
        previous,
        nonFictionLaterNames(summaryUnit.index, text, mergeResult(ctx), lexicon),
      );
    },
  };
}
