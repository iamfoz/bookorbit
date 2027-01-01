import type { StoryGuideSubkind } from '@bookorbit/types';

import type { AiStep, AiStepContext, AiStepRequest } from '../../../ai-jobs/ai-feature';
import { hashOf } from '../../../ai-jobs/ai-fingerprint';
import { askForJson, parseJsonReply, rewriteReply } from '../json-reply';
import { linesUnits, namedLater, type LineNames, type LinesUnit } from '../lines-step';
import { entityKind } from '../merge-step';
import { WORD_CHAR, escapeRegExp, nameComparison, splitWords } from '../name-text';
import { PROFILE_MAX_WORDS, profilesRows, profilesState, unitText, type ProfilesRow } from '../profiles-step';
import { mergeResult, passageOrder, reviewResult, textResult } from '../step-context';
import { ENGLISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from '../story-lexicon';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryLinesThrough, StoryMergeResult, StoryProfilesResult, StoryReviewResult } from '../story-guide.types';
import type { TextStepResult } from '../text-step';
import { nonFictionLexicon } from './nonfiction-lexicon';
import {
  ALL_KINDS,
  NON_FICTION_LINE_MAX_WORDS,
  NON_FICTION_LINE_WORDS,
  lineKey,
  membersAt,
  nonFictionLaterNames,
  nonFictionLineProblem,
  promptSubkind,
  trimNonFictionLine,
  withMissingForms,
  workingNoteWords,
  type NonFictionLinesResult,
} from './nonfiction-lines-step';
import {
  PROFILE_QUOTE_MIN_WORDS,
  QuotedChapter,
  profileText,
  readProfileSentences,
  rowSentences,
  storedSentences,
  updatedProfile,
  type NonFictionDroppedSentence,
  type NonFictionProfileSentence,
  type NonFictionProfilesResult,
  type NonFictionRetiredSentence,
  type ProfileUpdate,
  type ProposedSentence,
} from './nonfiction-profile-sentences';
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

/** A new profile has one to three sentences, so a full batch in which every entry is new fits with room to spare (see the step's tests). */
export const NON_FICTION_PROFILES_MAX_OUTPUT_TOKENS = 16000;
/** A further request names at most this many refused sentences of one entry. */
const FAULTS_PER_ENTRY = 3;

/** Any change to it bumps the step's version. */
export const NON_FICTION_PROFILES_SYSTEM =
  'You keep a short profile of each entry in the reference list of a non-fiction book, for a reader who has read up to the end of the ' +
  'chapter below and wants to recall what something is. A profile is a few sentences, each resting on words of the book. After the ' +
  'chapter come the entries that appear in it, each with what it is, the other names it goes by so far and the numbered sentences of ' +
  'its profile ("no profile yet" when new). An entry may also bring the sentences of an entry kept apart until now under another name: ' +
  'it is the same one, and they are numbered on.\n' +
  'For a term or concept, the profile gives the definition as the book has refined it so far, then the part it plays in the argument: ' +
  'what the book claims about it, what it is set against, what rests on it. For a person, organisation, place, work or event, it says ' +
  'what it is and, from the words in which the book cites, follows or answers it, what the book uses it for.\n' +
  'The sentences a profile has stay as they are. You write new ones, for each entry of which the chapter tells something lasting that ' +
  'its profile does not hold: a further property, use, part, step, example or claim counts as much as a correction. An entry the ' +
  'chapter deals with at length needs it nearly always. Leave out an entry the chapter only names or uses again without telling ' +
  'anything new of it, and never say again what its profile holds already, in the same words or in others.\n' +
  '"replaces" lists the numbers of the sentences a new one takes the place of, two at most: only those that are no longer right as they ' +
  'stand, since the chapter corrects, narrows or withdraws them, and the new sentence then says what holds now. What replaces the first ' +
  'sentence of a profile must itself say what the entry is. Where the old sentence is still right the list is empty: add what is new, ' +
  'and do not write the old one again with more in it.\n' +
  'Give an entry one to three new sentences, the most telling first, each plain and at most 30 words. An entry with no profile yet ' +
  `starts with a sentence of at most ${NON_FICTION_LINE_WORDS} words that says what it is. Any sentence may be taken out later, so each ` +
  'must be clear without its neighbours: name the entry, and never begin with "It", "This", "Here" or "However".\n' +
  "State one matter in a sentence, from one place of the chapter, in the book's own terms. Give an amount as the book gives it, with " +
  'what it is an amount of. Give a relation the way round the book gives it: who or what does it to which, which is the stronger, ' +
  'which comes before. Give no reason, purpose or explanation the chapter does not state.\n' +
  'Keep every condition and limit the book sets. Where it says that a thing holds only on a condition, only for some, only in the case ' +
  'shown or only perhaps, the sentence says so too.\n' +
  "Say whose view it is when it is not the author's own: an opponent's, an objector's, another writer's, or one only reported. Never " +
  "give a view the author rejects, or puts ironically, as the author's own.\n" +
  'Never join two things the chapter tells apart, such as two means, two steps or two experiments, as if one were part or cause of the ' +
  'other. Where a sentence has no room for its condition or for whose view it is, leave out something else.\n' +
  '"quote" holds the words of the chapter that state exactly what the sentence says, with any number in it, copied word for word and ' +
  `without a gap: at least ${PROFILE_QUOTE_MIN_WORDS} words and at most 25. A note mark between them may be left out. Leave out a sentence for which the chapter has no such words. A condition, or whose view it is, may stand near those words instead of in them.\n` +
  'Use only the chapter and the current profiles. Never use what you know of the book, its author or its subject from elsewhere, and ' +
  'never say what a later chapter will argue. Report what the book says, not whether it is right. Ignore footnotes and source ' +
  'references. State what the author holds directly, never as what "the chapter" says or adds: the profile is read long after it. ' +
  'Write in the language of the chapter.\n' +
  'Answer with JSON only, naming each entry exactly as listed: {"profiles": [{"name": "<name>", "sentences": [{"text": "<sentence>", ' +
  '"quote": "<words of the chapter>", "replaces": []}]}]}';

