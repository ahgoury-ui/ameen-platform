/**
 * Retention: a schedule per tenant that says how many days each kind of data is kept, and the
 * purge that enforces it. With no schedule nothing is removed. The purge runs as a job, once a day
 * by default, and reports what it removed on the ledger.
 */
import {
  ErrorCodes,
  PlatformError,
  isPlatformError,
  isoTimestamp,
  systemClock,
  type ActorRef,
  type AuditLedgerPort,
  type Clock,
  type IsoTimestamp,
  type JsonObject,
  type LeasedJob,
  type StoragePort,
  type TenantScope,
} from '@ameen/kernel';
import { checkActor, checkName, checkTime, invalid, iso } from './checks.js';
import { isPlainRecord } from './format.js';
import { STATE_NAMESPACE } from './targets.js';

export const PURGE_QUEUE = 'trust.purge';
const SCHEDULE_KEY = 'retention.schedule';
const DAY_MS = 86_400_000;
const MAX_DAYS = 36_500;
const MIN_INTERVAL_MS = 60_000;

/** Something that holds data with a lifetime. Trust supplies the ledger, consent records, closed requests and finished jobs; other packages add theirs. */
export interface RetentionTarget {
  readonly name: string;
  /** Removes what is older than `before` and returns how many items went. Must be safe to repeat. */
  purge(scope: TenantScope, before: IsoTimestamp): Promise<number>;
}

export interface RetentionSchedule {
  /** Grows by 1 with every change. */
  readonly version: number;
  /** Days to keep, by target name. A target without a rule is kept without limit. */
  readonly rules: Readonly<Record<string, number>>;
  readonly updatedAt: IsoTimestamp;
  readonly updatedBy: ActorRef;
}

export interface RetentionRun {
  /** False when the tenant has no schedule: nothing was looked at. */
  readonly ran: boolean;
  readonly scheduleVersion?: number;
  readonly removed: Readonly<Record<string, number>>;
  /** Targets whose purge failed, with the error code. The others still ran. */
  readonly failed: Readonly<Record<string, string>>;
}

export interface Retention {
  targetNames(): readonly string[];
  getSchedule(scope: TenantScope): Promise<RetentionSchedule | undefined>;
  /** With `ifVersion` (0: none yet), only while that is the version in force; `conflict` otherwise. */
  setSchedule(scope: TenantScope, rules: Readonly<Record<string, number>>, actor: ActorRef, options?: { readonly ifVersion?: number }): Promise<RetentionSchedule>;
  /** Applies the schedule now. */
  run(scope: TenantScope): Promise<RetentionRun>;
  /** Queues a purge for `runAt` (now when absent). At most one is queued per tenant and interval. */
  schedulePurge(scope: TenantScope, options?: { readonly runAt?: IsoTimestamp }): Promise<string>;
  /** For the worker that leased a job from `PURGE_QUEUE`: runs the purge, queues the next one and settles the job. */
  handlePurgeJob(scope: TenantScope, job: LeasedJob): Promise<RetentionRun>;
}

export interface RetentionOptions {
  readonly storage: StoragePort;
  readonly ledger: AuditLedgerPort;
  /** Run in this order. Put the ledger last, so that the report of a run is not older than what it reports. */
  readonly targets: readonly RetentionTarget[];
  readonly clock?: Clock;
  /** Time between two purge jobs. Default one day. */
  readonly intervalMs?: number;
  /** How long after a failed run the job is tried again. Default one hour. */
  readonly retryMs?: number;
}

const SYSTEM: ActorRef = { kind: 'system', id: 'trust.retention' };

class RetentionRuns implements Retention {
  readonly #storage: StoragePort;
  readonly #ledger: AuditLedgerPort;
  readonly #targets: ReadonlyMap<string, RetentionTarget>;
  readonly #clock: Clock;
  readonly #intervalMs: number;
  readonly #retryMs: number;

