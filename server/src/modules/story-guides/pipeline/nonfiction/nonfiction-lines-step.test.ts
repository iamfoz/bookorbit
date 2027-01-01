import { isPlaceholder } from '../lines-step';
import { createHash } from 'crypto';

import { LINES_SCHEMA, LINES_SYSTEM, laterNames, lineProblem, linesRows, namedLater } from '../lines-step';
import { fakeStepContext } from '../step-context.testing';
import { ENGLISH_STORY_LEXICON, SPANISH_STORY_LEXICON } from '../story-lexicon';
import { ESSAY_NAMES, essayCast } from './nonfiction-book.testing';
import {
  NON_FICTION_LINES_BATCH,
  NON_FICTION_LINES_SYSTEM,
  NON_FICTION_LINE_MAX_WORDS,
  NON_FICTION_LINE_WORDS,
  cleanNonFictionLine,
  givesDefinition,
  nonFictionLaterNames,
  nonFictionLineProblem,
  nonFictionLinesAiStep,
  nonFictionLinesRequest,
  nonFictionLinesRows,
  salvageNonFictionLine,
  trimNonFictionLine,
  trimUpdatedNonFictionLine,
  unquotedLine,
  vagueLineWords,
  withoutWorkingNote,
  workingNoteWords,
  writeNonFictionLines,
  type NonFictionLinesResult,
  withMissingForms,
} from './nonfiction-lines-step';

const reply = (lines: Record<string, string>) => JSON.stringify({ lines: Object.entries(lines).map(([name, line]) => ({ name, line })) });
const through = { chapter: 1, part: null };

describe('non-fiction lines prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(createHash('sha256').update(NON_FICTION_LINES_SYSTEM).digest('hex').slice(0, 16)).toBe('7e552b1a09385725');
  });

  it('is not the story prompt, and asks for a definition of a term and for why anything else matters', () => {
    expect(NON_FICTION_LINES_SYSTEM).not.toBe(LINES_SYSTEM);
    expect(NON_FICTION_LINES_SYSTEM).toContain(`at most ${NON_FICTION_LINE_WORDS} words`);
    expect(NON_FICTION_LINES_SYSTEM).toContain("it is the book's own definition so far");
    expect(NON_FICTION_LINES_SYSTEM).toContain("why it matters to the book's argument");
    expect(NON_FICTION_LINES_SYSTEM).not.toContain('novel');
  });

  it('asks for the definition of a defined entry as a sentence, and for no note marker or bare quotation in a line', () => {
    expect(NON_FICTION_LINES_SYSTEM).toContain('When an entry has a "defined:" note, its line states that definition as one plain sentence');
    expect(NON_FICTION_LINES_SYSTEM).toContain('never write them in a line, and never answer with a quotation alone');
  });

  it('sends each entry with what it is, its line and its notes, under the story lines schema', () => {
    const cast = essayCast();
    const rows = nonFictionLinesRows(0, cast.text, cast.merge, cast.review, new Map([[cast.id('Stoics'), 'An ancient school.']]));
    const request = nonFictionLinesRequest(rows);
    expect(request).toMatchObject({ system: NON_FICTION_LINES_SYSTEM, schema: LINES_SCHEMA, maxOutputTokens: 8000, effort: 'medium' });
    expect(request.user.split('\n')).toEqual([
      '- habit loop | term | current: none | notes: new: cue, routine and reward in sequence; new: defined: "a cue, a routine and a reward that follow one another"',
      '- Clara Dunmore | person | current: none | notes: new: first described the habit loop',
      '- The Quiet Engine | work | current: none | notes: new: essay by Dunmore',
      '- Harrow College | organisation | current: none | notes: new: where Dunmore studied',
      '- Peter Vance | person | current: none | notes: new: teacher of Dunmore',
      '- willpower | concept | current: none | notes: new: acting against a present wish; new: defined: "the capacity to act against a present wish"',
      '- Stoics | school | current: An ancient school. | notes: new: taught the doctrine of willpower',
    ]);
  });

  it('tells the model which language to write in for a book that is not in English', () => {
    expect(nonFictionLinesRequest([], SPANISH_STORY_LEXICON).system).toContain('Write every line in Spanish.');
    expect(nonFictionLinesRequest([], ENGLISH_STORY_LEXICON).system).toBe(NON_FICTION_LINES_SYSTEM);
  });
});

