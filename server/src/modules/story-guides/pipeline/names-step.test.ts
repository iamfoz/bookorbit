import { createHash } from 'crypto';

import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { isStrictCompatible } from '../../ai/adapters/ai-adapter-common';
import { validateJson } from '../../ai/ai-json';
import { parseJsonReply } from './json-reply';
import { labReplay } from './lab-replay.testing';
import {
  NAMES_SCHEMA,
  NAMES_SHAPE,
  NAMES_SYSTEM,
  REFERENCE_MAX_MENTIONS,
  bookFilter,
  checkNames,
  countMentions,
  dropRoleNames,
  entryKind,
  nameCandidates,
  namesAiStep,
  namesRequest,
  readNamesAnswer,
  toldInFirstPerson,
  validateEntries,
  type RawNameEntry,
} from './names-step';
import { fakeStepContext, syntheticText } from './step-context.testing';
import { storyLexicon } from './story-lexicon';

const entry = (name: string, aliases: string[] = [], kind = 'character'): RawNameEntry => ({ name, aliases, kind, what: '' });
const book = { title: 'The Long Road', authors: ['Ann Writer'] };

describe('names prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(
      createHash('sha256')
        .update(NAMES_SYSTEM + NAMES_SHAPE)
        .digest('hex')
        .slice(0, 16),
    ).toBe('8153e4371b0b7d66');
  });

  it('keeps institutions out of the characters and a narrator in one entry', () => {
    expect(NAMES_SYSTEM).toContain('Never a bank, school, shop, company or other institution, and never a place.');
    expect(NAMES_SYSTEM).toContain('including an institution such as a bank, school, ministry or company');
    expect(NAMES_SYSTEM).toContain('The narrator is one entry: when the chapter calls them by a full name, a nickname and a pet name');
  });

  it('sends the book, the chapter and its checklist at medium effort', () => {
    const request = namesRequest({ title: 'The Long Road', authors: ['Ann Writer', 'Bo Other'] }, 'Mary met Tom.');
    expect(request).toMatchObject({ system: NAMES_SYSTEM, schema: NAMES_SCHEMA, maxOutputTokens: 8000, effort: 'medium' });
    expect(request.user).toBe('Book: The Long Road, by Ann Writer and Bo Other\n\nChapter:\nMary met Tom.\n\nChecklist:\nTom' + NAMES_SHAPE);
    expect(namesRequest({ title: 'Untitled', authors: [] }, 'x').user.startsWith('Book: Untitled\n\n')).toBe(true);
  });
});

describe('names schema', () => {
  const entry = { name: 'Mary', aliases: ['Miss Morstan'], what: 'a guest', kind: 'character' };

  it('fits the shape the prompt asks for, with or without a narrator, and what the step reads from it', () => {
    for (const narrator of ['Mary', null]) {
      const answer = { narrator, found: ['Mary', 'Miss Morstan'], entries: [entry] };
      expect(validateJson(answer, NAMES_SCHEMA)).toBeNull();
      expect(readNamesAnswer(answer)).toEqual({ narrator, entries: [entry] });
    }
    expect(validateJson({ narrator: null, found: [], entries: [] }, NAMES_SCHEMA)).toBeNull();
  });

  it('refuses a reply the step could not read, and is one a strict provider enforces', () => {
    expect(validateJson({ narrator: null, found: ['Mary'] }, NAMES_SCHEMA)).toContain('$.entries is missing');
    expect(validateJson({ narrator: null, found: [], entries: [{ ...entry, aliases: 'Miss Morstan' }] }, NAMES_SCHEMA)).toContain('aliases');
    expect(isStrictCompatible(NAMES_SCHEMA)).toBe(true);
  });
});

describe('nameCandidates', () => {
  it('keeps a name seen mid-sentence, and one that opens sentences twice when it is no everyday word', () => {
    const text = 'Holmes laughed. Then I saw Watson.\nHolmes ran. Then we left.';
    expect(nameCandidates(text)).toEqual(expect.arrayContaining(['Holmes', 'Watson']));
    expect(nameCandidates(text)).not.toContain('Then');
    expect(nameCandidates(text)).not.toContain('I');
  });

  it('lists the tail of a run that opens with an everyday word', () => {
    const text = 'The Strand was busy.\nThe Strand ran down to the river.';
    expect(nameCandidates(text)).not.toContain('The Strand');
    expect(nameCandidates(text)).toContain('Strand');
  });
});

