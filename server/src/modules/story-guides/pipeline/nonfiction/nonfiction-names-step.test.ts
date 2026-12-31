import { createHash } from 'crypto';

import { STORY_GUIDE_SUBKINDS } from '@bookorbit/types';

import { isStrictCompatible } from '../../../ai/adapters/ai-adapter-common';
import { validateJson } from '../../../ai/ai-json';
import { fakeStepContext } from '../step-context.testing';
import { ESSAY, essayCast, essayText } from './nonfiction-book.testing';
import { nonFictionCastLexicon } from './nonfiction-cast-lexicon';
import { nonFictionLexicon } from './nonfiction-lexicon';
import {
  DEFINITION_MAX_WORDS,
  NON_FICTION_NAMES_SCHEMA,
  NON_FICTION_NAMES_SHAPE,
  NON_FICTION_NAMES_SYSTEM,
  checkNonFictionNames,
  definesTerm,
  entrySubkind,
  joinedWording,
  namesGroup,
  namesTheBook,
  placeAdjective,
  termFragment,
  trimName,
  withoutArticle,
  withoutOpenBracket,
  type NonFictionCastNamesResult,
  type Occurrence,
  TERM_MAX_WORDS,
  TITLE_MAX_WORDS,
  isTerm,
  nameMaxWords,
  nonFictionNamesAiStep,
  nonFictionNamesRequest,
  readNonFictionNamesAnswer,
  termCandidates,
  termMarks,
} from './nonfiction-names-step';
import type { NonFictionNamesResult } from './nonfiction.types';

const lexicon = nonFictionLexicon('en');
type Raw = { name: string; aliases?: string[]; subkind: string; what?: string; definition?: string };

function check(passageId: string, entries: Raw[], language = 'en'): NonFictionNamesResult {
  const { text } = essayText();
  const passage = text.passages.find((item) => item.id === passageId)!;
  return checkNonFictionNames(readNonFictionNamesAnswer({ entries })!, passage, ESSAY, nonFictionLexicon(language), text.noteRanges[passageId] ?? []);
}

const names = (result: NonFictionNamesResult) => result.entries.map((entry) => entry.name);

const cast = nonFictionCastLexicon('en');

/** The checks on one invented passage. */
function checkText(body: string, entries: Raw[], language = 'en'): NonFictionCastNamesResult {
  const { text } = essayText([[body]]);
  return checkNonFictionNames(readNonFictionNamesAnswer({ entries })!, text.passages[0], ESSAY, nonFictionLexicon(language));
}

