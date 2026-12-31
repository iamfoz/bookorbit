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
  NON_FICTION_SUMMARY_LOOK_SCHEMA,
  NON_FICTION_SUMMARY_LOOK_SYSTEM,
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
  nonFictionSummaryLookRequest,
  nonFictionSummaryProblem,
  objectionsToLookAt,
  passageRound,
  readNonFictionSummaryAnswer,
  readSummaryLook,
  readSummaryObjections,
  rewrittenClauses,
  summarySentences,
  writeNonFictionSummary,
  type CheckedObjection,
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
const UNCHANGED = { outcome: 'unchanged', given: 1, verdicts: JUDGED, objections: [], second: null, rewrite: null, before: null };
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
        .update(NON_FICTION_SUMMARY_LOOK_SYSTEM)
        .digest('hex')
        .slice(0, 16),
    ).toBe('eea5b1a95494cf14');
    expect(
      createHash('sha256')
        .update(JSON.stringify(nonFictionSummaryCheckRequest('x', 'y')))
        .digest('hex')
        .slice(0, 16),
    ).toBe('3abe9683a3d2904a');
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
    const objection = { clause: 'a', statement: 'a', passage: 'b', correction: 'c' };
    expect(nonFictionSummaryCheckRequest('x', 'y', undefined, ['Edith Marsh']).system).toContain('The book is by Edith Marsh.');
    expect(nonFictionSummaryCorrectionRequest(GOOD, [objection], undefined, ['Edith Marsh']).system).toContain('The book is by Edith Marsh.');
    expect(nonFictionSummaryLookRequest('x', [], undefined, ['Edith Marsh']).system).toContain('Whoever speaks in it as "I" or "we" is the author');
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
  const lost = { ...right, verdict: 'not found' };

  it('counts the statements by verdict and keeps those contradicted or not found, from a list wrapped or bare', () => {
    const list = [right, wrong, { ...right, verdict: 'not found' }, { ...right, verdict: 'Not_Found' }];
    const read = { given: 4, verdicts: { supported: 1, contradicted: 1, notFound: 2 }, objections: [wrong, lost, lost] };
    expect(readSummaryObjections(JSON.stringify({ statements: list }))).toEqual(read);
    expect(readSummaryObjections(JSON.stringify(list))).toEqual(read);
  });

  it('reads the whole list before it looks for what is wrong, however late that comes', () => {
    const many = [...Array.from({ length: 20 }, () => right), wrong];
    expect(readSummaryObjections(JSON.stringify({ statements: many }))).toMatchObject({ given: 21, objections: [wrong] });
  });

  it('counts nothing for an item of another shape, and leaves a field empty that is missing or far too long', () => {
    const mixed = [wrong, null, 'x', { ...wrong, verdict: 'maybe' }, { ...wrong, quote: 7 }, { ...wrong, correction: 'x'.repeat(600) }];
    expect(readSummaryObjections(JSON.stringify({ statements: mixed }))).toEqual({
      given: 6,
      verdicts: { supported: 0, contradicted: 3, notFound: 0 },
      objections: [wrong, { ...wrong, quote: '' }, { ...wrong, correction: '' }],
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
    verdict: 'contradicted' as const,
    clause: 'Rust comes from the iron itself',
    statement: 'Iron makes rust.',
    quote: 'The rust comes from the damp air, and not from the iron itself.',
    correction: 'The rust comes from the damp air.',
  };
  const ninety = { claim: right, support: support.replace('nine', 'ninety') };
  const grains = {
    verdict: 'contradicted' as const,
    clause: 'gained ninety grains',
    statement: 'The bar gained ninety grains.',
    quote: 'The bar gained nine grains in a week',
    correction: 'It gained nine grains.',
  };
  type Judge = (text: string) => object;
  type Look = string | Error | Judge;
  const confirm: Judge = () => ({ verdict: 'contradicted', correction: '' });
  const pass: Judge = () => ({ verdict: 'supported', correction: '' });
  const isLook = (request: { user: string }) => request.user.startsWith('<summary>');
  const looksOf = (ctx: ReturnType<typeof fakeStepContext>) => ctx.requests.filter(isLook);
  const statementsIn = (user: string) => Array.from(user.matchAll(/^\d+\. statement: (.*)$/gmu), (match) => match[1]);
  /** The answers in turn, with each look answered from its own list: at the statements, then at the rewrite. */
  const looking = (looks: Look[], ...answers: unknown[]) => {
    const inOrder = inTurn(...answers);
    let [asked, looked] = [0, 0];
    return (request: { user: string }) => {
      if (!isLook(request)) return inOrder(request, asked++);
      const look = looks[looked] ?? [confirm, pass][looked];
      looked++;
      if (typeof look !== 'function') return look;
      const items = statementsIn(request.user).map((text, index) => ({ number: index + 1, statement: text, says: 'x', ...look(text) }));
      return JSON.stringify({ statements: items });
    };
  };
  const turns = (...answers: unknown[]) => looking([], ...answers);
  const write = (reply: ReturnType<typeof looking>, language = 'en', chapter = CHAPTER) => {
    const ctx = fakeStepContext({}, reply);
    return { ctx, result: writeNonFictionSummary(ctx, through, chapter, null, later, { authors: ['Ann Writer'], language }) };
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

  it('looks again only at an objection with its quote in the stretch and its clause in the summary, as whole words', () => {
    const used = (change: object) => {
      const summary = `${claim} ${support}`;
      const checked = checkSummaryObjections([{ ...objection, ...change }], CHAPTER, summary);
      return { ...checked[0], used: objectionsToLookAt(checked, summary).length > 0 };
    };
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
    const { ctx, result } = write(turns({ claim, support }, objections(...wrong)));
    const stored = await result;
    expect(stored).toMatchObject({ text: `${claim} ${support}`, claim, rewritten: false, dropped: null });
    expect(stored.check).toEqual({
      outcome: 'unchanged',
      given: 2,
      verdicts: contradicted(2),
      objections: [
        { ...wrong[0], quoteFound: false, clauseFound: true, second: null, rewrite: null, used: false },
        { ...wrong[1], quoteFound: true, clauseFound: false, second: null, rewrite: null, used: false },
      ],
      second: null,
      rewrite: null,
      before: null,
    });
    expect(ctx.requests).toHaveLength(2);
  });

  it('records a clause of one or two words but does not act on it, since right sentences may hold it too', async () => {
    const short = ['bar', 'The bar'].map((clause) => ({ ...grains, clause }));
    const { ctx, result } = write(turns(ninety, objections(...short)));
    const stored = await result;
    expect(stored.text).toBe(`${ninety.claim} ${ninety.support}`);
    expect(stored.check).toMatchObject({ outcome: 'unchanged', given: 2, objections: [{ used: false }, { clauseFound: false, used: false }] });
    expect(ctx.requests).toHaveLength(2);
  });

  it('keeps the summary on an answer it cannot read, a refused one and one cut short, without asking again', async () => {
    const cut = new AiError('too-long');
    for (const answer of ['Fine.', '', GOOD, '{"statements": {"delete": "all"}}', '{"statements": []}', new AiUnitSkipped('refused'), cut]) {
      const { ctx, result } = write(turns({ claim, support }, answer));
      expect(await result).toMatchObject({
        text: `${claim} ${support}`,
        check: { outcome: 'unreadable', given: 0, verdicts: contradicted(0), objections: [], second: null, rewrite: null, before: null },
      });
      expect(ctx.requests).toHaveLength(2);
    }
  });

  it('lets a provider error through, from the check as from its rewrite', async () => {
    await expect(write(turns({ claim, support }, new Error('offline'))).result).rejects.toThrow('offline');
    await expect(write(turns({ claim, support }, objections(objection), new Error('offline'))).result).rejects.toThrow('offline');
  });

  it('puts a wrong claim right with one rewrite, told the clause, what is wrong in it, its passage and the correction', async () => {
    const { ctx, result } = write(turns({ claim, support }, objections(objection), { claim: right, support }));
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
        objections: [{ ...objection, quoteFound: true, clauseFound: true, second: 'contradicted', rewrite: 'supported', used: true }],
        second: 'read',
        rewrite: 'passed',
        before: `${claim} ${support}`,
      },
    });
    expect(ctx.requests).toHaveLength(5);
    expect(ctx.requests[3].system).toContain('with each wrong statement put right');
    expect(ctx.requests[3].user).toBe(
      `claim: "${claim}"\nsupport: "${support}"\n\n- clause: "${objection.clause}"\n` +
        `  wrong in it: ${objection.statement}\n  passage of the stretch: I set the kettle on the stove. ${objection.quote} Mr. Alder lent me his scales.\n` +
        `  what it says instead: ${objection.correction}`,
    );
  });

  it('does not take a rewrite that leaves the wrong clause as it was, whatever words the statement is in', async () => {
    const { result } = write(turns(ninety, objections(grains), { ...ninety, support: `${ninety.support} It is iron.` }));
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
    expect(await write(turns(lent, objections(who), fixed)).result).toMatchObject({
      text: `${right} ${fixed.support}`,
      check: { outcome: 'rewritten' },
    });
    expect(await write(turns(lent, objections(who), lent)).result).toMatchObject({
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
      const { result } = write(turns(lent, objections(grains), { claim: right, support: `${support} Oil keeps the damp away.` }));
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
    const { ctx, result } = write(turns(both, { statements: items }, fixed));
    expect(await result).toMatchObject({
      text: `${right} ${fixed.support}`,
      check: {
        outcome: 'rewritten',
        given: 2,
        verdicts: { supported: 1, contradicted: 1, notFound: 0 },
        objections: [{ statement: 'Damp air rusts brass.' }],
      },
    });
    expect(ctx.requests[3].user).toContain('wrong in it: Damp air rusts brass.');
    const unsaid = write(turns(both, { statements: [{ ...half, quote: '', verdict: 'not found' }] }));
    expect(await unsaid.result).toMatchObject({ text: `${both.claim} ${both.support}`, check: { outcome: 'unchanged', objections: [] } });
  });

  it('acts on the first usable objections only, not counting the unusable, and stores few', async () => {
    const lost = { ...grains, quote: 'Nothing of the kind stands there' };
    const { ctx, result } = write(
      turns(ninety, objections(...Array.from({ length: 20 }, () => lost), ...Array.from({ length: 8 }, () => grains)), 'no json'),
    );
    const { check } = await result;
    expect(check).toMatchObject({ outcome: 'cut', given: 28, verdicts: contradicted(28) });
    expect(check!.objections).toHaveLength(SUMMARY_OBJECTIONS_STORED);
    expect(check!.objections.map((item) => item.used)).toEqual(
      Array.from({ length: SUMMARY_OBJECTIONS_STORED }, (_, index) => index < SUMMARY_OBJECTIONS),
    );
    expect(ctx.requests[3].user.match(/- clause: /gu)).toHaveLength(SUMMARY_OBJECTIONS);
  });

  it('takes from the rewrite only the part an objection touches', async () => {
    const after = async (parts: { claim: string; support: string }, objected: object[], answer: object) =>
      (await write(turns(parts, objections(...objected), answer)).result).text;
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
      const { ctx, result } = write(turns({ claim, support }, objections(objection), answer));
      expect(await result).toMatchObject({ text: `${claim} ${support}`, claim, check: { outcome: 'unresolved', rewrite: null, before: null } });
      expect(ctx.requests).toHaveLength(4);
    }
  });

  it('takes the wrong sentence out of the support when the rewrite fails, with one after it that leans on it', async () => {
    const reply = () => turns(ninety, objections(grains), 'no json');
    const { ctx, result } = write(reply());
    expect(await result).toMatchObject({
      text: `${right} Oil keeps the damp away.`,
      claim: right,
      check: { outcome: 'cut', before: `${ninety.claim} ${ninety.support}` },
    });
    expect(ctx.requests).toHaveLength(4);
    expect((await write(reply(), 'de').result).text).toBe(`${right} It was weighed on scales Alder lent. Oil keeps the damp away.`);
  });

  it('still takes out a wrong sentence of the support beside a claim that stays wrong', async () => {
    const { result } = write(turns({ claim, support: ninety.support }, objections(objection, grains), 'no json'));
    expect(await result).toMatchObject({ text: `${claim} Oil keeps the damp away.`, claim, check: { outcome: 'unresolved' } });
  });

  it('checks what a form rewrite and a cut to length leave, once', async () => {
    const long = { claim, support: `${words(NON_FICTION_SUMMARY_MAX_WORDS)}.` };
    const rewritten = write(turns(long, { claim, support }, objections(objection), { claim: right, support }));
    expect(await rewritten.result).toMatchObject({ text: `${right} ${support}`, rewritten: true, dropped: null, check: { outcome: 'rewritten' } });
    expect(rewritten.ctx.requests).toHaveLength(6);
    const fitted = write(turns(long, long, objections(objection), { claim: right, support: '' }));
    expect(await fitted.result).toMatchObject({
      text: right,
      claim: right,
      dropped: { reason: 'too-long' },
      check: { outcome: 'rewritten', before: claim },
    });
  });

  describe('and the second look at what it does not support', () => {
    const DYE = {
      chapter:
        'The two dyers quarrelled for years. Not that the older vat was slower than the new one; it was quicker, and cost less to heat. ' +
        'Hanna asked Osric, before the guests came, that he would teach her the knots after supper and not at table. Osric agreed. ' +
        'Madder gives a red that lasts. Weld gives a yellow, and it fades within the year.',
      claim: 'The older vat was quicker than the new one.',
      support: 'Hanna asked Osric to teach her the knots after supper. Madder and weld give lasting colours.',
    };
    const vat = {
      clause: 'The older vat was quicker than the new one',
      statement: 'The older vat was quicker than the new one.',
      quote: 'the older vat was slower than the new one',
      verdict: 'contradicted',
      correction: 'The older vat was slower than the new one.',
    };
    const knots = {
      clause: 'Osric asked Hanna to teach him the knots',
      statement: 'Osric asked Hanna to teach him the knots.',
      quote: 'he would teach her the knots after supper',
      verdict: 'contradicted',
      correction: 'Hanna asked Osric to teach her.',
    };
    const weld = {
      clause: 'Madder and weld give lasting colours',
      statement: 'Weld gives a lasting colour.',
      quote: 'Weld gives a yellow, and it',
      verdict: 'not found',
      correction: '',
    };
    const parts = { claim: DYE.claim, support: DYE.support };
    const before = `${DYE.claim} ${DYE.support}`;
    const swapped = { claim: DYE.claim, support: DYE.support.replace('Hanna asked Osric to teach her', 'Osric asked Hanna to teach him') };
    const dye = (looks: Look[], summary: object, statements: object[], ...rewrite: unknown[]) =>
      write(looking(looks, summary, { statements }, ...rewrite), 'en', DYE.chapter);
    const as =
      (verdict: string, correction = ''): Judge =>
      () => ({ verdict, correction });

    it('gives a quote its whole sentences and one on either side, within its paragraph', () => {
      const passage = passageRound(vat.quote, DYE.chapter)!;
      expect(passage).toBe(DYE.chapter.slice(0, DYE.chapter.indexOf(' Osric agreed.')));
      expect(passage).toContain('Not that the older vat');
      const blocks = 'One stands first. Two goes here.\n\nThe third vat, said Mr. Orr, holds red dye. It is deep.\nFour comes last.';
      expect(passageRound('third vat, said Mr. Orr', blocks)).toBe('The third vat, said Mr. Orr, holds red dye. It is deep.');
      expect(passageRound('Two goes here. The third vat', blocks)).toBe(`${blocks.slice(0, blocks.indexOf('\nFour')).replace('\n\n', ' ')}`);
      expect(passageRound('It is deep. Four comes', blocks)).toContain('holds red dye. It is deep. Four comes last.');
      expect(passageRound('no such words here', blocks)).toBeNull();
      const long = `Before. ${'The red vat stood by the wall, '.repeat(60)}and nobody moved it. After.`;
      expect(passageRound('and nobody moved it', long)).toBe(long);
    });

    it('drops an objection that the whole passage overturns, though the bare quote bore it out', async () => {
      const { ctx, result } = dye([as('supported')], parts, [vat]);
      const { text, check } = await result;
      expect(looksOf(ctx)[0].user).toContain(
        'passage: The two dyers quarrelled for years. Not that the older vat was slower than the new one; it was quicker',
      );
      expect(text).toBe(before);
      expect(check).toMatchObject({ outcome: 'unchanged', second: 'read', rewrite: null, before: null });
      expect(check!.objections).toEqual([{ ...vat, quoteFound: true, clauseFound: true, second: 'supported', rewrite: null, used: false }]);
      expect(ctx.requests).toHaveLength(3);
    });

    it('tells the second look neither the first verdict nor its correction', async () => {
      const { ctx, result } = dye([as('supported')], swapped, [weld, { ...knots, correction: 'An odd marker.' }]);
      await result;
      const [look] = looksOf(ctx);
      expect(look.user).toBe(
        `<summary>\n${swapped.claim} ${swapped.support}\n</summary>\n\n` +
          `1. statement: ${knots.statement}\n   passage: ${passageRound(knots.quote, DYE.chapter)}\n\n` +
          `2. statement: ${weld.statement}\n   passage: ${passageRound(weld.quote, DYE.chapter)}`,
      );
      expect(look.user).not.toMatch(/contradicted|not found|marker/u);
      expect(look.system).toContain('The book is by Ann Writer.');
      expect(look.system).not.toMatch(/first check|earlier verdict/u);
    });

    it('still acts on a contradicted statement that the second look does not find, with the first correction', async () => {
      const { ctx, result } = dye([as('not found', 'Not to be used.')], swapped, [knots], parts);
      expect(await result).toMatchObject({
        text: before,
        check: { outcome: 'rewritten', objections: [{ second: 'not found', correction: knots.correction, used: true }] },
      });
      expect(ctx.requests[3].user).toContain(`what it says instead: ${knots.correction}`);
    });

    it('acts on a statement not found only when the second look contradicts it and says what is so', async () => {
      const fixed = { ...parts, support: DYE.support.replace('Madder and weld give lasting colours', 'Madder gives a lasting colour') };
      const told = 'Weld gives a yellow that fades within the year.';
      const found = dye([as('contradicted', told)], parts, [weld], fixed);
      expect(await found.result).toMatchObject({
        text: `${fixed.claim} ${fixed.support}`,
        check: { outcome: 'rewritten', objections: [{ verdict: 'not found', second: 'contradicted', correction: told, used: true }] },
      });
      expect(found.ctx.requests[3].user).toContain(`what it says instead: ${told}`);
      for (const look of [
        as('not found', told),
        as('supported', told),
        as('contradicted'),
        as('contradicted', 'None'),
        as('contradicted', weld.statement),
      ]) {
        const { ctx, result } = dye([look], parts, [weld], fixed);
        expect(await result).toMatchObject({ text: before, check: { outcome: 'unchanged', second: 'read', objections: [{ used: false }] } });
        expect(ctx.requests).toHaveLength(3);
      }
    });

    it('prefers the second correction of a contradicted statement, and keeps the first when the second says nothing', async () => {
      const told = 'Hanna asked Osric to teach her the knots after supper.';
      for (const [given, kept] of [
        [told, told],
        ['', knots.correction],
        ['None', knots.correction],
      ]) {
        const { ctx, result } = dye([as('contradicted', given)], swapped, [knots], parts);
        expect((await result).check!.objections[0].correction).toBe(kept);
        expect(ctx.requests[3].user).toContain(`what it says instead: ${kept}`);
      }
    });

    it('changes nothing when the second look cannot be read, and records it', async () => {
      const unread = ['Fine.', '', '{"statements": []}', '{"statements": [{"number": 9, "verdict": "contradicted"}]}', new AiUnitSkipped('refused')];
      for (const look of unread) {
        const { ctx, result } = dye([look], swapped, [knots, weld], parts);
        expect(await result).toMatchObject({
          text: `${swapped.claim} ${swapped.support}`,
          check: {
            outcome: 'unchanged',
            second: 'unreadable',
            rewrite: null,
            objections: [
              { second: 'missing', used: false },
              { second: 'missing', used: false },
            ],
          },
        });
        expect(ctx.requests).toHaveLength(3);
      }
      await expect(dye([new Error('offline')], swapped, [knots]).result).rejects.toThrow('offline');
    });

    it('does not act on a contradicted statement that the second look leaves out', async () => {
      const only = JSON.stringify({ statements: [{ number: 2, statement: 'x', says: 'x', verdict: 'supported', correction: '' }] });
      const { result } = dye([only], swapped, [knots, weld], parts);
      expect((await result).check).toMatchObject({
        outcome: 'unchanged',
        second: 'read',
        objections: [{ second: 'missing' }, { second: 'supported' }],
      });
    });

    it('asks no second time when nothing it can look at is left', async () => {
      const gone = [
        { ...weld, quote: 'Weld gives a' },
        { ...weld, quote: '' },
        { ...weld, quote: 'Weld gives a green that stays' },
        { ...weld, clause: 'Weld is a lasting dye' },
        { ...knots, correction: '' },
      ];
      const { ctx, result } = dye([], swapped, gone);
      const { check } = await result;
      expect(ctx.requests).toHaveLength(2);
      expect(check).toMatchObject({ outcome: 'unchanged', second: null });
      expect(check!.objections.map((item) => item.verdict)).toEqual(['contradicted']);
    });

    it('takes the contradicted ones first when there are too many, and lists all in the order of the summary', () => {
      const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
      const summary = letters.map((letter) => `Vat ${letter} holds dye.`).join(' ');
      const item = (letter: string, verdict: 'contradicted' | 'not found') => ({
        ...{ clause: `Vat ${letter} holds dye`, statement: letter, quote: 'x', correction: 'It holds water.' },
        ...{ verdict, quoteFound: true, clauseFound: true, second: null, rewrite: null, used: false },
      });
      const list = letters.map((letter): CheckedObjection => item(letter, 'ef'.includes(letter) ? 'contradicted' : 'not found')).reverse();
      const looked = objectionsToLookAt([...list.slice(4), ...list.slice(0, 4)], summary).map((one) => one.statement);
      expect(looked).toHaveLength(SUMMARY_OBJECTIONS);
      expect(looked).toContain('e');
      expect(looked).toContain('f');
      expect(looked).toEqual([...looked].sort());
    });

    it('cuts a rewrite that swaps the persons, and leaves the rest of the summary', async () => {
      const wrong = { ...parts, support: DYE.support.replace('Hanna asked Osric to teach her', 'Osric asked Hanna to teach her') };
      const first = { ...knots, clause: 'Osric asked Hanna to teach her the knots', statement: 'Osric asked Hanna to teach Hanna the knots.' };
      const judge: Judge = (text) => ({ verdict: text.startsWith('Osric asked Hanna') ? 'contradicted' : 'supported', correction: '' });
      const { ctx, result } = dye([confirm, judge], wrong, [first], swapped);
      expect(await result).toMatchObject({
        text: `${DYE.claim} Madder and weld give lasting colours.`,
        check: { outcome: 'cut', rewrite: 'rejected', objections: [{ second: 'contradicted', rewrite: 'contradicted', used: true }] },
      });
      const [, look] = looksOf(ctx);
      expect(look.user).toBe(
        `<summary>\n${swapped.claim} ${swapped.support}\n</summary>\n\n` +
          `1. statement: Osric asked Hanna to teach him the knots\n   passage: ${passageRound(knots.quote, DYE.chapter)}`,
      );
      expect(look.system).toBe(looksOf(ctx)[0].system);
      expect(ctx.requests).toHaveLength(5);
      for (const verdict of ['supported', 'not found']) {
        const kept = dye([confirm, as(verdict)], wrong, [first], parts);
        expect(await kept.result).toMatchObject({
          text: before,
          check: { outcome: 'rewritten', rewrite: 'passed', objections: [{ rewrite: verdict }] },
        });
      }
    });

    it('cuts every clause acted on when one is rejected, and takes back the rewritten claim only when that is the one', async () => {
      const slow = { claim: 'The older vat was slower than the new one.', support: swapped.support };
      const wrongVat = {
        ...vat,
        clause: 'The older vat was slower than the new one',
        statement: 'The older vat was slower.',
        correction: 'It was quicker.',
      };
      const fixed = { claim: 'The older vat was quicker and cheaper.', support: DYE.support };
      const about =
        (word: string): Judge =>
        (text) => ({ verdict: text.includes(word) ? 'contradicted' : 'supported', correction: '' });
      const run = (look: Look) => dye([confirm, look], slow, [wrongVat, knots], fixed).result;
      const left = `${slow.claim} Madder and weld give lasting colours.`;
      expect(await run(about('cheaper'))).toMatchObject({ text: left, claim: slow.claim, check: { outcome: 'unresolved', rewrite: 'rejected' } });
      const right = `${fixed.claim} Madder and weld give lasting colours.`;
      expect(await run(about('Hanna'))).toMatchObject({ text: right, claim: fixed.claim, check: { outcome: 'cut', rewrite: 'rejected' } });
      expect(await run(pass)).toMatchObject({ text: `${fixed.claim} ${fixed.support}`, check: { outcome: 'rewritten' } });
      expect(await run('Fine.')).toMatchObject({ text: right, claim: fixed.claim, check: { outcome: 'cut', rewrite: 'unreadable' } });
    });

    it('cuts the support but keeps the rewritten claim when the look at the rewrite cannot be read', async () => {
      const inSupport = dye([confirm, ''], swapped, [knots], parts);
      expect(await inSupport.result).toMatchObject({
        text: `${DYE.claim} Madder and weld give lasting colours.`,
        check: { outcome: 'cut', rewrite: 'unreadable', objections: [{ rewrite: 'missing' }] },
      });
      const slow = { ...parts, claim: 'The older vat was slower than the new one.' };
      const wrongVat = {
        ...vat,
        clause: 'The older vat was slower than the new one',
        statement: 'The older vat was slower.',
        correction: 'It was quicker.',
      };
      expect(await dye([confirm, 'Fine.'], slow, [wrongVat], parts).result).toMatchObject({
        text: before,
        claim: DYE.claim,
        check: { outcome: 'rewritten', rewrite: 'unreadable', before: `${slow.claim} ${slow.support}` },
      });
    });

    it('does not keep a claim it could not judge when that and what is left of the support are too long together', async () => {
      const slow = { claim: 'The older vat was slower than the new one.', support: `Hanna dyed ${words(90)}. ${swapped.support}` };
      const wrongVat = {
        ...vat,
        clause: 'The older vat was slower than the new one',
        statement: 'The older vat was slower.',
        correction: 'It was quicker.',
      };
      const long = { claim: `The older vat was quicker ${words(60)}.`, support: 'Hanna asked Osric to teach her.' };
      const left = `${slow.claim} Hanna dyed ${words(90)}. Madder and weld give lasting colours.`;
      expect(await dye([confirm, 'Fine.'], slow, [wrongVat, knots], long).result).toMatchObject({
        text: left,
        check: { outcome: 'unresolved', rewrite: 'unreadable' },
      });
    });

    it('does not judge a rewrite that only leaves the wrong words out', async () => {
      const both = { ...parts, support: 'Madder gives a red that lasts and never fades.' };
      const never = { ...weld, clause: 'and never fades', statement: 'Madder never fades.', quote: 'Madder gives a red that lasts' };
      const { ctx, result } = dye([as('contradicted', 'It lasts.')], both, [never], { ...both, support: 'Madder gives a red that lasts.' });
      expect(await result).toMatchObject({ text: `${DYE.claim} Madder gives a red that lasts.`, check: { outcome: 'rewritten', rewrite: null } });
      expect(ctx.requests).toHaveLength(4);
    });

    it('works in another language, and asks for its words in it', async () => {
      const chapter =
        'Marta y Tom\u00E1s discutieron. No es que el horno viejo fuera m\u00E1s lento que el nuevo; era m\u00E1s r\u00E1pido. ' +
        '\u00BFQui\u00E9n lo compr\u00F3? Lo compr\u00F3 Marta en Le\u00F3n.';
      const summary = { claim: 'El horno viejo era m\u00E1s r\u00E1pido.', support: 'Tom\u00E1s lo compr\u00F3 en Le\u00F3n.' };
      const items = [
        {
          clause: 'El horno viejo era m\u00E1s r\u00E1pido',
          statement: 'El horno viejo era m\u00E1s r\u00E1pido.',
          quote: 'el horno viejo fuera m\u00E1s lento',
        },
        {
          clause: 'Tom\u00E1s lo compr\u00F3 en Le\u00F3n',
          statement: 'Tom\u00E1s compr\u00F3 el horno.',
          quote: 'Lo compr\u00F3 Marta en Le\u00F3n',
        },
      ].map((item) => ({ ...item, verdict: 'contradicted', correction: 'Es de otro modo.' }));
      const look: Judge = (text) => ({
        verdict: text.startsWith('El horno') ? 'supported' : 'contradicted',
        correction: 'Marta compr\u00F3 el horno.',
      });
      const fixed = { ...summary, support: 'Marta lo compr\u00F3 en Le\u00F3n.' };
      const ctx = fakeStepContext({}, looking([look], summary, { statements: items }, fixed));
      const spanish = { ...later, lexicon: SPANISH_STORY_LEXICON };
      const { text, check } = await writeNonFictionSummary(ctx, through, chapter, null, spanish, { language: 'es' });
      expect(text).toBe(`${fixed.claim} ${fixed.support}`);
      expect(check!.objections.map((item) => item.second)).toEqual(['contradicted', 'supported']);
      const [asked, judged] = looksOf(ctx);
      expect(asked.user).toContain('passage: Marta y Tom\u00E1s discutieron. No es que el horno viejo fuera');
      expect(asked.system).toContain('Write every statement, what the passage says and every correction in Spanish.');
      expect(judged.user).toContain('1. statement: Marta lo compr\u00F3 en Le\u00F3n\n');
    });

    it('has a prompt and a schema that ask for what the passage says before the verdict', () => {
      const fields = ['"number"', '"statement"', '"says"', '"verdict"', '"correction"'].map((field) =>
        NON_FICTION_SUMMARY_LOOK_SYSTEM.indexOf(`- ${field}`),
      );
      expect(fields[0]).toBeGreaterThan(0);
      expect(fields).toEqual([...fields].sort((a, b) => a - b));
      expect(NON_FICTION_SUMMARY_LOOK_SYSTEM).toContain('given to another thing, place or person than the passage gives it to');
      expect(NON_FICTION_SUMMARY_LOOK_SYSTEM).toContain('a "not" lost or added');
      expect(NON_FICTION_SUMMARY_LOOK_SYSTEM).toContain('say what is so, not what is not');
      const { items } = (NON_FICTION_SUMMARY_LOOK_SCHEMA as { properties: { statements: { items: { properties: object } } } }).properties.statements;
      expect(Object.keys(items.properties)).toEqual(['number', 'statement', 'says', 'verdict', 'correction']);
      expect(isStrictCompatible(NON_FICTION_SUMMARY_LOOK_SCHEMA)).toBe(true);
    });
  });
});

