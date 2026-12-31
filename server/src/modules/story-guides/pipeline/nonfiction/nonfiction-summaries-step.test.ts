import { createHash } from 'crypto';

import type { BookFileTextRow } from '../../../../db/schema';
import { AiUnitSkipped } from '../../../ai-jobs/ai-feature';
import { isStrictCompatible } from '../../../ai/adapters/ai-adapter-common';
import { AiError } from '../../../ai-jobs/ai-jobs.ports';
import { validateJson } from '../../../ai/ai-json';
import { fakeStepContext } from '../step-context.testing';
import { SPANISH_STORY_LEXICON } from '../story-lexicon';
import { SUMMARIES_SCHEMA, SUMMARIES_SYSTEM } from '../summaries-step';
import { essayCast } from './nonfiction-book.testing';
import { nonFictionLaterNames } from './nonfiction-lines-step';
import {
  NON_FICTION_SUMMARIES_EMPTY_RETRY,
  NON_FICTION_SUMMARIES_REWRITE_SYSTEM,
  NON_FICTION_SUMMARIES_SCHEMA,
  NON_FICTION_SUMMARIES_SYSTEM,
  NON_FICTION_SUMMARY_CHECK_SCHEMA,
  NON_FICTION_SUMMARY_CHECK_SYSTEM,
  NON_FICTION_SUMMARY_CORRECTION_SYSTEM,
  NON_FICTION_SUMMARY_MAX_WORDS,
  SUMMARY_OBJECTIONS,
  SUMMARY_OBJECTIONS_STORED,
  authorNames,
  checkSummaryObjections,
  cutWrongStatements,
  fitNonFictionSummary,
  knowingAuthors,
  nonFictionSummariesAiStep,
  nonFictionSummariesRequest,
  nonFictionSummariesRewriteRequest,
  nonFictionSummaryCheckRequest,
  nonFictionSummaryCorrectionRequest,
  nonFictionSummaryProblem,
  readNonFictionSummaryAnswer,
  readSummaryObjections,
  summarySentences,
  writeNonFictionSummary,
  type NonFictionSummaryStepResult,
} from './nonfiction-summaries-step';

const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');
const GOOD = {
  claim: 'Habits run as loops that need no effort.',
  support: 'Dunmore described the loop, and Vance rejected willpower.',
};
const through = { chapter: 1, part: null };
const JUDGED = { supported: 1, contradicted: 0, notFound: 0 };
const NO_OBJECTION = '{"statements": [{"clause": "a b c d", "statement": "a b", "quote": "", "verdict": "supported", "correction": ""}]}';
const UNCHANGED = { outcome: 'unchanged', given: 1, verdicts: JUDGED, objections: [], before: null };
/** The answers in turn, then a check that objects to nothing. */
const inTurn =
  (...answers: unknown[]) =>
  (_request: unknown, index: number) => {
    const answer = index < answers.length ? answers[index] : NO_OBJECTION;
    return typeof answer === 'string' || answer instanceof Error ? answer : JSON.stringify(answer);
  };

describe('non-fiction summaries prompt', () => {
  const BY_ONE = nonFictionSummariesRequest('', null, undefined, ['Ann Writer']).system;

  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(
      createHash('sha256')
        .update(NON_FICTION_SUMMARIES_SYSTEM + NON_FICTION_SUMMARIES_REWRITE_SYSTEM + BY_ONE + NON_FICTION_SUMMARY_CHECK_SYSTEM)
        .update(NON_FICTION_SUMMARY_CORRECTION_SYSTEM)
        .digest('hex')
        .slice(0, 16),
    ).toBe('3268f6917df8bb2e');
  });

  it('is not the story prompt, and asks for a claim and its support only, for argument and for narrative', () => {
    expect(NON_FICTION_SUMMARIES_SYSTEM).not.toBe(SUMMARIES_SYSTEM);
    for (const part of ['"claim"', '"support"']) expect(NON_FICTION_SUMMARIES_SYSTEM).toContain(`- ${part}: `);
    expect(`${NON_FICTION_SUMMARIES_SYSTEM}${NON_FICTION_SUMMARIES_REWRITE_SYSTEM}`).not.toContain('link');
    expect(NON_FICTION_SUMMARIES_SYSTEM).toContain('what happens and to whom');
    expect(NON_FICTION_SUMMARIES_SYSTEM).toContain('an earlier summary');
    expect(NON_FICTION_SUMMARIES_EMPTY_RETRY).toContain('or tells');
    expect(NON_FICTION_SUMMARIES_SYSTEM).toContain('at most 110 words');
    expect(NON_FICTION_SUMMARIES_SYSTEM).toContain('answer with an empty claim');
    expect(NON_FICTION_SUMMARIES_SYSTEM).not.toContain('novel');
  });

  it('sends the chapter, and the summary before it when there is one, under its own schema', () => {
    expect(nonFictionSummariesRequest('The chapter.', null)).toMatchObject({
      system: NON_FICTION_SUMMARIES_SYSTEM,
      user: '<chapter>\nThe chapter.\n</chapter>',
      schema: NON_FICTION_SUMMARIES_SCHEMA,
    });
    expect(nonFictionSummariesRequest('The chapter.', 'Before.').user).toBe('<before>\nBefore.\n</before>\n\n<chapter>\nThe chapter.\n</chapter>');
    expect(nonFictionSummariesRequest('x', null, SPANISH_STORY_LEXICON).system).toContain('Write the summary in Spanish.');
  });

  it('has a schema a strict provider enforces, and not the story one', () => {
    expect(NON_FICTION_SUMMARIES_SCHEMA).not.toEqual(SUMMARIES_SCHEMA);
    expect(validateJson(GOOD, NON_FICTION_SUMMARIES_SCHEMA)).toBeNull();
    expect(validateJson({ summary: 'x' }, NON_FICTION_SUMMARIES_SCHEMA)).not.toBeNull();
    expect(isStrictCompatible(NON_FICTION_SUMMARIES_SCHEMA)).toBe(true);
  });

  it('gives a rewrite the two parts apart and what was wrong', () => {
    const request = nonFictionSummariesRewriteRequest(GOOD, 'is longer than 110 words');
    expect(request.system).toBe(NON_FICTION_SUMMARIES_REWRITE_SYSTEM);
    expect(request.user).toBe(`claim: "${GOOD.claim}"\nsupport: "${GOOD.support}"\n(is longer than 110 words)`);
  });
});

