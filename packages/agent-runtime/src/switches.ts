/**
 * The kill switch and safe mode. A tenant's switch is kept in the tenant's own store; the switch
 * for the whole deployment is asked of the server. The stricter of the two holds. A change is
 * written to the ledger before it takes effect.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type JsonObject, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import type { RuntimeMode } from './types.js';

const SWITCHES = 'runtime.switches';
const KEY = 'mode';
const ORDER: readonly RuntimeMode[] = ['normal', 'safe', 'stopped'];

export const isMode = (value: unknown): value is RuntimeMode => (ORDER as readonly unknown[]).includes(value);
const stricter = (a: RuntimeMode, b: RuntimeMode): RuntimeMode => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

export interface Switches {
  /** The mode in force for the tenant now. A switch that cannot be read, or holds anything unknown, stops the tenant. */
  mode(scope: TenantScope): Promise<RuntimeMode>;
  /** Sets the tenant's switch. Who may do so is decided by whoever calls this. */
  set(scope: TenantScope, change: { readonly mode: RuntimeMode; readonly by: ActorRef; readonly reason: string }): Promise<void>;
}

export function createSwitches(deps: { readonly kv: KeyValueStore; readonly ledger: Pick<AuditLedgerPort, 'append'>; readonly clock: Clock; readonly platformMode?: () => RuntimeMode }): Switches {
  const platform = (): RuntimeMode => {
    if (!deps.platformMode) return 'normal';
    try {
      const mode = deps.platformMode();
      return isMode(mode) ? mode : 'stopped';
    } catch {
      return 'stopped';
    }
  };
  return {
    async mode(scope) {
      const whole = platform();
      if (whole === 'stopped') return whole;
      const entry = await deps.kv.get<JsonObject>(scope, SWITCHES, KEY);
      if (!entry) return whole;
      const own = entry.value['mode'];
      return isMode(own) ? stricter(own, whole) : 'stopped';
    },
    async set(scope, { mode, by, reason }) {
      if (!isMode(mode)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'runtime: unknown mode');
      const at = isoTimestamp(deps.clock);
      await deps.ledger.append(scope, { type: 'runtime.mode.changed', actor: by, subject: 'runtime:mode', data: { mode, reason: reason.slice(0, 200) }, occurredAt: at });
      await deps.kv.set(scope, SWITCHES, KEY, { mode, at, by: { kind: by.kind, id: by.id } });
    },
  };
}