describe('toldInFirstPerson', () => {
  it('counts pronouns outside dialogue only', () => {
    expect(toldInFirstPerson('I walked home. My feet hurt, and the rain soaked me. He waved.')).toBe(true);
    expect(toldInFirstPerson('He walked home. "I am tired, my dear," she told me him. His feet hurt.')).toBe(false);
  });
});

describe('readNamesAnswer', () => {
  it('needs a list of entries and makes every field a string', () => {
    expect(readNamesAnswer({ narrator: 'Ann' })).toBeNull();
    expect(readNamesAnswer({ narrator: 3, entries: [{ name: 'Ann', aliases: ['A', 2], kind: 'character' }, 'junk'] })).toEqual({
      narrator: null,
      entries: [{ name: 'Ann', aliases: ['A'], kind: 'character', what: '' }],
    });
  });
});

describe('validateEntries', () => {
  const text = 'Sherlock Holmes and Mrs. Hudson spoke. Holmes nodded. Doctor Watson, or John, smiled at Mr. Holmes.';

  it('drops aliases the passage does not write, lowercase ones and role words', () => {
    const [checked] = validateEntries([entry('Sherlock Holmes', ['Holmes', 'Sherlock', 'the detective', 'Doctor', 'Shirley'])], text);
    expect(checked.aliases).toEqual(['Holmes', 'Sherlock']);
  });

  it('drops a Mr. or Mrs. form of another surname', () => {
    const [checked] = validateEntries([entry('Sherlock Holmes', ['Mrs. Hudson', 'Mr. Holmes'])], text);
    expect(checked.aliases).toEqual(['Mr. Holmes']);
  });

  it('takes the longest alias as the name when the name is not in the passage', () => {
    expect(validateEntries([entry('John H. Watson', ['Doctor Watson', 'John'])], text)).toEqual([entry('Doctor Watson', ['John'])]);
    expect(validateEntries([entry('Moriarty', ['Professor'])], text)).toEqual([]);
  });

  it('folds an entry that is an earlier alias into it, and gives a shared alias to neither', () => {
    const checked = validateEntries([entry('Sherlock Holmes', ['Holmes']), entry('Holmes', ['Mr. Holmes'])], text);
    expect(checked).toEqual([entry('Sherlock Holmes', ['Holmes', 'Mr. Holmes'])]);
    const shared = validateEntries([entry('Sherlock Holmes', ['Holmes']), entry('Mr. Holmes', ['Holmes'])], text);
    expect(shared.map((item) => item.aliases)).toEqual([[], []]);
  });
});