describe('readNonFictionSummaryAnswer', () => {
  it('joins the claim and its support into the stored text, and nothing else a model adds', () => {
    expect(readNonFictionSummaryAnswer({ ...GOOD, link: 'It continues the preceding summary.' })).toEqual({
      ...GOOD,
      text: `${GOOD.claim} ${GOOD.support}`,
    });
  });

  it('is not an answer without a claim string, and no summary when the claim is empty', () => {
    expect(readNonFictionSummaryAnswer({ summary: 'A story summary.' })).toBeNull();
    expect(readNonFictionSummaryAnswer({ claim: 4, support: 'x' })).toBeNull();
    expect(readNonFictionSummaryAnswer({ claim: '  ', support: 'Some support.' })!.text).toBe('');
    expect(readNonFictionSummaryAnswer({ claim: 'A claim.', support: 7 })).toMatchObject({ support: '', text: 'A claim.' });
  });
});

describe('nonFictionSummaryProblem', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);

  it('fails a summary that names something first met later, and one over the hard limit', () => {
    expect(nonFictionSummaryProblem('It prepares the keystone habit.', later)).toEqual({
      reason: 'names-later-entity',
      detail: 'names keystone habit, not introduced yet',
    });
    expect(nonFictionSummaryProblem(words(NON_FICTION_SUMMARY_MAX_WORDS), later)).toBeNull();
    expect(nonFictionSummaryProblem(words(NON_FICTION_SUMMARY_MAX_WORDS + 1), later)).toEqual({
      reason: 'too-long',
      detail: 'is 141 words: cut it to at most 110 words',
    });
  });
});

describe('summarySentences', () => {
  it('cuts at a full stop before a capital, but not after a title or an initial', () => {
    expect(summarySentences('It cites Dr. Hale and J. Vance. Then it stops! "Why?" It asks.')).toEqual([
      'It cites Dr. Hale and J. Vance.',
      'Then it stops!',
      '"Why?"',
      'It asks.',
    ]);
    expect(summarySentences('One clause; another, e.g. this one')).toEqual(['One clause; another, e.g. this one']);
    expect(summarySentences('')).toEqual([]);
  });
});

describe('fitNonFictionSummary', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);
  const count = (text: string) => text.split(/\s+/u).length;
  const claim = 'Habits are loops.';

  it('cuts the support from its end at a sentence boundary, and keeps the claim alone as the last resort', () => {
    const first = `First ${words(100)}.`;
    const kept = fitNonFictionSummary({ claim, support: `${first} Second ${words(50)}.` }, later)!;
    expect(kept.text).toBe(`${claim} ${first}`);
    expect(count(kept.text)).toBeLessThanOrEqual(NON_FICTION_SUMMARY_MAX_WORDS);
    expect(fitNonFictionSummary({ claim, support: `One ${words(150)}.` }, later)).toEqual({
      claim,
      support: '',
      text: claim,
    });
  });

  it('takes out only the sentences that name something met later, and nothing at all when the claim does', () => {
    const kept = fitNonFictionSummary(
      {
        claim,
        support: 'Dunmore described the loop. This prepares the keystone habit. Vance rejected willpower.',
      },
      later,
    )!;
    expect(kept.text).toBe(`${claim} Dunmore described the loop. Vance rejected willpower.`);
    expect(fitNonFictionSummary({ claim: 'The keystone habit rules.', support: 'Dunmore agreed.' }, later)).toBeNull();
  });

  it('cuts a claim of several sentences to its first when it is too long alone, and keeps none of a single sentence over the limit', () => {
    expect(fitNonFictionSummary({ claim: `${claim} Then ${words(NON_FICTION_SUMMARY_MAX_WORDS)}.`, support: '' }, later)!.text).toBe(claim);
    expect(fitNonFictionSummary({ claim: `${words(NON_FICTION_SUMMARY_MAX_WORDS + 1)}.`, support: '' }, later)).toBeNull();
  });
});

