/**
 * The export of security events, for the composition root: the settings and the state for the admin
 * API, and the rounds in which a worker delivers. A record in any ledger wakes its tenant's
 * export within a second or so; besides, every tenant is looked at once a minute, for what a notice
 * was missed of and for receivers that failed. Any number of workers may run: a claim in the store
 * lets one at a time work for a tenant.
 */
import { platformScope, tenantScope, withTenant, type ActorRef, type JsonObject, type TelemetryPort, type TenantScope } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import { LEDGER_STREAM } from '@ameen/trust';
import { errorFields, type Log } from '../log.js';
import { createDelivery, type Delivery, type DeliveryDeps, type Ended, type ExportState } from './delivery.js';
import { checkExport, createExportSettings, type ExportSettings, type ExportSettingsDeps, type SecurityExportSettings } from './settings.js';

export interface ExportView {
  readonly on: boolean;
  readonly settings: SecurityExportSettings | null;
  /** Of what is set, for whoever replaces it. */
  readonly version: number;
  readonly delivery: { readonly status: 'off' | 'delivering' | 'failing'; readonly deliveredAt?: string; readonly failingSince?: string; readonly failure?: string; readonly nextAt?: string; readonly through?: number };
}
/** What the control plane is given. */
export interface SecurityExport {
  view(scope: TenantScope): Promise<ExportView>;
  /** The settings as they would be kept. Refuses what could never work for this tenant. */
  check(scope: TenantScope, value: unknown): SecurityExportSettings;
  set(scope: TenantScope, value: JsonObject | null, by: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
  /** For the worker. */
  readonly delivery: Delivery;
  /** Entries of ledgers that were removed before they could be sent, since this process started. */
  lost(): number;
}

export function createSecurityExport(deps: ExportSettingsDeps & Omit<DeliveryDeps, 'settings' | 'onGap'> & { readonly log: Log }): SecurityExport {
  const { secrets, log } = deps;
  const settings: ExportSettings = createExportSettings(deps);
  let lost = 0;
  const delivery = createDelivery({
    ...deps, settings,
    onGap: ({ tenantId }, entries) => {
      lost += entries;
      log('error', 'security_export.gap', { tenant: tenantId, count: entries });
    },
  });
  return Object.freeze({
    delivery, lost: () => lost,
    check: (scope: TenantScope, value: unknown) => checkExport(secrets, scope, value),
    set: (scope: TenantScope, value: JsonObject | null, by: Parameters<SecurityExport['set']>[2]) => settings.set(scope, value, by),
    async view(scope: TenantScope): Promise<ExportView> {
      const { kept, version } = await settings.read(scope);
      if (kept?.on !== true) return { on: false, settings: null, version, delivery: { status: 'off' } };
      const { url, credentialRef, scheme, begins } = kept;
      const state = await delivery.state(scope);
      const { deliveredAt, failingSince, failure, nextAt, after }: Partial<ExportState> = state?.begins === begins ? state : {};
      const known = Object.fromEntries(Object.entries({ deliveredAt, failingSince, failure, nextAt, through: deliveredAt === undefined ? undefined : after }).filter(([, value]) => value !== undefined));
      return { on: true, settings: { url, credentialRef, scheme }, version, delivery: { status: failingSince === undefined ? 'delivering' : 'failing', ...known } };
    },
  } satisfies SecurityExport);
}

export interface ExporterOptions {
  readonly platform: Pick<StoreAdapter['platform'], 'tenants' | 'watch'>;
  readonly delivery: Delivery;
  readonly telemetry: Pick<TelemetryPort, 'gauge'>;
  readonly log: Log;
  readonly now: () => number;
  /** Time between a record and its delivery, in which others gather. Default 1 second. */
  readonly tickMs?: number;
  /** Time between two looks at every tenant. Default 1 minute. */
  readonly sweepMs?: number;
}
export interface Exporter {
  start(): Promise<void>;
  /** Takes no more tenants. Resolves when those under way have ended. */
  stop(): Promise<void>;
  /** Looks at every tenant once. */
  sweep(): Promise<void>;
}

/** A receiver that does not answer keeps one of these for as long as a request may take, and no other tenant waits for it. */
const AT_ONCE = 8;
/** A tenant that has no export is not asked again for every record it writes, only once in this time. */
const OFF_MS = 10_000;

/** How long a tenant's receiver has not taken anything, said while it fails and once more when it works again. */
function failingFigure(telemetry: ExporterOptions['telemetry']): { say(tenant: string, seconds: number): void; settle(served: ReadonlySet<string>): void } {
  const failing = new Set<string>();
  const say = (tenant: string, seconds: number): void => {
    // A tenant that never had trouble has no series.
    if (seconds === 0 && !failing.has(tenant)) return;
    telemetry.gauge('ameen.security_export.failing', seconds, { 'ameen.tenant.id': tenant });
    if (seconds === 0) failing.delete(tenant);
    else failing.add(tenant);
  };
  return { say, settle: (served) => [...failing].filter((id) => !served.has(id)).forEach((id) => say(id, 0)) };
}

/** One look at one tenant, in its flow. */
function lookAt({ platform, delivery, now }: ExporterOptions, figure: ReturnType<typeof failingFigure>, isStopped: () => boolean): (id: string) => Promise<Ended> {
  return async (id) => {
    const tenant = (await platform.tenants.get(platformScope(), id as Parameters<typeof platform.tenants.get>[1]))?.tenant;
    if (tenant?.status !== 'active') return figure.say(id, 0), 'off';
    const scope = tenantScope(tenant.id);
    const { ended, since } = await withTenant(tenant, async () => {
      const how = await delivery.deliver(scope, isStopped);
      return { ended: how, since: how === 'off' ? undefined : (await delivery.state(scope))?.failingSince };
    });
    figure.say(id, since === undefined ? 0 : Math.max(1, Math.round((now() - Date.parse(since)) / 1000)));
    return ended;
  };
}

interface Rounds {
  /** A tenant to look at. `anyway`: also when it had no export a moment ago. */
  wake(id: string, anyway: boolean): void;
  /** Begins with as many as there is room for. The others stay due. */
  serve(): void;
  /** Forgets tenants that are gone. */
  keep(served: ReadonlySet<string>): void;
  /** Whether any of these is still due or under way. */
  has(ids: readonly string[]): boolean;
  /** Tenants another worker was busy with are looked at again. */
  again(): void;
  readonly working: ReadonlyMap<string, Promise<void>>;
}

function createRounds(look: (id: string) => Promise<Ended>, { log, now }: ExporterOptions, isStopped: () => boolean): Rounds {
  const due = new Map<string, boolean>();
  const off = new Map<string, number>();
  const later = new Set<string>();
  const working = new Map<string, Promise<void>>();
  async function one(id: string): Promise<void> {
    try {
      const ended = await look(id);
      if (ended === 'off') off.set(id, now() + OFF_MS);
      else off.delete(id);
      if (ended === 'more') due.set(id, true);
      // Another worker may have looked just before the record that woke this one.
      if (ended === 'busy') later.add(id);
    } catch (error) {
      log('error', 'security_export.failed', { tenant: id, ...errorFields(error) });
    } finally {
      working.delete(id);
    }
  }
  return {
    working,
    wake: (id, anyway) => void due.set(id, anyway || due.get(id) === true),
    has: (ids) => ids.some((id) => due.has(id) || working.has(id)),
    again() {
      for (const id of later) due.set(id, true);
      later.clear();
    },
    keep: (served) => [...off.keys()].filter((id) => !served.has(id)).forEach((id) => off.delete(id)),
    serve() {
      for (const [id, anyway] of due) {
        if (isStopped() || working.size >= AT_ONCE) return;
        if (working.has(id) || (!anyway && (off.get(id) ?? 0) > now())) continue;
        due.delete(id);
        working.set(id, one(id));
      }
    },
  };
}

/** Every tenant that is active. */
async function activeOf({ platform }: ExporterOptions, isStopped: () => boolean): Promise<Set<string>> {
  const served = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await platform.tenants.list(platformScope(), { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    for (const { id, status } of page.items) if (status === 'active') served.add(id);
    cursor = page.cursor;
  } while (cursor !== undefined && !isStopped());
  return served;
}

export function createExporter(options: ExporterOptions): Exporter {
  const { platform, log, now, tickMs = 1000, sweepMs = 60_000 } = options;
  const figure = failingFigure(options.telemetry);
  let [stopped, sweptAt] = [false, Number.NEGATIVE_INFINITY];
  const isStopped = (): boolean => stopped;
  const rounds = createRounds(lookAt(options, figure, isStopped), options, isStopped);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let leave: (() => Promise<void>) | undefined;

  async function gather(): Promise<readonly string[]> {
    sweptAt = now();
    const served = await activeOf(options, isStopped);
    if (stopped) return [];
    for (const id of served) rounds.wake(id, true);
    figure.settle(served);
    rounds.keep(served);
    return [...served];
  }
  const next = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      rounds.again();
      running = (now() - sweptAt >= sweepMs ? gather() : Promise.resolve()).then(() => rounds.serve()).catch((error: unknown) => log('error', 'security_export.round_failed', errorFields(error))).finally(next);
    }, tickMs);
    timer.unref();
  };
  return {
    async sweep() {
      const ids = await gather();
      while (!stopped && rounds.has(ids)) {
        rounds.serve();
        if (rounds.working.size > 0) await Promise.race(rounds.working.values());
      }
    },
    async start() {
      leave = await platform.watch(platformScope(), LEDGER_STREAM, ({ tenantId, stream }) => void (stream === LEDGER_STREAM && rounds.wake(tenantId, false)), { onResync: () => void (sweptAt = Number.NEGATIVE_INFINITY) });
      next();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await leave?.();
      await running;
      await Promise.all(rounds.working.values());
    },
  };
}
export { EXPORT_NAMESPACE } from './settings.js';
export { SECURITY_EVENTS, eventOf } from './events.js';
