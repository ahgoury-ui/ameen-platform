/**
 * The way in. Each request passes the same steps in the same order: the address's own limit, the
 * tenant of the host name, the site that asks, the caller, the limits of the caller and of the
 * tenant. A step that cannot be done refuses the request. Nothing of a body is read before that.
 */
import type { IncomingMessage } from 'node:http';
import type { Identity } from '@ameen/identity';
import { ErrorCodes, PlatformError, SecretValue, isPlatformError, isoTimestamp, platformScope, tenantScope, type Clock, type InboundCredential, type IsoTimestamp, type PlatformStoragePort, type Principal, type Tenant, type TenantScope } from '@ameen/kernel';
import { RESERVED_TENANT, reservedScope } from '../platform-log.js';
import type { Refusals } from '../refusals.js';
import { isServedAt, trialAt } from '../trials/door.js';
import type { TrialSignIn } from '../trials/sign-in.js';
import { normaliseOrigin, type WebLimits, type WebSettings, type WebSettingsStore } from '../web-settings.js';
import type { Addresses } from './address.js';
import { AddressGate, Lines, type RateLimits } from './limits.js';
import { HttpError, type Headers } from './reply.js';

/** A request whose tenant is known. */
export interface Arrival {
  readonly address: string;
  readonly receivedAt: IsoTimestamp;
  readonly tenant: Tenant;
  readonly scope: TenantScope;
  readonly settings: WebSettings;
  readonly limits: WebLimits;
  /** Headers that let the site that asked read the answer. Empty when no site asked, or one that may not. */
  readonly cors: Headers;
}

export interface Visit extends Arrival {
  readonly principal: Principal;
}

/** A request to the admin side: about the tenant of its host, or at the platform's own. */
export interface StaffArrival {
  readonly level: 'tenant' | 'platform';
  /** As the browser has it, with the port. */
  readonly host: string;
  readonly address: string;
  readonly scope: TenantScope;
  readonly tenant?: Tenant;
}

/** A request of which only the host is known, and with it the tenant. */
export interface HostArrival {
  readonly host: string;
  readonly address: string;
  readonly scope: TenantScope;
  readonly tenant: Tenant;
}

export interface EntranceOptions {
  readonly addresses: Addresses;
  readonly identity: Identity;
  readonly platform: Pick<PlatformStoragePort, 'tenants'>;
  readonly web: WebSettingsStore;
  readonly rates: RateLimits;
  readonly refusals: Refusals;
  readonly clock: Clock;
  /** The host name of the operator's own console. */
  readonly consoleHost?: string;
  /** The domain of the trials, and who signs in to one. Without it none is served. */
  readonly trials?: { readonly domain: string; readonly signIn: Pick<TrialSignIn, 'authenticate'> };
  /** Requests one address may send to one node in a minute, whatever they ask for. */
  readonly perAddress: number;
  /** Tokens of one address above its limit of failed sign-ins that may be under check or wait for it. Each holds a place of its tenant. */
  readonly checksInLine?: number;
}

export interface Entrance {
  /** Finds the tenant and checks the site that asks. */
  arrive(request: IncomingMessage): Promise<Arrival>;
  /** Signs the caller in and counts the request. */
  admit(request: IncomingMessage, arrival: Arrival): Promise<Visit>;
  arriveForStaff(request: IncomingMessage): Promise<StaffArrival>;
  /**
   * The tenant of a host, for a notice of a provider and for a page a customer was sent to. `few`:
   * the customers of a tenant come through few addresses there, so the limit of an address does not hold.
   * `serves`: whether the tenant has what is asked for. One that has not is answered, and counted
   * against the address, as a host of nobody.
   */
  arriveAtHost(request: IncomingMessage, options: { readonly few: boolean; readonly serves?: (scope: TenantScope) => Promise<boolean> }): Promise<HostArrival>;
  /** Signs in a member of staff and nobody else. */
  admitStaff(arrival: StaffArrival, credential: InboundCredential): Promise<Principal>;
}

const UNKNOWN_PER_MINUTE = 60;
/** Tokens of an address above its limit of failed sign-ins: how many are checked at once, and how many may wait where nothing else is said. */
const CHECKED_AT_ONCE = 4;
const CHECKS_WAITING = 256;
const KNOWN_HOST_MS = 60_000;
const MAX_KNOWN_HOSTS = 5000;