describe('nonFictionLinesRows', () => {
  it('lists entries of every kind where the story step lists only characters', () => {
    const cast = essayCast();
    const story = linesRows(1, cast.text, cast.merge, cast.review, new Map());
    const rows = nonFictionLinesRows(1, cast.text, cast.merge, cast.review, new Map());
    expect(story.map((row) => row.name)).toEqual(['Clara Dunmore', 'Peter Vance']);
    expect(rows.map((row) => [row.name, row.subkind])).toEqual([
      ['habit loop', 'term'],
      ['Clara Dunmore', 'person'],
      ['Peter Vance', 'person'],
      ['keystone habit', 'term'],
      ['Reform Society', 'organisation'],
      ['Leeds', 'place'],
    ]);
  });

  it('gives an earlier definition as a note and marks only the ones of the unit as new', () => {
    const cast = essayCast({ c1p1: ESSAY_NAMES.c1p1, c2p1: [{ name: 'habit loop', subkind: 'term', what: 'the wider notion' }] });
    cast.merge.definitions[cast.id('habit loop')].push(cast.span('c2p1', 'A keystone habit is an example of a habit loop'));
    const [row] = nonFictionLinesRows(1, cast.text, cast.merge, cast.review, new Map());
    expect(row.notes).toEqual([
      'cue, routine and reward in sequence',
      'new: the wider notion',
      'defined: "a cue, a routine and a reward that follow one another"',
      'new: defined: "A keystone habit is an example of a habit loop"',
    ]);
    const first = nonFictionLinesRows(0, cast.text, cast.merge, cast.review, new Map())[0];
    expect(first.notes.join(' ')).not.toContain('keystone');
  });

  it('adds the glossary wording as a hint for an entry the text itself produced, and makes no entry of a glossary term', () => {
    const cast = essayCast();
    const text = {
      ...cast.text,
      glossary: [
        { term: 'Habit loop', definition: 'A cycle of cue, routine and reward.', s: 9 },
        { term: 'Akrasia', definition: 'Weakness of will.', s: 9 },
      ],
    };
    const rows = nonFictionLinesRows(0, text, cast.merge, cast.review, new Map());
    expect(rows.find((row) => row.name === 'habit loop')!.notes.at(-1)).toBe('glossary: A cycle of cue, routine and reward.');
    expect(rows.some((row) => row.name === 'Akrasia')).toBe(false);
    expect(rows.filter((row) => row.notes.some((note) => note.startsWith('glossary:')))).toHaveLength(1);
  });

  it("gives each row the book's definitions of its entry read so far", () => {
    const cast = essayCast();
    const first = nonFictionLinesRows(0, cast.text, cast.merge, cast.review, new Map());
    expect(first.find((row) => row.name === 'habit loop')!.definitions).toEqual(['a cue, a routine and a reward that follow one another']);
    expect(first.find((row) => row.name === 'Stoics')!.definitions).toEqual([]);
  });

  it('falls back to the plainest subkind of the kind when the merge gave none', () => {
    const cast = essayCast();
    const rows = nonFictionLinesRows(0, cast.text, { entities: cast.merge.entities, placement: cast.merge.placement }, cast.review, new Map());
    expect(rows.map((row) => row.subkind)).toEqual(['concept', 'person', 'work', 'organisation', 'person', 'concept', 'organisation']);
  });
});

