/**
 * The switch for the whole deployment: normal, safe mode or stopped. It is kept in the store, so
 * that one change reaches every node, and each node reads it again all the time. A node that cannot
 * read it for a while treats the deployment as stopped: a kill switch nobody can see is no switch.
 */
import type { RuntimeMode } from '@ameen/agent-runtime';
import { ErrorCodes, PlatformError, isoTimestamp, platformScope, type ActorRef, type AuditLedgerPort, type Clock, type JsonObject, type StoragePort } from '@ameen/kernel';
import { errorFields, type Log } from './log.js';
import { reservedScope } from './platform-log.js';

const NAMESPACE = 'platform.switches';
const KEY = 'mode';
const MODES: readonly RuntimeMode[] = ['normal', 'safe', 'stopped'];
const isMode = (value: unknown): value is RuntimeMode => (MODES as readonly unknown[]).includes(value);

export interface PlatformMode {
  /** The mode in force on this node, from its last reading. */
  current(): RuntimeMode;
  /** Reads the switch now. */
  refresh(): Promise<RuntimeMode>;
  /** Changes it for every node. Who may do so is decided by whoever calls this. Recorded before it takes effect. */
  set(change: { readonly mode: RuntimeMode; readonly by: ActorRef; readonly reason: string }): Promise<void>;
}

export interface PlatformModeOptions {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly ledger: Pick<AuditLedgerPort, 'appendPlatform'>;
  readonly clock: Clock;
  readonly log: Log;
  /** For how long the last reading counts when a new one cannot be had. Default 10 seconds. */
  readonly staleMs?: number;
}

/** Call its methods outside every tenant's flow, except `current`. */
export function createPlatformMode(options: PlatformModeOptions): PlatformMode {
  const { storage, ledger, clock, log, staleMs = 10_000 } = options;
  let known: { readonly mode: RuntimeMode; readonly at: number } | undefined;
  const current = (): RuntimeMode => (known !== undefined && clock.now() - known.at <= staleMs ? known.mode : 'stopped');
  return Object.freeze({
    current,
    async refresh() {
      try {
        const entry = await storage.kv.get<JsonObject>(reservedScope(platformScope()), NAMESPACE, KEY);
        const mode = entry === undefined ? 'normal' : entry.value['mode'];
        const next = { mode: isMode(mode) ? mode : 'stopped', at: clock.now() } as const;
        if (known !== undefined && known.mode !== next.mode) log('warn', 'platform.mode.changed', { mode: next.mode });
        known = next;
      } catch (error) {
        log('error', 'platform.mode.unreadable', errorFields(error));
      }
      return current();
    },
    async set({ mode, by, reason }) {
      if (!isMode(mode)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'server: unknown mode');
      const at = isoTimestamp(clock);
      const scope = platformScope();
      await ledger.appendPlatform(scope, { type: 'platform.mode.changed', actor: by, subject: 'platform:mode', data: { mode, reason: reason.slice(0, 200) }, occurredAt: at });
      await storage.kv.set(reservedScope(scope), NAMESPACE, KEY, { mode, at, by: { kind: by.kind, id: by.id } });
      known = { mode, at: clock.now() };
    },
  } satisfies PlatformMode);
}