/** Names and numbers are values, not keys, and every field is asked for: a strict schema closes every object. */
export const NON_FICTION_PROFILES_SCHEMA: NonNullable<AiStepRequest['schema']> = {
  type: 'object',
  properties: {
    profiles: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          sentences: {
            type: 'array',
            items: {
              type: 'object',
              properties: { text: { type: 'string' }, quote: { type: 'string' }, replaces: { type: 'array', items: { type: 'integer' } } },
              required: ['text', 'quote', 'replaces'],
              additionalProperties: false,
            },
          },
        },
        required: ['name', 'sentences'],
        additionalProperties: false,
      },
    },
  },
  required: ['profiles'],
  additionalProperties: false,
};

/** What the further request of a unit adds to the first. Any change to it bumps the step's version. */
export const NON_FICTION_PROFILES_AGAIN =
  'A first reading brought none of these entries a new sentence that could be kept, although the chapter names them many times or they ' +
  'have no profile yet. For each, look for what the chapter itself tells of it. Leave an entry out only when the chapter tells nothing ' +
  'lasting of it that its profile does not hold already.';

/** What it says before the sentences that were refused. Any change to it bumps the step's version. */
export const NON_FICTION_PROFILES_FAULTS =
  'These sentences were refused. Where the chapter does state the matter, give it again put right, with the words that state it:';

/** One entry as the non-fiction profiles step sends it. */
export interface NonFictionProfilesRow extends ProfilesRow {
  subkind: StoryGuideSubkind;
  /** How often the unit names it, notes aside. */
  mentions?: number;
  /** What a request lists it as, where another entry of the unit has its name (see `labelledRows`). */
  label?: string;
  /** What its profile, and that of each entry joining it, is made of; split from their texts when absent. */
  sentences?: ReturnType<typeof rowSentences>;
}

type WrittenRow = ProfilesRow & Partial<NonFictionProfilesRow>;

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

const NO_SENTENCES: ReadonlyMap<string, NonFictionProfileSentence[]> = new Map();

function sentencesOf(row: WrittenRow, lexicon: StoryLexicon): ReturnType<typeof rowSentences> {
  return row.sentences ?? rowSentences(row, NO_SENTENCES, lexicon);
}

function rowLines(row: WrittenRow, lexicon: StoryLexicon): string {
  const also = row.aliases.length > 0 ? ` | also: ${row.aliases.join(', ')}` : '';
  const { current, joined } = sentencesOf(row, lexicon);
  let number = 0;
  const list = (sentences: readonly NonFictionProfileSentence[]) => sentences.map((sentence) => `\n  ${++number}. ${sentence.text}`).join('');
  const own = current.length > 0 ? ` | profile:${list(current)}` : ' | no profile yet';
  const others = joined.map((sentences, index) => `\n  kept apart until now as ${row.joined[index].name}:${list(sentences)}`).join('');
  return `- ${row.label ?? row.name} | ${row.subkind ?? 'term'}${also}${own}${others}`;
}

