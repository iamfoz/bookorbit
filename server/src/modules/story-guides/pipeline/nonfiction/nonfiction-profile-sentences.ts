import { escapeRegExp, nameKey, splitWords, straight } from '../name-text';
import { isPlaceholder, namedLater, type LineNames } from '../lines-step';
import { PROFILE_MAX_WORDS, type ProfilesRow } from '../profiles-step';
import { ENGLISH_STORY_LEXICON, type StoryLexicon } from '../story-lexicon';
import type { StoryLinesThrough, StoryProfilesResult } from '../story-guide.types';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { nonFictionLexicon } from './nonfiction-lexicon';
import { numbersNotIn } from './nonfiction-numbers';
import { pronounSentences } from './nonfiction-pronouns';
import { summarySentences } from './nonfiction-summaries-step';

/** A shorter quote is found in any stretch and shows nothing. */
export const PROFILE_QUOTE_MIN_WORDS = 4;
/** The prompt asks for at most twenty-five words; a quote past this no longer shows which of them state the sentence. */
export const PROFILE_QUOTE_MAX_WORDS = 50;
/** The prompt asks for at most thirty words; a sentence past this holds more than one quote can state. */
export const PROFILE_SENTENCE_MAX_WORDS = 60;
/** One new sentence takes the place of at most this many: its one quote cannot withdraw a whole profile. */
export const PROFILE_MAX_REPLACED = 2;

/** One sentence of a profile. */
export interface NonFictionProfileSentence {
  text: string;
  /** The book's words it was written from, as they stand in the book; empty when it was taken from a profile without them. */
  quote: string;
  /** The unit it was written in; absent when it was taken from a profile without its sentences. */
  through?: StoryLinesThrough;
}

export type NonFictionSentenceDropReason =
  | 'no-text'
  | 'placeholder'
  | 'too-long'
  | 'quote-length'
  | 'quote-not-found'
  | 'number-not-in-quote'
  | 'names-later-entity'
  | 'repeated'
  | 'leans-back'
  | 'no-room';

/** A new sentence that failed a check, which leaves the profile as it was. */
export interface NonFictionDroppedSentence {
  entity: number;
  name: string;
  text: string;
  quote: string;
  reason: NonFictionSentenceDropReason;
  /** The same in words, as a further request states it. */
  detail: string;
}

/** A sentence a profile held until this unit, and why it holds it no longer. */
export interface NonFictionRetiredSentence {
  entity: number;
  name: string;
  text: string;
  reason: 'replaced' | 'no-room' | 'repeated';
}

/** `profiles` for non-fiction: the story result, with what each profile is made of beside it. */
export interface NonFictionProfilesResult extends StoryProfilesResult {
  /** The sentences of each profile of `profiles`, in order. */
  sentences?: { entity: number; sentences: NonFictionProfileSentence[] }[];
  droppedSentences?: NonFictionDroppedSentence[];
  retiredSentences?: NonFictionRetiredSentence[];
  /** Entries no sentences were asked for, as another of the unit has both their name and their subkind. */
  unasked?: { entity: number; name: string }[];
}

/** A new sentence as a reply gives it. */
export interface ProposedSentence {
  text: string;
  quote: string;
  replaces: number[];
}

