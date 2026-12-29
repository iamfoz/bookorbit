import { writeFileSync } from 'fs';

import { readGuide, readReferences, readSections } from './eval-inputs';
import { renderScoreCard, scoreGuide } from './guide-eval';

/**
 * The runnable entry: scores the guide named by STORY_GUIDE against the book named by
 * STORY_GUIDE_BOOK and prints one score card. Skipped in an ordinary test run. See `README.md`.
 */
const guidePath = process.env.STORY_GUIDE;
const bookPath = process.env.STORY_GUIDE_BOOK;

describe.skipIf(!guidePath || !bookPath)('story guide score card', () => {
  it('scores the guide', async () => {
    const referencePath = process.env.STORY_GUIDE_REFERENCE;
    const references = referencePath ? readReferences(referencePath) : {};
    const card = scoreGuide({
      guide: readGuide(guidePath as string),
      sections: await readSections(bookPath as string),
      ...references,
    });
    const items = process.env.STORY_GUIDE_ITEMS;
    const text = renderScoreCard(card, items === 'all' ? Number.POSITIVE_INFINITY : Number(items) || 12);
    if (process.env.STORY_GUIDE_SCORE_OUT) writeFileSync(process.env.STORY_GUIDE_SCORE_OUT, text);
    process.stdout.write(`\n${text}`);
    expect(card.measures.length).toBeGreaterThan(0);
  }, 120_000);
});
