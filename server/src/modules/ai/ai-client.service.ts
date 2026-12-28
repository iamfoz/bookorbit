import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { AiFailureCode, AiJsonSupport, AiModelPrices, AiSlot, AiUsageOutcome } from '@bookorbit/types';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { AiAdapter, AiAdapterResult, AiAdapterTarget, AiAdapterUsage, AiMessage, AiProviderError } from './adapters/ai-adapter.interface';
import { CACHE_MINIMUM_TOKENS, CACHE_PARAMETERS, EFFORT_PARAMETERS, isRecord, isWebPage, parseJson } from './adapters/ai-adapter-common';
import { AI_ADAPTERS } from './adapters';
import { AiBudgetService, toMicros } from './ai-budget.service';
import { AiError, type AiErrorDetails, type AiRequest, type AiResult, type AiSlotChoice, type AiUsage } from './ai-client.types';
import { AiConnectionService, type ResolvedAiConnection } from './ai-connection.service';
import { AI_EVENTS, AiEventsService, type AiSlotFailingEvent, type AiSlotHealthyEvent } from './ai-events.service';
import { AiJobsBridge } from './ai-jobs-bridge.service';
import { extractJson, repairMessage, validateJson } from './ai-json';
import { AiLedgerRepository } from './ai-ledger.repository';
import { AiLimiterAbortedError, AiLimiterService } from './ai-limiter';
import { aiMonthKey } from './ai-month';
import {
  AI_MAX_RESPONSE_BYTES,
  AiHttpService,
  AiNetworkError,
  classifyAiNetworkError,
  type AiHttpOptions,
  type AiHttpRequest,
  type AiHttpResponse,
} from './ai-network';
import { aiProviderTarget } from './ai-provider-target';
import { AiQuotaService, isQuotaWait } from './ai-quota.service';
import { scrubSecrets } from './ai-scrub';
import { AiSettingsService, type AiSettingsSnapshot } from './ai-settings.service';
import { readSseEvents } from './ai-sse';

/** Waits before the second to fifth try after a network error, a timeout, a 5xx or a 429 without `retry-after`, before jitter. */
export const AI_RETRY_DELAYS_MS = [5_000, 20_000, 60_000, 120_000];
/** Tries per request for errors that may pass by themselves. */
export const AI_MAX_TRIES = AI_RETRY_DELAYS_MS.length + 1;
/** Each wait is moved by up to this share either way, so requests throttled together do not return together. */
export const AI_RETRY_JITTER = 0.25;
/** The longest a 5xx or 408 answer's `retry-after` is waited for; a proxy restarting fits. */
export const AI_SERVER_RETRY_AFTER_MAX_SECONDS = 300;
/**
 * Requests that must give up on a connection, with no answer between, before it is marked failing.
 * The window runs from one giving up to the next one starting, since a request that times out on
 * every try takes longer than the window to give up.
 */
export const AI_GIVE_UPS_TO_FAIL = 2;
export const AI_GIVE_UP_WINDOW_MS = 10 * 60_000;
/** Failing marks that pass by themselves, which an answered request lifts; a rejected key or a spend limit stays for the admin. */
const LIFTED_BY_AN_ANSWER: ReadonlySet<AiFailureCode> = new Set(['unreachable', 'timeout', 'provider-error', 'rate-limited']);
/** Enough of a provider's error to tell throttling from a refused parameter. */
const PROVIDER_MESSAGE_LOG_LENGTH = 300;
/** Outcomes that mean the provider took the request, so any quota wait on the model is over. */
const ANSWERED: ReadonlySet<AiUsageOutcome> = new Set(['ok', 'length', 'refused', 'filtered', 'invalid-json']);
/** Every attempt of one request, retries of all kinds together; a backstop against loops. */
const MAX_ATTEMPTS = 12;
/** A conservative token count for text: three bytes of UTF-8 per token. */
const BYTES_PER_TOKEN = 3;
/** A picture's tokens by its pixels, the most any supported API type charges for one. */
const PIXELS_PER_IMAGE_TOKEN = 750;
/** A streamed answer has someone waiting: one quick retry, and only before the first token. */
export const AI_STREAM_RETRY_DELAYS_MS = [1_000];
const AI_STREAM_TRIES = AI_STREAM_RETRY_DELAYS_MS.length + 1;
/** The most one streamed event or the provider's silence between chunks may be. */
const STREAM_MAX_EVENT_BYTES = 256 * 1024;
const STREAM_IDLE_MS = 30_000;
/**
 * A job's streamed reply on the wire: each piece of text comes wrapped in its own event, and one
 * event may repeat the whole reply, so the stream is allowed several times what its text may be.
 */
const JOB_STREAM_MAX_BYTES = 8 * AI_MAX_RESPONSE_BYTES;
/** How a refusal names streaming or its usage option; not `upstream`. */
const STREAM_WORDS = /\bstream(?:ing|ed|_options)?\b/i;
/** A body that is server-sent events, whatever content type it was sent with. */
const SSE_START = /^\uFEFF?\s*(?:data|event|id|retry)?:/;
/** How long a prefix stays warm after a request that shares it: under the five minutes the shortest provider cache lives. */
export const AI_CACHE_WARM_MS = 4 * 60_000;
/** The longest a request waits on the first of its prefix, which a slow or unstreamed reply may not hold the rest behind. */
export const AI_CACHE_LEAD_MS = 30_000;
/** Prefixes remembered as warm before the cold ones are forgotten. */
const WARM_PREFIXES_KEPT = 256;
const NOT_WARMING = (): void => undefined;

export interface AiCompleteOptions {
  /** For the admin's Try it, which runs before a feature is on. */
  ignoreFeatureSwitch?: boolean;
}

/** What `AiClient.stream` yields: pieces of the answer as they arrive, then the whole result once. */
export type AiStreamEvent = { delta: string } | { done: AiResult };

export interface AiStreamOptions {
  /**
   * Called with the text so far after each piece; true ends the answer there as finished, and the
   * provider stops being read. Usage is then estimated, since providers count it at the end.
   */
  stopWhen?: (text: string) => boolean;
}

/** Why a request is sent again when nothing transient failed. */
type RetryCause = 'parameter' | 'length' | 'repair';

/** What a streamed reply came to: the reply, or the failure the provider reported inside the stream. */
type StreamedReply = AiAdapterResult | { error: AiProviderError };

type Step = { done: AiResult } | { retry: true; delayMs?: number; transient?: AiFailureCode; cause?: RetryCause };

interface Attempt {
  number: number;
  startedAt: Date;
}

/** Everything one `complete` call carries between attempts. */
interface Run {
  request: AiRequest;
  /** What the adapter is told of the request's cache hint, and the name of the prefix its requests wait on. */
  cache: { prefix?: 'system' | number; key?: string; group?: string; known: boolean };
  /** The cache hints the newest request carried, by their omit keys. */
  hintsSent: string[];
  /** A refusal that named nothing was answered by leaving these hints out; kept out for good once a reply comes. */
  hintsDropped: string[];
  /** Tells the requests waiting on this one's prefix that the provider began to answer. */
  started?: () => void;
  choice: AiSlotChoice;
  connection: ResolvedAiConnection & { id: number };
  adapter: AiAdapter;
  target: AiAdapterTarget;
  settings: AiSettingsSnapshot;
  json: AiJsonSupport | 'none';
  messages: AiMessage[];
  maxOutputTokens: number;
  /** Every attempt the provider billed for, so retries count toward the job as well as the ledger. */
  spent: { usage: AiAdapterUsage; cost: number | null };
  lengthRetried: boolean;
  /** Whether the newest request carried an effort level. */
  effortSent: boolean;
  effortDropped: boolean;
  repaired: boolean;
  transientFailures: number;
  /** `quota`: the provider named a used-up quota without saying when it resets. */
  lastTransient: { failure: AiFailureCode; message: string; quota?: boolean } | null;
  /** Set while the newest retry was not for a transient error, so giving up there names that cause. */
  lastCause: RetryCause | null;
  /** This client's health counter when the connection was read, to tell a stale failing mark from a new one. */
  preparedTick: number;
  startedAt: number;
  /** A quota wait stood on this connection and model when the request began; any answer ends it. */
  quotaWait: boolean;
  secrets: string[];
  host: string;
  /** Tries for errors that may pass, and the waits between them. */
  transientLimit: number;
  delays: readonly number[];
  /** Someone is waiting on screen: ahead of builds in the queue, and a connection is not marked failing over it. */
  interactive: boolean;
  /**
   * The reply is asked for as a stream, so the connection's timeout bounds the provider's silence
   * and not the whole reply. Builds only; turned off for the rest of a request that could not be streamed.
   */
  streaming: boolean;
  /**
   * The provider refused the streamed request or streamed nothing this client reads; once the
   * unstreamed one is answered, the connection and model stay unstreamed.
   */
  streamRefused: boolean;
  /** What a stream that broke had used by then, for the ledger row of that attempt. */
  cut?: AiAdapterUsage;
}

