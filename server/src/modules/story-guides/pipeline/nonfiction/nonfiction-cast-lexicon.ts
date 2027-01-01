import { WORD_CHAR } from '../name-text';
import type { StoryLexicon } from '../story-lexicon';

/**
 * The words the checks on a non-fiction cast read: which names are fragments, which name a group of
 * people, what marks a term and what makes a quote a definition. Only English has them. A book in
 * another language keeps every check that reads no word and loses the ones that do.
 */
export interface NonFictionCastLexicon {
  language: string;
  /** Whether the language has words of its own. */
  supported: boolean;
  /** "the", "a": stripped from the front of a name. */
  articles: ReadonlySet<string>;
  /** "priori", "fortiori": after an article these make one phrase with it, which keeps the article. */
  articleBound: ReadonlySet<string>;
  /** "a", "an": before a name that ends as a member's does they show a member of a class, not one person. */
  indefiniteArticles: ReadonlySet<string>;
  /** "the", "these", "many": right before a plural name they show a group. Never a word that also stands before one person's name ("both", "all"). */
  pluralDeterminers: ReadonlySet<string>;
  /** "are", "were": after a plural name they show a group. */
  pluralVerbs: ReadonlySet<string>;
  /** "is", "was": after a name they show one person, whatever the name ends in. */
  singularVerbs: ReadonlySet<string>;
  /** "this", "that", "such": a term that starts with one points at something instead of naming it. Never a word of quantity ("no", "all"), which opens names too. */
  determiners: ReadonlySet<string>;
  /** "is", "cannot": a term that holds one is a clause, not a name. */
  finiteVerbs: ReadonlySet<string>;
  /** Words that carry no content of their own. */
  functionWords: ReadonlySet<string>;
  /** "of", "in", "against": the word before the first of them is the head of a term. */
  prepositions: ReadonlySet<string>;
  /** "of": "X of Y" and "Y X" are one term. */
  genitive: ReadonlySet<string>;
  /** "in", "from": before a name they show a place. */
  locatives: ReadonlySet<string>;
  /** "or": joins two wordings of one name ("Civil, or Social Liberty"). */
  alternatives: ReadonlySet<string>;
  /** "on", "of", "the": words a title may drop from its front when it is cited ("Liberty" for "On Liberty"). */
  titleLead: ReadonlySet<string>;
  /** How a plural noun for people ends; null without words. */
  pluralEnding: RegExp | null;
  /** How a noun for a member of a creed, party or people ends ("Unitarian", "Calvinist"); null without words. */
  memberEnding: RegExp | null;
  /** How an adjective made from a place or people ends ("Roman", "French"); null without words. */
  demonymEnding: RegExp | null;
  /** How an adjective ends that names a whole people after "the" ("the French", "the Chinese"); null without words. */
  collectiveEnding: RegExp | null;
  /** How an adjective ends ("social", "heliocentric"); null without words. */
  adjectiveEnding: RegExp | null;
  /** Whether a capital inside a sentence marks a name: false where every noun has one. */
  capitalMarksTerm: boolean;
  /** Words right before a term that mark it as one ("so-called"), matched at the end of the text before it; null without words. */
  termMark: RegExp | null;
  /**
   * Words right before a term with which someone gives it its name ("which we call", "we call this"), matched at the end
   * of the text before it. They name it only where the clause ends with it. Group `bare` is a "what" that says nothing
   * of what the term is. Null without words.
   */
  calling: RegExp | null;
  /** What makes a quote a definition; null without words, where every grounded quote is kept. */
  defining: NonFictionDefiningCues | null;
  /** Whose relative a description says someone is; null without words. */
  kin: NonFictionKinCues | null;
  /** "st", "saint": a first name with one is no person of that first name with a surname. */
  saints: ReadonlySet<string>;
  /** "who", "whose", "in": where a description stops saying what someone is. */
  clauseWords: ReadonlySet<string>;
  /** How a description starts of a thing whose sort a book only lists ("Coin of ...", "Name of ...'s horse"), not explains; null without words. */
  listedThing: RegExp | null;
  /** The same for a sort that is one only where the thing has a name of its own: a "vessel" is a ship or a pot. */
  listedNamedThing: RegExp | null;
  /** "jar", "tubes", "stopper": what only holds, carries or closes something. Never a word that is also a main part of a machine or an object of study ("cylinder", "plate"). */
  vessels: ReadonlySet<string>;
  /** "glass", "tin": what a plain vessel is made of; none of them is a vessel by itself. */
  vesselMaterials: ReadonlySet<string>;
  /** "large", "bent": words that make another name of a vessel no less plain. */
  vesselShapes: ReadonlySet<string>;
  /** What a description says of a titled work: what sort of writing or art it is, or whose; null without words. */
  titledWork: RegExp | null;
  /** Right after a title, who it is by; null without words. */
  titleBy: RegExp | null;
  /** How a description gives another name of its entry ("also called"), with all after it as group 1; null without words. */
  alsoCalled: RegExp | null;
  /** A name in the form of a label of a figure ("Fig. 3", "Plate IV"), not of what it shows; null without words. */
  figureLabel: RegExp | null;
  /** Such a name that can also be a thing's own ("Plate 43", an etching): only how the book uses it tells. */
  figureOrThing: RegExp | null;
  /** What stands before or after a label where a text only points at the figure ("see", "shows"); null without words. */
  figurePointer: { before: RegExp; after: RegExp } | null;
  /** What makes a short line of capitalised words a printer's or publisher's line; null without words. */
  imprint: NonFictionImprintCues | null;
  /** Other forms of a title and the form the story lexicon knows: "prof" is "professor". */
  titleForms: ReadonlyMap<string, string>;
  /** "professors": before a list of people, and no title of the one it stands beside. */
  pluralTitles: ReadonlySet<string>;
  /** The ending of a possessive ("'s"), by which two wordings of one term may differ; null without words. */
  possessive: RegExp | null;
  /** The ending that makes a regular plural, taken off to compare two wordings; null without words. */
  regularPlural: RegExp | null;
  /** "works", "arms": plurals that mean something else than their singular, or belong to two words. */
  ownPlurals: ReadonlySet<string>;
}

