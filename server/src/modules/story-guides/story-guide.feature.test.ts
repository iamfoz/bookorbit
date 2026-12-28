import type { AiStep } from '../ai-jobs/ai-feature';
import { createStoryGuidePipeline } from './pipeline/create-pipeline';
import { labReplay } from './pipeline/lab-replay.testing';
import { fakeStepContext } from './pipeline/step-context.testing';
import type { StoryGuideSubject } from './pipeline/story-guide-subject';
import { storyGuideSteps } from './story-guide.feature';

const steps = storyGuideSteps(createStoryGuidePipeline({ read: () => Promise.reject(new Error('no file in this test')) }).steps);
const step = (id: string): AiStep<StoryGuideSubject> => steps.find((item) => item.id === id)!;

describe('storyGuideSteps', () => {
  it('shares the text without its key, so the same text under a new key reads the same', async () => {
    const { text } = await labReplay();
    const shared = step('text').shared!(text);
    expect(shared).toEqual({ chapters: text.chapters, passages: text.passages });
    expect(step('text').shared!({ ...text, key: 'another key' })).toEqual(shared);
    expect(step('text').shared!({ ...text, passages: text.passages.slice(1) })).not.toEqual(shared);
  });

  it("shares the review's joins and cast, not its notes for the log", async () => {
    const { review } = await labReplay();
    expect(review.groups.length).toBeGreaterThan(0);
    const shared = step('review').shared!(review);
    expect(shared).toEqual({ joins: review.joins, cast: review.cast });
    expect(step('review').shared!({ ...review, groups: [], blocked: [{ id: 0, reason: 'honorific' }] })).toEqual(shared);
    expect(step('review').shared!({ ...review, joins: review.joins.slice(1) })).not.toEqual(shared);
    expect(step('review').shared!({ ...review, cast: review.cast.slice(1) })).not.toEqual(shared);
  });

  it('leaves every other step sharing its whole result', () => {
    expect(steps.filter((item) => item.shared).map((item) => item.id)).toEqual(['text', 'review']);
  });

  it('gives every later step the same units and the same requests from the shared parts as from the whole results', async () => {
    const replay = await labReplay();
    const whole = {
      text: { book: replay.text },
      names: Object.fromEntries(replay.names),
      merge: { book: replay.merge },
      review: { cast: replay.review },
    };
    const shared = {
      ...whole,
      text: { book: step('text').shared!(replay.text) },
      review: { cast: step('review').shared!(replay.review) },
    };
    const checked: string[] = [];
    for (const later of steps.filter((item) => item.dependsOn.includes('text') || item.dependsOn.includes('review'))) {
      // A step reads its own results whole, and no later step's.
      const reads = (results: Record<string, Record<string, unknown>>) =>
        fakeStepContext(Object.fromEntries(Object.entries(results).filter(([id]) => later.dependsOn.includes(id))));
      const fromWhole = reads(whole);
      const fromShared = reads(shared);
      const units = later.units(fromWhole);
      expect(later.units(fromShared)).toEqual(units);
      expect(units.length).toBeGreaterThan(0);
      for (const unit of units) expect(later.fingerprint(fromShared, unit)).toBe(later.fingerprint(fromWhole, unit));
      checked.push(later.id);
    }
    expect(checked).toEqual(['names', 'merge', 'review', 'ties', 'lines', 'profiles', 'summaries']);
    const merged = (results: typeof whole) => step('merge').run(fakeStepContext({ text: results.text, names: results.names }), { id: 'book' });
    expect(await merged(shared as typeof whole)).toEqual(await merged(whole));
  });
});