/**
 * What features call. A request names a feature and a slot; the client resolves the slot to a
 * connection and model, checks the feature switch and the budget, waits for the connection's
 * limiter, and turns the reply into text and validated JSON. Every attempt is one ledger row.
 *
 * Errors that need the admin (a rejected key, no credit, a wrong URL) are not retried: the
 * connection is marked failing and the caller gets a typed error to pause on. Errors that may pass
 * (5xx, timeouts, 429) are retried with backoff, then reported as `provider-down`. A used-up quota
 * is neither: the wait is recorded for the connection and model, and the caller gets `quota`.
 */
@Injectable()
export class AiClient {
  private readonly logger = new Logger(AiClient.name);
  /** Optional parameters a connection and model rejected, left out until the server restarts. */
  private readonly rejectedParameters = new Map<string, Set<string>>();
  /** Connections and models whose replies came back empty until a feature's effort level was left out. */
  private readonly effortless = new Set<string>();
  /** Where a streamed answer came back empty at the limit: the next request there tries without the effort level, once. */
  private readonly effortSuspect = new Set<string>();
  /**
   * Where builds are sent unstreamed until the server restarts, by connection, address and model:
   * the provider does not stream replies there, or counts no tokens in a stream.
   */
  private readonly unstreamed = new Map<string, 'refused' | 'no-usage'>();
  /** Where an unstreamed reply counts no tokens either, so a stream loses nothing. */
  private readonly uncounted = new Set<string>();
  /** Prefixes by connection and model: `first` while one request goes ahead of the rest, then warm until `until`. */
  private readonly warming = new Map<string, { until: number; first?: Promise<void> }>();
  /** Overridden in tests. */
  cacheLeadMs = AI_CACHE_LEAD_MS;
  retryDelaysMs: readonly number[] = AI_RETRY_DELAYS_MS;
  streamRetryDelaysMs: readonly number[] = AI_STREAM_RETRY_DELAYS_MS;
  random: () => number = Math.random;
  /** Per connection: requests that gave up lately, and when this client last marked it failing or healthy. */
  private readonly health = new Map<number, { gaveUp: number[]; failingTick: number; healthyTick: number }>();
  private tick = 0;

  constructor(
    private readonly connections: AiConnectionService,
    private readonly settings: AiSettingsService,
    private readonly budget: AiBudgetService,
    private readonly ledger: AiLedgerRepository,
    private readonly limiters: AiLimiterService,
    private readonly http: AiHttpService,
    private readonly bridge: AiJobsBridge,
    private readonly events: AiEventsService,
    private readonly quota: AiQuotaService,
  ) {}

  /** The connection, model and terms a slot uses now; a job records this at start. */
  async resolveSlot(slot: AiSlot, settings?: AiSettingsSnapshot): Promise<AiSlotChoice> {
    const chosen = (settings ?? (await this.settings.snapshot())).slots[slot];
    if (chosen.connectionId === null || chosen.model === null) {
      throw new AiError('slot-empty', `No connection and model are chosen for the ${slot} slot`);
    }
    return {
      slot,
      connectionId: chosen.connectionId,
      model: chosen.model,
      prices: chosen.prices,
      jsonMode: chosen.jsonMode,
      maxOutputTokens: chosen.maxOutputTokens,
      ...(chosen.effort !== 'auto' ? { effort: chosen.effort } : {}),
    };
  }

  async complete(request: AiRequest, options: AiCompleteOptions = {}): Promise<AiResult> {
    const run = await this.prepare(request, options, false);
    try {
      for (let number = 1; number <= MAX_ATTEMPTS; number++) {
        const step = await this.attempt(run, number);
        if ('done' in step) return step.done;
        if (!(await this.beforeRetry(run, step))) break;
      }
      return await this.giveUp(run);
    } catch (err) {
      if (err instanceof AiError && hasSpent(run)) err.spent = spentUsage(run);
      throw err;
    }
  }

  /**
   * A plain-text answer as it is written, for someone waiting on screen. The same checks and ledger
   * as `complete`, but it queues ahead of builds, retries once and only before the first piece, and
   * never retries a reply cut short. A stream the caller abandons, or that the signal aborts, is
   * still recorded, with the usage estimated from what was sent and received.
   */
  async *stream(request: AiRequest, options: AiStreamOptions = {}): AsyncGenerator<AiStreamEvent, void, undefined> {
    if (request.schema || request.images?.length) throw new Error('A streamed answer is plain text');
    const run = await this.prepare(request, {}, true);
    for (let number = 1; number <= MAX_ATTEMPTS; number++) {
      const step = yield* this.streamAttempt(run, number, options);
      if ('done' in step) return;
      if (!(await this.beforeRetry(run, step))) break;
    }
    await this.giveUp(run);
  }

  private async prepare(request: AiRequest, options: AiCompleteOptions, interactive: boolean): Promise<Run> {
    throwIfCancelled(request.signal);
    const settings = await this.settings.snapshot();
    if (!options.ignoreFeatureSwitch && !isEnabled(settings, request.feature)) {
      throw new AiError('off', 'This AI feature is turned off');
    }

    const choice =
      request.use ??
      (request.jobId ? await this.bridge.jobSlotChoice(request.jobId, request.slot) : null) ??
      (await this.resolveSlot(request.slot, settings));
    const preparedTick = ++this.tick;
    const connection = (await this.connections.resolve(choice.connectionId)) as ResolvedAiConnection & { id: number };
    const target = aiProviderTarget(connection);
    const quotaWait = (await this.quota.find(connection.id, choice.model)) !== null;
    const adapter = AI_ADAPTERS[connection.apiType];
    return {
      request,
      cache: cacheOf(request, adapter, target, connection.id, choice.model),
      hintsSent: [],
      hintsDropped: [],
      choice,
      connection,
      adapter,
      target,
      settings,
      json: !request.schema ? 'none' : choice.jsonMode === 'auto' ? (connection.jsonSupport ?? 'schema') : choice.jsonMode,
      messages: [{ role: 'user', content: userContent(request) }],
      maxOutputTokens: choice.maxOutputTokens ? Math.min(request.maxOutputTokens, choice.maxOutputTokens) : request.maxOutputTokens,
      spent: { usage: { input: 0, output: 0, reasoning: 0, cached: 0 }, cost: null },
      lengthRetried: false,
      effortSent: false,
      effortDropped: !choice.effort && this.effortSuspect.delete(streamKey(connection, choice.model)),
      repaired: false,
      transientFailures: 0,
      lastTransient: null,
      lastCause: null,
      preparedTick,
      startedAt: Date.now(),
      quotaWait,
      secrets: AiConnectionService.secretsOf(target),
      host: hostOf(connection.baseUrl),
      transientLimit: interactive ? AI_STREAM_TRIES : AI_MAX_TRIES,
      delays: interactive ? this.streamRetryDelaysMs : this.retryDelaysMs,
      interactive,
      streaming: request.jobId !== undefined && !this.unstreamed.has(streamKey(connection, choice.model)),
      streamRefused: false,
    };
  }

