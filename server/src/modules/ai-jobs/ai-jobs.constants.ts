export const AI_JOBS_LEASE_MS = 2 * 60_000;
export const AI_JOBS_RENEW_MS = 30_000;
export const AI_JOBS_DISPATCH_INTERVAL_MS = 2_000;
export const AI_JOBS_RECOVERY_INTERVAL_MS = 30_000;
export const AI_JOBS_HOUSEKEEPING_INTERVAL_MS = 60_000;
export const AI_JOBS_SWEEP_INTERVAL_MS = 6 * 60 * 60_000;

/** A job that keeps losing its lease (it takes its server down, say) fails instead of looping. */
export const AI_JOBS_MAX_ATTEMPTS = 5;

/** Units of one job in flight at once, across the steps running at the time. The connection's limiter bounds actual requests. */
export const AI_JOBS_UNIT_CONCURRENCY = 12;

/**
 * Units a parallel step keeps in flight while a step that chains its units runs beside it. The
 * connection serves a job's requests first come first served, so this is how many of them a chain's
 * next request can find ahead of it.
 */
export const AI_JOBS_FANOUT_LANES_BESIDE_CHAIN = 2;

/**
 * `dependency` starts every step whose dependencies have finished, so independent steps run side by
 * side. `serial` runs the steps one after another in their declared order, as the engine did before.
 */
export const AI_JOBS_STEP_ORDER: 'dependency' | 'serial' = 'dependency';

/** How often a running job re-reads its own row and its allowed hours before a request, to notice a cancel or a change. */
export const AI_JOBS_STATE_CHECK_MS = 1_000;

/** Below this share of finished units, a step fails the job with `low-coverage`. */
export const AI_JOBS_MIN_COVERAGE = 0.9;

/**
 * A step of at least `AI_JOBS_MISSING_ALLOWANCE_MIN_UNITS` units may always miss this many, so one
 * unit left out does not fail a short book whose steps have fewer than ten units.
 */
export const AI_JOBS_MISSING_ALLOWANCE = 1;
export const AI_JOBS_MISSING_ALLOWANCE_MIN_UNITS = 3;

/** The waits between tries of a database read or write a run depends on, before it gives up. */
export const AI_JOBS_STORAGE_RETRY_DELAYS_MS: readonly number[] = [250, 1_000, 3_000];

/** A unit whose reply is still cut short at this many characters of input is left out as `too-long`. */
export const AI_JOBS_SPLIT_FLOOR_CHARS = 1_000;

/** A build pauses `over-estimate` once it has spent this many times its estimate. */
export const AI_JOBS_OVER_ESTIMATE_FACTOR = 3;

/** A job paused `provider-down` this long fails. */
export const AI_JOBS_PROVIDER_DOWN_GIVE_UP_MS = 24 * 60 * 60_000;

/**
 * A job whose runs end `provider-down` from its own requests this many times in a row fails, when in
 * none of them the model step that met the outage, or a step it waited for, finished a unit: the
 * provider passes its connection test but cannot do this job's work.
 */
export const AI_JOBS_PROVIDER_DOWN_GIVE_UP_RUNS = 3;

/**
 * A job waiting on a used-up quota fails once the quota has stayed used up this long: long enough
 * for a monthly allowance when the provider said when it resets, and for a weekly one when it did not.
 */
export const AI_JOBS_QUOTA_GIVE_UP_MS = 35 * 24 * 60 * 60_000;
export const AI_JOBS_QUOTA_UNKNOWN_GIVE_UP_MS = 8 * 24 * 60 * 60_000;

/** Failed jobs leave status after this long. */
export const AI_JOBS_FAILED_VISIBLE_MS = 30 * 24 * 60 * 60_000;

/** Cached units no current artifact or unfinished job uses are removed after this long unused. */
export const AI_JOBS_STEP_CACHE_TTL_MS = 30 * 24 * 60 * 60_000;

export const AI_JOBS_EVENTS_PER_JOB = 300;
export const AI_JOBS_EVENTS_PAGE = 500;
