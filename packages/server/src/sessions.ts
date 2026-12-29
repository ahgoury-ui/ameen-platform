/**
 * Sessions of the web channel. The server makes the id, at random, and keeps for whom it was made:
 * for one signed-in customer, or for somebody who has not signed in and who then holds the id as a
 * secret. A session that does not exist, has ended or is somebody else's is answered in the same
 * words, so that an id tells nothing.
 */
import { ErrorCodes, PlatformError, createPersonIndex, isPlatformError, type CryptoRegistry, type DataSubjectSource, type JsonObject, type Principal, type StoragePort, type TenantScope } from '@ameen/kernel';

const NAMESPACE = 'server.sessions';
const PERSON_SESSIONS = 'server.person_sessions';
const HOUR = 3_600_000;
const LIFETIME_MS = 24 * HOUR;

export interface Sessions {
  open(scope: TenantScope, principal: Principal): Promise<string>;
  /** Resolves when the session is this caller's and goes on; `not_found` otherwise. */
  check(scope: TenantScope, sessionId: string, principal: Principal): Promise<void>;
}

export interface SessionsOptions {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken'>;
  readonly now: () => number;
  /** Told of a session that was asked for by somebody it does not belong to. */
  readonly onForeign: (scope: TenantScope) => void;
}

export function createSessions({ storage, crypto, now, onForeign }: SessionsOptions): Sessions {
  // The store holds neither the id, which is a secret, nor the customer's identifier.
  const digest = (value: string): string => crypto.hash('sha-256', value).value;
  const ownerOf = (principal: Principal): string => (principal.authLevel === 'anonymous' ? '' : digest(`${principal.kind}:${principal.id}`));
  const people = createPersonIndex(storage.kv, crypto, PERSON_SESSIONS);
  const write = async (scope: TenantScope, key: string, principal: Principal, ifVersion: number): Promise<void> => {
    if (principal.authLevel !== 'anonymous') await people.add(scope, principal.id, key, { ttlMs: LIFETIME_MS });
    await storage.kv.set(scope, NAMESPACE, key, { owner: ownerOf(principal), usedAt: now() }, { ttlMs: LIFETIME_MS, ifVersion });
  };
  return {
    async open(scope, principal) {
      const id = `s_${crypto.randomToken(32)}`;
      await write(scope, digest(id), principal, 0);
      return id;
    },
    async check(scope, sessionId, principal) {
      const key = digest(sessionId);
      const entry = await storage.kv.get<JsonObject>(scope, NAMESPACE, key);
      const session = entry?.value;
      if (entry === undefined || session === undefined || session['owner'] !== ownerOf(principal)) {
        if (session !== undefined) onForeign(scope);
        throw new PlatformError(ErrorCodes.NOT_FOUND, 'server: no such session for this caller', { details: { reason: 'session_unknown' } });
      }
      // Only over the session that was read: one that was erased meanwhile does not come back. Another request may have moved its time first.
      if (now() - Number(session['usedAt']) > HOUR) await write(scope, key, principal, entry.version).catch((error: unknown) => {
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
      });
    },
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
        if (session) found.push({ lastUsedAt: new Date(Number(session['usedAt'])).toISOString() });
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
