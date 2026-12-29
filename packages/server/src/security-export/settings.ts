/**
 * Where the security events of a tenant go: one address of the customer's own, and the reference
 * of the secret that opens it. It is set and switched off by two people. Each setting is a record
 * of the ledger, and the export begins with that very record. When it is switched off, what came
 * before is still sent, and last of all that it was switched off. When it moves to another address,
 * the old one is told in the same way: nobody ends the watching unseen.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type CryptoRegistry, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { Secrets } from '@ameen/model-gateway';

export const EXPORT_NAMESPACE = 'server.security_export';
const KEY = 'settings';
/** Where the delivery keeps its place. */
export const STATE = 'state';
/** For so long the end of an export that was switched off is still brought to the receiver. */
const LAST_WORDS_MS = 24 * 3_600_000;
/** For so long an address that was replaced is tried, before everything goes to the new one. The new one waits meanwhile. */
const FAREWELL_MS = 15 * 60_000;

export interface SecurityExportSettings {
  /** An https address without a query, so that no secret is written into it. */
  readonly url: string;
  /** Where the secret lies that is sent as `Authorization`. The secret itself is stored nowhere here. */
  readonly credentialRef: string;
  /** The word before the secret, such as `Bearer` or `Splunk`. */
  readonly scheme: string;
}
/** An address that was replaced, and the record that says so, which is the last it gets. */
export interface Left extends SecurityExportSettings {
  readonly until: number;
  readonly leftAt: string;
}
/** As it is kept. */
export interface KeptExport extends SecurityExportSettings {
  readonly on: boolean;
  /** The record of the ledger with which this export began. One that is switched on again begins anew. */
  readonly begins: number;
  /** The record with which it ends. */
  readonly ends?: number;
  readonly changedAt: string;
  /** Addresses that took events and were replaced since, the oldest first. */
  readonly before?: readonly Left[];
  /** Mixed into the codes of people, so that nobody outside can try names. Kept while the tenant exists, so that a person keeps their code. */
  readonly salt: string;
}

/** Whether an export has nothing more to say: it was switched off, and that was delivered or could not be for a day. */
export function isOver({ on, ends = 0, changedAt }: KeptExport, after: number, now: number): boolean {
  return !on && (after >= ends || now - Date.parse(changedAt) > LAST_WORDS_MS);
}

/** The addresses that still have to hear that they were replaced. `told`: when the last one was replaced that has heard it. A time, because numbers of records are used again after a ledger lost its end. */
export function stillToTell({ before = [] }: KeptExport, told: string | undefined, now: number): readonly Left[] {
  return before.filter(({ leftAt }) => Date.parse(leftAt) > Date.parse(told ?? '1970-01-01') && now - Date.parse(leftAt) <= FAREWELL_MS);
}

/** Whether the present address has taken something. While others are still to be told, and until the last was given up, it was one of them. */
function hasTaken({ before = [] }: KeptExport, { deliveredAt, told }: { readonly deliveredAt?: unknown; readonly told?: unknown }): boolean {
  const last = before.at(-1)?.leftAt;
  if (typeof deliveredAt !== 'string') return false;
  return last === undefined || last === told || Date.parse(deliveredAt) - Date.parse(last) > FAREWELL_MS;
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
  /** One that is switched on again before its end was delivered goes on where it was. `heard`: its address has taken something. */
  async function goingOn(scope: TenantScope, kept: KeptExport): Promise<{ readonly begins: number; readonly heard: boolean; readonly before: readonly Left[] } | undefined> {
    const found = (await storage.kv.get<JsonObject>(scope, EXPORT_NAMESPACE, STATE))?.value;
    const state = found?.['begins'] === kept.begins ? found : undefined;
    if (isOver(kept, Number(state?.['after'] ?? 0), clock.now())) return undefined;
    return { begins: kept.begins, heard: hasTaken(kept, state ?? {}), before: stillToTell(kept, state?.['told'] as string | undefined, clock.now()) };
  }
  return {
    read,
    async set(scope, value, { actor, changeId, replaces }) {
      const settings = value === null ? undefined : checkExport(secrets, scope, value);
      const { kept, version } = await read(scope);
      if (version !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'security export: it was changed since this was asked for');
      if (settings === undefined && kept?.on !== true) throw new PlatformError(ErrorCodes.CONFLICT, 'security export: it is off');
      const going = kept && (await goingOn(scope, kept));
      const at = isoTimestamp(clock);
      // The record comes first: nothing takes effect that the ledger does not know. The reference names a place and no secret.
      const { sequence } = await ledger.append(scope, { type: 'security.export.configured', actor, subject: 'settings:security-export', data: { to: settings ? new URL(settings.url).host : 'off', changeId, ...(settings ? { settings: { ...settings } } : {}) }, occurredAt: at });
      const salt = kept?.salt ?? Buffer.from(crypto.randomBytes(32)).toString('base64url');
      const left: readonly Left[] = kept && going?.heard && settings && settings.url !== kept.url ? [{ url: kept.url, credentialRef: kept.credentialRef, scheme: kept.scheme, until: sequence, leftAt: at }] : [];
      const before = [...(going?.before ?? []), ...left];
      const next: KeptExport = settings === undefined ? { ...(kept as KeptExport), on: false, ends: sequence, changedAt: at } : { ...settings, on: true, begins: going?.begins ?? sequence, changedAt: at, salt, ...(before.length > 0 ? { before } : {}) };
      await storage.kv.set(scope, EXPORT_NAMESPACE, KEY, next as unknown as JsonObject, { ifVersion: version });
    },
  };
}
