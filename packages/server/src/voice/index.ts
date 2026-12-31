/**
 * Customers who speak instead of writing: hears what they say, and says what was answered. It
 * decides nothing about either. What was heard goes back to the client as text and comes in again
 * as an ordinary turn; what is said is an answer of this very session, or a sentence of our own.
 * No sound is kept. Decision 0125; how to set it up: docs/guides/voice.md.
 */
import type { AgentRuntime } from '@ameen/agent-runtime';
import { NOTICE_VERSION, readListenBody, readSpeakBody, readStartBody, saysGoOn, spokenOf, voiceWords, type ChatBody } from '@ameen/channels';
import {
  ErrorCodes, PlatformError, currentTenant, isRegionAllowed, isoTimestamp, type AuditLedgerPort, type Clock, type CryptoRegistry, type JsonObject, type KeyValueStore, type LocalizedText, type RegionTag, type SpeechPort, type TenantKeysPort, type TenantScope,
} from '@ameen/kernel';
import type { Trust } from '@ameen/trust';
import type { Visit } from '../http/enter.js';
import { HttpError } from '../http/reply.js';
import { errorFields, type Log } from '../log.js';
import type { Sessions } from '../sessions.js';
import { createMinutes } from './minutes.js';
import { VOICE_PASSES, createVoiceSettings, type VoiceSettings, type VoiceSettingsStore } from './settings.js';
import { createProofs, type Proofs } from './proof.js';
import { recordUsed } from './used.js';
import { readWave } from './wav.js';

/** One press is one sound, and no longer than this. */
export const MOST_SECONDS = 30;
/** Of the body that carries one: a sound of that length as letters, and what stands around it. */
export const LISTEN_BYTES = 1_400_000;
/** A voice says about so many letters in a second. For the count only. */
const LETTERS_PER_SECOND = 14;
/** So many sentences of ours are kept as sound, for all tenants together. The one that was not wanted for longest goes first. */
export const FIXED_KEPT = 96;

/** One that hears and speaks in this deployment, whoever it is behind. */
export interface Speaker {
  readonly name: string;
  readonly region?: RegionTag;
  /** Nothing leaves the process: where the data may be is no question. */
  readonly inside?: boolean;
  readonly port: SpeechPort;
}

export interface VoiceDeps {
  readonly speakers: readonly Speaker[];
  readonly kv: KeyValueStore;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken' | 'constantTimeEqual'>;
  readonly clock: Clock;
  readonly log: Log;
  /** With a key of the tenant, the same at every server, for what was heard. */
  readonly keys: Pick<TenantKeysPort, 'digest'>;
  readonly consent: Trust['consent'];
  readonly requiredConsent: readonly string[];
  /** Whether what the tenant agreed on is used up: then no new sound is heard. What was asked already is still spoken. */
  readonly usedUp?: (scope: TenantScope) => Promise<boolean>;
  /** Whether a model may work for this tenant now. Hearing and speaking are models: in safe mode, while it is stopped and where it may have none, the answer is no. */
  readonly mayCallModel: (scope: TenantScope) => Promise<boolean>;
}

/** What it needs of the public API, which is made after it. */
export interface VoiceVisits {
  readonly sessions: Sessions;
  readonly runtime: Pick<AgentRuntime, 'answer'>;
  readonly localeOf: (visit: Visit, asked: string | undefined) => string;
  /** What this tenant tells customers about whom they talk to. */
  readonly disclosureOf: (scope: TenantScope, locale: string) => Promise<string>;
  /** The currencies its packs count in: beside them a number is a sum, however it is written. */
  readonly currenciesOf: (scope: TenantScope) => Promise<ReadonlySet<string>>;
  readonly onLimit: (scope: TenantScope) => void;
}

export interface VoiceApi {
  /** Whether customers of the tenant can speak now. */
  isOn(scope: TenantScope): Promise<boolean>;
  /** For the first answer of a session: what somebody has to agree to before they speak. Nothing where they cannot. */
  offer(scope: TenantScope, locale: string): Promise<JsonObject | undefined>;
  /** Rejects with `not_found` where nobody can speak: before a sound is read. */
  mustBeOn(scope: TenantScope): Promise<void>;
  /** Refuses a message that says it was spoken and that this platform did not hear so. */
  proven(scope: TenantScope, message: ChatBody): Promise<void>;
  start(visit: Visit, body: unknown): Promise<JsonObject>;
  listen(visit: Visit, body: unknown): Promise<JsonObject>;
  speak(visit: Visit, body: unknown): Promise<JsonObject>;
}

export interface Voice {
  readonly settings: VoiceSettingsStore;
  /** What is approved with it, in words. */
  readonly passes: LocalizedText;
  /** Those the tenant whose flow this is may choose. */
  choices(): readonly string[];
  forVisits(visits: VoiceVisits): VoiceApi;
}