describe('writeNonFictionSummary', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);

  it('stores the joined text and keeps the claim beside it', async () => {
    const ctx = fakeStepContext({}, inTurn(GOOD));
    const result = await writeNonFictionSummary(ctx, through, 'The chapter.', null, later);
    expect(result).toEqual({
      through,
      text: `${GOOD.claim} ${GOOD.support}`,
      dropped: null,
      rewritten: false,
      claim: GOOD.claim,
      check: UNCHANGED,
    });
    expect(ctx.requests).toHaveLength(2);
  });

  it('asks once more for an empty or placeholder claim, saying why, and records no-claim when the second answer has none either', async () => {
    for (const answer of [
      { claim: '', support: 'Support with no claim.' },
      { claim: 'none', support: '' },
    ]) {
      const ctx = fakeStepContext({}, () => JSON.stringify(answer));
      expect(await writeNonFictionSummary(ctx, through, 'The chapter.', null, later)).toEqual({
        through,
        text: null,
        dropped: { text: '', reason: 'no-claim' },
        rewritten: false,
        claim: null,
        check: null,
      });
      expect(ctx.requests).toHaveLength(2);
      expect(ctx.requests[1].system).toBe(NON_FICTION_SUMMARIES_SYSTEM);
      expect(ctx.requests[1].user).toBe(`<chapter>\nThe chapter.\n</chapter>\n\n${NON_FICTION_SUMMARIES_EMPTY_RETRY}`);
    }
  });

  it('keeps the summary the second answer gives after an empty claim', async () => {
    const ctx = fakeStepContext({}, inTurn({ claim: '', support: '' }, GOOD));
    expect(await writeNonFictionSummary(ctx, through, 'A title page.\n\nThe chapter.', null, later)).toEqual({
      through,
      text: `${GOOD.claim} ${GOOD.support}`,
      dropped: null,
      rewritten: false,
      claim: GOOD.claim,
      check: UNCHANGED,
    });
  });

  it('asks nothing for an empty stretch, and leaves the unit out on an answer of another shape', async () => {
    const story = fakeStepContext({}, () => '{"summary": "Things happen."}');
    await expect(writeNonFictionSummary(story, through, 'The chapter.', null, later)).rejects.toBeInstanceOf(AiUnitSkipped);
    expect(story.requests).toHaveLength(2);
    const blank = fakeStepContext({});
    expect(await writeNonFictionSummary(blank, through, '  ', null, later)).toEqual({
      through,
      text: null,
      dropped: null,
      rewritten: false,
      claim: null,
      check: null,
    });
    expect(blank.requests).toEqual([]);
  });

  it('rewrites a summary that names a later term, sending its parts apart, and keeps the new claim', async () => {
    const leak = { claim: 'Habits are loops.', support: 'This prepares the keystone habit.' };
    const ctx = fakeStepContext({}, inTurn(leak, { ...GOOD, claim: 'Habits are loops.' }));
    const result = await writeNonFictionSummary(ctx, through, 'The chapter.', null, later);
    expect(result).toMatchObject({ text: `Habits are loops. ${GOOD.support}`, claim: 'Habits are loops.', rewritten: true, dropped: null });
    expect(ctx.requests[1].system).toBe(NON_FICTION_SUMMARIES_REWRITE_SYSTEM);
    expect(ctx.requests[1].user).toBe(
      'claim: "Habits are loops."\nsupport: "This prepares the keystone habit."\n(names keystone habit, not introduced yet)',
    );
  });

  it('rewrites a too long summary once, told its word count, and keeps what fits of one still too long, recording why', async () => {
    const long = { claim: 'A claim.', support: `Dunmore described the loop. Then ${words(NON_FICTION_SUMMARY_MAX_WORDS)}.` };
    const full = `${long.claim} ${long.support}`;
    const ctx = fakeStepContext({}, inTurn(long, long));
    const result = await writeNonFictionSummary(ctx, through, 'The chapter.', null, later);
    expect(result).toEqual({
      through,
      text: 'A claim. Dunmore described the loop.',
      claim: 'A claim.',
      rewritten: true,
      dropped: { text: full, reason: 'too-long' },
      check: UNCHANGED,
    });
    expect(ctx.requests).toHaveLength(3);
    expect(ctx.requests[2].user).toContain('<summary>\nA claim. Dunmore described the loop.\n</summary>');
    expect(ctx.requests[1].user.endsWith('(is 147 words: cut it to at most 110 words)')).toBe(true);
  });

  it('fits the first answer when its rewrite is unusable, and shows nothing when the claim names a later term', async () => {
    const long = { claim: 'A claim.', support: `One ${words(NON_FICTION_SUMMARY_MAX_WORDS)}.` };
    const ctx = fakeStepContext({}, inTurn(long, 'no json'));
    expect(await writeNonFictionSummary(ctx, through, 'The chapter.', null, later)).toMatchObject({ text: 'A claim.', claim: 'A claim.' });
    const leak = { claim: 'The keystone habit rules.', support: 'Dunmore agreed.' };
    const early = fakeStepContext({}, () => JSON.stringify(leak));
    expect(await writeNonFictionSummary(early, through, 'The chapter.', null, later)).toEqual({
      through,
      text: null,
      claim: null,
      rewritten: true,
      dropped: { text: 'The keystone habit rules. Dunmore agreed.', reason: 'names-later-entity' },
      check: null,
    });
    expect(early.requests).toHaveLength(2);
  });
});

