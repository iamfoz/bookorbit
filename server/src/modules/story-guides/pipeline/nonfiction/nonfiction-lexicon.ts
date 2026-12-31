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
  /**
   * Per link type, wordings that say in so many words how the two ends stand, marked as in
   * `linkStructures`, unless `linkDoubted` or `cueDenied` speaks against them. A group `holds` marks
   * one that a vessel and what is in it share with a whole and its part.
   */
  linkStated: Partial<Record<StoryGuideLinkType, readonly RegExp[]>>;
  /** Per link type, words in the clause of a `linkStated` wording, or after it, that make it a guess, a report or a question. */
  linkDoubted: Partial<Record<StoryGuideLinkType, { before: RegExp; after: RegExp }>>;
  /**
   * Whether the words just before a cue deny it, whether the words just after it do, and whether a
   * clause up to the cue does, with what parts a clause and what stands aside in one; null without cue words.
   */
  cueDenied: { before: RegExp; after: RegExp; within: RegExp; clause: RegExp; aside: RegExp } | null;
  /** Per link type, how an entry's own text may state a checked link, with `{name}` for the other end: `a` on the side of a, `b` on the side of b. */
  linkPhrases: Partial<Record<StoryGuideLinkType, { a: string; b: string }>>;
  /** What shows a tie by where its two ends stand in a sentence, marked as `LINK_END_A` and `LINK_END_B`. A tie of family is shown only so. */
  tieStructures: Partial<Record<StoryGuideNonFictionTieType, readonly RegExp[]>>;
  /** What shows a tie to run from b to a, marked as in `tieStructures`; read only where no structure states it from a to b. */
  tieReversed: Partial<Record<StoryGuideNonFictionTieType, readonly RegExp[]>>;
  /** What shows whom "he" or "she" stands for; null without cue words, where no pronoun is read. */
  persons: NonFictionPersonWords | null;
  /** What shows that the cue of a link is not said of its two ends; null without cue words. */
  linkMisread: NonFictionLinkMisread | null;
  /** Words of someone who speaks of themselves or to another; null without cue words. */
  addressed: RegExp | null;
  /** Words that tell a reader nothing in a line, because they point at something the line does not hold; null without cue words. */
  vagueLine: RegExp | null;
}

export interface NonFictionPersonWords {
  /** Each pronoun, as group `subject` or `possessive`; read over the text as written. */
  he: RegExp;
  she: RegExp;
  /** Titles and words of kin that tell a man or a woman, right before a name. */
  man: RegExp;
  woman: RegExp;
  /** Someone spoken of without a name whom the pronoun could stand for. */
  someMan: RegExp;
  someWoman: RegExp;
  /** "Him" and "her" as an object: right after a name, in the same stretch of words, someone else. */
  him: RegExp;
  her: RegExp;
  /** At the end of the text before a name: a word for someone that is that same person ("a man called"). */
  sameBefore: RegExp;
  /** At the start of the text after a name: what the name's own aside or predicate calls that person ("was a merchant"). */
  sameAfter: RegExp;
  /** At the end of the text before a surname, and the start of the text after it, where it only tells which thing is meant ("the Marsh papers"). */
  attribute: { before: RegExp; after: RegExp };
  /** Someone who speaks of themselves or to another, so that "he" may be whom they speak of. */
  speaker: RegExp;
  /** Words before or in a statement that make it a guess, a report or a likeness. */
  doubted: RegExp;
  /** Words after a statement that do so ("or so it was said"). */
  doubtedAfter: RegExp;
}

