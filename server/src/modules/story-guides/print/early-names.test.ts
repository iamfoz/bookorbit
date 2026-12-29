import type { StoryGuideAnchor } from '@bookorbit/types';

import { withoutEarlyLines } from './early-names';
import type { GuideBody } from './guide-body';

const sections = [{ s: 1, raw: 'Liberty is the subject. Later the essay names Humboldt as its guide.' }];
const start: StoryGuideAnchor = { s: 1, o: 0, q: 'Liberty' };
const entity = (key: string, name: string, lines: string[]): GuideBody<StoryGuideAnchor>['entities'][number] => ({
  key,
  kind: 'idea',
  name,
  fixed: false,
  names: [{ text: name, at: start }],
  joins: [],
  lines: lines.map((text) => ({ text, through: start })),
});

describe('withoutEarlyLines', () => {
  const body: GuideBody<StoryGuideAnchor> = {
    entities: [entity('a', 'Liberty', ['The subject, as Humboldt saw it.', 'The subject of the essay.']), entity('b', 'Humboldt', [])],
    ties: [],
  };

  it('leaves out a line that names an entry before the book does and keeps the rest', () => {
    const { body: safe, checked } = withoutEarlyLines(body, sections);
    expect(checked).toEqual({ lines: 2, early: 1 });
    expect(safe.entities[0].lines.map((line) => line.text)).toEqual(['The subject of the essay.']);
    expect(safe).not.toHaveProperty('links');
  });

  it('keeps the links of a non-fiction guide', () => {
    const links = [{ key: 'b|defines|a', a: 'b', type: 'defines', b: 'a', label: 'defines', at: start, quotes: [start], count: 1 }];
    expect(withoutEarlyLines({ ...body, links }, sections).body.links).toEqual(links);
  });
});
