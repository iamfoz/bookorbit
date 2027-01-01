# Story guide evaluation

An offline score card for a stored story guide: no model, no network, no database. It reads the
guide JSON, the book's text and, where there is one, a hand reference, and prints one line per
measure followed by the items behind each number.

## Run it

From `server/`:

```sh
STORY_GUIDE=/path/to/guide.json \
STORY_GUIDE_BOOK=src/modules/story-guides/test-fixtures/a-study-in-scarlet.epub \
STORY_GUIDE_REFERENCE=src/modules/story-guides/test-fixtures/public-domain/a-study-in-scarlet.hand.json \
STORY_GUIDE_SCORE_OUT=/tmp/score.txt \
node node_modules/vitest/vitest.mjs run src/modules/story-guides/eval/score-card.run.test.ts
```

- `STORY_GUIDE`: a format 1 guide payload as the content route serves it (`.json` or `.json.gz`),
  or an object holding it under `payload`, `guide` or `content`.
- `STORY_GUIDE_BOOK`: the book file the guide was built from (EPUB, AZW3 or MOBI, read the way
  the reader index reads it), or a JSON file with `sections` of `index` and `text`, the shape of
  `test-fixtures/expected/*.json.gz`. Anchors are checked against this text, so it must be the
  same edition.
- `STORY_GUIDE_REFERENCE` (optional): a list of ties `{ a, type, b, quote }` checked by hand, or,
  for a non-fiction guide, an object with any of `entities`, `definitions`, `ties`, `links`,
  `citedOnly`, `mustHave` and `authorTies` (the shape of
  `test-fixtures/public-domain/on-liberty.hand.json`). Without it the reference measures are left
  out.
- `STORY_GUIDE_SCORE_OUT` (optional): also write the card to this file.
- `STORY_GUIDE_ITEMS` (optional): how many items to list per measure, default 12, or `all`.

Without `STORY_GUIDE` and `STORY_GUIDE_BOOK` the run file is skipped, so an ordinary test run does
nothing with it. From code, call `scoreGuide({ guide, sections, reference })` and
`renderScoreCard(card)` in `guide-eval.ts`. To compare two builds, diff their cards: the head of a
card is one `id value label` line per measure.

## What it measures

Only the sections the guide lists are read, so a contents page does not count as a first mention.