describe('validateEntries aliases that are not the entry', () => {
  const text =
    'Mr. Bennet spoke. He said Jane Bennet and Lydia Bennet were out. The Bennets agreed. Mrs. Bennet sighed. George Wickham met George Darcy. Wickham bowed.';

  it("drops a pronoun and the plural of the entry's own name", () => {
    const [checked] = validateEntries([entry('Mr. Bennet', ['He', 'Bennets', 'Bennet'])], text);
    expect(checked.aliases).toEqual(['Bennet']);
  });

  it('keeps a plural that is a surname of its own, and the plural alias of a group', () => {
    expect(validateEntries([entry('Mr. Jones', ['Jones'])], 'Mr. Jones spoke. Jones left.')[0].aliases).toEqual(['Jones']);
    expect(validateEntries([entry('Bennet family', ['Bennets'], 'group')], 'The Bennet family agreed. Bennets sat.')[0].aliases).toEqual(['Bennets']);
  });

  it("drops another character's bare first or family name, but not a name the entry owns", () => {
    const entries = [entry('Mr. Bennet', ['Jane', 'Bennet']), entry('Jane Bennet'), entry('Lydia Bennet', ['Lydia'])];
    const checked = validateEntries(entries, text);
    expect(checked.map((item) => [item.name, item.aliases])).toEqual([
      ['Mr. Bennet', ['Bennet']],
      ['Jane Bennet', []],
      ['Lydia Bennet', ['Lydia']],
    ]);
    const surname = validateEntries([entry('Jane', ['Bennet']), entry('Mrs. Bennet'), entry('Lydia Bennet')], text);
    expect(surname[0].aliases).toEqual([]);
  });

  it("drops another character's full name when the first names differ, so the two stay apart", () => {
    const checked = validateEntries([entry('Jane Bennet', ['Lydia Bennet']), entry('Lydia Bennet')], text);
    expect(checked.map((item) => item.name)).toEqual(['Jane Bennet', 'Lydia Bennet']);
    expect(checked[0].aliases).toEqual([]);
  });

  it('still lets a nickname or a variant of the same first name join', () => {
    const joined = validateEntries(
      [entry('Elizabeth Bennet', ['Eliza Bennet', 'Lizzy']), entry('Eliza Bennet')],
      'Elizabeth Bennet, Eliza Bennet and Lizzy sat.',
    );
    expect(joined.map((item) => [item.name, item.aliases])).toEqual([['Elizabeth Bennet', ['Eliza Bennet', 'Lizzy']]]);
  });

  it('applies to Spanish pronouns', () => {
    const lexicon = storyLexicon('es');
    const [checked] = validateEntries([entry('Don Quijote', ['Él', 'Ella'])], 'Don Quijote habló. Él salió. Ella lloró.', lexicon);
    expect(checked.aliases).toEqual([]);
  });
});

describe('bookFilter', () => {
  it('drops the author, the whole title, days and months, and kind none', () => {
    const kept = bookFilter(
      [
        entry('Ann Writer'),
        entry('Writer'),
        entry('The Long Road', [], 'object'),
        entry('Monday', [], 'event'),
        entry('Thing', [], 'none'),
        entry('Long Road'),
      ],
      book,
    );
    expect(kept.map((item) => item.name)).toEqual(['Long Road']);
  });
});

describe('dropRoleNames', () => {
  it('names an entry by its real alias, or drops it', () => {
    expect(dropRoleNames([entry('Mom', ['Mother', 'Jane Doe']), entry('Uncle'), entry('Uncle Vernon')])).toEqual([
      entry('Jane Doe'),
      entry('Uncle Vernon'),
    ]);
  });
});

describe('entryKind', () => {
  it('keeps the six kinds and files anything else as an idea', () => {
    expect(entryKind(' Place ')).toBe('place');
    expect(entryKind('animal')).toBe('idea');
  });
});

describe('checkNames', () => {
  const [passage] = syntheticText([['I met Mary Ann at the inn. My hands shook; I said “Mary” and she smiled at me.']]).passages;

  it('records where each kept name is, exactly as written', () => {
    const result = checkNames({ narrator: 'Tom', entries: [entry('Mary Ann', ['Mary']), entry('Tom')] }, passage, book);
    expect(result.entries.map((item) => item.name)).toEqual(['Mary Ann']);
    for (const [name, at] of Object.entries(result.entries[0].at)) {
      expect(at.passage).toBe('c1p1');
      expect(passage.text.slice(at.offset, at.offset + at.text.length)).toBe(at.text);
      expect(at.text).toBe(name);
    }
  });

  it('keeps a narrator only in first-person narration, and only one of the entries', () => {
    expect(checkNames({ narrator: 'Mary', entries: [entry('Mary Ann', ['Mary'])] }, passage, book).narrator).toBe('Mary Ann');
    expect(checkNames({ narrator: 'Tom', entries: [entry('Mary Ann', ['Mary'])] }, passage, book).narrator).toBeNull();
    const [told] = syntheticText([['Mary Ann walked home. She was tired, and her feet hurt.']]).passages;
    expect(checkNames({ narrator: 'Mary Ann', entries: [entry('Mary Ann')] }, told, book).narrator).toBeNull();
  });
});