  /** Counts a failed attempt and waits before the next one; false once the request should give up. */
  private async beforeRetry(run: Run, step: Exclude<Step, { done: AiResult }>): Promise<boolean> {
    run.lastCause = step.transient ? null : (step.cause ?? null);
    if (step.transient) {
      run.transientFailures++;
      if (run.transientFailures >= run.transientLimit) return false;
    }
    const delay = step.delayMs ?? 0;
    if (delay > 0) await sleep(delay, run.request.signal);
    return true;
  }

  private async *streamAttempt(run: Run, number: number, options: AiStreamOptions): AsyncGenerator<AiStreamEvent, Step, undefined> {
    const { request, choice, connection, adapter } = run;
    await this.budget.checkRequest({ feature: request.feature, jobId: request.jobId, worstCaseMicros: this.worstCase(run) });

    const httpRequest = adapter.buildRequest(run.target, {
      model: choice.model,
      system: request.system,
      messages: run.messages,
      json: 'none',
      maxOutputTokens: run.maxOutputTokens,
      effort: choice.effort ?? request.effort,
      effortChosen: choice.effort !== undefined,
      omit: this.omitFor(run),
      stream: true,
      ...(run.cache.prefix !== undefined ? { cachePrefix: run.cache.prefix } : {}),
      ...(run.cache.key ? { cacheKey: run.cache.key } : {}),
    });
    run.effortSent = carriesEffort(httpRequest.body);
    run.hintsSent = hintsIn(httpRequest.body);

    const release = await this.acquire(run);
    const attempt: Attempt = { number, startedAt: new Date() };
    const received = { text: '', recorded: false };
    try {
      let opened: Awaited<ReturnType<AiHttpService['open']>>;
      try {
        opened = await this.http.open(httpRequest, {
          networkProfile: connection.networkProfile,
          timeoutMs: connection.timeoutMs,
          signal: request.signal,
        });
      } catch (err) {
        if (!(err instanceof AiNetworkError)) throw err;
        received.recorded = true;
        return await this.onNetworkError(run, attempt, err);
      }

      if (opened.kind === 'whole') {
        received.recorded = true;
        if (opened.status < 200 || opened.status >= 300) return await this.onProviderError(run, attempt, adapter.parseError(opened), opened);
        const parsed = adapter.parseResponse(opened);
        if (!parsed) {
          const error: AiProviderError = isWebPage(opened)
            ? { kind: 'not-api', status: opened.status, message: 'This URL answered with a web page, not an API' }
            : { kind: 'server', status: opened.status, message: 'The provider sent a reply that could not be read' };
          return await this.onProviderError(run, attempt, error, opened);
        }
        if (parsed.finish !== 'refused' && parsed.finish !== 'filtered' && parsed.text) yield { delta: parsed.text };
        const done = await this.streamed(run, attempt, parsed, opened.durationMs);
        yield { done };
        return { done };
      }

      const reply: AiAdapterResult = {
        text: '',
        finish: 'stop',
        usage: { input: 0, output: 0, reasoning: 0, cached: 0 },
        usageReported: false,
        model: '',
      };
      try {
        for await (const event of readSseEvents(opened.body, {
          maxEventBytes: STREAM_MAX_EVENT_BYTES,
          maxTotalBytes: AI_MAX_RESPONSE_BYTES,
          idleMs: STREAM_IDLE_MS,
        })) {
          const piece = adapter.parseStreamEvent(event);
          if (!piece) continue;
          if (piece.error) {
            if (received.text === '') {
              received.recorded = true;
              return await this.onProviderError(run, attempt, piece.error, {
                status: piece.error.status,
                headers: new Headers(),
                text: '',
                durationMs: elapsed(attempt),
              });
            }
            throw new AiNetworkError('provider-error', scrubSecrets(piece.error.message, run.secrets));
          }
          if (piece.model) reply.model = piece.model;
          if (piece.usage) {
            reply.usageReported = true;
            reply.usage = largest(reply.usage, piece.usage);
          }
          if (piece.finish && reply.finish !== 'refused') reply.finish = piece.finish;
          if (piece.delta) {
            received.text += piece.delta;
            yield { delta: piece.delta };
            if (options.stopWhen?.(received.text)) {
              reply.finish = 'stop';
              reply.usageReported = false;
              break;
            }
          }
          if (piece.end) break;
        }
      } catch (err) {
        const failure = err instanceof AiNetworkError ? err : classifyAiNetworkError(err, request.signal);
        if (received.text === '' && !failure.extra.aborted && !request.signal?.aborted) {
          received.recorded = true;
          return await this.onNetworkError(run, attempt, failure);
        }
        received.recorded = true;
        const cancelledNow = failure.extra.aborted || request.signal?.aborted === true;
        await this.recordEstimate(
          run,
          attempt,
          cancelledNow ? 'error:cancelled' : failure.failure === 'timeout' ? 'timeout' : 'error:provider-down',
          received.text,
        );
        if (cancelledNow) throw cancelled();
        throw new AiError('provider-down', scrubSecrets(failure.message, run.secrets), { connectionId: connection.id, failure: failure.failure });
      }

      reply.text = received.text;
      received.recorded = true;
      const done = await this.streamed(run, attempt, reply, elapsed(attempt));
      yield { done };
      return { done };
    } finally {
      release();
      // The caller stopped reading mid-answer: what was sent and received still cost something.
      if (!received.recorded) await this.recordEstimate(run, attempt, 'error:cancelled', received.text);
    }
  }

  /** Records a streamed reply and turns it into a result. A reply cut short is kept as it is. */
  private async streamed(run: Run, attempt: Attempt, reply: AiAdapterResult, durationMs: number): Promise<AiResult> {
    if (run.hintsDropped.length > 0) this.keepHintless(run);
    const usage = reply.usageReported ? reply.usage : this.estimatedUsage(run, reply.text);
    const cost = costOf(usage, run.choice.prices);
    const outcome: AiUsageOutcome = reply.finish === 'stop' ? 'ok' : reply.finish;
    await this.record(run, attempt, outcome, usage, cost, durationMs);
    if (reply.finish === 'stop' || reply.finish === 'length') await this.clearSlotHealth(run);
    // A reader's answer is not asked for twice, so an empty one at the limit only makes the next request try without the effort level.
    if (reply.finish === 'length' && reply.text.trim() === '' && run.effortSent && !run.choice.effort) {
      this.effortSuspect.add(streamKey(run.connection, run.choice.model));
    }
    if (reply.finish === 'stop' && reply.text.trim() !== '' && run.effortDropped) this.keepEffortless(run);
    const refused = reply.finish === 'refused' || reply.finish === 'filtered';
    return { text: refused ? '' : reply.text, usage: spentUsage(run), finish: reply.finish, model: reply.model || run.choice.model };
  }

  private async recordEstimate(run: Run, attempt: Attempt, outcome: AiUsageOutcome, received: string): Promise<void> {
    const usage = this.estimatedUsage(run, received);
    await this.record(run, attempt, outcome, usage, costOf(usage, run.choice.prices), elapsed(attempt));
  }

  /** Tokens for a request the provider did not count: what was sent, and what came back, at three bytes a token. */
  private estimatedUsage(run: Run, received: string): AiAdapterUsage {
    const sent = Buffer.byteLength(run.request.system ?? '', 'utf8') + run.messages.reduce((total, message) => total + textBytes(message.content), 0);
    return {
      input: Math.ceil(sent / BYTES_PER_TOKEN),
      output: Math.ceil(Buffer.byteLength(received, 'utf8') / BYTES_PER_TOKEN),
      reasoning: 0,
      cached: 0,
    };
  }

