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
  /** Counts what came in for the views of cost and quality. */
  readonly tendFigures: (scope: TenantScope) => Promise<void>;
  /** Counts what every tenant used, closes months that are over and goes on with invoices: also of one that is out of service. */
  readonly tendUsage: (stopped: () => boolean) => Promise<void>;
  /** Ends the trials that are over, cleans up what was left of others, and writes to those that end soon. After the count, which keeps the time it goes by. */
  readonly tendTrials: (stopped: () => boolean) => Promise<void>;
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

interface UnfinishedFigure {
  say(tenant: string, count: number): void;
  /** Every tenant in service was seen: the others have none any more. */
  settle(served: ReadonlySet<string>): void;
}

/** A figure stays what it was last. Of a tenant that nobody looks at any more it would stay for ever, and an alarm with it. */
function unfinishedFigure(telemetry: CaretakerOptions['telemetry']): UnfinishedFigure {
  const alarmed = new Set<string>();
  const say = (tenant: string, count: number): void => {
    telemetry.gauge('ameen.actions.unfinished', count, { 'ameen.tenant.id': tenant });
    if (count > 0) alarmed.add(tenant);
    else alarmed.delete(tenant);
  };
  return {
    say,
    settle: (served) => [...alarmed].filter((id) => !served.has(id)).forEach((id) => say(id, 0)),
  };
}

async function visit(options: CaretakerOptions, figure: UnfinishedFigure, scope: TenantScope): Promise<{ readonly unfinished: number; readonly late: number }> {
  const { trust, log } = options;
  // The job has a key of its interval, so asking again queues nothing twice.
  if (await trust.retention.getSchedule(scope)) await trust.retention.schedulePurge(scope);
  await options.tidyTenant(scope);
  // Trouble with its sources does not keep the rest of a tenant from being looked at.
  await options.tendKnowledge(scope).catch((error: unknown) => log('error', 'knowledge.tend.failed', { tenant: scope.tenantId, ...errorFields(error) }));
  await options.tendFigures(scope).catch((error: unknown) => log('error', 'figures.tend.failed', { tenant: scope.tenantId, ...errorFields(error) }));
  const late = (await trust.requests.sweepOverdue(scope)).length;
  const unfinished = await countUnfinished(options, scope);
  figure.say(scope.tenantId, unfinished);
  if (unfinished > 0) log('warn', 'actions.unfinished', { tenant: scope.tenantId, count: unfinished });
  if (late > 0) log('warn', 'requests.overdue', { tenant: scope.tenantId, count: late });
  return { unfinished, late };
}

export function createCaretaker(options: CaretakerOptions): Caretaker {
  const { platform, log, everyMs = 5 * 60_000 } = options;
  let now: Found = { unfinishedWrites: 0, lateRequests: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const figure = unfinishedFigure(options.telemetry);

  async function round(): Promise<Found> {
    let [unfinished, late] = [0, 0];
    let cursor: string | undefined;
    const served = new Set<string>();
    do {
      const page = await platform.tenants.list(platformScope(), { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      for (const tenant of page.items) {
        if (tenant.status !== 'active' || stopped) continue;
        served.add(tenant.id);
        try {
          const seen = await withTenant(tenant, () => visit(options, figure, tenantScope(tenant.id)));
          unfinished += seen.unfinished;
          late += seen.late;
        } catch (error) {
          // One tenant in trouble does not keep the others from being looked at.
          log('error', 'caretaker.tenant.failed', { tenant: tenant.id, ...errorFields(error) });
        }
      }
      cursor = page.cursor;
    } while (cursor !== undefined && !stopped);
    if (!stopped) figure.settle(served);
    if (!stopped) await options.tendUsage(() => stopped).catch((error: unknown) => log('error', 'usage.tend.failed', errorFields(error)));
    if (!stopped) await options.tendTrials(() => stopped).catch((error: unknown) => log('error', 'trials.tend.failed', errorFields(error)));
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
