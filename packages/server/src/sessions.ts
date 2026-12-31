/**
 * Sessions of the web channel. The server makes the id, at random, and keeps for whom it was made:
 * for one signed-in customer, or for somebody who has not signed in and who then holds the id as a
 * secret. A session that does not exist, has ended or is somebody else's is answered in the same
 * words, so that an id tells nothing.
 */
import { ErrorCodes, PlatformError, createPersonIndex, isPlatformError, type CryptoRegistry, type DataSubjectSource, type ErasurePort, type JsonObject, type JsonValue, type KeyValueStore, type Principal, type StoragePort, type TenantScope } from '@ameen/kernel';

const NAMESPACE = 'server.sessions';
const PERSON_SESSIONS = 'server.person_sessions';
const HOUR = 3_600_000;
const LIFETIME_MS = 24 * HOUR;

export interface Sessions {
  open(scope: TenantScope, principal: Principal): Promise<string>;
  /** Resolves when the session is this caller's and goes on; `not_found` otherwise. With the stamp a turn of it holds on to, for somebody who has signed in. */
  check(scope: TenantScope, sessionId: string, principal: Principal): Promise<string | undefined>;
  /** Keeps with a session of this caller to which notice on speaking they agreed. */
  agree(scope: TenantScope, sessionId: string, principal: Principal, notice: string): Promise<void>;
  /** Whether they agreed to this very notice, in this session. */
  agreed(scope: TenantScope, sessionId: string, notice: string): Promise<boolean>;
}

export interface SessionsOptions {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken'>;
  readonly erasures: ErasurePort;
  readonly now: () => number;
  /** Told of a session that was asked for by somebody it does not belong to. */
  readonly onForeign: (scope: TenantScope) => void;
}

interface Writing {
  readonly kv: KeyValueStore;
  readonly digest: (value: string) => string;
  readonly check: Sessions['check'];
  readonly write: (scope: TenantScope, key: string, principal: Principal, ifVersion: number, voice?: JsonValue) => Promise<void>;
  readonly forget: (scope: TenantScope, key: string, principal: Principal) => Promise<void>;
  readonly now: () => number;
}

/** To which notice on speaking somebody agreed. It is kept with the session and goes with it. */
function agreements({ kv, digest, check, write, forget, now }: Writing): Pick<Sessions, 'agree' | 'agreed'> {
  return {
    async agree(scope, sessionId, principal, notice) {
      const key = digest(sessionId);
      for (;;) {
        await check(scope, sessionId, principal);
        const entry = await kv.get<JsonObject>(scope, NAMESPACE, key);
        try {
          // Over the session that was read, and never as a new one: one that was erased meanwhile stays erased.
          if (entry) return await write(scope, key, principal, entry.version, { notice, at: now() });
        } catch (error) {
          if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
          if ((await kv.get(scope, NAMESPACE, key)) === undefined) await forget(scope, key, principal);
        }
      }
    },
    async agreed(scope, sessionId, notice) {
      const voice = (await kv.get<JsonObject>(scope, NAMESPACE, digest(sessionId)))?.value['voice'];
      return (voice as JsonObject | undefined)?.['notice'] === notice;
    },
  };
}

export function createSessions({ storage, crypto, erasures, now, onForeign }: SessionsOptions): Sessions {
  // The store holds neither the id, which is a secret, nor the customer's identifier.
  const digest = (value: string): string => crypto.hash('sha-256', value).value;
  const ownerOf = (principal: Principal): string => (principal.authLevel === 'anonymous' ? '' : digest(`${principal.kind}:${principal.id}`));
  const people = createPersonIndex(storage.kv, crypto, PERSON_SESSIONS);
  const signedIn = ({ authLevel }: Principal): boolean => authLevel !== 'anonymous';
  const stampOf = async (scope: TenantScope, principal: Principal): Promise<string | undefined> => (signedIn(principal) ? erasures.stamp(scope, principal.id) : undefined);
  const write = async (scope: TenantScope, key: string, principal: Principal, ifVersion: number, voice?: JsonValue): Promise<void> => {
    if (signedIn(principal)) await people.add(scope, principal.id, key, { ttlMs: LIFETIME_MS });
    await storage.kv.set(scope, NAMESPACE, key, { owner: ownerOf(principal), usedAt: now(), ...(voice === undefined ? {} : { voice }) }, { ttlMs: LIFETIME_MS, ifVersion });
  };
  const forget = async (scope: TenantScope, key: string, principal: Principal): Promise<void> => {
    await storage.kv.delete(scope, NAMESPACE, key);
    if (signedIn(principal)) await people.remove(scope, principal.id, key);
  };
  const check: Sessions['check'] = async (scope, sessionId, principal) => {
    const key = digest(sessionId);
    // Before the session is looked at: whoever is erased from here on is not served by what was read.
    const stamp = await stampOf(scope, principal);
    const entry = await storage.kv.get<JsonObject>(scope, NAMESPACE, key);
    const session = entry?.value;
    if (entry === undefined || session === undefined || session['owner'] !== ownerOf(principal)) {
      if (session !== undefined) onForeign(scope);
      throw new PlatformError(ErrorCodes.NOT_FOUND, 'server: no such session for this caller', { details: { reason: 'session_unknown' } });
    }
    // Only over the session that was read: one that was erased meanwhile does not come back. Another request may have moved its time first.
    if (now() - Number(session['usedAt']) > HOUR) await write(scope, key, principal, entry.version, session['voice']).catch(async (error: unknown) => {
      if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
      if ((await storage.kv.get(scope, NAMESPACE, key)) === undefined) await forget(scope, key, principal);
    });
    return stamp;
  };
  return {
    check,
    async open(scope, principal) {
      const id = `s_${crypto.randomToken(32)}`;
      const stamp = await stampOf(scope, principal);
      await write(scope, digest(id), principal, 0);
      if (stamp !== undefined) await erasures.holds(scope, principal.id, stamp).catch(async (error: unknown) => {
        await forget(scope, digest(id), principal);
        throw error;
      });
      return id;
    },
    ...agreements({ kv: storage.kv, digest, check, write, forget, now }),
  };
}

/** The sessions of a person, by when they were last used. Neither the id, which is a secret, nor the person is in them. */
export function sessionsSource({ storage, crypto }: Pick<SessionsOptions, 'storage'> & { readonly crypto: Pick<CryptoRegistry, 'hash'> }): DataSubjectSource {
  const people = createPersonIndex(storage.kv, crypto, PERSON_SESSIONS);
  return {
    name: 'web-sessions',
    async collect(scope, subjectId) {
      const found: JsonObject[] = [];
      for (const key of await people.names(scope, subjectId)) {
        const session = (await storage.kv.get<JsonObject>(scope, NAMESPACE, key))?.value;
        const voice = session?.['voice'] as JsonObject | undefined;
        if (session) found.push({ lastUsedAt: new Date(Number(session['usedAt'])).toISOString(), ...(voice === undefined ? {} : { agreedToSpeakAt: new Date(Number(voice['at'])).toISOString() }) });
      }
      return found;
    },
    async erase(scope, subjectId) {
      let erased = 0;
      for (const key of await people.names(scope, subjectId)) {
        if (await storage.kv.delete(scope, NAMESPACE, key)) erased += 1;
        await people.remove(scope, subjectId, key);
      }
      return erased;
    },
  };
}
