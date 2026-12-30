import { STORY_GUIDE_ENTITY_KINDS, type StoryGuideEntityKind, type StoryGuideSubkind } from '@bookorbit/types';

import type { AiStep, AiStepContext, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { askForJson, parseJsonReply, rewriteReply } from '../json-reply';
import {
  LINES_MAX_OUTPUT_TOKENS,
  LINES_SCHEMA,
  isPlaceholder,
  laterNames,
  linesRows,
  linesUnits,
  namedLater,
  readLinesAnswer,
  type LineName,
  type LineNames,
  type LinesRow,
  type LinesUnit,
} from '../lines-step';
import { entityKind } from '../merge-step';
import { nameKey, splitWords } from '../name-text';
import { mergeResult, reviewResult, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type {
  StoryDroppedLine,
  StoryLineDropReason,
  StoryLinesResult,
  StoryLinesThrough,
  StoryMergeResult,
  StoryReviewResult,
} from '../story-guide.types';
import type { TextStepResult } from '../text-step';
import { nonFictionLexicon } from './nonfiction-lexicon';
import type { NonFictionTextResult } from './nonfiction-text-step';
import type { NonFictionMergeResult } from './nonfiction.types';

/** What the prompt asks for. A line is checked against `NON_FICTION_LINE_MAX_WORDS`, which leaves the model some slack. */
export const NON_FICTION_LINE_WORDS = 16;
export const NON_FICTION_LINE_MAX_WORDS = 22;
/** One request asks for at most this many lines. */
export const NON_FICTION_LINES_BATCH = 60;
/** A row lists at most this many of the book's own definitions, the newest ones. */
const MAX_DEFINITION_NOTES = 3;
const GLOSSARY_NOTE_CHARS = 300;

/** Any change to it bumps the step's version. */
export const NON_FICTION_LINES_SYSTEM =
  'Below are entries of the reference list of a non-fiction book that appear in the chapter just read: people, organisations, places, ' +
  'works, terms and concepts. Each has what it is, its current line ("none" when new) and notes from the chapters read so far; notes from ' +
  'the chapter just read start with "new:". A note that starts with "defined:" gives the book\'s own words, and one that starts with ' +
  '"glossary:" comes from the book\'s glossary.\n' +
  `A line says what the entry is in at most ${NON_FICTION_LINE_WORDS} words, built only from what the notes state. For a term or concept ` +
  "it is the book's own definition so far, in plain words. For anything else it says what it is and why it matters to the book's " +
  'argument.\n' +
  'When an entry has a "defined:" note, its line states that definition as one plain sentence that keeps the book\'s key words. The ' +
  'words "new:", "defined:" and "glossary:" only mark notes: never write them in a line, and never answer with a quotation alone.\n' +
  'Keep the current line exactly as it is unless the new notes refine the definition, add a lasting fact or show the line is wrong; then ' +
  'write a new line that keeps what is still true. Never add anything the notes do not say, even if you know the subject or the book. ' +
  'When the notes say little, keep the line short. Use the names exactly as given.\n' +
  'Answer with JSON only, naming each entry exactly as listed: {"lines": [{"name": "<name>", "line": "<line>"}]}';

export const ALL_KINDS: ReadonlySet<StoryGuideEntityKind> = new Set(STORY_GUIDE_ENTITY_KINDS);

const KIND_SUBKINDS: Record<StoryGuideEntityKind, StoryGuideSubkind> = {
  character: 'person',
  group: 'organisation',
  place: 'place',
  event: 'event',
  object: 'work',
  idea: 'concept',
};

/** What an entity is called in a prompt: its subkind, or the plainest one of its kind when the merge gave none. */
export function promptSubkind(merge: StoryMergeResult, entity: number, kind: StoryGuideEntityKind): StoryGuideSubkind {
  return (merge as Partial<NonFictionMergeResult>).subkinds?.[entity] ?? KIND_SUBKINDS[kind];
}

/** Each cast entity with the members that have joined it by the end of unit `index`, and each member still apart alone. */
export function membersAt(index: number, review: StoryReviewResult, unitOf: ReadonlyMap<string, number>): Map<number, number[]> {
  const joinOf = new Map(review.joins.map((join) => [join.member, join]));
  const sets = new Map<number, number[]>();
  for (const entity of review.cast) {
    const joined = entity.members.filter((id) => id !== entity.id && unitOf.get(joinOf.get(id)!.at.passage)! <= index);
    sets.set(entity.id, [entity.id, ...joined]);
    for (const id of entity.members) if (id !== entity.id && !joined.includes(id)) sets.set(id, [id]);
  }
  return sets;
}

/** One entry as the non-fiction lines step sends it. */
export interface NonFictionLinesRow extends LinesRow {
  subkind: StoryGuideSubkind;
  /** The book's own definitions of it read so far, in reading order. */
  definitions: string[];
  /** Whether one of them lies in the unit just read. */
  newlyDefined: boolean;
}

/**
 * The entries of every kind present in unit `index`, as the story step finds its characters, each
 * with the book's own definitions of it read so far and, for a term the glossary lists, the
 * glossary's wording as a hint.
 */
export function nonFictionLinesRows(
  index: number,
  text: Pick<TextStepResult, 'chapters' | 'passages'> & Partial<Pick<NonFictionTextResult, 'glossary'>>,
  merge: StoryMergeResult & Partial<Pick<NonFictionMergeResult, 'subkinds' | 'definitions'>>,
  review: StoryReviewResult,
  state: ReadonlyMap<number, string>,
): NonFictionLinesRow[] {
  const { unitOf } = linesUnits(text);
  const members = membersAt(index, review, unitOf);
  const kindOf = new Map(review.cast.map((entity) => [entity.id, entity.kind]));
  const glossary = new Map((text.glossary ?? []).map((entry) => [nameKey(entry.term), entry.definition]));
  return linesRows(index, text, merge, review, state, ALL_KINDS).map((row) => {
    const ids = members.get(row.entity) ?? [row.entity];
    const spans = ids.flatMap((id) => merge.definitions?.[id] ?? []).filter((span) => unitOf.get(span.passage)! <= index);
    const defined = spans.slice(-MAX_DEFINITION_NOTES).map((span) => `${unitOf.get(span.passage) === index ? 'new: ' : ''}defined: "${span.text}"`);
    const hint = ids
      .flatMap((id) => merge.entities[id].names.filter((name) => unitOf.get(name.at.passage)! <= index))
      .map((name) => glossary.get(name.key))
      .find((definition) => definition !== undefined);
    const notes = [...row.notes, ...defined, ...(hint ? [`glossary: ${hint.slice(0, GLOSSARY_NOTE_CHARS)}`] : [])];
    const kind = kindOf.get(row.entity) ?? entityKind(merge.entities[row.entity]);
    return {
      ...row,
      notes,
      subkind: promptSubkind(merge, row.entity, kind),
      definitions: spans.map((span) => span.text),
      newlyDefined: spans.some((span) => unitOf.get(span.passage) === index),
    };
  });
}

export function nonFictionLinesUser(rows: readonly LinesRow[]): string {
  return rows
    .map((row) => {
      const subkind = (row as Partial<NonFictionLinesRow>).subkind ?? 'term';
      return `- ${row.name} | ${subkind} | current: ${row.current ?? 'none'} | notes: ${row.notes.join('; ')}`;
    })
    .join('\n');
}

function system(lexicon: StoryLexicon): string {
  return writingIn(NON_FICTION_LINES_SYSTEM, lexicon, 'every line');
}

export function nonFictionLinesRequest(rows: readonly LinesRow[], lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): AiStepRequest {
  return {
    system: system(lexicon),
    user: nonFictionLinesUser(rows),
    schema: LINES_SCHEMA,
    maxOutputTokens: LINES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** The one rewrite of the lines that failed a check. */
export function nonFictionLinesRewriteRequest(
  _rows: readonly LinesRow[],
  failed: readonly { row: LinesRow; line: string; detail: string }[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  const user =
    nonFictionLinesUser(failed.map((item) => item.row)) +
    '\n\nThese lines broke a rule. Write each again, following every rule above:\n' +
    failed.map((item) => `- ${item.row.name}: "${item.line}" (${item.detail})`).join('\n');
  return { system: system(lexicon), user, schema: LINES_SCHEMA, maxOutputTokens: LINES_MAX_OUTPUT_TOKENS, effort: 'medium' };
}

/**
 * What a line, profile or summary written at the end of unit `index` must not name, as the story
 * steps work it out, but compared in any case: a term is written with and without a capital, so a
 * later name the text read so far holds in either case is no secret.
 */
export function nonFictionLaterNames(
  index: number,
  text: Pick<TextStepResult, 'chapters' | 'passages'>,
  merge: StoryMergeResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): LineNames {
  const names = laterNames(index, text, merge, lexicon, false);
  const read = names.read ?? '';
  const anyCase = (name: LineName): LineName => ({ text: name.text, pattern: new RegExp(name.pattern.source, 'giu') });
  const later = names.later.map(anyCase).filter((name) => !new RegExp(name.pattern.source, 'iu').test(read));
  return { ...names, later, visible: names.visible.map(anyCase) };
}

/** The vague words of a book's language, a book with none being read as English; null for a language without any. */
export function vagueLineWords(language: string | null | undefined): RegExp | null {
  return nonFictionLexicon(language).vagueLine;
}

/** A whole text that says only that nothing was given, beside the forms the story lexicon has. */
const EN_MISSING =
  '(?:none|nothing|not)(?: yet)? (?:given|stated|provided|available|specified|mentioned|described|defined|recorded)|' +
  'no (?:description|definition|information|details?|profile|notes?)(?: (?:is |are )?(?:yet )?(?:given|stated|provided|available))?';
const EN_MISSING_WHERE = '(?: (?:here|(?:in|by) the (?:book|text|chapter|notes)))?';

const withMissing = new WeakMap<StoryLexicon, StoryLexicon>();

/**
 * The names a text is checked against, their lexicon also reading "None given" and the like as no
 * text at all. Only a whole text is one: "None of the towns kept its walls" is a sentence. Unchanged
 * for a language without cue words.
 */
export function withMissingForms(names: LineNames, language: string | null | undefined): LineNames {
  if (!nonFictionLexicon(language).supported) return names;
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  let extended = withMissing.get(lexicon);
  if (!extended) {
    extended = { ...lexicon, placeholder: new RegExp(`${lexicon.placeholder.source}|^(?:${EN_MISSING})${EN_MISSING_WHERE}$`, 'iu') };
    withMissing.set(lexicon, extended);
  }
  return { ...names, lexicon: extended };
}

const NOTE_MARKERS = 'new|defined|glossary';
const LEADING_MARKERS = new RegExp(`^(?:(?:${NOTE_MARKERS})\\s*:\\s*)+`, 'iu');
const INNER_MARKERS = new RegExp(`([;:,.]\\s+)(?:(?:${NOTE_MARKERS})\\s*:\\s*)+`, 'giu');
const OPENING_QUOTES = '"\u201C\u2018\u00AB\u201E';
const CLOSING_QUOTES = '"\u201D\u2019\u00BB\u201C';
const QUOTE_ONLY = new RegExp(`^[${OPENING_QUOTES}]([^${OPENING_QUOTES}${CLOSING_QUOTES}]+)[${CLOSING_QUOTES}][.\u3002]?$`, 'u');
const BROKEN_END = /[,;:\u2014\u2013(-]$/u;
const CLAUSE_END = /[;:\u2014]\s+|\s+\u2013\s+/gu;
const LEAD_IN_WORDS = 4;

/** A line without the note markers a model copies from its rows ("defined: ...", "new: ..."). */
export function cleanNonFictionLine(line: string): string {
  return line.trim().replace(LEADING_MARKERS, '').replace(INNER_MARKERS, '$1').trim();
}

function capitalised(text: string): string {
  const first = String.fromCodePoint(text.codePointAt(0) ?? 32);
  return first.toLocaleUpperCase() + text.slice(first.length);
}

/** A text that is one quotation and nothing else, without its marks and starting with a capital; null for any other text. */
export function unquotedLine(line: string): string | null {
  const inner = QUOTE_ONLY.exec(line.trim())?.[1].trim();
  return inner ? capitalised(inner) : null;
}

const DEFINITION_WORD = /[\p{L}\p{N}]{4,}/gu;
const DEFINITION_STEM_CHARS = 5;
/** A line gives a definition when it holds this many of its longer words, or this share of them. */
const DEFINITION_WORDS = 2;
const DEFINITION_SHARE = 0.4;

function stems(text: string): Set<string> {
  return new Set((text.toLowerCase().match(DEFINITION_WORD) ?? []).map((word) => word.slice(0, DEFINITION_STEM_CHARS)));
}

/** How many of a definition's longer words a line holds, endings aside, for the definition it holds most of. */
export function definitionWordsHeld(line: string, definitions: readonly string[]): number {
  const held = stems(line);
  return Math.max(0, ...definitions.map((definition) => [...stems(definition)].filter((stem) => held.has(stem)).length));
}

/**
 * Whether a line gives one of the book's definitions of its entry: it holds enough of the longer
 * words of one. A definition with fewer than two such words cannot be told, and passes.
 */
export function givesDefinition(line: string, definitions: readonly string[]): boolean {
  if (definitions.length === 0) return true;
  const held = stems(line);
  return definitions.some((definition) => {
    const wanted = [...stems(definition)];
    if (wanted.length < DEFINITION_WORDS) return true;
    const shared = wanted.filter((stem) => held.has(stem)).length;
    return shared >= DEFINITION_WORDS || shared >= Math.ceil(wanted.length * DEFINITION_SHARE);
  });
}

export type NonFictionLineDropReason = StoryLineDropReason | 'malformed' | 'vague' | 'not-the-definition';

export interface NonFictionDroppedLine extends Omit<StoryDroppedLine, 'reason'> {
  reason: NonFictionLineDropReason;
}

/**
 * `lines` for non-fiction. A dropped line whose entity also has a line in the same unit was not lost
 * whole: the line beside it is what the checks kept of it, or the book's own definition in its place.
 * A vague line kept because its entry has no other is not listed as dropped.
 */
export interface NonFictionLinesResult extends Omit<StoryLinesResult, 'dropped'> {
  dropped: NonFictionDroppedLine[];
}

/** What a line is checked against besides the names: its entry, and the vague words of the book's language. */
export interface NonFictionLineCheck {
  row?: Pick<LinesRow, 'name'> & Partial<Pick<NonFictionLinesRow, 'definitions'>>;
  vague?: RegExp | null;
}

/** Why a line fails the checks, with what to tell the model, or null when it passes. */
export function nonFictionLineProblem(
  line: string,
  names: LineNames,
  check: NonFictionLineCheck = {},
): { reason: NonFictionLineDropReason; detail: string } | null {
  const named = namedLater(line, names);
  if (named.length > 0) return { reason: 'names-later-entity', detail: `names ${named.join(', ')}, which the notes have not introduced yet` };
  const words = splitWords(line).length;
  if (words > NON_FICTION_LINE_MAX_WORDS) {
    return { reason: 'too-long', detail: `is ${words} words: cut it to at most ${NON_FICTION_LINE_WORDS} words` };
  }
  if (QUOTE_ONLY.test(line)) return { reason: 'malformed', detail: 'is only a quotation: say it as a plain sentence without quotation marks' };
  if (check.row && nameKey(line) === nameKey(check.row.name)) return { reason: 'malformed', detail: 'only repeats the name: say what it is' };
  if (words === 0 || BROKEN_END.test(line)) return { reason: 'malformed', detail: 'breaks off: write one complete line' };
  const vague = check.vague?.exec(line)?.[0];
  if (vague) return { reason: 'vague', detail: `says "${vague}", which tells a reader nothing: say what the notes state instead, or leave it out` };
  if (check.row?.definitions && !givesDefinition(line, check.row.definitions)) {
    return {
      reason: 'not-the-definition',
      detail: 'does not give the definition in its "defined:" note: state that definition as one plain sentence',
    };
  }
  return null;
}

/**
 * The clauses of a line that name nothing met later, from the first, as many as fit the length, or
 * null when not even one does. A clause ends at a semicolon, a colon or a dash, never at a comma. A
 * few words before a colon only lead into the next clause, and are not kept without it.
 */
export function trimNonFictionLine(line: string, names: LineNames): string | null {
  const whole = line.trim();
  const stop = /[.\u3002]$/u.exec(whole)?.[0] ?? '';
  const body = stop ? whole.slice(0, -stop.length) : whole;
  const clauses: { text: string; join: string }[] = [];
  let from = 0;
  for (const match of body.matchAll(CLAUSE_END)) {
    clauses.push({ text: body.slice(from, match.index).trim(), join: `${match[0].trimEnd()} `.replace(/^\s+/u, ' ') });
    from = match.index + match[0].length;
  }
  clauses.push({ text: body.slice(from).trim(), join: '' });
  const leadsIn = (clause: (typeof clauses)[number]) => clause.join.trim() === ':' && splitWords(clause.text).length < LEAD_IN_WORDS;
  let kept: number[] = [];
  for (const [at, clause] of clauses.entries()) {
    if (!clause.text || namedLater(clause.text, names).length > 0) continue;
    if (splitWords([...kept.map((index) => clauses[index].text), clause.text].join(' ')).length > NON_FICTION_LINE_MAX_WORDS) break;
    kept.push(at);
  }
  for (let size = -1; size !== kept.length;) {
    size = kept.length;
    kept = kept.filter((at) => !leadsIn(clauses[at]) || kept.includes(at + 1));
  }
  if (kept.length === 0) return null;
  return capitalised(kept.map((at, index) => clauses[at].text + (index < kept.length - 1 ? clauses[at].join || '; ' : '')).join('')) + stop;
}

/** The book's newest definition of an entry as a line of its own, or null when it has none that passes the checks. */
function definitionLine(row: Partial<NonFictionLinesRow>, names: LineNames): string | null {
  for (const definition of [...(row.definitions ?? [])].reverse()) {
    const text = capitalised(definition.trim());
    const line = splitWords(text).length > NON_FICTION_LINE_MAX_WORDS ? trimNonFictionLine(text, names) : text;
    if (line && !nonFictionLineProblem(line, names, { row: { name: row.name ?? '' } })) return line;
  }
  return null;
}

const MARKED_NOTE = new RegExp(`^(?:new\\s*:\\s*)?(?:defined|glossary)\\s*:`, 'iu');

/**
 * A line for an entry that would have none: the book's newest definition of it, or else the first
 * of its notes that passes the checks, cut to length. Null when neither can be shown.
 */
export function fallbackNonFictionLine(
  row: LinesRow & Partial<NonFictionLinesRow>,
  names: LineNames,
  check: NonFictionLineCheck = {},
): string | null {
  const defined = definitionLine(row, names);
  if (defined) return defined;
  for (const note of row.notes) {
    if (MARKED_NOTE.test(note)) continue;
    const text = cleanNonFictionLine(note);
    if (isPlaceholder(text, names.lexicon)) continue;
    const line = text && (splitWords(text).length > NON_FICTION_LINE_MAX_WORDS ? trimNonFictionLine(text, names) : capitalised(text));
    if (line && !nonFictionLineProblem(line, names, { vague: check.vague, row: { name: row.name } })) return line;
  }
  return null;
}

/**
 * What is shown for a line that still fails a check after its rewrite. One too long or naming
 * something met later keeps its clauses that pass. A quotation alone is kept without its marks. One
 * that holds no word of the entry's definition gives way to the definition itself; one that holds
 * some stands. A vague one stands only where the entry has no line yet. An entry left with no line
 * at all takes its definition or a note. Null when nothing can be shown.
 */
export function salvageNonFictionLine(
  line: string,
  reason: NonFictionLineDropReason,
  row: LinesRow & Partial<NonFictionLinesRow>,
  names: LineNames,
  check: NonFictionLineCheck = {},
): string | null {
  const passes = (text: string | null) =>
    text && !nonFictionLineProblem(text, names, { vague: check.vague, row: { name: row.name } }) ? text : null;
  if (reason === 'not-the-definition') return (definitionWordsHeld(line, row.definitions ?? []) === 0 && definitionLine(row, names)) || line;
  if (reason === 'vague') return row.current === null ? line : null;
  const kept = reason === 'malformed' ? passes(unquotedLine(line)) : passes(trimNonFictionLine(line, names));
  return kept ?? (row.current === null ? fallbackNonFictionLine(row, names, check) : null);
}

function lineKey(name: string, lexicon: StoryLexicon): string {
  const key = nameKey(name);
  return lexicon.canonicalNameMatches ? lexicon.nameFold(key) : key;
}

async function writeLinesBatch(
  ctx: Pick<AiStepContext, 'complete'>,
  rows: readonly LinesRow[],
  later: LineNames,
  vague: RegExp | null,
  result: NonFictionLinesResult,
): Promise<void> {
  const lexicon = later.lexicon ?? ENGLISH_STORY_LEXICON;
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  if (lexicon.canonicalNameMatches) {
    for (const row of rows) {
      const key = lineKey(row.name, lexicon);
      if (seen.has(key)) ambiguous.add(key);
      seen.add(key);
    }
  }
  const lookup = (reply: ReadonlyMap<string, string>, row: LinesRow) => {
    const key = lineKey(row.name, lexicon);
    const line = ambiguous.has(key) ? undefined : reply.get(key);
    const clean = line === undefined ? '' : cleanNonFictionLine(line);
    return clean && !isPlaceholder(clean, lexicon) ? clean : null;
  };
  const accept = (row: LinesRow, line: string) => {
    if (line !== row.current) result.lines.push({ entity: row.entity, name: row.name, text: line });
  };
  const answer = await askForJson(ctx, nonFictionLinesRequest(rows, lexicon), (reply) => readLinesAnswer(reply, lexicon));
  const failed: { row: LinesRow; line: string; detail: string; reason: NonFictionLineDropReason }[] = [];
  for (const row of rows) {
    const line = lookup(answer, row);
    if (!line) {
      const fallback = row.current === null ? fallbackNonFictionLine(row, later, { vague }) : null;
      if (fallback) accept(row, fallback);
      continue;
    }
    if (line === row.current && !(row as Partial<NonFictionLinesRow>).newlyDefined) continue;
    const problem = nonFictionLineProblem(line, later, { row, vague });
    if (problem) failed.push({ row, line, ...problem });
    else accept(row, line);
  }
  if (failed.length === 0) return;

  result.rewritten += failed.length;
  const parsed = parseJsonReply(await rewriteReply(ctx, nonFictionLinesRewriteRequest(rows, failed, lexicon)));
  const rewritten = (parsed && readLinesAnswer(parsed, lexicon)) ?? new Map<string, string>();
  for (const item of failed) {
    const line = lookup(rewritten, item.row);
    const problem = line ? nonFictionLineProblem(line, later, { row: item.row, vague }) : null;
    if (line && !problem) {
      accept(item.row, line);
      continue;
    }
    const text = line ?? item.line;
    const reason = problem?.reason ?? item.reason;
    const kept = salvageNonFictionLine(text, reason, item.row, later, { vague });
    if (kept !== text) result.dropped.push({ entity: item.row.entity, name: item.row.name, text, reason });
    if (kept) accept(item.row, kept);
  }
}

/**
 * One unit's lines. Every kind gets a row, so a chapter dense with names is asked for in batches no
 * reply to which can be cut short. A line the model keeps as it was stands unchecked, unless the
 * unit defines its entry. A line that fails a check gets one rewrite; one that still fails
 * is recorded as dropped, and what passes of it is kept rather than nothing. An entry that would
 * have no line takes the book's definition of it, or else a note, as its line.
 */
export async function writeNonFictionLines(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  rows: readonly (LinesRow & Partial<NonFictionLinesRow>)[],
  later: LineNames,
  language: string | null = null,
): Promise<NonFictionLinesResult> {
  const result: NonFictionLinesResult = { through, lines: [], dropped: [], rewritten: 0 };
  const vague = vagueLineWords(language);
  const names = withMissingForms(later, language);
  for (let at = 0; at < rows.length; at += NON_FICTION_LINES_BATCH) {
    await writeLinesBatch(ctx, rows.slice(at, at + NON_FICTION_LINES_BATCH), names, vague, result);
  }
  return result;
}

function earlierResults(ctx: Pick<AiStepContext, 'results'>, units: readonly LinesUnit[], index: number): Pick<StoryLinesResult, 'lines'>[] {
  const done = ctx.results('lines');
  return units.slice(0, index).flatMap((unit) => (done.has(unit.id) ? [done.get(unit.id) as NonFictionLinesResult] : []));
}

/** `lines` for non-fiction: each entry's line, chained chapter to chapter (part to part in a long chapter), on the fast slot. */
export function nonFictionLinesAiStep(): AiStep<StoryGuideSubject> {
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const text = textResult(ctx) as NonFictionTextResult;
    const { units } = linesUnits(text);
    const unit = units.find((item) => item.id === id);
    if (!unit) throw new Error(`No lines unit ${id}`);
    const merge = mergeResult(ctx);
    const state = new Map(earlierResults(ctx, units, unit.index).flatMap((result) => result.lines.map((line) => [line.entity, line.text] as const)));
    return { unit, text, merge, rows: nonFictionLinesRows(unit.index, text, merge, reviewResult(ctx), state) };
  };
  return {
    id: 'lines',
    version: 3,
    slot: 'fast',
    dependsOn: ['text', 'merge', 'review'],
    sequential: true,
    units: (ctx) => linesUnits(textResult(ctx)).units.map((unit) => ({ id: unit.id })),
    fingerprint: (ctx, unit) => {
      const { rows } = prepare(ctx, unit.id);
      const request = nonFictionLinesRequest(rows, storyLexicon(ctx.subject.text.language));
      return hashOf('nonfiction-lines', unit.id, request.system, request.user, request.schema);
    },
    async run(ctx, unit) {
      const { unit: linesUnit, text, merge, rows } = prepare(ctx, unit.id);
      const language = ctx.subject.text.language;
      return writeNonFictionLines(ctx, linesUnit.through, rows, nonFictionLaterNames(linesUnit.index, text, merge, storyLexicon(language)), language);
    },
  };
}
