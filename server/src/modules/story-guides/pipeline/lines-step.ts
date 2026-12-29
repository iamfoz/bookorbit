import type { StoryGuideEntityKind } from '@bookorbit/types';

import type { AiStep, AiStepContext, AiStepRequest } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { askForJson, parseJsonReply, rewriteReply } from './json-reply';
import { entityKind } from './merge-step';
import { WORD_CHAR, escapeRegExp, isNumberOnly, nameComparison, nameKey, namePattern, ownWords, splitWords, stripChars } from './name-text';
import { mergeResult, passageOrder, reviewResult, textResult } from './step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from './story-lexicon';
import type { StoryGuideSubject } from './story-guide-subject';
import type {
  StoryDroppedLine,
  StoryLineChange,
  StoryLineDropReason,
  StoryLinesResult,
  StoryLinesThrough,
  StoryMergeResult,
  StoryReviewResult,
} from './story-guide.types';
import type { TextStepResult } from './text-step';

export const LINES_SYSTEM =
  'Below are characters of a novel who appear in the chapter just read. Each has its current identity line ("none" when new) and notes ' +
  'from the chapters read so far; notes from the chapter just read start with "new:".\n' +
  'An identity line says who someone is in the story in at most twelve words, built only from facts the notes state: role or job, family ' +
  'ties, school, unit or group, who or what they own or are bonded to, where they live.\n' +
  'Keep the current line exactly as it is unless the new notes add a lasting fact of that kind or show the line is wrong; then write a new ' +
  'line that keeps the facts that are still true. When the new notes show a fact has changed (the person died, left, lost a post, grew ' +
  'older, or a belief about them proved false), the new line states the change and drops the old fact. Leave out scene events, opinions ' +
  'and guesses, and never add anything the notes do not say, even if you know the book or its series. When the notes say little, keep the ' +
  'line short. Never hedge ("his sister or cousin"): write only what the notes make certain. Use the names exactly as given.\n' +
  'Answer with JSON only, naming each character exactly as listed: {"lines": [{"name": "<name>", "line": "<identity line>"}]}';

/**
 * Both requests send it, so a provider that enforces a schema always answers valid JSON. Names are
 * values, not keys: a strict schema closes every object.
 */
export const LINES_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, line: { type: 'string' } },
        required: ['name', 'line'],
        additionalProperties: false,
      },
    },
  },
  required: ['lines'],
  additionalProperties: false,
};

export const LINES_MAX_OUTPUT_TOKENS = 8000;
export const LINE_WORDS = 12;
/** A character's notes beyond this many keep their first six and last eight. */
const MAX_NOTES = 14;

/** A chapter, or one part of a long chapter: the lines step's unit, in reading order. */
export interface LinesUnit {
  id: string;
  index: number;
  through: StoryLinesThrough;
}

/** The units in order, and the unit each passage's content belongs to: the first whose end is at or after the passage's. */
export function linesUnits(text: Pick<TextStepResult, 'chapters' | 'passages'>): { units: LinesUnit[]; unitOf: Map<string, number> } {
  const units: LinesUnit[] = [];
  const unitOf = new Map<string, number>();
  for (const chapter of text.chapters) {
    const first = units.length;
    const parts = chapter.parts.length > 1 ? chapter.parts : [];
    if (parts.length === 0) units.push({ id: `c${chapter.number}`, index: units.length, through: { chapter: chapter.number, part: null } });
    for (const part of parts) {
      units.push({ id: `c${chapter.number}p${part.part}`, index: units.length, through: { chapter: chapter.number, part: part.part } });
    }
    for (const passage of text.passages.filter((item) => item.chapter === chapter.number)) {
      const at = parts.findIndex((part) => passage.end <= part.end);
      unitOf.set(passage.id, first + (parts.length === 0 ? 0 : at < 0 ? parts.length - 1 : at));
    }
  }
  return { units, unitOf };
}

/** One character as the lines step sends it. */
export interface LinesRow {
  /** The entity its line is kept under: a cast entity, or a member not yet joined to it. */
  entity: number;
  name: string;
  current: string | null;
  notes: string[];
}

const CHARACTERS: ReadonlySet<StoryGuideEntityKind> = new Set(['character']);

/**
 * The characters a reader at the end of unit `index` has met who appear in that unit, each with its
 * current line and notes. A member joins its entity's row from its join on, its notes counting as
 * new there; before that it is a character of its own. `include` names the kinds that get a row.
 */
