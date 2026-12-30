import { createHash } from 'crypto';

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
const NO_OBJECTION = '{"objections": []}';
const UNCHANGED = { outcome: 'unchanged', given: 0, objections: [], before: null };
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
    ).toBe('6a1eab467905e3c3');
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
    const objection = { statement: 'a', quote: 'b', correction: 'c' };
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
  const one = { statement: 'a b', quote: 'c d', correction: 'e' };

  it('reads the list, wrapped or bare, and leaves out what is no objection', () => {
    expect(readSummaryObjections(NO_OBJECTION)).toEqual({ given: 0, objections: [] });
    expect(readSummaryObjections(JSON.stringify([one]))).toEqual({ given: 1, objections: [one] });
    const mixed = [one, null, 'x', { ...one, quote: 7 }, { ...one, statement: ' ' }, { ...one, correction: 'x'.repeat(600) }];
    expect(readSummaryObjections(JSON.stringify({ objections: mixed }))).toEqual({ given: 6, objections: [one] });
    const many = Array.from({ length: 50 }, () => one);
    expect(readSummaryObjections(JSON.stringify({ objections: many }))).toMatchObject({ given: 50, objections: many.slice(0, SUMMARY_OBJECTIONS) });
  });

  it('is null for an answer without a list', () => {
    for (const reply of ['', 'All is well.', '{"objections": "none"}', JSON.stringify(GOOD), '{"objections": [{"statement": "a']) {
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
    statement: 'Rust comes from the iron itself',
    quote: 'The rust comes from the damp air, and not from the iron itself.',
    correction: 'The rust comes from the damp air.',
  };
  const ninety = { claim: right, support: support.replace('nine', 'ninety') };
  const grains = { statement: 'gained ninety grains', quote: 'The bar gained nine grains in a week', correction: 'It gained nine grains.' };
  const write = (reply: ReturnType<typeof inTurn>, language = 'en') => {
    const ctx = fakeStepContext({}, reply);
    return { ctx, result: writeNonFictionSummary(ctx, through, CHAPTER, null, later, { authors: ['Ann Writer'], language }) };
  };
  const objections = (...list: unknown[]) => ({ objections: list });

  it('asks only for what the stretch contradicts, an empty list being the normal answer, under a strict schema', () => {
    const request = nonFictionSummaryCheckRequest(CHAPTER, claim, SPANISH_STORY_LEXICON);
    expect(request.user).toBe(`<chapter>\n${CHAPTER}\n</chapter>\n\n<summary>\n${claim}\n</summary>`);
    expect(request.system).toContain('an empty list is the normal answer');
    expect(request.system).toContain('Write every correction in Spanish.');
    expect(validateJson(objections(objection), NON_FICTION_SUMMARY_CHECK_SCHEMA)).toBeNull();
    expect(isStrictCompatible(NON_FICTION_SUMMARY_CHECK_SCHEMA)).toBe(true);
  });

  it('acts only on an objection with its quote in the stretch and its statement in the summary, as whole words', () => {
    const used = (change: object) => checkSummaryObjections([{ ...objection, ...change }], CHAPTER, `${claim} ${support}`)[0];
    expect(used({})).toMatchObject({ quoteFound: true, statementFound: true, used: true });
    expect(used({ quote: 'the rust comes from the sea air' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ quote: 'The rust comes ... and not from the iron' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ quote: 'the damp air' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ quote: 'ust comes from the damp air' })).toMatchObject({ quoteFound: false, used: false });
    expect(used({ statement: 'Rust is made by the kettle' })).toMatchObject({ statementFound: false, used: false });
    expect(used({ correction: '"Rust comes from the iron itself."' })).toMatchObject({ quoteFound: true, statementFound: true, used: false });
    expect(used({ correction: 'None' })).toMatchObject({ used: false });
  });

  it('keeps the summary, and asks nothing more, when no objection holds', async () => {
    const wrong = [
      { ...objection, quote: 'Rust falls from the sky at night' },
      { ...objection, statement: 'Alder made the scales' },
    ];
    const { ctx, result } = write(inTurn({ claim, support }, objections(...wrong)));
    const stored = await result;
    expect(stored).toMatchObject({ text: `${claim} ${support}`, claim, rewritten: false, dropped: null });
    expect(stored.check).toEqual({
      outcome: 'unchanged',
      given: 2,
      objections: [
        { ...wrong[0], quoteFound: false, statementFound: true, used: false },
        { ...wrong[1], quoteFound: true, statementFound: false, used: false },
      ],
      before: null,
    });
    expect(ctx.requests).toHaveLength(2);
  });

  it('records a statement of one or two words but does not act on it, since right sentences may hold it too', async () => {
    const short = ['bar', 'The bar'].map((statement) => ({ ...grains, statement }));
    const { ctx, result } = write(inTurn(ninety, objections(...short)));
    const stored = await result;
    expect(stored.text).toBe(`${ninety.claim} ${ninety.support}`);
    expect(stored.check).toMatchObject({ outcome: 'unchanged', given: 2, objections: [{ used: false }, { statementFound: false, used: false }] });
    expect(ctx.requests).toHaveLength(2);
  });

  it('keeps the summary on an answer it cannot read, a refused one and one cut short, without asking again', async () => {
    const cut = new AiError('too-long');
    for (const answer of ['Fine.', '', GOOD, '{"objections": {"delete": "all"}}', new AiUnitSkipped('refused'), cut]) {
      const { ctx, result } = write(inTurn({ claim, support }, answer));
      expect(await result).toMatchObject({ text: `${claim} ${support}`, check: { outcome: 'unreadable', given: 0, objections: [], before: null } });
      expect(ctx.requests).toHaveLength(2);
    }
  });

  it('lets a provider error through, from the check as from its rewrite', async () => {
    await expect(write(inTurn({ claim, support }, new Error('offline'))).result).rejects.toThrow('offline');
    await expect(write(inTurn({ claim, support }, objections(objection), new Error('offline'))).result).rejects.toThrow('offline');
  });

  it('puts a wrong claim right with one rewrite, told the statement, the quote and the correction', async () => {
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
        objections: [{ ...objection, quoteFound: true, statementFound: true, used: true }],
        before: `${claim} ${support}`,
      },
    });
    expect(ctx.requests).toHaveLength(3);
    expect(ctx.requests[2].system).toContain('with each wrong statement put right');
    expect(ctx.requests[2].user).toBe(
      `claim: "${claim}"\nsupport: "${support}"\n\n- wrong statement: "${objection.statement}"\n` +
        `  words of the stretch: "${objection.quote}"\n  what it says instead: ${objection.correction}`,
    );
  });

  it('takes from the rewrite only the part an objection touches', async () => {
    const after = async (parts: { claim: string; support: string }, objected: unknown[], answer: object) =>
      (await write(inTurn(parts, objections(...objected), answer)).result).text;
    const other = { claim: 'Iron never rusts.', support: 'Alder sold his scales.' };
    expect(await after({ claim, support }, [objection], { ...other, claim: right })).toBe(`${right} ${support}`);
    expect(await after({ claim, support }, [objection], { claim: right })).toBe(`${right} ${support}`);
    expect(await after(ninety, [grains], { ...other, support })).toBe(`${right} ${support}`);
    expect(await after({ claim, support: ninety.support }, [objection, grains], { claim: right, support })).toBe(`${right} ${support}`);
    const across = { ...objection, statement: 'the iron itself. The bar gained' };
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

describe('nonFictionSummariesAiStep', () => {
  const step = nonFictionSummariesAiStep();
  const cast = essayCast();
  const results = (summaries: Record<string, NonFictionSummaryStepResult> = {}) => ({
    text: { book: cast.text },
    merge: { book: cast.merge },
    summaries,
  });

  it('is the summaries step of the story pipeline in id, slot, order, flags and what it reads', () => {
    expect(step).toMatchObject({ id: 'summaries', version: 4, slot: 'fast', dependsOn: ['text', 'merge'], sequential: true, optional: true });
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
