/** The WhatsApp channel of the server, put together: what is kept, what is done by jobs, and what is sent. Decision 0124; how to set it up: docs/guides/whatsapp.md. */
import type { Outbound } from '@ameen/action-gateway';
import type { AgentRuntime } from '@ameen/agent-runtime';
import { answerChallenge, checkSignature, createWhatsAppChannel, readNotice, words, type Incoming, type OutMessage } from '@ameen/channels';
import type { Identity } from '@ameen/identity';
import {
  ErrorCodes, PlatformError, currentTenant, isLineId, isoTimestamp, personKey, type AuditLedgerPort, type Clock, type CryptoRegistry, type DataSubjectSource, type ErasurePort, type KeyValueStore, type LocalizedText, type OutboundPort, type PackRegistryPort, type StoragePort, type TenantKeysPort, type TenantScope, type TurnRequest, type TurnRunnerPort,
} from '@ameen/kernel';
import type { Secrets } from '@ameen/model-gateway';
import type { Trust } from '@ameen/trust';
import { originOf } from '../http/sign-in.js';
import { createAnswers } from './answers.js';
import { createInbox, type Inbox } from './inbox.js';
import { createOutboundPort } from './outbound.js';
import { createPeople, lineOf, signedInNow, type People, type Person } from './people.js';
import { whatsappSource } from './personal.js';
import { createRun, type Ran } from './run.js';
import { createSender, type Sending } from './sender.js';
import { PASSES, createSettings, type SettingsStore, type WhatsAppSettings } from './settings.js';
import { createSigning, type Signing } from './signing.js';
import { callerOf, createTalk } from './talk.js';

export { WHATSAPP_QUEUE } from './inbox.js';
export type { Signing } from './signing.js';
/** Where the provider brings what customers write. */
export const WEBHOOK = '/v1/whatsapp/webhook';
export const SIGN_IN_PATH = '/v1/whatsapp/sign-in';

export interface WhatsAppDeps {
  readonly storage: Pick<StoragePort, 'kv' | 'jobs'>;
  readonly keys: Pick<TenantKeysPort, 'digest'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly secrets: Secrets;
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  readonly identity: Pick<Identity, 'customerSignInIssuers'>;
  readonly packs: Pick<PackRegistryPort, 'section'>;
  readonly trust: Pick<Trust, 'consent' | 'erasures'>;
  readonly requiredConsent: readonly string[];
  /** Asked for when it is needed: the runtime is given this channel's way out when it is made. */
  readonly runtime: () => TurnRunnerPort & Pick<AgentRuntime, 'messages'>;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  readonly api: string;
  /** How long one message may take, with everything that is sent for it. */
  readonly leaseMs: number;
  readonly production: boolean;
  readonly wait?: (ms: number) => Promise<void>;
}
/** What the entrance is told of a notice. */
export interface Taken {
  readonly kept: number;
  /** Changes for a number that is not the tenant's. */
  readonly foreign: number;
  /** Messages nobody can answer: without an id, a time or a sender. */
  readonly lost: number;
  /** Messages of lines that write more than one line may. */
  readonly over: number;
}
export interface WhatsApp {
  readonly settings: SettingsStore;
  /** What is approved with the channel, in words. */
  readonly passes: LocalizedText;
  readonly webhook: string;
  /** The provider asks whether the address is ours. */
  challenge(scope: TenantScope, query: URLSearchParams): Promise<string | undefined>;
  /** Keeps what a signed notice holds. Rejects with `unauthenticated` for any other, and with `tenant_missing`, as at a host of nobody, while the channel is off. */
  take(scope: TenantScope, host: string, bytes: Uint8Array, signature: string | undefined): Promise<Taken>;
  run(scope: TenantScope, lineKey: string): Promise<Ran>;
  readonly outbound: OutboundPort;
  readonly signing: Signing;
  readonly source: DataSubjectSource;
  /** The name a customer signed in with, for the model gateway to hide. */
  nameOf(scope: TenantScope, request: TurnRequest): Promise<string | undefined>;
  /** Under which id the platform knows a number. */
  find(scope: TenantScope, number: string): Promise<string>;
}

