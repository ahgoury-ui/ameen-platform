/** The telephone of the server, put together: who is believed, what a call becomes, and what is kept of it. Decision 0126; how to set it up: docs/guides/telephone.md. */
import type { AgentRuntime } from '@ameen/agent-runtime';
import { CALL_NOTICE_VERSION, callWords, createCallLine, createTelnyxLine, type CallHeaders, type CallLine, type Script } from '@ameen/channels';
import type { Identity } from '@ameen/identity';
import {
  ErrorCodes, PlatformError, currentTenant, isPlatformError, isoTimestamp, type AuditLedgerPort, type Clock, type CryptoRegistry, type DataSubjectSource, type JsonValue, type KeyValueStore, type LocalizedText, type PackRegistryPort, type Principal, type TenantKeysPort, type TenantScope, type TurnRequest, type TurnRunnerPort,
} from '@ameen/kernel';
import type { Secrets } from '@ameen/model-gateway';
import type { Trust } from '@ameen/trust';
import { currenciesOf, noticeOf } from '../http/api.js';
import { originOf } from '../http/sign-in.js';
import { errorFields, type Log } from '../log.js';
import { CODE_MS, createCodes } from './codes.js';
import { callsSource } from './personal.js';
import { createRecords, signedInNow, type Records } from './record.js';
import { CALLS_PASSES, CALLS_PASSES_BY, createCallSettings, providerOf, type CallProvider, type CallSettingsStore } from './settings.js';
import { Steps } from './steps.js';
import { Talk } from './talk.js';
import { createCallTime } from './time.js';

export const ANSWER_PATH = '/v1/calls/answer';
export const STEP_PATH = '/v1/calls/step';
export const EVENT_PATH = '/v1/calls/event';

export interface CallsDeps {
  readonly kv: KeyValueStore;
  readonly keys: Pick<TenantKeysPort, 'digest'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly secrets: Secrets;
  readonly identity: Pick<Identity, 'authenticate' | 'authorize'>;
  readonly packs: Pick<PackRegistryPort, 'section'>;
  readonly trust: Pick<Trust, 'consent' | 'erasures'>;
  readonly requiredConsent: readonly string[];
  /** Asked for when it is needed: the runtime is made after this. */
  readonly runtime: () => TurnRunnerPort & Pick<AgentRuntime, 'messages'>;
  readonly mayCallModel: (scope: TenantScope) => Promise<boolean>;
  /** Whether the call minutes that the plan of the tenant includes are used up. */
  readonly usedUp: (scope: TenantScope) => Promise<boolean>;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  readonly log: Log;
  readonly production: boolean;
}
/** A request as it came, at the host of a tenant. */
export interface Incoming {
  readonly host: string;
  readonly bytes: Uint8Array;
  readonly headers: CallHeaders;
}
/** What the provider is answered with. `text`: as it goes out. */
export interface CallReply {
  readonly type: CallLine['form'];
  readonly text: string;
}
export interface Calls {
  readonly settings: CallSettingsStore;
  /** What is approved with the channel, in words. */
  readonly passes: LocalizedText;
  /** The same for each provider there is, and for what somebody wants to set. */
  readonly passesBy: Readonly<Record<CallProvider, LocalizedText>>;
  passesFor(settings: unknown): LocalizedText;
  /** Where the provider asks when a call comes in, and tells what became of one. */
  readonly answerPath: string;
  readonly eventPath: string;
  /** Rejects with `unauthenticated` for what the provider did not sign, and with `forbidden` for a call to a number that is not the tenant's. `undefined`: there is nothing to do any more, and the provider takes an empty answer. */
  answer(scope: TenantScope, request: Incoming): Promise<CallReply | undefined>;
  /** `step` as the address has it. It is read when the signature is known to be good. */
  step(scope: TenantScope, request: Incoming, step: string | null): Promise<CallReply | undefined>;
  event(scope: TenantScope, request: Incoming): Promise<CallReply | undefined>;
  /** The digits by which somebody who has signed in on the site signs in in a call. */
  offer(scope: TenantScope, who: Principal): Promise<{ readonly digits: string; readonly seconds: number }>;
  readonly source: DataSubjectSource;
  /** The name a caller signed in with, for the model gateway to hide. */
  nameOf(scope: TenantScope, request: TurnRequest): Promise<string | undefined>;
  /** When what was begun has ended. Before the store closes. */
  settled(): Promise<void>;
}

