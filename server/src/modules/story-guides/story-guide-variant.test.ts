import { STORY_GUIDE_NONFICTION_PIPELINE_PREFIX } from '@bookorbit/types';

import { chooseStoryGuideVariant, detectStoryGuideVariant, foldVariantWord, nonFictionChangedSteps, variantOfRef } from './story-guide-variant';
import { STORY_GUIDE_VARIANT_WORDS } from './story-guide-variant-words';
import { STORY_TEXT_EXTRACTION_VERSION } from './text/extraction-version';

function detect(genres: string[], tags: string[] = []) {
  return detectStoryGuideVariant({ genres, tags });
}

describe('detectStoryGuideVariant', () => {
  it('keeps a book with no genres or tags a story', () => {
    expect(detect([])).toEqual({ variant: 'fiction', signals: [] });
  });

  it.each([
    [['Fiction']],
    [['Science Fiction', 'Space']],
    [['Historical Fiction', 'History', 'War']],
    [['FIC019000']],
    [['JUV001000', 'Science']],
    [['Fantasy', 'Philosophy', 'Religion']],
    [['Mystery & Thriller']],
    [['Short Stories']],
    [['Poetry', 'Essays', 'Criticism']],
    [['Roman']],
    [['Historical', 'History', 'Politics']],
    [['Graphic Novels']],
    [['Ficción']],
    [['Regény']],
  ])('keeps %j a story', (genres) => {
    const result = detect(genres);
    expect(result.variant).toBe('fiction');
    expect(result.signals.some((signal) => signal.startsWith('fiction:') || /^bisac:(FIC|JUV)$/.test(signal))).toBe(true);
  });

  it.each([
    [['Nonfiction']],
    [['Non-Fiction']],
    [['non fiction']],
    [['Juvenile Nonfiction']],
    [['PHI019000']],
    [['Philosophy / Political']],
    [['POLITICAL SCIENCE / History & Theory']],
    [['Biography & Autobiography / Historical']],
    [['Sachbuch']],
    [['bisac: HIS037060']],
  ])('reads %j as non-fiction on one strong signal', (genres) => {
    expect(detect(genres).variant).toBe('nonfiction');
    expect(detect([], genres).variant).toBe('nonfiction');
  });

  it.each([
    [['History', 'Philosophy', 'Classics', 'Russia'], []],
    [['History', 'Travel', 'Adventure'], []],
    [['History', 'Politics', 'War'], []],
    [['Religion', 'Philosophy'], ['Sea stories']],
    [['Art', 'Music', "Children's"], []],
    [['Psychology', 'Medicine', 'Literatura'], []],
  ])('does not take two topics for non-fiction when %j %j may be a story', (genres, tags) => {
    const result = detect(genres, tags);
    expect(result.variant).toBe('fiction');
    expect(result.signals.some((signal) => signal.startsWith('unsure:'))).toBe(true);
    expect(detect(genres.slice(0, 2)).variant).toBe('nonfiction');
  });

  it('lets a word stories often have stop topics only, never a plain statement or a topic of that name', () => {
    expect(detect(['Classics', 'Philosophy', 'Nonfiction']).variant).toBe('nonfiction');
    expect(detect(['Classics', 'PHI019000']).variant).toBe('nonfiction');
    expect(detect(['Literary Criticism', 'History']).variant).toBe('nonfiction');
    expect(detect(['True Crime', 'Psychology']).variant).toBe('nonfiction');
    expect(detect(['Warfare', 'History', 'Politics']).variant).toBe('nonfiction');
  });

  it('reads two different topic genres as non-fiction, and one alone as a story', () => {
    expect(detect(['Philosophy', 'Political Science']).variant).toBe('nonfiction');
    expect(detect(['History', 'biography']).signals).toEqual(['topic:history', 'topic:biography']);
    expect(detect(['Philosophy']).variant).toBe('fiction');
    expect(detect(['Philosophy', 'PHILOSOPHY', ' philosophy ']).variant).toBe('fiction');
    expect(detect(['Philosophy', 'Dragons', 'Paris']).variant).toBe('fiction');
  });

  it('counts topics among genres only: tags are free words', () => {
    expect(detect([], ['History', 'Philosophy']).variant).toBe('fiction');
    expect(detect(['History'], ['Philosophy']).variant).toBe('fiction');
  });

  it('lets any story signal win over every non-fiction one, wherever it stands', () => {
    expect(detect(['Nonfiction', 'Fiction']).variant).toBe('fiction');
    expect(detect(['Fiction & Non-Fiction']).variant).toBe('fiction');
    expect(detect(['PHI019000'], ['novel']).variant).toBe('fiction');
    expect(detect(['History', 'Philosophy'], ['FIC014000']).variant).toBe('fiction');
    expect(detect(['Philosophy / Political', 'Dystopian']).variant).toBe('fiction');
  });

  it('does not take the fiction inside non-fiction for a story, nor a word inside another word', () => {
    expect(detect(['Non-Fiction']).signals).toEqual(['nonfiction:non fiction']);
    expect(detect(['Young Adult Nonfiction']).signals).toEqual(['nonfiction:young adult nonfiction', 'unsure:young adult']);
    expect(detect(['Romanesque Architecture', 'History']).signals).toEqual(['topic:history']);
    expect(detect(['Roman History', 'History', 'Politics']).variant).toBe('nonfiction');
    expect(detect(['Novelty Songs', 'Music', 'History']).variant).toBe('nonfiction');
  });

  it('says nothing on a BISAC family that holds both, on a code that is not one, or on a slash after no heading', () => {
    expect(detect(['LCO010000'])).toEqual({ variant: 'fiction', signals: [] });
    expect(detect(['HUM000000', 'ABC123'])).toEqual({ variant: 'fiction', signals: [] });
    expect(detect(['Dragons / Elves', 'Philosophy /'])).toEqual({ variant: 'fiction', signals: ['topic:philosophy'] });
  });

  it('keeps its word lists folded the way values are, and its BISAC families apart', () => {
    const { nonFiction, fiction, fictionAlone, headings, topics, bisac } = STORY_GUIDE_VARIANT_WORDS;
    for (const word of [...nonFiction, ...fiction, ...fictionAlone, ...headings, ...topics]) expect(foldVariantWord(word)).toBe(word);
    expect(bisac.fiction.filter((family) => (bisac.nonFiction as readonly string[]).includes(family))).toEqual([]);
    expect([...bisac.fiction, ...bisac.nonFiction].every((family) => /^[A-Z]{3}$/.test(family))).toBe(true);
  });
});