describe('nonFictionLaterNames and nonFictionLineProblem', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);

  it('fails a line that names a term or a body first met in a later chapter, in any case', () => {
    expect(nonFictionLineProblem('A habit that a keystone habit can change.', later)).toMatchObject({ reason: 'names-later-entity' });
    expect(nonFictionLineProblem('The base of every Keystone Habit.', later)).toMatchObject({ reason: 'names-later-entity' });
    expect(nonFictionLineProblem('Founder of the Reform Society in Leeds.', later)).toMatchObject({ reason: 'names-later-entity' });
    expect(namedLater('The base of every Keystone Habit.', laterNames(0, cast.text, cast.merge))).toEqual([]);
  });

  it('passes a later name that the text read so far already holds', () => {
    const early = essayCast({
      c1p1: [{ name: 'habit loop', subkind: 'term' }],
      c2p1: [
        { name: 'Willpower', subkind: 'concept' },
        { name: 'Stoics', subkind: 'school' },
        { name: 'Leeds', subkind: 'place' },
      ],
    });
    const names = nonFictionLaterNames(0, early.text, early.merge);
    expect(names.later.map((name) => name.text)).toEqual(['Leeds']);
    expect(nonFictionLineProblem('What the Stoics taught: willpower without effort.', names)).toBeNull();
    expect(nonFictionLineProblem('A town like Leeds.', names)).toMatchObject({ reason: 'names-later-entity' });
  });

  const met = (read: string, entries: [name: string, subkind: string][], language?: string) => {
    const { text, merge } = essayCast({ c1p1: [], c2p1: entries.map(([name, subkind]) => ({ name, subkind })) }, undefined, [
      [read],
      [`${entries.map(([name]) => `He wrote of ${name} there.`).join(' ')}`],
    ]);
    return nonFictionLaterNames(0, text, merge, ENGLISH_STORY_LEXICON, language);
  };
  const caught = (names: ReturnType<typeof met>, line: string) => namedLater(line, names);

  it('takes a later term for known when the text read has its regular singular or plural, in English only', () => {
    const read = 'One loom stood by a dye vat. The boxes, two batches and the spinning factories were his; the oak chest was hers.';
    const terms: [string, string][] = ['looms', 'dye vats', 'box', 'batch', 'spinning factory', 'oak chests'].map((name) => [name, 'concept']);
    expect(met(read, terms).later).toEqual([]);
    expect(met(read, terms, 'de').later.map((name) => name.text)).toEqual(terms.map(([name]) => name));
    const others: [string, string][] = ['loomers', 'dye', 'glass', 'gloss', 'basis', 'vat dyes'].map((name) => [name, 'concept']);
    expect(met('One loom, a dyer, a glas and a glos, two bases, a vat.', others).later.map((name) => name.text)).toEqual(
      others.map(([name]) => name),
    );
  });

  it('never takes one person, place or work for known by another number, nor a body by a common word', () => {
    const names = met('A well by the mill, a sketch of a stoic. Well, he wrote. Mill agreed. Sketch it.', [
      ['Wells', 'place'],
      ['Mills', 'person'],
      ['Sketches', 'work'],
      ['Stoics', 'school'],
    ]);
    expect(names.later.map((name) => name.text)).toEqual(['Wells', 'Mills', 'Sketches', 'Stoics']);
    expect(met('He was a Stoic.', [['Stoics', 'school']]).later).toEqual([]);
  });

  it('does not excuse a later name because another name of its entity has been read', () => {
    const { text, merge } = essayCast(
      { c1p1: [{ name: 'pastel', subkind: 'substance' }], c2p1: [{ name: 'woad', aliases: ['pastel'], subkind: 'substance' }] },
      undefined,
      [['The pastel was sold.'], ['This pastel is woad.']],
    );
    const names = nonFictionLaterNames(0, { ...text }, { ...merge, entities: merge.entities.map((entity) => ({ ...entity, first: 'c2p1' })) });
    expect(caught(names, 'A blue dye, a kind of woad.')).toEqual(['woad']);
  });

  it('catches a proper name only as it is printed, and a term or a thing in any case', () => {
    const names = met('Nothing yet.', [
      ['Convent', 'place'],
      ['Reeve', 'person'],
      ['Assembly', 'organisation'],
      ['Diggers', 'school'],
      ['Commentaries', 'work'],
      ['Settlement', 'law'],
      ['Rising', 'event'],
      ['Thrift', 'concept'],
      ['Madder', 'substance'],
      ['Shuttle', 'apparatus'],
    ]);
    const proper = ['Convent', 'Reeve', 'Assembly', 'Diggers', 'Commentaries', 'Settlement', 'Rising'];
    for (const name of proper) {
      expect(caught(names, `Known before the ${name} was.`), name).toEqual([name]);
      expect(caught(names, `Known before the ${name.toLowerCase()} was.`), name).toEqual([]);
    }
    for (const name of ['Thrift', 'Madder', 'Shuttle']) expect(caught(names, `Made with ${name.toLowerCase()}.`), name).toEqual([name]);
  });

  it('catches a proper name with its article in either case, in capitals throughout, and one printed without a capital', () => {
    const names = met('Nothing yet.', [
      ['The Long Parley', 'event'],
      ['HARBOTTLE', 'person'],
      ['weavers', 'organisation'],
      ['Common law', 'law'],
    ]);
    expect(caught(names, 'What ended with the Long Parley.')).toEqual(['The Long Parley']);
    expect(caught(names, 'Ended by a long parley, the longest.')).toEqual([]);
    expect(caught(names, 'A pupil of Harbottle.')).toEqual(['HARBOTTLE']);
    expect(caught(names, 'Weavers held it.')).toEqual(['weavers']);
    expect(caught(names, 'A rule of the common law.')).toEqual(['Common law']);
  });

  it('catches a proper name of several words in lower case, but not one common word after an article', () => {
    const names = met('Nothing yet.', [
      ['Great Frost', 'event'],
      ['Statute of Weights', 'law'],
      ['The Assembly', 'organisation'],
    ]);
    expect(caught(names, 'What the great frost undid.')).toEqual(['Great Frost']);
    expect(caught(names, 'Bound by the statute of weights.')).toEqual(['Statute of Weights']);
    expect(caught(names, 'Called before the assembly.')).toEqual([]);
    expect(caught(names, 'Called before the Assembly.')).toEqual(['The Assembly']);
  });

  it('compares a name that is a term in one place and a body in another in any case', () => {
    const names = met('Nothing yet.', [
      ['Guildhall', 'organisation'],
      ['Commons', 'organisation'],
    ]);
    expect(caught(names, 'Land held as commons.')).toEqual([]);
    const { text, merge } = essayCast(
      { c1p1: [], c2p1: [{ name: 'Commons', subkind: 'organisation' }], c3p1: [{ name: 'commons', subkind: 'concept' }] },
      undefined,
      [['Nothing yet.'], ['The Commons met.'], ['The commons fed them.']],
    );
    const apart = { ...merge, subkinds: Object.fromEntries(merge.entities.map((entity, at) => [entity.id, at === 0 ? 'concept' : 'organisation'])) };
    expect(caught(nonFictionLaterNames(0, text, apart as typeof merge), 'Land held as commons.')).toEqual(['Commons']);
  });

  it('asks for sixteen words and fails only a line over the slack, telling the model its length', () => {
    const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');
    expect(nonFictionLineProblem(words(NON_FICTION_LINE_WORDS + 1), later)).toBeNull();
    expect(nonFictionLineProblem(words(NON_FICTION_LINE_MAX_WORDS), later)).toBeNull();
    expect(nonFictionLineProblem(words(NON_FICTION_LINE_MAX_WORDS + 1), later)).toEqual({
      reason: 'too-long',
      detail: 'is 23 words: cut it to at most 16 words',
    });
  });

  it('fails a bare quotation, a line that only repeats the name, and one that breaks off', () => {
    expect(nonFictionLineProblem('"a cue, a routine and a reward"', later)).toMatchObject({ reason: 'malformed' });
    expect(nonFictionLineProblem('\u201Ca cue and a reward\u201D.', later)).toMatchObject({ reason: 'malformed' });
    expect(nonFictionLineProblem('What Dunmore called "the loop" in her essay.', later)).toBeNull();
    expect(nonFictionLineProblem('Habit loop.', later, { row: { name: 'habit loop' } })).toMatchObject({ reason: 'malformed' });
    expect(nonFictionLineProblem('Habit loop.', later)).toBeNull();
    expect(nonFictionLineProblem('A cue, a routine and', later)).toBeNull();
    expect(nonFictionLineProblem('A cue, a routine,', later)).toMatchObject({ reason: 'malformed', detail: 'breaks off: write one complete line' });
  });

  it('fails a line with a word that points at nothing, in English only', () => {
    const vague = vagueLineWords('en');
    expect(vagueLineWords(null)).toBe(vague);
    expect(vagueLineWords('de')).toBeNull();
    expect(nonFictionLineProblem('A law already touched upon.', later, { vague })).toMatchObject({
      reason: 'vague',
      detail: 'says "already", which tells a reader nothing: say what the notes state instead, or leave it out',
    });
    expect(nonFictionLineProblem('A region where a specific sentiment rules.', later, { vague })).toMatchObject({ reason: 'vague' });
    expect(nonFictionLineProblem('A region where a certain sentiment rules.', later, { vague })).toMatchObject({ reason: 'vague' });
    expect(nonFictionLineProblem('A law with certain immunities.', later, { vague })).toBeNull();
    expect(nonFictionLineProblem('A law already touched upon.', later, { vague: vagueLineWords('de') })).toBeNull();
    expect(nonFictionLineProblem('A law already touched upon.', later)).toBeNull();
  });

  it('fails a line about the passage and not about its entry, in English only', () => {
    const workingNote = workingNoteWords('en');
    expect(workingNoteWords(null)).toBe(workingNote);
    expect(workingNoteWords('de')).toBeNull();
    const problem = (line: string) => nonFictionLineProblem(line, later, { workingNote });
    expect(problem('A mill the passage calls old.')).toEqual({
      reason: 'malformed',
      detail: 'says "the passage calls", which is about the notes and not the entry: say what the entry is',
    });
    for (const line of [
      'A weaver; passage describes her loom.',
      'This passage also lists it among the tools.',
      'The passage’s main example of a loom.',
      'A weaver, subject of the passage.',
      'A weaver named in passage.',
      'Compared in the passage to a loom.',
      'Rule equated by the passage with habit.',
      'Allowed to weave, per the passage.',
      'Named in the heading as the next tool.',
      'Heading for what comes next.',
      'A tool left unexplained here.',
      'Town mentioned in passing.',
      'River mentioned only as a border.',
      'Town whose walls are mentioned.',
      'A weaver, named in passage',
    ]) {
      expect([line, problem(line)?.reason]).toEqual([line, 'malformed']);
    }
    for (const line of [
      'Gate that slows the passage of the current.',
      'Opened a passage to the middle of the loom.',
      'A covering that resists passage.',
      'Cooling explained by the passage through a narrow valve.',
      'Writer whose famous passage describes a loom.',
      'Author of a quoted passage on weaving.',
      'A weaver, mentioned in the will of her brother.',
      'Traveller who never mentions the walls.',
      'Angle of a ship’s heading to the wind.',
      'Motion left unexplained by the older theory.',
      'The passages or ways of a current.',
      'Loom worked by passage of a thread.',
      'Town where the plague is first mentioned.',
      'Heading in a ledger for money owed.',
      'Fever whose cause is not explained here or abroad.',
    ]) {
      expect([line, problem(line)]).toEqual([line, null]);
    }
    expect(nonFictionLineProblem('A mill the passage calls old.', later, { workingNote: workingNoteWords('de') })).toBeNull();
  });

  it('leaves out a clause at the end of a line that only speaks of the passage', () => {
    const note = workingNoteWords('en');
    for (const [line, rest] of [
      ["Weaver of Leeds; passage's subject.", 'Weaver of Leeds.'],
      ['Weaver of Leeds, whom the passage praises', 'Weaver of Leeds'],
      ["A weaver; passage's subject.", "A weaver; passage's subject."],
      ['Tool credited to Ann Roe; mentioned only as her tool.', 'Tool credited to Ann Roe.'],
      ['A weaver the passage praises.', 'A weaver the passage praises.'],
      ['Weaver for whose guild, the Clothiers, the passage says she wove.', 'Weaver for whose guild, the Clothiers, the passage says she wove.'],
      ['A weaver, praised by all.', 'A weaver, praised by all.'],
    ]) {
      expect(withoutWorkingNote(line, note)).toBe(rest);
    }
    expect(withoutWorkingNote("Weaver of Leeds; passage's subject.", workingNoteWords('de'))).toBe("Weaver of Leeds; passage's subject.");
  });

  it('fails the line of a defined entry that holds too little of any of its definitions', () => {
    const row = { name: 'willpower', definitions: ['the capacity to act against a present wish', 'effort'] };
    expect(
      nonFictionLineProblem('An essay written under encouragement.', later, { row: { ...row, definitions: [row.definitions[0]] } }),
    ).toMatchObject({
      reason: 'not-the-definition',
    });
    expect(nonFictionLineProblem('Acting against what one presently wishes.', later, { row })).toBeNull();
    expect(nonFictionLineProblem('An essay written under encouragement.', later, { row: { name: 'willpower', definitions: [] } })).toBeNull();
    expect(givesDefinition('An essay.', ['effort'])).toBe(true);
    expect(givesDefinition('The capacities one has.', ['the capacity to act'])).toBe(true);
  });

  it('does not use the story checks on hedging and on the narrator', () => {
    const line = 'A cue or a reward, as the narrator says.';
    expect(lineProblem(line, laterNames(0, cast.text, cast.merge))).toMatchObject({ reason: 'hedged' });
    expect(nonFictionLineProblem(line, later)).toBeNull();
  });
});