describe('namesAiStep', () => {
  const text = syntheticText([['Mary met Tom at the inn. Tom smiled.', 'Then Mary left.']]);
  const reply = JSON.stringify({ narrator: null, entries: [{ name: 'Mary', aliases: [], kind: 'character', what: 'a guest' }] });

  it('runs each passage on the fast slot after text', () => {
    const step = namesAiStep();
    expect(step).toMatchObject({ id: 'names', version: 4, slot: 'fast', dependsOn: ['text'] });
    expect(step.sequential).toBeFalsy();
    expect(step.units(fakeStepContext({ text: { book: text } }))).toEqual([{ id: 'c1p1' }, { id: 'c1p2' }]);
  });

  it('fingerprints the prompt and the passage', () => {
    const step = namesAiStep();
    const ctx = fakeStepContext({ text: { book: text } });
    const changed = syntheticText([['Mary met Tom at the inn. Tom grinned.', 'Then Mary left.']]);
    expect(step.fingerprint(ctx, { id: 'c1p1' })).toBe(step.fingerprint(fakeStepContext({ text: { book: text } }), { id: 'c1p1' }));
    expect(step.fingerprint(ctx, { id: 'c1p1' })).not.toBe(step.fingerprint(fakeStepContext({ text: { book: changed } }), { id: 'c1p1' }));
    expect(step.fingerprint(ctx, { id: 'c1p2' })).toBe(step.fingerprint(fakeStepContext({ text: { book: changed } }), { id: 'c1p2' }));
  });

  it('checks the reply', async () => {
    const ctx = fakeStepContext({ text: { book: text } }, () => reply);
    const result = await namesAiStep().run(ctx, { id: 'c1p1' });
    expect(result).toMatchObject({ passage: 'c1p1', chapter: 1, part: 1, narrator: null, entries: [{ name: 'Mary', kind: 'character' }] });
    expect(ctx.requests[0].effort).toBe('medium');
  });

  it('sends the schema, and reads a looser reply once the client has given up on it', async () => {
    const ctx = fakeStepContext({ text: { book: text } }, (_, index) => (index === 0 ? new AiError('invalid-json') : reply));
    expect(await namesAiStep().run(ctx, { id: 'c1p1' })).toMatchObject({ entries: [{ name: 'Mary' }] });
    expect(ctx.requests.map((request) => request.schema)).toEqual([NAMES_SCHEMA, undefined]);
    expect(ctx.requests[1].user).toContain('Your last reply to this request could not be used');
  });

  it('leaves a passage out after two unreadable replies', async () => {
    const ctx = fakeStepContext({ text: { book: text } }, () => 'Sorry, no.');
    await expect(namesAiStep().run(ctx, { id: 'c1p1' })).rejects.toMatchObject({ name: 'AiUnitSkipped', reason: 'invalid-json' });
    expect(ctx.requests).toHaveLength(2);
  });

  it('splits a passage whose reply is cut short and joins the halves', async () => {
    const long = syntheticText([['Mary met Tom. '.repeat(100) + 'Ann saw Mary. '.repeat(100)]]);
    const ctx = fakeStepContext({ text: { book: long } }, (request, index) => {
      if (index === 0) return new AiError('too-long');
      const name = request.user.includes('Ann saw') ? 'Ann' : 'Tom';
      return JSON.stringify({ narrator: null, entries: [{ name, aliases: [], kind: 'character', what: '' }] });
    });
    const result = await namesAiStep().run(ctx, { id: 'c1p1' });
    expect(ctx.requests).toHaveLength(3);
    expect((result as { entries: { name: string }[] }).entries.map((item) => item.name)).toEqual(['Tom', 'Ann']);
  });
});

