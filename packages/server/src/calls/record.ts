/**
 * What is kept of a call while it lasts: one sealed record under a keyed digest of the provider's
 * id, so that any server can go on with it. The number of the caller is not in it. It is gone when
 * the call has ended, and two hours after the call began in any case.
 */
import type { Caught, Script, ScriptItem } from '@ameen/channels';
import { ErrorCodes, PlatformError, createPersonIndex, isPlatformError, type AuthLevel, type CryptoRegistry, type JsonObject, type KeyValueStore, type PersonIndex, type TenantKeysPort, type TenantScope, type TurnInput } from '@ameen/kernel';

export const CALLS = 'server.calls';
export const CODES = 'server.calls.codes';
export const LINKED = 'server.calls.linked';
const HOUR = 3_600_000;
const KEPT_MS = 2 * HOUR;

/** Somebody who signed in on the site keyed in the digits of it, in this call. */
export interface CallerIn {
  readonly customerId: string;
  readonly level: AuthLevel;
  readonly name?: string;
  /** What they may read beside what everybody may. */
  readonly labels?: readonly string[];
  readonly since: string;
  readonly until: number;
}
/** A sign-in that is not on record yet, and since when somebody sees to it. */
export interface Due {
  readonly at: number;
  readonly who: Pick<CallerIn, 'customerId' | 'level'>;
}
export interface Question {
  /** What a spoken yes has to name. */
  readonly id?: string;
  readonly yes: TurnInput;
  readonly no: TurnInput;
}
export interface Call {
  readonly sessionId: string;
  readonly locale: string;
  readonly begun: number;
  /** Until when its minutes were counted. */
  readonly at: number;
  /** Milliseconds the caller was on the line for us, and how many of them the ledger has. See `time.ts`. */
  readonly used?: number;
  readonly timed?: number;
  /** The step that is waited for. */
  readonly step: number;
  /** The answer to the step before it. The provider may ask for it again. */
  readonly last: { readonly step: number; readonly script: Script };
  /** What this step brought, written down before anything is done with it. */
  readonly heard?: { readonly caught: Caught; readonly at: number; /** The turn of it that could not run. The same one twice is its answer. */ readonly failedTurn?: string };
  readonly agreed?: true;
  /** How often the notice was said. */
  readonly asked: number;
  readonly question?: Question;
  /** The step at which they were told how to sign in. They look for the digits since then: see `awaitsDigits`. */
  readonly signing?: number;
  /** A value was asked for: digits are that. */
  readonly value?: true;
  /** What was said last, to be said again. */
  readonly said: readonly ScriptItem[];
  /** What is left of a long answer. */
  readonly rest?: readonly string[];
  /** Steps without a word, in a row. */
  readonly silent: number;
  /** Wrong digits in this call. */
  readonly tries: number;
  readonly signedIn?: CallerIn;
  /** Written with the sign-in, and taken out when the ledger has it. Nothing is done for them before. */
  readonly due?: Due;
  /** A request waits for a person, or a person has it. */
  readonly person?: true;
  /** What takes that request back. */
  readonly leave?: string;
  /** The last message of a person that was read out. */
  readonly after?: string;
  /** Nothing more is said in it. */
  readonly ended?: true;
}

export interface Records {
  nameOf(scope: TenantScope, call: string): Promise<string>;
  get(scope: TenantScope, key: string): Promise<Call | undefined>;
  /** `undefined` when it is there already. */
  begin(scope: TenantScope, key: string, call: Call): Promise<Call | undefined>;
  /** Changes the record over what is there. `undefined` from `make` leaves it. There is nothing to change when it is gone. */
  change(scope: TenantScope, key: string, make: (now: Call) => Call | undefined): Promise<Call | undefined>;
  /** Removes it, and that a customer signed in there. */
  forget(scope: TenantScope, key: string): Promise<boolean>;
  /** Notes in which call somebody signs in, before the call says so. It is there longer than the call. */
  link(scope: TenantScope, customerId: string, key: string): Promise<void>;
  /** By a customer: their calls and their digits. */
  readonly linked: PersonIndex;
  newSession(): string;
}
/** What a step makes of a call. `undefined` takes something out of it. */
export type Patch = { readonly [K in keyof Call]?: Call[K] | undefined };
export interface RecordsDeps {
  readonly kv: KeyValueStore;
  readonly keys: Pick<TenantKeysPort, 'digest'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken'>;
  readonly now: () => number;
}

/** The names under which the index of a person holds something. */
export const CALL_MARK = 'call.';
export const CODE_MARK = 'code.';
export const signedInNow = (call: Pick<Call, 'signedIn'> | undefined, now: number): CallerIn | undefined => (call?.signedIn && call.signedIn.until > now ? call.signedIn : undefined);
/** So many steps are given to somebody who looks for the digits: about four minutes of silence, and the digits live for five. */
export const MOST_SIGNING = 20;
/** Whether the step the call waits for may be the digits of the site. */
export const awaitsDigits = ({ signing, step }: Pick<Call, 'signing' | 'step'>): boolean => signing !== undefined && step - signing <= MOST_SIGNING;
export const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
/** An erasure of this person runs, or began since the stamp. No other conflict is that: a store in which others were quicker says the same word. */
export class Erased extends Error {
  constructor(cause: unknown) {
    super('telephone: the data of this person is being erased', { cause });
  }
}
/** Only for what the `ErasurePort` answers. */
export async function unlessErased<T>(asked: Promise<T>): Promise<T> {
  try {
    return await asked;
  } catch (error) {
    throw isConflict(error) ? new Erased(error) : error;
  }
}

export function createRecords({ kv, keys, crypto, now }: RecordsDeps): Records {
  const linked = createPersonIndex(kv, crypto, LINKED);
  const ttl = ({ begun }: Pick<Call, 'begun'>): number => Math.max(1, begun + KEPT_MS - now());
  const read = async (scope: TenantScope, key: string): Promise<{ readonly call?: Call; readonly version: number }> => {
    const found = await kv.get<JsonObject>(scope, CALLS, key);
    return found ? { call: found.value as unknown as Call, version: found.version } : { version: 0 };
  };
  const write = (scope: TenantScope, key: string, call: Call, ifVersion: number): Promise<number> => kv.set(scope, CALLS, key, JSON.parse(JSON.stringify(call)) as JsonObject, { ifVersion, ttlMs: ttl(call) });
  return {
    linked,
    newSession: () => `s_${crypto.randomToken(32)}`,
    nameOf: async (scope, call) => (await keys.digest(scope, 'call', call)).replace(/^[^:]*:/, ''),
    get: async (scope, key) => (await read(scope, key)).call,
    async begin(scope, key, call) {
      try {
        await write(scope, key, call, 0);
        return call;
      } catch (error) {
        if (isConflict(error)) return undefined;
        throw error;
      }
    },
    async change(scope, key, make) {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const { call, version } = await read(scope, key);
        const next = call && make(call);
        if (!next) return call;
        try {
          await write(scope, key, next, version);
          return next;
        } catch (error) {
          if (!isConflict(error)) throw error;
        }
      }
      throw new PlatformError(ErrorCodes.UNAVAILABLE, 'telephone: the call changes too often');
    },
    async forget(scope, key) {
      const { call } = await read(scope, key);
      const gone = await kv.delete(scope, CALLS, key);
      if (call?.signedIn) await linked.remove(scope, call.signedIn.customerId, `${CALL_MARK}${key}`);
      return gone;
    },
    link: (scope, customerId, key) => linked.add(scope, customerId, `${CALL_MARK}${key}`, { ttlMs: KEPT_MS + HOUR }),
  };
}
