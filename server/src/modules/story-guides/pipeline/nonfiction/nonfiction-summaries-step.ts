import type { AiStep, AiStepContext, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { askForJson, leadingJsonList, parseJsonReply, rewriteReply } from '../json-reply';
import { isPlaceholder, linesUnits, namedLater, type LineName, type LineNames } from '../lines-step';
import { WORD_CHAR, nameKey, namePattern, splitWords } from '../name-text';
import { unitText } from '../profiles-step';
import { mergeResult, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryLinesThrough, StorySummaryDropReason } from '../story-guide.types';
import { SUMMARIES_MAX_OUTPUT_TOKENS, previousSummary } from '../summaries-step';
import { findQuote } from '../ties-step';
import { nonFictionLexicon } from './nonfiction-lexicon';
import { nonFictionLaterNames, withMissingForms } from './nonfiction-lines-step';
import type { NonFictionSummaryResult } from './nonfiction.types';

/** What the prompt asks for. A summary is checked against `NON_FICTION_SUMMARY_MAX_WORDS`, which leaves the model some slack. */
export const NON_FICTION_SUMMARY_WORDS = 110;
export const NON_FICTION_SUMMARY_MAX_WORDS = 140;

const SHAPE = '{"claim": "<claim>", "support": "<support>"}';

/** Any change to it bumps the step's version. */
export const NON_FICTION_SUMMARIES_SYSTEM =
  'You write a short summary of one stretch of a non-fiction book, for a reader who has just read it and wants to recall what it said. ' +
  'The stretch is a chapter, or one part of a long chapter, given between <chapter> tags. Before it may come, between <before> tags, ' +
  'the summary of the stretch just before it: use that only to understand who and what the stretch speaks of.\n' +
  'Give two things:\n' +
  '- "claim": the main point of the stretch, in one sentence. Where it argues, that is what it argues for. Where it mostly tells of ' +
  'people and events, that is what happens and to whom.\n' +
  '- "support": what stands behind that point, in one to three sentences: the chief reasons, evidence or examples, or the chief events ' +
  'in their order, with the people in them.\n' +
  `Together they are at most ${NON_FICTION_SUMMARY_WORDS} words. Report what the book says, not whether it is right, and add no ` +
  "argument of your own. State it directly: do not write about the chapter, the stretch, the author's plan or an earlier summary, and " +
  'do not say how the stretch connects to what came before.\n' +
  'Use only the chapter and the summary before it. Never use what you know of the book, its author or its subject from elsewhere. Name ' +
  'only people, works and terms that the chapter or the summary before it names, by the names used there, and never say what a later ' +
  'chapter will say. Ignore footnotes and source references. Do not quote the book. Write in the language of the chapter.\n' +
  'Only when the stretch says nothing to recall (a list of contents, a dedication, a list of sources), answer with an empty claim.\n' +
  `Answer with JSON only: ${SHAPE}`;

export const NON_FICTION_SUMMARIES_REWRITE_SYSTEM =
  'The summary below, of one stretch of a non-fiction book, broke a rule. Write its two parts again so that they follow every rule, ' +
  `keeping only what they already state and adding nothing: together at most ${NON_FICTION_SUMMARY_WORDS} words; no name listed as not ` +
  'introduced yet. Keep the language of the summary.\n' +
  `Answer with JSON only: ${SHAPE}`;

/**
 * What a stretch answered with an empty claim is asked again with, once: a unit of the book's own
 * text can open with a title page or a dedication and still say something after it.
 */
export const NON_FICTION_SUMMARIES_EMPTY_RETRY =
  '(Your last answer had an empty claim. Leave out any title page, dedication, list of contents or notes in the stretch and summarise ' +
  'what the rest argues, explains or tells. Answer with an empty claim only when nothing in the stretch does any of these.)';

export const NON_FICTION_SUMMARIES_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: { claim: { type: 'string' }, support: { type: 'string' } },
  required: ['claim', 'support'],
  additionalProperties: false,
};