/** Each is tested on a whole line. */
export interface NonFictionImprintCues {
  /** The line has only capitalised words, numbers and small words, as no sentence has. */
  plain: RegExp;
  /** It opens with who printed or published the book, or where. */
  made: RegExp;
  /** It also says by whom or when: "Printed in" a town alone can be a heading. */
  sure: RegExp;
  /** It opens with the name of a firm and goes on with its places. */
  firm: RegExp;
}

/** Both patterns name their groups `holder`, the person whose relative it is, and `relation`. */
export interface NonFictionKinCues {
  /** "Marsh's little daughter". */
  possessive: RegExp;
  /** "son of Martin Hale". */
  of: RegExp;
  /** Relations that say the same: "widow" is "wife". */
  same: ReadonlyMap<string, string>;
}

/**
 * How a sentence defines a term. Each pattern is tested on the text beside the term: right after it,
 * or up to it. The term has to be what is defined, so most of these also say when it is not.
 */
export interface NonFictionDefiningCues {
  /** After the term as the subject, before what it is: "is", "means", "consists in". */
  link: RegExp;
  /** After the term wherever it stands, before what it is: a colon, a dash, "namely", ", which is". */
  apart: RegExp;
  /** "mean": a linking word of this sort lets the term follow "by" ("By X is meant"). */
  meaning: RegExp;
  /** Right after the term, where what it is starts at once: a comma or an opening bracket before an article ("X, a ...", "X (the ..."). */
  apposition: RegExp;
  /** Right after a term that a naming word stands before, what says what it is: ", who were" ("those called X, who were ..."). */
  relative: RegExp;
  /** Words a clause may have right before its subject: "and", "that", "if". */
  clauseOpeners: ReadonlySet<string>;
  /** At the end of the text before a term, words that make it a subject though a preposition governs it: "the doctrine of". */
  nameOf: RegExp;
  /** How a predicate starts that only denies something, unless "but" follows. */
  denial: RegExp;
  /** What turns a denial into a statement: "but". */
  denialTurn: RegExp;
  /** How a predicate starts that judges the term instead of saying what it is: "a legitimate", "a mere". */
  judgment: RegExp;
  /** How a predicate starts that tells what is done to the term: "found in", "widely debated by". */
  passive: RegExp;
  /** Between two names of one thing: "another name for", "the same thing as". One word beside it is enough. */
  identity: RegExp;
  /** Before the term, after what it is: "called", "known as", an opening bracket. */
  naming: RegExp;
  /** Before the term as the whole predicate, after what it is: "is". Group 1 is an indefinite article, which only classes what is before it. */
  equative: RegExp;
  /** A subject that stands for all of its kind ("a State which ..."), where even "is a X" says what X is. */
  genericSubject: RegExp;
  /** Before a naming cue: "what is called X" names nothing that X is. */
  emptySubject: RegExp;
  /** After the defining words, before a term in the next sentence: "This is the so-called". */
  following: RegExp;
  /** The same where someone gives the name: "We call this". */
  callingNext: RegExp;
  /** How a sentence starts that defines the word the sentence before ended with: "It is". */
  pronounLead: RegExp;
  /** What follows "It is" where that points at nothing before: "clear that". */
  expletive: RegExp;
  /** How a sentence starts that defines a word of the sentence before: "In its true sense, that of". */
  senseLead: RegExp;
  /** Words that give a sentence to someone else, when they stand before what it says of the term: "according to", "on the ... theory", "Kern held that". */
  reported: RegExp;
  /** The same as an aside anywhere in it: ", according to Kern,". */
  attributed: RegExp;
}