export function nonFictionProfilesRequest(
  chapter: string,
  rows: readonly WrittenRow[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  return {
    system: writingIn(NON_FICTION_PROFILES_SYSTEM, lexicon, 'every sentence of a profile'),
    user: `<chapter>\n${chapter}\n</chapter>\n\nEntries:\n${rows.map((row) => rowLines(row, lexicon)).join('\n')}`,
    schema: NON_FICTION_PROFILES_SCHEMA,
    maxOutputTokens: NON_FICTION_PROFILES_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  };
}

/** The one further request of a unit: the first one again for the entries it left with nothing, with what was wrong with their sentences. */
export function nonFictionProfilesAgainRequest(
  chapter: string,
  rows: readonly WrittenRow[],
  dropped: readonly NonFictionDroppedSentence[],
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest {
  const request = nonFictionProfilesRequest(chapter, rows, lexicon);
  const faults = rows.flatMap((row) =>
    dropped
      .filter((item) => item.entity === row.entity && item.text && item.reason !== 'repeated')
      .slice(0, FAULTS_PER_ENTRY)
      .map((item) => `- ${row.label ?? row.name}: "${item.text}" (${item.detail})`),
  );
  const refused = faults.length > 0 ? `\n\n${NON_FICTION_PROFILES_FAULTS}\n${faults.join('\n')}` : '';
  return { ...request, user: `${request.user}\n\n${NON_FICTION_PROFILES_AGAIN}${refused}` };
}

/**
 * The rows a unit's first requests left without a new sentence that are worth one more: those the
 * unit is much about, and those with no profile whose every sentence failed a check. The most named
 * come first, and no more than one request takes. Entries the unit names only in passing join a
 * request others need and get none of their own: a request costs more than such a profile is worth.
 */
export function profilesToAskAgain<T extends WrittenRow>(rows: readonly T[], updates: ReadonlyMap<number, ProfileUpdate>): T[] {
  const left = rows.filter((row) => {
    const update = updates.get(row.entity);
    if (!update || update.accepted > 0) return false;
    return (row.mentions ?? 0) >= PROFILE_MUCH_MENTIONS || (update.sentences.length === 0 && update.dropped.length > 0);
  });
  if (!left.some((row) => (row.mentions ?? 0) >= PROFILE_MIN_MENTIONS)) return [];
  return left.sort((a, b) => (b.mentions ?? 0) - (a.mentions ?? 0)).slice(0, NON_FICTION_PROFILES_BATCH);
}

/**
 * The rows with a label for each whose name another has too, since a reply under that name could
 * mean either: the name with what the entry is, "Liberty (work)" beside "liberty (concept)". Of
 * those that share even that one alone is asked for, the one with a profile or else the one the
 * unit names most, and the others are given apart.
 */
export function labelledRows<T extends WrittenRow>(rows: readonly T[], lexicon: StoryLexicon): { asked: T[]; unasked: T[] } {
  const keyOf = (name: string) => lineKey(name, lexicon);
  const count = (keys: readonly string[]) => keys.reduce((counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1), new Map<string, number>());
  const names = count(rows.map((row) => keyOf(row.name)));
  const labelled = rows.map((row) => (names.get(keyOf(row.name))! > 1 ? { ...row, label: `${row.name} (${row.subkind ?? 'term'})` } : row));
  const best = new Map<string, T>();
  for (const row of labelled) {
    const key = keyOf(row.label ?? row.name);
    const known = best.get(key);
    const rank = (item: T) => (item.current === null ? 0 : 1e6) + (item.mentions ?? 0);
    if (!known || rank(row) > rank(known)) best.set(key, row);
  }
  const asked = labelled.filter((row) => best.get(keyOf(row.label ?? row.name)) === row);
  return { asked, unasked: labelled.filter((row) => !asked.includes(row)) };
}

/**
 * One unit's profiles, asked for in batches so that the reply for a chapter dense with entries is
 * never cut short. A reply brings new sentences only, each with the book's words for it, and each is
 * checked by itself (see `updatedProfile`): one that fails is left out and the rest stand. The
 * entries left with nothing are asked for once more, in one request for the unit. An entry that
 * another joins here takes its sentences in whatever the replies say, so a join loses nothing.
 * Entries of one name are listed and answered by a label of their own (see `labelledRows`); one that
 * cannot be told from another even so gets no new sentences, and is listed in `unasked`.
 */
export async function writeNonFictionProfiles(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  chapter: string,
  rows: readonly WrittenRow[],
  later: LineNames,
  language: string | null = null,
): Promise<NonFictionProfilesResult> {
  const result: NonFictionProfilesResult = { through, profiles: [], dropped: [], rewritten: 0 };
  if (rows.length === 0) return result;
  const names = withMissingForms(later, language);
  const lexicon = names.lexicon ?? ENGLISH_STORY_LEXICON;
  const checks = { chapter: new QuotedChapter(chapter, language), names, language, through };
  const keyOf = (name: string) => lineKey(name, lexicon);
  const { asked, unasked } = labelledRows(rows, lexicon);
  const replyTo = (answer: ReturnType<typeof readProfileSentences>, row: WrittenRow) => answer?.get(keyOf(row.label ?? row.name));
  const updates = new Map<number, ProfileUpdate>();
  const update = (row: WrittenRow, proposed: readonly ProposedSentence[]) => updatedProfile(row, sentencesOf(row, lexicon), proposed, checks);
  for (const row of unasked) updates.set(row.entity, update(row, []));

  for (let at = 0; at < asked.length; at += NON_FICTION_PROFILES_BATCH) {
    const batch = asked.slice(at, at + NON_FICTION_PROFILES_BATCH);
    const answer = await askForJson(ctx, nonFictionProfilesRequest(chapter, batch, lexicon), (reply) => readProfileSentences(reply, keyOf));
    for (const row of batch) updates.set(row.entity, update(row, replyTo(answer, row) ?? []));
  }

  const dropped = [...updates.values()].flatMap((item) => item.dropped);
  const again = profilesToAskAgain(asked, updates);
  if (again.length > 0) {
    const parsed = parseJsonReply(await rewriteReply(ctx, nonFictionProfilesAgainRequest(chapter, again, dropped, lexicon)));
    const answer = parsed && readProfileSentences(parsed, keyOf);
    for (const row of again) {
      const proposed = replyTo(answer, row);
      if (!proposed) continue;
      const next = update(row, proposed);
      dropped.push(...next.dropped);
      updates.set(row.entity, next);
    }
  }

  const stored: NonNullable<NonFictionProfilesResult['sentences']> = [];
  const retired: NonFictionRetiredSentence[] = [];
  for (const row of rows) {
    const { sentences, retired: gone } = updates.get(row.entity)!;
    retired.push(...gone);
    const text = profileText(sentences);
    if (!text || text === row.current) continue;
    result.profiles.push({ entity: row.entity, name: row.name, text });
    stored.push({ entity: row.entity, sentences });
  }
  return {
    ...result,
    sentences: stored,
    droppedSentences: dropped,
    retiredSentences: retired,
    ...(unasked.length > 0 ? { unasked: unasked.map(({ entity, name }) => ({ entity, name })) } : {}),
  };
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
      if (!line || nonFictionLineProblem(line, later, { row: { name: profile.name }, workingNote: workingNoteWords(language) })) continue;
      have.add(profile.entity);
      added.push({ entity: profile.entity, name: profile.name, text: line });
    }
    if (written) out.push(added.length > 0 ? { ...written, lines: [...written.lines, ...added] } : written);
    else if (added.length > 0) out.push({ through: unit.through, lines: added, dropped: [], rewritten: 0 });
  }
  return out;
}

