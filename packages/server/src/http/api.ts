/** The endpoints of the public API. Each runs in the flow of the tenant the request is for. */
import { readChatBody, readConfirmBody, readConsentBody, readMessagesBody, readSessionBody, type ChatBody, type WebChannel, type WebReply } from '@ameen/channels';
import type { AgentRuntime } from '@ameen/agent-runtime';
import { ErrorCodes, PlatformError, type CustomerRef, type HandoffView, type JsonObject, type PackRegistryPort, type Tenant, type TurnEvent, type TurnRequest, type TurnRunnerPort } from '@ameen/kernel';
import type { Trust } from '@ameen/trust';
import type { Sessions } from '../sessions.js';
import type { WebSettingsStore } from '../web-settings.js';
import type { Calls } from '../calls/index.js';
import type { VoiceApi } from '../voice/index.js';
import type { Visit } from './enter.js';

export interface ApiOptions {
  readonly runtime: TurnRunnerPort & Pick<AgentRuntime, 'messages' | 'handoff'>;
  readonly channel: WebChannel;
  readonly sessions: Sessions;
  readonly packs: Pick<PackRegistryPort, 'section'>;
  readonly consent: Trust['consent'];
  readonly requiredConsent: readonly string[];
  readonly web: Pick<WebSettingsStore, 'get'>;
  readonly voice: Pick<VoiceApi, 'offer' | 'proven'>;
  readonly calls: { readonly settings: Pick<Calls['settings'], 'current'>; readonly offer: Calls['offer'] };
}

export interface Api {
  chat(visit: Visit, body: unknown): Promise<WebReply>;
  confirm(visit: Visit, body: unknown): Promise<WebReply>;
  /** Everything that can be refused is refused before this resolves; the turn begins when the events are read. */
  stream(visit: Visit, body: unknown): Promise<AsyncIterable<TurnEvent>>;
  /** What people wrote to a customer who waits for them. It is no turn. */
  messages(visit: Visit, body: unknown): Promise<HandoffView>;
  /** Opens a session, or goes on with one, and tells the customer that they talk to an AI system. */
  disclosure(visit: Visit, body: unknown): Promise<JsonObject>;
  /** The digits by which a customer who has signed in here signs in in a call of theirs. */
  callCode(visit: Visit): Promise<JsonObject>;
  consentStatus(visit: Visit, query: URLSearchParams): Promise<JsonObject>;
  consentChange(visit: Visit, body: unknown): Promise<JsonObject>;
}

/** The tenant's locale nearest to the one asked for: the same, then the same language, then the tenant's default. */
export function localeFor(tenant: Tenant, asked: string | undefined): string {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const language = (locale: string): string => locale.split('-', 1)[0] ?? locale;
  if (asked === undefined) return tenant.defaultLocale;
  return tenant.locales.find((locale) => same(locale, asked)) ?? tenant.locales.find((locale) => same(language(locale), language(asked))) ?? tenant.defaultLocale;
}

export function textFor(texts: Readonly<Record<string, string>>, locale: string): { readonly locale: string; readonly text: string } {
  const language = locale.split('-', 1)[0] ?? locale;
  const found = [locale, language, 'en', ...Object.keys(texts)].find((key) => Object.hasOwn(texts, key)) ?? locale;
  return { locale: found, text: texts[found] ?? '' };
}

/** The person a consent is about. Somebody who has not signed in is nobody a record could name. */
function subjectOf({ principal }: Visit): string {
  if (principal.authLevel === 'anonymous') throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'server: consent needs a customer who has signed in');
  return principal.id;
}

/** What a customer is told first. No notice, no conversation: a tenant whose packs name none is not served. */
export async function noticeOf(packs: ApiOptions['packs'], scope: Visit['scope'], locale: string): Promise<JsonObject> {
  const notices = (((await packs.section(scope, 'disclosures'))?.content ?? []) as readonly JsonObject[]).filter((notice) => typeof notice['text'] === 'string');
  const language = locale.split('-', 1)[0];
  const notice = notices.find((one) => one['locale'] === locale) ?? notices.find((one) => one['locale'] === language) ?? notices[0];
  if (!notice) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'server: the packs of this tenant have no disclosure');
  return notice;
}

/** The codes of the currencies the packs of a tenant count in. */
export async function currenciesOf(packs: ApiOptions['packs'], scope: Visit['scope']): Promise<ReadonlySet<string>> {
  const tools = ((await packs.section(scope, 'tools'))?.content ?? []) as readonly { readonly currency?: { readonly code?: unknown } }[];
  return new Set(tools.flatMap(({ currency }) => (typeof currency?.code === 'string' ? [currency.code] : [])));
}

const customerOf = ({ id, authLevel }: Visit['principal']): CustomerRef => (authLevel === 'anonymous' ? { authLevel } : { id, authLevel });