describe('writeNonFictionLines', () => {
  const cast = essayCast();
  const rows = nonFictionLinesRows(0, cast.text, cast.merge, cast.review, new Map());
  const only = (...names: string[]) => rows.filter((row) => names.includes(row.name));
  const later = nonFictionLaterNames(0, cast.text, cast.merge);

  it('asks for a chapter dense with entries in batches, so no reply is cut short, and keeps every line', async () => {
    const many = Array.from({ length: NON_FICTION_LINES_BATCH * 2 + 10 }, (_, index) => ({
      entity: 1000 + index,
      name: `Entry ${index}`,
      current: null,
      notes: ['new: a note'],
    }));
    const listed = (user: string) => user.split('\n').map((line) => line.slice(2, line.indexOf(' | ')));
    const ctx = fakeStepContext({}, (request) => reply(Object.fromEntries(listed(request.user).map((name) => [name, `What ${name} is.`]))));
    const result = await writeNonFictionLines(ctx, through, many, later);
    expect(ctx.requests.map((request) => listed(request.user).length)).toEqual([NON_FICTION_LINES_BATCH, NON_FICTION_LINES_BATCH, 10]);
    expect(result.lines.map((line) => line.entity)).toEqual(many.map((row) => row.entity));
    expect(result.lines.at(-1)).toEqual({ entity: many.at(-1)!.entity, name: many.at(-1)!.name, text: `What ${many.at(-1)!.name} is.` });
    expect(result).toMatchObject({ through, dropped: [], rewritten: 0 });
  });

  it('gives each entry of one name its own line, by the name it is listed under', async () => {
    const named = [
      { entity: 1, name: 'Tom', current: null, notes: ['new: a note'] },
      { entity: 2, name: "Tom (Marsh's son)", current: null, notes: ['new: a note'] },
    ];
    const ctx = fakeStepContext({}, () => reply({ "Tom (Marsh's son)": 'A boy who rowed on the river.', Tom: 'A ship that carried wool.' }));
    const result = await writeNonFictionLines(ctx, through, named, later);
    expect(result.lines.map((line) => [line.entity, line.text])).toEqual([
      [1, 'A ship that carried wool.'],
      [2, 'A boy who rowed on the river.'],
    ]);
  });

  it('keeps a good line under its entity, a term included', async () => {
    const ctx = fakeStepContext({}, () =>
      reply({
        'habit loop': 'A cue, a routine and a reward in sequence.',
        willpower: 'The capacity to act against what one wishes now.',
        Stoics: 'School that taught the doctrine of willpower.',
      }),
    );
    const result = await writeNonFictionLines(ctx, through, only('habit loop', 'willpower', 'Stoics'), later);
    expect(result.lines).toEqual([
      { entity: cast.id('habit loop'), name: 'habit loop', text: 'A cue, a routine and a reward in sequence.' },
      { entity: cast.id('willpower'), name: 'willpower', text: 'The capacity to act against what one wishes now.' },
      { entity: cast.id('Stoics'), name: 'Stoics', text: 'School that taught the doctrine of willpower.' },
    ]);
    expect(result.dropped).toEqual([]);
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].system).toBe(NON_FICTION_LINES_SYSTEM);
  });

  it('takes "None given" for no line and for no note, in a language with cue words', async () => {
    const row = { ...only('Stoics')[0], notes: ['new: None given.', 'new: taught the doctrine of willpower'] };
    const ctx = fakeStepContext({}, () => reply({ Stoics: 'None given.' }));
    const text = async (language: string) => (await writeNonFictionLines(ctx, through, [row], later, language)).lines.map((line) => line.text);
    expect(await text('en')).toEqual(['Taught the doctrine of willpower']);
    expect(await text('de')).toEqual(['None given.']);
  });

  it('gives an over-long line and a line that names a later term one rewrite, and keeps the rewrites that pass', async () => {
    const long = 'A sequence of a cue and a routine and a reward that follow one another again and again and again and again and again.';
    const answers = [
      reply({ 'habit loop': long, Stoics: 'What a keystone habit is one case of.', 'Harrow College': 'none', 'Peter Vance': 'Teacher of Dunmore.' }),
      reply({ 'habit loop': 'A cue, a routine and a reward.', Stoics: 'School that taught the doctrine of willpower.' }),
    ];
    const ctx = fakeStepContext({}, (_request, index) => answers[index]);
    const result = await writeNonFictionLines(ctx, through, only('habit loop', 'Stoics', 'Peter Vance'), later);
    expect(result.rewritten).toBe(2);
    expect(result.lines.map((line) => [line.name, line.text])).toEqual([
      ['Peter Vance', 'Teacher of Dunmore.'],
      ['habit loop', 'A cue, a routine and a reward.'],
      ['Stoics', 'School that taught the doctrine of willpower.'],
    ]);
    expect(result.dropped).toEqual([]);
    expect(ctx.requests).toHaveLength(2);
    expect(ctx.requests[1].system).toBe(NON_FICTION_LINES_SYSTEM);
    expect(ctx.requests[1].user).toContain('These lines broke a rule.');
    expect(ctx.requests[1].user).toContain(`- habit loop: "${long}" (is 24 words: cut it to at most 16 words)`);
    expect(ctx.requests[1].user).toContain('(names keystone habit, which the notes have not introduced yet)');
    expect(ctx.requests[1].user).not.toContain('Peter Vance |');
  });

  it('keeps the clauses that pass of a line still too long or still naming a later term, and records the whole line as dropped', async () => {
    const long = 'Teacher of Dunmore; rejected the doctrine of willpower: a man who taught at the college for many long years and then left it.';
    const leak = 'School that taught the doctrine of willpower; unlike any keystone habit.';
    const ctx = fakeStepContext({}, () => reply({ 'Peter Vance': long, Stoics: leak }));
    const result = await writeNonFictionLines(ctx, through, only('Peter Vance', 'Stoics'), later);
    expect(result.rewritten).toBe(2);
    expect(result.lines.map((line) => [line.name, line.text])).toEqual([
      ['Peter Vance', 'Teacher of Dunmore; rejected the doctrine of willpower.'],
      ['Stoics', 'School that taught the doctrine of willpower.'],
    ]);
    expect(result.dropped).toEqual([
      { entity: cast.id('Peter Vance'), name: 'Peter Vance', text: long, reason: 'too-long' },
      { entity: cast.id('Stoics'), name: 'Stoics', text: leak, reason: 'names-later-entity' },
    ]);
  });

  it('takes the note markers out of a line before it is checked or kept', async () => {
    expect(cleanNonFictionLine('new: defined: A cue; defined: "a routine".')).toBe('A cue; "a routine".');
    expect(cleanNonFictionLine('  Glossary: a cue.')).toBe('a cue.');
    expect(cleanNonFictionLine('A newly defined: term.')).toBe('A newly defined: term.');
    const ctx = fakeStepContext({}, () => reply({ Stoics: 'new: School that taught the doctrine of willpower.' }));
    const result = await writeNonFictionLines(ctx, through, only('Stoics'), later);
    expect(result.lines.map((line) => line.text)).toEqual(['School that taught the doctrine of willpower.']);
    expect(ctx.requests).toHaveLength(1);
  });

  it('asks for a bare quotation again, and keeps it without its marks when the rewrite is one too', async () => {
    expect(unquotedLine('"a cue, a routine".')).toBe('A cue, a routine');
    expect(unquotedLine('A cue and "a routine".')).toBeNull();
    const quote = 'defined: "a cue, a routine and a reward that follow one another"';
    const ctx = fakeStepContext({}, () => reply({ 'habit loop': quote }));
    const result = await writeNonFictionLines(ctx, through, only('habit loop'), later);
    expect(ctx.requests[1].user).toContain('(is only a quotation: say it as a plain sentence without quotation marks)');
    expect(result.lines).toEqual([
      { entity: cast.id('habit loop'), name: 'habit loop', text: 'A cue, a routine and a reward that follow one another' },
    ]);
    expect(result.dropped).toEqual([
      { entity: cast.id('habit loop'), name: 'habit loop', text: '"a cue, a routine and a reward that follow one another"', reason: 'malformed' },
    ]);
  });

  it("puts the book's definition in place of a line that still holds no word of it, and keeps a line that holds some", async () => {
    const off = 'What Dunmore first described in her essay.';
    const ctx = fakeStepContext({}, () => reply({ 'habit loop': off, willpower: 'A capacity the Stoics taught.' }));
    const result = await writeNonFictionLines(ctx, through, only('habit loop', 'willpower'), later);
    expect(result.rewritten).toBe(2);
    expect(ctx.requests[1].user).toContain('(does not give the definition in its "defined:" note: state that definition as one plain sentence)');
    expect(result.lines.map((line) => [line.name, line.text])).toEqual([
      ['habit loop', 'A cue, a routine and a reward that follow one another'],
      ['willpower', 'A capacity the Stoics taught.'],
    ]);
    expect(result.dropped).toEqual([{ entity: cast.id('habit loop'), name: 'habit loop', text: off, reason: 'not-the-definition' }]);
  });

  it('gives an entry left with no line its definition, or else its first note that passes, and leaves an entry that has a line alone', async () => {
    const leak = { 'Harrow College': 'Opposed to every keystone habit.', willpower: 'What a keystone habit is one case of.' };
    const ctx = fakeStepContext({}, () => reply(leak));
    const result = await writeNonFictionLines(ctx, through, only('habit loop', 'Harrow College', 'willpower', 'Stoics'), later);
    expect(result.lines.map((line) => [line.name, line.text])).toEqual([
      ['habit loop', 'A cue, a routine and a reward that follow one another'],
      ['Stoics', 'Taught the doctrine of willpower'],
      ['Harrow College', 'Where Dunmore studied'],
      ['willpower', 'The capacity to act against a present wish'],
    ]);
    expect(result.dropped.map((line) => [line.name, line.reason])).toEqual([
      ['Harrow College', 'names-later-entity'],
      ['willpower', 'names-later-entity'],
    ]);
    const kept = only('habit loop', 'Stoics').map((row) => ({ ...row, current: 'A line.' }));
    const quiet = fakeStepContext({}, () => reply({}));
    expect((await writeNonFictionLines(quiet, through, kept, later)).lines).toEqual([]);
    const early = [{ entity: 9, name: 'Old Hall', current: null, notes: ['new: where the keystone habit was named', 'new: defined: "a hall"'] }];
    expect(
      (
        await writeNonFictionLines(
          fakeStepContext({}, () => reply({})),
          through,
          early,
          later,
        )
      ).lines,
    ).toEqual([]);
  });

  it('asks for no definition of an entry whose quote only uses its name, and gives it an ordinary note when it has no line', async () => {
    const quote = 'All silencing of debate is an assumption of prudence';
    const { text, merge, review, id } = essayCast(
      {
        c1p1: [{ name: 'prudence', subkind: 'concept', what: 'what those who silence others claim', definition: quote }],
        c2p1: [{ name: 'prudence', subkind: 'concept' }],
      },
      undefined,
      [[`${quote}.`], ['Of prudence he spoke again.']],
    );
    const rows = nonFictionLinesRows(0, text, merge, review, new Map());
    const row = rows.find((item) => item.entity === id('prudence'))!;
    expect(row.definitions).toEqual([]);
    const blank = fakeStepContext({}, () => reply({}));
    const written = await writeNonFictionLines(blank, through, [row], nonFictionLaterNames(0, text, merge));
    expect(written.lines.map((line) => line.text)).toEqual(['What those who silence others claim']);
  });

  it('asks again for a line about the passage, and never falls back on a note of that sort', async () => {
    const note = 'A school the passage names.';
    const stoics = { ...rows.find((row) => row.name === 'Stoics')!, notes: ['new: school named in the passage', 'new: teachers of willpower'] };
    const ctx = fakeStepContext({}, () => reply({ Stoics: note }));
    const result = await writeNonFictionLines(ctx, through, [stoics], later);
    expect(ctx.requests[1].user).toContain('(says "the passage names", which is about the notes and not the entry: say what the entry is)');
    expect(result).toMatchObject({ lines: [{ text: 'Teachers of willpower' }], dropped: [{ text: note, reason: 'malformed' }], rewritten: 1 });
    const silent = await writeNonFictionLines(
      fakeStepContext({}, () => '{"lines": []}'),
      through,
      [stoics],
      later,
    );
    expect(silent.lines.map((line) => line.text)).toEqual(['Teachers of willpower']);
    const again = fakeStepContext({}, () => reply({ Stoics: note }));
    expect((await writeNonFictionLines(again, through, [{ ...stoics, current: 'An ancient school.' }], later)).lines).toEqual([]);
    const other = fakeStepContext({}, () => reply({ Stoics: note }));
    expect((await writeNonFictionLines(other, through, [stoics], later, 'de')).lines.map((line) => line.text)).toEqual([note]);
  });

  it('keeps what a line says before its note on the passage, without asking again', async () => {
    const stoics = rows.find((row) => row.name === 'Stoics')!;
    const ctx = fakeStepContext({}, () => reply({ Stoics: 'Teachers of willpower; subject of the passage.' }));
    const result = await writeNonFictionLines(ctx, through, [stoics], later);
    expect(ctx.requests).toHaveLength(1);
    expect(result).toMatchObject({ lines: [{ text: 'Teachers of willpower.' }], dropped: [], rewritten: 0 });
  });

  it('keeps a vague line only where the entry has no line yet, and only checks for one in a language with such words', async () => {
    const vague = 'A school already touched upon.';
    const stoics = rows.find((row) => row.name === 'Stoics')!;
    const first = fakeStepContext({}, () => reply({ Stoics: vague }));
    expect(await writeNonFictionLines(first, through, [stoics], later)).toMatchObject({ lines: [{ text: vague }], dropped: [], rewritten: 1 });
    const again = fakeStepContext({}, () => reply({ Stoics: vague }));
    expect(await writeNonFictionLines(again, through, [{ ...stoics, current: 'An ancient school.' }], later)).toMatchObject({
      lines: [],
      dropped: [{ name: 'Stoics', text: vague, reason: 'vague' }],
    });
    const other = fakeStepContext({}, () => reply({ Stoics: vague }));
    expect(await writeNonFictionLines(other, through, [stoics], later, 'de')).toMatchObject({ lines: [{ text: vague }], rewritten: 0 });
    expect(other.requests).toHaveLength(1);
  });

  it('leaves a line the model keeps unchecked, unless the unit just read defines its entry', async () => {
    const tract = 'An essay written under encouragement.';
    const [loop] = only('habit loop');
    const settled = fakeStepContext({}, () => reply({ 'habit loop': tract }));
    expect(await writeNonFictionLines(settled, through, [{ ...loop, current: tract, newlyDefined: false }], later)).toMatchObject({
      lines: [],
      dropped: [],
      rewritten: 0,
    });
    const defined = fakeStepContext({}, () => reply({ 'habit loop': tract }));
    const result = await writeNonFictionLines(defined, through, [{ ...loop, current: tract }], later);
    expect(loop.newlyDefined).toBe(true);
    expect(result.lines.map((line) => line.text)).toEqual(['A cue, a routine and a reward that follow one another']);
    expect(result.dropped).toEqual([{ entity: loop.entity, name: 'habit loop', text: tract, reason: 'not-the-definition' }]);
  });

  it('keeps the earlier line when the rewrite cannot be read', async () => {
    const answers = [reply({ Stoics: 'What a keystone habit is one case of.' }), 'not json'];
    const ctx = fakeStepContext({}, (_request, index) => answers[index]);
    const stoics = only('Stoics').map((row) => ({ ...row, current: 'An ancient school.' }));
    const result = await writeNonFictionLines(ctx, through, stoics, later);
    expect(result.lines).toEqual([]);
    expect(result.dropped.map((line) => [line.name, line.reason])).toEqual([['Stoics', 'names-later-entity']]);
  });
});