export function linesRows(
  index: number,
  text: Pick<TextStepResult, 'chapters' | 'passages'>,
  merge: StoryMergeResult,
  review: StoryReviewResult,
  state: ReadonlyMap<number, string>,
  include: ReadonlySet<StoryGuideEntityKind> = CHARACTERS,
): LinesRow[] {
  const { unitOf } = linesUnits(text);
  const order = passageOrder(text);
  const joinOf = new Map(review.joins.map((join) => [join.member, join]));
  const rows: LinesRow[] = [];
  for (const entity of review.cast) {
    const joined = entity.members.filter((id) => id !== entity.id && unitOf.get(joinOf.get(id)!.at.passage)! <= index);
    const sets: { head: number; members: number[] }[] = [
      { head: entity.id, members: [entity.id, ...joined] },
      ...entity.members.filter((id) => id !== entity.id && !joined.includes(id)).map((id) => ({ head: id, members: [id] })),
    ];
    for (const { head, members } of sets) {
      const kind = head === entity.id ? entity.kind : entityKind(merge.entities[head]);
      if (!include.has(kind)) continue;
      if (!members.some((id) => merge.entities[id].passages.some((passage) => unitOf.get(passage) === index))) continue;
      const notes: { order: number; text: string; fresh: boolean }[] = [];
      for (const id of members) {
        const join = id === head ? undefined : joinOf.get(id);
        const floor = join ? order.get(join.at.passage)! : -1;
        for (const what of merge.entities[id].what) {
          if (!what.text || unitOf.get(what.passage)! > index) continue;
          const at = Math.max(order.get(what.passage)!, floor);
          const fresh = unitOf.get(what.passage) === index || (join !== undefined && unitOf.get(join.at.passage) === index);
          notes.push({ order: at, text: what.text, fresh });
        }
      }
      notes.sort((a, b) => a.order - b.order || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
      const seen = new Set<string>();
      let kept = notes.filter((note) => !seen.has(note.text.toLowerCase()) && seen.add(note.text.toLowerCase()));
      if (kept.length > MAX_NOTES) kept = [...kept.slice(0, 6), ...kept.slice(-8)];
      rows.push({
        entity: head,
        name: merge.entities[head].name,
        current: state.get(head) ?? null,
        notes: kept.map((note) => (note.fresh ? 'new: ' : '') + note.text),
      });
    }
  }
  return rows;
}

export function linesUser(rows: readonly LinesRow[]): string {
  return rows.map((row) => `- ${row.name} | current: ${row.current ?? 'none'} | notes: ${row.notes.join('; ')}`).join('\n');
}

function linesSystem(lexicon: StoryLexicon): string {
  return writingIn(LINES_SYSTEM, lexicon, 'every identity line');
}

export function linesRequest(rows: readonly LinesRow[], lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): AiStepRequest {
  return { system: linesSystem(lexicon), user: linesUser(rows), schema: LINES_SCHEMA, maxOutputTokens: LINES_MAX_OUTPUT_TOKENS, effort: 'medium' };
}

function lineKey(name: string, lexicon: StoryLexicon): string {
  const key = nameKey(name);
  return lexicon.canonicalNameMatches ? lexicon.nameFold(key) : key;
}

/**
 * The answer's lines by name key, or null when it has no `lines`. They are a list of name and line;
 * an object keyed by name, the shape asked for before the schema, is still read.
 */
export function readLinesAnswer(answer: Record<string, unknown>, lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): Map<string, string> | null {
  const lines = answer.lines;
  if (lines === null || typeof lines !== 'object') return null;
  const pairs: [unknown, unknown][] = Array.isArray(lines)
    ? (lines as unknown[]).flatMap((item): [unknown, unknown][] => {
        if (item === null || typeof item !== 'object') return [];
        const { name, line } = item as Record<string, unknown>;
        return [[name, line]];
      })
    : Object.entries(lines as Record<string, unknown>);
  const keyed = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const [name, line] of pairs) {
    if (typeof name !== 'string' || typeof line !== 'string') continue;
    const key = lineKey(name, lexicon);
    const prior = keyed.get(key);
    if (lexicon.canonicalNameMatches && prior !== undefined && prior.trim().normalize('NFC') !== line.trim().normalize('NFC')) conflicts.add(key);
    keyed.set(key, line);
  }
  for (const key of conflicts) keyed.delete(key);
  return keyed;
}