  /**
   * Requests that declare the same prefix: the first goes alone until the provider begins to answer
   * it, or it fails, and the rest follow together. A provider's cache entry can be read only once the
   * reply that writes it has begun, so requests sent side by side would each pay for the prefix. A
   * request that declares none passes straight through.
   */
  private async aheadOfItsPrefix(run: Run): Promise<(answered?: boolean) => void> {
    const group = run.cache.group;
    if (!group) return NOT_WARMING;
    const now = Date.now();
    const state = this.warming.get(group);
    if (state?.first) {
      await orCancelled(state.first, this.cacheLeadMs, run.request.signal);
      return NOT_WARMING;
    }
    if (state && state.until > now) {
      state.until = now + AI_CACHE_WARM_MS;
      return NOT_WARMING;
    }
    if (this.warming.size >= WARM_PREFIXES_KEPT) {
      for (const [key, kept] of this.warming) if (!kept.first && kept.until <= now) this.warming.delete(key);
    }
    let open: () => void = NOT_WARMING;
    const mine: { until: number; first?: Promise<void> } = { until: 0, first: new Promise<void>((resolve) => (open = resolve)) };
    this.warming.set(group, mine);
    return (answered = false) => {
      if (!mine.first) return;
      mine.first = undefined;
      // Unanswered, nothing was cached: the requests already waiting go on, and the next to come goes first again.
      if (answered) mine.until = Date.now() + AI_CACHE_WARM_MS;
      else this.warming.delete(group);
      open();
    };
  }

  private async acquire(run: Run): Promise<() => void> {
    const { connection, request } = run;
    try {
      return await this.limiters
        .for(connection.id)
        .acquire(
          { maxParallel: connection.maxParallel, requestsPerMinute: connection.requestsPerMinute },
          request.signal,
          run.interactive ? 'interactive' : 'background',
        );
    } catch (err) {
      if (err instanceof AiLimiterAbortedError) throw cancelled();
      throw err;
    }
  }

  private async attempt(run: Run, number: number): Promise<Step> {
    const { request, choice, connection, adapter } = run;
    await this.budget.checkRequest({ feature: request.feature, jobId: request.jobId, worstCaseMicros: this.worstCase(run) });

    // After the wait, so a hint the first request was refused over is already left out of this one.
    const opened = await this.aheadOfItsPrefix(run);
    run.started = () => opened(true);
    let streaming: boolean;
    let httpRequest: AiHttpRequest;
    let release: () => void;
    try {
      // Without the usage a stream is asked to end with, the unstreamed reply is the one that counts tokens.
      streaming = run.streaming && !this.omitted(connection.id, choice.model).has('stream_options');
      httpRequest = adapter.buildRequest(run.target, {
        model: choice.model,
        system: request.system,
        messages: run.messages,
        json: run.json,
        schema: request.schema,
        maxOutputTokens: run.maxOutputTokens,
        effort: choice.effort ?? request.effort,
        effortChosen: choice.effort !== undefined,
        omit: this.omitFor(run),
        ...(streaming ? { stream: true } : {}),
        ...(run.cache.prefix !== undefined ? { cachePrefix: run.cache.prefix } : {}),
        ...(run.cache.key ? { cacheKey: run.cache.key } : {}),
      });
      run.effortSent = carriesEffort(httpRequest.body);
      run.hintsSent = hintsIn(httpRequest.body);
      release = await this.acquire(run);
    } catch (err) {
      opened();
      throw err;
    }
    const attempt: Attempt = { number, startedAt: new Date() };
    const options = { networkProfile: connection.networkProfile, timeoutMs: connection.timeoutMs, signal: request.signal };
    let response: AiHttpResponse;
    let streamed: StreamedReply | undefined;
    try {
      await request.beforeSend?.();
      if (streaming) ({ response, streamed } = await this.sendStreamed(run, attempt, httpRequest, options));
      else response = await this.http.send(httpRequest, options);
    } catch (err) {
      release();
      opened();
      if (!(err instanceof AiNetworkError)) throw err;
      return this.onNetworkError(run, attempt, err);
    }
    release();
    opened(response.status >= 200 && response.status < 300);

    if (streamed) {
      return 'error' in streamed ? this.onProviderError(run, attempt, streamed.error, response) : this.onReply(run, attempt, streamed, response);
    }
    if (response.status >= 200 && response.status < 300) {
      const parsed = adapter.parseResponse(response);
      if (parsed) {
        // Answered in one piece: to a streamed request, or to the unstreamed one sent after a refusal.
        if (streaming || run.streamRefused) this.keepUnstreamed(run, 'refused');
        else if (!parsed.usageReported) this.streamUncounted(run);
        return this.onReply(run, attempt, parsed, response);
      }
      const error: AiProviderError = isWebPage(response)
        ? { kind: 'not-api', status: response.status, message: 'This URL answered with a web page, not an API' }
        : { kind: 'server', status: response.status, message: 'The provider sent a reply that could not be read' };
      run.streaming = false;
      return this.onProviderError(run, attempt, error, response);
    }
    const error = adapter.parseError(response);
    if (streaming && refusesStreaming(error)) {
      run.streaming = false;
      run.streamRefused = true;
      const usage = { input: 0, output: 0, reasoning: 0, cached: 0 };
      const outcome: AiUsageOutcome = error.status >= 500 ? 'error:provider-down' : 'error:bad-request';
      await this.record(run, attempt, outcome, usage, null, response.durationMs, error.status, scrubSecrets(error.message, run.secrets));
      return { retry: true, cause: 'parameter' };
    }
    // Refused unstreamed as well, so the refusal was not about streaming.
    if (!streaming) run.streamRefused = false;
    return this.onProviderError(run, attempt, error, response);
  }

