import type { AiStepContext, AiStepRequest } from '../../ai-jobs/ai-feature';

/**
 * A context whose requests say that their system text repeats, when the step sends `requests` of
 * them or more than one. The unit's first request sets the system text and the schema, which a
 * client may send as part of the system text; a follow-up under another of either (a rewrite, a
 * retry without the schema) is sent as it is, and so is everything when the step has a single
 * request, since a provider that charges for writing its cache would then be paid for nothing.
 */
export function sharingSystem<Context extends Pick<AiStepContext, 'complete' | 'step' | 'job'>>(ctx: Context, requests: number): Context {
  if (requests < 2) return ctx;
  const key = `${ctx.job.feature}.${ctx.step}`;
  let first: AiStepRequest | undefined;
  return {
    ...ctx,
    complete: (request: AiStepRequest) => {
      first ??= request;
      if (!first.system || request.system !== first.system || request.schema !== first.schema) return ctx.complete(request);
      return ctx.complete({ ...request, cache: { prefix: 'system', key } });
    },
  };
}
