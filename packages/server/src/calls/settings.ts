/**
 * Whether a tenant can be called: which number is theirs, where the provider's signing secret
 * lies, and how many minutes a day are taken. Two people turn it on, because what callers say then
 * passes through that provider. One person turns it off, at once. Decision 0126.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type JsonObject, type KeyValueStore, type LocalizedText, type TenantScope } from '@ameen/kernel';
import type { Secrets } from '@ameen/model-gateway';

export const CALLS_NAMESPACE = 'server.calls.settings';
const KEY = 'settings';
const MOST_MINUTES = 100_000;

/** What whoever approves approves, word for word. */
export const CALLS_PASSES: LocalizedText = Object.freeze({
  en: 'Customers can call the assistant on the number named here. The provider of that telephone line hears the whole call, makes text of what is said, speaks the answers with everything in them, and knows the number of the caller. It keeps all of that under its own terms. Whether it keeps sound or text, and trains with them, is for you to agree with it. The platform keeps no sound and not the number. The text of what was said is kept like a written message. At the beginning each caller is told this and that a machine answers, and has to agree by pressing a key; before that nothing is made into text. A caller is nobody the platform knows until they key in digits from your site. Calls are not put through to a person.',
  ar: 'يمكن للعملاء الاتصال بالمساعد على الرقم المذكور هنا. يسمع مزوّد هذا الخط المكالمة كاملة، ويحوّل ما يُقال إلى نص، وينطق الإجابات بكل ما فيها، ويعرف رقم المتصل. ويحتفظ بذلك كله وفق شروطه. الاتفاق على ما إذا كان يحتفظ بالصوت أو النص أو يتدرب عليهما أمر بينكم وبينه. لا تحتفظ المنصة بأي صوت ولا بالرقم. يُحفظ نص ما قيل مثل أي رسالة مكتوبة. يُبلَّغ كل متصل في البداية بذلك وبأن آلة تجيبه، وعليه أن يوافق بالضغط على مفتاح، ولا يُحوَّل شيء إلى نص قبل ذلك. لا تعرف المنصة من المتصل إلى أن يُدخل أرقاماً من موقعكم. لا تُحوَّل المكالمات إلى موظف.',
});

export interface CallSettings {
  /** The number that is called, with the code of its country, in digits. */
  readonly number: string;
  /** Where the secret lies with which the provider signs. */
  readonly signatureSecretRef: string;
  /** How long all calls of a day may take together. */
  readonly minutesPerDay: number;
}
interface Kept extends CallSettings {
  readonly on: boolean;
  readonly changedAt: string;
}

export interface CallSettingsStore {
  view(scope: TenantScope): Promise<{ readonly on: boolean; readonly settings: CallSettings | null; readonly version: number }>;
  /** What is in force. `undefined` while nobody can call. */
  current(scope: TenantScope): Promise<CallSettings | undefined>;
  check(scope: TenantScope, value: unknown): CallSettings;
  /** For the change two people decided, over the version that was seen. */
  set(scope: TenantScope, value: unknown, by: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
  /** Turns it off at once. Says whether it was on. */
  off(scope: TenantScope, by: { readonly actor: ActorRef; readonly reason: string }): Promise<boolean>;
}
export interface CallSettingsDeps {
  readonly kv: KeyValueStore;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly secrets: Pick<Secrets, 'mayUse'>;
  readonly clock: Clock;
}

const invalid = (what: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `telephone: ${what}`);
const plain = ({ number, signatureSecretRef, minutesPerDay }: CallSettings): CallSettings => ({ number, signatureSecretRef, minutesPerDay });

function checkSettings(secrets: CallSettingsDeps['secrets'], scope: TenantScope, value: unknown): CallSettings {
  const given = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (Object.keys(given).sort().join() !== 'minutesPerDay,number,signatureSecretRef') throw invalid('number, signatureSecretRef and minutesPerDay are set, and nothing else');
  const { number, signatureSecretRef: ref, minutesPerDay } = given;
  if (typeof number !== 'string' || !/^[1-9]\d{4,14}$/.test(number)) throw invalid('number is written with the code of its country, in digits only');
  if (typeof ref !== 'string' || !/^[^:\s]+:./.test(ref) || !secrets.mayUse(scope, ref)) throw invalid('signatureSecretRef is not where the credentials of this tenant lie');
  if (!Number.isSafeInteger(minutesPerDay) || (minutesPerDay as number) < 1 || (minutesPerDay as number) > MOST_MINUTES) throw invalid(`minutesPerDay is a whole number from 1 to ${MOST_MINUTES}`);
  return { number, signatureSecretRef: ref, minutesPerDay: minutesPerDay as number };
}

export function createCallSettings({ kv, ledger, secrets, clock }: CallSettingsDeps): CallSettingsStore {
  const read = async (scope: TenantScope): Promise<{ readonly kept?: Kept; readonly version: number }> => {
    const found = await kv.get<JsonObject>(scope, CALLS_NAMESPACE, KEY);
    return found ? { kept: found.value as unknown as Kept, version: found.version } : { version: 0 };
  };
  const note = (scope: TenantScope, actor: ActorRef, data: JsonObject, at: string): Promise<unknown> => ledger.append(scope, { type: 'call.channel.configured', actor, subject: 'settings:calls', data, occurredAt: at });
  return {
    check: (scope, value) => checkSettings(secrets, scope, value),
    async view(scope) {
      const { kept, version } = await read(scope);
      return { on: kept?.on === true, settings: kept?.on === true ? plain(kept) : null, version };
    },
    async current(scope) {
      const { kept } = await read(scope);
      return kept?.on === true ? plain(kept) : undefined;
    },
    async set(scope, value, { actor, changeId, replaces }) {
      const settings = checkSettings(secrets, scope, value);
      const { version } = await read(scope);
      if (version !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'telephone: it was changed since this was asked for');
      const at = isoTimestamp(clock);
      // The record comes first: nothing takes effect that the ledger does not know.
      await note(scope, actor, { on: true, changeId, settings: { ...settings } }, at);
      await kv.set(scope, CALLS_NAMESPACE, KEY, { ...settings, on: true, changedAt: at }, { ifVersion: version });
    },
    async off(scope, { actor, reason }) {
      for (;;) {
        const { kept, version } = await read(scope);
        if (kept?.on !== true) return false;
        const at = isoTimestamp(clock);
        await note(scope, actor, { on: false, reason }, at);
        try {
          await kv.set(scope, CALLS_NAMESPACE, KEY, { ...plain(kept), on: false, changedAt: at }, { ifVersion: version });
          return true;
        } catch (error) {
          // Somebody changed it in the same moment. A way out does not wait for that: once more, over what is there now.
          if (!(error instanceof PlatformError) || error.code !== ErrorCodes.CONFLICT) throw error;
        }
      }
    },
  };
}