describe('readSummaryLook', () => {
  it('reads a verdict by its number, whatever the order, and leaves out what has none', () => {
    const list = [
      { number: 3, verdict: 'Not_Found' },
      { number: '1.', verdict: 'contradicted', correction: 'It  is\nso.' },
      { number: 1, verdict: 'supported' },
      { number: 2, verdict: 'perhaps' },
      { number: 4, verdict: 'supported' },
      { verdict: 'supported' },
      null,
    ];
    const read = new Map([
      [3, { verdict: 'not found', correction: '' }],
      [1, { verdict: 'contradicted', correction: 'It is so.' }],
    ]);
    expect(readSummaryLook(JSON.stringify({ statements: list }), 3)).toEqual(read);
    expect(readSummaryLook(JSON.stringify(list), 3)).toEqual(read);
    for (const reply of ['', 'Fine.', '{"statements": []}', '{"statements": [{"verdict": "supported"}]}'])
      expect(readSummaryLook(reply, 3)).toBeNull();
  });

  it('does not read an answer that counts from 0, whose verdicts would fall on the wrong statements', () => {
    const list = ['supported', 'contradicted', 'supported'].map((verdict, number) => ({ number, verdict, correction: 'It is so.' }));
    expect(readSummaryLook(JSON.stringify({ statements: list }), 3)).toBeNull();
    const blank = ['', ' ', '.', null].map((number) => ({ number, verdict: 'supported' }));
    expect(readSummaryLook(JSON.stringify({ statements: [...blank, { ...list[1], number: 2 }] }), 3)).toEqual(
      new Map([[2, { verdict: 'contradicted', correction: 'It is so.' }]]),
    );
  });
});

