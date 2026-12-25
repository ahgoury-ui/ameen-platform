/**
 * Records that are written after the answer has gone out. A refused request that brought no valid
 * credential is answered at once, whoever it named: writing its record first would make the answer
 * take as long as the ledger of the tenant it named, and so tell which tenants exist.
 *
 * The records wait in a bounded line and are written one at a time, so that a flood of refusals
 * puts at most one write in front of a tenant's own acts at the ledger. Each carries the time of
 * the refusal, not of the write. What does not fit in the line is dropped, and an entry written
 * between the records says how many were dropped and in which period; a write that fails or does not
 * end in time is counted. Nothing here waits without a limit.
 */
import { tenantIdOf, type AuditEntry, type Clock, type JsonObject, type TenantScope } from '@ameen/kernel';
import { SYSTEM, iso } from './common.js';

/** Resolves after the given time, or at once when the signal fires. Injected, so that tests use no real time. */
export type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A timer of the runtime that does not keep the process alive and is cleared when it is no longer needed. */
export const runtimeWait: Wait = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref();
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    resolve();
  }, { once: true });
});

export const DROPPED_TYPE = 'identity.records.dropped';

export interface RecorderOptions {
  /** Appends to the ledger of the scope's tenant, or to the platform's when there is none. Rejects when it cannot. */
  write(scope: TenantScope | undefined, entry: AuditEntry): Promise<unknown>;
  readonly clock: Clock;
  readonly wait?: Wait;
  /** Records that may wait at once. Default 1024. */
  readonly maxWaiting?: number;
  /** The longest one write may take before it is given up and counted as failed. Default 30 seconds. */
  readonly writeTimeoutMs?: number;
}

export interface Recorder {
  /** Hands over the record of a refusal. `scope` undefined: no tenant is known, the record is the platform's. */
  later(scope: TenantScope | undefined, type: string, subject: string, data: JsonObject): void;
  /** Resolves `true` when everything handed over so far has been written or given up, `false` when that took longer than the limit. */
  settled(limitMs?: number): Promise<boolean>;
  /** Records that were dropped because too many were waiting. */
  dropped(): number;
  /** Writes that failed or did not end in time. */
  failed(): number;
  /** Whether nothing is waiting and nothing is being written. */
  idle(): boolean;
}

interface Waiting {
  readonly scope: TenantScope | undefined;
  readonly entry: AuditEntry;
}

interface Gap {
  readonly scope: TenantScope | undefined;
  count: number;
  readonly from: number;
  to: number;
}

const MAX_GAPS = 64;
/** While records are waiting, a summary of what was dropped is written once per this many records. */
const SUMMARY_EVERY = 16;

/** What the task gives, or `undefined` when it fails or does not end within the time. */
async function within<T>(wait: Wait, ms: number, task: Promise<T>): Promise<T | undefined> {
  const stop = new AbortController();
  try {
    return await Promise.race([task, wait(ms, stop.signal).then(() => undefined)]);
  } catch {
    return undefined;
  } finally {
    stop.abort();
  }
}

/** Notes one dropped record for its tenant. Beyond a number of tenants the count is kept for the platform as a whole. */
function noteGap(gaps: Map<string, Gap>, scope: TenantScope | undefined, now: number): void {
  const own = scope === undefined ? '' : tenantIdOf(scope);
  const key = gaps.has(own) || gaps.size < MAX_GAPS ? own : '';
  const gap = gaps.get(key) ?? { scope: key === '' ? undefined : scope, count: 0, from: now, to: now };
  gap.count += 1;
  gap.to = now;
  gaps.set(key, gap);
}

const summaryOf = (gap: Gap, now: number): Waiting => ({
  scope: gap.scope,
  entry: { type: DROPPED_TYPE, actor: SYSTEM, subject: 'refusal-records', data: { count: gap.count, from: iso(gap.from), to: iso(gap.to), reason: 'too_many_waiting' }, occurredAt: iso(now) },
});

/** A gap whose summary could not be written, with what was dropped since. */
const merged = (gap: Gap, since: Gap | undefined): Gap => (since ? { scope: gap.scope, count: gap.count + since.count, from: gap.from, to: since.to } : gap);

async function untilNone(working: () => Promise<void> | undefined): Promise<boolean> {
  for (let now = working(); now; now = working()) await now;
  return true;
}

