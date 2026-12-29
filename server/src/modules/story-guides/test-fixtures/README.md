# Story guide fixtures

A Study in Scarlet by Arthur Conan Doyle (1887), Project Gutenberg eBook #244, as Gutenberg's own
EPUB 3, Kindle KF8 (`.azw3`) and older Kindle MOBI6 (`.mobi`) files. The text is in the public
domain; each file keeps Project Gutenberg's licence section unchanged, as its licence asks.

- `expected/<file>.json.gz`: per section, the text the app's reader index reads (`index`,
  `linear`, `length` in UTF-16 code units, `blocks`, `hash` and `text`). The app keeps the same
  files, so a reader on either side that drifts fails a test.
- `public-domain/a-study-in-scarlet.steps.json.gz`: every step's output from one run of the
  reference pipeline (GPT-6 Luna at medium effort for the steps, GPT-6.1 Terra for the review),
  for the step tests. Offsets in it are into that pipeline's own text, not the reader's.
- `public-domain/a-study-in-scarlet.hand.json`: every tie the opening chapters state, each with
  its quote, checked by hand against the book.
- `print-vectors.json`: expected folding, hashing and packing for sample text.

## Non-fiction

On Liberty by John Stuart Mill (1859), in the Walter Scott edition with an introduction by W. L.
Courtney (1901), Project Gutenberg eBook #34901, as Gutenberg's older EPUB
(`https://www.gutenberg.org/ebooks/34901.epub.noimages`): `on-liberty.epub`, 212,087 bytes, SHA-256
`7a75c6790550962c4b7a91a547ce0a6ea7e8eece415b626176c18ef2d4117d8d`. The text is in the public domain; the file is as downloaded, with Project
Gutenberg's licence section unchanged, as its licence asks.

It is the book the non-fiction guide is tested on: 5 story sections and about 52,000 words, with
defined terms, people, works and organisations, an introduction by another hand inside the first
section, bracketed note marks, and footnotes that spill to the head of the next section under a
`FOOTNOTES:` heading. The spine files do not follow the chapters: section 1 holds the introduction
and chapter I, section 2 most of chapter II, section 3 its end, its footnotes and chapter III.

- `public-domain/on-liberty.hand.json`: for Mill's chapters I and II, the entries a guide should
  have (`entities`, each with a subkind), where the book defines its terms (`definitions`, each with
  its quote), the relations of the argument (`links`), and the names that stand only in footnotes
  (`citedOnly`). Those two chapters state no literal tie, so `ties` holds the three the introduction
  states. All three are about Mill, whom a build never lists because he is the book's author, so
  they mark a gap and are no target. Every quote was checked by hand, and
  `eval/nonfiction-eval.test.ts` checks each against the book's text on every run.

There is no `expected/` file for it (those are shared with the app, which does not have this
book) and no saved model run: no model has built a non-fiction guide yet. The answers the tests
give in the model's place are written by hand, in `testing/nonfiction-pipeline.test.ts`.

This is the server's whole public-domain set: one first-person novel and one essay.