function words(list: string): ReadonlySet<string> {
  return new Set(list.split(/\s+/u).filter(Boolean));
}

const EN_ARTICLES = 'the a an';
const EN_FUNCTION_WORDS =
  'the a an and or but nor of in on at to for with by from as is are was were be been being am has have had do does did not no so if then than ' +
  'there here very such some any all each every other another same more most less much many one it its this that these those which who whom ' +
  'whose what when where while into upon over under between among against about through without within may might must can could shall should ' +
  'will would he she they we you i his her their our your my him them us me also only even ever never thus hence';
const EN_PREPOSITIONS = 'of in on at to for with by from into upon over under between among against about through without within towards toward';
const EN_DETERMINERS = 'this that these those such what which whose whatever whichever his her its their our your my';
const EN_FINITE_VERBS = 'is are was were am has had does did cannot could should would shall';
/** A past tense tells what happened more often than what a thing is, so "was" links only to a noun or a defining verb. */
const EN_LINK =
  '(?:is|are|(?:was|were)(?=,?\\s+(?:not\\s+)?(?:the|an?|what|(?:defined|described|understood)\\s+as)\\s)|means?|meant|signif(?:y|ies|ied)|denot(?:es?|ed)|consists?\\s+(?:in|of))';
const EN_ANAPHOR = '(?:it|this|that|these|those|such)';
const EN_NAMING =
  '(?:called|termed|named|styled|entitled|known\\s+as|defined\\s+as|described\\s+as|spoken\\s+of\\s+as|referred\\s+to\\s+as|meant\\s+by|mean\\s+by|' +
  'said\\s+to\\s+be(?:\\s+(?:in|under))?|the\\s+term|the\\s+word|the\\s+phrase|the\\s+name\\s+of|so-called)';
/** "... is said to have X": says what X is, but announces no term. */
const EN_NAMED = `(?:${EN_NAMING}|said\\s+to\\s+(?:have|possess))`;
/** "the doctrine of X": here X is named, not only used. */
const EN_NAME_OF = '(?:doctrine|principle|theory|concept|idea|notion|law|rule|meaning|definition|nature|essence)\\s+of(?:\\s+(?:the|a|an))?';
const EN_IDENTITY = '(?:another\\s+(?:name|word|term)\\s+for|the\\s+same(?:\\s+thing)?\\s+(?:as|with))';
/** Up to three words between a term and its linking word, none of which starts another subject. */
const EN_GAP = `(?:\\s+(?!of\\s)(?:(?!(?:and|or|but|nor|that|which|who|it|this|they|he|she)(?!${WORD_CHAR}))${WORD_CHAR}+,?\\s+){1,3}|\\s+)`;
/** ", when it means anything at all,": an aside between a term and its linking word. */
const EN_ASIDE = ',\\s+(?:when|if|as|in|by|for|though)\\s+[^,.;:!?]{1,60},\\s+';
const EN_JUDGMENT =
  'very|mere|essential|legitimate|illegitimate|lawful|unlawful|justifiable|unjustifiable|indispensable|necessary|desirable|undesirable|valuable|invaluable|important|useful|' +
  'useless|worthless|dangerous|harmful|noble|best|worst|excellent|admirable|deplorable';
