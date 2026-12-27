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
- `STORY_GUIDE_REFERENCE` (optional): a list of ties `{ a, type, b, quote }` checked by hand.
  Without it the reference measures are left out.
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
| `cast.parent-child-fusion`                                                                   | A character whose names put words before one surname that no name of the entry puts together ("Mr. Enoch Drebber" pairs two, "Elder Drebber" stands apart), where the text gives one of those names a child. Titles are not looked up, so the count does not move when the lexicon learns one; a parent named by a title in one place and a given name in another is flagged too. |
| `cast.noise.character`                                                                       | Characters named once, named only inside quoted speech, named twice in one section with no tie, or named by a title alone.                                                                                                                                                                                                                                                        |
| `reference.*`                                                                                | Reference entities the guide names; reference ties it has exactly, or with another type or direction (a person the guide names exactly is matched to that entry alone, a place or group also to entries whose name holds or is held in it); and how many of the guide's ties up to the reference's last quote the reference has.                                                  |
| `ties.ends-apart`, `ties.end-by-pronoun`, `ties.ends-in-next-paragraph`                      | Where both ends are named around the tie's quotes: nowhere within the neighbouring paragraphs, one end only with a first-person speaker, or only across neighbouring paragraphs.                                                                                                                                                                                                  |
| `ties.place-or-thing-as-employer-or-relative`                                                | `works_for` or `teaches` pointing at a place, object, idea or event, and family ties with an end that is not a character.                                                                                                                                                                                                                                                         |
| `ties.owns-a-person`, `ties.clashing-pair`, `ties.with-noise-end`, `ties.kinds-off-registry` | A character owned; one pair given two family ties or one directed tie both ways; a tie with a suspected-noise character; kinds the tie type does not allow.                                                                                                                                                                                                                       |
| `ties.direction-against-possessive`                                                          | A possessive in the tie's own quote that says the opposite: "Murray, my orderly" under "x works_for Murray", "John Ferrier's property" under "x owns John Ferrier", "the daughter of N" under a tie that is not N as parent.                                                                                                                                                      |
| `spoilers.statements`                                                                        | Lines, profile sentences and summaries that name a guide name, another capitalised word or quoted words the book first has after the place the statement holds from.                                                                                                                                                                                                              |
| `grounding.*`                                                                                | The share of lines, profile sentences and summaries whose names and quoted words are all in the book by then. A repeated profile sentence counts once, at its earliest place.                                                                                                                                                                                                     |
| `structure.*`                                                                                | Anchors that do not resolve, dangling tie ends, repeated keys, empty texts, sections without a summary, characters without a profile, and characters whose profiles start after or stop before their lines and mentions.                                                                                                                                                          |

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
- The parent and child check and the possessive check need patterns for the book's language, in
  `eval-lexicon.ts`. Only English has them; the card says when they were skipped.

`fixtures/a-study-in-scarlet.guide.json.gz` is a real build of the public-domain fixture book
(pipeline `x1.te2.na3.me5.re4.ti4.li1.pr4.su2.as2`), kept so the tests check the measures against
defects a reader found by hand.
