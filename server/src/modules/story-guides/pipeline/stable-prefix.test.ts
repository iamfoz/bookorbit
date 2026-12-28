import type { AiStepRequest } from '../../ai-jobs/ai-feature';
import { LINES_SYSTEM, linesAiStep } from './lines-step';
import { mergeNames } from './merge-step';
import { NAMES_SYSTEM, namesAiStep, namesRequest } from './names-step';
import { PROFILES_REWRITE_SYSTEM, PROFILES_SYSTEM, profilesAiStep } from './profiles-step';
import { REVIEW_SYSTEM, applyReview, reviewAiStep } from './review-step';
import { sharingSystem } from './stable-prefix';
import { fakeStepContext, syntheticNames, syntheticText } from './step-context.testing';
import { SUMMARIES_SYSTEM, summariesAiStep } from './summaries-step';
import { TIES_SYSTEM, tiesAiStep } from './ties-step';

const hints = (requests: readonly AiStepRequest[]) => requests.map((request) => request.cache);

function book(chapters: readonly (readonly string[])[] = [['Ann Lee met Ben Roe at the mill.'], ['Ann Lee wrote to Ben Roe from York.']]) {
  const text = syntheticText(chapters);
  const names = syntheticNames(text, Object.fromEntries(text.passages.map((passage) => [passage.id, [['Ann Lee'], ['Ben Roe']] as [string][]])));
  const merge = mergeNames(text.passages, names);
  const review = applyReview([], merge, text);
  return { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } };
}

describe('sharingSystem', () => {
  const request: AiStepRequest = { system: 'Rules.', user: 'Text one.', maxOutputTokens: 100 };

  it('says the system text repeats and names the step, sending the model the same request', async () => {
    const ctx = fakeStepContext({});
    await sharingSystem(ctx, 2).complete(request);
    expect(ctx.requests).toEqual([{ ...request, cache: { prefix: 'system', key: 'story-guide.test' } }]);
  });

  it('marks a retry under the same system text and leaves a follow-up under another one alone', async () => {
    const ctx = fakeStepContext({});
    const shared = sharingSystem(ctx, 5);
    await shared.complete(request);
    await shared.complete({ ...request, user: 'Text one.\n\nAnswer again.' });
    await shared.complete({ ...request, system: 'Rewrite rules.' });
    expect(hints(ctx.requests)).toEqual([{ prefix: 'system', key: 'story-guide.test' }, { prefix: 'system', key: 'story-guide.test' }, undefined]);
  });

  it('leaves a retry without the schema alone, since a client may send the schema in the system text', async () => {
    const ctx = fakeStepContext({});
    const shared = sharingSystem(ctx, 5);
    const schema = { type: 'object' };
    await shared.complete({ ...request, schema });
    await shared.complete({ ...request, schema });
    await shared.complete(request);
    expect(hints(ctx.requests)).toEqual([{ prefix: 'system', key: 'story-guide.test' }, { prefix: 'system', key: 'story-guide.test' }, undefined]);
  });

  it('marks nothing when the step sends one request, or the request has no system text', async () => {
    const single = fakeStepContext({});
    expect(sharingSystem(single, 1)).toBe(single);
    const bare = fakeStepContext({});
    await sharingSystem(bare, 3).complete({ user: 'Text.', maxOutputTokens: 100 });
    expect(hints(bare.requests)).toEqual([undefined]);
  });
});

describe('the steps declare the system text their units share', () => {
  it('names: every passage of a book with several, and what the model is sent stays the request the fingerprint hashes', async () => {
    const ctx = fakeStepContext(book(), () => '{"narrator": null, "found": [], "entries": []}');
    await namesAiStep().run(ctx, { id: 'c2p1' });
    expect(ctx.requests[0].system).toBe(NAMES_SYSTEM);
    expect(ctx.requests).toEqual([
      {
        ...namesRequest({ title: 'A Book', authors: ['Some Author'] }, 'Ann Lee wrote to Ben Roe from York.'),
        cache: { prefix: 'system', key: 'story-guide.test' },
      },
    ]);
  });

  it('names: a book of one passage declares nothing', async () => {
    const ctx = fakeStepContext(book([['Ann Lee met Ben Roe at the mill.']]), () => '{"narrator": null, "found": [], "entries": []}');
    await namesAiStep().run(ctx, { id: 'c1p1' });
    expect(hints(ctx.requests)).toEqual([undefined]);
  });

  it('ties', async () => {
    const ctx = fakeStepContext(book(), () => '{"relations": []}');
    await tiesAiStep().run(ctx, { id: 'c1p1' });
    expect(ctx.requests[0].system).toBe(TIES_SYSTEM);
    expect(hints(ctx.requests)).toEqual([{ prefix: 'system', key: 'story-guide.test' }]);
  });

  it('review: not its usual single request, which nothing would read back', async () => {
    const ctx = fakeStepContext(book(), () => '{"groups": []}');
    await reviewAiStep().run(ctx, { id: 'cast' });
    expect(ctx.requests[0].system).toBe(REVIEW_SYSTEM);
    expect(hints(ctx.requests)).toEqual([undefined]);
  });

  it('lines', async () => {
    const ctx = fakeStepContext(book(), () => '{"lines": []}');
    await linesAiStep().run(ctx, { id: 'c1' });
    expect(ctx.requests[0].system).toBe(LINES_SYSTEM);
    expect(hints(ctx.requests)).toEqual([{ prefix: 'system', key: 'story-guide.test' }]);
  });

  it('profiles: the first request, and not the rewrite under its own system text', async () => {
    const long = Array.from({ length: 130 }, () => 'word').join(' ');
    const ctx = fakeStepContext(book(), (_, index) =>
      JSON.stringify({ profiles: [{ name: 'Ann Lee', profile: index === 0 ? long : 'A mill hand.' }] }),
    );
    await profilesAiStep().run(ctx, { id: 'c1' });
    expect(ctx.requests.map((request) => request.system)).toEqual([PROFILES_SYSTEM, PROFILES_REWRITE_SYSTEM]);
    expect(hints(ctx.requests)).toEqual([{ prefix: 'system', key: 'story-guide.test' }, undefined]);
  });

  it('summaries', async () => {
    const ctx = fakeStepContext(book(), () => '{"summary": "Ann Lee meets Ben Roe."}');
    await summariesAiStep().run(ctx, { id: 'c1' });
    expect(ctx.requests[0].system).toBe(SUMMARIES_SYSTEM);
    expect(hints(ctx.requests)).toEqual([{ prefix: 'system', key: 'story-guide.test' }]);
  });
});