describe('the author line', () => {
  it('names the authors as catalogues give them, and says nothing without one', () => {
    expect(authorNames(['Marsh, Edith, 1840-1902', '  Tom  Alder ', 'Tom Alder', 'Reed, Jr.', '', 'Unknown', '<b>'])).toEqual([
      'Edith Marsh',
      'Tom Alder',
      'Reed, Jr.',
      'b',
    ]);
    const plain = nonFictionSummariesRequest('x', null).system;
    for (const authors of [[], [''], ['Unknown'], ['  ']]) expect(nonFictionSummariesRequest('x', null, undefined, authors).system).toBe(plain);
  });

  it('says who "I" is outside quotations and signed passages, before the answer shape, and asks for direct statements', () => {
    const { system, user } = nonFictionSummariesRequest('x', null, undefined, ['Edith Marsh']);
    expect(system).toContain('The book is by Edith Marsh. Whoever speaks in it as "I" or "we" is the author, except in quotations, letters');
    expect(system).toContain('do not write that the author says');
    expect(system!.indexOf('Edith Marsh')).toBeLessThan(system!.indexOf('Answer with JSON only'));
    expect(user).not.toContain('Marsh');
    const two = nonFictionSummariesRequest('x', null, SPANISH_STORY_LEXICON, ['Edith Marsh', 'Tom Alder']).system;
    expect(two).toContain('The book is by Edith Marsh and Tom Alder.');
    expect(two).toContain('is the authors, or one of them');
    expect(two).toContain('Write the summary in Spanish.');
  });

  it('is in the check and its rewrite too', () => {
    const objection = { clause: 'a', statement: 'a', quote: 'b', correction: 'c' };
    expect(nonFictionSummaryCheckRequest('x', 'y', undefined, ['Edith Marsh']).system).toContain('The book is by Edith Marsh.');
    expect(nonFictionSummaryCorrectionRequest(GOOD, [objection], undefined, ['Edith Marsh']).system).toContain('The book is by Edith Marsh.');
    expect(nonFictionSummaryCheckRequest('x', 'y').system).toBe(NON_FICTION_SUMMARY_CHECK_SYSTEM);
  });

  it('lets a summary name the author before the text does, but no later namesake or word', () => {
    const cast = essayCast();
    const base = nonFictionLaterNames(0, cast.text, cast.merge);
    const name = (text: string) => ({ text, pattern: new RegExp(`(?<![\\p{L}])${text}(?![\\p{L}])`, 'giu') });
    const later = { ...base, later: [name('Marsh'), name('Edith Marsh'), name('Harriet Marsh'), name('Edith')] };
    const reason = (text: string, authors: string[]) => nonFictionSummaryProblem(text, knowingAuthors(later, authors))?.reason ?? null;
    expect(reason('Marsh drains the field.', [])).toBe('names-later-entity');
    for (const author of ['Edith Marsh', 'Marsh, Edith', 'EDITH MARSH']) {
      expect(reason('Marsh drains the field.', [author]), author).toBeNull();
      expect(reason('Edith Marsh drains the field.', [author]), author).toBeNull();
    }
    expect(reason('Harriet Marsh drains the field.', ['Edith Marsh'])).toBe('names-later-entity');
    expect(knowingAuthors(later, [])).toBe(later);
  });
});

describe('readSummaryObjections', () => {
  const one = { clause: 'a b', statement: 'a', quote: 'c d', correction: 'e' };
  const wrong = { ...one, verdict: 'contradicted' };
  const right = { ...one, verdict: 'supported', correction: '' };

  it('counts the statements by verdict and keeps those contradicted, from a list wrapped or bare', () => {
    const list = [right, wrong, { ...right, verdict: 'not found' }, { ...right, verdict: 'Not_Found' }];
    const read = { given: 4, verdicts: { supported: 1, contradicted: 1, notFound: 2 }, objections: [one] };
    expect(readSummaryObjections(JSON.stringify({ statements: list }))).toEqual(read);
    expect(readSummaryObjections(JSON.stringify(list))).toEqual(read);
  });

  it('reads the whole list before it looks for what is wrong, however late that comes', () => {
    const many = [...Array.from({ length: 20 }, () => right), wrong];
    expect(readSummaryObjections(JSON.stringify({ statements: many }))).toMatchObject({ given: 21, objections: [one] });
  });

  it('counts nothing for an item of another shape, and leaves a field empty that is missing or far too long', () => {
    const mixed = [wrong, null, 'x', { ...wrong, verdict: 'maybe' }, { ...wrong, quote: 7 }, { ...wrong, correction: 'x'.repeat(600) }];
    expect(readSummaryObjections(JSON.stringify({ statements: mixed }))).toEqual({
      given: 6,
      verdicts: { supported: 0, contradicted: 3, notFound: 0 },
      objections: [one, { ...one, quote: '' }, { ...one, correction: '' }],
    });
  });

  it('is null for an answer without a list, or with no judged statement in it', () => {
    const cut = '{"statements": [{"clause": "a';
    for (const reply of ['', 'All is well.', '{"statements": "none"}', '{"statements": []}', '[{"verdict": 1}]', JSON.stringify(GOOD), cut]) {
      expect(readSummaryObjections(reply), reply).toBeNull();
    }
  });
});

