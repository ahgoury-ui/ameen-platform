/**
 * What records call a session. The id of a session is a secret: for somebody who has not signed in
 * it is all they have to show, and whoever holds it can go on with their conversation. So whatever
 * is written down and read by others (the ledger, receipts, the record of a turn, usage) names the
 * session by this digest. It is the same in all of them, belongs to one tenant, and leads to no
 * session. It is made of letters alone, so that no search for numbers takes a part of it for one.
 */
import type { CryptoRegistry } from './crypto/index.js';
import { canonicalJson } from './json.js';
import { lettersOf } from './line.js';

const NAME = /^ses_[a-h]{44}$/;

export function sessionName(crypto: Pick<CryptoRegistry, 'hash'>, tenantId: string, sessionId: string): string {
  const { value } = crypto.hash('sha-256', canonicalJson(['ameen.session-v1', tenantId, sessionId]));
  return `ses_${lettersOf(value)}`;
}

/** For whoever looks for a session: by the name records have for it, or by its id. */
export const nameOfSession = (crypto: Pick<CryptoRegistry, 'hash'>, tenantId: string, given: string): string => (NAME.test(given) ? given : sessionName(crypto, tenantId, given));
