import type { StoryGuideSubkind } from '@bookorbit/types';

import { nonFictionLexicon } from './nonfiction-lexicon';
import { insideQuotation, pronounSentences, pronounsOf, type PronounEntry } from './nonfiction-pronouns';

const EN = nonFictionLexicon('en');
const NAMES: [string, StoryGuideSubkind, string[]?][] = [
  ['Hugh Marsh', 'person'],
  ['Edwin Hale', 'person', ['Sir Edwin']],
  ['Ann Dale', 'person'],
  ['Mr. Penn', 'person', ['Penn']],
  ['Leeds', 'place'],
];
const ENTRIES: PronounEntry[] = NAMES.map(([name, subkind, aliases], entity) => ({ name, names: [name, ...(aliases ?? [])], subkind, entity }));

/** The names the pronouns of a block's last sentence stand for. */
function standFor(block: string, language = 'en'): string[] {
  const lexicon = nonFictionLexicon(language);
  const sentence = pronounSentences(block, lexicon).at(-1)!;
  return pronounsOf(block, sentence, ENTRIES, lexicon).map(({ entity }) => ENTRIES[entity].name);
}

describe('pronounSentences', () => {
  const cut = (block: string) => pronounSentences(block, EN).map(([from, to]) => block.slice(from, to));

  it('ends a sentence before a note mark, a closing quote or bracket, and at no title, initial or short form', () => {
    expect(cut('Hugh Marsh lived there.[1] He ploughed.')).toEqual(['Hugh Marsh lived there.[1]', 'He ploughed.']);
    expect(cut("'It is late.' He left. (So they say.) He slept.")).toEqual(["'It is late.'", 'He left.', '(So they say.)', 'He slept.']);
    expect(cut('Hugh Marsh met Mr. Penn. He left.')).toEqual(['Hugh Marsh met Mr. Penn.', 'He left.']);
    expect(cut('The will of J. Marsh (d. 1505) and others, etc. was read.')).toHaveLength(1);
  });
});

describe('insideQuotation', () => {
  it('knows a place inside quotation marks from one after them, and an apostrophe from a mark', () => {
    const text = "Hugh's friend said 'he came' and he left.";
    expect(insideQuotation(text, text.indexOf('he came'))).toBe(true);
    expect(insideQuotation(text, text.indexOf('he left'))).toBe(false);
    expect(insideQuotation("The miller's son and he", 21)).toBe(false);
  });
});

describe('pronounsOf', () => {
  it('gives a pronoun to the one person its sentence or the one before names', () => {
    expect(standFor('We find a man called Hugh Marsh in Leeds.[1] He had a mill.')).toEqual(['Hugh Marsh']);
    expect(standFor('In that year Hugh Marsh was rich, for he had a mill.')).toEqual(['Hugh Marsh']);
    expect(standFor('Hugh Marsh, a merchant, was rich. His mill was new.')).toEqual(['Hugh Marsh']);
  });

  it('gives it to nobody when another person could be meant', () => {
    expect(standFor('Hugh Marsh wrote to Edwin Hale. He had a mill.')).toEqual([]);
    expect(standFor('Hugh Marsh met Mr. Penn. He had a mill.')).toEqual([]);
    expect(standFor('Hugh Marsh paid the miller. He had a mill.')).toEqual([]);
    expect(standFor('The duke met Hugh Marsh. He had a mill.')).toEqual([]);
    expect(standFor('Hugh Marsh met Gilbert. He had a mill.')).toEqual([]);
    expect(standFor('Hugh Marsh paid a tailor. He had a mill.')).toEqual([]);
    expect(standFor('Hugh Marsh crossed the river. He had a mill.')).toEqual(['Hugh Marsh']);
    expect(standFor('He wrote to Hugh Marsh about his mill.')).toEqual([]);
  });

  it('gives it to nobody after a "him" or "her" that is someone else', () => {
    expect(standFor('Hugh Marsh wrote to him. His mill was new.')).toEqual([]);
    expect(standFor('Hugh Marsh wrote to them. His mill was new.')).toEqual(['Hugh Marsh']);
    expect(standFor('Lady Ann Dale gave the house to her. Her mill was new.')).toEqual([]);
    expect(standFor('Lady Ann Dale sold her horse. Her mill was new.')).toEqual(['Ann Dale']);
  });

  it('looks no further back than the sentence before, nor in another paragraph', () => {
    expect(standFor('Hugh Marsh was rich. It was a good year. He had a mill.')).toEqual([]);
  });

  it('leaves out those whose title or word of kin says the pronoun is not theirs, and gives it to none of them', () => {
    expect(standFor('Lady Ann Dale wrote to Hugh Marsh. He had a mill.')).toEqual(['Hugh Marsh']);
    expect(standFor('Ann Dale wrote to Hugh Marsh. He had a mill.')).toEqual([]);
    expect(standFor('Sir Edwin was rich. She had a mill.')).toEqual([]);
  });

  it('takes a surname that only tells which thing is meant for nobody', () => {
    expect(standFor('The Hale papers name Hugh Marsh. He had a mill.')).toEqual(['Hugh Marsh']);
  });

  it('reads none in quotation marks, in the words of someone who says "I", or in a language without the words', () => {
    expect(standFor("Hugh Marsh came. It was said that 'he had a mill'.")).toEqual([]);
    expect(standFor('Hugh Marsh came. I know he had a mill.')).toEqual([]);
    expect(standFor('Hugh Marsh was rich. He had a mill.', 'de')).toEqual([]);
  });
});