/** "none", "unknown" and the like are not lines. */
export function isPlaceholder(line: string, lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): boolean {
  return lexicon.placeholder.test(stripChars(line.trim(), ' .,\'’"()-'));
}

/** A name and the pattern that finds it in a line, apostrophes folded. */
export interface LineName {
  text: string;
  pattern: RegExp;
}

/** What a line written at the end of a unit may and may not name. */
export interface LineNames {
  /** Names of entities first anchored after the unit that no name seen by then shares. */
  later: LineName[];
  /** Every name seen by the end of the unit: a later name inside one of these ("John" in "John Ferrier") is that name. */
  visible: LineName[];
  /** The book's lexicon, for the checks on what is written; English when absent. */
  lexicon?: StoryLexicon;
  /**
   * The story text a reader at the end of the unit has read, spelled as names are compared. A later
   * name it already holds is no secret, and a capitalised word it lacks is not from the book. Absent,
   * neither is looked up.
   */
  read?: string;
  /** Whether a capital inside a sentence marks a name: false where the lexicon stands in for a language it does not cover. */
  capitals?: boolean;
}

function lineName(name: string, lexicon: StoryLexicon): LineName {
  return { text: name, pattern: namePattern(name, lexicon.nameInflection, 'gu', lexicon.canonicalNameMatches) };
}

/**
 * The names a line written at the end of unit `index` must not use: those of entities first anchored
 * after it. A name some entity has shown by then is not one of them, and names made only of titles,
 * role words or numbers say nothing on their own and are left out.
 */
export function laterNames(
  index: number,
  text: Pick<TextStepResult, 'chapters' | 'passages'>,
  merge: StoryMergeResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  capitals = true,
): LineNames {
  const { unitOf } = linesUnits(text);
  const firstUnit = new Map<string, { unit: number; text: string }>();
  for (const entity of merge.entities) {
    for (const name of entity.names) {
      const unit = unitOf.get(name.at.passage)!;
      const key = lexicon.canonicalNameMatches ? lexicon.nameFold(name.key) : name.key;
      const known = firstUnit.get(key);
      if (!known || unit < known.unit) firstUnit.set(key, { unit, text: name.text });
    }
  }
  const generic = new Set([...lexicon.titles, ...lexicon.namePrefixWords, ...lexicon.honorificOnly, ...lexicon.familyAndRoleWords]);
  const later = new Map<string, string>();
  for (const entity of merge.entities) {
    if (unitOf.get(entity.first)! <= index) continue;
    for (const name of entity.names) {
      const key = lexicon.canonicalNameMatches ? lexicon.nameFold(name.key) : name.key;
      if (firstUnit.get(key)!.unit <= index || isNumberOnly(name.text, lexicon.numberOnly)) continue;
      if (key.split(' ').every((word) => generic.has(word))) continue;
      if (!later.has(key)) later.set(key, name.text);
    }
  }
  return {
    later: [...later.values()].map((name) => lineName(name, lexicon)),
    visible: [...firstUnit.values()].filter((name) => name.unit <= index).map((name) => lineName(name.text, lexicon)),
    lexicon,
    read: nameComparison(
      text.passages
        .filter((passage) => unitOf.get(passage.id)! <= index)
        .map((passage) => passage.text)
        .join('\n\n'),
      !!lexicon.canonicalNameMatches,
    ),
    capitals,
  };
}

/** Whether the lexicon for a book's language is its own, not the English one standing in for a language without one. */
export function ownLexicon(language: string | null | undefined): boolean {
  return !language || storyLexicon(language).language === language;
}

/**
 * Whether the steps fail what is written for a capitalised word the text read so far lacks. Off: on two real builds
 * of one book it caught nothing wrong and twice refused a word the book prints, a name from a heading the passages
 * leave out and a spelling the book gives with an accent.
 */
export const UNKNOWN_CAPITALS_CHECK: boolean = false;

/** The `capitals` a step gives `laterNames` for a book in this language. */
export function checksCapitals(language: string | null | undefined): boolean {
  return UNKNOWN_CAPITALS_CHECK && ownLexicon(language);
}

const ABBREVIATED = new RegExp(`(?<!${WORD_CHAR})(\\p{Lu}\\p{L}*)\\.\\s+$`, 'u');
const INITIAL = new RegExp(`(?<!${WORD_CHAR})\\p{Lu}\\p{L}*\\.?\\s+\\p{Lu}\\.\\s+$`, 'u');