  /**
   * One request for a streamed reply, read to its end. A provider or proxy that answers in one
   * piece instead is handed back as it answered, unless that piece is the stream under another
   * content type.
   */
  private async sendStreamed(
    run: Run,
    attempt: Attempt,
    httpRequest: AiHttpRequest,
    options: AiHttpOptions,
  ): Promise<{ response: AiHttpResponse; streamed?: StreamedReply }> {
    const opened = await this.http.open(httpRequest, options);
    if (opened.kind === 'stream') {
      const streamed = await this.readStream(run, opened.body);
      return { response: { status: opened.status, headers: opened.headers, text: '', durationMs: elapsed(attempt) }, streamed };
    }
    if (opened.status >= 200 && opened.status < 300 && SSE_START.test(opened.text)) {
      const text = new TextEncoder().encode(opened.text);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(text);
          controller.close();
        },
      });
      return { response: opened, streamed: await this.readStream(run, body) };
    }
    return { response: opened };
  }

  /**
   * Folds a streamed reply into the reply an unstreamed request returns. A stream that breaks, goes
   * quiet for the connection's timeout or ends before the provider said the reply was finished is a
   * network failure, to be asked for again whole: a partial reply is never returned.
   */
  private async readStream(run: Run, body: ReadableStream<Uint8Array>): Promise<StreamedReply> {
    const reply: AiAdapterResult = {
      text: '',
      finish: 'stop',
      usage: { input: 0, output: 0, reasoning: 0, cached: 0 },
      usageReported: false,
      model: '',
    };
    let finished = false;
    let ended = false;
    let understood = false;
    let unread = false;
    let whole = '';
    // A stream with nothing in it this client reads may be another dialect: the next try is unstreamed.
    const broken = (message: string): AiNetworkError => {
      if (!understood) run.streaming = false;
      if (!understood && unread) run.streamRefused = true;
      return new AiNetworkError('provider-error', message);
    };
    // The provider bills what it wrote before the stream broke.
    const cut = (failure: AiNetworkError): AiNetworkError => {
      if (reply.text === '' && !reply.usageReported) return failure;
      const estimate = this.estimatedUsage(run, reply.text);
      run.cut = reply.usageReported ? { ...reply.usage, output: Math.max(reply.usage.output, estimate.output) } : estimate;
      return failure;
    };
    try {
      for await (const event of readSseEvents(body, {
        maxEventBytes: AI_MAX_RESPONSE_BYTES,
        maxTotalBytes: JOB_STREAM_MAX_BYTES,
        idleMs: run.connection.timeoutMs,
      })) {
        const piece = run.adapter.parseStreamEvent(event);
        if (!piece) {
          const data = event.data.trim();
          unread ||= data !== '';
          if (data !== '' && data !== '[DONE]' && parseJson(data) === undefined)
            throw broken('The provider streamed an event that could not be read');
          continue;
        }
        understood = true;
        if (piece.error) return { error: piece.error };
        run.started?.();
        if (piece.model) reply.model = piece.model;
        if (piece.usage) {
          reply.usageReported = true;
          reply.usage = largest(reply.usage, piece.usage);
        }
        if (piece.finish) {
          finished = true;
          if (reply.finish !== 'refused') reply.finish = piece.finish;
        }
        if (piece.delta) {
          reply.text += piece.delta;
          if (reply.text.length > AI_MAX_RESPONSE_BYTES) throw new AiNetworkError('provider-error', 'The provider sent more than 8 MB');
        }
        if (piece.text) whole = piece.text;
        if (piece.end) {
          ended = true;
          // An end marker and no finish reason, from a server that names none or a gateway that lost
          // the rest: only JSON that is whole cannot have been cut.
          if (!finished && run.request.schema && extractJson(reply.text).ok) finished = true;
          break;
        }
      }
    } catch (err) {
      const failure = classifyAiNetworkError(err, run.request.signal);
      // The finish arrived, so only what follows it (the usage, the end marker) was lost.
      if (!finished || failure.extra.aborted || run.request.signal?.aborted) throw cut(failure);
    }
    if (!finished) {
      // Ended tidily with no finish: asked for again unstreamed, where a reply always names one.
      if (ended) run.streaming = false;
      throw cut(broken('The provider ended the answer before it was finished'));
    }
    if (whole && reply.finish !== 'refused') reply.text = whole;
    if (!reply.usageReported) {
      reply.usage = this.estimatedUsage(run, reply.text);
      if (!this.uncounted.has(streamKey(run.connection, run.choice.model))) this.keepUnstreamed(run, 'no-usage');
    }
    return reply;
  }

  private keepUnstreamed(run: Run, why: 'refused' | 'no-usage'): void {
    run.streaming = false;
    const key = streamKey(run.connection, run.choice.model);
    if (this.unstreamed.has(key)) return;
    this.unstreamed.set(key, why);
    const reason = why === 'refused' ? 'The provider does not stream replies' : 'The provider counts no tokens in a streamed reply';
    this.logger.log(
      `[ai-client] [stream] host=${sanitizeLogValue(run.host)} connection=${run.connection.id} model=${sanitizeLogValue(run.choice.model)} - ${reason}, so requests are sent unstreamed`,
    );
  }

  /** An unstreamed reply without token counts: where streaming was given up for the counts, it is taken up again. */
  private streamUncounted(run: Run): void {
    const key = streamKey(run.connection, run.choice.model);
    if (this.unstreamed.get(key) !== 'no-usage') return;
    this.unstreamed.delete(key);
    this.uncounted.add(key);
  }

  private async onReply(run: Run, attempt: Attempt, reply: AiAdapterResult, response: AiHttpResponse): Promise<Step> {
    const { request, choice } = run;
    if (run.hintsDropped.length > 0) this.keepHintless(run);
    const cost = costOf(reply.usage, choice.prices);
    const result = (text: string, json?: unknown): AiResult => ({
      text,
      ...(json !== undefined ? { json } : {}),
      usage: spentUsage(run),
      finish: reply.finish,
      model: reply.model || choice.model,
    });

    if (reply.finish === 'refused' || reply.finish === 'filtered') {
      await this.record(run, attempt, reply.finish, reply.usage, cost, response.durationMs);
      return { done: result('') };
    }

    if (reply.finish === 'length') {
      await this.record(run, attempt, 'length', reply.usage, cost, response.durationMs);
      // An empty reply at the limit means the allowance went on thinking, so a feature's effort level is left out before a larger allowance is paid for.
      if (reply.text.trim() === '' && run.effortSent && !choice.effort && !run.effortDropped) {
        run.effortDropped = true;
        return { retry: true, cause: 'length' };
      }
      const next = Math.min(run.maxOutputTokens * 2, choice.maxOutputTokens ?? Number.POSITIVE_INFINITY);
      if (run.lengthRetried || next <= run.maxOutputTokens) {
        throw new AiError('too-long', 'The reply was cut short even with twice the output allowance', { connectionId: run.connection.id });
      }
      run.lengthRetried = true;
      run.maxOutputTokens = next;
      return { retry: true, cause: 'length' };
    }

    let json: unknown;
    if (request.schema) {
      const extracted = extractJson(reply.text);
      const problem = extracted.ok ? validateJson(extracted.value, request.schema) : extracted.error;
      if (problem !== null) {
        await this.record(run, attempt, 'invalid-json', reply.usage, cost, response.durationMs);
        if (run.repaired) {
          throw new AiError('invalid-json', 'The reply did not match the expected JSON after one repair', {
            connectionId: run.connection.id,
            validation: problem,
          });
        }
        run.repaired = true;
        // Providers refuse an empty assistant turn, so an empty reply is asked for again as it was.
        if (reply.text.trim() !== '') {
          run.messages = [...run.messages, { role: 'assistant', content: reply.text }, { role: 'user', content: repairMessage(problem) }];
        }
        return { retry: true, cause: 'repair' };
      }
      json = extracted.ok ? extracted.value : undefined;
    }

    await this.record(run, attempt, 'ok', reply.usage, cost, response.durationMs);
    if (run.effortDropped) this.keepEffortless(run);
    await this.clearSlotHealth(run);
    return { done: result(reply.text, json) };
  }

  private async onProviderError(run: Run, attempt: Attempt, error: AiProviderError, response: AiHttpResponse): Promise<Step> {
    const message = scrubSecrets(error.message, run.secrets);
    const details: AiErrorDetails = { connectionId: run.connection.id, providerMessage: message };
    const usage = { input: 0, output: 0, reasoning: 0, cached: 0 };
    const record = (outcome: AiUsageOutcome) => this.record(run, attempt, outcome, usage, null, response.durationMs, error.status, message);

    switch (error.kind) {
      case 'bad-parameter': {
        const omitted = this.omitted(run.connection.id, run.choice.model);
        await record('error:bad-request');
        if (run.choice.effort && error.parameter && EFFORT_PARAMETERS.has(error.parameter)) {
          // Left out, the model would run at its own default, which some providers set to their highest level.
          const reason = `The model refused the effort level ${run.choice.effort}`;
          await this.markSlotFailing(run, 'effort-rejected', reason);
          throw new AiError('bad-request', `${reason}: ${message}`, { ...details, failure: 'effort-rejected' });
        }
        if (error.parameter && !omitted.has(error.parameter)) {
          omitted.add(error.parameter);
          this.logger.log(
            `[ai-client] [parameter] host=${sanitizeLogValue(run.host)} model=${sanitizeLogValue(run.choice.model)} parameter=${sanitizeLogValue(error.parameter)} - Retrying without a rejected parameter`,
          );
          return { retry: true, cause: 'parameter' };
        }
        if (dropsHints(run, error)) return { retry: true, cause: 'parameter' };
        throw new AiError('bad-request', `The provider refused the request: ${message}`, details);
      }
      case 'rate-limited': {
        await record('rate-limited');
        const wait = error.resetAfterSeconds ?? error.retryAfterSeconds;
        // Waiting out a used-up quota here would hold the connection, Ask the Book included, for hours.
        if (wait !== undefined && isQuotaWait(wait)) return await this.quotaRefused(run, wait, message, details);
        run.lastTransient = {
          failure: 'rate-limited',
          message:
            error.status === 429 ? 'The provider kept answering 429 Too Many Requests' : `The provider kept answering ${error.status}: ${message}`,
          ...(error.quota ? { quota: true } : {}),
        };
        const floor = this.backoff(run);
        if (wait === undefined) return { retry: true, transient: 'rate-limited', delayMs: floor };
        // The whole connection waits, not only this request; the next acquire waits with it.
        this.limiters.for(run.connection.id).hold(wait * 1000);
        // A stated wait shorter than the usual one, `retry-after: 0` included, would spend every try at once.
        return { retry: true, transient: 'rate-limited', ...(wait * 1000 < floor ? { delayMs: floor } : {}) };
      }
      case 'server': {
        await record('error:provider-down');
        run.lastTransient = { failure: 'provider-error', message: `The provider answered ${error.status}: ${message}` };
        // Someone waiting on screen gets the one quick retry, not minutes of silence.
        const waitMs = run.interactive ? 0 : Math.min(error.retryAfterSeconds ?? 0, AI_SERVER_RETRY_AFTER_MAX_SECONDS) * 1000;
        if (waitMs > 0) this.limiters.for(run.connection.id).hold(waitMs);
        return { retry: true, transient: 'provider-error', delayMs: Math.max(this.backoff(run), waitMs) };
      }
      case 'auth':
      case 'credit':
      case 'spend-limit': {
        await record('error:provider-auth');
        const failure: AiFailureCode = error.kind === 'auth' ? 'key-rejected' : error.kind === 'credit' ? 'out-of-credit' : 'spend-limit';
        const reason =
          error.kind === 'auth'
            ? 'The provider rejected the key'
            : error.kind === 'credit'
              ? 'The provider account is out of credit'
              : 'The provider account reached its spend limit';
        await this.markFailing(run, failure, reason);
        throw new AiError('provider-auth', reason, { ...details, failure });
      }
      case 'model-missing': {
        await record('error:model-missing');
        await this.markSlotFailing(run, 'model-missing', 'Model no longer available');
        throw new AiError('model-missing', `The model ${run.choice.model} is no longer available`, { ...details, failure: 'model-missing' });
      }
      case 'context-length':
        await record('error:too-long');
        throw new AiError('too-long', 'The input is longer than the model accepts', details);
      case 'not-api':
      case 'endpoint-missing': {
        await record('error:provider-down');
        const failure: AiFailureCode = error.kind === 'not-api' ? 'web-page' : 'provider-error';
        const reason = error.kind === 'not-api' ? 'This URL answered with a web page, not an API' : 'The provider has no such API at this URL';
        await this.markFailing(run, failure, reason);
        throw new AiError('provider-down', reason, { ...details, failure });
      }
      default:
        await record('error:bad-request');
        if (dropsHints(run, error)) return { retry: true, cause: 'parameter' };
        throw new AiError('bad-request', `The provider refused the request: ${message}`, details);
    }
  }

  private async onNetworkError(run: Run, attempt: Attempt, error: AiNetworkError): Promise<Step> {
    const durationMs = Date.now() - attempt.startedAt.getTime();
    const usage = run.cut ?? { input: 0, output: 0, reasoning: 0, cached: 0 };
    const cost = run.cut ? costOf(usage, run.choice.prices) : null;
    run.cut = undefined;
    if (error.extra.aborted || run.request.signal?.aborted) {
      await this.record(run, attempt, 'error:cancelled', usage, cost, durationMs);
      throw cancelled();
    }
    const message = scrubSecrets(error.message, run.secrets);
    if (error.failure === 'timeout' || error.failure === 'unreachable' || error.failure === 'provider-error') {
      await this.record(run, attempt, error.failure === 'timeout' ? 'timeout' : 'error:provider-down', usage, cost, durationMs);
      run.lastTransient = { failure: error.failure, message };
      return { retry: true, transient: error.failure, delayMs: this.backoff(run) };
    }
    // A redirect, a certificate, a blocked address or a bad URL: none passes by itself.
    await this.record(run, attempt, 'error:provider-down', usage, cost, durationMs);
    await this.markFailing(run, error.failure, message);
    throw new AiError('provider-down', message, { connectionId: run.connection.id, failure: error.failure });
  }

  private async giveUp(run: Run): Promise<never> {
    // The attempt backstop ran out on retries the provider answered, which says nothing about reaching it.
    if (run.lastCause === 'parameter') {
      throw new AiError('bad-request', 'The provider kept refusing parameters of the request', { connectionId: run.connection.id });
    }
    if (run.lastCause === 'length') {
      throw new AiError('too-long', 'The reply was cut short, and no attempts were left to ask again', { connectionId: run.connection.id });
    }
    if (run.lastCause === 'repair') {
      throw new AiError('invalid-json', 'The reply was not the expected JSON, and no attempts were left to ask again', {
        connectionId: run.connection.id,
      });
    }
    const last = run.lastTransient ?? { failure: 'unreachable' as const, message: 'The provider could not be reached' };
    if (last.quota) return await this.quotaRefused(run, null, last.message, { connectionId: run.connection.id });
    // Two quick tries for one reader say little about the connection; builds keep that judgement, and
    // one request of theirs giving up may be that request's own size or bad luck.
    if (!run.interactive && this.gaveUpEnough(run)) await this.markFailing(run, last.failure, last.message);
    throw new AiError('provider-down', last.message, { connectionId: run.connection.id, failure: last.failure });
  }

  private healthOf(connectionId: number): { gaveUp: number[]; failingTick: number; healthyTick: number } {
    let state = this.health.get(connectionId);
    if (!state) {
      state = { gaveUp: [], failingTick: 0, healthyTick: 0 };
      this.health.set(connectionId, state);
    }
    return state;
  }

  /** Counts a request that gave up; true once enough did within the window with no answer between. */
  private gaveUpEnough(run: Run): boolean {
    const state = this.healthOf(run.connection.id);
    const since = run.startedAt - AI_GIVE_UP_WINDOW_MS;
    state.gaveUp = [...state.gaveUp.filter((at) => at > since), Date.now()].slice(-AI_GIVE_UPS_TO_FAIL);
    return state.gaveUp.length >= AI_GIVE_UPS_TO_FAIL;
  }

  /** The provider answered a request: earlier give-ups no longer count, and a failing mark is lifted. */
  private async connectionAnswered(run: Run): Promise<void> {
    const id = run.connection.id;
    const state = this.healthOf(id);
    state.gaveUp = [];
    const markedHere = state.failingTick > state.healthyTick;
    const markedBefore =
      run.connection.failing !== undefined && LIFTED_BY_AN_ANSWER.has(run.connection.failing) && run.preparedTick > state.healthyTick;
    if (!markedHere && !markedBefore) return;
    state.healthyTick = ++this.tick;
    try {
      await this.connections.markHealthy(id);
      this.logger.log(
        `[ai-client] [connection] host=${sanitizeLogValue(run.host)} connection=${id} - The provider answered, so the connection is working again`,
      );
    } catch (err) {
      state.failingTick = ++this.tick;
      this.logger.error(
        `[ai-client] [connection] host=${sanitizeLogValue(run.host)} connection=${id} errorClass=${err instanceof Error ? err.name : 'Error'} - Could not clear the failing mark`,
      );
    }
  }

  /**
   * The provider said this model's quota is used up. A stated reset is recorded whoever asked; an
   * unstated one only for work in the background, since two quick tries for one reader say little.
   */
  private async quotaRefused(run: Run, resetAfterSeconds: number | null, message: string, details: AiErrorDetails): Promise<never> {
    if (resetAfterSeconds !== null || !run.interactive) {
      try {
        const wait = await this.quota.record(run.connection.id, run.choice.model, { resetAfterSeconds, message: message || null });
        details = { ...details, quotaUntil: wait.until.toISOString() };
      } catch (err) {
        this.logger.error(
          `[ai-quota] [fail] connection=${run.connection.id} model=${sanitizeLogValue(run.choice.model)} errorClass=${err instanceof Error ? err.name : 'Error'} - Could not record the quota wait`,
        );
      }
    }
    const when = resetAfterSeconds === null ? '' : `; it resets in about ${Math.ceil(resetAfterSeconds / 60)} minutes`;
    throw new AiError('quota', `The provider's quota is used up${when}`, {
      ...details,
      failure: 'quota',
      ...(resetAfterSeconds !== null ? { retryAfterSeconds: resetAfterSeconds } : {}),
    });
  }

  /** The delay before the next try after this many transient failures (counting the one just had). */
  private backoff(run: Run): number {
    const delays = run.delays;
    const base = delays[Math.min(run.transientFailures, delays.length - 1)] ?? 0;
    return Math.round(base * (1 - AI_RETRY_JITTER + 2 * AI_RETRY_JITTER * this.random()));
  }

  /**
   * What the next attempt leaves out. A level the slot chose is always sent, even where a feature's
   * level was refused before, so a refusal reaches the admin instead of being skipped.
   */
  private omitFor(run: Run): ReadonlySet<string> {
    const remembered = this.omitted(run.connection.id, run.choice.model);
    const omitted = run.hintsDropped.length > 0 ? new Set([...remembered, ...run.hintsDropped]) : remembered;
    if (!run.choice.effort) {
      const effortless = run.effortDropped || this.effortless.has(streamKey(run.connection, run.choice.model));
      return effortless ? new Set([...omitted, ...EFFORT_PARAMETERS]) : omitted;
    }
    return new Set([...omitted].filter((parameter) => !EFFORT_PARAMETERS.has(parameter)));
  }

  /** Once a request answered without the effort level that had left it empty, the connection and model go without it until the server restarts. */
  private keepEffortless(run: Run): void {
    const key = streamKey(run.connection, run.choice.model);
    if (this.effortless.has(key)) return;
    this.effortless.add(key);
    this.logger.log(
      `[ai-client] [effort] host=${sanitizeLogValue(run.host)} connection=${run.connection.id} model=${sanitizeLogValue(run.choice.model)} effort=${sanitizeLogValue(run.request.effort ?? '')} - An empty reply used the whole output allowance, so requests are sent without an effort level`,
    );
  }

  /** The request was taken once its cache hints were left out, so the connection and model go without them until the server restarts. */
  private keepHintless(run: Run): void {
    const omitted = this.omitted(run.connection.id, run.choice.model);
    const dropped = run.hintsDropped.filter((hint) => !omitted.has(hint));
    if (dropped.length === 0) return;
    for (const hint of dropped) omitted.add(hint);
    this.logger.log(
      `[ai-client] [parameter] host=${sanitizeLogValue(run.host)} model=${sanitizeLogValue(run.choice.model)} parameter=${dropped.join(',')} - A request refused with its cache hints was taken without them, so they are left out`,
    );
  }

  private omitted(connectionId: number, model: string): Set<string> {
    const key = `${connectionId}\u0000${model}`;
    let set = this.rejectedParameters.get(key);
    if (!set) {
      set = new Set();
      this.rejectedParameters.set(key, set);
    }
    return set;
  }

  /**
   * The most the next attempt can cost: every input byte of text as a third of a token, each
   * picture by its pixels, plus the full output allowance.
   */
  private worstCase(run: Run): number | null {
    const prices = run.choice.prices;
    if (!prices) return null;
    const inputBytes =
      Buffer.byteLength(run.request.system ?? '', 'utf8') +
      run.messages.reduce((total, message) => total + textBytes(message.content), 0) +
      (run.request.schema ? Buffer.byteLength(JSON.stringify(run.request.schema), 'utf8') : 0);
    const imageTokens = (run.request.images ?? []).reduce(
      (total, image) => total + Math.ceil((image.width * image.height) / PIXELS_PER_IMAGE_TOKEN),
      0,
    );
    const inputTokens = Math.ceil(inputBytes / BYTES_PER_TOKEN) + imageTokens;
    return toMicros((inputTokens * prices.input + run.maxOutputTokens * prices.output) / 1_000_000);
  }

  private async record(
    run: Run,
    attempt: Attempt,
    outcome: AiUsageOutcome,
    usage: AiAdapterUsage,
    cost: number | null,
    durationMs: number,
    status?: number,
    providerMessage?: string,
  ): Promise<void> {
    const { request, choice, connection } = run;
    const written = run.spent.usage.cacheWrite;
    run.spent.usage = {
      input: run.spent.usage.input + usage.input,
      output: run.spent.usage.output + usage.output,
      reasoning: run.spent.usage.reasoning + usage.reasoning,
      cached: run.spent.usage.cached + usage.cached,
    };
    if (written !== undefined || usage.cacheWrite !== undefined) run.spent.usage.cacheWrite = (written ?? 0) + (usage.cacheWrite ?? 0);
    if (cost !== null) run.spent.cost = (run.spent.cost ?? 0) + cost;
    try {
      await this.ledger.insert({
        at: attempt.startedAt,
        month: aiMonthKey(attempt.startedAt),
        feature: request.feature,
        slot: choice.slot,
        connectionId: connection.id,
        model: choice.model,
        inputTokens: usage.input,
        outputTokens: usage.output,
        reasoningTokens: usage.reasoning,
        cachedTokens: usage.cached,
        cacheWriteTokens: usage.cacheWrite ?? null,
        costMicros: cost === null ? null : toMicros(cost),
        durationMs: Math.max(0, Math.round(durationMs)),
        outcome,
        jobId: request.jobId ?? null,
        step: request.step ?? null,
        attempt: attempt.number,
        userId: request.userId ?? null,
      });
    } catch (err) {
      this.logger.error(
        `[ai-client] [ledger] feature=${sanitizeLogValue(request.feature)} outcome=${outcome} - Could not record usage: ${sanitizeLogValue(err instanceof Error ? err.message : String(err))}`,
      );
    }
    if (run.quotaWait && ANSWERED.has(outcome)) {
      run.quotaWait = false;
      await this.quota
        .clear(connection.id, choice.model)
        .catch((err: unknown) =>
          this.logger.error(
            `[ai-quota] [fail] connection=${connection.id} errorClass=${err instanceof Error ? err.name : 'Error'} - Could not clear the quota wait`,
          ),
        );
    }
    if (ANSWERED.has(outcome)) await this.connectionAnswered(run);
    const error = providerMessage ? ` error="${sanitizeLogValue(providerMessage, PROVIDER_MESSAGE_LOG_LENGTH)}"` : '';
    const line = `[ai-client] [attempt] host=${sanitizeLogValue(run.host)} model=${sanitizeLogValue(choice.model)} attempt=${attempt.number} outcome=${outcome}${status ? ` status=${status}` : ''} input=${usage.input} cached=${usage.cached} cacheWrite=${usage.cacheWrite ?? 'unreported'} output=${usage.output} durationMs=${Math.round(durationMs)}${error} - Request finished`;
    if (outcome === 'ok') this.logger.debug(line);
    else this.logger.warn(line);
  }

  private async markFailing(run: Run, failure: AiFailureCode, reason: string): Promise<void> {
    this.logger.warn(
      `[ai-client] [connection] host=${sanitizeLogValue(run.host)} connection=${run.connection.id} code=${failure} - ${sanitizeLogValue(reason)}`,
    );
    this.healthOf(run.connection.id).failingTick = LIFTED_BY_AN_ANSWER.has(failure) ? ++this.tick : 0;
    await this.connections.markFailing(run.connection.id, failure, reason);
  }

  /** Marks the slot failing, unless the slot already moved to another model, connection or effort. */
  private async markSlotFailing(run: Run, code: AiFailureCode, reason: string): Promise<void> {
    const { choice } = run;
    const current = (await this.settings.slots())[choice.slot];
    const sameEffort = code !== 'effort-rejected' || current.effort === choice.effort;
    if (current.connectionId === choice.connectionId && current.model === choice.model && sameEffort) {
      await this.settings.setSlotHealth(choice.slot, { failingSince: new Date().toISOString(), code, reason, model: choice.model });
    }
    this.events.emit(AI_EVENTS.SLOT_FAILING, { slot: choice.slot, model: choice.model, code } satisfies AiSlotFailingEvent);
  }

  private async clearSlotHealth(run: Run): Promise<void> {
    const health = run.settings.slotHealth[run.choice.slot];
    if (!health || health.model !== run.choice.model) return;
    await this.settings.setSlotHealth(run.choice.slot, null);
    this.events.emit(AI_EVENTS.SLOT_HEALTHY, { slot: run.choice.slot } satisfies AiSlotHealthyEvent);
  }
}

