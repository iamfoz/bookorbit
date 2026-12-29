import type { AiJobSkipReason, StoryGuidePayloadV1 } from '@bookorbit/types';

import { AiUnitSkipped, type AiAssembleContext, type AiJobInfo, type AiRunContext, type AiStep, type AiStepRequest } from '../../ai-jobs/ai-feature';
import type { BookFileTextRow } from '../../../db/schema';
import { createNonFictionGuidePipeline } from '../pipeline/nonfiction/create-nonfiction-pipeline';
import type { StoryGuidePipeline } from '../pipeline/story-guide-pipeline';
import type { StoryGuideSubject } from '../pipeline/story-guide-subject';
import type { StoryTextSource } from '../pipeline/text-step';
import type { BookText } from '../text/book-text.types';
import type { StorySection } from '../text/story-sections';

/**
 * A model made of hand-written answers, and a runner that takes the non-fiction pipeline through
 * its steps with it. No request leaves the process. Nothing here says how a real model answers:
 * it shows what the code does with an answer, a bad one included.
 */

export type FakeModelStep = 'names' | 'review' | 'ties' | 'lines' | 'profiles' | 'summaries';

/** What an answer written as a function is given: the request, and every result made so far, by step and unit. */
export interface FakeAnswerInput {
  request: AiStepRequest;
  results: Record<string, Map<string, unknown>>;
}

/**
 * Answers by step, then by unit id. One answer serves every request of its unit; a list serves the
 * unit's requests in turn (a retry, a rewrite, the next batch). An object is sent as JSON, a string
 * as it is, and a function is called with a `FakeAnswerInput` for an answer that needs ids only an
 * earlier step knows. A request with no answer left gets the safe one: empty lists and empty texts.
 */
export type FakeAnswers = Partial<Record<FakeModelStep, Record<string, unknown>>>;

export interface FakeModelRequest {
  step: string;
  unit: string;
  request: AiStepRequest;
}

export interface NonFictionRunInput {
  book: BookText;
  sections: StorySection[];
  key: string;
  title: string;
  authors: string[];
  language?: string;
  answers: FakeAnswers;
  /** Build from the first story sections only. */
  chapters?: number;
  /** The pipeline to run instead of the non-fiction one alone, such as both variants behind the story steps. */
  pipeline?: (source: StoryTextSource) => StoryGuidePipeline;
}

export interface NonFictionRun {
  /** Each step's results by unit id, in the order they were made. */
  results: Record<string, Map<string, unknown>>;
  requests: FakeModelRequest[];
  /** Units a step left out, as `step/unit`, with why. */
  skipped: Record<string, AiJobSkipReason>;
  payload: StoryGuidePayloadV1;
}

type Schema = { type?: unknown; properties?: Record<string, Schema>; required?: unknown; anyOf?: Schema[]; enum?: unknown[] };

/** The emptiest value a JSON schema takes: no list items, empty strings, null where it may be. */
export function safeAnswer(schema: unknown): unknown {
  const read = (schema ?? {}) as Schema;
  const types = Array.isArray(read.type) ? (read.type as unknown[]) : [read.type];
  if (types.includes('null')) return null;
  if (types.includes('array')) return [];
  if (types.includes('string')) return Array.isArray(read.enum) ? read.enum[0] : '';
  if (types.includes('integer') || types.includes('number')) return 0;
  if (types.includes('boolean')) return false;
  if (types.includes('object')) {
    const required = Array.isArray(read.required) ? (read.required as string[]) : Object.keys(read.properties ?? {});
    return Object.fromEntries(required.map((name) => [name, safeAnswer(read.properties?.[name])]));
  }
  return read.anyOf ? safeAnswer(read.anyOf[0]) : {};
}

function replyText(answer: unknown): string {
  return typeof answer === 'string' ? answer : JSON.stringify(answer);
}

