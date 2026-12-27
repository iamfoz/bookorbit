import type { AiStep } from './ai-feature';

/** `dependency` starts a step once the steps it waits for have finished; `serial` runs the steps one after another as declared. */
export type AiStepOrder = 'dependency' | 'serial';

/**
 * The steps each step waits for before it starts. By dependency these are the steps it depends on;
 * a later step that names none waits for every step before it, so a pipeline without dependencies
 * runs in its declared order. What a step waits for never enters its fingerprints.
 */
export function stepGates(steps: readonly Pick<AiStep, 'id' | 'dependsOn'>[], order: AiStepOrder): Map<string, string[]> {
  const gates = new Map<string, string[]>();
  for (const [index, step] of steps.entries()) {
    const earlier = steps.slice(0, index).map((other) => other.id);
    if (order === 'serial') gates.set(step.id, earlier.slice(-1));
    else gates.set(step.id, step.dependsOn.length > 0 ? [...step.dependsOn] : earlier);
  }
  return gates;
}

/** A step and every step it waits for, directly or through another. */
export function stepPath(gates: ReadonlyMap<string, readonly string[]>, step: string): string[] {
  const path = new Set<string>([step]);
  for (const id of path) for (const before of gates.get(id) ?? []) path.add(before);
  return [...path];
}
