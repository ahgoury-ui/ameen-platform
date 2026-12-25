/**
 * Sessions of the web channel. The server makes the id, at random, and keeps for whom it was made:
 * for one signed-in customer, or for somebody who has not signed in and who then holds the id as a
 * secret. A session that does not exist, has ended or is somebody else's is answered in the same
 * words, so that an id tells nothing.
 */
import { ErrorCodes, PlatformError, type CryptoRegistry, type JsonObject, type Principal, type StoragePort, type TenantScope } from '@ameen/kernel';

const NAMESPACE = 'server.sessions';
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
  const write = (scope: TenantScope, key: string, owner: string): Promise<number> => storage.kv.set(scope, NAMESPACE, key, { owner, usedAt: now() }, { ttlMs: LIFETIME_MS });
  return {
    async open(scope, principal) {
      const id = `s_${crypto.randomToken(32)}`;
      await write(scope, digest(id), ownerOf(principal));
      return id;
    },
    async check(scope, sessionId, principal) {
      const key = digest(sessionId);
      const session = (await storage.kv.get<JsonObject>(scope, NAMESPACE, key))?.value;
      const owner = ownerOf(principal);
      if (session === undefined || session['owner'] !== owner) {
        if (session !== undefined) onForeign(scope);
        throw new PlatformError(ErrorCodes.NOT_FOUND, 'server: no such session for this caller', { details: { reason: 'session_unknown' } });
      }
      if (now() - Number(session['usedAt']) > HOUR) await write(scope, key, owner);
    },
  };
}
