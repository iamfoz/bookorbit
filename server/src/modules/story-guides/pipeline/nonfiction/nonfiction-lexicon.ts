import type { StoryGuideLinkType, StoryGuideNonFictionTieType } from '@bookorbit/types';

import { WORD_CHAR, WORD_EDGE } from '../name-text';
import { storyLexicon, type StoryLexicon } from '../story-lexicon';

/**
 * The words the non-fiction checks read, beside the book's story lexicon. Only English has them: a
 * book in another language keeps its prompts and loses every check that needs a cue word, so a tie
 * or link that needs one is dropped.
 */
export interface NonFictionLexicon {
  language: string;
  /** Whether the language has cue words of its own. */
  supported: boolean;
  /** The book's story lexicon: names, pronouns, calendar words and how quotes are matched. */
  story: StoryLexicon;
  /** Words that announce a term, with the words after them as group 1, for the names checklist; null without cue words. */
  definitionCue: RegExp | null;
  /** A phrase in quotation marks, its words as group 1, for the names checklist. */
  quotedPhrase: RegExp;
  /** Words at which the phrase after a definition cue ends. */
  termBreak: ReadonlySet<string>;
  /** A term made only of these names nothing. */
  termStop: ReadonlySet<string>;
  /** The endings a name may take where a sentence names it, as a pattern's alternatives; empty without cue words. */
  nameEndings: string;
  /** Per tie type, a word the quote must hold besides the names. */
  tieCues: Partial<Record<StoryGuideNonFictionTieType, RegExp>>;
  /** Per link type, a word the quote must hold besides the names. */
  linkCues: Partial<Record<StoryGuideLinkType, RegExp>>;
  /**
   * Per link type, wordings that state it through the place of its two ends and no cue word, read
   * over a sentence in which `LINK_END_A` and `LINK_END_B` stand for the ends.
   */
  linkStructures: Partial<Record<StoryGuideLinkType, readonly RegExp[]>>;
  /** Whether the words just before a cue deny it, and whether the words just after it do; null without cue words. */
  cueDenied: { before: RegExp; after: RegExp } | null;
  /** Per link type, how an entry's own text may state a checked link, with `{name}` for the other end: `a` on the side of a, `b` on the side of b. */
  linkPhrases: Partial<Record<StoryGuideLinkType, { a: string; b: string }>>;
  /** Words that tell a reader nothing in a line, because they point at something the line does not hold; null without cue words. */
  vagueLine: RegExp | null;
}

/** What stands for each end of a link in the sentence a structure is read over. */
export const LINK_END_A = '\uE000';
export const LINK_END_B = '\uE001';

function words(list: string): string[] {
  return list.split(/\s+/u).filter(Boolean);
}

const cue = (list: string) => new RegExp(`${WORD_EDGE}(?:${list})${WORD_EDGE}`, 'iu');
const W = `${WORD_CHAR}*`;

const EN_TERM_BREAK = words(
  'is are was were be been being am has have had do does did may might must can could shall should will would which who whom whose that ' +
    'and or but nor so yet if then than because though although while when where whether by to in on at as for with from into upon not i we you he she it they',
);
const EN_CONNECTIVES = words(
  'the a an and or but nor of in on at to for with by from as is are was were be been not no so if then than there here very such some any all ' +
    'each every other another same more most less much many one',
);
const EN_DEFINITION_CUE =
  'called|termed|named|known as|defined as|described as|referred to as|spoken of as|understood as|the term|the word|the phrase|the name of|' +
  'the doctrine of|the principle of|the concept of|the idea of|the notion of|the theory of|the law of|by the name of|what is meant by|mean by|meant by';

const EN_NAME_ENDINGS = "'s|s|es";

const EN_TIE_CUES: Record<StoryGuideNonFictionTieType, RegExp> = {
  member_of: cue(`members?|membership|belong${W}|join${W}|adherents?|disciples?|followers?|fellows?|elected|enrolled|ranks`),
  works_for: cue(
    `work(?:s|ed|ing)?|employ${W}|serv(?:e|es|ed|ing|ice|ant|ants)|staff|appointed|hired|post|position|office|officers?|clerks?|secretary`,
  ),
  studies_at: cue(
    `stud(?:y|ies|ied|ying)|students?|pupils?|educated|education|graduat${W}|enrolled|attend${W}|schooled|trained|undergraduate|alumn${W}`,
  ),
  teaches: cue(`teach${W}|taught|tutor${W}|pupils?|students?|disciples?|mentor${W}|instruct${W}|master|apprentice${W}`),
  lives_at: cue(`liv(?:e|es|ed|ing)|resid${W}|dwel${W}|home|settled|inhabit${W}|lodg${W}`),
};

