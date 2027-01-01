import type { StoryGuideVariant } from '@bookorbit/types';

import { slotOf, type AiRunContext, type AiStep } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { StoryGuidePipeline } from './story-guide-pipeline';
import type { StoryGuideSubject } from './story-guide-subject';

export interface StoryGuideVariantPipeline extends StoryGuidePipeline {
  /** One variant's own steps and assembly, for its pipeline name and step versions. */
  of(variant: StoryGuideVariant): StoryGuidePipeline;
}

function isNonFiction(ctx: Pick<AiRunContext<StoryGuideSubject>, 'subject'>): boolean {
  return ctx.subject.variant === 'nonfiction';
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function stepDifference(fiction: AiStep<StoryGuideSubject>, nonFiction: AiStep<StoryGuideSubject>): string | null {
  if (fiction.id !== nonFiction.id) return 'id';
  // Each may use its own model, but a step that runs code only does so for both.
  if ((fiction.slot === null) !== (nonFiction.slot === null)) return 'slot';
  if (!sameList(fiction.dependsOn, nonFiction.dependsOn)) return 'dependsOn';
  if (!!fiction.sequential !== !!nonFiction.sequential) return 'sequential';
  if (!!fiction.optional !== !!nonFiction.optional) return 'optional';
  return null;
}

/**
 * One step under the fiction step's id, version and place in the plan. A fiction subject gets the
 * fiction step's units, fingerprint and result untouched; a non-fiction subject gets the other
 * step's, on that step's slot, under a fingerprint no fiction unit can have.
 */
export function variantStep(fiction: AiStep<StoryGuideSubject>, nonFiction: AiStep<StoryGuideSubject>): AiStep<StoryGuideSubject> {
  const differs = stepDifference(fiction, nonFiction);
  if (differs) throw new Error(`The non-fiction step ${nonFiction.id} differs from the story step ${fiction.id} in ${differs}`);
  const step: AiStep<StoryGuideSubject> = {
    id: fiction.id,
    version: fiction.version,
    slot: fiction.slot,
    dependsOn: fiction.dependsOn,
    units: (ctx) => (isNonFiction(ctx) ? nonFiction.units(ctx) : fiction.units(ctx)),
    fingerprint: (ctx, unit) =>
      isNonFiction(ctx) ? hashOf('nonfiction', nonFiction.version, nonFiction.fingerprint(ctx, unit)) : fiction.fingerprint(ctx, unit),
    run: (ctx, unit) => (isNonFiction(ctx) ? nonFiction.run(ctx, unit) : fiction.run(ctx, unit)),
  };
  if (fiction.slot !== nonFiction.slot) step.slotFor = (subject) => slotOf(subject.variant === 'nonfiction' ? nonFiction : fiction, subject);
  if (fiction.sequential !== undefined) step.sequential = fiction.sequential;
  if (fiction.optional !== undefined) step.optional = fiction.optional;
  return step;
}

/** Both pipelines behind the fiction pipeline's steps, each subject sent to its own by its variant. */
export function createVariantPipeline(fiction: StoryGuidePipeline, nonFiction: StoryGuidePipeline): StoryGuideVariantPipeline {
  if (fiction.steps.length !== nonFiction.steps.length) {
    throw new Error(`The non-fiction pipeline has ${nonFiction.steps.length} steps, the story pipeline ${fiction.steps.length}`);
  }
  return {
    steps: fiction.steps.map((step, index) => variantStep(step, nonFiction.steps[index]!)),
    assembleVersion: fiction.assembleVersion,
    assemble: (ctx) => (isNonFiction(ctx) ? nonFiction.assemble(ctx) : fiction.assemble(ctx)),
    render: (payload, format) =>
      (payload as { variant?: unknown } | null)?.variant === 'nonfiction' ? nonFiction.render(payload, format) : fiction.render(payload, format),
    of: (variant) => (variant === 'nonfiction' ? nonFiction : fiction),
  };
}

export function isVariantPipeline(pipeline: StoryGuidePipeline): pipeline is StoryGuideVariantPipeline {
  return typeof (pipeline as Partial<StoryGuideVariantPipeline>).of === 'function';
}
