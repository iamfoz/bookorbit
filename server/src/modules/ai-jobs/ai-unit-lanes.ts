interface StepLanes {
  index: number;
  chain: boolean;
  held: number;
}

interface Waiter {
  lanes: StepLanes;
  grant: (release: () => void) => void;
}

const NO_LANE = () => undefined;

/**
 * The unit lanes of one job, shared by every step running at the time. A free lane goes to the
 * waiting step that holds the fewest, then to the earliest declared, so a chain between two of its
 * units is served before a fan-out takes one more. While a chain runs, a fan-out holds at most
 * `besideChain` lanes: the connection serves requests first come first served, and a chain's next
 * request would otherwise wait behind every request the fan-out has queued.
 */
export class AiUnitLanes {
  private readonly steps = new Map<string, StepLanes>();
  private readonly waiting: Waiter[] = [];
  private held = 0;
  private stopped = false;

  constructor(
    private readonly limit: number,
    private readonly besideChain: number,
  ) {}

  enter(step: string, index: number, chain: boolean): void {
    this.steps.set(step, { index, chain, held: 0 });
  }

  leave(step: string): void {
    this.steps.delete(step);
    this.pump();
  }

  /** Waits for a lane and returns what frees it. Once stopped it returns at once without one: the caller checks before it starts work. */
  acquire(step: string): Promise<() => void> {
    const lanes = this.steps.get(step);
    if (this.stopped || !lanes) return Promise.resolve(NO_LANE);
    return new Promise((grant) => {
      this.waiting.push({ lanes, grant });
      this.pump();
    });
  }

  /** Wakes every waiter without a lane. Lanes already held are freed by their holders. */
  stop(): void {
    this.stopped = true;
    for (const waiter of this.waiting.splice(0)) waiter.grant(NO_LANE);
  }

  private pump(): void {
    for (;;) {
      const next = this.next();
      if (!next) return;
      this.waiting.splice(this.waiting.indexOf(next), 1);
      const lanes = next.lanes;
      lanes.held++;
      this.held++;
      let freed = false;
      next.grant(() => {
        if (freed) return;
        freed = true;
        lanes.held--;
        this.held--;
        this.pump();
      });
    }
  }

  private next(): Waiter | null {
    if (this.held >= this.limit) return null;
    let chains = false;
    for (const lanes of this.steps.values()) chains ||= lanes.chain;
    let best: Waiter | null = null;
    for (const waiter of this.waiting) {
      const { held, index, chain } = waiter.lanes;
      if (held >= (chain ? 1 : chains ? this.besideChain : this.limit)) continue;
      if (!best || held < best.lanes.held || (held === best.lanes.held && index < best.lanes.index)) best = waiter;
    }
    return best;
  }
}
