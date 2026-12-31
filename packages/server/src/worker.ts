/**
 * The worker. It takes jobs that are due, of any tenant, and does each inside its tenant's flow:
 * turns whose node stopped are taken up again, the retention schedule of a tenant is run, and
 * addresses are read and vectors made for its knowledge, and runs of workflows and requests that wait
 * for a person are looked at, and messages of customers that came by WhatsApp are answered. The last four have a lane of their own each, so that no turn waits behind them. A job is held by a
 * lease; when this process dies the lease runs out and another worker gets the job.
 */
import { CASE_QUEUE, RESUME_QUEUE, RUN_QUEUE, type AgentRuntime, type ResumeJob } from '@ameen/agent-runtime';
import { ErrorCodes, isPlatformError, platformScope, tenantScope, withTenant, type Clock, type LeasedJob, type TenantJobLease, type TenantScope } from '@ameen/kernel';
import { KNOWLEDGE_QUEUE, type Knowledge } from '@ameen/knowledge';
import type { StoreAdapter } from '@ameen/store';
import { PURGE_QUEUE, type Retention } from '@ameen/trust';
import { errorFields, type Log } from './log.js';
import { WHATSAPP_QUEUE, type WhatsApp } from './whatsapp/index.js';

export interface WorkerOptions {
  readonly store: Pick<StoreAdapter, 'storage' | 'platform'>;
  readonly runtime: Pick<AgentRuntime, 'resume' | 'runs' | 'desk'>;
  readonly retention: Pick<Retention, 'handlePurgeJob'>;
  readonly knowledge: Pick<Knowledge, 'handle'>;
  readonly whatsapp: Pick<WhatsApp, 'run'>;
  /** Reads what a turn of the tenant needs and asks for without waiting, such as its time zone. No request has done so for a turn that is taken up. */
  readonly prepare: (scope: TenantScope) => Promise<unknown>;
  readonly clock: Clock;
  readonly log: Log;
  readonly workerId: string;
  /** Longer than one turn may take, so that a job is not given to a second worker while it runs. */
  readonly leaseMs: number;
  readonly pollMs?: number;
  readonly batch?: number;
}

export interface Worker {
  start(): void;
  /** Takes no more jobs. Resolves when the jobs that run have ended. */
  stop(): Promise<void>;
  /** Does the jobs that are due now. Returns how many there were. */
  once(): Promise<number>;
}

const RETRY_MS = 5000;
/** A line that another worker answers is looked at again soon; one the provider or a turn keeps waiting, less and less often. */
const BUSY_LINE_MS = 1000;
const MOST_RETRY_MS = 5 * 60_000;
/** One source is read or embedded within this time, or by another worker once more: doing it twice changes nothing. */
const KNOWLEDGE_LEASE_MS = 10 * 60_000;
const KNOWLEDGE_AT_ONCE = 4;

interface Lane {
  readonly queues: readonly string[];
  readonly leaseMs: number;
  readonly batch: number;
}

async function answerLine({ store: { storage: { jobs } }, whatsapp, prepare, clock }: WorkerOptions, scope: TenantScope, job: LeasedJob): Promise<void> {
  await prepare(scope);
  const outcome = await whatsapp.run(scope, String(job.payload['line']));
  if (outcome === 'done') return jobs.complete(scope, job);
  const waitMs = outcome === 'busy' ? BUSY_LINE_MS : Math.min(MOST_RETRY_MS, RETRY_MS * 2 ** Math.min(job.attempts - 1, 10));
  return jobs.fail(scope, job, { error: outcome, retryAt: new Date(clock.now() + waitMs).toISOString() });
}

