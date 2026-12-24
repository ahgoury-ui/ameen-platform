/**
 * The usage ledger: one event per attempt, in the tenant's own storage. It holds names of routes,
 * counts and costs. It never holds a text of the call or the answer.
 */
import { ErrorCodes, tenantIdOf, type Clock, type EventLog, type JsonObject, type TenantScope } from '@ameen/kernel';
import type { UsageAnomaly } from './call/spending.js';
import { fail, iso } from './common.js';
import { detectPersonalData } from './privacy/detect.js';

export const USAGE_STREAM = 'model.usage';
const EVENT_TYPE = 'model.call';
const MAX_PAGE = 500;

export interface UsageRecord {
  readonly task: string;
  readonly route: string;
  readonly provider: string;
  readonly model: string;
  /** `failed`: an attempt without a usable answer. `abandoned`: ended from this side, because the caller stopped or the call's time was over. */
  readonly outcome: 'served' | 'failed' | 'abandoned';
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** The provider gave no counts, so these are the largest the call could have used. */
  readonly estimated: boolean;
  /** Exact decimal text. Absent when the route has no price. */
  readonly cost?: string;
  readonly currency?: string;
  readonly latencyMs: number;
  readonly cached: boolean;
  /** 0 for the first choice. */
  readonly fallbackDepth: number;
  /** Why the routes before this one did not serve, and for a failed attempt why it failed. */
  readonly fallback: readonly { readonly route: string; readonly reason: string }[];
  readonly failure?: string;
  /** The provider's count could not be right, so the largest the call could have used is counted. */
  readonly anomaly?: UsageAnomaly;
  /** Identifiers the caller gave for tracing. One that looks like personal data is left out. */
  readonly trace: Readonly<Record<string, string>>;
}

export interface StoredUsage extends UsageRecord {
  readonly sequence: number;
  readonly at: string;
}

export interface UsageLedger {
  record(scope: TenantScope, record: UsageRecord): Promise<void>;
  /** In order, at most 500 at a time. */
  read(scope: TenantScope, options?: { readonly afterSequence?: number; readonly limit?: number }): Promise<readonly StoredUsage[]>;
  /** Removes what was recorded before a time. For the retention job. */
  purge(scope: TenantScope, before: string): Promise<number>;
}

const TRACE_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const TRACE_VALUE = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_TRACE = 8;

/** A channel can use a phone number as its session id, so what looks like one is not recorded. */
export function traceOf(trace: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const kept = Object.entries(trace ?? {}).filter(([key, value]) => TRACE_KEY.test(key) && typeof value === 'string' && TRACE_VALUE.test(value) && detectPersonalData(value).length === 0);
  return Object.fromEntries(kept.slice(0, MAX_TRACE));
}

export function createUsageLedger(deps: { readonly events: EventLog; readonly clock: Clock }): UsageLedger {
  const { events, clock } = deps;
  return {
    async record(scope, record) {
      await events.append(scope, USAGE_STREAM, [{ type: EVENT_TYPE, data: { ...record, at: iso(clock.now()) } as unknown as JsonObject }]);
    },
    async read(scope, { afterSequence = 0, limit = 100 } = {}) {
      const found = await events.read(scope, USAGE_STREAM, { afterSequence, limit: Math.min(Math.max(1, limit), MAX_PAGE) });
      return found.map((event) => ({ ...(event.data as unknown as Omit<StoredUsage, 'sequence'>), sequence: event.sequence }));
    },
    async purge(scope, before) {
      tenantIdOf(scope);
      const limit = Date.parse(before);
      if (!Number.isFinite(limit)) throw fail(ErrorCodes.VALIDATION_FAILED, 'invalid_time');
      let after = 0;
      for (;;) {
        const page = await events.read(scope, USAGE_STREAM, { afterSequence: after, limit: MAX_PAGE });
        const kept = page.find((event) => Date.parse(event.recordedAt) >= limit);
        if (kept) return events.trim(scope, USAGE_STREAM, kept.sequence);
        const last = page.at(-1);
        if (!last) return after === 0 ? 0 : events.trim(scope, USAGE_STREAM, after + 1);
        after = last.sequence;
      }
    },
  };
}
