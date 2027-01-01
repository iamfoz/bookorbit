import { entityKind, mergeNames } from '../merge-step';
import { escapeRegExp, nameKey, ownWords } from '../name-text';
import { passageOrder } from '../step-context';
import { ENGLISH_STORY_LEXICON, type StoryLexicon } from '../story-lexicon';
import type { StoryMergedEntity, StoryMergeResult, StoryNameEntry, StoryNamesResult } from '../story-guide.types';
import type { StoryPassage } from '../text-step';
import type { NonFictionCastLexicon } from './nonfiction-cast-lexicon';
import type { NonFictionApartPair, NonFictionNameEntry, NonFictionSplit } from './nonfiction.types';

type Described = StoryNameEntry & Partial<Pick<NonFictionNameEntry, 'subkind' | 'definition'>>;
type Names = ReadonlyMap<string, StoryNamesResult>;

/** Entries that must not join what else has their name: works called after something, and ideas or stuff called as a person, place or body is. */
const NAMESAKE_GROUPS = ['work', 'idea'] as const;
export type NamesakeGroup = (typeof NAMESAKE_GROUPS)[number];

export interface NamesakeMerge extends StoryMergeResult {
  /** Pairs of people of one first name that the passages do not show to be one, by entity id. */
  apart: NonFictionApartPair[];
  split: NonFictionSplit[];
}

/** Two descriptions agree when they share this many words of content. */
const AGREEING_WORDS = 2;
const CONTENT_MIN_LETTERS = 4;
/** A name this long may be spelt with one letter more, less or other and still be the same name. */
const SPELLING_MIN_LETTERS = 5;
/** One this long may differ in two letters, where something else shows the two to be one. */
const TWO_LETTERS_MIN = 8;
/** A first name alone in this many passages, and this share of them, speaks of one main person of the book. */
export const MAIN_PASSAGES = 4;
export const MAIN_SHARE = 0.03;
/** The main bearer of a first name is called by it alone in this many times the passages of any other full-named one. */
const MAIN_LEAD = 3;
const LABEL_MAX_CHARS = 40;
const LABEL_MAX_WORDS = 5;

/** One name with one letter added, left out or changed. */
export function closeSpelling(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < SPELLING_MIN_LETTERS || long.length - short.length > 1) return false;
  let at = 0;
  while (at < short.length && short[at] === long[at]) at++;
  return short.slice(at + (short.length === long.length ? 1 : 0)) === long.slice(at + 1);
}