describe('the check of a summary against its stretch', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);
  const CHAPTER =
    'I set the kettle on the stove. The rust comes from the damp air, and not from the iron itself. ' +
    'Mr. Alder lent me his scales. The bar gained nine grains in a week. Oil keeps the damp away.';
  const claim = 'Rust comes from the iron itself.';
  const right = 'Iron rusts because of damp air.';
  const support = 'The bar gained nine grains in a week. It was weighed on scales Alder lent. Oil keeps the damp away.';
  const objection = {
    clause: 'Rust comes from the iron itself',
    statement: 'Iron makes rust.',
    quote: 'The rust comes from the damp air, and not from the iron itself.',
    correction: 'The rust comes from the damp air.',
  };
  const ninety = { claim: right, support: support.replace('nine', 'ninety') };
  const grains = {
    clause: 'gained ninety grains',
    statement: 'The bar gained ninety grains.',
    quote: 'The bar gained nine grains in a week',
    correction: 'It gained nine grains.',
  };
  const write = (reply: ReturnType<typeof inTurn>, language = 'en') => {
    const ctx = fakeStepContext({}, reply);
    return { ctx, result: writeNonFictionSummary(ctx, through, CHAPTER, null, later, { authors: ['Ann Writer'], language }) };
  };
  const objections = (...list: object[]) => ({ statements: list.map((item) => ({ ...item, verdict: 'contradicted' })) });
  const contradicted = (count: number) => ({ supported: 0, contradicted: count, notFound: 0 });

  it('asks for every statement with its quote before its verdict, and no longer says that an empty list is normal', () => {
    const request = nonFictionSummaryCheckRequest(CHAPTER, claim, SPANISH_STORY_LEXICON);
    expect(request.user).toBe(`<chapter>\n${CHAPTER}\n</chapter>\n\n<summary>\n${claim}\n</summary>`);
    expect(request.system).not.toMatch(/empty list|in doubt/u);
    expect(request.system).toContain('one relation each');
    expect(request.system).toContain('a property, material, step or result given to another thing, place or experiment');
    expect(request.system).toContain('leaving out, shortening and rewording are no error');
    expect(request.system).toContain('Write every statement and every correction in Spanish.');
    const { items } = (NON_FICTION_SUMMARY_CHECK_SCHEMA as { properties: { statements: { items: { properties: object } } } }).properties.statements;
    expect(Object.keys(items.properties)).toEqual(['clause', 'statement', 'quote', 'verdict', 'correction']);
    const asked = ['- "clause"', '- "statement"', '- "quote"', '- "verdict"', '- "correction"'].map((field) => request.system!.indexOf(field));
    expect(asked).toEqual([...asked].sort((a, b) => a - b));
    expect(asked[0]).toBeGreaterThan(0);
    expect(validateJson(objections(objection), NON_FICTION_SUMMARY_CHECK_SCHEMA)).toBeNull();
    expect(isStrictCompatible(NON_FICTION_SUMMARY_CHECK_SCHEMA)).toBe(true);
  });

  it('acts only on an objection with its quote in the stretch and its clause in the summary, as whole words', () => {
    const used = (change: object) => checkSummaryObjections([{ ...objection, ...change }], CHAPTER, `${claim} ${support}`)[0];
    expect(used({})).toMatchObject({ quoteFound: true, clauseFound: true, used: true });
    expect(used({ quote: 'the rust comes from the sea air' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ quote: 'The rust comes ... and not from the iron' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ quote: 'the damp air' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ quote: 'ust comes from the damp air' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ clause: 'Rust is made by the kettle' })).toMatchObject({ clauseFound: false, used: false });
    expect(used({ statement: 'Iron makes rust, whatever its words' })).toMatchObject({ used: true });
    expect(used({ correction: '"Rust comes from the iron itself."' })).toMatchObject({ quoteFound: true, clauseFound: true, used: false });
    for (const correction of ['None', '', 'Iron makes rust']) expect(used({ correction })).toMatchObject({ clauseFound: true, used: false });
  });

  it('keeps the summary, and asks nothing more, when no objection holds', async () => {
    const wrong = [
      { ...objection, quote: 'Rust falls from the sky at night' },
      { ...objection, clause: 'Alder made the scales' },
    ];
    const { ctx, result } = write(inTurn({ claim, support }, objections(...wrong)));
    const stored = await result;
    expect(stored).toMatchObject({ text: `${claim} ${support}`, claim, rewritten: false, dropped: null });
    expect(stored.check).toEqual({
      outcome: 'unchanged',
      given: 2,
      verdicts: contradicted(2),
      objections: [
        { ...wrong[0], quoteFound: false, clauseFound: true, used: false },
        { ...wrong[1], quoteFound: true, clauseFound: false, used: false },
      ],
      before: null,
    });
    expect(ctx.requests).toHaveLength(2);
  });

  it('records a clause of one or two words but does not act on it, since right sentences may hold it too', async () => {
    const short = ['bar', 'The bar'].map((clause) => ({ ...grains, clause }));
    const { ctx, result } = write(inTurn(ninety, objections(...short)));
    const stored = await result;
    expect(stored.text).toBe(`${ninety.claim} ${ninety.support}`);
    expect(stored.check).toMatchObject({ outcome: 'unchanged', given: 2, objections: [{ used: false }, { clauseFound: false, used: false }] });
    expect(ctx.requests).toHaveLength(2);
  });

  it('keeps the summary on an answer it cannot read, a refused one and one cut short, without asking again', async () => {
    const cut = new AiError('too-long');
    for (const answer of ['Fine.', '', GOOD, '{"statements": {"delete": "all"}}', '{"statements": []}', new AiUnitSkipped('refused'), cut]) {
      const { ctx, result } = write(inTurn({ claim, support }, answer));
      expect(await result).toMatchObject({
        text: `${claim} ${support}`,
        check: { outcome: 'unreadable', given: 0, verdicts: contradicted(0), objections: [], before: null },
      });
      expect(ctx.requests).toHaveLength(2);
    }
  });

  it('lets a provider error through, from the check as from its rewrite', async () => {
    await expect(write(inTurn({ claim, support }, new Error('offline'))).result).rejects.toThrow('offline');
    await expect(write(inTurn({ claim, support }, objections(objection), new Error('offline'))).result).rejects.toThrow('offline');
  });

  it('puts a wrong claim right with one rewrite, told the clause, what is wrong in it, the quote and the correction', async () => {
    const { ctx, result } = write(inTurn({ claim, support }, objections(objection), { claim: right, support }));
    expect(await result).toEqual({
      through,
      text: `${right} ${support}`,
      claim: right,
      rewritten: false,
      dropped: null,
      check: {
        outcome: 'rewritten',
        given: 1,
        verdicts: contradicted(1),
        objections: [{ ...objection, quoteFound: true, clauseFound: true, used: true }],
        before: `${claim} ${support}`,
      },
    });
    expect(ctx.requests).toHaveLength(3);
    expect(ctx.requests[2].system).toContain('with each wrong statement put right');
    expect(ctx.requests[2].user).toBe(
      `claim: "${claim}"\nsupport: "${support}"\n\n- clause: "${objection.clause}"\n` +
        `  wrong in it: ${objection.statement}\n  words of the stretch: "${objection.quote}"\n` +
        `  what it says instead: ${objection.correction}`,
    );
  });

  it('does not take a rewrite that leaves the wrong clause as it was, whatever words the statement is in', async () => {
    const { result } = write(inTurn(ninety, objections(grains), { ...ninety, support: `${ninety.support} It is iron.` }));
    expect(await result).toMatchObject({ text: `${right} Oil keeps the damp away.`, check: { outcome: 'cut' } });
  });

  it('takes a rewrite that puts right only who did it, though the words after the name stay', async () => {
    const lent = { claim: right, support: 'Alder set the kettle on the stove and weighed the bar. Oil keeps the damp away.' };
    const who = {
      clause: 'weighed the bar',
      statement: 'Alder weighed the bar.',
      quote: 'I set the kettle on the stove',
      correction: 'Ann Writer did.',
    };
    const fixed = { claim: right, support: lent.support.replace('Alder', 'Ann Writer') };
    expect(await write(inTurn(lent, objections(who), fixed)).result).toMatchObject({
      text: `${right} ${fixed.support}`,
      check: { outcome: 'rewritten' },
    });
    expect(await write(inTurn(lent, objections(who), lent)).result).toMatchObject({
      text: `${right} Oil keeps the damp away.`,
      check: { outcome: 'cut' },
    });
  });

  it('does not take other words before a wrong clause for its correction', async () => {
    const lent = { claim: right, support: 'In that week the bar gained ninety grains. Oil keeps the damp away.' };
    for (const support of [
      'Over those days the bar gained ninety grains.',
      'Then the bar gained ninety grains.',
      'It is said the bar gained ninety grains.',
    ]) {
      const { result } = write(inTurn(lent, objections(grains), { claim: right, support: `${support} Oil keeps the damp away.` }));
      expect(await result).toMatchObject({ text: `${right} Oil keeps the damp away.`, check: { outcome: 'cut' } });
    }
  });

  it('puts right a clause of which only half is wrong, and leaves a summary alone that has nothing contradicted', async () => {
    const both = { claim: right, support: 'Damp air rusts iron and brass. Oil keeps the damp away.' };
    const half = { ...objection, clause: 'Damp air rusts iron and brass', statement: 'Damp air rusts brass.' };
    const items = [
      { ...half, statement: 'Damp air rusts iron.', verdict: 'supported', correction: '' },
      { ...half, verdict: 'contradicted' },
    ];
    const fixed = { claim: right, support: 'Damp air rusts iron. Oil keeps the damp away.' };
    const { ctx, result } = write(inTurn(both, { statements: items }, fixed));
    expect(await result).toMatchObject({
      text: `${right} ${fixed.support}`,
      check: {
        outcome: 'rewritten',
        given: 2,
        verdicts: { supported: 1, contradicted: 1, notFound: 0 },
        objections: [{ statement: 'Damp air rusts brass.' }],
      },
    });
    expect(ctx.requests[2].user).toContain('wrong in it: Damp air rusts brass.');
    const unsaid = write(inTurn(both, { statements: [{ ...half, verdict: 'not found' }] }));
    expect(await unsaid.result).toMatchObject({ text: `${both.claim} ${both.support}`, check: { outcome: 'unchanged', objections: [] } });
  });

  it('acts on the first usable objections only, not counting the unusable, and stores few', async () => {
    const lost = { ...grains, quote: 'Nothing of the kind stands there' };
    const { ctx, result } = write(
      inTurn(ninety, objections(...Array.from({ length: 20 }, () => lost), ...Array.from({ length: 8 }, () => grains)), 'no json'),
    );
    const { check } = await result;
    expect(check).toMatchObject({ outcome: 'cut', given: 28, verdicts: contradicted(28) });
    expect(check!.objections).toHaveLength(SUMMARY_OBJECTIONS_STORED);
    expect(check!.objections.map((item) => item.used)).toEqual(
      Array.from({ length: SUMMARY_OBJECTIONS_STORED }, (_, index) => index < SUMMARY_OBJECTIONS),
    );
    expect(ctx.requests[2].user.match(/- clause: /gu)).toHaveLength(SUMMARY_OBJECTIONS);
  });

  it('takes from the rewrite only the part an objection touches', async () => {
    const after = async (parts: { claim: string; support: string }, objected: object[], answer: object) =>
      (await write(inTurn(parts, objections(...objected), answer)).result).text;
    const other = { claim: 'Iron never rusts.', support: 'Alder sold his scales.' };
    expect(await after({ claim, support }, [objection], { ...other, claim: right })).toBe(`${right} ${support}`);
    expect(await after({ claim, support }, [objection], { claim: right })).toBe(`${right} ${support}`);
    expect(await after(ninety, [grains], { ...other, support })).toBe(`${right} ${support}`);
    expect(await after({ claim, support: ninety.support }, [objection, grains], { claim: right, support })).toBe(`${right} ${support}`);
    const across = { ...objection, clause: 'the iron itself. The bar gained' };
    expect(await after({ claim, support }, [across], { claim: right, support: 'The bar grew heavier.' })).toBe(`${right} The bar grew heavier.`);
  });

  it('keeps and records a wrong claim no rewrite put right: too long, unreadable, empty, naming a later term or still wrong', async () => {
    const failing = [
      { claim: `${words(NON_FICTION_SUMMARY_MAX_WORDS)}.`, support },
      'no json',
      { claim: '', support },
      { claim: 'Rust is a keystone habit.', support },
      { claim, support },
    ];
    for (const answer of failing) {
      const { ctx, result } = write(inTurn({ claim, support }, objections(objection), answer));
      expect(await result).toMatchObject({ text: `${claim} ${support}`, claim, check: { outcome: 'unresolved', before: null } });
      expect(ctx.requests).toHaveLength(3);
    }
  });

  it('takes the wrong sentence out of the support when the rewrite fails, with one after it that leans on it', async () => {
    const reply = inTurn(ninety, objections(grains), 'no json');
    const { ctx, result } = write(reply);
    expect(await result).toMatchObject({
      text: `${right} Oil keeps the damp away.`,
      claim: right,
      check: { outcome: 'cut', before: `${ninety.claim} ${ninety.support}` },
    });
    expect(ctx.requests).toHaveLength(3);
    expect((await write(reply, 'de').result).text).toBe(`${right} It was weighed on scales Alder lent. Oil keeps the damp away.`);
  });

  it('still takes out a wrong sentence of the support beside a claim that stays wrong', async () => {
    const { result } = write(inTurn({ claim, support: ninety.support }, objections(objection, grains), 'no json'));
    expect(await result).toMatchObject({ text: `${claim} Oil keeps the damp away.`, claim, check: { outcome: 'unresolved' } });
  });

  it('checks what a form rewrite and a cut to length leave, once', async () => {
    const long = { claim, support: `${words(NON_FICTION_SUMMARY_MAX_WORDS)}.` };
    const rewritten = write(inTurn(long, { claim, support }, objections(objection), { claim: right, support }));
    expect(await rewritten.result).toMatchObject({ text: `${right} ${support}`, rewritten: true, dropped: null, check: { outcome: 'rewritten' } });
    expect(rewritten.ctx.requests).toHaveLength(4);
    const fitted = write(inTurn(long, long, objections(objection), { claim: right, support: '' }));
    expect(await fitted.result).toMatchObject({
      text: right,
      claim: right,
      dropped: { reason: 'too-long' },
      check: { outcome: 'rewritten', before: claim },
    });
  });
});

