/**
 * Speech by a provider over HTTP, in the form of `POST /audio/transcriptions` and `/audio/speech`:
 * documented by OpenAI (developers.openai.com, API reference, read on 2026-12-31) and offered by
 * other servers too, also ones an operator runs. Written against a stand-in in that form, and never
 * tried on a real provider. It is given the sound or the words, the language, and nothing about
 * the tenant, the customer or the conversation.
 */
import { isPublicAddress, type Outbound, type TransportReply } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, type HeardWords, type SecretRef, type SecretsPort, type SpeechPort, type TenantScope } from '@ameen/kernel';
import type { CertaintyForm, SpeechProvider } from './providers.js';

const HEAR_MS = 20_000;
const SPEAK_MS = 25_000;
const MOST_WORDS = 512 * 1024;
const MOST_SOUND = 5 * 1024 * 1024;
/** The form takes 4096 characters at most. */
const MOST_CHARS = 4096;

export interface HttpSpeechDeps {
  readonly provider: SpeechProvider;
  /** A way out that is open to the address of this provider and to nothing else that is private. */
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  /** Of the operator: the key is theirs. */
  readonly secrets: Pick<SecretsPort, 'resolve'> & { readonly forget: (ref: SecretRef) => void };
  /** Then a key and what customers say do not go over the open network unencrypted. */
  readonly production: boolean;
  /** Letters that are in no sound by chance. */
  readonly newBoundary: () => string;
}

const failed = (reason: string): PlatformError => new PlatformError(ErrorCodes.UNAVAILABLE, `speech: ${reason}`);
const languageOf = (locale: string): string => (locale.split('-', 1)[0] ?? 'en').toLowerCase();

/** The parts of a form with a file in it, as bytes. */
export function formOf(boundary: string, fields: readonly (readonly [string, string])[], file: { readonly name: string; readonly type: string; readonly bytes: Uint8Array }): Uint8Array {
  const text = new TextEncoder();
  const head = fields.map(([name, value]) => `--${boundary}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join('');
  const parts = [text.encode(`${head}--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="${file.name}"\r\ncontent-type: ${file.type}\r\n\r\n`), file.bytes, text.encode(`\r\n--${boundary}--\r\n`)];
  const whole = new Uint8Array(parts.reduce((sum, { byteLength }) => sum + byteLength, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
}

/** Only numbers are numbers: of `null`, an empty text and an empty list JavaScript would make 0, which here is the greatest certainty there is. */
function numbers(list: unknown, name: string, least: number, most: number): number[] | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const found = list.map((one) => (one as Record<string, unknown> | null)?.[name]);
  return found.every((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= least && value <= most) ? found : undefined;
}

/** How sure it was, from what the form gives: the mean over its tokens, or the least sure of its segments. Nothing when it does not say, or anything of it is not what the form has there. */
export function certaintyOf(body: Readonly<Record<string, unknown>>, form: CertaintyForm): number | undefined {
  if (form === 'logprobs') {
    const each = numbers(body['logprobs'], 'logprob', -Infinity, 0);
    return each && Math.exp(each.reduce((sum, one) => sum + one, 0) / each.length);
  }
  if (form === 'segments') {
    const [sure, silent] = [numbers(body['segments'], 'avg_logprob', -Infinity, 0), numbers(body['segments'], 'no_speech_prob', 0, 1)];
    return sure && silent && Math.exp(Math.min(...sure)) * (1 - Math.max(...silent));
  }
  return undefined;
}

export function createHttpSpeech({ provider, outbound, secrets, production, newBoundary }: HttpSpeechDeps): SpeechPort {
  const { address, keyRef, hears, speaks } = provider;

  async function post(scope: TenantScope, path: string, type: string, body: { readonly body: string } | { readonly bytes: Uint8Array }, { maxResponseBytes, timeoutMs }: { readonly maxResponseBytes: number; readonly timeoutMs: number }): Promise<TransportReply> {
    const pinned = await outbound.check(scope.tenantId, `${address}${path}`);
    if (production && pinned.scheme !== 'https' && isPublicAddress(pinned.address)) throw failed('a public address needs https');
    const key = keyRef === undefined ? undefined : await secrets.resolve(scope, keyRef);
    const reply = await outbound.send(pinned, { method: 'POST', headers: { 'content-type': type, accept: '*/*', ...(key === undefined ? {} : { authorization: `Bearer ${key.reveal()}` }) }, ...body, maxResponseBytes, timeoutMs });
    // A key that was changed is read anew for the next request.
    if (reply.status === 401 && keyRef !== undefined) secrets.forget(keyRef);
    // What it says of its error may repeat what it was given, and goes nowhere.
    if (reply.status !== 200) throw failed(`the provider answered ${reply.status}`);
    return reply;
  }

  return Object.freeze({
    features: Object.freeze({ hears: true, speaks: true, certainty: hears.certainty !== 'none' }),
    async hear(scope, { sound, locale }): Promise<HeardWords> {
      const boundary = newBoundary();
      const fields: (readonly [string, string])[] = [['model', hears.model], ['language', languageOf(locale)], ['response_format', hears.certainty === 'segments' ? 'verbose_json' : 'json'], ...(hears.certainty === 'logprobs' ? [['include[]', 'logprobs'] as const] : [])];
      const { body } = await post(scope, '/audio/transcriptions', `multipart/form-data; boundary=${boundary}`, { bytes: formOf(boundary, fields, { name: 'speech.wav', type: sound.type, bytes: sound.bytes }) }, { maxResponseBytes: MOST_WORDS, timeoutMs: HEAR_MS });
      let given: unknown;
      try {
        given = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        throw failed('the provider did not answer in its form');
      }
      const { text } = (typeof given === 'object' && given !== null ? given : {}) as Record<string, unknown>;
      if (typeof text !== 'string') throw failed('the provider gave no text');
      const certainty = certaintyOf(given as Record<string, unknown>, hears.certainty);
      return { text, ...(certainty === undefined ? {} : { certainty }) };
    },
    async speak(scope, { text, locale }) {
      const voice = speaks.voices[languageOf(locale)] ?? Object.values(speaks.voices)[0];
      if (text.length > MOST_CHARS) throw failed('that is too long to be spoken at once');
      const { body } = await post(scope, '/audio/speech', 'application/json', { body: JSON.stringify({ model: speaks.model, voice, input: text, response_format: 'wav' }) }, { maxResponseBytes: MOST_SOUND, timeoutMs: SPEAK_MS });
      if (new TextDecoder('latin1').decode(body.subarray(0, 4)) !== 'RIFF') throw failed('the provider gave no sound');
      return { type: 'audio/wav', bytes: body };
    },
  } satisfies SpeechPort);
}
