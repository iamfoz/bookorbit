import { createHash } from 'crypto';

/** JSON with object keys sorted at every level, so equal values always hash alike. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(item).sort()) sorted[key] = (item as Record<string, unknown>)[key];
    return sorted;
  });
}

/** SHA-256, in hex, of the parts in order. */
export function hashOf(...parts: unknown[]): string {
  return createHash('sha256').update(stableStringify(parts)).digest('hex');
}

export interface UnitFingerprintParts {
  feature: string;
  step: string;
  version: number;
  model: string | null;
  generation: number;
  /** `upstreamDigest` of the steps this one depends on. */
  upstream: string;
  /** The step's own fingerprint of the unit: its prompt and input. */
  own: string;
  /** The effort level the slot set, which wins over the step's own; absent when it left effort to the step. */
  effort?: string | null;
  /** Which provider serves the model, where the engine was told; two providers can share a model name. */
  provider?: string | null;
}

/**
 * A unit with neither an effort level nor a provider hashes as it did before the two were added, so
 * the units saved until then are still found.
 */
export function unitFingerprint(parts: UnitFingerprintParts): string {
  const base = ['unit', parts.feature, parts.step, parts.version, parts.model, parts.generation, parts.upstream, parts.own];
  const effort = parts.effort ?? null;
  const provider = parts.provider ?? null;
  return effort === null && provider === null ? hashOf(...base) : hashOf(...base, { effort, provider });
}

export interface StepResults {
  results: ReadonlyMap<string, unknown>;
  skipped: ReadonlyMap<string, string>;
}

/**
 * Everything a dependent step can read from the steps it depends on: each unit's result, and which
 * units were left out. A dependent reruns when any of it changes, and only then.
 */
export function upstreamDigest(steps: readonly { id: string; data: StepResults }[]): string {
  return hashOf(
    'upstream',
    steps.map(({ id, data }) => [
      id,
      [...data.results.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      [...data.skipped.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ]),
  );
}