interface Ready extends VoiceSettings {
  readonly speaker: Speaker;
}
const off = (): PlatformError => new PlatformError(ErrorCodes.NOT_FOUND, 'voice: nobody can speak here');
const missing = (reason: string): PlatformError => new PlatformError(ErrorCodes.CONSENT_MISSING, `voice: ${reason}`, { details: { reason } });
const mayUse = (speaker: Speaker | undefined): speaker is Speaker => speaker !== undefined && (speaker.inside === true || isRegionAllowed(currentTenant().residency, speaker.region));
const whoOf = ({ principal, address }: Visit): string => (principal.authLevel === 'anonymous' ? `address:${address}` : `customer:${principal.id}`);

class Speech implements VoiceApi {
  readonly #deps: VoiceDeps;
  readonly #visits: VoiceVisits;
  readonly #ready: (scope: TenantScope) => Promise<Ready | undefined>;
  readonly #isSet: (scope: TenantScope) => Promise<boolean>;
  readonly #proofs: Proofs;
  readonly #minutes: ReturnType<typeof createMinutes>;
  /** Our own sentences, by who says them. They are the same for everybody. */
  readonly #fixed = new Map<string, JsonObject>();

  constructor(deps: VoiceDeps, visits: VoiceVisits, ready: (scope: TenantScope) => Promise<Ready | undefined>, isSet: (scope: TenantScope) => Promise<boolean>) {
    this.#deps = deps;
    this.#visits = visits;
    this.#ready = ready;
    this.#isSet = isSet;
    this.#proofs = createProofs({ keys: deps.keys, kv: deps.kv, crypto: deps.crypto, now: () => deps.clock.now() });
    this.#minutes = createMinutes({ kv: deps.kv, crypto: deps.crypto, now: () => deps.clock.now(), onLimit: visits.onLimit });
  }