async function statusOf(consent: Trust['consent'], visit: Visit, purpose: string, locale: string): Promise<JsonObject> {
  const subjectId = subjectOf(visit);
  const [active, status] = [await consent.activeVersion(visit.scope, purpose), await consent.check(visit.scope, { subjectId, purpose })];
  if (!active) throw new PlatformError(ErrorCodes.NOT_FOUND, 'server: no consent text is in force for this purpose');
  return { purpose, version: active.version, ...textFor(active.texts, locale), granted: status.granted, ...(status.granted ? { grantedAt: status.grantedAt } : { reason: status.reason }) };
}

/** By which other ways this customer can talk: by speaking here, and, once they have signed in, on the telephone. */
async function waysOf({ voice, calls }: Pick<ApiOptions, 'voice' | 'calls'>, { scope, principal }: Visit, locale: string): Promise<JsonObject> {
  const speaking = await voice.offer(scope, locale);
  const line = principal.authLevel === 'anonymous' ? undefined : await calls.settings.current(scope);
  return { ...(speaking ? { voice: speaking } : {}), ...(line ? { telephone: { number: line.number } } : {}) };
}

export function createApi(options: ApiOptions): Api {
  const { runtime, channel, sessions, packs, consent, requiredConsent, web, voice, calls } = options;

  async function turnOf(visit: Visit, body: ChatBody): Promise<TurnRequest> {
    const { scope, tenant, principal, receivedAt } = visit;
    const erasureStamp = await sessions.check(scope, body.sessionId, principal);
    const { sessionId, idempotencyKey, input } = body;
    await voice.proven(scope, body);
    const turn = await channel.toTurn(scope, { sessionId, idempotencyKey, input, locale: localeFor(tenant, body.locale), receivedAt }, principal);
    return erasureStamp === undefined ? turn : { ...turn, erasureStamp };
  }
  const answer = async (visit: Visit, body: ChatBody): Promise<WebReply> => channel.fromResponse(visit.scope, await runtime.run(visit.scope, await turnOf(visit, body)));

  return Object.freeze({
    chat: async (visit, body) => answer(visit, readChatBody(body)),
    confirm: async (visit, body) => answer(visit, readConfirmBody(body)),
    stream: async (visit, body) => runtime.stream(visit.scope, await turnOf(visit, readChatBody(body))),
    async messages(visit, body) {
      const { scope, tenant, principal } = visit;
      const { sessionId, after, locale } = readMessagesBody(body);
      await sessions.check(scope, sessionId, principal);
      return runtime.messages(scope, { sessionId, customer: customerOf(principal), locale: localeFor(tenant, locale), ...(after === undefined ? {} : { after }) });
    },
    async disclosure(visit, body) {
      const { scope, tenant, principal } = visit;
      const given = readSessionBody(body);
      if (given.sessionId !== undefined) await sessions.check(scope, given.sessionId, principal);
      const locale = localeFor(tenant, given.locale);
      const notice = await noticeOf(packs, scope, locale);
      const { brand } = await web.get(scope);
      // Also after the queues were taken away: a request that is open goes on to its end.
      const people = (await runtime.handoff.get(scope)).version > 0 ? { people: true } : {};
      const ways = await waysOf(options, visit, locale);
      const sessionId = given.sessionId ?? (await sessions.open(scope, principal));
      return { sessionId, locale, locales: [...tenant.locales], disclosure: { version: String(notice['version']), locale: String(notice['locale']), text: String(notice['text']), show: true }, ...(brand ? { brand: { ...brand } } : {}), signedIn: principal.authLevel !== 'anonymous', ...people, ...ways, requiredConsent: [...requiredConsent] };
    },
    callCode: async ({ scope, principal }) => ({ ...(await calls.offer(scope, principal)) }),
    async consentStatus(visit, query) {
      const asked = query.getAll('purpose');
      if (asked.some((purpose) => !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(purpose)) || asked.length > 16) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'server: purpose is not valid');
      const locale = localeFor(visit.tenant, query.get('locale') ?? undefined);
      subjectOf(visit);
      const items: JsonObject[] = [];
      for (const purpose of asked.length > 0 ? asked : requiredConsent) items.push(await statusOf(consent, visit, purpose, locale));
      return { items };
    },
    async consentChange(visit, body) {
      const { purpose, version, granted, locale: asked } = readConsentBody(body);
      const subjectId = subjectOf(visit);
      const locale = localeFor(visit.tenant, asked);
      if (granted) {
        // The record names the language the text was shown in, which is another than the customer's when it has none in theirs.
        const active = await consent.activeVersion(visit.scope, purpose);
        await consent.grant(visit.scope, { subjectId, purpose, version: version ?? '', locale: textFor(active?.texts ?? {}, locale).locale, channel: channel.kind });
      }
      else await consent.withdraw(visit.scope, { subjectId, purpose });
      return statusOf(consent, visit, purpose, locale);
    },
  } satisfies Api);
}

