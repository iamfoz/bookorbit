import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AI_JOB_PAUSE_REASONS,
  type AiDailyHours,
  type AiJobFailureReason,
  type AiJobModels,
  type AiJobPauseReason,
  type AiJobSkipReason,
} from '@bookorbit/types';

import { dailyHoursOpenAt } from '../../common/utils/daily-hours.utils';
import type { AiJobRow, NewAiArtifactRow, NewAiStepTimingRow } from '../../db/schema';
import {
  AiJobFailure,
  AiJobPause,
  AiUnitSkipped,
  slotsOf,
  type AiFeature,
  type AiJobInfo,
  type AiRunContext,
  type AiStep,
  type AiStepContext,
  type AiStepRequest,
  type AiSubject,
  type AiUnit,
} from './ai-feature';
import { artifactPayload } from './ai-artifact-payload';
import { AiFeatureRegistry } from './ai-feature.registry';
import { unitFingerprint, upstreamDigest } from './ai-fingerprint';
import { AiJobActivityService, type AiJobEventData } from './ai-job-activity.service';
import { AiJobChecks } from './ai-job-checks.service';
import { AiJobRepository } from './ai-job.repository';
import { AiJobStepRepository, type CachedUnit, type CacheScope } from './ai-job-step.repository';
import {
  AI_JOBS_FANOUT_LANES_BESIDE_CHAIN,
  AI_JOBS_MIN_COVERAGE,
  AI_JOBS_MISSING_ALLOWANCE,
  AI_JOBS_MISSING_ALLOWANCE_MIN_UNITS,
  AI_JOBS_OVER_ESTIMATE_FACTOR,
  AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS,
  AI_JOBS_STATE_CHECK_MS,
  AI_JOBS_STEP_ORDER,
  AI_JOBS_STORAGE_RETRY_DELAYS_MS,
  AI_JOBS_UNIT_CONCURRENCY,
} from './ai-jobs.constants';
import { stepGates, stepPath, type AiStepOrder } from './ai-step-plan';
import { AiUnitLanes } from './ai-unit-lanes';
import {
  AI_JOBS_PORTS,
  aiErrorCode,
  aiErrorSpent,
  aiProviderMessage,
  type AiJobsPorts,
  type AiResult,
  type AiSlot,
  type AiUsage,
} from './ai-jobs.ports';

export type AiArtifactValues = Omit<NewAiArtifactRow, 'jobId' | 'builtAt' | 'copyOf' | 'origin'>;

/** How long a model step took for the units this run sent itself, saved once the job completes. */
export type AiStepTiming = Omit<NewAiStepTimingRow, 'id' | 'createdAt'>;

export type AiRunOutcome =
  | { kind: 'completed'; artifact: AiArtifactValues; timings: AiStepTiming[] }
  /** `stalled`: the job's own requests ended it `provider-down` before the step that sent them, or one it waited for, finished a unit; the worker counts it. */
  | { kind: 'paused'; reason: AiJobPauseReason; detail: string | null; stalled?: boolean }
  /**
   * `providerMessage`: the provider's own words when it refused a request, for those who manage AI.
   * `safeDetail`: what went wrong in words that carry no SQL or server path, for the job's log.
   */
  | { kind: 'failed'; reason: AiJobFailureReason; detail: string | null; step: string | null; providerMessage?: string; safeDetail?: string }
  /** The allowed hours ended; the job waits in the queue for the next ones. */
  | { kind: 'outside-hours' }
  /** Cancelled, or no longer this worker's: whoever moved the job owns what happens next. */
  | { kind: 'stopped' };

const PAUSE_CODES = new Set<string>(['off', 'slot-empty', 'budget', 'provider-auth', 'model-missing', 'provider-down', 'quota']);
const PROGRESS_EVERY_MS = 1_000;

/** Stops the run without a state change: the job was cancelled or another worker owns it now. */
class AiRunStopped extends Error {
  override readonly name = 'AiRunStopped';
}

/** Ends the run where it is: the feature's allowed hours are over. */
class AiOutsideHours extends Error {
  override readonly name = 'AiOutsideHours';
}

/** The database kept failing a read or write the run depends on, after every retry. */
class AiStorageError extends Error {
  override readonly name = 'AiStorageError';

  constructor(
    readonly action: StorageAction,
    readonly tries: number,
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }

  /** Names the write and the driver's error code, never the query. */
  get summary(): string {
    const code = storageErrorCode(this.cause);
    return `The database failed ${this.tries} times in a row while ${STORAGE_ACTIONS[this.action]}${code ? ` (${code})` : ''}`;
  }
}

const STORAGE_ACTIONS = {
  lookup: 'reading the step cache',
  forget: 'clearing units to ask again',
  save: 'saving a finished unit',
  usage: 'recording usage',
  state: 'checking the job',
  progress: 'saving progress',
} as const;
type StorageAction = keyof typeof STORAGE_ACTIONS;

/** What one unit's requests have used, and whether any went out. */
interface UnitUsage {
  tokens: number;
  costMicros: number | null;
  model: string | null;
  sent: boolean;
}