describe('the saved public-domain replies', () => {
  /**
   * The lab's saved replies through the server's checks, on the server's text. On the lab's own text
   * every entry matches; here the text differs (the lab's keeps Gutenberg's hard line wraps and cuts
   * passages a little differently), so a name near a passage edge can sit in the neighbouring passage.
   */
  it('keeps the entries the lab kept', async () => {
    const replay = await labReplay();
    const meta = { title: replay.lab.book.title, authors: [replay.lab.book.author] };
    const key = (item: { name: string; kind: string }) => `${item.name}|${item.kind}`;
    const aliases = (item: { aliases: string[] }) => [...item.aliases].sort().join('|');
    let labEntries = 0;
    let inServerText = 0;
    let matched = 0;
    let sameAliases = 0;
    let extra = 0;
    let narrators = 0;
    for (const saved of Object.values(replay.lab.names)) {
      const passage = replay.passageOf(saved.unit);
      const answer = readNamesAnswer(parseJsonReply(saved.raw) ?? {});
      expect(answer).not.toBeNull();
      const result = checkNames(answer!, passage, meta);
      const mine = new Map(result.entries.map((item) => [key(item), item]));
      const theirs = new Set(saved.entries.map(key));
      labEntries += saved.entries.length;
      inServerText += saved.entries.filter((item) => passage.text.replace(/’/g, "'").includes(item.name.replace(/’/g, "'"))).length;
      for (const item of saved.entries) {
        const found = mine.get(key(item));
        if (!found) continue;
        matched++;
        if (aliases(found) === aliases(item)) sameAliases++;
      }
      extra += [...mine.keys()].filter((item) => !theirs.has(item)).length;
      if (result.narrator === saved.narrator) narrators++;
    }
    expect({ passages: Object.keys(replay.lab.names).length, labEntries, inServerText, matched, sameAliases, extra, narrators }).toEqual({
      passages: 35,
      labEntries: 496,
      inServerText: 487,
      matched: 486,
      sameAliases: 484,
      extra: 17,
      narrators: 35,
    });
    expect(matched / inServerText).toBeGreaterThanOrEqual(0.98);
  });
});

describe('countMentions', () => {
  it('counts whole-word mentions of any of the names, a short name inside a longer one once', () => {
    const text = 'Sherlock Holmes rose. “Holmes!” I cried; Mr. Holmes’s pipe lay by Holmesdale Road.';
    expect(countMentions(text, ['Sherlock Holmes', 'Holmes'])).toBe(3);
    expect(countMentions(text, ['Holmes', 'Sherlock Holmes', 'Holmes'])).toBe(3);
    expect(countMentions(text, ['Watson'])).toBe(0);
    expect(countMentions(text, [])).toBe(0);
  });

  it('leaves a name inside a longer name of another entry to that entry', () => {
    const text = 'John Ferrier rode on. Ferrier spoke to Lucy Ferrier, and Lucy Ferrier smiled.';
    expect(countMentions(text, ['John Ferrier', 'Ferrier'])).toBe(4);
    expect(countMentions(text, ['John Ferrier', 'Ferrier'], undefined, ['Lucy Ferrier', 'Lucy'])).toBe(2);
    expect(countMentions(text, ['Lucy Ferrier', 'Lucy'], undefined, ['John Ferrier', 'Ferrier'])).toBe(2);
    expect(countMentions(text, ['Ferrier'], undefined, ['Ferrier', 'Lucy Ferrier'])).toBe(2);
  });

  it('counts a name with the case endings its language gives it', () => {
    expect(countMentions('Boka szólt. Bokát hívták, és Bokának adták.', ['Boka'], storyLexicon('hu'))).toBe(3);
  });
});