const MINUTE = 60_000;
/** Messages of one line in a minute that are taken. What is counted is named by a digest that is another every minute. */
const PER_MINUTE = 60;
const RATE = 'server.rate';
const AT_ONCE = 16;
const off = (): PlatformError => new PlatformError(ErrorCodes.TENANT_MISSING, 'whatsapp: the channel is off');

interface Entry {
  readonly kv: KeyValueStore;
  readonly settings: SettingsStore;
  readonly people: People;
  readonly inbox: Inbox;
  readonly sender: Sending;
  readonly erasures: ErasurePort;
  readonly crypto: CryptoRegistry;
  readonly secretOf: (scope: TenantScope, ref: string) => Promise<string>;
  readonly now: () => number;
}

async function keep({ kv, people, inbox, erasures, now }: Entry, scope: TenantScope, host: string, message: Incoming): Promise<'kept' | 'again' | 'over'> {
  if (message.content.kind === 'mark') return 'again';
  const line = await people.idOf(scope, message.from);
  if ((await kv.increment(scope, RATE, inbox.digest(`whatsapp\n${line}\n${Math.floor(now() / MINUTE)}`), 1, { ttlMs: 2 * MINUTE })) > PER_MINUTE) return 'over';
  const stamp = await erasures.stamp(scope, line);
  await people.remember(scope, line, message.from);
  await people.met(scope, line, { to: message.from, host, at: Math.min(message.at, now()), locale: currentTenant().defaultLocale });
  const isNew = await inbox.keep(scope, line, message);
  try {
    await erasures.holds(scope, line, stamp);
  } catch (error) {
    await Promise.all([people.forget(scope, line), inbox.drop(scope, line, message)]);
    throw error;
  }
  return isNew ? 'kept' : 'again';
}

async function takeNotice(entry: Entry, scope: TenantScope, host: string, bytes: Uint8Array, signature: string | undefined): Promise<Taken> {
  const { settings, sender, crypto, secretOf } = entry;
  const set = await settings.current(scope);
  if (!set) throw off();
  checkSignature(crypto, await secretOf(scope, set.appSecretRef), bytes, signature);
  const { parts, lost } = readNotice(bytes);
  const own = parts.filter(({ numberId }) => numberId === set.numberId);
  const results: string[] = [];
  const messages = own.flatMap((part) => part.messages);
  for (let from = 0; from < messages.length; from += AT_ONCE) results.push(...(await Promise.all(messages.slice(from, from + AT_ONCE).map((message) => keep(entry, scope, host, message)))));
  const deliveries = own.flatMap((part) => part.deliveries);
  for (let from = 0; from < deliveries.length; from += AT_ONCE) await Promise.all(deliveries.slice(from, from + AT_ONCE).map((delivery) => sender.delivered(scope, delivery)));
  return { kept: results.filter((one) => one === 'kept').length, foreign: parts.length - own.length, lost, over: results.filter((one) => one === 'over').length };
}