/** Scripts written without spaces between words, where words cannot be counted or matched one by one. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
/** About how many characters of such a script make a word. */
const UNSPACED_WORD_CHARS = 2;
const FULL_WIDTH_END = /[\u3002\uFF01\uFF1F]["'\u201D\u2019\u300D\u300F)\]]*$/u;
const ENDED = /[.!?\u2026\u3002\uFF01\uFF1F\u0964\u061F]["'\u201D\u2019\u00BB\u300D\u300F)\]]*$/u;
const WORD_BEFORE = /[\p{L}\p{M}\p{N}]$/u;
const WORD_AFTER = /^[\p{L}\p{M}\p{N}]/u;
/** A letter or digit with the accents written after it. */
const LETTER = /[\p{L}\p{N}]\p{M}*/gu;
/** A note mark in brackets or raised, but not a raised digit that is the power of a number, and the underscores of a plain text's italics. */
const NOTE_MARK = /\[(?:\d{1,3}|[*\u2020\u2021])\]|(?<![\p{N}])[\u00B9\u00B2\u00B3\u2070\u2074-\u2079]+|_/gu;
/** A note mark a reply copied into a sentence of its own. */
const COPIED_MARK = /\s?\[(?:\d{1,3}|[*\u2020\u2021])\]/gu;
/** Letters that are written as two as well. */
const TWO_LETTERS: Record<string, string> = { ß: 'ss', œ: 'oe', æ: 'ae' };
/** Marks between spaces, such as a row of dots in a table, which are no word of a quote. */
const MARKS_ALONE = /(?<!\S)[^\p{L}\p{N}\s]+(?!\S)/gu;
/** An opening that means nothing to a reader who has read no sentence before it. "Those who" and "both X and Y" lean on nothing, nor does "so-called". */
const EN_DANGLING = new RegExp(
  `^["'\u201C\u2018([]*(?:it|its|this|that|these|those(?!\\s+(?:who|whose|whom|that|which)(?!\\p{L}))|they|their|them|he|his|him|she|her|hers|such|` +
    `both(?!\\s+(?:\\S+\\s+){1,5}and\\s)|also|but|and|or|nor|so|yet|then|thus|hence|here|however|therefore|instead|otherwise|likewise|similarly|conversely|` +
    `the\\s+(?:former|latter)|one\\s+more|another(?!\\s+(?:name|term|word)\\s+for\\s)|` +
    `(?:after|against|among|before|beside|besides|by|from|in|like|of|on|through|to|under|with|without)\\s+(?:him|it|them|these|this))(?![\\p{L}\\p{N}]|[-\u2010\u2011]\\p{L})`,
  'iu',
);
const EN_NEGATION = /^(?:not|never|no)$/u;
/** With one of these left out, a sentence of the same words says something else. */
const EN_LIMIT = /^(?:not|never|no|nor|neither|none|only|except|unless|without|but|hardly|scarcely|seldom|rarely)$/u;
/** What says what a thing is: "X is a", "X means". */
const EN_SAYS_WHAT = /(?<!\p{L})(?:(?:is|are|was|were)\s+(?:not\s+)?(?:an?|any|one|the)|means?|denotes?|consists?\s+(?:in|of))(?!\p{L})/iu;
const STEM_CHARS = 5;

/** The words of a text; in a script without spaces, about as many as its characters make. */
export function profileWords(text: string): number {
  const unspaced = text.match(UNSPACED)?.length ?? 0;
  return unspaced === 0 ? splitWords(text).length : splitWords(text.replace(UNSPACED, ' ')).length + Math.ceil(unspaced / UNSPACED_WORD_CHARS);
}

/** Sentences as one text. */
export function profileText(sentences: readonly Pick<NonFictionProfileSentence, 'text'>[]): string {
  return sentences.reduce((text, sentence) => `${text}${text && !FULL_WIDTH_END.test(text) ? ' ' : ''}${sentence.text}`, '');
}

/** A new sentence on one line, without a note mark or a bracket a reply left at its end, closed by a stop. */
function cleanSentence(text: string): string {
  const clean = splitWords(text.replace(COPIED_MARK, ''))
    .join(' ')
    .replace(/[\s}\]]+$/u, '');
  if (!/[\p{L}\p{N}]/u.test(clean)) return '';
  if (ENDED.test(clean)) return clean;
  const bare = clean.replace(/[\s,;:\uFF0C\uFF1B\uFF1A\u3001]+$/u, '');
  return bare + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(bare) ? '\u3002' : '.');
}

function sentenceNumbers(value: unknown): number[] {
  const list: unknown[] = Array.isArray(value) ? (value as unknown[]) : [value];
  const numbers = list.map((item) => (typeof item === 'string' && /^\s*\d{1,4}\s*$/u.test(item) ? Number(item) : item));
  return [...new Set(numbers.filter((item): item is number => typeof item === 'number' && Number.isInteger(item)))];
}

/**
 * The new sentences of a reply by name, or null when it has no `profiles` list. An item that is not
 * in the shape asked for is passed over, and two items of one name are read as one.
 */
