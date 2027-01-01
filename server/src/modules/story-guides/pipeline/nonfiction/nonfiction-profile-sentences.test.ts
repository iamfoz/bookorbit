import { PROFILE_MAX_WORDS } from '../profiles-step';
import { nonFictionLaterNames, withMissingForms } from './nonfiction-lines-step';
import { essayCast } from './nonfiction-book.testing';
import {
  PROFILE_QUOTE_MAX_WORDS,
  PROFILE_SENTENCE_MAX_WORDS,
  QuotedChapter,
  profileText,
  profileWords,
  readProfileSentences,
  updatedProfile,
  type NonFictionProfileSentence,
  type ProposedSentence,
} from './nonfiction-profile-sentences';

const CHAPTER =
  'The smoker is a tin box with a bellows. It burns dry grass for twenty minutes. Smoke calms the hive.\n' +
  'A hive holds forty thousand bees in June. The queen lays 1,500 eggs a day, more than her own weight. ' +
  'A strong hive robs a weak hive, and not the other way about.\n' +
  'In winter the cluster keeps itself at thirty degrees.';
const cast = essayCast();
const names = withMissingForms(nonFictionLaterNames(0, cast.text, cast.merge), 'en');
const through = { chapter: 3, part: null };
const checks = { chapter: new QuotedChapter(CHAPTER), names, language: 'en', through };
const hive = { entity: 1, name: 'hive', aliases: ['hives'] };
const HOLDS = 'A hive holds forty thousand bees';
const ROBS = 'A strong hive robs a weak hive';
const old = (text: string, chapter?: number): NonFictionProfileSentence => ({
  text,
  quote: 'q',
  ...(chapter === undefined ? {} : { through: { chapter, part: null } }),
});
const given = (text: string, quote = ROBS, replaces: number[] = []): ProposedSentence => ({ text, quote, replaces });
const update = (current: NonFictionProfileSentence[], proposed: ProposedSentence[], joined: NonFictionProfileSentence[][] = []) =>
  updatedProfile(hive, { current, joined }, proposed, checks);
const texts = (result: { sentences: NonFictionProfileSentence[] }) => result.sentences.map((sentence) => sentence.text);
const reasons = (result: ReturnType<typeof update>) => result.dropped.map((item) => item.reason);
/** A sentence of `count` words that share nothing with another of a different letter. */
const long = (letter: string, count: number) => `${Array.from({ length: count }, (_, at) => `${letter}x${letter.repeat(at + 1)}`).join(' ')}.`;