const refused = (reason: string): PlatformError => new PlatformError(ErrorCodes.FORBIDDEN, 'telephone: the request is not for this tenant', { details: { reason } });
const unreadable = (): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, 'telephone: the request does not say which call it is of');

/** One key for each language there are words in, the tenant's own first. */
function languagesOf({ locales, defaultLocale }: { readonly locales: readonly string[]; readonly defaultLocale: string }): readonly string[] {
  const found = new Map<string, string>();
  for (const locale of [defaultLocale, ...locales]) {
    const language = locale.slice(0, 2).toLowerCase();
    if (['en', 'ar'].includes(language) && !found.has(language)) found.set(language, locale);
  }
  return found.size > 0 ? [...found.values()] : ['en'];
}

function noting({ ledger, clock }: Pick<CallsDeps, 'ledger' | 'clock'>) {
  const note = async (scope: TenantScope, type: string, subject: string, data: Record<string, JsonValue>, actor: { readonly kind: 'system' | 'customer'; readonly id: string } = { kind: 'system', id: 'server' }): Promise<void> => void (await ledger.append(scope, { type, actor, subject, data, occurredAt: isoTimestamp(clock) }));
  return {
    agreed: (scope: TenantScope, key: string, locale: string) => note(scope, 'call.notice.accepted', `call:${key}`, { version: CALL_NOTICE_VERSION, locale }),
    signedIn: (scope: TenantScope, key: string, { customerId, level }: { readonly customerId: string; readonly level: string }) => note(scope, 'call.customer.signed_in', `call:${key}`, { level }, { kind: 'customer', id: customerId }),
    codesOver: (scope: TenantScope) => note(scope, 'call.sign_in.refused', 'channel:call', { reason: 'too_many_wrong_digits' }),
    limit: (scope: TenantScope, limit: string) => note(scope, 'server.limit.reached', 'channel:call', { limit }),
  };
}

/** Who calls, as long as nobody has signed in. `undefined` where the tenant talks to nobody it does not know. */
async function strangerOf(identity: CallsDeps['identity'], scope: TenantScope): Promise<Principal | undefined> {
  try {
    const nobody = await identity.authenticate(scope, { kind: 'none' });
    await identity.authorize(scope, nobody, 'chat.use');
    return nobody;
  } catch (error) {
    if (isPlatformError(error) && (error.code === ErrorCodes.UNAUTHENTICATED || error.code === ErrorCodes.FORBIDDEN)) return undefined;
    throw error;
  }
}

async function nameOf(records: Pick<Records, 'get'>, now: number, scope: TenantScope, { customer, channel: { address = '' } }: TurnRequest): Promise<string | undefined> {
  if (customer.id === undefined) return undefined;
  const signedIn = signedInNow(await records.get(scope, address), now);
  // Whoever it was, their sign-in is over: nobody can say which name is to be hidden, so no model is asked.
  if (!signedIn || signedIn.customerId !== customer.id) throw new Error('the sign-in of this caller is over');
  return signedIn.name;
}

/** What the second person approves: the words of the provider the setting names. */
const passesFor = (given: unknown) => (((given ?? {}) as { readonly provider?: unknown }).provider === 'telnyx' ? CALLS_PASSES_BY.telnyx : CALLS_PASSES);
/** In the form of the provider, and of nothing what it takes for nothing. */
const replied = ({ form: type, nothing }: CallLine, value: JsonValue | undefined = nothing): CallReply | undefined => (value === undefined ? undefined : { type, text: typeof value === 'string' ? value : JSON.stringify(value) });

