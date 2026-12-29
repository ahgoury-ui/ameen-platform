/**
 * What nobody would otherwise hear of: refusals for damage that could not be reported, records that
 * were dropped, checkpoints that failed. The counters are looked at all the time, and a counter
 * that rose is an alert in the log. The same round keeps the deployment's switch current.
 */
import type { TelemetryPort } from '@ameen/kernel';
import type { Caretaker } from './caretaker.js';
import type { Modules } from './modules.js';
import type { Log } from './log.js';
import type { Refusals } from './refusals.js';

export interface Counters {
  /** Refusals for a damaged ledger whose report was lost. Above 0: damage was found and its record is missing. */
  readonly unreportedLedgerRefusals: number;
  readonly damagedLedgers: number;
  readonly failedCheckpoints: number;
  /** Records of refused sign-ins that were dropped or not written, by the identity module. */
  readonly identityRecordsDropped: number;
  readonly identityRecordsFailed: number;
  /** The same for requests the server refused itself. */
  readonly serverRecordsDropped: number;
  readonly serverRecordsFailed: number;
  readonly serverRefusalsUnrecorded: number;
  /** Sign-ins of staff that the ledger could not take. */
  readonly signInsUnrecorded: number;
  /** Entries of ledgers that were removed before they were sent to a tenant's SIEM. */
  readonly securityEventsLost: number;
  /** Writes in tenants' systems whose outcome nobody knows, and requests about personal data that are late. */
  readonly unfinishedWrites: number;
  readonly lateRequests: number;
}

export function countersOf({ trust, identity, refusals: recorder, failures, securityExport }: Pick<Modules, 'trust' | 'identity' | 'refusals' | 'failures' | 'securityExport'>, refusals: Refusals, caretaker: Pick<Caretaker, 'found'>): Counters {
  return {
    unreportedLedgerRefusals: trust.ledger.unreportedRefusals(),
    damagedLedgers: failures.damagedLedgers,
    failedCheckpoints: failures.checkpoints,
    identityRecordsDropped: identity.droppedRecords(),
    identityRecordsFailed: identity.failedRecords(),
    serverRecordsDropped: recorder.dropped(),
    serverRecordsFailed: recorder.failed(),
    serverRefusalsUnrecorded: refusals.unrecorded(),
    signInsUnrecorded: failures.signIns,
    securityEventsLost: securityExport.lost(),
    ...caretaker.found(),
  };
}

export interface Monitor {
  start(): void;
  stop(): Promise<void>;
  /** One round: reads the switch and raises an alert for each counter that rose. */
  look(): Promise<void>;
}

export function createMonitor(options: { readonly counters: () => Counters; readonly refresh: () => Promise<unknown>; readonly log: Log; readonly telemetry: Pick<TelemetryPort, 'counter'>; readonly everyMs?: number }): Monitor {
  const { counters, refresh, log, telemetry, everyMs = 1000 } = options;
  let told: Counters | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looking: Promise<void> = Promise.resolve();
  let stopped = false;
  const look = async (): Promise<void> => {
    await refresh();
    const now = counters();
    for (const [name, value] of Object.entries(now) as [keyof Counters, number][]) {
      const before = told?.[name] ?? 0;
      // Told from the first look on, so that a rise from none is seen as one. Unfinished writes go up and down: the caretaker tells them, tenant by tenant.
      if (name !== 'unfinishedWrites' && (value > before || told === undefined)) telemetry.counter('ameen.incidents', Math.max(0, value - before), { 'ameen.incident': name });
      if (value > before) log('error', 'server.alert', { counter: name, total: value, since: value - before });
    }
    told = now;
  };
  const next = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      looking = look().catch(() => undefined).finally(next);
    }, everyMs);
    timer.unref();
  };
  return {
    look,
    start: next,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await looking;
    },
  };
}