const EN_HOLDS =
  '(?:says?|said|holds?|held|teach(?:es)?|taught|maintains?|maintained|argues?|argued|believes?|believed|claims?|claimed|asserts?|asserted)';
/** Not the author ("as I said", "we hold that"), nor a form without a subject beside the verb ("having said that", "it is said that"). */
const EN_SOMEONE =
  '(?!(?:I|we|you|one|to|not|already|just|before|above|previously|often|commonly|having|have|has|had|be|been|is|are|was|were|must|may|can|could|should|would|will|shall)\\s)';
const EN_REPORTED =
  `(?<!${WORD_CHAR})(?:according\\s+to\\s+(?!(?:me|us|my|our|which|whom)\\s)|(?:on|upon|under)\\s+(?:the|this|that|his|her|their|such\\s+an?)\\s+(?:\\S+\\s+){0,3}` +
  `(?:theory|view|doctrine|hypothesis|opinion|creed|philosophy)(?!${WORD_CHAR})|as\\s+(?:the\\s+)?${EN_SOMEONE}\\S+\\s+${EN_HOLDS}(?!${WORD_CHAR})|` +
  `${EN_SOMEONE}\\S+\\s+${EN_HOLDS}\\s+that\\s)`;
const EN_PARTICIPLE = `(?:${WORD_CHAR}+ed|found|made|given|known|seen|held|taken|built|shown|kept|born|brought|sent|sold|lost|won)`;
const EN_CALLS =
  '(?:(?:may|might|can|could|will|would|shall|should|must|now|usually|often|commonly|generally|sometimes|still|also)\\s+){0,2}call(?:s|ed)?\\s+';
/** Who gives a name: "we", "potters", "the older potters". */
const EN_CALLERS =
  `(?:(?:we|us|I|you|they|he|she|one|people|some|many|most|others)|(?:(?:the|some|many|most|modern|early|old|older|other)\\s+){0,2}` +
  `(?!(?:this|his|its|always|sometimes|perhaps|thus|is|was|has|does|makes|lets)\\s)${WORD_CHAR}+(?:s|men))`;
/** "Which in the trade we call". Not "for which we call". */
const EN_CALLED_BY =
  `(?<!${WORD_CHAR})(?:(?:is|are)\\s+what|(?<bare>what)|(?<!(?:in|on|at|by|for|from|to|with|of|upon|under|after|before|through)\\s+)which)\\s+` +
  `(?:in\\s+(?:the\\s+)?${WORD_CHAR}+,?\\s+)?${EN_CALLERS}\\s+${EN_CALLS}(?:(?:the|a|an)\\s+)?`;
/** "This dust we call", unlike "in this case we call". */
const EN_CALLED_SO =
  `(?<!${WORD_CHAR})(?<!(?:in|on|at|by|for|from|to|with|of|upon|under|after|before|through)\\s+)(?:this|that|these|those)\\s+(?:${WORD_CHAR}+\\s+){0,2}` +
  `(?:we|they|people|men)\\s+${EN_CALLS}(?:(?:the|a|an)\\s+)?`;
/** "We call this", "they call this kind of rock a": never "call him", nor "call it a", which judges ("call it a day"). */
const EN_CALL_THIS =
  `(?<!${WORD_CHAR})${EN_CALLERS}\\s+${EN_CALLS}(?:(?:it|them)\\s+(?:the\\s+)?|(?:this|that|these|those)\\s+` +
  `(?:(?:kind|sort|class|state|process|substance|material|body|force|power|property|quality|practice|condition|method|action|instrument|machine)s?\\s+(?:of\\s+${WORD_CHAR}+\\s+)?)?(?:(?:the|a|an)\\s+)?)`;
const EN_TITLED_SORTS =
  'book essay treatise tract pamphlet poem play novel paper article speech sermon letter report memoir diary journal newspaper magazine chronicle ballad song hymn opera symphony ' +
  'painting picture portrait statue sculpture engraving';
const OPEN_QUOTE = '["\'\u201C\u2018\u00AB]?';
const CLOSE_QUOTE = '["\'\u201D\u2019\u00BB]?';

const EN_KIN_WORDS =
  'son daughter child brother sister wife widow husband father mother nephew niece cousin uncle aunt grandson granddaughter grandfather grandmother ' +
  'stepson stepdaughter stepfather stepmother';
