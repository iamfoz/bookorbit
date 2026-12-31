import type { AiStep, AiStepContext, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { askForJson, leadingJsonList, parseJsonReply, rewriteReply } from '../json-reply';
import { isPlaceholder, linesUnits, namedLater, type LineName, type LineNames } from '../lines-step';
import { WORD_CHAR, nameKey, namePattern, splitWords, straight } from '../name-text';
import { unitText } from '../profiles-step';
import { mergeResult, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryLinesThrough, StorySummaryDropReason } from '../story-guide.types';
import { SUMMARIES_MAX_OUTPUT_TOKENS, previousSummary } from '../summaries-step';
import { findQuote } from '../ties-step';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { nonFictionLexicon } from './nonfiction-lexicon';
import { nonFictionLaterNames, withMissingForms } from './nonfiction-lines-step';
import { pronounSentences } from './nonfiction-pronouns';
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

/**
 * The check goes through the summary statement by statement, since a model asked only for what is
 * wrong answers that nothing is. The quote comes before the verdict: a model that does not reason
 * first would otherwise look for words to suit a verdict already given. Any change to it bumps the step's version.
 */
export const NON_FICTION_SUMMARY_CHECK_SYSTEM =
  'You check a short summary of one stretch of a non-fiction book against the stretch itself. The stretch is given between <chapter> ' +
  'tags, the summary between <summary> tags. Go through the summary from its first word to its last and split every sentence into its ' +
  'single statements, one relation each: "Rain fills the pond and the well" holds two, that rain fills the pond and that rain fills the ' +
  'well. Leave out none, and judge each by itself.\n' +
  'For each statement give five things, in this order:\n' +
  '- "clause": the words of the summary it stands in, copied exactly and without a gap: the shortest run that holds it, at least four ' +
  'words, never past a semicolon or the end of a sentence. Two statements may share a clause;\n' +
  '- "statement": the single statement in plain words, with its subject named;\n' +
  '- "quote": the words of the stretch that say most about the very thing this statement speaks of, copied exactly and without a gap, at ' +
  'least four words and at most twenty; empty when the stretch says nothing of it;\n' +
  '- "verdict": "supported", "contradicted" or "not found", in these English words;\n' +
  '- "correction": for a contradicted statement, what the stretch says instead, in one short sentence; empty for any other.\n' +
  'A statement is contradicted when it and the stretch cannot both be right:\n' +
  '- something said, done, made or argued by one person and credited to another;\n' +
  '- a property, material, step or result given to another thing, place or experiment than the one the stretch gives it to;\n' +
  '- a relation turned round: which of two things comes from, causes, contains, needs, gains or loses the other;\n' +
  '- a number, amount or date that is not the one the stretch gives;\n' +
  '- a "not" lost or added, or a view the stretch reports only to reject it given as what the book holds.\n' +
  'It is supported when the stretch says it too, be it in other words, at more length, more exactly or in another order: leaving out, ' +
  'shortening and rewording are no error. It is not found when the stretch merely does not say it. When only half of a clause is wrong, ' +
  'only the statement of that half is contradicted. Do not judge whether the book is right, and never use what you know of the subject ' +
  'from elsewhere. Ignore footnotes and source references.\n' +
  'Answer with JSON only: {"statements": [{"clause": "<clause>", "statement": "<statement>", "quote": "<quote>", "verdict": "<verdict>", ' +
  '"correction": "<correction>"}]}';

/** Any change to it bumps the step's version. */
export const NON_FICTION_SUMMARY_CORRECTION_SYSTEM =
  'The summary below, of one stretch of a non-fiction book, states something the stretch contradicts. Under it stand the numbered ' +
  'sentences of the summary, or clauses of one, that are wrong. Each has the most words it may take and every fault in it: what is wrong ' +
  'in it, what is so instead, and the passage of the stretch that shows it. Write each of them again with every fault put right:\n' +
  '- change only what is wrong. Keep every other name, date, number and fact in it. Where the fault cannot be put right in a few words, ' +
  'leave the wrong words out and keep the rest;\n' +
  '- write it in the brief style of the summary, as a part of it: it takes the place of the old words, between the words that stand ' +
  'before and after them;\n' +
  '- use the passage only to see what is so. Do not copy its wording at length, and add nothing else from it;\n' +
  '- say what is so and not what is not. Do not mention the stretch, the passage or the correction;\n' +
  '- name a person where "he", "she", "him" or "her" could be taken for someone else.\n' +
  'Keep the language of the summary.\n' +
  'Answer with JSON only: {"sentences": [{"number": <number>, "sentence": "<the sentence or clause written again>"}]}';

/**
 * A second look at statements of a summary, each beside the passage it rests on. It is told no
 * earlier verdict. Any change to it bumps the step's version.
 */
export const NON_FICTION_SUMMARY_LOOK_SYSTEM =
  'Between <summary> tags stands a short summary of one stretch of a non-fiction book. Under it stand numbered statements from the ' +
  'summary, right or wrong, each with a passage of the stretch. Judge each statement by its own passage alone. The summary only shows who ' +
  'or what a "he", "her" or "it" in a statement is: it may be wrong itself and proves nothing.\n' +
  'For each statement give five things, in this order:\n' +
  '- "number": its number;\n' +
  '- "statement": the statement in plain words, with each person and thing in it named: who or what does it, and to whom or what;\n' +
  '- "says": what the passage says of just that, in one short sentence, with the same care for who, whom, what and how much. Read its ' +
  'sentences whole: a "not", "far from" or "it was wrongly held" governs the words after it. In a quoted speech or a letter "I" is ' +
  'whoever speaks there, and "you" whoever is spoken to. Where the passage says nothing of it, say so;\n' +
  '- "verdict": "supported", "contradicted" or "not found", in these English words;\n' +
  '- "correction": for a contradicted statement, what is so by the passage, in one short sentence that names who or what it speaks of: ' +
  'say what is so, not what is not; empty for any other.\n' +
  'A statement is contradicted when it and the passage cannot both be right:\n' +
  '- something said, done, made or argued by one person and credited to another, or done to one and said of another;\n' +
  '- a property, material, step or result given to another thing, place or person than the passage gives it to;\n' +
  '- a relation turned round: which of two comes from, causes, contains, needs, gains or loses the other;\n' +
  '- a number, amount or date that is not the one the passage gives;\n' +
  '- a "not" lost or added, or a view the passage reports only to reject it given as what the book holds.\n' +
  'It is supported when the passage says it too, be it in other words, at more length, more exactly or in another order: leaving out, ' +
  'shortening and rewording are no error. It is not found when the passage does not say it or leaves it open. Do not judge whether the ' +
  'book is right, and never use what you know of the subject from elsewhere. Ignore footnotes and source references.\n' +
  'Answer with JSON only: {"statements": [{"number": <number>, "statement": "<statement>", "says": "<what the passage says>", ' +
  '"verdict": "<verdict>", "correction": "<correction>"}]}';

/**
 * Whether a corrected sentence still has its fault. It is told the fault, unlike a second look: a
 * whole sentence judged only by a passage that covers a part of it comes out as "not found", wrong or
 * not. Any change to it bumps the step's version.
 */
export const NON_FICTION_SUMMARY_JUDGE_SYSTEM =
  'Between <summary> tags stands a short summary of one stretch of a non-fiction book. Some of its sentences, or clauses of one, had a ' +
  'fault and were written again. Under the summary stands each of them as it is now, numbered, with the fault it had, what is so instead ' +
  'and the passage of the stretch that shows it. Some still have the fault: find out which. The summary only shows who or what a "he", ' +
  '"her" or "it" in a sentence is, and what stands beside it.\n' +
  'For each give three things, in this order:\n' +
  '- "number": its number;\n' +
  '- "now": what the sentence as it is now says on the matter of the fault, in plain words, with each person and thing in it named: who ' +
  'or what does it, and to whom or what. Take it from the sentence itself, not from what is so. Where it no longer speaks of that, say so;\n' +
  '- "verdict": "wrong" or "right", in these English words.\n' +
  'It is wrong when what you wrote under "now":\n' +
  '- still says the fault, be it in other words, or with only the words around it changed;\n' +
  '- cannot be right together with what is so or with the passage: another person, thing, number or date, a relation turned round, a ' +
  '"not" lost or added;\n' +
  '- contradicts itself or makes no sense.\n' +
  'It is right when the fault is gone, be it put right or left out. Leaving out, shortening and rewording are no error. Whatever else ' +
  'the sentence says is not in question, and that the passage does not mention it is no fault. Never use what you know of the subject ' +
  'from elsewhere.\n' +
  'Answer with JSON only: {"sentences": [{"number": <number>, "now": "<what it says now>", "verdict": "<verdict>"}]}';

const STATEMENT_FIELDS = ['clause', 'statement', 'quote', 'verdict', 'correction'] as const;

export const NON_FICTION_SUMMARY_CHECK_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    statements: {
      type: 'array',
      items: {
        type: 'object',
        properties: Object.fromEntries(STATEMENT_FIELDS.map((field) => [field, { type: 'string' }])),
        required: [...STATEMENT_FIELDS],
        additionalProperties: false,
      },
    },
  },
  required: ['statements'],
  additionalProperties: false,
};