export function readProfileSentences(answer: Record<string, unknown>, keyOf: (name: string) => string): Map<string, ProposedSentence[]> | null {
  if (!Array.isArray(answer.profiles)) return null;
  const read = new Map<string, ProposedSentence[]>();
  for (const item of answer.profiles as unknown[]) {
    if (item === null || typeof item !== 'object') continue;
    const { name, sentences } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !Array.isArray(sentences)) continue;
    const list = read.get(keyOf(name)) ?? [];
    for (const sentence of sentences as unknown[]) {
      if (sentence === null || typeof sentence !== 'object') continue;
      const { text, quote, replaces } = sentence as Record<string, unknown>;
      if (typeof text !== 'string') continue;
      list.push({ text: cleanSentence(text), quote: typeof quote === 'string' ? quote.trim() : '', replaces: sentenceNumbers(replaces) });
    }
    read.set(keyOf(name), list);
  }
  return read;
}

/** The sentences stored with the profiles so far, by the text they make: a profile is handed on as its text. */
export function storedSentences(results: Iterable<NonFictionProfilesResult>): Map<string, NonFictionProfileSentence[]> {
  const stored = new Map<string, NonFictionProfileSentence[]>();
  for (const result of results) for (const { sentences } of result.sentences ?? []) stored.set(profileText(sentences), sentences);
  return stored;
}

/**
 * What a row's profile is made of, in the order a request numbers it: its own sentences, then those
 * of each entry that joins it here. A text stored without its sentences is split into them.
 */
export function rowSentences(
  row: Pick<ProfilesRow, 'current' | 'joined'>,
  stored: ReadonlyMap<string, NonFictionProfileSentence[]>,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): { current: NonFictionProfileSentence[]; joined: NonFictionProfileSentence[][] } {
  const made = (text: string) => stored.get(text) ?? summarySentences(text, lexicon).map((sentence) => ({ text: sentence, quote: '' }));
  return { current: row.current === null ? [] : made(row.current), joined: row.joined.map((item) => made(item.profile)) };
}

/** A text with its note marks and underscores blanked, every other character staying where it is. */
function withoutNoteMarks(text: string): string {
  return text.replace(NOTE_MARK, (mark) => ' '.repeat(mark.length));
}

/** The letters and digits of a text as quotes are compared, and where each stands. */
function foldedLetters(text: string): { text: string; from: number[]; to: number[] } {
  const folded = { text: '', from: [] as number[], to: [] as number[] };
  for (const match of text.matchAll(LETTER)) {
    const letters = match[0].normalize('NFKC').toLowerCase();
    for (const unit of TWO_LETTERS[letters] ?? letters) {
      folded.text += unit;
      for (let index = 0; index < unit.length; index++) {
        folded.from.push(match.index);
        folded.to.push(match.index + match[0].length);
      }
    }
  }
  return folded;
}

/**
 * A unit's text, made ready once for the many quotes looked up in it. Letters and digits alone are
 * compared: a reply copies the words, but not always a note mark between them, the kind of a dash,
 * or an accent or ligature as the book's file has it.
 */
export class QuotedChapter {
  /** The text without its note marks, whose numbers are none of the book's. */
  private readonly plain: string;
  private letters: ReturnType<typeof foldedLetters> | null = null;

  constructor(
    private readonly text: string,
    private readonly language: string | null = null,
  ) {
    this.plain = withoutNoteMarks(text);
  }

  /** Everywhere a quote stands, as whole words where the script parts them. */
  find(quote: string): [number, number][] {
    const letters = (this.letters ??= foldedLetters(this.plain));
    const wanted = foldedLetters(withoutNoteMarks(quote)).text;
    const whole = quote.search(UNSPACED) < 0;
    const spans: [number, number][] = [];
    for (let found = wanted ? letters.text.indexOf(wanted) : -1; found >= 0; found = letters.text.indexOf(wanted, found + 1)) {
      const [start, end] = [letters.from[found], letters.to[found + wanted.length - 1]];
      const inside = WORD_BEFORE.test(this.plain.slice(Math.max(0, start - 2), start)) || WORD_AFTER.test(this.plain.slice(end, end + 2));
      if (!whole || !inside) spans.push([start, end]);
    }
    return spans;
  }

