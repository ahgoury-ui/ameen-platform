/**
 * How a caller becomes a customer who has signed in: eight digits that the tenant's site shows to
 * whoever is signed in there, keyed into the telephone. They go from the site to the call and
 * never the other way: digits a call would name could be a stranger's, brought to a customer to
 * type. Decision 0126.
 */
import { decodeToken } from '@ameen/identity';
import { ErrorCodes, PlatformError, type CryptoRegistry, type ErasurePort, type JsonObject, type KeyValueStore, type Principal, type TenantKeysPort, type TenantScope } from '@ameen/kernel';
import type { Trust } from '@ameen/trust';
import { CODES, CODE_MARK, Erased, isConflict, unlessErased, type CallerIn, type Records } from './record.js';

export const CODE_MS = 5 * 60_000;
export const CODE_DIGITS = 8;
/** Wrong digits in one call, and at one tenant in an hour. */
export const TRIES_IN_A_CALL = 5;
export const WRONG_IN_AN_HOUR = 30;
const HOUR = 3_600_000;
/** Others who write the same digits at the same moment are few. */
const ATTEMPTS = 5;
const LONGEST_MS = HOUR;
const RATE = 'server.rate';

interface Code {
  readonly who: CallerIn;
  readonly until: number;
  /** The step of the call that keyed them in. Looked at again, it is still that. */
  readonly usedBy?: string;
}
/** `wrong` is not counted yet: whoever takes the step says so with `missed`, once for it. */
export type Redeemed =
  | { readonly how: 'wrong' | 'over' | 'consent' }
  /** `stamp`: given for them before the digits were taken, so that an erasure since then is noticed. */
  | { readonly how: 'in'; readonly who: CallerIn; readonly key: string; readonly stamp: string };

export interface Codes {
  /** New digits for a customer who signed in on the site. Earlier ones of theirs are void. */
  offer(scope: TenantScope, who: Principal): Promise<string>;
  redeem(scope: TenantScope, digits: string, at: { readonly call: string; readonly step: number }): Promise<Redeemed>;
  /** Counts wrong digits, for all calls of the tenant. */
  missed(scope: TenantScope): Promise<void>;
  /** Removes digits that were used. */
  spent(scope: TenantScope, customerId: string, key: string): Promise<void>;
}
export interface CodesDeps {
  readonly kv: KeyValueStore;
  readonly keys: Pick<TenantKeysPort, 'digest'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomBytes'>;
  readonly records: Records;
  readonly erasures: ErasurePort;
  readonly consent: Pick<Trust['consent'], 'check'>;
  readonly requiredConsent: readonly string[];
  readonly now: () => number;
  /** Told once an hour, when no digits are taken any more. */
  readonly onOver: (scope: TenantScope) => Promise<void>;
}

/** The name in the token they signed in with, for the model gateway to hide. */
function nameIn({ subjectToken }: Principal): { readonly name?: string } {
  const name = subjectToken === undefined ? undefined : decodeToken(subjectToken.reveal()).claims['name'];
  return typeof name === 'string' && name.trim() !== '' && name.length <= 200 ? { name: name.trim() } : {};
}

class Digits implements Codes {
  readonly #deps: CodesDeps;

  constructor(deps: CodesDeps) {
    this.#deps = deps;
  }

  async #keyOf(scope: TenantScope, digits: string): Promise<string> {
    return (await this.#deps.keys.digest(scope, 'call', `code\n${digits}`)).replace(/^[^:]*:/, '');
  }

  #random(): string {
    let digits = '';
    while (digits.length < CODE_DIGITS) for (const byte of this.#deps.crypto.randomBytes(16)) if (byte < 250 && digits.length < CODE_DIGITS) digits += String(byte % 10);
    return digits;
  }