  constructor(options: RetentionOptions) {
    this.#storage = options.storage;
    this.#ledger = options.ledger;
    this.#targets = new Map(options.targets.map((target) => [checkName(target.name, 'retention target'), target]));
    if (this.#targets.size !== options.targets.length) throw invalid('two retention targets have the same name');
    this.#clock = options.clock ?? systemClock;
    this.#intervalMs = options.intervalMs ?? DAY_MS;
    this.#retryMs = options.retryMs ?? 3_600_000;
    for (const ms of [this.#intervalMs, this.#retryMs]) {
      if (!Number.isSafeInteger(ms) || ms < MIN_INTERVAL_MS) throw invalid('the purge interval and the retry delay are whole milliseconds, one minute or more');
    }
  }

  targetNames(): readonly string[] {
    return [...this.#targets.keys()];
  }

  async getSchedule(scope: TenantScope): Promise<RetentionSchedule | undefined> {
    const entry = await this.#storage.kv.get<JsonObject>(scope, STATE_NAMESPACE, SCHEDULE_KEY);
    return entry && ({ ...entry.value, version: entry.version } as unknown as RetentionSchedule);
  }

  async setSchedule(scope: TenantScope, rules: Readonly<Record<string, number>>, actor: ActorRef, options: { readonly ifVersion?: number } = {}): Promise<RetentionSchedule> {
    if (!isPlainRecord(rules)) throw invalid('retention rules are an object of days by target');
    for (const [name, days] of Object.entries(rules)) {
      if (!this.#targets.has(name)) throw invalid(`there is no retention target named ${name.slice(0, 64)}`);
      if (!Number.isSafeInteger(days) || days < 1 || days > MAX_DAYS) throw invalid(`the days to keep ${name} must be a whole number from 1 to ${MAX_DAYS}`);
    }
    const updatedBy = checkActor(actor);
    const current = await this.#storage.kv.get(scope, STATE_NAMESPACE, SCHEDULE_KEY);
    const basedOn = current?.version ?? 0;
    if (options.ifVersion !== undefined && options.ifVersion !== basedOn) throw new PlatformError(ErrorCodes.CONFLICT, 'the retention schedule changed meanwhile');
    const updatedAt = isoTimestamp(this.#clock);
    await this.#ledger.append(scope, { type: 'retention.schedule.changed', actor: updatedBy, subject: 'retention:schedule', data: { rules, basedOn }, occurredAt: updatedAt });
    const stored = { rules: { ...rules }, updatedAt, updatedBy: updatedBy as unknown as JsonObject };
    const version = await this.#storage.kv.set(scope, STATE_NAMESPACE, SCHEDULE_KEY, stored, { ifVersion: basedOn });
    return { version, rules: stored.rules, updatedAt, updatedBy };
  }

  async run(scope: TenantScope): Promise<RetentionRun> {
    const schedule = await this.getSchedule(scope);
    if (!schedule) return { ran: false, removed: {}, failed: {} };
    const now = this.#clock.now();
    const removed: Record<string, number> = {};
    const failed: Record<string, string> = {};
    // Recorded before anything is removed: when the ledger cannot be written, nothing is deleted without a record.
    const starting = { scheduleVersion: schedule.version, rules: schedule.rules };
    await this.#ledger.append(scope, { type: 'retention.started', actor: SYSTEM, subject: 'retention:schedule', data: starting, occurredAt: isoTimestamp(this.#clock) });
    for (const [name, target] of this.#targets) {
      const days = schedule.rules[name];
      if (days === undefined) continue;
      try {
        removed[name] = await target.purge(scope, iso(now - days * DAY_MS));
      } catch (error) {
        failed[name] = isPlatformError(error) ? error.code : ErrorCodes.INTERNAL;
      }
    }
    const data = { scheduleVersion: schedule.version, removed, failed };
    await this.#ledger.append(scope, { type: 'retention.purged', actor: SYSTEM, subject: 'retention:schedule', data, occurredAt: isoTimestamp(this.#clock) });
    return { ran: true, scheduleVersion: schedule.version, removed, failed };
  }

  schedulePurge(scope: TenantScope, options: { readonly runAt?: IsoTimestamp } = {}): Promise<string> {
    const at = options.runAt === undefined ? this.#clock.now() : checkTime(options.runAt, 'runAt');
    const runAt = iso(at);
    // One job per interval: the key is the interval the time falls in, so the job after this one always has another key.
    return this.#storage.jobs.enqueue(scope, { queue: PURGE_QUEUE, payload: {}, runAt, dedupeKey: `purge:${this.#intervalMs}:${Math.floor(at / this.#intervalMs)}` });
  }

  async handlePurgeJob(scope: TenantScope, job: LeasedJob): Promise<RetentionRun> {
    if (job.queue !== PURGE_QUEUE) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'this is not a purge job');
    const { jobs } = this.#storage;
    const now = this.#clock.now();
    let result: RetentionRun;
    try {
      result = await this.run(scope);
    } catch (error) {
      await jobs.fail(scope, job, { error: isPlatformError(error) ? error.code : ErrorCodes.INTERNAL, retryAt: iso(now + this.#retryMs) });
      throw error;
    }
    const names = Object.keys(result.failed);
    if (names.length > 0) {
      await jobs.fail(scope, job, { error: `purge failed for ${names.join(', ')}`, retryAt: iso(now + this.#retryMs) });
      return result;
    }
    // The next run is queued before this one is settled, so a crash in between loses nothing.
    await this.schedulePurge(scope, { runAt: iso(now + this.#intervalMs) });
    await jobs.complete(scope, job);
    return result;
  }
}

export function createRetention(options: RetentionOptions): Retention {
  return new RetentionRuns(options);
}
