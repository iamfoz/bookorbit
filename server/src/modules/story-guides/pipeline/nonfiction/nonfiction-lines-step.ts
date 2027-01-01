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
import { nameKey, namePattern, splitWords } from '../name-text';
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
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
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

/** What is known by a name of its own, printed with a capital, and not by a common word. */
const PROPER_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['person', 'place', 'organisation', 'school', 'work', 'law', 'event']);
/** One person, place or work has no plural: "Wells" is no more than one "well". */
const SINGLE_SUBKINDS: ReadonlySet<StoryGuideSubkind> = new Set(['person', 'place', 'work']);

/** An English name in the other number, by the regular endings of its last word: every form it may have, right or not. */
function otherNumber(name: string): string[] {
  const [, before, word] = /^(.*?)(\p{L}{3,})$/u.exec(name) ?? [];
  if (!word) return [];
  const forms = /(?:s|x|z|ch|sh)$/iu.test(word) ? [`${word}es`] : /[^aeiou]y$/iu.test(word) ? [`${word.slice(0, -1)}ies`] : [`${word}s`];
  if (/o$/iu.test(word)) forms.push(`${word}es`);
  if (/[^aeiou]ies$/iu.test(word)) forms.push(`${word.slice(0, -3)}y`);
  if (/(?:s|x|z|ch|sh|o)es$/iu.test(word)) forms.push(word.slice(0, -2));
  if (/[^sui]s$/iu.test(word)) forms.push(word.slice(0, -1));
  return forms.filter((form) => form.length > 2).map((form) => before + form);
}

function anyCase(name: LineName): LineName {
  return { text: name.text, pattern: new RegExp(name.pattern.source, 'giu') };
}

/**
 * A proper name as it is printed, so that "the continent" is not "the Continent". The first word of
 * a longer name may stand in either case ("The Hague Peace"), and a name in capitals throughout may
 * be a heading's. Where the print shows no capital that tells the name from common words, any case counts.
 */
function asPrinted(name: LineName, lexicon: StoryLexicon): LineName {
  const { text } = name;
  const [first = '', ...rest] = splitWords(text);
  const lowerCase = /\p{Ll}/u.test(text);
  if (!/\p{Lu}/u.test(rest.length > 0 ? rest.join(' ') : first) || (!lowerCase && rest.length > 0)) return anyCase(name);
  const forms = new Set([text, capitalised(text)]);
  if (rest.length > 0) forms.add(first.toLowerCase() + text.trimStart().slice(first.length));
  else if (!lowerCase) forms.add(capitalised(text.toLowerCase()));
  const sources = [...forms].map((form) => namePattern(form, lexicon.nameInflection, 'gu', lexicon.canonicalNameMatches).source);
  return { text, pattern: new RegExp(sources.join('|'), 'gu') };
}

/** Whether a name has two words or more after an article: no common word is mistaken for it, in whatever case. */
function ofSeveralWords(name: string, language: string | null | undefined): boolean {
  const words = splitWords(name);
  const article = words.length > 1 && nonFictionCastLexicon(language).functionWords.has(words[0].toLowerCase());
  return words.length - (article ? 1 : 0) > 1;
}

/**
 * What a line, profile or summary written at the end of unit `index` must not name, as the story
 * steps work it out, with two differences. A term is written with and without a capital, so names
 * are compared in any case, but for a proper name of one word, which is caught only as it is printed. And a
 * later name the text read so far holds in either case, or in English in its regular singular or
 * plural, is no secret. That another name of its entity has been read does not excuse it.
 */
