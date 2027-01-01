/**
 * One provider of telephone lines: its signed requests, and the list of actions it takes for an
 * answer. As its public documentation says it, looked up on 2026-12-31 at developer.vonage.com:
 * getting-started/concepts/webhooks, voice/voice-api/webhook-reference and ncco-reference,
 * voice/voice-api/guides/asr and text-to-speech. When one of them changes, it is changed here.
 */
import { ErrorCodes, PlatformError, cryptoRegistry, type CryptoRegistry, type JsonObject, type JsonValue } from '@ameen/kernel';
import type { CallHeaders, CallLine, Caught, ScriptItem, Signed } from './script.js';

export const CALL_LIMITS = Object.freeze({
  /** Ours: no request of the provider is near it. */
  noticeBytes: 64 * 1024,
  /** ncco-reference, talk. */
  sayLetters: 1500,
  /** ncco-reference, input: the most keys of one step, and how long to wait for the next key. */
  keys: 20,
  keySeconds: 3,
  /** The longest there is: where only a key is waited for, and between digits that somebody copies. */
  slowKeySeconds: 10,
  silenceSeconds: 1.5,
  startSeconds: 10,
  speechSeconds: 60,
  /** Ours: how old a signature may be, and how far ahead the clock of the provider. */
  signedMs: 5 * 60_000,
});
const ISSUER = 'Vonage';
const CALL_ID = /^[A-Za-z0-9-]{8,100}$/;
export const MOST_WORDS = 4000;

/** What the provider can hear, of the languages we have words in. A tenant's locale that names another region gets the first of its language. */
const HEARS: Readonly<Record<string, readonly string[]>> = {
  en: ['en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN', 'en-IE', 'en-NZ', 'en-PH', 'en-ZA'],
  ar: ['ar-SA', 'ar-AE', 'ar-BH', 'ar-DZ', 'ar-EG', 'ar-IQ', 'ar-JO', 'ar-KW', 'ar-LB', 'ar-MA', 'ar-OM', 'ar-QA', 'ar-TN'],
};
export function hearsAs(locale: string): string {
  const own = HEARS[locale.slice(0, 2).toLowerCase()];
  return own?.find((one) => one.toLowerCase() === locale.toLowerCase()) ?? own?.[0] ?? locale;
}
const speaksAs = (locale: string): string => (/^ar\b/i.test(locale) ? 'ar' : /^en\b/i.test(locale) ? (/^en-gb$/i.test(locale) ? 'en-GB' : 'en-US') : locale);