/**
 * What a step's requests were billed in one run, every attempt of each: the figures that show whether
 * the provider's prompt cache was written and read. Units reused from the step cache send nothing.
 */
export interface StepUsage {
  /** Requests that were answered or billed. */
  calls: number;
  input: number;
  /** Input tokens read from the provider's cache; part of `input`. */
  cached: number;
  /** Input tokens written to the provider's cache; null while no reply has reported any. */
  cacheWrite: number | null;
  output: number;
  reasoning: number;
}

/** A failure inside one step, so the outcome can name it. */
class AiStepError extends Error {
  override readonly name = 'AiStepError';

  constructor(
    readonly step: string,
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

/** A step left its remaining units unstarted because another step ended the run. Never an outcome. */
class AiStepHalted extends Error {
  override readonly name = 'AiStepHalted';
}

/** How a step, or the checks before the step at `index`, ended the run. */
interface StepEnd {
  index: number;
  error: unknown;
}

/**
 * Runs one claimed job: the run-time checks, then each step once the steps it waits for have
 * finished, reusing every unit the step cache already holds under the same fingerprint, then the
 * artifact. It decides the outcome; the worker records it.
 */
@Injectable()
export class AiJobRunner {
  private readonly logger = new Logger(AiJobRunner.name);
  /** How steps are started. A test sets it to compare both orders in one process. */
  stepOrder: AiStepOrder = AI_JOBS_STEP_ORDER;

  constructor(
    private readonly registry: AiFeatureRegistry,
    private readonly jobs: AiJobRepository,
    private readonly steps: AiJobStepRepository,
    private readonly checks: AiJobChecks,
    private readonly activity: AiJobActivityService,
    @Inject(AI_JOBS_PORTS) private readonly ports: AiJobsPorts,
  ) {}

  async run(row: AiJobRow, owner: string, controller: AbortController): Promise<AiRunOutcome> {
    const finished = new FinishedUnits(row, owner, this.jobs, controller.signal);
    const outcome = await this.execute(row, owner, controller, finished).catch((error: unknown) =>
      outcomeOf(error, controller.signal, { finishedAny: finished.any, stalledRuns: row.stalledRuns }),
    );
    await finished.close(outcome);
    return outcome;
  }

  private async execute(row: AiJobRow, owner: string, controller: AbortController, finished: FinishedUnits): Promise<AiRunOutcome> {
    const feature = this.registry.get(row.feature);
    if (!feature) throw new AiJobFailure('error', `No feature ${row.feature} on this server`);
    const { subject } = await this.checks.verify(row, feature);
    const models = await this.prepare(row, owner, feature);
    const providers = (await this.ports.slots.providers?.(feature.id, models)) ?? {};
    const run = new JobRun(row, owner, feature, subject, models, providers, controller, this.jobs, finished, this.stepOrder);
    // A job with no phase yet starts afresh (new, or a person's Try again), so it asks again for the units left out
    // for a cause another try can fix. A run that continues one keeps them: an answer now would change what every
    // later step was given, and their saved units would all be run again.
    if (row.phase === null) await stored('forget', run.signal, () => this.steps.forgetRetryable(feature.id, row.subjectKey));

    const ended = await this.runSteps(run, feature);
    if (ended) return ended;
    return { kind: 'completed', artifact: await this.assemble(run), timings: run.timings };
  }

  /**
   * Starts each step once the steps it waits for have finished, and returns when none is running.
   * The first step to end the run halts the others: they start no further unit, and the units in
   * flight finish and are saved. Every end is collected, and the run ends as one of them by a fixed
   * precedence; null when every step finished.
   */
  private async runSteps(run: JobRun, feature: AiFeature): Promise<AiRunOutcome | null> {
    const gates = stepGates(feature.steps, this.stepOrder);
    const started = new Set<string>();
    const done = new Set<string>();
    const running = new Map<string, Promise<void>>();
    const ends: StepEnd[] = [];
    const end = (index: number, error: unknown) => {
      ends.push({ index, error });
      run.halt();
    };
    const ready = () =>
      run.stopping ? [] : feature.steps.filter((step) => !started.has(step.id) && gates.get(step.id)!.every((id) => done.has(id)));
    for (;;) {
      const first = ready()[0];
      if (first && (started.size === 0 || (await this.mayGoOn(run, feature, (error) => end(feature.steps.indexOf(first), error))))) {
        // Read again: a step that finished during the check may have made more steps ready.
        for (const step of ready()) {
          const index = feature.steps.indexOf(step);
          started.add(step.id);
          const settled = this.runStep(run, step, index)
            .then(() => run.finishStep(step.id))
            .then(
              () => void done.add(step.id),
              (error: unknown) => {
                if (!(error instanceof AiStepHalted)) end(index, error instanceof AiStepError ? error : new AiStepError(step.id, error));
              },
            )
            .finally(() => running.delete(step.id));
          running.set(step.id, settled);
        }
      }
      if (running.size === 0) break;
      await Promise.race(running.values());
    }
    if (ends.length > 0) {
      const progressed = (at: StepEnd) => (at.error instanceof AiStepError ? run.finished.anyOf(stepPath(gates, at.error.step)) : run.finished.any);
      return endOf(ends, run.signal, run.row.stalledRuns, progressed);
    }
    run.throwIfStopped();
    return null;
  }

  /** The checks between steps: the requester and the subject still stand, and the feature is still on. */
  private async mayGoOn(run: JobRun, feature: AiFeature, fail: (error: unknown) => void): Promise<boolean> {
    try {
      await this.checks.verify(run.row, feature);
      if (!(await this.ports.settings.get(feature.id)).enabled) throw new AiJobPause('off');
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  }

  /** The switch, the slots' models (recorded the first time, kept after), their health and the budget. */
  private async prepare(row: AiJobRow, owner: string, feature: AiFeature): Promise<AiJobModels> {
    if (!(await this.ports.settings.get(feature.id)).enabled) throw new AiJobPause('off');
    const slots = slotsOf(feature);
    let models: AiJobModels = row.models ?? {};
    if (slots.some((slot) => !models[slot])) {
      const resolved = await this.ports.slots.resolve(feature.id, slots);
      if (resolved.missing.length > 0) throw new AiJobPause('slot-empty');
      models = { ...models, ...resolved.models };
      if (!(await this.jobs.setModels(row.id, owner, models))) throw new AiRunStopped();
      await this.activity.record(row.id, 'info', null, 'models_recorded', modelSummary(models));
    }
    const health = await this.ports.health.check(feature.id, models);
    if (health) throw new AiJobPause(health);
    const reservation = await this.ports.budget.reserve({ jobId: row.id, feature: feature.id, amount: row.estimate?.cost ?? null });
    if (!reservation.ok) throw new AiJobPause('budget');
    return models;
  }

  /** Joins the lanes before anything is awaited, so every step of a round is known to them before one asks for a lane. */
  private async runStep(run: JobRun, step: AiStep, index: number): Promise<void> {
    run.lanes.enter(step.id, index, step.sequential === true);
    try {
      await this.runUnits(run, step);
    } finally {
      run.lanes.leave(step.id);
    }
  }

  private async runUnits(run: JobRun, step: AiStep): Promise<void> {
    const context = run.context(step);
    const units = step.units(context);
    validateUnits(step, units);
    const upstream = upstreamDigest(step.dependsOn.map((id) => ({ id, data: { results: run.shared(id), skipped: run.skipped(id) } })));
    const model = step.slot ? (run.models[step.slot]?.model ?? null) : null;
    const effort = step.slot ? (run.models[step.slot]?.effort ?? null) : null;
    const provider = step.slot ? (run.providers[step.slot] ?? null) : null;
    const scope: CacheScope = { feature: run.feature.id, subjectKey: run.row.subjectKey, step: step.id };
    const fingerprint = (unit: AiUnit) =>
      unitFingerprint({
        feature: run.feature.id,
        step: step.id,
        version: step.version,
        model,
        generation: run.row.generation,
        upstream,
        own: step.fingerprint(context, unit),
        effort,
        provider,
      });
    const progress = run.progress(step.id, units.length);
    await progress.start();
    const startedAt = Date.now();
    let reused = 0;
    let ran = 0;
    let lanes = 1;
    const allowed = step.optional ? Infinity : allowedMissing(units.length);

    const lane = () => run.lanes.acquire(step.id);
    // A unit that ends the step halts the run at once, not after the step's other units in flight have drained.
    const runUnit = (unit: AiUnit, print: string) =>
      this.runUnit(run, step, unit, print, scope, model, allowed).catch((error: unknown) => {
        run.halt();
        throw error;
      });
    try {
      if (step.sequential) {
        for (const unit of units) {
          run.throwIfStopped();
          if (run.halted) break;
          const print = fingerprint(unit);
          const hit = (await stored('lookup', run.signal, () => this.steps.lookup(scope, [{ unit: unit.id, fingerprint: print }], run.row.id))).get(
            unit.id,
          );
          if (hit) {
            run.apply(step.id, unit.id, hit);
            reused++;
          } else {
            const release = await lane();
            try {
              if (run.stopping) break;
              await runUnit(unit, print);
              ran++;
            } finally {
              release();
            }
          }
          await progress.advance();
        }
      } else {
        const entries = units.map((unit) => ({ unit, fingerprint: fingerprint(unit) }));
        const lookups = entries.map((entry) => ({ unit: entry.unit.id, fingerprint: entry.fingerprint }));
        const hits = await stored('lookup', run.signal, () => this.steps.lookup(scope, lookups, run.row.id));
        for (const [unitId, hit] of hits) run.apply(step.id, unitId, hit);
        reused = hits.size;
        await progress.advance(hits.size);
        const misses = entries.filter((entry) => !hits.has(entry.unit.id));
        lanes = Math.max(1, Math.min(AI_JOBS_UNIT_CONCURRENCY, misses.length));
        await runPool(
          misses,
          AI_JOBS_UNIT_CONCURRENCY,
          () => run.stopping,
          lane,
          async (entry) => {
            await runUnit(entry.unit, entry.fingerprint);
            ran++;
            await progress.advance();
          },
        );
      }
    } catch (error) {
      run.halt();
      await this.reportStopped(run, step, startedAt);
      throw error;
    }
    if (run.signal.aborted || (run.halted && run.results(step.id).size + run.skipped(step.id).size < units.length)) {
      await this.reportStopped(run, step, startedAt);
      run.throwIfStopped();
      throw new AiStepHalted();
    }
    const durationMs = Date.now() - startedAt;

    const finished = run.results(step.id).size;
    const coverage = units.length === 0 ? 1 : finished / units.length;
    if (!step.optional) run.coverage.set(step.id, coverage);
    await progress.finish();
    const counts = { units: units.length, reused, skipped: run.skipped(step.id).size };
    const used = step.slot ? run.usage(step.id) : null;
    await this.activity.record(run.row.id, 'info', step.id, 'step_finished', {
      ...counts,
      coverage: Math.round(coverage * 1000) / 1000,
      ...(used ? usageData(used) : {}),
    });
    this.logger.log(
      `[ai_jobs.step] [end] jobId=${run.row.id} step=${step.id} durationMs=${durationMs} units=${counts.units} reused=${counts.reused} skipped=${counts.skipped}${used ? ` ${usageFields(used)}` : ''} - step finished`,
    );
    if (units.length - finished > allowed) {
      throw new AiStepError(step.id, new AiJobFailure('low-coverage', `Step ${step.id} finished ${finished} of ${units.length} units`));
    }
    const use = step.slot ? run.models[step.slot] : undefined;
    if (use && ran > 0) {
      run.timings.push({
        feature: run.feature.id,
        step: step.id,
        connectionId: use.connectionId,
        model: use.model,
        effort: use.effort ?? null,
        units: ran,
        lanes,
        durationMs,
        jobId: run.row.id,
      });
    }
  }

  /**
   * A step that ends before its last unit has still been billed for the requests it sent. A run that
   * continues the job reports only its own, so these are put on record here, also when a person
   * paused the job or another run took it: the log only gains a line.
   */
  private async reportStopped(run: JobRun, step: AiStep, startedAt: number): Promise<void> {
    const used = run.usage(step.id);
    if (used.calls === 0) return;
    await this.activity.record(run.row.id, 'info', step.id, 'step_stopped', usageData(used));
    this.logger.log(
      `[ai_jobs.step] [end] jobId=${run.row.id} step=${step.id} durationMs=${Date.now() - startedAt} finished=false ${usageFields(used)} - step stopped before its last unit`,
    );
  }

  /** `allowed`: how many units the step may miss, which bounds how many a provider may refuse as bad requests. */
  private async runUnit(
    run: JobRun,
    step: AiStep,
    unit: AiUnit,
    fingerprint: string,
    scope: CacheScope,
    model: string | null,
    allowed: number,
  ): Promise<void> {
    const usage: UnitUsage = { tokens: 0, costMicros: null, model, sent: false };
    const context: AiStepContext = {
      ...run.context(step),
      step: step.id,
      model,
      complete: (request) => this.request(run, step, request, usage),
    };
    let value: CachedUnit;
    try {
      value = { outcome: 'ok', result: await step.run(context, unit) };
    } catch (error) {
      const skip = skipOf(error);
      if (!skip || run.signal.aborted) throw error;
      // One unit the provider will not take is left out; more of them than the step may miss is the job's own fault.
      if (skip.code === 'bad-request' && run.countBadRequest(step.id) > allowed) throw error;
      value = { outcome: 'skipped', reason: skip.reason, ...(skip.transient ? { retry: true as const } : {}) };
      const providerMessage = aiProviderMessage(error);
      await this.activity.record(run.row.id, 'warn', step.id, 'unit_skipped', {
        unit: unit.id,
        reason: skip.code,
        ...(providerMessage ? { providerMessage } : {}),
      });
    }
    const saved = {
      unit: unit.id,
      fingerprint,
      generation: run.row.generation,
      value,
      model: usage.model,
      tokens: usage.tokens,
      costMicros: usage.costMicros,
      jobId: run.row.id,
    };
    await stored('save', run.signal, () => this.steps.save(scope, saved));
    run.apply(step.id, unit.id, value);
    if (step.slot && value.outcome === 'ok') run.finished.add(step.id);
  }

  private async request(run: JobRun, step: AiStep, request: AiStepRequest, usage: UnitUsage): Promise<AiResult> {
    if (!step.slot) throw new Error(`Step ${step.id} runs code only and cannot send requests`);
    await run.ensureStillRunning();
    if (run.overCap()) throw new AiJobPause('over-estimate');
    let result: AiResult;
    try {
      result = await this.ports.client.complete({
        ...request,
        feature: run.feature.id,
        slot: step.slot,
        jobId: run.row.id,
        step: step.id,
        signal: run.signal,
        beforeSend: () => this.beforeSend(run, usage),
        use: run.models[step.slot],
      });
    } catch (error) {
      const spent = aiErrorSpent(error);
      if (spent) await this.count(run, step.id, usage, spent);
      throw error;
    }
    usage.model = result.model || usage.model;
    await this.count(run, step.id, usage, result.usage);
    if (result.finish === 'refused' || result.finish === 'filtered') throw new AiUnitSkipped(result.finish);
    return result;
  }

  /**
   * Outside the allowed hours a unit that has sent nothing yet is left for the next ones. One already
   * under way sends the rest, so a unit of many requests gets done however short the hours are.
   */
  private async beforeSend(run: JobRun, usage: UnitUsage): Promise<void> {
    if (!usage.sent && dailyHoursOpenAt(await this.allowedHours(run))) throw new AiOutsideHours();
    usage.sent = true;
  }

  private async allowedHours(run: JobRun): Promise<AiDailyHours | null> {
    const now = Date.now();
    if (!run.hours || now - run.hours.readAt >= AI_JOBS_STATE_CHECK_MS) {
      const { allowedHours } = await this.ports.settings.get(run.feature.id);
      run.hours = { readAt: now, value: allowedHours };
    }
    return run.hours.value;
  }

  /** Adds what a request was billed to the unit, its step, the job and the over-estimate cap. */
  private async count(run: JobRun, step: string, usage: UnitUsage, spent: AiUsage): Promise<void> {
    run.addUsage(step, spent);
    const tokens = spent.input + spent.output + (spent.reasoning ?? 0);
    const costMicros = spent.cost == null ? null : Math.round(spent.cost * 1_000_000);
    usage.tokens += tokens;
    if (costMicros != null) usage.costMicros = (usage.costMicros ?? 0) + costMicros;
    run.spend(costMicros);
    await stored('usage', run.signal, () => this.jobs.addUsage(run.row.id, tokens, costMicros));
  }

  private async assemble(run: JobRun): Promise<AiArtifactValues> {
    const format = run.feature.formats[run.feature.formats.length - 1]!;
    const coverage = Math.min(1, ...run.coverage.values());
    const artifact = await run.feature.assemble({ ...run.context(), coverage, format });
    run.throwIfStopped();
    return {
      feature: run.feature.id,
      subjectKey: run.row.subjectKey,
      format,
      pipeline: run.feature.pipeline,
      generation: run.row.generation,
      ...artifactPayload(artifact),
      coverage,
      models: run.models,
      costMicros: run.costMicros,
    };
  }
}

/** The units of model steps a run answers itself, rather than reuses from the cache or leaves out, by step. */
class FinishedUnits {
  private readonly steps = new Set<string>();

  constructor(
    private readonly row: AiJobRow,
    private readonly owner: string,
    private readonly jobs: AiJobRepository,
    private readonly signal: AbortSignal,
  ) {}

  get any(): boolean {
    return this.steps.size > 0;
  }

  anyOf(steps: readonly string[]): boolean {
    return steps.some((step) => this.steps.has(step));
  }

  add(step: string): void {
    this.steps.add(step);
  }

  /**
   * A run that answered a unit and did not end stalled shows the job is moving again, so its
   * stalled-run count starts over. Decided once the run has ended: a step can stall beside others
   * that still answer.
   */
  async close(outcome: AiRunOutcome): Promise<void> {
    const moving = outcome.kind === 'outside-hours' || (outcome.kind === 'paused' && !outcome.stalled);
    if (!moving || !this.any || this.row.stalledRuns === 0) return;
    // A count left standing only brings the give-up one run nearer, so a failed write does not change the outcome.
    await stored('state', this.signal, () => this.jobs.clearStalledRuns(this.row.id, this.owner)).catch(() => undefined);
  }
}

/** One run's in-memory state: the results so far, spending, and whether it still owns the job. */
class JobRun {
  readonly coverage = new Map<string, number>();
  readonly timings: AiStepTiming[] = [];
  private readonly ok = new Map<string, Map<string, unknown>>();
  private readonly left = new Map<string, Map<string, AiJobSkipReason>>();
  private readonly badRequests = new Map<string, number>();
  private readonly counts = new Map<string, { done: number; total: number }>();
  private readonly finishedSteps = new Set<string>();
  private readonly usages = new Map<string, StepUsage>();
  private readonly sharedResults = new Map<string, ReadonlyMap<string, unknown>>();
  private readonly gates: Map<string, string[]> | null;
  private writing: Promise<void> = Promise.resolve();
  private lastStateCheck = 0;
  readonly lanes = new AiUnitLanes(AI_JOBS_UNIT_CONCURRENCY, AI_JOBS_FANOUT_LANES_BESIDE_CHAIN);
  /** Another step ended the run: no step starts and no further unit does, while the units in flight finish. */
  halted = false;
  /** The feature's allowed hours as last read. */
  hours: { readAt: number; value: AiDailyHours | null } | null = null;
  costMicros: number | null;

  constructor(
    readonly row: AiJobRow,
    readonly owner: string,
    readonly feature: AiFeature,
    readonly subject: AiSubject,
    readonly models: AiJobModels,
    readonly providers: Partial<Record<AiSlot, string>>,
    private readonly controller: AbortController,
    private readonly jobs: AiJobRepository,
    readonly finished: FinishedUnits,
    order: AiStepOrder,
  ) {
    this.costMicros = row.costMicros;
    this.gates = order === 'dependency' ? stepGates(feature.steps, order) : null;
    this.signal.addEventListener('abort', () => this.lanes.stop(), { once: true });
  }

  halt(): void {
    this.halted = true;
    this.lanes.stop();
  }

  get stopping(): boolean {
    return this.halted || this.signal.aborted;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * What a step, or the assembly when none is given, can read. Steps started by dependency run
   * beside steps they do not wait for, so a step is refused the results of one it does not wait
   * for instead of reading whatever that step has finished so far.
   */
  context(step?: AiStep): AiRunContext {
    const open = step && this.gates ? new Set([step.id, ...(this.gates.get(step.id) ?? [])]) : null;
    const reads = (stepId: string) => {
      if (open && !open.has(stepId)) throw new AiJobFailure('error', `Step ${step!.id} reads step ${stepId}, which it does not depend on`);
      return stepId;
    };
    const info: AiJobInfo = {
      id: this.row.id,
      feature: this.row.feature,
      kind: this.row.kind as AiJobInfo['kind'],
      subjectKey: this.row.subjectKey,
      subjectRef: this.row.subjectRef,
      generation: this.row.generation,
      models: this.models,
    };
    return {
      job: info,
      subject: this.subject,
      results: (stepId) => (step && stepId !== step.id ? this.shared(reads(stepId)) : this.results(reads(stepId))),
      skipped: (stepId) => this.skipped(reads(stepId)),
      signal: this.signal,
    };
  }

  results(stepId: string): ReadonlyMap<string, unknown> {
    return this.ok.get(stepId) ?? new Map();
  }

  /** A step's results as the steps that depend on it read them, the same objects on every read. */
  shared(stepId: string): ReadonlyMap<string, unknown> {
    const step = this.feature.steps.find((item) => item.id === stepId);
    if (!step?.shared) return this.results(stepId);
    let shared = this.sharedResults.get(stepId);
    if (!shared) {
      shared = new Map([...this.results(stepId)].map(([unit, result]) => [unit, step.shared!(result)]));
      this.sharedResults.set(stepId, shared);
    }
    return shared;
  }

  skipped(stepId: string): ReadonlyMap<string, AiJobSkipReason> {
    return this.left.get(stepId) ?? new Map();
  }

  apply(stepId: string, unitId: string, value: CachedUnit): void {
    if (value.outcome === 'ok') {
      if (!this.ok.has(stepId)) this.ok.set(stepId, new Map());
      this.ok.get(stepId)!.set(unitId, value.result);
      this.sharedResults.delete(stepId);
    } else {
      if (!this.left.has(stepId)) this.left.set(stepId, new Map());
      this.left.get(stepId)!.set(unitId, value.reason);
    }
  }

  /** How many units of the step the provider has refused as bad requests in this run, this one included. */
  countBadRequest(stepId: string): number {
    const count = (this.badRequests.get(stepId) ?? 0) + 1;
    this.badRequests.set(stepId, count);
    return count;
  }

  usage(stepId: string): StepUsage {
    let usage = this.usages.get(stepId);
    if (!usage) this.usages.set(stepId, (usage = { calls: 0, input: 0, cached: 0, cacheWrite: null, output: 0, reasoning: 0 }));
    return usage;
  }

  addUsage(stepId: string, spent: AiUsage): void {
    const usage = this.usage(stepId);
    usage.calls += 1;
    usage.input += spent.input;
    usage.cached += spent.cached ?? 0;
    if (spent.cacheWrite !== undefined) usage.cacheWrite = (usage.cacheWrite ?? 0) + spent.cacheWrite;
    usage.output += spent.output;
    usage.reasoning += spent.reasoning ?? 0;
  }

  spend(costMicros: number | null): void {
    if (costMicros != null) this.costMicros = (this.costMicros ?? 0) + costMicros;
  }

  /** Spent past the cap: three times the estimate, raised once more for each Continue. */
  overCap(): boolean {
    const estimate = this.row.estimate?.cost;
    if (estimate == null || estimate <= 0 || this.costMicros == null) return false;
    const cap = estimate * 1_000_000 * AI_JOBS_OVER_ESTIMATE_FACTOR * (this.row.capRaises + 1);
    return this.costMicros >= cap;
  }

  throwIfStopped(): void {
    if (this.signal.aborted) throw new AiRunStopped();
  }

  /** Before a request: a cancel from any server ends the job at its next request. */
  async ensureStillRunning(): Promise<void> {
    this.throwIfStopped();
    const now = Date.now();
    if (now - this.lastStateCheck < AI_JOBS_STATE_CHECK_MS) return;
    this.lastStateCheck = now;
    if (!(await stored('state', this.signal, () => this.jobs.isRunningFor(this.row.id, this.owner)))) {
      this.controller.abort();
      throw new AiRunStopped();
    }
  }

  /**
   * The job shows one step at a time: the first in declared order that has not finished, with that
   * step's own counts. A step running beside it counts in memory and is shown once every step
   * before it has finished, so the phase only moves forward and its counts only up.
   */
  progress(step: string, total: number) {
    const counts = { done: 0, total };
    this.counts.set(step, counts);
    let savedAt = 0;
    const save = async (force: boolean) => {
      if (this.shown() !== step) return;
      const now = Date.now();
      if (!force && now - savedAt < PROGRESS_EVERY_MS) return;
      savedAt = now;
      await this.saveProgress();
    };
    return {
      start: () => save(true),
      advance: async (by = 1) => {
        counts.done += by;
        await save(false);
      },
      finish: () => save(true),
    };
  }

  /**
   * Moves the shown step on, and shows the next one at once when it is already under way. When
   * the steps after this one all finished beside it, the job is left showing the last of them.
   */
  async finishStep(step: string): Promise<void> {
    this.finishedSteps.add(step);
    const next = this.shown();
    const last = this.feature.steps[this.feature.steps.length - 1]!.id;
    if (next === undefined ? last !== step : this.counts.has(next)) await this.saveProgress();
  }

  private shown(): string | undefined {
    return this.feature.steps.find((step) => !this.finishedSteps.has(step.id))?.id;
  }

  /** One write at a time, each with the shown step's counts as they are when it goes out. */
  private saveProgress(): Promise<void> {
    const write = async () => {
      const phase = this.shown() ?? this.feature.steps[this.feature.steps.length - 1]!.id;
      const counts = this.counts.get(phase);
      if (!counts) return;
      await stored('progress', this.signal, () => this.jobs.setProgress(this.row.id, this.owner, { phase, done: counts.done, total: counts.total }));
    };
    const next = this.writing.then(write, write);
    this.writing = next;
    return next;
  }
}

/**
 * Runs up to `limit` items at once, each in a lane of the job. After the first failure, or once the
 * run is stopping, no new item starts, and the ones in flight finish, so what they cost is saved
 * rather than thrown away.
 */
async function runPool<T>(
  items: readonly T[],
  limit: number,
  stopping: () => boolean,
  acquire: () => Promise<() => void>,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const failures: unknown[] = [];
  const idle = () => failures.length > 0 || stopping() || next >= items.length;
  const lane = async () => {
    while (!idle()) {
      const release = await acquire();
      try {
        if (idle()) break;
        await work(items[next++]!);
      } catch (error) {
        failures.push(error);
      } finally {
        release();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (failures.length > 0) throw failures[0];
}

function validateUnits(step: AiStep, units: readonly AiUnit[]): void {
  const ids = new Set<string>();
  for (const unit of units) {
    if (unit.id.length === 0 || unit.id.length > 64)
      throw new AiJobFailure('error', `Step ${step.id} produced a unit id of ${unit.id.length} characters`);
    if (ids.has(unit.id)) throw new AiJobFailure('error', `Step ${step.id} produced unit ${unit.id} twice`);
    ids.add(unit.id);
  }
}

/**
 * How many of a step's units may be missing before it fails the job: the share below the minimum
 * coverage, and never fewer than the fixed allowance once the step is large enough to have one.
 */
export function allowedMissing(units: number): number {
  const byShare = units - Math.ceil(units * AI_JOBS_MIN_COVERAGE - 1e-9);
  return Math.max(byShare, units >= AI_JOBS_MISSING_ALLOWANCE_MIN_UNITS ? AI_JOBS_MISSING_ALLOWANCE : 0);
}

/** Why a unit is left out, as the log names it, and whether another run may get an answer for it. */
interface UnitSkip {
  reason: AiJobSkipReason;
  code: AiJobSkipReason | 'bad-request';
  transient: boolean;
}

/**
 * A step that leaves a unit out itself has decided another try would not help, except for a reply
 * it could not read, which varies from one try to the next. A client error that reaches the runner
 * is one request's failure (a timeout reads as `too-long`), so a job that starts afresh asks again.
 */
function skipOf(error: unknown): UnitSkip | null {
  if (error instanceof AiUnitSkipped) return { reason: error.reason, code: error.reason, transient: error.reason === 'invalid-json' };
  const code = aiErrorCode(error);
  if (code === 'invalid-json' || code === 'too-long') return { reason: code, code, transient: true };
  if (code === 'bad-request') return { reason: 'refused', code, transient: true };
  return null;
}

/** Runs a database read or write, again after each wait when it throws, so a dropped connection does not fail the job. */
async function stored<T>(action: StorageAction, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const wait = AI_JOBS_STORAGE_RETRY_DELAYS_MS[attempt];
      if (wait === undefined || signal.aborted) throw new AiStorageError(action, attempt + 1, error);
      await sleep(wait, signal);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** The driver's or the system's error code (`ECONNRESET`, `57014`), wherever the query builder wrapped it. */
function storageErrorCode(error: unknown): string | null {
  for (let at: unknown = error, depth = 0; at instanceof Error && depth < 4; at = at.cause, depth++) {
    const code = (at as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Za-z0-9_]{1,24}$/.test(code)) return code;
  }
  return null;
}

function usageData(used: StepUsage): AiJobEventData {
  return {
    calls: used.calls,
    inputTokens: used.input,
    cachedTokens: used.cached,
    cacheWriteTokens: used.cacheWrite,
    outputTokens: used.output,
    reasoningTokens: used.reasoning,
  };
}

/** The same figures for the log; a provider that reports no cache writes reads `unreported`, not 0. */
function usageFields(used: StepUsage): string {
  return `calls=${used.calls} inputTokens=${used.input} cachedTokens=${used.cached} cacheWriteTokens=${used.cacheWrite ?? 'unreported'} outputTokens=${used.output} reasoningTokens=${used.reasoning}`;
}

function modelSummary(models: AiJobModels): Record<string, string | number | null> {
  return Object.fromEntries(Object.entries(models).map(([slot, value]) => [slot, value?.model ?? null]));
}

/** Pauses in the order one outranks another when several steps end a run together. */
const PAUSE_PRECEDENCE: readonly AiJobPauseReason[] = [
  'off',
  'over-estimate',
  'budget',
  'slot-empty',
  'user',
  'provider-auth',
  'model-missing',
  'quota',
  'provider-down',
];

/**
 * Steps running side by side can end a run in more than one way, and which came first is a matter
 * of timing, so the run ends as the one that ranks first. A stop: the job is no longer this run's
 * to record. Then a failure: it is final and a resumed run would meet it again, since the units
 * behind it are cached. Then a pause, the causes that hold the whole job (the switch, the spending
 * cap, the budget, an empty slot) before the provider's, a used-up quota before an outage because
 * it waits longer. Last the allowed hours, which only put the job back in the queue. Between two
 * of a rank, the earlier declared step. An outage ranks as the pause it is even on the run that
 * would give up on it, so giving up never overrides another step's reason to wait.
 */
function endRank(outcome: AiRunOutcome): number {
  if (outcome.kind === 'stopped') return 0;
  if (outcome.kind === 'failed') return 1;
  if (outcome.kind === 'paused') {
    const at = PAUSE_PRECEDENCE.indexOf(outcome.reason);
    return 2 + (at < 0 ? AI_JOB_PAUSE_REASONS.length : at);
  }
  return 3 + AI_JOB_PAUSE_REASONS.length;
}

/**
 * The one outcome of a run its steps ended. The run is stalled when no step whose own request met
 * the outage answered a unit in this run, itself or a step it waited for: steps that only ran
 * beside it do not count, or a step that fails every time would never be given up on while they
 * still have units to answer.
 */
function endOf(ends: readonly StepEnd[], signal: AbortSignal, stalledRuns: number, progressed: (end: StepEnd) => boolean): AiRunOutcome {
  const ranked = ends.map((end) => ({ end, rank: endRank(outcomeOf(end.error, signal, { finishedAny: true, stalledRuns })) }));
  ranked.sort((a, b) => a.rank - b.rank || a.end.index - b.end.index);
  const outages = ends.filter((end) => {
    const alone = outcomeOf(end.error, signal, { finishedAny: false, stalledRuns: 0 });
    return alone.kind === 'paused' && alone.stalled === true;
  });
  return outcomeOf(ranked[0]!.end.error, signal, { finishedAny: outages.some(progressed), stalledRuns });
}

/**
 * What a run that threw ends as. A `provider-down` from the job's own requests, rather than from the
 * check before them, after no model step finished a unit is a stalled run: the provider may pass its
 * connection test yet fail this job's work, so enough of them in a row fail the job instead of letting
 * it pause and resume without end.
 */
function outcomeOf(error: unknown, signal: AbortSignal, progress: { finishedAny: boolean; stalledRuns: number }): AiRunOutcome {
  const step = error instanceof AiStepError ? error.step : null;
  const cause = error instanceof AiStepError ? error.cause : error;
  if (cause instanceof AiRunStopped) return { kind: 'stopped' };
  if (cause instanceof AiOutsideHours) return { kind: 'outside-hours' };
  if (cause instanceof AiJobPause) return { kind: 'paused', reason: cause.reason, detail: cause.message };
  if (cause instanceof AiJobFailure) return { kind: 'failed', reason: cause.reason, detail: cause.message, step };
  const code = aiErrorCode(cause);
  if (code === 'cancelled' || (signal.aborted && code !== null)) return { kind: 'stopped' };
  if (code === 'provider-down' && !progress.finishedAny) {
    const stalledRuns = progress.stalledRuns + 1;
    if (stalledRuns >= AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS) {
      return { kind: 'failed', reason: 'provider-down', detail: `The provider failed this job's requests on ${stalledRuns} runs in a row`, step };
    }
    return { kind: 'paused', reason: 'provider-down', detail: cause instanceof Error ? cause.message : null, stalled: true };
  }
  if (code && PAUSE_CODES.has(code))
    return { kind: 'paused', reason: code as AiJobPauseReason, detail: cause instanceof Error ? cause.message : null };
  if (signal.aborted) return { kind: 'stopped' };
  const providerMessage = aiProviderMessage(cause);
  return {
    kind: 'failed',
    reason: 'error',
    detail: cause instanceof Error ? cause.message : String(cause),
    step,
    ...(providerMessage ? { providerMessage } : {}),
    ...(cause instanceof AiStorageError ? { safeDetail: cause.summary } : {}),
  };
}