function subjectOf(input: NonFictionRunInput, sections: readonly StorySection[]): StoryGuideSubject {
  const text = {
    fileId: 1,
    outcome: 'ready',
    textKey: input.key,
    language: input.language ?? 'en',
    words: sections.reduce((sum, section) => sum + section.words, 0),
    sections: sections.map((section) => ({ ...section })),
  } as BookFileTextRow;
  return {
    key: input.key,
    bookId: 1,
    file: { id: 1, bookId: 1, absolutePath: 'fixture', sizeBytes: null, mtime: null, format: 'epub' },
    text,
    title: input.title,
    authors: input.authors,
    variant: 'nonfiction',
  };
}

/**
 * Runs the pipeline's steps in order, then its assembly. A step sees only the results of the steps
 * it depends on, and its own earlier units when it is sequential, as the engine gives them; reading
 * anything else throws, so a step that leans on a step outside its `dependsOn` fails here.
 */
export async function runNonFictionPipeline(input: NonFictionRunInput): Promise<NonFictionRun> {
  const sections = input.chapters === undefined ? input.sections : input.sections.slice(0, input.chapters);
  const source: StoryTextSource = { read: () => Promise.resolve({ book: input.book, sections: [...sections], key: input.key }) };
  const pipeline = (input.pipeline ?? createNonFictionGuidePipeline)(source);
  const subject = subjectOf(input, sections);
  const job: AiJobInfo = {
    id: 'job',
    feature: 'story-guides',
    kind: 'build',
    subjectKey: input.key,
    subjectRef: { bookId: 1, fileId: 1, variant: 'nonfiction' },
    generation: 1,
    models: { fast: { connectionId: 1, model: 'fake-fast' }, careful: { connectionId: 1, model: 'fake-careful' } },
  };
  const results: Record<string, Map<string, unknown>> = {};
  const skips: Record<string, Map<string, AiJobSkipReason>> = {};
  const skipped: Record<string, AiJobSkipReason> = {};
  const requests: FakeModelRequest[] = [];
  const signal = new AbortController().signal;

  const contextFor = (step: AiStep<StoryGuideSubject> | null): AiRunContext<StoryGuideSubject> => {
    const allowed = (id: string) => {
      if (step && id !== step.id && !step.dependsOn.includes(id))
        throw new Error(`The ${step.id} step read the ${id} step, which it does not depend on`);
    };
    return {
      job,
      subject,
      signal,
      results(id) {
        allowed(id);
        if (step && id === step.id && !step.sequential) return new Map();
        return new Map(results[id] ?? []);
      },
      skipped(id) {
        allowed(id);
        return new Map(skips[id] ?? []);
      },
    };
  };

  for (const step of pipeline.steps) {
    results[step.id] = new Map();
    skips[step.id] = new Map();
    const scripted = (input.answers as Record<string, Record<string, unknown> | undefined>)[step.id] ?? {};
    for (const unit of step.units(contextFor(step))) {
      let asked = 0;
      const complete = (request: AiStepRequest) => {
        requests.push({ step: step.id, unit: unit.id, request });
        const answer = scripted[unit.id];
        const turn = asked++;
        const listed = Array.isArray(answer) ? (turn < answer.length ? (answer[turn] as unknown) : undefined) : answer;
        const chosen = typeof listed === 'function' ? (listed as (input: FakeAnswerInput) => unknown)({ request, results }) : listed;
        const text = replyText(chosen === undefined ? safeAnswer(request.schema) : chosen);
        return Promise.resolve({ text, usage: { input: 0, output: 0 }, finish: 'stop' as const, model: `fake-${step.slot ?? 'none'}` });
      };
      try {
        const result = await step.run({ ...contextFor(step), step: step.id, model: step.slot ? `fake-${step.slot}` : null, complete }, unit);
        results[step.id].set(unit.id, result);
      } catch (error) {
        if (!(error instanceof AiUnitSkipped)) throw error;
        skips[step.id].set(unit.id, error.reason);
        skipped[`${step.id}/${unit.id}`] = error.reason;
      }
    }
  }
  const assembleContext: AiAssembleContext<StoryGuideSubject> = { ...contextFor(null), coverage: 1, format: 1 };
  const payload = (await pipeline.assemble(assembleContext)) as StoryGuidePayloadV1;
  return { results, requests, skipped, payload };
}
