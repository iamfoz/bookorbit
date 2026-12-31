import type { StoryGuideSubkind } from '@bookorbit/types';

import type { AiStep, AiStepContext, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { parseJsonReply, rewriteReply } from '../json-reply';
import { isPlaceholder, linesUnits, namedLater, type LineNames, type LinesUnit } from '../lines-step';
import { entityKind } from '../merge-step';
import { WORD_CHAR, escapeRegExp, nameComparison, splitWords } from '../name-text';
import {
  PROFILES_MAX_OUTPUT_TOKENS,
  PROFILES_SCHEMA,
  PROFILE_MAX_WORDS,
  PROFILE_WORDS,
  profilesRows,
  profilesState,
  readProfilesAnswer,
  unitText,
  writeProfiles,
  type ProfilesRow,
  type ProfilesWording,
} from '../profiles-step';
import { mergeResult, passageOrder, reviewResult, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryLinesThrough, StoryMergeResult, StoryProfileDropReason, StoryProfilesResult, StoryReviewResult } from '../story-guide.types';
import type { TextStepResult } from '../text-step';
import { nonFictionLexicon } from './nonfiction-lexicon';
import {
  ALL_KINDS,
  NON_FICTION_LINE_MAX_WORDS,
  lineKey,
  membersAt,
  nonFictionLaterNames,
  nonFictionLineProblem,
  promptSubkind,
  trimNonFictionLine,
  withMissingForms,
  type NonFictionLinesResult,
} from './nonfiction-lines-step';
import { summarySentences } from './nonfiction-summaries-step';
import type { NonFictionTextResult } from './nonfiction-text-step';
import { isIdeaLike, type NonFictionLink, type NonFictionMergeResult } from './nonfiction.types';

/** An entry gets a profile once this many passages have had an entry for it. */
export const PROFILE_MIN_PASSAGES = 2;
/** Or once the stretch just read names it this many times, notes aside. */
export const PROFILE_MIN_MENTIONS = 3;
/** A run of names of this many entries is a list, and is about none of them. */
export const PROFILE_LIST_ENTRIES = 4;
/** Two names belong to one run when at most this many words stand between them. */
export const PROFILE_LIST_GAP = 3;
/** A stretch that names an entry this many times is much about it, and is asked again when it brought it no new profile. */
export const PROFILE_MUCH_MENTIONS = 10;
/** One request asks for at most this many profiles. */
export const NON_FICTION_PROFILES_BATCH = 40;

/** Any change to it bumps the step's version. */
export const NON_FICTION_PROFILES_SYSTEM =
  'You keep a short profile of each entry in the reference list of a non-fiction book, for a reader who has read up to the end of the ' +
  'chapter below and wants to recall what something is. After the chapter come the entries that appear in it, each with what it is, the ' +
  'other names it goes by so far and its current profile ("none" when new). An entry may also bring the profile of an entry kept apart ' +
  'until now under another name: it is the same one, so write one profile that keeps what both state.\n' +
  'For a term or concept, the profile gives the definition as the book has refined it so far, then the part it plays in the argument: ' +
  'what the book claims about it, what it is set against, what rests on it. For a person, organisation, place, work or event, it says ' +
  'what it is and how the book uses it: as an authority, an example, an opponent or a source.\n' +
  'Write a profile for each entry of which the chapter tells something lasting that its current profile does not hold: a further ' +
  'property, use, part, step, example or claim counts as much as a correction, so a profile that is still true may well need writing ' +
  'again. An entry the chapter deals with at length needs it nearly always. Write the whole ' +
  `profile again, in two to four plain sentences and at most ${PROFILE_WORDS} words. Keep what the current profile states unless the ` +
  'chapter refines or withdraws it, and then say so instead; where there is no room for all of it, state the older matter more briefly, ' +
  'never leave the new out. Leave out an entry the chapter only names or uses again without telling anything new of it, and never answer ' +
  'with a current profile unchanged.\n' +
  'Use only the chapter and the current profiles. Never use what you know of the book, its author or its subject from elsewhere, and ' +
  'never say what a later chapter will argue. Report what the book says, not whether it is right. Do not quote the book. Ignore ' +
  'footnotes and source references. State everything directly, never as what "the chapter" says or adds: the profile is read long after it. ' +
  'Write in the language of the chapter.\n' +
  'Answer with JSON only, naming each entry exactly as listed: {"profiles": [{"name": "<name>", "profile": "<profile>"}]}';

export const NON_FICTION_PROFILES_REWRITE_SYSTEM =
  'Each profile below, of an entry in the reference list of a non-fiction book, broke a rule. Write each again so that it follows every ' +
  `rule, keeping only what it already states and adding nothing: at most ${PROFILE_WORDS} words; no name listed as not introduced yet.\n` +
  'Answer with JSON only, naming each entry exactly as listed: {"profiles": [{"name": "<name>", "profile": "<profile>"}]}';

/** What the second request for entries the chapter is much about adds to the first. Any change to it bumps the step's version. */
export const NON_FICTION_PROFILES_AGAIN =
  'The chapter names each of these entries many times, yet a first reading brought no new profile of them. For each, look for what the ' +
  'chapter itself tells of it, and write its whole profile with that included. Leave an entry out only when the chapter tells ' +
  'nothing lasting of it that its current profile does not hold already.';

/** One entry as the non-fiction profiles step sends it. */
export interface NonFictionProfilesRow extends ProfilesRow {
  subkind: StoryGuideSubkind;
  /** How often the unit names it, notes aside. */
  mentions?: number;
}

/** One pattern for all of an entry's names, the longest tried first, each with the endings the language gives a name. */
function mentionPattern(names: readonly string[], endings: string, flags: string): RegExp {
  const forms = [...new Set(names.map((name) => nameComparison(name, false)))].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(`(?<!${WORD_CHAR})(?:${forms.join('|')})${endings ? `(?:${endings})?` : ''}(?!${WORD_CHAR})`, flags);
}

/**
 * How often a stretch names an entry by any of its names, up to `limit`. A name inside a longer one
 * of its own counts once, a name inside a note not at all, and a name counts with the endings the
 * language gives it ("habit loops").
 */
export function unitMentions(
  names: readonly string[],
  passages: readonly { id: string; text: string }[],
  noteRanges: NonFictionTextResult['noteRanges'] | undefined,
  endings: string,
  limit: number,
): number {
  const pattern = mentionPattern(names, endings, 'giu');
  let count = 0;
  for (const passage of passages) {
    const notes = noteRanges?.[passage.id] ?? [];
    for (const match of nameComparison(passage.text, false).matchAll(pattern)) {
      const end = match.index + match[0].length;
      if (notes.some((range) => match.index < range.end && end > range.start)) continue;
      if (++count >= limit) return count;
    }
  }
  return count;
}

/** What ends a run of names: the end of a sentence or of a paragraph. */
const RUN_BREAK = /[\n.!?\u2026\u3002\uFF01\uFF1F\u0964\u061F]/u;

/**
 * The entries a stretch names only inside lists. A list is a run of names of at least
 * `PROFILE_LIST_ENTRIES` different entries, each at most `PROFILE_LIST_GAP` words after the one
 * before it and in the same sentence. A name inside a longer name of another entry is not read,
 * notes are not read, and an entry the stretch names nowhere is not among them.
 */
export function listedOnly(
  entries: readonly { entity: number; names: readonly string[] }[],
  passages: readonly { id: string; text: string }[],
  noteRanges: NonFictionTextResult['noteRanges'] | undefined,
  endings: string,
): Set<number> {
  const patterns = entries.map((entry) => ({ entity: entry.entity, pattern: mentionPattern(entry.names, endings, 'giu') }));
  const crowded = new Set<number>();
  const apart = new Set<number>();
  for (const passage of passages) {
    let body = nameComparison(passage.text, false);
    for (const note of noteRanges?.[passage.id] ?? []) {
      body = body.slice(0, note.start) + body.slice(note.start, note.end).replace(/[^\n]/gu, ' ') + body.slice(note.end);
    }
    const found = patterns
      .flatMap((entry) =>
        [...body.matchAll(entry.pattern)].map((match) => ({ entity: entry.entity, start: match.index, end: match.index + match[0].length })),
      )
      .sort((x, y) => x.start - y.start || y.end - x.end);
    const mentions = found.filter(
      (mention, at) =>
        !found.some(
          (other, index) =>
            index !== at && other.start <= mention.start && other.end >= mention.end && other.end - other.start > mention.end - mention.start,
        ),
    );
    let run: typeof mentions = [];
    const close = () => {
      const listed = new Set(run.map((mention) => mention.entity)).size >= PROFILE_LIST_ENTRIES;
      for (const mention of run) (listed ? crowded : apart).add(mention.entity);
      run = [];
    };
    for (const mention of mentions) {
      const last = run.at(-1);
      const between = last ? body.slice(last.end, Math.max(last.end, mention.start)) : '';
      if (last && (RUN_BREAK.test(between) || splitWords(between.replace(/[^\p{L}\p{N}\s]+/gu, ' ')).length > PROFILE_LIST_GAP)) close();
      run.push(mention);
    }
    close();
  }
  return new Set([...crowded].filter((entity) => !apart.has(entity)));
}

/**
 * The entries present in unit `index` that get a profile, chosen by how much the book says of them:
 * one that has a profile already, one the book defines, one two passages read so far have had an
 * entry for, and one the unit names three times or more, whatever its kind. A term or concept is
 * often named once where it is the subject, so an idea also gets one unless the unit names it only
 * inside lists. Anything else met in passing gets a line only.
 */
export function nonFictionProfilesRows(
  index: number,
  text: Pick<TextStepResult, 'chapters' | 'passages'> & Partial<Pick<NonFictionTextResult, 'noteRanges'>>,
  merge: StoryMergeResult & Partial<Pick<NonFictionMergeResult, 'definitions'>>,
  review: StoryReviewResult,
  state: ReadonlyMap<number, string>,
  language: string | null = null,
): NonFictionProfilesRow[] {
  const { unitOf } = linesUnits(text);
  const members = membersAt(index, review, unitOf);
  const kindOf = new Map(review.cast.map((entity) => [entity.id, entity.kind]));
  const read = (passage: string) => unitOf.get(passage)! <= index;
  const unit = text.passages.filter((passage) => unitOf.get(passage.id) === index);
  const endings = nonFictionLexicon(language).nameEndings;
  const rows = profilesRows(index, text, merge, review, state, ALL_KINDS);
  let lists: Set<number> | null = null;
  const listed = (entity: number) => {
    lists ??= listedOnly(
      rows.map((row) => ({ entity: row.entity, names: [row.name, ...row.aliases] })),
      unit,
      text.noteRanges,
      endings,
    );
    return lists.has(entity);
  };
  return rows.flatMap((row): NonFictionProfilesRow[] => {
    const kind = kindOf.get(row.entity) ?? entityKind(merge.entities[row.entity]);
    const subkind = promptSubkind(merge, row.entity, kind);
    const ids = members.get(row.entity) ?? [row.entity];
    const mentions = unitMentions([row.name, ...row.aliases], unit, text.noteRanges, endings, Infinity);
    const about =
      row.current !== null ||
      row.joined.length > 0 ||
      new Set(ids.flatMap((id) => merge.entities[id].passages.filter(read))).size >= PROFILE_MIN_PASSAGES ||
      ids.some((id) => (merge.definitions?.[id] ?? []).some((span) => read(span.passage))) ||
      mentions >= PROFILE_MIN_MENTIONS ||
      (isIdeaLike(kind, subkind) && !listed(row.entity));
    return about ? [{ ...row, subkind, mentions }] : [];
  });
}

function rowLine(row: ProfilesRow): string {
  const subkind = (row as Partial<NonFictionProfilesRow>).subkind ?? 'term';
  const also = row.aliases.length > 0 ? ` | also: ${row.aliases.join(', ')}` : '';
  const joined = row.joined.map((item) => ` | kept apart until now as ${item.name}: ${item.profile}`).join('');
  return `- ${row.name} | ${subkind}${also} | current: ${row.current ?? 'none'}${joined}`;
}

export function nonFictionProfilesRequest(
  chapter: string,
  rows: readonly ProfilesRow[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  return {
    system: writingIn(NON_FICTION_PROFILES_SYSTEM, lexicon, 'every profile'),
    user: `<chapter>\n${chapter}\n</chapter>\n\nEntries:\n${rows.map(rowLine).join('\n')}`,
    schema: PROFILES_SCHEMA,
    maxOutputTokens: PROFILES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** The one further request of a unit: the first one again, for the entries it is much about that got no new profile. */
export function nonFictionProfilesAgainRequest(
  chapter: string,
  rows: readonly ProfilesRow[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  const request = nonFictionProfilesRequest(chapter, rows, lexicon);
  return { ...request, user: `${request.user}\n\n${NON_FICTION_PROFILES_AGAIN}` };
}

export function nonFictionProfilesRewriteSystem(lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): string {
  return writingIn(NON_FICTION_PROFILES_REWRITE_SYSTEM, lexicon, 'every profile');
}

/** The one rewrite of the profiles that failed a check. It needs no chapter: it only cuts or renames. */
export function nonFictionProfilesRewriteRequest(
  failed: readonly { row: ProfilesRow; profile: string; detail: string }[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  const user = failed.map((item) => `- ${item.row.name}: "${item.profile}" (${item.detail})`).join('\n');
  return {
    system: nonFictionProfilesRewriteSystem(lexicon),
    user,
    schema: PROFILES_SCHEMA,
    maxOutputTokens: PROFILES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** Why a profile fails the checks, with what to tell the model, or null when it passes. */
export function nonFictionProfileProblem(profile: string, names: LineNames): { reason: StoryProfileDropReason; detail: string } | null {
  const named = namedLater(profile, names);
  if (named.length > 0) return { reason: 'names-later-entity', detail: `names ${named.join(', ')}, which has not been introduced yet` };
  const words = splitWords(profile).length;
  if (words > PROFILE_MAX_WORDS) return { reason: 'too-long', detail: `is ${words} words, longer than ${PROFILE_WORDS} words` };
  return null;
}

export const NON_FICTION_PROFILES_WORDING: ProfilesWording = {
  request: nonFictionProfilesRequest,
  rewriteRequest: nonFictionProfilesRewriteRequest,
  problem: nonFictionProfileProblem,
};

/**
 * The rows a unit is much about that its requests left without a new profile, the most named first
 * and no more than one request takes. One dropped by a check had its rewrite and is not among them.
 */
export function profilesToAskAgain(
  rows: readonly (ProfilesRow & Partial<NonFictionProfilesRow>)[],
  result: Pick<StoryProfilesResult, 'profiles' | 'dropped'>,
): ProfilesRow[] {
  const written = new Map(result.profiles.map((profile) => [profile.entity, profile.text]));
  const dropped = new Set(result.dropped.map((profile) => profile.entity));
  return rows
    .filter((row) => (row.mentions ?? 0) >= PROFILE_MUCH_MENTIONS && !dropped.has(row.entity))
    .filter((row) => !written.has(row.entity) || row.joined.some((item) => item.profile === written.get(row.entity)))
    .sort((a, b) => (b.mentions ?? 0) - (a.mentions ?? 0))
    .slice(0, NON_FICTION_PROFILES_BATCH);
}

/** Asks once more for `rows` and adds what passes to the result. A profile that fails a check gets no rewrite. */
async function askAgain(
  ctx: Pick<AiStepContext, 'complete'>,
  chapter: string,
  rows: readonly ProfilesRow[],
  all: readonly ProfilesRow[],
  names: LineNames,
  result: StoryProfilesResult,
): Promise<void> {
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const parsed = parseJsonReply(await rewriteReply(ctx, nonFictionProfilesAgainRequest(chapter, rows, lexicon)));
  const answer = parsed && readProfilesAnswer(parsed, lexicon);
  if (!answer) return;
  const owners = new Map<string, number>();
  for (const row of all) owners.set(lineKey(row.name, lexicon), (owners.get(lineKey(row.name, lexicon)) ?? 0) + 1);
  for (const row of rows) {
    const key = lineKey(row.name, lexicon);
    const text = lexicon.canonicalNameMatches && owners.get(key)! > 1 ? undefined : answer.get(key)?.trim();
    if (!text || text === row.current || isPlaceholder(text, lexicon)) continue;
    const problem = nonFictionProfileProblem(text, names);
    if (problem) {
      result.dropped.push({ entity: row.entity, name: row.name, text, reason: problem.reason });
      continue;
    }
    result.profiles = [...result.profiles.filter((profile) => profile.entity !== row.entity), { entity: row.entity, name: row.name, text }];
  }
}

/**
 * One unit's profiles, written by the story step's machinery under the non-fiction wording, in
 * batches so that the reply for a chapter dense with entries is never cut short. The entries the
 * unit is much about that got no new profile are asked for once more, in one request for the unit;
 * one that comes back unchanged again stays as it is.
 */
export async function writeNonFictionProfiles(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  chapter: string,
  rows: readonly (ProfilesRow & Partial<NonFictionProfilesRow>)[],
  later: LineNames,
  language: string | null = null,
): Promise<StoryProfilesResult> {
  const names = withMissingForms(later, language);
  const result: StoryProfilesResult = { through, profiles: [], dropped: [], rewritten: 0 };
  for (let at = 0; at < rows.length; at += NON_FICTION_PROFILES_BATCH) {
    const batch = await writeProfiles(ctx, through, chapter, rows.slice(at, at + NON_FICTION_PROFILES_BATCH), names, NON_FICTION_PROFILES_WORDING);
    result.profiles.push(...batch.profiles);
    result.dropped.push(...batch.dropped);
    result.rewritten += batch.rewritten;
  }
  const again = profilesToAskAgain(rows, result);
  if (again.length > 0) await askAgain(ctx, chapter, again, rows, names, result);
  return result;
}

/** One closing sentence names at most this many entries. */
const LINK_SENTENCE_NAMES = 3;

/**
 * The profiles with the checked links of each entry stated in closing sentences ("Contrasted with
 * X."), for a client that shows no links. A profile written at the end of a unit states only links
 * whose quote lies in that unit or an earlier one and whose sentence names both ends, by the names
 * the quote's passage uses, and never one that names something met later. An entry whose links grow
 * in a unit that leaves its profile alone gets the profile again there with the new sentence. The
 * results are returned as given when there are no links, or no wording for the book's language.
 */
export function profilesWithLinks(
  profiles: readonly StoryProfilesResult[],
  ties: Iterable<{ links?: readonly NonFictionLink[] }> | undefined,
  text: Pick<TextStepResult, 'chapters' | 'passages'>,
  merge: StoryMergeResult,
  review: StoryReviewResult,
  language: string | null = null,
): StoryProfilesResult[] {
  const wording = nonFictionLexicon(language).linkPhrases;
  const order = passageOrder(text);
  const { units, unitOf } = linesUnits(text);
  const links = [...(ties ?? [])]
    .flatMap((result) => result.links ?? [])
    .filter((link) => link.evidence === 'quote' && unitOf.has(link.quote.passage))
    .sort((x, y) => order.get(x.quote.passage)! - order.get(y.quote.passage)! || x.quote.offset - y.quote.offset);
  if (links.length === 0 || Object.keys(wording).length === 0) return [...profiles];

  const unitIndex = (through: StoryLinesThrough) =>
    units.findIndex((unit) => unit.through.chapter === through.chapter && unit.through.part === through.part);
  const sorted = [...profiles].sort((x, y) => unitIndex(x.through) - unitIndex(y.through));
  const lexicon = storyLexicon(language);
  const base = new Map<number, { name: string; text: string }>();
  const shown = new Map<number, string>();
  const withClosing = (text: string, sentences: readonly string[]) => {
    let whole = text;
    for (const sentence of sentences) {
      if (splitWords(`${whole} ${sentence}`).length > PROFILE_MAX_WORDS) break;
      whole = `${whole} ${sentence}`;
    }
    return whole;
  };
  return sorted.map((result) => {
    const index = unitIndex(result.through);
    if (index < 0) return result;
    const headOf = new Map<number, number>();
    for (const [head, members] of membersAt(index, review, unitOf)) for (const member of members) headOf.set(member, head);
    const later = nonFictionLaterNames(index, text, merge, lexicon, language);
    const closing = (entity: number): string[] => {
      const groups = new Map<string, string[]>();
      for (const link of links) {
        const phrase = wording[link.type];
        if (unitOf.get(link.quote.passage)! > index || !phrase) continue;
        const a = headOf.get(link.aEntity);
        const b = headOf.get(link.bEntity);
        if (a === undefined || b === undefined || a === b || (a !== entity && b !== entity)) continue;
        const template = a === entity ? phrase.a : phrase.b;
        const other = a === entity ? link.b : link.a;
        const names = groups.get(template) ?? [];
        if (!names.includes(other) && names.length < LINK_SENTENCE_NAMES) names.push(other);
        groups.set(template, names);
      }
      return [...groups]
        .map(([template, names]) => template.replace('{name}', () => names.join(', ')))
        .filter((sentence) => namedLater(sentence, later).length === 0);
    };
    const changes = result.profiles.map((profile) => {
      base.set(profile.entity, { name: profile.name, text: profile.text });
      const sentences = closing(profile.entity);
      shown.set(profile.entity, sentences.join(' '));
      return { ...profile, text: withClosing(profile.text, sentences) };
    });
    const written = new Set(result.profiles.map((profile) => profile.entity));
    for (const [entity, profile] of base) {
      if (written.has(entity) || headOf.get(entity) !== entity) continue;
      const sentences = closing(entity);
      if (sentences.join(' ') === (shown.get(entity) ?? '')) continue;
      shown.set(entity, sentences.join(' '));
      changes.push({ entity, name: profile.name, text: withClosing(profile.text, sentences) });
    }
    return { ...result, profiles: changes };
  });
}

/**
 * The lines with one more for each entry that gets a profile in a unit and has no line by the end
 * of it: the first sentence of that profile, cut to a line's length at a clause boundary. A profile
 * has passed the check for names met later, and the line is checked again. An entry that has a line
 * under a name since joined to it needs none, and one whose sentence cannot be cut to a line stays
 * without one. The results are returned in reading order.
 */
export function linesForProfiles(
  lines: readonly NonFictionLinesResult[],
  profiles: readonly StoryProfilesResult[],
  text: Pick<TextStepResult, 'chapters' | 'passages'>,
  merge: StoryMergeResult,
  review: StoryReviewResult,
  language: string | null = null,
): NonFictionLinesResult[] {
  const { units, unitOf } = linesUnits(text);
  const lexicon = storyLexicon(language);
  const at = (through: StoryLinesThrough) =>
    units.findIndex((unit) => unit.through.chapter === through.chapter && unit.through.part === through.part);
  const linesAt = new Map(lines.map((result) => [at(result.through), result]));
  const profilesAt = new Map(profiles.map((result) => [at(result.through), result]));
  const have = new Set<number>();
  const out: NonFictionLinesResult[] = [];
  for (const unit of units) {
    const written = linesAt.get(unit.index);
    for (const line of written?.lines ?? []) have.add(line.entity);
    const added: NonFictionLinesResult['lines'] = [];
    const todo = (profilesAt.get(unit.index)?.profiles ?? []).filter((profile) => !have.has(profile.entity));
    const members = todo.length > 0 ? membersAt(unit.index, review, unitOf) : null;
    for (const profile of todo) {
      if (have.has(profile.entity) || members?.get(profile.entity)?.some((member) => have.has(member))) continue;
      const later = nonFictionLaterNames(unit.index, text, merge, lexicon, language);
      const sentence = summarySentences(profile.text, lexicon)[0] ?? '';
      const line = splitWords(sentence).length > NON_FICTION_LINE_MAX_WORDS ? trimNonFictionLine(sentence, later) : sentence;
      if (!line || nonFictionLineProblem(line, later, { row: { name: profile.name } })) continue;
      have.add(profile.entity);
      added.push({ entity: profile.entity, name: profile.name, text: line });
    }
    if (written) out.push(added.length > 0 ? { ...written, lines: [...written.lines, ...added] } : written);
    else if (added.length > 0) out.push({ through: unit.through, lines: added, dropped: [], rewritten: 0 });
  }
  return out;
}

function earlierResults(ctx: Pick<AiStepContext, 'results'>, units: readonly LinesUnit[], index: number): StoryProfilesResult[] {
  const done = ctx.results('profiles');
  return units.slice(0, index).flatMap((unit) => (done.has(unit.id) ? [done.get(unit.id) as StoryProfilesResult] : []));
}

/** `profiles` for non-fiction: the profile of each entry the book says enough of, chained chapter to chapter, on the fast slot. */
export function nonFictionProfilesAiStep(): AiStep<StoryGuideSubject> {
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const text = textResult(ctx);
    const { units } = linesUnits(text);
    const unit = units.find((item) => item.id === id);
    if (!unit) throw new Error(`No profiles unit ${id}`);
    const merge = mergeResult(ctx);
    const state = profilesState(earlierResults(ctx, units, unit.index));
    const rows = nonFictionProfilesRows(unit.index, text, merge, reviewResult(ctx), state, ctx.subject.text.language);
    return { unit, text, merge, rows, chapter: rows.length > 0 ? unitText(unit.index, text) : '' };
  };
  return {
    id: 'profiles',
    version: 4,
    slot: 'fast',
    dependsOn: ['text', 'merge', 'review'],
    sequential: true,
    units: (ctx) => linesUnits(textResult(ctx)).units.map((unit) => ({ id: unit.id })),
    fingerprint: (ctx, unit) => {
      const { rows, chapter } = prepare(ctx, unit.id);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const request = nonFictionProfilesRequest(chapter, rows, lexicon);
      return hashOf(
        'nonfiction-profiles',
        unit.id,
        request.system,
        request.user,
        nonFictionProfilesRewriteSystem(lexicon),
        request.schema,
        NON_FICTION_PROFILES_AGAIN,
      );
    },
    async run(ctx, unit) {
      const { unit: profilesUnit, text, merge, rows, chapter } = prepare(ctx, unit.id);
      const language = ctx.subject.text.language;
      const later = nonFictionLaterNames(profilesUnit.index, text, merge, storyLexicon(language), language);
      return writeNonFictionProfiles(ctx, profilesUnit.through, chapter, rows, later, language);
    },
  };
}