/** A header that came once. One that came twice says nothing for certain. */
export const oneHeader = (headers: CallHeaders, name: string): string => {
  const value = headers[name];
  return typeof value === 'string' ? value : '';
};
export const refuseUnsigned = (reason: string, cause?: unknown): never => {
  throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'telephone: the request is not signed by the provider', { details: { reason }, ...(cause === undefined ? {} : { cause }) });
};
const objectOf = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
function parsed(bytes: Uint8Array): Readonly<Record<string, unknown>> {
  try {
    return objectOf(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    return {};
  }
}
const callOf = (body: Readonly<Record<string, unknown>>): string | undefined => {
  const id = body['conversation_uuid'];
  return typeof id === 'string' && CALL_ID.test(id) ? id : undefined;
};

function checkSigned(crypto: Pick<CryptoRegistry, 'importSecretKey' | 'verifyMac' | 'hash' | 'constantTimeEqual'>, { key: secret, bytes, headers, now }: Signed): void {
  const refuse = refuseUnsigned;
  const found = /^Bearer ([A-Za-z0-9_-]{1,2000})\.([A-Za-z0-9_-]{1,4000})\.([A-Za-z0-9_-]{43})$/i.exec(oneHeader(headers, 'authorization'));
  if (!found || secret === '') return refuse('no_signature');
  const [, head = '', body = '', tag = ''] = found;
  // Only this one way of signing: what the token itself names is compared, and never followed.
  if (parsed(Buffer.from(head, 'base64url'))['alg'] !== 'HS256') return refuse('algorithm');
  try {
    const key = crypto.importSecretKey({ alg: 'hmac-sha-256', kid: 'provider', bytes: new TextEncoder().encode(secret) });
    crypto.verifyMac(key, { alg: 'hmac-sha-256', kid: 'provider', value: tag }, `${head}.${body}`);
  } catch (error) {
    return refuse('signature', error);
  }
  const { iss, iat, payload_hash: digest } = parsed(Buffer.from(body, 'base64url'));
  if (iss !== ISSUER) return refuse('issuer');
  if (typeof iat !== 'number' || !(Math.abs(now - iat * 1000) <= CALL_LIMITS.signedMs)) return refuse('time');
  const own = Buffer.from(crypto.hash('sha-256', bytes).value, 'base64url').toString('hex');
  if (typeof digest !== 'string' || !crypto.constantTimeEqual(digest.toLowerCase(), own)) return refuse('body');
  return undefined;
}

function caughtOf(body: Readonly<Record<string, unknown>>): Caught {
  const { dtmf, speech } = body;
  // Our own request for a step again carries neither.
  if (dtmf === undefined && speech === undefined) return { kind: 'lost' };
  const { digits } = objectOf(dtmf);
  if (typeof digits === 'string' && digits !== '') return /^[0-9*#]{1,40}$/.test(digits) ? { kind: 'keys', keys: digits } : { kind: 'lost' };
  const { results, error } = objectOf(speech);
  if (typeof error === 'string' && error !== '') return { kind: 'lost' };
  const { text, confidence } = objectOf(Array.isArray(results) ? results[0] : undefined);
  if (typeof text !== 'string' || text.trim() === '') return { kind: 'nothing' };
  const certainty = typeof confidence === 'string' || typeof confidence === 'number' ? Number(confidence) : Number.NaN;
  // Without a certainty, or with one that is none, the engine takes nothing said here for a yes.
  return { kind: 'words', text: text.trim().slice(0, MOST_WORDS), ...(certainty >= 0 && certainty <= 1 && String(confidence).trim() !== '' ? { certainty } : {}) };
}

/** Signs that a voice would take for instructions are left out. Nothing else is: whoever wrote the script divided it. */
export function sayable(text: string): string {
  if (text.length > CALL_LIMITS.sayLetters) throw new PlatformError(ErrorCodes.INTERNAL, `telephone: ${text.length} characters to say at once, and the line takes ${CALL_LIMITS.sayLetters}`);
  return text.replace(/[<>]/g, ' ');
}

export function createCallLine(crypto: Pick<CryptoRegistry, 'importSecretKey' | 'verifyMac' | 'hash' | 'constantTimeEqual'> = cryptoRegistry): CallLine {
  return Object.freeze({
    form: 'application/json',
    check: (signed) => checkSigned(crypto, signed),
    readCall(bytes) {
      const body = parsed(bytes);
      const [call, to] = [callOf(body), body['to']];
      return call !== undefined && typeof to === 'string' && /^\+?\d{3,20}$/.test(to) ? { call, to: to.replace('+', '') } : undefined;
    },
    readStep(bytes) {
      const body = parsed(bytes);
      const call = callOf(body);
      return call === undefined ? undefined : { call, caught: caughtOf(body) };
    },
    readEvent(bytes) {
      const body = parsed(bytes);
      const call = callOf(body);
      return call === undefined ? undefined : { call, over: ['completed', 'disconnected', 'failed', 'rejected', 'cancelled', 'timeout', 'unanswered', 'busy'].includes(String(body['status'])) };
    },
    write(script, { call, stepUrl, cut }) {
      const say = (text: string, locale: string, whole: boolean): JsonObject => ({ action: 'talk', text: sayable(text), language: speaksAs(locale), bargeIn: !whole });
      const again = ({ step, locale }: { readonly step: number; readonly locale: string }): JsonObject[] => [
        { action: 'notify', payload: { conversation_uuid: call }, eventUrl: [stepUrl(step)], eventMethod: 'POST' }, say(cut(locale), locale, true),
      ];
      const listen = ({ step, locale, speech, one, digits }: Extract<ScriptItem, { kind: 'listen' }>): JsonObject => ({
        action: 'input', type: speech ? ['dtmf', 'speech'] : ['dtmf'], eventUrl: [stepUrl(step)], eventMethod: 'POST',
        dtmf: { maxDigits: one ? 1 : (digits ?? CALL_LIMITS.keys), timeOut: one || digits !== undefined ? CALL_LIMITS.slowKeySeconds : CALL_LIMITS.keySeconds, submitOnHash: !one },
        ...(speech ? { speech: { language: hearsAs(locale), endOnSilence: CALL_LIMITS.silenceSeconds, startTimeout: CALL_LIMITS.startSeconds, maxDuration: CALL_LIMITS.speechSeconds, saveAudio: false } } : {}),
      });
      return script.flatMap((item): JsonValue[] => (item.kind === 'say' ? [say(item.text, item.locale, item.whole === true)] : item.kind === 'again' ? again(item) : [listen(item), ...again(item)]));
    },
  } satisfies CallLine);
}