/** Nothing of a request is looked at before the provider is known to have sent it. */
function signing({ secrets, crypto }: Pick<CallsDeps, 'secrets' | 'crypto'>, settings: Pick<Calls['settings'], 'current'>, now: () => number) {
  const lines: Readonly<Record<CallProvider, CallLine>> = { vonage: createCallLine(crypto), telnyx: createTelnyxLine(crypto) };
  return async (scope: TenantScope, { bytes, headers }: Incoming): Promise<{ readonly number: string; readonly line: CallLine }> => {
    const set = await settings.current(scope);
    if (!set) throw new PlatformError(ErrorCodes.TENANT_MISSING, 'telephone: the channel is off');
    const line = lines[providerOf(set)];
    const key = set.provider === 'telnyx' ? set.publicKey : (await secrets.resolve(scope, set.signatureSecretRef as Parameters<Secrets['resolve']>[1])).reveal();
    line.check({ key, bytes, headers, now: now() });
    return { number: set.number, line };
  };
}

export function createCalls(deps: CallsDeps): Calls {
  const { kv, keys, secrets, identity, packs, trust, requiredConsent, runtime, clock, crypto, log, production } = deps;
  const { erasures, consent } = trust;
  const now = (): number => clock.now();
  const note = noting(deps);
  const settings = createCallSettings({ kv, ledger: deps.ledger, secrets, clock });
  const records = createRecords({ kv, keys, crypto, now });
  const codes = createCodes({ kv, keys, crypto, records, erasures, consent, requiredConsent, now, onOver: note.codesOver });
  const talk = new Talk({
    runtime: { run: (scope, request) => runtime().run(scope, request), stream: (scope, request) => runtime().stream(scope, request), messages: (scope, asked) => runtime().messages(scope, asked) }, codes, records, usedUp: deps.usedUp, onAgreed: note.agreed,
    stranger: (scope) => strangerOf(identity, scope), currenciesOf: (scope) => currenciesOf(packs, scope),
    notices: (scope) => Promise.all(languagesOf(currentTenant()).map(async (locale) => ({ locale, text: String((await noticeOf(packs, scope, locale))['text']) }))),
  });
  const steps = new Steps({
    records, codes, talk, erasures, settings, time: createCallTime(deps), usedUp: deps.usedUp, mayCallModel: deps.mayCallModel, onSignedIn: note.signedIn, kv, crypto, now, log, wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    onLimit: (scope, what) => void note.limit(scope, what).catch((error: unknown) => log('error', 'call.limit.not_recorded', errorFields(error))),
  });
  const signed = signing({ secrets, crypto }, settings, now);
  const written = (line: CallLine, script: Script | undefined, call: string, host: string): CallReply | undefined => replied(line, script && line.write(script, { call, stepUrl: (step) => `${originOf(host, production)}${STEP_PATH}?n=${step}`, cut: (locale) => callWords('cut', locale) }));

  return Object.freeze({
    settings, passes: CALLS_PASSES, passesBy: CALLS_PASSES_BY, passesFor, answerPath: ANSWER_PATH, eventPath: EVENT_PATH,
    async answer(scope: TenantScope, request: Incoming) {
      const { number, line } = await signed(scope, request);
      const found = line.readCall(request.bytes);
      if (!found) throw unreadable();
      if (found.to !== number) throw refused('number_of_another');
      return written(line, await steps.begin(scope, found.call), found.call, request.host);
    },
    async step(scope: TenantScope, request: Incoming, given: string | null) {
      const { line } = await signed(scope, request);
      if (!/^[1-9]\d{0,5}$/.test(given ?? '')) throw unreadable();
      const step = Number(given);
      const found = line.readStep(request.bytes);
      if (!found) throw unreadable();
      return written(line, await steps.step(scope, found.call, step, found.caught), found.call, request.host);
    },
    async event(scope: TenantScope, request: Incoming) {
      const { line } = await signed(scope, request);
      const found = line.readEvent(request.bytes);
      if (found?.over) await steps.over(scope, found.call);
      return replied(line);
    },
    async offer(scope: TenantScope, who: Principal) {
      if (!(await settings.current(scope))) throw new PlatformError(ErrorCodes.NOT_FOUND, 'telephone: nobody can call here');
      return { digits: await codes.offer(scope, who), seconds: CODE_MS / 1000 };
    },
    source: callsSource({ records, kv }),
    nameOf: (scope: TenantScope, request: TurnRequest) => nameOf(records, now(), scope, request),
    settled: () => steps.settled(),
  } satisfies Calls);
}