describe('the checks on one new sentence', () => {
  const FIRST = old('A hive is a box of bees.');
  const check = (item: ProposedSentence) => reasons(update([FIRST], [item]))[0] ?? 'kept';

  it('keeps one whose quote stands in the unit, whatever its case and marks, and stores the words of the book', () => {
    const result = update([FIRST], [given('A strong hive robs a weak one.', '\u201CA STRONG hive, robs a weak hive\u2026\u201D')]);
    expect(result.sentences[1]).toEqual({ text: 'A strong hive robs a weak one.', quote: 'A strong hive robs a weak hive', through });
  });

  it('drops one whose quote is missing, short, long, in pieces or from nowhere', () => {
    expect(check(given('A hive robs.', ''))).toBe('quote-length');
    expect(check(given('A hive robs.', 'A strong hive'))).toBe('quote-length');
    expect(check(given('A hive robs.', 'A strong ... | hive'))).toBe('quote-length');
    expect(
      check(
        given(
          'A hive robs.',
          Array(PROFILE_QUOTE_MAX_WORDS + 1)
            .fill('hive')
            .join(' '),
        ),
      ),
    ).toBe('quote-length');
    expect(check(given('A hive robs.', 'A weak hive robs a strong hive'))).toBe('quote-not-found');
    expect(check(given('A hive robs.', 'A strong hive ... the other way about'))).toBe('quote-not-found');
    expect(check(given('A hive robs.', 'trong hive robs a weak'))).toBe('quote-not-found');
  });

  it('drops one with a number that stands neither in the quote nor beside it', () => {
    expect(check(given('A hive holds 40,000 bees.', HOLDS))).toBe('kept');
    expect(check(given('A hive holds 30,000 bees.', HOLDS))).toBe('number-not-in-quote');
    expect(check(given('The queen of a hive lays 1500 eggs a day.', HOLDS))).toBe('kept');
    expect(check(given('The hive burns grass for twenty minutes.', HOLDS))).toBe('number-not-in-quote');
  });

  it('allows a number of the entry\u2019s own name and of a sentence it replaces', () => {
    const named = updatedProfile({ ...hive, name: 'Hive 77' }, { current: [FIRST], joined: [] }, [given('Hive 77 robs a weak hive.')], checks);
    expect(named.accepted).toBe(1);
    const swapped = update([FIRST, old('A hive weighs 88 pounds.')], [given('A hive weighs 88 pounds when it robs.', ROBS, [2])]);
    expect(texts(swapped)[1]).toBe('A hive weighs 88 pounds when it robs.');
    expect(check(given('A hive weighs 88 pounds when it robs.'))).toBe('number-not-in-quote');
  });

  it('drops one that names something met later, says nothing, is too long or adds nothing to an old one', () => {
    expect(check(given('A hive is a keystone habit.'))).toBe('names-later-entity');
    expect(check(given('None given.'))).toBe('placeholder');
    expect(check(given(''))).toBe('no-text');
    expect(check(given(long('b', PROFILE_SENTENCE_MAX_WORDS)))).toBe('kept');
    expect(check(given(long('b', PROFILE_SENTENCE_MAX_WORDS + 1)))).toBe('too-long');
    expect(check(given('A HIVE is a box of bees'))).toBe('repeated');
    expect(check(given('A hive is a box.'))).toBe('repeated');
    expect(texts(update([old('A weak hive robs a strong hive.')], [given('A strong hive robs a weak hive.')]))).toHaveLength(2);
  });
});