  slice([start, end]: [number, number]): string {
    return splitWords(this.text.slice(start, end)).join(' ');
  }

  /** The sentences a quote touches, with one more on either side within its paragraph. */
  around([start, end]: [number, number]): string {
    const from = this.text.lastIndexOf('\n', start) + 1;
    const breakAt = this.text.indexOf('\n', end);
    const block = straight(this.plain.slice(from, breakAt < 0 ? this.text.length : breakAt));
    const sentences = pronounSentences(block, nonFictionLexicon(this.language));
    const touched = sentences.flatMap((sentence, index) => (sentence[0] < end - from && sentence[1] > start - from ? [index] : []));
    if (touched.length === 0) return block;
    return block.slice(sentences[Math.max(0, touched[0] - 1)][0], sentences[Math.min(sentences.length - 1, touched.at(-1)! + 1)][1]);
  }
}

const bare = (text: string) => nameKey(text.replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' '));

/** A sentence's words, with "isn't" and "cannot" as two. */
function wordsOf(text: string): string[] {
  const apart = straight(text)
    .replace(/(?<=\p{L})n't(?!\p{L})/giu, ' not')
    .replace(/(?<!\p{L})(can)not(?!\p{L})/giu, '$1 not');
  return bare(apart).split(' ');
}

/**
 * Whether a sentence has only words another has, in the same order: with the order changed, a
 * relation may be turned round. Where the words it leaves out deny or limit something, it says
 * something else; where the language has no list of those, its words must stand together.
 */
function addsNothing(text: string, other: string, english: boolean): boolean {
  const words = wordsOf(text);
  const held = wordsOf(other);
  if (!english) return ` ${held.join(' ')} `.includes(` ${words.join(' ')} `);
  let at = 0;
  let limited = false;
  for (const word of held) {
    if (word === words[at]) at++;
    else limited ||= EN_LIMIT.test(word);
  }
  return at === words.length && !limited;
}

/** Whether one of two sentences denies the other in the same words, so that both cannot stand. */
function denies(a: string, b: string): boolean {
  const [x, y] = [wordsOf(a), wordsOf(b)];
  const rest = (words: readonly string[]) => words.filter((word) => !EN_NEGATION.test(word)).join(' ');
  return Math.abs(x.length - y.length) === 1 && rest(x) === rest(y);
}

/** Which of two sentences is the older one; one whose unit is not known is older than any other. */
function age(sentence: NonFictionProfileSentence): number {
  return sentence.through ? sentence.through.chapter * 1000 + (sentence.through.part ?? 0) : -1;
}

/** What the sentences of a unit's profiles are checked against. */
export interface SentenceChecks {
  chapter: QuotedChapter;
  names: LineNames;
  language: string | null;
  through: StoryLinesThrough;
}

interface Place {
  sentence: NonFictionProfileSentence;
  /** The numbers a request gave this sentence, or any that repeated it; none for a new one. */
  numbers: number[];
  fresh: boolean;
}

export interface ProfileUpdate {
  sentences: NonFictionProfileSentence[];
  /** How many new sentences it took in. */
  accepted: number;
  dropped: NonFictionDroppedSentence[];
  retired: NonFictionRetiredSentence[];
}

/** Why a new sentence fails the checks that need nothing but the sentence itself, or the book's words for it when it passes. */
function quoteOrProblem(
  proposed: ProposedSentence,
  known: readonly string[],
  checks: SentenceChecks,
): { quote: string } | { reason: NonFictionSentenceDropReason; detail: string } {
  const { chapter, names, language } = checks;
  if (!proposed.text) return { reason: 'no-text', detail: 'is empty' };
  if (isPlaceholder(proposed.text, names.lexicon)) return { reason: 'placeholder', detail: 'says nothing' };
  const words = profileWords(proposed.text);
  if (words > PROFILE_SENTENCE_MAX_WORDS) return { reason: 'too-long', detail: `is ${words} words: state one matter in a shorter sentence` };
  const named = namedLater(proposed.text, names);
  if (named.length > 0) return { reason: 'names-later-entity', detail: `names ${named.join(', ')}, which has not been introduced yet` };
  const length = profileWords(withoutNoteMarks(proposed.quote).replace(MARKS_ALONE, ''));
  if (length < PROFILE_QUOTE_MIN_WORDS) return { reason: 'quote-length', detail: 'its quote is missing or too short' };
  if (length > PROFILE_QUOTE_MAX_WORDS) return { reason: 'quote-length', detail: 'its quote is too long' };
  const spans = chapter.find(proposed.quote);
  if (spans.length === 0) return { reason: 'quote-not-found', detail: 'its quote does not stand in the chapter word for word' };
  // The same words may stand in more than one place, and only one of them beside the number.
  const missing = spans.map((span) => numbersNotIn(proposed.text, [chapter.around(span), ...known], language, chapter.slice(span)));
  const held = missing.findIndex((numbers) => numbers.length === 0);
  if (held < 0) return { reason: 'number-not-in-quote', detail: `its quote does not hold ${missing[0].map((item) => `"${item}"`).join(', ')}` };
  return { quote: chapter.slice(spans[held]) };
}

/** Whether a sentence may take the place of the one that says what the entry is: it names the entry, and says what it is or speaks of the same matter. */
function mayOpenInstead(text: string, opening: string, naming: RegExp, own: readonly string[]): boolean {
  if (!naming.test(straight(text))) return false;
  if (EN_SAYS_WHAT.test(text)) return true;
  const { functionWords } = nonFictionCastLexicon('en');
  const stem = (word: string) => word.slice(0, STEM_CHARS);
  const names = new Set(own.flatMap((name) => wordsOf(name).map(stem)));
  const content = (sentence: string) => wordsOf(sentence).filter((word) => word.length > 2 && !functionWords.has(word) && !names.has(stem(word)));
  const held = new Set(content(opening).map(stem));
  return content(text).some((word) => held.has(stem(word)));
}

/**
 * A profile after one unit. The sentences it had stay word for word and in their order, with those
 * of an entry that joins it after them. Each new one that passes every check takes the place of the
 * first sentence it replaces, and the others it replaces go; one that replaces none is put at the
 * end. It replaces `PROFILE_MAX_REPLACED` at most, and the sentence that opens the profile, which
 * says what the entry is, only when it can open it too (see `mayOpenInstead`); one that denies a
 * sentence in its own words replaces it unasked. Where the whole would be too long, sentences of
 * earlier units go, the oldest first: never the opening one, and the second only when nothing else
 * can go if it was written no later, as a short opening leaves the full definition to it. A new
 * sentence that fits no better then is left out, and changes nothing. None may open with a word
 * that points back: its neighbour is not the sentence it was written beside, or may go later.
 */
export function updatedProfile(
  row: Pick<ProfilesRow, 'entity' | 'name' | 'aliases'>,
  old: { current: readonly NonFictionProfileSentence[]; joined: readonly (readonly NonFictionProfileSentence[])[] },
  proposed: readonly ProposedSentence[],
  checks: SentenceChecks,
): ProfileUpdate {
  const { language, through } = checks;
  const english = nonFictionLexicon(language).supported;
  const dropped: NonFictionDroppedSentence[] = [];
  const retired: NonFictionRetiredSentence[] = [];
  const retire = (text: string, reason: NonFictionRetiredSentence['reason']) => retired.push({ entity: row.entity, name: row.name, text, reason });
  const drop = (item: ProposedSentence, reason: NonFictionSentenceDropReason, detail: string) =>
    dropped.push({ entity: row.entity, name: row.name, text: item.text, quote: item.quote, reason, detail });
  const size = (list: readonly Place[]) => profileWords(profileText(list.map((place) => place.sentence)));
  const ownNames = [row.name, ...row.aliases.filter((name) => splitWords(name).length > 1 || !EN_DANGLING.test(name))];
  const own = ownNames.map((name) => escapeRegExp(straight(name))).join('|');
  const naming = new RegExp(`(?<![\\p{L}\\p{N}])(?:${own})`, 'iu');
  const opensWithName = new RegExp(`^["'([]*(?:${own})(?![\\p{L}\\p{N}])`, 'iu');
  const dangles = (text: string) => english && EN_DANGLING.test(text) && !opensWithName.test(straight(text));

  const numbered = [...old.current, ...old.joined.flat()];
  let places: Place[] = [];
  numbered.forEach((sentence, index) => {
    const first = places.find((place) => bare(place.sentence.text) === bare(sentence.text));
    if (first) {
      first.numbers.push(index + 1);
      retire(sentence.text, 'repeated');
    } else places.push({ sentence, numbers: [index + 1], fresh: false });
  });
  /** The places with the oldest sentences left out until the whole fits; null when that is not enough. */
  const fitted = (list: readonly Place[]): { kept: Place[]; out: Place[] } | null => {
    const kept = [...list];
    const out: Place[] = [];
    while (size(kept) > PROFILE_MAX_WORDS) {
      let oldest = -1;
      const second = kept.length > 1 && age(kept[1].sentence) <= age(kept[0].sentence);
      for (let index = second ? 2 : 1; index < kept.length; index++) {
        if (!kept[index].fresh && (oldest < 0 || age(kept[index].sentence) < age(kept[oldest].sentence))) oldest = index;
      }
      if (oldest < 0 && second && !kept[1].fresh) oldest = 1;
      if (oldest < 0) return null;
      out.push(...kept.splice(oldest, 1));
    }
    return { kept, out };
  };

  /** The places a new sentence takes, as far as it may. */
  const placesOf = (item: ProposedSentence): Place[] => {
    const denied = places.filter((place) => english && denies(item.text, place.sentence.text));
    const asked = item.replaces.flatMap((number) => places.filter((place) => place.numbers.includes(number)));
    const allowed = [...new Set(asked)].filter(
      (place) => !english || place !== places[0] || mayOpenInstead(item.text, place.sentence.text, naming, ownNames),
    );
    return [...new Set([...denied, ...allowed])].slice(0, PROFILE_MAX_REPLACED);
  };
  const passed: { item: ProposedSentence; quote: string; over: Place[] }[] = [];
  for (const item of proposed) {
    const over = placesOf(item);
    const found = quoteOrProblem(item, [row.name, ...row.aliases, ...over.map((place) => place.sentence.text)], checks);
    if ('quote' in found) passed.push({ item, quote: found.quote, over });
    else drop(item, found.reason, found.detail);
  }
  if (places.length === 0 && passed.length > 0 && (passed[0].item !== proposed[0] || dangles(passed[0].item.text))) {
    const openers = passed.filter(({ item }) => !dangles(item.text));
    const opener = openers.find(({ item }) => naming.test(straight(item.text))) ?? openers[0];
    if (opener) passed.unshift(...passed.splice(passed.indexOf(opener), 1));
  }

  let accepted = 0;
  for (const { item, quote, over } of passed) {
    const taken = places.flatMap((place, index) => (over.includes(place) ? [index] : []));
    const rest = places.filter((_, index) => !taken.includes(index));
    if (
      [...numbered, ...places.map((place) => place.sentence)].some((sentence) => bare(sentence.text) === bare(item.text)) ||
      rest.some((place) => addsNothing(item.text, place.sentence.text, english))
    ) {
      drop(item, 'repeated', 'says nothing the profile does not hold');
      continue;
    }
    if (dangles(item.text)) {
      drop(item, 'leans-back', 'opens with a word that points back to another sentence: name the entry there instead');
      continue;
    }
    const at = taken[0] ?? places.length;
    const swapped = [...places];
    swapped[at] = { sentence: { text: item.text, quote, through }, numbers: [], fresh: true };
    const fit = fitted(swapped.filter((_, index) => index === at || !taken.includes(index)));
    if (!fit) {
      drop(item, 'no-room', 'finds no room in the profile');
      continue;
    }
    for (const index of taken) retire(places[index].sentence.text, 'replaced');
    for (const place of fit.out) retire(place.sentence.text, 'no-room');
    places = fit.kept;
    accepted++;
  }
  const fit = fitted(places);
  if (fit) {
    for (const place of fit.out) retire(place.sentence.text, 'no-room');
    places = fit.kept;
  }
  return { sentences: places.map((place) => place.sentence), accepted, dropped, retired };
}