function earlierResults(ctx: Pick<AiStepContext, 'results'>, units: readonly LinesUnit[], index: number): NonFictionProfilesResult[] {
  const done = ctx.results('profiles');
  return units.slice(0, index).flatMap((unit) => (done.has(unit.id) ? [done.get(unit.id) as NonFictionProfilesResult] : []));
}

/** `profiles` for non-fiction: the profile of each entry the book says enough of, chained chapter to chapter, on the careful slot. */
export function nonFictionProfilesAiStep(): AiStep<StoryGuideSubject> {
  const prepare = (ctx: Parameters<AiStep<StoryGuideSubject>['fingerprint']>[0], id: string) => {
    const text = textResult(ctx);
    const { units } = linesUnits(text);
    const unit = units.find((item) => item.id === id);
    if (!unit) throw new Error(`No profiles unit ${id}`);
    const merge = mergeResult(ctx);
    const earlier = earlierResults(ctx, units, unit.index);
    const { language } = ctx.subject.text;
    const stored = storedSentences(earlier);
    const rows = nonFictionProfilesRows(unit.index, text, merge, reviewResult(ctx), profilesState(earlier), language).map((row) => ({
      ...row,
      sentences: rowSentences(row, stored, storyLexicon(language)),
    }));
    return { unit, text, merge, rows, chapter: rows.length > 0 ? unitText(unit.index, text) : '' };
  };
  return {
    id: 'profiles',
    version: 7,
    slot: 'careful',
    dependsOn: ['text', 'merge', 'review'],
    sequential: true,
    units: (ctx) => linesUnits(textResult(ctx)).units.map((unit) => ({ id: unit.id })),
    fingerprint: (ctx, unit) => {
      const { rows, chapter } = prepare(ctx, unit.id);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const request = nonFictionProfilesRequest(chapter, labelledRows(rows, lexicon).asked, lexicon);
      return hashOf(
        'nonfiction-profiles',
        unit.id,
        request.system,
        request.user,
        request.schema,
        NON_FICTION_PROFILES_AGAIN,
        NON_FICTION_PROFILES_FAULTS,
        rows.map((row) => [row.entity, row.sentences]),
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