/**
 * Whether a word at `at` opens a sentence. The full stop of a title or of an initial inside a name
 * ("Mr. Drebber", "Enoch J. Drebber") ends none; a lone capital after other words does ("as glad as I.").
 */
function sentenceStart(text: string, at: number, lexicon: StoryLexicon): boolean {
  if (at === 0) return true;
  const before = text.slice(Math.max(0, at - 200), at);
  if (/\n\s*$/u.test(before)) return true;
  if (!lexicon.sentenceStart.test(before)) return false;
  const short = ABBREVIATED.exec(before)?.[1].toLowerCase();
  if (!short) return true;
  if (short.length === 1) return !INITIAL.test(before);
  return !(lexicon.titles.has(short) || lexicon.honorifics.has(short) || lexicon.namePrefixWords.has(short));
}

/** Whether the text read so far holds the name inside a sentence, where its capital is its own. */
function readHolds(name: LineName, names: LineNames): boolean {
  if (names.read === undefined) return false;
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  for (const match of names.read.matchAll(name.pattern)) {
    if (!sentenceStart(names.read, match.index, lexicon)) return true;
  }
  return false;
}

const visibleWords = new WeakMap<LineNames, { own: Set<string>; all: Set<string> }[]>();

/**
 * Whether a later name is a shorter form of one already seen that keeps its last word, the family
 * name ("Enoch Drebber" of "Enoch J. Drebber"). A first name alone may be someone else's, a title the
 * seen name lacks may mark someone else ("Mrs. Watson" beside "John Watson"), and where names come in
 * either order no word is known to be the family name.
 */
function shortens(name: LineName, names: LineNames): boolean {
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const words = ownWords(name.text, lexicon);
  if (words.length === 0 || lexicon.eitherNameOrder) return false;
  let seen = visibleWords.get(names);
  if (!seen) {
    seen = names.visible.map((item) => ({ own: new Set(ownWords(item.text, lexicon)), all: new Set(nameKey(item.text).split(' ')) }));
    visibleWords.set(names, seen);
  }
  const all = nameKey(name.text).split(' ');
  return seen.some(({ own, all: full }) => own.size > 1 && words.at(-1) === [...own].at(-1) && all.every((word) => full.has(word)));
}

/** The later names a line uses, other than inside a name seen by then. */
export function namedLater(line: string, names: LineNames): string[] {
  const spelling = (name: string) => nameComparison(name, !!names.lexicon?.canonicalNameMatches);
  const folded = spelling(line);
  let visible: { start: number; end: number; exact: boolean }[] | null = null;
  return names.later
    .filter((name) =>
      [...folded.matchAll(name.pattern)].some((match) => {
        const start = match.index;
        const end = start + match[0].length;
        visible ??= names.visible.flatMap((seen) =>
          [...folded.matchAll(seen.pattern)].map((hit) => ({
            start: hit.index,
            end: hit.index + hit[0].length,
            exact: spelling(hit[0]) === spelling(seen.text),
          })),
        );
        // An inferred ending on "Moldova" must not hide the distinct later name "Moldován".
        const exact = spelling(match[0]) === spelling(name.text);
        return !visible.some((hit) => hit.start <= start && end <= hit.end && (!exact || hit.exact));
      }),
    )
    .filter((name) => !readHolds(name, names) && !shortens(name, names))
    .map((name) => name.text);
}

const CAPITAL_WORD = new RegExp(`(?<!${WORD_CHAR})\\p{Lu}[\\p{L}\\p{M}\\p{N}_]+`, 'gu');
const genericWords = new WeakMap<StoryLexicon, Set<string>>();
const readWords = new WeakMap<LineNames, { text: string; known: Map<string, boolean> }>();

/** Words a lexicon lists that take a capital without naming anyone: titles, role and family words, days and months. */
function generic(lexicon: StoryLexicon): Set<string> {
  let words = genericWords.get(lexicon);
  if (!words) {
    words = new Set(
      [lexicon.titles, lexicon.namePrefixWords, lexicon.honorificOnly, lexicon.honorifics, lexicon.familyAndRoleWords, lexicon.calendar].flatMap(
        (set) => [...set],
      ),
    );
    genericWords.set(lexicon, words);
  }
  return words;
}

