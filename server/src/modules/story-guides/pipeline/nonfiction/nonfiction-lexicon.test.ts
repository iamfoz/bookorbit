import { STORY_GUIDE_LINK_TYPES, STORY_GUIDE_NONFICTION_TIE_TYPES } from '@bookorbit/types';

import { ENGLISH_STORY_LEXICON, FRENCH_STORY_LEXICON } from '../story-lexicon';
import { LINK_END_A as A, LINK_END_B as B, nonFictionLexicon } from './nonfiction-lexicon';

describe('nonFictionLexicon', () => {
  it('gives English a cue for each of the tie types and for every link type', () => {
    const lexicon = nonFictionLexicon('en');
    expect(lexicon.supported).toBe(true);
    expect(lexicon.story).toBe(ENGLISH_STORY_LEXICON);
    expect(Object.keys(lexicon.tieCues).sort()).toEqual([...STORY_GUIDE_NONFICTION_TIE_TYPES].sort());
    expect(Object.keys(lexicon.linkCues).sort()).toEqual(STORY_GUIDE_LINK_TYPES.map((info) => info.type).sort());
    expect(lexicon.definitionCue).not.toBeNull();
  });

  it('reads a book with no language as English, as the story lexicon does', () => {
    expect(nonFictionLexicon(null)).toBe(nonFictionLexicon('en'));
    expect(nonFictionLexicon(undefined).supported).toBe(true);
  });

  it('gives another language no cue words, whichever story lexicon stands in for it', () => {
    for (const language of ['fr', 'de', 'und']) {
      const lexicon = nonFictionLexicon(language);
      expect(lexicon.supported).toBe(false);
      expect(lexicon.tieCues).toEqual({});
      expect(lexicon.tieStructures).toEqual({});
      expect(lexicon.addressed).toBeNull();
      expect(lexicon.tieReversed).toEqual({});
      expect(lexicon.persons).toBeNull();
      expect(lexicon.linkMisread).toBeNull();
      expect(lexicon.linkCues).toEqual({});
      expect(lexicon.linkStructures).toEqual({});
      expect(lexicon.linkStated).toEqual({});
      expect(lexicon.linkDoubted).toEqual({});
      expect(lexicon.cueDenied).toBeNull();
      expect(lexicon.linkPhrases).toEqual({});
      expect(lexicon.definitionCue).toBeNull();
      expect(lexicon.termBreak.size).toBe(0);
    }
    expect(nonFictionLexicon('fr').story).toBe(FRENCH_STORY_LEXICON);
    expect(nonFictionLexicon('de').story).toBe(ENGLISH_STORY_LEXICON);
  });

  it('keeps the endings a name may take with the cue words: English has them, another language none', () => {
    expect(new RegExp(`^Stoic(?:${nonFictionLexicon('en').nameEndings})?$`, 'u').test("Stoic's")).toBe(true);
    expect(nonFictionLexicon('de').nameEndings).toBe('');
  });

  it('matches a cue only as a whole word, in any case', () => {
    const { tieCues, linkCues } = nonFictionLexicon('en');
    expect(tieCues.member_of!.test('was a Member of')).toBe(true);
    expect(tieCues.member_of!.test('remembered by')).toBe(false);
    expect(tieCues.lives_at!.test('lived in')).toBe(true);
    expect(tieCues.lives_at!.test('delivered to')).toBe(false);
    expect(linkCues.wrote!.test('an essay written by')).toBe(true);
    expect(linkCues.wrote!.test('the essay by')).toBe(false);
    expect(linkCues.wrote!.test('rewritten')).toBe(false);
    expect(linkCues.argues_against!.test('rejected the doctrine')).toBe(true);
    expect(linkCues.contrasts_with!.test(', unlike ,')).toBe(true);
    expect(linkCues.contrasts_with!.test('is not the same')).toBe(false);
  });

  it('has cues for a contrast told as a struggle, a work that goes beyond another, and the source of a thought', () => {
    const { linkCues } = nonFictionLexicon('en');
    for (const words of ['the struggle between', 'in antagonism to', 'the conflict of', 'at variance with']) {
      expect(linkCues.contrasts_with!.test(words)).toBe(true);
    }
    expect(linkCues.contrasts_with!.test('an intense effort')).toBe(false);
    for (const words of ['an advance on the theories of', 'to enlarge upon', 'improves upon']) expect(linkCues.builds_on!.test(words)).toBe(true);
    for (const words of ['in advance of his age', 'a general improvement', 'an enlarged view']) expect(linkCues.builds_on!.test(words)).toBe(false);
    expect(linkCues.influenced!.test('the source of the inspiration')).toBe(true);
    expect(linkCues.influenced!.test('a source in the hills')).toBe(false);
  });

  it('reads authorship from where an author and a title stand, never from a title before a colon', () => {
    const wrote = (sentence: string) => nonFictionLexicon('en').linkStructures.wrote!.some((pattern) => pattern.test(sentence));
    for (const sentence of [
      `${A}: ${B}.`,
      `${A}'s celebrated ${B}`,
      `${A}, in a late mood, whose views, as set out in his ${B}, are known`,
      `the ${B} of M. ${A}`,
      `${B} by ${A}`,
      `we owe to the ${B} of ${A}`,
      `a book by Mr. ${A} called ${B}`,
    ]) {
      expect(wrote(sentence)).toBe(true);
    }
    for (const sentence of [`${B}: ${A}`, `${A} read ${B}`, `${A} and ${B}`, `his ${B} annoyed ${A}`, `${A}. In time he saw his ${B}`]) {
      expect(wrote(sentence)).toBe(false);
    }
  });

  it('reads no authorship where a word between hangs the title on something else the author wrote or did', () => {
    const wrote = (sentence: string) => nonFictionLexicon('en').linkStructures.wrote!.some((pattern) => pattern.test(sentence));
    for (const sentence of [
      `${A}'s attack on the ${B}`,
      `${A}, in his reply to ${B}, said little`,
      `a critique of ${B} by ${A}`,
      `an answer to the ${B}, by ${A}`,
      `a book about ${A} called ${B}`,
      `${B} by friends of ${A}`,
    ]) {
      expect(wrote(sentence)).toBe(false);
    }
  });

  it('reads no contrast from "not only A but also B", "A, not only B", "no more than" or a pair kept from extremes', () => {
    const contrasts = (sentence: string) => nonFictionLexicon('en').linkStructures.contrasts_with!.some((pattern) => pattern.test(sentence));
    for (const sentence of [
      `not only ${A} but also ${B}`,
      `not ${A} alone but also ${B}`,
      `we want ${A}, not only ${B}`,
      `${A} is nothing more than ${B}`,
      `${B} is no less a right than ${A}`,
      `${A} and ${B} alike keep a people from extremes`,
      `with ${A} we see more \u2014 here is a quicker way than ${B}`,
    ]) {
      expect(contrasts(sentence)).toBe(false);
    }
    expect(contrasts(`${A} is much more often abused than ${B}`)).toBe(true);
  });

  it('reads a contrast from "not A but B", "A, not B", a comparison and a pair called opposites, in either order of the ends', () => {
    const contrasts = (sentence: string) => nonFictionLexicon('en').linkStructures.contrasts_with!.some((pattern) => pattern.test(sentence));
    for (const sentence of [
      `It is not the so-called ${A}, long debated; but ${B} that concerns us`,
      `not ${B} but ${A}`,
      `we want ${A}, not ${B}`,
      `${A} is far more open to abuse than the ${B}`,
      `${B} is less often seen than ${A}`,
      `to ${A} and to ${B}, and all the other standing antagonisms of life`,
      `${B} or ${A} are opposites`,
    ]) {
      expect(contrasts(sentence)).toBe(true);
    }
    for (const sentence of [
      `${A} and ${B}`,
      `${A} and ${B} are taught together`,
      `${A} is not known. But ${B} is`,
      `the link between ${A} and ${B}`,
    ]) {
      expect(contrasts(sentence)).toBe(false);
    }
  });

  it('reads an example from "the most important of these B, A" and "A is one of the B"', () => {
    const example = (sentence: string) => nonFictionLexicon('en').linkStructures.example_of!.some((pattern) => pattern.test(sentence));
    expect(example(`the most important of these ${B}, ${A}, having the peculiarity`)).toBe(true);
    expect(example(`${A} is one of the oldest ${B}`)).toBe(true);
    expect(example(`${A} was among the ${B}`)).toBe(true);
    expect(example(`the most important of these ${A}, ${B}`)).toBe(false);
    expect(example(`${A} weakens every one of the ${B}`)).toBe(false);
    expect(example(`${A} is among the critics of ${B}`)).toBe(false);
    expect(example(`the chief of the objections to ${B}, ${A}`)).toBe(false);
  });

  it('knows of which end "a kind of" is said, within two words and past no verb', () => {
    const { a, b } = nonFictionLexicon('en').linkMisread!.kindOf;
    for (const words of ['a kind of', 'Sorts of the', 'some species of very fine', 'an example of', 'the case of an']) {
      expect([words, a.test(`${words} ${A}`), b.test(`${words} ${A}`)]).toEqual([words, true, false]);
      expect([words, a.test(`${words} ${B}`), b.test(`${words} ${B}`)]).toEqual([words, false, true]);
    }
    for (const words of ['an example of this is', 'mankind of', 'a kind of very fine green', `a kind of ${B} and`, 'a kind of cloth,']) {
      expect([words, a.test(`${words} ${A}`)]).toEqual([words, false]);
    }
  });

  it('knows when the words before a cue deny it, and when a verb after it does', () => {
    const { before, after } = nonFictionLexicon('en').cueDenied!;
    for (const words of ['is not a ', 'was never ', 'is by no means a ', 'far from being a ', "isn't really a ", 'scarcely ever ']) {
      expect(before.test(words)).toBe(true);
    }
    for (const words of ['is a ', 'is not only a ', 'not merely a ', 'never spoke. It is a ', 'not once in all his many years a ', 'a notable ']) {
      expect(before.test(words)).toBe(false);
    }
    for (const words of [' of duty is scarcely noticed', ' was never built', ' of the whole has not been found']) {
      expect(after.test(words)).toBe(true);
    }
    for (const words of [
      ' of duty is widely noticed',
      ' of it, which is not new',
      ' but never left',
      ' of the old and the new world is not seen',
      ' is not only seen',
    ]) {
      expect(after.test(words)).toBe(false);
    }
  });

  it('has for every link type a phrase for each end, with a place for the other name', () => {
    const { linkPhrases } = nonFictionLexicon('en');
    expect(Object.keys(linkPhrases).sort()).toEqual(STORY_GUIDE_LINK_TYPES.map((info) => info.type).sort());
    for (const phrase of Object.values(linkPhrases)) {
      for (const text of [phrase.a, phrase.b]) expect(text).toMatch(/^[A-Z].*\{name\}.*\.$/u);
    }
    expect(linkPhrases.contrasts_with!.a).toBe(linkPhrases.contrasts_with!.b);
    expect(linkPhrases.wrote).toEqual({ a: 'Wrote {name}.', b: 'Written by {name}.' });
  });

  it('knows the words that make a line vague in English, and none in another language', () => {
    const { vagueLine } = nonFictionLexicon('en');
    for (const line of ['A law already touched upon.', 'A certain doctrine of trade.', 'The aforesaid society.'])
      expect(vagueLine!.test(line)).toBe(true);
    for (const line of ['A law on the trade in corn.', 'Certainty in belief.']) expect(vagueLine!.test(line)).toBe(false);
    expect(nonFictionLexicon('de').vagueLine).toBeNull();
  });

  it('counts pronouns, calendar words and connectives as words that name no term', () => {
    const { termStop } = nonFictionLexicon('en');
    for (const word of ['it', 'they', 'monday', 'march', 'the', 'of', 'and']) expect(termStop.has(word)).toBe(true);
    expect(termStop.has('liberty')).toBe(false);
    expect(nonFictionLexicon('fr').termStop.has('janvier')).toBe(true);
  });

  it('finds a phrase in quotation marks and the words after a definition cue', () => {
    const lexicon = nonFictionLexicon('en');
    expect([...'the \u201Csocial contract\u201D and "natural law"'.matchAll(lexicon.quotedPhrase)].map((match) => match[1])).toEqual([
      'social contract',
      'natural law',
    ]);
    expect([...'what is known as the general will of a people'.matchAll(lexicon.definitionCue!)][0][1]).toBe('the general will of a people');
  });

  it('takes the words after "which we call" for a term, and none after a call for, upon or to something', () => {
    const after = (text: string) => [...text.matchAll(nonFictionLexicon('en').definitionCue!)].map((match) => match[1]);
    expect(after('a grey earth which we call veldrite.')).toEqual(['veldrite']);
    expect(after('This is what the older dyers call the slow blue.')).toEqual(['the slow blue']);
    expect(after('We now call this glimmer.')).toEqual(['glimmer']);
    for (const text of [
      'the help for which we call upon friends',
      'a matter which we call attention to',
      'the aid which men call for in need',
      'We call upon the guild',
      'They call it a day',
      'They call this meeting to order.',
      'what we call him',
      'which did not call veldrite',
      'the guild which I will call tomorrow',
    ]) {
      expect([text, after(text)]).toEqual([text, []]);
    }
  });
});