describe('how often a passage writes an entry, on the recorded replies', () => {
  /** Entries two real builds of the book returned for these passages (DeepSeek-V4.1-Flash), as kept by the checks. */
  const meta = { title: 'A Study in Scarlet', authors: ['Arthur Conan Doyle'] };
  const recorded = {
    c1p1: [entry('Sherlock Holmes', ['Holmes']), entry('Stamford'), entry('Murray'), entry('Afghanistan', [], 'place')],
    c4p2: [entry('John Rance', ['Rance']), entry('Harry Murcher', ['Murcher']), entry('Norman Neruda'), entry('Chopin')],
    c5p1: [entry('Enoch J. Drebber', ['Drebber']), entry('Holmes'), entry('Darwin'), entry('Charles'), entry('Philippe de Croy')],
    c9p1: [entry('John Ferrier', ['Ferrier']), entry('Lucy Ferrier')],
  };
  const check = async (id: keyof typeof recorded, entries: RawNameEntry[] = recorded[id]) => {
    const passage = (await labReplay()).text.passages.find((item) => item.id === id)!;
    return checkNames({ narrator: null, entries }, passage, meta).entries;
  };
  const counts = (entries: { name: string; mentions: number }[]) => Object.fromEntries(entries.map((item) => [item.name, item.mentions]));

  it('gives every kept entry its count, so a later step can tell a lead from a name dropped once', async () => {
    expect(counts(await check('c1p1'))).toEqual({ 'Sherlock Holmes': 2, Stamford: 5, Murray: 1, Afghanistan: 1 });
    expect(counts(await check('c4p2'))).toEqual({ 'John Rance': 7, 'Harry Murcher': 4, 'Norman Neruda': 1, Chopin: 1 });
    expect(counts(await check('c5p1'))).toEqual({ 'Enoch J. Drebber': 2, Holmes: 3, Darwin: 1, Charles: 1, 'Philippe de Croy': 1 });
  });

  it('gives a shared surname to the entry whose full name is written, so a father is not counted for his daughter', async () => {
    expect(counts(await check('c9p1'))).toEqual({ 'John Ferrier': 6, 'Lucy Ferrier': 3 });
  });

  it('loses no entry to the count: a real character named once is kept beside the allusions', async () => {
    expect((await check('c1p1')).find((item) => item.name === 'Murray')).toMatchObject({ kind: 'character', mentions: 1 });
    expect((await check('c5p1')).map((item) => item.kind)).toEqual(['character', 'character', 'character', 'character', 'character']);
  });

  it('files a person the model calls a reference as an idea, never dropping it', async () => {
    const cited = recorded.c5p1.map((item) => (['Darwin', 'Charles'].includes(item.name) ? { ...item, kind: 'Reference' } : item));
    const kinds = Object.fromEntries((await check('c5p1', cited)).map((item) => [item.name, item.kind]));
    expect(kinds).toEqual({ 'Enoch J. Drebber': 'character', Holmes: 'character', Darwin: 'idea', Charles: 'idea', 'Philippe de Croy': 'character' });
  });

  it('keeps a name the passage writes often a character, whatever the model called it', async () => {
    const cited = recorded.c4p2.map((item) => ({ ...item, kind: 'reference' }));
    const result = await check('c4p2', cited);
    expect(Object.fromEntries(result.map((item) => [item.name, item.kind]))).toEqual({
      'John Rance': 'character',
      'Harry Murcher': 'character',
      'Norman Neruda': 'idea',
      Chopin: 'idea',
    });
    expect(result.filter((item) => item.kind === 'character').every((item) => item.mentions > REFERENCE_MAX_MENTIONS)).toBe(true);
  });
});

describe('French source spans', () => {
  it('anchors a composed model spelling to the full decomposed source name after a supplementary character', () => {
    const spelling = 'E\u0301milie';
    const raw = '🕯 ' + spelling + ' tient la clef.';
    const passage = syntheticText([[raw]]).passages[0];
    const names = checkNames(
      { narrator: null, entries: [{ name: 'Émilie', aliases: [], what: '', kind: 'character' }] },
      passage,
      { title: '', authors: [] },
      storyLexicon('fr'),
    );
    expect(names.entries[0]?.at['Émilie']).toMatchObject({ offset: 3, text: spelling });
  });
});

