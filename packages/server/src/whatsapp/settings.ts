/**
 * Whether a tenant is reached by WhatsApp: the id of its number, and where three secrets lie. Two
 * people turn it on, because conversations then pass through another company. One person turns it
 * off, at once. Decision 0124.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type JsonObject, type KeyValueStore, type LocalizedText, type TenantScope } from '@ameen/kernel';
import type { Secrets } from '@ameen/model-gateway';

/** Where the provider is reached when the operator says nothing else. */
export const PROVIDER_API = 'https://graph.facebook.com/v26.0';
export const WHATSAPP_NAMESPACE = 'server.whatsapp';
const KEY = 'settings';

/** What whoever approves the channel approves, word for word. */
export const PASSES: LocalizedText = Object.freeze({
  en: 'Customers can write to you by WhatsApp. What they write and what they are answered passes through the provider of WhatsApp, which can read it and keeps it under its own terms. The platform keeps the number of whoever writes, sealed, for 48 hours after their last message, and for 400 days a code from which the number cannot be read.',
  ar: 'يمكن للعملاء مراسلتكم عبر واتساب. يمر ما يكتبونه وما يُجابون به عبر مزوّد واتساب، الذي يستطيع قراءته ويحتفظ به وفق شروطه. تحتفظ المنصة برقم من يكتب، مختومًا، لمدة 48 ساعة بعد آخر رسالة له، وتحتفظ لمدة 400 يوم برمز لا يمكن قراءة الرقم منه.',
});

export interface WhatsAppSettings {
  /** The provider's id of the business number. It is not the number. */
  readonly numberId: string;
  /** Where the secret lies with which the provider signs. */
  readonly appSecretRef: string;
  /** Where the word lies by which the provider asks whether the address is ours. */
  readonly webhookWordRef: string;
  readonly accessTokenRef: string;
}
interface Kept extends WhatsAppSettings {
  readonly on: boolean;
  readonly changedAt: string;
}
export interface WhatsAppView {
  readonly on: boolean;
  readonly settings: WhatsAppSettings | null;
  /** Of what is set, for whoever replaces it. */
  readonly version: number;
}

const REFS = ['appSecretRef', 'webhookWordRef', 'accessTokenRef'] as const;
const invalid = (what: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `whatsapp: ${what}`);

export interface SettingsDeps {
  readonly kv: KeyValueStore;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly secrets: Pick<Secrets, 'mayUse'>;
  readonly clock: Clock;
}

export function checkSettings(secrets: SettingsDeps['secrets'], scope: TenantScope, value: unknown): WhatsAppSettings {
  const given = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (Object.keys(given).sort().join() !== ['numberId', ...REFS].sort().join()) throw invalid('numberId, appSecretRef, webhookWordRef and accessTokenRef are set, and nothing else');
  const { numberId } = given;
  if (typeof numberId !== 'string' || !/^\d{1,32}$/.test(numberId)) throw invalid('numberId is the id of the number at the provider: digits only');
  const refs = REFS.map((name) => {
    const ref = given[name];
    if (typeof ref !== 'string' || !/^[^:\s]+:./.test(ref) || !secrets.mayUse(scope, ref)) throw invalid(`${name} is not where the credentials of this tenant lie`);
    return [name, ref] as const;
  });
  return { numberId, ...(Object.fromEntries(refs) as unknown as Omit<WhatsAppSettings, 'numberId'>) };
}

export interface SettingsStore {
  view(scope: TenantScope): Promise<WhatsAppView>;
  /** What is in force. `undefined` while the channel is off. */
  current(scope: TenantScope): Promise<WhatsAppSettings | undefined>;
  check(scope: TenantScope, value: unknown): WhatsAppSettings;
  /** For the change two people decided, over the version that was seen. */
  set(scope: TenantScope, value: unknown, by: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
  /** Turns it off at once. Says whether it was on. */
  off(scope: TenantScope, by: { readonly actor: ActorRef; readonly reason: string }): Promise<boolean>;
}

export function createSettings({ kv, ledger, secrets, clock }: SettingsDeps): SettingsStore {
  const read = async (scope: TenantScope): Promise<{ readonly kept?: Kept; readonly version: number }> => {
    const found = await kv.get<JsonObject>(scope, WHATSAPP_NAMESPACE, KEY);
    return found ? { kept: found.value as unknown as Kept, version: found.version } : { version: 0 };
  };
  const plain = ({ numberId, appSecretRef, webhookWordRef, accessTokenRef }: WhatsAppSettings): WhatsAppSettings => ({ numberId, appSecretRef, webhookWordRef, accessTokenRef });
  return {
    async view(scope) {
      const { kept, version } = await read(scope);
      return { on: kept?.on === true, settings: kept?.on === true ? plain(kept) : null, version };
    },
    async current(scope) {
      const { kept } = await read(scope);
      return kept?.on === true ? plain(kept) : undefined;
    },
    check: (scope, value) => checkSettings(secrets, scope, value),
    async set(scope, value, { actor, changeId, replaces }) {
      const settings = checkSettings(secrets, scope, value);
      const { version } = await read(scope);
      if (version !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'whatsapp: it was changed since this was asked for');
      const at = isoTimestamp(clock);
      // The record comes first: nothing takes effect that the ledger does not know. The references name places and no secrets.
      await ledger.append(scope, { type: 'whatsapp.channel.configured', actor, subject: 'settings:whatsapp', data: { on: true, changeId, settings: { ...settings } }, occurredAt: at });
      await kv.set(scope, WHATSAPP_NAMESPACE, KEY, { ...settings, on: true, changedAt: at }, { ifVersion: version });
    },
    async off(scope, { actor, reason }) {
      for (;;) {
        const { kept, version } = await read(scope);
        if (kept?.on !== true) return false;
        const at = isoTimestamp(clock);
        await ledger.append(scope, { type: 'whatsapp.channel.configured', actor, subject: 'settings:whatsapp', data: { on: false, reason }, occurredAt: at });
        try {
          await kv.set(scope, WHATSAPP_NAMESPACE, KEY, { ...plain(kept), on: false, changedAt: at } satisfies Kept as unknown as JsonObject, { ifVersion: version });
          return true;
        } catch (error) {
          // Somebody changed it in the same moment. A way out does not wait for that: once more, over what is there now.
          if (!(error instanceof PlatformError) || error.code !== ErrorCodes.CONFLICT) throw error;
        }
      }
    },
  };
}
