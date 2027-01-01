import { Logger } from '@nestjs/common';
import { STORY_GUIDE_NONFICTION_PIPELINE_PREFIX, type AiSlot } from '@bookorbit/types';

import { AiJobFailure, type AiAssembleContext } from '../../../ai-jobs/ai-feature';
import { STORY_TEXT_EXTRACTION_VERSION } from '../../text/extraction-version';
import { mergeResult, namesResults, reviewResult, textResult } from '../step-context';
import type { StoryLinesResult, StoryProfilesResult } from '../story-guide.types';
import type { StoryGuidePipeline } from '../story-guide-pipeline';
import type { StoryGuideSubject } from '../story-guide-subject';
import type { StoryTextSource } from '../text-step';
import { assembleNonFictionGuide } from './nonfiction-assemble';
import { nonFictionLinesAiStep, type NonFictionLinesResult } from './nonfiction-lines-step';
import { nonFictionLinksAiStep } from './nonfiction-links-step';
import { nonFictionMergeAiStep } from './nonfiction-merge-step';
import { nonFictionNamesAiStep } from './nonfiction-names-step';
import { linesForProfiles, nonFictionProfilesAiStep, profilesWithLinks } from './nonfiction-profiles-step';
import { nonFictionReviewAiStep } from './nonfiction-review-step';
import { nonFictionSummariesAiStep } from './nonfiction-summaries-step';
import { nonFictionTextAiStep } from './nonfiction-text-step';
import type { NonFictionSummaryResult, NonFictionTiesResult } from './nonfiction.types';

export const NON_FICTION_ASSEMBLE_VERSION = 7;

/**
 * The non-fiction pipeline name: the prefix, then the extraction version, every step's two letters
 * and version and the assembly's, with no dot between them, so no part of it reads as a story step.
 */
export function nonFictionPipelineName(steps: readonly { id: string; version: number }[], assembleVersion: number): string {
  const parts = [`x${STORY_TEXT_EXTRACTION_VERSION}`, ...steps.map((step) => `${step.id.slice(0, 2)}${step.version}`), `as${assembleVersion}`];
  return STORY_GUIDE_NONFICTION_PIPELINE_PREFIX + parts.join('');
}

/** The non-fiction guide's steps, with the story guide's ids and order, and its payload assembly. Only `profiles` is on another slot. */
export function createNonFictionGuidePipeline(source: StoryTextSource): StoryGuidePipeline {
  const logger = new Logger('StoryGuidePipeline');
  const steps = [
    nonFictionTextAiStep(source),
    nonFictionNamesAiStep(),
    nonFictionMergeAiStep(),
    nonFictionReviewAiStep(),
    nonFictionLinksAiStep(),
    nonFictionLinesAiStep(),
    nonFictionProfilesAiStep(),
    nonFictionSummariesAiStep(),
  ];
  const pipeline = nonFictionPipelineName(steps, NON_FICTION_ASSEMBLE_VERSION);

  async function assemble(ctx: AiAssembleContext<StoryGuideSubject>): Promise<unknown> {
    let read: Awaited<ReturnType<StoryTextSource['read']>>;
    try {
      read = await source.read(ctx.subject.file);
    } catch (error) {
      throw new AiJobFailure('unreadable', error instanceof Error ? error.message : String(error));
    }
    if (read.key !== ctx.subject.key) throw new AiJobFailure('source-changed', "the file's text changed since its key was read");
    const models: Partial<Record<AiSlot, string>> = {};
    for (const [slot, choice] of Object.entries(ctx.job.models) as [AiSlot, { model: string } | undefined][]) {
      if (choice) models[slot] = choice.model;
    }
    const language = ctx.subject.text.language ?? 'en';
    const text = textResult(ctx);
    const merge = mergeResult(ctx);
    const review = reviewResult(ctx);
    const ties = [...(ctx.results('ties').values() as Iterable<NonFictionTiesResult>)];
    const written = [...(ctx.results('profiles').values() as Iterable<StoryProfilesResult>)];
    const lines = linesForProfiles([...(ctx.results('lines').values() as Iterable<NonFictionLinesResult>)], written, text, merge, review, language);
    const { payload, dropped } = assembleNonFictionGuide({
      textKey: ctx.subject.key,
      title: ctx.subject.title,
      pipeline,
      builtAt: new Date().toISOString(),
      language,
      models,
      coverage: ctx.coverage,
      sections: ctx.subject.text.sections,
      text,
      raw: new Map(read.book.sections.map((section) => [section.index, section.text])),
      names: namesResults(ctx),
      merge,
      review,
      ties,
      lines: lines as Iterable<StoryLinesResult>,
      profiles: profilesWithLinks(written, ties, text, merge, review, language),
      summaries: ctx.results('summaries').values() as Iterable<NonFictionSummaryResult>,
    });
    const lost = Object.values(dropped).reduce((sum, count) => sum + count, 0);
    logger.log(
      `[story_guide.assemble] [end] jobId=${ctx.job.id} variant=nonfiction entities=${payload.entities.length} ties=${payload.ties.length} links=${payload.links?.length ?? 0} summaries=${payload.summaries?.length ?? 0} unanchored=${lost} - payload assembled`,
    );
    return payload;
  }

  return {
    steps,
    assembleVersion: NON_FICTION_ASSEMBLE_VERSION,
    assemble,
    render: (payload, format) => (format === 1 ? payload : null),
  };
}
