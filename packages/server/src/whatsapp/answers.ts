/** What of an answer is the channel's own: the notice before the first word, the consent that is missing, and the link to sign in. */
import { textMessages, withChoices, withLink, words, type OutMessage, type Shown } from '@ameen/channels';
import type { JsonObject, PackRegistryPort, Tenant, TenantScope } from '@ameen/kernel';
import type { Trust } from '@ameen/trust';
import { noticeOf, textFor } from '../http/api.js';
import type { KeptCard, Person, Pressed } from './people.js';

/** What is sent for one message, and what the conversation is like afterwards. */
export interface Reply {
  readonly messages: readonly OutMessage[];
  /** The buttons the customer may press from now on. `null`: none. Not there: as before. */
  readonly card?: KeptCard | null;
}
export interface AnswerDeps {
  readonly packs: Pick<PackRegistryPort, 'section'>;
  readonly consent: Pick<Trust['consent'], 'activeVersion' | 'check'>;
  readonly requiredConsent: readonly string[];
  readonly cardId: () => string;
}

const ARABIC = /[\u0600-\u06ff\u0750-\u077f]/g;
/** The language somebody writes in, as far as its letters say, among those the tenant has. */
export function localeOf(tenant: Tenant, text: string | undefined, before: string | undefined): string {
  const arabic = (text?.match(ARABIC) ?? []).length;
  const latin = (text?.match(/[A-Za-z]/g) ?? []).length;
  const isArabicOne = (locale: string): boolean => /^ar\b/i.test(locale);
  const now = before !== undefined && tenant.locales.includes(before) ? before : tenant.defaultLocale;
  if (arabic === latin) return now;
  const wanted = arabic > latin;
  if (isArabicOne(now) === wanted) return now;
  return tenant.locales.find((locale) => isArabicOne(locale) === wanted) ?? now;
}

export interface Answers {
  /** The notice, for an answer without a turn in a conversation that has not had it. */
  notice(scope: TenantScope, person: Person): Promise<string[]>;
  /** A sentence of the channel. */
  say(scope: TenantScope, person: Person, ...texts: readonly string[]): Promise<Reply>;
  /** The question for the first consent that is missing, with the notice before it. `undefined` when none is. */
  consent(scope: TenantScope, person: Person, subjectId: string): Promise<Reply | undefined>;
  signIn(person: Person, url: string, why?: string): readonly OutMessage[];
}

const kept = ({ messages, card }: Shown): Reply => ({ messages, card: card ?? null });

export function createAnswers({ packs, consent, requiredConsent, cardId }: AnswerDeps): Answers {
  const notice: Answers['notice'] = async (scope, { locale, noticed }) => {
    if (noticed === true) return [];
    const found: JsonObject = await noticeOf(packs, scope, locale);
    return [String(found['text'])];
  };
  return {
    notice,
    async say(scope, person, ...texts) {
      return { messages: textMessages([...(await notice(scope, person)), ...texts].join('\n\n')) };
    },
    async consent(scope, person, subjectId) {
      for (const purpose of requiredConsent) {
        if ((await consent.check(scope, { subjectId, purpose })).granted) continue;
        const active = await consent.activeVersion(scope, purpose);
        // No text is in force: nobody could agree to anything. What needs it is refused by the turn.
        if (!active) continue;
        const { locale, text } = textFor(active.texts, person.locale);
        const press = (granted: boolean): Pressed => ({ kind: 'consent', purpose, version: active.version, locale, granted });
        const id = cardId();
        const { messages } = withChoices([...(await notice(scope, person)), words('consentHow', person.locale), text].join('\n\n'), [{ label: words('agree', person.locale), input: { kind: 'text', text: '' } }, { label: words('decline', person.locale), input: { kind: 'text', text: '' } }], id, person.locale);
        return { messages, card: { id, inputs: [press(true), press(false)] } };
      }
      return undefined;
    },
    signIn: ({ locale }, url, why) => withLink([...(why === undefined ? [] : [why]), words('signInOffer', locale)].join('\n\n'), words('signIn', locale), url),
  };
}

export const replyOf = (shown: Shown, before: KeptCard | undefined, isPersons: boolean): Reply => (shown.card === undefined && isPersons ? { messages: shown.messages, ...(before ? { card: before } : {}) } : kept(shown));
