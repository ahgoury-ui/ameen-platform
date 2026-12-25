/**
 * Fetching the published keys of token issuers. The address is a tenant's to name, so the request
 * goes through the outbound guard: the name is resolved, a private address is refused unless the
 * operator listed it, and the connection goes to the address that was checked.
 */
import type { Outbound } from '@ameen/action-gateway';
import type { KeySetFetcher } from '@ameen/identity';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { RESERVED_TENANT } from './platform-log.js';

const MAX_BYTES = 65_536;

export function createGuardedKeySetFetcher(outbound: Pick<Outbound, 'check' | 'send'>): KeySetFetcher {
  return async (uri) => {
    if (!URL.canParse(uri) || new URL(uri).protocol !== 'https:') throw new PlatformError(ErrorCodes.FORBIDDEN, 'key sets are fetched over https only');
    // Entries of the allow list that are for one tenant do not count here: one address is fetched for all.
    const pinned = await outbound.check(RESERVED_TENANT, uri);
    const reply = await outbound.send(pinned, { method: 'GET', headers: { accept: 'application/json' }, maxResponseBytes: MAX_BYTES, timeoutMs: 5000 });
    if (reply.status !== 200) throw new PlatformError(ErrorCodes.UNAVAILABLE, `the key set address answered ${reply.status}`);
    return new TextDecoder('utf-8', { fatal: true }).decode(reply.body);
  };
}