/** Every place a text writes a wording, in any case. */
function uses(body: string, wording: string): Occurrence[] {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${wording}(?![\\p{L}\\p{N}])`, 'giu');
  return [...body.matchAll(pattern)].map((match): Occurrence => [match.index, match.index + match[0].length]);
}

describe('non-fiction names prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(
      createHash('sha256')
        .update(NON_FICTION_NAMES_SYSTEM + NON_FICTION_NAMES_SHAPE)
        .digest('hex')
        .slice(0, 16),
    ).toBe('667006624758f0a8');
  });

  it('names every subkind and tells the model to leave notes and citations out', () => {
    for (const subkind of STORY_GUIDE_SUBKINDS) expect(NON_FICTION_NAMES_SYSTEM).toContain(`  ${subkind}: `);
    expect(NON_FICTION_NAMES_SYSTEM).toContain('Ignore footnote and endnote markers');
    expect(NON_FICTION_NAMES_SYSTEM).toContain('Never list a name that appears only in a note, a source reference or a citation');
    expect(NON_FICTION_NAMES_SYSTEM).not.toContain('novel');
  });

  it('asks for the few ideas the passage turns on, and for a concept the title names', () => {
    expect(NON_FICTION_NAMES_SYSTEM).toContain('the few terms and concepts the passage defines or its argument turns on, about eight at most');
    expect(NON_FICTION_NAMES_SYSTEM).toContain('neither is ever an entry, but a concept the title names is still listed as a concept');
  });

  it('gives substances and apparatus a number of their own, so that they push out no idea, and only where the passage is about them', () => {
    expect(NON_FICTION_NAMES_SYSTEM).toContain('the few substances and pieces of apparatus the passage itself is about, about eight more at most');
    expect(NON_FICTION_NAMES_SYSTEM).toContain('it merely mentions or uses in passing: most passages of most books have none to list');
    expect(NON_FICTION_NAMES_SYSTEM).toContain('titled piece of writing or art, never a device or a ship');
    expect(NON_FICTION_NAMES_SYSTEM).toContain(
      '  apparatus: a device, instrument, machine or lamp the passage explains, or one with a name of its own',
    );
    expect(NON_FICTION_NAMES_SYSTEM).toContain('Never a plain vessel, tube, stand, tool or container that only holds or carries something');
    expect(NON_FICTION_NAMES_SYSTEM).not.toContain('uses to show something');
    for (const subkind of STORY_GUIDE_SUBKINDS) expect(NON_FICTION_NAMES_SHAPE).toContain(subkind);
  });

  it('asks for named demonstrations, phrases of the book and unfamiliar words beside the terms and before everyday things', () => {
    expect(NON_FICTION_NAMES_SYSTEM).toContain('beside those, about four more at most: a demonstration, game, mixture or process');
    expect(NON_FICTION_NAMES_SYSTEM).toContain('a phrase it makes its own, and an unfamiliar word for something it shows or explains');
    expect(NON_FICTION_NAMES_SYSTEM).toContain('technical name ("madder", "quern") is what a reader looks up, so choose it before an everyday word');
    const line = 'The flax is retted in the pond before it is spun.';
    const { merge } = essayCast({ c1p1: [{ name: 'retted', subkind: 'term', what: 'soaked until the stalk rots' }] }, undefined, [[line]]);
    expect(merge.entities.map((entity) => entity.name)).toEqual(['retted']);
  });

  it('tells the model that a plural or collective noun for people is never a person', () => {
    expect(NON_FICTION_NAMES_SYSTEM).toContain(
      'A plural or collective noun for people ("the Greeks", "believers", "the clergy") is a school or an organisation, never a person.',
    );
  });

  it('sends the book, the passage and a checklist of capitalised runs and term candidates', () => {
    const request = nonFictionNamesRequest(ESSAY, 'In it Mary Shaw wrote of what is called the common good. She named it "public reason".');
    expect(request).toMatchObject({ system: NON_FICTION_NAMES_SYSTEM, schema: NON_FICTION_NAMES_SCHEMA, maxOutputTokens: 8000, effort: 'medium' });
    expect(request.user).toBe(
      'Book: On Habits, by Ann Writer\n\nPassage:\nIn it Mary Shaw wrote of what is called the common good. She named it "public reason".\n\n' +
        'Checklist:\nMary Shaw\npublic reason\ncommon good' +
        NON_FICTION_NAMES_SHAPE,
    );
  });

  it('adds the language rule of a book whose story lexicon has one, and keeps quoted candidates without cue words', () => {
    const french = nonFictionLexicon('fr');
    const request = nonFictionNamesRequest(ESSAY, 'Il parle de la \u00AB volont\u00E9 g\u00E9n\u00E9rale \u00BB.', french);
    expect((request.system ?? '').startsWith(NON_FICTION_NAMES_SYSTEM)).toBe(true);
    expect((request.system ?? '').length > NON_FICTION_NAMES_SYSTEM.length).toBe(!!french.story.namesRule);
    expect(request.user).toContain('volont\u00E9 g\u00E9n\u00E9rale');
  });
});

describe('non-fiction names schema', () => {
  it('fits the shape the prompt asks for and is one a strict provider enforces', () => {
    const answer = { entries: [{ name: 'habit loop', aliases: [], subkind: 'term', what: 'a cycle', definition: '' }] };
    expect(validateJson(answer, NON_FICTION_NAMES_SCHEMA)).toBeNull();
    expect(validateJson({ entries: [{ name: 'x' }] }, NON_FICTION_NAMES_SCHEMA)).not.toBeNull();
    expect(isStrictCompatible(NON_FICTION_NAMES_SCHEMA)).toBe(true);
  });
});

describe('termCandidates', () => {
  it('lists quoted phrases and the words after a definition cue, cut where the sentence goes on', () => {
    const text = 'This is known as the tyranny of the majority and it is feared. He spoke of "social stigma", and of the doctrine of necessity.';
    expect(termCandidates(text, lexicon)).toEqual(['social stigma', 'tyranny of the majority', 'necessity']);
  });

  it('lists nothing that cannot be a term', () => {
    expect(termCandidates('She said "it" and "1859", and it was called the and so on.', lexicon)).toEqual([]);
  });
});

describe('isTerm and entrySubkind', () => {
  it('takes one to six words that are not all pronouns, calendar words, connectives or numbers', () => {
    expect(isTerm('liberty', lexicon)).toBe(true);
    expect(isTerm('tyranny of the majority', lexicon)).toBe(true);
    expect(isTerm('it', lexicon)).toBe(false);
    expect(isTerm('the', lexicon)).toBe(false);
    expect(isTerm('Monday', lexicon)).toBe(false);
    expect(isTerm('twenty', lexicon)).toBe(false);
    expect(isTerm('1859', lexicon)).toBe(false);
    expect(isTerm('a very long phrase that runs to eight words', lexicon)).toBe(false);
    expect(isTerm('', lexicon)).toBe(false);
  });

  it('holds a substance or apparatus to the length and shape of a term, and never a work or an experiment', () => {
    for (const subkind of ['substance', 'apparatus'] as const) expect(nameMaxWords(subkind)).toBe(TERM_MAX_WORDS);
    for (const subkind of ['work', 'experiment'] as const) expect(nameMaxWords(subkind)).toBe(TITLE_MAX_WORDS);
    expect(['Material', 'chemical', 'device', 'instrument'].map(entrySubkind)).toEqual(['substance', 'substance', 'apparatus', 'apparatus']);
    const body = 'The kiln is hot. This slip is wet clay, and slip dries. Potters use the kiln they built of brick and lined with clay.';
    const result = checkText(body, [
      { name: 'the kiln', subkind: 'apparatus', what: 'oven for pots' },
      { name: 'This slip', aliases: ['slip'], subkind: 'substance' },
      { name: 'kiln they built of brick and lined with clay', subkind: 'apparatus' },
      { name: 'glaze', subkind: 'substance' },
    ]);
    expect(result.entries.map(({ name, kind, subkind, mentions }) => [name, kind, subkind, mentions])).toEqual([
      ['kiln', 'object', 'apparatus', 2],
      ['slip', 'object', 'substance', 2],
    ]);
    expect(result.dropped.map(({ name, reason }) => [name, reason])).toEqual([
      ['This slip', 'not-a-term'],
      ['kiln they built of brick and lined with clay', 'not-a-term'],
      ['glaze', 'not-in-passage'],
    ]);
    expect(result.refiled).toEqual([]);
  });

  it('files a subkind it does not know as a term', () => {
    expect(entrySubkind('Person')).toBe('person');
    expect(entrySubkind('organization')).toBe('organisation');
    expect(entrySubkind('school of thought')).toBe('school');
    expect(entrySubkind('reference')).toBe('term');
    expect(entrySubkind('')).toBe('term');
  });
});

describe('readNonFictionNamesAnswer', () => {
  it('is null without a list of entries, and reads each entry with the kind its subkind is filed under', () => {
    expect(readNonFictionNamesAnswer({})).toBeNull();
    expect(readNonFictionNamesAnswer({ entries: 'none' })).toBeNull();
    const read = readNonFictionNamesAnswer({
      entries: [
        { name: ' Leeds ', aliases: ['the town', 4], subkind: 'place', what: 'a town' },
        null,
        { name: 'utility', subkind: 'gadget', definition: 7 },
      ],
    })!;
    expect(read.entries).toEqual([
      { name: 'Leeds', aliases: ['the town'], kind: 'place', what: 'a town', subkind: 'place', definition: '' },
      { name: 'utility', aliases: [], kind: 'idea', what: '', subkind: 'term', definition: '' },
    ]);
  });
});

describe('checkNonFictionNames', () => {
  it('keeps people, bodies, works and terms the passage writes, each with its subkind and the kind it is filed under', () => {
    const { names: results } = essayCast();
    const one = results.get('c1p1')!;
    expect(one.narrator).toBeNull();
    expect(one.entries.map((entry) => [entry.name, entry.subkind, entry.kind])).toEqual([
      ['habit loop', 'term', 'idea'],
      ['Clara Dunmore', 'person', 'character'],
      ['The Quiet Engine', 'work', 'object'],
      ['Harrow College', 'organisation', 'group'],
      ['Peter Vance', 'person', 'character'],
      ['willpower', 'concept', 'idea'],
      ['Stoics', 'school', 'group'],
    ]);
    expect(one.entries.find((entry) => entry.name === 'Clara Dunmore')!.aliases).toEqual(['Dunmore']);
  });

  it('locates every kept name in the passage, a term in whatever case the passage writes it', () => {
    const { text } = essayText();
    const result = check('c1p1', [
      { name: 'Habit Loop', subkind: 'term' },
      { name: 'Peter Vance', aliases: ['Vance'], subkind: 'person' },
    ]);
    const passage = text.passages[0];
    for (const entry of result.entries) {
      for (const span of Object.values(entry.at)) expect(passage.text.slice(span.offset, span.offset + span.text.length)).toBe(span.text);
    }
    expect(result.entries[0].at['Habit Loop'].text).toBe('habit loop');
  });

  it('drops a name the passage does not write', () => {
    const result = check('c1p1', [
      { name: 'Aristotle', subkind: 'person' },
      { name: 'social capital', subkind: 'concept' },
      { name: 'Peter Vance', subkind: 'person' },
    ]);
    expect(names(result)).toEqual(['Peter Vance']);
    expect(result.dropped).toEqual([
      { name: 'Aristotle', reason: 'not-in-passage' },
      { name: 'social capital', reason: 'not-in-passage' },
    ]);
  });

  it('drops a term that is a pronoun, a connective, a calendar word or longer than six words', () => {
    const result = check('c1p1', [
      { name: 'I', subkind: 'term' },
      { name: 'the', subkind: 'concept' },
      { name: 'a routine and a reward that follow one another', subkind: 'concept' },
      { name: 'willpower', subkind: 'concept' },
    ]);
    expect(names(result)).toEqual(['willpower']);
    expect(result.dropped.map((item) => item.reason)).toEqual(['not-a-term', 'not-a-term', 'not-a-term']);
  });

  it('drops an entry named only inside a note block or an author-year citation as cited only', () => {
    expect(
      check('c1p1', [
        { name: 'Tobias Kern', subkind: 'person' },
        { name: 'Notes on Routine', subkind: 'work' },
      ]).dropped,
    ).toEqual([
      { name: 'Tobias Kern', reason: 'cited-only' },
      { name: 'Notes on Routine', reason: 'cited-only' },
    ]);
    const two = check('c2p1', [
      { name: 'Kern', subkind: 'person' },
      { name: 'Dunmore', subkind: 'person' },
    ]);
    expect(names(two)).toEqual(['Dunmore']);
    expect(two.dropped).toEqual([{ name: 'Kern', reason: 'cited-only' }]);
  });

  it('takes a month before a year in brackets for no citation, so what is named there is kept', () => {
    const result = checkText('The revolt of the students (May 1968) closed the Sorbonne for weeks.', [{ name: 'May 1968', subkind: 'event' }]);
    expect(names(result)).toEqual(['May 1968']);
    expect(result.dropped).toEqual([]);
  });

  it('keeps an entry the passage names in its own voice as well as in a note, anchored outside the note', () => {
    const { text } = essayText();
    const result = checkNonFictionNames(
      readNonFictionNamesAnswer({ entries: [{ name: 'Clara Dunmore', aliases: ['Dunmore'], subkind: 'person' }] })!,
      text.passages[0],
      ESSAY,
      lexicon,
      [{ start: 0, end: text.passages[0].text.indexOf('Dunmore studied') }],
    );
    expect(names(result)).toEqual(['Clara Dunmore']);
    expect(result.entries[0].at.Dunmore.offset).toBe(text.passages[0].text.indexOf('Dunmore studied'));
    expect(result.entries[0].mentions).toBe(1);
  });

  it('never makes an entry of the book or its author', () => {
    const { text } = essayText([['On Habits, by Ann Writer. Writer thanks Leeds.']]);
    const result = checkNonFictionNames(
      readNonFictionNamesAnswer({
        entries: [
          { name: 'Ann Writer', aliases: ['Writer'], subkind: 'person' },
          { name: 'On Habits', subkind: 'work' },
          { name: 'Leeds', subkind: 'place' },
        ],
      })!,
      text.passages[0],
      ESSAY,
    );
    expect(names(result)).toEqual(['Leeds']);
  });

  it('holds the aliases of a person to the story rules and lets a term have aliases without a capital', () => {
    const result = check('c1p1', [
      { name: 'Clara Dunmore', aliases: ['Dunmore', 'she', 'her essay', 'Clara the Great'], subkind: 'person' },
      { name: 'willpower', aliases: ['doctrine of willpower', 'it', 'self-command'], subkind: 'concept' },
    ]);
    expect(result.entries.map((entry) => entry.aliases)).toEqual([['Dunmore'], ['doctrine of willpower']]);
  });

  it('gives an alias two entries claim to neither, and folds an entry named as an earlier one', () => {
    const shared = check('c1p1', [
      { name: 'Clara Dunmore', aliases: ['Dunmore'], subkind: 'person' },
      { name: 'Harrow College', aliases: ['Dunmore'], subkind: 'organisation' },
    ]);
    expect(shared.entries.map((entry) => entry.aliases)).toEqual([[], []]);
    const folded = check('c1p1', [
      { name: 'habit loop', subkind: 'term' },
      { name: 'Habit Loop', subkind: 'concept', definition: 'a cue, a routine and a reward' },
    ]);
    expect(folded.entries.map((entry) => [entry.name, entry.subkind, entry.definition?.text])).toEqual([
      ['habit loop', 'term', 'a cue, a routine and a reward'],
    ]);
  });

  it('names a term by an alias the passage writes when it lacks the name', () => {
    const result = check('c2p1', [{ name: 'keystone habit theory', aliases: ['keystone habit'], subkind: 'concept' }]);
    expect(names(result)).toEqual(['keystone habit']);
    expect(result.entries[0].aliases).toEqual([]);
  });

  it('counts mentions in any case for a term and outside notes and citations', () => {
    const { names: results } = essayCast();
    const mentions = (passage: string, name: string) => results.get(passage)!.entries.find((entry) => entry.name === name)!.mentions;
    expect(mentions('c1p1', 'willpower')).toBe(3);
    expect(mentions('c1p1', 'habit loop')).toBe(3);
    expect(mentions('c1p1', 'Clara Dunmore')).toBe(2);
    expect(mentions('c2p1', 'keystone habit')).toBe(2);
    const noted = check('c1p1', [{ name: 'Routine', subkind: 'concept' }]);
    expect(noted.entries.map((entry) => [entry.name, entry.mentions])).toEqual([['Routine', 1]]);
  });

  it('lets a work go by a title longer than six words, which a concept may not have', () => {
    const { text } = essayText();
    const title = 'An Inquiry into the Nature and Causes of the Wealth of Nations';
    const passage = { ...text.passages[0], text: `Chapter One\nDunmore took the thought from ${title}, a long book.` };
    const answer = (subkind: string) => readNonFictionNamesAnswer({ entries: [{ name: title, aliases: [], subkind, what: '', definition: '' }] })!;
    expect(nameMaxWords('work')).toBe(TITLE_MAX_WORDS);
    expect(nameMaxWords('term')).toBe(TERM_MAX_WORDS);
    expect(names(checkNonFictionNames(answer('work'), passage, ESSAY, lexicon))).toEqual([title]);
    expect(checkNonFictionNames(answer('concept'), passage, ESSAY, lexicon).dropped).toEqual([{ name: title, reason: 'not-a-term' }]);
    const endless = Array.from({ length: TITLE_MAX_WORDS + 1 }, () => 'Engine').join(' ');
    const long = { ...passage, text: `Chapter One\nIt is told in ${endless}.` };
    const tooLong = readNonFictionNamesAnswer({ entries: [{ name: endless, aliases: [], subkind: 'work', what: '', definition: '' }] })!;
    expect(checkNonFictionNames(tooLong, long, ESSAY, lexicon).entries).toEqual([]);
  });

  it('removes a definition that runs on past what a definition is, and keeps the entry', () => {
    const { text } = essayText();
    const filler = Array.from({ length: DEFINITION_MAX_WORDS }, (_, index) => `word${index}`).join(' ');
    const passage = { ...text.passages[0], text: `Chapter One\nWillpower is the capacity to act against a present wish and ${filler}.` };
    const answer = (definition: string) =>
      readNonFictionNamesAnswer({ entries: [{ name: 'willpower', aliases: [], subkind: 'concept', what: '', definition }] })!;
    const short = checkNonFictionNames(answer('the capacity to act against a present wish'), passage, ESSAY, lexicon);
    expect(short.entries[0].definition?.text).toBe('the capacity to act against a present wish');
    const whole = checkNonFictionNames(answer(`the capacity to act against a present wish and ${filler}`), passage, ESSAY, lexicon);
    expect(names(whole)).toEqual(['willpower']);
    expect(whole.entries[0].definition).toBeUndefined();
    expect(whole.droppedDefinitions.map((item) => [item.name, item.reason])).toEqual([['willpower', 'too-long']]);
  });

  it('keeps a definition whose words are in the passage, in a paragraph that names the entry', () => {
    const { names: results, text } = essayCast();
    const entry = results.get('c1p1')!.entries.find((item) => item.name === 'willpower')!;
    expect(entry.definition).toEqual({
      passage: 'c1p1',
      offset: text.passages[0].text.indexOf('the capacity to act'),
      text: 'the capacity to act against a present wish',
    });
  });

  it('removes a definition that is not in the passage, is in a note, or stands in a paragraph that does not name the entry, and keeps the entry', () => {
    const result = check('c1p1', [
      { name: 'habit loop', subkind: 'term', definition: 'Dunmore studied at Harrow College' },
      { name: 'willpower', subkind: 'concept', definition: 'a force that the brain learns to use without thought' },
      { name: 'Routine', subkind: 'concept', definition: 'See Tobias Kern, Notes on Routine' },
      { name: 'Stoics', subkind: 'school', definition: 'effort' },
      { name: 'Peter Vance', subkind: 'person', definition: 'she was a pupil of Peter Vance' },
    ]);
    expect(names(result)).toEqual(['habit loop', 'willpower', 'Routine', 'Stoics', 'Peter Vance']);
    expect(result.entries.every((entry) => entry.definition === undefined)).toBe(true);
    expect((result as NonFictionCastNamesResult).droppedDefinitions).toEqual([
      { name: 'habit loop', quote: 'Dunmore studied at Harrow College', reason: 'paragraph-does-not-name-it' },
      { name: 'willpower', quote: 'a force that the brain learns to use without thought', reason: 'not-in-passage' },
      { name: 'Routine', quote: 'See Tobias Kern, Notes on Routine', reason: 'in-a-note' },
      { name: 'Stoics', quote: 'effort', reason: 'not-in-passage' },
    ]);
  });

  it('keeps names and drops every cue-free check alike in a language without cue words', () => {
    const result = check('c1p1', [{ name: 'willpower', subkind: 'concept', definition: 'the capacity to act against a present wish' }], 'de');
    expect(result.entries.map((entry) => [entry.name, entry.definition?.text])).toEqual([
      ['willpower', 'the capacity to act against a present wish'],
    ]);
  });
});

describe('name shapes', () => {
  it('strips a leading article before a name is looked for, and from the stored name', () => {
    const result = checkText('The Lollards were put down. The Hussites were put down. He wrote of the moral sense.', [
      { name: 'the Lollards', subkind: 'organisation' },
      { name: 'the Hussites', subkind: 'school' },
      { name: 'the moral sense', aliases: ['a moral sense'], subkind: 'concept' },
    ]);
    expect(result.entries.map((entry) => [entry.name, entry.subkind, entry.aliases])).toEqual([
      ['Lollards', 'organisation', []],
      ['Hussites', 'school', []],
      ['moral sense', 'concept', []],
    ]);
    expect(result.dropped).toEqual([]);
  });

  it('keeps an article the passage prints with a capital inside a sentence', () => {
    const body = 'He left for The Hague, and from The Hague he wrote. The Lollards fell.';
    expect(withoutArticle('The Hague', body, cast)).toBe('The Hague');
    expect(withoutArticle('The Lollards', body, cast)).toBe('Lollards');
    expect(withoutArticle('the', body, cast)).toBe('the');
    expect(withoutArticle('the Lollards', body, nonFictionCastLexicon('de'))).toBe('the Lollards');
    expect(names(checkText(body, [{ name: 'The Hague', subkind: 'place' }]))).toEqual(['The Hague']);
  });

  it('keeps an article that makes one phrase with the word after it', () => {
    const body = 'Such truths are known a priori, and a priori knowledge needs no trial. A market does.';
    expect(withoutArticle('a priori', body, cast)).toBe('a priori');
    expect(withoutArticle('a market', body, cast)).toBe('market');
    expect(names(checkText(body, [{ name: 'a priori', subkind: 'concept' }]))).toEqual(['a priori']);
  });

  it('gives a name cut off from its alias the wording that joins them in the passage', () => {
    const body = 'The subject is Civil, or Social Liberty: the limits of power.';
    expect(joinedWording(['Civil', 'Social Liberty'], body, cast, TERM_MAX_WORDS)).toEqual({ name: 'Civil, or Social Liberty', part: 'Civil' });
    expect(joinedWording(['Civil', 'Social Liberty'], 'Civil rights and Social Liberty differ.', cast, TERM_MAX_WORDS)).toBeNull();
    expect(joinedWording(['Civil', 'Social Liberty'], body, cast, 2)).toBeNull();
    expect(joinedWording(['Civil', 'Social Liberty'], body, nonFictionCastLexicon('de'), TERM_MAX_WORDS)).toBeNull();
    const result = checkText(body, [{ name: 'Civil', aliases: ['Social Liberty'], subkind: 'concept' }]);
    expect(result.entries.map((entry) => [entry.name, entry.aliases])).toEqual([['Civil, or Social Liberty', ['Social Liberty']]]);
  });

  it('keeps a bracket whose partner is inside the name, and cuts a name at one that never closes', () => {
    expect(trimName('"pleonexia [Greek: greed]",')).toBe('pleonexia [Greek: greed]');
    expect(trimName('(habit loop)')).toBe('habit loop');
    expect(withoutOpenBracket('pleonexia [Greek: greed')).toBe('pleonexia');
    expect(withoutOpenBracket('greed) of the Greeks')).toBe('of the Greeks');
    expect(withoutOpenBracket('pleonexia [Greek: greed]')).toBe('pleonexia [Greek: greed]');
    const body = 'The vice of pleonexia [Greek: greed] is old.';
    expect(names(checkText(body, [{ name: 'pleonexia [Greek: greed', subkind: 'concept' }]))).toEqual(['pleonexia']);
    expect(names(checkText(body, [{ name: 'pleonexia [Greek: greed]', subkind: 'concept' }]))).toEqual(['pleonexia [Greek: greed]']);
  });

  it('says why a wording cannot name a term: it points, it is a clause, or a bracket stays open', () => {
    expect(termFragment('this doctrine', cast)).toBe('leading-determiner');
    expect(termFragment('freedom cannot require', cast)).toBe('finite-verb');
    expect(termFragment('rule (of law', cast)).toBe('unbalanced-bracket');
    expect(termFragment('social tyranny', cast)).toBeNull();
    expect(termFragment('this doctrine', nonFictionCastLexicon('de'))).toBeNull();
  });

  it('takes a word of quantity or an abbreviation in capitals as part of a name', () => {
    expect(termFragment('no true Scotsman', cast)).toBeNull();
    expect(termFragment('all-or-nothing thinking', cast)).toBeNull();
    expect(termFragment('IS curve', cast)).toBeNull();
    expect(termFragment('AM radio', cast)).toBeNull();
    expect(termFragment('what is life', cast)).toBe('leading-determiner');
    const body = 'The IS curve slopes down. Logic dictates it, and no true Scotsman would deny it.';
    const result = checkText(body, [
      { name: 'IS curve', subkind: 'concept' },
      { name: 'Logic', subkind: 'concept' },
      { name: 'no true Scotsman', subkind: 'concept' },
    ]);
    expect(names(result)).toEqual(['IS curve', 'Logic', 'no true Scotsman']);
    expect(result.dropped).toEqual([]);
  });

  it('drops a term that is a fragment with the reason, and names the entry by an alias that is none', () => {
    const result = checkText('Of this doctrine little is said. The principle of freedom cannot require it.', [
      { name: 'this doctrine', subkind: 'concept' },
      { name: 'freedom cannot require', aliases: ['principle of freedom'], subkind: 'concept' },
    ]);
    expect(names(result)).toEqual(['principle of freedom']);
    expect(result.dropped).toEqual([
      { name: 'this doctrine', reason: 'not-a-term', detail: 'leading-determiner' },
      { name: 'freedom cannot require', reason: 'not-a-term', detail: 'finite-verb' },
    ]);
  });
});

describe('kinds the names show', () => {
  const group = (body: string, name: string) => namesGroup(name, uses(body, name), body, cast);

  it('reads a plural or collective noun for people as a group', () => {
    expect(group('Men burned heretics.', 'heretics')).toBe(true);
    expect(group('Frenchmen saw it, and Europeans too.', 'Frenchmen')).toBe(true);
    expect(group('Frenchmen saw it, and Europeans too.', 'Europeans')).toBe(true);
    expect(group('The Lollards were put down.', 'Lollards')).toBe(true);
    expect(group('Lollards were hunted.', 'Lollards')).toBe(true);
    expect(group('Short of a Papist or a Unitarian.', 'Unitarian')).toBe(true);
    expect(group('What the French are in war.', 'French')).toBe(true);
    expect(group('The Americans are apt at it; every body of Americans is able to improvise one.', 'Americans')).toBe(true);
  });

  it('leaves one person alone, whatever the name ends in', () => {
    expect(group('Socrates was put to death.', 'Socrates')).toBe(false);
    expect(group('The Adams cabinet fell. Adams wrote. Adams said so.', 'Adams')).toBe(false);
    expect(group('Both Williams and Adams came.', 'Williams')).toBe(false);
    expect(group('The French economist Julian wrote of the young Feynman.', 'Julian')).toBe(false);
    expect(group('The French economist Julian wrote of the young Feynman.', 'Feynman')).toBe(false);
    expect(group('The Cavendish laboratory was built for Cavendish.', 'Cavendish')).toBe(false);
    expect(group('The Lollards were put down.', 'Lollards Tower')).toBe(false);
    expect(group('Huysmans was a novelist, and Huysmans wrote of it.', 'Huysmans')).toBe(false);
    expect(group('Julian ruled. Julian wrote. A Julian would not have done so.', 'Julian')).toBe(false);
    expect(group('French wrote the report. French signed it. The French and the Dutch read it.', 'French')).toBe(false);
    expect(namesGroup('heretics', [], 'Men burned heretics.', nonFictionCastLexicon('de'))).toBe(false);
  });

  it('files a person named by a noun for people as a school and records it', () => {
    const result = checkText('Men burned heretics. The Lollards fell, and Socrates was put to death.', [
      { name: 'heretics', subkind: 'person' },
      { name: 'the Lollards', subkind: 'person' },
      { name: 'Socrates', subkind: 'person' },
    ]);
    expect(result.entries.map((entry) => [entry.name, entry.subkind, entry.kind])).toEqual([
      ['heretics', 'school', 'group'],
      ['Lollards', 'school', 'group'],
      ['Socrates', 'person', 'character'],
    ]);
    expect(result.refiled).toEqual([
      { name: 'heretics', from: 'person', to: 'school', reason: 'group-of-people' },
      { name: 'Lollards', from: 'person', to: 'school', reason: 'group-of-people' },
    ]);
  });

  it('leaves out a place named only by its adjective, and keeps a place used as one', () => {
    const body = 'The religion of the Roman empire spread. Some speak English in an English colony. Oman is a country. He lived in Milan.';
    const place = (name: string) => placeAdjective(name, uses(body, name), body, cast);
    expect([place('Roman'), place('English'), place('Oman'), place('Milan')]).toEqual([true, true, false, false]);
    expect(placeAdjective('German', uses('He wrote in German of German schools.', 'German'), 'He wrote in German of German schools.', cast)).toBe(
      false,
    );
    expect(placeAdjective('Roman', uses(body, 'Roman'), body, nonFictionCastLexicon('de'))).toBe(false);
    const result = checkText(body, [
      { name: 'Roman', subkind: 'place' },
      { name: 'English', aliases: ['Milan'], subkind: 'place' },
      { name: 'Oman', subkind: 'place' },
    ]);
    expect(names(result)).toEqual(['Milan', 'Oman']);
    expect(result.dropped).toEqual([
      { name: 'Roman', reason: 'not-a-term', detail: 'adjective-of-a-place' },
      { name: 'English', reason: 'not-a-term', detail: 'adjective-of-a-place' },
    ]);
  });

  it('never makes an entry of the book under a cited title, and keeps the idea of that name', () => {
    expect(namesTheBook('Habits', true, ESSAY, lexicon, cast)).toBe(true);
    expect(namesTheBook('Habits', false, ESSAY, lexicon, cast)).toBe(false);
    expect(namesTheBook("Writer's Habits", false, ESSAY, lexicon, cast)).toBe(true);
    expect(namesTheBook('The Quiet Engine', true, ESSAY, lexicon, cast)).toBe(false);
    const result = checkText("Courtney praised Habits, and Writer's Habits sold well. Good habits last.", [
      { name: 'Habits', subkind: 'work' },
      { name: "Writer's Habits", subkind: 'concept' },
      { name: 'habits', subkind: 'concept' },
    ]);
    expect(names(result)).toEqual(['habits']);
    expect(result.dropped).toEqual([
      { name: 'Habits', reason: 'not-a-term', detail: 'book-title' },
      { name: "Writer's Habits", reason: 'not-a-term', detail: 'book-title' },
    ]);
  });

  it('keeps a concept that has the very name of its book, and never the book', () => {
    const { text } = essayText();
    const passage = { ...text.passages[0], text: 'Dunmore wrote On Habits. Her Habits sold.' };
    const answer = (subkind: string) => readNonFictionNamesAnswer({ entries: [{ name: 'Habits', aliases: [], subkind, what: '', definition: '' }] })!;
    const book = { ...ESSAY, title: 'Habits' };
    expect(names(checkNonFictionNames(answer('concept'), passage, book, lexicon))).toEqual(['Habits']);
    expect(names(checkNonFictionNames(answer('work'), passage, book, lexicon))).toEqual([]);
  });

  it('files a term the passage neither marks nor defines as a concept', () => {
    const body =
      'What is called "moral police" grows. Effort is needed, and effort tires. The term nonage is old. Drift means a slow change of course.';
    const result = checkText(body, [
      { name: 'moral police', subkind: 'term' },
      { name: 'effort', subkind: 'term' },
      { name: 'nonage', subkind: 'term' },
      { name: 'drift', subkind: 'term', definition: 'a slow change of course' },
    ]);
    expect(result.entries.map((entry) => [entry.name, entry.subkind])).toEqual([
      ['moral police', 'term'],
      ['effort', 'concept'],
      ['nonage', 'term'],
      ['drift', 'term'],
    ]);
    expect(result.refiled).toEqual([{ name: 'effort', from: 'term', to: 'concept', reason: 'unmarked-term' }]);
    expect(checkText(body, [{ name: 'effort', subkind: 'term' }], 'de').entries[0].subkind).toBe('term');
  });
});

describe('definitions', () => {
  const body =
    'Utility means the greatest happiness of the greatest number. It will be held as a dead dogma, not a living truth. ' +
    'Truth, thus held, is but one superstition the more. The power of society over the individual is called social liberty. ' +
    'Nonage: the years before a person comes of age.';
  const defined = (name: string, definition: string) => checkText(body, [{ name, subkind: 'concept', definition }]);

  it('keeps a quote that says what the term is: after a linking word, after a colon, or before a naming word', () => {
    expect(defined('utility', 'the greatest happiness of the greatest number').entries[0].definition?.text).toBe(
      'the greatest happiness of the greatest number',
    );
    expect(defined('utility', 'Utility means the greatest happiness of the greatest number').entries[0].definition).toBeDefined();
    expect(defined('nonage', 'the years before a person comes of age').entries[0].definition).toBeDefined();
    expect(defined('social liberty', 'The power of society over the individual').entries[0].definition).toBeDefined();
    expect(defined('utility', 'the greatest happiness of the greatest number').droppedDefinitions).toEqual([]);
  });

  it('drops a quote that is the term itself or only uses it, keeps the entry and records why', () => {
    const term = defined('dead dogma', 'a dead dogma');
    expect(names(term)).toEqual(['dead dogma']);
    expect(term.entries[0].definition).toBeUndefined();
    expect(term.droppedDefinitions).toEqual([{ name: 'dead dogma', quote: 'a dead dogma', reason: 'only-the-term' }]);
    const usage = defined('superstition', 'Truth, thus held, is but one superstition the more');
    expect(usage.entries[0].definition).toBeUndefined();
    expect(usage.droppedDefinitions).toEqual([
      { name: 'superstition', quote: 'Truth, thus held, is but one superstition the more', reason: 'no-defining-predicate' },
    ]);
    expect(defined('dead dogma', 'It will be held as a dead dogma, not a living truth').droppedDefinitions[0].reason).toBe('no-defining-predicate');
  });

  it('reads the predicate from where the term stands to the quote', () => {
    const at = (words: string): Occurrence => [body.indexOf(words), body.indexOf(words) + words.length];
    expect(definesTerm(body, at('the greatest happiness of the greatest number'), [at('Utility')], cast)).toBeNull();
    expect(definesTerm(body, at('not a living truth'), [at('Utility')], cast)).toBe('no-defining-predicate');
    expect(definesTerm(body, at('a dead dogma'), [at('dead dogma')], cast)).toBe('only-the-term');
    expect(definesTerm(body, at('The power of society over the individual'), [at('social liberty')], cast)).toBeNull();
    expect(definesTerm(body, at('Truth, thus held'), [at('superstition')], cast)).toBe('no-defining-predicate');
    expect(definesTerm(body, at('Truth, thus held'), [at('superstition')], nonFictionCastLexicon('de'))).toBeNull();
    const science = 'Fear starts in the amygdala, an almond-shaped cluster of neurons. The cortex (the folded outer layer) came later.';
    const of = (words: string): Occurrence => [science.indexOf(words), science.indexOf(words) + words.length];
    expect(definesTerm(science, of('an almond-shaped cluster of neurons'), [of('amygdala')], cast)).toBeNull();
    expect(definesTerm(science, of('the amygdala, an almond-shaped cluster of neurons'), [of('amygdala')], cast)).toBeNull();
    expect(definesTerm(science, of('the folded outer layer'), [of('cortex')], cast)).toBeNull();
    expect(definesTerm(science, of('Fear starts in the amygdala'), [of('amygdala')], cast)).toBe('no-defining-predicate');
    expect(definesTerm(science, of('came later'), [of('cortex')], cast)).toBe('no-defining-predicate');
    const named = 'It is what vulgar minds have called prudence. The habit of weighing every cost is called prudence.';
    const last = (words: string): Occurrence => [named.lastIndexOf(words), named.lastIndexOf(words) + words.length];
    const first: Occurrence = [0, named.indexOf('.')];
    expect(definesTerm(named, first, [[named.indexOf('prudence'), first[1]]], cast)).toBe('no-defining-predicate');
    expect(definesTerm(named, [named.indexOf('The habit'), named.length - 1], [last('prudence')], cast)).toBeNull();
  });

  /** Whether a text defines a term by a quote from it: null, or why not. */
  const why = (body: string, term: string, quote: string) => {
    const from = body.indexOf(quote);
    return definesTerm(body, [from, from + quote.length], uses(body, term), cast);
  };
  const whole = (sentence: string, term: string) => why(`${sentence}.`, term, sentence);

  it('takes the subject of a linking word as what is defined, and no other word of the clause', () => {
    expect(whole('Whatever crushes prudence is tyranny over the mind', 'tyranny')).toBe('no-defining-predicate');
    expect(why('Whatever crushes prudence is tyranny, by whatever name it goes.', 'tyranny', 'Whatever crushes prudence is tyranny')).toBeNull();
    expect(whole('Whatever crushes prudence is tyranny, by whatever name it goes', 'prudence')).toBe('no-defining-predicate');
    expect(whole('The strength of prudence is patient daily labour', 'prudence')).toBe('no-defining-predicate');
    expect(whole('The doctrine of prudence is that costs come first', 'prudence')).toBeNull();
    expect(whole('By prudence is meant the habit of weighing costs', 'prudence')).toBeNull();
    expect(whole('He waited; for prudence consists in weighing every cost', 'prudence')).toBeNull();
    expect(whole('The word prudence, when it means anything at all, means weighing every cost', 'prudence')).toBeNull();
  });

  it('takes a gloss right beside the term: after a naming word, a dash, a bracket or straight quotes', () => {
    expect(why('There were those called hoddlers, who were tenants bound to the soil.', 'hoddlers', 'who were tenants bound to the soil')).toBeNull();
    expect(why('There were hoddlers, who were late that year.', 'hoddlers', 'who were late that year')).toBe('no-defining-predicate');
    expect(why('They sold to the badgers -- middlemen who bought the wool.', 'badgers', 'middlemen who bought the wool')).toBeNull();
    expect(why('He told moral stories (known as examples) to them.', 'examples', 'moral stories (known as examples)')).toBeNull();
    expect(
      why("A middleman who bought wool was called a 'badger' -- so he says.", 'badger', "A middleman who bought wool was called a 'badger'"),
    ).toBeNull();
  });

  it('reads a name someone gives in the active voice, where the clause ends with it', () => {
    const quote = 'the wet clay that joins two pots, which';
    for (const by of ['we call', 'potters call', 'the older potters called', 'in the trade we call', 'you may call the', 'he calls'])
      expect(why(`He used the wet clay that joins two pots, which ${by} slip, and waited.`, 'slip', `${quote} ${by} slip`), by).toBeNull();
    expect(whole('The wet clay that joins two pots is what potters call slip', 'slip')).toBeNull();
    expect(whole('Wet clay joins two pots, and we call this slip', 'slip')).toBeNull();
    expect(whole('Wet clay joins two pots; they call this kind of clay slip', 'slip')).toBeNull();
    expect(whole('Wet clay joins two pots, and this clay we call slip', 'slip')).toBeNull();
    expect(why('Wet clay joins two pots. This paste they call slip.', 'slip', 'Wet clay joins two pots')).toBeNull();
    expect(whole('What potters call slip is the wet clay that joins two pots', 'slip')).toBeNull();
    expect(why('Here is what we call the slip\u2014the wet clay that joins two pots.', 'slip', 'the wet clay that joins two pots')).toBeNull();
    expect(why('Wet clay joins two pots. We call this slip.', 'slip', 'Wet clay joins two pots')).toBeNull();
    expect(why('Wet clay joins two pots. This is what potters call slip.', 'slip', 'Wet clay joins two pots')).toBeNull();
    const kept = checkText('Of the wet clay that joins two pots, which we call slip, he said much.', [
      { name: 'slip', subkind: 'substance', definition: 'the wet clay that joins two pots, which we call slip' },
    ]);
    expect(kept.entries[0].definition?.text).toBe('the wet clay that joins two pots, which we call slip');
  });

  it('takes no other use of "call" for a name', () => {
    for (const [sentence, term] of [
      ['The old guild of the town, which we call upon prudence', 'prudence'],
      ['These are hard and weighty matters to which we call attention', 'attention'],
      ['There are long hard winters in which we call for patience', 'patience'],
      ['The jar leaks and the wet clay falls, and in this case we call slip', 'slip'],
      ['The jar leaks and the wet clay falls, and this time we call for slip', 'slip'],
      ['The work was long and the light was gone, so we call it a day', 'day'],
      ['The tall boy who sold the bread was known, and we call him Slip', 'Slip'],
      ['The old crown had a council of peers, which they call parliament to advise', 'parliament'],
      ['The hill fort sounds a horn, which daily calls labour into the field', 'labour'],
      ['The tired master of the works now knows what we call slip', 'slip'],
    ])
      expect(whole(sentence, term), sentence).toBe('no-defining-predicate');
    const marked = (body: string, term: string, language = 'en') =>
      termMarks(body, nonFictionLexicon(language), nonFictionCastLexicon(language))(uses(body, term)[0]);
    expect(marked('Here is what we call slip.', 'slip')).toBe(true);
    expect(marked('Here is what we call slip.', 'slip', 'de')).toBe(false);
    expect(marked('Let us call it a day.', 'day')).toBe(false);
    expect(marked('They call this parliament to order.', 'parliament')).toBe(false);
  });

  it('takes no classing, denial or judgment for a definition', () => {
    expect(whole('Prudence is essential in a merchant of wool', 'prudence')).toBe('no-defining-predicate');
    expect(whole('All silencing of debate is an assumption of prudence', 'prudence')).toBe('no-defining-predicate');
    expect(whole('A ruler who weighs every cost is a miser', 'miser')).toBeNull();
    expect(whole('That long weighing of every cost is a miser', 'miser')).toBe('no-defining-predicate');
    expect(whole('Prudence is not binding upon grown men', 'prudence')).toBe('no-defining-predicate');
    expect(whole('Prudence is not fear of loss, but weighing of costs', 'prudence')).toBeNull();
    expect(whole('Prudence is a legitimate habit of careful minds', 'prudence')).toBe('no-defining-predicate');
    expect(whole('Prudence is a settled habit of careful minds', 'prudence')).toBeNull();
  });

  it('reads two names of one thing, and what someone is said to have', () => {
    expect(whole('Strong impulses are but another name for energy', 'strong impulses')).toBeNull();
    expect(whole('Prudence is the same thing with foresight', 'foresight')).toBeNull();
    expect(whole('A person whose desires are his own is said to have a character', 'character')).toBeNull();
  });

  it('reads a sentence that points back at the term the one before it ends with, and shows it without that opening', () => {
    const back = 'This I call an assumption of prudence. It is the undertaking to weigh costs for others.';
    expect(why(back, 'prudence', 'It is the undertaking to weigh costs for others')).toBeNull();
    expect(why(back.replace('prudence.', 'prudence and folly.'), 'prudence', 'It is the undertaking to weigh costs for others')).toBe(
      'no-defining-predicate',
    );
    const kept = checkText(back, [{ name: 'prudence', subkind: 'concept', definition: 'It is the undertaking to weigh costs for others' }]);
    expect(kept.entries[0].definition).toEqual({
      passage: 'c1p1',
      offset: back.indexOf('the undertaking'),
      text: 'the undertaking to weigh costs for others',
    });
    const sense = 'People admire genius in a poet. But in its true sense, that of originality in thought, they fear it.';
    expect(why(sense, 'genius', 'originality in thought')).toBeNull();
    expect(why(sense, 'poet', 'they fear it')).not.toBeNull();
  });

  it('takes nothing a sentence gives as the theory of someone else for a definition', () => {
    const creed = 'According to that, prudence is the one great duty of man.';
    expect(why(creed, 'prudence', 'prudence is the one great duty of man')).toBe('reported-doctrine');
    expect(whole('On the Stoic theory prudence is the one great duty of man', 'prudence')).toBe('reported-doctrine');
    expect(whole('Prudence, as the proverb says, is the better part of valour', 'prudence')).toBe('reported-doctrine');
    expect(whole('Prudence is the one great duty of man', 'prudence')).toBeNull();
    expect(whole('Prudence is the doctrine according to which every cost has a weight', 'prudence')).toBeNull();
    expect(whole('Prudence is a duty of men under the old system of rule', 'prudence')).toBeNull();
    for (const lead of ['Kern held that', 'The Stoics, long ago, taught that', 'As Kern says,', 'On his view']) {
      expect(whole(`${lead} prudence is the one great duty of man`, 'prudence')).toBe('reported-doctrine');
    }
    expect(whole('Prudence is, according to Kern, the one great duty of man', 'prudence')).toBe('reported-doctrine');
  });

  it('takes what the author says, or what held under a system of rule, for the own words of the book', () => {
    for (const lead of ['I hold that', 'As I said,', 'As already said,', 'Having said that']) {
      expect(whole(`${lead} prudence is the one great duty of man`, 'prudence')).toBeNull();
    }
    expect(whole('Under the feudal system, a vassal was a man who held land of a lord', 'vassal')).toBeNull();
    expect(whole('Taxonomy is the sorting of living things according to shared traits', 'taxonomy')).toBeNull();
  });

  it('takes nothing that tells what happened to a thing, or what a theory of a kind states, for a definition', () => {
    expect(whole('Slavery was abolished in the islands by a vote of parliament', 'slavery')).toBe('no-defining-predicate');
    expect(whole('Inflation was high during the long winter of the siege', 'inflation')).toBe('no-defining-predicate');
    expect(whole('Phosphorus is widely found in the bones of large animals', 'phosphorus')).toBe('no-defining-predicate');
    expect(whole('Entropy is defined as a measure of the disorder of a body', 'entropy')).toBeNull();
    expect(whole('A quilt is made of three layers of cloth', 'quilt')).toBeNull();
    expect(
      why('Redress was refused by the old doctrine, that no unbeliever can swear an oath.', 'old doctrine', 'no unbeliever can swear an oath'),
    ).toBe('no-defining-predicate');
    expect(whole('They levied a tax that ruined many small farmers', 'tax')).toBe('no-defining-predicate');
    const agreed = 'They wrote of osmosis. It is widely agreed that the older books were wrong.';
    expect(why(agreed, 'osmosis', 'widely agreed that the older books were wrong')).toBe('no-defining-predicate');
    expect(why(agreed.replace('widely agreed', 'clear'), 'osmosis', 'It is clear that the older books were wrong')).toBe('no-defining-predicate');
  });
});

describe('nonFictionNamesAiStep', () => {
  const step = nonFictionNamesAiStep();
  const { text } = essayText();
  const results = { text: { book: text } };

  it('is the names step of the story pipeline in id, slot and what it reads', () => {
    expect(step).toMatchObject({ id: 'names', version: 6, slot: 'fast', dependsOn: ['text'] });
    expect(step.sequential).toBeUndefined();
    expect(step.units(fakeStepContext(results))).toEqual([{ id: 'c1p1' }, { id: 'c2p1' }]);
  });

  it('fingerprints the request, so another passage or another book title is another unit', () => {
    const ctx = fakeStepContext(results, undefined, { title: ESSAY.title, authors: [...ESSAY.authors] });
    const request = nonFictionNamesRequest(ESSAY, text.passages[0].text);
    expect(step.fingerprint(ctx, { id: 'c1p1' })).toBe(step.fingerprint(ctx, { id: 'c1p1' }));
    expect(step.fingerprint(ctx, { id: 'c1p1' })).not.toBe(step.fingerprint(ctx, { id: 'c2p1' }));
    expect(step.fingerprint(ctx, { id: 'c1p1' })).not.toBe(step.fingerprint(fakeStepContext(results), { id: 'c1p1' }));
    expect(ctx.requests).toEqual([]);
    expect(request.user).toContain('Chapter One');
  });

  it('asks once per passage and checks the answer against the passage and its note ranges', async () => {
    const reply = JSON.stringify({
      entries: [
        { name: 'habit loop', aliases: [], subkind: 'term', what: 'a cycle', definition: 'a cue, a routine and a reward' },
        { name: 'Tobias Kern', aliases: [], subkind: 'person', what: 'a source', definition: '' },
        { name: 'Plato', aliases: [], subkind: 'person', what: 'not here', definition: '' },
      ],
    });
    const ctx = fakeStepContext(results, () => reply, { title: ESSAY.title, authors: [...ESSAY.authors] });
    const result = (await step.run(ctx, { id: 'c1p1' })) as NonFictionNamesResult;
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].system).toBe(NON_FICTION_NAMES_SYSTEM);
    expect(result.entries.map((entry) => entry.name)).toEqual(['habit loop']);
    expect(result.dropped).toEqual([
      { name: 'Plato', reason: 'not-in-passage' },
      { name: 'Tobias Kern', reason: 'cited-only' },
    ]);
  });

  it('reads a bare list as the entries, and a reply with no entries as an empty passage', async () => {
    const bare = fakeStepContext(results, () => '[{"name": "Stoics", "aliases": [], "subkind": "school", "what": "", "definition": ""}]');
    expect(((await step.run(bare, { id: 'c1p1' })) as NonFictionNamesResult).entries.map((entry) => entry.name)).toEqual(['Stoics']);
    const empty = fakeStepContext(results, () => '{"entries": []}');
    expect(await step.run(empty, { id: 'c2p1' })).toEqual({
      passage: 'c2p1',
      chapter: 2,
      part: 1,
      narrator: null,
      entries: [],
      dropped: [],
      refiled: [],
      droppedDefinitions: [],
    });
  });
});