const EN_LINK_CUES: Record<StoryGuideLinkType, RegExp> = {
  argues_against: cue(
    `against|oppos${W}|reject${W}|refut${W}|critici[sz]${W}|critique|critic|den(?:y|ies|ied|ial)|disput${W}|object${W}|attack${W}|contradict${W}|` +
      `condemn${W}|protest${W}|dissent${W}|disagree${W}|challeng${W}|contest${W}|rebut${W}|fallac${W}|mistaken|errors?|erroneous|wrong`,
  ),
  builds_on: cue(
    `build${W}|built|follow${W}|extend${W}|develop${W}|adopt${W}|borrow${W}|draw(?:s|n|ing)?|drew|deriv${W}|based|founded|rests?|owes?|owed|` +
      `indebted|inherit${W}|elaborat${W}|refin${W}|taken from|took from|advance[sd]? (?:on|upon|beyond)|improv${W} (?:on|upon)|enlarg${W} (?:on|upon)`,
  ),
  influenced: cue(`influenc${W}|inspir${W}|shap(?:e|es|ed|ing)|impress${W}|affect${W}|sway${W}|debt|indebted|source of`),
  wrote: cue(`wr(?:ote|ite|ites|itten|iting|itings)|author${W}|publish${W}|composed|penned|drafted`),
  founded: cue(`found(?:ed|er|ers|ing|s)?|establish${W}|creat${W}|institut${W}|originat${W}|launch${W}|organi[sz]ed|set up|started`),
  defines: cue(
    `defin${W}|mean(?:s|t|ing)?|call(?:s|ed)?|term(?:s|ed)?|understand${W}|understood|describ${W}|characteri[sz]${W}|conceiv${W}|denot${W}|signif${W}|` +
      `names?|named|coin${W}`,
  ),
  example_of: cue(`examples?|instances?|cases?|illustrat${W}|such as|kind of|form of|species of|type of|sort of|exemplif${W}|specimen|namely`),
  part_of: cue(
    `parts?|branch${W}|elements?|components?|includ${W}|compris${W}|consist${W}|contain${W}|within|belong${W}|divisions?|departments?|portions?|` +
      `aspects?|subset`,
  ),
  contrasts_with: cue(
    `contrast${W}|opposed|opposite|opposition|unlike|whereas|distinct${W}|distinguish${W}|differ${W}|versus|rather than|against|` +
      `instead of|struggl${W}|antagonis${W}|conflict${W}|tension|incompatib${W}|at variance`,
  ),
};

const EN_PREPOSITIONS = 'of|on|upon|to|against|about|from|with|in|at|for|by|over|after|before|between|among|under';
const EN_NO_CONTRAST = 'only|merely|just|simply|solely|alone|also|even';
const EN_WRITING =
  'books?|works?|essays?|treatises?|papers?|articles?|volumes?|poems?|pamphlets?|tracts?|dialogues?|stud(?:y|ies)|lectures?|memoirs?';

/** Up to `most` words between two places of a structure, none of them a preposition, which would hang what follows on another word. */
const GAP = (most: number, except = EN_PREPOSITIONS) => `(?:(?!(?:${except})${WORD_EDGE})[\\p{L}\\p{N}'-]+\\s+){0,${most}}`;
const AFTER_PREPOSITION = `(?<!${WORD_EDGE}(?:${EN_PREPOSITIONS})\\s+(?:[\\p{L}'-]+\\s+)?)`;

/** A structure from a template with `{a}` and `{b}`, in both orders where the type reads the same either way. */
function structures(templates: readonly string[], symmetric = false): RegExp[] {
  const build = (template: string, a: string, b: string) => new RegExp(template.replaceAll('{a}', a).replaceAll('{b}', b), 'iu');
  return templates.flatMap((template) => [build(template, LINK_END_A, LINK_END_B), ...(symmetric ? [build(template, LINK_END_B, LINK_END_A)] : [])]);
}

const TITLES = `(?:(?!(?:${EN_PREPOSITIONS})${WORD_EDGE})[\\p{L}'-]+\\.?\\s+){0,2}`;
const NOT_NO_MORE = `(?<!${WORD_EDGE}(?:no|not|nothing|little|never|any)\\s+)${WORD_EDGE}`;

const EN_LINK_STRUCTURES: Partial<Record<StoryGuideLinkType, readonly RegExp[]>> = {
  wrote: structures([
    `{a}:\\s*{b}`,
    `{a}'s\\s+${GAP(3)}{b}`,
    `{a}[,\\s]+(?:[\\p{L}\\p{N}'-]+[,\\s]+){0,10}(?:his|her|their|whose)\\s+${GAP(2)}{b}`,
    `{b}\\s+of\\s+${TITLES}{a}`,
    `${AFTER_PREPOSITION}{b},?\\s+by\\s+${TITLES}{a}`,
    `${WORD_EDGE}(?:${EN_WRITING})\\s+by\\s+${TITLES}{a}`,
  ]),
  example_of: structures([
    `${WORD_EDGE}(?:one|most\\s+[\\p{L}-]+|chief|first|greatest|principal)\\s+of\\s+(?:the|these|those|such|all|its|our)\\s+${GAP(2)}{b},?\\s+{a}`,
    `{a}\\s+(?:is|was|are|were)\\s+(?:one\\s+of|among)\\s+(?:the|these|those)\\s+${GAP(3)}{b}`,
  ]),
  contrasts_with: structures(
    [
      `${WORD_EDGE}not\\s+${GAP(3, EN_NO_CONTRAST)}{a}[^.!?]{0,200}?${WORD_EDGE}but\\s+${GAP(3, EN_NO_CONTRAST)}{b}`,
      `{a},?\\s+(?:and\\s+|but\\s+)?not\\s+${GAP(2, EN_NO_CONTRAST)}{b}`,
      `{a}\\s+(?:and|or)\\s+(?:to\\s+)?{b}[^.!?]{0,250}?${WORD_EDGE}(?:antagonis${W}|opposites?|contraries)${WORD_EDGE}`,
      `{a}[^.;!?]{0,120}?${NOT_NO_MORE}(?:more|less)${WORD_EDGE}[^.;!?]{0,80}?${WORD_EDGE}than\\s+${GAP(3)}{b}`,
    ],
    true,
  ),
};