/** Any change to it bumps the step's version. */
export const NON_FICTION_SUMMARY_CHECK_SYSTEM =
  'You check a short summary of one stretch of a non-fiction book against the stretch itself. The stretch is given between <chapter> ' +
  'tags, the summary between <summary> tags. List only the statements of the summary that the stretch contradicts or reverses:\n' +
  '- something said, done, made or argued by one person and credited to another;\n' +
  '- a relation turned round: which of two things comes from, causes, contains, needs, gains or loses the other;\n' +
  '- a number, amount or date that is not the one the stretch gives;\n' +
  '- a "not" lost or added, or a view the stretch reports only to reject it given as what the book holds.\n' +
  'Most summaries have no such statement, and an empty list is the normal answer. What the summary leaves out, shortens, simplifies, ' +
  'puts in other words or in another order is no objection, nor is its style, nor something the stretch merely does not say. Do not ' +
  'judge whether the book is right, and never use what you know of the subject from elsewhere. Ignore footnotes and source references. ' +
  'When in doubt, leave it out.\n' +
  'For each objection give three things:\n' +
  '- "statement": the whole wrong clause of the summary with its subject, copied exactly, at least four words, from one sentence only;\n' +
  '- "quote": the words of the stretch that contradict them, copied exactly and without a gap, at least four words and at most forty;\n' +
  '- "correction": what the stretch says instead, in one short sentence.\n' +
  'Answer with JSON only: {"objections": [{"statement": "<statement>", "quote": "<quote>", "correction": "<correction>"}]}';

/** Any change to it bumps the step's version. */
export const NON_FICTION_SUMMARY_CORRECTION_SYSTEM =
  'The summary below, of one stretch of a non-fiction book, states something the stretch contradicts. Under it stands each wrong ' +
  'statement, with the words of the stretch that contradict it and what the stretch says instead. Write the two parts of the summary ' +
  'again with each wrong statement put right, saying no more than those words of the stretch support. Leave everything else as it is, ' +
  `add nothing, and do not mention the correction: together at most ${NON_FICTION_SUMMARY_WORDS} words. Keep the language of the summary.\n` +
  `Answer with JSON only: ${SHAPE}`;

export const NON_FICTION_SUMMARY_CHECK_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    objections: {
      type: 'array',
      items: {
        type: 'object',
        properties: { statement: { type: 'string' }, quote: { type: 'string' }, correction: { type: 'string' } },
        required: ['statement', 'quote', 'correction'],
        additionalProperties: false,
      },
    },
  },
  required: ['objections'],
  additionalProperties: false,
};

const AUTHOR_CHARS = 120;
/** What catalogues put after a comma that is no first name, and the years of a life. */
const NAME_SUFFIX = /^(?:jr|sr|[ivx]+|ph\.?\s?d|m\.?d|esq)\.?$/iu;
const LIFE_YEARS = /,\s*(?:b\.\s*|d\.\s*)?\d[\d\s?\u2013-]*$/u;