describe('chooseStoryGuideVariant', () => {
  it('never changes the variant on an update, whatever is asked', () => {
    expect(chooseStoryGuideVariant({ kind: 'update', explicit: 'nonfiction', existing: 'fiction' })).toBe('fiction');
    expect(chooseStoryGuideVariant({ kind: 'update', explicit: 'fiction', existing: 'nonfiction' })).toBe('nonfiction');
    expect(chooseStoryGuideVariant({ kind: 'update', explicit: 'nonfiction', existing: null })).toBe('fiction');
  });

  it.each(['build', 'rebuild'] as const)('takes what a %s asks for, then the guide, then a story', (kind) => {
    expect(chooseStoryGuideVariant({ kind, explicit: 'nonfiction', existing: 'fiction' })).toBe('nonfiction');
    expect(chooseStoryGuideVariant({ kind, explicit: 'fiction', existing: 'nonfiction' })).toBe('fiction');
    expect(chooseStoryGuideVariant({ kind, explicit: 'nonfiction', existing: null })).toBe('nonfiction');
    expect(chooseStoryGuideVariant({ kind, existing: 'nonfiction' })).toBe('nonfiction');
    expect(chooseStoryGuideVariant({ kind, existing: 'fiction' })).toBe('fiction');
    expect(chooseStoryGuideVariant({ kind, existing: null })).toBe('fiction');
  });
});

describe('variantOfRef', () => {
  it('reads only the non-fiction marker as non-fiction', () => {
    expect(variantOfRef({ variant: 'nonfiction' })).toBe('nonfiction');
    for (const variant of [undefined, null, 'fiction', 'other', 1]) expect(variantOfRef({ variant })).toBe('fiction');
    expect(variantOfRef(null)).toBe('fiction');
    expect(variantOfRef(undefined)).toBe('fiction');
  });
});

describe('nonFictionChangedSteps', () => {
  const steps = [
    { id: 'text', version: 1, dependsOn: [] },
    { id: 'names', version: 2, dependsOn: ['text'] },
    { id: 'merge', version: 1, dependsOn: ['text', 'names'] },
    { id: 'lines', version: 12, dependsOn: ['text', 'merge'] },
    { id: 'summaries', version: 1, dependsOn: ['text'] },
  ];
  const x = `x${STORY_TEXT_EXTRACTION_VERSION}`;
  const name = (parts: string) => `${STORY_GUIDE_NONFICTION_PIPELINE_PREFIX}${x}${parts}`;
  const now = name('te1na2me1li12su1as1');

  it('finds nothing changed between equal names, or when only the assembly moved', () => {
    expect(nonFictionChangedSteps(steps, now, now)).toEqual([]);
    expect(nonFictionChangedSteps(steps, name('te1na2me1li12su1as0'), now)).toEqual([]);
  });

  it('finds the step whose version moved and every step that reads it', () => {
    expect(nonFictionChangedSteps(steps, name('te1na1me1li12su1as1'), now)).toEqual(['names', 'merge', 'lines']);
    expect(nonFictionChangedSteps(steps, name('te1na2me1li1su1as1'), now)).toEqual(['lines']);
    expect(nonFictionChangedSteps(steps, name('te1na2me1li12as1'), now)).toEqual(['summaries']);
  });

  it('does not take one version for another that starts with it', () => {
    expect(nonFictionChangedSteps(steps, name('te1na2me1li1su1as1'), now)).toContain('lines');
    expect(nonFictionChangedSteps([{ id: 'lines', version: 1, dependsOn: [] }], name('li12'), name('li1'))).toEqual(['lines']);
  });

  it('reruns everything from a story guide, other text rules, or a name it cannot read', () => {
    const all = steps.map((step) => step.id);
    expect(nonFictionChangedSteps(steps, `${x}.te1.na2.me1.li12.su1.as1`, now)).toEqual(all);
    expect(nonFictionChangedSteps(steps, `${STORY_GUIDE_NONFICTION_PIPELINE_PREFIX}x0te1na2me1li12su1as1`, now)).toEqual(all);
    expect(nonFictionChangedSteps(steps, STORY_GUIDE_NONFICTION_PIPELINE_PREFIX, now)).toEqual(all);
  });
});