describe('cutWrongStatements', () => {
  const parts = (claim: string, support: string) => ({ claim, support, text: `${claim} ${support}` });

  it('leaves the claim alone when the whole support is wrong, and tells a statement that lies in the claim', () => {
    const summary = parts('Salt keeps meat.', 'Smoke spoils it at once.');
    expect(cutWrongStatements(summary, ['Smoke spoils it'])).toEqual({
      parts: { claim: 'Salt keeps meat.', support: '', text: 'Salt keeps meat.' },
      claimWrong: false,
    });
    expect(cutWrongStatements(summary, ['Salt keeps'])).toEqual({ parts: summary, claimWrong: true });
  });

  it('takes out every sentence a statement runs over, and nothing for one that is not there', () => {
    const summary = parts('Salt keeps meat.', 'Smoke dries it. Ice spoils it. Vinegar keeps fish.');
    expect(cutWrongStatements(summary, ['dries it. Ice spoils']).parts.text).toBe('Salt keeps meat. Vinegar keeps fish.');
    expect(cutWrongStatements(summary, ['Honey keeps fruit'])).toEqual({ parts: summary, claimWrong: false });
  });
});

describe('the clauses of a sentence', () => {
  const claim = 'Salt keeps meat.';
  const cut = (support: string, wrong: string[], language = 'en') =>
    cutWrongStatements({ claim, support, text: `${claim} ${support}` }, wrong, undefined, language).parts.support;

  it('loses only the wrong clause of a sentence cut at its semicolons, and still reads as a sentence', () => {
    const support = 'Smoke dries it; ice spoils it; vinegar keeps fish. Honey keeps fruit.';
    expect(cut(support, ['ice spoils it'])).toBe('Smoke dries it; vinegar keeps fish. Honey keeps fruit.');
    expect(cut(support, ['Smoke dries it'])).toBe('Ice spoils it; vinegar keeps fish. Honey keeps fruit.');
    expect(cut(support, ['vinegar keeps fish'])).toBe('Smoke dries it; ice spoils it. Honey keeps fruit.');
    expect(cut(support, ['Smoke dries it; ice spoils it; vinegar keeps fish'])).toBe('Honey keeps fruit.');
  });

  it('is not cut at a comma, a colon or a dash, nor at a semicolon in brackets or quotation marks', () => {
    for (const mark of [',', ':', ' \u2013']) expect(cut(`Smoke dries it${mark} ice spoils it.`, ['ice spoils it'])).toBe('');
    expect(cut('Smoke dries it (fish; not meat); ice spoils it.', ['not meat); ice'])).toBe('');
    expect(cut('Smoke dries it (fish; not meat) in days.', ['dries it (fish'])).toBe('');
    expect(cut('She wrote \u201Csmoke dries; ice spoils\u201D of meat.', ['ice spoils\u201D of meat'])).toBe('');
  });

  it('takes with a wrong clause those that lean on it, a remnant of a list and all a colon led into, but no sentence that leans on a right one', () => {
    expect(cut('Ice spoils it; which nobody wants; vinegar keeps fish.', ['Ice spoils it'])).toBe('Vinegar keeps fish.');
    expect(cut('Ice spoils it; through it comes the rot; the second is damp; vinegar keeps fish.', ['Ice spoils it'])).toBe('Vinegar keeps fish.');
    expect(cut('Ann sold brine and salt; herrings; oil.', ['sold brine and salt'])).toBe('');
    expect(cut('She lists the salted meats; casks of brine and oil; and the prices of each.', ['She lists the salted meats'])).toBe('');
    expect(cut('Three things spoil it: warm ice; plain water from ponds; the long summer heat.', ['Three things spoil it: warm ice'])).toBe('');
    expect(cut('Ice spoils it; vinegar keeps fish. It is sour.', ['Ice spoils it'])).toBe('Vinegar keeps fish. It is sour.');
    expect(cut('Vinegar keeps fish; ice spoils it. It is cold.', ['ice spoils it'])).toBe('Vinegar keeps fish.');
  });

  it('keeps in another language only what stands before the first wrong clause', () => {
    expect(cut('Der Rauch trocknet es; das Eis verdirbt es; der Essig erh\u00E4lt den Fisch. Honig hilft.', ['das Eis verdirbt es'], 'de')).toBe(
      'Der Rauch trocknet es. Honig hilft.',
    );
    expect(cut('Das Eis verdirbt es; der Essig erh\u00E4lt den Fisch.', ['Das Eis verdirbt es'], 'de')).toBe('');
    expect(
      cut(
        '\u039F \u03BA\u03B1\u03C0\u03BD\u03CC\u03C2; \u03A4\u03BF \u03BE\u03AF\u03B4\u03B9 \u03B5\u03B4\u03CE.',
        ['\u03A4\u03BF \u03BE\u03AF\u03B4\u03B9 \u03B5\u03B4\u03CE'],
        'el',
      ),
    ).toBe('');
  });

  it('are what a summary with a later name or too many words gives up before a whole sentence', () => {
    const cast = essayCast();
    const later = nonFictionLaterNames(0, cast.text, cast.merge);
    const fit = (first: string, support: string, language: string | null = null) =>
      fitNonFictionSummary({ claim: first, support }, later, language)?.text ?? null;
    const support = 'Dunmore described the loop; this prepares the keystone habit; Vance rejected willpower.';
    expect(fit(claim, support)).toBe(`${claim} Dunmore described the loop; Vance rejected willpower.`);
    expect(fit(claim, support, 'de')).toBe(`${claim} Dunmore described the loop.`);
    expect(fit(claim, `Dunmore described the loop; ${words(80)}; ${words(80)}.`)).toBe(`${claim} Dunmore described the loop; ${words(80)}.`);
    expect(fit('Habits are loops; the keystone habit rules; willpower fades.', 'Vance agreed.')).toBe('Habits are loops. Vance agreed.');
    expect(fit(`Habits are loops; ${words(150)}.`, '')).toBe('Habits are loops.');
    expect(fit('The keystone habit rules; habits are loops.', 'Vance agreed.')).toBeNull();
  });
});