const EN_NEGATION = `not|never|no|nor|neither|scarcely|hardly|barely|seldom|rarely|without|far from|cannot|[\\p{L}]+n't`;
const EN_NO_NEGATION = `only|merely|just|simply|less|least`;
const EN_AUXILIARY = `is|are|was|were|be|been|has|have|had|do|does|did|can|could|will|would|shall|should|may|might|must`;
const EN_CUE_DENIED = {
  before: new RegExp(`${WORD_EDGE}(?:${EN_NEGATION})(?!\\s+(?:${EN_NO_NEGATION})${WORD_EDGE})(?:\\s+[^\\s.!?]+){0,3}\\s*$`, 'iu'),
  after: new RegExp(
    `^(?:\\s+[^\\s,;:()]+){0,3}\\s+(?:${EN_AUXILIARY})\\s+(?:${EN_NEGATION})${WORD_EDGE}(?!\\s+(?:${EN_NO_NEGATION})${WORD_EDGE})`,
    'iu',
  ),
};

const EN_LINK_PHRASES: Record<StoryGuideLinkType, { a: string; b: string }> = {
  argues_against: { a: 'Argues against {name}.', b: 'Argued against by {name}.' },
  builds_on: { a: 'Builds on {name}.', b: 'Built on by {name}.' },
  influenced: { a: 'Influenced {name}.', b: 'Influenced by {name}.' },
  wrote: { a: 'Wrote {name}.', b: 'Written by {name}.' },
  founded: { a: 'Founded {name}.', b: 'Founded by {name}.' },
  defines: { a: 'Defines {name}.', b: 'Defined by {name}.' },
  example_of: { a: 'An example of {name}.', b: 'An example of it: {name}.' },
  part_of: { a: 'Part of {name}.', b: 'Includes {name}.' },
  contrasts_with: { a: 'Contrasted with {name}.', b: 'Contrasted with {name}.' },
};

const EN_VAGUE_LINE = cue('already|previously|aforesaid|aforementioned|above-mentioned|a certain|a specific');

const TERM_WORD = `[\\p{L}\\p{N}][\\p{L}\\p{N}'\u2019-]*`;
const QUOTED_PHRASE = new RegExp(`["\u201C\u2018\u00AB]\\s*(${TERM_WORD}(?: ${TERM_WORD}){0,5})\\s*["\u201D\u2019\u00BB]`, 'gu');

const cache = new Map<string, NonFictionLexicon>();

/**
 * The lexicon for a book's language. A book with no language is read as English, as the story
 * lexicon reads it; any other language gets no cue words, whichever story lexicon stands in for it.
 */
export function nonFictionLexicon(language: string | null | undefined): NonFictionLexicon {
  const key = language || 'en';
  let lexicon = cache.get(key);
  if (!lexicon) {
    const story = storyLexicon(language);
    const supported = key === 'en';
    lexicon = {
      language: key,
      supported,
      story,
      definitionCue: supported
        ? new RegExp(`${WORD_EDGE}(?:${EN_DEFINITION_CUE})\\s+["\u201C\u2018]?(${TERM_WORD}(?: ${TERM_WORD}){0,5})`, 'giu')
        : null,
      quotedPhrase: QUOTED_PHRASE,
      termBreak: new Set(supported ? EN_TERM_BREAK : []),
      termStop: new Set([...story.pronouns, ...story.calendar, ...story.connectives, ...(supported ? EN_CONNECTIVES : [])]),
      nameEndings: supported ? EN_NAME_ENDINGS : '',
      tieCues: supported ? EN_TIE_CUES : {},
      linkCues: supported ? EN_LINK_CUES : {},
      linkStructures: supported ? EN_LINK_STRUCTURES : {},
      cueDenied: supported ? EN_CUE_DENIED : null,
      linkPhrases: supported ? EN_LINK_PHRASES : {},
      vagueLine: supported ? EN_VAGUE_LINE : null,
    };
    cache.set(key, lexicon);
  }
  return lexicon;
}