/** Words with or without a capital, for patterns that tell a name by its capital. */
const eitherCase = (list: string) =>
  `(?:${list
    .split(' ')
    .map((word) => `[${word[0].toUpperCase()}${word[0]}]${word.slice(1)}`)
    .join('|')})`;
const EN_KIN = `(?<relation>${eitherCase(EN_KIN_WORDS)})`;
const EN_LISTED_SORTS = 'coin banknote month weekday horse hawk falcon hound dog cat ship';
/** "Coin of Leeds", "Old name for June", "Name of a farmer's horse": the sort is the last word of a short phrase. */
const listedThing = (sorts: string) =>
  new RegExp(
    `^(?:(?:the\\s+)?${WORD_CHAR}*\\s*[Nn]ames?\\s+(?:of|for)\\s+(?:[^\\s,.;]+\\s+){0,5})?(?:(?!(?:of|for|in|on|that|which|who)\\s)[^\\s,.;]+\\s+){0,3}` +
      `${eitherCase(sorts)}s?(?=[,.;]|$|\\s+(?:of|in|on|at|that|which|whose|so|he|she|they|it|many|the|a|named|called|listed|\\p{Lu}|${WORD_CHAR}+(?:ed|ing)\\s))`,
    'u',
  );
/**
 * Household and workshop words for containers, pipes, what closes them and what they stand on. Left out are words
 * that are as often something a book explains: "cylinder", "barrel", "plate", "frame", "table", "cup", "valve", "tank".
 */
const EN_VESSELS =
  'bag basin basket bottle bowl box bucket cask container dish flask jar jug pail pan phial pot sack tray tub vessel vial ' +
  'hose pipe tube cover lid plug spout stopcock stopper tap board bracket clamp holder hook rack shelf stand';
const EN_VESSEL_MATERIALS = 'brass cardboard copper earthen earthenware glass indiarubber iron leather metal paper rubber steel tin wood wooden zinc';
const EN_VESSEL_SHAPES = 'bent big closed curved empty flat full large little long narrow open round short small straight tall thick thin wide';
/** The words and their plurals. */
const withPlurals = (list: string) =>
  words(list.replace(/\S+/gu, (word) => `${word} ${word.endsWith('f') ? `${word.slice(0, -1)}ves` : word + (/(?:x|sh)$/u.test(word) ? 'es' : 's')}`));
/** A roman numeral up to 399: a longer one is more likely a word ("mix"). */
const ROMAN = '(?=[IVXLC])C{0,3}(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})';
const EN_FIGURE_DIGITS = '\\d+(?:\\.\\d+)*\\s?(?:[a-zA-Z]|\\([a-zA-Z]\\))?';
const EN_FIGURE_NUMBER = `(?:${EN_FIGURE_DIGITS}|${ROMAN}|[A-Z])`;
/** Only digits may follow the word at once: "FIGS" and "TABLED" are words. */
const figureLabel = (names: string) =>
  new RegExp(
    `^(?:${eitherCase(names)}|${names.toUpperCase().split(' ').join('|')})(?:\\.?\\s*(?:[Nn]os?\\.\\s*)?(?=\\d)|(?:\\.\\s*|\\s+)(?:[Nn]os?\\.\\s*)?)` +
      `${EN_FIGURE_NUMBER}(?:\\s*(?:,|&|-|\u2013|and|to)\\s*${EN_FIGURE_NUMBER})*\\.?$`,
    'u',
  );
const EN_THING_LABELS = 'plate plates table tables diagram diagrams illustration illustrations';
/** One word of a firm's name, or of its places. */
const EN_FIRM_WORD = "\\p{Lu}[\\p{L}.'\u2019-]*,?";
const EN_FIRM_END = '(?:(?:&|and|AND)\\s+(?:sons?|co|company|brothers|bros)|limited|ltd|printers|publishers|publishing\\s+(?:co|company|house))';
/** The pattern with each letter in either case, where the rest of it has to tell capitals. */
const anyCase = (pattern: string) => pattern.replace(/(?<!\\)[a-z]/gu, (letter) => `[${letter.toUpperCase()}${letter}]`);
const EN_HOLDER = '(?<holder>\\p{Lu}[\\p{L}.-]*(?:\\s+\\p{Lu}[\\p{L}.-]*){0,3})';