export const NON_FICTION_SUMMARY_CORRECTION_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    sentences: {
      type: 'array',
      items: {
        type: 'object',
        properties: { number: { type: 'integer' }, sentence: { type: 'string' } },
        required: ['number', 'sentence'],
        additionalProperties: false,
      },
    },
  },
  required: ['sentences'],
  additionalProperties: false,
};

export const NON_FICTION_SUMMARY_JUDGE_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    sentences: {
      type: 'array',
      items: {
        type: 'object',
        properties: { number: { type: 'integer' }, now: { type: 'string' }, verdict: { type: 'string' } },
        required: ['number', 'now', 'verdict'],
        additionalProperties: false,
      },
    },
  },
  required: ['sentences'],
  additionalProperties: false,
};

export const NON_FICTION_SUMMARY_LOOK_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    statements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          number: { type: 'integer' },
          statement: { type: 'string' },
          says: { type: 'string' },
          verdict: { type: 'string' },
          correction: { type: 'string' },
        },
        required: ['number', 'statement', 'says', 'verdict', 'correction'],
        additionalProperties: false,
      },
    },
  },
  required: ['statements'],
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
    system: writingIn(withRule(NON_FICTION_SUMMARY_CHECK_SYSTEM, speakerRule(authors, lexicon)), lexicon, 'every statement and every correction'),
    user: `<chapter>\n${chapter}\n</chapter>\n\n<summary>\n${summary}\n</summary>`,
    schema: NON_FICTION_SUMMARY_CHECK_SCHEMA,
    maxOutputTokens: SUMMARIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** What a second look judges: a statement of the summary, and the passage it rests on. */
export interface SummaryLook {
  text: string;
  passage: string;
}

