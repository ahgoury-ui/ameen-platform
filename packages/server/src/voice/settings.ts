/**
 * Whether customers of a tenant can speak: which of the operator's providers hears and speaks, and
 * for how many minutes a day. Two people turn it on, because what customers say then passes
 * through that provider. One person turns it off, at once. Decision 0125.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type JsonObject, type KeyValueStore, type LocalizedText, type TenantScope } from '@ameen/kernel';

export const VOICE_NAMESPACE = 'server.voice';
const KEY = 'settings';
const MOST_MINUTES = 100_000;

/** What whoever approves approves, word for word. */
export const VOICE_PASSES: LocalizedText = Object.freeze({
  en: 'Customers can speak to the assistant in the chat of your site. The sound of what they say, and the words of the answers with everything in them, pass through the speech provider named here, which can hear and read them and keeps them under its own terms. Whether it keeps them, and trains with them, is for you to agree with whoever runs this platform. The platform keeps no sound. The text of what was said is kept like a written message. Before the first word each customer is told this and has to agree.',
  ar: 'يمكن للعملاء التحدث إلى المساعد في محادثة موقعكم. يمر صوت ما يقولونه وكلمات الإجابات بكل ما فيها عبر مزوّد الخدمة الصوتية المذكور هنا، الذي يستطيع سماعها وقراءتها ويحتفظ بها وفق شروطه. الاتفاق على ما إذا كان يحتفظ بها أو يتدرب عليها أمر بينكم وبين من يشغّل هذه المنصة. لا تحتفظ المنصة بأي صوت. يُحفظ نص ما قيل مثل أي رسالة مكتوبة. يُبلَّغ كل عميل بذلك قبل أول كلمة وعليه أن يوافق.',
});

export interface VoiceSettings {
  /** The name of the provider in the operator's settings. */
  readonly provider: string;
  /** What is heard and spoken in a day, for all customers together. */
  readonly minutesPerDay: number;
}
interface Kept extends VoiceSettings {
  readonly on: boolean;
  readonly changedAt: string;
}
export interface VoiceView {
  readonly on: boolean;
  readonly settings: VoiceSettings | null;
  /** Of what is set, for whoever replaces it. */
  readonly version: number;
}

export interface VoiceSettingsStore {
  view(scope: TenantScope): Promise<VoiceView>;
  /** What is in force. `undefined` while voice is off. */
  current(scope: TenantScope): Promise<VoiceSettings | undefined>;
  /** Refuses a provider that is not there, or that may not have this tenant's data. */
  check(scope: TenantScope, value: unknown): VoiceSettings;
  /** For the change two people decided, over the version that was seen. */
  set(scope: TenantScope, value: unknown, by: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
  /** Turns it off at once. Says whether it was on. */
  off(scope: TenantScope, by: { readonly actor: ActorRef; readonly reason: string }): Promise<boolean>;
}

export interface VoiceSettingsDeps {
  readonly kv: KeyValueStore;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly clock: Clock;
  /** Throws when this tenant may not use that provider. */
  readonly permits: (scope: TenantScope, provider: string) => void;
}

const invalid = (what: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `voice: ${what}`);

export function createVoiceSettings({ kv, ledger, clock, permits }: VoiceSettingsDeps): VoiceSettingsStore {
  const read = async (scope: TenantScope): Promise<{ readonly kept?: Kept; readonly version: number }> => {
    const found = await kv.get<JsonObject>(scope, VOICE_NAMESPACE, KEY);
    return found ? { kept: found.value as unknown as Kept, version: found.version } : { version: 0 };
  };
  const plain = ({ provider, minutesPerDay }: VoiceSettings): VoiceSettings => ({ provider, minutesPerDay });
  const check = (scope: TenantScope, value: unknown): VoiceSettings => {
    const given = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
    if (Object.keys(given).sort().join() !== 'minutesPerDay,provider') throw invalid('provider and minutesPerDay are set, and nothing else');
    const { provider, minutesPerDay } = given;
    if (typeof provider !== 'string' || !Number.isSafeInteger(minutesPerDay) || (minutesPerDay as number) < 1 || (minutesPerDay as number) > MOST_MINUTES) throw invalid(`provider is a name, and minutesPerDay a whole number from 1 to ${MOST_MINUTES}`);
    permits(scope, provider);
    return { provider, minutesPerDay: minutesPerDay as number };
  };
  return {
    check,
    async view(scope) {
      const { kept, version } = await read(scope);
      return { on: kept?.on === true, settings: kept?.on === true ? plain(kept) : null, version };
    },
    async current(scope) {
      const { kept } = await read(scope);
      return kept?.on === true ? plain(kept) : undefined;
    },
    async set(scope, value, { actor, changeId, replaces }) {
      const settings = check(scope, value);
      const { version } = await read(scope);
      if (version !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'voice: it was changed since this was asked for');
      const at = isoTimestamp(clock);
      // The record comes first: nothing takes effect that the ledger does not know.
      await ledger.append(scope, { type: 'voice.channel.configured', actor, subject: 'settings:voice', data: { on: true, changeId, settings: { ...settings } }, occurredAt: at });
      await kv.set(scope, VOICE_NAMESPACE, KEY, { ...settings, on: true, changedAt: at }, { ifVersion: version });
    },
    async off(scope, { actor, reason }) {
      for (;;) {
        const { kept, version } = await read(scope);
        if (kept?.on !== true) return false;
        const at = isoTimestamp(clock);
        await ledger.append(scope, { type: 'voice.channel.configured', actor, subject: 'settings:voice', data: { on: false, reason }, occurredAt: at });
        try {
          await kv.set(scope, VOICE_NAMESPACE, KEY, { ...plain(kept), on: false, changedAt: at } satisfies Kept as unknown as JsonObject, { ifVersion: version });
          return true;
        } catch (error) {
          // Somebody changed it in the same moment. A way out does not wait for that: once more, over what is there now.
          if (!(error instanceof PlatformError) || error.code !== ErrorCodes.CONFLICT) throw error;
        }
      }
    },
  };
}
