/**
 * The sign-in of the one person of a trial, made and checked here and nowhere else. It is a random
 * word and no token: what it opens is found in the data of the one trial it was made for, under its
 * digest, and at any other tenant and at the operator's console it is nothing. Nobody's identity is
 * proved by it, only an address. See decision 0128.
 */
import { ErrorCodes, PlatformError, SecretValue, isPlatformError, isTrialId, isoTimestamp, type Clock, type CryptoRegistry, type InboundCredential, type IsoTimestamp, type JsonObject, type Principal, type StoragePort, type Tenant, type TenantScope } from '@ameen/kernel';

export const TRIAL_SIGN_IN = 'server.trial.sign-in';
/** From the page behind the link to the host of the trial. */
const HAND_MS = 60_000;
export const CONSOLE_MS = 12 * 60 * 60_000;
const CHAT_MS = 60 * 60_000;
export const TRIAL_OWNER = 'trial-owner';
export const TRIAL_CUSTOMER = 'trial-customer';

type Kind = 'hand' | 'console' | 'chat';
interface Kept {
  readonly kind: Kind;
  readonly at: string;
  readonly until: string;
  /** The sign-in of the console it came from, and ends with. */
  readonly of?: string;
}

export interface TrialSignIn {
  /** A word that leads into the trial once, within a minute. Only the way from a mailed link makes one. */
  hand(scope: TenantScope): Promise<string>;
  /** Takes that word for the one a browser keeps. `undefined` when it was used, or is over, or was never made. */
  enter(scope: TenantScope, word: string): Promise<{ readonly word: string; readonly until: IsoTimestamp } | undefined>;
  /** A word for the chat page, for whoever is signed in. */
  chat(scope: TenantScope, consoleWord: string): Promise<string>;
  /** Who it is, or `unauthenticated`. A word for one side is nothing at the other. */
  authenticate(tenant: Tenant, scope: TenantScope, credential: InboundCredential, as: 'staff' | 'customer'): Promise<Principal>;
  /** Whether the word of a browser's cookie is good now. */
  isIn(tenant: Tenant, scope: TenantScope, consoleWord: string): Promise<boolean>;
  end(scope: TenantScope, consoleWord: string): Promise<void>;
}

export interface TrialSignInDeps {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken'>;
  readonly clock: Clock;
}

const nobody = (): PlatformError => new PlatformError(ErrorCodes.UNAUTHENTICATED, 'server: nobody is signed in to this trial', { details: { reason: 'trial_sign_in' } });

export function createTrialSignIn({ storage: { kv }, crypto, clock }: TrialSignInDeps): TrialSignIn {
  const nameOf = (kind: Kind, word: string): string => crypto.hash('sha-256', `trial ${kind}\n${word}`).value;
  const mustBeTrial = ({ tenantId }: TenantScope): void => {
    if (!isTrialId(tenantId)) throw nobody();
  };
  async function make(scope: TenantScope, kind: Kind, until: number, more: Pick<Kept, 'of'> = {}): Promise<string> {
    mustBeTrial(scope);
    const word = crypto.randomToken(32);
    const now = clock.now();
    await kv.set(scope, TRIAL_SIGN_IN, nameOf(kind, word), { kind, at: isoTimestamp(clock), until: new Date(until).toISOString(), ...more } satisfies Kept as unknown as JsonObject, { ifVersion: 0, ttlMs: Math.max(1, until - now) });
    return word;
  }
  async function keptAt(scope: TenantScope, kind: Kind, name: string): Promise<Kept | undefined> {
    mustBeTrial(scope);
    const found = (await kv.get<JsonObject>(scope, TRIAL_SIGN_IN, name))?.value as unknown as Kept | undefined;
    return found?.kind === kind && Date.parse(found.until) > clock.now() ? found : undefined;
  }
  const read = (scope: TenantScope, kind: Kind, word: string): Promise<Kept | undefined> => keptAt(scope, kind, nameOf(kind, word));

  const made: TrialSignIn = {
    async isIn(tenant, scope, word) {
      if (word === '') return false;
      return made.authenticate(tenant, scope, { kind: 'bearer', token: new SecretValue(word) }, 'staff').then(() => true, (error: unknown) => {
        if (isPlatformError(error) && error.code === ErrorCodes.UNAUTHENTICATED) return false;
        throw error;
      });
    },
    hand: (scope) => make(scope, 'hand', clock.now() + HAND_MS),
    async enter(scope, word) {
      // Whoever removes it has it: of two at the same time one.
      if (!(await read(scope, 'hand', word)) || !(await kv.delete(scope, TRIAL_SIGN_IN, nameOf('hand', word)))) return undefined;
      const until = clock.now() + CONSOLE_MS;
      return { word: await make(scope, 'console', until), until: new Date(until).toISOString() as IsoTimestamp };
    },
    async chat(scope, consoleWord) {
      const from = await read(scope, 'console', consoleWord);
      if (!from) throw nobody();
      return make(scope, 'chat', Math.min(clock.now() + CHAT_MS, Date.parse(from.until)), { of: nameOf('console', consoleWord) });
    },
    async authenticate(tenant, scope, credential, as) {
      if (!tenant.trial || tenant.id !== scope.tenantId || credential.kind !== 'bearer') throw nobody();
      const found = await read(scope, as === 'staff' ? 'console' : 'chat', credential.token.reveal());
      if (!found || (found.of !== undefined && !(await keptAt(scope, 'console', found.of)))) throw nobody();
      const ends = Math.min(Date.parse(found.until), Date.parse(tenant.trial.endsAt));
      if (ends <= clock.now()) throw nobody();
      const who = { tenantId: tenant.id, authLevel: 'authenticated', scopes: Object.freeze([]), authenticatedAt: found.at as IsoTimestamp, expiresAt: new Date(ends).toISOString() as IsoTimestamp } as const;
      return as === 'staff' ? Object.freeze({ kind: 'staff', id: TRIAL_OWNER, roles: Object.freeze(['auditor', 'operations']), ...who }) : Object.freeze({ kind: 'customer', id: TRIAL_CUSTOMER, roles: Object.freeze([]), ...who });
    },
    async end(scope, consoleWord) {
      mustBeTrial(scope);
      await kv.delete(scope, TRIAL_SIGN_IN, nameOf('console', consoleWord));
    },
  };
  return Object.freeze(made);
}