/** Does one job in the flow of its tenant. What goes wrong is logged; the job is tried again. */
function jobRunner(options: WorkerOptions): (leased: TenantJobLease) => Promise<void> {
  const { store, runtime, retention, knowledge, prepare, clock, log } = options;
  const { jobs } = store.storage;
  const later = (): string => new Date(clock.now() + RETRY_MS).toISOString();

  async function resume(scope: TenantScope, job: LeasedJob): Promise<void> {
    const { sessionKey, turnId } = job.payload as unknown as ResumeJob;
    await prepare(scope);
    const outcome = await runtime.resume(scope, { sessionKey, turnId });
    if (outcome === 'busy') return jobs.fail(scope, job, { error: 'busy', retryAt: later() });
    if (outcome === 'done') log('info', 'worker.turn.resumed', { tenant: scope.tenantId, turnId });
    return jobs.complete(scope, job);
  }

  async function look(scope: TenantScope, job: LeasedJob): Promise<void> {
    await prepare(scope);
    const runId = String(job.payload['runId']);
    const at = job.payload['at'];
    const outcome = await runtime.runs.look(scope, { runId, ...(typeof at === 'number' ? { at } : {}) });
    if (outcome === 'done') log('info', 'worker.run.stepped', { tenant: scope.tenantId, runId });
    return jobs.complete(scope, job);
  }

  async function attend(scope: TenantScope, job: LeasedJob): Promise<void> {
    await prepare(scope);
    const caseId = String(job.payload['caseId']);
    const at = job.payload['at'];
    const outcome = await runtime.desk.look(scope, { caseId, ...(typeof at === 'number' ? { at } : {}), ...(job.payload['words'] === true ? { words: true } : {}) });
    if (outcome === 'done') log('info', 'worker.case.due', { tenant: scope.tenantId, caseId });
    return jobs.complete(scope, job);
  }

  async function handle(scope: TenantScope, { lease }: TenantJobLease): Promise<void> {
    const job = await jobs.claimed(scope, lease);
    try {
      if (job.queue === PURGE_QUEUE) await retention.handlePurgeJob(scope, job);
      else if (job.queue === KNOWLEDGE_QUEUE) await knowledge.handle(scope, job);
      else if (job.queue === RUN_QUEUE) await look(scope, job);
      else if (job.queue === CASE_QUEUE) await attend(scope, job);
      else if (job.queue === WHATSAPP_QUEUE) await answerLine(options, scope, job);
      else await resume(scope, job);
    } catch (error) {
      log('error', 'worker.job.failed', { queue: job.queue, tenant: scope.tenantId, ...errorFields(error) });
      // Tried again while it has attempts left. When the lease was lost meanwhile, the job is another worker's.
      await jobs.fail(scope, job, { error: isPlatformError(error) ? error.code : ErrorCodes.INTERNAL, retryAt: later() }).catch(() => undefined);
    }
  }

  return async (leased) => {
    try {
      const tenant = (await store.platform.tenants.get(platformScope(), leased.tenantId))?.tenant;
      // Jobs of a tenant that is not in service wait for their lease to run out, and are taken up when it is again.
      if (tenant?.status !== 'active') return;
      await withTenant(tenant, () => handle(tenantScope(tenant.id), leased));
    } catch (error) {
      log('warn', 'worker.job.lost', { tenant: leased.tenantId, ...errorFields(error) });
    }
  };
}

export function createWorker(options: WorkerOptions): Worker {
  const { store, log, workerId, leaseMs, pollMs = 1000, batch = 8 } = options;
  const one = jobRunner(options);
  const lanes: readonly Lane[] = [{ queues: [RESUME_QUEUE, PURGE_QUEUE], leaseMs, batch }, { queues: [RUN_QUEUE], leaseMs, batch }, { queues: [CASE_QUEUE], leaseMs, batch }, { queues: [WHATSAPP_QUEUE], leaseMs, batch }, { queues: [KNOWLEDGE_QUEUE], leaseMs: KNOWLEDGE_LEASE_MS, batch: KNOWLEDGE_AT_ONCE }];
  let [running, stopping]: [Promise<unknown>, boolean] = [Promise.resolve(), false];
  const waiting = new Set<() => void>();
  let started = false;

  async function take(lane: Lane): Promise<number> {
    const leased = await store.platform.leaseJobs(platformScope(), lane.queues, { workerId, leaseMs: lane.leaseMs, limit: lane.batch });
    await Promise.all(leased.map(one));
    return leased.length;
  }

  async function loop(lane: Lane): Promise<void> {
    while (!stopping) {
      const did = await take(lane).catch((error: unknown) => (log('error', 'worker.lease.failed', errorFields(error)), 0));
      if (stopping || did >= lane.batch) continue;
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          waiting.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, pollMs);
        waiting.add(wake);
      });
    }
  }

  return {
    once: async () => (await Promise.all(lanes.map(take))).reduce((sum, did) => sum + did, 0),
    start() {
      if (!started) running = Promise.all(lanes.map(loop));
      started = true;
    },
    async stop() {
      stopping = true;
      for (const wake of [...waiting]) wake();
      await running;
    },
  };
}