/** The user message: its text alone, or its pictures first and then the text. */
function userContent(request: AiRequest): AiMessage['content'] {
  if (!request.images?.length) return request.user;
  return [
    ...request.images.map((image) => ({ type: 'image' as const, mediaType: image.mediaType, data: image.data })),
    { type: 'text' as const, text: request.user },
  ];
}

function textBytes(content: AiMessage['content']): number {
  if (typeof content === 'string') return Buffer.byteLength(content, 'utf8');
  return content.reduce((total, part) => total + (part.type === 'text' ? Buffer.byteLength(part.text, 'utf8') : 0), 0);
}

function isEnabled(settings: AiSettingsSnapshot, feature: string): boolean {
  return Object.prototype.hasOwnProperty.call(settings.features, feature) && settings.features[feature as keyof typeof settings.features].enabled;
}

/** Dollars: the provider's own figure when it sends one, else from the slot's prices. */
function costOf(usage: AiAdapterUsage, prices: AiModelPrices | null): number | null {
  if (usage.cost !== undefined) return usage.cost;
  if (!prices) return null;
  return (usage.input * prices.input + usage.output * prices.output) / 1_000_000;
}

function spentUsage(run: Run): AiUsage {
  return toUsage(run.spent.usage, run.spent.cost);
}

function hasSpent(run: Run): boolean {
  const { usage, cost } = run.spent;
  return cost !== null || usage.input + usage.output + usage.reasoning > 0;
}