describe('nonFictionSummariesAiStep', () => {
  const step = nonFictionSummariesAiStep();
  const cast = essayCast();
  const results = (summaries: Record<string, NonFictionSummaryStepResult> = {}) => ({
    text: { book: cast.text },
    merge: { book: cast.merge },
    summaries,
  });

  it('is the summaries step of the story pipeline in id, slot, order, flags and what it reads', () => {
    expect(step).toMatchObject({ id: 'summaries', version: 5, slot: 'fast', dependsOn: ['text', 'merge'], sequential: true, optional: true });
    expect(step.units(fakeStepContext(results()))).toEqual([{ id: 'c1' }, { id: 'c2' }]);
  });

  it('chains the units: chapter two sees the summary of chapter one, which changes its fingerprint', async () => {
    const first = fakeStepContext(results(), () => JSON.stringify(GOOD));
    const one = (await step.run(first, { id: 'c1' })) as NonFictionSummaryStepResult;
    expect(one.claim).toBe(GOOD.claim);
    expect(first.requests[0].user.startsWith('<chapter>\nChapter One')).toBe(true);
    const second = fakeStepContext(results({ c1: one }), () => JSON.stringify({ claim: 'A keystone habit changes others.', support: '' }));
    const two = (await step.run(second, { id: 'c2' })) as NonFictionSummaryStepResult;
    expect(second.requests[0].user.startsWith(`<before>\n${one.text}\n</before>`)).toBe(true);
    expect(two).toMatchObject({ text: 'A keystone habit changes others.', claim: 'A keystone habit changes others.' });
    expect(step.fingerprint(second, { id: 'c2' })).not.toBe(step.fingerprint(fakeStepContext(results()), { id: 'c2' }));
  });

  it('takes the plural of a later name for a known word in English only', async () => {
    const { text } = cast;
    const passages = text.passages.map((passage, index) => (index === 0 ? { ...passage, text: `${passage.text} Many keystone habits.` } : passage));
    const answer = { claim: 'Some habits are loops.', support: 'The keystone habit comes first.' };
    const written = async (language: string) => {
      const given = { ...results(), text: { book: { ...text, passages } } };
      const ctx = fakeStepContext(given, inTurn(answer, answer), { text: { language } as BookFileTextRow });
      return ((await step.run(ctx, { id: 'c1' })) as NonFictionSummaryStepResult).dropped?.reason ?? null;
    };
    expect(await written('en')).toBeNull();
    expect(await written('de')).toBe('names-later-entity');
  });

  it('takes the authors from the subject, and the check prompts and the author line count in the fingerprint', async () => {
    const run = fakeStepContext(results(), inTurn(GOOD), { authors: ['Writer, Ann'] });
    await step.run(run, { id: 'c1' });
    for (const request of run.requests) expect(request.system).toContain('The book is by Ann Writer.');
    const print = (authors: string[]) => step.fingerprint(fakeStepContext(results(), undefined, { authors }), { id: 'c1' });
    expect(print(['Ann Writer'])).toBe(print(['Writer, Ann']));
    expect(print(['Ann Writer'])).not.toBe(print(['Ben Writer']));
    expect(print([])).not.toBe(print(['Ann Writer']));
  });
});