describe('trimNonFictionLine and salvageNonFictionLine', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);
  const row = { entity: 1, name: 'Stoics', current: null, notes: [] };

  it('cuts at a semicolon, a colon or a dash and never at a comma, keeping the marks between the clauses it keeps', () => {
    const tail = 'and then a great many more words that go on and on, far past any limit a line may have, to the end';
    expect(trimNonFictionLine(`A school: taught willpower \u2014 ${tail}.`, later)).toBe('A school: taught willpower.');
    expect(trimNonFictionLine(`A school; ${tail}; taught willpower.`, later)).toBe('A school.');
    expect(trimNonFictionLine(`A school, ${tail}.`, later)).toBeNull();
    expect(trimNonFictionLine('unlike any keystone habit; a school; before the keystone habit', later)).toBe('A school');
  });

  it('keeps no few words that only led into a clause it cut, and keeps a whole clause before a colon', () => {
    const tail = 'and then a great many more words that go on and on, far past any limit a line may have, to the end';
    expect(trimNonFictionLine(`Defined as: ${tail}.`, later)).toBeNull();
    expect(trimNonFictionLine(`A school; it means: ${tail}.`, later)).toBe('A school.');
    expect(trimNonFictionLine(`Defined as: the keystone habit; a school.`, later)).toBe('A school.');
    expect(trimNonFictionLine(`A school of ancient thought: ${tail}.`, later)).toBe('A school of ancient thought.');
  });

  describe('of a line that updates another', () => {
    const update = (line: string, current: string) => trimUpdatedNonFictionLine(line, current, later);
    const first = 'A red dye drawn from the madder root';
    const vats = 'steeped for days in the great copper vats of the yard';
    const price = 'taxed by weight from the time of the second charter';

    it('keeps what the entry is and the newest clause, not the opening ones the entry already had', () => {
      const line = `${first}; ${vats}; ${price}.`;
      expect(trimNonFictionLine(line, later)).toBe(`${first}; ${vats}.`);
      expect(update(line, `${first}; ${vats}.`)).toBe(`${first}; ${price}.`);
    });

    it('fills the room left with older clauses, in the order of the line', () => {
      expect(update(`${first}; sold by weight; ${vats}; fixed with alum and tartar.`, `${first}; sold by weight; ${vats}.`)).toBe(
        `${first}; sold by weight; fixed with alum and tartar.`,
      );
    });

    it('takes the clause that is new for the newest, not one that only repeats the current line', () => {
      expect(update(`${first}; ${price}; steeped in copper vats for many days in the yard.`, `${first}; ${vats}.`)).toBe(`${first}; ${price}.`);
    });

    it('lets the current line stand when nothing new fits', () => {
      const long = 'bought by the drapers of the northern towns in such amounts that the growers left off sowing any other crop';
      expect(update(`${first}; ${vats}; ${long}.`, `${first}; ${vats}.`)).toBeNull();
      expect(update(`A dye of red; ${long}.`, `${first}; ${vats}.`)).toBeNull();
      expect(update(`${first}, mordanted; ${long}.`, `${first}.`)).toBe(`${first}, mordanted.`);
      const row = { entity: 1, name: 'madder', current: `${first}; ${vats}.`, notes: [], definitions: [] };
      expect(salvageNonFictionLine(`${first}; ${vats}; ${long}.`, 'too-long', row, later)).toBeNull();
    });

    it('never cuts at a comma, nor keeps a lead-in, or what follows a colon, without the other', () => {
      const long = 'bought by the drapers of the northern towns in such amounts that the growers left off sowing any other crop';
      expect(update(`${first}, ${long}.`, 'A dye.')).toBeNull();
      expect(update(`${first}; the trade did two things: ${long}.`, `${first}.`)).toBeNull();
      expect(update(`Used thus: every year ${long}; ${price}.`, 'A dye.')).toBeNull();
      expect(update(`${first}: ${long}; fixed with alum.`, `${first}.`)).toBe(`${first}; fixed with alum.`);
      expect(update(`${first}; ${vats}; its rule: taxed by weight.`, `${first}; ${vats}.`)).toBe(`${first}; its rule: taxed by weight.`);
    });

    it('leaves out a clause that names something met later, and gives up a line whose first clause does', () => {
      const line = `${first}; ${vats}; fixed with alum and tartar; dear to a keystone habit.`;
      expect(update(line, `${first}; ${vats}.`)).toBe(`${first}; fixed with alum and tartar.`);
      expect(update(`A keystone habit; ${vats}; fixed with alum.`, `${first}.`)).toBeNull();
    });

    it('is checked again like any line, the definition included', () => {
      const definitions = ['colour that will not leave the cloth in washing'];
      const row = { entity: 1, name: 'madder', current: `${first}; ${vats}.`, notes: [], definitions };
      const line = `${first}; ${vats}; ${price}.`;
      expect(salvageNonFictionLine(line, 'too-long', row, later)).toBeNull();
      expect(salvageNonFictionLine(line, 'too-long', { ...row, definitions: [] }, later)).toBe(`${first}; ${price}.`);
      const vague = `${first}; ${vats}; taxed already by weight.`;
      expect(salvageNonFictionLine(vague, 'too-long', { ...row, definitions: [] }, later, { vague: vagueLineWords('en') })).toBeNull();
    });
  });

  it('shows nothing of a line that only repeats the name or breaks off, unless the book defines the entry', () => {
    expect(salvageNonFictionLine('Stoics.', 'malformed', row, later)).toBeNull();
    expect(salvageNonFictionLine('Stoics.', 'malformed', { ...row, definitions: ['a school of ancient thought'] }, later)).toBe(
      'A school of ancient thought',
    );
    expect(
      salvageNonFictionLine('Stoics.', 'malformed', { ...row, current: 'A school.', definitions: ['a school of ancient thought'] }, later),
    ).toBeNull();
    expect(salvageNonFictionLine('Stoics.', 'malformed', { ...row, definitions: ['what a keystone habit opposes'] }, later)).toBeNull();
  });
});

