/**
 * What nobody asks for and must still happen to every tenant now and then: its retention schedule
 * is in the queue, a request about personal data that is late is on record, and a write whose
 * outcome nobody knows is noticed. The console shows the last two to the staff who can act.
 */
import { platformScope, tenantScope, withTenant, type TelemetryPort, type TenantScope } from '@ameen/kernel';
import type { ActionGateway } from '@ameen/action-gateway';
import type { StoreAdapter } from '@ameen/store';
import type { Trust } from '@ameen/trust';
import { errorFields, type Log } from './log.js';

export interface CaretakerOptions {
  readonly platform: Pick<StoreAdapter['platform'], 'tenants'>;
  readonly trust: Pick<Trust, 'retention' | 'requests'>;
  readonly gateway: Pick<ActionGateway, 'unfinished'>;
  /** Removes what the platform kept for requests that are over. */
  readonly tidy: () => Promise<number>;
  /** The same for one tenant. */
  readonly tidyTenant: (scope: TenantScope) => Promise<number>;
  /** Has the addresses of a tenant's sources read again when they are due. */
  readonly tendKnowledge: (scope: TenantScope) => Promise<void>;
  readonly log: Log;
  readonly telemetry: Pick<TelemetryPort, 'gauge'>;
  /** Time between two rounds. Default 5 minutes. */
  readonly everyMs?: number;
}

export interface Found {
  /** Writes in tenants' systems whose outcome is not known, at the last round. */
  readonly unfinishedWrites: number;
  /** Requests about personal data found to be late since this process started. */
  readonly lateRequests: number;
}

export interface Caretaker {
  start(): void;
  stop(): Promise<void>;
  /** One round over every tenant in service. */
  round(): Promise<Found>;
  found(): Found;
}

/** Counted up to this many for one tenant: more is the same alarm. */
const MOST = 1000;

async function countUnfinished({ gateway }: CaretakerOptions, scope: TenantScope): Promise<number> {
  let count = 0;
  let cursor: string | undefined;
  do {
    const page = await gateway.unfinished.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    count += page.items.length;
    cursor = page.cursor;
  } while (cursor !== undefined && count < MOST);
  return count;
}

export function createCaretaker(options: CaretakerOptions): Caretaker {
  const { platform, trust, log, everyMs = 5 * 60_000 } = options;
  let now: Found = { unfinishedWrites: 0, lateRequests: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let stopped = false;

  async function visit(scope: TenantScope): Promise<{ readonly unfinished: number; readonly late: number }> {
    // The job has a key of its interval, so asking again queues nothing twice.
    if (await trust.retention.getSchedule(scope)) await trust.retention.schedulePurge(scope);
    await options.tidyTenant(scope);
    // Trouble with its sources does not keep the rest of a tenant from being looked at.
    await options.tendKnowledge(scope).catch((error: unknown) => log('error', 'knowledge.tend.failed', { tenant: scope.tenantId, ...errorFields(error) }));
    const late = (await trust.requests.sweepOverdue(scope)).length;
    const unfinished = await countUnfinished(options, scope);
    options.telemetry.gauge('ameen.actions.unfinished', unfinished);
    if (unfinished > 0) log('warn', 'actions.unfinished', { tenant: scope.tenantId, count: unfinished });
    if (late > 0) log('warn', 'requests.overdue', { tenant: scope.tenantId, count: late });
    return { unfinished, late };
  }

  async function round(): Promise<Found> {
    let [unfinished, late] = [0, 0];
    let cursor: string | undefined;
    do {
      const page = await platform.tenants.list(platformScope(), { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      for (const tenant of page.items) {
        if (tenant.status !== 'active' || stopped) continue;
        try {
          const seen = await withTenant(tenant, () => visit(tenantScope(tenant.id)));
          unfinished += seen.unfinished;
          late += seen.late;
        } catch (error) {
          // One tenant in trouble does not keep the others from being looked at.
          log('error', 'caretaker.tenant.failed', { tenant: tenant.id, ...errorFields(error) });
        }
      }
      cursor = page.cursor;
    } while (cursor !== undefined && !stopped);
    await options.tidy();
    return (now = { unfinishedWrites: unfinished, lateRequests: now.lateRequests + late });
  }
  const next = (wait: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      running = round().catch((error: unknown) => log('error', 'caretaker.failed', errorFields(error))).finally(() => next(everyMs));
    }, wait);
    timer.unref();
  };
  return {
    round,
    found: () => now,
    start: () => next(Math.min(everyMs, 5000)),
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
