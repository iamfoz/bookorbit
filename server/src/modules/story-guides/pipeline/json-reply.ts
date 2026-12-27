import { AiUnitSkipped, type AiStepContext, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { aiErrorCode } from '../../ai-jobs/ai-jobs.ports';

/** The first JSON object in a reply, from its first `{` to the brace that closes it; null when that does not parse. */
export function firstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  const end = closingBrace(text, start);
  if (end < 0) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The reply's JSON object. A reply with a trailing comma ("[9,]") is read without it: a review once
 * answered that way and lost every join.
 */
export function parseJsonReply(text: string): Record<string, unknown> | null {
  return firstJsonObject(text) ?? firstJsonObject(text.replace(/,\s*([\]}])/g, '$1'));
}

/**
 * The reply's JSON list when the reply is one: a "[" that comes before any "{". A list inside an
 * object, or after prose that holds an object, is not it.
 */
export function leadingJsonList(text: string): unknown[] | null {
  const start = text.indexOf('[');
  const brace = text.indexOf('{');
  if (start < 0 || (brace >= 0 && brace < start)) return null;
  const end = closingOf(text, start, '[', ']');
  if (end < 0) return null;
  const raw = text.slice(start, end + 1);
  return parseList(raw) ?? parseList(raw.replace(/,\s*([\]}])/g, '$1'));
}

/**
 * Sends the request and reads the reply with `read`, which returns null for an answer it cannot use.
 * Such an answer is asked for once more, the request now saying what was wrong with it: the same
 * request sent again tends to get the same answer. A second one leaves the unit out as `invalid-json`.
 *
 * A request with a schema that the client gives up on, its own repair turn included, is asked once
 * more without the schema, so a model that cannot keep to the schema is still read as loosely as
 * `read` allows.
 *
 * `listKey` is the key the prompt wraps its list under. A model that answers with the bare list
 * instead is read as if it had wrapped it, but only when `read` found nothing in the reply as it was.
 */
export async function askForJson<T>(
  ctx: Pick<AiStepContext, 'complete'>,
  request: AiStepRequest,
  read: (answer: Record<string, unknown>) => T | null,
  listKey?: string,
): Promise<T> {
  let next = request;
  for (let attempt = 0; attempt < 2; attempt++) {
    let text: string;
    try {
      text = (await ctx.complete(next)).text;
    } catch (error) {
      if (attempt > 0 || !request.schema || aiErrorCode(error) !== 'invalid-json') throw error;
      const loose = { ...request };
      delete loose.schema;
      next = askAgain(loose, `it did not match the JSON asked for${validationOf(error)}`);
      continue;
    }
    const answer = parseJsonReply(text);
    let value = answer ? read(answer) : null;
    if (value === null && listKey) {
      const list = leadingJsonList(text);
      if (list) value = read({ [listKey]: list });
    }
    if (value !== null) return value;
    next = askAgain(request, answer ? 'its JSON object did not have the fields asked for' : 'it was not one complete JSON object');
  }
  throw new AiUnitSkipped('invalid-json');
}

/**
 * Whether a follow-up request failed in a way that only loses its own answer: a reply that was
 * refused, filtered, cut short or not the JSON asked for. What the unit already has is kept.
 */
function replyUnusable(error: unknown): boolean {
  if (error instanceof AiUnitSkipped) return true;
  const code = aiErrorCode(error);
  return code === 'invalid-json' || code === 'too-long';
}

/** A follow-up request's reply text, empty when the request failed in a way `replyUnusable` names. */
export async function rewriteReply(ctx: Pick<AiStepContext, 'complete'>, request: AiStepRequest): Promise<string> {
  try {
    return (await ctx.complete(request)).text;
  } catch (error) {
    if (!replyUnusable(error)) throw error;
    return '';
  }
}

function askAgain(request: AiStepRequest, problem: string): AiStepRequest {
  return {
    ...request,
    user: `${request.user}\n\nYour last reply to this request could not be used: ${problem}. Answer again with only the JSON object, in exactly the shape asked for.`,
  };
}

const VALIDATION_CHARS = 300;

/** What the client found wrong with the reply, when its error says. */
function validationOf(error: unknown): string {
  const details = (error as { details?: unknown }).details;
  const validation = details && typeof details === 'object' ? (details as { validation?: unknown }).validation : null;
  return typeof validation === 'string' && validation.trim() ? ` (${validation.trim().slice(0, VALIDATION_CHARS)})` : '';
}

function parseList(text: string): unknown[] | null {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function closingBrace(text: string, start: number): number {
  return closingOf(text, start, '{', '}');
}

function closingOf(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return index;
  }
  return -1;
}