export function createRecorder(options: RecorderOptions): Recorder {
  const { clock } = options;
  const [wait, maxWaiting, writeTimeoutMs] = [options.wait ?? runtimeWait, options.maxWaiting ?? 1024, options.writeTimeoutMs ?? 30_000];
  const line: Waiting[] = [];
  /** What was dropped and not yet told to the ledger, per tenant; under `''` for the platform. */
  const gaps = new Map<string, Gap>();
  let [dropped, failed] = [0, 0];
  let working: Promise<void> | undefined;

  // The refusal stands whether or not its record could be written; that it could not is counted.
  const write = async (item: Waiting): Promise<boolean> => (await within(wait, writeTimeoutMs, options.write(item.scope, item.entry).then(() => true))) === true || (failed += 1) < 0;

  /** Tells the ledger of one tenant what was dropped. When that cannot be written either, the count is kept for the next time. */
  async function summarise(): Promise<boolean> {
    const [key, gap] = gaps.entries().next().value as [string, Gap];
    gaps.delete(key);
    if (await write(summaryOf(gap, clock.now()))) return true;
    gaps.set(key, merged(gap, gaps.get(key)));
    return false;
  }

  async function work(): Promise<void> {
    // Started on a later turn of the loop, so that not even the start of a write delays an answer.
    await new Promise((resolve) => setImmediate(resolve));
    // A summary is written between records, not when the line is empty: under a lasting flood it
    // never is. At once for the first, then one per so many records. One that failed waits for the next record.
    let [since, blocked] = [SUMMARY_EVERY, false];
    for (;;) {
      if (!blocked && gaps.size > 0 && (since >= SUMMARY_EVERY || line.length === 0)) {
        blocked = !(await summarise());
        since = 0;
        continue;
      }
      const next = line.shift();
      if (!next) break;
      await write(next);
      [since, blocked] = [since + 1, false];
    }
    working = undefined;
  }

  return {
    later(scope, type, subject, data) {
      if (line.length >= maxWaiting) {
        dropped += 1;
        noteGap(gaps, scope, clock.now());
      } else line.push({ scope, entry: { type, actor: SYSTEM, subject, data, occurredAt: iso(clock.now()) } });
      working ??= work();
    },
    settled: async (limitMs = 60_000) => (await within(wait, limitMs, untilNone(() => working))) === true,
    dropped: () => dropped,
    failed: () => failed,
    idle: () => working === undefined,
  };
}

export interface RecorderLinesOptions extends RecorderOptions {
  /** Lines that may be open at once. Tenants beyond that share one. Default 32. */
  readonly maxLines?: number;
}

/**
 * One line of records per tenant, so that a flood of refusals at one tenant, or a ledger of one
 * tenant that hangs, does not hold up the records of the others. The number of lines is bounded,
 * and a line is given up once it is empty; tenants for which there is no line left share the
 * platform's line, which is always there.
 */
export function createRecorderLines(options: RecorderLinesOptions): Recorder {
  const { maxLines = 32, ...own } = options;
  const shared = createRecorder(own);
  const lines = new Map<string, Recorder>();
  let [dropped, failed] = [0, 0];
  const giveUpIdle = (): void => {
    for (const [tenant, line] of lines) {
      if (!line.idle()) continue;
      [dropped, failed] = [dropped + line.dropped(), failed + line.failed()];
      lines.delete(tenant);
    }
  };
  const lineOf = (scope: TenantScope | undefined): Recorder => {
    if (scope === undefined) return shared;
    const tenant = tenantIdOf(scope);
    const open = lines.get(tenant);
    if (open) return open;
    if (lines.size >= maxLines) giveUpIdle();
    if (lines.size >= maxLines) return shared;
    const line = createRecorder({ ...own, maxWaiting: Math.min(own.maxWaiting ?? 256, 256) });
    lines.set(tenant, line);
    return line;
  };
  const all = (): Recorder[] => [shared, ...lines.values()];
  return {
    later: (scope, type, subject, data) => lineOf(scope).later(scope, type, subject, data),
    settled: async (limitMs) => (await Promise.all(all().map((line) => line.settled(limitMs)))).every(Boolean),
    dropped: () => all().reduce((sum, line) => sum + line.dropped(), dropped),
    failed: () => all().reduce((sum, line) => sum + line.failed(), failed),
    idle: () => all().every((line) => line.idle()),
  };
}