/** Each is read over a stretch in which `LINK_END_A` and `LINK_END_B` stand for the ends. */
export interface NonFictionLinkMisread {
  /** Whom a writing is said to be by, as group `who`. */
  writtenBy: RegExp;
  /** The title of b with whom it is by, as group `who`. */
  titleBy: RegExp;
  /** That a wrote something, whoever else is named. */
  wroteIt: RegExp;
  /** Words of war, and those that show an argument in spite of them. */
  warfare: RegExp;
  argument: RegExp;
  /** A contrast said to be between two things, which are in group `pair`. */
  contrastOf: RegExp;
  /** What two things are told apart ("distinguish X from Y"), in group `pair`; and what something is said to differ from, in group `other`. */
  contrastApart: RegExp;
  contrastFrom: RegExp;
  /** Words that set two things apart wherever they stand near them, unlike "a different way of" or "driven against". */
  contrastSure: RegExp;
  /** What parts the two of a pair. */
  pairJoin: RegExp;
  /** The end that "a kind of", "an example of" and the like is said of, by its mark. */
  kindOf: { a: RegExp; b: RegExp };
  /** One thing put together with another, which makes neither a part of the other. */
  joined: RegExp;
  /** The word for a contrast where what it is between is not said ("the distinction corresponds to"). */
  contrastAlone: RegExp;
  /** A word in that pair that points at something named before. */
  pointsBack: RegExp;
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
const EN_CALL_AFTER = 'in|on|at|by|for|from|to|with|of|upon|under|after|before|through';
/** "We call this slip.": the name closes the clause, unlike "They call this meeting to order". */
const EN_CALLED_LAST = `(?=(?:\\s+(?!(?:${EN_CALL_AFTER}|into|and|but|or|that|which|who|when|if|is|was)\\s)["\u201C\u2018]?[\\p{L}'\u2019-]+){1,5}["\u201D\u2019]?\\s*(?:[.,;:!?)\u2014]|$))`;
const EN_DEFINITION_CUE =
  'called|termed|named|known as|defined as|described as|referred to as|spoken of as|understood as|the term|the word|the phrase|the name of|' +
  'the doctrine of|the principle of|the concept of|the idea of|the notion of|the theory of|the law of|by the name of|what is meant by|mean by|meant by|' +
  // "which we call X", "they call it X"; "call upon", "call for", "call attention to" and "call it a day" name nothing.
  `(?:(?<!(?:${EN_CALL_AFTER})\\s+)(?:which|what|whom)\\s+(?:(?!(?:to|will|would|did|not|is|was|it)\\s)[\\p{L}'-]+\\s+){1,4}call|` +
  `(?:we|they|I|you|people|men)\\s+(?:(?:\\p{L}+ly|now|still|often|also)\\s+)?call\\s+(?:it|this|that|them|these|those)(?!\\s+an?\\s)${EN_CALLED_LAST})` +
  `(?!\\s+(?:up|upon|on|out|for|forth|in|into|to|at|off|back|down|over|away|together|attention|witness(?:es)?|names|it|this|that|them|these|those|him|her|me|us|you)(?!\\p{L}))`;

const EN_NAME_ENDINGS = "'s|s|es";

/** Structures whose words are read as written, so that a capital shows a name; each end is the whole of a name, never "{b}'s". */
function namedStructures(templates: readonly string[], symmetric = false): RegExp[] {
  const whole = (template: string) => template.replace(/(\{[ab]\})(?!'s)/gu, "$1(?!'s)");
  const build = (template: string, a: string, b: string) => new RegExp(whole(template).replaceAll('{a}', a).replaceAll('{b}', b), 'u');
  return templates.flatMap((template) => [build(template, LINK_END_A, LINK_END_B), ...(symmetric ? [build(template, LINK_END_B, LINK_END_A)] : [])]);
}

function eitherCase(pattern: string): string {
  return pattern.replace(/(?<=[(|])\p{Ll}(?=\p{Ll}{2,})/gu, (letter) => `[${letter.toUpperCase()}${letter}]`);
}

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
  parent_of: cue('sons?|daughters?|child(?:ren)?|father|mother'),
  spouse_of: cue('wife|husband|widow(?:er)?|married'),
  sibling_of: cue('brothers?|sisters?'),
  betrothed_to: cue('betrothed|affianced|engaged'),
};

const EN_FAMILY_NAMED = '(?:(?:called|named)\\s+)?[\'"\u2018\u201C]?(?:the\\s+)?';
/** After "his wife, " a name is hers only where it closes: in "after losing his wife, Hugh left" it starts the next clause. */
const EN_NAME_CLOSES = '(?=[\'"\u2019\u201D]?\\s*(?:[,.;:!)\\]]|--|$))';
const EN_LAST_LISTED = '(?<=(?<!\\p{L})and\\s+[^\\s,]*)';
const EN_FAMILY_WORDS =
  `(?:(?!(?:of|to|and|or|with|for|by|in|not|never|no|nearly|almost|would|might|had|adopted|step|foster|god|alleged|supposed|reputed|putative|pretended|so-called|spiritual|intellectual|honorary|like)${WORD_EDGE})` +
  '\\p{Ll}[\\p{Ll}-]*\\s+)';
/** The end of a word of kin: "son-in-law" and "son's friend" are someone else. */
const EN_KIN_EDGE = "(?!\\p{L}|-|['\u2019]s)";
interface EnKin {
  one: string;
  many: string;
}
const EN_CHILD: EnKin = { one: '(?:son|daughter|child)', many: '(?:sons|daughters|children)' };
const EN_PARENT: EnKin = { one: '(?:father|mother)', many: 'parents' };
const EN_SPOUSE: EnKin = { one: '(?:wife|husband|widow|widower)', many: '(?:wives|husbands)' };
const EN_SIBLING: EnKin = { one: '(?:brother|sister)', many: '(?:brothers|sisters)' };
const EN_BETROTHED = '(?:betrothed|affianced|engaged)(?![\\p{L}-])';
/** Other names of a list before the one a structure asks for: "Hugh, Gilbert and ". */
const EN_LISTED = "(?:\\p{Lu}[\\p{L}'-]*(?:\\s+\\p{Lu}[\\p{L}'-]*)?(?:,\\s*(?:and\\s+)?|\\s+and\\s+)){0,6}";
/** Words of kin and the name after them: a single relative is the very next name, several may be a list. */
const relativeNamed = ({ one, many }: EnKin, name: string) =>
  `(?:(?:${one}${EN_KIN_EDGE}|${many}${EN_KIN_EDGE})\\s+${EN_FAMILY_NAMED}${name}|${one}${EN_KIN_EDGE}${EN_AND_HEIR},\\s+${EN_FAMILY_NAMED}${name}${EN_NAME_CLOSES}|` +
  `${many}${EN_KIN_EDGE}[,\\s]+${EN_FAMILY_NAMED}${EN_LISTED}(?:${EN_LAST_LISTED}${name}|${name}(?:${EN_NAME_CLOSES}|(?=\\s+and\\s))))`;
/** The words between a name and a word of kin, none of which makes the kinship a guess. */
const EN_SURE_WORDS = `(?:(?!(?:perhaps|maybe|probably|possibly|presumably|apparently|seemingly|doubtless|conjecturally)${WORD_EDGE})${EN_FAMILY_WORDS})`;
/** "Son and heir". */
const EN_AND_HEIR = '(?:\\s+and\\s+(?:sole\\s+)?heir(?:ess)?)?';
/** Someone a sentence speaks of without a name, for whom "his" could stand. */
const EN_SOMEONE = `(?<!\\p{L})(?:king|queen|prince|princess|emperor|empress|duke|duchess|earl|count|baron|lord|lady|knight|pope|priest|monk|nun|man|woman|boy|girl|friend|neighbour|neighbor|master|mistress|patron|rival|son|daughter|father|mother|wife|husband|brother|sister|uncle|aunt|cousin|nephew|niece|bishop|abbot|captain|governor|servant|merchant)s?(?!\\p{L})`;
/** From a name to "his" or "her" with nobody between that it could stand for, but for what the name's own aside holds. */
const EN_WHOSE =
  `(?:,\\s+(?:a|an|the|then|now|once)\\s[^,.;!?]{1,50},)?(?:\\s+and|(?<!(?<!\\p{L})(?:[Hh]e|[Ss]he)(?!\\p{L})[^.;!?]{0,200})(?<whose>(?:(?!${EN_SOMEONE}|(?<!\\p{L})and\\s+(?:his|her)\\s)[^\\p{Lu}.;!?]){0,80}?))` +
  '\\s*(?<!\\p{L})(?:his|her)\\s+[\'"\u2018\u201C]?';

const relativeOf = (kin: EnKin, first: string, second: string) => [
  `${first}'s\\s+${EN_SURE_WORDS}{0,3}${relativeNamed(kin, second)}`,
  `${second}(?:,|\\s+(?:is|was))\\s+(?:${first}'s\\s+${EN_SURE_WORDS}{0,3}${kin.one}${EN_KIN_EDGE}|${EN_SURE_WORDS}{0,4}${kin.one}${EN_AND_HEIR}\\s+of\\s+(?:the\\s+)?${first})`,
  `${first}${EN_WHOSE}${EN_SURE_WORDS}{0,3}${relativeNamed(kin, second)}`,
];

const EN_OFFICE =
  '(?:archbishop|bishop|abbot|abbess|prior|prioress|dean|canon|chaplain|recorder|notary|secretary|clerk|steward|bailiff|agent|factor|apprentice|servant|squire|' +
  'lieutenant|captain|commander|professor|lecturer|librarian|physician|surgeon|ambassador|envoy|legate|minister|chancellor|treasurer|governor|mayor|sheriff|' +
  'editor|curator|director|manager|assistant|assistants)(?![\\p{L}-])';
/** "Ambassador to France" serves another country than France. */
const EN_SENT_TO = '(?:ambassador|envoy|legate|minister)';
const EN_TRADE =
  '(?:citizen|merchant|clothier|mercer|draper|weaver|farmer|burgess|resident|inhabitant|dealer|banker|printer|bookseller|baker|brewer|butcher|smith|carpenter|mason)(?:s(?=,)|(?![\\p{L}-]))';
/** "The conquest by Hugh Marsh of Leeds": what follows "of" belongs to another word. */
const EN_NOT_BY = '(?<!(?<!\\p{L})by\\s+(?:\\p{L}+\\.?\\s+)?)';
const EN_ARTICLES_AND = `(?:(?:a|an|the|then|later|formerly|once|now)\\s+){0,2}${EN_FAMILY_WORDS}{0,2}`;

/** "Had a wife called Bess and three children": the children are those of the one who had both. */
const EN_AND_A_SPOUSE = `(?:an?\\s+${EN_FAMILY_WORDS}{0,2}${EN_SPOUSE.one}${EN_KIN_EDGE},?\\s+${EN_FAMILY_NAMED}(?:\\p{Lu}[\\p{L}'-]*,?\\s+){1,3}and\\s+)?`;

const EN_TIE_STRUCTURES: Partial<Record<StoryGuideNonFictionTieType, readonly RegExp[]>> = {
  parent_of: namedStructures([
    ...relativeOf(EN_CHILD, '{a}', '{b}'),
    ...relativeOf(EN_PARENT, '{b}', '{a}'),
    `{a}(?:\\s+and\\s+(?:the\\s+)?(?:\\p{Lu}\\S*\\s*){1,4})?\\s+(?:(?:certainly|also|already|then|now)\\s+)?(?:had|has)\\s+${EN_AND_A_SPOUSE}${EN_FAMILY_WORDS}{1,4}` +
      `(?:${EN_CHILD.many},\\s+${EN_LISTED}${EN_FAMILY_WORDS}{1,3}){0,3}${relativeNamed(EN_CHILD, '{b}')}`,
  ]),
  spouse_of: namedStructures(
    [
      ...relativeOf(EN_SPOUSE, '{a}', '{b}'),
      `{a},?\\s+(?:who\\s+)?${EN_FAMILY_WORDS}?married\\s+(?!to\\s)${EN_FAMILY_WORDS}{0,5}{b}(?!\\s+(?:to\\s|and\\s+\\p{Lu}))`,
      `{a}\\s+(?:is|was)\\s+married\\s+to\\s+${EN_FAMILY_WORDS}{0,3}{b}`,
      `{a}\\s+(?:had|has)\\s+a\\s+${EN_FAMILY_WORDS}{0,2}${relativeNamed(EN_SPOUSE, '{b}')}`,
    ],
    true,
  ),
  sibling_of: namedStructures(
    [...relativeOf(EN_SIBLING, '{a}', '{b}'), `(?<!(?:his|her|their|'s)\\s+(?:\\p{Ll}+\\s+)?)(?<!\\p{L})(?:brothers|sisters)\\s+{a}\\s+and\\s+{b}`],
    true,
  ),
  betrothed_to: namedStructures(
    [
      `{a}\\s+(?:is|was|had\\s+been)\\s+${EN_BETROTHED}\\s+to\\s+${EN_FAMILY_WORDS}{0,3}{b}`,
      `{a}(?:,|\\s+(?:is|was))\\s+{b}'s\\s+${EN_FAMILY_WORDS}{0,2}${EN_BETROTHED}\\s+(?:bride|wife|husband)`,
    ],
    true,
  ),
  works_for: namedStructures([
    `{a}(?:,|\\s+(?:is|was|became))\\s+${EN_ARTICLES_AND}${eitherCase(EN_OFFICE)}(?:\\s+and\\s+\\p{Ll}+)?\\s+(?:of|(?<!${eitherCase(EN_SENT_TO)}\\s+)(?:to|at)|for)\\s+(?:the\\s+)?{b}`,
    `{a}(?:,|\\s+(?:is|was|became))\\s+{b}'s\\s+${EN_FAMILY_WORDS}{0,3}${EN_OFFICE}`,
    `{b}'s\\s+${EN_FAMILY_WORDS}{0,3}${EN_OFFICE}[,\\s]+${EN_LISTED}{a}`,
  ]),
  lives_at: namedStructures([
    `${EN_NOT_BY}{a}\\s+of\\s+{b}`,
    `{a},\\s+${EN_ARTICLES_AND}(?:${EN_TRADE}\\s+and\\s+)?${EN_TRADE},?\\s+(?:of|in)\\s+{b}`,
    `{a},\\s+(?:a|an|the)\\s+{b}\\s+${EN_FAMILY_WORDS}{0,2}${EN_TRADE}`,
    `{b}\\s+${EN_FAMILY_WORDS}{0,2}${EN_TRADE},\\s+${EN_LISTED}{a}`,
  ]),
  member_of: namedStructures([
    `${EN_NOT_BY}{a}\\s+of\\s+the\\s+{b}`,
    `(?<!\\p{L})(?:those|these|other|two|three|four|five)\\s+(?:other\\s+)?{b},\\s+${EN_LISTED}{a}`,
  ]),
};

const EN_LEARNER = '(?:pupil|student|disciple|apprentice)s?';
const EN_TEACHER = '(?:teacher|tutor|mentor|instructor|master)s?';
const EN_HIRED = '(?:employed|hired|appointed|engaged)';

const EN_MAN =
  'sir|lord|king|prince|emperor|duke|earl|count|baron|father|son|brother|husband|widower|uncle|nephew|grandfather|mr|monsieur|pope|abbot|friar';
const EN_WOMAN =
  'dame|lady|queen|princess|empress|duchess|countess|baroness|mother|daughter|sister|wife|widow|aunt|niece|grandmother|mrs|miss|ms|mistress|madam|madame|mademoiselle|abbess|prioress|nun';
const EN_ANYONE =
  'person|child|baby|friend|neighbou?r|cousin|patron|rival|servant|agent|clerk|steward|doctor|physician|lawyer|judge|writer|author|poet|painter|scholar|teacher|pupil|' +
  'student|apprentice|prisoner|colleague|partner|companion|visitor|guest|leader|ruler|heir|successor|predecessor|predecessors|parent|biographer|editor|critic|orphan|stranger';
const EN_ANY_MAN =
  'man|boy|lad|youth|gentleman|knight|priest|monk|bishop|archbishop|captain|governor|merchant|master|farmer|miller|soldier|sailor|general|officer|minister|' +
  'ambassador|envoy|bridegroom|stepson|stepfather|godfather|godson|tutor|professor|president|chancellor|secretary|sultan|tsar|khan';
const EN_ANY_WOMAN = 'woman|girl|maid|bride|stepdaughter|stepmother|godmother|goddaughter|hostess|widow';
/** "A tailor", "the old printer": someone by what they do, told by the ending of the word. */
const EN_DOER =
  '(?<=(?<!\\p{L})(?:an?|the|this|that|another|one|some|certain)\\s+(?:\\p{Ll}+\\s+)?)' +
  '(?!(?:letter|river|manor|number|power|order|matter|winter|summer|quarter|paper|chapter|corner|border|tower|water|silver|copper|chamber|dinner|supper|offer|other|former|latter|' +
  'greater|larger|longer|shorter|higher|lower|upper|better|further|inner|outer|later|earlier|older|younger|elder|whether|never|ever|over|under|after|her|error|terror|floor|door|' +
  'harbor|honor|labor|favor|color|minor|major|moor|center|theater|member|charter|register|matter|answer|character|danger|anger|finger|shoulder|murder|disorder|weather|affair)(?!\\p{L}))' +
  '\\p{Ll}{3,}(?:er|or|ist|smith|wright|man)';
const EN_SOMEONE_NOUN = `(?:${EN_MAN}|${EN_WOMAN}|${EN_ANYONE}|${EN_ANY_MAN}|${EN_ANY_WOMAN}|${EN_DOER})`;
const EN_PERSONS: NonFictionPersonWords = {
  he: /(?<!\p{L})(?:(?<subject>[Hh]e)|(?<possessive>[Hh]is))(?!\p{L}|['\u2019]\p{L})/gu,
  she: /(?<!\p{L})(?:(?<subject>[Ss]he)|(?<possessive>[Hh]er))(?!\p{L}|['\u2019]\p{L})/gu,
  man: new RegExp(`(?<!\\p{L})(?:${EN_MAN})\\.?,?\\s*$`, 'iu'),
  woman: new RegExp(`(?<!\\p{L})(?:${EN_WOMAN})\\.?,?\\s*$`, 'iu'),
  someMan: new RegExp(`(?<![\\p{L}-])(?:${EN_MAN}|${EN_ANYONE}|${EN_ANY_MAN}|${EN_DOER})(?!\\p{L})`, 'giu'),
  someWoman: new RegExp(`(?<![\\p{L}-])(?:${EN_WOMAN}|${EN_ANYONE}|${EN_ANY_WOMAN}|${EN_DOER})(?!\\p{L})`, 'giu'),
  him: /^[^,;:.!?]*(?<!\p{L})him(?!\p{L})/iu,
  her: /^[^,;:.!?]*(?<!\p{L})her(?=\s*(?:[,;:.!?)]|$)|\s+(?:and|or|to|in|at|with|for|by|on|from|as|that|an?|the)(?!\p{L}))/iu,
  sameBefore: new RegExp(`(?<!\\p{L})${EN_SOMEONE_NOUN},?\\s+(?:(?:called|named)\\s+)?['"\u2018\u201C]?$`, 'iu'),
  sameAfter: new RegExp(`^(?:,|\\s+(?:is|was|became))\\s+(?:an?|the|then|now|once)\\s[^,.;:!?]{0,50}?(?<!\\p{L})${EN_SOMEONE_NOUN}(?!\\p{L})`, 'iu'),
  attribute: { before: /(?<!\p{L})[Tt]he\s+$/u, after: /^\s+\p{Ll}/u },
  speaker: /(?<!\p{L})(?:me|[Mm]y|[Yy]ou|[Yy]our|[Tt]hy|thee|(?<!\p{Lu}[\p{L}'\u2019-]*\s+)I)(?!\p{L})/u,
  doubted:
    /(?<!\p{L})(?:perhaps|probably|possibly|maybe|presumably|doubtless|apparently|seem(?:s|ed)?|may|might|could|would|if|whether|unless|said\s+to|believed|thought|supposed(?:ly)?|suspected|claim(?:s|ed)?|pretend(?:s|ed)?|wish(?:es|ed)?|hope[ds]?|allege[ds]?|allegedly|reputed(?:ly)?|rumou?r(?:s|ed)?|legend|gossip|dream(?:s|t|ed)?|fancied|like|than|as\s+though)(?!\p{L})/iu,
  doubtedAfter:
    /(?<!\p{L})(?:(?:it|as)\s+(?:is|was|has\s+been)\s+(?:\p{L}+ly\s+)?(?:said|told|rumou?red|believed|thought|supposed|alleged|claimed|reported)|(?:they|people|some|many|men)\s+(?:say|said|believed?|thought|claim(?:ed)?)|according\s+to)(?!\p{L})|,\s*(?:perhaps|probably|possibly|apparently|supposedly|allegedly)\s*(?:[,.;:!?]|$)/iu,
};

const EN_TIE_REVERSED: Partial<Record<StoryGuideNonFictionTieType, readonly RegExp[]>> = {
  works_for: structures([
    `{a}'s\\s+(?:[\\p{L}-]+\\s+){0,3}(?:service|employ|employment|staff|${EN_OFFICE}|servants?|clerks?|agents?)${WORD_EDGE}(?!\\s+(?:with|to|under|for|at|of)\\s)`,
    `${WORD_EDGE}(?:service|employ|employment|staff|servants?|${EN_OFFICE})\\s+(?:of|to)\\s+(?:the\\s+)?{a}`,
    `${WORD_EDGE}(?:serv(?:e|es|ed|ing)|work(?:s|ed|ing)?\\s+(?:for|under))\\s+(?:the\\s+)?(?:[\\p{L}-]+\\s+)?{a}`,
    `{a}\\s+(?:had\\s+|has\\s+)?${EN_HIRED}\\s+(?:[\\p{L}-]+\\s+){0,3}{b}`,
    `{b}\\s+(?:is|was|had\\s+been)\\s+${EN_HIRED}\\s+(?:[\\p{L}-]+\\s+){0,4}by\\s+(?:[\\p{L}-]+\\s+){0,2}{a}`,
  ]),
  teaches: structures([
    `{a}(?:,|\\s+(?:is|was|became|had\\s+been))\\s+(?:[\\p{L}-]+\\s+){0,3}${EN_LEARNER}\\s+of\\s+(?:[\\p{L}-]+\\s+){0,2}{b}`,
    `{b}'s\\s+(?:[\\p{L}-]+\\s+){0,2}${EN_LEARNER}[,\\s]+{a}`,
    `{a}(?:,|\\s+(?:is|was|became|had\\s+been))\\s+{b}'s\\s+(?:[\\p{L}-]+\\s+){0,2}${EN_LEARNER}`,
    `{b}\\s+(?:had\\s+)?(?:taught|tutored|instructed)\\s+(?:[\\p{L}-]+\\s+){0,2}{a}`,
    `{a}\\s+(?:is|was|had\\s+been)\\s+(?:taught|tutored|instructed)\\s+(?:[\\p{L}-]+\\s+){0,3}by\\s+(?:[\\p{L}-]+\\s+){0,2}{b}`,
    `{a}'s\\s+(?:[\\p{L}-]+\\s+){0,2}${EN_TEACHER}[,\\s]+{b}`,
    `{b}(?:,|\\s+(?:is|was|became|had\\s+been))\\s+(?:[\\p{L}-]+\\s+){0,3}${EN_TEACHER}\\s+(?:of|to)\\s+(?:[\\p{L}-]+\\s+){0,2}{a}`,
  ]),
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
    `(?<![\\d\u00BC-\u00BE\u2150-\u215E]\\s*)(?:parts?|branch(?:es)?|elements?|components?|divisions?|departments?|portions?|aspects?|subsets?)(?:\\s+and\\s+\\p{L}+)?\\s+of|belong${W}`,
  ),
  contrasts_with: cue(
    `contrast${W}|opposed|opposite|opposition|unlike|whereas|distinct${W}|distinguish${W}|differ${W}|versus|rather than|against|` +
      `instead of|struggl${W}|antagonis${W}|conflict${W}|tension|incompatib${W}|at variance`,
  ),
};

const EN_PREPOSITIONS = 'of|on|upon|to|against|about|from|with|in|at|for|by|over|after|before|between|among|under';
/** "my son", "your servant": someone says it to someone. Not "the US", "Henry I" or "the mine". */
const EN_ADDRESSED = new RegExp(
  `${WORD_EDGE}(?:me|us|[Mm]y|[Ww]e|[Oo]ur|[Yy]ou|[Yy]our|[Tt]hy|thee|(?<!\\p{Lu}[\\p{L}'\u2019-]*\\s+)I)${WORD_EDGE}`,
  'u',
);
const EN_NO_CONTRAST = 'only|merely|just|simply|solely|alone|also|even';
const EN_WRITING =
  'books?|works?|essays?|treatises?|papers?|articles?|volumes?|poems?|pamphlets?|tracts?|dialogues?|stud(?:y|ies)|lectures?|memoirs?';

const EN_WRITTEN = 'written|composed|penned|drafted|authored';
const EN_CONTRAST_NOUN = '(?:contrast|opposition|distinction|difference|struggle|conflict|antagonism|tension)s?';
/** The second of two things told apart, up to what is said of them. */
const EN_LAST_OF_PAIR = `(?:(?!(?:is|are|was|were|has|have|had|in|by|as|for|with|when|where|while|which)${WORD_EDGE})[^\\s.;:!?\u2013\u2014]+\\s*)+`;
/** A word of a list that is no preposition, verb of being, negation or start of a clause. */
const EN_PLAIN =
  `(?!(?:${EN_PREPOSITIONS}|by|into|than|as|like|and|or|but|except|save|without|not|no|none|nothing|never|neither|nor|hardly|scarcely|that|which|who|whom|whose|what|when|where|while|if|because|` +
  `is|are|was|were|be|been|being|has|have|had|do|does|did|may|might|can|could|will|would|shall|should|must|it|they|we|you|he|she|I)${WORD_EDGE})[\\p{L}][\\p{L}'-]*`;
const EN_THIS_OR_A = '(?:an?|the|this|that|these|those|some)';
/** Not "such as this kind of A", which gives A as the example, nor "in the case of A", which only turns to it. */
const EN_KIND_OF =
  `${WORD_EDGE}(?<!${WORD_EDGE}(?:such\\s+as|namely,?|for\\s+(?:example|instance),?)\\s+(?:${EN_THIS_OR_A}\\s+)?)` +
  `(?:kinds?|forms?|sorts?|types?|species|examples?|instances?|(?<!${WORD_EDGE}in\\s+(?:${EN_THIS_OR_A}\\s+)?)cases?)\\s+of\\s+(?:${EN_PLAIN}\\s+){0,2}`;
const EN_LINK_MISREAD: NonFictionLinkMisread = {
  writtenBy: new RegExp(
    `${WORD_EDGE}(?:${EN_WRITTEN}|${EN_WRITING})\\s+(?:(?!by${WORD_EDGE})[\\p{L}\\p{N}'-]+\\s+){0,5}by\\s+(?<who>(?:[^\\s.;:!?]+\\s*){1,8})`,
    'iu',
  ),
  titleBy: new RegExp(`${LINK_END_B},?\\s+(?:(?:is|was|were)\\s+)?(?:(?:${EN_WRITTEN})\\s+)?by\\s+(?<who>(?:[^\\s.;:!?]+\\s*){1,8})`, 'iu'),
  wroteIt: new RegExp(
    `${LINK_END_A},?\\s+(?:(?:who|had|has|himself|herself|also|then|later)\\s+){0,3}(?:wrote|writes|composed|penned|drafted)${WORD_EDGE}`,
    'iu',
  ),
  warfare: cue(
    'campaigns?|wars?|warfare|battles?|expeditions?|sieges?|besieg(?:ed|es|ing)|troops|arm(?:y|ies)|invasions?|invad(?:e|ed|es|ing)|raids?|fleets?|legions?|soldiers?|military',
  ),
  argument: cue(
    `argu${W}|reject${W}|refut${W}|critici[sz]${W}|critique|critics?|den(?:y|ies|ied|ial)|disput${W}|contradict${W}|dissent${W}|disagree${W}|rebut${W}|fallac${W}|mistaken|` +
      `erroneous|wrote|writ(?:es?|ing|ings|ten)|book|essay|pamphlets?|doctrines?|theor(?:y|ies)|opinions?|views?|philosoph${W}|teachings?`,
  ),
  contrastOf: new RegExp(
    `${WORD_EDGE}${EN_CONTRAST_NOUN}\\s+between\\s+(?<pair>[^.;:!?\u2013\u2014]+?\\s(?:and|or)\\s+${EN_LAST_OF_PAIR}|[^.;:!?\u2013\u2014]+)`,
    'iu',
  ),
  contrastApart: new RegExp(
    `${WORD_EDGE}(?:distinguish(?:es|ed|ing)?|discriminat(?:e|es|ed|ing))\\s+(?<pair>[^.;:!?]{1,80}?\\s+from\\s+${EN_LAST_OF_PAIR})`,
    'iu',
  ),
  contrastFrom: new RegExp(`${WORD_EDGE}differ(?:s|ed|ing)?\\s+(?:[^\\s.;:!?]+\\s+){0,6}?from\\s+(?<other>${EN_LAST_OF_PAIR})`, 'iu'),
  contrastSure: cue(`contrast${W}|opposed|opposites?|opposition|unlike|versus|rather than|instead of|antagonis${W}|incompatib${W}|at variance`),
  pairJoin: /\s+(?:and|from)\s+/iu,
  kindOf: { a: new RegExp(EN_KIND_OF + LINK_END_A, 'iu'), b: new RegExp(EN_KIND_OF + LINK_END_B, 'iu') },
  joined: cue('(?:combined|mixed|united|alloyed|mingled|blended|joined|compounded) (?:together )?with'),
  contrastAlone: new RegExp(`${WORD_EDGE}${EN_CONTRAST_NOUN}${WORD_EDGE}(?!\\s+(?:between|from|to|with)${WORD_EDGE})`, 'giu'),
  pointsBack: cue('each other|one another|it|its|this|that|these|those|them|they|he|she|him|her|former|latter|both|two'),
};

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
      `{a}[^.;!?\u2014]{0,120}?${NOT_NO_MORE}(?:more|less)${WORD_EDGE}[^.;!?\u2014]{0,80}?${WORD_EDGE}than\\s+${GAP(3)}{b}`,
    ],
    true,
  ),
};

const EN_ARTICLE = '(?:the|an?|some|this|that|these|those|its|both|pure|common|ordinary)';
const EN_NUMBER =
  '(?:\\d[\\d.,/]*|[\\d.,]*[\u00BC-\u00BE\u2150-\u215E]|one|two|three|four|five|six|seven|eight|nine|ten|half|several|many|few|equal)';
const EN_UNIT =
  '(?:parts?|pints?|quarts?|gallons?|pounds?|ounces?|grains?|grams?|volumes?|portions?|proportions?|quantit(?:y|ies)|amounts?|measures?|atoms?|molecules?|particles?|layers?|pieces?|' +
  'drops?|traces?|deal|thirds?|fourths?|quarters?|per\\s+cent\\.?|percent|(?:cubic\\s+)?(?:foot|feet|inch(?:es)?))';
const EN_ADVERB =
  '(?:also|always|all|alike|each|itself|themselves|then|therefore|thus|indeed|in\\s+fact|now|too|likewise|only|merely|simply|chiefly|mainly|mostly|largely|principally|essentially|entirely|wholly|' +
  'partly|really|usually|generally|commonly|ordinarily|solely|exclusively)';
const EN_LISTED_WORD = `(?:${EN_PLAIN}|\\d[\\d.,/]*[\u00BC-\u00BE\u2150-\u215E]?|[\u00BC-\u00BE\u2150-\u215E])`;
/** "only 1 pint of", "4 pints, or 4 parts, of", "from 3 to 4 per cent. of", "a great deal of". */
const EN_QUANTITY = `(?:(?:from|about|over|under)\\s+)?(?:\\d[\\d.,/]*\\s+(?:to|or|and)\\s+)?(?:${EN_LISTED_WORD}\\s+){0,4}${EN_UNIT}(?:,?\\s+or\\s+(?:${EN_NUMBER}\\s+)${EN_UNIT})?(?:\\s+by\\s+(?:weight|volume|bulk|measure))?,?\\s+of\\s+`;
const EN_BEFORE_NAME = `(?:${EN_QUANTITY}|as\\s+(?:much|many)\\s+|(?:chiefly|mainly|partly|largely|mostly)\\s+of\\s+)?(?:(?:${EN_ADVERB}|${EN_NUMBER}|${EN_ARTICLE})\\s+){0,3}`;
/** A name that is not the first word of a longer one ("iron wire"), nor its owner. */
const EN_NAME_ENDS =
  `(?!'s)(?=["')\\]]*(?:\\s*(?:[,.;:!?(\\]\u2013\u2014]|--|$)|\\s+(?:and|with|in|by|which|that|as|only|alone|together|combined|united|mixed|at|to|from|when|is|are|was|were|has|have|may|can|will|for|if|on|` +
  `lies?|consists?|appears?)${WORD_EDGE}))`;
/** "a gas called", "one part, known as". */
const EN_GIVEN_NAME = `(?:(?:${EN_LISTED_WORD}\\s+){0,4}${EN_LISTED_WORD}(?<=\\p{L}),?\\s+(?:called|named|termed|known\\s+(?:as|(?:by|under)\\s+the\\s+name\\s+of))\\s+)?`;
/** Up to eight other things of a list, then the one asked for. A word in -s right before it could be a verb with it as its object. */
const listedLast = (name: string) =>
  `(?:(?:${EN_QUANTITY})?(?:${EN_LISTED_WORD}\\s+){0,4}${EN_LISTED_WORD}(?:\\s*,\\s+(?:and\\s+)?|\\s+and\\s+)){0,8}${EN_GIVEN_NAME}${EN_BEFORE_NAME}(?:(?!\\p{L}+(?<!ou)s\\s)${EN_PLAIN}\\s+)?${name}${EN_NAME_ENDS}`;
/** A name that is what the sentence speaks of: "the smoke of X" is not X, though "5 pints of X" and "the nature of X" are; "In X, which" begins with it. */
const asSubject = (name: string) =>
  `(?<!(?<!${WORD_EDGE}(?:${EN_UNIT}|mass|bulk|whole|nature|composition|constitution|structure|analysis|formula),?\\s+)(?<=[\\p{L}\\d,)'"]\\s+)(?<![,;:]\\s+)(?:${EN_PREPOSITIONS}|into|like|than)\\s+(?:${EN_ARTICLE}\\s+)?(?:[\\p{L}'-]+\\s+)?)` +
  `(?<![\\p{L}-])${name}(?!'s)`;
/** What is joined to a thing is not the thing: "X, mixed with Y, contains Z" says nothing of X alone. */
const EN_JOINED_ASIDE =
  '(?![^,.;:!?]*(?<!\\p{L})(?:with|(?:mix|combin|unit|join|dissolv|blend|alloy|fus|melt|compound|diffus|suspend|steep|soak|impregnat|saturat|infus|add|fill|cover|coat|line|burn|heat|treat)(?:ed|ing|t)?(?!\\p{L})))';
/** ", a white powder,", ", dried in the sun," and ", which" between a name and what is said of it; "X that contains" is said only of some X. */
const EN_ASIDE =
  '(?:\\s+\\([^)]{1,60}\\))?(?:,\\s+(?:an?|the|or|like|unlike|' +
  `${EN_JOINED_ASIDE}(?:as|when|at|on|by|\\p{L}+(?:ed|ing)))` +
  '\\s+[^,.;:!?\\u2013\\u2014]{1,80},)?' +
  '(?:(?:,\\s+|\\s*,?\\s*[\\u2013\\u2014]\\s*\\(?|\\s+\\()which)?';
const EN_KIND_OF_THING = `(?:\\s+(?:an?|the)\\s+(?:${EN_PLAIN}\\s+){0,2}${EN_PLAIN},?)?`;
const EN_BE = `(?:\\s+${EN_ADVERB},?)*\\s+(?:is|are|was|were)(?:\\s+${EN_ADVERB})*`;
/** "was found to", "is known to": a finding, unlike "is said to". */
const EN_FOUND_TO = `${EN_BE}\\s+(?:found|shown|proved|proven|known|seen|discovered)\\s+to`;
const EN_MADE_UP = `(?:(?:composed|compounded|made\\s+up)(?:\\s+${EN_ADVERB})?\\s+of|comprised\\s+of)`;
const EN_COMPOUND = '(?:compound|mixture|alloy|amalgam|combination|blend|union)s?';
const EN_PART_NOUN = '(?:parts?|constituents?|components?|ingredients?|elements?|branch(?:es)?|divisions?|departments?|portions?)';
const EN_PARTS = '(?:parts|constituents|components|ingredients|elements|branches|divisions|departments)';
/** Other things named with the first, before what is said of all of them. */
const EN_AND_OTHERS = `(?:(?:\\s*,(?:\\s+and)?|\\s+and)\\s+(?:${EN_ARTICLE}\\s+)?(?:${EN_PLAIN}\\s+)?${EN_PLAIN}){0,6}`;

const EN_WHOLE = asSubject('{b}') + EN_ASIDE;
/** In "X, a part of Y, and Z" and "of W and X, a mixture of Y" the comma may part the things of a list. */
const EN_NOT_LISTED = `(?<!(?:,|${WORD_EDGE}(?:and|or))\\s+(?:${EN_ARTICLE}\\s+)?)`;
const EN_A_PART_OF =
  `(?:(?:an?|the|${EN_NUMBER}|of|${EN_ADVERB})\\s+){0,3}(?:${EN_PLAIN}\\s+){0,2}${EN_PART_NOUN}(?:\\s+and\\s+${EN_PLAIN})?\\s+(?:of|(?<=(?:constituent|component|ingredient|element)s?\\s+)in)\\s+` +
  `(?:${EN_ARTICLE}\\s+)?{b}${EN_NAME_ENDS}`;
/** What makes of a thing in another a part of it: ", forming a part of it". */
const EN_AS_A_PART = `,?\\s+(?:and\\s+)?(?:form|mak|constitut)(?:ing|es|s|ed)?(?:\\s+up)?\\s+(?:${EN_PLAIN}\\s+){0,5}${EN_PART_NOUN}\\s+of\\s+(?:it|them)${WORD_EDGE}`;
const EN_PART_OF_STATED = [
  `${EN_WHOLE}(?:${EN_BE}${EN_KIND_OF_THING}|${EN_FOUND_TO}\\s+be|,(?:\\s+being)?|\\s+as(?:\\s+being)?)\\s+${EN_MADE_UP}\\s+${listedLast('{a}')}`,
  `${EN_WHOLE}(?:(?:\\s+${EN_ADVERB},?)*\\s+(?:consist(?:s|ed)?)|${EN_FOUND_TO}\\s+consist|(?:${EN_BE}${EN_KIND_OF_THING}|,|\\s+as)\\s+consisting)(?:\\s+${EN_ADVERB})?\\s+of\\s+${listedLast('{a}')}`,
  `${EN_WHOLE}(?:(?:\\s+${EN_ADVERB},?)*\\s+(?:compris(?:e|es|ed)|includ(?:e|es|ed))|,\\s+(?:comprising|including))\\s+${listedLast('{a}')}`,
  `(?:${EN_WHOLE}${EN_BE}|${EN_NOT_LISTED}${EN_WHOLE},(?:\\s+being)?)\\s+(?:an?\\s+)?(?:${EN_PLAIN}\\s+){0,2}${EN_COMPOUND}\\s+of\\s+${listedLast('{a}')}`,
  `(?<=(?:^|[;:])\\s*)(?:being\\s+an?\\s+(?:${EN_PLAIN}\\s+){0,2}${EN_PLAIN},?\\s+)?(?:${EN_MADE_UP}|consisting\\s+of)\\s+${listedLast('{a}')}${EN_AND_OTHERS},\\s+(?:${EN_ARTICLE}\\s+)?{b}${EN_NAME_ENDS}`,
  `(?<!${WORD_EDGE}(?:this|that|these|those|my|our|your|his|her|some|few|many|most|certain|any|another|one)\\s+(?:${EN_PLAIN}\\s+)?)${EN_WHOLE}(?<holds>(?:\\s+${EN_ADVERB},?)*\\s+contains?|${EN_FOUND_TO}\\s+contain)` +
    `(?:,?\\s+(?:in|besides|beside|among|with)\\s+[^,.;:!?\\u2013\\u2014]{1,60},)?(?:\\s+not\\s+(?:only|merely))?\\s+${listedLast('{a}')}`,
  `${asSubject('{a}')}(?:,?\\s+(?:which|that))?${EN_BE}\\s+(?<holds>contained)\\s+in\\s+(?:${EN_ARTICLE}\\s+)?{b}${EN_NAME_ENDS}`,
  `${asSubject('{a}')}(?:,?\\s+(?:which|that))?${EN_BE}\\s+(?<holds>contained|present|found)\\s+in\\s+(?:${EN_ARTICLE}\\s+)?{b}${EN_NAME_ENDS}${EN_AS_A_PART}`,
  `${asSubject('{a}')}${EN_AND_OTHERS}${EN_ASIDE}(?:${EN_BE}|(?:\\s+${EN_ADVERB},?)*\\s+(?:becomes?|became|forms?|formed|constitutes?|makes?|made))\\s+${EN_A_PART_OF}`,
  `${EN_NOT_LISTED}${asSubject('{a}')},\\s+${EN_A_PART_OF}(?!,?\\s+(?:and|or)\\s)`,
  `(?:${WORD_EDGE}(?:${EN_PLAIN}\\s+){0,2}${EN_PARTS}\\s+of\\s+(?:${EN_ARTICLE}\\s+)?{b}|{b}'s\\s+(?:${EN_PLAIN}\\s+){0,2}${EN_PARTS}|{b}\\s+(?:has|have|had)\\s+(?:${EN_PLAIN}\\s+){0,3}${EN_PARTS})` +
    `(?:\\s*[:\u2014]|\\s*--|,?\\s+(?:namely|viz\\.),?|\\s+(?:is|are|was|were))\\s*${listedLast('{a}')}`,
];

const EN_THE = `(?:${EN_ARTICLE}\\s+)?`;
/** "widely" and the like, but no word that takes a difference back. */
const EN_IN_FULL = '(?!(?:hardly|scarcely|barely|rarely|seldom|nominally|only)\\s)\\p{L}+ly';
/** ", which burns," or other names between the two of a pair, with no "and" that would end it. */
const EN_WITHIN_PAIR = `(?:,(?:(?!${WORD_EDGE}(?:and|or|but|between|from)${WORD_EDGE})[^.;:!?]){1,80})?,?\\s+`;
const EN_CONTRAST_STATED = [
  `${WORD_EDGE}${EN_CONTRAST_NOUN}\\s+(?:in\\s+(?:${EN_PLAIN}\\s+){1,3})?between\\s+${EN_THE}{a}${EN_NAME_ENDS}${EN_WITHIN_PAIR}and\\s+${EN_THE}{b}(?:${EN_NAME_ENDS}|(?=\\s+or\\s))`,
  `${WORD_EDGE}(?:distinguish|discriminat)(?:e|es|ed|ing)?\\s+between\\s+${EN_THE}{a}${EN_NAME_ENDS}${EN_WITHIN_PAIR}and\\s+${EN_THE}{b}(?:${EN_NAME_ENDS}|(?=\\s+or\\s))`,
  `${WORD_EDGE}(?:distinguish|discriminat)(?:e|es|ed|ing)?\\s+${EN_THE}{a}${EN_NAME_ENDS}${EN_WITHIN_PAIR}from\\s+${EN_THE}{b}${EN_NAME_ENDS}`,
  `${asSubject('{a}')}${EN_ASIDE}(?:\\s+(?:${EN_IN_FULL}|also|thus|then))?\\s+differ(?:s|ed)?(?:\\s+(?:${EN_IN_FULL}|much|widely|altogether|somewhat))?(?:\\s+in\\s+(?:${EN_PLAIN}\\s+){0,3}${EN_PLAIN})?,?\\s+from\\s+${EN_THE}{b}${EN_NAME_ENDS}`,
  `${asSubject('{a}')}${EN_ASIDE}${EN_BE}\\s+(?:an?\\s+)?(?:(?:very|quite|altogether|${EN_IN_FULL})\\s+)?(?:(?:different|distinct)(?:\\s+(?:things?|body|bodies|substances?|matters?))?|distinguished|distinguishable)\\s+from\\s+${EN_THE}{b}${EN_NAME_ENDS}`,
  `${asSubject('{a}')}\\s+and\\s+${EN_THE}{b}\\s+(?:${EN_IN_FULL}\\s+)?differ${WORD_EDGE}`,
];
/** "This, then, is the X" asks nothing, though the verb stands before the name. */
const EN_THIS_THEN = `${WORD_EDGE}(?:this|that|these|those|here|there),\\s+(?:then|therefore|now|too|again|indeed),\\s+`;
const EN_LINK_DOUBTED: NonFictionLexicon['linkDoubted'] = {
  part_of: {
    before: new RegExp(
      `${EN_PERSONS.doubted.source}|${WORD_EDGE}(?:(?:held|holds?|taught|teach(?:es)?|says?|said|opinion|theory|notion|idea)\\s+that|believ${W}|suppos${W}|imagin${W}|fanc(?:y|ied)|assum${W}|assert${W}|` +
        `maintain${W}|suspect${W}|den(?:y|ies|ied)|think${W}|thought|false|untrue|wrong|error|mistak${W}|once|formerly|until|ought|should)${WORD_EDGE}|` +
        `(?:^|[;:,])\\s*(?:(?:and|but|so)\\s+)?(?<!${EN_THIS_THEN})(?:were|was|is|are|does|do|did|had)\\s+(?:${EN_ARTICLE}\\s+)?[${LINK_END_A}${LINK_END_B}](?!\\s*,)`,
      'iu',
    ),
    after: new RegExp(`${EN_PERSONS.doubtedAfter.source}|^[^.!]*\\?`, 'iu'),
  },
  contrasts_with: {
    before: cue('whether|if|unless|any|little|slight|trifling|impossible|unable|fail(?:s|ed)?|difficult|hard|confus\\p{L}*'),
    after: new RegExp(
      `^[^.;:!?]{0,30}${WORD_EDGE}(?:nothing|none|no|not|never|slight|trifling|imaginary|vanish(?:es|ed)?|disappear(?:s|ed)?|ceases?|ceased)${WORD_EDGE}`,
      'iu',
    ),
  },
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
  within: new RegExp(
    `${WORD_EDGE}(?:not|never|cannot|nobody|nothing|none|neither|nor|no|[\\p{L}]+n't)${WORD_EDGE}(?!\\s+(?:${EN_NO_NEGATION}|doubt|but)${WORD_EDGE})`,
    'iu',
  ),
  clause:
    /[;:()\u2013\u2014]|--|[.!?]["')]*(?:\[[^\]\s]*\])+(?=\s)|,?\s+(?:but|whereas|although|though|because)(?=\s)|,\s+(?:and|yet|since|while|whilst|so|for|which|who|where|when)(?=\s)/giu,
  aside:
    /\([^)]*\)|,\s+(?!(?:and|or|nor|but|yet|so|for|which|who|where|when|while|whilst|whereas|although|though|because|since)\s)[^,;:()]{1,80},(?=\s)/giu,
};

/** As `structures`, for wordings read at every place they stand. */
function stated(templates: readonly string[], symmetric = false): RegExp[] {
  return structures(templates, symmetric).map((pattern) => new RegExp(pattern.source, 'giu'));
}

const EN_LINK_STATED: Partial<Record<StoryGuideLinkType, readonly RegExp[]>> = {
  part_of: stated(EN_PART_OF_STATED),
  contrasts_with: stated(EN_CONTRAST_STATED, true),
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
      tieStructures: supported ? EN_TIE_STRUCTURES : {},
      tieReversed: supported ? EN_TIE_REVERSED : {},
      persons: supported ? EN_PERSONS : null,
      linkMisread: supported ? EN_LINK_MISREAD : null,
      addressed: supported ? EN_ADDRESSED : null,
      linkCues: supported ? EN_LINK_CUES : {},
      linkStructures: supported ? EN_LINK_STRUCTURES : {},
      linkStated: supported ? EN_LINK_STATED : {},
      linkDoubted: supported ? EN_LINK_DOUBTED : {},
      cueDenied: supported ? EN_CUE_DENIED : null,
      linkPhrases: supported ? EN_LINK_PHRASES : {},
      vagueLine: supported ? EN_VAGUE_LINE : null,
    };
    cache.set(key, lexicon);
  }
  return lexicon;
}
