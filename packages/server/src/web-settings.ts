/**
 * What a tenant decides about its web channel: the sites that may embed the widget and call the
 * API, its time zone, and limits below the deployment's own. Kept in the tenant's store and read
 * for each request, so that a site that is taken off the list is refused at once.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type AuditLedgerPort, type Clock, type IdentityPort, type JsonObject, type PlatformConfig, type Principal, type StoragePort, type Tenant, type TenantScope, type WriteCondition } from '@ameen/kernel';

export interface WebLimits {
  readonly requestBytes: number;
  readonly tenantRequestsPerMinute: number;
  readonly customerRequestsPerMinute: number;
}

export interface WebSettings {
  /** Exact origins, such as `https://www.shop.example`. */
  readonly origins: readonly string[];
  /** IANA name. */
  readonly timeZone?: string;
  readonly limits: Partial<WebLimits>;
  /** What the assistant is called and its colour in the widget. */
  readonly brand?: WebBrand;
}

export interface WebBrand {
  readonly name: string;
  /** `#rrggbb`. */
  readonly color?: string;
}

export interface WebSettingsStore {
  get(scope: TenantScope): Promise<WebSettings>;
  /** With the version to name when they are replaced; 0 when nothing was ever set. */
  read(scope: TenantScope): Promise<{ readonly settings: WebSettings; readonly version: number }>;
  /** Needs `tenant.manage`. Recorded before it takes effect. */
  set(scope: TenantScope, settings: WebSettings, by: Principal, over?: WriteCondition): Promise<WebSettings>;
  /** The deployment's limits, lowered to the tenant's where it has its own. */
  limitsOf(settings: WebSettings): WebLimits;
  /** The time zone the tenant had when its settings were last read here. For the runtime, which asks without waiting. */
  timeZone(tenant: Tenant): string | undefined;
}

const NAMESPACE = 'server.settings';
const KEY = 'web';
const LIMITS = ['requestBytes', 'tenantRequestsPerMinute', 'customerRequestsPerMinute'] as const;
const MAX_ORIGINS = 50;
/** Tenants whose time zone is kept in memory. */
const MAX_ZONES = 10_000;

/** An origin as browsers write it, `scheme://host[:port]`, or `undefined`. A wildcard, a path and `null` are none. */
export function normaliseOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 300 || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.hostname.includes('*')) return undefined;
  return url.origin === value.toLowerCase() ? url.origin : undefined;
}

function isTimeZone(value: unknown): value is string {
  try {
    return typeof value === 'string' && value.length <= 64 && new Intl.DateTimeFormat('en', { timeZone: value }) !== undefined;
  } catch {
    return false;
  }
}

function invalid(what: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, `web settings: ${what}`);
}

/** A name on one line, without anything that cannot be seen or that turns the text around it. */
const BRAND_NAME = /^[^\p{C}\p{Zl}\p{Zp}]{1,60}$/u;

function checkBrand(brand: unknown): WebBrand {
  const { name, color, ...rest } = (typeof brand === 'object' && brand !== null ? brand : {}) as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof name !== 'string' || name.trim() === '' || !BRAND_NAME.test(name)) throw invalid('brand needs a name of 1 to 60 characters on one line, and takes a color beside it');
  if (color !== undefined && (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color))) throw invalid('the color of the brand is written as #rrggbb');
  return { name: name.trim(), ...(color === undefined ? {} : { color: color.toLowerCase() }) };
}

function checkSettings(value: WebSettings): WebSettings {
  if (typeof value !== 'object' || value === null || !Object.keys(value).every((key) => ['origins', 'timeZone', 'limits', 'brand'].includes(key))) throw invalid('only origins, timeZone, limits and brand can be set');
  if (!Array.isArray(value.origins) || value.origins.length > MAX_ORIGINS) throw invalid(`origins must list up to ${MAX_ORIGINS} origins`);
  const origins = value.origins.map((origin) => {
    const known = normaliseOrigin(origin);
    if (known === undefined) throw invalid('an origin is written as https://host or https://host:port, without a path or a wildcard');
    return known;
  });
  if (value.timeZone !== undefined && !isTimeZone(value.timeZone)) throw invalid('timeZone must be an IANA name such as Asia/Dubai');
  const limits = value.limits ?? {};
  const fits = Object.entries(limits).every(([name, limit]) => (LIMITS as readonly string[]).includes(name) && Number.isSafeInteger(limit) && (limit as number) >= 1);
  if (!fits) throw invalid(`limits are whole numbers for ${LIMITS.join(', ')}`);
  return { origins: [...new Set(origins)], limits: { ...limits }, ...(value.timeZone === undefined ? {} : { timeZone: value.timeZone }), ...(value.brand === undefined ? {} : { brand: checkBrand(value.brand) }) };
}

export interface WebSettingsDeps {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly identity: Pick<IdentityPort, 'authorize'>;
  readonly clock: Clock;
  readonly limits: PlatformConfig['limits'];
}

export function createWebSettings({ storage, ledger, identity, clock, limits }: WebSettingsDeps): WebSettingsStore {
  const zones = new Map<string, string>();
  const remember = (scope: TenantScope, zone: string | undefined): void => {
    zones.delete(scope.tenantId);
    if (zone === undefined) return;
    if (zones.size >= MAX_ZONES) zones.delete(zones.keys().next().value as string);
    zones.set(scope.tenantId, zone);
  };
  const read: WebSettingsStore['read'] = async (scope) => {
    const stored = await storage.kv.get<JsonObject>(scope, NAMESPACE, KEY);
    const settings = stored === undefined ? { origins: [], limits: {} } : checkSettings(stored.value as unknown as WebSettings);
    remember(scope, settings.timeZone);
    return { settings, version: stored?.version ?? 0 };
  };
  return Object.freeze({
    read,
    get: async (scope) => (await read(scope)).settings,
    async set(scope, given, by, { ifVersion } = {}) {
      await identity.authorize(scope, by, 'tenant.manage');
      const settings = checkSettings(given);
      if (ifVersion !== undefined && ((await storage.kv.get(scope, NAMESPACE, KEY))?.version ?? 0) !== ifVersion) throw new PlatformError(ErrorCodes.CONFLICT, 'web settings: they were changed since they were looked at');
      const data = settings as unknown as JsonObject;
      await ledger.append(scope, { type: 'server.web.configured', actor: { kind: by.kind, id: by.id }, subject: 'settings:web', data, occurredAt: isoTimestamp(clock) });
      await storage.kv.set(scope, NAMESPACE, KEY, data, ifVersion === undefined ? {} : { ifVersion });
      remember(scope, settings.timeZone);
      return settings;
    },
    limitsOf(settings) {
      const lowest = (name: keyof WebLimits): number => Math.min(limits[name], settings.limits[name] ?? limits[name]);
      return { requestBytes: lowest('requestBytes'), tenantRequestsPerMinute: lowest('tenantRequestsPerMinute'), customerRequestsPerMinute: lowest('customerRequestsPerMinute') };
    },
    timeZone: (tenant) => zones.get(tenant.id),
  } satisfies WebSettingsStore);
}
