import { createHash } from 'crypto';

import { AiUnitSkipped } from '../../../ai-jobs/ai-feature';
import { isStrictCompatible } from '../../../ai/adapters/ai-adapter-common';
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
  NON_FICTION_SUMMARY_MAX_WORDS,
  fitNonFictionSummary,
  nonFictionSummariesAiStep,
  nonFictionSummariesRequest,
  nonFictionSummariesRewriteRequest,
  nonFictionSummaryProblem,
  readNonFictionSummaryAnswer,
  summarySentences,
  writeNonFictionSummary,
  type NonFictionSummaryStepResult,
} from './nonfiction-summaries-step';

const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');
const GOOD = {
  claim: 'Habits run as loops that need no effort.',
  support: 'Dunmore described the loop, and Vance rejected willpower.',
  link: '',
};
const through = { chapter: 1, part: null };

describe('non-fiction summaries prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(
      createHash('sha256')
        .update(NON_FICTION_SUMMARIES_SYSTEM + NON_FICTION_SUMMARIES_REWRITE_SYSTEM)
        .digest('hex')
        .slice(0, 16),
    ).toBe('fe7876ad30ffc417');
  });

  it('is not the story prompt, and asks for a claim, its support and its link to what came before', () => {
    expect(NON_FICTION_SUMMARIES_SYSTEM).not.toBe(SUMMARIES_SYSTEM);
    for (const part of ['"claim"', '"support"', '"link"']) expect(NON_FICTION_SUMMARIES_SYSTEM).toContain(`- ${part}: `);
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

  it('gives a rewrite the three parts apart and what was wrong', () => {
    const request = nonFictionSummariesRewriteRequest(GOOD, 'is longer than 110 words');
    expect(request.system).toBe(NON_FICTION_SUMMARIES_REWRITE_SYSTEM);
    expect(request.user).toBe(`claim: "${GOOD.claim}"\nsupport: "${GOOD.support}"\nlink: ""\n(is longer than 110 words)`);
  });
});

