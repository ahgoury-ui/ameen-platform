/**
 * Limits on requests. The counts that matter are kept in the store, so that they hold for all
 * nodes together. In front of them stands a small gate in memory, per address, that keeps a flood
 * from reaching the store at all; it forgets the oldest address when it is full.
 */
import { ErrorCodes, type CryptoRegistry, type StoragePort, type TenantScope } from '@ameen/kernel';
import { HttpError } from './reply.js';

const MINUTE = 60_000;
const NAMESPACE = 'server.rate';

export class AddressGate {
  readonly #windows = new Map<string, { minute: number; count: number }>();
  readonly #now: () => number;
  readonly #perMinute: number;
  readonly #maxAddresses: number;

  constructor(options: { readonly now: () => number; readonly perMinute: number; readonly maxAddresses?: number }) {
    this.#now = options.now;
    this.#perMinute = options.perMinute;
    this.#maxAddresses = options.maxAddresses ?? 20_000;
  }

  /** Counts one request. `over` is true once the address has used up its minute. */
  hit(address: string): { readonly over: boolean } {
    const minute = Math.floor(this.#now() / MINUTE);
    let window = this.#windows.get(address);
    if (window?.minute !== minute) {
      this.#windows.delete(address);
      if (this.#windows.size >= this.#maxAddresses) this.#windows.delete(this.#windows.keys().next().value as string);
      this.#windows.set(address, (window = { minute, count: 0 }));
    }
    window.count += 1;
    return { over: window.count > this.#perMinute };
  }

  /** Whether the address has used up its minute, without counting. */
  over(address: string): boolean {
    const window = this.#windows.get(address);
    return window?.minute === Math.floor(this.#now() / MINUTE) && window.count >= this.#perMinute;
  }

  get size(): number {
    return this.#windows.size;
  }
}

/**
 * Lines of work, one per name: few at once, some waiting in turn, no more than that. A line exists
 * only while it is used.
 */
export class Lines {
  readonly #lines = new Map<string, { running: number; readonly waiting: (() => void)[] }>();
  readonly #atOnce: number;
  readonly #maxWaiting: number;
  constructor(atOnce: number, maxWaiting: number) {
    this.#atOnce = atOnce;
    this.#maxWaiting = maxWaiting;
  }

  async run<T>(name: string, work: () => Promise<T>): Promise<T> {
    const line = this.#lines.get(name) ?? { running: 0, waiting: [] };
    this.#lines.set(name, line);
    if (line.running < this.#atOnce) line.running += 1;
    else {
      if (line.waiting.length >= this.#maxWaiting) throw new HttpError(ErrorCodes.UNAVAILABLE, 503, 'line_full', 1);
      await new Promise<void>((resolve) => void line.waiting.push(resolve));
    }
    try {
      return await work();
    } finally {
      // Who waits longest takes over the place.
      const next = line.waiting.shift();
      if (next) next();
      else if ((line.running -= 1) === 0) this.#lines.delete(name);
    }
  }
}

export interface RateLimits {
  /** Counts one request of a customer and of the tenant. Refuses with `rate_limited` above either limit. */
  take(scope: TenantScope, who: string, limits: { readonly tenantRequestsPerMinute: number; readonly customerRequestsPerMinute: number }): Promise<void>;
  /** Counts one request of a member of staff. Apart from the customers', so that no number of those keeps staff from the kill switch. */
  takeStaff(scope: TenantScope, who: string): Promise<void>;
  /** Whether this address failed to sign in to the tenant too often lately. */
  overSignIns(scope: TenantScope, address: string): Promise<boolean>;
  failedSignIn(scope: TenantScope, address: string): Promise<void>;
  /** The answer to an attempt that fails above the limit. */
  signInRefusal(): HttpError;
}

export interface RateLimitOptions {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly crypto: Pick<CryptoRegistry, 'hash'>;
  readonly now: () => number;
  /** Told once per limit and minute, by the node whose request went over. */
  readonly onLimit: (scope: TenantScope, limit: 'tenant' | 'customer' | 'staff' | 'sign_in') => void;
  /** Failed sign-ins per address and tenant in ten minutes. Default 30. */
  readonly failedSignIns?: number;
}

const SIGN_IN_WINDOW = 10 * MINUTE;
const STAFF_PER_MINUTE = 600;

export function createRateLimits(options: RateLimitOptions): RateLimits {
  const { storage, crypto, now, onLimit, failedSignIns = 30 } = options;
  // A key never shows whose count it is.
  const keyOf = (kind: string, who: string, window: number): string => `${kind}:${who === '' ? 'all' : crypto.hash('sha-256', who).value}:${window}`;
  const refuse = (seconds: number): HttpError => new HttpError(ErrorCodes.RATE_LIMITED, 429, 'rate_limited', Math.max(1, seconds));
  const secondsLeft = (window: number): number => Math.ceil((window - (now() % window)) / 1000);

  const count = async (scope: TenantScope, kind: 'tenant' | 'customer' | 'staff', who: string, limit: number): Promise<void> => {
    const total = await storage.kv.increment(scope, NAMESPACE, keyOf(kind, who, Math.floor(now() / MINUTE)), 1, { ttlMs: 2 * MINUTE });
    if (total <= limit) return;
    if (total === limit + 1) onLimit(scope, kind);
    throw refuse(secondsLeft(MINUTE));
  };
  const signInKey = (address: string): string => keyOf('sign_in', address, Math.floor(now() / SIGN_IN_WINDOW));
  return {
    async take(scope, who, limits) {
      // The customer first: requests one customer has too many of are not taken from the others.
      await count(scope, 'customer', who, limits.customerRequestsPerMinute);
      await count(scope, 'tenant', '', limits.tenantRequestsPerMinute);
    },
    takeStaff: async (scope, who) => count(scope, 'staff', who, STAFF_PER_MINUTE),
    overSignIns: async (scope, address) => ((await storage.kv.get<number>(scope, NAMESPACE, signInKey(address)))?.value ?? 0) >= failedSignIns,
    signInRefusal: () => refuse(secondsLeft(SIGN_IN_WINDOW)),
    async failedSignIn(scope, address) {
      const failed = await storage.kv.increment(scope, NAMESPACE, signInKey(address), 1, { ttlMs: 2 * SIGN_IN_WINDOW });
      if (failed === failedSignIns) onLimit(scope, 'sign_in');
    },
  };
}