describe('French canonical comparison in Names', () => {
  const french = storyLexicon('fr');

  it.each(['NFC', 'NFD'] as const)('compares title and author across spellings while keeping accents under %s', (form) => {
    const other = form === 'NFC' ? 'NFD' : 'NFC';
    const metadata = { title: 'La Clef d’Orléans'.normalize(form), authors: ['Zoé Bérard'.normalize(form)] };
    const people = [entry("La Clef d'Orléans".normalize(other), [], 'object'), entry('Zoé Bérard'.normalize(other)), entry('Zoe Berard')];
    expect(bookFilter(people, metadata, french)).toEqual([people[2]]);
    for (const language of ['en', 'es', 'hu']) {
      expect(bookFilter(people, metadata, storyLexicon(language))).toEqual(people);
    }
  });

  it('resolves a narrator through a canonical alias and returns raw source spans', () => {
    const alias = 'Zoe\u0301';
    const name = 'E\u0301lodie Martin';
    const source = `🌳 Je me présente : ${name}, alias ${alias}. Je salue Elodie.`;
    const [passage] = syntheticText([[source]]).passages;
    const result = checkNames({ narrator: 'Zoé', entries: [entry('Élodie Martin', [alias]), entry('Elodie')] }, passage, book, french);

    expect(result.narrator).toBe('Élodie Martin');
    expect(result.entries.map(({ name }) => name)).toEqual(['Élodie Martin', 'Elodie']);
    expect(result.entries[0].at).toEqual({
      'Élodie Martin': { passage: passage.id, offset: source.indexOf(name), text: name },
      [alias]: { passage: passage.id, offset: source.indexOf(alias), text: alias },
    });
    expect(passage.text).toBe(source);
    expect(checkNames({ narrator: 'Elodie', entries: [entry('Élodie Martin', [alias])] }, passage, book, french).narrator).toBeNull();
  });

  it('deduplicates equivalent primary spellings and aliases and keeps a distinct unaccented name', () => {
    const source = 'Élodie Borel, alias Zoé, salue Elodie.';
    const entries = [entry('Élodie Borel', ['Zoe\u0301', 'Zoé']), entry('E\u0301lodie Borel'), entry('Zoé'), entry('Elodie')];
    expect(validateEntries(entries, source, french)).toEqual([entry('Élodie Borel', ['Zoe\u0301']), entry('Elodie')]);
  });

  it('removes both spellings of a shared alias while leaving an unaccented alias available', () => {
    const source = 'Zoé, Zoe, Jeanne Borel et Lucie Gérard ouvrent la porte.';
    const entries = [entry('Jeanne Borel', ['Zoé', 'Zoe']), entry('Lucie Gérard', ['Zoe\u0301'])];
    expect(validateEntries(entries, source, french)).toEqual([entry('Jeanne Borel', ['Zoe']), entry('Lucie Gérard')]);
  });

  it('does not use a duplicate alias spelling as corroboration for another person or surname', () => {
    const source = 'Jeanne Borel croise Zoé Caron et Maître Évrard.';
    const entries = [entry('Jeanne Borel', ['Zoé', 'Zoe\u0301', 'Maître Évrard', 'Maître E\u0301vrard']), entry('Zoé Caron')];
    expect(validateEntries(entries, source, french)).toEqual([entry('Jeanne Borel'), entry('Zoé Caron')]);
  });

  it('keeps canonically spelled namesakes with different descriptions apart locally', () => {
    const entries = [
      { ...entry('Élodie'), what: 'La factrice' },
      { ...entry('E\u0301lodie'), what: 'La voisine' },
    ];
    expect(validateEntries(entries, 'Élodie la factrice salue Élodie la voisine.', french)).toEqual(entries);
  });

  it('keeps canonical titled surnames and drops a decomposed standalone title', () => {
    const source = 'Maître Évrard croise Léon E\u0301vrard et Mai\u0302tre. Maître Evrard passe.';
    const [passage] = syntheticText([[source]]).passages;
    const titled = entry('Léon E\u0301vrard', ['Maître Évrard', 'Maître Evrard']);
    const result = checkNames({ narrator: null, entries: [titled, entry('Mai\u0302tre')] }, passage, book, french);
    expect(result.entries.map(({ name, aliases }) => [name, aliases])).toEqual([['Léon E\u0301vrard', ['Maître Évrard']]]);
  });

  it('locates a mixed composed and decomposed name without changing its UTF-16 span', () => {
    const printed = 'Éle\u0301onore';
    const source = `🕯️ Voici ${printed}.`;
    const [passage] = syntheticText([[source]]).passages;
    const result = checkNames({ narrator: null, entries: [entry('Éléonore'), entry('Eleonore')] }, passage, book, french);
    expect(result.entries.map(({ name }) => name)).toEqual(['Éléonore']);
    expect(result.entries[0].at['Éléonore']).toEqual({ passage: passage.id, offset: source.indexOf(printed), text: printed });
  });
});