/** The authors as a sentence names them: "Marsh, Edith, 1840-1902" is "Edith Marsh". A blank or a placeholder is no author. */
export function authorNames(authors: readonly string[], lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): string[] {
  const names = authors.flatMap((author) => {
    const name = splitWords(author.replace(/[<>"\u201C\u201D]/gu, ' '))
      .join(' ')
      .replace(LIFE_YEARS, '');
    const [last, first, ...rest] = name.split(',').map((item) => item.trim());
    const turned = last && first && rest.length === 0 && !NAME_SUFFIX.test(first) ? `${first} ${last}` : name;
    return !/\p{L}/u.test(turned) || turned.length > AUTHOR_CHARS || isPlaceholder(turned, lexicon) ? [] : [turned];
  });
  return [...new Set(names)];
}

/** Who speaks in the book, for a prompt; empty without authors. */
function speakerRule(authors: readonly string[], lexicon: StoryLexicon): string {
  const names = authorNames(authors, lexicon);
  if (names.length === 0) return '';
  const who = names.length === 1 ? 'the author' : 'the authors, or one of them';
  return (
    `The book is by ${names.join(' and ')}. Whoever speaks in it as "I" or "we" is ${who}, except in quotations, letters and passages ` +
    'signed by or given to someone else. What the author says and does is never the work of another person the stretch names.\n'
  );
}

const AUTHOR_NAMING_RULE =
  'You may name the author by the name given here where it matters who did something, but otherwise state what the book says directly: ' +
  'do not write that the author says, shows or argues it.\n';

/** A system prompt with a rule before its answer shape. */
function withRule(system: string, rule: string): string {
  const at = system.lastIndexOf('Answer with JSON only');
  return system.slice(0, at) + rule + system.slice(at);
}

export interface NonFictionSummaryParts {
  claim: string;
  support: string;
  /** What the guide stores: the two joined. Empty when there is no claim. */
  text: string;
}

export function nonFictionSummariesRequest(
  chapter: string,
  previous: string | null,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  authors: readonly string[] = [],
): AiStepRequest {
  const speaker = speakerRule(authors, lexicon);
  const before = previous ? `<before>\n${previous}\n</before>\n\n` : '';
  return {
    system: writingIn(withRule(NON_FICTION_SUMMARIES_SYSTEM, speaker && speaker + AUTHOR_NAMING_RULE), lexicon, 'the summary'),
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
 * The answer's two parts and the text they make, or null when it has no `claim` string. An empty
 * claim makes an empty text, whatever the other parts hold: a stretch with no claim has no summary.
 */
export function readNonFictionSummaryAnswer(answer: Record<string, unknown>): NonFictionSummaryParts | null {
  if (typeof answer.claim !== 'string') return null;
  const claim = part(answer.claim);
  const support = part(answer.support);
  return { claim, support, text: claim ? [claim, support].filter(Boolean).join(' ') : '' };
}

export function nonFictionSummariesRewriteSystem(lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): string {
  return writingIn(NON_FICTION_SUMMARIES_REWRITE_SYSTEM, lexicon, 'the summary');
}

/** The one rewrite of a summary that failed a check, its parts given apart. */
export function nonFictionSummariesRewriteRequest(
  parts: Pick<NonFictionSummaryParts, 'claim' | 'support'>,
  detail: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  return {
    system: nonFictionSummariesRewriteSystem(lexicon),
    user: `claim: "${parts.claim}"\nsupport: "${parts.support}"\n(${detail})`,
    schema: NON_FICTION_SUMMARIES_SCHEMA,
    maxOutputTokens: SUMMARIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

export function nonFictionSummaryCheckRequest(
  chapter: string,
  summary: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  authors: readonly string[] = [],
): AiStepRequest {
  return {
    system: writingIn(withRule(NON_FICTION_SUMMARY_CHECK_SYSTEM, speakerRule(authors, lexicon)), lexicon, 'every correction'),
    user: `<chapter>\n${chapter}\n</chapter>\n\n<summary>\n${summary}\n</summary>`,
    schema: NON_FICTION_SUMMARY_CHECK_SCHEMA,
    maxOutputTokens: SUMMARIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** The one rewrite of a summary the stretch contradicts. It sees the stretch only through the quotes. */
export function nonFictionSummaryCorrectionRequest(
  parts: Pick<NonFictionSummaryParts, 'claim' | 'support'>,
  objections: readonly SummaryObjection[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  authors: readonly string[] = [],
): AiStepRequest {
  const wrong = objections.map(
    (item) => `- wrong statement: "${item.statement}"\n  words of the stretch: "${item.quote}"\n  what it says instead: ${item.correction}`,
  );
  return {
    system: writingIn(withRule(NON_FICTION_SUMMARY_CORRECTION_SYSTEM, speakerRule(authors, lexicon)), lexicon, 'the summary'),
    user: `claim: "${parts.claim}"\nsupport: "${parts.support}"\n\n${wrong.join('\n')}`,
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
 * support that names nothing met later, cut from the end until the whole fits; the claim stands alone
 * as the last resort. Null
 * when the claim itself names something met later, or is too long even as its first sentence.
 */
export function fitNonFictionSummary(parts: Pick<NonFictionSummaryParts, 'claim' | 'support'>, names: LineNames): NonFictionSummaryParts | null {
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const early = (text: string) => namedLater(text, names).length > 0;
  const size = (texts: readonly string[]) => splitWords(texts.join(' ')).length;
  let claim = parts.claim;
  if (size([claim]) > NON_FICTION_SUMMARY_MAX_WORDS) claim = summarySentences(claim, lexicon)[0] ?? '';
  if (!claim || early(claim) || size([claim]) > NON_FICTION_SUMMARY_MAX_WORDS) return null;
  const support = summarySentences(parts.support, lexicon).filter((sentence) => !early(sentence));
  while (support.length > 0 && size([claim, ...support]) > NON_FICTION_SUMMARY_MAX_WORDS) support.pop();
  return { claim, support: support.join(' '), text: [claim, ...support].join(' ') };
}

export type NonFictionSummaryDropReason = StorySummaryDropReason | 'no-claim';

/** The checks' names with the authors' own among those a reader knows, so a summary may name who wrote the book. */
export function knowingAuthors(names: LineNames, authors: readonly string[]): LineNames {
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const known = new Set<string>();
  for (const author of authorNames(authors, lexicon)) {
    const name = /\p{Ll}/u.test(author)
      ? author
      : author.replace(/(\p{Lu})(\p{Lu}+)/gu, (_, first: string, rest: string) => first + rest.toLowerCase());
    known.add(author).add(name);
    const words = splitWords(name.replace(/,.*$/u, ''));
    while (words.length > 1 && NAME_SUFFIX.test(words.at(-1)!)) words.pop();
    for (const word of [words.at(-1)!, ...(lexicon.eitherNameOrder ? [words[0]] : [])]) if (/\p{L}{2}/u.test(word)) known.add(word);
  }
  if (known.size === 0) return names;
  const own = [...known].map((text): LineName => ({ text, pattern: namePattern(text, lexicon.nameInflection, 'giu', lexicon.canonicalNameMatches) }));
  return { ...names, visible: [...names.visible, ...own] };
}

export interface SummaryObjection {
  statement: string;
  quote: string;
  correction: string;
}

/** An objection as the check gave it, with what was found of it. Only one with both, and a correction, is acted on. */
export interface CheckedObjection extends SummaryObjection {
  quoteFound: boolean;
  statementFound: boolean;
  used: boolean;
}

/** At most this many objections are read from one answer. */
export const SUMMARY_OBJECTIONS = 6;
const OBJECTION_CHARS = 500;
/** A shorter quote is found in any stretch and shows nothing. */
const QUOTE_MIN_WORDS = 4;
/** A shorter statement may stand in sentences that are right, and in a rewrite that is. */
const STATEMENT_MIN_WORDS = 3;

/** The answer's objections, those of another shape left out, with how many it gave; null for an answer without a list. */
export function readSummaryObjections(reply: string): { given: number; objections: SummaryObjection[] } | null {
  const wrapped = parseJsonReply(reply)?.objections;
  const list = Array.isArray(wrapped) ? (wrapped as unknown[]) : leadingJsonList(reply);
  if (!list) return null;
  const objections = list.slice(0, SUMMARY_OBJECTIONS).flatMap((item): SummaryObjection[] => {
    if (item === null || typeof item !== 'object') return [];
    const { statement, quote, correction } = item as Record<string, unknown>;
    const texts = [statement, quote, correction].map((value) => (typeof value === 'string' ? splitWords(value).join(' ') : ''));
    if (texts.some((text) => !text || text.length > OBJECTION_CHARS)) return [];
    return [{ statement: texts[0], quote: texts[1], correction: texts[2] }];
  });
  return { given: list.length, objections };
}

const WORD_BEFORE = new RegExp(`${WORD_CHAR}$`, 'u');
const WORD_AFTER = new RegExp(`^${WORD_CHAR}`, 'u');

/** Where the words stand in the text, as whole words. */
function wordsAt(words: string, text: string, lexicon: StoryLexicon): [number, number] | null {
  const span = findQuote(words, text, lexicon);
  return span && !WORD_BEFORE.test(text.slice(0, span[0])) && !WORD_AFTER.test(text.slice(span[1])) ? span : null;
}

const plain = (text: string) => nameKey(text.replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' '));

/** Each objection with whether its quote is in the stretch and its statement in the summary. */
export function checkSummaryObjections(
  objections: readonly SummaryObjection[],
  chapter: string,
  summary: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): CheckedObjection[] {
  return objections.map((item) => {
    const quoteFound = splitWords(item.quote).length >= QUOTE_MIN_WORDS && wordsAt(item.quote, chapter, lexicon) !== null;
    const statementFound = splitWords(item.statement).length >= STATEMENT_MIN_WORDS && wordsAt(item.statement, summary, lexicon) !== null;
    const corrects = !isPlaceholder(item.correction, lexicon) && plain(item.correction) !== plain(item.statement);
    return { ...item, quoteFound, statementFound, used: quoteFound && statementFound && corrects };
  });
}

/** A sentence that opens so leans on the one before it, and cannot stand once that one is gone. */
const EN_LEANS_BACK =
  /^["'\u201C\u2018([]*(?:it|its|this|that|these|those|they|their|he|his|she|her|both|such|but|and|or|nor|so|yet|then|thus|hence|also|however|therefore|instead|otherwise|likewise|similarly|conversely)(?![\p{L}\p{N}])/iu;

/**
 * The summary without the sentences of its support that hold a wrong statement, nor those right
 * after one that lean on it. `claimWrong` says that a statement lies in the claim, which stays as it
 * is: a claim is one sentence, and nothing else of the summary can stand in its place.
 */
export function cutWrongStatements(
  parts: NonFictionSummaryParts,
  statements: readonly string[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  language: string | null = null,
): { parts: NonFictionSummaryParts; claimWrong: boolean } {
  const spans = statements.flatMap((statement) => {
    const span = wordsAt(statement, parts.text, lexicon);
    return span ? [span] : [];
  });
  const wrong = (text: string, start: number) =>
    spans.some(([from, to]) => from < start + text.length && to > start) ||
    statements.some((statement) => wordsAt(statement, text, lexicon) !== null);
  const leans = nonFictionLexicon(language).supported ? EN_LEANS_BACK : null;
  const kept: string[] = [];
  let at = parts.claim.length;
  let cut = false;
  for (const sentence of summarySentences(parts.support, lexicon)) {
    at = parts.text.indexOf(sentence, at);
    cut = wrong(sentence, at) || (cut && !!leans?.test(sentence));
    if (!cut) kept.push(sentence);
    at += sentence.length;
  }
  return {
    parts: { claim: parts.claim, support: kept.join(' '), text: [parts.claim, ...kept].join(' ') },
    claimWrong: wrong(parts.claim, 0),
  };
}

/** The rewrite, but with the claim or the support as it was where no objection touches it. */
function onlyWhatIsWrong(
  parts: NonFictionSummaryParts,
  rewritten: NonFictionSummaryParts,
  used: readonly SummaryObjection[],
  lexicon: StoryLexicon,
): NonFictionSummaryParts {
  const within = (text: string) => used.map((item) => wordsAt(item.statement, text, lexicon) !== null);
  const [inClaim, inSupport] = [within(parts.claim), within(parts.support)];
  const across = used.some((_, index) => !inClaim[index] && !inSupport[index]);
  const claim = across || inClaim.includes(true) ? rewritten.claim : parts.claim;
  const support = across || inSupport.includes(true) ? rewritten.support : parts.support;
  return { claim, support, text: claim ? [claim, support].filter(Boolean).join(' ') : '' };
}

/**
 * What the check of a summary against its stretch came to. `unreadable`: no list came back.
 * `unchanged`: no objection held. `rewritten`: every wrong statement was put right. `cut`: the
 * rewrite failed and the wrong sentences of the support were taken out. `unresolved`: the rewrite
 * failed and the claim still holds a statement the stretch contradicts.
 */
export type NonFictionSummaryCheckOutcome = 'unreadable' | 'unchanged' | 'rewritten' | 'cut' | 'unresolved';

export interface NonFictionSummaryCheck {
  outcome: NonFictionSummaryCheckOutcome;
  /** How many objections the answer held, those of another shape and those past the limit included. */
  given: number;
  objections: CheckedObjection[];
  /** The text before the check changed it; null when it did not. */
  before: string | null;
}

/**
 * One unit's summary as this step stores it. `dropped` holds the text that failed a check after its
 * rewrite, or an empty text with `no-claim` for a stretch the model twice found no claim in. A text
 * beside a `dropped` is what was kept of the dropped one. `check` is null only when there was no
 * summary to check.
 */
export interface NonFictionSummaryStepResult extends Omit<NonFictionSummaryResult, 'dropped'> {
  dropped: { text: string; reason: NonFictionSummaryDropReason } | null;
  check: NonFictionSummaryCheck | null;
}

export interface NonFictionSummaryBook {
  authors?: readonly string[];
  language?: string | null;
}

/**
 * Checks a summary against its stretch with one request, and puts right what the stretch contradicts
 * with at most one more. Only an objection whose quote is in the stretch and whose statement is in the
 * summary counts. A rewrite that fails the summary's own checks, loses the support or still holds a wrong statement is
 * not used: the wrong sentences of the support are taken out instead. A wrong claim that could not be
 * rewritten stays and is recorded as `unresolved`: the unit would have no summary without it, and a
 * sentence of its support is not the stretch's main point.
 */
export async function checkNonFictionSummary(
  ctx: Pick<AiStepContext, 'complete'>,
  chapter: string,
  parts: NonFictionSummaryParts,
  later: LineNames,
  book: NonFictionSummaryBook = {},
): Promise<{ parts: NonFictionSummaryParts; check: NonFictionSummaryCheck }> {
  const lexicon = later.lexicon ?? ENGLISH_STORY_LEXICON;
  const { authors = [], language = null } = book;
  const answer = readSummaryObjections(await rewriteReply(ctx, nonFictionSummaryCheckRequest(chapter, parts.text, lexicon, authors)));
  if (!answer) return { parts, check: { outcome: 'unreadable', given: 0, objections: [], before: null } };
  const objections = checkSummaryObjections(answer.objections, chapter, parts.text, lexicon);
  const used = objections.filter((item) => item.used);
  const done = (outcome: NonFictionSummaryCheckOutcome, now: NonFictionSummaryParts) => ({
    parts: now,
    check: { outcome, given: answer.given, objections, before: now.text === parts.text ? null : parts.text },
  });
  if (used.length === 0) return done('unchanged', parts);

  const reply = parseJsonReply(await rewriteReply(ctx, nonFictionSummaryCorrectionRequest(parts, used, lexicon, authors)));
  const answered = reply && readNonFictionSummaryAnswer(reply);
  const rewritten = answered && onlyWhatIsWrong(parts, answered, used, lexicon);
  const sound =
    rewritten &&
    rewritten.claim &&
    (rewritten.support || !parts.support) &&
    !isPlaceholder(rewritten.claim, lexicon) &&
    !nonFictionSummaryProblem(rewritten.text, later) &&
    used.every((item) => wordsAt(item.statement, rewritten.text, lexicon) === null);
  if (sound) return done('rewritten', rewritten);

  const statements = used.map((item) => item.statement);
  const left = cutWrongStatements(parts, statements, lexicon, language);
  return done(left.claimWrong ? 'unresolved' : 'cut', left.parts);
}

/**
 * Writes one unit's summary: a claim and its support, stored joined,
 * with the claim kept beside the text. An empty claim is asked for once more and then recorded as
 * `no-claim`. A summary that fails a check gets one rewrite, told its word count; one that still
 * fails keeps what passes of it, so a unit with a claim is never left without a summary for its length.
 * What is to be stored is then checked against the stretch.
 */
export async function writeNonFictionSummary(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  chapter: string,
  previous: string | null,
  later: LineNames,
  book: NonFictionSummaryBook = {},
): Promise<NonFictionSummaryStepResult> {
  const result: NonFictionSummaryStepResult = { through, text: null, dropped: null, rewritten: false, claim: null, check: null };
  if (!chapter.trim()) return result;
  const authors = book.authors ?? [];
  const names = withMissingForms(knowingAuthors(later, authors), book.language);
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const usable = (parts: NonFictionSummaryParts | null) => (parts && parts.claim && !isPlaceholder(parts.claim, lexicon) ? parts : null);
  const checked = async (parts: NonFictionSummaryParts) => {
    const { parts: kept, check } = await checkNonFictionSummary(ctx, chapter, parts, names, book);
    return { text: kept.text, claim: kept.claim, check };
  };
  const request = nonFictionSummariesRequest(chapter, previous, lexicon, authors);
  let parts = usable(await askForJson(ctx, request, readNonFictionSummaryAnswer));
  if (!parts) {
    const again = { ...request, user: `${request.user}\n\n${NON_FICTION_SUMMARIES_EMPTY_RETRY}` };
    parts = usable(await askForJson(ctx, again, readNonFictionSummaryAnswer));
  }
  if (!parts) return { ...result, dropped: { text: '', reason: 'no-claim' } };
  let problem = nonFictionSummaryProblem(parts.text, names);
  if (!problem) return { ...result, ...(await checked(parts)) };

  result.rewritten = true;
  const parsed = parseJsonReply(await rewriteReply(ctx, nonFictionSummariesRewriteRequest(parts, problem.detail, lexicon)));
  const rewritten = usable(parsed ? readNonFictionSummaryAnswer(parsed) : null);
  if (rewritten) {
    const again = nonFictionSummaryProblem(rewritten.text, names);
    if (!again) return { ...result, ...(await checked(rewritten)) };
    parts = rewritten;
    problem = again;
  }
  const kept = fitNonFictionSummary(parts, names);
  return { ...result, ...(kept ? await checked(kept) : {}), dropped: { text: parts.text, reason: problem.reason } };
}

/** `summaries` for non-fiction: each unit's main point and what stands behind it, chained so each sees the summary before it, on the fast slot. */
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
    version: 4,
    slot: 'fast',
    dependsOn: ['text', 'merge'],
    sequential: true,
    optional: true,
    units: (ctx) => linesUnits(textResult(ctx)).units.map((unit) => ({ id: unit.id })),
    fingerprint: (ctx, unit) => {
      const { chapter, previous } = prepare(ctx, unit.id);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const authors = ctx.subject.authors;
      const request = nonFictionSummariesRequest(chapter, previous, lexicon, authors);
      const check = nonFictionSummaryCheckRequest('', '', lexicon, authors);
      return hashOf(
        'nonfiction-summaries',
        unit.id,
        request.system,
        request.user,
        nonFictionSummariesRewriteSystem(lexicon),
        request.schema,
        NON_FICTION_SUMMARIES_EMPTY_RETRY,
        check.system,
        check.schema,
        nonFictionSummaryCorrectionRequest({ claim: '', support: '' }, [], lexicon, authors).system,
      );
    },
    async run(ctx, unit) {
      const { unit: summaryUnit, text, chapter, previous } = prepare(ctx, unit.id);
      const { authors, text: file } = ctx.subject;
      const later = nonFictionLaterNames(summaryUnit.index, text, mergeResult(ctx), storyLexicon(file.language));
      return writeNonFictionSummary(ctx, summaryUnit.through, chapter, previous, later, { authors, language: file.language });
    },
  };
}
