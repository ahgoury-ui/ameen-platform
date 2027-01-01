/**
 * The time by which a month is over. What is closed stays closed, so one wrong reading of a clock
 * must not decide it. The platform keeps the newest time that its rounds came to step by step; a
 * reading that is far ahead of it is not taken, nothing is closed on it, and the operator is told.
 * Decision 0127.
 */
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, platformScope, type ActorRef, type Clock, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { AuditLedger } from '@ameen/trust';
import { METERING } from './meter.js';

const DAY_MS = 86_400_000;
/** So far ahead of the time that was kept a reading is still taken: a weekend without a server. */
export const AHEAD_MS = 3 * DAY_MS;
/** The time is not written down more often than this. */
const STEP_MS = 10 * 60_000;
export const TIME_DOUBTED = 'metering.time.doubted';
export const TIME_CONFIRMED = 'metering.time.confirmed';
const TIME = 'time';
const SYSTEM: ActorRef = Object.freeze({ kind: 'system', id: 'control-plane.metering' });

/** A reading that was not taken. */
interface Doubt {
  readonly reading: string;
  /** The time that was kept when it came. */
  readonly kept: string;
  /** The last record of the platform's ledger before this was to be written: from there on it is looked for. */
  readonly after: number;
  readonly told?: true;
}
interface Kept {
  readonly time: string | undefined;
  readonly doubt: Doubt | undefined;
  readonly version: number;
}

export interface MeteringTime {
  /** In every round of the caretaker: the clock of this server is read, and taken or doubted. */
  round(): Promise<void>;
  /** The time by which months are closed: that of this server, or the kept one when this server is far ahead of it. Not within a tenant's flow. */
  now(): Promise<number>;
  /** For the operator. `doubted`: the last reading that was not taken, for as long as it is no older than two days of the kept time. */
  view(): Promise<{ readonly kept: string | null; readonly doubted: string | null }>;
  /** A person says which day it is. Taken only when the clock of the server that is asked says the same. */
  confirm(today: string, by: ActorRef, reason: string): Promise<void>;
}

export interface TimeDeps {
  readonly storage: Pick<StoragePort, 'documents'>;
  readonly ledger: Pick<AuditLedger, 'read' | 'appendPlatform' | 'appendOnce'>;
  readonly clock: Clock;
  /** Where the platform keeps what is its own. */
  readonly home: () => TenantScope;
  /** The clock of this server is not believed. */
  readonly onDoubt: (error: Error) => void;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
const dayOf = (time: string): string => time.slice(0, 10);

export function createTime({ storage: { documents }, ledger, clock, home, onDoubt }: TimeDeps): MeteringTime {
  async function kept(): Promise<Kept> {
    const found = await documents.get<JsonObject>(home(), METERING, TIME);
    return { time: found?.value['time'] as string | undefined, doubt: found?.value['doubt'] as unknown as Doubt | undefined, version: found?.version ?? 0 };
  }
  /** Of two servers in the same moment one writes; the other comes again in its next round. */
  const keep = async ({ version, ...value }: Kept): Promise<number | undefined> =>
    documents.put(home(), METERING, TIME, JSON.parse(JSON.stringify({ kind: TIME, ...value })) as JsonObject, { ifVersion: version }).then((written) => written.version, (error: unknown) => {
      if (isConflict(error)) return undefined;
      throw error;
    });
  const isAhead = (reading: number, time: string | undefined): time is string => time !== undefined && reading > Date.parse(time) + AHEAD_MS;

  /** Once for each day of the kept time the platform's ledger says so, whichever servers are wrong and however often they come. */
  async function doubted(time: string, before: Kept): Promise<void> {
    const reading = isoTimestamp(clock);
    onDoubt(new Error(`the clock of this server says ${reading}, and the last time that was taken is ${time}: no month is closed on it`));
    let { doubt, version } = before;
    if (doubt === undefined || dayOf(doubt.kept) !== dayOf(time)) {
      doubt = { reading, kept: time, after: (await ledger.read(platformScope(), { limit: 1 })).bounds.last };
      const written = await keep({ time, doubt, version });
      if (written === undefined) return;
      version = written;
    }
    if (doubt.told) return;
    const data = { day: dayOf(doubt.kept), reading: doubt.reading, kept: doubt.kept };
    await ledger.appendOnce(platformScope(), { type: TIME_DOUBTED, actor: SYSTEM, subject: 'time:metering', data, occurredAt: reading }, { after: doubt.after, isSame: ({ body }) => body['type'] === TIME_DOUBTED && (body['data'] as JsonObject)['day'] === data.day });
    await keep({ time, doubt: { ...doubt, told: true }, version });
  }

  return Object.freeze({
    async round() {
      const before = await kept();
      const reading = clock.now();
      if (isAhead(reading, before.time)) return doubted(before.time, before);
      if (before.time === undefined || reading >= Date.parse(before.time) + STEP_MS) await keep({ ...before, time: new Date(reading).toISOString() });
    },
    async now() {
      const reading = clock.now();
      const { time } = await kept();
      return isAhead(reading, time) ? Date.parse(time) : reading;
    },
    async view() {
      const { time, doubt } = await kept();
      const fresh = doubt !== undefined && time !== undefined && Date.parse(time) - Date.parse(doubt.kept) < 2 * DAY_MS;
      return { kept: time ?? null, doubted: fresh ? doubt.reading : null };
    },
    async confirm(today, by, reason) {
      const noon = /^\d{4}-\d\d-\d\d$/.test(today) ? Date.parse(`${today}T12:00:00.000Z`) : Number.NaN;
      if (Number.isNaN(noon)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'control plane: the day is written like 2027-02-28');
      const reading = clock.now();
      // A day to either side: whoever says it may live where it is already tomorrow.
      if (Math.abs(reading - noon) > 1.5 * DAY_MS) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: the clock of the server that was asked says another day: set that right first');
      const { time, version } = await kept();
      await ledger.appendPlatform(platformScope(), { type: TIME_CONFIRMED, actor: by, subject: 'time:metering', data: { from: time ?? null, to: new Date(reading).toISOString(), reason }, occurredAt: isoTimestamp(clock) });
      if ((await keep({ time: new Date(reading).toISOString(), doubt: undefined, version })) === undefined) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: the time was changed meanwhile');
    },
  } satisfies MeteringTime);
}