  async #on(scope: TenantScope): Promise<Ready> {
    const ready = await this.#ready(scope);
    if (!ready) throw off();
    return ready;
  }

  async isOn(scope: TenantScope): Promise<boolean> {
    return (await this.#ready(scope)) !== undefined;
  }

  async mustBeOn(scope: TenantScope): Promise<void> {
    await this.#on(scope);
  }

  async proven(scope: TenantScope, { sessionId, idempotencyKey, input, proof = '' }: ChatBody): Promise<void> {
    if (input.kind !== 'text' || !input.heard) return;
    // Heard in the moment before a stop, it goes on: what may still be done with it is the engine's to say.
    await this.#proofs.check(scope, { sessionId, idempotencyKey, text: input.text, heard: input.heard, proof }, () => this.#isSet(scope));
  }

  /** What stands before every sound and every word that goes to a provider: the session is theirs, somebody can speak here, they agreed to the notice in it, and their consents are there. */
  async #admitted(visit: Visit, sessionId: string): Promise<Ready> {
    const { scope, principal } = visit;
    await this.#visits.sessions.check(scope, sessionId, principal);
    const ready = await this.#on(scope);
    if (!(await this.#visits.sessions.agreed(scope, sessionId, NOTICE_VERSION))) throw missing('notice_not_agreed');
    await this.#consents(visit);
    return ready;
  }

  async offer(scope: TenantScope, locale: string): Promise<JsonObject | undefined> {
    return (await this.#ready(scope)) ? { version: NOTICE_VERSION, notice: voiceWords('notice', locale), seconds: MOST_SECONDS } : undefined;
  }

  async start(visit: Visit, body: unknown): Promise<JsonObject> {
    const { scope, principal } = visit;
    const { sessionId, version } = readStartBody(body);
    await this.#visits.sessions.check(scope, sessionId, principal);
    await this.#on(scope);
    if (version !== NOTICE_VERSION) throw new HttpError(ErrorCodes.CONFLICT, 409, 'notice_changed');
    await this.#consents(visit);
    if (!(await this.#visits.sessions.agreed(scope, sessionId, version))) {
      // The record comes first: nobody is heard without one.
      await this.#deps.ledger.append(scope, { type: 'voice.notice.accepted', actor: { kind: principal.kind, id: principal.id }, subject: 'notice:voice', data: { version }, occurredAt: isoTimestamp(this.#deps.clock) });
      await this.#visits.sessions.agree(scope, sessionId, principal, version);
    }
    return { agreed: true, version };
  }

  /** What a customer who signed in must have agreed to. Of somebody nobody knows there is no such record; they agreed to the notice. */
  async #consents({ scope, principal }: Visit): Promise<void> {
    if (principal.authLevel === 'anonymous') return;
    for (const purpose of this.#deps.requiredConsent) {
      if (!(await this.#deps.consent.check(scope, { subjectId: principal.id, purpose })).granted) throw missing('consent_missing');
    }
  }

  /** Hears one sound. Everything that can refuse it does so before anybody outside is given it. */
  async listen(visit: Visit, body: unknown): Promise<JsonObject> {
    const { scope } = visit;
    const { sessionId, locale: asked, sound } = readListenBody(body);
    const { speaker, minutesPerDay } = await this.#admitted(visit, sessionId);
    const wave = readWave(sound);
    if (!wave) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 400, 'no_sound');
    if (wave.seconds > MOST_SECONDS + 1) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 413, 'sound_too_long');
    if (wave.silent) return { text: '' };
    if (await this.#deps.usedUp?.(scope).catch(() => false)) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'voice_used_up');
    await this.#minutes.take(scope, whoOf(visit), wave.seconds, minutesPerDay);
    const locale = this.#visits.localeOf(visit, asked);
    const { text, certainty: given } = await this.#told('hear', () => speaker.port.hear(scope, { sound: { type: 'audio/wav', bytes: sound }, locale }));
    const said = text.trim();
    // Silence, and what nobody could make out, was no use to anybody.
    if (said !== '') await recordUsed(this.#deps, scope, sessionId, { what: 'heard', seconds: wave.seconds, of: this.#deps.crypto.hash('sha-256', sound).value });
    const certainty = given === undefined || !speaker.port.features.certainty ? {} : { certainty: given };
    return { text: said, ...certainty, ...(said === '' ? {} : { proof: await this.#proofs.make(scope, { sessionId, text: said, ...certainty }) }), ...(saysGoOn(said) ? { means: 'go_on' } : {}) };
  }

  async speak(visit: Visit, body: unknown): Promise<JsonObject> {
    const { scope, principal } = visit;
    const { sessionId, locale: asked, what } = readSpeakBody(body);
    const isNotice = 'say' in what && what.say === 'notice';
    // The notice is said to whoever has not agreed yet. It is the same for everybody, and asked for once.
    if (isNotice) await this.#visits.sessions.check(scope, sessionId, principal);
    const ready = isNotice ? await this.#on(scope) : await this.#admitted(visit, sessionId);
    const locale = this.#visits.localeOf(visit, asked);
    if ('say' in what) {
      const words = voiceWords(what.say, locale);
      const text = what.say === 'notice' ? `${await this.#visits.disclosureOf(scope, locale)}\n${words}` : words;
      const key = `${ready.provider}\n${locale}\n${text}`;
      const kept = this.#fixed.get(key);
      if (kept) {
        this.#fixed.delete(key);
        this.#fixed.set(key, kept);
        return kept;
      }
      const made = { ...(await this.#sound(visit, ready, text, locale)), part: 0, parts: 1, whole: false };
      this.#fixed.delete(key);
      this.#fixed.set(key, made);
      const [oldest] = this.#fixed.keys();
      if (this.#fixed.size > FIXED_KEPT && oldest !== undefined) this.#fixed.delete(oldest);
      return made;
    }
    // Only what was said here, to this customer: an id of another session finds nothing.
    const { id, authLevel } = principal;
    const answer = await this.#visits.runtime.answer(scope, { sessionId, customer: authLevel === 'anonymous' ? { authLevel } : { id, authLevel }, turnId: what.turnId });
    const { parts, whole } = answer ? spokenOf(answer, 'chat', await this.#visits.currenciesOf(scope)) : { parts: [], whole: false };
    const text = parts[what.part];
    if (!answer || text === undefined) throw new PlatformError(ErrorCodes.NOT_FOUND, 'voice: there is nothing to say');
    const more = !whole && what.part < parts.length - 1 ? `\n${voiceWords('goOn', answer.locale)}` : '';
    const sound = await this.#sound(visit, ready, `${text}${more}`, answer.locale);
    await recordUsed(this.#deps, scope, sessionId, { what: 'spoken', seconds: text.length / LETTERS_PER_SECOND, of: `${what.turnId}\n${what.part}` });
    return { ...sound, part: what.part, parts: parts.length, whole };
  }

  async #sound(visit: Visit, { speaker, minutesPerDay }: Ready, text: string, locale: string): Promise<JsonObject> {
    await this.#minutes.take(visit.scope, whoOf(visit), text.length / LETTERS_PER_SECOND, minutesPerDay);
    const { type, bytes } = await this.#told('speak', () => speaker.port.speak(visit.scope, { text, locale }));
    return { type, sound: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') };
  }

  /** The operator is told that a provider fails, and never what it was given. */
  async #told<T>(what: 'hear' | 'speak', ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (error) {
      this.#deps.log('warn', 'voice.provider.failed', { what, ...errorFields(error) });
      throw error;
    }
  }
}

export function createVoice(deps: VoiceDeps): Voice {
  const speakerOf = (name: string): Speaker | undefined => deps.speakers.find((one) => one.name === name);
  const settings = createVoiceSettings({
    kv: deps.kv, ledger: deps.ledger, clock: deps.clock,
    permits: (_scope, provider) => {
      if (!mayUse(speakerOf(provider))) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'voice: no such provider that may have the data of this tenant');
    },
  });
  /** Asked at each use: an operator may have taken a provider away, and a tenant may have been bound to a region. */
  const ready = async (scope: TenantScope): Promise<Ready | undefined> => {
    const current = await settings.current(scope);
    const speaker = current && speakerOf(current.provider);
    return current && mayUse(speaker) && (await deps.mayCallModel(scope)) ? { ...current, speaker } : undefined;
  };
  return Object.freeze({
    settings,
    passes: VOICE_PASSES,
    choices: () => deps.speakers.filter(mayUse).map(({ name }) => name),
    forVisits: (visits) => new Speech(deps, visits, ready, async (scope) => (await settings.current(scope)) !== undefined),
  } satisfies Voice);
}