function unaccented(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '');
}

/**
 * Whether the text read so far has the word in either case, or a word that differs from it only by an
 * ending. Accents are not compared, since an ending can change the one before it ("Boka", "Bokát").
 */
function readHasWord(word: string, names: LineNames): boolean {
  let read = readWords.get(names);
  if (!read) readWords.set(names, (read = { text: unaccented(names.read!), known: new Map() }));
  let has = read.known.get(word);
  if (has === undefined) {
    const plain = unaccented(word);
    const stem = plain.slice(0, Math.max(4, plain.length - 3));
    has = new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(stem)}`, 'iu').test(read.text);
    read.known.set(word, has);
  }
  return has;
}

/**
 * The capitalised words inside a sentence of what was written that the story text read so far never
 * uses: names the model brought from outside the book. A sentence's first word is left alone, since
 * its capital says nothing, and so are the lexicon's title, role and calendar words.
 */
export function unknownNames(written: string, names: LineNames): string[] {
  if (names.read === undefined || !names.capitals) return [];
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const folded = nameComparison(written, !!lexicon.canonicalNameMatches);
  const unknown = new Set<string>();
  for (const match of folded.matchAll(CAPITAL_WORD)) {
    const word = match[0];
    if (unknown.has(word) || generic(lexicon).has(word.toLowerCase()) || sentenceStart(folded, match.index, lexicon)) continue;
    if (!readHasWord(word, names)) unknown.add(word);
  }
  return [...unknown];
}

/** Why a line fails the checks, with what to tell the model, or null when it passes. */
export function lineProblem(line: string, names: LineNames): { reason: StoryLineDropReason; detail: string } | null {
  const named = namedLater(line, names);
  if (named.length > 0) return { reason: 'names-later-entity', detail: `names ${named.join(', ')}, who the notes have not introduced yet` };
  const unknown = unknownNames(line, names);
  if (unknown.length > 0) return { reason: 'names-later-entity', detail: `names ${unknown.join(', ')}, which the notes have not introduced yet` };
  if (splitWords(line).length > LINE_WORDS) return { reason: 'too-long', detail: 'is longer than twelve words' };
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  if (lexicon.hedge.test(line)) return { reason: 'hedged', detail: lexicon.language === 'fr' ? 'uses an uncertainty marker' : 'hedges with "or"' };
  if (lexicon.narrator.test(line)) return { reason: 'narrator', detail: 'says "the narrator" instead of a name' };
  return null;
}

/** The one rewrite of the lines that failed a check. */
export function linesRewriteRequest(
  rows: readonly LinesRow[],
  failed: readonly { row: LinesRow; line: string; detail: string }[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  const user =
    linesUser(failed.map((item) => item.row)) +
    '\n\nThese lines broke a rule. Write each again, following every rule above:\n' +
    failed.map((item) => `- ${item.row.name}: "${item.line}" (${item.detail})`).join('\n');
  return { system: linesSystem(lexicon), user, schema: LINES_SCHEMA, maxOutputTokens: LINES_MAX_OUTPUT_TOKENS, effort: 'medium' };
}

/** Every line after the units so far, by entity: each unit's changes applied in order. */
export function linesState(results: Iterable<StoryLinesResult>): Map<number, string> {
  const state = new Map<number, string>();
  for (const result of results) for (const line of result.lines) state.set(line.entity, line.text);
  return state;
}

/** The requests a unit's lines are asked for with, and the check each line must pass. */
export interface LinesWording {
  request(rows: readonly LinesRow[], lexicon: StoryLexicon): AiStepRequest;
  rewriteRequest(rows: readonly LinesRow[], failed: readonly { row: LinesRow; line: string; detail: string }[], lexicon: StoryLexicon): AiStepRequest;
  problem(line: string, names: LineNames): { reason: StoryLineDropReason; detail: string } | null;
}

export const STORY_LINES_WORDING: LinesWording = { request: linesRequest, rewriteRequest: linesRewriteRequest, problem: lineProblem };

/**
 * Writes one unit's lines: asks for them, keeps an answer only when it changes a line, and gives any
 * line that fails a check one rewrite before dropping it, which keeps the previous line. A rewrite
 * that fails drops only the lines it was for: the ones already accepted stay.
 */
export async function writeLines(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  rows: readonly LinesRow[],
  later: LineNames,
  wording: LinesWording = STORY_LINES_WORDING,
): Promise<StoryLinesResult> {
  const result: StoryLinesResult = { through, lines: [], dropped: [], rewritten: 0 };
  if (rows.length === 0) return result;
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
    return ambiguous.has(key) ? undefined : reply.get(key)?.trim();
  };
  const answer = await askForJson(ctx, wording.request(rows, lexicon), (answer) => readLinesAnswer(answer, lexicon));
  const failed: { row: LinesRow; line: string; detail: string; reason: StoryLineDropReason }[] = [];
  const accept = (row: LinesRow, line: string) => {
    if (line !== row.current) result.lines.push({ entity: row.entity, name: row.name, text: line });
  };
  for (const row of rows) {
    const line = lookup(answer, row);
    if (!line || isPlaceholder(line, lexicon)) continue;
    const problem = wording.problem(line, later);
    if (problem) failed.push({ row, line, ...problem });
    else accept(row, line);
  }
  if (failed.length === 0) return result;

  result.rewritten = failed.length;
  const parsed = parseJsonReply(await rewriteReply(ctx, wording.rewriteRequest(rows, failed, lexicon)));
  const rewritten = (parsed && readLinesAnswer(parsed, lexicon)) ?? new Map<string, string>();
  for (const item of failed) {
    const line = lookup(rewritten, item.row);
    const problem = line && !isPlaceholder(line, lexicon) ? wording.problem(line, later) : null;
    if (line && !isPlaceholder(line, lexicon) && !problem) accept(item.row, line);
    else {
      const drop: StoryDroppedLine = {
        entity: item.row.entity,
        name: item.row.name,
        text: line || item.line,
        reason: problem?.reason ?? item.reason,
      };
      result.dropped.push(drop);
    }
  }
  return result;
}

/** The lines results so far, in unit order. */
function earlierResults(ctx: Pick<AiStepContext, 'results'>, units: readonly LinesUnit[], index: number): StoryLinesResult[] {
  const done = ctx.results('lines');
  return units.slice(0, index).flatMap((unit) => (done.has(unit.id) ? [done.get(unit.id) as StoryLinesResult] : []));
}

/** `lines`: each character's line, chained chapter to chapter (part to part in a long chapter), on the fast slot. */
export function linesAiStep(): AiStep<StoryGuideSubject> {
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const text = textResult(ctx);
    const { units } = linesUnits(text);
    const unit = units.find((item) => item.id === id);
    if (!unit) throw new Error(`No lines unit ${id}`);
    const merge = mergeResult(ctx);
    const state = linesState(earlierResults(ctx, units, unit.index));
    return { unit, text, merge, rows: linesRows(unit.index, text, merge, reviewResult(ctx), state) };
  };
  return {
    id: 'lines',
    version: 2,
    slot: 'fast',
    dependsOn: ['text', 'merge', 'review'],
    sequential: true,
    units: (ctx) => linesUnits(textResult(ctx)).units.map((unit) => ({ id: unit.id })),
    fingerprint: (ctx, unit) => {
      const { rows } = prepare(ctx, unit.id);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const request = linesRequest(rows, lexicon);
      return lexicon.language === 'fr'
        ? hashOf('lines', unit.id, request.system, request.user, request.schema, 'fr-validation-4')
        : hashOf('lines', unit.id, request.system, request.user, request.schema);
    },
    async run(ctx, unit) {
      const { unit: linesUnit, text, merge, rows } = prepare(ctx, unit.id);
      const language = ctx.subject.text.language;
      return writeLines(ctx, linesUnit.through, rows, laterNames(linesUnit.index, text, merge, storyLexicon(language), checksCapitals(language)));
    },
  };
}

/** Lines written so far that name an entity no reader at their end has met, for tests and the log. */
export function lineLeaks(
  results: readonly StoryLinesResult[],
  text: Pick<TextStepResult, 'chapters' | 'passages'>,
  merge: StoryMergeResult,
): { through: StoryLinesThrough; line: StoryLineChange; names: string[] }[] {
  const { units } = linesUnits(text);
  return results.flatMap((result) => {
    const index = units.findIndex((unit) => unit.through.chapter === result.through.chapter && unit.through.part === result.through.part);
    const names = laterNames(index, text, merge);
    return result.lines.flatMap((line) => {
      const named = namedLater(line.text, names);
      return named.length > 0 ? [{ through: result.through, line, names: named }] : [];
    });
  });
}