  async #drop(scope: TenantScope, customerId: string, key: string): Promise<void> {
    await this.#deps.kv.delete(scope, CODES, key);
    await this.#deps.records.linked.remove(scope, customerId, `${CODE_MARK}${key}`);
  }

  async offer(scope: TenantScope, who: Principal): Promise<string> {
    const { kv, records: { linked }, erasures, now } = this.#deps;
    if (who.kind !== 'customer' || who.authLevel === 'anonymous') throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'telephone: only somebody who has signed in is given digits');
    const stamp = await erasures.stamp(scope, who.id);
    for (const name of await linked.names(scope, who.id)) if (name.startsWith(CODE_MARK)) await this.#drop(scope, who.id, name.slice(CODE_MARK.length));
    const ends = Date.parse(who.expiresAt ?? '');
    const caller: CallerIn = {
      // Digits can be told to somebody: they are never worth a fresh proof of who it is.
      customerId: who.id, level: who.authLevel === 'step_up' ? 'authenticated' : who.authLevel, ...nameIn(who), ...(who.accessLabels && who.accessLabels.length > 0 ? { labels: who.accessLabels } : {}), since: who.authenticatedAt,
      until: Math.min(now() + LONGEST_MS, Number.isFinite(ends) ? ends : now() + LONGEST_MS),
    };
    for (;;) {
      const digits = this.#random();
      const key = await this.#keyOf(scope, digits);
      // First the way by which an erasure finds them, and it is there longer than they are.
      await linked.add(scope, who.id, `${CODE_MARK}${key}`, { ttlMs: CODE_MS + HOUR });
      try {
        await kv.set(scope, CODES, key, JSON.parse(JSON.stringify({ who: caller, until: now() + CODE_MS } satisfies Code)) as JsonObject, { ttlMs: CODE_MS, ifVersion: 0 });
      } catch (error) {
        if (!isConflict(error)) throw error;
        // Somebody else has these very digits now.
        await linked.remove(scope, who.id, `${CODE_MARK}${key}`);
        continue;
      }
      await erasures.holds(scope, who.id, stamp).catch(async (error: unknown) => {
        await this.#drop(scope, who.id, key);
        throw error;
      });
      return digits;
    }
  }

  #wrongKey(): string {
    return `calls:${this.#deps.crypto.hash('sha-256', `wrong\n${Math.floor(this.#deps.now() / HOUR)}`).value}`;
  }

  async missed(scope: TenantScope): Promise<void> {
    if ((await this.#deps.kv.increment(scope, RATE, this.#wrongKey(), 1, { ttlMs: 2 * HOUR })) === WRONG_IN_AN_HOUR) await this.#deps.onOver(scope);
  }

  async redeem(scope: TenantScope, digits: string, { call, step }: { readonly call: string; readonly step: number }): Promise<Redeemed> {
    const { kv, consent, requiredConsent, erasures, now } = this.#deps;
    if (((await kv.get<number>(scope, RATE, this.#wrongKey()))?.value ?? 0) >= WRONG_IN_AN_HOUR) return { how: 'over' };
    const key = await this.#keyOf(scope, digits);
    const mine = `${call}:${step}`;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const found = await kv.get<JsonObject>(scope, CODES, key);
      const code = found?.value as unknown as Code | undefined;
      if (!found || !code || code.until <= now() || code.who.until <= now() || (code.usedBy !== undefined && code.usedBy !== mine)) return { how: 'wrong' };
      for (const purpose of requiredConsent) if (!(await consent.check(scope, { subjectId: code.who.customerId, purpose })).granted) return { how: 'consent' };
      try {
        const stamp = await unlessErased(erasures.stamp(scope, code.who.customerId));
        // Written over what was read, also the second time: of two calls with the same digits one signs in, and digits that an erasure took meanwhile sign nobody in.
        await kv.set(scope, CODES, key, { ...found.value, usedBy: mine }, { ifVersion: found.version, ttlMs: Math.max(1, code.until - now()) });
        return { how: 'in', who: code.who, key, stamp };
      } catch (error) {
        if (error instanceof Erased) return { how: 'wrong' };
        // Somebody wrote it in between. It may have been this very step, on another server: that is looked at again.
        if (!isConflict(error)) throw error;
      }
    }
    throw new PlatformError(ErrorCodes.UNAVAILABLE, 'telephone: the digits change too often');
  }

  spent(scope: TenantScope, customerId: string, key: string): Promise<void> {
    return this.#drop(scope, customerId, key);
  }
}

export const createCodes = (deps: CodesDeps): Codes => new Digits(deps);