/** One request to judge statements against their passages, the summary shown for what its pronouns stand for. */
export function nonFictionSummaryLookRequest(
  summary: string,
  looks: readonly SummaryLook[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  authors: readonly string[] = [],
): AiStepRequest {
  const items = looks.map(({ text, passage }, index) => `${index + 1}. statement: ${text}\n   passage: ${passage}`);
  return {
    system: writingIn(
      withRule(NON_FICTION_SUMMARY_LOOK_SYSTEM, speakerRule(authors, lexicon)),
      lexicon,
      'every statement, what the passage says and every correction',
    ),
    user: `<summary>\n${summary}\n</summary>\n\n${items.join('\n\n')}`,
    schema: NON_FICTION_SUMMARY_LOOK_SCHEMA,
    maxOutputTokens: SUMMARIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** What was wrong in a sentence, what is so instead, and the passage that shows it. */
export interface SummaryFault {
  statement: string;
  correction: string;
  passage: string;
}

/** One request to judge whether corrected sentences still have a fault, each once per fault it had, the new summary shown. */
export function nonFictionSummaryJudgeRequest(
  summary: string,
  corrected: readonly (SummaryFault & { text: string })[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  authors: readonly string[] = [],
): AiStepRequest {
  const items = corrected.map(
    ({ text, statement, correction, passage }, index) =>
      `${index + 1}. sentence: ${text}\n   fault it had: ${statement}\n   what is so: ${correction}\n   passage: ${passage}`,
  );
  return {
    system: writingIn(withRule(NON_FICTION_SUMMARY_JUDGE_SYSTEM, speakerRule(authors, lexicon)), lexicon, 'what each sentence says now'),
    user: `<summary>\n${summary}\n</summary>\n\n${items.join('\n\n')}`,
    schema: NON_FICTION_SUMMARY_JUDGE_SCHEMA,
    maxOutputTokens: SUMMARIES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** A sentence or clause of a summary to be put right, with all that is wrong in it. */
export interface SummaryCorrection {
  text: string;
  maxWords: number;
  faults: readonly SummaryFault[];
}

/** The one request to put wrong sentences right. It sees the stretch only through the passages round the quotes. */
export function nonFictionSummaryCorrectionRequest(
  parts: Pick<NonFictionSummaryParts, 'claim' | 'support'>,
  wrong: readonly SummaryCorrection[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  authors: readonly string[] = [],
): AiStepRequest {
  const items = wrong.map(({ text, maxWords, faults }, index) =>
    [
      `${index + 1}. sentence: ${text}\n   at most ${maxWords} words`,
      ...faults.map((fault) => `   wrong in it: ${fault.statement}\n   what is so: ${fault.correction}\n   passage: ${fault.passage}`),
    ].join('\n'),
  );
  return {
    system: writingIn(withRule(NON_FICTION_SUMMARY_CORRECTION_SYSTEM, speakerRule(authors, lexicon)), lexicon, 'every sentence'),
    user: `claim: "${parts.claim}"\nsupport: "${parts.support}"\n\n${items.join('\n\n')}`,
    schema: NON_FICTION_SUMMARY_CORRECTION_SCHEMA,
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

interface Piece {
  text: string;
  /** Where it stands in the text it was cut from. */
  at: number;
}

function sentencePieces(text: string, lexicon: StoryLexicon): Piece[] {
  const sentences: Piece[] = [];
  let from = 0;
  const add = (to: number) => {
    const raw = text.slice(from, to);
    const sentence = raw.trim();
    if (sentence) sentences.push({ text: sentence, at: from + raw.indexOf(sentence) });
    from = to;
  };
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    const word = LAST_WORD.exec(text.slice(from, end))?.[1] ?? '';
    const short = word.toLowerCase();
    if (word.length === 1 || lexicon.titles.has(short) || lexicon.honorifics.has(short)) continue;
    add(end);
  }
  add(text.length);
  return sentences;
}

/** The sentences of a text. The full stop of a title or of an initial ("Dr. Hale", "J. Hale") ends none. */
export function summarySentences(text: string, lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): string[] {
  return sentencePieces(text, lexicon).map((sentence) => sentence.text);
}

const FULL_WIDTH_END = /[\u3002\uFF01\uFF1F]/u;
const END_MARK = /[.!?\u2026\u3002\uFF01\uFF1F]["'\u201D\u2019)\]]*$/u;
/** A Greek ";" is a question mark. */
const SEMICOLON = /(?<!\p{Script=Greek})(?:;(?=\s)|\uFF1B|\u061B)/gu;
const CLOSED_BY = new Map([
  ['(', ')'],
  ['[', ']'],
  ['"', '"'],
  ['\u201C', '\u201D'],
  ['\u201E', '\u201C'],
  ['\u00AB', '\u00BB'],
  ['\u300C', '\u300D'],
]);
/** Fewer words left to open a sentence are the rest of a list, not a clause of their own. */
const CLAUSE_MIN_WORDS = 3;
/** A sentence or clause that opens so leans on the one before it, and cannot stand once that one is gone. */
const EN_LEANS_BACK =
  /^["'\u201C\u2018([]*(?:it|its|this|that|these|those|they|their|he|his|she|her|both|such|but|and|or|nor|so|yet|then|thus|hence|also|however|therefore|instead|otherwise|likewise|similarly|conversely)(?![\p{L}\p{N}])/iu;
/** What besides opens a clause, though not a sentence, that leans on the one before it. */
const EN_CLAUSE_LEANS_BACK =
  /^["'\u201C\u2018([]*(?:while|whereas|which|who|whom|whose|where|when|because|since|as|though|although|for|with|some|others?|another|the (?:others?|former|latter|same|rest|second|third|fourth|last)|(?:after|against|among|before|beside|besides|by|from|in|like|of|on|through|to|under|with|without) (?:him|her|it|this|that|these|those|them))(?![\p{L}\p{N}])/iu;

/** The clauses of a sentence, cut at its semicolons only, and at none within brackets or quotation marks. */
function sentenceClauses(sentence: string): Piece[] {
  const clauses: Piece[] = [];
  const semicolons = new Set(Array.from(sentence.matchAll(SEMICOLON), (match) => match.index));
  const open: string[] = [];
  let from = 0;
  const add = (to: number) => {
    const raw = sentence.slice(from, to);
    const text = raw.trim();
    if (text) clauses.push({ text, at: from + raw.indexOf(text) });
  };
  for (let index = 0; index < sentence.length; index++) {
    const char = sentence[index];
    if (open.at(-1) === char) open.pop();
    else if (CLOSED_BY.has(char)) open.push(CLOSED_BY.get(char)!);
    else if (open.length === 0 && semicolons.has(index)) {
      add(index + 1);
      from = index + 1;
    }
  }
  add(sentence.length);
  return clauses;
}

function capitalised(text: string): string {
  const first = String.fromCodePoint(text.codePointAt(0) ?? 32);
  return first.toLocaleUpperCase() + text.slice(first.length);
}

/** Some clauses of a sentence as a sentence of their own. */
function clausesAsSentence(sentence: string, kept: readonly Piece[]): string {
  const body = kept.map((clause) => clause.text).join(' ');
  const bare = body.replace(/\s*[;,\uFF1B\u061B]$/u, '');
  const ended = END_MARK.test(body) || STOPS.test(bare) || CLOSED_WITH_STOP.test(bare);
  return capitalised(ended ? bare : bare + (FULL_WIDTH_END.test(sentence) ? '\u3002' : '.'));
}

/**
 * The clauses of a sentence that can stand without the `bad` ones. One that leans on a clause taken
 * out goes with it, as does all that a clause with a colon led into, or that an opening one with a
 * pronoun for its subject did ("It lists the tools; the men; and the wages"). What leans is known
 * for English only: in any other language nothing after the first bad clause is kept.
 */
function standingClauses(clauses: readonly Piece[], bad: (clause: Piece) => boolean, english: boolean): { kept: Piece[]; endsCut: boolean } {
  const kept: Piece[] = [];
  let cut = false;
  for (const clause of clauses) {
    const leans = cut && (EN_LEANS_BACK.test(clause.text) || EN_CLAUSE_LEANS_BACK.test(clause.text));
    const fragment = cut && kept.length === 0 && splitWords(clause.text).length < CLAUSE_MIN_WORDS;
    cut = bad(clause) || leans || fragment;
    if (!cut) kept.push(clause);
    else if (!english || clause.text.includes(':') || (clause === clauses[0] && EN_LEANS_BACK.test(clause.text))) return { kept, endsCut: true };
  }
  return { kept, endsCut: cut };
}

/**
 * What of a summary that fails the checks can still be shown: its claim, with every sentence of the
 * support that names nothing met later, cut from the end until the whole fits; the claim stands alone
 * as the last resort. A sentence with a fault gives up only the clauses that have it, cut at its
 * semicolons, and a claim keeps the clauses before its first fault. Null when the claim opens with
 * something met later, or with a clause that is too long.
 */
export function fitNonFictionSummary(
  parts: Pick<NonFictionSummaryParts, 'claim' | 'support'>,
  names: LineNames,
  language: string | null = null,
): NonFictionSummaryParts | null {
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const { supported: english } = nonFictionLexicon(language);
  const early = (text: string) => namedLater(text, names).length > 0;
  const size = (texts: readonly string[]) => splitWords(texts.join(' ')).length;
  const long = (...texts: string[]) => size(texts) > NON_FICTION_SUMMARY_MAX_WORDS;

  let claim = parts.claim;
  if (early(claim) || long(claim)) {
    const first = summarySentences(claim, lexicon)[0] ?? '';
    const kept: Piece[] = [];
    for (const clause of sentenceClauses(first)) {
      const longer = clausesAsSentence(first, [...kept, clause]);
      if (early(longer) || long(longer)) break;
      kept.push(clause);
    }
    if (kept.length === 0) return null;
    claim = clausesAsSentence(first, kept);
  }
  if (!claim) return null;

  const support = summarySentences(parts.support, lexicon).flatMap((sentence): string[] => {
    if (!early(sentence)) return [sentence];
    const { kept } = standingClauses(sentenceClauses(sentence), (clause) => early(clause.text), english);
    const left = kept.length > 0 ? clausesAsSentence(sentence, kept) : '';
    return left && !early(left) ? [left] : [];
  });
  while (support.length > 0 && long(claim, ...support)) {
    const last = support.pop()!;
    const clauses = sentenceClauses(last).slice(0, -1);
    if (clauses.length > 0) support.push(clausesAsSentence(last, clauses));
  }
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

export type SummaryVerdict = 'supported' | 'contradicted' | 'not found';

export type SummaryJudgement = 'right' | 'wrong';

/** A statement the check called contradicted. */
export interface SummaryObjection {
  /** The words of the summary the wrong statement stands in; they may hold a right one too. */
  clause: string;
  statement: string;
  quote: string;
  correction: string;
}

/** An objection with what was found of it and what became of it; its correction is the one acted on. */
export interface CheckedObjection extends SummaryObjection {
  quoteFound: boolean;
  clauseFound: boolean;
  /** What the second look says of the statement; null when it was not asked. */
  second: SummaryVerdict | 'missing' | null;
  /** Whether the correction of its sentence was judged to be rid of it; null when it was not asked. */
  rewrite: SummaryJudgement | 'missing' | null;
  /** Whether it was acted on. */
  used: boolean;
}

/** How the check judged the statements of a summary; one with another verdict, or none, is in no count. */
export interface SummaryVerdicts {
  supported: number;
  contradicted: number;
  notFound: number;
}

/** At most this many statements of one summary get a second look. */
export const SUMMARY_OBJECTIONS = 6;
/** At most this many are stored, those acted on first, then those looked at. */
export const SUMMARY_OBJECTIONS_STORED = 12;
const OBJECTION_CHARS = 500;
/** A shorter quote is found in any stretch and shows nothing. */
const QUOTE_MIN_WORDS = 4;
/** A shorter clause may stand in sentences that are right. */
const CLAUSE_FOUND_MIN_WORDS = 3;
/** How many words a correction may add to a sentence, and all of them to the summary. */
export const SUMMARY_CORRECTION_MORE_WORDS = 15;

function verdictOf(value: unknown): SummaryVerdict | null {
  const word = typeof value === 'string' ? value.toLowerCase().replace(/[^a-z]/gu, '') : '';
  if (word === 'notfound') return 'not found';
  return word === 'supported' || word === 'contradicted' ? word : null;
}

/** A text field on one line; empty when it is missing or far too long. */
function textField(value: unknown): string {
  const text = typeof value === 'string' ? splitWords(value).join(' ') : '';
  return text.length > OBJECTION_CHARS ? '' : text;
}

/** The list a reply wraps under a key, or that it is. */
function listOf(reply: string, key: string): unknown[] | null {
  const wrapped = parseJsonReply(reply)?.[key];
  return Array.isArray(wrapped) ? (wrapped as unknown[]) : leadingJsonList(reply);
}

/**
 * What `read` finds in the items of a list, by their number from 1 to `count`; the first to a number
 * counts. Null when it finds nothing, or when the list counts from 0: all in it would then fall on
 * the wrong number.
 */
function byNumber<T>(list: readonly unknown[] | null, count: number, read: (item: Record<string, unknown>) => T | null): Map<number, T> | null {
  const found = new Map<number, T>();
  for (const item of list ?? []) {
    if (item === null || typeof item !== 'object') continue;
    const { number: given } = item as Record<string, unknown>;
    const number = typeof given === 'string' ? Number(/^\s*(\d+)\.?\s*$/u.exec(given)?.[1] ?? NaN) : given;
    if (number === 0) return null;
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > count || found.has(number)) continue;
    const value = read(item as Record<string, unknown>);
    if (value !== null) found.set(number, value);
  }
  return found.size > 0 ? found : null;
}

/**
 * The answer's statements: how many it gave, how it judged them, and all it calls contradicted, a
 * field that is missing or far too long left empty. Null for an answer without a list, or with none
 * that holds a verdict: a summary always states something, so that one was not checked.
 */
export function readSummaryObjections(reply: string): { given: number; verdicts: SummaryVerdicts; objections: SummaryObjection[] } | null {
  const list = listOf(reply, 'statements');
  if (!list) return null;
  const verdicts: SummaryVerdicts = { supported: 0, contradicted: 0, notFound: 0 };
  const objections: SummaryObjection[] = [];
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const field = (key: (typeof STATEMENT_FIELDS)[number]) => textField((item as Record<string, unknown>)[key]);
    const verdict = verdictOf(field('verdict'));
    if (!verdict) continue;
    verdicts[verdict === 'not found' ? 'notFound' : verdict]++;
    if (verdict !== 'contradicted') continue;
    objections.push({ clause: field('clause'), statement: field('statement'), quote: field('quote'), correction: field('correction') });
  }
  const judged = verdicts.supported + verdicts.contradicted + verdicts.notFound;
  return judged > 0 ? { given: list.length, verdicts, objections } : null;
}

/** What a look says of each statement, by its number. */
export function readSummaryLook(reply: string, count: number): Map<number, { verdict: SummaryVerdict; correction: string }> | null {
  return byNumber(listOf(reply, 'statements'), count, (item) => {
    const verdict = verdictOf(item.verdict);
    return verdict && { verdict, correction: textField(item.correction) };
  });
}

/** Whether each corrected sentence is right now, by its number. */
export function readSummaryJudgements(reply: string, count: number): Map<number, SummaryJudgement> | null {
  return byNumber(listOf(reply, 'sentences'), count, ({ verdict }) => {
    const word = typeof verdict === 'string' ? verdict.toLowerCase().replace(/[^a-z]/gu, '') : '';
    return word === 'right' || word === 'wrong' ? word : null;
  });
}

/** The sentences written again, each on one line and with its no-break spaces, by their number. */
export function readSummaryCorrections(reply: string, count: number): Map<number, string> | null {
  return byNumber(listOf(reply, 'sentences'), count, ({ sentence }) =>
    typeof sentence === 'string' ? sentence.replace(/[^\S\u00A0\u202F]+/gu, ' ').trim() || null : null,
  );
}

const WORD_BEFORE = new RegExp(`${WORD_CHAR}$`, 'u');
const WORD_AFTER = new RegExp(`^${WORD_CHAR}`, 'u');

/** Where the words stand in the text, as whole words. */
function wordsAt(words: string, text: string, lexicon: StoryLexicon): [number, number] | null {
  const span = findQuote(words, text, lexicon);
  return span && !WORD_BEFORE.test(text.slice(0, span[0])) && !WORD_AFTER.test(text.slice(span[1])) ? span : null;
}

/**
 * The passage a quote stands in: every sentence it touches, whole, with one more on either side
 * within its paragraph. A quote alone may leave out the "not" before it, or who speaks to whom.
 */
export function passageRound(
  quote: string,
  chapter: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  language: string | null = null,
): string | null {
  const span = wordsAt(quote, chapter, lexicon);
  if (!span) return null;
  const from = chapter.lastIndexOf('\n', span[0]) + 1;
  const breakAt = chapter.indexOf('\n', span[1]);
  const block = chapter.slice(from, breakAt < 0 ? chapter.length : breakAt);
  const sentences = pronounSentences(straight(block), nonFictionLexicon(language));
  const touched = sentences.flatMap(([start, end], index) => (start < span[1] - from && end > span[0] - from ? [index] : []));
  if (touched.length === 0) return null;
  const first = sentences[Math.max(0, touched[0] - 1)];
  const last = sentences[Math.min(sentences.length - 1, touched.at(-1)! + 1)];
  return splitWords(block.slice(first[0], last[1])).join(' ');
}

const plain = (text: string) => nameKey(text.replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' '));

/** Each objection with whether its quote is in the stretch and its clause in the summary. */
export function checkSummaryObjections(
  objections: readonly SummaryObjection[],
  chapter: string,
  summary: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): CheckedObjection[] {
  return objections.map((item) => {
    const quoteFound = splitWords(item.quote).length >= QUOTE_MIN_WORDS && wordsAt(item.quote, chapter, lexicon) !== null;
    const clauseFound = splitWords(item.clause).length >= CLAUSE_FOUND_MIN_WORDS && wordsAt(item.clause, summary, lexicon) !== null;
    return { ...item, quoteFound, clauseFound, second: null, rewrite: null, used: false };
  });
}

/** Whether a correction says something, and something other than the statement it corrects. */
function corrects(item: SummaryObjection, correction: string, lexicon: StoryLexicon): boolean {
  return !!correction && !isPlaceholder(correction, lexicon) && ![item.clause, item.statement].some((text) => plain(text) === plain(correction));
}

/**
 * The objections worth a second look: quote and clause found, and with a correction. The list is in
 * the order of the summary.
 */
export function objectionsToLookAt<T extends CheckedObjection>(
  checked: readonly T[],
  summary: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): T[] {
  const place = (item: T) => wordsAt(item.clause, summary, lexicon)?.[0] ?? 0;
  return checked
    .filter((item) => item.quoteFound && item.clauseFound && corrects(item, item.correction, lexicon))
    .slice(0, SUMMARY_OBJECTIONS)
    .sort((a, b) => place(a) - place(b));
}

/** A piece of a summary that is put right or taken out whole: a clause of a sentence, cut at its semicolons. */
export interface SummaryUnit extends Piece {
  part: 'claim' | 'support';
  /** Whether a sentence begins with it. */
  opens: boolean;
}

/** The units of a summary in their order, each with its place in its part. */
export function summaryUnits(parts: NonFictionSummaryParts, lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): SummaryUnit[] {
  return (['claim', 'support'] as const).flatMap((part) =>
    sentencePieces(parts[part], lexicon).flatMap(({ text, at }) =>
      sentenceClauses(text).map((clause, index) => ({ part, opens: index === 0, text: clause.text, at: at + clause.at })),
    ),
  );
}

/** Which units a clause of the summary touches, by index, those that hold its words again included. */
export function unitsWith(
  clause: string,
  parts: NonFictionSummaryParts,
  units: readonly SummaryUnit[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): number[] {
  const span = wordsAt(clause, parts.text, lexicon);
  const supportAt = parts.text.length - parts.support.length;
  return units.flatMap(({ part, text, at }, index) => {
    const start = part === 'claim' ? at : supportAt + at;
    const touched = span !== null && span[0] < start + text.length && span[1] > start;
    return touched || wordsAt(clause, text, lexicon) !== null ? [index] : [];
  });
}

/**
 * The summary with the units in `fixed` replaced and those of the support in `cut` taken out, with
 * the ones right after that lean on them. A unit of the claim is never taken out: nothing else of the
 * summary can stand in its place. All else stays as it was, letter for letter.
 */
export function summaryOfUnits(
  parts: NonFictionSummaryParts,
  units: readonly SummaryUnit[],
  fixed: ReadonlyMap<number, string>,
  cut: ReadonlySet<number>,
  language: string | null = null,
): NonFictionSummaryParts {
  const { supported: english } = nonFictionLexicon(language);
  const textOf = (index: number) => fixed.get(index) ?? units[index].text;
  const endOf = (index: number) => units[index].at + units[index].text.length;
  /** The part from one place to another, with its units as they are now. */
  const now = (part: SummaryUnit['part'], own: readonly number[], from: number, to: number) => {
    let [text, at] = ['', from];
    for (const index of own) {
      text += parts[part].slice(at, units[index].at) + textOf(index);
      at = endOf(index);
    }
    return text + parts[part].slice(at, to);
  };
  const of = (part: SummaryUnit['part']) => units.flatMap((unit, index) => (unit.part === part ? [index] : []));
  const claim = now('claim', of('claim'), 0, parts.claim.length);
  const own = of('support');
  let support = now('support', own, 0, parts.support.length);
  if (own.some((index) => cut.has(index))) {
    const sentences: number[][] = [];
    for (const index of own) {
      if (units[index].opens) sentences.push([index]);
      else sentences.at(-1)!.push(index);
    }
    const kept: string[] = [];
    let gone = false;
    for (const sentence of sentences) {
      const [from, to] = [units[sentence[0]].at, endOf(sentence.at(-1)!)];
      const clauses = sentence.map((index): Piece => ({ text: textOf(index), at: index }));
      const leans = gone && english && EN_LEANS_BACK.test(clauses[0].text);
      const whole = !leans && !sentence.some((index) => cut.has(index));
      if (whole) kept.push(now('support', sentence, from, to));
      const left = whole || leans ? null : standingClauses(clauses, (clause) => cut.has(clause.at), english);
      if (left && left.kept.length > 0) kept.push(clausesAsSentence(parts.support.slice(from, to), left.kept));
      gone = leans || (left?.endsCut ?? false);
    }
    support = kept.join(' ');
  }
  return { claim, support, text: [claim, support].filter(Boolean).join(' ') };
}

const SEPARATOR = /\s*[;,\uFF1B\u061B]$/u;
/** With the space French puts before some of them. */
const STOPS = /\s*[.!?\u2026\u3002\uFF01\uFF1F]+$/u;
/** The full stop of an initial or of "B.C." is no end of a clause. */
const CLAUSE_STOPS = /(?<!(?<![\p{L}\p{N}])\p{L})\s*[.!?\u2026\u3002\uFF01\uFF1F]+$/u;

/** A unit without the mark it ends with; one inside a closing quotation mark or bracket belongs to its words. */
const unitWords = (text: string) => (SEPARATOR.test(text) ? text.replace(SEPARATOR, '') : text.replace(STOPS, ''));

/** Words closed by a quotation mark after their stop, or in brackets as a whole, take no other stop. */
const CLOSED_WITH_STOP = /^[([].*[.!?\u2026\u3002\uFF01\uFF1F][)\]]+$|[.!?\u2026\u3002\uFF01\uFF1F](?:["'\u201D\u2019]+|\s*\u00BB)$/u;
/** Neither an initial nor letters that stand for a name. */
const CAPITAL_WORD = /^\p{Lu}[\p{Ll}\p{M}]*(?![\p{L}\p{M}\p{N}.])/u;
/** Common words that are names too, and "I". */
const KEEPS_CAPITAL = /^(?:I|May|Will)$/u;

/** Words within a sentence without the capital of a sentence they were answered with; that of a name stays. */
function uncapitalised(text: string, unit: string, functionWords: ReadonlySet<string>): string {
  const word = CAPITAL_WORD.exec(text)?.[0] ?? '';
  const lower = word.toLowerCase();
  const stands = new Set(unit.match(/[\p{L}\p{M}]+/gu));
  if (KEEPS_CAPITAL.test(word) || stands.has(word) || !(stands.has(lower) || functionWords.has(lower))) return text;
  return lower + text.slice(word.length);
}

/** Words that take the place of a unit, with its end mark, and with a capital where it opens a sentence. */
function inPlaceOf({ text: unit, opens }: SummaryUnit, words: string, language: string | null): string {
  const bare = words.replace(SEPARATOR, '');
  const separator = SEPARATOR.exec(unit)?.[0];
  const stop = STOPS.exec(unit)?.[0];
  const last = (text: string) => splitWords(text).at(-1);
  let text: string;
  if (separator) text = (last(bare) === last(unitWords(unit)) ? bare : bare.replace(CLAUSE_STOPS, '')) + separator;
  else if (CLOSED_WITH_STOP.test(bare)) text = bare;
  else if (stop) text = bare.replace(STOPS, '') + stop;
  else if (!END_MARK.test(unit) && !CLOSED_WITH_STOP.test(unit)) text = bare.replace(STOPS, '');
  else text = STOPS.test(bare) ? bare : bare + (FULL_WIDTH_END.test(unit) ? '\u3002' : '.');
  if (!opens) return uncapitalised(text, unit, nonFictionCastLexicon(language).functionWords);
  return /^\p{Ll}/u.test(unit) ? text : capitalised(text);
}

/** What stands before a wrong clause in its clause of the text; null when the text does not hold it. */
function wordsBefore(words: string, text: string, lexicon: StoryLexicon): string | null {
  const span = wordsAt(words, text, lexicon);
  if (!span) return null;
  for (const sentence of sentencePieces(text, lexicon)) {
    for (const clause of sentenceClauses(sentence.text)) {
      const from = sentence.at + clause.at;
      if (from <= span[0] && span[1] <= from + clause.text.length) return text.slice(from, span[0]);
    }
  }
  return '';
}

/**
 * Whether a correction put a wrong clause right: it no longer holds it, or, where only the subject was
 * wrong, the words before it have changed and now hold one that only the correction has.
 */
function putRight(item: SummaryObjection, before: string, after: string, lexicon: StoryLexicon, language: string | null): boolean {
  const now = wordsBefore(item.clause, after, lexicon);
  if (now === null) return true;
  const wordsOf = (text: string) => plain(text).split(' ').filter(Boolean);
  const old = new Set(wordsOf(`${wordsBefore(item.clause, before, lexicon) ?? ''} ${item.clause} ${item.statement}`));
  const { functionWords } = nonFictionCastLexicon(language);
  const told = new Set(wordsOf(item.correction).filter((word) => !old.has(word) && !functionWords.has(word)));
  return wordsOf(now).some((word) => told.has(word));
}

/**
 * Those corrections of units that can stand together: each, added to the ones before it, leaves the
 * summary within its length and brings in nothing met later. The units of `wrong` with no correction
 * are measured as they will be, taken out of the support.
 */
function fittingCorrections(
  parts: NonFictionSummaryParts,
  units: readonly SummaryUnit[],
  fixed: readonly (readonly [number, string])[],
  wrong: ReadonlySet<number>,
  later: LineNames,
  language: string | null,
): Map<number, string> {
  const most = Math.max(NON_FICTION_SUMMARY_MAX_WORDS, splitWords(parts.text).length + SUMMARY_CORRECTION_MORE_WORDS);
  const known = new Set(namedLater(parts.text, later));
  const cut = new Set(wrong);
  for (const [index] of fixed) cut.delete(index);
  let kept = new Map<number, string>();
  for (const one of fixed) {
    const longer = new Map([...kept, one]);
    const { text } = summaryOfUnits(parts, units, longer, cut, language);
    if (splitWords(text).length <= most && namedLater(text, later).every((name) => known.has(name))) kept = longer;
    else cut.add(one[0]);
  }
  return kept;
}

/**
 * What the check of a summary against its stretch came to. `unreadable`: no judged statement came
 * back. `unchanged`: no objection held. `rewritten`: every wrong sentence was put right. `cut`: one of
 * the support could not be, and was taken out. `unresolved`: one of the claim could not be, and the
 * claim still holds a statement the stretch contradicts.
 */
export type NonFictionSummaryCheckOutcome = 'unreadable' | 'unchanged' | 'rewritten' | 'cut' | 'unresolved';

export interface NonFictionSummaryCheck {
  outcome: NonFictionSummaryCheckOutcome;
  /** How many statements the answer held, those of another shape included. */
  given: number;
  verdicts: SummaryVerdicts;
  /** What the check called contradicted, acted on or not. */
  objections: CheckedObjection[];
  /** Whether the second look could be read; null when there was nothing to look at. */
  second: 'read' | 'unreadable' | null;
  /** What the look at the corrections came to, rejected when one of them was; null when there was no usable one. */
  rewrite: 'passed' | 'rejected' | 'unreadable' | null;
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

/** Whether a corrected unit also holds another unit whole, which would then stand twice. */
function repeatsAnother(index: number, now: string, units: readonly SummaryUnit[], lexicon: StoryLexicon): boolean {
  return units.some(({ text }, other) => {
    const words = unitWords(text);
    if (other === index || splitWords(words).length < CLAUSE_FOUND_MIN_WORDS) return false;
    return wordsAt(words, now, lexicon) !== null && wordsAt(words, units[index].text, lexicon) === null;
  });
}

/** An objection acted on, with its passage and the units its clause touches. */
interface Fault {
  item: CheckedObjection;
  passage: string;
  places: readonly number[];
}

/**
 * The units put right, by index, with one request for all of them and one that judges what came
 * back, each once per fault. `judged` is what the second came to; null when it was not sent. Not
 * asked for: a unit with a fault that lies in no one unit, which goes whatever else is wrong in it.
 */
async function correctUnits(
  ctx: Pick<AiStepContext, 'complete'>,
  parts: NonFictionSummaryParts,
  units: readonly SummaryUnit[],
  found: readonly Fault[],
  later: LineNames,
  { authors = [], language = null }: NonFictionSummaryBook,
): Promise<{ fixed: Map<number, string>; judged: NonFictionSummaryCheck['rewrite'] }> {
  const lexicon = later.lexicon ?? ENGLISH_STORY_LEXICON;
  const touched = new Set(found.flatMap(({ places }) => places));
  const scattered = new Set(found.flatMap(({ places }) => (places.length === 1 ? [] : places)));
  const wrong = units.flatMap((unit, index) => {
    const faults = found.filter(({ places }) => places.includes(index));
    if (faults.length === 0 || scattered.has(index)) return [];
    const words = unitWords(unit.text);
    return [{ index, unit, words, maxWords: splitWords(words).length + SUMMARY_CORRECTION_MORE_WORDS, faults }];
  });
  if (wrong.length === 0) return { fixed: new Map(), judged: null };

  const faultOf = ({ item, passage }: Fault) => ({ statement: item.statement || item.clause, correction: item.correction, passage });
  const items = wrong.map(({ words, maxWords, faults }) => ({
    text: words,
    maxWords,
    faults: faults.map(faultOf),
  }));
  const reply = await rewriteReply(ctx, nonFictionSummaryCorrectionRequest(parts, items, lexicon, authors));
  const written = readSummaryCorrections(reply, wrong.length);
  const usable = wrong.flatMap(({ index, unit, maxWords, faults }, at): [number, string][] => {
    const words = written?.get(at + 1);
    if (!words || !/[\p{L}\p{N}]/u.test(words) || isPlaceholder(words, lexicon) || splitWords(words).length > maxWords) return [];
    const now = inPlaceOf(unit, words, language);
    if (repeatsAnother(index, now, units, lexicon)) return [];
    return faults.every(({ item }) => putRight(item, unit.text, now, lexicon, language)) ? [[index, now]] : [];
  });
  const fixed = fittingCorrections(parts, units, usable, touched, later, language);
  const looks = wrong.flatMap(({ index, faults }) => {
    const text = fixed.get(index);
    return text ? faults.map((fault) => ({ index, item: fault.item, look: { text: unitWords(text), ...faultOf(fault) } })) : [];
  });
  if (looks.length === 0) return { fixed, judged: null };

  const cut = new Set([...touched].filter((index) => !fixed.has(index)));
  const { text } = summaryOfUnits(parts, units, fixed, cut, language);
  const asked = looks.map((one) => one.look);
  const verdicts = readSummaryJudgements(await rewriteReply(ctx, nonFictionSummaryJudgeRequest(text, asked, lexicon, authors)), looks.length);
  looks.forEach(({ item }, index) => (item.rewrite = verdicts?.get(index + 1) ?? 'missing'));
  const refused = new Set(looks.flatMap(({ index, item }) => (item.rewrite === 'wrong' ? [index] : [])));
  const unjudged = new Set(looks.flatMap(({ index, item }) => (item.rewrite === 'missing' ? [index] : [])));
  const standing = [...fixed].filter(([index]) => !refused.has(index) && (units[index].part === 'claim' || !unjudged.has(index)));
  // Once more for the length: a claim longer than its refused correction is back.
  return {
    fixed: fittingCorrections(parts, units, standing, touched, later, language),
    judged: !verdicts ? 'unreadable' : refused.size > 0 ? 'rejected' : 'passed',
  };
}

/**
 * Checks a summary against its stretch with one request, and looks again, each beside its passage,
 * at the statements it calls contradicted; only those whose quote is in the stretch and whose clause
 * is in the summary count. One is acted on unless the second look supports it or leaves it out. One
 * request then puts right the units these stand in, each whole, and every correction that passes the
 * checks is judged by whether it still has one of its faults. A unit with none, or with one that
 * has, is taken out of the support; in the claim it stays and is recorded as `unresolved`:
 * the stretch would have no summary without its claim, and a sentence of its support is not its main
 * point. For that reason too a corrected claim is kept when it could not be judged.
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
  if (!answer) {
    const verdicts = { supported: 0, contradicted: 0, notFound: 0 };
    return { parts, check: { outcome: 'unreadable', given: 0, verdicts, objections: [], second: null, rewrite: null, before: null } };
  }
  const { given, verdicts } = answer;
  const checked = checkSummaryObjections(answer.objections, chapter, parts.text, lexicon);
  let second: NonFictionSummaryCheck['second'] = null;
  let rewrite: NonFictionSummaryCheck['rewrite'] = null;
  const done = (outcome: NonFictionSummaryCheckOutcome, now: NonFictionSummaryParts) => {
    const rank = (item: CheckedObjection) => (item.used ? 0 : item.second ? 1 : 2);
    const objections = [...checked].sort((a, b) => rank(a) - rank(b)).slice(0, SUMMARY_OBJECTIONS_STORED);
    return { parts: now, check: { outcome, given, verdicts, objections, second, rewrite, before: now.text === parts.text ? null : parts.text } };
  };
  const looked = objectionsToLookAt(checked, parts.text, lexicon).map((item) => ({
    item,
    passage: passageRound(item.quote, chapter, lexicon, language) ?? item.quote,
  }));
  if (looked.length === 0) return done('unchanged', parts);
  const looks = looked.map(({ item, passage }) => ({ text: item.statement || item.clause, passage }));
  const judged = readSummaryLook(await rewriteReply(ctx, nonFictionSummaryLookRequest(parts.text, looks, lexicon, authors)), looks.length);
  second = judged ? 'read' : 'unreadable';
  looked.forEach(({ item }, index) => {
    const again = judged?.get(index + 1);
    item.second = again?.verdict ?? 'missing';
    if (again?.verdict === 'contradicted' && corrects(item, again.correction, lexicon)) item.correction = again.correction;
    item.used = item.second === 'contradicted' || item.second === 'not found';
  });
  const units = summaryUnits(parts, lexicon);
  const acted = looked.filter(({ item }) => item.used).map((one) => ({ ...one, places: unitsWith(one.item.clause, parts, units, lexicon) }));
  if (acted.length === 0) return done('unchanged', parts);

  const wrong = acted.flatMap(({ places }) => places);
  const corrected = await correctUnits(ctx, parts, units, acted, later, book);
  rewrite = corrected.judged;
  const { fixed } = corrected;
  const claimWrong = wrong.some((index) => units[index].part === 'claim' && !fixed.has(index));
  const cut = new Set(wrong.filter((index) => units[index].part === 'support' && !fixed.has(index)));
  const outcome = claimWrong ? 'unresolved' : cut.size > 0 ? 'cut' : 'rewritten';
  return done(outcome, summaryOfUnits(parts, units, fixed, cut, language));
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
  const kept = fitNonFictionSummary(parts, names, book.language ?? null);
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
    version: 8,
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
      const correction = nonFictionSummaryCorrectionRequest({ claim: '', support: '' }, [], lexicon, authors);
      const look = nonFictionSummaryLookRequest('', [], lexicon, authors);
      const judge = nonFictionSummaryJudgeRequest('', [], lexicon, authors);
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
        correction.system,
        correction.schema,
        look.system,
        look.schema,
        judge.system,
        judge.schema,
      );
    },
    async run(ctx, unit) {
      const { unit: summaryUnit, text, chapter, previous } = prepare(ctx, unit.id);
      const { authors, text: file } = ctx.subject;
      const later = nonFictionLaterNames(summaryUnit.index, text, mergeResult(ctx), storyLexicon(file.language), file.language);
      return writeNonFictionSummary(ctx, summaryUnit.through, chapter, previous, later, { authors, language: file.language });
    },
  };
}