export function nonFictionLaterNames(
  index: number,
  text: Pick<TextStepResult, 'chapters' | 'passages'>,
  merge: StoryMergeResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  language: string | null | undefined = lexicon.language,
): LineNames {
  const names = laterNames(index, text, merge, lexicon, false);
  const read = names.read ?? '';
  const numbers = nonFictionLexicon(language).supported;
  const subkinds = new Map<string, StoryGuideSubkind[]>();
  for (const entity of merge.entities) {
    const subkind = promptSubkind(merge, entity.id, entityKind(entity));
    for (const name of entity.names) {
      const key = lineKey(name.text, lexicon);
      subkinds.set(key, [...(subkinds.get(key) ?? []), subkind]);
    }
  }
  const later = names.later.flatMap((name) => {
    if (new RegExp(name.pattern.source, 'iu').test(read)) return [];
    const owners = subkinds.get(lineKey(name.text, lexicon)) ?? [];
    const proper = owners.length > 0 && owners.every((subkind) => PROPER_SUBKINDS.has(subkind));
    const matching = (item: LineName) => (proper ? asPrinted(item, lexicon) : anyCase(item));
    const known =
      numbers &&
      !owners.some((subkind) => SINGLE_SUBKINDS.has(subkind)) &&
      otherNumber(name.text).some((form) => {
        const { pattern } = matching({ text: form, pattern: namePattern(form, lexicon.nameInflection, 'gu', lexicon.canonicalNameMatches) });
        return read.search(pattern) >= 0;
      });
    return known ? [] : [ofSeveralWords(name.text, language) ? anyCase(name) : matching(name)];
  });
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

const EN_PASSAGE = '(?:passage|excerpt)';
/** The passage where a line speaks of it: with its article, or alone with nothing after it, as "passage graves" are graves. */
const EN_IN_PASSAGE = `(?:(?:the|this)\\s+${EN_PASSAGE}(?!\\p{L})|${EN_PASSAGE}(?=\\s*(?:[.;,]|$)))`;
/** The passage as the one who speaks: "the passage", or "passage" alone where a clause opens with it, but not "a passage". */
const EN_THE_PASSAGE = `(?:(?<!\\p{L})(?:the|this)\\s+|^|[;:,.]\\s+)${EN_PASSAGE}`;
const EN_TELLS =
  'argues|asserts|associates|attributes|calls|cites|claims|classifies|compares|concerns|considers|contrasts|credits|criticises|criticizes|' +
  'deals|defends|defines|denies|describes|discusses|equates|examines|explains|identifies|illustrates|imagines|introduces|lists|likens|' +
  'mentions|names|narrates|notes|praises|presents|quotes|reads|reconstructs|recounts|refers|rejects|reports|says|shows|states|suggests|' +
  'tells|tests|treats|urges|uses';
const EN_TOLD =
  'associated|called|cited|classified|compared|contrasted|defined|described|discussed|equated|explained|identified|introduced|listed|' +
  'mentioned|named|noted|quoted|stated|treated';
const EN_CLAUSE_WORDS = '(?:\\s+[^\\s;:,.]+){0,8}?';

/**
 * A line about the passage its words were taken from and not about its entry: what the passage says,
 * that it names the entry, that it leaves it unexplained. Only the constructions are read and never
 * the word alone, as a passage can be part of a house, a body or a sea route.
 */
const EN_WORKING_NOTE = new RegExp(
  [
    `${EN_THE_PASSAGE}\\s+(?:(?:also|first|then|\\p{L}+ly)\\s+)?(?:${EN_TELLS})(?!\\p{L})`,
    `${EN_THE_PASSAGE}['\u2019]s\\s+(?:\\p{L}+\\s+)?(?:account|analogy|argument|author|claim|description|discussion|example|heading|list|objectors?|opponents?|point|speaker|subject|theme|title|topic|writer)(?!\\p{L})`,
    `(?<!\\p{L})(?:${EN_TOLD})${EN_CLAUSE_WORDS}\\s+in\\s+${EN_IN_PASSAGE}(?!\\s+(?:from|of)(?!\\p{L}))`,
    `(?<!\\p{L})(?:${EN_TOLD})${EN_CLAUSE_WORDS}\\s+by\\s+${EN_IN_PASSAGE}(?!\\s+(?:across|at|between|from|into|of|over|through|to)(?!\\p{L}))`,
    `(?<!\\p{L})(?:${EN_TOLD})${EN_CLAUSE_WORDS}\\s+in\\s+(?:the|this)\\s+heading(?=\\s*(?:[.;,]|$)|\\s+as\\s)`,
    `(?<!\\p{L})(?:per|according\\s+to)\\s+(?:(?:the|this)\\s+)?${EN_PASSAGE}(?!\\p{L})`,
    `(?<!\\p{L})(?:focus|subject|theme|topic)\\s+of\\s+(?:the|this)\\s+${EN_PASSAGE}(?!\\p{L}|\\s+(?:from|of)(?!\\p{L}))`,
    `^(?:(?:chapter|section)\\s+|sub-?)heading\\s+(?:for|in|introducing|on|that)(?!\\p{L})`,
    `^heading\\s+(?:for|in|introducing|on|that)(?=\\s[^;.]*(?<!\\p{L})(?:${EN_PASSAGE}|chapter|section|next|following)(?!\\p{L}))`,
    `(?<!\\p{L})(?:undefined|unexplained|unidentified|not\\s+(?:defined|described|explained|identified))\\s+(?:here(?!\\s+or\\s)|in\\s+the\\s+(?:notes|passage|text))(?!\\p{L})`,
    `(?<!\\p{L})mentioned\\s+(?:here|in\\s+passing|only\\s+(?:as|here|in\\s+passing))(?!\\p{L})`,
    // "Where the plague is first mentioned" is told of the plague, "whose walls are mentioned" of the notes.
    `(?<!\\p{L}|(?<!\\p{L})(?:when|where|in\\s+which)(?:\\s+[^\\s;:,.]+){1,6}\\s+(?:is|are|was|were)\\s+(?:[^\\s;:,.]+\\s+)?)mentioned(?=\\s*(?:[.;]|$))`,
  ].join('|'),
  'iu',
);

/** What shows that a line is a note on the extraction, a book with no language being read as English; null for a language without any. */
export function workingNoteWords(language: string | null | undefined): RegExp | null {
  return nonFictionLexicon(language).supported ? EN_WORKING_NOTE : null;
}

/** What is left of a line without its note needs this many words to say what the entry is. */
const NOTE_REST_WORDS = 3;
/** After a comma, a note that starts further into the clause belongs to what stands before it ("pans and pots the passage names"). */
const NOTE_LEAD_WORDS = 2;

const EN_JOINED_NOTE = new RegExp(`^(?:and|or|(?:the|this)\\s+${EN_PASSAGE})\\s`, 'iu');

/** A line without the clauses at its end that are a working note, where what stands before them has none; otherwise the line as it is. */
export function withoutWorkingNote(line: string, workingNote: RegExp | null | undefined): string {
  if (!workingNote?.test(line)) return line;
  const stop = /[.\u3002]$/u.exec(line)?.[0] ?? '';
  for (const mark of [...line.matchAll(/([;,])\s+/gu)].reverse()) {
    const rest = line.slice(0, mark.index).replace(/[\s;:,]+$/u, '');
    if (splitWords(rest).length < NOTE_REST_WORDS) break;
    if (workingNote.test(rest)) continue;
    const after = line.slice(mark.index + mark[0].length);
    const note = workingNote.exec(after);
    const own = note && (mark[1] === ';' || splitWords(after.slice(0, note.index)).length <= NOTE_LEAD_WORDS);
    // "For whose guild, the Weavers, the passage says he wrote": what opens with the passage may close the clause before the comma.
    const joined = mark[1] === ',' && EN_JOINED_NOTE.test(after);
    return own && !joined ? rest + stop : line;
  }
  return line;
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

export function capitalised(text: string): string {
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

/** What a line is checked against besides the names: its entry, and the vague words and the working notes of the book's language. */
export interface NonFictionLineCheck {
  row?: Pick<LinesRow, 'name'> & Partial<Pick<NonFictionLinesRow, 'definitions'>>;
  vague?: RegExp | null;
  workingNote?: RegExp | null;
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
  const note = check.workingNote?.exec(line)?.[0].replace(/^[\s;:,.]+/u, '');
  if (note) return { reason: 'malformed', detail: `says "${note}", which is about the notes and not the entry: say what the entry is` };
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

interface LineClause {
  text: string;
  /** The mark that parts it from the next clause, with its spaces; empty for the last. */
  join: string;
}

/** A line's clauses and its closing stop. A clause ends at a semicolon, a colon or a dash, never at a comma. */
function lineClauses(line: string): { clauses: LineClause[]; stop: string } {
  const whole = line.trim();
  const stop = /[.\u3002]$/u.exec(whole)?.[0] ?? '';
  const body = stop ? whole.slice(0, -stop.length) : whole;
  const clauses: LineClause[] = [];
  let from = 0;
  for (const match of body.matchAll(CLAUSE_END)) {
    clauses.push({ text: body.slice(from, match.index).trim(), join: `${match[0].trimEnd()} `.replace(/^\s+/u, ' ') });
    from = match.index + match[0].length;
  }
  clauses.push({ text: body.slice(from).trim(), join: '' });
  return { clauses, stop };
}

/** A few words before a colon only lead into the next clause, and are not kept without it. */
function leadsIn(clause: LineClause): boolean {
  return clause.join.trim() === ':' && splitWords(clause.text).length < LEAD_IN_WORDS;
}

/**
 * The clauses of a line that name nothing met later, from the first, as many as fit the length, or
 * null when not even one does.
 */
export function trimNonFictionLine(line: string, names: LineNames): string | null {
  const { clauses, stop } = lineClauses(line);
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

/** A clause of an updated line is new when at least this share of its longer words are not in the current line; less is a rewording. */
const NEW_CLAUSE_SHARE = 0.5;

/**
 * An updated line cut to length: its first clause, which says what the entry is, and the newest
 * clause that tells something the current line does not, then whatever else still fits, the newest
 * first. Clauses that name something met later are left out, and a clause and what follows its colon
 * stay together, except that a first clause that is no mere lead-in may stand without. The first
 * clause alone will do only when it is what is new and the current line holds nothing beyond it.
 * Null when nothing new fits, so that the current line stands.
 */
export function trimUpdatedNonFictionLine(line: string, current: string, names: LineNames): string | null {
  const { clauses, stop } = lineClauses(line);
  const known = stems(current);
  const text = (group: readonly number[]) => group.map((at, index) => clauses[at].text + (index < group.length - 1 ? clauses[at].join : '')).join('');
  const unknown = (group: readonly number[]) => [...stems(text(group))].filter((stem) => !known.has(stem)).length;
  const isNew = (group: readonly number[]) => unknown(group) > 0 && unknown(group) >= stems(text(group)).size * NEW_CLAUSE_SHARE;
  const groups: number[][] = [];
  for (const at of clauses.keys()) {
    if (at > 0 && clauses[at - 1].join.trim() === ':') groups.at(-1)!.push(at);
    else groups.push([at]);
  }
  const [first, ...others] = groups;
  const rest = others.filter((group) => group.every((at) => clauses[at].text) && namedLater(text(group), names).length === 0).reverse();
  const candidates = [...rest.filter(isNew), ...rest.filter((group) => !isNew(group))];
  const openings = first.length > 1 && !leadsIn(clauses[first[0]]) ? [first, first.slice(0, 1)] : [first];
  for (const opening of openings) {
    if (!clauses[opening[0]].text || namedLater(text(opening), names).length > 0) continue;
    let words = splitWords(text(opening)).length;
    if (words > NON_FICTION_LINE_MAX_WORDS) continue;
    const kept = [opening];
    for (const group of candidates) {
      if (kept.length === 1 && !isNew(group)) break;
      const more = splitWords(text(group)).length;
      if (words + more > NON_FICTION_LINE_MAX_WORDS) continue;
      kept.push(group);
      words += more;
    }
    if (kept.length === 1 && !(unknown(opening) > 0 && [...known].every((stem) => stems(text(opening)).has(stem)))) continue;
    kept.sort((a, b) => a[0] - b[0]);
    const parts = kept.map((group, index) => {
      const next = kept[index + 1];
      const last = group.at(-1)!;
      return text(group) + (next ? (next[0] === last + 1 ? clauses[last].join : '; ') : '');
    });
    return capitalised(parts.join('')) + stop;
  }
  return null;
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
    const text = withoutWorkingNote(cleanNonFictionLine(note), check.workingNote);
    if (isPlaceholder(text, names.lexicon)) continue;
    const line = text && (splitWords(text).length > NON_FICTION_LINE_MAX_WORDS ? trimNonFictionLine(text, names) : capitalised(text));
    if (line && !nonFictionLineProblem(line, names, { ...check, row: { name: row.name } })) return line;
  }
  return null;
}

/**
 * What is shown for a line that still fails a check after its rewrite. One too long or naming
 * something met later keeps its clauses that pass; where it updates a line, its first clause and the
 * newest one that fits, and only when the result passes every check. A quotation alone is kept
 * without its marks. One that holds no word of the entry's definition gives way to the definition
 * itself; one that holds some stands. A vague one stands only where the entry has no line yet. An
 * entry left with no line at all takes its definition or a note. Null when nothing can be shown.
 */
export function salvageNonFictionLine(
  line: string,
  reason: NonFictionLineDropReason,
  row: LinesRow & Partial<NonFictionLinesRow>,
  names: LineNames,
  check: NonFictionLineCheck = {},
): string | null {
  const passes = (text: string | null) => (text && !nonFictionLineProblem(text, names, { ...check, row: { name: row.name } }) ? text : null);
  if (reason === 'not-the-definition') return (definitionWordsHeld(line, row.definitions ?? []) === 0 && definitionLine(row, names)) || line;
  if (reason === 'vague') return row.current === null ? line : null;
  if (row.current !== null && reason !== 'malformed') {
    const updated = trimUpdatedNonFictionLine(line, row.current, names);
    return updated && !nonFictionLineProblem(updated, names, { ...check, row }) ? updated : null;
  }
  const kept = reason === 'malformed' ? passes(unquotedLine(line)) : passes(trimNonFictionLine(line, names));
  return kept ?? (row.current === null ? fallbackNonFictionLine(row, names, check) : null);
}

export function lineKey(name: string, lexicon: StoryLexicon): string {
  const key = nameKey(name);
  return lexicon.canonicalNameMatches ? lexicon.nameFold(key) : key;
}

async function writeLinesBatch(
  ctx: Pick<AiStepContext, 'complete'>,
  rows: readonly LinesRow[],
  later: LineNames,
  words: Pick<NonFictionLineCheck, 'vague' | 'workingNote'>,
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
    const clean = line === undefined ? '' : withoutWorkingNote(cleanNonFictionLine(line), words.workingNote);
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
      const fallback = row.current === null ? fallbackNonFictionLine(row, later, words) : null;
      if (fallback) accept(row, fallback);
      continue;
    }
    if (line === row.current && !(row as Partial<NonFictionLinesRow>).newlyDefined) continue;
    const problem = nonFictionLineProblem(line, later, { ...words, row });
    if (problem) failed.push({ row, line, ...problem });
    else accept(row, line);
  }
  if (failed.length === 0) return;

  result.rewritten += failed.length;
  const parsed = parseJsonReply(await rewriteReply(ctx, nonFictionLinesRewriteRequest(rows, failed, lexicon)));
  const rewritten = (parsed && readLinesAnswer(parsed, lexicon)) ?? new Map<string, string>();
  for (const item of failed) {
    const line = lookup(rewritten, item.row);
    const problem = line ? nonFictionLineProblem(line, later, { ...words, row: item.row }) : null;
    if (line && !problem) {
      accept(item.row, line);
      continue;
    }
    const text = line ?? item.line;
    const reason = problem?.reason ?? item.reason;
    const kept = salvageNonFictionLine(text, reason, item.row, later, words);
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
  const words = { vague: vagueLineWords(language), workingNote: workingNoteWords(language) };
  const names = withMissingForms(later, language);
  for (let at = 0; at < rows.length; at += NON_FICTION_LINES_BATCH) {
    await writeLinesBatch(ctx, rows.slice(at, at + NON_FICTION_LINES_BATCH), names, words, result);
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
    version: 5,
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
      return writeNonFictionLines(
        ctx,
        linesUnit.through,
        rows,
        nonFictionLaterNames(linesUnit.index, text, merge, storyLexicon(language), language),
        language,
      );
    },
  };
}
