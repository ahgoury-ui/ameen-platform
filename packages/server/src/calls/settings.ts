/**
 * Whether a tenant can be called: which number is theirs, at which provider, how its requests are
 * known, and how many minutes a day are taken. Two people turn it on, because what callers say then
 * passes through that provider. One person turns it off, at once. Decisions 0126 and 0130.
 */
import { ErrorCodes, PlatformError, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type JsonObject, type KeyValueStore, type LocalizedText, type TenantScope } from '@ameen/kernel';
import { TELNYX_KEY } from '@ameen/channels';
import type { Secrets } from '@ameen/model-gateway';

export const CALLS_NAMESPACE = 'server.calls.settings';
const KEY = 'settings';
const MOST_MINUTES = 100_000;

/** What whoever approves approves, word for word. */
export const CALLS_PASSES: LocalizedText = Object.freeze({
  en: 'Customers can call the assistant on the number named here. The provider of that telephone line hears the whole call, makes text of what is said, speaks the answers with everything in them, and knows the number of the caller. It keeps all of that under its own terms. Whether it keeps sound or text, and trains with them, is for you to agree with it. The platform keeps no sound and not the number. The text of what was said is kept like a written message. At the beginning each caller is told this and that a machine answers, and has to agree by pressing a key; before that nothing is made into text. A caller is nobody the platform knows until they key in digits from your site. Calls are not put through to a person.',
  ar: 'يمكن للعملاء الاتصال بالمساعد على الرقم المذكور هنا. يسمع مزوّد هذا الخط المكالمة كاملة، ويحوّل ما يُقال إلى نص، وينطق الإجابات بكل ما فيها، ويعرف رقم المتصل. ويحتفظ بذلك كله وفق شروطه. الاتفاق على ما إذا كان يحتفظ بالصوت أو النص أو يتدرب عليهما أمر بينكم وبينه. لا تحتفظ المنصة بأي صوت ولا بالرقم. يُحفظ نص ما قيل مثل أي رسالة مكتوبة. يُبلَّغ كل متصل في البداية بذلك وبأن آلة تجيبه، وعليه أن يوافق بالضغط على مفتاح، ولا يُحوَّل شيء إلى نص قبل ذلك. لا تعرف المنصة من المتصل إلى أن يُدخل أرقاماً من موقعكم. لا تُحوَّل المكالمات إلى موظف.',
});

/** The same, where the line is Telnyx's. Who hears and who speaks are named: `packages/channels/src/call/telnyx.ts` says so to the provider. */
const TELNYX_PASSES: LocalizedText = Object.freeze({
  en: 'Customers can call the assistant on the number named here. The provider of that telephone line is Telnyx. Telnyx hears the whole call, speaks the answers with everything in them, and knows the number of the caller. To make text of what is said, it passes the sound on to Google. Both keep what they get under their own terms. Whether they keep sound or text, and train with them, is for you to agree with Telnyx. The platform keeps no sound and not the number. The text of what was said is kept like a written message. At the beginning each caller is told that a machine answers and that the telephone provider makes text of what they say, and has to agree by pressing a key; before that nothing is made into text. A caller is nobody the platform knows until they key in digits from your site. Calls are not put through to a person.',
  ar: 'يمكن للعملاء الاتصال بالمساعد على الرقم المذكور هنا. مزوّد هذا الخط هو Telnyx. يسمع Telnyx المكالمة كاملة، وينطق الإجابات بكل ما فيها، ويعرف رقم المتصل. ولتحويل ما يُقال إلى نص، يمرّر الصوت إلى Google. ويحتفظ كل منهما بما يصله وفق شروطه. الاتفاق على ما إذا كانا يحتفظان بالصوت أو النص أو يتدربان عليهما أمر بينكم وبين Telnyx. لا تحتفظ المنصة بأي صوت ولا بالرقم. يُحفظ نص ما قيل مثل أي رسالة مكتوبة. يُبلَّغ كل متصل في البداية بأن آلة تجيبه وبأن مزوّد الهاتف يحوّل ما يقوله إلى نص، وعليه أن يوافق بالضغط على مفتاح، ولا يُحوَّل شيء إلى نص قبل ذلك. لا تعرف المنصة من المتصل إلى أن يُدخل أرقاماً من موقعكم. لا تُحوَّل المكالمات إلى موظف.',
});

/** By the provider. A setting that names none is Vonage's: so they were written before there was another. */
export const CALLS_PASSES_BY: Readonly<Record<CallProvider, LocalizedText>> = Object.freeze({ vonage: CALLS_PASSES, telnyx: TELNYX_PASSES });
export type CallProvider = 'vonage' | 'telnyx';
export const providerOf = ({ provider }: { readonly provider?: 'telnyx' }): CallProvider => provider ?? 'vonage';

interface Shared {
  /** The number that is called, with the code of its country, in digits. */
  readonly number: string;
  /** How long all calls of a day may take together. */
  readonly minutesPerDay: number;
}
export type CallSettings = Shared & (
  /** Vonage. Where the secret lies with which the provider signs. */
  | { readonly provider?: never; readonly signatureSecretRef: string }
  /** The key with which a signature of this account is checked. It is public, so it stands here itself. */
  | { readonly provider: 'telnyx'; readonly publicKey: string }
);
type Kept = CallSettings & { readonly on: boolean; readonly changedAt: string };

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
const plain = (kept: CallSettings): CallSettings => {
  const { number, minutesPerDay } = kept;
  return kept.provider === 'telnyx' ? { provider: kept.provider, number, publicKey: kept.publicKey, minutesPerDay } : { number, signatureSecretRef: kept.signatureSecretRef, minutesPerDay };
};

function checkSettings(secrets: CallSettingsDeps['secrets'], scope: TenantScope, value: unknown): CallSettings {
  const { provider = 'vonage', ...given } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (provider !== 'vonage' && provider !== 'telnyx') throw invalid('provider is vonage or telnyx');
  const known = provider === 'telnyx' ? 'publicKey' : 'signatureSecretRef';
  if (Object.keys(given).sort().join() !== ['minutesPerDay', 'number', known].join()) throw invalid(`number, ${known} and minutesPerDay are set for ${provider}, and nothing else`);
  const { number, signatureSecretRef: ref, publicKey, minutesPerDay } = given;
  if (typeof number !== 'string' || !/^[1-9]\d{4,14}$/.test(number)) throw invalid('number is written with the code of its country, in digits only');
  if (!Number.isSafeInteger(minutesPerDay) || (minutesPerDay as number) < 1 || (minutesPerDay as number) > MOST_MINUTES) throw invalid(`minutesPerDay is a whole number from 1 to ${MOST_MINUTES}`);
  const shared = { number, minutesPerDay: minutesPerDay as number };
  if (provider === 'telnyx') {
    if (typeof publicKey !== 'string' || !TELNYX_KEY.test(publicKey)) throw invalid('publicKey is the public key of the account at the provider: 32 bytes in Base64, as its portal shows it');
    return { provider, ...shared, publicKey };
  }
  if (typeof ref !== 'string' || !/^[^:\s]+:./.test(ref) || !secrets.mayUse(scope, ref)) throw invalid('signatureSecretRef is not where the credentials of this tenant lie');
  return { ...shared, signatureSecretRef: ref };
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