| Measure                                                                                      | What it counts                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cast.entities`, `cast.kind.*`                                                               | Cast size, by kind.                                                                                                                                                                                                                                                                                                                                                               |
| `cast.duplicates.*`                                                                          | Entries of one kind that look like one thing: a shared name, names equal once titles are dropped, an entry's own name within a name of another ("Jefferson" in "Jefferson Hope"), or a one-word name that is another plus a letter or two. The value is the number of extra entries.                                                                                              |
| `cast.doubled-until-join`                                                                    | A join that takes effect in a later section than the one where both entries are first seen.                                                                                                                                                                                                                                                                                       |
| `joins.count`, `joins.kind.*`                                                                | The joins the guide made, by the kind of the entry they went into, with every pair: the entry, then each entry joined into it and the section the join holds from. A wrong join lowers `cast.duplicates.*`, so read these beside it.                                                                                                                                              |
| `joins.no-shared-name-word`                                                                  | Joined entries that share no name word with the entry they went into, nor with another joined entry that does, once titles, articles and generic words ("Street", "City", "New") are dropped. A name of generic words only counts when it stands whole in a name of the other ("City" in "Salt Lake City").                                                                       |
| `joins.absorbing-many`                                                                       | Entries that took four or more others, the largest first, each with how many of them share no name word.                                                                                                                                                                                                                                                                          |
| `joins.named-apart`                                                                          | Pairs within one joined entry that the text names in one sentence without saying they are one: as two items ("Salt Lake City to St. Petersburg"), one after the other ("Cleveland, Ohio", not for people, where it is how a second name is given), or with other words between.                                                                                                   |
| `joins.other-kind-name`                                                                      | A joined entry with a name that an entry of another kind also has, or a name led by a person's title joined into something that is not a character.                                                                                                                                                                                                                               |
| `cast.parent-child-fusion`                                                                   | A character whose names put words before one surname that no name of the entry puts together ("Mr. Enoch Drebber" pairs two, "Elder Drebber" stands apart), where the text gives one of those names a child. Titles are not looked up, so the count does not move when the lexicon learns one; a parent named by a title in one place and a given name in another is flagged too. |
| `cast.noise.character`                                                                       | Characters named once, named only inside quoted speech, named twice in one section with no tie, or named by a title alone.                                                                                                                                                                                                                                                        |
| `cast.minor`, `cast.minor.character`, `cast.noise.character.shown`, `cast.minor.reference`   | Only for a guide with mention counts (`seen`): the entries `storyGuideMinorKeys` folds away once the whole book is read, by kind; the characters among them; the suspected noise left outside the fold; and the hand reference's entities that are in it, which is right content behind the fold.                                                                                 |
| `reference.*`                                                                                | Reference entities the guide names; reference ties it has exactly, or with another type or direction (a person the guide names exactly is matched to that entry alone, a place or group also to entries whose name holds or is held in it); and how many of the guide's ties up to the reference's last quote the reference has.                                                  |
| `ties.ends-apart`, `ties.end-by-pronoun`, `ties.ends-in-next-paragraph`                      | Where both ends are named around the tie's quotes: nowhere within the neighbouring paragraphs, one end only with a first-person speaker, or only across neighbouring paragraphs.                                                                                                                                                                                                  |
| `ties.place-or-thing-as-employer-or-relative`                                                | `works_for` or `teaches` pointing at a place, object, idea or event, and family ties with an end that is not a character.                                                                                                                                                                                                                                                         |
| `ties.owns-a-person`, `ties.clashing-pair`, `ties.with-noise-end`, `ties.kinds-off-registry` | A character owned; one pair given two family ties or one directed tie both ways; a tie with a suspected-noise character; kinds the tie type does not allow.                                                                                                                                                                                                                       |
| `ties.direction-against-possessive`                                                          | A possessive in the tie's own quote that says the opposite: "Murray, my orderly" under "x works_for Murray", "John Ferrier's property" under "x owns John Ferrier", "the daughter of N" under a tie that is not N as parent.                                                                                                                                                      |
| `spoilers.statements`                                                                        | Lines, profile sentences and summaries that name a guide name, another capitalised word or quoted words the book first has after the place the statement holds from.                                                                                                                                                                                                              |
| `grounding.*`                                                                                | The share of lines, profile sentences and summaries whose names and quoted words are all in the book by then. A repeated profile sentence counts once, at its earliest place.                                                                                                                                                                                                     |
| `structure.*`                                                                                | Anchors that do not resolve, dangling tie ends, repeated keys, empty texts, sections without a summary, characters without a profile, and characters whose profiles start after or stop before their lines and mentions.                                                                                                                                                          |

## Non-fiction guides

A guide whose `variant` is `nonfiction` gets another card; a guide without the marker is scored
exactly as before, whatever else is passed. From code, the richer reference goes in
`scoreGuide({ guide, sections, nonFiction })`.

Left out, because they read a story's shape (speech, family, a narrator): `cast.parent-child-fusion`,
`cast.noise.character` and `cast.noise.character.shown`, `ties.end-by-pronoun`,
`ties.place-or-thing-as-employer-or-relative`, `ties.owns-a-person`, `ties.clashing-pair`,
`ties.with-noise-end`, `ties.direction-against-possessive` and `structure.characters-without-profile`.
Everything else above still applies: cast size, duplicates, joins, the fold, `ties.ends-apart`,
`ties.kinds-off-registry`, spoilers, grounding, the rest of structure, and the reference's ties.
One thing differs: a guide lists every section of its text key, the notes and the bibliography
among them, and `structure.summary-per-section` expects no summary of a section that reads as one
of those.

Added:

| Measure                                                                                                  | What it counts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cast.subkinds`, `cast.subkind-off-kind-map`                                                             | Entries with a subkind, by subkind; and subkinds that are unknown or filed under another kind than the entry's (`STORY_GUIDE_SUBKIND_KINDS`).                                                                                                                                                                                                                                                                                                                                                      |
| `cast.cited-only`                                                                                        | Entries every mention of which stands in a note block, a note mark or an author and year in brackets (`text/citations.ts`): a source cited, not something the book discusses.                                                                                                                                                                                                                                                                                                                      |
| `ties.off-nonfiction-list`                                                                               | Ties of a type other than `member_of`, `works_for`, `studies_at`, `teaches` and `lives_at`. One made by a fix is listed as such.                                                                                                                                                                                                                                                                                                                                                                   |
| `ties.ends-off-nonfiction-list`                                                                          | Ties of those five types whose ends' subkinds the type does not take ("a term teaches").                                                                                                                                                                                                                                                                                                                                                                                                           |
| `definitions.entries`, `definitions.ungrounded`                                                          | Entries with a definition anchor; and anchors whose quote is not at its place, or whose paragraph has no name of the entry.                                                                                                                                                                                                                                                                                                                                                                        |
| `terms.without-line`                                                                                     | Entries of kind idea with no line, their joined entries included.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `links.count`, `links.support.*`                                                                         | Links by the best of their quotes: both ends named in the quote's sentence, only in its paragraph, or in neither. A full stop after a title, an initial or an abbreviation does not end the sentence.                                                                                                                                                                                                                                                                                              |
| `links.dangling`, `links.off-vocabulary`, `links.anchors-lost`, `links.duplicate-keys`                   | Links with an end that is no entry or both ends in one entry; a type outside `STORY_GUIDE_LINK_TYPES`, or ends whose subkinds the type does not take; quotes that are not at their place; repeated keys.                                                                                                                                                                                                                                                                                           |
| `summaries.without-claim`, `summaries.claim-outside-text`                                                | Summaries with no claim, and summaries whose text does not hold their claim word for word.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `summaries.on-matter`                                                                                    | Summaries on a section `nonFictionSections` reads as notes, a bibliography, an index, a glossary or acknowledgements.                                                                                                                                                                                                                                                                                                                                                                              |
| `reference.entries.*`, `reference.definitions.found`, `reference.links.*`, `reference.cited-only.listed` | With a non-fiction reference: its entries the guide names exactly and their subkinds; its definitions the guide anchors (an anchor that overlaps the reference's quote); its links, exact or with another type or direction, and the guide's links it does not have; and its footnote-only names that the guide lists all the same.                                                                                                                                                                |
| `summaries.units-without`, `summaries.text-without`                                                      | Summaries counted by the stretches the guide was written in, not by section: a stretch ends wherever a profile, a mention count or a summary holds through (a line too in a guide without mention counts; an entry's first line may otherwise hold from inside a stretch). Stretches of the author's text with no summary at their end, and the characters they hold. Text before the first chapter heading, matter sections and note blocks are not counted.                                      |
| `summaries.chapters-without`, `summaries.across-chapters`                                                | Chapter headings (the contents titles that name no matter, each where it stands in its section) that no summary belongs to, a summary belonging to the chapter most of its stretch is in; and summaries whose stretch holds 1,500 characters or more of two chapters.                                                                                                                                                                                                                              |
| `sections.titled-as-matter`                                                                              | Sections the guide lists under a title that names notes, contents or other matter, although the section is a chapter: the heading that opens the file, not the chapter in it.                                                                                                                                                                                                                                                                                                                      |
| `cast.front-matter-only`                                                                                 | Entries every mention of which stands before the first heading that opens with a chapter word and a number: a title page, a dedication, an introduction. The first item says how much of the book that text is. Nothing is counted for a book with no such heading.                                                                                                                                                                                                                                |
| `cast.single-mention`, `cast.single-mention.idea`                                                        | Entries the whole book names once, by kind, and the ideas among them by key.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cast.collective-characters`                                                                             | Characters whose name reads as many people or a sort of person: written in lower case, also written in lower case by the book, the plural of a word the book writes with the same capital after "a", "the" or the like (after anything for a plural in "-men"), or a one-word name with a determiner before half its mentions or more. A word that another name of the entry puts after an honorific, a title or a first name is a surname and is not read this way ("Brown" beside "John Brown"). |
| `joins.honorific-or-forename-clash`, `joins.lone-surname-apart`                                          | Joined characters whose names carry two honorifics with none in common ("Mr." and "Mrs.") or two first names before one surname, an initial or a shortening of the same name not counted; and a lone surname joined to a full name where no section has a name of both.                                                                                                                                                                                                                            |
| `definitions.not-defining`                                                                               | Definition quotes that are the entry's name or within it, that hold fewer than six words and fewer than three content words beside the name, or that only repeat a name which is itself a clause with a verb.                                                                                                                                                                                                                                                                                      |
| `links.negated-cue`                                                                                      | Links with a negation ("not", "scarcely", "never", "without") within five words of the word that shows their type, read in the quote, or in the quote's sentence when the quote has no such word.                                                                                                                                                                                                                                                                                                  |
| `reference.must-have.*`                                                                                  | With a reference's `mustHave` list: the entries a reader cannot do without that the guide names, under the name given or one of its `also` names, and those among them with a line.                                                                                                                                                                                                                                                                                                                |
| `reference.author-ties.found`, `reference.ties.unexpected`                                               | With `authorTies`: the literal ties about the book's author, from an introduction in another hand, that the guide has. A build that never lists the author has none, so this is for information. With an empty `ties` list: every other tie the guide has, since the reference finds none in the author's text.                                                                                                                                                                                    |

One real build has been scored with this card: J. S. Mill's On Liberty, whose hand reference is
`test-fixtures/public-domain/on-liberty.hand.json`. Two readers audited that guide against the book,
and the measures from `summaries.units-without` down in the table were added for what they found
and the card had passed. Each was checked against that one guide only.

What these cannot see, beyond the limits below:

- A paragraph is a block of the reader's block list. An input with no block list (a JSON file with
  `text` only) is read one line per block.
- `summaries.on-matter` reads each listed section whole, from its first character, so it does not
  know a story range that starts after a Project Gutenberg header.
- `cast.cited-only` and the link sentences compare a term without case and any other name exactly.
- The end rules for the five tie types are written again in `nonfiction-eval.ts`, apart from the
  pipeline's own, so that one can catch a slip in the other.
- A link's ends named in one sentence do not make the relation true: "A, unlike B, wrote C" names
  A, B and C.
- The measures that read words (chapter headings, determiners, plurals, negations, verbs) have
  English lists only, in `nonfiction-eval.ts`. For another language `cast.front-matter-only`,
  `cast.collective-characters` and `links.negated-cue` say they were skipped, every heading counts
  as a chapter, and `definitions.not-defining` knows no clause.
- `cast.collective-characters` has no list of peoples or sects. It misses a sort of person the book
  writes once with a capital ("a Papist or a Unitarian" reads like "an Akbar or a Charlemagne") and
  a capitalised plural whose singular the book never writes after "a" or "the". It lists a person
  the guide knows by a surname alone when the book also has that word in lower case ("Brown" and
  "a brown coat"), and a surname in "-s" whose shorter form the book writes after "the" ("Banks"
  and "the Bank").
- A contents title is looked for in its file's text, first as written and then without regard to
  case. The first title of a file that is not found is taken to stand at the file's start, and a
  later one is left out, so a file with several chapters whose headings differ from the contents
  loses those chapters from `summaries.chapters-without`.
- The text before the first numbered chapter heading counts as front matter even when the author
  wrote it (a preface, a prologue): it is left out of the stretches, and entries named only there
  are listed by `cast.front-matter-only`.
- `definitions.not-defining` finds the quotes that cannot define by their words. A quote that is a
  full sentence using the term, a claim about it or a proverb passes: on the audited guide it
  listed 3 anchors where a reader found 15 that do not define.
- `joins.lone-surname-apart` lists right joins too ("Knox" in one section, "John Knox" in the next).
- `links.negated-cue` reads a negation near the cue, not its scope: "not only part of" is listed.
- `cast.front-matter-only` and the single mentions find a name as whole words, a term without case,
  so an entry whose name is also an ordinary word later in the book is not counted.
- A stretch is known only by where the guide's texts hold through. A guide with no lines, profiles,
  mention counts or summaries has no stretches to count.

## Limits

Every measure reads text, not meaning. Each item is something to look at, not a verdict.

- A wrong relation whose two ends stand beside the quote passes the tie checks: an author given as
  owner, a mother given as sibling.
- Spoilers and grounding see names and quoted words only. A fact told in plain words ("the cabman
  is the killer") is not seen. A character's name is compared exactly; other words may carry up to
  two more letters ("Mormon" for "Mormons"). A capitalised word that opens a sentence is checked
  only when it is a guide name.
- Noise flags minor but real people who are named once or only in speech.
- Quoted words in a statement are read between English quotation marks only.
- Duplicates among places and groups chain through generic entries ("City", "Station").
- The join checks read names, not what is named. A true second name with no word in common is
  listed ("Metropolis" for "London", "Latter Day Saints" for "Mormons"), and a wrong join that shares
  a word is not ("The Daily News" into "The Daily Telegraph"). Most wrongly joined names never stand
  in one sentence, so `joins.named-apart` finds few of them. Two people joined for good reason who
  are named side by side before the book says so ("Jekyll and Hyde") are listed too.
- A join carries no kind in the payload, so a join across kinds is only seen through its names.
- The parent and child check, the possessive check, the generic name words, the words that make
  two names items of a list and the abbreviations that do not end a sentence need patterns for the
  book's language, in `eval-lexicon.ts`. Only English has them; the card says when they were skipped.

`fixtures/a-study-in-scarlet.guide.json.gz` is a real build of the public-domain fixture book
(pipeline `x1.te2.na3.me5.re4.ti4.li1.pr4.su2.as2`), kept so the tests check the measures against
defects a reader found by hand.
`fixtures/a-study-in-scarlet.joins.json.gz` holds only the entries with joins of a later build
(pipeline `x1.te2.na4.me6.re5.ti5.li2.pr5.su3.as3`), without lines and profiles: its review joined
places and groups that merely appear together, which the join measures have to show.