const ENGLISH: Omit<NonFictionCastLexicon, 'language'> = {
  supported: true,
  articles: words(EN_ARTICLES),
  articleBound: words('priori posteriori fortiori cappella'),
  indefiniteArticles: words('a an'),
  pluralDeterminers: words('the these those many few several two three'),
  pluralVerbs: words('are were have'),
  singularVerbs: words('is was has'),
  determiners: words(EN_DETERMINERS),
  finiteVerbs: words(EN_FINITE_VERBS),
  functionWords: words(EN_FUNCTION_WORDS),
  prepositions: words(EN_PREPOSITIONS),
  genitive: words('of'),
  locatives: words('in at from to into near through across around towards toward within throughout'),
  alternatives: words('or'),
  titleLead: words('on of the a an upon concerning about'),
  pluralEnding: /(?:s|men)$/u,
  memberEnding: /(?:ist|ite|ian|ean)$/u,
  demonymEnding: /(?:ish|ese|ian|ean|ican|man|nch|tch|ental)$/u,
  collectiveEnding: /(?:ish|ese|nch|tch|lsh|iss)$/u,
  adjectiveEnding: /(?:al|ic|ous|ive|ary|able|ible|ful|less|ish|ian|ean)$/u,
  capitalMarksTerm: true,
  termMark: new RegExp(`(?<!${WORD_CHAR})${EN_NAMING}\\s+(?:(?:the|a|an)\\s+)?${OPEN_QUOTE}$`, 'iu'),
  calling: new RegExp(`(?:${EN_CALLED_BY}|${EN_CALLED_SO}|${EN_CALL_THIS})${OPEN_QUOTE}$`, 'iu'),
  defining: {
    link: new RegExp(`^${CLOSE_QUOTE}(?:,?${EN_GAP}|${EN_ASIDE})${EN_LINK}(?=\\s|,|$)`, 'iu'),
    apart: new RegExp(
      `^${CLOSE_QUOTE}(?:\\s*(?:[:\u2014]|--)\\s*|,?\\s+(?:namely|that\\s+is|i\\.\\s?e\\.)(?=\\s|,|$)|,\\s+which\\s+${EN_LINK}(?=\\s|,|$)|,\\s+by\\s+which\\s+(?:(?:is|are|was|were)\\s+meant|\\S+\\s+means?)(?=\\s|,|$))`,
      'iu',
    ),
    meaning: new RegExp(`(?<!${WORD_CHAR})mean(?:s|t)?(?!${WORD_CHAR})`, 'iu'),
    apposition: /^(?:,\s+|\s*\(\s*)(?=(?:the|a|an)\s)/iu,
    relative: /^["'\u201D\u2019\u00BB]?,?\s+(?:who|which)\s+(?:is|are|was|were)\s+/iu,
    clauseOpeners: words('and or but that if when while because since though although as so then thus hence yet whereas unless'),
    nameOf: new RegExp(`(?<!${WORD_CHAR})(?:${EN_NAME_OF}|${EN_NAMING}(?:\\s+(?:the|a|an))?)\\s+${OPEN_QUOTE}$`, 'iu'),
    denial: /^[\s,]*(?:not|never|no|neither|nothing)\s/iu,
    denialTurn: new RegExp(`(?<!${WORD_CHAR})but(?!${WORD_CHAR})`, 'iu'),
    judgment: new RegExp(`^[\\s,]*(?:(?:the|a|an)\\s+)?(?:${EN_JUDGMENT})(?!${WORD_CHAR})`, 'iu'),
    passive: new RegExp(
      `^[\\s,]*(?:${WORD_CHAR}+ly\\s+)?${EN_PARTICIPLE}\\s+(?:in|on|upon|at|by|from|with|for|into|through|during|when|that|to(?!\\s+(?:be|mean)\\s))(?!${WORD_CHAR})`,
      'iu',
    ),
    identity: new RegExp(`(?<!${WORD_CHAR})(?:is|are)\\s+(?:(?:but|only|just|simply)\\s+)?${EN_IDENTITY}(?!${WORD_CHAR})`, 'iu'),
    naming: new RegExp(`(?:(?<!${WORD_CHAR})${EN_NAMED}\\s+(?:(?:the|a|an)\\s+)?|\\(\\s*(?:(?:the|a|an)\\s+)?)${OPEN_QUOTE}$`, 'iu'),
    equative: new RegExp(`(?<!${WORD_CHAR})(?:is|are),?\\s+(?:the\\s+|(an?)\\s+)?${OPEN_QUOTE}$`, 'iu'),
    genericSubject: /^\P{L}*(?:an?|any|every)\s/iu,
    emptySubject: new RegExp(`(?<!${WORD_CHAR})what\\s+(?:${WORD_CHAR}+\\s+){0,3}$`, 'iu'),
    following: new RegExp(
      `^[.;!?]?${CLOSE_QUOTE}\\s+${EN_ANAPHOR}\\s+(?:is|are)\\s+(?:the\\s+)?(?:(?:what\\s+(?:${WORD_CHAR}+\\s+){1,3})?${EN_NAMING}\\s+(?:the\\s+)?)?(?:${EN_NAME_OF}\\s+)?${OPEN_QUOTE}$`,
      'iu',
    ),
    callingNext: new RegExp(
      `^[.;!?]?${CLOSE_QUOTE}\\s+(?:${EN_CALL_THIS}|${EN_CALLED_SO}|${EN_ANAPHOR}\\s+(?:is|are)\\s+what\\s+${EN_CALLERS}\\s+${EN_CALLS}(?:(?:the|a|an)\\s+)?)${OPEN_QUOTE}$`,
      'iu',
    ),
    pronounLead: new RegExp(`^\\s*(?:(?:and|but|now),?\\s+)?${EN_ANAPHOR}\\s+(?:is|are|means?|consists?\\s+(?:in|of))\\s+`, 'iu'),
    expletive: new RegExp(`^(?:${WORD_CHAR}+ly\\s+)?(?!(?:an?|the|what|that|all|one|this|such|any)\\s)${WORD_CHAR}+\\s+(?:that|to)\\s`, 'iu'),
    senseLead:
      /^\s*(?:(?:and|but),?\s+)?in\s+its\s+(?:true|proper|strict|full|widest|largest|ordinary|original|literal|narrow(?:er|est)?|broad(?:er|est)?)\s+sense,?\s+(?:(?:it\s+)?(?:is|means)\s+)?(?:that\s+of\s+)?/iu,
    reported: new RegExp(EN_REPORTED, 'iu'),
    attributed: /,\s+according\s+to\s+(?!(?:me|us|my|our|which|whom)(?:\s|,))[^,.;:!?]{1,60}(?=[,.;:!?]|$)/iu,
  },
  kin: {
    possessive: new RegExp(`${EN_HOLDER}'s?\\s+(?:[\\p{Ll}-]+\\s+){0,3}?${EN_KIN}(?!\\p{L})`, 'gu'),
    of: new RegExp(`(?<!\\p{L})${EN_KIN}\\s+of\\s+${EN_HOLDER}`, 'gu'),
    same: new Map([['widow', 'wife']]),
  },
  saints: words('st saint'),
  clauseWords: words('who whom whose which that when where while with from in at on to and or is was named called'),
  listedThing: listedThing(EN_LISTED_SORTS),
  listedNamedThing: listedThing('vessel'),
  vessels: withPlurals(EN_VESSELS),
  vesselMaterials: words(EN_VESSEL_MATERIALS),
  vesselShapes: words(EN_VESSEL_SHAPES),
  titledWork: new RegExp(
    `(?<!${WORD_CHAR})(?:${eitherCase(EN_TITLED_SORTS)}s?(?!${WORD_CHAR})|(?:[Ww]ritten|[Pp]ainted|[Cc]omposed|[Pp]ublished|[Aa]uthor)(?!${WORD_CHAR})|by\\s+\\p{Lu}|\\p{Lu}[\\p{L}.-]*['\u2019]s?\\s)`,
    'u',
  ),
  titleBy: /^["'\u201D\u2019\u00BB]?,?\s+(?:written\s+)?by\s+\p{Lu}/u,
  figureLabel: figureLabel(`fig figs figure figures ${EN_THING_LABELS}`),
  figureOrThing: figureLabel(EN_THING_LABELS),
  figurePointer: {
    before: /(?:[([]\s*|(?<!\p{L})(?:see|cf\.?|compare|in|on|from|to|of|and|or|also|with|by)\s+(?:the\s+)?)$/iu,
    after:
      /^\s*(?:[.:)\]\u2013\u2014-]|$|(?:also\s+|here\s+)?(?:shows?|gives?|lists?|illustrates?|represents?|contains?|compares?|presents?|sums?|summari[sz]es?|explains?|depicts?)(?!\p{L}))/iu,
  },
  imprint: {
    plain: /^(?:(?:[^\p{L}\s]*\p{Lu}\S*|[^\p{L}\s]+|(?:and|at|bound|by|for|in|of|on|printed|published|the|to|under)[,:]?)(?:\s+|$))+$/u,
    made: /^[^\p{L}]*(?:\p{Lu}[\p{L}.-]*:\s+)?(?:first\s+|re-?)?(?:set,?\s+(?:and\s+)?)?(?:printed|published)(?:,?\s+(?:and|printed|published|bound))*\s+(?:at|by|for|in|under)\s/iu,
    sure: /(?<!\p{L})(?:by|for|under)(?!\p{L})|(?<!\p{N})1[4-9]\d\d(?!\p{N})|(?<!\p{N})20\d\d(?!\p{N})/iu,
    firm: new RegExp(
      `^(?:(?:${EN_FIRM_WORD}|&|and|of|the)\\s+){1,8}?${anyCase(EN_FIRM_END)}(?!\\p{L})(?:[.,]*\\s+${anyCase(EN_FIRM_END)}(?!\\p{L}))*[.,:;]*\\s+(?!${anyCase(EN_FIRM_END)}(?!\\p{L}))\\p{Lu}`,
      'u',
    ),
  },
  titleForms: new Map([
    ['prof', 'professor'],
    ['profs', 'professor'],
    ['professors', 'professor'],
  ]),
  pluralTitles: words('profs professors'),
  possessive: /'s?$/u,
  regularPlural: /(?<=\p{L}(?:x|ch|sh))es$|(?<=\p{L}{2}[^\P{L}siu])(?<!i[ce])s$/u,
  ownPlurals: words('arms axes customs goods manners means morals spirits works'),
  alsoCalled: /(?<!\p{L})(?:(?:also|otherwise)\s+(?:called|named|termed|known\s+as)|another\s+(?:name|word|term)\s+for)\s+(.+)$/iu,
};

const NONE: Omit<NonFictionCastLexicon, 'language'> = {
  supported: false,
  articles: new Set(),
  articleBound: new Set(),
  indefiniteArticles: new Set(),
  pluralDeterminers: new Set(),
  pluralVerbs: new Set(),
  singularVerbs: new Set(),
  determiners: new Set(),
  finiteVerbs: new Set(),
  functionWords: new Set(),
  prepositions: new Set(),
  genitive: new Set(),
  locatives: new Set(),
  alternatives: new Set(),
  titleLead: new Set(),
  pluralEnding: null,
  memberEnding: null,
  demonymEnding: null,
  collectiveEnding: null,
  adjectiveEnding: null,
  capitalMarksTerm: false,
  termMark: null,
  calling: null,
  defining: null,
  kin: null,
  saints: new Set(),
  clauseWords: new Set(),
  listedThing: null,
  listedNamedThing: null,
  vessels: new Set(),
  vesselMaterials: new Set(),
  vesselShapes: new Set(),
  titledWork: null,
  titleBy: null,
  alsoCalled: null,
  figureLabel: null,
  figureOrThing: null,
  figurePointer: null,
  imprint: null,
  titleForms: new Map(),
  pluralTitles: new Set(),
  possessive: null,
  regularPlural: null,
  ownPlurals: new Set(),
};

/** The cast words for a book's language. A book with no language is read as English, as the other lexicons read it. */
export function nonFictionCastLexicon(language: string | null | undefined): NonFictionCastLexicon {
  const key = language || 'en';
  return { language: key, ...(key === 'en' ? ENGLISH : NONE) };
}

/**
 * The story lexicon with the forms of a title that non-fiction writes and stories do not ("Prof."). It is a copy, since
 * the story guide and the other steps read the lexicon as it is. The forms are no honorifics of their own, which would
 * set "Prof." against "Professor": whoever compares honorifics reads them through `titleForms`.
 */
export function withTitleForms(lexicon: StoryLexicon, cast: NonFictionCastLexicon): StoryLexicon {
  return cast.titleForms.size === 0 ? lexicon : { ...lexicon, titles: new Set([...lexicon.titles, ...cast.titleForms.keys()]) };
}
