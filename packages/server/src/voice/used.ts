/** Puts how long a sound was on the ledger, from which a tenant's voice minutes are counted. Decision 0127. */
import { ErrorCodes, isPlatformError, isoTimestamp, type AuditLedgerPort, type Clock, type CryptoRegistry, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import { VOICE_USED } from '@ameen/trust';
import { errorFields, type Log } from '../log.js';

/** The longest a session lasts. */
const KEPT_MS = 86_400_000;

export interface UsedDeps {
  readonly kv: Pick<KeyValueStore, 'set'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly crypto: Pick<CryptoRegistry, 'hash'>;
  readonly clock: Clock;
  readonly log: Log;
}
export interface UsedSound {
  readonly what: 'heard' | 'spoken';
  readonly seconds: number;
  /** Names the sound within its session: the same recording or the same part of an answer again is no other one. */
  readonly of: string;
}

/**
 * After the provider answered, and before the customer has it: what failed is counted for nobody,
 * and what is asked for again, because the way back was cut or somebody wants to hear it once more,
 * is counted once. Should this not be possible the customer is served all the same, and it is not
 * counted: the sound is claimed first, so that a stop leaves it free rather than twice.
 */
export async function recordUsed({ kv, ledger, crypto, clock, log }: UsedDeps, scope: TenantScope, sessionId: string, { what, seconds, of }: UsedSound): Promise<void> {
  try {
    const name = `voice-used:${crypto.hash('sha-256', `${sessionId}\n${what}\n${of}`).value}`;
    const isNew = await kv.set(scope, 'server.rate', name, true, { ifVersion: 0, ttlMs: KEPT_MS }).then(() => true, (error: unknown) => {
      if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return false;
      throw error;
    });
    if (!isNew) return;
    await ledger.append(scope, { type: VOICE_USED, actor: { kind: 'system', id: 'server.voice' }, subject: 'voice:sound', data: { what, ms: Math.round(seconds * 1000), channel: 'web' }, occurredAt: isoTimestamp(clock) });
  } catch (error) {
    log('error', 'voice.not_counted', errorFields(error));
  }
}
