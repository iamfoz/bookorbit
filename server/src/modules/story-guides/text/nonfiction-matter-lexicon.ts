import type { NonFictionSectionRole } from './nonfiction-sections';

/**
 * The words the non-fiction section rules read: titles of sections that are not chapters, by role,
 * and the words that open a note or a page reference. Titles are written as `foldTitle` folds them
 * (lower case, no accents) and are a union across languages, as the story section titles are,
 * because contents titles are read before the book's language is trusted.
 */
export interface NonFictionMatterLexicon {
  titles: Record<NonFictionSectionRole, readonly string[]>;
  /** Words that open a note written out in brackets, as in "[Footnote 3: ...]". */
  noteWords: readonly string[];
  /** Abbreviations a number follows as a reference, not as a note marker ("p.12", "vol.3"). */
  referenceAbbreviations: readonly string[];
}

export const NON_FICTION_MATTER: NonFictionMatterLexicon = {
  titles: {
    notes: [
      'notes',
      'endnotes',
      'end notes',
      'footnotes',
      'footnote',
      'chapter notes',
      'source notes',
      'notes and references',
      'notas',
      'notas finales',
      'notas al pie',
      'notas y referencias',
      'jegyzetek',
      'jegyzet',
      'labjegyzetek',
      'labjegyzet',
      'vegjegyzetek',
    ],
    bibliography: [
      'bibliography',
      'select bibliography',
      'selected bibliography',
      'references',
      'works cited',
      'sources',
      'further reading',
      'suggestions for further reading',
      'bibliografia',
      'bibliografia selecta',
      'referencias',
      'obras citadas',
      'fuentes',
      'lecturas recomendadas',
      'irodalomjegyzek',
      'irodalom',
      'felhasznalt irodalom',
      'hivatkozasok',
      'forrasok',
      'ajanlott irodalom',
    ],
    index: [
      'index',
      'general index',
      'subject index',
      'name index',
      'index of names',
      'index of subjects',
      'indice analitico',
      'indice alfabetico',
      'indice onomastico',
      'indice tematico',
      'indice de nombres',
      'indice de materias',
      'targymutato',
      'nevmutato',
      'nev es targymutato',
      'nev- es targymutato',
    ],
    glossary: ['glossary', 'glossary of terms', 'glosario', 'glosario de terminos', 'szojegyzek', 'glosszarium', 'fogalomtar', 'szoszedet'],
    acknowledgements: [
      'acknowledgements',
      'acknowledgments',
      'acknowledgement',
      'acknowledgment',
      'thanks',
      'agradecimientos',
      'koszonetnyilvanitas',
      'remerciements',
      'danksagung',
      'ringraziamenti',
      'agradecimentos',
    ],
  },
  noteWords: ['footnote', 'endnote', 'note', 'nota', 'jegyzet', 'labjegyzet', 'vegjegyzet'],
  referenceAbbreviations: [
    'p',
    'pp',
    'pg',
    'vol',
    'vols',
    'no',
    'nos',
    'fig',
    'figs',
    'ch',
    'chap',
    'chs',
    'sec',
    'sect',
    'art',
    'bk',
    'pt',
    'cf',
    'n',
    'nn',
    'pag',
    'pags',
    'num',
    'nums',
    'cap',
    'caps',
    'tomo',
    'o',
    'old',
    'sz',
    'kot',
    'fej',
  ],
};

const ROLES = Object.keys(NON_FICTION_MATTER.titles) as NonFictionSectionRole[];
const ROLE_BY_TITLE = new Map(ROLES.flatMap((role) => NON_FICTION_MATTER.titles[role].map((title) => [title, role] as const)));

/** The role a folded title names outright; null for any other title. */
export function matterRoleOfTitle(folded: string): NonFictionSectionRole | null {
  return ROLE_BY_TITLE.get(folded) ?? null;
}

/** The role a folded heading opens with ("notes to chapter 3", "index of persons"); null when it opens with no matter title. */
export function matterRoleOfHeading(folded: string): NonFictionSectionRole | null {
  const exact = matterRoleOfTitle(folded);
  if (exact) return exact;
  for (const role of ROLES) {
    if (NON_FICTION_MATTER.titles[role].some((title) => folded.startsWith(`${title} `))) return role;
  }
  return null;
}

/**
 * The words the front matter rules read, written as `foldTitle` folds them. Only English has them:
 * a book in another language keeps every introduction as the author's own, and still loses a
 * contents block, which is found by the book's own contents titles.
 */
export interface NonFictionFrontLexicon {
  /** What a heading reads when it introduces the book: the author's own unless the text gives it to someone else. */
  introductions: readonly string[];
  /** The words that put a name to an introduction ("introduction by ..."). */
  attributions: readonly string[];
  /** Openings that give an introduction to another hand outright ("editor's preface"). */
  otherHands: readonly string[];
  /** What an attribution names when the hand is the author's ("preface by the author"). */
  ownHands: readonly string[];
  /** What follows an introduction word when it introduces an edition ("preface to the second edition"): the openings, then the words. */
  editionOpenings: readonly string[];
  editionWords: readonly string[];
  /** Titles of the lists printed before the first chapter, beside the contents. */
  lists: readonly string[];
  /** Phrases of a paragraph in which an author thanks people and firms. */
  thanks: readonly string[];
}

export const NON_FICTION_FRONT: NonFictionFrontLexicon = {
  introductions: ['introduction', 'introductory note', 'introductory essay', 'foreword', 'preface', 'prefatory note'],
  attributions: ['by'],
  otherHands: ["editor's", "editors'", "translator's", "translators'", "publisher's", "publishers'", 'editorial', 'biographical', 'critical'],
  ownHands: ['the author', 'the authors', "author's", "authors'"],
  editionOpenings: ['to the', 'to this', 'for the'],
  editionWords: ['edition', 'printing', 'impression'],
  lists: ['list of illustrations', 'list of plates', 'list of figures', 'list of maps', 'list of tables', 'list of abbreviations', 'illustrations'],
  thanks: [
    'my thanks',
    'our thanks',
    'i thank',
    'we thank',
    'i have to thank',
    'i have also to thank',
    'i wish to thank',
    'i would like to thank',
    'i should like to thank',
    'i am grateful to',
    'we are grateful to',
    'my gratitude',
    'our gratitude',
    'i am indebted to',
    'we are indebted to',
    'my debt to',
    'kind permission',
  ],
};

/**
 * The words that number a chapter in its heading ("Chapter IV", "IV. fejezet"), written as
 * `foldTitle` folds them. A book whose headings use none of them has its chapters told by its
 * contents titles alone.
 */
export const NON_FICTION_CHAPTER = {
  words: ['chapter', 'chap', 'lecture', 'capitulo', 'fejezet'],
  numbers: [
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
    'twenty',
  ],
} as const;