function toUsage(usage: AiAdapterUsage, cost: number | null): AiUsage {
  return {
    input: usage.input,
    output: usage.output,
    ...(usage.reasoning ? { reasoning: usage.reasoning } : {}),
    ...(usage.cached ? { cached: usage.cached } : {}),
    ...(usage.cacheWrite !== undefined ? { cacheWrite: usage.cacheWrite } : {}),
    ...(cost !== null ? { cost } : {}),
  };
}

/** The larger of each count, since a stream may send running totals or one figure at the end. */
function largest(current: AiAdapterUsage, next: AiAdapterUsage): AiAdapterUsage {
  const merged: AiAdapterUsage = {
    input: Math.max(current.input, next.input),
    output: Math.max(current.output, next.output),
    reasoning: Math.max(current.reasoning, next.reasoning),
    cached: Math.max(current.cached, next.cached),
  };
  if (current.cacheWrite !== undefined || next.cacheWrite !== undefined) {
    merged.cacheWrite = Math.max(current.cacheWrite ?? 0, next.cacheWrite ?? 0);
  }
  const cost = next.cost ?? current.cost;
  if (cost !== undefined) merged.cost = cost;
  return merged;
}

/** True when a provider refused a request over streaming itself or the usage option sent with it. */
function refusesStreaming(error: AiProviderError): boolean {
  // Not Implemented: if it meant the whole route, the unstreamed request is told so too.
  if (error.status === 501) return true;
  if (error.kind !== 'bad-request' && error.kind !== 'bad-parameter') return false;
  return error.status >= 400 && error.status < 500 && (error.parameter === 'stream_options' || STREAM_WORDS.test(error.message));
}