describe('updatedProfile', () => {
  const ONE = old('A hive is a box of bees.', 1);
  const TWO = old('Its roof is flat.', 1);
  const THREE = old('It stands on legs.', 2);

  it('puts an addition at the end and a replacement where the first sentence it replaces stood', () => {
    const result = update([ONE, TWO, THREE], [given('Hives rob.'), given('A strong hive robs.', ROBS, [3, 2, 9, 0])]);
    expect(texts(result)).toEqual([ONE.text, 'A strong hive robs.', 'Hives rob.']);
    expect(result.retired.map((item) => [item.text, item.reason])).toEqual([
      [TWO.text, 'replaced'],
      [THREE.text, 'replaced'],
    ]);
  });

  it('keeps every old sentence a failed one would have replaced, and the other new ones', () => {
    const result = update([ONE, TWO, THREE], [given('A hive robs 9 others.', ROBS, [1, 2, 3]), given('A strong hive robs.')]);
    expect(texts(result)).toEqual([ONE.text, TWO.text, THREE.text, 'A strong hive robs.']);
    expect(result.retired).toEqual([]);
  });

  it('gives an old sentence to the first that replaces it, and takes none back that was replaced', () => {
    const result = update(
      [ONE, TWO],
      [given('A strong hive robs.', ROBS, [2]), given('Smoke calms it.', 'Smoke calms the hive', [2]), given(TWO.text)],
    );
    expect(texts(result)).toEqual([ONE.text, 'A strong hive robs.', 'Smoke calms it.']);
    expect(reasons(result)).toEqual(['repeated']);
  });

  it('numbers the sentences of joined entries on, and keeps each once', () => {
    const joined = [[old('a hive is a box of bees'), old('Straw keeps it warm.')]];
    expect(texts(update([ONE, TWO], [], joined))).toEqual([ONE.text, TWO.text, 'Straw keeps it warm.']);
    expect(texts(update([ONE, TWO], [given('A strong hive robs.', ROBS, [4])], joined))).toEqual([ONE.text, TWO.text, 'A strong hive robs.']);
    const box = given('The hive is a box that robs.', ROBS, [3]);
    expect(texts(update([ONE, TWO], [box], joined))).toEqual([box.text, TWO.text, 'Straw keeps it warm.']);
  });

  it('makes room by leaving out the oldest sentence but the first, whatever place it has', () => {
    const full = [old(long('a', 30), 1), old(long('b', 30), 2), old(long('c', 30), 1), old(long('d', 30), 2)];
    const result = update(full, [given('A strong hive robs.')]);
    expect(texts(result)).toEqual([full[0].text, full[1].text, full[3].text, 'A strong hive robs.']);
    expect(result.retired).toEqual([{ entity: 1, name: 'hive', text: full[2].text, reason: 'no-room' }]);
    expect(profileWords(profileText(full))).toBe(PROFILE_MAX_WORDS);
    expect(texts(update(full, []))).toEqual(full.map((sentence) => sentence.text));
  });

  it('leaves out a new sentence that still finds no room, and nothing for its sake', () => {
    const current = [old(long('a', 40), 1), old(long('b', 40), 1)];
    const result = update(current, [given(long('e', 41)), given(long('f', 39)), given(long('g', 45))]);
    expect(texts(result)).toEqual([long('a', 40), long('e', 41), long('f', 39)]);
    expect(reasons(result)).toEqual(['no-room']);
    expect(result.retired.map((item) => item.reason)).toEqual(['no-room']);
  });

  it('fits a joined profile to the limit too', () => {
    const result = update([old(long('a', 45), 1), old(long('b', 45), 1)], [], [[old(long('c', 45), 2)]]);
    expect(texts(result)).toEqual([long('a', 45), long('b', 45)]);
    const later = update([old(long('a', 45), 1), old(long('b', 45), 2)], [], [[old(long('c', 45), 3)]]);
    expect(texts(later)).toEqual([long('a', 45), long('c', 45)]);
  });

  it('keeps the second sentence while another can go, where it was written no later than the first', () => {
    const full = [old(long('a', 30), 1), old(long('b', 30), 1), old(long('c', 30), 2), old(long('d', 30), 3)];
    const once = update(full, [given('A strong hive robs.')]);
    expect(texts(once)).toEqual([full[0].text, full[1].text, full[3].text, 'A strong hive robs.']);
    const long3 = ['e', 'f', 'g'].map((letter) => given(long(letter, 30)));
    expect(texts(update(full, long3))).toEqual([full[0].text, ...long3.map((item) => item.text)]);
  });

  it('takes in no sentence that opens by pointing back, whatever its place', () => {
    const robs = given('It robs the weak.');
    const result = update([], [robs, given('Smoke calms bees.', 'Smoke calms the hive'), given('A hive is a box.')]);
    expect(texts(result)).toEqual(['A hive is a box.', 'Smoke calms bees.']);
    expect(reasons(result)).toEqual(['leans-back']);
    expect(reasons(update([], [robs]))).toEqual(['leans-back']);
    const leaning = [
      'Here a hive robs.',
      'The latter robs.',
      'In it a hive robs.',
      'One more hive robs.',
      'Those are robbers.',
      'Both rob.',
      'However, hives rob.',
    ];
    for (const text of leaning) expect([text, reasons(update([ONE], [given(text)]))]).toEqual([text, ['leans-back']]);
    const whole = ['Those who keep hives are robbed.', 'Both bees and wasps rob a hive.', 'So-called strong hives rob.', 'In June a hive robs.'];
    for (const text of whole) expect([text, reasons(update([ONE], [given(text)]))]).toEqual([text, []]);
  });

  it('lets a sentence open with the name of its entry, whatever word that name begins with', () => {
    for (const name of ['Thus Spoke the Bee', 'This Side of the Hive', 'but-for test']) {
      const text = `${name[0].toUpperCase()}${name.slice(1)} is a strong hive.`;
      const result = updatedProfile({ entity: 1, name, aliases: [] }, { current: [], joined: [] }, [given(text)], checks);
      expect(texts(result)).toEqual([text]);
    }
  });

  it('puts nothing in place of the opening sentence that could not open the profile', () => {
    expect(texts(update([ONE, TWO], [given('The hive robs at night.', ROBS, [1])]))).toEqual([ONE.text, TWO.text, 'The hive robs at night.']);
    expect(texts(update([ONE, TWO], [given('Smoke is a box of bees.', ROBS, [1])]))).toEqual([ONE.text, TWO.text, 'Smoke is a box of bees.']);
    for (const text of ['A hive is a robber.', 'The hive robs from box to box.'])
      expect(texts(update([ONE, TWO], [given(text, ROBS, [1])]))).toEqual([text, TWO.text]);
  });

  it('puts one sentence in place of two at most', () => {
    const four = [ONE, TWO, THREE, old('Straw keeps it warm.', 2)];
    const result = update(four, [given('A hive robs.', ROBS, [2, 3, 4])]);
    expect(texts(result)).toEqual([ONE.text, 'A hive robs.', 'Straw keeps it warm.']);
    expect(result.retired.map((item) => item.text)).toEqual([TWO.text, THREE.text]);
  });

  it('puts a correction that says so in the same words in place of the old sentence unasked', () => {
    const calm = old('Smoke does not calm a hive.', 1);
    const now = given('Smoke does calm a hive.', 'Smoke calms the hive');
    expect(texts(update([ONE, calm], [now]))).toEqual([ONE.text, now.text]);
    const never = given('A strong hive never robs.');
    expect(texts(update([ONE, old('A strong hive robs.', 1)], [never]))).toEqual([ONE.text, never.text]);
  });

  it('takes one that leaves out a limit of an old sentence for a new one', () => {
    const only = old('A hive robs only in winter.', 1);
    expect(reasons(update([ONE, only], [given('A hive robs in winter.')]))).toEqual([]);
    expect(reasons(update([ONE, old('A strong hive robs in winter.', 1)], [given('A hive robs in winter.')]))).toEqual(['repeated']);
    const german = (text: string) =>
      updatedProfile(hive, { current: [old('Der Stock ist nicht warm.')], joined: [] }, [given(text)], { ...checks, language: 'de' });
    expect(german('Der Stock ist warm.').accepted).toBe(1);
    expect(german('Der Stock ist nicht warm').accepted).toBe(0);
  });

  it('passes over openings in a language whose words it does not know', () => {
    const robs = given('It robs the weak.');
    expect(texts(update([ONE], [given('It robs the weak.', ROBS, [1])]))).toEqual([ONE.text]);
    expect(updatedProfile(hive, { current: [], joined: [] }, [robs], { ...checks, language: 'de' }).accepted).toBe(1);
  });

  it('keeps the order of a reply whose first sentence passes, and moves the one that names the entry up when it falls', () => {
    expect(texts(update([], [given('A box of bees.'), given('The hive robs.')]))).toEqual(['A box of bees.', 'The hive robs.']);
    const fallen = [given('A box.', 'nowhere in the book'), given('Robbers of the weak.'), given('The hive robs.')];
    expect(texts(update([], fallen))).toEqual(['The hive robs.', 'Robbers of the weak.']);
  });
});

