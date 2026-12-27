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
};

const LEXICONS: Record<string, EvalLexicon> = { en: ENGLISH_EVAL_LEXICON };

/** The evaluation's patterns for a language; null where none are written yet. */
export function evalLexicon(language: string | null | undefined): EvalLexicon | null {
  return (language && LEXICONS[language]) || null;
}
