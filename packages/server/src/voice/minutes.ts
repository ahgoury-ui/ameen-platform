/** How long is heard and spoken in a day, for all servers together: for the tenant what it was set to, for one customer half an hour of it. */
import { ErrorCodes, type CryptoRegistry, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import { HttpError } from '../http/reply.js';

const DAY = 86_400_000;
const NAMESPACE = 'server.rate';
export const ONE_CUSTOMER_MINUTES = 30;

export interface Minutes {
  /** Counts before anything is sent to a provider, and refuses what would go over. What was refused or failed stays counted. */
  take(scope: TenantScope, who: string, seconds: number, perDay: number): Promise<void>;
}

export interface MinutesDeps {
  readonly kv: Pick<KeyValueStore, 'increment'>;
  readonly crypto: Pick<CryptoRegistry, 'hash'>;
  readonly now: () => number;
  readonly onLimit: (scope: TenantScope) => void;
}

export function createMinutes({ kv, crypto, now, onLimit }: MinutesDeps): Minutes {
  return {
    async take(scope, who, seconds, perDay) {
      const day = Math.floor(now() / DAY);
      const used = Math.max(1, Math.ceil(seconds));
      // The customer first: what one has too much of is not taken from the others. A key never shows whose it is.
      for (const [name, minutes] of [[`one\n${who}`, Math.min(ONE_CUSTOMER_MINUTES, perDay)], ['all', perDay]] as const) {
        const total = await kv.increment(scope, NAMESPACE, `voice:${crypto.hash('sha-256', `${day}\n${name}`).value}`, used, { ttlMs: 2 * DAY });
        if (total <= minutes * 60) continue;
        if (total - used <= minutes * 60) onLimit(scope);
        throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'voice_minutes', Math.ceil((DAY - (now() % DAY)) / 1000));
      }
    },
  };
}