describe('QuotedChapter', () => {
  const find = (book: string, quote: string) => {
    const chapter = new QuotedChapter(book);
    return chapter.find(quote).map((span) => chapter.slice(span));
  };

  it('finds a quote whatever note marks, dashes, accents and ligatures the book has in it', () => {
    const quote = 'the hive is a box of bees';
    for (const book of [
      'the hive[3] is a box of bees',
      'the hive\u00B9 is a box of bees',
      'the _hive_ is a box\nof bees',
      'the hive[*] is a box of bees',
    ])
      expect(find(book, quote)).toEqual([book.replace('\n', ' ')]);
    expect(find('the \uFB01ne hive', 'the fine hive')).toHaveLength(1);
    expect(find('the cafe\u0301 hive', 'the caf\u00E9 hive')).toHaveLength(1);
    expect(find('the \u0153uvre \u2014 a hive', 'the oeuvre - a hive')).toHaveLength(1);
  });

  it('keeps a raised digit that is a power, and never reads a note mark as a number', () => {
    expect(find('holds 10\u00B3 bees', 'holds 10 bees')).toEqual([]);
    const own = { ...checks, chapter: new QuotedChapter('A strong hive[7] robs a weak hive.') };
    const result = updatedProfile(hive, { current: [], joined: [] }, [given('A hive robs 7 others.', 'A strong hive robs a weak hive')], own);
    expect(reasons(result)).toEqual(['number-not-in-quote']);
  });

  it('finds words that first stand inside a longer one, and a number beside any place they stand', () => {
    expect(find('The hives swarm. The hive swarm.', 'The hive swarm')).toEqual(['The hive swarm']);
    const book = 'A strong hive robs. It is June.\nA strong hive robs. It took 88 pounds.';
    const own = { ...checks, chapter: new QuotedChapter(book) };
    const result = updatedProfile(hive, { current: [], joined: [] }, [given('A hive robs 88 pounds.', 'A strong hive robs')], own);
    expect(result.accepted).toBe(1);
  });

  it('takes no note mark over into a sentence', () => {
    const answer = { profiles: [{ name: 'hive', sentences: [{ text: 'A hive robs.[3]', quote: 'q' }] }] };
    expect(readProfileSentences(answer, (name) => name)!.get('hive')![0].text).toBe('A hive robs.');
  });
});

