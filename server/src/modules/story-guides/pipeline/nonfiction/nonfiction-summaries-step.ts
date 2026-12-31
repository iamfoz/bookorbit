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
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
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
  'The summary below, of one stretch of a non-fiction book, states something the stretch contradicts. Under it stands each clause that ' +
  'is wrong, with what is wrong in it, the words of the stretch that contradict it and what the stretch says instead. Write the two ' +
  'parts of the summary again with each wrong statement put right, saying no more than those words of the stretch support. Keep ' +
  'whatever else such a clause says, leave everything else as it is, add nothing, and do not mention the correction: together at most ' +
  `${NON_FICTION_SUMMARY_WORDS} words. Keep the language of the summary.\n` +
  `Answer with JSON only: ${SHAPE}`;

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

/** The one rewrite of a summary the stretch contradicts. It sees the stretch only through the quotes. */
export function nonFictionSummaryCorrectionRequest(
  parts: Pick<NonFictionSummaryParts, 'claim' | 'support'>,
  objections: readonly SummaryObjection[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  authors: readonly string[] = [],
): AiStepRequest {
  const wrong = objections.map(
    (item) =>
      `- clause: "${item.clause}"\n  wrong in it: ${item.statement}\n  words of the stretch: "${item.quote}"\n` +
      `  what it says instead: ${item.correction}`,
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

interface Clause {
  text: string;
  /** Where it stands in its sentence. */
  at: number;
}

/** The clauses of a sentence, cut at its semicolons only, and at none within brackets or quotation marks. */
function sentenceClauses(sentence: string): Clause[] {
  const clauses: Clause[] = [];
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

/** Some clauses of a sentence as a sentence of their own. */
function clausesAsSentence(sentence: string, kept: readonly Clause[]): string {
  const body = kept.map((clause) => clause.text).join(' ');
  const ended = END_MARK.test(body) ? body : body.replace(/\s*[;,\uFF1B\u061B]$/u, '') + (FULL_WIDTH_END.test(sentence) ? '\u3002' : '.');
  const first = String.fromCodePoint(ended.codePointAt(0) ?? 32);
  return first.toLocaleUpperCase() + ended.slice(first.length);
}

/**
 * The clauses of a sentence that can stand without the `bad` ones. One that leans on a clause taken
 * out goes with it, as does all that a clause with a colon led into, or that an opening one with a
 * pronoun for its subject did ("It lists the tools; the men; and the wages"). What leans is known
 * for English only: in any other language nothing after the first bad clause is kept.
 */
function standingClauses(clauses: readonly Clause[], bad: (clause: Clause) => boolean, english: boolean): { kept: Clause[]; endsCut: boolean } {
  const kept: Clause[] = [];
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
    const kept: Clause[] = [];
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

export interface SummaryObjection {
  /** The words of the summary the wrong statement stands in; they may hold a right one too. */
  clause: string;
  statement: string;
  quote: string;
  correction: string;
}

/** A statement the check calls contradicted, with what was found of it. Only one with both, and a correction, is acted on. */
export interface CheckedObjection extends SummaryObjection {
  quoteFound: boolean;
  clauseFound: boolean;
  used: boolean;
}

/** How the check judged the statements of a summary; one with another verdict, or none, is in no count. */
export interface SummaryVerdicts {
  supported: number;
  contradicted: number;
  notFound: number;
}

/** At most this many wrong statements are put right in one summary. */
export const SUMMARY_OBJECTIONS = 6;
/** At most this many are stored, those acted on first. */
export const SUMMARY_OBJECTIONS_STORED = 12;
const OBJECTION_CHARS = 500;
/** A shorter quote is found in any stretch and shows nothing. */
const QUOTE_MIN_WORDS = 4;
/** A shorter clause may stand in sentences that are right, and in a rewrite that is. */
const CLAUSE_FOUND_MIN_WORDS = 3;

/**
 * The answer's statements: how many it gave, how it judged them, and all it calls contradicted, a
 * field that is missing or far too long left empty. Null for an answer without a list, or with none
 * that holds a verdict: a summary always states something, so that one was not checked.
 */
export function readSummaryObjections(reply: string): { given: number; verdicts: SummaryVerdicts; objections: SummaryObjection[] } | null {
  const wrapped = parseJsonReply(reply)?.statements;
  const list = Array.isArray(wrapped) ? (wrapped as unknown[]) : leadingJsonList(reply);
  if (!list) return null;
  const verdicts: SummaryVerdicts = { supported: 0, contradicted: 0, notFound: 0 };
  const objections: SummaryObjection[] = [];
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const field = (key: (typeof STATEMENT_FIELDS)[number]) => {
      const value = (item as Record<string, unknown>)[key];
      const text = typeof value === 'string' ? splitWords(value).join(' ') : '';
      return text.length > OBJECTION_CHARS ? '' : text;
    };
    const verdict = field('verdict')
      .toLowerCase()
      .replace(/[^a-z]/gu, '');
    if (verdict === 'supported') verdicts.supported++;
    else if (verdict === 'notfound') verdicts.notFound++;
    else if (verdict === 'contradicted') {
      verdicts.contradicted++;
      objections.push({ clause: field('clause'), statement: field('statement'), quote: field('quote'), correction: field('correction') });
    }
  }
  const judged = verdicts.supported + verdicts.contradicted + verdicts.notFound;
  return judged > 0 ? { given: list.length, verdicts, objections } : null;
}

const WORD_BEFORE = new RegExp(`${WORD_CHAR}$`, 'u');
const WORD_AFTER = new RegExp(`^${WORD_CHAR}`, 'u');

/** Where the words stand in the text, as whole words. */
function wordsAt(words: string, text: string, lexicon: StoryLexicon): [number, number] | null {
  const span = findQuote(words, text, lexicon);
  return span && !WORD_BEFORE.test(text.slice(0, span[0])) && !WORD_AFTER.test(text.slice(span[1])) ? span : null;
}

const plain = (text: string) => nameKey(text.replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' '));

/** Each objection with whether its quote is in the stretch and its clause in the summary; those past the limit are not used. */
export function checkSummaryObjections(
  objections: readonly SummaryObjection[],
  chapter: string,
  summary: string,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): CheckedObjection[] {
  let usable = 0;
  return objections.map((item) => {
    const quoteFound = splitWords(item.quote).length >= QUOTE_MIN_WORDS && wordsAt(item.quote, chapter, lexicon) !== null;
    const clauseFound = splitWords(item.clause).length >= CLAUSE_FOUND_MIN_WORDS && wordsAt(item.clause, summary, lexicon) !== null;
    const corrects =
      !!item.correction &&
      !isPlaceholder(item.correction, lexicon) &&
      ![item.clause, item.statement].some((text) => plain(text) === plain(item.correction));
    const used = quoteFound && clauseFound && corrects && ++usable <= SUMMARY_OBJECTIONS;
    return { ...item, quoteFound, clauseFound, used };
  });
}

/**
 * The summary without the clauses of its support, cut at semicolons, that hold a wrong one, nor
 * those right after that lean on it. `claimWrong` says that a wrong clause lies in the claim, which
 * stays as it is: a claim is one sentence, and nothing else of the summary can stand in its place.
 */
export function cutWrongStatements(
  parts: NonFictionSummaryParts,
  wrongClauses: readonly string[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  language: string | null = null,
): { parts: NonFictionSummaryParts; claimWrong: boolean } {
  const spans = wrongClauses.flatMap((clause) => {
    const span = wordsAt(clause, parts.text, lexicon);
    return span ? [span] : [];
  });
  const wrong = (text: string, start: number) =>
    spans.some(([from, to]) => from < start + text.length && to > start) || wrongClauses.some((clause) => wordsAt(clause, text, lexicon) !== null);
  const { supported: english } = nonFictionLexicon(language);
  const kept: string[] = [];
  let at = parts.claim.length;
  let cut = false;
  for (const sentence of summarySentences(parts.support, lexicon)) {
    at = parts.text.indexOf(sentence, at);
    const start = at;
    const leans = cut && english && EN_LEANS_BACK.test(sentence);
    const whole = !leans && !wrong(sentence, start);
    if (whole) kept.push(sentence);
    const left = whole || leans ? null : standingClauses(sentenceClauses(sentence), (clause) => wrong(clause.text, start + clause.at), english);
    if (left && left.kept.length > 0) kept.push(clausesAsSentence(sentence, left.kept));
    cut = leans || (left?.endsCut ?? false);
    at += sentence.length;
  }
  return {
    parts: { claim: parts.claim, support: kept.join(' '), text: [parts.claim, ...kept].join(' ') },
    claimWrong: wrong(parts.claim, 0),
  };
}

/** What stands before a wrong clause in its clause of the summary; null when the text does not hold it. */
function wordsBefore(words: string, text: string, lexicon: StoryLexicon): string | null {
  const span = wordsAt(words, text, lexicon);
  let at = 0;
  for (const sentence of span ? summarySentences(text, lexicon) : []) {
    const start = text.indexOf(sentence, at);
    for (const clause of sentenceClauses(sentence)) {
      const from = start + clause.at;
      if (span && from <= span[0] && span[1] <= from + clause.text.length) return text.slice(from, span[0]);
    }
    at = start + sentence.length;
  }
  return span ? '' : null;
}

/**
 * Whether a rewrite put a wrong clause right: it no longer holds it, or, where only the subject was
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

/** The rewrite, but with the claim or the support as it was where no objection touches it. */
function onlyWhatIsWrong(
  parts: NonFictionSummaryParts,
  rewritten: NonFictionSummaryParts,
  used: readonly SummaryObjection[],
  lexicon: StoryLexicon,
): NonFictionSummaryParts {
  const within = (text: string) => used.map((item) => wordsAt(item.clause, text, lexicon) !== null);
  const [inClaim, inSupport] = [within(parts.claim), within(parts.support)];
  const across = used.some((_, index) => !inClaim[index] && !inSupport[index]);
  const claim = across || inClaim.includes(true) ? rewritten.claim : parts.claim;
  const support = across || inSupport.includes(true) ? rewritten.support : parts.support;
  return { claim, support, text: claim ? [claim, support].filter(Boolean).join(' ') : '' };
}

/**
 * What the check of a summary against its stretch came to. `unreadable`: no judged statement came
 * back. `unchanged`: no objection held. `rewritten`: every wrong statement was put right. `cut`: the
 * rewrite failed and the wrong clauses of the support were taken out. `unresolved`: the rewrite
 * failed and the claim still holds a statement the stretch contradicts.
 */
export type NonFictionSummaryCheckOutcome = 'unreadable' | 'unchanged' | 'rewritten' | 'cut' | 'unresolved';

export interface NonFictionSummaryCheck {
  outcome: NonFictionSummaryCheckOutcome;
  /** How many statements the answer held, those of another shape included. */
  given: number;
  verdicts: SummaryVerdicts;
  /** What the check called contradicted, acted on or not. */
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
 * with at most one more. Only an objection whose quote is in the stretch and whose clause is in the
 * summary counts. A rewrite that fails the summary's own checks, loses the support or still holds a wrong clause is
 * not used: the wrong clauses of the support are taken out instead. A wrong claim that could not be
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
  if (!answer) {
    const verdicts = { supported: 0, contradicted: 0, notFound: 0 };
    return { parts, check: { outcome: 'unreadable', given: 0, verdicts, objections: [], before: null } };
  }
  const { given, verdicts } = answer;
  const checked = checkSummaryObjections(answer.objections, chapter, parts.text, lexicon);
  const used = checked.filter((item) => item.used);
  const objections = [...used, ...checked.filter((item) => !item.used)].slice(0, SUMMARY_OBJECTIONS_STORED);
  const done = (outcome: NonFictionSummaryCheckOutcome, now: NonFictionSummaryParts) => ({
    parts: now,
    check: { outcome, given, verdicts, objections, before: now.text === parts.text ? null : parts.text },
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
    used.every((item) => putRight(item, parts.text, rewritten.text, lexicon, language));
  if (sound) return done('rewritten', rewritten);

  const wrongClauses = used.map((item) => item.clause);
  const left = cutWrongStatements(parts, wrongClauses, lexicon, language);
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
    version: 5,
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
      const later = nonFictionLaterNames(summaryUnit.index, text, mergeResult(ctx), storyLexicon(file.language), file.language);
      return writeNonFictionSummary(ctx, summaryUnit.through, chapter, previous, later, { authors, language: file.language });
    },
  };
}