function credentialOf(request: IncomingMessage): InboundCredential {
  const header = request.headers.authorization;
  if (header === undefined) return { kind: 'none' };
  const token = /^Bearer ([\x21-\x7e]+)$/i.exec(header)?.[1];
  if (token === undefined) throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'server: the authorization header is not a bearer token');
  return { kind: 'bearer', token: new SecretValue(token) };
}

class Door implements Entrance {
  readonly #options: EntranceOptions;
  readonly #gate: AddressGate;
  readonly #strangers: AddressGate;
  readonly #checks: Lines;
  /** Host names that led to a tenant lately. An address that asked for many unknown names can still use these. */
  readonly #known = new Map<string, number>();

  constructor(options: EntranceOptions) {
    this.#options = options;
    const now = (): number => options.clock.now();
    this.#checks = new Lines(CHECKED_AT_ONCE, options.checksInLine === undefined ? CHECKS_WAITING : Math.max(1, options.checksInLine - CHECKED_AT_ONCE));
    this.#gate = new AddressGate({ now, perMinute: options.perAddress });
    this.#strangers = new AddressGate({ now, perMinute: UNKNOWN_PER_MINUTE });
  }

  async #tenantAt(host: string | undefined, address: string): Promise<Tenant> {
    const { identity, platform, clock } = this.#options;
    const name = (host ?? '').slice(0, 262);
    const isKnown = (this.#known.get(name) ?? 0) > clock.now();
    if (!isKnown && this.#strangers.over(address)) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'unknown_hosts', 60);
    try {
      // Only the host name says whose request this is. A credential must then be one of that tenant.
      const trial = trialAt(name, this.#options.trials?.domain);
      const tenantId = trial ?? (await identity.resolveTenant({ credential: { kind: 'none' }, host: name }));
      const tenant = tenantId === RESERVED_TENANT ? undefined : (await platform.tenants.get(platformScope(), tenantId))?.tenant;
      if (tenant?.status !== 'active' || !isServedAt(tenant, trial, clock)) throw new PlatformError(ErrorCodes.TENANT_MISSING, 'server: the tenant of this host is not in service');
      if (this.#known.size >= MAX_KNOWN_HOSTS) this.#known.clear();
      this.#known.set(name, clock.now() + KNOWN_HOST_MS);
      return tenant;
    } catch (error) {
      if (!isPlatformError(error) || error.code === ErrorCodes.UNAVAILABLE) throw error;
      throw this.#stranger(address, error);
    }
  }

  /** The same words for a name nobody has, for a tenant that is not in service, and for one that has not what was asked for. */
  #stranger(address: string, cause?: unknown): PlatformError {
    this.#strangers.hit(address);
    return new PlatformError(ErrorCodes.TENANT_MISSING, 'server: no tenant is served at this host', { cause });
  }

  /** Answers to a site the tenant listed, and to the tenant's own host. Any other site is refused, and gets no header that would let it read why. */
  #corsOf(origin: string, host: string | undefined, settings: WebSettings): Headers | undefined {
    const known = normaliseOrigin(origin);
    if (known === undefined) return undefined;
    const own = host !== undefined && new URL(known).host === host.toLowerCase();
    return own || settings.origins.includes(known) ? { 'access-control-allow-origin': known, 'cross-origin-resource-policy': 'cross-origin' } : undefined;
  }

  async arrive(request: IncomingMessage): Promise<Arrival> {
    const { addresses, clock, web, refusals } = this.#options;
    const receivedAt = isoTimestamp(clock);
    const address = addresses.client(request);
    if (this.#gate.hit(address).over) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'address_over_limit', 60);
    const host = addresses.host(request);
    const tenant = await this.#tenantAt(host, address);
    const scope = tenantScope(tenant.id);
    const settings = await web.get(scope);
    const { origin } = request.headers;
    const cors = origin === undefined ? {} : this.#corsOf(origin, host, settings);
    if (cors === undefined) {
      refusals.note(scope, 'server.request.refused', address, { reason: 'origin_not_allowed', origin: normaliseOrigin(origin) ?? 'unreadable' });
      throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'origin_not_allowed');
    }
    return { address, receivedAt, tenant, scope, settings, limits: web.limitsOf(settings), cors };
  }

  /**
   * Who calls. The limit on failed sign-ins answers those who fail: many customers can share an
   * address, so one who has a valid token, or none, is served whatever others there do. Above the
   * limit a failure is not recorded any more, and few tokens of the address are checked at once.
   */
  async #signIn({ scope, address, tenant }: Pick<StaffArrival, 'scope' | 'address' | 'tenant'>, credential: InboundCredential, as: 'staff' | 'customer'): Promise<Principal> {
    const { identity, rates, trials } = this.#options;
    // A trial knows its one person and nobody else: no issuer, no key and nobody of the operator's is asked about there.
    const authenticate: Identity['authenticate'] = tenant?.trial ? async () => (trials ? trials.signIn.authenticate(tenant, scope, credential, as) : Promise.reject(new PlatformError(ErrorCodes.UNAUTHENTICATED, 'server: trials are not served here'))) : (...given) => identity.authenticate(...given);
    if (credential.kind === 'none') return authenticate(scope, credential);
    const failedWith = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.UNAUTHENTICATED;
    if (!(await rates.overSignIns(scope, address))) {
      try {
        return await authenticate(scope, credential);
      } catch (error) {
        if (failedWith(error)) await rates.failedSignIn(scope, address);
        throw error;
      }
    }
    return this.#checks.run(`${scope.tenantId} ${address}`, async () => {
      try {
        return await authenticate(scope, credential, { unrecorded: true });
      } catch (error) {
        throw failedWith(error) ? rates.signInRefusal() : error;
      }
    });
  }

  async admit(request: IncomingMessage, arrival: Arrival): Promise<Visit> {
    const { identity, rates, refusals } = this.#options;
    const { scope, address, limits } = arrival;
    const principal = await this.#signIn(arrival, credentialOf(request), 'customer');
    if (principal.kind !== 'customer') {
      refusals.note(scope, 'server.request.refused', address, { reason: 'not_a_customer', kind: principal.kind });
      throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'not_a_customer');
    }
    await identity.authorize(scope, principal, 'chat.use');
    await rates.take(scope, principal.authLevel === 'anonymous' ? `address:${address}` : `customer:${principal.id}`, limits);
    return { ...arrival, principal };
  }

  async arriveForStaff(request: IncomingMessage): Promise<StaffArrival> {
    const { addresses, consoleHost } = this.#options;
    const address = addresses.client(request);
    if (this.#gate.hit(address).over) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'address_over_limit', 60);
    const host = (addresses.host(request) ?? '').slice(0, 262).toLowerCase();
    if (consoleHost !== undefined && host.replace(/:\d{1,5}$/, '') === consoleHost) return { level: 'platform', host, address, scope: reservedScope(platformScope()) };
    const tenant = await this.#tenantAt(host, address);
    return { level: 'tenant', host, address, scope: tenantScope(tenant.id), tenant };
  }

  async arriveAtHost(request: IncomingMessage, { few, serves }: Parameters<Entrance['arriveAtHost']>[1]): Promise<HostArrival> {
    const { addresses } = this.#options;
    const address = addresses.client(request);
    if (!few && this.#gate.hit(address).over) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'address_over_limit', 60);
    const host = (addresses.host(request) ?? '').slice(0, 262).toLowerCase();
    const tenant = await this.#tenantAt(host, address);
    const scope = tenantScope(tenant.id);
    if (serves && !(await serves(scope))) throw this.#strangers.over(address) ? new HttpError(ErrorCodes.RATE_LIMITED, 429, 'unknown_hosts', 60) : this.#stranger(address);
    return { host, address, scope, tenant };
  }

  async admitStaff(arrival: StaffArrival, credential: InboundCredential): Promise<Principal> {
    const { rates, refusals } = this.#options;
    const principal = await this.#signIn(arrival, credential, 'staff');
    // Without the minutes that clocks may differ by: a token that was signed out is remembered until its own end, not longer.
    if (principal.expiresAt !== undefined && this.#options.clock.now() >= Date.parse(principal.expiresAt)) throw new HttpError(ErrorCodes.UNAUTHENTICATED, 401, 'token_expired');
    if (principal.kind !== 'staff') {
      refusals.note(arrival.scope, 'server.request.refused', arrival.address, { reason: 'not_staff', kind: principal.kind });
      throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'not_staff');
    }
    await rates.takeStaff(arrival.scope, `staff:${principal.id}`);
    return principal;
  }
}

export function createEntrance(options: EntranceOptions): Entrance {
  return new Door(options);
}