describe('a script without spaces between words', () => {
  const chapter = '\u871C\u8702\u662F\u793E\u4F1A\u6027\u6606\u866B\u3002\u4E00\u4E2A\u8702\u5DE2\u6709\u56DB\u4E07\u53EA\u871C\u8702\u3002';
  const quote = '\u4E00\u4E2A\u8702\u5DE2\u6709\u56DB\u4E07\u53EA';

  it('finds a quote by its letters, and refuses one that is short or not there', () => {
    const own = { ...checks, chapter: new QuotedChapter(chapter, 'zh'), language: 'zh' };
    const run = (words: string) => updatedProfile(hive, { current: [], joined: [] }, [given('\u8702\u5DE2\u5F88\u5927\u3002', words)], own);
    expect(run(quote).sentences[0].quote).toBe(quote);
    expect(run('\u793E\u4F1A\u6027\u6606\u866B\uFF0C\u4E00\u4E2A').sentences).toHaveLength(1);
    expect(run('\u8702\u5DE2').dropped[0].reason).toBe('quote-length');
    expect(run(`${quote}\u72D7`).dropped[0].reason).toBe('quote-not-found');
  });

  it('counts its characters and joins its sentences without a space', () => {
    expect(profileWords('\u871C\u8702\u662F\u793E')).toBe(2);
    expect(profileWords('Two words')).toBe(2);
    expect(profileText([{ text: '\u8702\u3002' }, { text: '\u5DE2\u3002' }])).toBe('\u8702\u3002\u5DE2\u3002');
  });
});

describe('readProfileSentences', () => {
  const read = (profiles: unknown) => readProfileSentences({ profiles }, (name) => name.toLowerCase());

  it('closes a sentence with a stop, drops a stray bracket and takes the numbers it can read', () => {
    const sentences = [
      { text: ' A box \n of bees }', quote: ' q ', replaces: ['2', 3, 3, 1.5, null, 'x'] },
      { text: 'A box?', replaces: 4 },
      { text: '}', quote: 5 },
    ];
    expect(read([{ name: 'Hive', sentences }])!.get('hive')).toEqual([
      { text: 'A box of bees.', quote: 'q', replaces: [2, 3] },
      { text: 'A box?', quote: '', replaces: [4] },
      { text: '', quote: '', replaces: [] },
    ]);
  });

  it('reads two items of one name as one, and no list as no answer', () => {
    const item = (text: string) => ({ name: 'hive', sentences: [{ text, quote: '', replaces: [] }] });
    expect(
      read([item('One.'), item('Two.')])!
        .get('hive')!
        .map((sentence) => sentence.text),
    ).toEqual(['One.', 'Two.']);
    expect(read('none')).toBeNull();
    expect(read([])!.size).toBe(0);
  });
});
