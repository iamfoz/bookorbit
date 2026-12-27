import { stepGates, stepPath } from './ai-step-plan';

const step = (id: string, ...dependsOn: string[]) => ({ id, dependsOn });

const GUIDE = [
  step('text'),
  step('names', 'text'),
  step('merge', 'text', 'names'),
  step('review', 'text', 'merge'),
  step('ties', 'text', 'names', 'merge', 'review'),
  step('lines', 'text', 'merge', 'review'),
  step('profiles', 'text', 'merge', 'review'),
  step('summaries', 'text', 'merge'),
];

/** The steps that start together, round by round, when every started step finishes before the next round. */
function rounds(steps: readonly { id: string; dependsOn: string[] }[], order: 'dependency' | 'serial'): string[][] {
  const gates = stepGates(steps, order);
  const done = new Set<string>();
  const out: string[][] = [];
  while (done.size < steps.length) {
    const ready = steps.filter((each) => !done.has(each.id) && gates.get(each.id)!.every((id) => done.has(id))).map((each) => each.id);
    out.push(ready);
    for (const id of ready) done.add(id);
  }
  return out;
}

describe('stepGates', () => {
  it('lets a step start once the steps it depends on have finished', () => {
    expect(rounds(GUIDE, 'dependency')).toEqual([['text'], ['names'], ['merge'], ['review', 'summaries'], ['ties', 'lines', 'profiles']]);
    expect(stepGates(GUIDE, 'dependency').get('ties')).toEqual(['text', 'names', 'merge', 'review']);
  });

  it('runs a pipeline that declares no dependency in its declared order', () => {
    const plain = GUIDE.map((each) => step(each.id));
    expect(rounds(plain, 'dependency')).toEqual(plain.map((each) => [each.id]));
  });

  it('makes a later step that declares no dependency wait for every step before it', () => {
    const steps = [step('a'), step('b', 'a'), step('c', 'a'), step('d')];
    expect(stepGates(steps, 'dependency').get('d')).toEqual(['a', 'b', 'c']);
    expect(rounds(steps, 'dependency')).toEqual([['a'], ['b', 'c'], ['d']]);
  });

  it('chains every step to the one before it when the order is serial', () => {
    expect(rounds(GUIDE, 'serial')).toEqual(GUIDE.map((each) => [each.id]));
    expect(stepGates(GUIDE, 'serial').get('summaries')).toEqual(['profiles']);
    expect(stepGates(GUIDE, 'serial').get('text')).toEqual([]);
  });
});

describe('stepPath', () => {
  it('is the step and every step it waits for, directly or through another, and no step beside it', () => {
    expect(stepPath(stepGates(GUIDE, 'dependency'), 'profiles').sort()).toEqual(['merge', 'names', 'profiles', 'review', 'text']);
    expect(stepPath(stepGates(GUIDE, 'dependency'), 'summaries').sort()).toEqual(['merge', 'names', 'summaries', 'text']);
  });

  it('is every earlier step when the steps run one after another', () => {
    expect(stepPath(stepGates(GUIDE, 'serial'), 'lines')).toEqual(['lines', 'ties', 'review', 'merge', 'names', 'text']);
  });
});
