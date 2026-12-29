/**
 * What records call a session. The id of a session is a secret: for somebody who has not signed in
 * it is all they have to show, and whoever holds it can go on with their conversation. So whatever
 * is written down and read by others (the ledger, receipts, the record of a turn, usage) names the
 * session by this digest. It is the same in all of them, belongs to one tenant, and leads to no
 * session. It is made of letters alone, so that no search for numbers takes a part of it for one.
 */
import type { CryptoRegistry } from './crypto/index.js';
import { canonicalJson } from './json.js';

const NAME = /^ses_[a-h]{44}$/;
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** 22 characters of a digest are 132 bits: nobody finds two sessions of one name. */
const KEPT = 22;
const letter = (eighth: number): string => 'abcdefgh'[eighth] as string;

export function sessionName(crypto: Pick<CryptoRegistry, 'hash'>, tenantId: string, sessionId: string): string {
  const { value } = crypto.hash('sha-256', canonicalJson(['ameen.session-v1', tenantId, sessionId]));
  return `ses_${[...value.slice(0, KEPT)].map((sign) => BASE64URL.indexOf(sign)).map((six) => letter(six >> 3) + letter(six & 7)).join('')}`;
}

/** For whoever looks for a session: by the name records have for it, or by its id. */
export const nameOfSession = (crypto: Pick<CryptoRegistry, 'hash'>, tenantId: string, given: string): string => (NAME.test(given) ? given : sessionName(crypto, tenantId, given));
