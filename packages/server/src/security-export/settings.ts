/**
 * Where the security events of a tenant go: one address of the customer's own, and the reference
 * of the secret that opens it. It is set and switched off by two people. Each setting is a record
 * of the ledger, and the export begins with that very record. When it is switched off, what came
 * before is still sent, and last of all that it was switched off: nobody ends the watching unseen.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type CryptoRegistry, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { Secrets } from '@ameen/model-gateway';

export const EXPORT_NAMESPACE = 'server.security_export';
const KEY = 'settings';
/** Where the delivery keeps its place. */
export const STATE = 'state';
/** For so long the end of an export that was switched off is still brought to the receiver. */
const LAST_WORDS_MS = 24 * 3_600_000;

export interface SecurityExportSettings {
  /** An https address without a query, so that no secret is written into it. */
  readonly url: string;
  /** Where the secret lies that is sent as `Authorization`. The secret itself is stored nowhere here. */
  readonly credentialRef: string;
  /** The word before the secret, such as `Bearer` or `Splunk`. */
  readonly scheme: string;
}
/** As it is kept. */
export interface KeptExport extends SecurityExportSettings {
  readonly on: boolean;
  /** The record of the ledger with which this export began. One that is switched on again begins anew. */
  readonly begins: number;
  /** The record with which it ends. */
  readonly ends?: number;
  readonly changedAt: string;
  /** Mixed into the codes of people, so that nobody outside can try names. Kept while the tenant exists, so that a person keeps their code. */
  readonly salt: string;
}

/** Whether an export has nothing more to say: it was switched off, and that was delivered or could not be for a day. */
export function isOver({ on, ends = 0, changedAt }: KeptExport, after: number, now: number): boolean {
  return !on && (after >= ends || now - Date.parse(changedAt) > LAST_WORDS_MS);
}

const SCHEME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const invalid = (what: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `security export: ${what}`);

export interface ExportSettingsDeps {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly secrets: Pick<Secrets, 'mayUse'>;
  readonly clock: Clock;
  readonly crypto: Pick<CryptoRegistry, 'randomBytes'>;
}

export function checkExport(secrets: ExportSettingsDeps['secrets'], scope: TenantScope, value: unknown): SecurityExportSettings {
  const { url, credentialRef, scheme = 'Bearer', ...rest } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (Object.keys(rest).length > 0) throw invalid('only url, credentialRef and scheme can be set');
  const parsed = typeof url === 'string' && url.length <= 1024 && URL.canParse(url) ? new URL(url) : undefined;
  if (parsed?.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') throw invalid('url is an https address without a name, a password or a query');
  if (typeof scheme !== 'string' || !SCHEME.test(scheme)) throw invalid('scheme is one word, such as Bearer');
  if (typeof credentialRef !== 'string' || !/^[^:\s]+:./.test(credentialRef) || !secrets.mayUse(scope, credentialRef)) throw invalid('credentialRef is not where the credentials of this tenant lie');
  return { url: parsed.href, credentialRef, scheme };
}

export interface ExportSettings {
  read(scope: TenantScope): Promise<{ readonly kept?: KeptExport; readonly version: number }>;
  /** Sets it, or switches it off with `null`, over the version that was seen. For the change two people decided. */
  set(scope: TenantScope, value: unknown, by: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
}

export function createExportSettings({ storage, ledger, secrets, clock, crypto }: ExportSettingsDeps): ExportSettings {
  const read: ExportSettings['read'] = async (scope) => {
    const found = await storage.kv.get<JsonObject>(scope, EXPORT_NAMESPACE, KEY);
    return found === undefined ? { version: 0 } : { kept: found.value as unknown as KeptExport, version: found.version };
  };
  /** One that is switched on again before its end was delivered goes on where it was. */
  async function goesOn(scope: TenantScope, kept: KeptExport): Promise<boolean> {
    const state = (await storage.kv.get<JsonObject>(scope, EXPORT_NAMESPACE, STATE))?.value;
    return !isOver(kept, state?.['begins'] === kept.begins ? Number(state['after']) : 0, clock.now());
  }
  return {
    read,
    async set(scope, value, { actor, changeId, replaces }) {
      const settings = value === null ? undefined : checkExport(secrets, scope, value);
      const { kept, version } = await read(scope);
      if (version !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'security export: it was changed since this was asked for');
      if (settings === undefined && kept?.on !== true) throw new PlatformError(ErrorCodes.CONFLICT, 'security export: it is off');
      const begins = kept !== undefined && (await goesOn(scope, kept)) ? kept.begins : undefined;
      const at = isoTimestamp(clock);
      // The record comes first: nothing takes effect that the ledger does not know. The reference names a place and no secret.
      const { sequence } = await ledger.append(scope, { type: 'security.export.configured', actor, subject: 'settings:security-export', data: { to: settings ? new URL(settings.url).host : 'off', changeId, ...(settings ? { settings: { ...settings } } : {}) }, occurredAt: at });
      const salt = kept?.salt ?? Buffer.from(crypto.randomBytes(32)).toString('base64url');
      const next: KeptExport = settings === undefined ? { ...(kept as KeptExport), on: false, ends: sequence, changedAt: at } : { ...settings, on: true, begins: begins ?? sequence, changedAt: at, salt };
      await storage.kv.set(scope, EXPORT_NAMESPACE, KEY, next as unknown as JsonObject, { ifVersion: version });
    },
  };
}
