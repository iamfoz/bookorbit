import type { AiApiType, AiJsonSupport, AiModelList } from '@bookorbit/types';

import type { AiEffort, AiFinish, AiImageMediaType, JsonSchema } from '../ai-client.types';
import type { AiHttpRequest, AiHttpResponse } from '../ai-network';
import type { AiSseEvent } from '../ai-sse';

export type AiMessagePart = { type: 'text'; text: string } | { type: 'image'; mediaType: AiImageMediaType; data: string };

export interface AiMessage {
  role: 'user' | 'assistant';
  /** Plain text, or parts when a picture goes with it. */
  content: string | AiMessagePart[];
}

/** Where to send, and with which credentials. */
export interface AiAdapterTarget {
  baseUrl: string;
  key: string | null;
  headers: Array<{ name: string; value: string }>;
}

/**
 * What a request says about the part of it that other requests repeat, for a provider's prompt
 * cache. It changes nothing the model is asked, and a server that refuses it is asked again without.
 */
export interface AiCacheHint {
  /**
   * The part other requests sent within minutes start with, byte for byte: the system prompt, or
   * the system prompt and this many leading characters of the user text. Requests that share it
   * wait for the first of them to be answered, since a cache entry can be read only from then.
   */
  prefix?: 'system' | number;
  /** Names the requests that share a prefix, such as a step. Only a hash of it is sent. */
  key?: string;
}

export interface AiAdapterRequest {
  model: string;
  system?: string;
  messages: AiMessage[];
  /** How to ask for JSON; `none` for plain text. */
  json: AiJsonSupport | 'none';
  schema?: JsonSchema;
  maxOutputTokens: number;
  /** Sent in the provider's own field when set; unset sends nothing. */
  effort?: AiEffort;
  /** The admin chose the level for the slot, so it is sent even where a feature's own would be left out. */
  effortChosen?: boolean;
  /** Optional parameters this connection and model rejected before, left out from now on. */
  omit: ReadonlySet<string>;
  /** Ask for the reply as server-sent events. */
  stream?: boolean;
  /** Where the part other requests repeat ends, when it is long enough for the provider to cache. */
  cachePrefix?: 'system' | number;
  /** An opaque name for the requests that share a prefix, ready to send. */
  cacheKey?: string;
}

export interface AiAdapterUsage {
  input: number;
  output: number;
  reasoning: number;
  /** Input tokens read from the provider's prompt cache; counted in `input`. */
  cached: number;
  /** Input tokens written to the provider's prompt cache, counted in `input`; absent where the provider does not say. */
  cacheWrite?: number;
  /** The provider's own dollar figure, when it reports one. */
  cost?: number;
}

export interface AiAdapterResult {
  text: string;
  finish: AiFinish;
  usage: AiAdapterUsage;
  /** False when the provider sent no usage at all. */
  usageReported: boolean;
  model: string;
}

/**
 * What a failed response means, independent of the wire format.
 *
 * - `auth`, `credit`, `spend-limit`, `not-api`, `endpoint-missing`: need the admin; never retried.
 * - `model-missing`: the slot's model is gone.
 * - `rate-limited`, `server` (5xx and 408): retried with backoff. A `rate-limited` answer whose
 *   reset is far off is a used-up quota: work waits for the reset instead.
 * - `bad-parameter`: retried once without `parameter`.
 * - `context-length`: the input is too long for the model.
 * - `bad-request`: anything else the provider refused.
 */
export type AiProviderErrorKind =
  | 'auth'
  | 'credit'
  | 'spend-limit'
  | 'not-api'
  | 'endpoint-missing'
  | 'model-missing'
  | 'rate-limited'
  | 'server'
  | 'bad-parameter'
  | 'context-length'
  | 'bad-request';

export interface AiProviderError {
  kind: AiProviderErrorKind;
  status: number;
  /** The provider's message, unscrubbed: the caller scrubs it before it goes anywhere. */
  message: string;
  parameter?: string;
  retryAfterSeconds?: number;
  /** Seconds until the provider expects requests to go through, from every place it says so; the longest wins. */
  resetAfterSeconds?: number;
  /** The answer names a usage quota or window (a daily limit, a five-hour window, a cooldown), not a pace. */
  quota?: boolean;
}

/**
 * What one streamed event says. Usage figures are the latest the provider sent; the client keeps
 * the largest of each, since some providers send running totals and some send them once.
 */
export interface AiStreamPiece {
  delta?: string;
  /** The whole reply, where the provider repeats it at the end; it stands in for the pieces. */
  text?: string;
  usage?: AiAdapterUsage;
  finish?: AiFinish;
  model?: string;
  /** The provider reported a failure inside the stream. */
  error?: AiProviderError;
  /** The provider's own end marker; nothing that matters follows. */
  end?: boolean;
}

export type AiSend = (request: AiHttpRequest) => Promise<AiHttpResponse>;

/**
 * One API type. Turning a request into the wire format and back is all an adapter does; retries,
 * JSON validation, budgets and the ledger are the client's. A fourth API type is one more file.
 */
export interface AiAdapter {
  readonly apiType: AiApiType;
  buildRequest(target: AiAdapterTarget, request: AiAdapterRequest): AiHttpRequest;
  /** Null when the body is not a reply this adapter can read; the caller treats that as an error. */
  parseResponse(response: AiHttpResponse): AiAdapterResult | null;
  parseError(response: AiHttpResponse): AiProviderError;
  /** One event of a streamed reply; null for an event that says nothing the client uses. */
  parseStreamEvent(event: AiSseEvent): AiStreamPiece | null;
  /** The shortest prefix, in tokens, the provider caches for a model; unset where the API type has no rule of its own. */
  cacheMinimumTokens?(model: string): number;
  /**
   * True where the provider at this address documents the cache hints this adapter sends. There a
   * build's requests are named without being asked to, and a refusal is never put down to a hint.
   */
  cacheHintsKnown?(target: AiAdapterTarget): boolean;
  /** `listed: false` when the provider has no model list. Throws `AiProviderError` as an `AiProviderFailure`. */
  listModels(target: AiAdapterTarget, send: AiSend): Promise<AiModelList>;
  /**
   * A key check where the model list does not prove one: true or false when the provider has a
   * route for it, null when the small JSON request is the only check.
   */
  checkKey(target: AiAdapterTarget, send: AiSend): Promise<boolean | null>;
}

/** An error response, thrown where an adapter's method sends requests itself. */
export class AiProviderFailure extends Error {
  constructor(readonly error: AiProviderError) {
    super(error.message);
    this.name = 'AiProviderFailure';
  }
}