/** A repointed connection is another server, and one model may stream where another does not. */
/** Whether a built request names an effort level, under any of the three API types' names for it. */
function carriesEffort(body: unknown): boolean {
  if (typeof body !== 'string') return false;
  const sent = parseJson(body);
  if (!isRecord(sent)) return false;
  const nested = (key: string) => {
    const value = sent[key];
    return isRecord(value) ? value.effort : undefined;
  };
  return sent.reasoning_effort !== undefined || nested('reasoning') !== undefined || nested('output_config') !== undefined;
}

/** The cache hints a built request carries, by their omit keys. A key of the body is never escaped, so text that names one does not count. */
function hintsIn(body: unknown): string[] {
  return typeof body === 'string' ? CACHE_PARAMETERS.filter((name) => body.includes(`"${name}":`)) : [];
}

/**
 * True when a refusal that names no parameter is to be asked again without the cache hints it
 * carried: a hint must never be why a request fails, and some servers refuse a field without naming it.
 */
function dropsHints(run: Run, error: AiProviderError): boolean {
  if (run.cache.known || run.hintsSent.length === 0 || (error.status !== 400 && error.status !== 422)) return false;
  run.hintsDropped = [...run.hintsDropped, ...run.hintsSent];
  return true;
}

function digest(parts: readonly string[]): string {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part).update('\u0000');
  return hash.digest('hex');
}

/**
 * What a request's cache hint comes to on this connection and model. The requests that share a
 * prefix are named by job and by the hint's key or, without one, the system prompt, which is one
 * name a step; hashed, so no title or reader is ever sent. The name is sent only where the provider
 * documents it, and there a build's requests are named unasked. A prefix shorter than the provider caches is not
 * declared at all.
 */
function cacheOf(request: AiRequest, adapter: AiAdapter, target: AiAdapterTarget, connectionId: number, model: string): Run['cache'] {
  const hint = request.cache;
  const known = adapter.cacheHintsKnown?.(target) ?? false;
  const name = known ? (hint?.key ?? (request.jobId ? (request.system ?? '') : undefined)) : undefined;
  const named = { known, ...(name === undefined ? {} : { key: digest([request.jobId ?? '', name]).slice(0, 32) }) };
  if (hint?.prefix === undefined) return named;
  const chars = typeof hint.prefix === 'number' && Number.isFinite(hint.prefix) ? Math.max(0, Math.floor(hint.prefix)) : 0;
  const system = request.system ?? '';
  const head = request.user.slice(0, chars);
  if (chars === 0 && system === '') return named;
  const tokens = (Buffer.byteLength(system, 'utf8') + Buffer.byteLength(head, 'utf8')) / BYTES_PER_TOKEN;
  if (tokens < (adapter.cacheMinimumTokens?.(model) ?? CACHE_MINIMUM_TOKENS)) return named;
  const images = (request.images ?? []).map((image) => image.data);
  return {
    ...named,
    prefix: chars > 0 ? chars : 'system',
    group: digest([String(connectionId), target.baseUrl, model, system, ...images, head]),
  };
}

/** Resolves with the promise or after `limitMs`, whichever is first, or rejects as cancelled when the signal aborts before both. */
function orCancelled(promise: Promise<void>, limitMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(done, limitMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    void promise.then(done);
  });
}

function streamKey(connection: ResolvedAiConnection & { id: number }, model: string): string {
  return [connection.id, connection.apiType, connection.baseUrl, model].join('\u0000');
}

function elapsed(attempt: Attempt): number {
  return Date.now() - attempt.startedAt.getTime();
}

function cancelled(): AiError {
  return new AiError('cancelled', 'The request was cancelled');
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelled();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'invalid-url';
  }
}
