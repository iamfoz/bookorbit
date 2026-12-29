import { WORD_CHAR, WORD_EDGE } from '../pipeline/name-text';

/**
 * The language-specific patterns only the evaluation reads, by the book's language. Each takes an
 * already escaped name as a regex source. A language without an entry skips the checks that need
 * one, and the score card says so.
 */
export interface EvalLexicon {
  /** The text says the name has a child: "the son of N", "N has a son", "N's daughter". */
  hasChild: (name: string) => string;
  /** The name is the one possessed, with the role in group `role`: "N, my orderly", "my orderly N". */
  possessed: (name: string) => string;
  /** The name is the possessor: "N's property". */
  possessor: (name: string) => string;
  /** Roles that put the possessed one above the possessor ("my master"), so the possessive does not say who serves. */
  superiorRoles: ReadonlySet<string>;
  parentRoles: ReadonlySet<string>;
  childRoles: ReadonlySet<string>;
  /** Words many names of one sort carry ("Street", "City", "New"), which alone do not make two names one thing. */
  genericNameWords: ReadonlySet<string>;
  /** The words between two names make them two items: "A and B", "from A to B", "A in B". */
  listLink: RegExp;
  /** Words written with a full stop that does not end a sentence ("cf.", "vol."), beside titles and initials. Read for non-fiction links. */
  abbreviations: ReadonlySet<string>;
}

function words(list: string): ReadonlySet<string> {
  return new Set(list.split(/\s+/u).filter(Boolean));
}

const EN_CHILD = '(?:sons?|daughters?|child|children|boys?|girls?)';
const EN_POSSESSIVE = '(?:my|his|her|our|their|your)';

const ENGLISH_EVAL_LEXICON: EvalLexicon = {
  hasChild: (name) =>
    `${WORD_EDGE}${EN_CHILD}\\s+of\\s+${name}(?!${WORD_CHAR})|(?<!${WORD_CHAR})${name}\\s+(?:has|had)\\s+an?\\s+${EN_CHILD}${WORD_EDGE}|(?<!${WORD_CHAR})${name}['’]s?\\s+${EN_CHILD}${WORD_EDGE}`,
  possessed: (name) =>
    `(?<!${WORD_CHAR})${name},?\\s+${EN_POSSESSIVE}\\s+(?<role>${WORD_CHAR}+)|${WORD_EDGE}${EN_POSSESSIVE}\\s+(?<role2>${WORD_CHAR}+),?\\s+${name}(?!${WORD_CHAR})`,
  possessor: (name) => `(?<!${WORD_CHAR})${name}['’]s?\\s+${WORD_CHAR}`,
  superiorRoles: words('master mistress employer chief captain commander colonel general superior lord lady king queen teacher tutor boss leader'),
  parentRoles: words('father mother parent papa mama dad mum mom'),
  childRoles: words('son daughter child boy girl'),
  genericNameWords: words(
    'of in on at new old great little upper lower north south east west northern southern eastern western saint st ' +
      'street road lane avenue place square court gardens terrace row city town village county state land country ' +
      'river lake sea bay island mountain mountains mount hill hills valley plain plains forest wood bridge station ' +
      'house hall inn hotel castle church chapel abbey school college university hospital company co club society council band party army',
  ),
  abbreviations: words('st cf ibid viz vol vols pp ch chap sec no nos ed eds trans etc vs'),
  listLink: /^,?\s*(?:and|nor|to|in|at|near|from|than|against|versus|with|as well as)\s+(?:the\s+)?$/iu,
};

const LEXICONS: Record<string, EvalLexicon> = { en: ENGLISH_EVAL_LEXICON };

/** The evaluation's patterns for a language; null where none are written yet. */
export function evalLexicon(language: string | null | undefined): EvalLexicon | null {
  return (language && LEXICONS[language]) || null;
}