/** One long name with at most two letters added, left out or changed after its first ("Winifrede", "Winefride"), an ending added ("Winefride's") excepted. */
export function twoLetterSpelling(a: string, b: string): boolean {
  if (closeSpelling(a, b)) return a[0] === b[0];
  if (a[0] !== b[0] || Math.min(a.length, b.length) < TWO_LETTERS_MIN || a.startsWith(b) || b.startsWith(a)) return false;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (const [i, letter] of [...a].entries()) {
    const next = [i + 1];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (letter === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length] <= 2;
}

/**
 * Whether two names of people, places or bodies, by their own words, are one name spelt in two ways:
 * the same words but for a long one that differs in a letter after its first ("John Lonsdale" and
 * "John Lonsdele"). In a name of two words that is never a person's first name ("Francis" and
 * "Frances"), and a name of one word is too little to go by.
 */
export function oneNameTwoSpellings(a: readonly string[], b: readonly string[], person: boolean): boolean {
  if (a.length < 2 || a.length !== b.length) return false;
  const differ = a.flatMap((word, at) => (word === b[at] ? [] : [at]));
  if (differ.length !== 1) return false;
  const [at] = differ;
  return !(person && at === 0 && a.length === 2) && a[at][0] === b[at][0] && closeSpelling(a[at], b[at]);
}

/** "Ann" and "Anne". */
export function sameFirstName(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return a === b || (short.length >= 3 && long.length === short.length + 1 && long.startsWith(short));
}

/** Whether the last word of a name is where someone is of ("Hugh of Leeds"), and no surname. */
export function ofAPlace(name: string, cast: NonFictionCastLexicon): boolean {
  return cast.genitive.has(nameKey(name).split(' ').at(-2) ?? '');
}

interface Kin {
  holder: string[];
  relation: string;
}

/** Whose relative a description says someone is: "Marsh's daughter", "son of Martin Hale". */
export function kinIn(what: string, cast: NonFictionCastLexicon): Kin[] {
  if (!cast.kin) return [];
  const plain = what.replace(/’/g, "'");
  return [cast.kin.possessive, cast.kin.of].flatMap((pattern) =>
    [...plain.matchAll(pattern)].map((match) => ({
      holder: nameKey(match.groups!.holder).split(' '),
      relation: cast.kin!.same.get(match.groups!.relation.toLowerCase()) ?? match.groups!.relation.toLowerCase(),
    })),
  );
}

function sameHolder(a: Kin, b: Kin): boolean {
  return a.holder.every((word) => b.holder.includes(word)) || b.holder.every((word) => a.holder.includes(word));
}

/** What a description says of someone, without names: its words in lower case, and the first one. */
function descriptionWords(what: string, cast: NonFictionCastLexicon): string[] {
  return (what.match(/(?<![\p{L}'’-])\p{L}+/gu) ?? [])
    .filter((word, index) => index === 0 || /^\p{Ll}/u.test(word))
    .map((word) => word.toLowerCase())
    .filter((word) => word.length >= CONTENT_MIN_LETTERS && !cast.functionWords.has(word));
}

/**
 * Whether one description of each of two people says the same of them. Someone described as a
 * relative is only like another relative of the same person. Without the words of the language
 * nothing agrees.
 */
export function descriptionsAgree(a: StoryMergedEntity, b: StoryMergedEntity, lexicon: StoryLexicon, cast: NonFictionCastLexicon): boolean {
  if (!cast.supported) return false;
  const kin = (entity: StoryMergedEntity) => entity.what.flatMap((item) => kinIn(item.text, cast));
  const [mine, theirs] = [kin(a), kin(b)];
  if (mine.length + theirs.length > 0) return mine.some((x) => theirs.some((y) => sameHolder(x, y) && x.relation === y.relation));
  const names = new Set([...a.names, ...b.names].flatMap((name) => ownWords(name.text, lexicon)));
  const said = (entity: StoryMergedEntity) =>
    entity.what.map((item) => new Set(descriptionWords(item.text, cast).filter((word) => !names.has(word))));
  return said(a).some((x) => said(b).some((y) => [...x].filter((word) => y.has(word)).length >= AGREEING_WORDS));
}

/** The entries of a passage by name. */
function listed(names: Names, passage: string): Described[] {
  return (names.get(passage)?.entries ?? []) as Described[];
}

/** Whether a passage writes one name as a gloss on the other: "Aldmoor (Oldmoor)", "Hartby, or Harby". */
function glossed(text: string, a: string, b: string, cast: NonFictionCastLexicon): boolean {
  const or = [...cast.alternatives].map(escapeRegExp).join('|');
  const between = `(?:\\s*[([]\\s*${or ? `|,?\\s+(?:${or})\\s+` : ''})`;
  const [x, y] = [escapeRegExp(a), escapeRegExp(b)];
  return new RegExp(`${x}${between}(?:\\S+\\s+)?${y}|${y}${between}(?:\\S+\\s+)?${x}`, 'iu').test(text);
}

/**
 * The entries without another name that is not theirs: a name of someone or something else that
 * another passage lists beside them ("Marsh" and "Marsh Company"), unless the two are one spelt in two
 * ways or their own passage writes the one as a gloss on the other; a person's name on an entry that is no person, and the other way
 * round; and a title alone ("Emperor") that is another entry's whole name in another chapter.
 * People keep the first name another person also has.
 */
export function withoutOthersNames(passages: readonly StoryPassage[], names: Names, lexicon: StoryLexicon, cast: NonFictionCastLexicon): Names {
  const isPerson = (entry: Described) => entry.kind === 'character';
  const people = new Set<string>();
  const others = new Set<string>();
  const chapters = new Map<string, Set<number>>();
  const lists = new Map<string, Set<string>>();
  for (const passage of passages) {
    const own = new Set<string>();
    for (const entry of listed(names, passage.id)) {
      const key = nameKey(entry.name);
      own.add(key);
      (isPerson(entry) ? people : others).add(key);
      chapters.set(key, (chapters.get(key) ?? new Set()).add(passage.chapter));
    }
    lists.set(passage.id, own);
  }
  const together = (a: string, b: string) => [...lists.values()].some((own) => own.has(a) && own.has(b));
  const theirs = (entry: Described, alias: string, passage: StoryPassage): boolean => {
    const key = nameKey(alias);
    const own = nameKey(entry.name);
    if (key === own || (!people.has(key) && !others.has(key))) return false;
    if (isPerson(entry) ? !people.has(key) : people.has(key) && !others.has(key)) return true;
    if (!isPerson(entry)) return together(own, key) && !closeSpelling(own, key) && !glossed(passage.text, entry.name, alias, cast);
    return ownWords(alias, lexicon).length === 0 && !chapters.get(key)!.has(passage.chapter);
  };
  return new Map(
    [...names].map(([id, result]) => {
      const passage = passages.find((item) => item.id === id);
      if (!passage) return [id, result];
      return [
        id,
        {
          ...result,
          entries: (result.entries as Described[]).map((entry) => {
            const aliases = entry.aliases.filter((alias) => !theirs(entry, alias, passage));
            return aliases.length === entry.aliases.length ? entry : { ...entry, aliases };
          }),
        },
      ];
    }),
  );
}

function byReadingOrder<T>(order: ReadonlyMap<string, number>, passage: (item: T) => string, offset: (item: T) => number = () => 0) {
  return (a: T, b: T) => order.get(passage(a))! - order.get(passage(b))! || offset(a) - offset(b);
}

/** One entity from two: every name, kind and description of both, in reading order, under the earlier one's name. */
export function united(a: StoryMergedEntity, b: StoryMergedEntity, order: ReadonlyMap<string, number>): StoryMergedEntity {
  const [into, other] = order.get(a.first)! <= order.get(b.first)! ? [a, b] : [b, a];
  const keys = new Set(into.names.map((name) => name.key));
  const narrated = (into.narrated ?? 0) + (other.narrated ?? 0);
  return {
    ...into,
    names: [...into.names, ...other.names.filter((name) => !keys.has(name.key))].sort(
      byReadingOrder(
        order,
        (name) => name.at.passage,
        (name) => name.at.offset,
      ),
    ),
    kinds: [...into.kinds, ...other.kinds].sort(byReadingOrder(order, (item) => item.passage)),
    what: [...into.what, ...other.what].sort(byReadingOrder(order, (item) => item.passage)),
    passages: [...new Set([...into.passages, ...other.passages])].sort(byReadingOrder(order, (passage) => passage)),
    ...(narrated > 0 ? { narrated } : {}),
  };
}

interface Mention {
  passage: StoryPassage;
  entry: Described;
  /** Its one word, without a title. */
  word: string;
}

/** The full names of the cast's people, as sets of names of one person, by their words. */
function fullNames(passages: readonly StoryPassage[], names: Names, lexicon: StoryLexicon): string[][][] {
  const people: string[][][] = [];
  const same = (a: readonly string[], b: readonly string[]) =>
    sameFirstName(a[0], b[0]) && (a.every((word) => b.includes(word)) || b.every((word) => a.includes(word)) || closeSpelling(a.at(-1)!, b.at(-1)!));
  for (const { id } of passages) {
    for (const entry of listed(names, id)) {
      if (entry.kind !== 'character') continue;
      const full = [entry.name, ...entry.aliases].map((name) => ownWords(name, lexicon)).filter((words) => words.length >= 2);
      if (full.length === 0) continue;
      const home = people.find((person) => person.some((name) => full.some((other) => same(name, other))));
      if (home) home.push(...full);
      else people.push(full);
    }
  }
  return people;
}

/**
 * The people a passage calls by a first name alone, with or without a title, where that says too
 * little: two or more people of the cast have it, or the passage lists another person of that
 * first name beside this one. A name only one person of the cast could mean is no such name, so
 * someone known by one name stays one entry however many passages name them.
 */
function contestedMentions(passages: readonly StoryPassage[], names: Names, lexicon: StoryLexicon): Mention[] {
  const full = fullNames(passages, names, lexicon);
  const count = (word: string) => full.filter((person) => person.some((name) => sameFirstName(name[0], word))).length;
  return passages.flatMap((passage) => {
    const people = listed(names, passage.id).filter((entry) => entry.kind === 'character');
    return people.flatMap((entry): Mention[] => {
      const own = ownWords(entry.name, lexicon);
      if (own.length !== 1) return [];
      const beside = people.some((other) => {
        const words = other === entry ? [] : ownWords(other.name, lexicon);
        return words.length >= 2 && words[0] === own[0];
      });
      return beside || count(own[0]) >= 2 ? [{ passage, entry, word: own[0] }] : [];
    });
  });
}

/** What a first name's entry and another entry of that first name have to show whether they are one person. */
class Namesake {
  readonly keys: Set<string>;
  readonly full: string[][];
  /** The full names that end in a surname. */
  private readonly surnamed: string[][];
  readonly kin: Kin[];

  constructor(
    readonly entity: StoryMergedEntity,
    readonly mention: Mention | null,
    /** The passages that call them by the first name alone. */
    readonly called: ReadonlySet<string>,
    private readonly lexicon: StoryLexicon,
    private readonly cast: NonFictionCastLexicon,
  ) {
    this.keys = new Set(entity.names.map((name) => name.key).filter((key) => key.includes(' ')));
    const full = entity.names.map((name) => ({ name: name.text, words: ownWords(name.text, lexicon) })).filter(({ words }) => words.length >= 2);
    this.full = full.map(({ words }) => words);
    this.surnamed = full.filter(({ name }) => !ofAPlace(name, cast)).map(({ words }) => words);
    this.kin = entity.what.flatMap((item) => kinIn(item.text, cast));
  }

  /** Called by the first name with no title. */
  get untitled(): boolean {
    return this.mention !== null && nameKey(this.mention.entry.name) === this.mention.word;
  }

  /** The first name with no title, of someone no description makes a relative. */
  get plain(): boolean {
    return this.untitled && this.kin.length === 0;
  }

  /** Whether a description makes this one a relative of the other, by any word of the other's names. */
  relativeOf(other: Namesake): boolean {
    const names = new Set(other.entity.names.flatMap((name) => ownWords(name.text, this.lexicon)));
    return this.kin.some(({ holder }) => holder.some((word) => names.has(word)));
  }

  /** Words a description or a name says of someone beside the name itself. */
  private content(): { words: Set<string>; roles: Set<string> } {
    const own = new Set(this.entity.names.flatMap((name) => ownWords(name.text, this.lexicon)));
    const roles = this.entity.names
      .flatMap((name) => name.key.split(' '))
      .filter((word) => (this.lexicon.titles.has(word) || own.has(word)) && word !== this.mention?.word)
      .filter((word) => !this.lexicon.honorifics.has(this.cast.titleForms.get(word) ?? word));
    return {
      words: new Set(this.entity.what.flatMap((item) => descriptionWords(item.text, this.cast))),
      roles: new Set(roles),
    };
  }

  /** Shown to be two people: both have a full name of their own, one passage lists both, or they are different relatives of one person. */
  against(other: Namesake): NonFictionApartPair['reason'] | null {
    if (!this.mention && !other.mention) return 'other-name';
    if (this.entity.passages.some((passage) => other.entity.passages.includes(passage))) return 'listed-together';
    if (this.kin.some((mine) => other.kin.some((theirs) => sameHolder(mine, theirs) && mine.relation !== theirs.relation))) return 'other-relative';
    const relativeOf = (a: Namesake, b: Namesake) =>
      a.kin.some(({ holder }) => holder.length >= 2 && b.full.some((name) => name.every((word) => holder.includes(word))));
    return relativeOf(this, other) || relativeOf(other, this) ? 'other-relative' : null;
  }

  /** Whether names agree, or a description names the other's surname, or two descriptions of a first name alone agree. */
  agrees(other: Namesake, surnames: ReadonlyMap<string, number>): boolean {
    if (this.mention === null || other.mention === null) {
      if ([...this.keys].some((key) => other.keys.has(key))) return true;
      if (this.full.some((mine) => other.full.some((theirs) => mine.at(-1) === theirs.at(-1)))) return true;
      return this.saysSurname(other, surnames) || other.saysSurname(this, surnames);
    }
    if (this.kin.some((mine) => other.kin.some((theirs) => sameHolder(mine, theirs) && mine.relation === theirs.relation))) return true;
    const [mine, theirs] = [this.content(), other.content()];
    if ([...mine.roles].some((word) => theirs.words.has(word)) || [...theirs.roles].some((word) => mine.words.has(word))) return true;
    return [...mine.words].filter((word) => theirs.words.has(word)).length >= AGREEING_WORDS;
  }

  /**
   * Whether this one's description has the other's surname ("Son of Martin Hale" for Edwin Hale).
   * A relative of someone called by the surname alone counts only where several people have it:
   * else that someone is the other one ("Marsh's son" and Hugh Marsh).
   */
  private saysSurname(other: Namesake, surnames: ReadonlyMap<string, number>): boolean {
    return other.surnamed.some((name) => {
      const surname = name.at(-1)!;
      if (surname.length < CONTENT_MIN_LETTERS || this.cast.functionWords.has(surname)) return false;
      const written = new RegExp(`(?<!\\p{L})${escapeRegExp(surname)}(?!\\p{L})`, 'giu');
      if (!this.entity.what.some((item) => [...item.text.matchAll(written)].some(([word]) => /^\p{Lu}/u.test(word)))) return false;
      const alone = this.kin.some(({ holder }) => holder.length === 1 && holder[0] === surname);
      return !alone || (surnames.get(surname) ?? 0) >= 2;
    });
  }
}

/**
 * The one person a book means by a first name alone, by index: whoever its passages call by it, when
 * enough of them do and nobody else with a longer name is called so nearly as often. With no longer
 * name to go by it takes twice as many, and is the first passage's own person.
 */
function mainBearer(all: readonly Namesake[], homes: readonly number[], passages: number): number | null {
  const calls = new Map<number, Set<string>>();
  for (const [index, item] of all.entries()) {
    if (item.untitled) continue;
    calls.set(homes[index], new Set([...(calls.get(homes[index]) ?? []), ...item.called]));
  }
  for (const [index, item] of all.entries()) if (item.untitled && calls.has(homes[index])) calls.get(homes[index])!.add(item.entity.first);
  const loose = all.flatMap((item, index) => (item.plain && !calls.has(homes[index]) ? [index] : []));
  const [most, next] = [...calls].map(([home, { size }]) => ({ home, size })).sort((a, b) => b.size - a.size);
  if (next && next.size > 0 && most.size < next.size * MAIN_LEAD) return null;
  const known = most?.size ?? 0;
  const enough = Math.max(MAIN_PASSAGES, passages * MAIN_SHARE) * (known > 0 ? 1 : 2);
  if (known + loose.length < enough) return null;
  return known > 0 ? most.home : (loose[0] ?? null);
}

/** The groups of entries that are one person, by index, and why two of different groups are not. */
function group(all: readonly Namesake[], surnames: ReadonlyMap<string, number>, chapterOf: ReadonlyMap<string, number>) {
  const homes = all.map((_, index) => index);
  const members = (home: number) => all.flatMap((_, index) => (homes[index] === home ? [index] : []));
  const against = (a: number, b: number) => {
    for (const x of members(homes[a])) for (const y of members(homes[b])) if (all[x].against(all[y])) return all[x].against(all[y]);
    return null;
  };
  const join = (a: number, b: number) => {
    if (homes[a] === homes[b] || against(a, b)) return;
    const [into, from] = [Math.min(homes[a], homes[b]), Math.max(homes[a], homes[b])];
    for (const index of members(from)) homes[index] = into;
  };
  const pairs = all.flatMap((a, x) => all.slice(x + 1).flatMap((b, y) => (a.mention || b.mention ? [[x, x + 1 + y] as const] : [])));
  for (const [a, b] of pairs) if (all[a].agrees(all[b], surnames)) join(a, b);
  const main = mainBearer(all, homes, chapterOf.size);
  const calledIn = (item: Namesake, chapter: number) => [...item.called].some((passage) => chapterOf.get(passage) === chapter);
  if (main !== null) {
    for (const [index, item] of all.entries()) {
      // "Emily's sister" may well be the main person; a relative of the main person is not.
      if (!item.untitled || members(homes[main]).some((at) => item.relativeOf(all[at]))) continue;
      const other = all.some(
        (one, at) => !one.plain && homes[at] !== homes[main] && homes[at] !== homes[index] && calledIn(one, item.mention!.passage.chapter),
      );
      if (!other) join(index, main);
    }
  }
  // One chapter means one person by a first name alone.
  for (const [a, b] of pairs) if (all[a].plain && all[b].plain && all[a].mention!.passage.chapter === all[b].mention!.passage.chapter) join(a, b);
  // A name in the chapter of the only other person it could mean there, unless its description makes it someone's relative.
  const chapters = (item: Namesake) => new Set(item.entity.passages.map((passage) => chapterOf.get(passage)));
  for (const [index, item] of all.entries()) {
    if (!item.mention || item.kin.length > 0) continue;
    const chapter = item.mention.passage.chapter;
    const near = all.flatMap((other, at) => (homes[at] !== homes[index] && chapters(other).has(chapter) ? [at] : []));
    const titled = nameKey(item.mention.entry.name);
    const same = titled.includes(' ') ? near.filter((at) => all[at].keys.has(titled)) : near;
    const open = new Set(same.filter((at) => !against(index, at) && !(all[at].mention && all[at].kin.length > 0)).map((at) => homes[at]));
    if (open.size === 1) join(index, [...open][0]);
  }
  return { homes, against };
}

/**
 * The story merge for a book whose people share first names. A person called by a first name that
 * others have too joins another passage's person only when a passage gives both one longer name,
 * their descriptions agree, that person is the one the whole book calls by it (see `mainBearer`), or
 * is the only one the name can mean in its chapter; and never one listed beside them in a passage or shown to be another relative of the same person.
 * Everyone else stays an entry of their own, which `split` records, and `apart` lists the pairs
 * for the steps that join later, with a relative and others of the first name (see `relativesApart`). Entries `apartAs` gives a group are merged within
 * it, and keep their entries too.
 */
export function mergeNamesakes(
  passages: readonly StoryPassage[],
  names: Names,
  apartAs: (entry: Described) => NamesakeGroup | null,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  cast: NonFictionCastLexicon,
): NamesakeMerge {
  const contested = contestedMentions(passages, names, lexicon);
  const mentioned = new Set<StoryNameEntry>(contested.map((mention) => mention.entry));
  const part = (keep: (entry: Described) => boolean): Names =>
    new Map([...names].map(([id, result]) => [id, { ...result, entries: (result.entries as Described[]).filter(keep) }]));
  const main = part((entry) => !mentioned.has(entry) && apartAs(entry) === null);
  const own = (group: NamesakeGroup) => part((entry) => !mentioned.has(entry) && apartAs(entry) === group);
  const sources = [
    { names: main, merge: mergeNames(passages, main, lexicon), mention: null as Mention | null },
    ...NAMESAKE_GROUPS.map(own).map((names) => ({ names, merge: mergeNames(passages, names, lexicon), mention: null })),
    ...contested.map((mention) => {
      const one: Names = new Map([[mention.passage.id, { ...names.get(mention.passage.id)!, entries: [mention.entry] }]]);
      return { names: one, merge: mergeNames([mention.passage], one, lexicon), mention };
    }),
  ];

  const order = passageOrder({ passages: [...passages] });
  const chapterOf = new Map(passages.map((passage) => [passage.id, passage.chapter]));
  const surnames = new Map<string, number>();
  for (const person of fullNames(passages, names, lexicon)) {
    for (const word of new Set(person.map((name) => name.at(-1)!))) surnames.set(word, (surnames.get(word) ?? 0) + 1);
  }
  const homeOf = new Map<StoryMergedEntity, StoryMergedEntity>();
  const apart: [StoryMergedEntity, StoryMergedEntity, NonFictionApartPair['reason']][] = [];
  const split: NonFictionSplit[] = [];
  const resolve = (entity: StoryMergedEntity): StoryMergedEntity => (homeOf.has(entity) ? resolve(homeOf.get(entity)!) : entity);
  const carriers = sources[0].merge.entities.filter((entity) => entityKind(entity) === 'character');
  const done = new Set<string>();
  for (const { word } of contested) {
    if (done.has(word)) continue;
    const mentions = sources.filter((source) => source.mention && sameFirstName(source.mention.word, word));
    for (const { mention } of mentions) done.add(mention!.word);
    const calls = (entry: Described) =>
      [entry.name, ...entry.aliases].some((name) => !name.trim().includes(' ') && sameFirstName(nameKey(name), word));
    const calledIn = (entity: StoryMergedEntity, { names: from, merge }: (typeof sources)[number]) =>
      new Set(
        entity.passages.filter((id) => listed(from, id).some((entry) => merge.placement[id]?.[nameKey(entry.name)] === entity.id && calls(entry))),
      );
    const all = [
      ...mentions.map((source) => {
        const [entity] = source.merge.entities;
        return new Namesake(entity, source.mention, calledIn(entity, source), lexicon, cast);
      }),
      ...carriers
        .map((entity) => new Namesake(entity, null, calledIn(entity, sources[0]), lexicon, cast))
        .filter((item) => item.full.some((name) => sameFirstName(name[0], word))),
    ].sort((a, b) => order.get(a.entity.first)! - order.get(b.entity.first)!);
    const { homes, against } = group(all, surnames, chapterOf);
    const heads = [...new Set(homes)];
    for (const home of heads) {
      const [first, ...rest] = all.filter((_, index) => homes[index] === home).map((item) => item.entity);
      if (rest.length === 0) continue;
      const whole = rest.reduce((into, entity) => united(into, entity, order), first);
      for (const entity of [first, ...rest]) homeOf.set(entity, whole);
    }
    for (const [at, a] of heads.entries()) {
      const bare = (home: number) => all.every((item, index) => homes[index] !== home || item.mention !== null);
      const named = (home: number) => all.some((item, index) => homes[index] === home && item.mention !== null);
      const others = heads.filter((_, index) => index !== at);
      for (const b of heads.slice(at + 1)) {
        if (named(a) || named(b)) apart.push([all[a].entity, all[b].entity, against(a, b) ?? 'no-evidence']);
      }
      if (bare(a) && others.length > 0) {
        const { name, passages: seen } = resolve(all[a].entity);
        split.push({ name, passages: seen, from: others.map((b) => resolve(all[b].entity).name) });
      }
    }
  }

  const listedAt = (entity: StoryMergedEntity) =>
    listed(names, entity.first).findIndex((entry) => entity.names.some((name) => name.key === nameKey(entry.name)));
  const everyone = [...new Set(sources.flatMap(({ merge }) => merge.entities.map(resolve)))].sort(
    (a, b) => order.get(a.first)! - order.get(b.first)! || listedAt(a) - listedAt(b),
  );
  const idOf = new Map(everyone.map((entity, id) => [entity, id]));
  const placement: StoryMergeResult['placement'] = {};
  const place = (own: boolean) => {
    for (const { names: from, merge } of sources) {
      for (const [passage, placed] of Object.entries(merge.placement)) {
        const target = (placement[passage] ??= {});
        const mine = new Set(listed(from, passage).map((entry) => nameKey(entry.name)));
        for (const [key, id] of Object.entries(placed)) if (!own || mine.has(key)) target[key] ??= idOf.get(resolve(merge.entities[id]))!;
      }
    }
  };
  place(true);
  place(false);
  const entities = everyone.map((entity, id) => ({ ...entity, id }));
  const pairs = apart.map(([a, b, reason]): NonFictionApartPair => ({ a: idOf.get(resolve(a))!, b: idOf.get(resolve(b))!, reason }));
  const known = new Set(pairs.flatMap(({ a, b }) => [`${a} ${b}`, `${b} ${a}`]));
  return {
    entities,
    placement,
    apart: [...pairs, ...relativesApart(entities, lexicon, cast).filter(({ a, b }) => !known.has(`${a} ${b}`))],
    split,
  };
}

/**
 * People known by a first name alone who are described as someone's relative ("Marsh's daughter"),
 * each with the people of that first name whom nothing makes that relative or gives that family's
 * name: "Bess" beside "Dame Bess". One of them that a passage calls by the first name alone is left
 * out, since the name is theirs too.
 */
function relativesApart(entities: readonly StoryMergedEntity[], lexicon: StoryLexicon, cast: NonFictionCastLexicon): NonFictionApartPair[] {
  const people = entities.filter((entity) => entityKind(entity) === 'character');
  return people.flatMap((entity) => {
    const [word, ...more] = nameKey(entity.name).split(' ');
    const kin = entity.what.flatMap((item) => kinIn(item.text, cast));
    if (more.length > 0 || kin.length === 0) return [];
    const holders = new Set(kin.flatMap(({ holder }) => holder));
    return people
      .filter((other) => {
        if (other === entity || entity.names.some((name) => other.names.some(({ key }) => key === name.key))) return false;
        const names = other.names.map((name) => ownWords(name.text, lexicon)).filter((words) => words.length > 0);
        if (!names.some(([first]) => sameFirstName(first, word)) || names.some((words) => words.slice(1).some((item) => holders.has(item))))
          return false;
        const theirs = other.what.flatMap((item) => kinIn(item.text, cast));
        return !kin.some((x) => theirs.some((y) => sameHolder(x, y) && x.relation === y.relation));
      })
      .map((other) => ({ a: Math.min(entity.id, other.id), b: Math.max(entity.id, other.id), reason: 'no-evidence' as const }));
  });
}

/** What tells a person from another of the same name, from the first passage that names them: a longer name of theirs, or how it describes them. */
function distinction(entity: StoryMergedEntity, lexicon: StoryLexicon, cast: NonFictionCastLexicon): string | null {
  const own = nameKey(entity.name);
  const longer = entity.names.find((name) => name.at.passage === entity.first && ownWords(name.text, lexicon).length >= 2 && name.key !== own);
  if (longer) return longer.text;
  const what = entity.what.find((item) => item.passage === entity.first)?.text ?? '';
  const words = what.split(/\s+/u).filter(Boolean);
  const stop = words.findIndex((word, index) => /[,;:.()]$/u.test(word) || (index > 0 && cast.clauseWords.has(word.toLowerCase())));
  const phrase = (stop < 0 ? words : words.slice(0, /[,;:.()]$/u.test(words[stop]) ? stop + 1 : stop)).join(' ').replace(/[,;:.()]+$/u, '');
  if (!phrase || phrase.length > LABEL_MAX_CHARS || phrase.split(' ').length > LABEL_MAX_WORDS) return null;
  const last = phrase.split(' ').at(-1)!.toLowerCase();
  return cast.functionWords.has(last) ? null : `${entity.name} (${phrase})`;
}

/**
 * Names that tell people of one name apart: every person after the first of a name goes by a
 * longer name or by the name with a description from the passage that first names them. One neither
 * has tells apart keeps the name. Only what changes is listed, by entity id.
 */
export function distinctNames(
  entities: readonly StoryMergedEntity[],
  isPerson: (entity: StoryMergedEntity) => boolean,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
  cast: NonFictionCastLexicon,
): Record<number, string> {
  const taken = new Set<string>();
  const result: Record<number, string> = {};
  const full = new Set(entities.map((entity) => nameKey(entity.name)));
  for (const entity of entities) {
    const key = nameKey(entity.name);
    if (isPerson(entity) && taken.has(key)) {
      const name = distinction(entity, lexicon, cast);
      if (name && !full.has(nameKey(name)) && !taken.has(nameKey(name))) {
        result[entity.id] = name;
        taken.add(nameKey(name));
        continue;
      }
    }
    taken.add(key);
  }
  return result;
}