describe('nonFictionLinesAiStep', () => {
  const step = nonFictionLinesAiStep();
  const cast = essayCast();
  const results = (lines: Record<string, NonFictionLinesResult> = {}) => ({
    text: { book: cast.text },
    merge: { book: cast.merge },
    review: { cast: cast.review },
    lines,
  });

  it('is the lines step of the story pipeline in id, slot, order and what it reads', () => {
    expect(step).toMatchObject({ id: 'lines', version: 5, slot: 'fast', dependsOn: ['text', 'merge', 'review'], sequential: true });
    expect(step.optional).toBeUndefined();
    expect(step.units(fakeStepContext(results()))).toEqual([{ id: 'c1' }, { id: 'c2' }]);
  });

  it('chains the units: a line written for chapter one is the current line in chapter two, and changes its fingerprint', async () => {
    const first = fakeStepContext(results(), () => reply({ 'habit loop': 'A cue, a routine and a reward.' }));
    const one = (await step.run(first, { id: 'c1' })) as NonFictionLinesResult;
    expect(one.through).toEqual({ chapter: 1, part: null });
    const second = fakeStepContext(results({ c1: one }), () =>
      reply({ 'habit loop': 'A cue, a routine and a reward.', Leeds: 'Town where the Reform Society was founded.' }),
    );
    const two = (await step.run(second, { id: 'c2' })) as NonFictionLinesResult;
    expect(second.requests[0].user).toContain('- habit loop | term | current: A cue, a routine and a reward. | notes: ');
    expect(two.lines.find((line) => line.name === 'Leeds')!.text).toBe('Town where the Reform Society was founded.');
    expect(two.lines.find((line) => line.name === 'habit loop')).toBeUndefined();
    expect(two.lines.find((line) => line.name === 'keystone habit')!.text).toBe('Habits that change other habits');
    expect(step.fingerprint(second, { id: 'c2' })).not.toBe(step.fingerprint(fakeStepContext(results()), { id: 'c2' }));
    expect(step.fingerprint(second, { id: 'c2' })).toBe(step.fingerprint(fakeStepContext(results({ c1: one })), { id: 'c2' }));
  });
});

describe('withMissingForms', () => {
  const cast = essayCast();
  const later = nonFictionLaterNames(0, cast.text, cast.merge);
  const missing = (text: string, language: string | null = 'en') => isPlaceholder(text, withMissingForms(later, language).lexicon);

  it('reads a whole text that says only that nothing was given as no text', () => {
    for (const text of [
      'None given.',
      'Not given',
      'No description',
      'Nothing stated.',
      '(none provided)',
      'No definition given in the chapter.',
      'Not yet described.',
      'none',
      'Unknown.',
    ])
      expect(missing(text), text).toBe(true);
    expect(missing('None given.', null)).toBe(true);
  });

  it('never refuses a sentence that only starts so', () => {
    for (const text of [
      'None of the towns kept its walls.',
      'No description survives of the bridge.',
      'Nothing stated in the charter bound the guild.',
      'Not given to haste, he wrote slowly.',
      'No information reached the garrison.',
      'None given. A tax on salt.',
      'Notes on weaving.',
    ])
      expect(missing(text), text).toBe(false);
  });

  it('changes nothing for a language without cue words, nor the names it was given', () => {
    expect(withMissingForms(later, 'de')).toBe(later);
    expect(isPlaceholder('None given.', later.lexicon)).toBe(false);
  });
});
