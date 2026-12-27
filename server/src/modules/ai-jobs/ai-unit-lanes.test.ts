import { AiUnitLanes } from './ai-unit-lanes';

/** Asks for `count` lanes and lists the ones granted so far, each with what frees it. */
function ask(lanes: AiUnitLanes, step: string, count: number): (() => void)[] {
  const granted: (() => void)[] = [];
  for (let at = 0; at < count; at++) void lanes.acquire(step).then((release) => granted.push(release));
  return granted;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('AiUnitLanes', () => {
  it('gives a step running alone every lane, and no more', async () => {
    const lanes = new AiUnitLanes(12, 2);
    lanes.enter('names', 1, false);
    const granted = ask(lanes, 'names', 15);
    await settle();
    expect(granted).toHaveLength(12);
    granted[0]!();
    await settle();
    expect(granted).toHaveLength(13);
  });

  it('holds a fan-out to its share while a chain runs, and widens it when the chain ends', async () => {
    const lanes = new AiUnitLanes(12, 2);
    lanes.enter('ties', 4, false);
    lanes.enter('lines', 5, true);
    const ties = ask(lanes, 'ties', 6);
    await settle();
    expect(ties).toHaveLength(2);
    lanes.leave('lines');
    await settle();
    expect(ties).toHaveLength(6);
  });

  it('never gives a chain two lanes', async () => {
    const lanes = new AiUnitLanes(12, 2);
    lanes.enter('lines', 5, true);
    const lines = ask(lanes, 'lines', 2);
    await settle();
    expect(lines).toHaveLength(1);
    lines[0]!();
    await settle();
    expect(lines).toHaveLength(2);
  });

  it('serves a waiting chain before a fan-out that already holds lanes', async () => {
    const lanes = new AiUnitLanes(3, 3);
    lanes.enter('ties', 4, false);
    const ties = ask(lanes, 'ties', 5);
    await settle();
    expect(ties).toHaveLength(3);
    lanes.enter('lines', 5, true);
    const lines = ask(lanes, 'lines', 1);
    ties[0]!();
    await settle();
    expect(lines).toHaveLength(1);
    expect(ties).toHaveLength(3);
  });

  it('shares lanes between two fan-outs, the one holding fewer first and then the earlier declared', async () => {
    const lanes = new AiUnitLanes(4, 2);
    lanes.enter('later', 2, false);
    lanes.enter('earlier', 1, false);
    const later = ask(lanes, 'later', 4);
    await settle();
    expect(later).toHaveLength(4);
    const earlier = ask(lanes, 'earlier', 4);
    const more = ask(lanes, 'later', 2);
    for (const release of later) release();
    await settle();
    expect(earlier).toHaveLength(2);
    expect(more).toHaveLength(2);
  });

  it('wakes its waiters without a lane once stopped, and gives none after', async () => {
    const lanes = new AiUnitLanes(1, 1);
    lanes.enter('names', 1, false);
    const granted = ask(lanes, 'names', 3);
    await settle();
    expect(granted).toHaveLength(1);
    lanes.stop();
    await settle();
    expect(granted).toHaveLength(3);
    granted[1]!();
    granted[0]!();
    const late = ask(lanes, 'names', 1);
    await settle();
    expect(late).toHaveLength(1);
  });
});