describe('readNonFictionSummaryAnswer', () => {
  it('joins the claim, its support and its link into the stored text', () => {
    expect(readNonFictionSummaryAnswer({ ...GOOD, link: 'It opens the book.' })).toEqual({
      ...GOOD,
      link: 'It opens the book.',
      text: `${GOOD.claim} ${GOOD.support} It opens the book.`,
    });
    expect(readNonFictionSummaryAnswer(GOOD)!.text).toBe(`${GOOD.claim} ${GOOD.support}`);
  });

  it('is not an answer without a claim string, and no summary when the claim is empty', () => {
    expect(readNonFictionSummaryAnswer({ summary: 'A story summary.' })).toBeNull();
    expect(readNonFictionSummaryAnswer({ claim: 4, support: 'x', link: '' })).toBeNull();
    expect(readNonFictionSummaryAnswer({ claim: '  ', support: 'Some support.', link: 'A link.' })!.text).toBe('');
    expect(readNonFictionSummaryAnswer({ claim: 'A claim.', support: 7 })).toMatchObject({ support: '', link: '', text: 'A claim.' });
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

  it('drops the link first when the three parts are too long together', () => {
    const support = `First ${words(60)}. Second ${words(50)}.`;
    const kept = fitNonFictionSummary({ claim, support, link: `It ${words(40)}.` }, later)!;
    expect(kept).toEqual({ claim, support, link: '', text: `${claim} ${support}` });
  });

  it('then cuts the support from its end at a sentence boundary, and keeps the claim alone as the last resort', () => {
    const first = `First ${words(100)}.`;
    const kept = fitNonFictionSummary({ claim, support: `${first} Second ${words(50)}.`, link: 'It follows.' }, later)!;
    expect(kept.text).toBe(`${claim} ${first}`);
    expect(count(kept.text)).toBeLessThanOrEqual(NON_FICTION_SUMMARY_MAX_WORDS);
    expect(fitNonFictionSummary({ claim, support: `One ${words(150)}.`, link: 'It follows.' }, later)).toEqual({
      claim,
      support: '',
      link: '',
      text: claim,
    });
  });

  it('takes out only the sentences that name something met later, and nothing at all when the claim does', () => {
    const kept = fitNonFictionSummary(
      {
        claim,
        support: 'Dunmore described the loop. This prepares the keystone habit. Vance rejected willpower.',
        link: 'It leads to the keystone habit.',
      },
      later,
    )!;
    expect(kept.text).toBe(`${claim} Dunmore described the loop. Vance rejected willpower.`);
    expect(fitNonFictionSummary({ claim: 'The keystone habit rules.', support: 'Dunmore agreed.', link: '' }, later)).toBeNull();
  });

  it('cuts a claim of several sentences to its first when it is too long alone, and keeps none of a single sentence over the limit', () => {
    expect(fitNonFictionSummary({ claim: `${claim} Then ${words(NON_FICTION_SUMMARY_MAX_WORDS)}.`, support: '', link: '' }, later)!.text).toBe(claim);
    expect(fitNonFictionSummary({ claim: `${words(NON_FICTION_SUMMARY_MAX_WORDS + 1)}.`, support: '', link: '' }, later)).toBeNull();
  });
});

describe('writeNonFictionSummary', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);

  it('stores the joined text and keeps the claim beside it', async () => {
    const ctx = fakeStepContext({}, () => JSON.stringify(GOOD));
    const result = await writeNonFictionSummary(ctx, through, 'The chapter.', null, later);
    expect(result).toEqual({ through, text: `${GOOD.claim} ${GOOD.support}`, dropped: null, rewritten: false, claim: GOOD.claim });
    expect(ctx.requests).toHaveLength(1);
  });

  it('asks once more for an empty or placeholder claim, saying why, and records no-claim when the second answer has none either', async () => {
    for (const answer of [
      { claim: '', support: 'Support with no claim.', link: '' },
      { claim: 'none', support: '', link: '' },
    ]) {
      const ctx = fakeStepContext({}, () => JSON.stringify(answer));
      expect(await writeNonFictionSummary(ctx, through, 'The chapter.', null, later)).toEqual({
        through,
        text: null,
        dropped: { text: '', reason: 'no-claim' },
        rewritten: false,
        claim: null,
      });
      expect(ctx.requests).toHaveLength(2);
      expect(ctx.requests[1].system).toBe(NON_FICTION_SUMMARIES_SYSTEM);
      expect(ctx.requests[1].user).toBe(`<chapter>\nThe chapter.\n</chapter>\n\n${NON_FICTION_SUMMARIES_EMPTY_RETRY}`);
    }
  });

  it('keeps the summary the second answer gives after an empty claim', async () => {
    const answers = [JSON.stringify({ claim: '', support: '', link: '' }), JSON.stringify(GOOD)];
    const ctx = fakeStepContext({}, (_request, index) => answers[index]);
    expect(await writeNonFictionSummary(ctx, through, 'A title page.\n\nThe chapter.', null, later)).toEqual({
      through,
      text: `${GOOD.claim} ${GOOD.support}`,
      dropped: null,
      rewritten: false,
      claim: GOOD.claim,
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
    });
    expect(blank.requests).toEqual([]);
  });

  it('rewrites a summary that names a later term, sending its parts apart, and keeps the new claim', async () => {
    const leak = { claim: 'Habits are loops.', support: 'This prepares the keystone habit.', link: '' };
    const answers = [JSON.stringify(leak), JSON.stringify({ ...GOOD, claim: 'Habits are loops.' })];
    const ctx = fakeStepContext({}, (_request, index) => answers[index]);
    const result = await writeNonFictionSummary(ctx, through, 'The chapter.', null, later);
    expect(result).toMatchObject({ text: `Habits are loops. ${GOOD.support}`, claim: 'Habits are loops.', rewritten: true, dropped: null });
    expect(ctx.requests[1].system).toBe(NON_FICTION_SUMMARIES_REWRITE_SYSTEM);
    expect(ctx.requests[1].user).toBe(
      'claim: "Habits are loops."\nsupport: "This prepares the keystone habit."\nlink: ""\n(names keystone habit, not introduced yet)',
    );
  });

  it('rewrites a too long summary once, told its word count, and keeps what fits of one still too long, recording why', async () => {
    const long = { claim: 'A claim.', support: `Dunmore described the loop. Then ${words(NON_FICTION_SUMMARY_MAX_WORDS)}.`, link: 'It follows.' };
    const full = `${long.claim} ${long.support} ${long.link}`;
    const ctx = fakeStepContext({}, () => JSON.stringify(long));
    const result = await writeNonFictionSummary(ctx, through, 'The chapter.', null, later);
    expect(result).toEqual({
      through,
      text: 'A claim. Dunmore described the loop.',
      claim: 'A claim.',
      rewritten: true,
      dropped: { text: full, reason: 'too-long' },
    });
    expect(ctx.requests).toHaveLength(2);
    expect(ctx.requests[1].user.endsWith('(is 149 words: cut it to at most 110 words)')).toBe(true);
  });

  it('fits the first answer when its rewrite is unusable, and shows nothing when the claim names a later term', async () => {
    const long = { claim: 'A claim.', support: `One ${words(NON_FICTION_SUMMARY_MAX_WORDS)}.`, link: '' };
    const answers = [JSON.stringify(long), 'no json'];
    const ctx = fakeStepContext({}, (_request, index) => answers[index]);
    expect(await writeNonFictionSummary(ctx, through, 'The chapter.', null, later)).toMatchObject({ text: 'A claim.', claim: 'A claim.' });
    const leak = { claim: 'The keystone habit rules.', support: 'Dunmore agreed.', link: '' };
    const early = fakeStepContext({}, () => JSON.stringify(leak));
    expect(await writeNonFictionSummary(early, through, 'The chapter.', null, later)).toEqual({
      through,
      text: null,
      claim: null,
      rewritten: true,
      dropped: { text: 'The keystone habit rules. Dunmore agreed.', reason: 'names-later-entity' },
    });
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
    expect(step).toMatchObject({ id: 'summaries', version: 2, slot: 'fast', dependsOn: ['text', 'merge'], sequential: true, optional: true });
    expect(step.units(fakeStepContext(results()))).toEqual([{ id: 'c1' }, { id: 'c2' }]);
  });

  it('chains the units: chapter two sees the summary of chapter one, which changes its fingerprint', async () => {
    const first = fakeStepContext(results(), () => JSON.stringify(GOOD));
    const one = (await step.run(first, { id: 'c1' })) as NonFictionSummaryStepResult;
    expect(one.claim).toBe(GOOD.claim);
    expect(first.requests[0].user.startsWith('<chapter>\nChapter One')).toBe(true);
    const second = fakeStepContext(results({ c1: one }), () =>
      JSON.stringify({ claim: 'A keystone habit changes others.', support: '', link: 'It builds on the habit loop.' }),
    );
    const two = (await step.run(second, { id: 'c2' })) as NonFictionSummaryStepResult;
    expect(second.requests[0].user.startsWith(`<before>\n${one.text}\n</before>`)).toBe(true);
    expect(two).toMatchObject({ text: 'A keystone habit changes others. It builds on the habit loop.', claim: 'A keystone habit changes others.' });
    expect(step.fingerprint(second, { id: 'c2' })).not.toBe(step.fingerprint(fakeStepContext(results()), { id: 'c2' }));
  });
});