describe('rewrittenClauses', () => {
  const became = (clauses: string[], before: string, after: string) => rewrittenClauses(clauses, before, after);

  it('gives the words that stand where a clause stood, and the clause itself when only its subject changed', () => {
    const before = 'Ann boils the madder and stirs the vat, while Ben sells cloth.';
    expect(became(['stirs the vat'], before, before.replace('Ann', 'Ben'))).toEqual(['stirs the vat']);
    expect(became(['Ann boils the madder'], before, before.replace('Ann boils the madder', 'Old Ben boils weld'))).toEqual(['Old Ben boils weld']);
    expect(became(['while Ben sells cloth'], before, before.replace('Ben sells cloth', 'Ann sells it'))).toEqual(['while Ann sells it']);
  });

  it('takes in all the new words when one of them comes again after the clause', () => {
    const before = 'Ann stirs the vat. Water from the pond is clean.';
    const after = 'Ann stirs the vat with cold water and salt. Water from the pond is clean.';
    expect(became(['Ann stirs the vat'], before, after)).toEqual(['Ann stirs the vat with cold water and salt']);
  });

  it('is null for a clause that is only gone, and finds one that was put elsewhere', () => {
    const before = 'Ann stirs the vat; Ben pays the rent of the yard by the river.';
    expect(became(['Ann stirs the vat'], before, 'Ben pays the rent of the yard by the river.')).toEqual([null]);
    expect(became(['Ann stirs the vat'], before, 'Ben pays the rent of the yard by the river; Clara stirs a pot.')).toEqual(['Clara stirs a pot']);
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
    expect(step).toMatchObject({ id: 'summaries', version: 6, slot: 'fast', dependsOn: ['text', 'merge'], sequential: true, optional: true });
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

  it('counts the schema of the second look in the fingerprint', () => {
    const print = () => step.fingerprint(fakeStepContext(results()), { id: 'c1' });
    const schema = NON_FICTION_SUMMARY_LOOK_SCHEMA as Record<string, unknown>;
    const before = print();
    schema.title = 'look';
    const after = print();
    delete schema.title;
    expect(after).not.toBe(before);
  });
});