export function createWhatsApp(deps: WhatsAppDeps): WhatsApp {
  const { storage: { kv, jobs }, keys, ledger, secrets, identity, trust, clock, crypto, production, runtime } = deps;
  const now = (): number => clock.now();
  const wait = deps.wait ?? ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const settings = createSettings({ kv, ledger, secrets, clock });
  const people = createPeople({ kv, keys, crypto, now });
  const inbox = createInbox({ kv, jobs, crypto, now });
  const { digest } = inbox;
  const sender = createSender({
    kv, outbound: deps.outbound, secrets, api: deps.api, digest, now, wait,
    onLost: async (scope, line, why, code) => void (await ledger.append(scope, { type: 'whatsapp.message.not_sent', actor: { kind: 'system', id: 'server' }, subject: line, data: { reason: why, ...(code === undefined ? {} : { code }) }, occurredAt: isoTimestamp(clock) })),
  });
  const signing = createSigning({ kv, people, crypto, clock, ledger, erasures: trust.erasures });
  const linkTo = async (scope: TenantScope, { host }: Person): Promise<((code: string) => string) | undefined> => {
    if ((await identity.customerSignInIssuers(scope)).length === 0) return undefined;
    return (code) => `${originOf(host, production)}${SIGN_IN_PATH}?code=${code}`;
  };
  const answers = createAnswers({ packs: deps.packs, consent: trust.consent, requiredConsent: deps.requiredConsent, cardId: () => crypto.randomToken(16) });
  const channel = createWhatsAppChannel({ crypto });
  const turns: ReturnType<WhatsAppDeps['runtime']> = { run: (scope, request) => runtime().run(scope, request), stream: (scope, request) => runtime().stream(scope, request), messages: (scope, asked) => runtime().messages(scope, asked) };
  const offer = async (scope: TenantScope, line: string, person: Person, why?: string): Promise<readonly OutMessage[]> => {
    const address = await linkTo(scope, person);
    const code = address && (await signing.offer(scope, line));
    return address && code !== undefined ? answers.signIn(person, address(code), why) : [];
  };
  const talk = createTalk({ runtime: turns, channel, consent: trust.consent, people, signing, answers, sent: (scope, ref) => sender.get(scope, ref), release: (scope, line) => inbox.release(scope, line), give: (scope, line, to) => inbox.give(scope, line, to), offer, digestOf: (scope, id) => personKey(crypto, scope, id), now });
  const run = createRun({
    settings, people, inbox, sender, signing, talk, waits: (scope, line, person) => offer(scope, line, person, words('waits', person.locale)), tenant: currentTenant, erasures: trust.erasures, ledger, clock, leaseMs: deps.leaseMs, digest,
    given: async (scope, line, person, after) => {
      const { id, authLevel } = callerOf(scope, line, person, now());
      return runtime().messages(scope, { sessionId: person.sessionId, customer: { id, authLevel }, locale: person.locale, after });
    },
  });
  const secretOf = async (scope: TenantScope, ref: string): Promise<string> => (await secrets.resolve(scope, ref as Parameters<Secrets['resolve']>[1])).reveal();

  return Object.freeze({
    settings, passes: PASSES, webhook: WEBHOOK, signing,
    take: (scope: TenantScope, host: string, bytes: Uint8Array, signature: string | undefined) => takeNotice({ kv, settings, people, inbox, sender, erasures: trust.erasures, crypto, secretOf, now }, scope, host, bytes, signature),
    run: (scope: TenantScope, lineKey: string) => run(scope, lineOf(lineKey)),
    async challenge(scope: TenantScope, query: URLSearchParams) {
      const set: WhatsAppSettings | undefined = await settings.current(scope);
      if (!set) throw off();
      return answerChallenge(crypto, await secretOf(scope, set.webhookWordRef), query);
    },
    outbound: createOutboundPort({ settings, people, sender, inbox, erasures: trust.erasures, offer, digest, now }),
    source: whatsappSource({ people, inbox, sender }),
    async nameOf(scope: TenantScope, { customer, channel: { address = '' } }: TurnRequest) {
      if (isLineId(customer.id)) return undefined;
      const signedIn = signedInNow(await people.get(scope, address), now());
      // Whoever it was, their sign-in is over: nobody can say which name is to be hidden, so no model is asked.
      if (!signedIn || signedIn.customerId !== customer.id) throw new Error('the sign-in of this customer is over');
      return signedIn.name;
    },
    find: (scope: TenantScope, number: string) => {
      const digits = number.replace(/[\s()+-]/g, '');
      if (!/^\d{5,20}$/.test(digits)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'whatsapp: a number is written with its country code, in digits');
      return people.find(scope, digits);
    },
  } satisfies WhatsApp);
}
